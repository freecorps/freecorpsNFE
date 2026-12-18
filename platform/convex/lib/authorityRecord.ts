import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { httpResult, transportFailure, type Authority, type CallResult } from "./authorityHealth";

/**
 * Counts one call for the status page (#900), best effort: the count is never worth an attempt,
 * so a failed write is dropped and the operation goes on exactly as without it. `null` is a call
 * that says nothing about the authority.
 */
export async function recordAuthorityCall(
  ctx: Pick<ActionCtx, "runMutation">,
  operationId: Id<"operations">,
  authority: Authority,
  result: CallResult | null,
) {
  if (result === null) return;
  try {
    await ctx.runMutation(internal.authorityHealth.record, { operationId, authority, result });
  } catch {
    // The status page loses one call; the operation must not.
  }
}

/**
 * Runs one HTTP call to `authority` and counts it: a timeout or a failed connection, or a server
 * error, is the authority failing. The answer or the error reaches the caller unchanged.
 */
export async function countedCall<R extends { status: number }>(
  ctx: Pick<ActionCtx, "runMutation">,
  operationId: Id<"operations">,
  authority: Authority,
  call: () => Promise<R>,
): Promise<R> {
  let response: R;
  try {
    response = await call();
  } catch (error) {
    await recordAuthorityCall(ctx, operationId, authority, transportFailure(error));
    throw error;
  }
  await recordAuthorityCall(ctx, operationId, authority, httpResult(response.status));
  return response;
}
