import { nfseNationalKeyPattern } from "@freecorps/contracts/labels";
import { convertToBrl } from "@freecorps/fiscal-nfse/pure";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { insertFiscal, patchFiscal, trackStoredFile } from "./lib/capacityCore";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import {
  boundedRejections,
  cancelEventReadOf,
  issuanceCertificate,
  issuanceEvent,
  productionResendAllowed,
  productionTransportAllowed,
  publishedDocumentId,
  transportModeFor,
  type ProductionPurpose,
  type IssuanceSnapshot,
} from "./lib/issuanceCore";
import { exchangeRuleOf } from "./lib/issuanceExchange";
import {
  cancelEventTask,
  nfseCancelDocumentTask,
  nfseDocumentTask,
  rejectionItem,
  sefinApiOf,
  CANCEL_EVENT_READS,
} from "./lib/issuanceValues";
import { originalSourceOf } from "./lib/documentOriginalRead";
import { PROCESSOR_VERSION } from "./lib/importValues";
import { artifactOf, capturedNote, insertIssuedOriginal } from "./lib/issuanceOriginal";
import { linkOriginal } from "./lib/originalStore";
import { recordAudit } from "./lib/operationalAudit";
import {
  abandonBeforeEffect,
  activeClaim,
  continueOperation,
  executionAllowed,
  type Claim,
} from "./lib/operationCore";
import { claimFields } from "./lib/operationValues";
import { recordUsage } from "./lib/usageCore";
import { settleReversals } from "./lib/stripeReversal";
// Usage keys use the issuance's first ID (ADR 0009, §5, item 5): the same after a rehydration.
import { firstId, originalId } from "./lib/coldArchiveOrigin";
import { documentEvent, emitEvent } from "./lib/webhookOutbox";

/**
 * Fenced writes of the issuance worker. Every function checks the active claim (generation,
 * fence and lease) before writing: a stale attempt never overwrites the current one. The
 * checkpoints run inside `operations.checkpoint`, already under the fence.
 */

async function claimed(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  if (!op) return null;
  const issuance = await ctx.db
    .query("issuances")
    .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
    .unique();
  return issuance ? { op, issuance } : null;
}
/**
 * Pause of a send refused before it left (`markSubmitted`, `markCancelSubmitted`). The executor
 * is already in `calling`, which `pauseOperation` reads as an effect that may have left; this one
 * did not, so the operation goes back to `ready` and stays uncertain only if an earlier send did.
 */
async function pauseRevoked(ctx: MutationCtx, op: Doc<"operations">, submittedBefore: boolean) {
  await abandonBeforeEffect(ctx, op, "ACCESS_REVOKED", { uncertain: submittedBefore });
}
async function claimedCancellation(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  if (!op) return null;
  const cancellation = await ctx.db
    .query("issuanceCancellations")
    .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
    .unique();
  const issuance = cancellation ? await ctx.db.get("issuances", cancellation.issuanceId) : null;
  return cancellation && issuance ? { op, cancellation, issuance } : null;
}
/**
 * Webhook of a persisted transition, in the same transaction. The logical key makes a replayed
 * checkpoint or reconciliation reuse the first event; only the project that requested the
 * issuance receives it, and the envelope carries ids only. The document goes only if it was
 * already published when the event is created (#1042). `issuance.authorized` usually precedes
 * that: its checkpoint only queues the publication, which a `document.*` event announces.
 */
async function issuanceWebhook(
  ctx: MutationCtx,
  issuanceId: Id<"issuances">,
  type:
    | "issuance.authorized"
    | "issuance.rejected"
    | "issuance.cancelled"
    | "issuance.cancellation_rejected",
  key: string,
  operationId: Id<"operations">,
) {
  const current = (await ctx.db.get("issuances", issuanceId))!;
  const documentId = await publishedDocumentId(ctx, current);
  await emitEvent(ctx, {
    organizationId: current.organizationId,
    projectId: current.projectId,
    companyId: current.companyId,
    environment: current.environment,
    logicalKey: `issuance:${current._id}:${key}`,
    type,
    resourceType: "issuance",
    resourceId: current._id,
    ...originalId(current),
    ...(documentId ? { documentId } : {}),
    resourceVersion: current.version,
    operationIds: [operationId],
  });
}
async function bump(
  ctx: MutationCtx,
  issuance: Doc<"issuances">,
  fields: Partial<Doc<"issuances">>,
) {
  await ctx.db.patch("issuances", issuance._id, {
    ...fields,
    version: issuance.version + 1,
    updatedAt: Date.now(),
  });
}
/**
 * Whether the deployment still allows the transport frozen at acceptance: the sandbox variable
 * may have changed, and the production gate or the fiscal production profile of the deployment
 * may have been closed while the operation waited.
 */
async function transportAllowed(
  ctx: MutationCtx,
  issuance: Doc<"issuances">,
  purpose: ProductionPurpose,
) {
  if (transportModeFor(issuance) !== issuance.transport) return false;
  if (issuance.environment !== "production") return true;
  return productionTransportAllowed(ctx, issuance, purpose);
}

