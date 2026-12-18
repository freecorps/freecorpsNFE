import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  AUTHORITIES,
  BUCKET_MS,
  KEEP_MS,
  authorityState,
  authorityValue,
  callResult,
  stateOf,
} from "./lib/authorityHealth";

// Old sums removed per new row: a few at a time keeps the write small.
const CLEANUP_BATCH = 10;

/** The company, as a key that names it nowhere else. */
async function sourceOf(companyId: Id<"companies">) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(companyId));
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * One call of an operation to an authority (#900). The operation decides: only the `production`
 * environment counts, whatever the caller asked. One row per authority, five minutes and
 * company, so concurrent calls of different companies never write the same document. The first
 * write of a row also removes a few sums older than a day.
 */
export const record = internalMutation({
  args: { operationId: v.id("operations"), authority: authorityValue, result: callResult },
  returns: v.null(),
  handler: async (ctx, { operationId, authority, result }) => {
    const operation = await ctx.db.get(operationId);
    if (!operation || operation.environment !== "production") return null;
    const now = Date.now();
    const bucket = now - (now % BUCKET_MS);
    const source = await sourceOf(operation.companyId);
    const row = await ctx.db
      .query("authorityCalls")
      .withIndex("by_authority_and_bucket_and_source", (q) =>
        q.eq("authority", authority).eq("bucket", bucket).eq("source", source),
      )
      .unique();
    if (row) {
      await ctx.db.patch(row._id, { [result]: row[result] + 1 });
      return null;
    }
    await ctx.db.insert("authorityCalls", {
      authority,
      bucket,
      source,
      answered: result === "answered" ? 1 : 0,
      failed: result === "failed" ? 1 : 0,
    });
    const old = await ctx.db
      .query("authorityCalls")
      .withIndex("by_authority_and_bucket_and_source", (q) =>
        q.eq("authority", authority).lt("bucket", now - KEEP_MS),
      )
      .take(CLEANUP_BATCH);
    for (const stale of old) await ctx.db.delete(stale._id);
    return null;
  },
});

/**
 * The state of each authority since `since`, never the sums: the volume of calls is the
 * platform's, not the page's to publish. `since` comes from the HTTP action, which reads the
 * clock; a query does not.
 */
export const current = internalQuery({
  args: { since: v.number() },
  returns: v.array(v.object({ authority: authorityValue, state: authorityState })),
  handler: async (ctx, { since }) => {
    return await Promise.all(
      AUTHORITIES.map(async (authority) => {
        const rows = await ctx.db
          .query("authorityCalls")
          .withIndex("by_authority_and_bucket_and_source", (q) =>
            q.eq("authority", authority).gte("bucket", since - (since % BUCKET_MS)),
          )
          // Twelve sums per company with calls in the hour: enough for well over a hundred
          // companies, and a bounded read for an anonymous route.
          .take(2_000);
        return { authority, state: stateOf(rows) };
      }),
    );
  },
});
