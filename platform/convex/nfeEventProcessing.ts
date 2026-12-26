import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { trackStoredFile } from "./lib/capacityCore";
import { originalId } from "./lib/coldArchiveOrigin";
import { boundedRejections } from "./lib/issuanceCore";
import { PROCESSOR_VERSION } from "./lib/importValues";
import { nfeIssuanceEvent, nfeTransportServed, type NfeSnapshot } from "./lib/nfeIssuanceCore";
import {
  nfeCancelDocumentTask,
  nfeEventHold,
  nfeProtocolFields,
  rejectionItem,
} from "./lib/nfeIssuanceValues";
import { recordAudit } from "./lib/operationalAudit";
import {
  abandonBeforeEffect,
  activeClaim,
  continueOperation,
  executionAllowed,
  type Claim,
} from "./lib/operationCore";
import { claimFields } from "./lib/operationValues";
import { insertOriginal, linkOriginal } from "./lib/originalStore";
import { emitEvent } from "./lib/webhookOutbox";
import { coveredIssuances } from "./lib/nfeEventCore";

/**
 * Fenced writes of the cancellation and voiding workers (#595), as `nfeIssuanceProcessing` is for
 * the authorization. Every function checks the active claim before writing; the checkpoints run
 * inside `operations.checkpoint`. A request leaves `processing` only from a persisted answer: the
 * authority's protocol (then the checkpoint) or a definitive rejection.
 */

type Webhook =
  | "nfe_issuance.cancelled"
  | "nfe_issuance.cancellation_rejected"
  | "nfe_issuance.voided"
  | "nfe_issuance.voiding_rejected";

/**
 * Webhook of a persisted transition, to the project that requested the issuance. The logical key
 * names the request, so a second rejected cancellation is a new event and a replayed checkpoint
 * reuses the first. `current` is the row after its `bump`, not read again: a range carries up to
 * 20 snapshots of 256 KiB, the patch already reads each one a second time, and the transaction
 * reads at most 16 MiB (#1412).
 */
async function webhook(
  ctx: MutationCtx,
  current: Doc<"nfeIssuances">,
  type: Webhook,
  logicalKey: string,
  operationId: Id<"operations">,
) {
  await emitEvent(ctx, {
    organizationId: current.organizationId,
    projectId: current.projectId,
    companyId: current.companyId,
    environment: current.environment,
    logicalKey,
    type,
    resourceType: "nfe_issuance",
    resourceId: current._id,
    ...originalId(current),
    resourceVersion: current.version,
    operationIds: [operationId],
  });
}
/** Writes the transition and returns the row as it is now. */
async function bump(
  ctx: MutationCtx,
  issuance: Doc<"nfeIssuances">,
  fields: Partial<Doc<"nfeIssuances">>,
) {
  const next = { ...fields, version: issuance.version + 1, updatedAt: Date.now() };
  await ctx.db.patch("nfeIssuances", issuance._id, next);
  return { ...issuance, ...next };
}
const scopeOf = (row: Doc<"nfeIssuances"> | Doc<"nfeVoidings">) => ({
  organizationId: row.organizationId,
  projectId: row.projectId,
  companyId: row.companyId,
  environment: row.environment,
});
/**
 * Whether the deployment still serves the transport frozen at acceptance (`nfeTransportServed`):
 * the simulator always in the sandbox, the homologation only while the company is listed.
 */
function transportAllowed(
  row: { environment: Doc<"nfeIssuances">["environment"]; companyId: Id<"companies"> },
  transport: string,
) {
  return nfeTransportServed({ ...row, transport: transport as Doc<"nfeIssuances">["transport"] });
}

const stored = v.object({ storageId: v.id("_storage"), sha256: v.string(), size: v.number() });
const pick = (row: Doc<"nfeIssuanceArtifacts"> | null) =>
  row ? { storageId: row.storageId, sha256: row.sha256, size: row.size } : null;
const submitAnswer = v.union(
  v.literal("submit"),
  v.literal("lost"),
  v.literal("blocked"),
  v.literal("rejected"),
);