const stored = v.object({
  storageId: v.id("_storage"),
  sha256: v.string(),
  size: v.number(),
});
const prepared = v.object({
  snapshot: v.string(),
  dpsId: v.string(),
  series: v.string(),
  number: v.number(),
  transport: v.string(),
  target: v.string(),
  allowed: v.boolean(),
  state: v.string(),
  code: v.union(v.string(), v.null()),
  submissions: v.number(),
  exchange: v.union(
    v.null(),
    v.object({
      currency: v.string(),
      rate: v.string(),
      quoteDate: v.string(),
      brlAmount: v.string(),
    }),
  ),
  dps: v.union(v.null(), stored),
  accessKey: v.union(v.string(), v.null()),
  nfse: v.union(v.null(), stored),
});

const TRANSPORT_DISABLED = "ISSUANCE_TRANSPORT_DISABLED";

/**
 * After an attempt was refused before anything left (the vault refused the certificate, or the
 * production origin is not the fixed one), decides in one transaction, under the claim, what the
 * attempt becomes. What the database says, never what the attempt remembers:
 *
 * - `lost`: the claim is gone or the issuance (cancellation) left `processing`; nothing written.
 * - `uncertain`: something was submitted before (`submissions > 0`); it may have reached the
 *   authority, so the operation keeps reconciling and nothing is rejected.
 * - `open`: only for the vault refusal, with no `code`: the policy still allows the transport,
 *   so the refusal is the certificate's own (revoked, replaced, expired) and the attempt waits.
 * - `rejected`: nothing was ever submitted; rejected for good, here, with `code` or, for a closed
 *   policy (variable, list, gate or fiscal production profile), `ISSUANCE_TRANSPORT_DISABLED`.
 */
export const stopIfClosed = internalMutation({
  args: {
    ...claimFields,
    task: v.union(v.literal("issue"), v.literal("cancel")),
    code: v.optional(v.string()),
  },
  returns: v.union(
    v.literal("lost"),
    v.literal("uncertain"),
    v.literal("open"),
    v.literal("rejected"),
  ),
  handler: async (ctx, { task, code, ...claim }) => {
    if (task === "issue") {
      const found = await claimed(ctx, claim);
      if (!found || found.issuance.state !== "processing") return "lost";
      if (found.issuance.submissions > 0) return "uncertain";
      if (code === undefined && (await transportAllowed(ctx, found.issuance, "issue")))
        return "open";
      await rejectIssuance(ctx, found, code ?? TRANSPORT_DISABLED, []);
      return "rejected";
    }
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing") return "lost";
    if (found.cancellation.submissions > 0) return "uncertain";
    if (code === undefined && (await transportAllowed(ctx, found.issuance, "cancel")))
      return "open";
    await rejectCancellation(ctx, found, code ?? TRANSPORT_DISABLED, []);
    return "rejected";
  },
});

export const prepareIssue = internalMutation({
  args: claimFields,
  returns: v.union(v.null(), prepared),
  handler: async (ctx, claim) => {
    const found = await claimed(ctx, claim);
    if (!found) return null;
    const { issuance } = found;
    const dps = await artifactOf(ctx, issuance._id, "dps");
    const nfse = await artifactOf(ctx, issuance._id, "nfse");
    const pick = (row: Doc<"issuanceArtifacts"> | null) =>
      row ? { storageId: row.storageId, sha256: row.sha256, size: row.size } : null;
    return {
      snapshot: issuance.snapshot,
      dpsId: issuance.dpsId,
      series: issuance.series,
      number: issuance.number,
      transport: issuance.transport,
      target: issuance.target,
      allowed: await transportAllowed(ctx, issuance, "issue"),
      state: issuance.state,
      code: issuance.code ?? null,
      submissions: issuance.submissions,
      exchange: issuance.exchange
        ? {
            currency: issuance.exchange.currency,
            rate: issuance.exchange.rate,
            quoteDate: issuance.exchange.quoteDate,
            brlAmount: issuance.exchange.brlAmount,
          }
        : null,
      dps: pick(dps),
      accessKey: issuance.accessKey ?? null,
      nfse: pick(nfse),
    };
  },
});

/**
 * Freezes the PTAX quote once; later attempts reuse it. Returns the BRL value of the service,
 * rounded as the snapshot's exchange rule says (half-up for snapshots frozen before #369).
 */
