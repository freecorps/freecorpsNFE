import { insertFiscal, insertVersionItems, patchFiscal } from "./lib/capacityCore";
import { linkOriginal } from "./lib/originalStore";
import { readStoredContent } from "./lib/documentContentRead";
import { stagedVersionChanged, verifyVersionContent } from "./lib/documentContentCleanup";
import { v } from "convex/values";
import { documentModelOfKey } from "@freecorps/contracts";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  type ActionCtx,
  type MutationCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  activeClaim,
  executionAllowed,
  resumptionSpent,
  setResult,
  waitOperation,
} from "./lib/operationCore";
import { claimFields } from "./lib/operationValues";
import { deny, requireMembership } from "./lib/organizationAccess";
import { ensureConsoleProject } from "./lib/projectAccess";
import { getFile } from "./lib/importCore";
import {
  DOCUMENT_PAUSED,
  ITEMS_PER_WRITE,
  PROCESSOR_VERSION,
  reprocessTask,
} from "./lib/importValues";
import { captureService } from "./lib/captureValues";
import schema from "./schema";
import { requestProjection, recordEvidence } from "./documentProjection";
import { documentEvent } from "./lib/webhookOutbox";
import { recordUsage } from "./lib/usageCore";
import {
  markRefusal,
  moveFileOperation,
  releaseBatchNotes,
  releasePendingNote,
  scheduleImportCompletion,
} from "./lib/importCore";
import { firstId } from "./lib/coldArchiveOrigin";
import { syncNfseBatch } from "./lib/unclassifiedArtifacts";
import {
  encodeDocumentContent,
  type DocumentContentError,
  type DocumentContentRef,
} from "./lib/documentContent";
import {
  attachVersionContent,
  requestContentWindow,
  scheduleVersionContent,
  unverifiedBlob,
  writerRetryDelay,
  versionContentSource,
} from "./lib/documentContentWriter";
import { inCustody } from "./lib/coldArchiveCore";
import { paginationOptsValidator } from "convex/server";
import {
  declaredTpAmb,
  DOCUMENT_CONTENT_FORMAT,
  DOCUMENT_CONTENT_MIME,
} from "./lib/documentValues";

