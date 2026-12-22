import { describe, expect, it } from "vite-plus/test";
import {
  projectNfePayload,
  projectNfeItem,
  projectCtePayload,
  projectDocumentPayload,
  projectNfsePayload,
  projectNfseEventPayload,
  documentModelOfKey,
} from "./src/documents";
import { ctePayload, nfeItem, nfePayload, nfseEventPayload, nfsePayload } from "./src/external";
import { processCte } from "../fiscal-nfe/src/cte";
import { cte, cteKey, event, processed, signedCte } from "../fiscal-nfe/tests/cteFixtures";
import { processNfe } from "../fiscal-nfe/src/index";
import { fixture } from "../../tests/helpers/nfe-corpus";

it("public projection preserves specific NF-e fields and exact decimals without internal fields", () => {
  const model = processNfe(fixture("invoice-monophase")).normalized!.document;
  if (model.kind !== "invoice") throw new Error("invoice required");
  const payload = projectNfePayload({ ...model, storageId: "private", secret: "secret" });
  const item = projectNfeItem({ ...model.products[0]!, sourceKeyId: "private", hidden: {} });
  expect(payload.kind).toBe("invoice");
  expect(JSON.stringify(payload)).not.toMatch(/storageId|secret|products/);
  expect(JSON.stringify(item)).not.toMatch(/sourceKeyId|hidden/);
  expect(item.cest).toBe(model.products[0]!.cest);
  expect(item.purchaseOrder).toBe(model.products[0]!.purchaseOrder);
  expect(item.tributaryUnitPrice).toBe(model.products[0]!.tributaryUnitPrice.declared);
  expect(item.taxes.length).toBe(model.products[0]!.taxes.length);
});
it("projection refuses incompatible model/kind and inconsistent decimal representations", () => {
  const model = processNfe(fixture("invoice-authorized")).normalized!.document;
  if (model.kind !== "invoice") throw new Error("invoice required");
  const withModel = (code: string) => model.key.slice(0, 20) + code + model.key.slice(22);
  expect(() => projectNfePayload({ ...model, key: withModel("57") })).toThrow(
    "DOCUMENT_MODEL_INVALID",
  );
  // #540: the NFC-e 65 is a full note; a summary or event under its key is not a stored shape.
  expect(projectNfePayload({ ...model, key: withModel("65") }).key).toBe(withModel("65"));
  const summary = processNfe(fixture("summary-authorized")).normalized!.document;
  expect(() => projectNfePayload({ ...summary, key: withModel("65") })).toThrow(
    "DOCUMENT_MODEL_INVALID",
  );
  expect(() => projectNfePayload({ ...model, kind: "nfse" })).toThrow();
  expect(() =>
    projectNfeItem({
      ...model.products[0]!,
      quantity: { ...model.products[0]!.quantity, coefficient: "999" },
    }),
  ).toThrow("DOCUMENT_INVALID");
});
describe("NF-e totals and purpose in the public projection", () => {
  const invoiceFrom = (xml: string) => {
    const model = processNfe(Buffer.from(xml)).normalized!.document;
    if (model.kind !== "invoice") throw new Error("invoice required");
    return model;
  };
  const base = fixture("invoice-unsigned").toString();
  const withTotals = (vNF: string, vNFTot: string | null) =>
    base
      .replace(/<vNF>[^<]*<\/vNF>/, `<vNF>${vNF}</vNF>`)
      .replace("</ICMSTot>", "</ICMSTot>" + (vNFTot === null ? "" : `<vNFTot>${vNFTot}</vNFTot>`));
  it("declares vNF and vNFTot as declared, with exact precision", () => {
    const payload = projectNfePayload(invoiceFrom(withTotals("9999999999999.99", "0.10")));
    if (payload.kind !== "invoice") throw new Error("invoice required");
    expect(payload.total).toBe("9999999999999.99");
    expect(payload.declaredTotals).toEqual({ vNF: "9999999999999.99", vNFTot: "0.10" });
    expect(nfePayload.parse(payload)).toEqual(payload);
  });
  const withPurpose = (ide: string) => base.replace("<finNFe>1</finNFe>", ide);
  it("nomeia a finalidade e o tipo de nota de crédito/débito, e aponta a regra quebrada", () => {
    const project = (ide: string) => {
      const payload = projectNfePayload(invoiceFrom(withPurpose(ide)));
      if (payload.kind !== "invoice") throw new Error("invoice required");
      expect(nfePayload.parse(payload)).toEqual(payload);
      return payload.purpose!;
    };
    expect(project("<finNFe>5</finNFe><tpNFCredito>04</tpNFCredito>")).toMatchObject({
      creditNoteType: { code: "04" },
      debitNoteType: null,
      inconsistencies: [],
    });
    expect(project("<finNFe>6</finNFe><tpNFDebito>01</tpNFDebito>")).toMatchObject({
      creditNoteType: null,
      debitNoteType: { code: "01" },
      inconsistencies: [],
    });
    expect(project("<finNFe>1</finNFe><tpNFCredito>04</tpNFCredito>").inconsistencies).toEqual([
      "B25.2-10",
    ]);
    expect(project("<finNFe>5</finNFe><tpNFDebito>04</tpNFDebito>").inconsistencies).toEqual([
      "B25.1-10",
      "B25.2-20",
    ]);
    expect(project("<finNFe>7</finNFe><tpNFDebito>10</tpNFDebito>")).toEqual({
      code: "7",
      label: null,
      creditNoteType: null,
      debitNoteType: { code: "10", label: null },
      inconsistencies: ["B25.1-10"],
    });
    expect(project("")).toEqual({
      code: null,
      label: null,
      creditNoteType: null,
      debitNoteType: null,
      inconsistencies: [],
    });
  });
  /**
   * NT 2025.002 v1.52 (RTC), section 7 "Regras de Validação", group B, page 32. Official text:
   *   B25.1-10: "Se informado tipo de nota de débito (tag: tpNFDebito) - Finalidade <> 6-Nota de
   *             débito (tag:finNFe)". Rejeição 1139: "Tipo de nota de débito informado indevidamente".
   */
  it("applies B25.1-10 exactly as the NT states it, for every purpose", () => {
    for (const code of ["1", "2", "3", "4", "5", "6"]) {
      const payload = projectNfePayload(
        invoiceFrom(withPurpose(`<finNFe>${code}</finNFe><tpNFDebito>01</tpNFDebito>`)),
      );
      if (payload.kind !== "invoice") throw new Error("invoice required");
      expect(payload.purpose!.inconsistencies.includes("B25.1-10")).toBe(code !== "6");
    }
  });
});
describe("NT 2026.008 fields in the public projection", () => {
  const model = processNfe(fixture("invoice-net-values")).normalized!.document;
  if (model.kind !== "invoice") throw new Error("invoice required");
  it("projects the declared net values and the advance-payment ICMS as exact text", () => {
    const payload = projectNfePayload(model);
    if (payload.kind !== "invoice") throw new Error("invoice required");
    expect(payload.nt2026008).toEqual({ vProdLiqTot: "22.45" });
    expect(nfePayload.parse(payload)).toEqual(payload);
    const item = projectNfeItem(model.products[0]);
    expect(item.nt2026008).toEqual({
      vUnComLiq: "11.2233445566",
      vProdLiq: "22.45",
      vICMSPrevisto: "4.44",
    });
    expect(nfeItem.parse(item)).toEqual(item);
  });
});
describe("GTIN of the item in the public projection", () => {
  const model = processNfe(fixture("invoice-authorized")).normalized!.document;
  if (model.kind !== "invoice") throw new Error("invoice required");
  it("projects the declared codes as text and passes the public schema", () => {
    const item = projectNfeItem(model.products[0]);
    expect(item.gtin).toEqual({ commercial: "SEM GTIN", tributary: "SEM GTIN" });
    expect(nfeItem.parse(item)).toEqual(item);
    const declared = projectNfeItem({
      ...model.products[0]!,
      gtin: { commercial: "07890000000017", tributary: "" },
    });
    expect(declared.gtin).toEqual({ commercial: "07890000000017", tributary: "" });
    expect(nfeItem.parse(declared)).toEqual(declared);
  });
});
describe("NT 2026.006 gPgtoVinc in the public projection", () => {
  const model = processNfe(fixture("invoice-payment-link")).normalized!.document;
  if (model.kind !== "invoice") throw new Error("invoice required");
  it("projects each payment as declared text, leading zeros included", () => {
    const payload = projectNfePayload(model);
    if (payload.kind !== "invoice") throw new Error("invoice required");
    expect(payload.nt2026006?.gPgtoVinc).toHaveLength(2);
    expect(payload.nt2026006?.gPgtoVinc?.[0]).toEqual({
      nPag: "1",
      idTransacao: "000123-SINTETICA",
      tpMeioPgto: "03",
      tpMeioPgtoLabel: null,
      CNPJReceb: "11444777000161",
      CNPJBasePSP: "12345678",
    });
    expect(payload.nt2026006?.gPgtoVinc?.[1]).toMatchObject({
      tpMeioPgto: "17",
      tpMeioPgtoLabel: "Pix QRCode",
    });
    expect(nfePayload.parse(payload)).toEqual(payload);
  });
});

