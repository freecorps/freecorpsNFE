import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { requirePlatformEnvironment } from "./environment";
import { CAPTURE_TERMS_VERSION, captureReleaseState } from "./lib/fiscalCaptureRelease";
import { issuanceReleaseState } from "./lib/issuanceRelease";
import { ISSUANCE_TERMS_VERSION } from "./lib/issuanceTerms";
import { nfseCaptureFiscalHalted, nfseCaptureReleaseState } from "./lib/nfseCaptureRelease";
import { hashApiKey } from "./lib/apiKeyCrypto";
import * as nfseCaptureReleaseModule from "./nfseCaptureRelease";
import {
  archiveCompany,
  loginAgain,
  person,
  signedIn,
  syntheticApiKey,
  stubBuildSha,
  usePlatformEnvironment,
  type Role,
} from "../../tests/helpers/platform";
import { NOW, fixture, production, stub, target50 } from "../../tests/helpers/issuanceProduction";

/**
 * ADR 0018, §§2 and 3: the company's owner or admin releases the NFS-e capture in the console,
 * with its own terms, record and general cut; Freecorps withdraws and blocks it, unblocks it and
 * stops it for the whole deployment. The NF-e capture, the NFS-e issuance and the NFS-e capture
 * never release nor withdraw one another. Synthetic companies and certificates; nothing here
 * reaches the ADN.
 */
stubBuildSha("a".repeat(40));

/**
 * The terms text comes with #982; until then the archive is empty. The tests stand in a synthetic
 * version, and `null` again proves the release refused without one.
 */
const terms = vi.hoisted(() => ({ version: "captura-nfse-sintetica" as string | null }));
vi.mock("./lib/nfseCaptureTerms", () => ({
  NFSE_CAPTURE_TERMS_ARCHIVE: {
    "captura-nfse-sintetica": { sha256: "d".repeat(64), since: "2026-12-22" },
  },
  get NFSE_CAPTURE_TERMS_VERSION() {
    return terms.version;
  },
}));

const loopbackUrls = { siteUrl: "http://localhost:5214", convexSiteUrl: "http://127.0.0.1:3274" };
usePlatformEnvironment({ ...loopbackUrls, secret: "synthetic-nfse-capture-release", now: NOW });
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
  terms.version = "captura-nfse-sintetica";
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const operator = {
  operator: "ana-freecorps",
  reason: "Emergência sintética da captura NFS-e",
  runId: "4242",
  runAttempt: 1,
};

/** The hosted site with the three fiscal cuts open, unless the test closes one. */
const site = (overrides: Record<string, string | undefined> = {}) =>
  stub({
    ...production,
    FNFE_CAPTURE_FISCAL: "enabled",
    FNFE_CAPTURE_NFSE_FISCAL: "enabled",
    ...overrides,
  });

/** A declared company with its own active A1, a member of `role` and the release calls. */
async function released(options: { role?: Role; kind?: "declared" | "demonstration" } = {}) {
  stub(loopback);
  const f = await fixture({ kind: options.kind });
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  const member = await person(f.t, ids.organizationId, options.role ?? "owner", {
    companyId: ids.companyId,
  });
  site();
  const enable = (args: { minIntervalHours?: number; terms?: string } = {}) =>
    member.mutation(api.nfseCaptureRelease.enable, {
      ...ids,
      minIntervalHours: 6,
      terms: "captura-nfse-sintetica",
      ...args,
    });
  const disable = () => member.mutation(api.nfseCaptureRelease.disable, ids);
  const status = () => member.query(api.nfseCaptureRelease.status, ids);
  const freecorps = (kind: "emergency_withdraw" | "unblock", extra: Record<string, unknown> = {}) =>
    f.t.mutation(internal.nfseCaptureRelease.set, { ...ids, kind, ...operator, ...extra });
  const halt = (kind: "halt" | "resume", extra: Record<string, unknown> = {}) =>
    f.t.mutation(internal.nfseCaptureRelease.setHalt, { kind, ...operator, ...extra });
  const history = () =>
    f.t.run(async (ctx) => ({
      events: await ctx.db.query("nfseCaptureReleaseEvents").collect(),
      releases: await ctx.db.query("nfseCaptureReleases").collect(),
      audit: (await ctx.db.query("operationalAudit").collect())
        .filter((row) => row.action.startsWith("capture.nfse_"))
        .map((row) => `${row.action}:${row.actor}`),
    }));
  /** The state of each of the three fiscal releases of the company. */
  const states = () =>
    f.t.run(async (ctx) => {
      const company = (await ctx.db.get("companies", ids.companyId))!;
      return {
        nfeCapture: await captureReleaseState(ctx, company),
        issuance: await issuanceReleaseState(ctx, company),
        nfseCapture: await nfseCaptureReleaseState(ctx, company),
      };
    });
  /** Another organization in the same deployment, with its own company and owner. */
  const otherOrganization = async () => {
    stub(loopback);
    const prepared = await f.t.mutation(internal.testing.operationProof.prepare, {
      keyHash: await hashApiKey(syntheticApiKey("e")),
      suffix: crypto.randomUUID(),
    });
    const owner = await person(f.t, prepared.organizationId, "owner", {
      companyId: prepared.companyId,
    });
    site();
    return {
      ids: { organizationId: prepared.organizationId, companyId: prepared.companyId },
      owner,
    };
  };
  return {
    ...f,
    ids,
    member,
    enable,
    disable,
    status,
    freecorps,
    halt,
    history,
    states,
    otherOrganization,
  };
}

