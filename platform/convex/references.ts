import { ConvexError, v } from "convex/values";
import { internalQuery, query } from "./_generated/server";
import { consoleReferenceResult, dataset, referenceResult } from "./lib/referenceSchema";
import { readReferences } from "./lib/referenceRead";
import { requireCompany } from "./lib/companyAccess";
import { authenticateKey, keyAccess } from "./lib/operationAccess";
import { deny } from "./lib/organizationAccess";

const readArgs = {
  dataset,
  date: v.string(),
  version: v.optional(v.string()),
  q: v.optional(v.string()),
  code: v.optional(v.string()),
  cst: v.optional(v.string()),
  cursor: v.optional(v.string()),
  limit: v.optional(v.number()),
};
export const search = query({
  args: {
    ...readArgs,
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    contextKey: v.string(),
  },
  returns: consoleReferenceResult,
  handler: async (ctx, args) => {
    await requireCompany(ctx, args.organizationId, args.companyId);
    try {
      return await readReferences(ctx, args);
    } catch (error) {
      // A table not yet published is a state the screen shows, not a failure of the query: as an
      // error it reached the browser console as unhandled (#647). The REST keeps its error code.
      if (error instanceof ConvexError && error.data?.code === "REFERENCE_UNAVAILABLE")
        return { unavailable: true as const, dataset: args.dataset, date: args.date };
      throw error;
    }
  },
});
export const rest = internalQuery({
  args: {
    ...readArgs,
    keyHash: v.string(),
    companyId: v.string(),
    environment: v.union(v.literal("sandbox"), v.literal("production")),
  },
  returns: referenceResult,
  handler: async (ctx, args) => {
    const key = await authenticateKey(ctx, args.keyHash);
    // Before the company: `keyAccess` answers NOT_FOUND where the header's environment is not served.
    if (key.environment !== args.environment) return deny("ENVIRONMENT_DENIED");
    // `normalizeId` also decodes legacy ids; this route takes only the current format.
    const companyId = /^[a-z0-9]{16,64}$/.test(args.companyId)
      ? ctx.db.normalizeId("companies", args.companyId)
      : null;
    if (!companyId) return deny("NOT_FOUND");
    await keyAccess(ctx, args.keyHash, {
      organizationId: key.organizationId,
      projectId: key.projectId,
      companyId,
      environment: key.environment,
      task: { scope: "references:read" },
    });
    return await readReferences(ctx, args);
  },
});