export const load = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({
      artifact: schema.doc("documentArtifacts"),
      company: schema.doc("companies"),
      evaluatedAt: v.string(),
      processorVersion: v.string(),
      // The service of the capture that brought the original, or null for an imported file.
      captureService: v.union(captureService, v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || !(await executionAllowed(ctx, op))) return null;
    const request = JSON.parse(op.request) as {
      artifactId: Id<"documentArtifacts">;
      processorVersion: string;
    };
    const artifact = await ctx.db.get("documentArtifacts", request.artifactId);
    if (
      !artifact ||
      artifact.organizationId !== op.organizationId ||
      artifact.companyId !== op.companyId ||
      artifact.environment !== op.environment
    )
      return deny("NOT_FOUND");
    const company = (await ctx.db.get("companies", op.companyId))!;
    const stream = artifact.captureStreamId
      ? await ctx.db.get("captureStreams", artifact.captureStreamId)
      : null;
    return {
      artifact,
      company,
      evaluatedAt: new Date(op.createdAt).toISOString(),
      processorVersion: request.processorVersion,
      captureService: stream?.service ?? null,
    };
  },
});
export const stage = internalMutation({
  args: {
    ...claimFields,
    artifactId: v.id("documentArtifacts"),
    fiscalKey: v.union(v.string(), v.null()),
    tpAmb: v.optional(v.union(v.literal("1"), v.literal("2"))),
    code: v.string(),
    kind: v.string(),
    completeness: v.number(),
    schema: v.union(v.string(), v.null()),
    parserVersion: v.string(),
    normalizerVersion: v.union(v.string(), v.null()),
    processorVersion: v.string(),
    result: v.string(),
    outputHash: v.string(),
    // Optional for a worker that started before #943 was deployed.
    publicHash: v.optional(v.string()),
    fiscalEvidence: v.optional(v.string()),
    fiscalFingerprint: v.optional(v.string()),
    itemCount: v.number(),
  },
  returns: v.union(
    v.null(),
    v.object({ versionId: v.id("documentVersions"), writtenItems: v.number() }),
    v.object({ code: v.literal("PROCESSING_CHANGED") }),
  ),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || !(await executionAllowed(ctx, op))) return null;
    const request = JSON.parse(op.request) as { artifactId: string; processorVersion: string };
    if (
      request.artifactId !== args.artifactId ||
      request.processorVersion !== args.processorVersion
    )
      return deny("INVALID_REQUEST");
    const existing = await ctx.db
      .query("documentVersions")
      .withIndex("by_operationId_entryIndex", (q) =>
        q.eq("operationId", op._id).eq("entryIndex", undefined),
      )
      .unique();
    if (existing) {
      // ADR 0010, B8: a version whose inline copy went compares by hash, never an absent field
      // against the new text. `outputHash` covers `result` and the items; the evidence compares
      // with `fiscalEvidenceSha256`, and a cleared version takes no late evidence.
      const cleared = existing.result === undefined;
      if (await stagedVersionChanged(existing, args))
        return { code: "PROCESSING_CHANGED" as const };
      if (!cleared && existing.fiscalEvidence === undefined && args.fiscalEvidence)
        await patchFiscal(ctx, "documentVersions", existing._id, {
          fiscalEvidence: args.fiscalEvidence,
          ...(args.fiscalFingerprint ? { fiscalFingerprint: args.fiscalFingerprint } : {}),
        });
      return { versionId: existing._id, writtenItems: existing.writtenItems };
    }
    const artifact = (await ctx.db.get("documentArtifacts", args.artifactId))!;
    let documentId: Id<"fiscalDocuments"> | undefined;
    if (args.fiscalKey) {
      // The key passed the identity check against the declared mod, so it names the model (#540).
      const model = documentModelOfKey(args.fiscalKey);
      const doc = await ctx.db
        .query("fiscalDocuments")
        .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
          q
            .eq("organizationId", op.organizationId)
            .eq("companyId", op.companyId)
            .eq("environment", op.environment)
            .eq("model", model)
            .eq("fiscalKey", args.fiscalKey!),
        )
        .unique();
      // The authority's answer to the platform's own request: the company issued this note here,
      // whoever brought its XML first (#1524).
      const issued = artifact.source === "issued-xml";
      if (doc && issued && !doc.direction)
        await patchFiscal(ctx, "fiscalDocuments", doc._id, { direction: "emitted" });
      documentId =
        doc?._id ??
        (await insertFiscal(ctx, "fiscalDocuments", {
          organizationId: op.organizationId,
          companyId: op.companyId,
          environment: op.environment,
          model,
          ...(issued ? { direction: "emitted" as const } : {}),
          fiscalKey: args.fiscalKey,
          completeness: -1,
          createdAt: Date.now(),
        }));
      if (artifact.documentId && artifact.documentId !== documentId)
        return deny("DOCUMENT_CONFLICT");
      await linkOriginal(ctx, artifact._id, { documentId });
    } else if (args.tpAmb && artifact.source === "imported-xml" && artifact.tpAmb !== "1") {
      // #108 for a refused note: the fiscal guard reads the mark on the original
      // (`fiscalGuard.realOriginal`). "1" stays, like the document's.
      if (artifact.tpAmb !== args.tpAmb)
        await linkOriginal(ctx, artifact._id, { tpAmb: args.tpAmb });
    }
    const versionId = await insertFiscal(ctx, "documentVersions", {
      artifactId: artifact._id,
      operationId: op._id,
      ...(documentId ? { documentId } : {}),
      state: "staging",
      code: args.code,
      kind: args.kind,
      completeness: args.completeness,
      schema: args.schema,
      parserVersion: args.parserVersion,
      normalizerVersion: args.normalizerVersion,
      processorVersion: args.processorVersion,
      result: args.result,
      outputHash: args.outputHash,
      ...(args.publicHash ? { publicHash: args.publicHash } : {}),
      ...(args.fiscalEvidence ? { fiscalEvidence: args.fiscalEvidence } : {}),
      ...(args.fiscalFingerprint ? { fiscalFingerprint: args.fiscalFingerprint } : {}),
      itemCount: args.itemCount,
      writtenItems: 0,
      createdAt: Date.now(),
    });
    return { versionId, writtenItems: 0 };
  },
});
/**
 * Whether the company already holds, in the operation's environment, a published document under
 * `fiscalKey`. A CT-e event the taker imports names only the issuer (#560); holding the CT-e is
 * what ties the event to the company.
 */
