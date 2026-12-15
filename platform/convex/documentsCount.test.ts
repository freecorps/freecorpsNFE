import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { deleteFiscal, insertFiscal, patchFiscal } from "./lib/capacityCore";
import { updateListings } from "./lib/documentCore";
import { listDocuments, type ListFilters } from "./documents";
import { documentSummary, fiscalStatus } from "./lib/documentValues";
import { LISTING_FILTER_KEYS } from "./lib/listingCount";
import { purger } from "./lib/purge";
import { actor, documentsFixture } from "../../tests/helpers/documents";
import {
  backfillListingCount,
  drainCountQueue,
  listingCounts,
  rebuildListingCount,
} from "../../tests/helpers/listingCount";
import { transactionLedger } from "../../tests/helpers/transactionLedger";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";

/**
 * The total and the page by position of the console's document list (#39): the count follows
 * every write of `documentListings`, opens page N and the last page, keeps the cursor while its
 * backfill has not ended, and answers to the same access as the list.
 */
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

/** One imported NF-e and `count` synthetic copies, a millisecond apart from `offset` on. */
async function company(count: number) {
  const f = await documentsFixture();
  const imported = await f.importXml();
  const sourceId = imported.file.documentId as Id<"fiscalDocuments">;
  await f.t.mutation(internal.testing.usageProof.seed, {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    sourceId,
    offset: 1000,
    count,
  });
  const owner = await actor(f.t, f.scope.organizationId, "owner");
  // The count shows what its queue applied (`lib/countQueue.ts`): each read follows the drain.
  const list = async (args: Record<string, unknown> = {}) => {
    await drainCountQueue(f.t);
    return owner.client.query(api.documents.list, {
      ...f.queryScope,
      cursor: null,
      limit: 20,
      ...args,
    });
  };
  /** The documents of the company, newest first, as the REST cursor walks them. */
  const documents = (extra: Record<string, unknown> = {}) =>
    f.t.run(async (ctx) =>
      (
        await ctx.db
          .query("fiscalDocuments")
          .withIndex("by_companyId_environment_listedAt", (q) =>
            q.eq("companyId", f.scope.companyId).eq("environment", "sandbox"),
          )
          .collect()
      )
        .filter((doc) => Object.entries(extra).every(([k, v]) => doc[k as "_id"] === v))
        .sort((a, b) => b.createdAt - a.createdAt),
    );
  return { f, sourceId, owner, list, documents };
}
async function walk(
  list: (args: Record<string, unknown>) => Promise<{
    page: { id: string }[];
    nextCursor: string | null;
  }>,
  args: Record<string, unknown> = {},
) {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const result = await list({ ...args, cursor });
    ids.push(...result.page.map((row) => row.id));
    cursor = result.nextCursor;
  } while (cursor);
  return ids;
}
/** Marks `ids` as cancelled by the fiscal situation, through the list's own writer. */
async function cancel(f: Awaited<ReturnType<typeof company>>["f"], ids: Id<"fiscalDocuments">[]) {
  await f.t.run(async (ctx) => {
    for (const id of ids) {
      const doc = (await ctx.db.get("fiscalDocuments", id))!;
      await patchFiscal(ctx, "fiscalDocuments", id, {
        fiscalSituation: { ...doc.fiscalSituation!, reportedStatus: "cancelled" },
      });
      await updateListings(ctx, (await ctx.db.get("fiscalDocuments", id))!);
    }
  });
}

