import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { requirePlatformEnvironment } from "./environment";
import { environmentServed } from "./lib/environmentAccess";
import { ISSUANCE_TERMS_SHA256, ISSUANCE_TERMS_VERSION } from "./lib/issuanceTerms";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import {
  SYNTHETIC_ISSUER_CNPJ,
  archiveCompany,
  loginAgain,
  person,
  stubBuildSha,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import {
  NOW,
  authority,
  code,
  fixture,
  production,
  stub,
  target50,
  type Fixture,
} from "../../tests/helpers/issuanceProduction";

/**
 * ADR 0013: the real NFS-e issuance lives on the site, released per company by its owner or admin
 * in the console, with the terms; Freecorps only withdraws and blocks it in an emergency, or
 * lifts the block. Synthetic companies, keys and certificates; the Sefin is replaced, nothing
 * here reaches a tax authority.
 */
stubBuildSha("a".repeat(40));

const loopbackUrls = { siteUrl: "http://localhost:5211", convexSiteUrl: "http://127.0.0.1:3271" };
usePlatformEnvironment({ ...loopbackUrls, secret: "synthetic-issuance-fiscal", now: NOW });
/** Back to the loopback stack, where the fixtures are built, after a test served the site. */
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
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const operator = {
  operator: "ana-freecorps",
  reason: "Emergência sintética da emissão",
  runId: "4242",
  runAttempt: 1,
};

/** The issuance fixture, plus a manager of the company and the release calls. */
async function released(options: { role?: "owner" | "admin" | "operator" | "viewer" } = {}) {
  stub(loopback);
  const f = await fixture();
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  const member = await person(f.t, ids.organizationId, options.role ?? "owner", {
    companyId: ids.companyId,
  });
  // Built on the loopback stack, then served by the site with the real issuance switched on.
  f.onProduction();
  const enable = (terms = ISSUANCE_TERMS_VERSION) =>
    member.mutation(api.issuanceFiscal.enable, { ...ids, terms });
  const disable = () => member.mutation(api.issuanceFiscal.disable, ids);
  const status = () => member.query(api.issuanceFiscal.status, ids);
  const freecorps = (kind: "emergency_withdraw" | "unblock", extra: Record<string, unknown> = {}) =>
    f.t.mutation(internal.issuanceFiscal.set, { ...ids, kind, ...operator, ...extra });
  /** A production key created again after the release, as the console asks. */
  const newKey = () =>
    f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: null }));
  const history = () =>
    f.t.run(async (ctx) => ({
      events: await ctx.db.query("issuanceGateEvents").collect(),
      gates: await ctx.db.query("issuanceGates").collect(),
      audit: (await ctx.db.query("operationalAudit").collect())
        .filter((row) => row.action.startsWith("issuance.fiscal_"))
        .map((row) => `${row.action}:${row.actor}`),
    }));
  const served = (purpose: "documents:issue" | "documents:read" | "connections:write") =>
    f.t.run(async (ctx) =>
      environmentServed(
        ctx,
        (await ctx.db.get("companies", ids.companyId))!,
        "production",
        purpose,
      ),
    );
  return { ...f, ids, member, enable, disable, status, freecorps, newKey, history, served };
}

/** Issues in production through the real path, the Sefin replaced. */
async function issue(f: Fixture, key: string) {
  const fake = authority(f);
  const accepted = await f.request(key);
  fake.track(accepted.issuance.id);
  await f.drive(accepted.issuance.operationId);
  vi.restoreAllMocks();
  return accepted.issuance;
}

