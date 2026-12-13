import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { backfillListings, clearListingCount, markListingCountReady } from "./lib/listingCount";
import { environment } from "./lib/projectValues";

/** The first page of a rebuild waits for the count's queue at most this many seconds. */
const MAX_QUEUE_WAITS = 300;

/**
 * Brings into the count of the document list (#39, `lib/listingCount.ts`) the listings written
 * before it existed. Run once after the rollout on each deployment with data, with
 * `{"cursor":null}`; it goes through `documentListings` 100 rows at a time, each page scheduling
 * the next (and answering its cursor), and the last marks the count ready. Until then `documents.list` keeps the cursor and
 * shows no total.
 *
 * Safe to repeat and to run beside new traffic: from the rollout every writer queues the count's
 * change in the same mutation (`lib/countQueue.ts`), and the backfill only inserts what is
 * missing (`insertIfDoesNotExist`), queued after the writes committed before it. A listing
 * deleted before the backfill reaches it was never counted; one deleted after was counted and
 * leaves with its row. Organizations in the cold archive's custody need nothing apart: their
 * rows either stay hot (and are counted like any other) or leave and come back through writers
 * that keep the count.
 */
export const run = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    scanned: v.number(),
    isDone: v.boolean(),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("documentListings")
      .paginate({ cursor: args.cursor, numItems: 100 });
    await backfillListings(ctx, page.page);
    if (page.isDone) await markListingCountReady(ctx);
    else
      await ctx.scheduler.runAfter(0, internal.documentListingBackfill.run, {
        cursor: page.continueCursor,
      });
    const result = { scanned: page.page.length, isDone: page.isDone };
    console.info(JSON.stringify({ type: "document_listing_backfill", ...result }));
    return { ...result, cursor: page.isDone ? null : page.continueCursor };
  },
});

/**
 * The repair of the count of one company and environment: clears its trees and brings back every
 * listing of the table, 100 rows a page, each page scheduling the next. Run it with
 * `{"companyId":…,"environment":…,"cursor":null}` when the count drifted from `documentListings`
 * (a row written outside the writers that keep it: a dashboard edit, an import of the app tables
 * only, a writer that skipped `lib/listingCount.ts`); the list logs `document_listing_drift` for
 * each document of the tree it could not read. Until the last page, that company's total and pages
 * count only the listings already brought back. Safe to repeat and beside new traffic: writes made
 * meanwhile queue their own change, and the rebuild only inserts what is missing. The first
 * page clears only once the count's queue is empty (`lib/countQueue.ts`); until then it schedules
 * itself a second later and answers `cursor: null`, the same call to repeat.
 */
export const rebuild = internalMutation({
  args: {
    companyId: v.id("companies"),
    environment,
    cursor: v.union(v.string(), v.null()),
    /** How many times the first page found the count's queue busy. */
    waited: v.optional(v.number()),
  },
  returns: v.object({
    scanned: v.number(),
    isDone: v.boolean(),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    // The clear waits for an empty queue (`lib/countQueue.ts`): it tries again in a second.
    if (args.cursor === null && !(await clearListingCount(ctx, args.companyId, args.environment))) {
      // A queue that does not drain in 5 minutes has a stuck worker (DOCUMENTS.md): stop and say so.
      const waited = (args.waited ?? 0) + 1;
      if (waited < MAX_QUEUE_WAITS)
        await ctx.scheduler.runAfter(1000, internal.documentListingBackfill.rebuild, {
          ...args,
          waited,
        });
      console.info(
        JSON.stringify({
          type: "document_listing_rebuild",
          companyId: args.companyId,
          environment: args.environment,
          waiting: waited < MAX_QUEUE_WAITS ? "count_queue" : "count_queue_exhausted",
        }),
      );
      return { scanned: 0, isDone: false, cursor: null };
    }
    const page = await ctx.db
      .query("documentListings")
      .withIndex("by_companyId_environment_filterKey_date", (q) =>
        q.eq("companyId", args.companyId).eq("environment", args.environment),
      )
      .paginate({ cursor: args.cursor, numItems: 100 });
    await backfillListings(ctx, page.page);
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.documentListingBackfill.rebuild, {
        companyId: args.companyId,
        environment: args.environment,
        cursor: page.continueCursor,
      });
    const result = { scanned: page.page.length, isDone: page.isDone };
    console.info(
      JSON.stringify({
        type: "document_listing_rebuild",
        companyId: args.companyId,
        environment: args.environment,
        ...result,
      }),
    );
    return { ...result, cursor: page.isDone ? null : page.continueCursor };
  },
});
