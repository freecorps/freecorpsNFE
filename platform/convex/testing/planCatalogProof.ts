import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { deny } from "../lib/organizationAccess";
import { planAllocation, planSettings } from "../lib/planCore";
import { planTables } from "../lib/planSchema";
import { requireLocalProof } from "./operationProof";

const counters = [
  ["allocatedFilesBytes", "filesBytes"],
  ["allocatedDatabaseBytes", "databaseBytes"],
  ["allocatedCustodyCents", "custodyCents"],
  ["allocatedFreeMonthlyCents", "freeMonthlyCents"],
] as const;

/**
 * Puts the plan catalog back the way the browser journey of plans (`apps/console/e2e/plans.mjs`)
 * found it (#273). `plans:configure` never turns the catalog off, and with it on every new
 * organization needs a plan; the journeys that run later in the same worktree create
 * organizations without one. Local synthetic proof only: hosted deployments refuse it.
 *
 * `prior` is the settings row read before the journey turned the catalog on (null when there was
 * none); the journey's write is the next version, with the `evidence` it passed to
 * `plans:configure`, so a row written by anyone else is never taken for the journey's. A catalog
 * that was already on is not the journey's to undo, and a retry after the restore is a no-op.
 * Putting `prior` back rolls `version` back with it on purpose: the browser journeys share one
 * local backend one at a time (`browser.lock`), so nothing else holds the journey's version.
 *
 * The journey's organization (`organizationId`) gets its plan allocation on that catalog. The
 * restore removes that allocation with the counters it added, so the counters keep matching the
 * remaining allocations; any other change to the counters since `prior` (another allocation, a
 * purge, a resumed archive) is a conflict. The organization keeps its plan row: with the catalog
 * off, capacity ignores it, but its quotas and term still apply (`requireActivePlan`).
 */
export const restore = internalMutation({
  args: {
    prior: v.union(v.null(), planTables.platformPlanSettings.validator),
    evidence: v.string(),
    organizationId: v.id("organizations"),
  },
  returns: v.union(v.literal("restored"), v.literal("unchanged")),
  handler: async (ctx, { prior, evidence, organizationId }) => {
    requireLocalProof();
    if (prior?.enabled) deny("OPERATION_CONFLICT");
    const current = await planSettings(ctx);
    if ((current?.version ?? 0) === (prior?.version ?? 0) && !current?.enabled) return "unchanged";
    if (!current || current.version !== (prior?.version ?? 0) + 1 || current.evidence !== evidence)
      deny("OPERATION_CONFLICT");
    const allocation = await planAllocation(ctx, organizationId);
    if (
      counters.some(
        ([total, field]) => current[total] - (allocation?.[field] ?? 0) !== (prior?.[total] ?? 0),
      )
    )
      deny("OPERATION_CONFLICT");
    if (allocation) await ctx.db.delete("platformPlanAllocations", allocation._id);
    if (prior) await ctx.db.replace("platformPlanSettings", current._id, prior);
    else await ctx.db.delete("platformPlanSettings", current._id);
    return "restored";
  },
});
