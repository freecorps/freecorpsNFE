import { vi } from "vite-plus/test";
import { components, internal } from "../../platform/convex/_generated/api";
import type { Id } from "../../platform/convex/_generated/dataModel";
import { countQueueBusy } from "../../platform/convex/lib/countQueue";
import {
  LISTING_FILTER_KEYS,
  listingNamespace,
  listingPage,
} from "../../platform/convex/lib/listingCount";
import type { PlatformTest } from "./platform";

/**
 * Whether the count's queue (`lib/countQueue.ts`) is empty: a read of the component without
 * `stale` refuses while the queue holds a write.
 */
export async function countQueueEmpty(t: PlatformTest) {
  return await t.run(async (ctx) => {
    try {
      await ctx.runQuery(components.documentListingCount.btree.aggregateBetween, {
        name: "documentListings",
      });
      return true;
    } catch (error) {
      if (countQueueBusy(error)) return false;
      throw error;
    }
  });
}
/**
 * Lets the component's worker apply every queued write of the count, so the trees show every
 * committed write of their tables. `vi.waitFor` moves fake timers by its interval on each check
 * (the worker's loop waits on them) and waits real ones; any other function due meanwhile runs
 * too.
 */
export async function drainCountQueue(t: PlatformTest) {
  await vi.waitFor(
    async () => {
      await t.finishInProgressScheduledFunctions();
      if (!(await countQueueEmpty(t))) throw new Error("A fila da contagem ainda tem escritas");
    },
    // convex-test applies a few thousand queued writes in tens of seconds.
    { timeout: 120_000, interval: 20 },
  );
}

/**
 * Cancels the pending runs of `name` (a module path such as `documentListingRepair`). A page of
 * a rebuild schedules the next one, which repeats harmlessly what the helper
 * already walked by cursor; the drain moves the timers, so without this it would run those
 * repetitions, each scheduling its own.
 */
async function cancelScheduledRuns(t: PlatformTest, name: string) {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect())
      if (job.name.startsWith(name) && job.state.kind === "pending")
        await ctx.scheduler.cancel(job._id);
  });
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
  // The clear of the first page waits for an empty queue.
  await drainCountQueue(t);
  do {
    cursor = (
      await t.mutation(internal.documentListingRepair.rebuild, { companyId, environment, cursor })
    ).cursor;
    pages++;
  } while (cursor);
  await cancelScheduledRuns(t, "documentListingRepair");
  await drainCountQueue(t);
  return pages;
}

/** Runs the rebuild of one company's summary count to the end, page by page through its cursor. */
export async function rebuildSummaryCount(
  t: PlatformTest,
  scope: {
    organizationId: Id<"organizations">;
    companyId: Id<"companies">;
    environment: "sandbox" | "production";
  },
) {
  let cursor: string | null = null;
  // The clear of the first page waits for an empty queue.
  await drainCountQueue(t);
  do cursor = (await t.mutation(internal.summaryCountRepair.rebuild, { ...scope, cursor })).cursor;
  while (cursor);
  await cancelScheduledRuns(t, "summaryCountRepair");
  await drainCountQueue(t);
}

/**
 * The count of each `filterKey` of the company and environment, and the documents the count
 * holds against the ones `documentListings` holds, sorted (the order is the list's to prove).
 * Equal sides prove the count followed every write of the table, once its queue drained.
 */
export async function listingCounts(
  t: PlatformTest,
  companyId: Id<"companies">,
  environment: "sandbox" | "production",
  filterKeys: readonly string[] = LISTING_FILTER_KEYS,
) {
  await drainCountQueue(t);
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
