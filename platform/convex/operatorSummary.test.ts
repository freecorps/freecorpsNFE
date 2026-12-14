import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { ISSUANCE_TERMS_VERSION } from "./lib/issuanceTerms";
import { hashApiKey } from "./lib/apiKeyCrypto";
import {
  SYNTHETIC_ISSUER_CNPJ,
  person,
  platformTest,
  softwareLicense,
  stubBuildSha,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import { NOW, fixture, stub } from "../../tests/helpers/issuanceProduction";

/**
 * The operator's read of a company before a fiscal step: codes, states and suffixes, never the
 * A1 envelope, the CNPJ, the address line, the municipal registration or an e-mail. Synthetic
 * company and certificate.
 */
stubBuildSha("a".repeat(40));
const loopbackUrls = { siteUrl: "http://localhost:5211", convexSiteUrl: "http://127.0.0.1:3271" };
usePlatformEnvironment({ ...loopbackUrls, secret: "synthetic-operator-summary", now: NOW });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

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

async function company() {
  stub(loopback);
  const f = await fixture({
    profile: {
      municipalRegistration: "998877",
      issuerEmail: "fiscal@prestador.example",
      activities: [{ ...softwareLicense, approxTaxRates: { federal: "3.45", state: "0.00" } }],
    },
  });
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  const summary = (args: Record<string, unknown> = ids) =>
    f.t.query(internal.operatorSummary.companyFiscal, args);
  return { ...f, ids, summary };
}

describe("operatorSummary.companyFiscal", () => {
  it("resume liberação, A1, perfil e numeração da empresa liberada", async () => {
    const f = await company();
    const member = await person(f.t, f.ids.organizationId, "owner", {
      companyId: f.ids.companyId,
    });
    f.onProduction();
    await member.mutation(api.issuanceFiscal.enable, { ...f.ids, terms: ISSUANCE_TERMS_VERSION });

    const result = await f.summary();
    expect(result.company).toMatchObject({
      id: f.ids.companyId,
      organizationId: f.ids.organizationId,
      kind: "declared",
      cnpjSuffix: SYNTHETIC_ISSUER_CNPJ.slice(-4),
    });
    expect(result.release).toMatchObject({ state: "released", blocked: false });
    expect(result.certificate).toMatchObject({
      state: "active",
      version: 1,
      cnpjMatchesCompany: true,
      fingerprintSuffix: "cccc",
    });
    expect(result.profile).toMatchObject({
      hasMunicipalRegistration: true,
      hasIssuerEmail: true,
    });
    // The activity's approximate tax percentages (#476) pass the return validator.
    expect(result.profile!.activities).toEqual([
      expect.objectContaining({ approxTaxRates: { federal: "3.45", state: "0.00" } }),
    ]);
  });

  it("devolve o PIS/COFINS da atividade, que vai ao tribFed da DPS", async () => {
    stub(loopback);
    const pisCofins = { cst: "00", tpRetPisCofins: "2" };
    const f = await fixture({ profile: { activities: [{ ...softwareLicense, pisCofins }] } });
    const result = await f.t.query(internal.operatorSummary.companyFiscal, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
    });
    expect(result.profile!.activities[0]).toMatchObject({ pisCofins });
  });

  it("acha a empresa pelo CNPJ e nunca devolve envelope, CNPJ, endereço, IM ou e-mail", async () => {
    const f = await company();
    const [byId, byCnpj] = [await f.summary(), await f.summary({ cnpj: SYNTHETIC_ISSUER_CNPJ })];
    expect(byCnpj).toEqual(byId);
    expect(byId.release.state).toBe("none");

    const stored = await f.t.run(async (ctx) => ({
      company: (await ctx.db.get("companies", f.ids.companyId))!,
      cert: (await ctx.db.query("certificates").first())!,
      profile: (await ctx.db.query("nfseProfiles").first())!,
    }));
    const text = JSON.stringify(byId);
    for (const secret of [
      stored.company.cnpj,
      stored.company.address.street,
      stored.company.address.postalCode,
      stored.cert.metadata!.fingerprint,
      stored.profile.municipalRegistration!,
      stored.profile.issuerEmail!,
    ])
      expect(text).not.toContain(secret);
    expect(text).not.toMatch(/envelope|wrappedKey|pfx|password/);
  });

  it("recusa a empresa de outra organização", async () => {
    const f = await company();
    const other = await f.t.mutation(internal.testing.operationProof.prepare, {
      keyHash: "other-organization",
      suffix: crypto.randomUUID(),
    });
    expect(other.organizationId).not.toBe(f.ids.organizationId);
    await expect(
      f.summary({ organizationId: other.organizationId, companyId: f.ids.companyId }),
    ).rejects.toThrow(/NOT_FOUND/);
  });
});