it("projects a stored CT-e and its event through the public CT-e payload only (#560)", () => {
  const stored = (xml: string) => {
    const doc = processCte(Buffer.from(xml)).normalized!.document;
    return { ...doc, kind: doc.kind === "event" ? "transport-event" : "transport" };
  };
  const transport = projectDocumentPayload({ ...stored(processed(signedCte(cte()))), secret: 1 });
  expect(ctePayload.parse(transport)).toEqual(transport);
  expect(JSON.stringify(transport)).not.toMatch(/secret|"model"|digest/);
  expect(transport).toMatchObject({ kind: "transport", values: { total: "1234.56" } });
  const cancel = projectDocumentPayload(stored(event()));
  expect(ctePayload.parse(cancel)).toMatchObject({ kind: "transport-event", type: "110111" });
  // An NF-e key under a CT-e payload, or a CT-e under the NF-e one, is not a stored shape.
  const nfeKey = cteKey("57").slice(0, 20) + "55" + cteKey("57").slice(22);
  expect(() => projectCtePayload({ ...stored(processed(signedCte(cte()))), key: nfeKey })).toThrow(
    "DOCUMENT_MODEL_INVALID",
  );
  expect(() => projectNfePayload({ ...stored(event()), kind: "event" })).toThrow(
    "DOCUMENT_MODEL_INVALID",
  );
  expect([cteKey("57"), cteKey("67"), nfeKey].map(documentModelOfKey)).toEqual(["57", "67", "55"]);
});

