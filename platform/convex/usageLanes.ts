import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { laneTotal, usageLanesEnabled } from "./lib/usageCore";

const folded = v.object({ scanned: v.number(), changed: v.number(), isDone: v.boolean() });
/**
 * Rollback of the usage lanes (#559), after `FNFE_USAGE_LANES=off` is set in the deployment:
 * merges every lane into lane 0 of its total, keeping the summed balance and the earliest start,
 * and drops the allowances. Then `foldLaneEvents` removes `lane` from the events. Afterwards no
 * document carries the lane fields, so code from before the lanes can be published. Refuses with
 * the lanes on, since new reservations would spread again. Safe to repeat and beside traffic: a
 * commit or release whose lane was merged lands on lane 0 (`changeTotal`).
 */
export const foldLanes = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: folded,
  handler: async (ctx, args) => {
    if (usageLanesEnabled()) throw new Error("Set FNFE_USAGE_LANES=off before folding the lanes");
    const page = await ctx.db.query("usageTotals").paginate({ cursor: args.cursor, numItems: 50 });
    let changed = 0;
    for (const listed of page.page) {
      // Re-read: an earlier lane of this page may have merged into this row.
      const row = await ctx.db.get("usageTotals", listed._id);
      if (!row || (row.lane === undefined && row.allowance === undefined && !row.grant)) continue;
      const { _id, _creationTime, lane, allowance: _allowance, grant: _grant, ...fields } = row;
      changed++;
      if (!lane) {
        await ctx.db.replace("usageTotals", _id, fields);
        continue;
      }
      const base = await laneTotal(
        ctx,
        row.organizationId,
        row.environment,
        row.period,
        row.metric,
        undefined,
      );
      if (base) {
        const { _id: baseId, _creationTime: _baseTime, allowance: _a, grant: _g, ...rest } = base;
        await ctx.db.replace("usageTotals", baseId, {
          ...rest,
          committed: base.committed + row.committed,
          reserved: base.reserved + row.reserved,
          startedAt: Math.min(base.startedAt, row.startedAt),
          updatedAt: Math.max(base.updatedAt, row.updatedAt),
        });
      } else await ctx.db.insert("usageTotals", fields);
      await ctx.db.delete("usageTotals", _id);
    }
    if (page.isDone)
      await ctx.scheduler.runAfter(0, internal.usageLanes.foldLaneEvents, { cursor: null });
    else
      await ctx.scheduler.runAfter(1000, internal.usageLanes.foldLanes, {
        cursor: page.continueCursor,
      });
    const result = { scanned: page.page.length, changed, isDone: page.isDone };
    console.info(JSON.stringify({ type: "usage_lanes_fold", stage: "totals", ...result }));
    return result;
  },
});
/** Second stage of `foldLanes`: removes `lane` from the events, 200 at a time. */
export const foldLaneEvents = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: folded,
  handler: async (ctx, args) => {
    if (usageLanesEnabled()) throw new Error("Set FNFE_USAGE_LANES=off before folding the lanes");
    const page = await ctx.db.query("usageEvents").paginate({ cursor: args.cursor, numItems: 200 });
    let changed = 0;
    for (const event of page.page) {
      if (event.lane === undefined) continue;
      const { _id, _creationTime, lane: _lane, ...fields } = event;
      await ctx.db.replace("usageEvents", _id, fields);
      changed++;
    }
    if (!page.isDone)
      await ctx.scheduler.runAfter(1000, internal.usageLanes.foldLaneEvents, {
        cursor: page.continueCursor,
      });
    const result = { scanned: page.page.length, changed, isDone: page.isDone };
    console.info(JSON.stringify({ type: "usage_lanes_fold", stage: "events", ...result }));
    return result;
  },
});
