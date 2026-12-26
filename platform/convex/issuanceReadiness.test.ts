import { describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import {
  archiveCompany,
  siblingCompany,
  ISSUANCE_SCOPES,
  issuerScope,
  nfseProfile,
  platformTest,
  projectGrant,
  softwareLicense,
  syntheticApiKey,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";
import {
  NOW,
  NAMED,
  nationalTaker,
  production,
  fixture as productionFixture,
  stub,
  type Fixture as ProductionFixture,
} from "../../tests/helpers/issuanceProduction";
import { errorResponse, routes } from "../../packages/contracts/src/external";
import { publicError } from "./lib/publicErrors";
import { ensureCapacityReady } from "./lib/capacityCore";
import { signApiRequest } from "../auth-transport";

/**
 * The terms of use archive, empty as in `tests/setup/terms-of-use.ts` until a test publishes a
 * synthetic version, as `termsOfUse.test.ts` does.
 */
const terms = vi.hoisted(() => ({
  version: null as string | null,
  archive: {} as Record<string, { sha256: string; since: string }>,
}));
vi.mock("./lib/termsOfUseArchive", () => ({
  get TERMS_OF_USE_ARCHIVE() {
    return terms.archive;
  },
  get TERMS_OF_USE_VERSION() {
    return terms.version;
  },
}));

/**
 * `GET /v1/issuance-readiness`: what an API key learns before asking for an NFS-e, and that it is
 * the same answer the request gives. Synthetic companies, keys and certificates; nothing here
 * reaches a tax authority, so nothing here proves an authorization.
 */
const loopbackUrls = { siteUrl: "http://localhost:5213", convexSiteUrl: "http://127.0.0.1:3273" };
usePlatformEnvironment({ ...loopbackUrls, secret: "synthetic-issuance-readiness", now: NOW });
/** The loopback stack the production fixture is built on, before the test serves the site. */
const loopback = {
  APP_ENV: "development",
  EMAIL_MODE: "local",
  WEBHOOK_MODE: "disabled",
  SITE_URL: loopbackUrls.siteUrl,
  CONVEX_SITE_URL: loopbackUrls.convexSiteUrl,
  CONVEX_CLOUD_URL: undefined,
  API_URL: undefined,
  AUTH_PROXY_MODE: undefined,
  AUTH_PROXY_SECRET: undefined,
  FNFE_ISSUANCE_FISCAL: undefined,
};

const request = (companyId: string, overrides: Record<string, unknown> = {}) => ({
  companyId,
  activityCode: "licenca",
  competence: "2026-10",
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
  description: "Licença de uso de software, outubro de 2026",
  amount: { currency: "BRL", value: "1000" },
  issRate: "2.5",
  issWithheld: false,
  ...overrides,
});

/** Sandbox key of a declared company, called over HTTP like an integrator's system. */
async function sandbox(
  options: { kind?: Doc<"companies">["kind"]; profile?: boolean } = {},
  t: PlatformTest = platformTest(),
) {
  const secret = syntheticApiKey("c");
  const scope = await issuerScope(t, {
    keyHash: await hashApiKey(secret),
    kind: options.kind ?? "declared",
    grantScopes: ISSUANCE_SCOPES,
    keyScopes: ISSUANCE_SCOPES,
  });
  if (options.profile !== false) await nfseProfile(t, scope);
  const call = (
    path: string,
    init: { method?: string; body?: unknown; key?: string; environment?: string } = {},
    bearer = secret,
  ) =>
    t.fetch(path, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "X-Environment": init.environment ?? "sandbox",
        "Content-Type": "application/json",
        ...(init.key ? { "Idempotency-Key": init.key } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  const readiness = (bearer = secret, companyId: string = scope.companyId, environment?: string) =>
    call(`/v1/issuance-readiness?companyId=${companyId}`, { environment }, bearer);
  let n = 0;
  const post = (bearer = secret, companyId: string = scope.companyId) =>
    call(
      "/v1/issuances",
      { method: "POST", key: `pedido-${++n}`, body: request(companyId) },
      bearer,
    );
  /** A second key of the same project, with its own scopes, companies or state. */
  const extraKey = async (fields: Partial<Omit<Doc<"apiKeys">, "_id" | "_creationTime">>) => {
    const other = syntheticApiKey("c");
    const keyHash = await hashApiKey(other);
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...key } = (await ctx.db.get("apiKeys", scope.keyId))!;
      await ctx.db.insert("apiKeys", { ...key, prefix: "fnfe_extra", ...fields, keyHash });
    });
    return other;
  };
  return { t, scope, secret, call, readiness, post, extraKey };
}

async function answer(response: Response) {
  const body: unknown = await response.json();
  if (response.status >= 400) return `${response.status}:${errorResponse.parse(body).error.code}`;
  return routes.getIssuanceReadiness.output.parse(body).data;
}
async function status(response: Response) {
  if (response.status < 400) return String(response.status);
  return `${response.status}:${errorResponse.parse(await response.json()).error.code}`;
}

describe("sandbox", () => {
  it("pronta: transporte simulado sem validade fiscal e as atividades do perfil, sem segredo", async () => {
    const f = await sandbox();
    const response = await f.readiness();
    expect(response.status).toBe(200);
    // The whole answer: nothing of the vault, the certificate or the company's registration.
    expect(await answer(response)).toEqual({
      companyId: f.scope.companyId,
      environment: "sandbox",
      transport: "simulated",
      fiscalValidity: false,
      ready: true,
      blockers: [],
      profile: {
        version: 1,
        issuerEmailRequired: true,
        issRate: "always",
        invoiceDate: "not-allowed",
        activities: [
          {
            code: softwareLicense.code,
            label: softwareLicense.label,
            cnae: softwareLicense.cnae,
            lc116Item: softwareLicense.lc116Item,
            cTribNac: softwareLicense.cTribNac,
            nbs: softwareLicense.nbs,
            description: null,
          },
        ],
      },
    });
    // Ready means the request goes through with an activity of the list.
    expect(await status(await f.post())).toBe("202");
  });

  it("Simples com e-mail no perfil: issRate só com retenção e issuerEmail opcional", async () => {
    const t = platformTest();
    const f = await sandbox({ profile: false }, t);
    await nfseProfile(t, f.scope, {
      opSimpNac: 3,
      regApTribSN: 1,
      issuerEmail: "fiscal@prestador.example",
      activities: [{ ...softwareLicense, description: "Licença mensal" }],
    });
    const data = await answer(await f.readiness());
    expect(data).toMatchObject({
      ready: true,
      profile: {
        issuerEmailRequired: false,
        issRate: "when-withheld",
        activities: [{ code: "licenca", description: "Licença mensal" }],
      },
    });
    // The rule the reading states is the one the request applies.
    const withRate = await f.call("/v1/issuances", {
      method: "POST",
      key: "simples-com-aliquota",
      body: request(f.scope.companyId),
    });
    expect(await status(withRate)).toBe("400:ISSUANCE_ISS_RATE_NOT_ALLOWED");
    const { issRate: _rate, issuerEmail: _email, ...withoutRate } = request(f.scope.companyId);
    const accepted = await f.call("/v1/issuances", {
      method: "POST",
      key: "simples-sem-aliquota",
      body: withoutRate,
    });
    expect(await status(accepted)).toBe("202");
  });

  it("regime especial na Sefin dispensa alíquota e recusa retenção pela REST", async () => {
    const t = platformTest();
    const f = await sandbox({ profile: false }, t);
    await nfseProfile(t, f.scope, { opSimpNac: 1, regEspTrib: 6 });
    expect(await answer(await f.readiness())).toMatchObject({
      profile: { issRate: "when-withheld" },
    });
    const { issRate, ...body } = request(f.scope.companyId);
    const send = (key: string, extras: object) =>
      f.call("/v1/issuances", { method: "POST", key, body: { ...body, ...extras } });
    expect(await status(await send("especial-aliquota", { issRate }))).toBe(
      "400:ISSUANCE_ISS_RATE_NOT_ALLOWED",
    );
    expect(await status(await send("especial-retencao", { issWithheld: true }))).toBe(
      "400:ISSUANCE_WITHHOLDING_INVALID",
    );
    expect(await status(await send("especial-coerente", {}))).toBe("202");
  });

  it("sem perfil e de demonstração: cada motivo, e o primeiro é a recusa do pedido", async () => {
    const noProfile = await sandbox({ profile: false });
    const missing = await answer(await noProfile.readiness());
    expect(missing).toMatchObject({
      ready: false,
      profile: null,
      blockers: [{ code: "NFSE_PROFILE_REQUIRED", cause: "PROFILE_MISSING" }],
    });
    expect(await status(await noProfile.post())).toBe("409:NFSE_PROFILE_REQUIRED");

    const demo = await sandbox({ kind: "demonstration", profile: false });
    const both = await answer(await demo.readiness());
    expect(both).toMatchObject({
      ready: false,
      blockers: [
        { code: "ISSUANCE_DEMONSTRATION_DENIED", cause: "DEMONSTRATION_COMPANY" },
        { code: "NFSE_PROFILE_REQUIRED", cause: "PROFILE_MISSING" },
      ],
    });
    expect(await status(await demo.post())).toMatch(/:ISSUANCE_DEMONSTRATION_DENIED$/);
    expect(await demo.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
  });

  it("homologação do fisco (producao-restrita) pede o A1, sem validade fiscal", async () => {
    const f = await sandbox();
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "producao-restrita");
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", f.scope.companyId);
    expect(await answer(await f.readiness())).toMatchObject({
      transport: "producao-restrita",
      fiscalValidity: false,
      ready: false,
      blockers: [{ code: "CERTIFICATE_UNAVAILABLE", cause: "CERTIFICATE_MISSING" }],
    });
    expect(await status(await f.post())).toBe("409:CERTIFICATE_UNAVAILABLE");
  });

  it("nega sem escopo, sem a empresa, revogada, expirada, sem concessão, ambiente errado e outra organização, como o pedido", async () => {
    const f = await sandbox();
    // Each key gets from the reading exactly what the request answers it.
    const same = async (
      bearer: string,
      expected: string,
      companyId: string = f.scope.companyId,
    ) => {
      expect(await status(await f.readiness(bearer, companyId))).toBe(expected);
      expect(await status(await f.post(bearer, companyId))).toBe(expected);
    };
    await same(await f.extraKey({ scopes: ["documents:cancel"] }), "403:SCOPE_DENIED");
    await same(await f.extraKey({ scopes: ["documents:read"] }), "403:SCOPE_DENIED");
    await same(await f.extraKey({ companyIds: [], grantEpochs: [] }), "404:NOT_FOUND");
    await same(await f.extraKey({ revokedAt: Date.now() - 1 }), "401:INVALID_API_KEY");
    await same(await f.extraKey({ expiresAt: Date.now() - 1 }), "401:INVALID_API_KEY");
    await same(f.secret, "404:NOT_FOUND", "nao-e-um-id");
    expect(await status(await f.readiness(f.secret, f.scope.companyId, "production"))).toBe(
      "403:ENVIRONMENT_DENIED",
    );
    // The project grant loses documents:issue, then is switched off: the key alone is not enough.
    const grant = await projectGrant(f.t, f.scope.projectId, f.scope.companyId);
    await f.t.run((ctx) =>
      ctx.db.patch("projectCompanies", grant._id, { scopes: ["documents:cancel"] }),
    );
    await same(f.secret, "404:NOT_FOUND");
    await f.t.run((ctx) =>
      ctx.db.patch("projectCompanies", grant._id, { scopes: [...grant.scopes], active: false }),
    );
    await same(f.secret, "404:NOT_FOUND");
    await f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { active: true }));
    expect((await f.readiness()).status).toBe(200);

    // The contract parses the query before the route reads `companyId`: missing, repeated or
    // beside an unknown parameter, the answer is 400 and no reading runs.
    for (const query of [
      "",
      `?companyId=${f.scope.companyId}&companyId=${f.scope.companyId}`,
      `?companyId=${f.scope.companyId}&limit=1`,
    ])
      expect(await status(await f.call(`/v1/issuance-readiness${query}`))).toBe(
        "400:INVALID_REQUEST",
      );

    // Another organization: its key with this company, and this key with its company.
    const other = await sandbox({}, f.t);
    await same(other.secret, "404:NOT_FOUND", f.scope.companyId);
    await same(f.secret, "404:NOT_FOUND", other.scope.companyId);
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
  });

  it("outro projeto da organização sem a empresa concedida não lê a prontidão", async () => {
    const f = await sandbox();
    const secret = syntheticApiKey("c");
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...project } = (await ctx.db.get("projects", f.scope.projectId))!;
      const projectId = await ctx.db.insert("projects", { ...project, externalReference: "outro" });
      const { _id: _k, _creationTime: _kt, ...key } = (await ctx.db.get("apiKeys", f.scope.keyId))!;
      await ctx.db.insert("apiKeys", { ...key, projectId, keyHash: await hashApiKey(secret) });
    });
    expect(await status(await f.readiness(secret))).toBe("404:NOT_FOUND");
    expect(await status(await f.post(secret))).toBe("404:NOT_FOUND");
  });
});