// ---------------------------------------------------------------------------------------------
// Cancellation

async function claimedCancellation(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  if (!op) return null;
  const cancellation = await ctx.db
    .query("nfeCancellations")
    .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
    .unique();
  const issuance = cancellation
    ? await ctx.db.get("nfeIssuances", cancellation.nfeIssuanceId)
    : null;
  return cancellation && issuance ? { op, cancellation, issuance } : null;
}
export type FoundCancellation = {
  op: Doc<"operations">;
  cancellation: Doc<"nfeCancellations">;
  issuance: Doc<"nfeIssuances">;
};
type Release = NonNullable<Doc<"nfeCancellations">["release"]>;
async function cancelEventOf(ctx: MutationCtx, cancellation: Doc<"nfeCancellations">) {
  // By the request: an earlier, rejected request's event has the same Id (nSeqEvento 1).
  return (
    (
      await ctx.db
        .query("nfeIssuanceArtifacts")
        .withIndex("by_nfeIssuanceId_and_kind", (q) =>
          q.eq("nfeIssuanceId", cancellation.nfeIssuanceId).eq("kind", "cancel-event"),
        )
        .take(100)
    ).find((row) => row.cancellationId === cancellation._id) ?? null
  );
}

export const prepareCancel = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({
      state: v.string(),
      code: v.union(v.string(), v.null()),
      decided: v.boolean(),
      transport: v.string(),
      allowed: v.boolean(),
      submissions: v.number(),
      leaseUntil: v.number(),
      issuerState: v.string(),
      number: v.number(),
      accessKey: v.string(),
      cnpj: v.string(),
      requestedAt: v.string(),
      protocolNumber: v.string(),
      justification: v.string(),
      digest: v.union(v.string(), v.null()),
      event: v.union(v.null(), stored),
    }),
  ),
  handler: async (ctx, claim) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found) return null;
    const { cancellation, issuance } = found;
    const request = (JSON.parse(issuance.snapshot) as NfeSnapshot).request;
    return {
      state: cancellation.state,
      code: cancellation.code ?? null,
      decided: cancellation.protocol !== undefined,
      transport: issuance.transport,
      allowed: transportAllowed(issuance, issuance.transport),
      submissions: cancellation.submissions,
      leaseUntil: found.op.leaseUntil,
      issuerState: request.issuer.address.state,
      number: issuance.number,
      accessKey: issuance.accessKey ?? "",
      cnpj: request.issuer.cnpj,
      requestedAt: cancellation.requestedAt,
      protocolNumber: issuance.protocol?.number ?? "",
      justification: cancellation.justification,
      digest: cancellation.digest ?? null,
      event: pick(await cancelEventOf(ctx, cancellation)),
    };
  },
});

