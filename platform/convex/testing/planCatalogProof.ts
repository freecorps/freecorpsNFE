import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { deny } from "../lib/organizationAccess";
import { planSettings } from "../lib/planCore";
import { planTables } from "../lib/planSchema";
import { requireLocalProof } from "./operationProof";

/**
 * Puts the plan catalog back the way the browser journey of plans (`apps/console/e2e/plans.mjs`)
 * found it (#273). `plans:configure` never turns the catalog off, and with it on every new
 * organization needs a plan; the journeys that run later in the same worktree create
 * organizations without one. Local synthetic proof only: hosted deployments refuse it.
 *
 * `prior` is the settings row read before the journey turned the catalog on (null when there was
 * none); `configuredVersion` is the version that `plans:configure` wrote. A catalog that was
 * already on is not the journey's to undo. A retry after the restore is a no-op, and a catalog
 * changed by anyone else since the journey's write is left alone (`OPERATION_CONFLICT`). The
 * journey's organization keeps its free plan and allocation, which an off catalog ignores.
 */
export const restore = internalMutation({
  args: {
    prior: v.union(v.null(), planTables.platformPlanSettings.validator),
    configuredVersion: v.number(),
  },
  returns: v.union(v.literal("restored"), v.literal("unchanged")),
  handler: async (ctx, { prior, configuredVersion }) => {
    requireLocalProof();
    if (prior?.enabled) deny("OPERATION_CONFLICT");
    if (configuredVersion !== (prior?.version ?? 0) + 1) deny("INVALID_REQUEST");
    const current = await planSettings(ctx);
    if ((current?.version ?? 0) === (prior?.version ?? 0) && !current?.enabled) return "unchanged";
    if (!current || current.version !== configuredVersion) deny("OPERATION_CONFLICT");
    if (prior) await ctx.db.replace("platformPlanSettings", current._id, prior);
    else await ctx.db.delete("platformPlanSettings", current._id);
    return "restored";
  },
});