export const freezeExchange = internalMutation({
  args: {
    ...claimFields,
    rate: v.string(),
    quoteDate: v.string(),
    source: v.union(v.literal("ptax-bcb"), v.literal("simulated")),
  },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { rate, quoteDate, source, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (!found) return null;
    const { issuance } = found;
    if (issuance.exchange) return issuance.exchange.brlAmount;
    const snapshot = JSON.parse(issuance.snapshot) as IssuanceSnapshot;
    const rule = exchangeRuleOf(snapshot);
    if (!rule) return snapshot.amount.value;
    if (!/^\d{1,6}\.\d{6}$/.test(rate) || !/^\d{4}-\d{2}-\d{2}$/.test(quoteDate))
      throw new Error("PTAX_RATE_INVALID");
    const brlAmount = convertToBrl(snapshot.amount.value, rate, rule.rounding);
    await bump(ctx, issuance, {
      exchange: {
        currency: snapshot.amount.currency,
        amount: snapshot.amount.value,
        rate,
        quoteDate,
        brlAmount,
        source,
        frozenAt: Date.now(),
      },
    });
    await issuanceEvent(ctx, issuance, "exchange_frozen", undefined, issuance.operationId);
    return brlAmount;
  },
});

/** The DPS is persisted before the first transmission and never rebuilt afterwards. */
export const saveDps = internalMutation({
  args: { ...claimFields, ...stored.fields, signed: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, { storageId, sha256, size, signed, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (!found || (await artifactOf(ctx, found.issuance._id, "dps"))) return false;
    await ctx.db.insert("issuanceArtifacts", {
      organizationId: found.issuance.organizationId,
      issuanceId: found.issuance._id,
      kind: "dps",
      storageId,
      sha256,
      size,
      signed,
      createdAt: Date.now(),
    });
    await issuanceEvent(ctx, found.issuance, "dps_saved", undefined, found.op._id);
    await trackStoredFile(
      ctx,
      found.issuance.organizationId,
      storageId,
      `issuance:${found.op._id}`,
    );
    return true;
  },
});

/** Durable mark written before each transmission: from here on, only reconciliation repeats it. */
/**
 * Marks a submission right before it leaves, and decides in the same transaction whether it may:
 * the source still authorized, with its key or member, grant and certificate
 * (`executionAllowed`), the transport still allowed (`transportAllowed`) and, for a resend
 * (`submissions > 0`), the production gate on (`productionResendAllowed`). The certificate the
 * worker opened at the start of the attempt is used only after this answer. The answer is never a
 * memory of the attempt:
 *
 * - `submit`: marked; the DPS may be sent.
 * - `lost`: the claim is gone, the issuance left `processing`, or the source lost its authority
 *   and the operation paused with `ACCESS_REVOKED`; nothing marked.
 * - `blocked`: something was submitted before and this send is not allowed now; nothing written,
 *   and the issuance keeps reconciling (`ISSUANCE_RESEND_BLOCKED`).
 * - `rejected`: nothing was ever submitted and the policy closed; rejected for good here.
 */
export const markSubmitted = internalMutation({
  args: claimFields,
  returns: v.union(
    v.literal("submit"),
    v.literal("lost"),
    v.literal("blocked"),
    v.literal("rejected"),
  ),
  handler: async (ctx, claim) => {
    const found = await claimed(ctx, claim);
    if (!found || found.issuance.state !== "processing") return "lost";
    if (!(await executionAllowed(ctx, found.op))) {
      await pauseRevoked(ctx, found.op, found.issuance.submissions > 0);
      return "lost";
    }
    const { issuance } = found;
    const allowed =
      (await transportAllowed(ctx, issuance, "issue")) &&
      (issuance.submissions === 0 || (await productionResendAllowed(ctx, issuance)));
    if (!allowed) {
      if (issuance.submissions > 0) return "blocked";
      await rejectIssuance(ctx, found, TRANSPORT_DISABLED, []);
      return "rejected";
    }
    await bump(ctx, issuance, { submissions: issuance.submissions + 1 });
    await issuanceEvent(ctx, issuance, "submitted", undefined, found.op._id);
    return "submit";
  },
});

/** Keeps the NFS-e the reader refused, once: every reconciliation downloads the same one (#1373). */
export const keepRefusedNfse = internalMutation({
  args: { ...claimFields, nfse: stored },
  returns: v.null(),
  handler: async (ctx, { nfse, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (!found || (await artifactOf(ctx, found.issuance._id, "nfse-refused"))) {
      await ctx.storage.delete(nfse.storageId);
      return null;
    }
    const { op, issuance } = found;
    await ctx.db.insert("issuanceArtifacts", {
      organizationId: issuance.organizationId,
      issuanceId: issuance._id,
      kind: "nfse-refused",
      ...nfse,
      signed: true,
      createdAt: Date.now(),
    });
    await trackStoredFile(ctx, issuance.organizationId, nfse.storageId, `issuance:${op._id}`);
    return null;
  },
});

/** Binds the authorized NFS-e to the issuance; the checkpoint then publishes the document. */
export const recordAuthorization = internalMutation({
  args: {
    ...claimFields,
    ...stored.fields,
    accessKey: v.string(),
    nfseNumber: v.union(v.string(), v.null()),
    recoveredByConsult: v.boolean(),
    /** DANFSe rendered from the same XML; absent when rendering failed (`danfseError`). */
    danfse: v.optional(stored),
    danfseError: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (
    ctx,
    {
      storageId,
      sha256,
      size,
      accessKey,
      nfseNumber,
      recoveredByConsult,
      danfse,
      danfseError,
      ...claim
    },
  ) => {
    const found = await claimed(ctx, claim);
    if (!found || !nfseNationalKeyPattern.test(accessKey)) return false;
    const { issuance } = found;
    if (issuance.accessKey && issuance.accessKey !== accessKey) return false;
    // Idempotent: a repeated call keeps the first XML (and drops the new copy) but still makes
    // sure the issuance carries the key, so the checkpoint can always publish.
    if (await artifactOf(ctx, issuance._id, "nfse")) await ctx.storage.delete(storageId);
    else
      await ctx.db.insert("issuanceArtifacts", {
        organizationId: issuance.organizationId,
        issuanceId: issuance._id,
        kind: "nfse",
        storageId,
        sha256,
        size,
        signed: true,
        createdAt: Date.now(),
      });
    // The first DANFSe stays, like the first XML; a copy from a repeated call is dropped.
    if (await artifactOf(ctx, issuance._id, "danfse")) {
      if (danfse) await ctx.storage.delete(danfse.storageId);
    } else if (danfse) {
      await ctx.db.insert("issuanceArtifacts", {
        organizationId: issuance.organizationId,
        issuanceId: issuance._id,
        kind: "danfse",
        ...danfse,
        signed: false,
        createdAt: Date.now(),
      });
      await issuanceEvent(ctx, issuance, "danfse_saved", undefined, found.op._id);
    } else if (danfseError)
      await issuanceEvent(ctx, issuance, "danfse_failed", danfseError.slice(0, 80), found.op._id);
    await trackStoredFile(ctx, issuance.organizationId, storageId, `issuance:${found.op._id}`);
    if (danfse)
      await trackStoredFile(
        ctx,
        issuance.organizationId,
        danfse.storageId,
        `issuance:${found.op._id}`,
      );
    if (issuance.accessKey !== accessKey)
      await bump(ctx, issuance, {
        accessKey,
        ...(nfseNumber ? { nfseNumber } : {}),
        recoveredByConsult,
      });
    return true;
  },
});

export const rejectIssue = internalMutation({
  args: { ...claimFields, code: v.string(), rejections: v.array(rejectionItem) },
  returns: v.boolean(),
  handler: async (ctx, { code, rejections, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (!found || found.issuance.state !== "processing") return false;
    await rejectIssuance(ctx, found, code, rejections);
    return true;
  },
});
async function rejectIssuance(
  ctx: MutationCtx,
  found: NonNullable<Awaited<ReturnType<typeof claimed>>>,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
) {
  const { issuance } = found;
  await bump(ctx, issuance, {
    state: "rejected",
    code,
    rejections: boundedRejections(rejections),
  });
  await issuanceEvent(ctx, issuance, "rejected", code, found.op._id);
  await settleReversals(ctx, issuance._id, "rejected");
  await recordAudit(ctx, {
    organizationId: issuance.organizationId,
    projectId: issuance.projectId,
    companyId: issuance.companyId,
    environment: issuance.environment,
    actor: "system",
    action: "issuance.rejected",
    target: issuance._id,
    operationId: found.op._id,
    code,
  });
  await issuanceWebhook(ctx, issuance._id, "issuance.rejected", "rejected", found.op._id);
}

const documentOfKey = (ctx: MutationCtx, issuance: Doc<"issuances">, accessKey: string) =>
  ctx.db
    .query("fiscalDocuments")
    .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
      q
        .eq("organizationId", issuance.organizationId)
        .eq("companyId", issuance.companyId)
        .eq("environment", issuance.environment)
        .eq("model", "nfse")
        .eq("fiscalKey", accessKey),
    )
    .unique();
/** A captured note keeps a few originals: the invoice, again in another NSU, and its events. */
const MAX_CAPTURED_ORIGINALS = 100;
/**
 * The document the capture created for this note before the issuance published it (#1346), with
 * the originals that must prove it is the same note. Null when there is none, when the document is
 * already emitted, or when an original did not come from the ADN: `checkpointIssue` refuses that.
 */
async function capturedDocument(ctx: MutationCtx, claim: Claim) {
  const found = await claimed(ctx, claim);
  const accessKey = found?.issuance.accessKey;
  if (!found || found.issuance.state !== "processing" || !accessKey) return null;
  const document = await documentOfKey(ctx, found.issuance, accessKey);
  if (!document || document.direction === "emitted") return null;
  const originals = await ctx.db
    .query("documentArtifacts")
    .withIndex("by_documentId", (q) => q.eq("documentId", document._id))
    .take(MAX_CAPTURED_ORIGINALS + 1);
  if (
    originals.length === 0 ||
    originals.length > MAX_CAPTURED_ORIGINALS ||
    originals.some((row) => row.source !== "distribution-xml")
  )
    return null;
  return { op: found.op, document, originals, accessKey, dpsId: found.issuance.dpsId };
}
export const capturedBefore = internalMutation({
  args: claimFields,
  returns: v.union(v.null(), capturedNote),
  handler: async (ctx, claim) => {
    const captured = await capturedDocument(ctx, claim);
    return (
      captured && {
        documentId: captured.document._id,
        accessKey: captured.accessKey,
        dpsId: captured.dpsId,
        originals: captured.originals.map((row) => ({
          artifactId: row._id,
          source: originalSourceOf(row),
        })),
      }
    );
  },
});
/**
 * The operation's checkpoint over the captured document, once `issuanceWorker.adoptCaptured` read
 * every original and found the note of this issuance: the document becomes emitted in the same
 * transaction that authorizes the issuance, or nothing is written. `artifactIds` are the originals
 * it read: one captured meanwhile was not, and the next recovery reads them all again.
 */
export const adoptCaptured = internalMutation({
  args: { ...claimFields, artifactIds: v.array(v.id("documentArtifacts")) },
  returns: v.boolean(),
  handler: async (ctx, { artifactIds, ...claim }): Promise<boolean> => {
    const captured = await capturedDocument(ctx, claim);
    if (
      !captured ||
      captured.originals.some((row) => !artifactIds.includes(row._id)) ||
      captured.op.stage !== "response" ||
      !(await executionAllowed(ctx, captured.op))
    )
      return false;
    await patchFiscal(
      ctx,
      "fiscalDocuments",
      captured.document._id,
      { direction: "emitted" },
      false,
    );
    const saved: boolean = await ctx.runMutation(internal.operations.checkpoint, claim);
    // Thrown, not returned: the mark above must not outlive a checkpoint that wrote nothing.
    if (!saved) throw new Error("ISSUANCE_CHANGED");
    return true;
  },
});

/**
 * Publishes the authorization: the emitted fiscal document, the usage unit and the history.
 * Runs inside `operations.checkpoint` with the operation's fence; idempotent.
 */
export const checkpointIssue = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, { operationId }) => {
    const issuance = await ctx.db
      .query("issuances")
      .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
      .unique();
    if (!issuance || issuance.state === "authorized") return null;
    if (issuance.state !== "processing" || !issuance.accessKey)
      throw new Error("ISSUANCE_NOT_AUTHORIZED");
    const accessKey = issuance.accessKey;
    const existing = await documentOfKey(ctx, issuance, accessKey);
    // `adoptCaptured` marks one the capture created, after proving that it is this note.
    if (existing && existing.direction !== "emitted") throw new Error("DOCUMENT_CONFLICT");
    const now = Date.now();
    const documentId =
      existing?._id ??
      (await insertFiscal(
        ctx,
        "fiscalDocuments",
        {
          organizationId: issuance.organizationId,
          companyId: issuance.companyId,
          environment: issuance.environment,
          model: "nfse",
          direction: "emitted",
          fiscalKey: accessKey,
          // Without a version until the continuation below publishes the authorized XML.
          completeness: -1,
          listedAt: now,
          createdAt: now,
        },
        false,
      ));
    await bump(ctx, issuance, { state: "authorized", documentId, authorizedAt: now });
    // The same path as the NF-e of #593: the authorized XML becomes an original of the documents
    // (`issued-xml`), sharing the issuance artifact's file (`storageHolders` keeps it while either
    // row holds it), and the import's processing publishes it in `documents/1` (ADR 0018, §5).
    const nfse = await artifactOf(ctx, issuance._id, "nfse");
    if (!nfse) throw new Error("ISSUANCE_NOT_AUTHORIZED");
    const op = (await ctx.db.get("operations", operationId))!;
    const artifactId = await insertIssuedOriginal(ctx, issuance, documentId, nfse, now);
    const processing = await continueOperation(
      ctx,
      op,
      nfseDocumentTask,
      JSON.stringify({ artifactId, processorVersion: PROCESSOR_VERSION }),
      now,
      false,
    );
    await linkOriginal(ctx, artifactId, { processingOperationId: processing });
    // One unit per authorized invoice; replays and reconciliation reuse the same key.
    await recordUsage(
      ctx,
      issuance.organizationId,
      issuance.environment,
      "issuances",
      `issuance:${firstId(issuance)}`,
      1,
      true,
    );
    await issuanceEvent(ctx, issuance, "authorized", undefined, operationId);
    await settleReversals(ctx, issuance._id, "authorized");
    await recordAudit(ctx, {
      organizationId: issuance.organizationId,
      projectId: issuance.projectId,
      companyId: issuance.companyId,
      environment: issuance.environment,
      actor: "system",
      action: "issuance.authorized",
      target: issuance._id,
      operationId,
    });
    await issuanceWebhook(ctx, issuance._id, "issuance.authorized", "authorized", operationId);
    return null;
  },
});

