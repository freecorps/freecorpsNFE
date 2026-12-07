import { internal } from "../../platform/convex/_generated/api";
import type { Id } from "../../platform/convex/_generated/dataModel";
import {
  LISTING_FILTER_KEYS,
  listingNamespace,
  listingPage,
} from "../../platform/convex/lib/listingCount";
import type { PlatformTest } from "./platform";

/**
 * Runs the backfill of the list's count to the end, page by page through the cursor each page
 * answers, without moving the clock. The pages each one schedules repeat it later, which the
 * backfill allows.
 */
export async function backfillListingCount(t: PlatformTest) {
  let cursor: string | null = null;
  do cursor = (await t.mutation(internal.documentListingBackfill.run, { cursor })).cursor;
  while (cursor);
}

/**
 * Runs the rebuild of one company's count to the end, page by page through its cursor, and
 * answers how many pages it took.
 */
export async function rebuildListingCount(
  t: PlatformTest,
  companyId: Id<"companies">,
  environment: "sandbox" | "production",
) {
  let pages = 0;
  let cursor: string | null = null;
  do {
    cursor = (
      await t.mutation(internal.documentListingBackfill.rebuild, { companyId, environment, cursor })
    ).cursor;
    pages++;
  } while (cursor);
  return pages;
}

/**
 * The count of each `filterKey` of the company and environment, and the documents the count
 * holds against the ones `documentListings` holds, sorted (the order is the list's to prove).
 * Equal sides prove the count followed every write of the table.
 */
export async function listingCounts(
  t: PlatformTest,
  companyId: Id<"companies">,
  environment: "sandbox" | "production",
  filterKeys: readonly string[] = LISTING_FILTER_KEYS,
) {
  return t.run(async (ctx) => {
    const counted: Record<string, string[]> = {};
    const listed: Record<string, string[]> = {};
    for (const filterKey of filterKeys) {
      const rows = await ctx.db
        .query("documentListings")
        .withIndex("by_companyId_environment_filterKey_date", (q) =>
          q.eq("companyId", companyId).eq("environment", environment).eq("filterKey", filterKey),
        )
        .collect();
      const namespace = listingNamespace({ companyId, environment, filterKey });
      const range = { from: 0, to: Number.MAX_SAFE_INTEGER };
      const { total } = await listingPage(ctx, namespace, range, 1, 1);
      const all = await listingPage(ctx, namespace, range, 1, Math.max(1, total));
      if (rows.length || all.total) {
        listed[filterKey] = rows.map((row) => row.documentId).sort();
        counted[filterKey] = [...all.documentIds].sort();
      }
    }
    return { counted, listed };
  });
}