export const holdsDocument = internalMutation({
  args: { ...claimFields, fiscalKey: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || !(await executionAllowed(ctx, op))) return false;
    const doc = await ctx.db
      .query("fiscalDocuments")
      .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
        q
          .eq("organizationId", op.organizationId)
          .eq("companyId", op.companyId)
          .eq("environment", op.environment)
          .eq("model", documentModelOfKey(args.fiscalKey))
          .eq("fiscalKey", args.fiscalKey),
      )
      .unique();
    return doc?.publishedVersionId !== undefined;
  },
});
const artifactOf = (op: Doc<"operations">) =>
  (JSON.parse(op.request) as { artifactId: Id<"documentArtifacts"> }).artifactId;
/** How long an event waits for a document of its round that has no later date of its own. */
const EVENT_WAIT_MS = 15_000;
/**
 * What an event of the captured `artifactId` waits for in its round (#542): an instant while a
 * document is still being imported, `paused` when the only ones left stopped and may be resumed,
 * or null. A document that can never be resumed (`resumptionSpent`) is as good as absent.
 */
async function roundPending(ctx: MutationCtx, artifactId: Id<"documentArtifacts">) {
  const envelope = await ctx.db
    .query("captureEnvelopes")
    .withIndex("by_artifactId", (q) => q.eq("artifactId", artifactId))
    .first();
  if (!envelope) return null;
  // A round has at most 50 envelopes (the distribution's limit).
  const entries = await ctx.db
    .query("captureBatchEntries")
    .withIndex("by_batchId_position", (q) => q.eq("batchId", envelope.batchId))
    .take(64);
  let paused = false;
  let next = Infinity;
  for (const entry of entries) {
    const sibling = await ctx.db.get("captureEnvelopes", entry.envelopeId);
    // Events wait on documents, never on each other.
    if (!sibling?.operationId || sibling.eventType !== undefined || sibling._id === envelope._id)
      continue;
    const other = await ctx.db.get("operations", sibling.operationId);
    if (!other || other.state === "succeeded" || other.state === "failed") continue;
    if (other.state !== "paused") next = Math.min(next, other.nextAttemptAt);
    else if (!resumptionSpent(other)) paused = true;
  }
  // The key of each document is unknown until it is imported: the first one may be the event's.
  if (next !== Infinity) return Math.max(Date.now(), next) + EVENT_WAIT_MS;
  return paused ? ("paused" as const) : null;
}
/**
 * Whether the company holds the document of an event's key, and, for an envelope of a CT-e
 * capture (#542), whether a document of the same round is still to be imported: the issuer's
 * cancellation may run before the CT-e it cancels, admitted together. `pending` already put the
 * operation to wait, or stopped it with `DOCUMENT_PAUSED` until the document is resumed (#1358),
 * in the transaction that read the document: a resumption right after it finds the event stopped.
 */
export const eventDocument = internalMutation({
  args: { ...claimFields, fiscalKey: v.string() },
  returns: v.union(v.literal("held"), v.literal("pending"), v.literal("absent")),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || !(await executionAllowed(ctx, op))) return "absent" as const;
    const doc = await ctx.db
      .query("fiscalDocuments")
      .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
        q
          .eq("organizationId", op.organizationId)
          .eq("companyId", op.companyId)
          .eq("environment", op.environment)
          .eq("model", documentModelOfKey(args.fiscalKey))
          .eq("fiscalKey", args.fiscalKey),
      )
      .unique();
    if (doc?.publishedVersionId !== undefined) return "held" as const;
    const pending = await roundPending(ctx, artifactOf(op));
    if (pending === null) return "absent" as const;
    if (pending === "paused") await waitOperation(ctx, op, DOCUMENT_PAUSED, null);
    else await waitOperation(ctx, op, "DOCUMENT_PENDING", pending);
    return "pending" as const;
  },
});
/** Each stopped event reads its whole round, about a hundred queries of the 4,096 of a transaction. */
const RESUME_PAGE = 20;
/**
 * Puts back in the queue the events that stopped for the captured document `operationId`, just
 * resumed (`retryOperation`). They are looked up by the company's paused imports, since an event
 * may be in more than one round or be processed again by another operation; one whose round is
 * still only paused stays, without a new attempt.
 */