// ---------------------------------------------------------------------------------------------
// Cancellation

const preparedCancel = v.object({
  snapshot: v.string(),
  transport: v.string(),
  target: v.string(),
  allowed: v.boolean(),
  accessKey: v.string(),
  sequence: v.number(),
  reasonCode: v.string(),
  reason: v.string(),
  requestedAt: v.string(),
  state: v.string(),
  code: v.union(v.string(), v.null()),
  submissions: v.number(),
  event: v.union(v.null(), stored),
  /** No retry follows this attempt (`retryOperation` pauses at `maxAttempts`). */
  lastAttempt: v.boolean(),
});

export const prepareCancel = internalMutation({
  args: claimFields,
  returns: v.union(v.null(), preparedCancel),
  handler: async (ctx, claim) => {
    const found = await claimedCancellation(ctx, claim);
    const accessKey = found?.issuance.accessKey;
    if (!found || !accessKey) return null;
    const { cancellation, issuance } = found;
    const event = await artifactOf(ctx, issuance._id, "cancel-request", cancellation._id);
    return {
      snapshot: issuance.snapshot,
      transport: issuance.transport,
      target: issuance.target,
      allowed: await transportAllowed(ctx, issuance, "cancel"),
      accessKey,
      sequence: cancellation.sequence,
      reasonCode: cancellation.reasonCode,
      reason: cancellation.reason,
      requestedAt: cancellation.requestedAt,
      state: cancellation.state,
      code: cancellation.code ?? null,
      submissions: cancellation.submissions,
      event: event ? { storageId: event.storageId, sha256: event.sha256, size: event.size } : null,
      lastAttempt: found.op.attempts >= found.op.maxAttempts,
    };
  },
});