/**
 * The NFS-e projection is written without zod (#947): it must accept, refuse and return exactly
 * what the public schema does, for the stored shape and each change to it.
 */
it("the NFS-e projection answers as its public schema, valid or not", () => {
  const person = { kind: "CNPJ", document: "11222333000181", name: null, stateRegistration: null };
  const stored = {
    kind: "service-invoice",
    key: "nfse:3509502:11222333000181:AB.1%_-:42",
    number: "42",
    municipality: "3509502",
    municipalRegistration: null,
    verificationCode: "",
    issuedAt: "2026-09-12T10:00:00",
    competence: "2026-09-01",
    issuer: person,
    recipient: { ...person, kind: "CPF", name: "Tomador", stateRegistration: "1" },
    total: "1234.50",
    serviceCode: "0107",
    description: "x".repeat(7000),
    values: [{ name: "ISS", value: "-0.10" }],
  };
  const odd = [undefined, null, "", "x", "1.", "1,50", " 1", "1\n", "1e3", 1, {}, [], [null]];
  const places: ((value: unknown) => unknown)[] = [
    ...["extra", ...Object.keys(stored)].map((key) => (value: unknown) => ({
      ...stored,
      [key]: value,
    })),
    ...["issuer", "recipient"].flatMap((side) =>
      ["extra", ...Object.keys(person)].map((key) => (value: unknown) => ({
        ...stored,
        [side]: { ...person, [key]: value },
      })),
    ),
    ...["extra", "name", "value"].map((key) => (value: unknown) => ({
      ...stored,
      values: [{ ...stored.values[0], [key]: value }],
    })),
  ];
  const cases = [
    stored,
    { ...stored, recipient: null, values: [] },
    { ...stored, key: `${stored.key.slice(0, 30)}${"9".repeat(120)}:1` },
    { ...stored, key: `${stored.key}\n` },
    ...places.flatMap((place) => odd.map(place)),
    ...Object.keys(stored).map((gone) =>
      Object.fromEntries(Object.entries(stored).filter(([key]) => key !== gone)),
    ),
  ];
  let accepted = 0;
  for (const value of cases) {
    const expected = nfsePayload.safeParse(value);
    if (expected.success) {
      accepted++;
      expect(projectNfsePayload(value)).toEqual(expected.data);
    } else
      expect(() => projectNfsePayload(value), JSON.stringify(value)).toThrow("DOCUMENT_INVALID");
  }
  expect(accepted).toBeGreaterThan(20);
  expect(accepted).toBeLessThan(cases.length / 2);
  expect(projectDocumentPayload(stored)).toEqual(nfsePayload.parse(stored));
});

