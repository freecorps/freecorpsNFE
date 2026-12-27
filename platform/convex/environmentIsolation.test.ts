/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Doc, Id } from "./_generated/dataModel";
import { executionAllowed } from "./lib/operationCore";
import { defaultThresholds } from "./lib/operationalMetrics";
import { productionRequestAllowed } from "./lib/issuanceCore";
import {
  baseEnvironment,
  environmentServed,
  keyEnvironmentServed,
  type EnvironmentPurpose,
} from "./lib/environmentAccess";
import { gunzipSync } from "node:zlib";
import { api } from "./_generated/api";
import { routes } from "../../packages/contracts/src/external";
import { webhookEvents } from "../../packages/contracts/src/webhooks";
import { integrationScopes, releasedProductionScopes } from "../../packages/contracts/src/projects";
import { actor, fixture } from "../../tests/helpers/export-fixture";
import { CAPTURE_TERMS_VERSION } from "./lib/fiscalCaptureRelease";
import { sources } from "../../tests/helpers/convex-sources";
import { archiveCompany, issuerScope, person } from "../../tests/helpers/platform";
import { production as hostedIssuance } from "../../tests/helpers/issuanceProduction";

/**
 * ADR 0007: the environment is resolved per request. The hosted sandbox serves production only to
 * a company whose fiscal capture is released (`captureReleases`), and only for capture,
 * documents, webhooks and monitors, never imports or issuance; a withdrawn release keeps only
 * the reading of what was captured.
 */
