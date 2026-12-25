import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { digest } from "../../auth-transport";
import { errorFingerprintInput, parseErrorReport } from "../../error-report";

/**
 * Records an error from an action, an HTTP action or a mutation, from the `browser` (relayed by the Worker)
 * or the `server`. Never throws: a failure to record leaves only the log line, and the caller's
 * answer stays the same.
 */
export async function recordPlatformError(
  ctx: Pick<ActionCtx, "runMutation">,
  input: unknown,
  channel: "browser" | "server",
) {
  const clean = parseErrorReport(input);
  if (!clean) return;
  try {
    await ctx.runMutation(internal.platformErrors.record, {
      report: clean,
      channel,
      fingerprint: await digest(`${channel}\u0000${errorFingerprintInput(clean)}`),
    });
  } catch {
    console.warn(JSON.stringify({ type: "platform_error_unavailable", source: clean.source }));
  }
}