/** The signed event and its digest, persisted before the first submission and never rebuilt. */
export const saveCancelEvent = internalMutation({
  args: { ...claimFields, ...stored.fields, digest: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { storageId, sha256, size, digest, ...claim }) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing" || found.cancellation.digest)
      return false;
    if (await cancelEventOf(ctx, found.cancellation)) return false;
    await ctx.db.insert("nfeIssuanceArtifacts", {
      organizationId: found.issuance.organizationId,
      nfeIssuanceId: found.issuance._id,
      cancellationId: found.cancellation._id,
      kind: "cancel-event",
      storageId,
      sha256,
      size,
      createdAt: Date.now(),
    });
    await ctx.db.patch("nfeCancellations", found.cancellation._id, {
      digest,
      updatedAt: Date.now(),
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
 * Marks a submission right before it leaves, with the source still authorized and the transport
 * still served in the same transaction. Answers as `nfeIssuanceProcessing.markSubmitted`.
 */
export const markCancelSubmitted = internalMutation({
  args: claimFields,
  returns: submitAnswer,
  handler: async (ctx, claim) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing" || found.cancellation.protocol)
      return "lost";
    const { cancellation, issuance, op } = found;
    if (!(await executionAllowed(ctx, op))) {
      await abandonBeforeEffect(ctx, op, "ACCESS_REVOKED", {
        uncertain: cancellation.submissions > 0,
      });
      return "lost";
    }
    if (!transportAllowed(issuance, issuance.transport)) {
      if (cancellation.submissions > 0) return "blocked";
      await rejectCancellation(ctx, found, "NFE_TRANSPORT_DISABLED", []);
      return "rejected";
    }
    await ctx.db.patch("nfeCancellations", cancellation._id, {
      submissions: cancellation.submissions + 1,
      updatedAt: Date.now(),
    });
    await nfeIssuanceEvent(ctx, issuance, "cancel_submitted", undefined, op._id);
    return "submit";
  },
});

/**
 * The registration, bound to the request: the `procEventoNFe` built from the stored event and the
 * authority's `retEvento`, matched by the worker. It becomes an original of the documents
 * (`issued-xml`), which the checkpoint sends through the import's processing, as the
 * authorization's `nfeProc`. Idempotent: a repeated call keeps the first and drops the copy.
 */
export const recordCancelProtocol = internalMutation({
  args: {
    ...claimFields,
    ...stored.fields,
    protocol: nfeProtocolFields,
    recoveredByConsult: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, { storageId, sha256, size, protocol, recoveredByConsult, ...claim }) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing") return false;
    const { cancellation, issuance, op } = found;
    if (cancellation.protocol) {
      await ctx.storage.delete(storageId);
      return true;
    }
    await trackStoredFile(ctx, issuance.organizationId, storageId, `issuance:${op._id}`);
    const documentArtifactId = await insertOriginal(ctx, {
      ...scopeOf(issuance),
      source: "issued-xml",
      storageId,
      sha256,
      size,
      importedAt: Date.now(),
    });
    await ctx.db.patch("nfeCancellations", cancellation._id, {
      protocol,
      recoveredByConsult,
      documentArtifactId,
      updatedAt: Date.now(),
    });
    return true;
  },
});

/**
 * The answer that holds the request (#919), kept for the person who may end the hold. The latest
 * one wins; a later protocol still registers the request as usual.
 */
const holdArgs = {
  ...claimFields,
  code: nfeEventHold.fields.code,
  rejections: v.array(rejectionItem),
};
export const holdCancel = internalMutation({
  args: holdArgs,
  returns: v.null(),
  handler: async (ctx, { code, rejections, ...claim }) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing" || found.cancellation.protocol)
      return null;
    await ctx.db.patch("nfeCancellations", found.cancellation._id, {
      hold: { code, rejections: boundedRejections(rejections), at: Date.now() },
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const rejectCancel = internalMutation({
  args: { ...claimFields, code: v.string(), rejections: v.array(rejectionItem) },
  returns: v.boolean(),
  handler: async (ctx, { code, rejections, ...claim }) => {
    const found = await claimedCancellation(ctx, claim);
    if (!found || found.cancellation.state !== "processing" || found.cancellation.protocol)
      return false;
    await rejectCancellation(ctx, found, code, rejections);
    return true;
  },
});
/**
 * The invoice stays authorized; a new request may follow. With `release`, a person ended a hold
 * (#919): the same closing, with their decision kept on the request and in the audit.
 */
export async function rejectCancellation(
  ctx: MutationCtx,
  found: FoundCancellation,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
  release?: Release,
) {
  const { cancellation, issuance, op } = found;
  await ctx.db.patch("nfeCancellations", cancellation._id, {
    state: "rejected",
    code,
    rejections: boundedRejections(rejections),
    ...(release ? { release } : {}),
    updatedAt: Date.now(),
  });
  const current = await bump(ctx, issuance, {});
  await nfeIssuanceEvent(
    ctx,
    issuance,
    release ? "cancel_released" : "cancel_rejected",
    code,
    op._id,
  );
  await recordAudit(ctx, {
    ...scopeOf(issuance),
    actor: release?.actor ?? "system",
    action: release ? "nfe_issuance.cancel_released" : "nfe_issuance.cancel_rejected",
    target: issuance._id,
    operationId: op._id,
    // The audit keeps no free text: the reason held; the evidence stays on the request.
    code: release?.heldCode ?? code,
  });
  await webhook(
    ctx,
    current,
    "nfe_issuance.cancellation_rejected",
    `nfe-cancellation:${cancellation._id}:rejected`,
    op._id,
  );
}

/**
 * Publishes the registration recorded by `recordCancelProtocol`: the request `registered`, the
 * issuance `cancelled`, the history, the webhook, and the processing of the `procEventoNFe` into
 * the documents (`nfe.cancel_document`, under `nfe:cancel`), which marks the document cancelled
 * by the same reducer as an imported event. Inside `operations.checkpoint`; idempotent.
 */
export const checkpointCancel = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, { operationId }) => {
    const cancellation = await ctx.db
      .query("nfeCancellations")
      .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
      .unique();
    if (!cancellation || cancellation.state === "registered") return null;
    if (
      cancellation.state !== "processing" ||
      !cancellation.protocol ||
      !cancellation.documentArtifactId
    )
      throw new Error("NFE_CANCELLATION_NOT_REGISTERED");
    const issuance = (await ctx.db.get("nfeIssuances", cancellation.nfeIssuanceId))!;
    const op = (await ctx.db.get("operations", operationId))!;
    await ctx.db.patch("nfeCancellations", cancellation._id, {
      state: "registered",
      updatedAt: Date.now(),
    });
    const current = await bump(ctx, issuance, { state: "cancelled" });
    const processing = await continueOperation(
      ctx,
      op,
      nfeCancelDocumentTask,
      JSON.stringify({
        artifactId: cancellation.documentArtifactId,
        processorVersion: PROCESSOR_VERSION,
      }),
      Date.now(),
      false,
    );
    await linkOriginal(ctx, cancellation.documentArtifactId, { processingOperationId: processing });
    await nfeIssuanceEvent(ctx, issuance, "cancelled", undefined, operationId);
    await recordAudit(ctx, {
      ...scopeOf(issuance),
      actor: "system",
      action: "nfe_issuance.cancelled",
      target: issuance._id,
      operationId,
    });
    await webhook(
      ctx,
      current,
      "nfe_issuance.cancelled",
      `nfe-issuance:${issuance._id}:cancelled`,
      operationId,
    );
    return null;
  },
});

// ---------------------------------------------------------------------------------------------
// Voiding

async function claimedVoiding(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  if (!op) return null;
  const voiding = await ctx.db
    .query("nfeVoidings")
    .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
    .unique();
  return voiding ? { op, voiding } : null;
}
export type FoundVoiding = { op: Doc<"operations">; voiding: Doc<"nfeVoidings"> };
async function voidArtifactOf(
  ctx: MutationCtx,
  voidingId: Id<"nfeVoidings">,
  kind: "void-request" | "void-proc",
) {
  return (
    (
      await ctx.db
        .query("nfeIssuanceArtifacts")
        .withIndex("by_voidingId", (q) => q.eq("voidingId", voidingId))
        .take(10)
    ).find((row) => row.kind === kind) ?? null
  );
}

export const prepareVoid = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({
      state: v.string(),
      code: v.union(v.string(), v.null()),
      decided: v.boolean(),
      transport: v.string(),
      allowed: v.boolean(),
      submissions: v.number(),
      leaseUntil: v.number(),
      issuerState: v.string(),
      request: v.object({
        state: v.string(),
        year: v.string(),
        cnpj: v.string(),
        series: v.string(),
        first: v.number(),
        last: v.number(),
        justification: v.string(),
      }),
      stored: v.union(v.null(), stored),
    }),
  ),
  handler: async (ctx, claim) => {
    const found = await claimedVoiding(ctx, claim);
    if (!found) return null;
    const { voiding } = found;
    const covered = await coveredIssuances(ctx, voiding);
    const first = covered[0] ?? null;
    // Every covered issuance shares issuer and transport (`voidableRange`).
    const request = first ? (JSON.parse(first.snapshot) as NfeSnapshot).request : null;
    const transport = first?.transport ?? "";
    return {
      state: voiding.state,
      code: voiding.code ?? null,
      decided: voiding.protocol !== undefined,
      transport,
      allowed:
        first !== null &&
        covered.length === voiding.last - voiding.first + 1 &&
        transportAllowed(voiding, transport),
      submissions: voiding.submissions,
      leaseUntil: found.op.leaseUntil,
      issuerState: request?.issuer.address.state ?? "",
      request: {
        state: request?.issuer.address.cityCode.slice(0, 2) ?? "",
        year: voiding.year,
        cnpj: request?.issuer.cnpj ?? "",
        series: voiding.series,
        first: voiding.first,
        last: voiding.last,
        justification: voiding.justification,
      },
      stored: pick(await voidArtifactOf(ctx, voiding._id, "void-request")),
    };
  },
});