const sandboxProfile = {
  APP_ENV: "development",
  PRODUCT_ENV: "sandbox",
  FISCAL_ENV: "disabled",
  FNFE_CRONS: "off",
  EMAIL_MODE: "local",
  WEBHOOK_MODE: "disabled",
  SITE_URL: "http://localhost:5207",
  FNFE_CAPTURE_FISCAL: "enabled",
  CONVEX_SITE_URL: "http://127.0.0.1:3267",
  BETTER_AUTH_SECRET: "synthetic-isolation-secret",
};
const proofProfile = {
  APP_ENV: "validation",
  PRODUCT_ENV: "production",
  FNFE_PROOF_FISCAL_ENV: "production",
  FISCAL_ENV: "disabled",
  FNFE_CRONS: "off",
  EMAIL_MODE: "disabled",
  WEBHOOK_MODE: "disabled",
  SITE_URL: "https://freecorpsnfe-validation.freecorps.workers.dev",
};
const stub = (profile: Record<string, string>) => {
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries(profile)) vi.stubEnv(name, value);
};
beforeEach(() => {
  vi.useFakeTimers();
  stub(sandboxProfile);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const secret = `fnfe_${"a".repeat(43)}`;
/** Writes the release state the approved workflow would leave (`captureRelease.set`). */
const release = (f: Fixture, released: boolean, companyId = f.scope.companyId) =>
  f.t.run(async (ctx) => {
    const { organizationId } = f.scope;
    const prior = await ctx.db
      .query("captureReleases")
      .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
      .unique();
    const version = (prior?.version ?? 0) + 1;
    const fields = { organizationId, companyId, released, blocked: false, minIntervalHours: 1 };
    const eventId = await ctx.db.insert("captureReleaseEvents", {
      ...fields,
      version,
      kind: released ? "console_release" : "console_withdraw",
      ...(released ? { terms: CAPTURE_TERMS_VERSION } : {}),
      revokedKeys: 0,
      reason: "Liberação sintética da captura",
      buildSha: null,
      deployment: "",
      createdAt: Date.now(),
    });
    const state = {
      ...fields,
      releasedBefore: true,
      actor: "operator:freecorps",
      reason: "Liberação sintética da captura",
      version,
      updatedAt: Date.now(),
      eventId,
    };
    if (prior) await ctx.db.replace("captureReleases", prior._id, state);
    else await ctx.db.insert("captureReleases", state);
  });

/** The NFS-e capture release of the company, as its manager would leave it (ADR 0018). */
const releaseNfse = (f: Fixture) =>
  f.t.run(async (ctx) => {
    const { organizationId, companyId } = f.scope;
    const state = { released: true, blocked: false, minIntervalHours: 6 };
    const base = {
      organizationId,
      companyId,
      actor: "operator:freecorps",
      reason: "Liberação sintética da captura de NFS-e",
      version: 1,
    };
    const eventId = await ctx.db.insert("nfseCaptureReleaseEvents", {
      ...base,
      kind: "console_release",
      ...state,
      previous: null,
      buildSha: null,
      deployment: "",
      createdAt: Date.now(),
    });
    await ctx.db.insert("nfseCaptureReleases", {
      ...base,
      ...state,
      releasedBefore: true,
      updatedAt: Date.now(),
      eventId,
    });
  });
const releaseIssuance = (f: Fixture) =>
  f.t.run(async (ctx) => {
    await ctx.db.insert("issuanceGates", {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      production: true,
      releasedBefore: true,
      actor: "operator:freecorps",
      reason: "Liberação sintética da emissão",
      version: 1,
      updatedAt: Date.now(),
    });
  });

const releasedPurposes: EnvironmentPurpose[] = [
  "companies:read",
  "documents:read",
  "connections:read",
  "connections:write",
  "webhooks:manage",
  "observability",
  "capture-processing",
];
const closedPurposes: EnvironmentPurpose[] = [
  "companies:write",
  "documents:import",
  "documents:issue",
  "documents:cancel",
  "certificates:read",
  "certificates:write",
  "references:read",
  "registry:read",
  // Only the NFS-e capture and the issuance open it, in no state of the NF-e capture (#1134).
  "nfse-documents:deliver",
];

type Fixture = Awaited<ReturnType<typeof fixture>>;
/**
 * The fixture's company declared, and its key and grant moved to production, as a phase 3
 * release would leave them. A demonstration company never reaches production.
 */
async function productionKey(f: Fixture) {
  await f.t.run(async (ctx) => {
    await ctx.db.patch("companies", f.scope.companyId, { kind: "declared" });
    const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
    await ctx.db.patch("apiKeys", key._id, {
      environment: "production",
      scopes: [...key.scopes, "companies:read"],
    });
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, {
      environments: ["sandbox", "production"],
      scopes: [...grant.scopes, "companies:read"],
    });
  });
}
const call = (f: Fixture, path: string, environment: string, method = "GET", body?: unknown) =>
  f.t.fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "X-Environment": environment,
      "Content-Type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
const served = (
  f: Fixture,
  environment: Doc<"apiKeys">["environment"],
  purpose: EnvironmentPurpose,
  kind: Doc<"companies">["kind"] = "declared",
) =>
  f.t.run(async (ctx) => {
    const company = (await ctx.db.get("companies", f.scope.companyId))!;
    return environmentServed(ctx, { ...company, kind }, environment, purpose);
  });

// The same sentence for every refusal without a `reason`: it never blames the key (#1324).
const denied = {
  code: "ENVIRONMENT_DENIED",
  message:
    "O pedido não é aceito neste ambiente. Confira se o X-Environment é o da chave, se o recurso é deste ambiente e se a operação está disponível nele para a empresa.",
  retryable: false,
};

describe("environmentServed", () => {
  it("serves only sandbox on a sandbox deployment while no company is released", async () => {
    const f = await fixture();
    expect(baseEnvironment()).toBe("sandbox");
    for (const purpose of [...releasedPurposes, ...closedPurposes]) {
      expect(await served(f, "sandbox", purpose), purpose).toBe(true);
      expect(await served(f, "production", purpose), purpose).toBe(false);
    }
  });
  it("serves in released production exactly the shared scope list the console offers (#512)", async () => {
    const f = await fixture();
    await release(f, true);
    for (const scope of integrationScopes)
      expect(await served(f, "production", scope), scope).toBe(
        (releasedProductionScopes as readonly string[]).includes(scope),
      );
  });
  it("opens production for a released company only for the capture and its documents", async () => {
    const f = await fixture();
    await release(f, true);
    for (const purpose of releasedPurposes)
      expect(await served(f, "production", purpose), purpose).toBe(true);
    for (const purpose of closedPurposes)
      expect(await served(f, "production", purpose), purpose).toBe(false);
    // Sandbox stays served, and a demonstration company never reaches production.
    expect(await served(f, "sandbox", "documents:import")).toBe(true);
    expect(await served(f, "production", "documents:read", "demonstration")).toBe(false);
  });
  it("keeps only reading, and processing what was received, after the release is withdrawn or cut", async () => {
    const f = await fixture();
    const reading: EnvironmentPurpose[] = [
      "companies:read",
      "documents:read",
      "connections:read",
      "capture-processing",
    ];
    const check = async () => {
      for (const purpose of reading)
        expect(await served(f, "production", purpose), purpose).toBe(true);
      for (const purpose of [
        "connections:write",
        "webhooks:manage",
        "observability",
        ...closedPurposes,
      ] as EnvironmentPurpose[])
        expect(await served(f, "production", purpose), purpose).toBe(false);
    };
    await release(f, true);
    await release(f, false);
    await check();
    // Without the deployment switch (the general cut), a released company reads as withdrawn.
    await release(f, true);
    for (const value of ["disabled", "", undefined]) {
      vi.stubEnv("FNFE_CAPTURE_FISCAL", value);
      await check();
    }
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "enabled");
    expect(await served(f, "production", "connections:write")).toBe(true);
  });
  it("keeps a production deployment fixed: production only, never per company", async () => {
    const f = await fixture();
    stub(proofProfile);
    await release(f, true);
    expect(baseEnvironment()).toBe("production");
    for (const purpose of [...releasedPurposes, ...closedPurposes]) {
      expect(await served(f, "production", purpose), purpose).toBe(true);
      expect(await served(f, "sandbox", purpose), purpose).toBe(false);
    }
    expect(await served(f, "production", "documents:read", "demonstration")).toBe(false);
  });
  it("admits a key at the entry only when one of its companies is served", async () => {
    const f = await fixture();
    await productionKey(f);
    const keyServed = (purpose: EnvironmentPurpose) =>
      f.t.run(async (ctx) =>
        keyEnvironmentServed(ctx, (await ctx.db.get("apiKeys", f.scope.keyId))!, purpose),
      );
    expect(await keyServed("companies:read")).toBe(false);
    await release(f, true);
    expect(await keyServed("companies:read")).toBe(true);
    expect(await keyServed("documents:import")).toBe(false);
    // A company of another organization listed on the key does not open it.
    await f.t.run(async (ctx) => {
      const other = await ctx.db.insert("organizations", {
        name: "Outra organização",
        slug: crypto.randomUUID(),
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      await ctx.db.patch("companies", f.scope.companyId, { organizationId: other });
    });
    expect(await keyServed("companies:read")).toBe(false);
  });
});

describe("REST", () => {
  it("refuses a production key on the sandbox site at every entry", async () => {
    const f = await fixture();
    await productionKey(f);
    // Entry checks answer 403; the per-company checks hide the company (404), as before.
    for (const [path, status, code] of [
      ["/v1/companies", 403, "ENVIRONMENT_DENIED"],
      ["/v1/capabilities", 403, "ENVIRONMENT_DENIED"],
      [`/v1/documents?companyId=${f.scope.companyId}`, 404, "NOT_FOUND"],
      [`/v1/documents/${f.documentId}?companyId=${f.scope.companyId}`, 404, "NOT_FOUND"],
    ] as const) {
      const response = await call(f, path, "production");
      expect(response.status, path).toBe(status);
      const { error } = await response.json();
      expect(error.code, path).toBe(code);
      if (status === 403) expect(error, path).toEqual(denied);
    }
    // The sandbox header does not borrow the key into sandbox either.
    const borrowed = await call(f, "/v1/companies", "sandbox");
    expect((await borrowed.json()).error).toEqual(denied);
  });
  it("never shows a sandbox document to a released production key, nor imports there", async () => {
    const f = await fixture();
    await productionKey(f);
    await release(f, true);
    const companies = await call(f, "/v1/companies", "production");
    expect(companies.status).toBe(200);
    expect((await companies.json()).data).toHaveLength(1);
    const list = await call(f, `/v1/documents?companyId=${f.scope.companyId}`, "production");
    expect(list.status).toBe(200);
    expect((await list.json()).data.page).toEqual([]);
    expect(
      (await call(f, `/v1/documents/${f.documentId}?companyId=${f.scope.companyId}`, "production"))
        .status,
    ).toBe(404);
    const imported = await call(f, "/v1/imports", "production", "POST", {
      companyId: f.scope.companyId,
      files: [{ name: "nota.xml", size: 10, sha256: "0".repeat(64) }],
    });
    expect(imported.status).toBe(404);
    expect((await imported.json()).error.code).toBe("NOT_FOUND");
  });
});

describe("GET /v1/capabilities", () => {
  const all = [
    "companies.read",
    "documents.import",
    "documents.read",
    "documents.issue",
    "documents.cancel",
    "webhooks",
    "references.read",
    "connections.read",
    "connections.write",
    "registry.read",
  ];
  const released = [
    "companies.read",
    "documents.read",
    "webhooks",
    "connections.read",
    "connections.write",
  ];
  const withdrawn = ["companies.read", "documents.read", "connections.read"];
  const capabilities = async (f: Fixture, environment: "sandbox" | "production") => {
    const response = await call(f, "/v1/capabilities", environment);
    expect(response.status).toBe(200);
    const { data } = routes.getCapabilities.output.parse(await response.json());
    return { environment: data.environment, models: data.models, capabilities: data.capabilities };
  };
  /** A second declared company of the same organization, listed on the key. */
  const secondCompany = (f: Fixture) =>
    f.t.run(async (ctx) => {
      const { _id, _creationTime, ...company } = (await ctx.db.get(
        "companies",
        f.scope.companyId,
      ))!;
      const id = await ctx.db.insert("companies", {
        ...company,
        kind: "declared",
        cnpj: "11222333000181",
      });
      const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
      await ctx.db.patch("apiKeys", key._id, { companyIds: [...key.companyIds, id] });
      return id;
    });

  it("lists every implemented model and capability to a sandbox key, whatever its scopes", async () => {
    const f = await fixture();
    await release(f, true);
    expect(await capabilities(f, "sandbox")).toEqual({
      environment: "sandbox",
      models: ["55", "57", "65", "67", "nfse"],
      capabilities: all,
    });
  });
  it("lists only the webhook events the key's scopes reach, so SDK 0.3.0 still reads it (#1144)", async () => {
    const f = await fixture();
    const events = async (scopes: readonly (typeof integrationScopes)[number][]) => {
      await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: [...scopes] }));
      const response = await call(f, "/v1/capabilities", "sandbox");
      expect(response.status).toBe(200);
      return routes.getCapabilities.output.parse(await response.json()).data.webhookEvents;
    };
    // The closed list of the published 0.3.0 (packages/sdk/published/0.3.0): one more value and
    // that SDK answers INVALID_RESPONSE. Every scope but the NF-e ones stays inside it.
    const known = [
      "document.received",
      "document.updated",
      "document.event_received",
      "import.completed",
      "connection.attention_required",
      "connection.release_withdrawn",
      "connection.history_limited",
      "issuance.authorized",
      "issuance.rejected",
      "issuance.cancelled",
      "issuance.cancellation_rejected",
    ];
    const older = integrationScopes.filter((scope) => !scope.startsWith("nfe:"));
    expect(await events(older)).toEqual(known);
    expect(await events(["documents:import", "webhooks:manage"])).toEqual(["import.completed"]);
    expect(await events(["companies:read"])).toEqual([]);
    expect(await events(["nfe:issue"])).toEqual([
      "nfe_issuance.authorized",
      "nfe_issuance.rejected",
      "nfe_issuance.denied",
    ]);
    expect(await events(integrationScopes)).toEqual([...webhookEvents]);
  });
  it("lists no event production does not serve, whatever the key's scopes (#1144)", async () => {
    const f = await fixture();
    await productionKey(f);
    await f.t.run((ctx) =>
      ctx.db.patch("apiKeys", f.scope.keyId, { scopes: [...integrationScopes] }),
    );
    const events = async () => {
      const response = await call(f, "/v1/capabilities", "production");
      expect(response.status).toBe(200);
      return routes.getCapabilities.output.parse(await response.json()).data.webhookEvents;
    };
    await release(f, true);
    expect(await events()).toEqual(
      webhookEvents.filter((event) => /^(document|connection)\./.test(event)),
    );
    // Not even a production deployment issues NF-e.
    stub(proofProfile);
    expect(await events()).toEqual(
      webhookEvents.filter((event) => !event.startsWith("nfe_issuance.")),
    );
  });
  it("answers a released production key with production and only what it serves, no NFS-e", async () => {
    const f = await fixture();
    await productionKey(f);
    await release(f, true);
    expect(await capabilities(f, "production")).toEqual({
      environment: "production",
      models: ["55"],
      capabilities: released,
    });
    // The header still has to name the key's environment.
    const borrowed = await call(f, "/v1/capabilities", "sandbox");
    expect(borrowed.status).toBe(403);
    expect((await borrowed.json()).error.code).toBe("ENVIRONMENT_DENIED");
  });
  it("lists everything to a production key on a production deployment", async () => {
    const f = await fixture();
    await productionKey(f);
    stub(proofProfile);
    expect(await capabilities(f, "production")).toEqual({
      environment: "production",
      models: ["55", "57", "65", "67", "nfse"],
      capabilities: all,
    });
  });
  it("lists a capability served for at least one of the key's companies", async () => {
    const f = await fixture();
    await productionKey(f);
    const other = await secondCompany(f);
    // One company released, the other never: the released one opens the capability.
    await release(f, true, other);
    expect(await capabilities(f, "production")).toMatchObject({
      models: ["55"],
      capabilities: released,
    });
    // One withdrawn, the other never released: only reading remains.
    await release(f, false, other);
    expect((await capabilities(f, "production")).capabilities).toEqual(withdrawn);
    // One withdrawn, the other released: the released one still opens writing.
    await release(f, true);
    expect((await capabilities(f, "production")).capabilities).toEqual(released);
    // A company moved to another organization no longer counts for the key.
    await release(f, false);
    await release(f, true, other);
    await f.t.run(async (ctx) => {
      const stranger = await ctx.db.insert("organizations", {
        name: "Outra organização",
        slug: crypto.randomUUID(),
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      await ctx.db.patch("companies", other, { organizationId: stranger });
    });
    expect((await capabilities(f, "production")).capabilities).toEqual(withdrawn);
  });
});

describe("project grants and keys", () => {
  it("lists the grantable companies with their offer and saved version in one query (#512)", async () => {
    const f = await fixture();
    const project = { organizationId: f.scope.organizationId, projectId: f.scope.projectId };
    const declared = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...company } = (await ctx.db.get(
        "companies",
        f.scope.companyId,
      ))!;
      return ctx.db.insert("companies", { ...company, kind: "declared", cnpj: "11222333000181" });
    });
    const candidates = async (
      client: Awaited<ReturnType<typeof actor>>["client"],
      args = project,
    ) =>
      (
        await client.query(api.projects.grantCandidates, {
          ...args,
          contextKey: "test",
          paginationOpts: { numItems: 10, cursor: null },
        })
      ).page;
    const owner = await actor(f);
    const byId = async () =>
      Object.fromEntries((await candidates(owner.client)).map((c) => [c.companyId, c]));
    let listed = await byId();
    // The demonstration company is Sandbox only; the fixture's grant keeps its version.
    expect(listed[f.scope.companyId]).toMatchObject({
      kind: "demonstration",
      offeredEnvironments: ["sandbox"],
      grantVersion: 1,
    });
    expect(listed[declared]).toMatchObject({
      kind: "declared",
      offeredEnvironments: ["sandbox"],
      grantVersion: 0,
    });
    await release(f, true, declared);
    listed = await byId();
    expect(listed[declared]!.offeredEnvironments).toEqual(["sandbox", "production"]);
    // A removed grant keeps its version, which the next save must name.
    await owner.client.mutation(api.projects.revokeCompany, {
      ...project,
      companyId: f.scope.companyId,
      expectedVersion: 1,
    });
    expect((await byId())[f.scope.companyId]!.grantVersion).toBe(2);
    // Who cannot integrate, or asks with another organization's project, gets nothing.
    const viewer = await actor(f, "viewer");
    await expect(candidates(viewer.client)).rejects.toThrow("ACCESS_DENIED");
    const stranger = await f.t.run((ctx) =>
      ctx.db.insert("organizations", {
        name: "Outra organização",
        slug: crypto.randomUUID(),
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    await expect(
      candidates(owner.client, { ...project, organizationId: stranger }),
    ).rejects.toThrow("ACCESS_DENIED");
    // A developer sees only the companies of their own concessions, on a project they created.
    const developer = await actor(f, "developer");
    const own = await f.t.run(async (ctx) => {
      await ctx.db.insert("companyGrants", {
        organizationId: f.scope.organizationId,
        companyId: declared,
        membershipId: developer.membershipId,
        membershipEpoch: 0,
        active: true,
        version: 1,
        updatedAt: Date.now(),
      });
      return ctx.db.insert("projects", {
        organizationId: f.scope.organizationId,
        name: "Projeto do desenvolvedor",
        externalReference: "dev",
        state: "active",
        version: 1,
        accessEpoch: 0,
        creatorMembershipId: developer.membershipId,
        creatorEpoch: 0,
        createdAt: Date.now(),
      });
    });
    await expect(candidates(developer.client)).rejects.toThrow("ACCESS_DENIED");
    const mine = await candidates(developer.client, { ...project, projectId: own });
    expect(mine.map((c) => c.companyId)).toEqual([declared]);
  });

  it("offer Produção to a new grant or key only while the company's capture is released", async () => {
    const f = await fixture();
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { kind: "declared" }));
    const owner = await actor(f);
    const project = { organizationId: f.scope.organizationId, projectId: f.scope.projectId };
    const offered = () =>
      owner.client.query(api.projects.offeredEnvironments, {
        ...project,
        companyId: f.scope.companyId,
      });
    const grantVersion = () =>
      f.t.run(async (ctx) => {
        const grant = await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_companyId", (q) =>
            q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
          )
          .unique();
        return grant?.version ?? 0;
      });
    const grant = async (environments: ("sandbox" | "production")[]) =>
      owner.client.mutation(api.projects.grantCompany, {
        ...project,
        companyId: f.scope.companyId,
        scopes: ["companies:read", "documents:read", "webhooks:manage"],
        environments,
        expectedVersion: await grantVersion(),
      });
    const key = (name: string) =>
      owner.client.action(api.keys.create, {
        ...project,
        name,
        scopes: ["documents:read"],
        environment: "production",
        companyIds: [f.scope.companyId],
        expiresAt: Date.now() + 86_400_000,
      });
    expect(await offered()).toEqual(["sandbox"]);
    // Before the release, the server refuses Produção in the grant, not only the console (#493).
    const before = await grantVersion();
    await expect(grant(["sandbox", "production"])).rejects.toThrow("ENVIRONMENT_DENIED");
    expect(await grantVersion()).toBe(before);
    await grant(["sandbox"]);
    await expect(key("antes")).rejects.toThrow("GRANT_DENIED");
    await release(f, true);
    expect(await offered()).toEqual(["sandbox", "production"]);
    await grant(["sandbox", "production"]);
    const listed = await owner.client.query(api.projects.companies, {
      ...project,
      contextKey: "test",
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(listed.page[0]).toMatchObject({
      environments: ["sandbox", "production"],
      offeredEnvironments: ["sandbox", "production"],
    });
    expect((await key("produção")).secretOnce).toMatch(/^fnfe_/);
    const webhooks = () =>
      owner.client.query(api.webhooks.list, {
        ...project,
        companyId: f.scope.companyId,
        environment: "production",
      });
    expect(await webhooks()).toEqual([]);
    // Withdrawn: the saved grant stays editable as it is, and no new production key is issued.
    await release(f, false);
    expect(await offered()).toEqual(["sandbox"]);
    await grant(["sandbox", "production"]);
    vi.advanceTimersByTime(60_000);
    await expect(key("depois")).rejects.toThrow("ENVIRONMENT_DENIED");
    // The listing stays, to switch off and delete what was left on (#1040).
    expect(await webhooks()).toEqual([]);
    // Produção dropped from the grant cannot come back while the capture is off.
    await grant(["sandbox"]);
    await expect(grant(["sandbox", "production"])).rejects.toThrow("ENVIRONMENT_DENIED");
    // A grant saved with Produção stays removable after the withdrawal, and a revoked one does not
    // keep Produção for the next grant.
    await release(f, true);
    await grant(["sandbox", "production"]);
    await release(f, false);
    await owner.client.mutation(api.projects.revokeCompany, {
      ...project,
      companyId: f.scope.companyId,
      expectedVersion: await grantVersion(),
    });
    await expect(grant(["sandbox", "production"])).rejects.toThrow("ENVIRONMENT_DENIED");
    await grant(["sandbox"]);
  });

  it("names every release that offers Produção to the grant, and what each one serves (#479, #1135)", async () => {
    const f = await fixture();
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { kind: "declared" }));
    // The hosted site, where the three releases may open Produção.
    const site = {
      ...hostedIssuance,
      FNFE_CAPTURE_FISCAL: "enabled",
      FNFE_CAPTURE_NFSE_FISCAL: "enabled",
    };
    stub(site);
    const owner = await actor(f);
    const args = {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      companyId: f.scope.companyId,
    };
    const releases = () => owner.client.query(api.projects.productionReleases, args);
    const offered = () => owner.client.query(api.projects.offeredEnvironments, args);
    const serves = (purpose: EnvironmentPurpose) =>
      f.t.run(async (ctx) =>
        environmentServed(
          ctx,
          (await ctx.db.get("companies", f.scope.companyId))!,
          "production",
          purpose,
        ),
      );
    const none = { capture: false, nfseCapture: false, issuance: false, cancellation: false };
    expect(await releases()).toEqual({
      capture: false,
      nfseCapture: false,
      issuance: false,
      withdrawn: none,
    });
    expect(await offered()).toEqual(["sandbox"]);
    for (const capture of [false, true])
      for (const nfseCapture of [false, true])
        for (const issuance of [false, true]) {
          // Never released, not withdrawn: a withdrawn release would still serve reading.
          await f.t.run(async (ctx) => {
            for (const table of [
              "captureReleases",
              "nfseCaptureReleases",
              "issuanceGates",
            ] as const)
              for (const row of await ctx.db.query(table).collect())
                await ctx.db.delete(table, row._id);
          });
          if (capture) await release(f, true);
          if (nfseCapture) await releaseNfse(f);
          if (issuance) await releaseIssuance(f);
          const any = capture || nfseCapture || issuance;
          const state = JSON.stringify({ capture, nfseCapture, issuance });
          expect(await releases(), state).toEqual({
            capture,
            nfseCapture,
            issuance,
            withdrawn: none,
          });
          // A release the form does not know would offer Produção and deny it in the help.
          expect(await offered(), state).toEqual(any ? ["sandbox", "production"] : ["sandbox"]);
          // What the grant form says of each release (`productionHelp`).
          expect(
            {
              read: await serves("documents:read"),
              webhooks: await serves("webhooks:manage"),
              capture: await serves("connections:write"),
              nfseCapture: await serves("nfse-connections:write"),
              issue: await serves("documents:issue"),
              cancel: await serves("documents:cancel"),
              import: await serves("documents:import"),
            },
            state,
          ).toEqual({
            read: any,
            webhooks: any,
            capture,
            nfseCapture,
            issue: issuance,
            cancel: issuance,
            import: false,
          });
        }
    // Each general cut closes its own release, for every company, and no other.
    stub({ ...site, FNFE_ISSUANCE_FISCAL: "disabled" });
    expect(await releases()).toEqual({
      capture: true,
      nfseCapture: true,
      issuance: false,
      withdrawn: { ...none, issuance: true },
    });
    stub({ ...site, FNFE_CAPTURE_NFSE_FISCAL: "disabled" });
    expect(await releases()).toEqual({
      capture: true,
      nfseCapture: false,
      issuance: true,
      withdrawn: { ...none, nfseCapture: true },
    });
    // Isolation between organizations and company grants: publicSurface.test.ts sweeps it.
  });

  it("tells a company that never opened Produção from one that withdrew, and what stays served (#1189)", async () => {
    const f = await fixture();
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { kind: "declared" }));
    const site = {
      ...hostedIssuance,
      FNFE_CAPTURE_FISCAL: "enabled",
      FNFE_CAPTURE_NFSE_FISCAL: "enabled",
    };
    const owner = await actor(f);
    const args = {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      companyId: f.scope.companyId,
    };
    for (const capture of [false, true])
      for (const nfseCapture of [false, true])
        for (const issuance of ["none", "withdrawn", "cut"] as const) {
          stub(site);
          await f.t.run(async (ctx) => {
            for (const table of [
              "captureReleases",
              "nfseCaptureReleases",
              "issuanceGates",
            ] as const)
              for (const row of await ctx.db.query(table).collect())
                await ctx.db.delete(table, row._id);
          });
          if (capture) {
            await release(f, true);
            await release(f, false);
          }
          if (nfseCapture) await releaseNfse(f);
          if (issuance !== "none") await releaseIssuance(f);
          await f.t.run(async (ctx) => {
            for (const row of await ctx.db.query("nfseCaptureReleases").collect())
              await ctx.db.patch("nfseCaptureReleases", row._id, { released: false });
            for (const row of await ctx.db.query("issuanceGates").collect())
              await ctx.db.patch("issuanceGates", row._id, {
                production: false,
                blocked: issuance === "cut",
              });
          });
          const state = JSON.stringify({ capture, nfseCapture, issuance });
          const issued = issuance !== "none";
          expect(await owner.client.query(api.projects.offeredEnvironments, args), state).toEqual([
            "sandbox",
          ]);
          expect(await owner.client.query(api.projects.productionReleases, args), state).toEqual({
            capture: false,
            nfseCapture: false,
            issuance: false,
            withdrawn: {
              capture,
              nfseCapture,
              issuance: issued,
              cancellation: issuance === "withdrawn",
            },
          });
          // Every purpose, by type: when a new one, or a change in what a withdrawal keeps, fails
          // here, review what `closedProductionHelp` says as well.
          const any = capture || nfseCapture || issued;
          const expected: Record<EnvironmentPurpose, boolean> = {
            "companies:read": any,
            "documents:read": any,
            "connections:read": capture,
            "nfse-connections:read": nfseCapture,
            "nfse-documents:deliver": nfseCapture || issued,
            "webhooks:manage": issued,
            // Inside the product, not a call of the project.
            observability: issued,
            "capture-processing": capture || nfseCapture,
            // Reached after the withdrawal, then decided by the issuance gate below.
            "documents:issue": issued,
            "documents:cancel": issued,
            "documents:import": false,
            "connections:write": false,
            "nfse-connections:write": false,
            "companies:write": false,
            "nfe:issue": false,
            "nfe:cancel": false,
            "certificates:read": false,
            "certificates:write": false,
            "references:read": false,
            "registry:read": false,
          };
          const actual = await f.t.run(async (ctx) => {
            const company = (await ctx.db.get("companies", f.scope.companyId))!;
            const purposes = Object.keys(expected) as EnvironmentPurpose[];
            const served = await Promise.all(
              purposes.map(
                async (purpose) =>
                  [purpose, await environmentServed(ctx, company, "production", purpose)] as const,
              ),
            );
            return {
              served: Object.fromEntries(served),
              issue: await productionRequestAllowed(ctx, company, "issue"),
              cancel: await productionRequestAllowed(ctx, company, "cancel"),
            };
          });
          expect(actual, state).toEqual({
            served: expected,
            issue: false,
            cancel: issuance === "withdrawn",
          });
        }
  });

  it("says whether the webhooks of Produção are served and why not, by the server's rule (#1012)", async () => {
    const f = await fixture();
    stub({ ...hostedIssuance, FNFE_CAPTURE_FISCAL: "enabled" });
    const owner = await actor(f);
    const project = { organizationId: f.scope.organizationId, projectId: f.scope.projectId };
    await f.t.run(async (ctx) => {
      const grant = (await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
        )
        .unique())!;
      await ctx.db.patch("projectCompanies", grant._id, {
        environments: ["sandbox", "production"],
        scopes: [...new Set([...grant.scopes, "companies:read", "webhooks:manage"] as const)],
      });
    });
    const availability = async () =>
      (
        await owner.client.query(api.projects.companies, {
          ...project,
          contextKey: "test",
          paginationOpts: { numItems: 10, cursor: null },
        })
      ).page[0]!.webhookProduction;
    const webhooks = () =>
      owner.client.query(api.webhooks.list, {
        ...project,
        companyId: f.scope.companyId,
        environment: "production",
      });
    const issuance = (production: boolean) =>
      f.t.run(async (ctx) => {
        const prior = await ctx.db
          .query("issuanceGates")
          .withIndex("by_companyId", (q) => q.eq("companyId", f.scope.companyId))
          .unique();
        if (prior) await ctx.db.patch("issuanceGates", prior._id, { production });
        else
          await ctx.db.insert("issuanceGates", {
            organizationId: f.scope.organizationId,
            companyId: f.scope.companyId,
            production,
            releasedBefore: true,
            actor: "operator:freecorps",
            reason: "Liberação sintética da emissão",
            version: 1,
            updatedAt: Date.now(),
          });
      });
    const create = () =>
      owner.client.mutation(api.webhooks.create, {
        ...project,
        companyId: f.scope.companyId,
        environment: "production",
        name: "Destino sintético",
        url: "https://receiver.example.com/webhook",
        events: [],
      });
    // "served" also creates (here refused only by the empty list of events); the listing alone
    // stays after the capture is withdrawn (#1040).
    const expectServed = async (served: boolean, listed = served) => {
      if (listed) expect(await webhooks()).toEqual([]);
      else await expect(webhooks()).rejects.toThrow("NOT_FOUND");
      await expect(create()).rejects.toThrow(served ? "INVALID_REQUEST" : "NOT_FOUND");
    };
    expect(await availability()).toBe("demonstration");
    await expectServed(false);
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { kind: "declared" }));
    expect(await availability()).toBe("never_released");
    await expectServed(false);
    await release(f, true);
    expect(await availability()).toBe("served");
    await expectServed(true);
    // The withdrawn capture keeps reading what it captured; of the webhooks, only the listing.
    await release(f, false);
    expect(await availability()).toBe("capture_withdrawn");
    await expectServed(false, true);
    // Issuance without capture, and after it is withdrawn or cut: still served, though no longer
    // offered to a new grant.
    await issuance(true);
    expect(await availability()).toBe("served");
    await expectServed(true);
    await issuance(false);
    expect(await availability()).toBe("served");
    await expectServed(true);
    expect(
      await owner.client.query(api.projects.offeredEnvironments, {
        ...project,
        companyId: f.scope.companyId,
      }),
    ).toEqual(["sandbox"]);
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "disabled");
    expect(await availability()).toBe("served");
    await expectServed(true);
  });
});