export const resumeEvents = internalMutation({
  args: { operationId: v.id("operations"), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { operationId, cursor }) => {
    const op = await ctx.db.get("operations", operationId);
    const artifact = op && (await ctx.db.get("documentArtifacts", artifactOf(op)));
    const stream = artifact?.captureStreamId
      ? await ctx.db.get("captureStreams", artifact.captureStreamId)
      : null;
    // Only an event of the CT-e distribution waits for a document.
    if (!op || stream?.service !== "cte-distribution") return null;
    const page = await ctx.db
      .query("operations")
      .withIndex("by_companyId_and_environment_and_task_workload_and_state", (q) =>
        q
          .eq("companyId", op.companyId)
          .eq("environment", op.environment)
          .eq("task.workload", "import")
          .eq("state", "paused"),
      )
      .paginate({ cursor, numItems: RESUME_PAGE });
    for (const event of page.page) {
      if (event.code !== DOCUMENT_PAUSED) continue;
      const pending = await roundPending(ctx, artifactOf(event));
      if (pending !== "paused")
        await waitOperation(ctx, event, "DOCUMENT_PENDING", pending ?? Date.now());
    }
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.importProcessing.resumeEvents, {
        operationId,
        cursor: page.continueCursor,
      });
    return null;
  },
});
export const items = internalMutation({
  args: {
    ...claimFields,
    versionId: v.id("documentVersions"),
    offset: v.number(),
    items: v.array(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || !(await executionAllowed(ctx, op))) return false;
    const version = await ctx.db.get("documentVersions", args.versionId);
    if (
      !version ||
      version.operationId !== op._id ||
      version.state !== "staging" ||
      args.offset !== version.writtenItems ||
      args.items.length > ITEMS_PER_WRITE ||
      args.offset + args.items.length > version.itemCount
    )
      return deny("OPERATION_CONFLICT");
    await insertVersionItems(ctx, version, args.offset, args.items);
    await patchFiscal(ctx, "documentVersions", version._id, {
      writtenItems: args.offset + args.items.length,
    });
    return true;
  },
});
export const checkpoint = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = await ctx.db.get("operations", args.operationId);
    const version = await ctx.db
      .query("documentVersions")
      .withIndex("by_operationId_entryIndex", (q) =>
        q.eq("operationId", args.operationId).eq("entryIndex", undefined),
      )
      .unique();
    if (
      !op ||
      op.state !== "running" ||
      op.stage !== "response" ||
      !version ||
      version.writtenItems !== version.itemCount
    )
      return deny("OPERATION_CONFLICT");
    if (version.state === "complete") return null;
    await patchFiscal(ctx, "documentVersions", version._id, {
      state: "complete",
      completedAt: Date.now(),
    });
    const entries = await ctx.db
      .query("documentVersions")
      .withIndex("by_parentVersionId", (q) => q.eq("parentVersionId", version._id))
      .take(21);
    if (entries.length > 20) return deny("OPERATION_CONFLICT");
    for (const entry of entries)
      await patchFiscal(ctx, "documentVersions", entry._id, {
        state: "complete",
        completedAt: Date.now(),
      });
    await setResult(
      ctx,
      op,
      JSON.stringify({
        versionId: version._id,
        documentId: version.documentId ?? null,
        code: version.code,
        itemCount: version.itemCount,
      }),
    );
    return null;
  },
});
export const published = internalMutation({
  args: { operationId: v.id("operations") },
  returns: v.null(),
  handler: async (ctx, { operationId }) => {
    const operation = await ctx.db.get("operations", operationId);
    const version = await ctx.db
      .query("documentVersions")
      .withIndex("by_operationId_entryIndex", (q) =>
        q.eq("operationId", operationId).eq("entryIndex", undefined),
      )
      .unique();
    if (operation?.state !== "succeeded" || version?.state !== "complete")
      return deny("OPERATION_CONFLICT");
    const entries = await ctx.db
      .query("documentVersions")
      .withIndex("by_parentVersionId", (q) => q.eq("parentVersionId", version._id))
      .take(21);
    if (entries.length > 20 || entries.some((entry) => entry.state !== "complete"))
      return deny("OPERATION_CONFLICT");
    for (const entry of entries) await publishVersion(ctx, operation, entry);
    await publishVersion(ctx, operation, version);
    const published = (await ctx.db.get("documentVersions", version._id))!;
    await setResult(
      ctx,
      operation,
      JSON.stringify({
        versionId: version._id,
        documentId: version.documentId ?? null,
        code: published.code,
        itemCount: version.itemCount,
      }),
    );
    const artifact = (await ctx.db.get("documentArtifacts", version.artifactId))!;
    // An accepted NFS-e batch stays without a document: marked, it leaves the files without a
    // recognized document (`lib/unclassifiedArtifacts.ts`).
    await syncNfseBatch(ctx, artifact._id);
    if (artifact.fileId) {
      const file = (await ctx.db.get("importFiles", artifact.fileId))!;
      // The published versions above counted the file's real notes; the provisional one ends, and
      // so do the notes held by an NFS-e batch staged before that import was retired.
      await markRefusal(ctx, file, operation._id, published.code ?? null);
      await releasePendingNote(ctx, operation.organizationId, file._id);
      await releaseBatchNotes(ctx, operation.organizationId, operation._id);
      await scheduleImportCompletion(ctx, file.importId);
    }
    return null;
  },
});
export async function reprocessArtifact(
  ctx: MutationCtx,
  fileId: Id<"importFiles">,
  key: string,
  keyHash?: string,
): Promise<{ operationId: Id<"operations">; reused: boolean }> {
  const { file, batch } = await getFile(ctx, fileId, keyHash);
  if (file.state !== "accepted") return deny("OPERATION_CONFLICT");
  const artifact = await ctx.db
    .query("documentArtifacts")
    .withIndex("by_fileId", (q) => q.eq("fileId", fileId))
    .unique();
  if (!artifact) return deny("NOT_FOUND");
  // An accepted ABRASF NFS-e batch has an artifact per invoice. Its parser is retired, so a new
  // version would read the file as refused while its documents stay: the batch is read-only.
  const entry = await ctx.db
    .query("documentArtifacts")
    .withIndex("by_parentArtifactId_entryIndex", (q) => q.eq("parentArtifactId", artifact._id))
    .first();
  if (entry) return deny("OPERATION_CONFLICT");
  // A key reprocesses in its project; a person, in the organization's console project.
  const projectId = keyHash
    ? batch.projectId
    : await ensureConsoleProject(
        ctx,
        (await requireMembership(ctx, batch.organizationId)).membership,
      );
  const result: { operationId: Id<"operations">; reused: boolean } = await ctx.runMutation(
    internal.operations.reserve,
    {
      organizationId: batch.organizationId,
      projectId,
      companyId: batch.companyId,
      environment: batch.environment,
      ...(keyHash ? { keyHash } : {}),
      key,
      task: reprocessTask,
      request: JSON.stringify({ artifactId: artifact._id, processorVersion: PROCESSOR_VERSION }),
      // The caller names the file, not the artifact: the hash compares the artifact by its first
      // ID, so a repetition after a rehydration keeps the hash of before (ADR 0009, §6). Without a
      // rehydration it is the request itself.
      idempotencyRequest: JSON.stringify({
        artifactId: firstId(artifact),
        processorVersion: PROCESSOR_VERSION,
      }),
    },
  );
  // The batch shows only work of its own project: an integration never sees a console operation.
  if (!result.reused && projectId === batch.projectId) {
    await moveFileOperation(ctx, file._id, result.operationId);
    // A moved pointer can take a batch out of its accepted outcome (`lib/unclassifiedArtifacts`).
    await syncNfseBatch(ctx, artifact._id);
  }
  return result;
}
export const reprocess = mutation({
  args: { fileId: v.id("importFiles"), key: v.string() },
  returns: v.object({ operationId: v.id("operations"), reused: v.boolean() }),
  handler: (ctx, args) => reprocessArtifact(ctx, args.fileId, args.key),
});

