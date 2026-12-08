import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { internal } from "../_generated/api";
import { requireLocalProof } from "./operationProof";
import { scopeFields } from "../lib/operationValues";
import { updateListings } from "../lib/documentCore";
import { acquireUsageLease, recordUsage, releaseUsageLease } from "../lib/usageCore";
import { environment } from "../lib/projectValues";

export const lease = internalMutation({
  args: { organizationId: v.id("organizations"), key: v.string(), release: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    requireLocalProof();
    if (args.release) {
      await releaseUsageLease(ctx, args.organizationId, args.key);
      return true;
    }
    return acquireUsageLease(ctx, args.organizationId, args.key, Date.now() + 60000);
  },
});

/**
 * Records synthetic committed units in one environment (#429), for the browser journey to show
 * a balance of production beside the sandbox's. Local proof only; never a domain effect.
 */
export const record = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    environment,
    metric: v.union(v.literal("captures"), v.literal("bytes")),
    key: v.string(),
    quantity: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireLocalProof();
    await recordUsage(
      ctx,
      args.organizationId,
      args.environment,
      args.metric,
      `usage-proof:${args.key}`,
      args.quantity,
    );
    return null;
  },
});

/** Actor of the synthetic issuance row below; never a member's nor Freecorps's. */
const PROOF_ACTOR = "native-proof";

/**
 * Offers Produção in the console's selector to one synthetic organization (`deployment.environments`),
 * for the browser journey to switch the usage page through the sidebar (#271): the organization's
 * demonstration company gets an issuance row "released before and withdrawn", without an
 * `issuanceGateEvents` row (`eventId` absent, actor `native-proof`). The product never stores
 * this state: `issuanceFiscal.enable` refuses a demonstration company
 * (`ISSUANCE_DEMONSTRATION_DENIED`). On the local profile the issuance switch is always off
 * (`issuanceFiscal` exists only on the installation), so the company reads as `cut` and nothing
 * can issue, cancel or reconcile; the deployment's switches stay as they are. Only this helper's
 * own eventless row counts as already offered; any other row of the company is refused. Local
 * proof only.
 */
export const offerProduction = internalMutation({
  args: { organizationId: v.id("organizations"), companyId: v.id("companies") },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireLocalProof();
    const company = await ctx.db.get("companies", args.companyId);
    if (company?.organizationId !== args.organizationId)
      throw new Error("Synthetic company outside the organization");
    if (company.kind !== "demonstration") throw new Error("Demonstration company only");
    const gate = await ctx.db
      .query("issuanceGates")
      .withIndex("by_companyId", (q) => q.eq("companyId", args.companyId))
      .unique();
    if (gate) {
      const offered =
        gate.eventId === undefined &&
        gate.actor === PROOF_ACTOR &&
        !gate.production &&
        gate.releasedBefore === true &&
        !gate.blocked;
      if (!offered) throw new Error("Company has a release of its own");
      return null;
    }
    await ctx.db.insert("issuanceGates", {
      organizationId: args.organizationId,
      companyId: args.companyId,
      production: false,
      releasedBefore: true,
      blocked: false,
      actor: PROOF_ACTOR,
      reason: "Jornada sintética de uso por ambiente",
      version: 1,
      updatedAt: Date.now(),
    });
    return null;
  },
});

/** Synthetic metadata only. Never a fiscal import or a measurement of XML processing throughput. */
export const seed = internalMutation({
  args: {
    ...scopeFields,
    sourceId: v.id("fiscalDocuments"),
    offset: v.number(),
    count: v.number(),
  },
  returns: v.object({ count: v.number(), logicalBytes: v.number() }),
  handler: async (ctx, args) => {
    requireLocalProof();
    if (
      !Number.isSafeInteger(args.count) ||
      args.count < 1 ||
      args.count > 200 ||
      !Number.isSafeInteger(args.offset) ||
      args.offset < 0
    )
      throw new Error("Invalid synthetic batch");
    const source = await ctx.db.get("fiscalDocuments", args.sourceId);
    if (!source?.publishedVersionId)
      throw new Error("Source must be a published synthetic document");
    const version = (await ctx.db.get("documentVersions", source.publishedVersionId))!;
    const artifact = (await ctx.db.get("documentArtifacts", version.artifactId))!;
    const {
      _id: artifactId,
      _creationTime: artifactTime,
      fileId,
      captureStreamId,
      processingOperationId,
      documentId,
      ...artifactFields
    } = artifact;
    void artifactId;
    void artifactTime;
    void fileId;
    void captureStreamId;
    void processingOperationId;
    void documentId;
    const copyArtifact = await ctx.db.insert("documentArtifacts", {
      ...artifactFields,
      organizationId: args.organizationId,
      companyId: args.companyId,
      projectId: args.projectId,
    });
    const key = await ctx.db
      .query("apiKeys")
      .withIndex("by_projectId", (q) => q.eq("projectId", args.projectId))
      .first();
    const grant = await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", args.projectId).eq("companyId", args.companyId),
      )
      .unique();
    if (!key || !grant) throw new Error("Synthetic scope absent");
    if (!key.scopes.includes("documents:read"))
      await ctx.db.patch("apiKeys", key._id, {
        scopes: [...key.scopes, "documents:read"],
        expiresAt: Date.now() + 86400000,
      });
    if (!grant.scopes.includes("documents:read"))
      await ctx.db.patch("projectCompanies", grant._id, {
        scopes: [...grant.scopes, "documents:read"],
      });
    const { _id: versionId, _creationTime: versionTime, ...versionFields } = version;
    void versionId;
    void versionTime;
    let logicalBytes = 0;
    for (let i = 0; i < args.count; i++) {
      const data = {
        organizationId: args.organizationId,
        companyId: args.companyId,
        environment: args.environment,
        model: "55" as const,
        fiscalKey: source.fiscalKey.slice(0, 22) + String(args.offset + i).padStart(22, "0"),
        completeness: source.completeness,
        createdAt: Date.now() + args.offset + i,
        projectionState: "ready" as const,
        projectionGeneration: source.projectionGeneration ?? 1,
        publicVersion: source.publicVersion ?? 1,
        ...(source.fiscalSituation ? { fiscalSituation: source.fiscalSituation } : {}),
      };
      const id = await ctx.db.insert("fiscalDocuments", data);
      const version = { ...versionFields, artifactId: copyArtifact, documentId: id };
      const publishedVersionId = await ctx.db.insert("documentVersions", version);
      await ctx.db.patch("fiscalDocuments", id, { publishedVersionId });
      await updateListings(ctx, (await ctx.db.get("fiscalDocuments", id))!);
      logicalBytes += new TextEncoder().encode(
        JSON.stringify(data) + JSON.stringify(version),
      ).byteLength;
    }
    return { count: args.count, logicalBytes };
  },
});
export const boundedRead = internalQuery({
  args: { keyHash: v.string(), company: v.string(), cursor: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    requireLocalProof();
    return ctx.runQuery(
      internal.documentRest.dispatch,
      {
        keyHash: args.keyHash,
        company: args.company,
        environment: "sandbox",
        path: "/v1/documents",
        search: new URLSearchParams({
          companyId: args.company,
          limit: "50",
          ...(args.cursor ? { cursor: args.cursor } : {}),
        }).toString(),
      },
      { transactionLimits: { documentsRead: 1000, bytesRead: 4 * 1024 * 1024 } },
    );
  },
});
