import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { audit } from "./organizationAccess";
import { invitationStatus } from "./organizationValues";

/**
 * The invitations of a deleted account (#1267). The account goes in one transaction; an address
 * with more invitations than one batch keeps an `accountErasures` row until a job rewrites the
 * rest, and that row alone already takes them out of use (`awaitingErasure`).
 */

const invitationStatuses = invitationStatus.members.map((member) => member.value);

/** Invitations rewritten per transaction. An open one also writes two audit rows. */
export const ERASURE_BATCH = 100;

/**
 * Revokes the open invitations of the address and removes it from all of them, at most `limit` and
 * only those created after `after` and up to `until`: an earlier one is of a previous account with
 * the same address, still being erased, and a later one of whoever registered it again.
 * Each rewritten row leaves the index range, so a repetition starts from what is left. A batch
 * under `limit` read every status to the end in this same transaction: nothing is left.
 */
export async function eraseInvitations(
  ctx: MutationCtx,
  {
    authUserId,
    email,
    after,
    until,
  }: Pick<Doc<"accountErasures">, "authUserId" | "email" | "after" | "until">,
  limit: number,
) {
  let revoked = 0,
    closed = 0;
  for (const status of invitationStatuses) {
    const left = limit - revoked - closed;
    if (left <= 0) break;
    const rows = await ctx.db
      .query("invitations")
      .withIndex("by_email_and_status", (q) =>
        q
          .eq("email", email)
          .eq("status", status)
          .gt("_creationTime", after)
          .lte("_creationTime", until),
      )
      .take(left);
    for (const invitation of rows) {
      // Closed invitations keep status, role and dates for the organization, without the address.
      if (status !== "pending" && status !== "sending") {
        await ctx.db.patch("invitations", invitation._id, { email: "" });
        closed++;
        continue;
      }
      await ctx.db.patch("invitations", invitation._id, {
        email: "",
        status: "revoked",
        updatedAt: Date.now(),
      });
      await audit(ctx, {
        organizationId: invitation.organizationId,
        actorUserId: authUserId,
        action: "invitation.revoked",
        target: invitation._id,
      });
      revoked++;
    }
  }
  return { revoked, closed };
}

/** Where the invitations of this account begin: after those of a deletion still in progress. */
export async function erasedUntil(ctx: QueryCtx, email: string) {
  const latest = await ctx.db
    .query("accountErasures")
    .withIndex("by_email_and_until", (q) => q.eq("email", email))
    .order("desc")
    .first();
  return latest?.until ?? 0;
}

/** The creation of the newest invitation still with the address, or null when none is left. */
export async function newestInvitation(ctx: QueryCtx, email: string) {
  let newest: number | null = null;
  for (const status of invitationStatuses) {
    const row = await ctx.db
      .query("invitations")
      .withIndex("by_email_and_status", (q) => q.eq("email", email).eq("status", status))
      .order("desc")
      .first();
    if (row) newest = Math.max(newest ?? 0, row._creationTime);
  }
  return newest;
}