/** Readiness summary (`code/cause` of each blocker, or `OK`) and the request's REST answer. */
async function pair(
  f: Awaited<ReturnType<typeof sandbox>>,
  overrides: Record<string, unknown> = {},
) {
  const read = await answer(await f.readiness());
  const summary =
    typeof read === "string"
      ? read
      : read.ready
        ? "OK"
        : read.blockers.map((b) => `${b.code}/${b.cause}`).join(",");
  const posted = await f.call("/v1/issuances", {
    method: "POST",
    key: `par-${crypto.randomUUID()}`,
    body: request(f.scope.companyId, overrides),
  });
  return [summary, await status(posted)];
}

describe("organização: plano, capacidade e termos", () => {
  /** The capacity policy of the platform switched on (ADR 0012), as `capacity.test.ts` does. */
  const enablePolicy = (t: PlatformTest) =>
    t.run((ctx) =>
      ctx.db.insert("platformPlanSettings", {
        key: "platform",
        enabled: true,
        version: 1,
        filesBytes: 1e12,
        databaseBytes: 1e12,
        freeMonthlyCents: 1e9,
        allocatedFilesBytes: 0,
        allocatedDatabaseBytes: 0,
        allocatedFreeMonthlyCents: 0,
        admissionsUntil: Date.now() + 86400000,
        evidence: "synthetic-capacity-proof",
        updatedAt: Date.now(),
      }),
    );
  const plan = (f: Awaited<ReturnType<typeof sandbox>>, fields: Partial<Doc<"usagePlans">> = {}) =>
    f.t.run(async (ctx) => {
      for (const row of await ctx.db.query("usagePlans").collect())
        await ctx.db.delete("usagePlans", row._id);
      await ctx.db.insert("usagePlans", {
        organizationId: f.scope.organizationId,
        catalogTier: "free",
        name: "Prova sintética",
        startsAt: 0,
        endsAt: null,
        limits: PLATFORM_PLANS.free.limits,
        capacity: PLATFORM_PLANS.free.capacity,
        concurrency: 1,
        version: 1,
        updatedAt: Date.now(),
        ...fields,
      });
    });

  it("com a política de capacidade: plano ausente, fora da vigência e inventário pendente, como o pedido", async () => {
    const f = await sandbox();
    await enablePolicy(f.t);
    // Without a plan, the REST admission already refuses every call of the organization, the
    // reading included: the same answer the request gets.
    expect(await pair(f)).toEqual(["403:SCOPE_DENIED", "403:SCOPE_DENIED"]);
    await plan(f, { endsAt: NOW - 1 });
    expect(await pair(f)).toEqual(["SCOPE_DENIED/PLAN_INACTIVE", "403:SCOPE_DENIED"]);
    await plan(f);
    await f.t.run(async (ctx) => {
      await ensureCapacityReady(ctx, f.scope.organizationId);
      const account = (await ctx.db.query("capacityAccounts").first())!;
      await ctx.db.patch("capacityAccounts", account._id, { ready: false });
    });
    expect(await pair(f)).toEqual(["SCOPE_DENIED/CAPACITY_INVENTORY_REQUIRED", "403:SCOPE_DENIED"]);
    // With the plan and the inventory in order, the reading is ready and the request goes through.
    await f.t.run(async (ctx) => {
      const account = (await ctx.db.query("capacityAccounts").first())!;
      await ctx.db.patch("capacityAccounts", account._id, { ready: true });
    });
    expect(await pair(f)).toEqual(["OK", "202"]);
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toHaveLength(1);
  });

  it("sem a política: plano fora da vigência recusa na reserva da operação, e a leitura diz isso", async () => {
    const f = await sandbox();
    await plan(f, { startsAt: NOW + 86400000 });
    expect(await pair(f)).toEqual(["SCOPE_DENIED/PLAN_INACTIVE", "403:SCOPE_DENIED"]);
    await plan(f, { endsAt: NOW - 1 });
    // Without a profile as well: the profile comes first, as in the request.
    const profile = (await f.t.run((ctx) => ctx.db.query("nfseProfiles").first()))!;
    await f.t.run((ctx) => ctx.db.delete("nfseProfiles", profile._id));
    expect(await pair(f)).toEqual([
      "NFSE_PROFILE_REQUIRED/PROFILE_MISSING,SCOPE_DENIED/PLAN_INACTIVE",
      "409:NFSE_PROFILE_REQUIRED",
    ]);
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
  });

  it("organização arquivada: a leitura recusa como o pedido", async () => {
    const f = await sandbox();
    await f.t.run((ctx) =>
      ctx.db.insert("coldArchiveRuns", {
        organizationId: f.scope.organizationId,
        key: "synthetic-cold",
        version: 1,
        state: "frozen",
        reason: "free_inactive",
        noticeAt: 0,
        eligibleAt: 0,
        retainUntil: NOW + 86400000,
        createdAt: 0,
        updatedAt: 0,
        phase: 0,
        cursor: null,
        rows: 0,
        files: 0,
        bytes: 0,
        digest: "",
      }),
    );
    const [reading, posted] = await pair(f);
    expect(reading).toBe(posted);
    expect(reading).toMatch(/^4\d\d:/);
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
  });

  it("empresa arquivada: é o primeiro motivo e a recusa do pedido, que não reserva nada (#1040)", async () => {
    const f = await sandbox({ profile: false });
    await archiveCompany(f.t, f.scope.companyId);
    expect(await pair(f)).toEqual([
      "COMPANY_ARCHIVED/COMPANY_ARCHIVED,NFSE_PROFILE_REQUIRED/PROFILE_MISSING",
      "409:COMPANY_ARCHIVED",
    ]);
    expect(await f.t.run((ctx) => ctx.db.query("operations").collect())).toEqual([]);
  });

  it("empresa arquivada: a chave usada por outra empresa ou ambiente não muda a recusa (#1040)", async () => {
    const f = await sandbox();
    const sibling = await siblingCompany(f.t, f.scope);
    const ask = async (companyId: string, key: string) =>
      status(await f.call("/v1/issuances", { method: "POST", key, body: request(companyId) }));
    expect(await ask(f.scope.companyId, "compartilhada")).toBe("202");
    // Active, the project's key already names another request.
    expect(await ask(sibling, "compartilhada")).toBe("409:IDEMPOTENCY_CONFLICT");
    await archiveCompany(f.t, sibling);
    expect(await ask(sibling, "compartilhada")).toBe("409:COMPANY_ARCHIVED");
    expect(await ask(sibling, "nunca-usada")).toBe("409:COMPANY_ARCHIVED");
    // Its own request is still a repetition; the same key in another environment is not.
    await archiveCompany(f.t, f.scope.companyId);
    expect(await ask(f.scope.companyId, "compartilhada")).toBe("202");
    await f.t.run(async (ctx) => {
      const [op] = await ctx.db.query("operations").collect();
      await ctx.db.patch("operations", op!._id, { environment: "production" });
    });
    expect(await ask(f.scope.companyId, "compartilhada")).toBe("409:COMPANY_ARCHIVED");
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toHaveLength(1);
  });

  it("empresa arquivada: a emissão pausada antes do envio não é retomada (#1040)", async () => {
    const f = await sandbox();
    expect(await status(await f.post())).toBe("202");
    const operation = () =>
      f.t.run(async (ctx) => (await ctx.db.query("operations").collect())[0]!);
    const control = async (action: "pause" | "retry") => {
      const { _id, generation } = await operation();
      return status(
        await f.call(`/v1/operations/${_id}/${action}`, {
          method: "POST",
          body: { expectedGeneration: generation },
        }),
      );
    };
    expect(await control("pause")).toBe("200");
    await archiveCompany(f.t, f.scope.companyId);
    const paused = await operation();
    expect(await control("retry")).toBe("409:COMPANY_ARCHIVED");
    expect(await operation()).toEqual(paused);
  });

  it("termos de uso em vigor sem aceite: a leitura e o pedido recusam", async () => {
    const f = await sandbox();
    // A synthetic version in the console since long before today, past its notice, and an
    // organization that never accepted it.
    terms.archive = { "termos-de-uso-sintetico": { sha256: "a".repeat(64), since: "2026-01-01" } };
    terms.version = "termos-de-uso-sintetico";
    try {
      expect(await pair(f)).toEqual(["SCOPE_DENIED/TERMS_OF_USE_REQUIRED", "403:SCOPE_DENIED"]);
      expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
    } finally {
      terms.version = null;
      terms.archive = {};
    }
    expect(await pair(f)).toEqual(["OK", "202"]);
  });
});