it("counts the list with each filter and opens page N and the last page in list order", async () => {
  const { f, list, documents } = await company(44);
  await backfillListingCount(f.t);
  const all = await documents();
  expect(all).toHaveLength(45);
  const first = await list({ page: 1 });
  expect(first.position).toEqual({ total: 45, page: 1 });
  expect(first.nextCursor).toBeNull();
  // Pages 1, 2 and 3 by position are the cursor's walk, in the same order.
  const pages = await Promise.all([1, 2, 3].map((page) => list({ page })));
  expect(pages.map((page) => page.page.length)).toEqual([20, 20, 5]);
  const byPosition = pages.flatMap((page) => page.page.map((row) => row.id));
  expect(byPosition).toEqual(await walk(list));
  expect(byPosition).toEqual(all.map((doc) => doc._id));
  // The last page opens directly; a page past the end serves the last.
  const last = await list({ page: 99 });
  expect(last.position).toEqual({ total: 45, page: 3 });
  expect(last.page.map((row) => row.id)).toEqual(byPosition.slice(40));
  expect((await list({ page: 2, limit: 50 })).position).toEqual({ total: 45, page: 1 });

  const cancelled = all.slice(10, 15).map((doc) => doc._id);
  await cancel(f, cancelled);
  const status = all[0]!.fiscalSituation?.reportedStatus ?? "unknown";
  expect((await list({ page: 1, status: "cancelled" })).page.map((row) => row.id)).toEqual(
    cancelled,
  );
  expect((await list({ page: 1, status: "cancelled" })).position).toEqual({ total: 5, page: 1 });
  expect((await list({ page: 2, status })).position).toEqual({ total: 40, page: 2 });
  expect((await list({ page: 1, source: "imported-xml" })).position?.total).toBe(45);
  const none = await list({ page: 1, source: "distribution-xml" });
  expect(none).toMatchObject({ page: [], position: { total: 0, page: 1 } });
  expect(
    (await list({ page: 1, status: "cancelled", source: "imported-xml" })).position?.total,
  ).toBe(5);
  // The period bounds the count to the documents dated in it, ends included.
  const window = all.slice(5, 17);
  const dated = await list({ page: 1, from: window.at(-1)!.createdAt, to: window[0]!.createdAt });
  expect(dated.position).toEqual({ total: 12, page: 1 });
  expect(dated.page.map((row) => row.id)).toEqual(window.map((doc) => doc._id));
  const lastDated = await list({
    page: 2,
    limit: 10,
    status: "cancelled",
    from: window.at(-1)!.createdAt,
    to: window[0]!.createdAt,
  });
  expect(lastDated.position).toEqual({ total: 5, page: 1 });
  const counts = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(counts.counted).toEqual(counts.listed);
});

it("follows every write of the listings: import, rebuild, status, purge and fiscal delete", async () => {
  const { f, sourceId, list, documents } = await company(4);
  // The import and the writer of the copies kept the count before any backfill.
  const before = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(before.counted).toEqual(before.listed);
  expect(before.counted["*:*"]).toHaveLength(5);
  await backfillListingCount(f.t);
  const check = async (total: number) => {
    const counts = await listingCounts(f.t, f.scope.companyId, "sandbox");
    expect(counts.counted).toEqual(counts.listed);
    expect((await list({ page: 1 })).position?.total).toBe(total);
  };
  await check(5);
  // A new version of the same note rewrites its listings; a new document adds one.
  const again = await f.importXml(xmlFixture("invoice-authorized"));
  await check(5);
  await f.rebuild(again.file.documentId!);
  await check(5);
  await f.t.mutation(internal.testing.usageProof.seed, {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    sourceId,
    offset: 5000,
    count: 1,
  });
  await check(6);
  const [newest, second, third] = await documents();
  await cancel(f, [newest!._id]);
  await check(6);
  // Organization closure and the fiscal guard remove rows through the purger.
  await f.t.run(async (ctx) => {
    const { del } = purger(ctx, { left: 100 });
    for (const row of await ctx.db
      .query("documentListings")
      .withIndex("by_documentId", (q) => q.eq("documentId", second!._id))
      .collect())
      await del("documentListings")(row);
  });
  await check(5);
  await f.t.run(async (ctx) => {
    for (const row of await ctx.db
      .query("documentListings")
      .withIndex("by_documentId", (q) => q.eq("documentId", third!._id))
      .collect())
      await deleteFiscal(ctx, "documentListings", row._id);
  });
  await check(4);
  expect((await list({ page: 1, status: "cancelled" })).position?.total).toBe(1);
});