async function publishVersion(
  ctx: MutationCtx,
  operation: Doc<"operations">,
  version: Doc<"documentVersions">,
) {
  if (version.publishedAt === undefined) {
    let code = version.code;
    if (version.documentId) {
      const doc = (await ctx.db.get("fiscalDocuments", version.documentId))!;
      const artifact = (await ctx.db.get("documentArtifacts", version.artifactId))!;
      // One unit per document, by its first ID (ADR 0009, §5, item 5): a document rehydrated
      // under a new ID that publishes again is not counted twice. The NFS-e the site issued is
      // not a note (USAGE.md): only its XML of the issuance skips the unit, so a later original of
      // another source, such as the capture's, still counts the document once.
      if (!(doc.model === "nfse" && artifact.source === "issued-xml"))
        await recordUsage(
          ctx,
          operation.organizationId,
          operation.environment,
          "documents",
          firstId(doc),
          1,
          true,
        );
      const current = doc.publishedVersionId
        ? await ctx.db.get("documentVersions", doc.publishedVersionId)
        : null;
      const oldArtifact = current
        ? await ctx.db.get("documentArtifacts", current.artifactId)
        : null;
      // #108: every version marks the note, published or not: a conflicting or duplicate original
      // that says Produção is still a real note the organization holds.
      const declared = version.result === undefined ? null : declaredTpAmb(version.result);
      const tpAmb = doc.tpAmb === "1" ? "1" : (declared ?? doc.tpAmb);
      if (tpAmb !== doc.tpAmb) await patchFiscal(ctx, "fiscalDocuments", doc._id, { tpAmb });
      // The capture published this note before the site did (#1346): the site's XML, with the same
      // reading, takes its place, so the note says it was issued here, as in the other order.
      const issuedOverCaptured =
        version.kind === "service-invoice" &&
        artifact.source === "issued-xml" &&
        oldArtifact?.source === "distribution-xml" &&
        version.fiscalFingerprint !== undefined &&
        version.fiscalFingerprint === current?.fiscalFingerprint;
      if (
        !current ||
        version.completeness > doc.completeness ||
        issuedOverCaptured ||
        (current.artifactId === version.artifactId && version.createdAt >= current.createdAt)
      ) {
        await patchFiscal(ctx, "fiscalDocuments", doc._id, {
          publishedVersionId: version._id,
          completeness: version.completeness,
        });
        // `outputHash` covers the evaluation date, so it differs on every reprocessing (#943).
        // Without a hash on either side the results cannot be compared, and the event goes out.
        if (!current?.publicHash || current.publicHash !== version.publicHash)
          await documentEvent(
            ctx,
            doc,
            current ? "document.updated" : "document.received",
            `version:${version._id}`,
          );
      } else if (
        (oldArtifact?.entrySha256 ?? oldArtifact?.sha256) ===
        (artifact.entrySha256 ?? artifact.sha256)
      )
        code = "DUPLICATE";
      // The ADN may serialize again the NFS-e the site issued: other bytes with the same reading
      // are one more original of the note, not a conflict (ADR 0018, §5).
      else if (
        version.kind === "service-invoice" &&
        version.fiscalFingerprint !== undefined &&
        version.fiscalFingerprint === current.fiscalFingerprint
      )
        code = "DUPLICATE";
      else if (
        version.kind === "invoice" ||
        version.kind === "service-invoice" ||
        version.kind === "transport"
      )
        code = "ARTIFACT_CONFLICT";
    }
    await patchFiscal(ctx, "documentVersions", version._id, { publishedAt: Date.now(), code });
    if (version.documentId && version.fiscalEvidence && version.fiscalFingerprint)
      await recordEvidence(ctx, version, version.fiscalEvidence, version.fiscalFingerprint);
    else if (version.documentId && version.kind !== "service-invoice")
      await patchFiscal(ctx, "fiscalDocuments", version.documentId, { evidenceBackfill: true });
    if (version.documentId) await requestProjection(ctx, version.documentId);
    await scheduleVersionContent(ctx, version._id);
  }
}