describe("destinos de webhook sem uso novo (#1040)", () => {
  /** A destination of Produção, created while the capture was released. */
  async function destination(kind: "withdrawn" | "archived") {
    const f = await fixture();
    vi.stubEnv("FNFE_WEBHOOK_MASTER_KEY", "ab".repeat(32));
    await productionKey(f);
    await f.t.run(async (ctx) => {
      const grant = (await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
        )
        .unique())!;
      await ctx.db.patch("projectCompanies", grant._id, {
        scopes: [...new Set([...grant.scopes, "documents:read", "webhooks:manage"] as const)],
      });
    });
    await release(f, true);
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const where = {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      companyId: f.scope.companyId,
      environment: "production" as const,
    };
    const fields = {
      name: "Destino sintético",
      url: "https://receiver.example.com/webhook",
      events: ["document.received" as const],
    };
    const created = await owner.mutation(api.webhooks.create, { ...where, ...fields });
    const endpointId = created.endpoint.id;
    if (kind === "withdrawn") await release(f, false);
    else await archiveCompany(f.t, f.scope.companyId);
    return { f, owner, where, fields, endpointId };
  }

  it.each(["withdrawn", "archived"] as const)(
    "lista, desliga e exclui, sem criar nem religar (%s)",
    async (kind) => {
      const { owner, where, fields, endpointId } = await destination(kind);
      expect(await owner.query(api.webhooks.list, where)).toMatchObject([
        { id: endpointId, active: true },
      ]);
      const refused = kind === "archived" ? "COMPANY_ARCHIVED" : "NOT_FOUND";
      await expect(owner.mutation(api.webhooks.create, { ...where, ...fields })).rejects.toThrow(
        refused,
      );
      const save = (active: boolean, expectedVersion: number) =>
        owner.mutation(api.webhooks.update, { ...fields, endpointId, active, expectedVersion });
      expect(await save(false, 1)).toMatchObject({ active: false });
      await expect(save(true, 2)).rejects.toThrow(refused);
      expect(await owner.query(api.webhooks.list, where)).toMatchObject([{ active: false }]);
      await owner.mutation(api.webhooks.remove, { endpointId, expectedVersion: 2 });
      expect(await owner.query(api.webhooks.list, where)).toEqual([]);
    },
  );

  it("com a captura retirada, editar ligado, testar, rotacionar e ler entregas seguem recusados", async () => {
    const { owner, fields, endpointId } = await destination("withdrawn");
    const history = { endpointId, paginationOpts: { numItems: 5, cursor: null } };
    for (const run of [
      () =>
        owner.mutation(api.webhooks.update, {
          ...fields,
          name: "Outro nome",
          endpointId,
          active: true,
          expectedVersion: 1,
        }),
      () => owner.mutation(api.webhooks.test, { endpointId, key: "teste-retirada" }),
      () => owner.mutation(api.webhooks.rotate, { endpointId, expectedVersion: 1, overlapMs: 0 }),
      () => owner.query(api.webhooks.deliveries, history),
    ])
      await expect(run()).rejects.toThrow("NOT_FOUND");
  });

  it.each(["withdrawn", "archived"] as const)(
    "papel sem integrações, login sem vínculo e outra organização não listam (%s)",
    async (kind) => {
      const { f, where } = await destination(kind);
      const other = await issuerScope(f.t, {
        keyHash: "f".repeat(64),
        kind: "declared",
        grantScopes: ["webhooks:manage"],
        keyScopes: [],
      });
      const outsider = await person(f.t, other.organizationId, "owner");
      await expect(f.t.query(api.webhooks.list, where)).rejects.toThrow("UNAUTHENTICATED");
      for (const client of [
        await person(f.t, f.scope.organizationId, "viewer"),
        await person(f.t, f.scope.organizationId, "operator"),
        await person(f.t, f.scope.organizationId, "developer"),
        outsider,
      ])
        await expect(client.query(api.webhooks.list, where)).rejects.toThrow("ACCESS_DENIED");
      // Nor by naming its own organization over the project and company of the other.
      await expect(
        outsider.query(api.webhooks.list, {
          ...where,
          organizationId: other.organizationId,
        }),
      ).rejects.toThrow("ACCESS_DENIED");
    },
  );
});