it("keeps the cursor without a total until the backfill ends, then counts the older listings", async () => {
  const { f, list, documents } = await company(3);
  const [older] = await documents();
  // A listing written before the count existed: in the table, missing from the count.
  await f.t.run(async (ctx) => {
    for (const row of await ctx.db
      .query("documentListings")
      .withIndex("by_documentId", (q) => q.eq("documentId", older!._id))
      .collect()) {
      const { _id, _creationTime, ...fields } = row;
      void _creationTime;
      await deleteFiscal(ctx, "documentListings", _id);
      await ctx.db.insert("documentListings", fields);
    }
  });
  const pending = await list({ page: 1, limit: 2 });
  expect(pending.position).toBeNull();
  expect(pending.nextCursor).not.toBeNull();
  expect(await walk(list, { limit: 2 })).toContain(older!._id);
  await expect(list({ page: 2 })).rejects.toThrow("INVALID_REQUEST");
  await backfillListingCount(f.t);
  const ready = await list({ page: 1 });
  expect(ready.position).toEqual({ total: 4, page: 1 });
  expect(ready.page.map((row) => row.id)).toContain(older!._id);
  // Repeating it changes nothing.
  await backfillListingCount(f.t);
  const counts = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(counts.counted).toEqual(counts.listed);
  expect((await list({ page: 1 })).position).toEqual({ total: 4, page: 1 });
});

it("keeps the cursor for the summaries, counts the key search and refuses a malformed page", async () => {
  const { f, list, documents } = await company(2);
  await backfillListingCount(f.t);
  const summaries = await list({ page: 1, completeness: "summary" });
  expect(summaries.position).toBeNull();
  await expect(list({ page: 2, completeness: "summary" })).rejects.toThrow("INVALID_REQUEST");
  const [doc] = await documents();
  expect((await list({ page: 1, key: doc!.fiscalKey })).position).toEqual({ total: 1, page: 1 });
  const absent = `${doc!.fiscalKey.slice(0, 43)}${doc!.fiscalKey.endsWith("9") ? "8" : "9"}`;
  expect((await list({ page: 1, key: absent })).position).toEqual({ total: 0, page: 1 });
  // Without `page`, the list answers by cursor exactly as before.
  expect((await list()).position).toBeNull();
  for (const page of [0, 1.5, -1]) await expect(list({ page })).rejects.toThrow("INVALID_REQUEST");
  const cursor = (await list({ limit: 1 })).nextCursor;
  await expect(list({ page: 1, limit: 1, cursor })).rejects.toThrow("INVALID_REQUEST");
});

it("reaproveita a linha do índice por chave e por resumo, conferindo a publicação", async () => {
  const f = await documentsFixture();
  const imported = await f.importXml(xmlFixture("summary-authorized"));
  const owner = await actor(f.t, f.scope.organizationId, "owner");
  const read = (filters: ListFilters) =>
    owner.client.run(async (ctx) => {
      const { page } = await listDocuments(ctx, {
        ...f.queryScope,
        cursor: null,
        limit: 20,
        ...filters,
      });
      const metrics = await ctx.meta.getTransactionMetrics();
      return { page, reads: metrics.documentsRead.used };
    });
  const summaries = await read({ completeness: "summary" });
  expect(summaries.page.map((row) => row.id)).toEqual([imported.file.documentId]);
  const key = summaries.page[0]!.key;
  const byKey = await read({ key });
  expect(byKey.page).toEqual(summaries.page);
  const absent = key.slice(0, -1) + (key.endsWith("0") ? "1" : "0");
  // A chave ausente paga o mesmo acesso. A encontrada acrescenta só documento, versão e operação.
  expect(byKey.reads - (await read({ key: absent })).reads).toBe(3);
  // Fora do período o índice de resumos ainda lê o documento, mas dispensa versão e operação.
  expect(
    summaries.reads -
      (await read({ completeness: "summary", from: Number.MAX_SAFE_INTEGER })).reads,
  ).toBe(2);
  await f.t.run((ctx) =>
    ctx.db.patch("documentVersions", imported.version._id, { state: "staging" }),
  );
  await expect(read({ key })).rejects.toThrow("NOT_FOUND");
  await expect(read({ completeness: "summary" })).rejects.toThrow("NOT_FOUND");
});

