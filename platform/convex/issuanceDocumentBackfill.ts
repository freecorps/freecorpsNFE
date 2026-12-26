import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { patchFiscal } from "./lib/capacityCore";
import { inCustody } from "./lib/coldArchiveCore";
import { PROCESSOR_VERSION } from "./lib/importValues";
import { CANCEL_EVENT_READS, nfseCancelDocumentTask, nfseDocumentTask } from "./lib/issuanceValues";
import { artifactOf, insertIssuedOriginal } from "./lib/issuanceOriginal";
import { closureOf } from "./lib/organizationClosure";
import { continueFromIssuance, executionAllowed, resumptionSpent } from "./lib/operationCore";
import { linkOriginal } from "./lib/originalStore";
import { documentEvent } from "./lib/webhookOutbox";

const PAGE = 25;
/** One publication per second: the import pool is shared with the customers' files. */
const SPACING_MS = 1_000;

const counts = v.object({
  /** NFS-e and cancellation events whose publication this run asked for (or would, in a dry run). */
  notes: v.number(),
  events: v.number(),
  /** Of those, how many had an earlier publication that ended without a version. */
  retried: v.number(),
  /** Already with a version, or with a publication still running. */
  published: v.number(),
  pending: v.number(),
  /** The processing read the XML and refused it: asking again would refuse it again. */
  refused: v.number(),
  /** Cancelled without the event: the document now warns of it (`cancellationUnread`). */
  unread: v.number(),
  /** Without the XML, the document or the operation that issued it. */
  unavailable: v.number(),
  /** Of an organization in archive custody or closing, left alone. */
  closed: v.number(),
});
type Counts = Infer<typeof counts>;
const none: Counts = {
  notes: 0,
  events: 0,
  retried: 0,
  published: 0,
  pending: 0,
  refused: 0,
  unread: 0,
  unavailable: 0,
  closed: 0,
};

/** Where the publication of a preserved XML stands; `failed` ended without a version. */
async function publicationState(ctx: MutationCtx, original: Doc<"documentArtifacts"> | undefined) {
  if (!original) return "absent" as const;
  // The newest publication decides: a refusal carries no document.
  const version = await ctx.db
    .query("documentVersions")
    .withIndex("by_artifactId_and_publishedAt", (q) => q.eq("artifactId", original._id))
    .order("desc")
    .first();
  if (version?.publishedAt !== undefined) return version.documentId ? "published" : "refused";
  const op = original.processingOperationId
    ? await ctx.db.get("operations", original.processingOperationId)
    : null;
  if (!op || op.state === "succeeded" || op.state === "failed") return "failed" as const;
  // Paused for good: the attempts or the access of who asked are gone, and nobody can resume it.
  if (op.state === "paused" && (resumptionSpent(op) || !(await executionAllowed(ctx, op))))
    return "failed" as const;
  return "pending" as const;
}

/**
 * Gives a version in `documents/1` to every NFS-e the site issued that has none (#985): the ones
 * from before #980 and those whose publication ended without one, with the registered
 * cancellation event, so a cancelled note is never published as authorized. The same original,
 * task and processing as a new issuance, under the issuance as source (`continueFromIssuance`).
 *
 * Run it with `{"cursor":null}`; each page schedules the next, and the last one logs the totals of
 * the run with `isDone: true`. `dryRun` counts without writing anything, which is also how to
 * check the result once the publications ran. Safe to repeat: an XML with a version, a refusal or
 * a live publication is left alone. The log carries only counts.
 */
