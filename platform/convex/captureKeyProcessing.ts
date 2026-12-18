import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { claimFields } from "./lib/operationValues";
import {
  activeClaim,
  abandonBeforeEffect,
  executionAllowed,
  patchOperationDomain,
  recordSourceFailure,
  setResult,
  waitOperation,
  type Claim,
} from "./lib/operationCore";
import {
  attemptUsageKey,
  CAPTURE_HOUR,
  CAPTURE_RESERVED_BYTES,
  deferralAudit,
  isCaptureKey,
  KEY_QUERY_STARTED,
} from "./lib/captureValues";
import { RECOVERY_BACKOFF, admitOriginal, recoverySlot } from "./lib/captureGap";
import { admitCaptureUsage, chargeCaptureUsage } from "./lib/captureUsage";
import { isSiteCaptureQuery, siteCaptureDecision, siteCaptureProfile } from "./lib/siteCapture";
import { commitCapacity, releaseCapacity, trackStoredFile } from "./lib/capacityCore";
import { commitUsage, refundUsage, releaseUsage, usageError } from "./lib/usageCore";
import { insertOriginal } from "./lib/originalStore";
import { recordAudit } from "./lib/operationalAudit";
import { requirePlatformEnvironment } from "./environment";
import { deny } from "./lib/organizationAccess";
import { captureBatchMode } from "./lib/captureValues";

/**
 * Recovery of one NF-e by its access key (#548): the mutations of `captureKeyTask`, around the
 * `consChNFe` that `captureKeyWorker.execute` sends. The query belongs to the company's capture
 * stream in the environment (its identity, budget and audit), but reads no cursor and writes
 * none: the stream's checkpoint, source cursor, `maxNSU`, mode and recovery are never patched
 * here. The one stream field it touches is the source window after a 656, which blocks the CNPJ
 * for every query (NT 2014.002 §3.11.4.2).
 */

type KeyRequest = { streamId: Id<"captureStreams">; accessKey: string };

/** The claimed key recovery and its stream, while both still are the operation's. */
async function keyClaim(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  if (!op || !isCaptureKey(op.task) || !(await executionAllowed(ctx, op))) return null;
  const request = JSON.parse(op.request) as KeyRequest;
  const [stream, company] = await Promise.all([
    ctx.db.get("captureStreams", request.streamId),
    ctx.db.get("companies", op.companyId),
  ]);
  if (
    !stream ||
    !company ||
    company.organizationId !== op.organizationId ||
    stream.organizationId !== op.organizationId ||
    stream.companyId !== op.companyId ||
    stream.projectId !== op.projectId ||
    stream.environment !== op.environment ||
    stream.identity !== company.cnpj
  )
    return { op, stream: null, accessKey: request.accessKey };
  return { op, stream, accessKey: request.accessKey };
}

const batchOf = (ctx: QueryCtx, operationId: Id<"operations">) =>
  ctx.db
    .query("captureBatches")
    .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
    .unique();

/**
 * The answer an operation kept, a stream query's (`distNSU`, `consNSU`) or a key recovery's, for
 * `captureKeyWorker.diagnose`: operator-only, it returns the file id and hash, never the file. A
 * resume adopts the unconfirmed batch of the operation before it: the batch then answers to the
 * resume's operation id.
 */
export const keptAnswer = internalQuery({
  args: { operationId: v.id("operations") },
  returns: v.union(
    v.null(),
    v.object({
      rawId: v.id("_storage"),
      rawHash: v.string(),
      environment: v.union(v.literal("sandbox"), v.literal("production")),
      mode: captureBatchMode,
    }),
  ),
  handler: async (ctx, { operationId }) => {
    const op = await ctx.db.get("operations", operationId);
    const batch = await batchOf(ctx, operationId);
    if (!op || !batch) return null;
    return {
      rawId: batch.rawId,
      rawHash: batch.rawHash,
      environment: op.environment,
      mode: batch.mode,
    };
  },
});

/**
 * A row of the stream's audit for this key recovery: the budget (`KEY_QUERY_STARTED`), a
 * deferral or the halved budget after a 656. None of them is a query of the stream's history
 * (`captures.history`), and none rearms its supervision.
 */
