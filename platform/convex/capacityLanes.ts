import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { capacityLanesEnabled } from "./lib/capacityCore";

const stage = v.union(v.literal("totals"), v.literal("events"), v.literal("leases"));
const next = { totals: "events", events: "leases", leases: null } as const;
/**
 * Rollback of the capacity lanes and lease slots (#579), after `FNFE_CAPACITY_LANES=off` is set
 * in the deployment. Stage `totals` merges every lane into lane 0 of its total, keeping the summed
 * balance, and drops the allowances; `events` removes `lane` from the capacity events; `leases`
 * removes `slot` from the concurrency leases. Each stage schedules the next. Afterwards no
 * document carries the new fields and the traffic with the lanes off writes none, so code from
 * before the lanes can be published. Refuses with the lanes on, since new writes would spread
 * again. Safe to repeat and beside traffic: settling a lane that was merged takes the units from
 * lane 0 (`changeTotal`), and a lease without a slot is counted as before the slots.
 */
export const foldLanes = internalMutation({
  args: { stage, cursor: v.union(v.string(), v.null()) },
  returns: v.object({ scanned: v.number(), changed: v.number(), isDone: v.boolean() }),
  handler: async (ctx, args) => {
    if (capacityLanesEnabled())
      throw new Error("Set FNFE_CAPACITY_LANES=off before folding the lanes");
    const pagination = { cursor: args.cursor, numItems: args.stage === "totals" ? 50 : 200 };
    let scanned = 0;
    let changed = 0;
    let page: { isDone: boolean; continueCursor: string };
    if (args.stage === "totals") {
      const listed = await ctx.db.query("capacityTotals").paginate(pagination);
      page = listed;
      for (const { _id: id } of listed.page) {
        scanned++;
        // Re-read: an earlier lane of this page may have merged into this row.
        const row = await ctx.db.get("capacityTotals", id);
        if (!row || (row.lane === undefined && row.allowance === undefined && !row.grant)) continue;
        const { _id, _creationTime, lane, allowance: _a, grant: _g, ...fields } = row;
        changed++;
        if (!lane) {
          await ctx.db.replace("capacityTotals", _id, fields);
          continue;
        }
        const base = await ctx.db
          .query("capacityTotals")
          .withIndex("by_organizationId_and_period_and_metric_and_lane", (q) =>
            q
              .eq("organizationId", row.organizationId)
              .eq("period", row.period)
              .eq("metric", row.metric)
              .eq("lane", undefined),
          )
          .unique();
        if (base) {
          const { _id: baseId, _creationTime: _t, allowance: _ba, grant: _bg, ...rest } = base;
          await ctx.db.replace("capacityTotals", baseId, {
            ...rest,
            committed: base.committed + row.committed,
            reserved: base.reserved + row.reserved,
            updatedAt: Math.max(base.updatedAt, row.updatedAt),
          });
        } else await ctx.db.insert("capacityTotals", fields);
        await ctx.db.delete("capacityTotals", _id);
      }
    } else if (args.stage === "events") {
      const listed = await ctx.db.query("capacityEvents").paginate(pagination);
      page = listed;
      for (const event of listed.page) {
        scanned++;
        if (event.lane === undefined) continue;
        const { _id, _creationTime, lane: _lane, ...fields } = event;
        await ctx.db.replace("capacityEvents", _id, fields);
        changed++;
      }
    } else {
      const listed = await ctx.db.query("usageLeases").paginate(pagination);
      page = listed;
      for (const lease of listed.page) {
        scanned++;
        if (lease.slot === undefined) continue;
        const { _id, _creationTime, slot: _slot, ...fields } = lease;
        await ctx.db.replace("usageLeases", _id, fields);
        changed++;
      }
    }
    const following = page.isDone ? next[args.stage] : args.stage;
    if (following)
      await ctx.scheduler.runAfter(page.isDone ? 0 : 1000, internal.capacityLanes.foldLanes, {
        stage: following,
        cursor: page.isDone ? null : page.continueCursor,
      });
    const result = { scanned, changed, isDone: page.isDone && !following };
    console.info(JSON.stringify({ type: "capacity_lanes_fold", stage: args.stage, ...result }));
    return result;
  },
});