/** The signed `inutNFe`, kept on the lowest covered issuance and never rebuilt. */
export const saveVoidRequest = internalMutation({
  args: { ...claimFields, ...stored.fields, rangeId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { storageId, sha256, size, rangeId, ...claim }) => {
    const found = await claimedVoiding(ctx, claim);
    if (!found || found.voiding.state !== "processing" || found.voiding.rangeId) return false;
    if (await voidArtifactOf(ctx, found.voiding._id, "void-request")) return false;
    const [holder] = await coveredIssuances(ctx, found.voiding);
    if (!holder) return false;
    await ctx.db.insert("nfeIssuanceArtifacts", {
      organizationId: found.voiding.organizationId,
      nfeIssuanceId: holder._id,
      voidingId: found.voiding._id,
      kind: "void-request",
      storageId,
      sha256,
      size,
      createdAt: Date.now(),
    });
    await ctx.db.patch("nfeVoidings", found.voiding._id, { rangeId, updatedAt: Date.now() });
    await trackStoredFile(ctx, found.voiding.organizationId, storageId, `issuance:${found.op._id}`);
    return true;
  },
});

export const markVoidSubmitted = internalMutation({
  args: claimFields,
  returns: submitAnswer,
  handler: async (ctx, claim) => {
    const found = await claimedVoiding(ctx, claim);
    if (!found || found.voiding.state !== "processing" || found.voiding.protocol) return "lost";
    const { voiding, op } = found;
    if (!(await executionAllowed(ctx, op))) {
      await abandonBeforeEffect(ctx, op, "ACCESS_REVOKED", { uncertain: voiding.submissions > 0 });
      return "lost";
    }
    const covered = await coveredIssuances(ctx, voiding);
    const first = covered[0];
    if (!first || !transportAllowed(voiding, first.transport)) {
      if (voiding.submissions > 0) return "blocked";
      await rejectVoiding(ctx, found, "NFE_TRANSPORT_DISABLED", [], undefined, covered);
      return "rejected";
    }
    await ctx.db.patch("nfeVoidings", voiding._id, {
      submissions: voiding.submissions + 1,
      updatedAt: Date.now(),
    });
    for (const issuance of covered)
      await nfeIssuanceEvent(ctx, issuance, "void_submitted", undefined, op._id);
    return "submit";
  },
});

