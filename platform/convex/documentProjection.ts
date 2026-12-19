import { insertFiscal, patchFiscal } from "./lib/capacityCore";
import { v, type Infer } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internalMutation, internalQuery, mutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ProcessedNfe } from "@freecorps/fiscal-nfe";
import type { DocumentModel } from "@freecorps/contracts";
import schema from "./schema";
import { documentModel, fiscalView, projectionState } from "./lib/documentValues";
import { documentAccess, updateListings, type DocumentScope } from "./lib/documentCore";
import { companyScopeFields } from "./lib/operationValues";
import { runAlive } from "./lib/chainGuard";
import { documentEvent } from "./lib/webhookOutbox";

export async function recordEvidence(
  ctx: MutationCtx,
  version: Doc<"documentVersions">,
  snapshot: string,
  fingerprint: string,
) {
  if (!version.documentId) return;
  const evidence = JSON.parse(snapshot) as ProcessedNfe;
  const originalSha256 = evidence.metadata!.originalSha256;
  const existing = await ctx.db
    .query("documentFiscalEvidence")
    .withIndex("by_variant", (q) =>
      q
        .eq("documentId", version.documentId!)
        .eq("ruleVersion", "nfe-status/1")
        .eq("originalSha256", originalSha256)
        .eq("fingerprint", fingerprint),
    )
    .unique();
  if (!existing) {
    await insertFiscal(ctx, "documentFiscalEvidence", {
      documentId: version.documentId,
      ruleVersion: "nfe-status/1",
      originalSha256,
      fingerprint,
      snapshot,
      versionId: version._id,
    });
    if (version.kind === "event" || version.kind === "transport-event") {
      const doc = (await ctx.db.get("fiscalDocuments", version.documentId))!;
      await documentEvent(
        ctx,
        doc,
        "document.event_received",
        `evidence:${originalSha256}:${fingerprint}`,
        version.operationId,
      );
    }
  }
}
export const record = internalMutation({
  args: { versionId: v.id("documentVersions"), snapshot: v.string(), fingerprint: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const version = await ctx.db.get("documentVersions", args.versionId);
    const op = version ? await ctx.db.get("operations", version.operationId) : null;
    if (version?.state === "complete" && op?.state === "succeeded")
      await recordEvidence(ctx, version, args.snapshot, args.fingerprint);
    return null;
  },
});
export const evidencePage = internalQuery({
  args: {
    documentId: v.id("fiscalDocuments"),
    generation: v.number(),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.union(
    v.null(),
    v.object({
      rows: v.array(schema.doc("documentFiscalEvidence")),
      model: documentModel,
      verifyOriginals: v.boolean(),
      versions: v.array(schema.doc("documentVersions")),
      artifacts: v.array(schema.doc("documentArtifacts")),
      cursor: v.string(),
      done: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const doc = await ctx.db.get("fiscalDocuments", args.documentId);
    if (!doc || doc.projectionGeneration !== args.generation) return null;
    const batch = await ctx.db
      .query("documentFiscalEvidence")
      .withIndex("by_documentId_ruleVersion", (q) =>
        q.eq("documentId", doc._id).eq("ruleVersion", "nfe-status/1"),
      )
      .paginate(args.paginationOpts);
    const versions = (
      await Promise.all(batch.page.map((row) => ctx.db.get("documentVersions", row.versionId)))
    ).filter((v) => v !== null);
    const artifacts = (
      await Promise.all(
        versions.map((version) => ctx.db.get("documentArtifacts", version.artifactId)),
      )
    ).filter((a) => a !== null);
    return {
      rows: batch.page,
      model: doc.model,
      verifyOriginals: doc.projectionVerifyOriginals ?? false,
      versions,
      artifacts,
      cursor: batch.continueCursor,
      done: batch.isDone,
    };
  },
});

/**
 * Whether the model's fiscal situation is rebuilt from preserved evidence. An NFS-e has no
 * situation consulted, so its projection is ready as soon as a version is published.
 */
const projectsSituation: Record<DocumentModel, boolean> = {
  "55": true,
  "65": true,
  "57": true,
  "67": true,
  nfse: false,
};
/** Between two looks of `recover` at a step: how long a dead one waits to be taken up again. */
const STEP_CHECK = 5 * 60_000;

/**
 * Opens a generation and schedules the one job that owns it, with the check that takes it up again
 * if it dies (#942). Convex runs a scheduled mutation but never repeats an action, and there are no
 * crons, so the check goes in the same transaction. One job per generation: a later step moves the
 * generation, and the checks of the earlier ones find nothing to do. `enforce` false: the recovery
 * of work already admitted does not stop at a storage quota reached meanwhile.
 */
async function startStep(
  ctx: MutationCtx,
  doc: Doc<"fiscalDocuments">,
  fields: Partial<Doc<"fiscalDocuments">>,
  cursor: string | null = null,
  enforce = true,
) {
  const target = { documentId: doc._id, generation: (doc.projectionGeneration ?? 0) + 1 };
  const patch = {
    ...fields,
    projectionGeneration: target.generation,
    projectionState: "pending" as const,
  };
  await patchFiscal(ctx, "fiscalDocuments", doc._id, patch, enforce);
  const { historyIndexing, evidenceBackfill } = { ...doc, ...fields };
  const jobId = historyIndexing
    ? await ctx.scheduler.runAfter(0, internal.documentProjection.backfillVersions, {
        ...target,
        cursor,
      })
    : evidenceBackfill
      ? await ctx.scheduler.runAfter(0, internal.documentProjectionWorker.backfill, {
          ...target,
          cursor,
        })
      : await ctx.scheduler.runAfter(0, internal.documentProjectionWorker.rebuild, target);
  await ctx.scheduler.runAfter(STEP_CHECK, internal.documentProjection.recover, {
    ...target,
    jobId,
  });
}
export async function requestProjection(
  ctx: MutationCtx,
  documentId: Id<"fiscalDocuments">,
  originals = false,
  retried = false,
) {
  const doc = await ctx.db.get("fiscalDocuments", documentId);
  if (!doc?.publishedVersionId) return;
  if (!projectsSituation[doc.model]) {
    await patchFiscal(ctx, "fiscalDocuments", doc._id, { projectionState: "ready" });
    await updateListings(ctx, { ...doc, projectionState: "ready" });
    return;
  }
  const fields = {
    projectionVerifyOriginals: originals || doc.projectionVerifyOriginals === true,
    projectionRetried: retried || undefined,
  };
  await startStep(ctx, doc, fields, null, !retried);
  await updateListings(ctx, (await ctx.db.get("fiscalDocuments", doc._id))!);
}
/**
 * The check of one step, by the state Convex records for its job and never by the time elapsed: a
 * job queued or running, however slow, is only looked at again. Convex itself ends a run that
 * exceeds its limit or was lost in a restart, as `failed`. A dead step starts the projection over
 * once; the second death leaves it `unavailable`, from where a person or the next publication asks
 * again.
 */
export const recover = internalMutation({
  args: {
    documentId: v.id("fiscalDocuments"),
    generation: v.number(),
    jobId: v.id("_scheduled_functions"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const doc = await ctx.db.get("fiscalDocuments", args.documentId);
    if (doc?.projectionGeneration !== args.generation || doc.projectionState !== "pending")
      return null;
    if (await runAlive(ctx, args.jobId))
      await ctx.scheduler.runAfter(STEP_CHECK, internal.documentProjection.recover, args);
    else if (doc.projectionRetried) await settle(ctx, doc, "unavailable", null);
    else await requestProjection(ctx, doc._id, false, true);
    return null;
  },
});
export const page = internalQuery({
  args: {
    documentId: v.id("fiscalDocuments"),
    generation: v.number(),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.union(
    v.null(),
    v.object({
      versions: v.array(schema.doc("documentVersions")),
      artifacts: v.array(schema.doc("documentArtifacts")),
      model: documentModel,
      cursor: v.string(),
      done: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const doc = await ctx.db.get("fiscalDocuments", args.documentId);
    if (!doc || doc.projectionGeneration !== args.generation) return null;
    const batch = await ctx.db
      .query("documentVersions")
      .withIndex("by_documentId_publishedAt", (q) =>
        q.eq("documentId", doc._id).gt("publishedAt", 0),
      )
      .paginate(args.paginationOpts);
    const artifacts = await Promise.all(
      batch.page.map((version) => ctx.db.get("documentArtifacts", version.artifactId)),
    );
    return {
      versions: batch.page,
      artifacts: artifacts.filter((a) => a !== null),
      model: doc.model,
      cursor: batch.continueCursor,
      done: batch.isDone,
    };
  },
});
/** Ends the document's current generation; without a situation, also past the storage quota. */
async function settle(
  ctx: MutationCtx,
  doc: Doc<"fiscalDocuments">,
  state: Infer<typeof projectionState>,
  situation: Infer<typeof fiscalView> | null,
) {
  const patch = {
    projectionState: state,
    projectionVerifyOriginals: false,
    ...(situation ? { fiscalSituation: situation } : {}),
  };
  await patchFiscal(ctx, "fiscalDocuments", doc._id, patch, situation !== null);
  if (situation && JSON.stringify(doc.fiscalSituation ?? null) !== JSON.stringify(situation))
    await documentEvent(ctx, doc, "document.updated", `projection:${doc.projectionGeneration}`);
  await updateListings(ctx, (await ctx.db.get("fiscalDocuments", doc._id))!);
}
export const finish = internalMutation({
  args: {
    documentId: v.id("fiscalDocuments"),
    generation: v.number(),
    state: projectionState,
    situation: v.union(fiscalView, v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const doc = await ctx.db.get("fiscalDocuments", args.documentId);
    if (doc?.projectionGeneration === args.generation)
      await settle(ctx, doc, args.state, args.situation);
    return null;
  },
});
/** Idempotent bounded backfill. The caller must authorize the company before starting it. */
export async function prepareCompany(ctx: MutationCtx, scope: DocumentScope) {
  const docs = await ctx.db
    .query("fiscalDocuments")
    .withIndex("by_companyId_environment_listedAt", (q) =>
      q
        .eq("companyId", scope.companyId)
        .eq("environment", scope.environment)
        .eq("listedAt", undefined),
    )
    .take(20);
  for (const doc of docs) {
    if (doc.publishedVersionId) {
      await startStep(ctx, doc, {
        evidenceBackfill: true,
        historyIndexing: true,
        projectionRetried: undefined,
      });
      await updateListings(ctx, (await ctx.db.get("fiscalDocuments", doc._id))!);
    } else await patchFiscal(ctx, "fiscalDocuments", doc._id, { listedAt: Date.now() });
  }
  if (docs.length === 20)
    await ctx.scheduler.runAfter(0, internal.documentProjection.prepare, {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      environment: scope.environment,
    });
}
export const backfillVersions = internalMutation({
  args: {
    documentId: v.id("fiscalDocuments"),
    generation: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const doc = await ctx.db.get("fiscalDocuments", args.documentId);
    if (!doc?.historyIndexing || doc.projectionGeneration !== args.generation) return null;
    const page = await ctx.db
      .query("documentVersions")
      .withIndex("by_documentId", (q) => q.eq("documentId", args.documentId))
      .paginate({
        cursor: args.cursor,
        numItems: 10,
        maximumRowsRead: 10,
        maximumBytesRead: 1_500_000,
      });
    for (const version of page.page) {
      const op = await ctx.db.get("operations", version.operationId);
      if (
        version.state === "complete" &&
        op?.state === "succeeded" &&
        version.publishedAt === undefined
      )
        await patchFiscal(ctx, "documentVersions", version._id, {
          publishedAt: version.completedAt ?? version.createdAt,
        });
    }
    if (page.isDone) await startStep(ctx, doc, { historyIndexing: false, evidenceBackfill: true });
    else await startStep(ctx, doc, {}, page.continueCursor);
    return null;
  },
});
export const prepare = internalMutation({
  // `projectId` is ignored; it stays optional for jobs scheduled before the console lost it.
  args: { ...companyScopeFields, projectId: v.optional(v.id("projects")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await prepareCompany(ctx, args);
    return null;
  },
});
/** One page of the evidence backfill is recorded: on to the next `cursor`, or to the rebuild. */
export const backfilled = internalMutation({
  args: {
    documentId: v.id("fiscalDocuments"),
    generation: v.number(),
    cursor: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { documentId, generation, cursor }) => {
    const doc = await ctx.db.get("fiscalDocuments", documentId);
    if (doc?.projectionGeneration === generation)
      await startStep(ctx, doc, { evidenceBackfill: cursor !== undefined }, cursor);
    return null;
  },
});
export const initialize = mutation({
  args: companyScopeFields,
  returns: v.null(),
  handler: async (ctx, args) => {
    await documentAccess(ctx, args);
    await prepareCompany(ctx, args);
    return null;
  },
});
