import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { trackStoredFile } from "./lib/capacityCore";
import { firstId, originalId } from "./lib/coldArchiveOrigin";
import { boundedRejections } from "./lib/issuanceCore";
import { PROCESSOR_VERSION } from "./lib/importValues";
import { nfeIssuanceEvent, nfeTransportServed } from "./lib/nfeIssuanceCore";
import {
  nfeDocumentTask,
  nfeProtocolFields,
  nfeResendRejection,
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
import { recordUsage } from "./lib/usageCore";
import { emitEvent } from "./lib/webhookOutbox";

/**
 * Fenced writes of the NF-e issuance worker (ADR 0016, §4 and §5). Every function checks the
 * active claim before writing, so a stale attempt never overwrites the current one; the
 * checkpoint runs inside `operations.checkpoint`, under the fence. The state leaves `processing`
 * only from a persisted answer: the protocol (`recordProtocol`, then the checkpoint) or a
 * definitive rejection (`rejectIssue`).
 */

async function claimed(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  if (!op) return null;
  const issuance = await ctx.db
    .query("nfeIssuances")
    .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
    .unique();
  return issuance ? { op, issuance } : null;
}
async function artifactOf(
  ctx: MutationCtx,
  issuanceId: Id<"nfeIssuances">,
  kind: Doc<"nfeIssuanceArtifacts">["kind"],
) {
  return ctx.db
    .query("nfeIssuanceArtifacts")
    .withIndex("by_nfeIssuanceId_and_kind", (q) =>
      q.eq("nfeIssuanceId", issuanceId).eq("kind", kind),
    )
    .first();
}
async function bump(
  ctx: MutationCtx,
  issuance: Doc<"nfeIssuances">,
  fields: Partial<Doc<"nfeIssuances">>,
) {
  await ctx.db.patch("nfeIssuances", issuance._id, {
    ...fields,
    version: issuance.version + 1,
    updatedAt: Date.now(),
  });
}
/** Whether the deployment still serves the transport frozen at acceptance. */
const transportAllowed = (issuance: Doc<"nfeIssuances">) => nfeTransportServed(issuance);
/**
 * Webhook of a persisted transition, in the same transaction. The logical key makes a replayed
 * checkpoint reuse the first event; only the project that requested the issuance receives it.
 */
async function nfeWebhook(
  ctx: MutationCtx,
  issuanceId: Id<"nfeIssuances">,
  type: "nfe_issuance.authorized" | "nfe_issuance.rejected" | "nfe_issuance.denied",
  operationId: Id<"operations">,
) {
  const current = (await ctx.db.get("nfeIssuances", issuanceId))!;
  await emitEvent(ctx, {
    organizationId: current.organizationId,
    projectId: current.projectId,
    companyId: current.companyId,
    environment: current.environment,
    logicalKey: `nfe-issuance:${current._id}:${type}`,
    type,
    resourceType: "nfe_issuance",
    resourceId: current._id,
    ...originalId(current),
    resourceVersion: current.version,
    operationIds: [operationId],
  });
}
const scopeOfRow = (issuance: Doc<"nfeIssuances">) => ({
  organizationId: issuance.organizationId,
  projectId: issuance.projectId,
  companyId: issuance.companyId,
  environment: issuance.environment,
});

const stored = v.object({ storageId: v.id("_storage"), sha256: v.string(), size: v.number() });
const pick = (row: Doc<"nfeIssuanceArtifacts"> | null) =>
  row ? { storageId: row.storageId, sha256: row.sha256, size: row.size } : null;

export const prepareIssue = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({
      snapshot: v.string(),
      transport: v.string(),
      allowed: v.boolean(),
      state: v.string(),
      code: v.union(v.string(), v.null()),
      submissions: v.number(),
      accessKey: v.union(v.string(), v.null()),
      digest: v.union(v.string(), v.null()),
      receipt: v.union(v.string(), v.null()),
      resendRejection: v.union(nfeResendRejection, v.null()),
      number: v.number(),
      outcome: v.union(v.literal("authorized"), v.literal("denied"), v.null()),
      nfe: v.union(v.null(), stored),
      leaseUntil: v.number(),
    }),
  ),
  handler: async (ctx, claim) => {
    const found = await claimed(ctx, claim);
    if (!found) return null;
    const { issuance } = found;
    return {
      // The claim's end: no call to the authority may outlive it.
      leaseUntil: found.op.leaseUntil,
      snapshot: issuance.snapshot,
      transport: issuance.transport,
      allowed: transportAllowed(issuance),
      state: issuance.state,
      code: issuance.code ?? null,
      submissions: issuance.submissions,
      accessKey: issuance.accessKey ?? null,
      digest: issuance.digest ?? null,
      receipt: issuance.receipt ?? null,
      resendRejection: issuance.resendRejection ?? null,
      number: issuance.number,
      outcome: issuance.outcome ?? null,
      nfe: pick(await artifactOf(ctx, issuance._id, "nfe")),
    };
  },
});

