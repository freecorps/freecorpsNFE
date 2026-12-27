import { RateLimiter } from "@freecorps/convex-rate-limiter";
import { components, internal } from "../_generated/api";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { recordAudit } from "./operationalAudit";
import { retryRestAdmission } from "./restAdmission";
import { ipBucket } from "../../auth-transport";

const limiter = new RateLimiter(components.rateLimiter);

/** Check both buckets before consuming either, in the same transaction. */
export async function admitRestRequest(
  ctx: ActionCtx,
  organizationId: Id<"organizations">,
  actor: string,
  requestId: string,
) {
  const buckets = [
    { name: "rest-actor", key: actor, rate: 60 },
    { name: "rest-organization", key: organizationId, rate: 120 },
  ];
  // Keep checks and writes inside one component call to shorten the hot transaction.
  const result = await retryRestAdmission(() =>
    ctx.runMutation(components.rateLimiter.lib.rateLimitMany, {
      partitionShards: 8,
      // Both budgets try the same lane first, so two requests conflict only when they draw the
      // same lane (#559). The lane read first never changes a balance or a refusal.
      partitionLane: Math.floor(Math.random() * 8),
      limits: buckets.map(({ name, key, rate }) => ({
        name,
        key,
        config: { kind: "token bucket" as const, rate, capacity: rate, period: 60_000 },
      })),
    }),
  );
  if (!result.ok) {
    await ctx.runMutation(internal.usage.restRefusal, { organizationId, actor, requestId });
    return Math.max(1, Math.ceil(result.retryAfter / 1000));
  }
  return 0;
}

export async function recordRestRefusal(
  ctx: MutationCtx,
  {
    organizationId,
    actor,
    requestId,
  }: {
    organizationId: Id<"organizations">;
    actor: string;
    requestId: string;
  },
) {
  const diagnostic = await limiter.limit(ctx, "rest-refusal-diagnostic", {
    key: organizationId,
    config: { kind: "token bucket", rate: 1, capacity: 1, period: 60_000 },
  });
  if (diagnostic.ok)
    await recordAudit(ctx, {
      organizationId,
      actor,
      action: "http.rateLimited",
      target: organizationId,
      requestId,
      code: "RATE_LIMITED",
      status: 429,
    });
}

/** Unknown or expired tickets (download or upload) one client address may present per minute. */
export const TICKET_MISSES_PER_MINUTE = 30;
/** API keys that do not exist one client address may present per minute (#1047). */
export const KEY_MISSES_PER_MINUTE = 30;
const missesPerMinute = {
  "ticket-miss": TICKET_MISSES_PER_MINUTE,
  "key-miss": KEY_MISSES_PER_MINUTE,
};
/** The two budgets are apart: a wrong key never blocks the downloads of the same address. */
export type MissBudget = keyof typeof missesPerMinute;
const perMinute = (key: string, rate: number) => ({
  key,
  config: { kind: "fixed window" as const, rate, capacity: rate, period: 60_000, start: 0 },
});
const misses = (budget: MissBudget, ip: string) => perMinute(ipBucket(ip), missesPerMinute[budget]);
const waitSeconds = (result: { ok: boolean; retryAfter?: number }) =>
  result.ok ? 0 : Math.max(1, Math.ceil((result.retryAfter ?? 0) / 1000));
/** Seconds the address waits because it spent its misses, or 0; reads without spending. */
export async function missWait(ctx: ActionCtx, budget: MissBudget, ip: string) {
  return waitSeconds(await limiter.check(ctx, budget, misses(budget, ip)));
}
/** Counts one unknown ticket or key for the address. Valid ones never come here. */
export async function countMiss(ctx: ActionCtx, budget: MissBudget, ip: string) {
  await limiter.limit(ctx, budget, misses(budget, ip));
}

/**
 * Refused sends one ticket issuer (API key or member) may make per minute (#1393). Only refusals
 * count, so an honest batch spends nothing, and another ticket never opens another budget.
 */
export const UPLOAD_REFUSALS_PER_MINUTE = 30;
/** Seconds the issuer waits because of its refused sends, or 0; reads without spending. */
export async function uploadRefusalWait(ctx: MutationCtx, issuer: string) {
  return waitSeconds(
    await limiter.check(ctx, "upload-refused", perMinute(issuer, UPLOAD_REFUSALS_PER_MINUTE)),
  );
}
/** Counts one send whose body was read and refused. */
export async function countUploadRefusal(ctx: ActionCtx, issuer: string) {
  await limiter.limit(ctx, "upload-refused", perMinute(issuer, UPLOAD_REFUSALS_PER_MINUTE));
}
