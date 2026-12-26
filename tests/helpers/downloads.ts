import { vi } from "vite-plus/test";
import type { Id } from "../../platform/convex/_generated/dataModel";
import type { MutationCtx } from "../../platform/convex/_generated/server";
import { capacityTotal } from "../../platform/convex/lib/capacityCore";
import { PLATFORM_PLANS } from "../../platform/convex/lib/planCatalog";
import type { PlatformTest } from "./platform";

/** Every download the organization was ever charged, and what its quota holds now (#1410). */
export const downloadQuota = (t: PlatformTest, organizationId: Id<"organizations">) =>
  t.run(async (ctx) => {
    const total = await capacityTotal(ctx, organizationId, "downloadsBytes", Date.now());
    return {
      charges: (await ctx.db.query("capacityEvents").collect())
        .filter((row) => row.organizationId === organizationId && row.metric === "downloadsBytes")
        .map((row) => [row.quantity, row.state]),
      committed: total?.committed ?? 0,
      reserved: total?.reserved ?? 0,
    };
  });

/** A synthetic plan in force whose period allows exactly `downloadsBytes` of downloads. */
export const downloadPlan = (
  t: PlatformTest,
  organizationId: Id<"organizations">,
  downloadsBytes: number,
) =>
  t.run(async (ctx) => {
    await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 1,
      filesBytes: 1e12,
      databaseBytes: 1e12,
      freeMonthlyCents: 1e9,
      allocatedFilesBytes: 0,
      allocatedDatabaseBytes: 0,
      allocatedFreeMonthlyCents: 0,
      admissionsUntil: Date.now() + 86_400_000,
      evidence: "synthetic-download-quota",
      updatedAt: Date.now(),
    });
    await ctx.db.insert("usagePlans", {
      organizationId,
      catalogTier: "free",
      name: "Prova",
      startsAt: 0,
      endsAt: null,
      limits: PLATFORM_PLANS.free.limits,
      concurrency: 1,
      capacity: { ...PLATFORM_PLANS.free.capacity, downloadsBytes },
      version: 1,
      updatedAt: Date.now(),
    });
  });

/**
 * The stored file disappears right after `mutation` first authorizes it, before the route reads
 * it: a deletion or a replacement that wins the race. Returns how to undo the interception.
 */
export function losesFileOnceAuthorized(mutation: unknown) {
  const target = mutation as {
    _handler: (ctx: MutationCtx, args: unknown) => Promise<{ storageId?: Id<"_storage"> }>;
  };
  const real = target._handler;
  let lost = false;
  const spy = vi.spyOn(target, "_handler").mockImplementation(async (ctx, args) => {
    const found = await real(ctx, args);
    if (!lost && found.storageId) {
      lost = true;
      await ctx.storage.delete(found.storageId);
    }
    return found;
  });
  return () => spy.mockRestore();
}
