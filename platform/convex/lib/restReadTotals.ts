import type { MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { DAY, safeToken } from "./operationalAudit";
import { armRetention } from "./operationalRetention";

/**
 * Documents a key, route and minute spread over (#641). A key's limiter is a bucket of 60 with
 * continuous refill (`restLimits.ts`), so about 120 increments at most meet on one key, route and
 * calendar minute. Measured with
 * 50 simultaneous reads of one key (docs/v1.0/evidence/641): one document lost reads to exhausted
 * conflict retries (9 in 250), four lost 1 in 750, eight none in 1,000.
 */
export const READ_TOTAL_LANES = 8;
const MINUTE = 60_000;

/**
 * Adds one successful REST read to its key, route and minute (#641). The read-modify-write runs in
 * the caller's transaction: a conflict makes Convex run it again from the start, so a retried
 * transaction never counts the same call twice, and two first reads of a lane cannot both insert
 * it. The scope comes from the key, never from the caller.
 */
export async function addRestRead(
  ctx: MutationCtx,
  key: Pick<Doc<"apiKeys">, "_id" | "organizationId" | "projectId" | "environment">,
  input: { route: string; durationMs: number },
) {
  const now = Date.now();
  const minute = now - (now % MINUTE);
  const route = safeToken(input.route) ?? "redacted";
  const lane = Math.floor(Math.random() * READ_TOTAL_LANES);
  const durationMs = Math.max(0, Math.round(input.durationMs));
  const total = await ctx.db
    .query("restReadTotals")
    .withIndex("by_keyId_and_route_and_minute_and_lane", (q) =>
      q.eq("keyId", key._id).eq("route", route).eq("minute", minute).eq("lane", lane),
    )
    .unique();
  if (total) {
    await ctx.db.patch("restReadTotals", total._id, {
      count: total.count + 1,
      durationMs: total.durationMs + durationMs,
      maxDurationMs: Math.max(total.maxDurationMs, durationMs),
    });
    return;
  }
  const expiresAt = minute + 30 * DAY;
  await ctx.db.insert("restReadTotals", {
    organizationId: key.organizationId,
    projectId: key.projectId,
    environment: key.environment,
    keyId: key._id,
    route,
    minute,
    lane,
    count: 1,
    durationMs,
    maxDurationMs: durationMs,
    expiresAt,
  });
  await armRetention(ctx, key.organizationId, expiresAt);
}
