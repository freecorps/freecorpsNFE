import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { chainStopped } from "./chainGuard";

export function retentionJob(ctx: QueryCtx, organizationId: Id<"organizations">) {
  return ctx.db
    .query("operationalRetention")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
}

/**
 * One deadline per organization. No recurring job when there is no retained telemetry. An earlier
 * deadline keeps the chain, unless its run is gone (#679): then the chain is armed again, at the
 * earlier of the two dates, so a run that failed outside its `try` never blocks it for good.
 */
export async function armRetention(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  nextAt: number,
) {
  const current = await retentionJob(ctx, organizationId);
  const stopped =
    current !== null && (await chainStopped(ctx, current.nextAt, current.scheduledId));
  if (current && current.nextAt <= nextAt && !stopped) return;
  if (current && !stopped) await ctx.scheduler.cancel(current.scheduledId);
  const at = current && stopped ? Math.max(Date.now(), Math.min(current.nextAt, nextAt)) : nextAt;
  const generation = (current?.generation ?? 0) + 1;
  const scheduledId = await ctx.scheduler.runAt(at, internal.telemetryRetention.sweep, {
    organizationId,
    generation,
  });
  const fields = { organizationId, nextAt: at, generation, scheduledId };
  if (current) await ctx.db.patch("operationalRetention", current._id, fields);
  else await ctx.db.insert("operationalRetention", fields);
  if (current && stopped)
    console.warn(
      JSON.stringify({ type: "chain_rearmed", chain: "telemetry_retention", target: current._id }),
    );
}