describe("operatorSummary.stopped", () => {
  const task = {
    name: "proof.import",
    workload: "import" as const,
    scope: "documents:import" as const,
    executor: "testing/operationTransport:execute",
    reconciler: "testing/operationTransport:reconcile",
  };
  async function organization(t: ReturnType<typeof platformTest>, label: string) {
    const keyHash = await hashApiKey(`fnfe_${label.repeat(43)}`);
    const scope = await t.mutation(internal.testing.operationProof.prepare, {
      keyHash,
      suffix: crypto.randomUUID(),
    });
    const reserve = async (key: string) =>
      (
        await t.mutation(internal.operations.reserve, {
          organizationId: scope.organizationId,
          projectId: scope.projectId,
          companyId: scope.companyId,
          environment: "sandbox",
          keyHash,
          key,
          request: '{"segredo":"pedido-sintetico"}',
          task,
        })
      ).operationId;
    return { scope, reserve };
  }

  it("conta operações pausadas e com falha de todas as organizações, só com números, estados e datas", async () => {
    stub(loopback);
    const t = platformTest();
    const empty = await t.query(internal.operatorSummary.stopped, {});
    expect(empty.operations.paused).toMatchObject({ count: 0, capped: false, oldestAt: null });
    expect(empty.imports.open.count).toBe(0);
    const a = await organization(t, "d");
    const b = await organization(t, "e");
    const paused = await a.reserve("pausada");
    const failed = await b.reserve("falhou");
    await b.reserve("na-fila");
    const pausedAt = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.patch("operations", paused, {
        state: "paused",
        code: "ATTEMPTS_EXHAUSTED",
        recoveryAt: undefined,
        updatedAt: pausedAt,
      });
      await ctx.db.patch("operations", failed, {
        state: "failed",
        code: "TASK_FAILED",
        recoveryAt: undefined,
      });
    });
    const summary = await t.query(internal.operatorSummary.stopped, {});
    expect(summary.operations).toEqual({
      paused: {
        count: 1,
        capped: false,
        oldestAt: pausedAt,
        byTask: [{ key: "proof.import", count: 1 }],
        byCode: [{ key: "ATTEMPTS_EXHAUSTED", count: 1 }],
      },
      failed: expect.objectContaining({
        count: 1,
        byTask: [{ key: "proof.import", count: 1 }],
        byCode: [{ key: "TASK_FAILED", count: 1 }],
      }),
      organizationsCapped: false,
    });
    const text = JSON.stringify(summary);
    for (const id of [a.scope.organizationId, b.scope.companyId, paused, failed])
      expect(text).not.toContain(id);
    expect(text).not.toContain("pedido-sintetico");
  });

  it("conta as últimas entregas de webhook com falha por código, sem destino nem corpo (#693)", async () => {
    stub(loopback);
    const t = platformTest();
    const empty = await t.query(internal.operatorSummary.stopped, {});
    expect(empty.webhooks.failed).toEqual({ read: 0, capped: false, latestAt: null, byCode: [] });
    const { scope } = await organization(t, "f");
    const now = Date.now();
    await t.run(async (ctx) => {
      const endpointId = await ctx.db.insert("webhookEndpoints", {
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        companyId: scope.companyId,
        environment: "sandbox",
        name: "destino-sintetico",
        url: "https://destino-sintetico.invalid/webhook",
        events: ["document.received"],
        active: true,
        version: 1,
        secretVersion: 1,
        secret: "segredo-sintetico",
        projectEpoch: 0,
        grantEpoch: 0,
        createdAt: now,
        updatedAt: now,
      });
      const eventId = await ctx.db.insert("outboxEvents", {
        organizationId: scope.organizationId,
        companyId: scope.companyId,
        environment: "sandbox",
        logicalKey: "sintetico",
        eventId: crypto.randomUUID(),
        type: "document.received",
        resourceType: "document",
        resourceId: "sintetico",
        resourceVersion: 1,
        body: "corpo-sintetico",
        createdAt: now,
      });
      const delivery = {
        endpointId,
        eventId,
        generation: 7,
        attempts: 6,
        resends: 0,
        cycleAttempts: 6,
        leaseUntil: 0,
        createdAt: now - 3 * 86_400_000,
      };
      // A destination down for days: its deliveries exhaust the cycle and end failed with the
      // code of the last attempt, not paused.
      await ctx.db.insert("webhookDeliveries", {
        ...delivery,
        state: "failed",
        code: "NETWORK_ERROR",
        nextAttemptAt: now - 86_400_000,
      });
      await ctx.db.insert("webhookDeliveries", {
        ...delivery,
        state: "failed",
        code: "NETWORK_ERROR",
        nextAttemptAt: now - 2 * 86_400_000,
      });
      await ctx.db.insert("webhookDeliveries", {
        ...delivery,
        state: "failed",
        code: "HTTP_410",
        nextAttemptAt: now - 3 * 86_400_000,
      });
      await ctx.db.insert("webhookDeliveries", {
        ...delivery,
        state: "delivered",
        nextAttemptAt: now,
      });
    });
    const summary = await t.query(internal.operatorSummary.stopped, {});
    expect(summary.webhooks.failed).toEqual({
      read: 3,
      capped: false,
      latestAt: now - 86_400_000,
      byCode: [
        { key: "NETWORK_ERROR", count: 2 },
        { key: "HTTP_410", count: 1 },
      ],
    });
    const text = JSON.stringify(summary);
    for (const secret of [scope.organizationId, "destino-sintetico", "corpo-sintetico"])
      expect(text).not.toContain(secret);
  });
});

