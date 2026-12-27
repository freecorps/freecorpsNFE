import { getDocumentSize, v } from "convex/values";
import { describe, expect, it, vi } from "vite-plus/test";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { encodeDocumentContent } from "./documentContent";
import {
  clearInlineContent,
  stagedVersionChanged,
  verifyVersionContent,
} from "./documentContentCleanup";
import { MAX_ATTEMPTS } from "./documentContentWriter";
import { DOCUMENT_CONTENT_MIME } from "./documentValues";
import { importAll, nfeWithItems } from "../../../tests/helpers/document-footprint";
import { usePlatformEnvironment } from "../../../tests/helpers/platform";

usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-content-cleanup",
});

const secret = `fnfe_${"b".repeat(43)}`;
type Test = Awaited<ReturnType<typeof importAll>>["t"];

async function readable(t: Test) {
  return t.run(async (ctx) => {
    const scopes = ["documents:import", "documents:read"] as const;
    for (const key of await ctx.db.query("apiKeys").collect())
      await ctx.db.patch("apiKeys", key._id, { scopes: [...scopes] });
    for (const grant of await ctx.db.query("projectCompanies").collect())
      await ctx.db.patch("projectCompanies", grant._id, { scopes: [...scopes] });
    return (await ctx.db.query("companies").first())!._id;
  });
}
const rest =
  (t: Test, company: string) =>
  async (path: string, query: Record<string, string> = {}) => {
    const search = new URLSearchParams({ companyId: company, ...query });
    const response = await t.fetch(`${path}?${search}`, {
      headers: { Authorization: `Bearer ${secret}`, "X-Environment": "sandbox" },
    });
    return { status: response.status, body: await response.json() };
  };
/** Bytes the fiscal tables hold, as the capacity counts them (`getDocumentSize`). */
const fiscalBytes = (t: Test) =>
  t.run(async (ctx) => {
    let total = 0;
    for (const table of ["documentVersions", "documentItems", "documentFiscalEvidence"] as const)
      for (const row of await ctx.db.query(table).collect())
        total += getDocumentSize(row as unknown as Parameters<typeof getDocumentSize>[0]);
    return total;
  });

