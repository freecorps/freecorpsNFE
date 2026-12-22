import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { closureOf } from "./organizationClosure";
import { activeTerm } from "./planTerms";
import { planFor } from "./usageCore";
import { planEnded } from "./usageValues";

/**
 * How the delinquency ended, or null while it holds: the organization closed or gone, or a plan
 * in force or a paid term that covers now.
 */
export async function delinquencyEnd(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  now: number,
) {
  const closure = await closureOf(ctx, organizationId);
  if (closure) return { state: "closed" as const, closureId: closure._id };
  if (!(await ctx.db.get("organizations", organizationId))) return { state: "closed" as const };
  const plan = await planFor(ctx, organizationId);
  if (
    (plan && plan.startsAt <= now && !planEnded(plan, now)) ||
    (await activeTerm(ctx, organizationId, now))
  )
    return { state: "recovered" as const };
  return null;
}

/**
 * The open delinquency as the console tells it (#1041). Owners and admins, who read billing and
 * get the e-mails, see the dates; the other roles only learn that the plan is out of force, which
 * every refused operation already says (`PLAN_INACTIVE`), and whom to ask.
 */
export const delinquencyStanding = v.union(
  v.object({ canAct: v.literal(true), dueAt: v.number(), closeAt: v.number() }),
  v.object({ canAct: v.literal(false) }),
);

/**
 * The standing of the organization, or null without an open delinquency. The caller proved the
 * active membership. A payment leaves the row `open` until its next check, up to a week later, so
 * the rule of the closure is asked here too. A query has no clock (#45): the instant is the last
 * write of the row or of the plan, and the end of a plan writes the plan (`plans:refreshExpiry`).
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
  if (!row) return null;
  const plan = await planFor(ctx, organizationId);
  const known = Math.max(row.updatedAt, plan?.updatedAt ?? 0);
  if (await delinquencyEnd(ctx, organizationId, known)) return null;
  return role === "owner" || role === "admin"
    ? { canAct: true, dueAt: row.dueAt, closeAt: row.closeAt }
    : { canAct: false };
}