export const run = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    dryRun: v.optional(v.boolean()),
    /** Totals of the pages before this one. */
    totals: v.optional(counts),
  },
  returns: v.object({ counts, isDone: v.boolean(), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("issuances")
      .paginate({ cursor: args.cursor, numItems: PAGE, maximumBytesRead: 4 * 1024 * 1024 });
    const totals: Counts = { ...none, ...args.totals };
    const dryRun = args.dryRun ?? false;
    const now = Date.now();
    let asked = 0;
    const publish = async (
      issuance: Doc<"issuances">,
      documentId: Id<"fiscalDocuments">,
      parentId: Id<"operations">,
      xml: Doc<"issuanceArtifacts"> | null,
      task: typeof nfseDocumentTask | typeof nfseCancelDocumentTask,
    ) => {
      const parent = await ctx.db.get("operations", parentId);
      const file = xml ? await ctx.db.system.get("_storage", xml.storageId) : null;
      if (!xml || !parent || !file) {
        totals.unavailable++;
        return;
      }
      const original = (
        await ctx.db
          .query("documentArtifacts")
          .withIndex("by_documentId", (q) => q.eq("documentId", documentId))
          .take(100)
      ).find((row) => row.source === "issued-xml" && row.sha256 === xml.sha256);
      const state = await publicationState(ctx, original);
      if (state !== "absent" && state !== "failed") {
        totals[state]++;
        return;
      }
      if (task === nfseDocumentTask) totals.notes++;
      else totals.events++;
      if (state === "failed") totals.retried++;
      if (dryRun) return;
      const artifactId =
        original?._id ?? (await insertIssuedOriginal(ctx, issuance, documentId, xml, now));
      const processing = await continueFromIssuance(
        ctx,
        parent,
        issuance._id,
        task,
        JSON.stringify({ artifactId, processorVersion: PROCESSOR_VERSION }),
        now + asked++ * SPACING_MS,
      );
      await linkOriginal(ctx, artifactId, { processingOperationId: processing });
    };
    for (const issuance of page.page) {
      if (issuance.state !== "authorized" && issuance.state !== "cancelled") continue;
      const { organizationId } = issuance;
      if ((await inCustody(ctx, organizationId)) || (await closureOf(ctx, organizationId))) {
        totals.closed++;
        continue;
      }
      const document = issuance.documentId
        ? await ctx.db.get("fiscalDocuments", issuance.documentId)
        : null;
      if (!document) {
        totals.unavailable++;
        continue;
      }
      await publish(
        issuance,
        document._id,
        issuance.operationId,
        await artifactOf(ctx, issuance._id, "nfse"),
        nfseDocumentTask,
      );
      if (issuance.state !== "cancelled") continue;
      const cancellation = (
        await ctx.db
          .query("issuanceCancellations")
          .withIndex("by_issuanceId", (q) => q.eq("issuanceId", issuance._id))
          .order("desc")
          .take(20)
      ).find((row) => row.state === "registered");
      const event =
        cancellation && (await artifactOf(ctx, issuance._id, "cancel-event", cancellation._id));
      // One the reader refused stays outside the document: it is read once more, for the reader of
      // now to take it after the scheduled reads ended (#1373).
      if (cancellation && event && cancellation.eventRefused) {
        totals.refused++;
        if (!dryRun)
          await ctx.scheduler.runAfter(0, internal.issuanceProcessing.startCancelEventRead, {
            cancellationId: cancellation._id,
            round: CANCEL_EVENT_READS.length - 1,
          });
      } else if (cancellation && event)
        await publish(
          issuance,
          document._id,
          cancellation.operationId,
          event,
          nfseCancelDocumentTask,
        );
      else if (!document.cancellationUnread) {
        totals.unread++;
        if (dryRun) continue;
        await patchFiscal(ctx, "fiscalDocuments", document._id, { cancellationUnread: true });
        if (document.publishedVersionId)
          await documentEvent(
            ctx,
            document,
            "document.updated",
            `cancellation-unread:${cancellation?._id ?? issuance._id}`,
          );
      }
    }
    if (!page.isDone)
      await ctx.scheduler.runAfter(asked * SPACING_MS, internal.issuanceDocumentBackfill.run, {
        cursor: page.continueCursor,
        dryRun,
        totals,
      });
    console.info(
      JSON.stringify({
        type: "issuance_document_backfill",
        dryRun,
        isDone: page.isDone,
        ...totals,
      }),
    );
    return {
      counts: totals,
      isDone: page.isDone,
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});
