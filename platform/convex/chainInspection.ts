import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { chainStopped, redactedError } from "./lib/chainGuard";
import { cleanupState, cleanupStopped, rearmCleanup } from "./lib/importCore";
import { scheduleEvaluation } from "./lib/monitorChain";
import { armRetention } from "./lib/operationalRetention";
import { armRecoverySweep, recoverySweepRow } from "./lib/operationRecovery";
import { recordPlatformError } from "./lib/platformErrorReport";

/**
 * The recovery sweep's look at the other self-rescheduling chains (#679): the monitor
 * evaluations, the orphan-upload cleanup and the telemetry retention. Each of them already runs
 * its work inside `try` and schedules the next run outside it; this is the backstop for a run
 * that failed anyway (outside the `try`, or before #679) and left a date long past with nothing
 * scheduled. Such a chain is armed again, with one `chain_rearmed` line in the log.
 *
 * Each sweep reads one page of monitor runs and of retention rows, going on from where the last
 * one stopped, so a deployment with many organizations is covered over a few sweeps. Called only
 * by `operations.sweep`, as a subtransaction: a failure here never touches the recovery itself.
 *
 * The cold tier's sweep (#1261) is inspected too, by its own rule (`coldTier.watch`).
 */
const PAGE = 50;
/** Interval of a monitor's evaluation chain (`observability.evaluate`). */
const MONITOR_INTERVAL = 60_000;

export const inspect = internalMutation({
  args: {},
  returns: v.object({ rearmed: v.number() }),
  handler: async (ctx) => {
    const row = await recoverySweepRow(ctx);
    if (!row) return { rearmed: 0 };
    const cursor = row.chainCursor ?? { monitors: 0, retention: 0 };
    const monitors = await inspectMonitors(ctx, cursor.monitors);
    const retention = await inspectRetention(ctx, cursor.retention);
    let rearmed = monitors.rearmed + retention.rearmed;
    const cleanup = await cleanupState(ctx);
    if (cleanup && (await cleanupStopped(ctx, cleanup))) {
      await rearmCleanup(ctx, cleanup);
      rearmed++;
    }
    // Its own subtransaction: a failure to start the sweep never undoes the chains above.
    try {
      if (await ctx.runMutation(internal.coldTier.watch, {})) rearmed++;
    } catch (thrown) {
      console.error(
        JSON.stringify({
          type: "chain_inspection_error",
          chain: "cold_tier",
          error: redactedError(thrown),
        }),
      );
    }
    await ctx.db.patch("operationRecovery", row._id, {
      chainCursor: { monitors: monitors.after, retention: retention.after },
    });
    return { rearmed };
  },
});

/** Purges reported per sweep, oldest first: under the hourly ceilings of `platformErrors`. */
const OVERDUE_PURGES = 10;
/** The closures whose purge did not end by `purgeBy`: its first batch may have failed (`closing`). */
async function overduePurges(ctx: MutationCtx) {
  const overdue = [];
  for (const state of ["purging", "closing"] as const)
    overdue.push(
      ...(await ctx.db
        .query("organizationClosures")
        .withIndex("by_state_and_purgeBy", (q) => q.eq("state", state).lte("purgeBy", Date.now()))
        .take(OVERDUE_PURGES)),
    );
  return overdue.sort((a, b) => a.purgeBy - b.purgeBy).slice(0, OVERDUE_PURGES);
}
/**
 * The recovery sweep's look at the purge of the closures (#1365): each batch schedules the next,
 * so one that throws stops the chain with nobody told. It only reports, through `platformErrors`,
 * one alert per closure while it stays overdue; the purge starts again by the operator's hand
 * (`retentionRecovery.recover`). Returns whether any is overdue, which keeps the sweep running.
 */
export const closures = internalMutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const overdue = await overduePurges(ctx);
    for (const closure of overdue)
      await recordPlatformError(
        ctx,
        { source: "convex", kind: "ClosurePurgeOverdue", where: "organizationClosure:purge" },
        "server",
        closure._id,
      );
    return overdue.length > 0;
  },
});
/** Scheduled by each closure for its `purgeBy`: arms a sweep that nothing else keeps running. */
export const closureDue = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if ((await overduePurges(ctx)).length) await armRecoverySweep(ctx, 0);
    return null;
  },
});

async function inspectMonitors(ctx: MutationCtx, after: number) {
  const runs = await ctx.db
    .query("operationalMonitorRuns")
    .withIndex("by_creation_time", (q) => q.gt("_creationTime", after))
    .take(PAGE);
  let rearmed = 0;
  for (const run of runs) {
    const monitor = await ctx.db.get("operationalMonitors", run.monitorId);
    // A monitor turned off by a patch keeps its run, inert, and that run would keep the sweep
    // going for good. Deleting it is safe: an evaluation still scheduled finds no tick.
    if (!monitor?.enabled) {
      await ctx.db.delete("operationalMonitorRuns", run._id);
      continue;
    }
    const due = (run.checkedAt ?? run._creationTime) + MONITOR_INTERVAL;
    if (!(await chainStopped(ctx, due, run.scheduledId))) continue;
    await scheduleEvaluation(ctx, monitor, 0, run);
    console.warn(JSON.stringify({ type: "chain_rearmed", chain: "monitor", target: monitor._id }));
    rearmed++;
  }
  return { rearmed, after: runs.length < PAGE ? 0 : runs[runs.length - 1]!._creationTime };
}

async function inspectRetention(ctx: MutationCtx, after: number) {
  const rows = await ctx.db
    .query("operationalRetention")
    .withIndex("by_creation_time", (q) => q.gt("_creationTime", after))
    .take(PAGE);
  let rearmed = 0;
  for (const row of rows) {
    if (!(await chainStopped(ctx, row.nextAt, row.scheduledId))) continue;
    // `armRetention` finds the same stopped run and arms the chain again.
    await armRetention(ctx, row.organizationId, row.nextAt);
    rearmed++;
  }
  return { rearmed, after: rows.length < PAGE ? 0 : rows[rows.length - 1]!._creationTime };
}
