import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { recordAudit } from "./operationalAudit";

/**
 * The minute-by-minute evaluation chain of a monitor (#571), kept in `operationalMonitorRuns`
 * so that consuming a tick every minute writes nothing the console's `observability.overview`
 * reads.
 */
export const monitorRun = (ctx: QueryCtx, monitorId: Id<"operationalMonitors">) =>
  ctx.db
    .query("operationalMonitorRuns")
    .withIndex("by_monitorId", (q) => q.eq("monitorId", monitorId))
    .unique();

/** Cancels a scheduled evaluation that has not started; a running or finished one is left. */
export async function cancelPending(ctx: MutationCtx, id: Id<"_scheduled_functions"> | undefined) {
  if (id && (await ctx.db.system.get("_scheduled_functions", id))?.state.kind === "pending")
    await ctx.scheduler.cancel(id);
}

/**
 * Stops the chain: the next evaluation is cancelled and the run forgotten, so an evaluation
 * already on its way finds no tick and does nothing. Also cancels the `scheduledId` an
 * evaluation wrote on the monitor itself before #571.
 */
export async function stopMonitorChain(ctx: MutationCtx, monitor: Doc<"operationalMonitors">) {
  const run = await monitorRun(ctx, monitor._id);
  await cancelPending(ctx, run?.scheduledId);
  await cancelPending(ctx, monitor.scheduledId);
  if (run) await ctx.db.delete("operationalMonitorRuns", run._id);
}

/** Turns a monitor off for a reason the panel shows; it only comes back when a person saves it. */
export async function stopMonitor(
  ctx: MutationCtx,
  monitor: Doc<"operationalMonitors">,
  code: string,
  actor: string,
) {
  await stopMonitorChain(ctx, monitor);
  await ctx.db.patch("operationalMonitors", monitor._id, {
    enabled: false,
    generation: monitor.generation + 1,
    scheduledId: undefined,
    stopped: { code, at: Date.now() },
  });
  await recordAudit(ctx, {
    organizationId: monitor.organizationId,
    projectId: monitor.projectId,
    companyId: monitor.companyId,
    environment: monitor.environment,
    actor,
    action: "monitor.access_revoked",
    target: monitor._id,
    code,
  });
}

/**
 * Schedules the next evaluation with the next tick. `run` is the chain's current row (null for
 * a new chain); `checkedAt` is the evaluation that just ran, when one did.
 */
export async function scheduleEvaluation(
  ctx: MutationCtx,
  monitor: Pick<Doc<"operationalMonitors">, "_id" | "organizationId" | "generation">,
  delayMs: number,
  run: Doc<"operationalMonitorRuns"> | null,
  checkedAt?: number,
) {
  const tick = (run?.tick ?? 0) + 1;
  const scheduledId = await ctx.scheduler.runAfter(delayMs, internal.observability.evaluate, {
    monitorId: monitor._id,
    generation: monitor.generation,
    tick,
  });
  if (run) await ctx.db.patch("operationalMonitorRuns", run._id, { tick, scheduledId, checkedAt });
  else
    await ctx.db.insert("operationalMonitorRuns", {
      monitorId: monitor._id,
      organizationId: monitor.organizationId,
      tick,
      scheduledId,
      checkedAt,
    });
}
