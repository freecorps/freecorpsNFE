import { expect, it } from "vite-plus/test";
import { internal } from "./_generated/api";
import { importTask } from "./lib/importValues";
import { issuerScope, platformTest, usePlatformEnvironment } from "../../tests/helpers/platform";

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-storage-audit",
});

/** Files of `bytes` bytes: one held by a reference version, one only by the quota, one by nothing. */
async function storageFixture() {
  const t = platformTest();
  await t.run(async (ctx) => {
    const store = (bytes: number) => ctx.storage.store(new Blob([new Uint8Array(bytes)]));
    const now = Date.now();
    await ctx.db.insert("referenceVersions", {
      storageId: await store(10),
      dataset: "ncm",
      version: "sintetica",
      manifest: "{}",
      count: 0,
      imported: 0,
      lastCode: "",
      state: "candidate",
      publishedAt: null,
      createdAt: now,
    });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Organização sintética",
      slug: "auditoria-de-arquivos",
      ownerCount: 1,
      memberCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    const quota = await store(20);
    await ctx.db.insert("capacityFiles", { organizationId, storageId: quota, size: 20 });
    await store(30);
  });
  return t;
}

it("counts the file no holder references as the only orphan, with its bytes", async () => {
  const t = await storageFixture();
  expect(await t.action(internal.backupInventory.storageAudit, {})).toEqual({
    blobs: 3,
    bytes: 60,
    held: 2,
    accountingOnly: 1,
    accountingOnlyBytes: 20,
    orphans: 1,
    orphanBytes: 30,
    pages: 1,
  });
});

it("counts the content blob of a document version as held (ADR 0010, phase B)", async () => {
  const t = platformTest();
  const { organizationId, projectId, companyId } = await issuerScope(t, {
    keyHash: crypto.randomUUID(),
    kind: "demonstration",
    grantScopes: [],
    keyScopes: [],
  });
  const { versionId, contentStorageId } = await t.run(async (ctx) => {
    const scope = { organizationId, projectId, companyId, environment: "sandbox" as const };
    const artifactId = await ctx.db.insert("documentArtifacts", {
      ...scope,
      storageId: await ctx.storage.store(new Blob(["<NFe/>"])),
      size: 6,
      sha256: "synthetic",
      source: "imported-xml",
      importedAt: 0,
    });
    const operationId = await ctx.db.insert("operations", {
      ...scope,
      task: importTask,
      request: "{}",
      requestHash: "synthetic",
      projectEpoch: 0,
      grantEpoch: 0,
      state: "succeeded",
      stage: "checkpoint",
      generation: 1,
      fence: 1,
      attempts: 1,
      maxAttempts: 3,
      leaseUntil: 0,
      nextAttemptAt: 0,
      backoffMs: 1,
      jitterMs: 1,
      uncertain: false,
      createdAt: 0,
      updatedAt: 0,
    });
    const versionId = await ctx.db.insert("documentVersions", {
      artifactId,
      operationId,
      state: "complete",
      code: "IMPORTED",
      kind: "invoice",
      completeness: 1,
      schema: null,
      parserVersion: "synthetic",
      normalizerVersion: null,
      processorVersion: "synthetic",
      result: "{}",
      itemCount: 0,
      writtenItems: 0,
      createdAt: 0,
    });
    const contentStorageId = await ctx.storage.store(new Blob([new Uint8Array(50)]));
    return { versionId, contentStorageId };
  });
  // Before the version names it, the blob is an orphan; once it does, it is held.
  const audit = () => t.action(internal.backupInventory.storageAudit, {});
  const before = await audit();
  expect(before).toMatchObject({ orphans: 1, orphanBytes: 50 });
  await t.run((ctx) => ctx.db.patch("documentVersions", versionId, { contentStorageId }));
  expect(await audit()).toMatchObject({ held: before.held + 1, orphans: 0, orphanBytes: 0 });
});

it("refuses an end cursor, which would stretch the page past its size", async () => {
  const t = await storageFixture();
  const { continueCursor } = await t.query(internal.backupInventory.storageAuditPage, {
    paginationOpts: { numItems: 1, cursor: null },
  });
  await expect(
    t.query(internal.backupInventory.storageAuditPage, {
      paginationOpts: { numItems: 1, cursor: null, endCursor: continueCursor },
    }),
  ).rejects.toThrow("STORAGE_AUDIT_PAGE_LIMIT");
});