describe("município sem adesão ao Emissor Nacional (#814)", () => {
  /** The ADN answer for the profile's municipality, read `age` ago (simulated: world `producao`). */
  const adhesion = (f: Awaited<ReturnType<typeof sandbox>>, emissorNacional: number, age = 0) =>
    f.t.run(async (ctx) => {
      for (const row of await ctx.db.query("municipalAdhesions").collect())
        await ctx.db.delete("municipalAdhesions", row._id);
      await ctx.db.insert("municipalAdhesions", {
        world: "producao",
        municipalityCode: "3547809",
        emissorNacional,
        readAt: NOW - age,
        attemptedAt: NOW - age,
        outcome: "200",
      });
    });

  it("não optante com leitura recente sem adesão: a leitura e o pedido recusam, antes do número", async () => {
    const f = await sandbox();
    await adhesion(f, 0);
    expect(await pair(f)).toEqual([
      "NFSE_ROUTE_UNSUPPORTED/MUNICIPALITY_NOT_ADHERENT",
      "409:NFSE_ROUTE_UNSUPPORTED",
    ]);
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
    // A read older than 24 hours decides nothing, and neither does an adherent municipality.
    await adhesion(f, 0, 86400000 + 1);
    expect(await pair(f)).toEqual(["OK", "202"]);
    await adhesion(f, 1);
    expect(await pair(f)).toEqual(["OK", "202"]);
  });

  it("Simples Nacional não é retido pela adesão", async () => {
    const t = platformTest();
    const f = await sandbox({ profile: false }, t);
    await nfseProfile(t, f.scope, { opSimpNac: 3, regApTribSN: 1 });
    await adhesion(f, 0);
    expect(await answer(await f.readiness())).toMatchObject({ ready: true, blockers: [] });
  });
});

