import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { raiseCaptureAlert } from "./captureSupervision";
import { LEASE_MS } from "./operationValues";
import { closureOf } from "./organizationClosure";

/**
 * The recovery sweep of the operations and their alerts (#667). Each operation already schedules
 * its own watchdog (`recoverOne`); the sweep is the backstop for a watchdog that never came back
 * (a lost callback, a failed `recoverOne`, a running attempt whose action vanished). It reads the
 * `by_recoveryAt` index with `recoverBatch`, recovers what is due as the watchdog would, and
 * raises a Freecorps alert for each operation it found far past its recovery date.
 *
 * It is a scheduler chain, never a cron: `FNFE_CRONS` stays `off` and does not control it, as it
 * does not control the watchdog nor the capture supervision. Scheduling any operation arms it when no run is pending, each run
 * schedules the next one even when its batch fails, and it stops by itself once no operation has
 * a recovery date and no other chain needs its inspection (`operations.sweep`).
 */

/** Interval between two sweeps while something needs the chain (`operations.sweep`). */
export const RECOVERY_SWEEP_INTERVAL = 5 * 60_000;
/** Wait before the next sweep when the last one read a full batch. */
export const RECOVERY_SWEEP_CONTINUE = 1_000;
/**
 * How far past its recovery date an operation is stalled: its watchdog runs at that date, so
 * five leases later nothing came back for it.
 */
export const OPERATION_STALL_GRACE = 5 * LEASE_MS;
/**
 * Pauses where the protocol itself gave up (#667): the attempts, the recovery budget or an
 * uncertain effect without reconciliation. Only a person resumes them, so Freecorps is told.
 * Pauses decided by someone (`PAUSED_BY_USER`, a withdrawn release), a lost access and the
 * domain gates (usage, certificate, proof policy) are the customer's to act on in the console.
 */
export const STOPPED_PAUSES = [
  "ATTEMPTS_EXHAUSTED",
  "RECONCILIATION_REQUIRED",
  "RECOVERY_BUDGET_EXHAUSTED",
] as const;

/**
 * Arms the sweep unless a run is already scheduled or running. A stale scheduled run of an older
 * generation finds another generation and does nothing. Returns whether it scheduled a new one.
 */
export async function armRecoverySweep(ctx: MutationCtx, delay = RECOVERY_SWEEP_INTERVAL) {
  const row = await recoverySweepRow(ctx);
  if (row?.scheduledId) {
    const job = await ctx.db.system.get("_scheduled_functions", row.scheduledId);
    if (job && (job.state.kind === "pending" || job.state.kind === "inProgress")) return false;
  }
  const generation = (row?.generation ?? 0) + 1;
  const scheduledId = await ctx.scheduler.runAfter(delay, internal.operations.sweep, {
    generation,
  });
  if (row) await ctx.db.patch("operationRecovery", row._id, { generation, scheduledId });
  else await ctx.db.insert("operationRecovery", { key: "sweep", generation, scheduledId });
  return true;
}

export function recoverySweepRow(ctx: MutationCtx) {
  return ctx.db
    .query("operationRecovery")
    .withIndex("by_key", (q) => q.eq("key", "sweep"))
    .unique();
}

/**
 * The Freecorps alert of an operation, once per `key`: the pause of one generation, or the stall
 * of one generation at one recovery date. Ids and codes only, as every alert. An organization
 * being closed has nothing to alert: its purge empties the alerts. The alert never takes the
 * protocol's transition down with it: a deployment without the platform profile (a proof preview,
 * a restore destination) refuses the destination before anything is written, and that refusal is
 * only logged.
 */
export async function raiseOperationAlert(
  ctx: MutationCtx,
  op: Doc<"operations">,
  kind: "operation_paused" | "operation_stalled",
  code: string | undefined,
) {
  if (await closureOf(ctx, op.organizationId)) return null;
  const key =
    kind === "operation_paused"
      ? `operation_paused:${op._id}:${op.generation}`
      : code === "RECOVERY_FAILED"
        ? `operation_stalled:${op._id}:${op.generation}:failed`
        : `operation_stalled:${op._id}:${op.generation}:${op.recoveryAt ?? 0}`;
  try {
    return await raiseCaptureAlert(
      ctx,
      { _id: op.companyId, organizationId: op.organizationId },
      { kind, key, operationId: op._id, ...(code ? { code } : {}) },
    );
  } catch (thrown) {
    console.error(
      JSON.stringify({
        type: "operation_alert_error",
        kind,
        operationId: op._id,
        error: thrown instanceof Error ? thrown.name : "unknown",
      }),
    );
    return null;
  }
}