describe("NF-e payment group (pag) in the public projection", () => {
  const authorized = fixture("invoice-authorized").toString();
  const group = "<pag><detPag><tPag>01</tPag><vPag>24.69</vPag></detPag></pag>";
  const card =
    "<card><tpIntegra>1</tpIntegra><CNPJ>11444777000161</CNPJ><tBand>01</tBand><cAut>AUT-01</cAut><CNPJReceb>11222333000181</CNPJReceb><idTermPag>T1</idTermPag></card>";
  const detailed = `<pag><detPag><indPag>1</indPag><tPag>17</tPag><vPag>10.00</vPag><dPag>2026-09-12</dPag><CNPJPag>11222333000181</CNPJPag><UFPag>SP</UFPag>${card}</detPag><detPag><tPag>42</tPag><xPag>MEIO SINTETICO</xPag><vPag>9999999999999.99</vPag></detPag><vTroco>0.31</vTroco></pag>`;
  const project = (pag: string) => {
    const model = processNfe(Buffer.from(authorized.replace(group, pag))).normalized!.document;
    const payload = projectNfePayload(model);
    expect(nfePayload.parse(payload)).toEqual(payload);
    if (payload.kind !== "invoice") throw new Error("invoice required");
    return payload;
  };
  it("projects each payment as declared, with exact decimal text and the national label", () => {
    expect(project(detailed).payment).toEqual({
      detPag: [
        {
          indPag: "1",
          tPag: "17",
          tPagLabel: "Pagamento Instantâneo (PIX) - Dinâmico",
          xPag: null,
          vPag: "10.00",
          dPag: "2026-09-12",
          CNPJPag: "11222333000181",
          UFPag: "SP",
          card: {
            tpIntegra: "1",
            CNPJ: "11444777000161",
            tBand: "01",
            cAut: "AUT-01",
            CNPJReceb: "11222333000181",
            idTermPag: "T1",
          },
        },
        {
          indPag: null,
          tPag: "42",
          tPagLabel: null,
          xPag: "MEIO SINTETICO",
          vPag: "9999999999999.99",
          dPag: null,
          CNPJPag: null,
          UFPag: null,
          card: null,
        },
      ],
      vTroco: "0.31",
    });
  });
  it("refuses a stored payment whose decimal representation disagrees", () => {
    const model = processNfe(fixture("invoice-authorized")).normalized!.document;
    if (model.kind !== "invoice") throw new Error("invoice required");
    const detail = model.payment.detPag[0]!;
    expect(() =>
      projectNfePayload({
        ...model,
        payment: { ...model.payment, detPag: [{ ...detail, vPag: { ...detail.vPag, scale: 1 } }] },
      }),
    ).toThrow("DOCUMENT_INVALID");
  });
});

/** The national NFS-e event (ADR 0018, §5): the projection without zod answers as its schema. */
it("the NFS-e event projection answers as its public schema, valid or not", () => {
  const key = "35503082112223330001810000000000000042260800000001";
  const author = { kind: "CNPJ", document: "11222333000181", name: null, stateRegistration: null };
  const stored = {
    kind: "service-invoice-event",
    key,
    environment: "2",
    author,
    type: "101101",
    sequence: "1",
    occurredAt: "2026-08-30T09:00:00-03:00",
    registeredAt: "2026-08-30T09:00:02-03:00",
    description: "Cancelamento de NFS-e",
    reason: { code: "1", text: "Erro na emissão" },
    replacementKey: null,
  };
  const odd = [undefined, null, "", "x", "3", key.slice(1), `${key}\n`, 1, {}, [], [null]];
  const places: ((value: unknown) => unknown)[] = [
    ...["extra", ...Object.keys(stored)].map((field) => (value: unknown) => ({
      ...stored,
      [field]: value,
    })),
    ...["extra", ...Object.keys(author)].map((field) => (value: unknown) => ({
      ...stored,
      author: { ...author, [field]: value },
    })),
    ...["extra", "code", "text"].map((field) => (value: unknown) => ({
      ...stored,
      reason: { ...stored.reason, [field]: value },
    })),
  ];
  const cases = [
    stored,
    { ...stored, reason: null, replacementKey: key, type: "105102" },
    ...places.flatMap((place) => odd.map(place)),
    ...Object.keys(stored).map((gone) =>
      Object.fromEntries(Object.entries(stored).filter(([field]) => field !== gone)),
    ),
  ];
  let accepted = 0;
  for (const value of cases) {
    const expected = nfseEventPayload.safeParse(value);
    if (expected.success) {
      accepted++;
      expect(projectNfseEventPayload(value)).toEqual(expected.data);
    } else
      expect(() => projectNfseEventPayload(value), JSON.stringify(value)).toThrow(
        "DOCUMENT_INVALID",
      );
  }
  expect(accepted).toBeGreaterThan(20);
  expect(accepted).toBeLessThan(cases.length / 2);
  expect(projectDocumentPayload(stored)).toEqual(nfseEventPayload.parse(stored));
});
