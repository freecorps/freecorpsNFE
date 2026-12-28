import { internal } from "../../platform/convex/_generated/api";
import type { Id } from "../../platform/convex/_generated/dataModel";
import { hashApiKey } from "../../platform/convex/lib/apiKeyCrypto";
import type { NfeIssuanceInput } from "../../platform/convex/lib/nfeIssuanceValues";
import { consoleProjectFor } from "./console";
import { issuerScope, person, platformTest, syntheticApiKey, type PlatformTest } from "./platform";

/**
 * Fixtures of the NF-e 55 issuance suites (ADR 0016, slice 3): a synthetic company in São Paulo
 * with an NF-e profile, a key and a project granted `nfe:issue`, and a valid request. Nothing here
 * reaches a tax authority: the sandbox answers with the simulated authorizer.
 */
export const NFE_SCOPES = ["nfe:issue", "nfe:cancel"] as const;

export function nfeProfile(
  t: PlatformTest,
  scope: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
  fields: Partial<{ stateRegistration: string; series: string; cityCode: string }> = {},
) {
  return t.run((ctx) =>
    ctx.db.insert("nfeProfiles", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      stateRegistration: "110042490114",
      taxRegime: "3",
      series: "1",
      cityCode: "3550308",
      phone: "1130000000",
      version: 1,
      updatedBy: "synthetic",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...fields,
    }),
  );
}

export async function nfeFixture(
  t = platformTest(),
  options: {
    profile?: boolean;
    demonstration?: boolean;
    scopes?: readonly ("nfe:issue" | "nfe:cancel" | "documents:issue" | "documents:cancel")[];
  } = {},
) {
  const secret = syntheticApiKey("n");
  const keyHash = await hashApiKey(secret);
  const scopes = options.scopes ?? NFE_SCOPES;
  const scope = await issuerScope(t, {
    keyHash,
    kind: options.demonstration ? "demonstration" : "declared",
    grantScopes: scopes,
    keyScopes: scopes,
  });
  if (options.profile !== false) await nfeProfile(t, scope);
  const owner = await person(t, scope.organizationId, "owner");
  const where = {
    organizationId: scope.organizationId,
    projectId: await consoleProjectFor(t, scope.organizationId),
    companyId: scope.companyId,
    environment: "sandbox" as const,
  };
  const keyWhere = { ...where, projectId: scope.projectId };
  return { t, scope, where, keyWhere, owner, keyHash, secret };
}
export type NfeFixture = Awaited<ReturnType<typeof nfeFixture>>;

const address = (cityCode: string, cityName: string) => ({
  street: "Rua Exemplo",
  number: "100",
  district: "Centro",
  cityCode,
  cityName,
  state: "SP",
  postalCode: "01001000",
});

/** One item without ICMS (CST 40), PIS and COFINS 07, IBS/CBS of the transition. */
export const nfeInput = (overrides: Partial<NfeIssuanceInput> = {}): NfeIssuanceInput => ({
  operationNature: "VENDA DE MERCADORIA",
  presence: "9",
  recipient: {
    cnpj: "11444777000161",
    name: "DESTINATARIO SINTETICO S/A",
    stateRegistration: "244000000110",
    address: address("3509502", "Campinas"),
  },
  items: [
    {
      code: "COD-1",
      description: "PRODUTO SINTETICO",
      ncm: "21069090",
      cfop: "5102",
      unit: "UN",
      quantity: "2.0000",
      unitPrice: "50.00",
      total: "100.00",
      icms: { cst: "40", origin: "0" },
      pis: { cst: "07" },
      cofins: { cst: "07" },
      ibsCbs: {
        cst: "000",
        classification: "000001",
        base: "100.00",
        stateRate: "0.10",
        stateAmount: "0.10",
        municipalRate: "0.00",
        municipalAmount: "0.00",
        ibsAmount: "0.10",
        cbsRate: "0.90",
        cbsAmount: "0.90",
      },
    },
  ],
  totals: {
    icmsBase: "0.00",
    icms: "0.00",
    products: "100.00",
    freight: "0.00",
    insurance: "0.00",
    discount: "0.00",
    pis: "0.00",
    cofins: "0.00",
    other: "0.00",
    invoice: "100.00",
    ibsCbsBase: "100.00",
    ibsState: "0.10",
    ibsMunicipal: "0.00",
    ibs: "0.10",
    cbs: "0.90",
  },
  freightMode: "9",
  payments: [{ method: "15", amount: "100.00" }],
  ...overrides,
});

/**
 * The same sale by a Simples Nacional issuer (CRT 1): CSOSN 102, PIS and COFINS 99 by rate and no
 * IBSCBS group, whose totals then go as 0.00.
 */
export const nfeSimplesInput = (): NfeIssuanceInput => {
  const input = nfeInput();
  const { ibsCbs: _absent, ...item } = input.items[0]!;
  const zero = { base: "0.00", rate: "0.00", amount: "0.00" };
  return {
    ...input,
    items: [
      {
        ...item,
        icms: { cst: "102", origin: "0" },
        pis: { cst: "99", ...zero },
        cofins: { cst: "99", ...zero },
      },
    ],
    totals: {
      ...input.totals,
      ibsCbsBase: "0.00",
      ibsState: "0.00",
      ibsMunicipal: "0.00",
      ibs: "0.00",
      cbs: "0.00",
    },
  };
};

/** The Simples sale with the effective rates of IBS and CBS (`gTribSN`, NT 2026.005). */
export const nfeSimplesIbsCbsInput = (): NfeIssuanceInput => {
  const input = nfeSimplesInput();
  return {
    ...input,
    items: input.items.map((item) => ({
      ...item,
      simplesActivity: "01",
      ibsCbsSimples: {
        cst: "000",
        classification: "000001",
        ibsRate: "0.0500",
        ibsAmount: "0.05",
        cbsRate: "0.6200",
        cbsAmount: "0.62",
      },
    })),
    totals: { ...input.totals, ibsSimples: "0.05", cbsSimples: "0.62" },
  };
};

/** Requested by the key of the fixture's project. */
export const nfeRequest = (f: NfeFixture, key: string, input = nfeInput()) =>
  f.t.mutation(internal.nfeIssuance.request, {
    ...f.keyWhere,
    keyHash: f.keyHash,
    idempotencyKey: key,
    input,
  });
export const nfeView = (f: NfeFixture, issuanceId: string) =>
  f.t.query(internal.nfeIssuance.get, { ...f.keyWhere, keyHash: f.keyHash, issuanceId });
