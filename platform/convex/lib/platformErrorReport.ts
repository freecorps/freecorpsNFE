import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { digest } from "../../auth-transport";
import { errorFingerprintInput, parseErrorReport } from "../../error-report";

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