describe("perfil: invoiceDate pela regra de câmbio", () => {
  const exportRequest = (companyId: string, invoiceDate?: string) => {
    const { issRate: _rate, ...base } = request(companyId);
    return {
      ...base,
      market: "export",
      ...(invoiceDate ? { invoiceDate } : {}),
      taker: {
        kind: "foreign",
        nifAbsence: 2,
        name: "Synthetic Buyer Inc.",
        address: {
          country: "US",
          city: "New York",
          postalCode: "10001",
          state: "NY",
          street: "Synthetic Avenue",
          number: "100",
          district: "N/A",
        },
      },
      amount: { currency: "USD", value: "100.00" },
    };
  };
  const exportPost = (f: Awaited<ReturnType<typeof sandbox>>, invoiceDate?: string) =>
    f.call("/v1/issuances", {
      method: "POST",
      key: `exportacao-${crypto.randomUUID()}`,
      body: exportRequest(f.scope.companyId, invoiceDate),
    });

  it("data da fatura: a leitura diz required-on-export e a exportação sem ela é recusada", async () => {
    const t = platformTest();
    const f = await sandbox({ profile: false }, t);
    await nfseProfile(t, f.scope, {
      exchangeRule: { quote: "sale", rounding: "half-up", reference: "invoice" },
    });
    expect(await answer(await f.readiness())).toMatchObject({
      ready: true,
      profile: { invoiceDate: "required-on-export" },
    });
    expect(await status(await exportPost(f))).toBe("400:ISSUANCE_INVOICE_DATE_REQUIRED");
  });

  it("data da emissão (padrão): a leitura diz not-allowed e a exportação com a data é recusada", async () => {
    const f = await sandbox();
    expect(await answer(await f.readiness())).toMatchObject({
      profile: { invoiceDate: "not-allowed" },
    });
    expect(await status(await exportPost(f, "2026-10-01"))).toBe(
      "400:ISSUANCE_INVOICE_DATE_NOT_ALLOWED",
    );
  });
});