const documentContent = v.object({
  result: v.string(),
  fiscalEvidence: v.optional(v.string()),
  items: v.array(v.string()),
  snapshot: v.optional(v.string()),
});
export const contentSource = internalQuery({
  args: { versionId: v.id("documentVersions") },
  returns: v.union(
    v.null(),
    v.object({
      skip: v.union(v.literal("TOO_LARGE"), v.literal("ITEM_POSITIONS"), v.literal("INLINE_GONE")),
    }),
    v.object({
      verify: v.object({
        storageId: v.id("_storage"),
        contentSha256: v.string(),
        contentSize: v.number(),
        format: v.literal(DOCUMENT_CONTENT_FORMAT),
      }),
    }),
    documentContent,
  ),
  handler: (ctx, { versionId }) => versionContentSource(ctx, versionId),
});
/**
 * Stores the content blob of a published version (ADR 0010, B4). A crash between the store and
 * the attach leaves a blob with the content MIME that no version holds; the storage sweep of
 * `importUpload.ts` deletes it once older than the upload window.
 */
export const storeContent = internalAction({
  args: { versionId: v.id("documentVersions"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { versionId, attempt }) => {
    try {
      return await storeVersionContent(ctx, versionId, attempt);
    } catch (error) {
      // A transient failure (a write conflict on the organization's capacity, storage): the pool
      // does not retry the writer, so it queues itself again, spread out. Every step repeats
      // safely: a version that already holds a verified blob is skipped, an unattached blob goes
      // to the sweep, and a blob attached but not verified is read back again. Past the last try
      // the version stays inline, a normal state.
      const delay = writerRetryDelay(attempt);
      if (delay !== null) await scheduleVersionContent(ctx, versionId, attempt + 1, delay);
      else console.warn(`document content of ${versionId} failed ${attempt} tries; stays inline`);
      throw error;
    }
  },
});
async function storeVersionContent(
  ctx: ActionCtx,
  versionId: Id<"documentVersions">,
  attempt: number,
): Promise<null> {
  const source = await ctx.runQuery(internal.importProcessing.contentSource, { versionId });
  if (!source) return null;
  if ("verify" in source) {
    // A blob an earlier try attached but did not verify: read back, the copy may go.
    const { storageId, ...ref } = source.verify;
    await verifyStored(ctx, versionId, storageId, ref);
    return null;
  }
  if ("skip" in source) {
    // Over the cap or with item gaps: the version stays inline-only, and the import stands.
    console.warn(`document content of ${versionId} stays inline: ${source.skip}`);
    return null;
  }
  let encoded: Awaited<ReturnType<typeof encodeDocumentContent>>;
  try {
    encoded = await encodeDocumentContent(source);
  } catch (error) {
    const data = (error as { data?: DocumentContentError }).data;
    if (data?.code !== "DOCUMENT_CONTENT_TOO_LARGE") throw error;
    console.warn(`document content of ${versionId} stays inline: TOO_LARGE`);
    return null;
  }
  await ctx.runMutation(internal.importProcessing.contentWindow, {});
  const storageId = await ctx.storage.store(
    new Blob([encoded.bytes as Uint8Array<ArrayBuffer>], { type: DOCUMENT_CONTENT_MIME }),
  );
  // A failure here may follow a commit; the blob is left to the sweep, never deleted blindly.
  const outcome = await ctx.runMutation(internal.importProcessing.attachContent, {
    versionId,
    storageId,
    contentSha256: encoded.contentSha256,
    contentSize: encoded.contentSize,
    storedSha256: encoded.storedSha256,
    storedSize: encoded.storedSize,
    attempt,
  });
  if (outcome !== "attached") return null;
  await verifyStored(ctx, versionId, storageId, {
    contentSha256: encoded.contentSha256,
    contentSize: encoded.contentSize,
    format: encoded.format,
  });
  return null;
}
/**
 * B8: the blob read back through the codec is the verification; only then the inline copy goes.
 * A read or a verification that fails throws, and the writer tries again (`storeContent`), which
 * reads the attached blob back without encoding it again.
 */
async function verifyStored(
  ctx: ActionCtx,
  versionId: Id<"documentVersions">,
  storageId: Id<"_storage">,
  ref: DocumentContentRef,
) {
  await readStoredContent(ctx.storage, storageId, ref);
  await ctx.runMutation(internal.importProcessing.verifiedContent, {
    versionId,
    contentSha256: ref.contentSha256,
  });
}
/**
 * A blob `storeContent` read back equal to what it encoded from the inline copy: the version is
 * verified and its inline copy goes (B8). Nothing if the version is gone, now holds another blob
 * or belongs to an organization in archive custody (`verifyVersionContent`).
 */
export const verifiedContent = internalMutation({
  args: { versionId: v.id("documentVersions"), contentSha256: v.string() },
  returns: v.null(),
  handler: async (ctx, { versionId, contentSha256 }) => {
    await verifyVersionContent(ctx, versionId, contentSha256);
    return null;
  },
});
/** Versions read per page of `unverifiedContent`, whatever the caller asks. */
const UNVERIFIED_PAGE = 100;
/**
 * For the operator: the published versions holding a hot blob the writer never verified, with
 * their inline copy still there (`unverifiedBlob`). Nothing retries them on its own: a writer that
 * died between the attach and the verification, or a version skipped under archive custody. Each
 * is repaired by running `storeContent` for it. When `inCustody`, only after the restore, and with
 * the id this query lists then: the restore recreates the rows under new ids (the old one only as
 * `originId`), and `storeContent` with an old id does nothing. Read-only. `current` says whether
 * the version is still its note's published one; a version replaced by reprocessing, or a batch
 * version without a note, is listed too, with `current: false`. The scan follows
 * `by_contentStorageId` from the first version with a hot blob, so versions without one or
 * already in the cold tier are never read; a page may come back with fewer entries than it
 * scanned, or none, until `isDone`.
 */
export const unverifiedContent = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(
      v.object({
        versionId: v.id("documentVersions"),
        organizationId: v.id("organizations"),
        inCustody: v.boolean(),
        publishedAt: v.number(),
        current: v.boolean(),
      }),
    ),
    scanned: v.number(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { paginationOpts }) => {
    const result = await ctx.db
      .query("documentVersions")
      .withIndex("by_contentStorageId", (q) => q.gt("contentStorageId", undefined))
      .paginate({
        cursor: paginationOpts.cursor,
        numItems: Math.min(Math.max(1, Math.floor(paginationOpts.numItems)), UNVERIFIED_PAGE),
        maximumBytesRead: 4 * 1024 * 1024,
      });
    const custody = new Map<Id<"organizations">, boolean>();
    const page = [];
    for (const version of result.page) {
      if (!unverifiedBlob(version)) continue;
      const operation = await ctx.db.get("operations", version.operationId);
      if (!operation) continue;
      const organizationId = operation.organizationId;
      if (!custody.has(organizationId))
        custody.set(organizationId, await inCustody(ctx, organizationId));
      const doc = version.documentId && (await ctx.db.get("fiscalDocuments", version.documentId));
      page.push({
        versionId: version._id,
        organizationId,
        inCustody: custody.get(organizationId)!,
        publishedAt: version.publishedAt!,
        current: !!doc && doc.publishedVersionId === version._id,
      });
    }
    return {
      page,
      scanned: result.page.length,
      continueCursor: result.continueCursor,
      isDone: result.isDone,
    };
  },
});
/** The sweep window of the blob `storeContent` is about to store. */
export const contentWindow = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await requestContentWindow(ctx);
    return null;
  },
});
export const attachContent = internalMutation({
  args: {
    versionId: v.id("documentVersions"),
    storageId: v.id("_storage"),
    contentSha256: v.string(),
    contentSize: v.number(),
    storedSha256: v.string(),
    storedSize: v.number(),
    attempt: v.number(),
  },
  returns: v.union(
    v.literal("attached"),
    v.literal("already"),
    v.literal("duplicate"),
    v.literal("foreign"),
    v.literal("mismatch"),
    v.literal("gone"),
    v.literal("changed"),
    v.literal("archived"),
  ),
  handler: (ctx, args) => attachVersionContent(ctx, args),
});
