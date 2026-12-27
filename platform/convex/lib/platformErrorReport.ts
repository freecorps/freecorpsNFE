import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import { DAY } from "./operationalAudit";
import { digest } from "../../auth-transport";
import { errorFingerprintInput, parseErrorReport } from "../../error-report";

/** A row of `platformErrors` leaves this long after its last occurrence. */
export const ERROR_RETENTION = 30 * DAY;
/** Schedules the deletion of a row last seen at `lastAt`; one already due runs now. */
export async function armErrorExpiry(
  ctx: MutationCtx,
  errorId: Id<"platformErrors">,
  lastAt: number,
) {
  const at = Math.max(Date.now(), lastAt + ERROR_RETENTION);
  const expireJobId = await ctx.scheduler.runAt(at, internal.platformErrors.expire, { errorId });
  await ctx.db.patch("platformErrors", errorId, { expireJobId });
}

/**
 * Records an error from an action, an HTTP action or a mutation, from the `browser` (relayed by the Worker)
 * or the `server`. Never throws: a failure to record leaves only the log line, and the caller's
 * answer stays the same. `occasion` tells apart two facts of the same kind and place, so the
 * second one e-mails too; only its hash is kept.
 */
export async function recordPlatformError(
  ctx: Pick<ActionCtx, "runMutation">,
  input: unknown,
  channel: "browser" | "server",
  occasion?: string,
) {
  const clean = parseErrorReport(input);
  if (!clean) return;
  try {
    await ctx.runMutation(internal.platformErrors.record, {
      report: clean,
      channel,
      fingerprint: await digest(
        [channel, errorFingerprintInput(clean), ...(occasion ? [occasion] : [])].join("\u0000"),
      ),
    });
  } catch {
    console.warn(JSON.stringify({ type: "platform_error_unavailable", source: clean.source }));
  }
}
