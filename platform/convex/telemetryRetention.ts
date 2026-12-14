import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { armRetention, retentionJob } from "./lib/operationalRetention";
import { CHAIN_LIMITS, logChainError } from "./lib/chainGuard";
import { apiUsageExpiresAt, compactApiUsage } from "./lib/apiUsageRetention";
import { internal } from "./_generated/api";

/** Run once after rollout, including organizations without any future requests. Safe to repeat. */
export const backfillApiUsage = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({ scanned: v.number(), isDone: v.boolean() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("apiUsageEvents")
      .paginate({ cursor: args.cursor, numItems: 100 });
    for (const row of page.page)
      await armRetention(ctx, row.organizationId, Math.max(Date.now(), apiUsageExpiresAt(row.day)));
    if (!page.isDone)
      await ctx.scheduler.runAfter(1000, internal.telemetryRetention.backfillApiUsage, {
        cursor: page.continueCursor,
      });
    return { scanned: page.page.length, isDone: page.isDone };
  },
});

/**
 * One run of an organization's telemetry retention chain. The compaction runs as a subtransaction
 * (#679): an exception rolls back only its deletes and the chain is armed again an hour later, so
 * it never stops on a failing run with its `nextAt` blocking every later `armRetention`.
 */
export const sweep = internalMutation({
  args: { organizationId: v.id("organizations"), generation: v.number() },
  returns: v.number(),
  handler: async (ctx, a) => {
    const job = await retentionJob(ctx, a.organizationId);
    if (!job || job.generation !== a.generation || job.nextAt > Date.now()) return 0;
    let result: { removed: number; nextAt: number | null };
    try {
      result = await ctx.runMutation(
        internal.telemetryRetention.compact,
        { organizationId: a.organizationId },
        { transactionLimits: CHAIN_LIMITS },
      );
    } catch (thrown) {
      logChainError("telemetry_retention", job._id, thrown);
      result = { removed: 0, nextAt: Date.now() + RETENTION_RETRY };
    }
    await ctx.db.delete("operationalRetention", job._id);
    if (result.nextAt !== null)
      await armRetention(ctx, a.organizationId, Math.max(Date.now() + 1000, result.nextAt));
    return result.removed;
  },
});
/** Wait before a retention run that failed is tried again. */
const RETENTION_RETRY = 60 * 60_000;
/**
 * One compaction of `sweep`, called only by it: what it removed and the next expiry still
 * retained, or null when nothing is.
 */
export const compact = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ removed: v.number(), nextAt: v.union(v.number(), v.null()) }),
  handler: async (ctx, a) => {
    const compacted = await compactApiUsage(ctx, a.organizationId);
    let removed = compacted.removed,
      nextAt = compacted.nextAt;
    for (const table of [
      "operationalAudit",
      "restReadTotals",
      "operationalNotifications",
      "operationalFailures",
    ] as const) {
      const rows = await ctx.db
        .query(table)
        .withIndex("by_organizationId_and_expiresAt", (q) =>
          q.eq("organizationId", a.organizationId).lte("expiresAt", Date.now()),
        )
        .take(50);
      for (const row of rows) {
        await ctx.db.delete(table, row._id);
        removed++;
      }
      const first = await ctx.db
        .query(table)
        .withIndex("by_organizationId_and_expiresAt", (q) =>
          q.eq("organizationId", a.organizationId),
        )
        .first();
      if (first) nextAt = Math.min(nextAt, first.expiresAt);
    }
    return { removed, nextAt: Number.isFinite(nextAt) ? nextAt : null };
  },
});