async function keyAudit(
  ctx: MutationCtx,
  stream: Doc<"captureStreams">,
  op: Doc<"operations">,
  action: string,
  batchId?: Id<"captureBatches">,
) {
  await recordAudit(ctx, {
    organizationId: stream.organizationId,
    projectId: op.projectId,
    companyId: stream.companyId,
    environment: stream.environment,
    actor: "system",
    action: `capture.${action}`,
    target: stream._id,
    operationId: op._id,
  });
  await ctx.db.insert("captureAudit", {
    streamId: stream._id,
    organizationId: stream.organizationId,
    action,
    actor: "system",
    checkpoint: stream.checkpoint,
    ...(batchId ? { batchId } : {}),
    createdAt: Date.now(),
  });
}

/** When a 656 of the identity, from the stream or a key recovery, still blocks the CNPJ. */
async function blockedUntil(ctx: MutationCtx, stream: Doc<"captureStreams">, now: number) {
  const last = await ctx.db
    .query("captureAudit")
    .withIndex("by_streamId_and_action_and_createdAt", (q) =>
      q
        .eq("streamId", stream._id)
        .eq("action", RECOVERY_BACKOFF)
        .gt("createdAt", now - CAPTURE_HOUR),
    )
    .order("desc")
    .first();
  return last ? last.createdAt + CAPTURE_HOUR : 0;
}

/** The NF-e the organization already holds complete (`nfeProc`) for the key, if any. */
async function completeDocument(ctx: MutationCtx, op: Doc<"operations">, accessKey: string) {
  // The same key may also name a note the company issued (`direction`); only the received one counts.
  for await (const document of ctx.db
    .query("fiscalDocuments")
    .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
      q
        .eq("organizationId", op.organizationId)
        .eq("companyId", op.companyId)
        .eq("environment", op.environment)
        .eq("model", "55")
        .eq("fiscalKey", accessKey),
    ))
    if (!document.direction && document.completeness === 2) return document;
  return null;
}

/**
 * Before the query: an answer already kept is read again without a new query; a complete NF-e
 * already held ends without one; otherwise the gates, in the stream's order. The #50 proof never
 * sends a key query (its own proof is #550). On the site the release, the A1, the general stop,
 * the terms and the hourly ceiling decide (`siteCaptureDecision`); then a 656 of the identity in
 * the last hour and the shared `consNSU`/`consChNFe` budget (`recoverySlot`) make it wait; then
 * the plan admits and charges it, and its start is audited on the stream, which counts it.
 */
export const prepare = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({
      identity: v.string(),
      environment: v.union(v.literal("sandbox"), v.literal("production")),
      streamId: v.id("captureStreams"),
      accessKey: v.string(),
      batch: v.union(schema.doc("captureBatches"), v.null()),
      known: v.union(v.id("fiscalDocuments"), v.null()),
      waitUntil: v.number(),
      transport: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const current = await keyClaim(ctx, args);
    if (!current) return null;
    const { op, stream, accessKey } = current;
    if (!stream) {
      await abandonBeforeEffect(ctx, op, "CAPTURE_NOT_FOUND");
      return null;
    }
    const batch = await batchOf(ctx, op._id);
    const base = {
      identity: stream.identity,
      environment: stream.environment,
      streamId: stream._id,
      accessKey,
      batch,
      known: null,
      waitUntil: 0,
      transport: true,
    };
    if (batch) return base;
    // Nothing was charged yet, so ending here spends neither a query nor the budget.
    if (!op.usageCaptureKey) {
      const known = await completeDocument(ctx, op, accessKey);
      if (known) return { ...base, known: known._id };
    }
    const now = Date.now();
    const platform = requirePlatformEnvironment();
    if (platform.fiscalEnv !== "disabled") {
      await abandonBeforeEffect(ctx, op, "FISCAL_PROOF_DENIED");
      return null;
    }
    // Without a source to ask (the local synthetic one, or the site's production transport), the
    // recovery ends here, before the plan charges it and the identity's budget counts it: a
    // sandbox request on the site costs nothing, however often it is sent.
    if (!platform.local && !(siteCaptureProfile() && op.environment === "production"))
      return { ...base, transport: false };
    if (isSiteCaptureQuery(op)) {
      const decision = await siteCaptureDecision(ctx, op, op.certificate?.id);
      if (!decision.allowed && "deferUntil" in decision) {
        await keyAudit(ctx, stream, op, decision.audit);
        return { ...base, waitUntil: decision.deferUntil };
      }
      if (!decision.allowed) {
        await abandonBeforeEffect(ctx, op, decision.code);
        return null;
      }
    }
    // An uncertain query (an attempt lost after `prepare`, or one without an answer) may have
    // reached the source: it is asked again only an hour after this operation's last query
    // started (each pass of `prepare` audits its start, the reconciliation's too), as the stream
    // reserves its hour before sending, whatever delay the operation's retry would take.
    if (op.uncertain) {
      let started = 0;
      for await (const row of ctx.db
        .query("operationalAudit")
        .withIndex("by_organizationId_and_operationId", (q) =>
          q.eq("organizationId", op.organizationId).eq("operationId", op._id),
        ))
        if (row.action === `capture.${KEY_QUERY_STARTED}`)
          started = Math.max(started, row.createdAt);
      if (started + CAPTURE_HOUR > now) return { ...base, waitUntil: started + CAPTURE_HOUR };
    }
    const blocked = await blockedUntil(ctx, stream, now);
    if (blocked > now) return { ...base, waitUntil: blocked };
    const slot = await recoverySlot(ctx, stream._id, now);
    if (slot > now) {
      await keyAudit(ctx, stream, op, "recovery_deferred");
      return { ...base, waitUntil: slot };
    }
    // An uncertain query keeps the key it was charged under: its reconciliation is no new query
    // for the plan.
    const usageKey = op.usageCaptureKey ?? attemptUsageKey(op);
    try {
      await admitCaptureUsage(ctx, op, usageKey);
    } catch (error) {
      const code = usageError(error);
      if (!code) throw error;
      await abandonBeforeEffect(ctx, op, code);
      return null;
    }
    await chargeCaptureUsage(ctx, op, usageKey);
    await patchOperationDomain(ctx, op, { usageCaptureKey: usageKey });
    await keyAudit(ctx, stream, op, KEY_QUERY_STARTED);
    return base;
  },
});

