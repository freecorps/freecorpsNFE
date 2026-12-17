import { ConvexError } from "convex/values";
import { describe, expect, it } from "vite-plus/test";
import { normalizeIssuanceInput } from "./issuanceCore";
import type { IssuanceInput } from "./issuanceValues";
import { normalizeNfseProfile } from "./nfseProfile";
import { importBatchOutcome, importFileOutcome, needsAttention } from "./importOutcome";
import { splitStreet } from "./stripeAddress";
import {
  amountCases,
  approxTaxRateCases,
  calendarDateCases,
  competenceCases,
  cpfCases,
  emailCases,
  issRateCases,
  lc116Cases,
  municipalityCases,
  type RuleCase,
} from "../../../tests/helpers/ruleCases";

/**
 * Pure rules shared by the console and the server (issue #281). The server is the protection;
 * the console form imports the same rule functions, so the tables run here only.
 */
/** Um valor aceito e um recusado de cada tabela: basta para provar a regra no servidor. */
function samples<T extends readonly unknown[]>(cases: readonly T[], valid: (c: T) => boolean): T[] {
  const ok = cases.find(valid);
  const bad = cases.find((c) => !valid(c));
  return [ok, bad].filter((c): c is T => c !== undefined);
}

describe("regras puras compartilhadas", () => {
  it("separa rua e número com o default de cada fluxo", () => {
    expect(splitStreet("548 Market St", "S/N")).toEqual({ street: "Market St", number: "548" });
    expect(splitStreet("Rua das Flores, 120 apto 3", "")).toEqual({
      street: "Rua das Flores apto 3",
      number: "120",
    });
    expect(splitStreet("Avenida Paulista", "S/N")).toEqual({
      street: "Avenida Paulista",
      number: "S/N",
    });
    expect(splitStreet("Avenida Paulista", "")).toEqual({ street: "Avenida Paulista", number: "" });
  });
});

const input: IssuanceInput = {
  activityCode: "licenca",
  competence: "2026-01",
  issueDate: "2026-10-08",
  issuerEmail: "fiscal@prestador.example",
  market: "domestic",
  taker: {
    kind: "national",
    document: "11.444.777/0001-61",
    name: "Tomador Sintético Ltda",
    address: {
      municipalityCode: "3550308",
      postalCode: "01001-000",
      street: "Praça da Sé",
      number: "100",
      district: "Sé",
    },
  },
  description: "Licença de uso",
  amount: { currency: "BRL", value: "1500.25" },
  issRate: "2.5",
  issWithheld: false,
};
const national = input.taker as Extract<IssuanceInput["taker"], { kind: "national" }>;
function refusedField(request: IssuanceInput) {
  try {
    normalizeIssuanceInput(request);
    return null;
  } catch (error) {
    if (!(error instanceof ConvexError)) throw error;
    return (error.data as { field?: string }).field ?? null;
  }
}

describe("o servidor reexecuta as regras compartilhadas no pedido de emissão", () => {
  const fields: [string, string, readonly RuleCase[], (value: string) => IssuanceInput][] = [
    [
      "CPF",
      "taker.document",
      cpfCases,
      (document) => ({ ...input, taker: { ...national, document } }),
    ],
    ["data", "issueDate", calendarDateCases, (issueDate) => ({ ...input, issueDate })],
    [
      "e-mail do prestador",
      "issuerEmail",
      emailCases,
      (issuerEmail) => ({ ...input, issuerEmail }),
    ],
    [
      "e-mail do tomador",
      "taker.email",
      emailCases,
      (email) => ({ ...input, taker: { ...national, email } }),
    ],
    [
      "município",
      "taker.address.municipalityCode",
      municipalityCases,
      (municipalityCode) => ({
        ...input,
        taker: { ...national, address: { ...national.address, municipalityCode } },
      }),
    ],
    [
      "valor",
      "amount.value",
      amountCases,
      (value) => ({ ...input, amount: { currency: "BRL", value } }),
    ],
    ["alíquota", "issRate", issRateCases, (issRate) => ({ ...input, issRate })],
    ["competência", "competence", competenceCases, (competence) => ({ ...input, competence })],
  ];
  it.each(fields)("%s", (_, field, cases, request) => {
    expect(refusedField(input)).toBeNull();
    for (const [value, valid] of samples(cases, (c) => c[1]))
      expect([value, refusedField(request(value))]).toEqual([value, valid ? null : field]);
  });
});