export const saveCancelEvent = internalMutation({
  args: { ...claimFields, ...stored.fields, signed: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, { storageId, sha256, size, signed, ...claim }) => {
    const found = await claimedCancellation(ctx, claim);
    if (
      !found ||
      (await artifactOf(ctx, found.issuance._id, "cancel-request", found.cancellation._id))
    )
      return false;
    await ctx.db.insert("issuanceArtifacts", {
      organizationId: found.issuance.organizationId,
      issuanceId: found.issuance._id,
      cancellationId: found.cancellation._id,
      kind: "cancel-request",
      storageId,
      sha256,
      size,
      signed,
      createdAt: Date.now(),
    });
    await trackStoredFile(
      ctx,
      found.issuance.organizationId,
      storageId,
      `issuance:${found.op._id}`,
    );
    return true;
  },
});

/**
 * Marks a cancellation submission right before it leaves, with the source still authorized and
 * the transport still allowed in the same transaction (the cancellation rule: deployment and
 * list, not the gate). The persisted event is idempotent by its Id, so a resend needs nothing
 * more. Answers as `markSubmitted`.
 */
export const markCancelSubmitted = internalMutation({
  args: claimFields,
  returns: v.union(
    v.literal("submit"),
    v.literal("lost"),
    v.literal("blocked"),
    v.literal("rejected"),
  ),
  handler: async (ctx, claim) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing") return "lost";
    if (!(await executionAllowed(ctx, found.op))) {
      await pauseRevoked(ctx, found.op, found.cancellation.submissions > 0);
      return "lost";
    }
    if (!(await transportAllowed(ctx, found.issuance, "cancel"))) {
      if (found.cancellation.submissions > 0) return "blocked";
      await rejectCancellation(ctx, found, TRANSPORT_DISABLED, []);
      return "rejected";
    }
    await ctx.db.patch("issuanceCancellations", found.cancellation._id, {
      submissions: found.cancellation.submissions + 1,
      updatedAt: Date.now(),
    });
    await issuanceEvent(ctx, found.issuance, "cancel_submitted", undefined, found.op._id);
    return "submit";
  },
});