describe("CT-e capture (#542)", () => {
  it("never opens production for the CT-e, even with the NF-e capture released", async () => {
    const f = await fixture();
    await productionKey(f);
    await f.t.run(async (ctx) => {
      const scopes = ["connections:read", "connections:write"] as const;
      const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
      await ctx.db.patch("apiKeys", key._id, { scopes: [...key.scopes, ...scopes] });
      const grant = (await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
        )
        .unique())!;
      await ctx.db.patch("projectCompanies", grant._id, { scopes: [...grant.scopes, ...scopes] });
    });
    const activate = async () => {
      const response = await call(f, "/v1/connections/cte", "production", "POST", {
        companyId: f.scope.companyId,
        action: "activate",
      });
      const { error } = await response.json();
      if (response.status === 403) expect(error).toEqual(denied);
      return [response.status, error.code];
    };
    const read = async () => {
      const path = `/v1/connections/cte?companyId=${f.scope.companyId}`;
      const response = await call(f, path, "production");
      const { data, error } = await response.json();
      return [response.status, error?.code ?? data];
    };
    // The guide and `controlCteCapture` name these answers (#1309). Never released, the company
    // has no production connection at all.
    expect([await read(), await activate()]).toEqual([
      [404, "NOT_FOUND"],
      [404, "NOT_FOUND"],
    ]);
    await release(f, true);
    // The NF-e release serves the key's production connections...
    expect(await served(f, "production", "connections:write")).toBe(true);
    // ...but the CT-e has no release of its own: activation is refused before any write.
    expect([await read(), await activate()]).toEqual([
      [200, null],
      [403, "ENVIRONMENT_DENIED"],
    ]);
    // Withdrawn, only the reading stays.
    await release(f, false);
    expect([await read(), await activate()]).toEqual([
      [200, null],
      [404, "NOT_FOUND"],
    ]);
    expect(await f.t.run((ctx) => ctx.db.query("captureStreams").take(5))).toEqual([]);
  });
});

