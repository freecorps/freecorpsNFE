import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { activeTerm, rescindedAt, termsEnd } from "./planTerms";
import { planFor } from "./usageCore";
import { planEnded, planInForce } from "./usageValues";

/** Whether a plan in force or a paid term covers `now`, which ends a delinquency. */
export async function recovered(ctx: QueryCtx, organizationId: Id<"organizations">, now: number) {
  const plan = await planFor(ctx, organizationId);
  return (plan && planInForce(plan, now)) || !!(await activeTerm(ctx, organizationId, now));
}

/**
 * The instants at which `recovered` holds, for the console, among the plans and paid terms not yet
 * ended at `since`: the term of the plan, and up to the end of the last annual term, which counts
 * from the payment, even before it starts.
 */
async function coverage(ctx: QueryCtx, organizationId: Id<"organizations">, since: number) {
  const plan = await planFor(ctx, organizationId);
  const term = await termsEnd(ctx, organizationId, since);
  return [
    ...(plan && !planEnded(plan, since) ? [{ startsAt: plan.startsAt, endsAt: plan.endsAt }] : []),
    ...(term === null ? [] : [{ startsAt: 0, endsAt: term }]),
  ];
}

/**
 * The open delinquency as the console tells it (#1041). Owners and admins, who read billing and
 * get the e-mails, see the dates; the other roles only learn that the plan is out of force, which
 * every refused operation already says (`PLAN_INACTIVE`), and whom to ask.
 *
 * A plan bought or assigned since leaves the row `open` until its next check, up to a week later,
 * and may start or end with no write. A query has no clock (#45), so `covered` brings when the
 * notice does not hold, and the console hides it then. Every role needs it; it is empty while
 * nothing was bought, and never carries the due or the close date.
 */
const covered = v.array(v.object({ startsAt: v.number(), endsAt: v.union(v.number(), v.null()) }));
export const delinquencyStanding = v.union(
  v.object({ canAct: v.literal(true), dueAt: v.number(), closeAt: v.number(), covered }),
  v.object({ canAct: v.literal(false), covered }),
);

/**
 * The standing of an organization not closed, or null without an open delinquency, or with one its
 * next check ends because the plan was rescinded (#1375). The caller proved the active membership
 * and read the closure.
 */
export async function delinquencyStandingOf(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  role: Doc<"memberships">["role"],
): Promise<Infer<typeof delinquencyStanding> | null> {
  const row = await ctx.db
    .query("delinquencies")
    .withIndex("by_organizationId_and_state", (q) =>
      q.eq("organizationId", organizationId).eq("state", "open"),
    )
    .order("desc")
    .first();
  if (!row || (await rescindedAt(ctx, organizationId, row.dueAt))) return null;
  const covered = await coverage(ctx, organizationId, row.dueAt);
  return role === "owner" || role === "admin"
    ? { canAct: true, dueAt: row.dueAt, closeAt: row.closeAt, covered }
    : { canAct: false, covered };
}