/** Preserves the registered event of a cancellation, once. */
async function saveCancelEventArtifact(
  ctx: MutationCtx,
  { op, issuance, cancellation }: NonNullable<Awaited<ReturnType<typeof claimedCancellation>>>,
  event: Infer<typeof stored>,
) {
  if (!(await artifactOf(ctx, issuance._id, "cancel-event", cancellation._id)))
    await ctx.db.insert("issuanceArtifacts", {
      organizationId: issuance.organizationId,
      issuanceId: issuance._id,
      cancellationId: cancellation._id,
      kind: "cancel-event",
      ...event,
      signed: true,
      createdAt: Date.now(),
    });
  await trackStoredFile(ctx, issuance.organizationId, event.storageId, `issuance:${op._id}`);
}

export const recordCancelEvent = internalMutation({
  args: {
    ...claimFields,
    event: v.union(v.null(), stored),
    alreadyRegistered: v.boolean(),
    /** Why the event was not read: not served (#1001) or refused by the reader (#1373). */
    unread: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { event, alreadyRegistered, unread, ...claim }) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found) return false;
    const { cancellation, issuance } = found;
    // A repeated call keeps the first XML, and what was said of it.
    const kept = await artifactOf(ctx, issuance._id, "cancel-event", cancellation._id);
    if (event) await saveCancelEventArtifact(ctx, found, event);
    await ctx.db.patch("issuanceCancellations", cancellation._id, {
      ...(event && !kept && unread ? { eventRefused: true } : {}),
      alreadyRegistered,
      updatedAt: Date.now(),
    });
    if (unread) await issuanceEvent(ctx, issuance, "cancel_event_unread", unread, found.op._id);
    return true;
  },
});