describe("workers and exports", () => {
  it("stops a production operation at the worker until its company is released", async () => {
    const f = await fixture();
    await productionKey(f);
    const allowed = () =>
      f.t.run(async (ctx) => {
        const op = (await ctx.db.query("operations").first())!;
        return executionAllowed(ctx, op);
      });
    expect(await allowed()).toBe(true);
    await f.t.run(async (ctx) => {
      const op = (await ctx.db.query("operations").first())!;
      await ctx.db.patch("operations", op._id, { environment: "production" });
    });
    expect(await allowed()).toBe(false);
    // Released, an import operation still never runs in production on the sandbox site.
    await release(f, true);
    expect(await allowed()).toBe(false);
  });
  it("exports a released company's production documents, by document and by organization", async () => {
    const f = await fixture();
    await productionKey(f);
    // The captured document, as the production capture leaves it.
    await f.t.run(async (ctx) => {
      await ctx.db.patch("fiscalDocuments", f.documentId, { environment: "production" });
      for (const artifact of await ctx.db
        .query("documentArtifacts")
        .withIndex("by_documentId", (q) => q.eq("documentId", f.documentId))
        .collect())
        await ctx.db.patch("documentArtifacts", artifact._id, { environment: "production" });
    });
    const owner = await actor(f);
    const organization = {
      organizationId: f.scope.organizationId,
      selection: { kind: "organization" as const },
      environment: "production" as const,
    };
    // Before the release, Produção is neither offered nor accepted.
    expect(
      await owner.client.query(api.exports.environments, {
        organizationId: f.scope.organizationId,
      }),
    ).toEqual(["sandbox"]);
    await expect(
      owner.client.mutation(api.exports.create, { ...organization, key: "before" }),
    ).rejects.toThrow("ENVIRONMENT_DENIED");
    await release(f, true);
    expect(
      await owner.client.query(api.exports.environments, {
        organizationId: f.scope.organizationId,
      }),
    ).toEqual(["sandbox", "production"]);
    const byKey = await call(f, "/v1/exports", "production", "POST", {
      companyId: f.scope.companyId,
      documentId: f.documentId,
    });
    expect(byKey.status).toBe(200);
    const document = (await byKey.json()).data as { id: Doc<"documentExports">["_id"] };
    expect((await f.finish(document.id)).state).toBe("succeeded");
    const job = await owner.client.mutation(api.exports.create, { ...organization, key: "org" });
    expect(job.environment).toBe("production");
    expect((await f.finish(job.id)).state).toBe("succeeded");
    // The organization's trail shows both environments: each export's line says which (#1508).
    const trail = await f.t.run((ctx) => ctx.db.query("operationalAudit").collect());
    expect(
      trail.flatMap((row) => (row.target === job.id ? [[row.action, row.environment]] : [])),
    ).toEqual([
      ["export.requested", "production"],
      ["export.succeeded", "production"],
    ]);
    const content = await f.t.run(async (ctx) => {
      const parts = await ctx.db
        .query("exportParts")
        .filter((q) => q.eq(q.field("exportId"), job.id))
        .collect();
      const texts: string[] = [];
      for (const part of parts) {
        const blob = (await ctx.storage.get(part.storageId))!;
        texts.push(gunzipSync(Buffer.from(await blob.arrayBuffer())).toString());
      }
      return texts.join("\n");
    });
    expect(content).toContain(`"id":"${f.documentId}"`);
    expect(content).toContain('"environment":"production"');
    // Withdrawn, what was already captured can still be exported.
    await release(f, false);
    vi.advanceTimersByTime(60_000);
    const after = await owner.client.mutation(api.exports.create, { ...organization, key: "late" });
    expect((await f.finish(after.id)).state).toBe("succeeded");
  });
  it("refuses a production document export on the sandbox site", async () => {
    const f = await fixture();
    const { id } = await f.create();
    await f.t.run((ctx) => ctx.db.patch("documentExports", id, { environment: "production" }));
    await expect(f.finish(id)).rejects.toThrow("ENVIRONMENT_DENIED");
  });
});