it("skips a document of the count the table lost, and the rebuild brings the count back", async () => {
  const { f, list, documents } = await company(30);
  await backfillListingCount(f.t);
  const [, lost] = await documents();
  // A deletion outside the writers (a dashboard edit): the document and its listings go, the
  // count keeps them.
  await f.t.run(async (ctx) => {
    for (const row of await ctx.db
      .query("documentListings")
      .withIndex("by_documentId", (q) => q.eq("documentId", lost!._id))
      .collect())
      await ctx.db.delete(row._id);
    await ctx.db.delete(lost!._id);
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const drifted = await list({ page: 1 });
  expect(drifted.position).toEqual({ total: 31, page: 1 });
  expect(drifted.page).toHaveLength(19);
  expect(drifted.page.map((row) => row.id)).not.toContain(lost!._id);
  const logs = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
  expect(logs).toContainEqual(
    expect.objectContaining({ type: "document_listing_drift", documentId: lost!._id }),
  );
  warn.mockRestore();
  // A listing the count misses too, written straight into the table.
  const [, , missed] = await documents();
  await f.t.run(async (ctx) => {
    const row = (await ctx.db
      .query("documentListings")
      .withIndex("by_documentId", (q) => q.eq("documentId", missed!._id))
      .first())!;
    await deleteFiscal(ctx, "documentListings", row._id);
    const { _id, _creationTime, ...fields } = row;
    void _id;
    void _creationTime;
    await ctx.db.insert("documentListings", fields);
  });
  const drift = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(drift.counted).not.toEqual(drift.listed);
  // 30 documents, 4 listings each: the rebuild runs over two pages of 100.
  expect(await rebuildListingCount(f.t, f.scope.companyId, "sandbox")).toBe(2);
  const repaired = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(repaired.counted).toEqual(repaired.listed);
  const pages = await Promise.all([1, 2].map((page) => list({ page })));
  expect(pages[0]!.position).toEqual({ total: 30, page: 1 });
  expect(pages.flatMap((page) => page.page.map((row) => row.id))).toEqual(
    (await documents()).map((doc) => doc._id),
  );
  // Again, the same count.
  await rebuildListingCount(f.t, f.scope.companyId, "sandbox");
  const again = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(again.counted).toEqual(repaired.counted);
});

it("waits for an empty count queue before the rebuild clears, then repairs (#670)", async () => {
  const { f, owner, list, documents } = await company(3);
  await backfillListingCount(f.t);
  const [first] = await documents();
  // A write of the list, queued and not yet applied: the rebuild must not clear under it.
  await cancel(f, [first!._id]);
  // Every read of the count takes what the worker applied, so none refuses while the queue holds
  // a write (a synchronous read would throw PENDING_OPERATIONS): the cancellation is not there
  // yet.
  const scope = { ...f.queryScope, cursor: null, limit: 20 };
  expect(
    (await owner.client.query(api.documents.list, { ...scope, page: 1, status: "cancelled" }))
      .position,
  ).toEqual({ total: 0, page: 1 });
  expect(
    await owner.client.query(api.documents.summaryCount, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
    }),
  ).toEqual({ count: 0, more: false });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const rebuildLogs = () =>
    info.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((log) => log.type === "document_listing_rebuild");
  const args = { companyId: f.scope.companyId, environment: "sandbox" as const, cursor: null };
  expect(await f.t.mutation(internal.documentListingBackfill.rebuild, args)).toEqual({
    scanned: 0,
    isDone: false,
    cursor: null,
  });
  expect(rebuildLogs()).toEqual([expect.objectContaining({ waiting: "count_queue" })]);
  // A queue that never drains (a stuck worker) ends the wait after 300 tries, logged.
  await f.t.mutation(internal.documentListingBackfill.rebuild, { ...args, waited: 299 });
  expect(rebuildLogs().at(-1)).toMatchObject({ waiting: "count_queue_exhausted" });
  const retries = await f.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter(
        (job) => job.name.startsWith("documentListingBackfill") && job.state.kind === "pending",
      )
      .map((job) => (job.args[0] as { waited?: number }).waited),
  );
  expect(retries).toEqual([1]);
  // Nothing was cleared, and the queued write still lands: the count stays whole.
  const kept = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(kept.counted).toEqual(kept.listed);
  expect(kept.counted["cancelled:*"]).toEqual([first!._id]);
  // The retry the rebuild scheduled a second later finds the queue empty, clears and brings every
  // listing back.
  await vi.waitFor(async () => {
    await f.t.finishInProgressScheduledFunctions();
    expect(rebuildLogs().at(-1)).toMatchObject({ scanned: 16, isDone: true });
  }, 30_000);
  const repaired = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(repaired.counted).toEqual(kept.counted);
  expect((await list({ page: 1 })).position).toEqual({ total: 4, page: 1 });
});

