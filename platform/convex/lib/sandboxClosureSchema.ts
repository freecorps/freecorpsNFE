import { defineTable } from "convex/server";
import { v } from "convex/values";
import { noticeMail } from "./coldArchiveSchema";

export const sandboxClosureState = v.union(
  v.literal("notice"),
  v.literal("kept_active"),
  v.literal("closed"),
  v.literal("cancelled"),
);
/** Why a notice ended without Freecorps closing the organization. */
export const sandboxClosureCancel = v.union(
  v.literal("activity"),
  v.literal("production"),
  // A `free_idle` notice whose organization turned out to hold only Sandbox: the `sandbox` one.
  v.literal("sandbox_only"),
  v.literal("paid_plan"),
  v.literal("organization_closed"),
);
/**
 * Which closure a notice announces. Absent: the Sandbox-only one (ADR 0009, decision 2 of
 * 29/10/2026). `free_idle`: the Free organization idle for 12 months (ADR 0014, §3).
 */
export const idleClosureKind = v.union(v.literal("sandbox"), v.literal("free_idle"));

export const sandboxClosureTables = {
  /**
   * The notice before Freecorps closes an idle open organization: the 30 days of one that only
   * ever had Sandbox and is idle for 90 days (ADR 0009, decision 2 of 29/10/2026), or the 60 days
   * of export of a Free one idle for 12 months (ADR 0014, §3, `kind: "free_idle"`). Kept apart
   * from `coldArchiveRuns`, which the early purge of the closure (`fiscalGuard:early`) reads as
   * Production. Ids, dates and counts only; it goes with the closure purge.
   */
  sandboxClosureNotices: defineTable({
    organizationId: v.id("organizations"),
    /** The operator's idempotency key of `sandboxClosure:notice`. */
    key: v.string(),
    /** Absent on the Sandbox-only notices, the only kind before ADR 0014. */
    kind: v.optional(v.literal("free_idle")),
    state: sandboxClosureState,
    /** Fences `close`: every end of the notice bumps it. */
    version: v.number(),
    noticeAt: v.number(),
    /** First instant Freecorps may close the organization: the notice plus 30 or 60 days. */
    closeAt: v.number(),
    updatedAt: v.number(),
    noticeMail,
    keptActiveAt: v.optional(v.number()),
    cancelled: v.optional(v.object({ reason: sandboxClosureCancel, at: v.number() })),
    closureId: v.optional(v.id("organizationClosures")),
  })
    .index("by_organizationId", ["organizationId"])
    .index("by_key", ["key"])
    .index("by_state_and_closeAt", ["state", "closeAt"])
    // The operator's view of notice e-mails without an outcome (`sandboxClosure:mailStatus`).
    .index("by_noticeMail_state_and_noticeAt", ["noticeMail.state", "noticeAt"]),
};