describe("produção no site", () => {
  /** The release fixture: company with profile, active A1 and a production key, on the site. */
  async function released() {
    stub(loopback);
    const f = await productionFixture();
    const keyHash = (await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId)))!.keyHash;
    f.onProduction();
    const readiness = () =>
      f.t
        .query(internal.issuanceRest.readiness, {
          keyHash,
          environment: "production",
          company: f.scope.companyId,
          now: Date.now(),
        })
        .then((text) => routes.getIssuanceReadiness.output.shape.data.parse(JSON.parse(text)));
    let n = 0;
    /** The reading's first blocker against the request's own answer, in the same state. */
    const both = async () => {
      const read = await readiness().then(
        (data) => (data.ready ? "OK" : data.blockers.map((b) => `${b.code}/${b.cause}`).join(",")),
        (error: unknown) => publicError(error).error.code,
      );
      // The request's refusal as the REST answers it, the vocabulary of `blockers[].code`.
      const posted = await f.request(`paridade-${++n}`).then(
        () => "OK",
        (error: unknown) => publicError(error).error.code,
      );
      return [read, posted];
    };
    const plan = (tier: "free" | "essential", expectedVersion: number) =>
      f.t.mutation(internal.usage.assignPlan, {
        organizationId: f.scope.organizationId,
        name: PLATFORM_PLANS[tier].name,
        startsAt: 0,
        endsAt: null,
        limits: PLATFORM_PLANS[tier].limits,
        concurrency: 1,
        actor: "test",
        reason: "plano do catálogo",
        expectedVersion,
      });
    return { ...f, readiness, both, plan };
  }
  type Released = Awaited<ReturnType<typeof released>>;
  const certificate = (f: ProductionFixture) =>
    f.t.run(async (ctx) => (await ctx.db.query("certificateHeads").first())!);

  it("pronta com a liberação: transporte de produção com validade fiscal", async () => {
    const f = await released();
    await f.gate(true);
    expect(await f.readiness()).toMatchObject({
      environment: "production",
      transport: "producao",
      fiscalValidity: true,
      ready: true,
      blockers: [],
    });
    expect(await f.both()).toEqual(["OK", "OK"]);
  });

  it("CNPJ com letras é recusado no prestador e no tomador, sem operação nem número (#1374)", async () => {
    const f = await released();
    await f.gate(true);
    const refusal = (key: string, overrides = {}) =>
      f.request(key, overrides).then(
        () => null,
        (error: unknown) => publicError(error),
      );
    // The company's CNPJ is numeric: the reading does not see the taker, the request does.
    expect((await f.readiness()).ready).toBe(true);
    expect(
      await refusal("tomador", { taker: { ...nationalTaker, document: "12.ABC.345/0001-88" } }),
    ).toMatchObject({
      status: 409,
      error: {
        code: "NFSE_ROUTE_UNSUPPORTED",
        field: "taker.document",
        message: expect.stringMatching(/só aceita CNPJ numérico.*tomador/),
      },
    });
    await f.t.run((ctx) =>
      ctx.db.patch("companies", f.scope.companyId, { cnpj: "12ABC345000188" }),
    );
    expect(await f.both()).toEqual([
      "NFSE_ROUTE_UNSUPPORTED/ISSUER_CNPJ_UNSUPPORTED",
      "NFSE_ROUTE_UNSUPPORTED",
    ]);
    expect(await refusal("prestador")).toMatchObject({
      status: 409,
      error: { message: expect.stringMatching(/só aceita CNPJ numérico.*prestador/) },
    });
    expect(await f.rows()).toMatchObject({ issuances: [], operations: [], numbers: [] });
  });

  it("cada motivo de produção é o mesmo que o pedido recusa, antes de reservar número", async () => {
    const f: Released = await released();
    // Never released: production does not exist for the company's issuance, for either.
    expect(await f.both()).toEqual(["NOT_FOUND", "NOT_FOUND"]);
    await f.gate(false);
    expect(await f.both()).toEqual([
      "ISSUANCE_PRODUCTION_DISABLED/PRODUCTION_NOT_RELEASED",
      "ISSUANCE_PRODUCTION_DISABLED",
    ]);
    await f.gate("blocked");
    expect(await f.both()).toEqual([
      "ISSUANCE_PRODUCTION_DISABLED/PRODUCTION_BLOCKED",
      "ISSUANCE_PRODUCTION_DISABLED",
    ]);
    await f.gate(true);
    f.onProduction(null);
    expect(await f.both()).toEqual([
      "ISSUANCE_PRODUCTION_DISABLED/FISCAL_ISSUANCE_DISABLED",
      "ISSUANCE_PRODUCTION_DISABLED",
    ]);
    f.onProduction();
    // The Sandbox plan keeps production out (#708).
    await f.plan("free", 0);
    expect(await f.both()).toEqual(["SCOPE_DENIED/PLAN_WITHOUT_PRODUCTION", "SCOPE_DENIED"]);
    await f.plan("essential", 1);
    // Without the profile, then without the active A1: both are listed, the profile first.
    const head = await certificate(f);
    const profile = (await f.t.run((ctx) => ctx.db.query("nfseProfiles").first()))!;
    await f.t.run(async (ctx) => {
      await ctx.db.delete("nfseProfiles", profile._id);
      await ctx.db.patch("certificateHeads", head._id, { activeId: undefined });
    });
    expect(await f.both()).toEqual([
      "NFSE_PROFILE_REQUIRED/PROFILE_MISSING,CERTIFICATE_UNAVAILABLE/CERTIFICATE_MISSING",
      "NFSE_PROFILE_REQUIRED",
    ]);
    const { _id, _creationTime, ...fields } = profile;
    await f.t.run((ctx) => ctx.db.insert("nfseProfiles", fields));
    expect(await f.both()).toEqual([
      "CERTIFICATE_UNAVAILABLE/CERTIFICATE_MISSING",
      "CERTIFICATE_UNAVAILABLE",
    ]);
    // The A1 back, past its validity: expired at the moment of the call.
    const cert = (await f.t.run((ctx) => ctx.db.get("certificates", head.activeId!)))!;
    await f.t.run(async (ctx) => {
      await ctx.db.patch("certificateHeads", head._id, { activeId: head.activeId });
      await ctx.db.patch("certificates", cert._id, {
        metadata: { ...cert.metadata!, notAfter: NOW - 1 },
      });
    });
    expect(await f.both()).toEqual([
      "CERTIFICATE_UNAVAILABLE/CERTIFICATE_EXPIRED",
      "CERTIFICATE_UNAVAILABLE",
    ]);
    // Past its date but also revoked, or without its envelope: unusable, not merely expired.
    const past = { ...cert.metadata!, notAfter: NOW - 1 };
    for (const fields of [
      { state: "revoked" as const, metadata: past },
      { envelope: undefined, metadata: past },
    ]) {
      await f.t.run(async (ctx) => {
        const { _id, _creationTime, ...original } = cert;
        await ctx.db.replace("certificates", cert._id, { ...original, ...fields });
      });
      expect(await f.both()).toEqual([
        "CERTIFICATE_UNAVAILABLE/CERTIFICATE_UNUSABLE",
        "CERTIFICATE_UNAVAILABLE",
      ]);
    }
    // Without its envelope in the vault, the A1 cannot be used either.
    await f.t.run((ctx) =>
      ctx.db.patch("certificates", cert._id, { metadata: cert.metadata, envelope: undefined }),
    );
    expect(await f.both()).toEqual([
      "CERTIFICATE_UNAVAILABLE/CERTIFICATE_UNUSABLE",
      "CERTIFICATE_UNAVAILABLE",
    ]);
    const rows = await f.rows();
    expect(rows.issuances).toEqual([]);
    expect(rows.numbers).toEqual([]);
  });

  it("pronta em produção liberada pela REST, com X-Environment: production e o pedido do Worker", async () => {
    const f = await released();
    await f.gate(true);
    // A key of its own, so the test knows the secret; the request is signed like the Worker's.
    const secret = syntheticApiKey("d");
    const keyHash = await hashApiKey(secret);
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { keyHash }));
    const site = `https://${NAMED}.convex.site`;
    const call = async (path: string, method = "GET", body?: unknown, key?: string) =>
      f.t.fetch(path, {
        method,
        headers: {
          ...(await signApiRequest(
            { method, url: site + path },
            "203.0.113.9",
            production.AUTH_PROXY_SECRET,
          )),
          Authorization: `Bearer ${secret}`,
          "X-Environment": "production",
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    const path = `/v1/issuance-readiness?companyId=${f.scope.companyId}`;
    const read = await call(path);
    expect(read.status).toBe(200);
    expect(await answer(read)).toMatchObject({
      companyId: f.scope.companyId,
      environment: "production",
      transport: "producao",
      fiscalValidity: true,
      ready: true,
      blockers: [],
      profile: { activities: [{ code: "licenca" }] },
    });
    // Ready, and the request with the same key and headers is accepted for the Sefin Nacional.
    const posted = await call("/v1/issuances", "POST", request(f.scope.companyId), "http-pronta");
    expect(await status(posted)).toBe("202");
    // Withdrawn: the same call answers the refusal, and the request the same code.
    await f.gate(false);
    expect(await answer(await call(path))).toMatchObject({
      ready: false,
      blockers: [{ code: "ISSUANCE_PRODUCTION_DISABLED", cause: "PRODUCTION_NOT_RELEASED" }],
    });
    const refused = await call(
      "/v1/issuances",
      "POST",
      request(f.scope.companyId),
      "http-retirada",
    );
    expect(await status(refused)).toBe("403:ISSUANCE_PRODUCTION_DISABLED");
  });
});
