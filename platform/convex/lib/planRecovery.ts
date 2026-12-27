import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { closureOf } from "./organizationClosure";
import { activeTerm } from "./planTerms";
import { planFor } from "./usageCore";
import { planInForce } from "./usageValues";

/** Whether a plan in force or a paid term covers `now`, which ends a delinquency. */
export async function recovered(ctx: QueryCtx, organizationId: Id<"organizations">, now: number) {
  const plan = await planFor(ctx, organizationId);
  return (plan && planInForce(plan, now)) || !!(await activeTerm(ctx, organizationId, now));
}

/** Ends an open delinquency with how it ended; its scheduled check and e-mails then do nothing. */
export async function endDelinquency(
  ctx: MutationCtx,
  row: Doc<"delinquencies">,
  how: { state: "recovered" | "rescinded" | "closed"; closureId?: Id<"organizationClosures"> },
) {
  const now = Date.now();
  await ctx.db.patch("delinquencies", row._id, {
    state: how.state,
    endedAt: now,
    generation: row.generation + 1,
    updatedAt: now,
    ...(how.closureId ? { closureId: how.closureId } : {}),
  });
  console.info(
    JSON.stringify({
      type: `organization.delinquency-${how.state}`,
      organizationId: row.organizationId,
      delinquencyId: row._id,
      dueAt: row.dueAt,
      endedAt: now,
    }),
  );
}

/**
 * A paid plan that starts, or a paid annual term scheduled, ends the open delinquency in the same
 * transaction (#1375): giving it up later does not bring the old debt back, whenever the next check
 * would run. Called by what grants a plan (`activateCatalogPlan`) or records a paid term
 * (`startTerm`), never by a Checkout still open. A closed organization keeps its end.
 */
export async function settleDelinquency(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const open = await ctx.db
    .query("delinquencies")
    .withIndex("by_organizationId_and_state", (q) =>
      q.eq("organizationId", organizationId).eq("state", "open"),
    )
    .take(10);
  if (
    !open.length ||
    (await closureOf(ctx, organizationId)) ||
    !(await recovered(ctx, organizationId, Date.now()))
  )
    return;
  for (const row of open) await endDelinquency(ctx, row, { state: "recovered" });
}