describe("perfil", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("o site liga a emissão real só com FNFE_ISSUANCE_FISCAL=enabled, nunca na validação", () => {
    stub(production);
    expect(requirePlatformEnvironment().issuanceFiscal).toBe("enabled");
    for (const value of ["", "disabled", "production", undefined]) {
      stub({ ...production, FNFE_ISSUANCE_FISCAL: value });
      expect(requirePlatformEnvironment().issuanceFiscal, String(value)).toBe("disabled");
    }
    vi.unstubAllEnvs();
    stub({
      APP_ENV: "validation",
      PRODUCT_ENV: "sandbox",
      FISCAL_ENV: "disabled",
      FNFE_CRONS: "off",
      WEBHOOK_MODE: "disabled",
      EMAIL_MODE: "disabled",
      SITE_URL: "https://freecorpsnfe-validation.freecorps.workers.dev",
      CONVEX_CLOUD_URL: "https://modest-seal-118.convex.cloud",
      FNFE_ISSUANCE_FISCAL: "enabled",
    });
    expect(requirePlatformEnvironment().issuanceFiscal).toBe("disabled");
    // Nor the developer's loopback stack, whatever the variable says.
    vi.unstubAllEnvs();
    stub({ ...loopback, PRODUCT_ENV: "sandbox", FISCAL_ENV: "disabled", FNFE_CRONS: "off" });
    vi.stubEnv("BETTER_AUTH_SECRET", "synthetic-issuance-fiscal");
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "enabled");
    expect(requirePlatformEnvironment().issuanceFiscal).toBe("disabled");
  });

  it("recusa as variáveis do deployment fiscal separado, mesmo vazias", () => {
    for (const name of ["FNFE_ISSUANCE_ENV", "FNFE_NFSE_PRODUCTION_COMPANIES"])
      for (const value of ["", "production"]) {
        vi.unstubAllEnvs();
        stub({ ...production, [name]: value });
        expect(() => requirePlatformEnvironment(), `${name}=${value}`).toThrow(name);
      }
  });
});