/**
 * The vault refused the attempt before the request (`RefusedBeforeSend`): nothing reached the
 * source, so the usage charged under this attempt's own key is given back, and the operation
 * waits until `defer.until` or pauses with the code, as the stream's own refusal does. The
 * budget row stays: conservative, like the stream's. Returns null when it paused.
 */
export const refusedBeforeSend = internalMutation({
  args: {
    ...claimFields,
    code: v.string(),
    defer: v.union(v.object({ until: v.number(), audit: deferralAudit }), v.null()),
  },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || op.stage !== "calling" || !isCaptureKey(op.task)) return null;
    if (await batchOf(ctx, op._id)) return null;
    let current = op;
    const key = op.usageCaptureKey;
    if (key && key === attemptUsageKey(op)) {
      if (!op.uncertain)
        await releaseCapacity(ctx, op.organizationId, "filesBytes", `capture:${key}`);
      await refundUsage(ctx, op.organizationId, "captures", key);
      await refundUsage(ctx, op.organizationId, "bytes", `capture:${key}`);
      current = await patchOperationDomain(ctx, op, { usageCaptureKey: undefined });
    }
    const code = /^[A-Z0-9_]{1,80}$/.test(args.code) ? args.code : "TASK_FAILED";
    if (args.defer && Number.isSafeInteger(args.defer.until)) {
      await waitOperation(ctx, current, code, args.defer.until);
      return args.defer.until;
    }
    await abandonBeforeEffect(ctx, current, code);
    return null;
  },
});

/** The raw answer, kept before it is read; a retry finds it and sends no new query. */
export const raw = internalMutation({
  args: { ...claimFields, rawId: v.id("_storage"), rawHash: v.string() },
  returns: v.union(v.id("captureBatches"), v.null()),
  handler: async (ctx, args) => {
    const current = await keyClaim(ctx, args);
    if (!current?.stream) return null;
    const { op, stream, accessKey } = current;
    const previous = await batchOf(ctx, op._id);
    if (previous) {
      if (previous.rawId !== args.rawId) await ctx.storage.delete(args.rawId);
      return previous._id;
    }
    const metadata = await ctx.db.system.get("_storage", args.rawId);
    if (!metadata || metadata.size > 2 * 1024 * 1024) return deny("INVALID_FILE");
    await trackStoredFile(
      ctx,
      op.organizationId,
      args.rawId,
      op.usageCaptureKey ? `capture:${op.usageCaptureKey}` : undefined,
    );
    return ctx.db.insert("captureBatches", {
      usageKey: op.usageCaptureKey,
      storedBytes: metadata.size,
      streamId: stream._id,
      operationId: op._id,
      ownerVersion: stream.version,
      mode: "consChNFe",
      accessKey,
      rawId: args.rawId,
      rawHash: args.rawHash,
      saved: 0,
      committed: false,
      createdAt: Date.now(),
    });
  },
});

