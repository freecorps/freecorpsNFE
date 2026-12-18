import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  AUTHORITIES,
  BUCKET_MS,
  KEEP_MS,
  WINDOW_MS,
  bucketOf,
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
 * company, so concurrent calls of different companies do not update the same document. The first
 * write of a row also removes a few sums older than a day, of every authority: an authority no
 * longer called still loses its old rows. Two first writes at once may conflict on that cleanup;
 * Convex retries, and the count is best effort anyway.
 */
export const record = internalMutation({
  args: { operationId: v.id("operations"), authority: authorityValue, result: callResult },
  returns: v.null(),
  handler: async (ctx, { operationId, authority, result }) => {
    const operation = await ctx.db.get("operations", operationId);
    if (!operation || operation.environment !== "production") return null;
    const now = Date.now();
    const bucket = bucketOf(now);
    const source = await sourceOf(operation.companyId);
    const row = await ctx.db
      .query("authorityCalls")
      .withIndex("by_authority_and_bucket_and_source", (q) =>
        q.eq("authority", authority).eq("bucket", bucket).eq("source", source),
      )
      .unique();
    if (row) {
      const sum =
        result === "answered" ? { answered: row.answered + 1 } : { failed: row.failed + 1 };
      await ctx.db.patch("authorityCalls", row._id, sum);
      return null;
    }
    await ctx.db.insert("authorityCalls", {
      authority,
      bucket,
      source,
      answered: result === "answered" ? 1 : 0,
      failed: result === "failed" ? 1 : 0,
    });
    for (const kept of AUTHORITIES) {
      const old = await ctx.db
        .query("authorityCalls")
        .withIndex("by_authority_and_bucket_and_source", (q) =>
          q.eq("authority", kept).lt("bucket", now - KEEP_MS),
        )
        .take(CLEANUP_BATCH);
      for (const stale of old) await ctx.db.delete("authorityCalls", stale._id);
    }
    return null;
  },
});

/**
 * The state of each authority for the hour that ends with the five minutes starting at `bucket`,
 * never the sums: the volume of calls is the platform's, not the page's to publish. `bucket`
 * comes from the HTTP action, which reads the clock; a query does not, and the same argument for
 * five minutes lets Convex answer from its cache until a new call is written.
 */
export const current = internalQuery({
  args: { bucket: v.number() },
  returns: v.array(v.object({ authority: authorityValue, state: authorityState })),
  handler: async (ctx, { bucket }) => {
    const end = bucketOf(bucket) + BUCKET_MS;
    return await Promise.all(
      AUTHORITIES.map(async (authority) => {
        const rows = await ctx.db
          .query("authorityCalls")
          .withIndex("by_authority_and_bucket_and_source", (q) =>
            q
              .eq("authority", authority)
              .gte("bucket", end - WINDOW_MS)
              .lt("bucket", end),
          )
          // Newest first: past the bound, the oldest sums are the ones left out, never the
          // recent ones that decide a failure. Twelve sums per company with calls in the hour:
          // a bounded read for an anonymous route, and far above the companies of today.
          .order("desc")
          .take(2_000);
        return { authority, state: stateOf(rows) };
      }),
    );
  },
});