/**
 * The signed NFe, its access key and digest, persisted before the first submission and never
 * rebuilt afterwards (ADR 0016, §4). A second call finds the first and refuses.
 */
export const saveNfe = internalMutation({
  args: { ...claimFields, ...stored.fields, accessKey: v.string(), digest: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { storageId, sha256, size, accessKey, digest, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (!found || found.issuance.state !== "processing" || found.issuance.accessKey) return false;
    if (await artifactOf(ctx, found.issuance._id, "nfe")) return false;
    await ctx.db.insert("nfeIssuanceArtifacts", {
      organizationId: found.issuance.organizationId,
      nfeIssuanceId: found.issuance._id,
      kind: "nfe",
      storageId,
      sha256,
      size,
      createdAt: Date.now(),
    });
    await bump(ctx, found.issuance, { accessKey, digest });
    await nfeIssuanceEvent(ctx, found.issuance, "nfe_saved", undefined, found.op._id);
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
 * Marks a submission right before it leaves, and decides in the same transaction whether it may:
 * the source still authorized (`executionAllowed`) and the transport still served. `submit`:
 * marked. `lost`: claim gone, issuance decided, or the source lost its authority (the operation
 * paused). `blocked`: a resend not allowed now; the issuance keeps reconciling. `rejected`:
 * nothing was ever submitted and the transport closed; rejected here.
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
    if (!found || found.issuance.state !== "processing" || found.issuance.outcome) return "lost";
    const { issuance, op } = found;
    if (issuance.resendRejection) return "blocked";
    if (!(await executionAllowed(ctx, op))) {
      await abandonBeforeEffect(ctx, op, "ACCESS_REVOKED", { uncertain: issuance.submissions > 0 });
      return "lost";
    }
    if (!transportAllowed(issuance)) {
      if (issuance.submissions > 0) return "blocked";
      await rejectIssuance(ctx, found, "NFE_TRANSPORT_DISABLED", []);
      return "rejected";
    }
    await bump(ctx, issuance, { submissions: issuance.submissions + 1 });
    await nfeIssuanceEvent(ctx, issuance, "submitted", undefined, op._id);
    return "submit";
  },
});

/**
 * The `nRec` of a batch the authority took with a receipt (cStat 103), so the next attempt asks
 * the receipt before the key. Only after a submission of this issuance, under the claim.
 */
export const saveReceipt = internalMutation({
  args: { ...claimFields, receipt: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { receipt, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (
      !found ||
      found.issuance.state !== "processing" ||
      found.issuance.outcome ||
      found.issuance.submissions < 1 ||
      !/^\d{15}$/.test(receipt)
    )
      return false;
    await bump(ctx, found.issuance, { receipt });
    return true;
  },
});

/**
 * Keeps the rejection of a resend before the key is consulted (#1405), so an attempt that stops
 * right here is never followed by another submission. The first one stays: its instant is what
 * the confirmation counts from. `null`: not saved, the claim moved or the issuance was decided.
 */
export const holdResendRejection = internalMutation({
  args: { ...claimFields, rejection: rejectionItem },
  returns: v.union(nfeResendRejection, v.null()),
  handler: async (ctx, { rejection, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (
      !found ||
      found.issuance.state !== "processing" ||
      found.issuance.outcome ||
      found.issuance.submissions < 2
    )
      return null;
    if (found.issuance.resendRejection) return found.issuance.resendRejection;
    const resendRejection = { ...boundedRejections([rejection])[0]!, at: Date.now() };
    await bump(ctx, found.issuance, { resendRejection });
    return resendRejection;
  },
});

/**
 * Binds the authority's decision to the issuance: the `nfeProc` stored by the worker and the
 * protocol it carries, already matched against the stored key, environment and digest. An
 * authorization becomes an original of the documents (`issued-xml`), which the checkpoint sends
 * through the import's processing; a denial stays among the issuance's artifacts. Idempotent: a
 * repeated call keeps the first decision and drops the new copy.
 */
export const recordProtocol = internalMutation({
  args: {
    ...claimFields,
    ...stored.fields,
    accessKey: v.string(),
    outcome: v.union(v.literal("authorized"), v.literal("denied")),
    protocol: nfeProtocolFields,
    recoveredByConsult: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (
    ctx,
    { storageId, sha256, size, accessKey, outcome, protocol, recoveredByConsult, ...claim },
  ) => {
    const found = await claimed(ctx, claim);
    if (!found || found.issuance.state !== "processing" || found.issuance.accessKey !== accessKey)
      return false;
    const { issuance, op } = found;
    if (issuance.outcome) {
      await ctx.storage.delete(storageId);
      return true;
    }
    await trackStoredFile(ctx, issuance.organizationId, storageId, `issuance:${op._id}`);
    let documentArtifactId: Id<"documentArtifacts"> | undefined;
    if (outcome === "authorized")
      documentArtifactId = await insertOriginal(ctx, {
        ...scopeOfRow(issuance),
        source: "issued-xml",
        storageId,
        sha256,
        size,
        importedAt: Date.now(),
      });
    else
      await ctx.db.insert("nfeIssuanceArtifacts", {
        organizationId: issuance.organizationId,
        nfeIssuanceId: issuance._id,
        kind: "nfe-proc",
        storageId,
        sha256,
        size,
        createdAt: Date.now(),
      });
    await bump(ctx, issuance, {
      outcome,
      protocol,
      recoveredByConsult,
      ...(documentArtifactId ? { documentArtifactId } : {}),
    });
    if (recoveredByConsult) await nfeIssuanceEvent(ctx, issuance, "consulted", undefined, op._id);
    return true;
  },
});

export const rejectIssue = internalMutation({
  args: { ...claimFields, code: v.string(), rejections: v.array(rejectionItem) },
  returns: v.boolean(),
  handler: async (ctx, { code, rejections, ...claim }) => {
    const found = await claimed(ctx, claim);
    if (!found || found.issuance.state !== "processing" || found.issuance.outcome) return false;
    await rejectIssuance(ctx, found, code, rejections);
    return true;
  },
});
/** Definitive rejection. The number stays with the issuance, for the voiding of #595. */
async function rejectIssuance(
  ctx: MutationCtx,
  found: NonNullable<Awaited<ReturnType<typeof claimed>>>,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
) {
  const { issuance, op } = found;
  await bump(ctx, issuance, { state: "rejected", code, rejections: boundedRejections(rejections) });
  await nfeIssuanceEvent(ctx, issuance, "rejected", code, op._id);
  await recordAudit(ctx, {
    ...scopeOfRow(issuance),
    actor: "system",
    action: "nfe_issuance.rejected",
    target: issuance._id,
    operationId: op._id,
    code,
  });
  await nfeWebhook(ctx, issuance._id, "nfe_issuance.rejected", op._id);
}

/**
 * Publishes the authority's decision recorded by `recordProtocol`. Authorized: the state, one
 * usage unit, the history, the webhook and the processing of the `nfeProc` into the documents
 * (the import's functions, under this operation's access). Denied: the state, the history and the
 * webhook. Runs inside `operations.checkpoint` with the operation's fence; idempotent.
 */
export const checkpointIssue = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, { operationId }) => {
    const issuance = await ctx.db
      .query("nfeIssuances")
      .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
      .unique();
    if (!issuance || issuance.state === "authorized" || issuance.state === "denied") return null;
    if (issuance.state !== "processing" || !issuance.outcome)
      throw new Error("NFE_ISSUANCE_NOT_DECIDED");
    const op = (await ctx.db.get("operations", operationId))!;
    const now = Date.now();
    if (issuance.outcome === "denied") {
      await bump(ctx, issuance, { state: "denied" });
      await nfeIssuanceEvent(ctx, issuance, "denied", issuance.protocol?.status, operationId);
      await recordAudit(ctx, {
        ...scopeOfRow(issuance),
        actor: "system",
        action: "nfe_issuance.denied",
        target: issuance._id,
        operationId,
        ...(issuance.protocol ? { code: issuance.protocol.status } : {}),
      });
      await nfeWebhook(ctx, issuance._id, "nfe_issuance.denied", operationId);
      return null;
    }
    const artifactId = issuance.documentArtifactId;
    if (!artifactId) throw new Error("NFE_ISSUANCE_NOT_DECIDED");
    await bump(ctx, issuance, { state: "authorized" });
    // One unit per authorized invoice; replays and reconciliation reuse the same key.
    await recordUsage(
      ctx,
      issuance.organizationId,
      issuance.environment,
      "issuances",
      `nfe-issuance:${firstId(issuance)}`,
      1,
      true,
    );
    // The same path as an imported NF-e (ADR 0016, §3): the document is the import's, under the
    // same identity, so importing this `nfeProc` later converges to it.
    const processing = await continueOperation(
      ctx,
      op,
      nfeDocumentTask,
      JSON.stringify({ artifactId, processorVersion: PROCESSOR_VERSION }),
      now,
      false,
    );
    await linkOriginal(ctx, artifactId, { processingOperationId: processing });
    await nfeIssuanceEvent(ctx, issuance, "authorized", undefined, operationId);
    await recordAudit(ctx, {
      ...scopeOfRow(issuance),
      actor: "system",
      action: "nfe_issuance.authorized",
      target: issuance._id,
      operationId,
    });
    await nfeWebhook(ctx, issuance._id, "nfe_issuance.authorized", operationId);
    return null;
  },
});
