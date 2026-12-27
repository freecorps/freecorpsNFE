import { beforeEach, afterEach, it, expect, vi } from "vite-plus/test";
import { internal, api } from "./_generated/api";
import { routes, errorResponse } from "../../packages/contracts/src/external";
import { actor, fixture, documentsFixture } from "../../tests/helpers/documents";
import { companyGrant, membership, signedIn } from "../../tests/helpers/platform";
import { denialCode } from "./lib/organizationAccess";

/** Who reads documents: scopes, revoked keys, members and grants, and the sandbox capabilities. */
beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5190",
    CONVEX_SITE_URL: "http://127.0.0.1:3239",
    BETTER_AUTH_SECRET: "synthetic-import-secret",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("requires documents:read independently of import rights and rejects revoked keys after warm reads", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml();
  const detail = (await (await f.get(`/v1/documents/${imported.file.documentId}`)).json()).data;
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["documents:import"] }));
  expect((await f.get()).status).toBe(403);
  expect((await f.get(`/v1/document-artifacts/${detail.version.artifactId}/original`)).status).toBe(
    403,
  );
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["documents:read"] }));
  expect((await f.get()).status).toBe(200);
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
  expect((await f.get()).status).toBe(401);
  expect((await f.get(`/v1/document-artifacts/${detail.version.artifactId}/original`)).status).toBe(
    401,
  );
});
it("revoking the company grant denies the warmed import-to-document journey, including outstanding upload tickets", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml(),
    pending = await f.reserve(f.bytes, "pending");
  const filePath = `/v1/imports/${imported.batch.importId}/files/${imported.batch.fileIds[0]}`;
  const paths = [
    `/v1/imports/${imported.batch.importId}`,
    `${filePath}/history`,
    `/v1/documents?companyId=${f.scope.companyId}`,
    ...["", "/items", "/versions", "/events"].map(
      (suffix) =>
        `/v1/documents/${imported.file.documentId}${suffix}?companyId=${f.scope.companyId}${suffix === "/items" ? `&versionId=${imported.file.versionId}` : ""}`,
    ),
    `/v1/document-artifacts/${imported.version.artifactId}/original?companyId=${f.scope.companyId}`,
  ];
  for (const path of paths) expect((await f.request(path, "GET")).status, path).toBe(200);
  const uploadPath = `/v1/imports/${pending.importId}/files/${pending.fileIds[0]}/upload`;
  const ticket = (await (await f.request(uploadPath)).json()).data;
  await f.t.run(async (ctx) => {
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, { active: false });
  });
  const status = 404;
  for (const path of paths) {
    const response = await f.request(path, "GET");
    expect(response.status, path).toBe(status);
    expect(response.headers.get("cache-control"), path).toBe("no-store");
  }
  for (const path of [uploadPath, `${filePath}/confirm`, `${filePath}/reprocess`])
    expect((await f.request(path)).status, path).toBe(status);
  const response = await f.t.fetch("/v1/import-upload", {
    method: "POST",
    headers: { "X-Upload-Token": ticket.token },
    body: new Uint8Array(f.bytes),
  });
  expect(response.status).toBe(status);
  expect((await f.t.run((ctx) => ctx.db.get("importFiles", pending.fileIds[0]!)))!.state).toBe(
    "reserved",
  );
});

