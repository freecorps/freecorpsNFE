import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/**
 * What the self-rescheduling chains share (#679): the monitor evaluation, the orphan-upload
 * cleanup and the telemetry retention. Each one runs its work as a subtransaction inside `try`
 * and schedules its next run outside it, as the capture supervision and the recovery sweep do, so
 * an exception rolls back only that run's work and never the next run. The recovery sweep
 * inspects them too (`chainInspection.ts`) and re-arms one whose next run is gone.
 */

/**
 * How far past its date a chain's run is stopped. The scheduler runs it at that date, so five
 * minutes later nothing is coming: the run failed outside its `try`, or was never recorded.
 */
export const CHAIN_STALL_GRACE = 5 * 60_000;

/**
 * Whether a chain whose next run was due at `nextAt` stopped: overdue past the grace, and its
 * recorded run (if any) neither pending nor running. Reads the scheduler only when overdue, so
 * the common path of a live chain adds no read.
 */
export async function chainStopped(
  ctx: Pick<QueryCtx, "db">,
  nextAt: number,
  scheduledId: Id<"_scheduled_functions"> | undefined,
) {
  return nextAt + CHAIN_STALL_GRACE < Date.now() && !(await runAlive(ctx, scheduledId));
}

/** Whether a scheduled run is still to come or running: pending or in progress. */
export async function runAlive(
  ctx: Pick<QueryCtx, "db">,
  scheduledId: Id<"_scheduled_functions"> | undefined,
) {
  if (!scheduledId) return false;
  const job = await ctx.db.system.get("_scheduled_functions", scheduledId);
  return job?.state.kind === "pending" || job?.state.kind === "inProgress";
}

/** The error of a failed run for the log: one bounded line, quoted data and long digits cut. */
export function redactedError(thrown: unknown) {
  const name = thrown instanceof Error ? thrown.name : "Error";
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  const cut = message.search(/["'`{[]/);
  return `${name}: ${cut < 0 ? message : message.slice(0, cut)}`
    .replace(/[0-9A-Z]{2}\.?[0-9A-Z]{3}\.?[0-9A-Z]{3}\/?[0-9A-Z]{4}-?\d{2}/g, "[cnpj]")
    .replace(/\d{11,}/g, "[digits]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * What one run's work may consume: half of a mutation's limits, so a run that hits them rolls back
 * alone and leaves its caller the room to schedule the next run.
 */
export const CHAIN_LIMITS = {
  documentsRead: 16_000,
  bytesRead: 8 * 1024 * 1024,
  documentsWritten: 8_000,
  bytesWritten: 8 * 1024 * 1024,
};

export type Chain = "monitor" | "upload_cleanup" | "telemetry_retention";

/** One `chain_error` line: the chain, the row it runs for and the error, never data. */
export function logChainError(chain: Chain, target: string, thrown: unknown) {
  console.error(
    JSON.stringify({ type: "chain_error", chain, target, error: redactedError(thrown) }),
  );
}