it("rewrites only the listings a projection changed", async () => {
  const { f, list, documents } = await company(2);
  await backfillListingCount(f.t);
  const [doc] = await documents();
  const rows = () =>
    f.t.run(async (ctx) =>
      (
        await ctx.db
          .query("documentListings")
          .withIndex("by_documentId", (q) => q.eq("documentId", doc!._id))
          .collect()
      )
        .map((row) => ({ id: row._id, filterKey: row.filterKey }))
        .sort((a, b) => a.filterKey.localeCompare(b.filterKey)),
    );
  const written = async (run: () => Promise<unknown>) => {
    const ledger = transactionLedger();
    try {
      await run();
      const transactions = await ledger.finish(f.t);
      const byTable: Record<string, number> = {};
      for (const tx of transactions)
        for (const w of tx.writes)
          if (!w.rolledBack) byTable[w.table] = (byTable[w.table] ?? 0) + 1;
      return byTable;
    } finally {
      ledger.stop();
    }
  };
  const before = await rows();
  // The same projection again: the four listings stay as they were.
  const same = await written(() =>
    f.t.run(async (ctx) => updateListings(ctx, (await ctx.db.get("fiscalDocuments", doc!._id))!)),
  );
  expect(same.documentListings ?? 0).toBe(0);
  // Nor the document: the listings write no `listedAt` over the one it already has (#572).
  expect(same.fiscalDocuments ?? 0).toBe(0);
  expect(await rows()).toEqual(before);
  // A new status rewrites its two keys and keeps the two of every status.
  const changed = await written(() => cancel(f, [doc!._id]));
  expect(changed.documentListings).toBe(4);
  const after = await rows();
  expect(after.filter((row) => row.filterKey.startsWith("*:"))).toEqual(
    before.filter((row) => row.filterKey.startsWith("*:")),
  );
  expect(after.map((row) => row.filterKey)).toEqual([
    "*:*",
    "*:imported-xml",
    "cancelled:*",
    "cancelled:imported-xml",
  ]);
  const counts = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(counts.counted).toEqual(counts.listed);
  expect((await list({ page: 1, status: "cancelled" })).position?.total).toBe(1);
});

it("keeps the count when a projection removes a duplicate of a listing it keeps", async () => {
  const { f, documents } = await company(1);
  await backfillListingCount(f.t);
  const [doc] = await documents();
  await f.t.run(async (ctx) => {
    const row = await ctx.db
      .query("documentListings")
      .withIndex("by_documentId", (q) => q.eq("documentId", doc!._id))
      .filter((q) => q.eq(q.field("filterKey"), "*:*"))
      .first();
    const { _id, _creationTime, ...copy } = row!;
    await insertFiscal(ctx, "documentListings", copy);
  });
  await f.t.run(async (ctx) =>
    updateListings(ctx, (await ctx.db.get("fiscalDocuments", doc!._id))!),
  );
  const counts = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(counts.counted).toEqual(counts.listed);
});

it("rebuilds every filter a listing can have", () => {
  const statuses = fiscalStatus.members.map((member) => member.value);
  const sources = documentSummary.fields.source.members.map((member) => member.value);
  const expected = ["*", ...statuses].flatMap((status) =>
    ["*", ...sources].map((source) => `${status}:${source}`),
  );
  expect([...LISTING_FILTER_KEYS].sort()).toEqual(expected.sort());
});