/**
 * The answer's status and envelope count, once every envelope carries the key asked. Its
 * `ultNSU` and `maxNSU` are not taken: they are no cursor, and nothing here keeps them.
 */
export const describe = internalMutation({
  args: { ...claimFields, batchId: v.id("captureBatches"), status: v.string(), count: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const current = await keyClaim(ctx, args);
    if (!current?.stream) return false;
    const batch = await ctx.db.get("captureBatches", args.batchId);
    if (
      !batch ||
      batch.operationId !== args.operationId ||
      batch.mode !== "consChNFe" ||
      !Number.isSafeInteger(args.count) ||
      args.count < 0 ||
      args.count > 50 ||
      (args.status !== "138" && args.count > 0)
    )
      return deny("OPERATION_CONFLICT");
    if (batch.status !== undefined) return true;
    await ctx.db.patch("captureBatches", batch._id, {
      status: args.status,
      envelopeCount: args.count,
    });
    if (args.count === 0 && batch.usageKey) {
      await commitCapacity(
        ctx,
        current.op.organizationId,
        "filesBytes",
        `capture:${batch.usageKey}`,
        0,
      );
      await commitUsage(
        ctx,
        current.op.organizationId,
        "bytes",
        `capture:${batch.usageKey}`,
        batch.storedBytes ?? 0,
      );
    }
    return true;
  },
});

const keyEnvelope = v.object({
  nsu: v.string(),
  schema: v.string(),
  sha256: v.string(),
  storageId: v.id("_storage"),
  size: v.number(),
});

/**
 * Every envelope of the answer, in one transaction: each one the stream already keeps under the
 * same NSU with the same content is that envelope (the file is deleted; the stream processes
 * it in sequence); any other becomes an original (`distribution-xml`) of the stream's company and
 * its `documents.capture` operation, which deduplicates into the same logical document as any
 * other copy of the NF-e. The stream's envelopes and NSU index are never written: a key answer is
 * outside the queue. Returns how many the stream already had.
 */
export const received = internalMutation({
  args: { ...claimFields, batchId: v.id("captureBatches"), items: v.array(keyEnvelope) },
  returns: v.object({ reused: v.number() }),
  handler: async (ctx, args) => {
    const current = await keyClaim(ctx, args);
    if (!current?.stream) return deny("OPERATION_CHANGED");
    const { op, stream } = current;
    const batch = await ctx.db.get("captureBatches", args.batchId);
    if (
      !batch ||
      batch.operationId !== op._id ||
      batch.mode !== "consChNFe" ||
      batch.status !== "138" ||
      args.items.length !== batch.envelopeCount
    )
      return deny("OPERATION_CONFLICT");
    if (batch.saved === batch.envelopeCount) {
      for (const item of args.items) await ctx.storage.delete(item.storageId);
      return { reused: 0 };
    }
    let storedBytes = batch.storedBytes ?? 0;
    let reused = 0;
    for (const item of args.items) {
      const kept = await ctx.db
        .query("captureEnvelopes")
        .withIndex("by_streamId_nsu", (q) => q.eq("streamId", stream._id).eq("nsu", item.nsu))
        .unique();
      if (kept && kept.sha256 === item.sha256 && kept.schema === item.schema) {
        await ctx.storage.delete(item.storageId);
        reused++;
        continue;
      }
      const metadata = await ctx.db.system.get("_storage", item.storageId);
      if (
        !metadata ||
        metadata.size !== item.size ||
        storedBytes + item.size > CAPTURE_RESERVED_BYTES
      )
        return deny("INVALID_FILE");
      await trackStoredFile(
        ctx,
        op.organizationId,
        item.storageId,
        batch.usageKey ? `capture:${batch.usageKey}` : undefined,
      );
      const artifactId = await insertOriginal(ctx, {
        organizationId: op.organizationId,
        projectId: op.projectId,
        companyId: op.companyId,
        environment: op.environment,
        captureStreamId: stream._id,
        source: "distribution-xml",
        storageId: item.storageId,
        sha256: item.sha256,
        size: item.size,
        importedAt: Date.now(),
      });
      await admitOriginal(ctx, op, artifactId);
      storedBytes += item.size;
    }
    await ctx.db.patch("captureBatches", batch._id, { saved: args.items.length, storedBytes });
    if (batch.usageKey) {
      await commitCapacity(ctx, op.organizationId, "filesBytes", `capture:${batch.usageKey}`, 0);
      await commitUsage(ctx, op.organizationId, "bytes", `capture:${batch.usageKey}`, storedBytes);
    }
    return { reused };
  },
});

