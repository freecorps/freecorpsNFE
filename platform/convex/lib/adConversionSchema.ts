import { defineTable } from "convex/server";
import { v } from "convex/values";

export const adConversionState = v.union(
  v.literal("pending"),
  v.literal("sent"),
  v.literal("refused"),
);

export const adConversionTables = {
  // #425: the account created from a Google Ads click, one row per account. The `gclid` stays
  // only while the report to Google is pending; the row, without it, keeps the account from
  // counting twice until `expiresAt` (docs/plataforma/RETENTION.md). Internal only.
  adConversions: defineTable({
    userId: v.string(),
    gclid: v.optional(v.string()),
    // When the account was created: the conversion instant sent to Google, fixed at the first
    // record so a retry reports the very same event.
    signedUpAt: v.number(),
    state: adConversionState,
    attempts: v.number(),
    // Google's `requestId` of the accepted report, or the code of the refusal.
    requestId: v.optional(v.string()),
    reason: v.optional(v.string()),
    expiresAt: v.number(),
    // The next job: the report while pending, the purge at `expiresAt` once settled.
    jobId: v.id("_scheduled_functions"),
  })
    .index("by_userId", ["userId"])
    .index("by_expiresAt", ["expiresAt"]),
};
