import { DirectAggregate } from "@convex-dev/aggregate";
import { components } from "../_generated/api";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { ProductEnvironment } from "./environmentAccess";
import { clearWhenDrained, QUEUED } from "./countQueue";
import { countSummary } from "./summaryCount";

/**
 * Count and position of the document list (#39), kept by `@convex-dev/aggregate` beside
 * `documentListings`. One tree per company, environment and `filterKey`, the same equality prefix
 * as the index `by_companyId_environment_filterKey_date`; inside it the key is the listing's
 * `date` and the item id is the document, which a namespace lists at most once. The list reads the
 * total, the page N and the last page in O(log n), without walking the cursor.
 *
 * Every write of a `documentListings` row passes its row before and after the write to
 * `countRowWrite` (or `countListing`) in the same mutation, which queues the tree's change
 * (`lib/countQueue.ts`, #670): the tree follows every committed write of the table, in commit
 * order, once the component's worker applies the queue, and a writer never touches the tree's
 * nodes. The list reads what was applied, so a note published a moment ago reaches its page and
 * total a moment later; the REST list reads the table and does not wait. The writes are idempotent
 * (`insertIfDoesNotExist`, `deleteIfExists`): a row written before the tree existed, and not yet
 * reached by the backfill (`documentListingBackfill.ts`), is simply missing from it.
 * `listingCountReady` says when the backfill ended; until then the list keeps the cursor and shows
 * no total. `listingCount.test.ts` finds every writer of the table.
 */
type Listing = Pick<
  Doc<"documentListings">,
  "companyId" | "environment" | "filterKey" | "date" | "documentId"
>;
export type ListingNamespace = [Id<"companies">, ProductEnvironment, string];

const listings = new DirectAggregate<{
  Key: number;
  Id: Id<"fiscalDocuments">;
  Namespace: ListingNamespace;
}>(components.documentListingCount, { name: "documentListings" });
/** One item once the backfill went through every listing written before the tree. */
const backfill = new DirectAggregate<{ Key: number; Id: string }>(components.documentListingCount, {
  name: "documentListingsBackfill",
});
const BACKFILLED = { key: 1, id: "documentListings/1" };

/**
 * Every `filterKey` `updateListings` writes: situation or `*`, source or `*`. A rebuild clears
 * each of them, including one a write emptied.
 */
export const LISTING_FILTER_KEYS = [
  "*",
  "unknown",
  "authorized",
  "cancelled",
  "denied",
  "conflict",
].flatMap((status) =>
  ["*", "imported-xml", "distribution-xml", "issued-xml"].map((source) => `${status}:${source}`),
);

export function listingNamespace(
  row: Pick<Listing, "companyId" | "environment" | "filterKey">,
): ListingNamespace {
  return [row.companyId, row.environment, row.filterKey];
}
function item(row: Listing) {
  return { namespace: listingNamespace(row), key: row.date, id: row.documentId };
}
function same(a: Listing, b: Listing) {
  return (
    a.companyId === b.companyId &&
    a.environment === b.environment &&
    a.filterKey === b.filterKey &&
    a.date === b.date &&
    a.documentId === b.documentId
  );
}

/** Mirrors one write of a `documentListings` row: `before` and `after` the write, null if absent. */
export async function countListing(
  ctx: MutationCtx,
  before: Listing | null,
  after: Listing | null,
) {
  if (before && after && same(before, after)) return;
  if (before) await listings.deleteIfExists(ctx, item(before), QUEUED);
  if (after) await listings.insertIfDoesNotExist(ctx, item(after), QUEUED);
}
/**
 * The counts for the writers that take any table: `countListing` for a listing, `countSummary`
 * (`lib/summaryCount.ts`, the capture panel's summaries) for a document; other tables pass
 * through untouched.
 */
export async function countRowWrite(
  ctx: MutationCtx,
  table: TableNames,
  before: unknown,
  after: unknown,
) {
  if (table === "documentListings")
    await countListing(ctx, before as Listing | null, after as Listing | null);
  else if (table === "fiscalDocuments")
    await countSummary(
      ctx,
      before as Doc<"fiscalDocuments"> | null,
      after as Doc<"fiscalDocuments"> | null,
    );
}
/**
 * The row a generic writer is about to change, when a count follows its table (a listing or a
 * document); null for other tables.
 */