describe("perfil", () => {
  it("só FNFE_CAPTURE_NFSE_FISCAL=enabled abre o corte, e as outras variáveis não o abrem", () => {
    for (const value of [undefined, "", "disabled", "true", "ENABLED"]) {
      vi.unstubAllEnvs();
      site({ FNFE_CAPTURE_NFSE_FISCAL: value });
      expect(requirePlatformEnvironment().nfseCaptureSwitch, String(value)).toBe("disabled");
    }
    vi.unstubAllEnvs();
    site();
    expect(requirePlatformEnvironment().nfseCaptureSwitch).toBe("enabled");
    // Neither variable of the other two releases reaches this one, nor this one them.
    expect(requirePlatformEnvironment().captureSwitch).toBe("enabled");
    vi.unstubAllEnvs();
    site({ FNFE_CAPTURE_FISCAL: undefined, FNFE_ISSUANCE_FISCAL: undefined });
    expect(requirePlatformEnvironment()).toMatchObject({
      nfseCaptureSwitch: "enabled",
      captureSwitch: "disabled",
      issuanceFiscal: "disabled",
    });
  });
});

describe("liberação pelo console", () => {
  it("o proprietário liga e desliga: histórico com termos e estado anterior, auditoria, sem revogar chave", async () => {
    const f = await released();
    expect(await f.status()).toEqual({
      available: true,
      state: "none",
      blocked: false,
      releaseRecorded: false,
      minIntervalHours: 1,
      updatedAt: null,
      canManage: true,
      requirements: { declared: true, certificate: true },
      terms: "captura-nfse-sintetica",
      acceptedTerms: null,
    });
    expect(await f.enable()).toEqual({ version: 1 });
    expect(await f.status()).toMatchObject({
      state: "released",
      minIntervalHours: 6,
      acceptedTerms: {
        version: "captura-nfse-sintetica",
        acceptedAt: expect.any(Number),
        acceptedBy: expect.any(String),
      },
    });
    // Who accepted is a name only for the roles that see the members.
    const viewer = await person(f.t, f.ids.organizationId, "viewer", {
      companyId: f.ids.companyId,
    });
    expect(await viewer.query(api.nfseCaptureRelease.status, f.ids)).toMatchObject({
      canManage: false,
      acceptedTerms: { version: "captura-nfse-sintetica", acceptedBy: null },
    });
    // Unlike the NF-e capture, releasing keeps the company's production keys (ADR 0018, §2).
    const key = await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId));
    expect(key?.revokedAt).toBeNull();
    expect(await f.disable()).toEqual({ version: 2 });
    expect(await f.status()).toMatchObject({
      state: "withdrawn",
      blocked: false,
      acceptedTerms: null,
    });
    const { events, releases, audit } = await f.history();
    expect(
      events.map((e) => ({
        kind: e.kind,
        version: e.version,
        previous: e.previous,
        released: e.released,
        membershipId: e.membershipId,
        terms: e.terms ?? null,
        termsSha256: e.termsSha256 ?? null,
      })),
    ).toEqual([
      {
        kind: "console_release",
        version: 1,
        previous: null,
        released: true,
        membershipId: f.member.membershipId,
        terms: "captura-nfse-sintetica",
        termsSha256: "d".repeat(64),
      },
      {
        kind: "console_withdraw",
        version: 2,
        previous: { released: true, blocked: false, minIntervalHours: 6 },
        released: false,
        membershipId: f.member.membershipId,
        terms: null,
        termsSha256: null,
      },
    ]);
    expect(releases).toMatchObject([{ released: false, releasedBefore: true, version: 2 }]);
    expect(audit).toEqual([
      `capture.nfse_released:member:${f.member.membershipId}`,
      `capture.nfse_withdrawn:member:${f.member.membershipId}`,
    ]);
    // Withdrawn by the company, it releases again.
    expect(await f.enable({ minIntervalHours: 24 })).toEqual({ version: 3 });
  });

  it("ligar pede login recente; sem ele nada muda, e desligar não pede", async () => {
    const f = await released();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await expect(f.enable()).rejects.toThrow("RECENT_LOGIN_REQUIRED");
    expect((await f.history()).events).toEqual([]);
    const userId = (await f.t.run((ctx) => ctx.db.get("memberships", f.member.membershipId)))!
      .authUserId;
    const again = await loginAgain(f.t, userId);
    expect(
      await again.mutation(api.nfseCaptureRelease.enable, {
        ...f.ids,
        minIntervalHours: 6,
        terms: "captura-nfse-sintetica",
      }),
    ).toEqual({ version: 1 });
    // Turning it off never waits for a new login: stopping is always at hand.
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect(await f.disable()).toEqual({ version: 2 });
  });

  it("o administrador liga; desenvolvedor, operador e leitura são recusados ao ligar e desligar", async () => {
    const admin = await released({ role: "admin" });
    expect(await admin.enable()).toEqual({ version: 1 });
    for (const role of ["developer", "operator", "viewer"] as const) {
      const f = await released({ role });
      expect((await f.status()).canManage, role).toBe(false);
      await expect(f.enable(), role).rejects.toThrow("SCOPE_DENIED");
      await expect(f.disable(), role).rejects.toThrow("SCOPE_DENIED");
      expect((await f.history()).events, role).toEqual([]);
    }
  });

  it("empresa arquivada: ninguém liga, o papel é conferido antes, e desligar e cortar continuam possíveis (#1040)", async () => {
    const operatorRole = await released({ role: "operator" });
    await archiveCompany(operatorRole.t, operatorRole.ids.companyId);
    await expect(operatorRole.enable()).rejects.toThrow("SCOPE_DENIED");
    const f = await released();
    await archiveCompany(f.t, f.ids.companyId);
    await expect(f.enable()).rejects.toThrow("COMPANY_ARCHIVED");
    expect((await f.history()).events).toEqual([]);
    await f.t.run((ctx) => ctx.db.patch("companies", f.ids.companyId, { archivedAt: undefined }));
    expect(await f.enable()).toEqual({ version: 1 });
    await archiveCompany(f.t, f.ids.companyId);
    expect(await f.disable()).toEqual({ version: 2 });
    expect((await f.states()).nfseCapture).toBe("withdrawn");
    await expect(f.enable()).rejects.toThrow("COMPANY_ARCHIVED");
    expect(await f.freecorps("emergency_withdraw")).toMatchObject({ blocked: true });
    expect(await f.freecorps("unblock")).toMatchObject({ released: false, blocked: false });
  });

  it("login sem membership e membro de outra organização não leem nem mudam a liberação", async () => {
    const f = await released();
    const other = await f.otherOrganization();
    const { client: stranger } = await signedIn(f.t);
    for (const caller of [stranger, other.owner]) {
      await expect(caller.query(api.nfseCaptureRelease.status, f.ids)).rejects.toThrow(
        "ACCESS_DENIED",
      );
      await expect(
        caller.mutation(api.nfseCaptureRelease.enable, {
          ...f.ids,
          minIntervalHours: 6,
          terms: "captura-nfse-sintetica",
        }),
      ).rejects.toThrow("ACCESS_DENIED");
    }
    // The other organization's own company, named with this organization's id, is not found.
    await expect(
      f.member.mutation(api.nfseCaptureRelease.enable, {
        organizationId: f.ids.organizationId,
        companyId: other.ids.companyId,
        minIntervalHours: 6,
        terms: "captura-nfse-sintetica",
      }),
    ).rejects.toThrow("NOT_FOUND");
    expect((await f.history()).events).toEqual([]);
  });

  it("recusa sem o corte aberto, em demonstração, sem termos, com intervalo inválido ou sem A1 próprio", async () => {
    const f = await released();
    site({ FNFE_CAPTURE_NFSE_FISCAL: undefined });
    expect((await f.status()).available).toBe(false);
    await expect(f.enable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_UNAVAILABLE");
    site();
    await expect(f.enable({ terms: CAPTURE_TERMS_VERSION })).rejects.toThrow(
      "NFSE_CAPTURE_RELEASE_TERMS_REQUIRED",
    );
    await expect(f.enable({ terms: ISSUANCE_TERMS_VERSION })).rejects.toThrow(
      "NFSE_CAPTURE_RELEASE_TERMS_REQUIRED",
    );
    for (const hours of [0, 25, 1.5, -1])
      await expect(f.enable({ minIntervalHours: hours }), String(hours)).rejects.toThrow(
        "NFSE_CAPTURE_RELEASE_INTERVAL_INVALID",
      );
    await f.t.run(async (ctx) => {
      const cert = (await ctx.db.query("certificates").collect()).find(
        (row) => row.companyId === f.ids.companyId,
      )!;
      await ctx.db.patch("certificates", cert._id, {
        metadata: { ...cert.metadata!, cnpj: "99888777000166" },
      });
    });
    expect((await f.status()).requirements.certificate).toBe(false);
    await expect(f.enable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_CERTIFICATE_REQUIRED");
    const demo = await released({ kind: "demonstration" });
    await expect(demo.enable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_DEMONSTRATION_DENIED");
    expect((await f.history()).events).toEqual([]);
  });

  it("sem versão vigente dos termos, ninguém liga", async () => {
    const f = await released();
    terms.version = null;
    expect((await f.status()).terms).toBeNull();
    await expect(f.enable()).rejects.toThrow("NFSE_CAPTURE_TERMS_UNAVAILABLE");
    expect((await f.history()).events).toEqual([]);
  });

  it("recusa ligar duas vezes e desligar o que não está ligado", async () => {
    const f = await released();
    await expect(f.disable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_NOT_RELEASED");
    await f.enable();
    await expect(f.enable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_ALREADY_RELEASED");
    expect((await f.history()).events.map((e) => e.kind)).toEqual(["console_release"]);
  });

  it("o corte geral vale como retirada sem apagar a liberação, e desligar segue possível", async () => {
    const f = await released();
    await f.enable();
    site({ FNFE_CAPTURE_NFSE_FISCAL: undefined });
    expect(await f.status()).toMatchObject({ available: false, state: "withdrawn" });
    await expect(f.enable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_UNAVAILABLE");
    // Reopened, the release that held reads as released again: the cut only closes.
    site();
    expect((await f.status()).state).toBe("released");
    site({ FNFE_CAPTURE_NFSE_FISCAL: undefined });
    expect(await f.disable()).toEqual({ version: 2 });
    site();
    expect((await f.status()).state).toBe("withdrawn");
  });
});

describe("emergência, desbloqueio e parada da Freecorps", () => {
  it("a emergência retira e bloqueia; o desbloqueio não liga, só permite ligar de novo", async () => {
    const f = await released();
    await f.enable();
    expect(await f.freecorps("emergency_withdraw")).toEqual({
      ...f.ids,
      released: false,
      blocked: true,
      version: 2,
    });
    expect(await f.status()).toMatchObject({ state: "withdrawn", blocked: true });
    await expect(f.enable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_BLOCKED");
    expect(await f.freecorps("unblock")).toMatchObject({ released: false, blocked: false });
    expect((await f.status()).state).toBe("withdrawn");
    await expect(f.freecorps("unblock")).rejects.toThrow("NFSE_CAPTURE_RELEASE_NOT_BLOCKED");
    expect(await f.enable()).toEqual({ version: 4 });
    const { events, audit } = await f.history();
    expect(events.map((e) => [e.kind, e.operator ?? null, e.runId ?? null])).toEqual([
      ["console_release", null, null],
      ["emergency_withdraw", "ana-freecorps", "4242"],
      ["unblock", "ana-freecorps", "4242"],
      ["console_release", null, null],
    ]);
    expect(events[1]!.previous).toEqual({ released: true, blocked: false, minIntervalHours: 6 });
    // The customer sees Freecorps, never the person's GitHub login.
    expect(audit.slice(1, 3)).toEqual([
      "capture.nfse_withdrawn:operator:freecorps",
      "capture.nfse_unblocked:operator:freecorps",
    ]);
  });

  it("bloquear uma empresa nunca liberada não a deixa liberada antes", async () => {
    const f = await released();
    await f.freecorps("emergency_withdraw");
    expect(await f.status()).toMatchObject({ state: "none", blocked: true });
    expect((await f.history()).releases).toMatchObject([{ releasedBefore: false }]);
    await expect(f.enable()).rejects.toThrow("NFSE_CAPTURE_RELEASE_BLOCKED");
  });

  it("recusa run inválido, empresa de outra organização e deployment de produção", async () => {
    const f = await released();
    const other = await f.otherOrganization();
    await expect(f.freecorps("emergency_withdraw", { runId: "abc" })).rejects.toThrow(
      "ISSUANCE_GATE_RUN_INVALID",
    );
    await expect(
      f.freecorps("emergency_withdraw", { organizationId: other.ids.organizationId }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(f.halt("halt", { runId: "abc" })).rejects.toThrow("ISSUANCE_GATE_RUN_INVALID");
    // The #50 target, whose own environment is production, never takes a Freecorps change.
    stub({ ...target50, FNFE_CAPTURE_NFSE_FISCAL: "enabled" });
    await expect(f.freecorps("emergency_withdraw")).rejects.toThrow(
      "NFSE_CAPTURE_RELEASE_DEPLOYMENT_DENIED",
    );
    await expect(f.halt("halt")).rejects.toThrow("NFSE_CAPTURE_RELEASE_DEPLOYMENT_DENIED");
    const rows = await f.t.run(async (ctx) => ({
      events: await ctx.db.query("nfseCaptureReleaseEvents").collect(),
      halts: await ctx.db.query("nfseCaptureFiscalHalts").collect(),
    }));
    expect(rows).toEqual({ events: [], halts: [] });
  });

  it("a parada geral é própria: para, repete sem falhar, só religa o que está parado e não toca a NF-e", async () => {
    const f = await released();
    await f.enable();
    await expect(f.halt("resume")).rejects.toThrow("NFSE_CAPTURE_FISCAL_NOT_HALTED");
    expect(await f.halt("halt")).toEqual({ halted: true, version: 1 });
    expect(await f.halt("halt")).toEqual({ halted: true, version: 2 });
    expect(await f.t.run((ctx) => nfseCaptureFiscalHalted(ctx))).toBe(true);
    expect(await f.t.run((ctx) => ctx.db.query("captureFiscalHalts").collect())).toEqual([]);
    expect(await f.halt("resume")).toEqual({ halted: false, version: 3 });
    expect(await f.t.run((ctx) => nfseCaptureFiscalHalted(ctx))).toBe(false);
    // The stop neither withdraws nor releases a company.
    expect((await f.status()).state).toBe("released");
    expect((await f.history()).events.map((e) => e.kind)).toEqual(["console_release"]);
  });

  it("emergência, desbloqueio e parada não são funções públicas", () => {
    // Only the workflow reaches them, with the site's deploy key; no member, key or client.
    const visibility = (fn: unknown) => {
      const { isPublic, isInternal } = fn as { isPublic?: boolean; isInternal?: boolean };
      return { isPublic: isPublic ?? false, isInternal: isInternal ?? false };
    };
    for (const fn of [nfseCaptureReleaseModule.set, nfseCaptureReleaseModule.setHalt])
      expect(visibility(fn)).toEqual({ isPublic: false, isInternal: true });
    for (const fn of [nfseCaptureReleaseModule.enable, nfseCaptureReleaseModule.disable])
      expect(visibility(fn)).toEqual({ isPublic: true, isInternal: false });
  });
});

describe("as três liberações fiscais são independentes (ADR 0018, §2)", () => {
  it("ligar, retirar, bloquear e cortar uma não liga nem retira as outras", async () => {
    const f = await released();
    await f.member.mutation(api.issuanceFiscal.enable, {
      ...f.ids,
      terms: ISSUANCE_TERMS_VERSION,
    });
    expect(await f.states()).toEqual({
      nfeCapture: "none",
      issuance: "released",
      nfseCapture: "none",
    });
    await f.enable();
    expect(await f.states()).toEqual({
      nfeCapture: "none",
      issuance: "released",
      nfseCapture: "released",
    });
    await f.member.mutation(api.captureRelease.enable, {
      ...f.ids,
      minIntervalHours: 2,
      terms: CAPTURE_TERMS_VERSION,
    });
    const all = { nfeCapture: "released", issuance: "released", nfseCapture: "released" };
    expect(await f.states()).toEqual(all);

    // Each general cut closes only its own release.
    for (const [variable, release] of [
      ["FNFE_CAPTURE_FISCAL", "nfeCapture"],
      ["FNFE_ISSUANCE_FISCAL", "issuance"],
      ["FNFE_CAPTURE_NFSE_FISCAL", "nfseCapture"],
    ] as const) {
      site({ [variable]: undefined });
      expect(await f.states(), variable).toEqual({
        ...all,
        [release]: release === "issuance" ? "cut" : "withdrawn",
      });
      site();
    }

    // Withdrawing and blocking the NFS-e capture leaves the other two released.
    await f.disable();
    expect(await f.states()).toEqual({ ...all, nfseCapture: "withdrawn" });
    await f.freecorps("emergency_withdraw");
    expect(await f.states()).toEqual({ ...all, nfseCapture: "withdrawn" });
    await f.freecorps("unblock");
    await f.enable();
    expect(await f.states()).toEqual(all);

    // The emergencies of the NF-e capture and of the issuance leave the NFS-e capture released.
    await f.t.mutation(internal.captureRelease.set, {
      ...f.ids,
      kind: "emergency_withdraw",
      ...operator,
    });
    await f.t.mutation(internal.issuanceFiscal.set, {
      ...f.ids,
      kind: "emergency_withdraw",
      ...operator,
    });
    expect(await f.states()).toEqual({
      nfeCapture: "withdrawn",
      issuance: "cut",
      nfseCapture: "released",
    });
    // And the NF-e capture's general stop is not the NFS-e capture's.
    await f.t.mutation(internal.captureRelease.setHalt, { kind: "halt", ...operator });
    expect(await f.t.run((ctx) => nfseCaptureFiscalHalted(ctx))).toBe(false);
    expect((await f.history()).events.map((e) => e.kind)).toEqual([
      "console_release",
      "console_withdraw",
      "emergency_withdraw",
      "unblock",
      "console_release",
    ]);
  });

  it("sob os três cortes, a retirada de uma vale quando eles acabam, e as outras voltam (#1132)", async () => {
    const f = await released();
    const releases = {
      nfeCapture: api.captureRelease,
      issuance: api.issuanceFiscal,
      nfseCapture: api.nfseCaptureRelease,
    };
    const enable = {
      nfeCapture: () =>
        f.member.mutation(api.captureRelease.enable, {
          ...f.ids,
          minIntervalHours: 2,
          terms: CAPTURE_TERMS_VERSION,
        }),
      issuance: () =>
        f.member.mutation(api.issuanceFiscal.enable, { ...f.ids, terms: ISSUANCE_TERMS_VERSION }),
      nfseCapture: () => f.enable(),
    };
    const names = ["nfeCapture", "issuance", "nfseCapture"] as const;
    const recorded = async () => {
      const on: string[] = [];
      for (const name of names) {
        const status = await f.member.query(releases[name].status, f.ids);
        if (status.releaseRecorded) on.push(name);
      }
      return on;
    };
    const cut = () =>
      site({
        FNFE_CAPTURE_FISCAL: undefined,
        FNFE_ISSUANCE_FISCAL: undefined,
        FNFE_CAPTURE_NFSE_FISCAL: undefined,
      });
    const operator = await person(f.t, f.ids.organizationId, "operator", {
      companyId: f.ids.companyId,
    });
    // Never released: nothing recorded, with the cut or without it.
    expect(await recorded()).toEqual([]);
    cut();
    expect(await recorded()).toEqual([]);
    site();
    for (const name of names) await enable[name]();
    expect(await recorded()).toEqual([...names]);

    for (const name of names) {
      const others = names.filter((other) => other !== name);
      cut();
      expect(await recorded(), name).toEqual([...names]);
      // Turning on stays refused, and who does not manage reads the state and changes nothing.
      await expect(enable[name]()).rejects.toThrow("RELEASE_UNAVAILABLE");
      expect(await operator.query(releases[name].status, f.ids)).toMatchObject({
        available: false,
        releaseRecorded: true,
        canManage: false,
      });
      await expect(operator.mutation(releases[name].disable, f.ids)).rejects.toThrow(
        "SCOPE_DENIED",
      );
      await f.member.mutation(releases[name].disable, f.ids);
      expect(await recorded(), name).toEqual(others);
      await expect(f.member.mutation(releases[name].disable, f.ids)).rejects.toThrow(
        "NOT_RELEASED",
      );
      site();
      expect(await f.states(), name).toEqual({
        nfeCapture: "released",
        issuance: "released",
        nfseCapture: "released",
        [name]: "withdrawn",
      });
      await enable[name]();
    }
  });
});