describe("editar um monitor (#1508)", () => {
  /** The same company and project monitored in both environments, both at the first generation. */
  async function monitors() {
    const f = await fixture();
    await release(f, true);
    await productionKey(f);
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const args = {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      companyId: f.scope.companyId,
      ownerMembershipId: owner.membershipId,
      enabled: true,
      notify: true,
      thresholds: defaultThresholds,
      expectedGeneration: 0,
    };
    const create = (environment: "sandbox" | "production") =>
      owner.mutation(api.observability.configure, { ...args, environment });
    const ids = { sandbox: await create("sandbox"), production: await create("production") };
    const row = (id: Id<"operationalMonitors">) =>
      f.t.run(async (ctx) => (await ctx.db.get("operationalMonitors", id))!);
    const change = {
      ...args,
      notify: false,
      thresholds: { ...defaultThresholds, lease: 7 },
      expectedGeneration: 1,
    };
    return { f, owner, ids, row, change };
  }

  it.each([
    ["production", "sandbox"],
    ["sandbox", "production"],
  ] as const)(
    "o de %s grava nele, também com a tela em %s e gerações iguais",
    async (edited, other) => {
      const { f, owner, ids, row, change } = await monitors();
      const untouched = await row(ids[other]);
      expect([untouched.generation, (await row(ids[edited])).generation]).toEqual([1, 1]);
      // The caller names the other environment: the monitor's own prevails.
      const saved = await owner.mutation(api.observability.configure, {
        ...change,
        monitorId: ids[edited],
        environment: other,
      });
      expect(saved).toBe(ids[edited]);
      expect(await row(ids[edited])).toMatchObject({
        environment: edited,
        generation: 2,
        notify: false,
        thresholds: { lease: 7 },
      });
      expect(await row(ids[other])).toEqual(untouched);
      const trail = await f.t.run((ctx) => ctx.db.query("operationalAudit").order("desc").first());
      expect(trail).toMatchObject({
        action: "monitor.configured",
        target: ids[edited],
        environment: edited,
      });
    },
  );

  it("sem dizer qual monitor, ou com o de outra organização, nada muda", async () => {
    const { f, owner, ids, row, change } = await monitors();
    const before = [await row(ids.sandbox), await row(ids.production)];
    for (const environment of ["sandbox", "production"] as const)
      for (const expectedGeneration of [0, 1])
        await expect(
          owner.mutation(api.observability.configure, {
            ...change,
            environment,
            expectedGeneration,
          }),
        ).rejects.toThrow("OPERATION_CONFLICT");
    const foreign = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...organization } = (await ctx.db.get(
        "organizations",
        f.scope.organizationId,
      ))!;
      const { _id: _monitor, _creationTime: _created, ...monitor } = before[0]!;
      const organizationId = await ctx.db.insert("organizations", {
        ...organization,
        slug: "outra-organizacao",
      });
      return ctx.db.insert("operationalMonitors", { ...monitor, organizationId });
    });
    const theirs = await row(foreign);
    await expect(
      owner.mutation(api.observability.configure, {
        ...change,
        monitorId: foreign,
        environment: "sandbox",
      }),
    ).rejects.toThrow("OPERATION_CONFLICT");
    expect(await row(foreign)).toEqual(theirs);
    expect([await row(ids.sandbox), await row(ids.production)]).toEqual(before);
  });
});

