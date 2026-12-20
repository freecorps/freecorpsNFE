import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { clearSummaryCount, restoreSummaries, SUMMARY_COMPLETENESS } from "./lib/summaryCount";
import { environment } from "./lib/projectValues";

/** The first page of a rebuild waits for the count's queue at most this many seconds. */
const MAX_QUEUE_WAITS = 300;

/**
 * The repair of one company's count: clears its tree and brings back every summary of the index,
 * 100 rows a page, each page scheduling the next. Run it with
 * `{"organizationId":…,"companyId":…,"environment":…,"cursor":null}` when the count drifted from
 * `fiscalDocuments` (a row written outside the writers that keep it: a dashboard edit, an import
 * of the app tables only). Until the last page the company's link counts only the summaries
 * already brought back. Safe to repeat and beside new traffic. The first page clears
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
        await ctx.scheduler.runAfter(1000, internal.summaryCountRepair.rebuild, {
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
    await restoreSummaries(ctx, page.page);
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.summaryCountRepair.rebuild, {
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
