import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { archiveStatus } from "./coldArchiveCore";
import { archiveState } from "./coldArchiveSchema";
import { idleClosureKind } from "./sandboxClosureSchema";

/**
 * The two notices every active member of an open organization sees above its pages: the custody
 * of ADR 0009, §3 (`archiveNotice.status`) and the idle closure (`sandboxClosure.status`). The
 * console reads both in `organizations.context`, which the layout already subscribes, so they
 * arrive with the first drawing of the organization instead of two subscriptions per page
 * (#621). The caller proved the active membership; these only read.
 */

export const custodyStanding = v.object({
  runId: v.id("coldArchiveRuns"),
  state: archiveState,
  reason: v.union(v.literal("free_inactive"), v.literal("paid_expired")),
  /** When the archive was proven and the hot copy started to go; only once `archived`. */
  archivedAt: v.union(v.number(), v.null()),
});

export const idleClosureStanding = v.object({
  noticeId: v.id("sandboxClosureNotices"),
  kind: idleClosureKind,
  closeAt: v.number(),
  /** Owners and admins keep the organization active; `keepActive` checks it again. */
  canAct: v.boolean(),
});

/**
 * The custody of an open organization: `null` outside it, from `frozen` to `restoring`. A run
 * still in its notice is `null` too: none is created any more (ADR 0014, §3).
 */
export async function custodyStandingOf(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
) {
  const run = await archiveStatus(ctx, organizationId);
  if (!run || run.state === "hot" || run.state === "notice" || run.reason === "closed") return null;
  return {
    runId: run._id,
    state: run.state,
    reason: run.reason,
    archivedAt: run.state === "archived" ? (run.verifiedAt ?? run.updatedAt) : null,
  };
}

/** The kind of an idle closure notice; one written before `kind` existed is `sandbox`. */
export const idleClosureKindOf = (notice: Doc<"sandboxClosureNotices">) =>
  notice.kind ?? ("sandbox" as const);

/** The pending idle closure notice of the organization, or `null` when none is pending. */
export async function idleClosureStandingOf(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
  role: Doc<"memberships">["role"],
) {
  const notice = await ctx.db
    .query("sandboxClosureNotices")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .order("desc")
    .first();
  if (notice?.state !== "notice") return null;
  return {
    noticeId: notice._id,
    kind: idleClosureKindOf(notice),
    closeAt: notice.closeAt,
    canAct: role === "owner" || role === "admin",
  };
}