/**
 * The attempt ends without an answer to keep (an invalid answer, one about another key, or the
 * transport off): the bytes charged close at what was stored, or are released when nothing left.
 * The stream is not touched.
 */
export const failed = internalMutation({
  args: { ...claimFields, code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const current = await keyClaim(ctx, args);
    if (!current) return null;
    const { op } = current;
    const batch = await batchOf(ctx, op._id);
    if (batch?.usageKey)
      await commitUsage(
        ctx,
        op.organizationId,
        "bytes",
        `capture:${batch.usageKey}`,
        batch.storedBytes ?? 0,
      );
    else if (args.code === "FISCAL_TRANSPORT_DISABLED" && op.usageCaptureKey) {
      if (!op.uncertain)
        await releaseCapacity(
          ctx,
          op.organizationId,
          "filesBytes",
          `capture:${op.usageCaptureKey}`,
        );
      await releaseUsage(ctx, op.organizationId, "bytes", `capture:${op.usageCaptureKey}`);
    }
    if (batch && !batch.committed)
      await ctx.db.patch("captureBatches", batch._id, { committed: true });
    return null;
  },
});

/** What the worker answered, as `recordOutcome` kept it. */
type WorkerResponse = {
  known?: Id<"fiscalDocuments">;
  documents?: number;
  summaries?: number;
  events?: number;
  reused?: number;
};

/**
 * The result of a key recovery (`operation.result`), in the checkpoint under the operation's
 * fence. `outcome` says what the source answered: `document` (the full NF-e), `summary` (only its
 * `resNFe`: the full XML depends on the company's manifestation, which the platform never sends),
 * `events`, `not_found` (137), `blocked` (656), `unavailable` (any other refusal, with its
 * `status`), or `already_captured` (the complete NF-e was already held, `documentId`, and no
 * query left). `reused` envelopes were already in the stream. A 656 halves the identity's
 * `consNSU`/`consChNFe` budget for a day and holds the stream's window for the source's hour.
 */
export const checkpoint = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = await ctx.db.get("operations", args.operationId);
    if (!op) return deny("NOT_FOUND");
    const current = await keyClaim(ctx, {
      operationId: op._id,
      generation: op.generation,
      fence: op.fence,
    });
    if (!current?.stream || op.stage !== "response") return deny("OPERATION_CONFLICT");
    const { stream, accessKey } = current;
    const answer = JSON.parse(args.response) as WorkerResponse;
    const batch = await batchOf(ctx, op._id);
    const result = (fields: {
      outcome: string;
      status: string | null;
      envelopes: number;
      reused: number;
      documentId: Id<"fiscalDocuments"> | null;
    }) => setResult(ctx, op, JSON.stringify({ accessKey, ...fields }));
    if (!batch) {
      if (!answer.known) return deny("BATCH_INCOMPLETE");
      await result({
        outcome: "already_captured",
        status: null,
        envelopes: 0,
        reused: 0,
        documentId: answer.known,
      });
      return null;
    }
    if (!batch.status || batch.saved !== batch.envelopeCount) return deny("BATCH_INCOMPLETE");
    const status = batch.status;
    if (!batch.committed) {
      await ctx.db.patch("captureBatches", batch._id, { committed: true });
      if (status === "656") {
        await recordSourceFailure(ctx, op, "SOURCE_CONSUMPTION_BLOCKED");
        await keyAudit(ctx, stream, op, RECOVERY_BACKOFF, batch._id);
        await ctx.db.patch("captureStreams", stream._id, {
          nextAllowedAt: Math.max(stream.nextAllowedAt, Date.now() + CAPTURE_HOUR),
        });
      }
    }
    const outcome =
      status === "138"
        ? answer.documents
          ? "document"
          : answer.summaries
            ? "summary"
            : "events"
        : status === "137"
          ? "not_found"
          : status === "656"
            ? "blocked"
            : "unavailable";
    await result({
      outcome,
      status,
      envelopes: batch.envelopeCount ?? 0,
      reused: answer.reused ?? 0,
      documentId: null,
    });
    return null;
  },
});