describe("operatorSummary.companyMunicipalities", () => {
  it("conta empresas pelo município do perfil ou do endereço, sem demonstração nem identificação", async () => {
    const f = await company();
    const base = {
      organizationId: f.ids.organizationId,
      declaredBy: "proof",
      declaredAt: 0,
      address: {
        street: "Rua Sintética",
        number: "1",
        complement: "",
        district: "Centro",
        city: "São Paulo",
        state: "SP",
        postalCode: "01000000",
      },
      version: 1,
      createdAt: 0,
      updatedAt: 0,
    };
    await f.t.run(async (ctx) => {
      // The profile's municipality (São Paulo) decides, not an address elsewhere.
      await ctx.db.patch("companies", f.ids.companyId, {
        address: { ...base.address, city: "Endereço Divergente", state: "MG" },
      });
      for (const [cnpj, name] of [
        ["11222333000181", "Sem Perfil Um Ltda"],
        ["11444777000161", "Sem Perfil Dois Ltda"],
      ] as const)
        await ctx.db.insert("companies", {
          ...base,
          cnpj,
          name,
          kind: "declared",
          fieldSources: { name: "declared", address: "declared" },
        });
      await ctx.db.insert("companies", {
        ...base,
        cnpj: "00000000000191",
        name: "Demonstração Sintética",
        kind: "demonstration",
        address: { ...base.address, city: "Cidade Demo", state: "RJ" },
        fieldSources: { name: "demonstration", address: "demonstration" },
      });
    });

    const result = await f.t.query(internal.operatorSummary.companyMunicipalities, {});
    expect(result).toEqual({
      read: 4,
      capped: false,
      demonstration: 1,
      profiles: [{ municipalityCode: "3550308", companies: 1 }],
      addresses: [{ state: "SP", city: "São Paulo", companies: 2 }],
    });
    const text = JSON.stringify(result);
    for (const secret of [
      f.ids.organizationId,
      f.ids.companyId,
      "11222333000181",
      "Sem Perfil",
      "Rua Sintética",
      "Cidade Demo",
      "Endereço Divergente",
    ])
      expect(text).not.toContain(secret);
  });
});
