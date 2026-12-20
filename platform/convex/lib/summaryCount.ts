import { DirectAggregate } from "@convex-dev/aggregate";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { ProductEnvironment } from "./environmentAccess";
import { clearWhenDrained, QUEUED } from "./countQueue";

/**
 * Count of the documents that arrived only as the summary (#433, #618), the link of the capture
 * panel (`documents.summaryCount`). Kept by `@convex-dev/aggregate` in the same component as the
 * list's count (`lib/listingCount.ts`), under its own name: one tree per organization, company and
 * environment, holding each `fiscalDocuments` row the panel counts, keyed by the document id. The
 * query reads the total in O(log n), whatever the number of summaries.
 *
 * A document is in the tree while it is a summary (`completeness` 1), published and not emitted:
 * the rows the scan used to skip never enter it. Every write of `fiscalDocuments` passes its row
 * before and after the write through `countRowWrite` (`lib/listingCount.ts`) in the same
 * mutation, which queues the tree's change (`lib/countQueue.ts`, #670), so a publication, the
 * arrival of the full XML or a transfer moves the document in or out of the tree with the write
 * that changed it, once the queue drains. The writes are idempotent per document id
 * (`insertIfDoesNotExist`, `deleteIfExists`): a retry or a second worker publishing the same
 * logical note never counts it twice. A row written before the tree existed is missing from it
 * until the backfill (`summaryCountBackfill.ts`) reaches it; `summaryCountReady` says when the
 * backfill ended, and until then the query keeps the scan.
 */
type Counted = Pick<
  Doc<"fiscalDocuments">,
  | "_id"
  | "organizationId"
  | "companyId"
  | "environment"
  | "completeness"
  | "publishedVersionId"
  | "direction"
>;
export type SummaryNamespace = [Id<"organizations">, Id<"companies">, ProductEnvironment];

/** `fiscalDocuments.completeness` of a document whose best version is the summary (`resNFe`). */
export const SUMMARY_COMPLETENESS = 1;

const summaries = new DirectAggregate<{
  Key: number;
  Id: Id<"fiscalDocuments">;
  Namespace: SummaryNamespace;
}>(components.documentListingCount, { name: "captureSummaries" });
/** One item once the backfill went through every document written before the tree. */
const backfill = new DirectAggregate<{ Key: number; Id: string }>(components.documentListingCount, {
  name: "captureSummariesBackfill",
});
const BACKFILLED = { key: 1, id: "captureSummaries/1" };

/** Whether the panel counts the document: a published summary that was not emitted. */
export function countedSummary(doc: Counted) {
  return (
    doc.completeness === SUMMARY_COMPLETENESS &&
    Boolean(doc.publishedVersionId) &&
    doc.direction !== "emitted"
  );
}
export function summaryNamespace(
  doc: Pick<Counted, "organizationId" | "companyId" | "environment">,
): SummaryNamespace {
  return [doc.organizationId, doc.companyId, doc.environment];
}
// The key is constant: membership is all the count needs, so no field change moves an entry
// inside its tree.
function item(doc: Counted) {
  return { namespace: summaryNamespace(doc), key: 0, id: doc._id };
}
function sameEntry(a: Counted, b: Counted) {
  return (
    a._id === b._id &&
    a.organizationId === b.organizationId &&
    a.companyId === b.companyId &&
    a.environment === b.environment
  );
}

/** Mirrors one write of a `fiscalDocuments` row: `before` and `after` the write, null if absent. */
export async function countSummary(
  ctx: MutationCtx,
  before: Counted | null,
  after: Counted | null,
) {
  const was = before && countedSummary(before) ? before : null;
  const is = after && countedSummary(after) ? after : null;
  if (was && is && sameEntry(was, is)) return;
  if (was) await summaries.deleteIfExists(ctx, item(was), QUEUED);
  if (is) await summaries.insertIfDoesNotExist(ctx, item(is), QUEUED);
}

/**
 * Brings the counted documents among `docs`, written before the tree, into it; repeating it
 * changes nothing. One call queues them all (`backfillListings` says why).
 */
export async function backfillSummaries(ctx: MutationCtx, docs: Counted[]) {
  const counted = docs.filter(countedSummary);
  if (!counted.length) return;
  await summaries.enqueueBatch(
    ctx,
    counted.map((doc) => ({ type: "insertIfDoesNotExist" as const, ...item(doc) })),
  );
}
/** How many of `docs` the panel counts and the tree does not hold, as applied so far (#897). */
export async function uncountedSummaries(ctx: QueryCtx, docs: Counted[]) {
  const counted = docs.filter(countedSummary);
  if (!counted.length) return 0;
  const counts = await summaries.countBatch(
    ctx,
    counted.map((doc) => {
      const { namespace, key, id } = item(doc);
      const at = { key, id, inclusive: true };
      return { namespace, bounds: { lower: at, upper: at } };
    }),
    { stale: true },
  );
  return counts.filter((count) => count === 0).length;
}
/**
 * Empties the tree of one company and environment, the first step of a rebuild. False, with
 * nothing cleared, while the queue still holds writes (`clearWhenDrained`).
 */
export async function clearSummaryCount(ctx: MutationCtx, namespace: SummaryNamespace) {
  return await clearWhenDrained(() => summaries.clear(ctx, { namespace }));
}
/** Queued after the backfill's last page, so it is applied after every summary that page queued. */
export async function markSummaryCountReady(ctx: MutationCtx) {
  await backfill.insertIfDoesNotExist(ctx, BACKFILLED, QUEUED);
}
/** Whether every summary is in the tree: false until the backfill ends on this deployment. */
export async function summaryCountReady(ctx: QueryCtx) {
  return (await backfill.count(ctx, { stale: true })) > 0;
}
/** How many documents of the namespace the panel counts, as the queue applied them so far. */
export async function summaryTotal(ctx: QueryCtx, namespace: SummaryNamespace) {
  return await summaries.count(ctx, { namespace, stale: true });
}