describe("liberação pelo console", () => {
  it("liberar pede login recente; sem ele nada muda e o operador segue recusado pelo papel", async () => {
    const f = await released();
    const operator = await released({ role: "operator" });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await expect(f.enable()).rejects.toThrow("RECENT_LOGIN_REQUIRED");
    await expect(operator.enable()).rejects.toThrow("SCOPE_DENIED");
    expect(await f.status()).toMatchObject({ state: "none" });
    expect((await f.history()).events).toEqual([]);
    const userId = (await f.t.run((ctx) => ctx.db.get("memberships", f.member.membershipId)))!
      .authUserId;
    const again = await loginAgain(f.t, userId);
    expect(
      await again.mutation(api.issuanceFiscal.enable, { ...f.ids, terms: ISSUANCE_TERMS_VERSION }),
    ).toMatchObject({ version: 1 });
  });

  it("o proprietário libera com os termos: histórico, estado, auditoria e chaves revogadas", async () => {
    const f = await released();
    expect(await f.status()).toMatchObject({
      available: true,
      state: "none",
      canManage: true,
      requirements: { declared: true, certificate: true, profile: true },
      terms: ISSUANCE_TERMS_VERSION,
      acceptedTerms: null,
    });
    expect(await f.served("documents:issue")).toBe(false);
    expect(await f.enable()).toEqual({ version: 1, revokedKeys: 1 });
    const { events, gates, audit } = await f.history();
    expect(events).toEqual([
      expect.objectContaining({
        kind: "console_release",
        production: true,
        blocked: false,
        membershipId: f.member.membershipId,
        terms: ISSUANCE_TERMS_VERSION,
        termsSha256: ISSUANCE_TERMS_SHA256,
        revokedKeys: 1,
      }),
    ]);
    expect(gates).toEqual([
      expect.objectContaining({
        production: true,
        releasedBefore: true,
        blocked: false,
        actor: `member:${f.member.membershipId}`,
        eventId: events[0]!._id,
      }),
    ]);
    expect(audit).toEqual([`issuance.fiscal_released:member:${f.member.membershipId}`]);
    // The key that existed before the release stopped working; a new one is needed.
    expect(await code(f.request("chave-antiga"))).toBe("INVALID_API_KEY");
    expect(await f.status()).toMatchObject({
      state: "released",
      acceptedTerms: { version: ISSUANCE_TERMS_VERSION, acceptedBy: "Pessoa sintética" },
    });
    expect(await f.served("documents:issue")).toBe(true);
    // The issuance release never opens the capture in production.
    expect(await f.served("connections:write")).toBe(false);
  });

  it("mantém as chaves de produção sem escopo de emissão", async () => {
    const f = await released();
    await f.t.run((ctx) =>
      ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["companies:read", "documents:read"] }),
    );
    expect(await f.enable()).toMatchObject({ revokedKeys: 0 });
    expect((await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId)))!.revokedAt).toBeNull();
  });

  it("recusa quem não administra, termos errados, a chave geral desligada e liberação repetida", async () => {
    for (const role of ["operator", "viewer"] as const) {
      const f = await released({ role });
      expect(await code(f.enable()), role).toBe("SCOPE_DENIED");
      expect(await f.status()).toMatchObject({ canManage: false });
    }
    const f = await released({ role: "admin" });
    expect(await code(f.enable("emissao-fiscal-antiga"))).toBe("ISSUANCE_RELEASE_TERMS_REQUIRED");
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "disabled");
    expect(await code(f.enable())).toBe("ISSUANCE_RELEASE_UNAVAILABLE");
    expect(await f.status()).toMatchObject({ available: false });
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "enabled");
    await f.enable();
    expect(await code(f.enable())).toBe("ISSUANCE_RELEASE_ALREADY_RELEASED");
    expect((await f.history()).events).toHaveLength(1);
  });

  it("exige empresa declarada, A1 próprio e perfil NFS-e", async () => {
    const noCertificate = await released();
    await noCertificate.t.run(async (ctx) => {
      const head = (await ctx.db.query("certificateHeads").first())!;
      await ctx.db.patch("certificateHeads", head._id, { activeId: undefined });
    });
    expect(await code(noCertificate.enable())).toBe("ISSUANCE_RELEASE_CERTIFICATE_REQUIRED");

    const foreign = await released();
    await foreign.t.run(async (ctx) => {
      const cert = (await ctx.db.query("certificates").first())!;
      await ctx.db.patch("certificates", cert._id, {
        metadata: { ...cert.metadata!, cnpj: "99888777000166" },
      });
    });
    expect(await code(foreign.enable())).toBe("ISSUANCE_RELEASE_CERTIFICATE_REQUIRED");

    const noProfile = await released();
    await noProfile.t.run(async (ctx) => {
      for (const row of await ctx.db.query("nfseProfiles").collect())
        await ctx.db.delete("nfseProfiles", row._id);
    });
    expect(await code(noProfile.enable())).toBe("NFSE_PROFILE_REQUIRED");
    expect(await noProfile.status()).toMatchObject({ requirements: { profile: false } });

    const demonstration = await released();
    await demonstration.t.run((ctx) =>
      ctx.db.patch("companies", demonstration.ids.companyId, { kind: "demonstration" }),
    );
    expect(await code(demonstration.enable())).toBe("ISSUANCE_DEMONSTRATION_DENIED");

    for (const f of [noCertificate, foreign, noProfile, demonstration])
      expect((await f.history()).events).toEqual([]);
  });

  it("documents.served responde o que a lista de Produção aceita: nunca liberada, liberada, retirada, bloqueada e cortada (#1131)", async () => {
    const f = await released();
    const viewer = await person(f.t, f.ids.organizationId, "viewer", {
      companyId: f.ids.companyId,
    });
    const where = { ...f.ids, environment: "production" as const };
    /** O que a tela pergunta e o que o servidor faz com a lista e com os recusados. */
    const answers = async (client = viewer) => ({
      served: await client.query(api.documents.served, where),
      list: await code(client.query(api.documents.list, { ...where, cursor: null, limit: 10 })),
      refused: await code(client.query(api.documents.unclassifiedCount, where)),
    });
    const open = { served: true, list: "OK", refused: "OK" };
    expect(await answers()).toEqual({ served: false, list: "NOT_FOUND", refused: "NOT_FOUND" });
    expect(await viewer.query(api.documents.served, { ...where, environment: "sandbox" })).toBe(
      true,
    );
    await f.enable();
    expect(await answers()).toEqual(open);
    await f.disable();
    expect(await answers()).toEqual(open);
    await f.gate("blocked");
    expect(await answers()).toEqual(open);
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "disabled");
    expect(await answers()).toEqual(open);
    // Sem concessão da empresa, ou de fora da organização, nem o estado aparece.
    const ungranted = await person(f.t, f.ids.organizationId, "viewer");
    expect(await code(ungranted.query(api.documents.served, where))).toBe("NOT_FOUND");
    const otherOrganization = await f.t.run((ctx) =>
      ctx.db.insert("organizations", {
        name: "Outra organização sintética",
        slug: `outra-${crypto.randomUUID()}`,
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const outsider = await person(f.t, otherOrganization, "owner");
    expect(await code(outsider.query(api.documents.served, where))).toBe("ACCESS_DENIED");
    expect(
      await code(
        outsider.query(api.documents.served, { ...where, organizationId: otherOrganization }),
      ),
    ).toBe("NOT_FOUND");
    await f.t.run((ctx) =>
      ctx.db.patch("companies", f.ids.companyId, { kind: "demonstration" as const }),
    );
    expect(await answers()).toEqual({ served: false, list: "NOT_FOUND", refused: "NOT_FOUND" });
  });

  it("uma pessoa de outra organização não vê nem libera a empresa", async () => {
    const f = await released();
    const otherOrganization = await f.t.run((ctx) =>
      ctx.db.insert("organizations", {
        name: "Outra organização sintética",
        slug: `outra-${crypto.randomUUID()}`,
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const outsider = await person(f.t, otherOrganization, "owner");
    // Its own organization, the other company: nothing found.
    expect(
      await code(
        outsider.mutation(api.issuanceFiscal.enable, {
          organizationId: otherOrganization,
          companyId: f.ids.companyId,
          terms: ISSUANCE_TERMS_VERSION,
        }),
      ),
    ).toBe("NOT_FOUND");
    // The other organization: not a member.
    expect(
      await code(
        outsider.mutation(api.issuanceFiscal.enable, { ...f.ids, terms: ISSUANCE_TERMS_VERSION }),
      ),
    ).toBe("ACCESS_DENIED");
    expect(await code(outsider.query(api.issuanceFiscal.status, f.ids))).toBe("ACCESS_DENIED");
    expect((await f.history()).events).toEqual([]);
  });
});

describe("liberação de empresa arquivada (#1040)", () => {
  it("ninguém a libera, o papel é conferido antes, e retirar e cortar continuam possíveis", async () => {
    const operatorRole = await released({ role: "operator" });
    await archiveCompany(operatorRole.t, operatorRole.ids.companyId);
    expect(await code(operatorRole.enable())).toBe("SCOPE_DENIED");
    const f = await released();
    await archiveCompany(f.t, f.ids.companyId);
    expect(await code(f.enable())).toBe("COMPANY_ARCHIVED");
    expect((await f.history()).events).toEqual([]);
    const reactivate = () =>
      f.t.run((ctx) => ctx.db.patch("companies", f.ids.companyId, { archivedAt: undefined }));
    await reactivate();
    expect(await code(f.enable())).toBe("OK");
    await archiveCompany(f.t, f.ids.companyId);
    expect(await code(f.disable())).toBe("OK");
    expect((await f.status()).state).toBe("withdrawn");
    expect(await code(f.enable())).toBe("COMPANY_ARCHIVED");
    expect(await f.freecorps("emergency_withdraw")).toMatchObject({ blocked: true });
    expect(await f.freecorps("unblock")).toMatchObject({ production: false, blocked: false });
  });
});

describe("emissão, retirada e emergência", () => {
  it("liberada, emite em produção; retirada, só cancela", async () => {
    const f = await released();
    expect(await code(f.request("antes-da-liberacao"))).toBe("NOT_FOUND");
    await f.enable();
    await f.newKey();
    const issuance = await issue(f, "primeira-nota-real");
    expect(await f.issuanceRow(issuance.id)).toMatchObject({
      environment: "production",
      transport: "producao",
      state: "authorized",
    });
    expect((await f.rows()).uses).toContain("nfse-production:success");
    // The DPS went to the production environment of the Sefin (tpAmb 1).
    expect(await f.dpsOf(issuance.id)).toContain("<tpAmb>1</tpAmb>");

    expect(await f.disable()).toMatchObject({ version: 2 });
    expect(await f.status()).toMatchObject({ state: "withdrawn", acceptedTerms: null });
    expect(await code(f.request("depois-da-retirada"))).toBe("ISSUANCE_PRODUCTION_DISABLED");
    // The invoice already issued stays readable and cancellable.
    expect(await f.served("documents:read")).toBe(true);
    const fake = authority(f);
    fake.track(issuance.id);
    await f.cancel("cancela-depois-da-retirada", issuance.id);
    const [cancellation] = (await f.rows()).cancellations;
    expect(await f.drive(cancellation!.operationId)).toMatchObject({ state: "succeeded" });
    expect(await f.issuanceRow(issuance.id)).toMatchObject({ state: "cancelled" });
    expect((await f.history()).audit).toEqual([
      `issuance.fiscal_released:member:${f.member.membershipId}`,
      `issuance.fiscal_withdrawn:member:${f.member.membershipId}`,
    ]);
    expect(await code(f.disable())).toBe("ISSUANCE_RELEASE_NOT_RELEASED");
  });

  it("arquivada com a liberação retirada: a recusa diz o arquivamento, e a nota ainda se cancela (#1040)", async () => {
    const f = await released();
    await f.enable();
    await f.newKey();
    const issuance = await issue(f, "antes-de-arquivar");
    await f.disable();
    await archiveCompany(f.t, f.ids.companyId);
    expect(await code(f.request("depois-de-arquivar"))).toBe("COMPANY_ARCHIVED");
    const fake = authority(f);
    fake.track(issuance.id);
    await f.cancel("cancela-arquivada", issuance.id);
    const [cancellation] = (await f.rows()).cancellations;
    expect(await f.drive(cancellation!.operationId)).toMatchObject({ state: "succeeded" });
  });

  it("no plano Sandbox, a empresa liberada não emite em produção até ter um plano pago (#708)", async () => {
    const f = await released();
    await f.enable();
    await f.newKey();
    const assign = (tier: "free" | "essential", expectedVersion: number) =>
      f.t.mutation(internal.usage.assignPlan, {
        organizationId: f.ids.organizationId,
        name: PLATFORM_PLANS[tier].name,
        startsAt: 0,
        endsAt: null,
        limits: PLATFORM_PLANS[tier].limits,
        concurrency: 1,
        actor: "test",
        reason: "plano do catálogo",
        expectedVersion,
      });
    await assign("free", 0);
    expect(await code(f.request("no-sandbox"))).toBe("PLAN_REQUIRED");
    expect((await f.rows()).issuances).toEqual([]);
    await assign("essential", 1);
    const issuance = await issue(f, "no-essencial");
    expect(await f.issuanceRow(issuance.id)).toMatchObject({
      environment: "production",
      state: "authorized",
    });
  });

  it("a chave geral desligada corta tudo, até o cancelamento", async () => {
    const f = await released();
    await f.enable();
    await f.newKey();
    const issuance = await issue(f, "nota-antes-do-corte");
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", undefined);
    expect(await f.status()).toMatchObject({ state: "cut", available: false });
    expect(await code(f.request("nota-no-corte"))).toBe("ISSUANCE_PRODUCTION_DISABLED");
    expect(await code(f.cancel("cancela-no-corte", issuance.id))).toBe(
      "ISSUANCE_PRODUCTION_DISABLED",
    );
    // What was issued stays readable.
    expect(await f.served("documents:read")).toBe(true);
  });

  it("a emergência da Freecorps retira e bloqueia; o desbloqueio não libera nada", async () => {
    const f = await released();
    await f.enable();
    await f.newKey();
    const issuance = await issue(f, "nota-antes-da-emergencia");
    // The console offers "Cancelar" only while the server would accept it.
    const canCancel = async () =>
      (
        await f.member.query(api.issuanceConsole.detail, {
          organizationId: f.ids.organizationId,
          companyId: f.ids.companyId,
          environment: "production",
          issuanceId: issuance.id,
        })
      ).canCancel;
    expect(await canCancel()).toBe(true);
    expect(await f.freecorps("emergency_withdraw")).toMatchObject({
      production: false,
      blocked: true,
      version: 2,
    });
    expect(await f.status()).toMatchObject({ state: "cut", blocked: true });
    expect(await code(f.cancel("cancela-bloqueada", issuance.id))).toBe(
      "ISSUANCE_PRODUCTION_DISABLED",
    );
    expect(await code(f.enable())).toBe("ISSUANCE_RELEASE_BLOCKED");
    expect(await canCancel()).toBe(false);
    expect(await f.freecorps("unblock")).toMatchObject({ production: false, blocked: false });
    expect(await f.status()).toMatchObject({ state: "withdrawn", blocked: false });
    expect(await canCancel()).toBe(true);
    expect(await code(f.freecorps("unblock"))).toBe("ISSUANCE_RELEASE_NOT_BLOCKED");
    expect(await f.enable()).toMatchObject({ version: 4 });

    const { events, gates, audit } = await f.history();
    expect(events.map((row) => row.kind)).toEqual([
      "console_release",
      "emergency_withdraw",
      "unblock",
      "console_release",
    ]);
    expect(events[1]).toMatchObject({ operator: "ana-freecorps", runId: "4242", runAttempt: 1 });
    // The Freecorps login stays in its own history; the customer sees the generic operator.
    expect(gates[0]!.actor).toBe(`member:${f.member.membershipId}`);
    expect(audit).toEqual([
      `issuance.fiscal_released:member:${f.member.membershipId}`,
      "issuance.fiscal_withdrawn:operator:freecorps",
      "issuance.fiscal_unblocked:operator:freecorps",
      `issuance.fiscal_released:member:${f.member.membershipId}`,
    ]);
    expect(JSON.stringify(audit)).not.toContain("ana-freecorps");
  });

  it("a emergência acha a empresa pelo CNPJ e recusa pedido malformado sem registrar", async () => {
    const f = await released();
    expect(await code(f.freecorps("emergency_withdraw", { operator: "ana@freecorps" }))).toBe(
      "INVALID_REQUEST",
    );
    expect(await code(f.freecorps("emergency_withdraw", { reason: "curto" }))).toBe(
      "INVALID_REQUEST",
    );
    expect(
      await code(
        f.t.mutation(internal.issuanceFiscal.set, {
          kind: "emergency_withdraw",
          ...operator,
        }),
      ),
    ).toBe("ISSUANCE_RELEASE_TARGET_INVALID");
    expect((await f.history()).events).toEqual([]);
    // A block of a company never released keeps production closed and remembers the block.
    expect(
      await f.t.mutation(internal.issuanceFiscal.set, {
        organizationId: f.ids.organizationId,
        cnpj: SYNTHETIC_ISSUER_CNPJ,
        kind: "emergency_withdraw",
        ...operator,
      }),
    ).toMatchObject({ companyId: f.ids.companyId, blocked: true });
    expect(await f.status()).toMatchObject({ state: "none", blocked: true });
    expect(await code(f.enable())).toBe("ISSUANCE_RELEASE_BLOCKED");
  });
});

describe("fora do site, console e numeração", () => {
  it("no alvo da #50, emitir e cancelar em produção param no acesso, sem número", async () => {
    const f = await released();
    await f.enable();
    await f.newKey();
    const issuance = await issue(f, "nota-no-site");
    stub({ ...target50, FNFE_ISSUANCE_FISCAL: undefined });
    expect(await code(f.request("nota-na-50"))).toBe("NOT_FOUND");
    expect(await code(f.cancel("cancela-na-50", issuance.id))).toBe("NOT_FOUND");
    expect((await f.rows()).numbers.map((row) => row.last)).toEqual([1]);
  });

  it("o contexto do console mostra a liberação só a quem administra, e só no site", async () => {
    const f = await released();
    const viewer = await person(f.t, f.ids.organizationId, "viewer", {
      companyId: f.ids.companyId,
    });
    const context = (client: typeof f.member, environment: "sandbox" | "production") =>
      client.query(api.issuanceConsole.context, {
        organizationId: f.ids.organizationId,
        company: f.ids.companyId,
        environment,
      });
    expect(await context(f.member, "production")).toMatchObject({
      canIssue: false,
      transport: "producao",
      productionGate: { open: false, since: null },
    });
    await f.enable();
    expect(await context(f.member, "production")).toMatchObject({
      canIssue: true,
      productionGate: { open: true, since: expect.any(Number) },
    });
    expect(await context(viewer, "production")).toMatchObject({
      canIssue: false,
      productionGate: null,
    });
    expect(await context(f.member, "sandbox")).toMatchObject({
      canIssue: true,
      productionGate: null,
    });
    // The #50 target, whose own environment is production, offers nothing to issue.
    stub({ ...target50, FNFE_ISSUANCE_FISCAL: undefined });
    for (const environment of ["production", "sandbox"] as const)
      expect(await context(f.member, environment), environment).toMatchObject({
        canIssue: false,
        productionGate: null,
      });
  });

  it("numera pelo histórico mesmo com o estado apagado", async () => {
    const f = await released();
    await f.enable();
    await f.disable();
    await f.t.run(async (ctx) => {
      for (const row of await ctx.db.query("issuanceGates").collect())
        await ctx.db.delete("issuanceGates", row._id);
    });
    // Without the derived state, the company reads as never released.
    expect(await f.status()).toMatchObject({ state: "none" });
    expect(await f.enable()).toMatchObject({ version: 3 });
    expect((await f.history()).events.map((row) => row.version)).toEqual([1, 2, 3]);
  });

  it("uma linha do deployment separado, sem releasedBefore, não abre nada", async () => {
    const f = await released();
    await f.t.run((ctx) =>
      ctx.db.insert("issuanceGates", {
        organizationId: f.ids.organizationId,
        companyId: f.ids.companyId,
        production: true,
        actor: "operator:freecorps",
        reason: "Linha sintética do deployment separado",
        version: 1,
        updatedAt: Date.now(),
      }),
    );
    expect(await f.status()).toMatchObject({ state: "none" });
    expect(await f.served("documents:issue")).toBe(false);
    expect(await code(f.request("linha-antiga"))).toBe("NOT_FOUND");
  });
});

describe("ambientes do seletor do console (ADR 0013)", () => {
  it("Produção para o gestor com a chave ligada e, depois da liberação, para todo membro", async () => {
    const f = await released();
    // Only the issuance opens Produção here: the capture's switch stays off.
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "disabled");
    const viewer = await person(f.t, f.ids.organizationId, "viewer");
    const offered = (who: typeof viewer) =>
      who.query(api.deployment.environments, { organizationId: f.ids.organizationId });
    expect(await offered(f.member)).toEqual(["sandbox", "production"]);
    expect(await offered(viewer)).toEqual(["sandbox"]);
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "disabled");
    expect(await offered(f.member)).toEqual(["sandbox"]);
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "enabled");
    await f.enable();
    expect(await offered(viewer)).toEqual(["sandbox", "production"]);
    // Withdrawn, and even with the switch off, the notes stay to read in Produção.
    await f.disable();
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "disabled");
    expect(await offered(viewer)).toEqual(["sandbox", "production"]);
  });

  it("uma liberação sem releasedBefore, das linhas antigas, não abre Produção", async () => {
    const f = await released();
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "disabled");
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "disabled");
    const viewer = await person(f.t, f.ids.organizationId, "viewer");
    const offered = () =>
      viewer.query(api.deployment.environments, { organizationId: f.ids.organizationId });
    // The shape of a row of the retired separate deployment (ADR 0004 §8): no `releasedBefore`.
    const gateId = await f.t.run((ctx) =>
      ctx.db.insert("issuanceGates", {
        organizationId: f.ids.organizationId,
        companyId: f.ids.companyId,
        production: false,
        actor: "operator:freecorps",
        reason: "linha antiga",
        version: 1,
        updatedAt: 0,
      }),
    );
    expect(await offered()).toEqual(["sandbox"]);
    await f.t.run((ctx) => ctx.db.patch("issuanceGates", gateId, { releasedBefore: true }));
    expect(await offered()).toEqual(["sandbox", "production"]);
  });
});