export const rejectCancel = internalMutation({
  args: { ...claimFields, code: v.string(), rejections: v.array(rejectionItem) },
  returns: v.boolean(),
  handler: async (ctx, { code, rejections, ...claim }) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing") return false;
    await rejectCancellation(ctx, found, code, rejections);
    return true;
  },
});
async function rejectCancellation(
  ctx: MutationCtx,
  found: NonNullable<Awaited<ReturnType<typeof claimedCancellation>>>,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
) {
  const { cancellation, issuance } = found;
  await ctx.db.patch("issuanceCancellations", cancellation._id, {
    state: "rejected",
    code,
    rejections: boundedRejections(rejections),
    updatedAt: Date.now(),
  });
  await bump(ctx, issuance, {});
  await issuanceEvent(ctx, issuance, "cancel_rejected", code, found.op._id);
  await recordAudit(ctx, {
    organizationId: issuance.organizationId,
    projectId: issuance.projectId,
    companyId: issuance.companyId,
    environment: issuance.environment,
    actor: "system",
    action: "issuance.cancel_rejected",
    target: issuance._id,
    operationId: found.op._id,
    code,
  });
  await issuanceWebhook(
    ctx,
    issuance._id,
    "issuance.cancellation_rejected",
    `cancellation:${cancellation._id}:rejected`,
    found.op._id,
  );
}

export const checkpointCancel = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, { operationId }) => {
    const cancellation = await ctx.db
      .query("issuanceCancellations")
      .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
      .unique();
    if (!cancellation || cancellation.state === "registered") return null;
    if (cancellation.state !== "processing") throw new Error("CANCELLATION_NOT_REGISTERED");
    const issuance = (await ctx.db.get("issuances", cancellation.issuanceId))!;
    const now = Date.now();
    await ctx.db.patch("issuanceCancellations", cancellation._id, {
      state: "registered",
      updatedAt: now,
    });
    await bump(ctx, issuance, { state: "cancelled" });
    // After "evento já registrado" the event comes from the read of the invoice's events
    // (`issuanceWorker.registeredCancelEvent`, #1001). When that read did not serve it, the document
    // says the cancellation is confirmed and unread, and the event is read again later (#1056). So
    // it does with an event the reader refused, which stays only with the issuance until then: as
    // an original of the document, nothing would reopen it (#1373).
    const event = await artifactOf(ctx, issuance._id, "cancel-event", cancellation._id);
    if (event && !cancellation.eventRefused) {
      const op = (await ctx.db.get("operations", operationId))!;
      await publishCancelEvent(ctx, op, issuance, event);
    } else {
      await markCancellationUnread(ctx, issuance, cancellation._id, operationId);
      await scheduleCancelEventRead(ctx, cancellation._id, 0);
    }
    await issuanceEvent(ctx, issuance, "cancelled", undefined, operationId);
    await recordAudit(ctx, {
      organizationId: issuance.organizationId,
      projectId: issuance.projectId,
      companyId: issuance.companyId,
      environment: issuance.environment,
      actor: "system",
      action: "issuance.cancelled",
      target: issuance._id,
      operationId,
    });
    await issuanceWebhook(ctx, issuance._id, "issuance.cancelled", "cancelled", operationId);
    return null;
  },
});

/**
 * The registered event becomes an original of the issued document, as the authorized XML in
 * `checkpointIssue`, and its processing marks the document cancelled (`nfse-status/1`, #986).
 */
async function publishCancelEvent(
  ctx: MutationCtx,
  op: Doc<"operations">,
  issuance: Doc<"issuances">,
  event: Doc<"issuanceArtifacts">,
) {
  if (!issuance.documentId) return;
  const now = Date.now();
  const artifactId = await insertIssuedOriginal(ctx, issuance, issuance.documentId, event, now);
  const processing = await continueOperation(
    ctx,
    op,
    nfseCancelDocumentTask,
    JSON.stringify({ artifactId, processorVersion: PROCESSOR_VERSION }),
    now,
    false,
  );
  await linkOriginal(ctx, artifactId, { processingOperationId: processing });
}

/** The document announces it only once published; before that, its publication already does. */
async function markCancellationUnread(
  ctx: MutationCtx,
  issuance: Doc<"issuances">,
  cancellationId: Id<"issuanceCancellations">,
  operationId: Id<"operations">,
) {
  const document = issuance.documentId
    ? await ctx.db.get("fiscalDocuments", issuance.documentId)
    : null;
  if (!document) return;
  await patchFiscal(ctx, "fiscalDocuments", document._id, { cancellationUnread: true });
  if (document.publishedVersionId)
    await documentEvent(
      ctx,
      document,
      "document.updated",
      `cancellation-unread:${cancellationId}`,
      operationId,
    );
}

async function scheduleCancelEventRead(
  ctx: MutationCtx,
  cancellationId: Id<"issuanceCancellations">,
  round: number,
) {
  const wait = CANCEL_EVENT_READS[round];
  if (wait !== undefined)
    await ctx.scheduler.runAfter(wait, internal.issuanceProcessing.startCancelEventRead, {
      cancellationId,
      round,
    });
}