/** The homologation: the `ProcInutNFe` (on the same issuance as the request) and its protocol. */
export const recordVoidProtocol = internalMutation({
  args: { ...claimFields, ...stored.fields, protocol: nfeProtocolFields, duplicate: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, { storageId, sha256, size, protocol, duplicate, ...claim }) => {
    const found = await claimedVoiding(ctx, claim);
    if (!found || found.voiding.state !== "processing") return false;
    const { voiding, op } = found;
    const request = await voidArtifactOf(ctx, voiding._id, "void-request");
    if (voiding.protocol || !request) {
      await ctx.storage.delete(storageId);
      return voiding.protocol !== undefined;
    }
    await ctx.db.insert("nfeIssuanceArtifacts", {
      organizationId: voiding.organizationId,
      nfeIssuanceId: request.nfeIssuanceId,
      voidingId: voiding._id,
      kind: "void-proc",
      storageId,
      sha256,
      size,
      createdAt: Date.now(),
    });
    await trackStoredFile(ctx, voiding.organizationId, storageId, `issuance:${op._id}`);
    await ctx.db.patch("nfeVoidings", voiding._id, { protocol, duplicate, updatedAt: Date.now() });
    return true;
  },
});

export const holdVoid = internalMutation({
  args: holdArgs,
  returns: v.null(),
  handler: async (ctx, { code, rejections, ...claim }) => {
    const found = await claimedVoiding(ctx, claim);
    if (!found || found.voiding.state !== "processing" || found.voiding.protocol) return null;
    await ctx.db.patch("nfeVoidings", found.voiding._id, {
      hold: { code, rejections: boundedRejections(rejections), at: Date.now() },
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const rejectVoid = internalMutation({
  args: { ...claimFields, code: v.string(), rejections: v.array(rejectionItem) },
  returns: v.boolean(),
  handler: async (ctx, { code, rejections, ...claim }) => {
    const found = await claimedVoiding(ctx, claim);
    if (!found || found.voiding.state !== "processing" || found.voiding.protocol) return false;
    await rejectVoiding(ctx, found, code, rejections);
    return true;
  },
});
/**
 * Nothing was voided here: the numbers are freed for another request and stay `rejected`. With
 * `release`, a person ended a hold (#919), as in `rejectCancellation`. `held` are the covered
 * issuances, when the caller already read them.
 */
export async function rejectVoiding(
  ctx: MutationCtx,
  found: FoundVoiding,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
  release?: Release,
  held?: Array<Doc<"nfeIssuances">>,
) {
  const { voiding, op } = found;
  const covered = held ?? (await coveredIssuances(ctx, voiding));
  await ctx.db.patch("nfeVoidings", voiding._id, {
    state: "rejected",
    code,
    rejections: boundedRejections(rejections),
    ...(release ? { release } : {}),
    updatedAt: Date.now(),
  });
  for (const issuance of covered) {
    const current = await bump(ctx, issuance, { voidingId: undefined });
    await nfeIssuanceEvent(
      ctx,
      issuance,
      release ? "void_released" : "void_rejected",
      code,
      op._id,
    );
    await webhook(
      ctx,
      current,
      "nfe_issuance.voiding_rejected",
      `nfe-voiding:${voiding._id}:rejected:${issuance._id}`,
      op._id,
    );
  }
  await recordAudit(ctx, {
    ...scopeOf(voiding),
    actor: release?.actor ?? "system",
    action: release ? "nfe_voiding.released" : "nfe_voiding.rejected",
    target: voiding._id,
    operationId: op._id,
    // The audit keeps no free text: the reason held; the evidence stays on the request.
    code: release?.heldCode ?? code,
  });
}

/**
 * Publishes the homologation recorded by `recordVoidProtocol`: the request `registered` and every
 * covered issuance `voided`, each with its history and its webhook to its own project. Inside
 * `operations.checkpoint`; idempotent.
 */
export const checkpointVoid = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, { operationId }) => {
    const voiding = await ctx.db
      .query("nfeVoidings")
      .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
      .unique();
    if (!voiding || voiding.state === "registered") return null;
    if (voiding.state !== "processing" || !voiding.protocol)
      throw new Error("NFE_VOIDING_NOT_REGISTERED");
    await ctx.db.patch("nfeVoidings", voiding._id, { state: "registered", updatedAt: Date.now() });
    for (const issuance of await coveredIssuances(ctx, voiding)) {
      if (issuance.state !== "rejected") continue;
      const current = await bump(ctx, issuance, { state: "voided" });
      await nfeIssuanceEvent(ctx, issuance, "voided", undefined, operationId);
      await webhook(
        ctx,
        current,
        "nfe_issuance.voided",
        `nfe-issuance:${issuance._id}:voided`,
        operationId,
      );
    }
    await recordAudit(ctx, {
      ...scopeOf(voiding),
      actor: "system",
      action: "nfe_voiding.registered",
      target: voiding._id,
      operationId,
    });
    return null;
  },
});