it("reads PRODUCT_ENV only in the deployment gates, never in an access check", () => {
  const readers = Object.entries(sources)
    .filter(
      ([path, text]) =>
        !path.includes("/_generated/") &&
        /process\.env(\.PRODUCT_ENV\b|\[\s*["'`]PRODUCT_ENV["'`]\s*\])/.test(text),
    )
    .map(([path]) => path.replace("../../platform/convex/", ""))
    .sort();
  // Only `environment.ts` checks the profile by name, and `freecorps/no-process-env` keeps it that
  // way (#130). Access goes through `lib/environmentAccess.ts`.
  expect(readers).toEqual([]);
});

it("leaves the issuance gates to the validated profile, with no variable read of their own", () => {
  // #130: these modules take the fiscal and issuance profile from `requirePlatformEnvironment`,
  // so a partial or invalid combination is refused there instead of passing a loose read.
  // Every issuance module, the NFS-e profiles and the vault, found by name so a new one is covered.
  const issuance = Object.keys(sources)
    .map((path) => path.replace("../../platform/convex/", ""))
    .filter((path) => /^(lib\/)?(issuance|nfseProfile)\w*\.ts$|^certificateUse\.ts$/.test(path));
  expect(issuance).toEqual(
    expect.arrayContaining(["certificateUse.ts", "issuance.ts", "lib/issuanceRelease.ts"]),
  );
  const readers = issuance.filter((path) =>
    /process\.env\b(?!`)/.test(sources[`../../platform/convex/${path}`]!),
  );
  expect(readers).toEqual([]);
});

it("leaves the capture gates to the validated profile, with no variable read of their own", () => {
  // #130: the capture, its release and supervision, the #50 proof policy and the synthetic source
  // take the switches, the transport and the proof from `requirePlatformEnvironment`. Found by
  // name so a new capture module is covered.
  const capture = Object.keys(sources)
    .map((path) => path.replace("../../platform/convex/", ""))
    .filter((path) =>
      /^(lib\/)?(capture|siteCapture|fiscalCapture|fiscalProof)\w*\.ts$|^testing\/captureProof\.ts$/.test(
        path,
      ),
    );
  expect(capture).toEqual(
    expect.arrayContaining([
      "captureWorker.ts",
      "captures.ts",
      "lib/fiscalProof.ts",
      "lib/siteCapture.ts",
      "testing/captureProof.ts",
    ]),
  );
  const readers = capture.filter((path) =>
    /process\.env\b(?!`)/.test(sources[`../../platform/convex/${path}`]!),
  );
  expect(readers).toEqual([]);
});