describe("B8, the inline copy leaves", () => {
  it("clears a new version once its blob reads back, and every reader still answers", async () => {
    const f = await importAll([nfeWithItems(5).full], { contentBlobs: true, cleanup: true });
    const company = await readable(f.t);
    const { doc, version, items, evidence } = await f.t.run(async (ctx) => {
      const doc = (await ctx.db.query("fiscalDocuments").first())!;
      const version = (await ctx.db.get("documentVersions", doc.publishedVersionId!))!;
      const items = await ctx.db
        .query("documentItems")
        .withIndex("by_versionId_and_position", (q) => q.eq("versionId", version._id))
        .collect();
      const evidence = (await ctx.db.query("documentFiscalEvidence").collect()).find(
        (row) => row.versionId === version._id,
      );
      return { doc, version, items, evidence };
    });
    expect(version).toMatchObject({ contentFormat: "document-content/1" });
    expect(version.result).toBeUndefined();
    expect(version.fiscalEvidence).toBeUndefined();
    expect(version.fiscalEvidenceSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(version.contentVerifiedAt).toBeDefined();
    expect(items).toEqual([]);
    expect(evidence?.snapshot).toBeUndefined();
    expect(evidence?.snapshotSha256).toMatch(/^[0-9a-f]{64}$/);

    const get = rest(f.t, company);
    const detail = await get(`/v1/documents/${doc._id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.payload.kind).toBe("invoice");
    const page = await get(`/v1/documents/${doc._id}/items`, { versionId: version._id });
    expect(page.body.data.page).toHaveLength(5);
    expect((await get(`/v1/documents/${doc._id}/versions`)).status).toBe(200);
    expect((await get(`/v1/documents`)).body.data.page[0].issuer).toBe(version.card!.issuer);
    const { importId, fileId } = f.imported[0]!;
    // The import routes take no query string.
    const plain = (path: string) =>
      f.t
        .fetch(path, { headers: { Authorization: `Bearer ${secret}`, "X-Environment": "sandbox" } })
        .then(async (response) => ({ status: response.status, body: await response.json() }));
    const summary = await plain(`/v1/imports/${importId}`);
    expect(typeof summary.body.data.files[0].result).toBe("string");
    expect((await plain(`/v1/imports/${importId}/files/${fileId}/history`)).status).toBe(200);

    // The projection reads the evidence snapshot back from the blob, checked by its hash.
    await f.t.run((ctx) =>
      ctx.db.patch("fiscalDocuments", doc._id, { projectionState: "pending" }),
    );
    const current = (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", doc._id)))!;
    await f.t.action(internal.documentProjectionWorker.rebuild, {
      documentId: doc._id,
      generation: current.projectionGeneration ?? 0,
      originals: true,
    });
    expect((await f.t.run((ctx) => ctx.db.get("fiscalDocuments", doc._id)))!.projectionState).toBe(
      "ready",
    );
  });

  it("clears only verified versions with a blob, and frees the bytes", async () => {
    // The writer reads each blob back and marks the version verified; the inline copy stays.
    const f = await importAll([nfeWithItems(4).full, nfeWithItems(6).full, nfeWithItems(8).full], {
      contentBlobs: true,
    });
    const [kept, unverified] = await f.t.run(async (ctx) => {
      const versions = (await ctx.db.query("documentVersions").collect()).filter(
        (version) => version.contentStorageId,
      );
      // A version left without a blob (over the cap) and one whose read-back never happened.
      await ctx.storage.delete(versions[0]!.contentStorageId!);
      await ctx.db.patch("documentVersions", versions[0]!._id, {
        contentStorageId: undefined,
        contentSha256: undefined,
        contentSize: undefined,
        contentFormat: undefined,
        contentVerifiedAt: undefined,
      });
      await ctx.db.patch("documentVersions", versions[1]!._id, { contentVerifiedAt: undefined });
      return versions;
    });
    const before = await fiscalBytes(f.t);
    const outcomes = await f.t.run(async (ctx) => {
      const counts: Record<string, number> = {};
      for (const version of await ctx.db.query("documentVersions").collect()) {
        if (version.publishedAt === undefined) continue;
        const outcome = await clearInlineContent(ctx, version);
        counts[outcome] = (counts[outcome] ?? 0) + 1;
      }
      return counts;
    });
    expect(outcomes).toEqual({ noBlob: 1, unverified: 1, cleared: 1 });
    const after = await f.t.run((ctx) => ctx.db.query("documentVersions").collect());
    expect(after.find((row) => row._id === kept!._id)!.result).toBeDefined();
    expect(after.find((row) => row._id === unverified!._id)!.result).toBeDefined();
    expect(after.filter((row) => row.result === undefined)).toHaveLength(1);
    expect(await fiscalBytes(f.t)).toBeLessThan(before);
  });

  it("reads a fixed number of copies of the content, whatever the items, and counts what left", async () => {
    // With one read of the version per item, a note of 400 items passed the 16 MiB a transaction
    // may read (#940).
    const f = await importAll([nfeWithItems(40).full], { contentBlobs: true });
    const { inlineBytes, bytesRead, counted, held, itemRecords } = await f.t.run(async (ctx) => {
      const version = (await ctx.db.query("documentVersions").collect()).find(
        (row) => row.contentVerifiedAt,
      )!;
      const size = (row: object) => getDocumentSize(row as Parameters<typeof getDocumentSize>[0]);
      const items = await ctx.db.query("documentItems").collect();
      expect(items).toHaveLength(40);
      const used = async () => (await ctx.meta.getTransactionMetrics()).bytesRead.used;
      const start = await used();
      expect(await clearInlineContent(ctx, version)).toBe("cleared");
      const bytesRead = (await used()) - start;
      const records = await ctx.db.query("capacityRecords").collect();
      let held = 0;
      for (const { key } of records) {
        const [table, id] = key.split(":") as ["documentVersions", Id<"documentVersions">];
        held += size((await ctx.db.get(table, id))!);
      }
      return {
        inlineBytes: size(version) + items.reduce((sum, row) => sum + size(row), 0),
        bytesRead,
        counted: (await ctx.db.query("capacityTotals").collect())
          .filter((row) => row.metric === "databaseBytes")
          .reduce((sum, row) => sum + row.committed, 0),
        held,
        itemRecords: records.filter((row) => row.key.startsWith("documentItems:")).length,
      };
    });
    expect(bytesRead).toBeLessThan(5 * inlineBytes);
    expect(itemRecords).toBe(0);
    expect(counted).toBe(held);
  });
});

describe("PROCESSING_CHANGED after the cleanup", () => {
  const output = {
    outputHash: "h",
    result: '{"document":{}}',
    fiscalEvidence: '{"e":1}',
    fiscalFingerprint: "fp",
    schema: "s",
    parserVersion: "p",
    normalizerVersion: "n",
    itemCount: 2,
  };
  const staged = (fields: Partial<Doc<"documentVersions">>) =>
    ({ ...output, ...fields }) as unknown as Doc<"documentVersions">;
  it("compares the text while it is inline", async () => {
    expect(await stagedVersionChanged(staged({}), output)).toBe(false);
    expect(await stagedVersionChanged(staged({}), { ...output, result: "{}" })).toBe(true);
  });
  it("compares by hash once the inline copy went, never an absent field with the new text", async () => {
    const { sha256Hex } = await import("./sha256");
    const cleared = staged({
      result: undefined,
      fiscalEvidence: undefined,
      fiscalEvidenceSha256: await sha256Hex(new TextEncoder().encode(output.fiscalEvidence)),
    });
    expect(await stagedVersionChanged(cleared, output)).toBe(false);
    expect(await stagedVersionChanged(cleared, { ...output, fiscalEvidence: '{"e":2}' })).toBe(
      true,
    );
    expect(await stagedVersionChanged(cleared, { ...output, outputHash: "other" })).toBe(true);
    // Evidence the cleared version never had is a change, not a late addition.
    const without = staged({ result: undefined, fiscalEvidence: undefined });
    expect(await stagedVersionChanged(without, output)).toBe(true);
    expect(await stagedVersionChanged(staged({ outputHash: undefined }), output)).toBe(true);
  });
});

it("keeps the inline copy of a version with a partial blob reference and goes on", async () => {
  const f = await importAll([nfeWithItems(2).full], { contentBlobs: true });
  const version = await f.t.run(async (ctx) => {
    const version = (await ctx.db.query("documentVersions").collect()).find(
      (row) => row.contentStorageId,
    )!;
    await ctx.db.patch("documentVersions", version._id, { contentSha256: undefined });
    return version;
  });
  const outcome = await f.t.run(async (ctx) =>
    clearInlineContent(ctx, (await ctx.db.get("documentVersions", version._id))!),
  );
  expect(outcome).toBe("corrupt");
  expect(
    (await f.t.run((ctx) => ctx.db.get("documentVersions", version._id)))!.result,
  ).toBeDefined();
});

it("keeps an inline copy that changed after its verification, such as a late evidence", async () => {
  const f = await importAll([nfeWithItems(2).full], { contentBlobs: true });
  const version = await f.t.run(async (ctx) => {
    const version = (await ctx.db.query("documentVersions").collect()).find(
      (row) => row.contentVerifiedAt,
    )!;
    await ctx.db.patch("documentVersions", version._id, {
      fiscalEvidence: `${version.fiscalEvidence ?? "{}"} `,
    });
    return version;
  });
  const outcome = await f.t.run(async (ctx) =>
    clearInlineContent(ctx, (await ctx.db.get("documentVersions", version._id))!),
  );
  expect(outcome).toBe("changed");
  expect(
    (await f.t.run((ctx) => ctx.db.get("documentVersions", version._id)))!.result,
  ).toBeDefined();
});

it("spreads the writer's retries and stops after the last try", async () => {
  const { writerRetryDelay } = await import("./documentContentWriter");
  const first = writerRetryDelay(1)!;
  const second = writerRetryDelay(2)!;
  expect(first).toBeGreaterThanOrEqual(4_000);
  expect(first).toBeLessThan(5_000);
  expect(second).toBeGreaterThanOrEqual(8_000);
  expect(writerRetryDelay(3)).toBeNull();
});

/**
 * Verifications that fail before they commit, as a write conflict on the capacity totals does:
 * the stand-in throws `failures` times, then does what `importProcessing.verifiedContent` does.
 * `before` runs first in the same transaction, as a concurrent change committed just before.
 */
const verification: {
  failures: number;
  calls: number;
  before?: (ctx: MutationCtx, versionId: Id<"documentVersions">) => Promise<void>;
} = { failures: 0, calls: 0 };
const failingVerification = {
  "../../platform/convex/importProcessing.ts": async () => ({
    ...(await import("../importProcessing")),
    verifiedContent: internalMutation({
      args: { versionId: v.id("documentVersions"), contentSha256: v.string() },
      returns: v.null(),
      handler: async (ctx, { versionId, contentSha256 }) => {
        verification.calls++;
        if (verification.failures > 0) {
          verification.failures--;
          throw new Error("simulated write conflict");
        }
        await verification.before?.(ctx, versionId);
        await verifyVersionContent(ctx, versionId, contentSha256);
        return null;
      },
    }),
  }),
};

describe("a blob attached and never verified", () => {
  /** Imports one NF-e whose verification fails `failures` times. */
  async function imported(failures: number) {
    verification.failures = failures;
    verification.calls = 0;
    verification.before = undefined;
    const f = await importAll([nfeWithItems(3).full], {
      contentBlobs: true,
      cleanup: true,
      modules: failingVerification,
    });
    const doc = (await f.t.run((ctx) => ctx.db.query("fiscalDocuments").first()))!;
    return { t: f.t, versionId: doc.publishedVersionId! };
  }
  const state = (t: Test, versionId: Id<"documentVersions">) =>
    t.run(async (ctx) => ({
      version: (await ctx.db.get("documentVersions", versionId))!,
      items: (
        await ctx.db
          .query("documentItems")
          .withIndex("by_versionId_and_position", (q) => q.eq("versionId", versionId))
          .collect()
      ).length,
    }));
  const expectCleared = async (t: Test, versionId: Id<"documentVersions">) => {
    const { version, items } = await state(t, versionId);
    expect(version.contentStorageId).toBeDefined();
    expect(version.contentVerifiedAt).toBeDefined();
    expect(version.result).toBeUndefined();
    expect(items).toBe(0);
  };
  const expectInline = async (t: Test, versionId: Id<"documentVersions">) => {
    const { version, items } = await state(t, versionId);
    expect(version.contentStorageId).toBeDefined();
    expect(version.contentVerifiedAt).toBeUndefined();
    expect(version.result).toBeDefined();
    expect(items).toBe(3);
  };

  it("a verification that did not commit is read back on the retry, and the copy goes", async () => {
    const { t, versionId } = await imported(1);
    expect(verification.calls).toBe(2);
    await expectCleared(t, versionId);
  }, 60_000);

  it("stops after the last try and keeps the inline copy", async () => {
    const { t, versionId } = await imported(99);
    expect(verification.calls).toBe(MAX_ATTEMPTS);
    await expectInline(t, versionId);
  }, 60_000);

  it("a read-back that fails is tried again, and then the copy goes", async () => {
    const { t, versionId } = await imported(99);
    verification.failures = 0;
    // The first read of the blob fails, as a transient storage error would.
    const read = vi
      .spyOn(Blob.prototype, "arrayBuffer")
      .mockRejectedValueOnce(new Error("simulated storage error"));
    await expect(
      t.action(internal.importProcessing.storeContent, { versionId, attempt: 1 }),
    ).rejects.toThrow("simulated storage error");
    read.mockRestore();
    await expectInline(t, versionId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expectCleared(t, versionId);
  }, 60_000);

  it("a blob that reads back different from its reference never clears the copy", async () => {
    const { t, versionId } = await imported(99);
    verification.failures = 0;
    verification.calls = 0;
    const other = await encodeDocumentContent({ result: '{"other":true}', items: [] });
    await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(
        new Blob([other.bytes as Uint8Array<ArrayBuffer>], { type: DOCUMENT_CONTENT_MIME }),
      );
      await ctx.db.patch("documentVersions", versionId, { contentStorageId: storageId });
    });
    await expect(
      t.action(internal.importProcessing.storeContent, { versionId, attempt: 1 }),
    ).rejects.toThrow("DOCUMENT_CONTENT_CORRUPT");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(verification.calls).toBe(0);
    await expectInline(t, versionId);
  }, 60_000);

  /** Every content blob in storage, and the capacity rows that count the version's one. */
  const blobs = (t: Test, storageId: Id<"_storage">) =>
    t.run(async (ctx) => ({
      stored: (await ctx.db.system.query("_storage").collect()).filter(
        (file) => file.contentType === DOCUMENT_CONTENT_MIME,
      ).length,
      counted: (
        await ctx.db
          .query("capacityFiles")
          .filter((q) => q.eq(q.field("storageId"), storageId))
          .collect()
      ).length,
    }));
  const store = (t: Test, versionId: Id<"documentVersions">) =>
    t.action(internal.importProcessing.storeContent, { versionId, attempt: 1 });

  it("two runs of the writer on the same version converge on one blob and one verification", async () => {
    const { t, versionId } = await imported(99);
    verification.failures = 0;
    verification.calls = 0;
    const storageId = (await state(t, versionId)).version.contentStorageId!;
    const before = await blobs(t, storageId);
    expect(before.counted).toBe(1);
    await Promise.all([store(t, versionId), store(t, versionId)]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expectCleared(t, versionId);
    const verified = (await state(t, versionId)).version;
    expect(verified.contentStorageId).toBe(storageId);
    expect(await blobs(t, storageId)).toEqual(before);
    // A later run finds the version verified: nothing to read, nothing written.
    const calls = verification.calls;
    await store(t, versionId);
    expect(verification.calls).toBe(calls);
    expect((await state(t, versionId)).version).toEqual(verified);
  }, 60_000);

  it("a version deleted before its verification commits is left alone, without a retry", async () => {
    const { t, versionId } = await imported(99);
    verification.failures = 0;
    verification.calls = 0;
    verification.before = async (ctx, id) => ctx.db.delete("documentVersions", id);
    await store(t, versionId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(verification.calls).toBe(1);
    expect(await t.run((ctx) => ctx.db.get("documentVersions", versionId))).toBeNull();
  }, 60_000);

  it("the operator's query lists only attached, unverified blobs with their copy, and the custody", async () => {
    verification.failures = 99;
    verification.calls = 0;
    verification.before = undefined;
    const { t } = await importAll(
      [1, 2, 3, 4, 5, 6].map((n) => nfeWithItems(n).full),
      {
        contentBlobs: true,
        cleanup: true,
        modules: failingVerification,
      },
    );
    const ids = await t.run(async (ctx) => {
      const versions = (await ctx.db.query("documentVersions").collect()).filter(
        (version) => version.contentStorageId,
      );
      expect(versions).toHaveLength(6);
      // The target is a note's published version; the others are patched into each case.
      const published = new Set(
        (await ctx.db.query("fiscalDocuments").collect()).map((doc) => doc.publishedVersionId),
      );
      const target = versions.find((version) => published.has(version._id));
      const [verified, noBlob, cold, partial, cleared] = versions.filter(
        (version) => version !== target,
      );
      await ctx.db.patch("documentVersions", verified!._id, { contentVerifiedAt: Date.now() });
      await ctx.db.patch("documentVersions", noBlob!._id, {
        contentStorageId: undefined,
        contentSha256: undefined,
        contentSize: undefined,
        contentFormat: undefined,
      });
      await ctx.db.patch("documentVersions", cold!._id, {
        contentStorageId: undefined,
        contentObjectKey: "documents/sandbox/synthetic/content.gz",
        contentObjectSha256: "0".repeat(64),
        contentObjectSize: 1,
      });
      await ctx.db.patch("documentVersions", partial!._id, { contentSha256: undefined });
      await ctx.db.patch("documentVersions", cleared!._id, { result: undefined });
      const operation = (await ctx.db.get("operations", target!.operationId))!;
      return { target: target!, organizationId: operation.organizationId };
    });
    const listed = async () => {
      const found = [];
      let cursor: string | null = null;
      for (let n = 0; n < 20; n++) {
        const page: {
          page: { versionId: Id<"documentVersions">; inCustody: boolean; current: boolean }[];
          continueCursor: string;
          isDone: boolean;
        } = await t.query(internal.importProcessing.unverifiedContent, {
          paginationOpts: { cursor, numItems: 2 },
        });
        found.push(...page.page);
        if (page.isDone) return found;
        cursor = page.continueCursor;
      }
      throw new Error("query did not finish");
    };
    expect(await listed()).toEqual([
      {
        versionId: ids.target._id,
        organizationId: ids.organizationId,
        inCustody: false,
        publishedAt: ids.target.publishedAt,
        current: true,
      },
    ]);
    // Replaced as its note's published version (a reprocess), it stays listed, not current.
    await t.run(async (ctx) => {
      const doc = (await ctx.db.get("fiscalDocuments", ids.target.documentId!))!;
      const other = (await ctx.db.query("documentVersions").collect()).find(
        (version) => version._id !== ids.target._id,
      )!;
      await ctx.db.patch("fiscalDocuments", doc._id, { publishedVersionId: other._id });
    });
    expect((await listed()).map((row) => [row.versionId, row.current])).toEqual([
      [ids.target._id, false],
    ]);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("coldArchiveRuns", {
        organizationId: ids.organizationId,
        key: "synthetic-archived",
        version: 1,
        state: "frozen",
        reason: "paid_expired",
        noticeAt: now,
        eligibleAt: now,
        retainUntil: now,
        createdAt: now,
        updatedAt: now,
        phase: 0,
        cursor: null,
        rows: 0,
        files: 0,
        bytes: 0,
        digest: "",
      });
    });
    expect((await listed()).map((row) => row.inCustody)).toEqual([true]);
  }, 120_000);

  it("an organization in archive custody is left for after the restore", async () => {
    const { t, versionId } = await imported(99);
    verification.failures = 0;
    verification.calls = 0;
    const version = (await state(t, versionId)).version;
    await t.run(async (ctx) => {
      const operation = (await ctx.db.get("operations", version.operationId))!;
      const now = Date.now();
      await ctx.db.insert("coldArchiveRuns", {
        organizationId: operation.organizationId,
        key: "synthetic-archived",
        version: 1,
        state: "frozen",
        reason: "paid_expired",
        noticeAt: now,
        eligibleAt: now,
        retainUntil: now,
        createdAt: now,
        updatedAt: now,
        phase: 0,
        cursor: null,
        rows: 0,
        files: 0,
        bytes: 0,
        digest: "",
      });
    });
    await store(t, versionId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(verification.calls).toBe(0);
    // A verification already under way when the custody began writes nothing either.
    await t.mutation(internal.importProcessing.verifiedContent, {
      versionId,
      contentSha256: version.contentSha256!,
    });
    expect((await state(t, versionId)).version).toEqual(version);
    await expectInline(t, versionId);
  }, 60_000);
});