/**
 * Starts a read when it is due, and not when the last one ended, so it goes with the A1 and the
 * access of now: an A1 renewed in between serves it. A read that cannot go now (no usable A1, the
 * transport closed, the source without access) is skipped, and the next one asks again.
 */
export const startCancelEventRead = internalMutation({
  args: { cancellationId: v.id("issuanceCancellations"), round: v.number() },
  returns: v.null(),
  handler: async (ctx, { cancellationId, round }) => {
    const cancellation = await ctx.db.get("issuanceCancellations", cancellationId);
    const issuance = cancellation ? await ctx.db.get("issuances", cancellation.issuanceId) : null;
    const op = cancellation ? await ctx.db.get("operations", cancellation.operationId) : null;
    if (!cancellation || !issuance || !op || cancellation.state !== "registered") return null;
    if (
      !cancellation.eventRefused &&
      (await artifactOf(ctx, issuance._id, "cancel-event", cancellationId))
    )
      return null;
    const certificate =
      issuance.transport === "simulated"
        ? {}
        : await issuanceCertificate(ctx, issuance, Date.now()).then((found) =>
            "pin" in found ? { certificate: found.pin } : null,
          );
    const parent = certificate ? { ...op, ...certificate } : null;
    if (
      !parent ||
      !(await transportAllowed(ctx, issuance, "cancel")) ||
      !(await executionAllowed(ctx, parent))
    )
      await scheduleCancelEventRead(ctx, cancellationId, round + 1);
    else
      await continueOperation(
        ctx,
        parent,
        cancelEventTask,
        JSON.stringify({ cancellationId, round }),
      );
    return null;
  },
});

async function claimedCancelEventRead(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  const read = op ? await cancelEventReadOf(ctx, op) : null;
  return op && read ? { op, ...read } : null;
}

export const prepareCancelEventRead = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({
      accessKey: v.string(),
      transport: v.string(),
      target: v.string(),
      sefinApi: v.union(v.literal("v2"), v.null()),
      allowed: v.boolean(),
      /** The event already preserved: it is read again from here, never asked for again. */
      saved: v.union(v.null(), stored),
      lastAttempt: v.boolean(),
    }),
  ),
  handler: async (ctx, claim) => {
    const found = await claimedCancelEventRead(ctx, claim);
    const accessKey = found?.issuance.accessKey;
    if (!found || !accessKey) return null;
    const { op, issuance, cancellation } = found;
    const event = await artifactOf(ctx, issuance._id, "cancel-event", cancellation._id);
    return {
      accessKey,
      transport: issuance.transport,
      target: issuance.target,
      sefinApi: sefinApiOf(issuance.snapshot) ?? null,
      allowed: await transportAllowed(ctx, issuance, "cancel"),
      saved: event ? { storageId: event.storageId, sha256: event.sha256, size: event.size } : null,
      lastAttempt: op.attempts >= op.maxAttempts,
    };
  },
});

export const saveReadCancelEvent = internalMutation({
  args: { ...claimFields, event: stored },
  returns: v.boolean(),
  handler: async (ctx, { event, ...claim }) => {
    const found = await claimedCancelEventRead(ctx, claim);
    if (!found) return false;
    await saveCancelEventArtifact(ctx, found, event);
    return true;
  },
});

export const checkpointCancelEvent = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, { operationId, response }) => {
    const op = await ctx.db.get("operations", operationId);
    const read = op ? await cancelEventReadOf(ctx, op) : null;
    if (!op || !read) return null;
    const { issuance, cancellation, round } = read;
    const event = await artifactOf(ctx, issuance._id, "cancel-event", cancellation._id);
    const { unread } = JSON.parse(response) as { unread: string | null };
    if (event && !unread) {
      // The backfill may ask for a read while a scheduled one runs (#1373): only one publishes.
      const documentId = issuance.documentId;
      const originals = documentId
        ? await ctx.db
            .query("documentArtifacts")
            .withIndex("by_documentId", (q) => q.eq("documentId", documentId))
            .take(MAX_CAPTURED_ORIGINALS)
        : [];
      if (originals.some((row) => row.source === "issued-xml" && row.sha256 === event.sha256))
        return null;
      if (cancellation.eventRefused)
        await ctx.db.patch("issuanceCancellations", cancellation._id, { eventRefused: undefined });
      await publishCancelEvent(ctx, op, issuance, event);
      await bump(ctx, issuance, {});
      await issuanceEvent(ctx, issuance, "cancel_event_read", undefined, operationId);
      return null;
    }
    if (event && !cancellation.eventRefused)
      await ctx.db.patch("issuanceCancellations", cancellation._id, { eventRefused: true });
    await issuanceEvent(ctx, issuance, "cancel_event_unread", unread ?? undefined, operationId);
    await scheduleCancelEventRead(ctx, cancellation._id, round + 1);
    return null;
  },
});