describe("o servidor reexecuta as regras compartilhadas no perfil NFS-e", () => {
  const activity = {
    code: "licenca",
    label: "Licenciamento de software",
    cnae: "6202300",
    lc116Item: "01.05",
    cTribNac: "010501",
  };
  const profile = {
    municipalityCode: "3550308",
    opSimpNac: 2 as const,
    regEspTrib: 0 as const,
    dpsSeries: "1",
    activities: [activity],
  };
  const refused = (value: Parameters<typeof normalizeNfseProfile>[0]) => {
    try {
      normalizeNfseProfile(value, "SP");
      return null;
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return (error.data as { code: string }).code;
    }
  };
  it("e-mail do prestador", () => {
    for (const [issuerEmail, valid] of samples(emailCases, (c) => c[1]))
      expect([issuerEmail, refused({ ...profile, issuerEmail })]).toEqual([
        issuerEmail,
        valid ? null : "INVALID_ISSUER_EMAIL",
      ]);
  });
  it("item da LC 116, com o código nacional do item", () => {
    for (const [lc116Item, item] of samples(lc116Cases, (c) => c[1] !== null)) {
      const cTribNac = `${(item ?? "01.05").replace(".", "")}01`;
      expect([
        lc116Item,
        refused({ ...profile, activities: [{ ...activity, lc116Item, cTribNac }] }),
      ]).toEqual([lc116Item, item ? null : "INVALID_LC116_ITEM"]);
    }
    expect(refused({ ...profile, activities: [{ ...activity, cTribNac: "010601" }] })).toBe(
      "ACTIVITY_CODES_MISMATCH",
    );
  });
  it("município", () => {
    for (const [municipalityCode, valid] of samples(municipalityCases, (c) => c[1]))
      if (!valid)
        expect(refused({ ...profile, municipalityCode })).toBe("INVALID_MUNICIPALITY_CODE");
  });
  it("percentual de tributos aproximados, federal e estadual", () => {
    for (const [value, rate] of samples(approxTaxRateCases, (c) => c[1] !== null)) {
      const federal = { ...activity, approxTaxRates: { federal: value, state: "0" } };
      const state = { ...activity, approxTaxRates: { federal: "0", state: value } };
      expect([value, refused({ ...profile, activities: [federal] })]).toEqual([
        value,
        rate ? null : "INVALID_APPROX_TAX_FEDERAL",
      ]);
      expect([value, refused({ ...profile, activities: [state] })]).toEqual([
        value,
        rate ? null : "INVALID_APPROX_TAX_STATE",
      ]);
    }
  });
});

/** What the Início and the import screen read from each file's current result (#507). */
describe("desfecho de um arquivo importado", () => {
  it.each([
    ["succeeded", "IMPORTED", "imported", false],
    ["succeeded", "DUPLICATE", "duplicate", false],
    ["succeeded", "ARTIFACT_CONFLICT", "caveat", false],
    ["succeeded", "XML_SCHEMA_UNSUPPORTED", "refused", true],
    ["failed", "ORIGINAL_UNAVAILABLE", "failed", true],
    ["paused", "ACCESS_REVOKED", "paused", true],
    ["expired", null, "not-sent", false],
  ] as const)("%s com %s é %s", (state, code, outcome, attention) => {
    expect(importFileOutcome({ state, code })).toBe(outcome);
    expect(needsAttention(importFileOutcome({ state, code }))).toBe(attention);
  });
  it("conta o lote uma vez, com os desfechos de cada arquivo", () => {
    const batch = importBatchOutcome([
      { state: "succeeded", code: "IMPORTED" },
      { state: "succeeded", code: "NFSE_BATCH_IMPORTED" },
      { state: "succeeded", code: "XML_SCHEMA_UNSUPPORTED" },
      { state: "succeeded", code: "COMPANY_MISMATCH" },
    ]);
    expect(batch).toMatchObject({
      attention: true,
      state: "attention",
      counts: { imported: 2, refused: 2 },
    });
    // A refused XML needs a person now, even while another file of the batch still runs.
    expect(
      importBatchOutcome([
        { state: "succeeded", code: "XML_SCHEMA_UNSUPPORTED" },
        { state: "running", code: null },
      ]).state,
    ).toBe("attention");
    expect(
      importBatchOutcome([
        { state: "succeeded", code: "DUPLICATE" },
        { state: "expired", code: null },
        { state: "running", code: null },
      ]),
    ).toMatchObject({ attention: false, state: "running" });
  });
});