export async function listingBefore(ctx: MutationCtx, table: TableNames, id: string) {
  if (table !== "documentListings" && table !== "fiscalDocuments") return null;
  const normalized = ctx.db.normalizeId(table, id);
  return normalized ? await ctx.db.get(table, normalized) : null;
}

/**
 * Empties the trees of a company and environment, the first step of a rebuild
 * (`documentListingBackfill.rebuild`); the component deletes the old nodes in the background.
 * False, with nothing cleared, while the queue still holds writes (`clearWhenDrained`).
 */
export async function clearListingCount(
  ctx: MutationCtx,
  companyId: Id<"companies">,
  environment: ProductEnvironment,
) {
  return await clearWhenDrained(async () => {
    for (const filterKey of LISTING_FILTER_KEYS)
      await listings.clear(ctx, {
        namespace: listingNamespace({ companyId, environment, filterKey }),
      });
  });
}
/**
 * Brings listings written before the tree into it; repeating it changes nothing. One call queues
 * them all, in order: queuing them one by one would rewrite the queue's entry once per listing.
 */
export async function backfillListings(ctx: MutationCtx, rows: Listing[]) {
  if (!rows.length) return;
  await listings.enqueueBatch(
    ctx,
    rows.map((row) => ({ type: "insertIfDoesNotExist" as const, ...item(row) })),
  );
}
/** How many of `rows` the tree does not hold, as the queue applied it so far (#897). */
export async function uncountedListings(ctx: QueryCtx, rows: Listing[]) {
  if (!rows.length) return 0;
  const counts = await listings.countBatch(
    ctx,
    rows.map((row) => {
      const { namespace, key, id } = item(row);
      const at = { key, id, inclusive: true };
      return { namespace, bounds: { lower: at, upper: at } };
    }),
    { stale: true },
  );
  return counts.filter((count) => count === 0).length;
}
/** Queued after the backfill's last page, so it is applied after every listing that page queued. */
export async function markListingCountReady(ctx: MutationCtx) {
  await backfill.insertIfDoesNotExist(ctx, BACKFILLED, QUEUED);
}
/** Whether every listing is in the tree: false until the backfill ends on this deployment. */
export async function listingCountReady(ctx: QueryCtx) {
  return (await backfill.count(ctx, { stale: true })) > 0;
}

/**
 * Page `requested` (1-based, newest first) of the listings in `namespace` dated within
 * [`from`, `to`]: the total, the page actually served (a page past the end serves the last one)
 * and its documents in list order.
 */
export async function listingPage(
  ctx: QueryCtx,
  namespace: ListingNamespace,
  range: { from: number; to: number },
  requested: number,
  limit: number,
) {
  // Without a period the whole tree counts: no bound, so no key is compared on the way.
  const lower = range.from > 0 ? { key: range.from, inclusive: true } : undefined;
  const upper = range.to < Number.MAX_SAFE_INTEGER ? { key: range.to, inclusive: true } : undefined;
  const bounds = { lower, upper };
  const total = await listings.count(ctx, { namespace, bounds, stale: true });
  const page = Math.min(requested, Math.max(1, Math.ceil(total / limit)));
  if (!total) return { total, page, documentIds: [] };
  const offset = (page - 1) * limit;
  // The first row of the page; the first page starts at the bound. `at` walks from the end its
  // offset counts from, so a page in the older half is found from the oldest row.
  const start = !offset
    ? null
    : await listings.at(ctx, offset < total / 2 ? -(offset + 1) : total - 1 - offset, {
        namespace,
        bounds,
        stale: true,
      });
  const result = await listings.paginate(ctx, {
    namespace,
    bounds: start ? { lower, upper: { key: start.key, id: start.id, inclusive: true } } : bounds,
    order: "desc",
    pageSize: limit,
    stale: true,
  });
  return { total, page, documentIds: result.page.map((row) => row.id) };
}