it.each(["member"] as const)(
  "revoking %s denies human history, items, resume and previously issued download tickets",
  async (revocation) => {
    const f = await documentsFixture(),
      imported = await f.importXml();
    // An operator reaches the company through its own grant, never the integration's.
    const owner = await actor(f.t, f.scope.organizationId, "operator");
    const companyGrant = await f.t.run((ctx) =>
      ctx.db.insert("companyGrants", {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        membershipId: owner.membershipId,
        membershipEpoch: 0,
        active: true,
        version: 1,
        updatedAt: Date.now(),
      }),
    );
    const fileId = imported.batch.fileIds[0]!;
    const doc = { ...f.queryScope, documentId: imported.file.documentId! };
    const pagination = { cursor: null, limit: 10 };
    const reads = [
      () =>
        owner.client.query(api.imports.selected, {
          ...f.queryScope,
          batch: imported.batch.importId,
        }),
      () => owner.client.query(api.imports.recent, f.queryScope),
      () => owner.client.query(api.documents.list, { ...f.queryScope, ...pagination }),
      () => owner.client.action(api.documentContentNode.documentDetailRead, doc),
      () =>
        owner.client.action(api.documentContentNode.documentItemsRead, {
          ...doc,
          ...pagination,
          versionId: imported.file.versionId!,
        }),
      () =>
        owner.client.action(api.documentContentNode.documentVersionsRead, {
          ...doc,
          ...pagination,
        }),
    ];
    const history = () =>
      owner.client.action(api.documentContentNode.importHistoryRead, { fileId });
    for (const read of [...reads, history]) await expect(read()).resolves.toBeDefined();
    const downloadArgs = { ...f.queryScope, artifactId: imported.version.artifactId };
    const ticket = await owner.client.mutation(api.documentDownloads.ticket, downloadArgs);
    const download = () =>
      f.t.fetch("/v1/document-download", {
        headers: { Origin: "http://localhost:5190", "X-Download-Token": ticket.token },
      });
    expect((await download()).status).toBe(200);
    const pending = await f.reserve(f.bytes, "paused");
    await f.upload(pending);
    // The batch is the integration's: people read it but do not change it.
    await expect(
      owner.client.mutation(api.imports.confirm, { fileId: pending.fileIds[0]! }),
    ).rejects.toThrow("INTEGRATION_RECORD");
    const accepted = await f.confirm(pending);
    await expect(
      owner.client.mutation(api.operations.control, {
        operationId: accepted.operationId,
        action: "pause",
        expectedGeneration: 1,
      }),
    ).rejects.toThrow("INTEGRATION_RECORD");
    await expect(
      owner.client.query(api.operations.get, { operationId: accepted.operationId }),
    ).resolves.toMatchObject({ id: accepted.operationId });
    // The integration pauses its own operation through the API.
    expect(
      (
        await f.request(`/v1/operations/${accepted.operationId}/pause`, "POST", {
          expectedGeneration: 1,
        })
      ).status,
    ).toBe(200);
    const operation = (await f.t.run((ctx) => ctx.db.get("operations", accepted.operationId)))!;
    await f.t.run(async (ctx) => {
      if (revocation === "member")
        await ctx.db.patch("memberships", owner.membershipId, { state: "removed" });
      else await ctx.db.patch("companyGrants", companyGrant, { active: false, version: 2 });
    });
    for (const read of reads) await expect(read()).rejects.toThrow("ACCESS_DENIED");
    // By the file's id alone, the answer is the one of an id that does not exist.
    await expect(history()).rejects.toThrow("NOT_FOUND");
    await expect(owner.client.mutation(api.imports.confirm, { fileId })).rejects.toThrow(
      "NOT_FOUND",
    );
    await expect(
      owner.client.mutation(api.importProcessing.reprocess, { fileId, key: "denied" }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      owner.client.mutation(api.operations.control, {
        operationId: operation._id,
        action: "retry",
        expectedGeneration: operation.generation,
      }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(owner.client.mutation(api.documentDownloads.ticket, downloadArgs)).rejects.toThrow(
      "ACCESS_DENIED",
    );
    expect((await download()).status).toBe(404);
    expect((await f.t.run((ctx) => ctx.db.get("operations", operation._id)))!.state).toBe("paused");
  },
);

it("keeps capabilities restricted to the sandbox validation environment", async () => {
  const f = await fixture();
  const sandbox = await f.request("/v1/capabilities", "GET");
  expect(sandbox.status).toBe(200);
  expect(routes.getCapabilities.output.parse(await sandbox.json()).data.environment).toBe(
    "sandbox",
  );
  await expect(
    f.t.query(internal.capabilityRest.authorize, {
      keyHash: f.keyHash,
      environment: "production",
    }),
  ).rejects.toThrow("ENVIRONMENT_DENIED");
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { environment: "production" }));
  vi.stubEnv("PRODUCT_ENV", "production");
  await expect(
    f.t.query(internal.capabilityRest.authorize, {
      keyHash: f.keyHash,
      environment: "production",
    }),
  ).rejects.toThrow("Invalid platform configuration: PRODUCT_ENV");
  const denied = await f.request("/v1/capabilities", "GET");
  expect(denied.status).toBe(503);
  expect(errorResponse.parse(await denied.json()).error.code).toBe("UNAVAILABLE");
});

it("bounds the content reads of a member per minute over the five readers, for that member in that organization only (#1268)", async () => {
  // Fixed at the start of a window: the reads below never cross into the next one.
  vi.setSystemTime(Date.UTC(2026, 5, 15, 15));
  const f = await documentsFixture(),
    imported = await f.importXml();
  const elsewhere = await documentsFixture(f.t),
    importedElsewhere = await elsewhere.importXml();
  const reader = await signedIn(f.t);
  const membershipId = await membership(f.t, f.scope.organizationId, reader.user, "viewer");
  await companyGrant(f.t, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    membershipId,
  });
  await membership(f.t, elsewhere.scope.organizationId, reader.user, "owner");
  const colleague = await actor(f.t, f.scope.organizationId);
  const outsider = await actor(f.t, elsewhere.scope.organizationId);
  type Client = Pick<typeof reader.client, "action">;
  const readers = (
    client: Client,
    scope: typeof f.queryScope,
    { file, batch }: typeof imported,
  ): Record<string, () => Promise<unknown>> => {
    const doc = { ...scope, documentId: file.documentId! };
    const versionId = file.versionId! as typeof imported.version._id;
    const fileId = batch.fileIds[0]!;
    const page = { cursor: null, limit: 10 };
    const node = api.documentContentNode;
    return {
      detail: () => client.action(node.documentDetailRead, doc),
      items: () => client.action(node.documentItemsRead, { ...doc, ...page, versionId }),
      versions: () => client.action(node.documentVersionsRead, { ...doc, ...page }),
      importDetail: () =>
        client.action(node.importDetailRead, { fileId, versionId, expectedScope: scope }),
      importHistory: () => client.action(node.importHistoryRead, { fileId }),
    };
  };
  const answers = async (reads: Record<string, () => Promise<unknown>>) => {
    const found: Record<string, string> = {};
    for (const [name, read] of Object.entries(reads))
      found[name] = await read().then(
        () => "OK",
        (error: unknown) => denialCode(error) ?? "OUTRO",
      );
    return found;
  };
  const all = (code: string) => ({
    detail: code,
    items: code,
    versions: code,
    importDetail: code,
    importHistory: code,
  });
  const own = readers(reader.client, f.queryScope, imported);
  // The access answers first, as it did before the limit.
  expect(await answers(readers(outsider.client, f.queryScope, imported))).toEqual({
    ...all("ACCESS_DENIED"),
    importDetail: "NOT_FOUND",
    importHistory: "NOT_FOUND",
  });

  // The five readers share one budget: 24 rounds of the five spend it whole.
  for (let round = 0; round < 24; round++) expect(await answers(own)).toEqual(all("OK"));
  expect(await answers(own)).toEqual(all("RATE_LIMITED"));

  expect(await answers(readers(colleague.client, f.queryScope, imported))).toEqual(all("OK"));
  expect(await answers(readers(reader.client, elsewhere.queryScope, importedElsewhere))).toEqual(
    all("OK"),
  );

  // Asking while refused does not push the wait forward.
  vi.setSystemTime(Date.UTC(2026, 5, 15, 15, 1));
  expect(await answers(own)).toEqual(all("OK"));

  // Without access, the access answers, not the limit.
  for (let round = 1; round < 24; round++) await answers(own);
  expect(await answers(own)).toEqual(all("RATE_LIMITED"));
  await f.t.run((ctx) => ctx.db.patch("memberships", membershipId, { state: "removed" }));
  expect(Object.values(await answers(own))).not.toContain("RATE_LIMITED");
  expect(Object.values(await answers(own))).not.toContain("OK");
});
