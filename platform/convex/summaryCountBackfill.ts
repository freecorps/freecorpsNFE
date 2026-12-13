import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  backfillSummaries,
  clearSummaryCount,
  markSummaryCountReady,
  SUMMARY_COMPLETENESS,
} from "./lib/summaryCount";
import { environment } from "./lib/projectValues";

/** The first page of a rebuild waits for the count's queue at most this many seconds. */
const MAX_QUEUE_WAITS = 300;

/**
 * Brings into the count of the capture panel's summaries (#618, `lib/summaryCount.ts`) the
 * documents written before it existed. Run once after the rollout on each deployment with data,
 * with `{"cursor":null}`; it goes through `fiscalDocuments` 100 rows at a time, each page
 * scheduling the next (and answering its cursor), and the last marks the count ready. Until then
 * `documents.summaryCount` keeps the scan.
 *
 * Safe to repeat and to run beside new traffic, like the list's backfill
 * (`documentListingBackfill.ts`): from the rollout every writer queues the count's change in the
 * same mutation (`lib/countQueue.ts`), and the backfill only inserts what is missing (`insertIfDoesNotExist`) for a row that
 * counts as it reads it now. A document that changed before the backfill reached it is read as
 * it is; one that changes after leaves or enters the tree with its own write.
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
      .query("fiscalDocuments")
      .paginate({ cursor: args.cursor, numItems: 100 });
    await backfillSummaries(ctx, page.page);
    if (page.isDone) await markSummaryCountReady(ctx);
    else
      await ctx.scheduler.runAfter(0, internal.summaryCountBackfill.run, {
        cursor: page.continueCursor,
      });
    const result = { scanned: page.page.length, isDone: page.isDone };
    console.info(JSON.stringify({ type: "summary_count_backfill", ...result }));
    return { ...result, cursor: page.isDone ? null : page.continueCursor };
  },
});

/**
 * The repair of one company's count: clears its tree and brings back every summary of the index,
 * 100 rows a page, each page scheduling the next. Run it with
 * `{"organizationId":…,"companyId":…,"environment":…,"cursor":null}` when the count drifted from
 * `fiscalDocuments` (a row written outside the writers that keep it: a dashboard edit, an import
 * of the app tables only). Until the last page the company's link counts only the summaries
 * already brought back. Safe to repeat and beside new traffic, like `run`. The first page clears
 * only once the count's queue is empty (`lib/countQueue.ts`); until then it schedules itself a
 * second later and answers `cursor: null`.
 */
export const rebuild = internalMutation({
  args: {
    organizationId: v.id("organizations"),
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
    const { organizationId, companyId, environment } = args;
    // The clear waits for an empty queue (`lib/countQueue.ts`): it tries again in a second.
    if (
      args.cursor === null &&
      !(await clearSummaryCount(ctx, [organizationId, companyId, environment]))
    ) {
      // A queue that does not drain in 5 minutes has a stuck worker (DOCUMENTS.md): stop and say so.
      const waited = (args.waited ?? 0) + 1;
      if (waited < MAX_QUEUE_WAITS)
        await ctx.scheduler.runAfter(1000, internal.summaryCountBackfill.rebuild, {
          ...args,
          waited,
        });
      console.info(
        JSON.stringify({
          type: "summary_count_rebuild",
          companyId,
          environment,
          waiting: waited < MAX_QUEUE_WAITS ? "count_queue" : "count_queue_exhausted",
        }),
      );
      return { scanned: 0, isDone: false, cursor: null };
    }
    const page = await ctx.db
      .query("fiscalDocuments")
      .withIndex("by_organizationId_and_companyId_and_environment_and_completeness", (q) =>
        q
          .eq("organizationId", organizationId)
          .eq("companyId", companyId)
          .eq("environment", environment)
          .eq("completeness", SUMMARY_COMPLETENESS),
      )
      .paginate({ cursor: args.cursor, numItems: 100 });
    await backfillSummaries(ctx, page.page);
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.summaryCountBackfill.rebuild, {
        organizationId,
        companyId,
        environment,
        cursor: page.continueCursor,
      });
    const result = { scanned: page.page.length, isDone: page.isDone };
    console.info(
      JSON.stringify({ type: "summary_count_rebuild", companyId, environment, ...result }),
    );
    return { ...result, cursor: page.isDone ? null : page.continueCursor };
  },
});
