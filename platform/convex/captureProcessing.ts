import {
  trackStoredFile,
  releaseCapacity,
  commitCapacity,
  checkCapacity,
  capacityEvent,
} from "./lib/capacityCore";
import { insertOriginal } from "./lib/originalStore";
import { v, type Infer } from "convex/values";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { claimFields } from "./lib/operationValues";
import {
  captureClaim,
  captureAudit,
  captureAttention,
  captureServiceOpen,
  rejectedProbeReachedEnd,
} from "./lib/captureCore";
import {
  CAPTURE_ENVELOPE_SLICE,
  CAPTURE_HOUR,
  ADN_RETRY_MS,
  deferralAudit,
  isStreamQuery,
  streamTaskOf,
  releaseIntervalHours,
  ZERO_NSU,
  attemptUsageKey,
  CAPTURE_RESERVED_BYTES,
  cteAuthorUf,
} from "./lib/captureValues";
import {
  abandonBeforeEffect,
  activeClaim,
  type Claim,
  continueOperation,
  executionAllowed,
  patchOperationDomain,
  recordSourceFailure,
  waitOperation,
} from "./lib/operationCore";
import { deny } from "./lib/organizationAccess";
import {
  commitUsage,
  refundUsage,
  releaseUsage,
  usageError,
  planFor,
  requireQuota,
  capturePlanMissing,
  capturePlanRequired,
  type UsageEnvironment,
} from "./lib/usageCore";
import { planEnded } from "./lib/usageValues";
import { quotaPeriod } from "./lib/quotaPeriod";
import {
  RESUMABLE_PAUSES,
  USAGE_PAUSES,
  scheduleResume,
  streamOfOperation,
} from "./lib/captureAttention";
import { requirePlatformEnvironment } from "./environment";
import { fiscalProofAllowed } from "./lib/fiscalProof";
import { isSiteCapture, siteCaptureDecision, siteCapturePin } from "./lib/siteCapture";
import { captureRelease } from "./lib/fiscalCaptureRelease";
import {
  admitEnvelope,
  cursorFromBlock,
  newRecovery,
  nsuAfter,
  RECOVERY_BACKOFF,
  RECOVERY_STEP_MS,
  recoverySlot,
  recoveryStep,
} from "./lib/captureGap";
import { buildSha } from "./buildInfo";
import { admitCaptureUsage, chargeCaptureUsage } from "./lib/captureUsage";
import { ensureConsoleProject } from "./lib/projectAccess";

export { CAPTURE_RESERVED_BYTES };
/**
 * The 999 of the distribution ("Rejeição: Erro não catalogado") says nothing about the request: the
 * stream asks again, after the source's hour and the release's interval, and only the third one in
 * a row stops it in attention with `SOURCE_999` (#195). Any other committed answer starts over.
 */
const SOURCE_ERROR_ATTENTION = 3;
const SOURCE_RETRY = "source_retry";

/** Operator-only receipt. It never returns XML, storage URLs or certificate material. */
export const proofEvidence = internalQuery({
  args: { streamId: v.id("captureStreams") },
  returns: v.object({
    sha: v.union(v.string(), v.null()),
    stream: schema.doc("captureStreams"),
    operation: v.union(
      v.null(),
      v.object({
        id: v.id("operations"),
        state: v.string(),
        code: v.union(v.string(), v.null()),
        uncertain: v.boolean(),
      }),
    ),
    batch: v.union(schema.doc("captureBatches"), v.null()),
    envelopes: v.array(
      v.object({
        nsu: v.string(),
        schema: v.string(),
        sha256: v.string(),
        eventType: v.union(v.string(), v.null()),
      }),
    ),
    authorizedCalls: v.number(),
  }),
  handler: async (ctx, { streamId }) => {
    const { fiscalProof: policy, deploymentUrl } = requirePlatformEnvironment();
    const stream = await ctx.db.get("captureStreams", streamId);
    if (
      !policy ||
      policy.sha !== buildSha ||
      policy.deploymentUrl !== deploymentUrl ||
      !stream ||
      stream.companyId !== policy.companyId ||
      stream.organizationId !== policy.organizationId ||
      stream.projectId !== policy.projectId
    )
      return deny("FISCAL_PROOF_DENIED");
    const op = stream.operationId ? await ctx.db.get("operations", stream.operationId) : null;
    const batch = op
      ? await ctx.db
          .query("captureBatches")
          .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
          .unique()
      : null;
    const certificateId = ctx.db.normalizeId("certificates", policy.certificateId);
    if (!certificateId) return deny("FISCAL_PROOF_DENIED");
    const calls = await ctx.db
      .query("certificateAudit")
      .withIndex("by_certificateId_and_action_and_result", (q) =>
        q.eq("certificateId", certificateId).eq("action", "transport").eq("result", "authorized"),
      )
      .take(3);
    const envelopes = await ctx.db
      .query("captureEnvelopes")
      .withIndex("by_streamId_nsu", (q) => q.eq("streamId", streamId))
      .take(101);
    return {
      sha: buildSha,
      stream,
      operation: op
        ? { id: op._id, state: op.state, code: op.code ?? null, uncertain: op.uncertain }
        : null,
      batch,
      envelopes: envelopes.map(({ nsu, schema, sha256, eventType }) => ({
        nsu,
        schema,
        sha256,
        eventType: eventType ?? null,
      })),
      authorizedCalls: calls.length,
    };
  },
});

export const prepare = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({
      stream: schema.doc("captureStreams"),
      batch: v.union(schema.doc("captureBatches"), v.null()),
      nsu: v.string(),
      mode: v.union(v.literal("distNSU"), v.literal("consNSU")),
      /** `cUFAutor` of a CT-e stream (#542); null for the other services. */
      uf: v.union(v.string(), v.null()),
      waitUntil: v.number(),
      /** False without a source to ask: nothing was charged nor reserved, and nothing is sent. */
      transport: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const current = await captureClaim(ctx, args);
    if (!current) return null;
    const { op } = current;
    let stream = current.stream;
    let batch = await ctx.db
      .query("captureBatches")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    const request = JSON.parse(op.request) as { previousOperationId?: Id<"operations"> };
    if (!batch && request.previousOperationId) {
      const previous = await ctx.db.get("operations", request.previousOperationId);
      const prior = await ctx.db
        .query("captureBatches")
        .withIndex("by_operationId", (q) => q.eq("operationId", request.previousOperationId!))
        .unique();
      if (
        prior &&
        !prior.committed &&
        prior.streamId === stream._id &&
        previous?.organizationId === op.organizationId &&
        previous.companyId === op.companyId
      ) {
        await ctx.db.patch("captureBatches", prior._id, {
          operationId: op._id,
          ownerVersion: stream.version,
        });
        batch = (await ctx.db.get("captureBatches", prior._id))!;
      }
    }
    // A cursor that only a 656 set before #421 is the unread queue, not a gap (#419): read it
    // with `distNSU` from the checkpoint, 50 per query, instead of one `consNSU` per NSU. An
    // uncertain query is reconciled first, as always.
    if (!batch && !op.uncertain && (await cursorFromBlock(ctx, stream))) {
      await ctx.db.patch("captureStreams", stream._id, {
        mode: "distNSU",
        sourceCursor: undefined,
      });
      stream = (await ctx.db.get("captureStreams", stream._id))!;
      await captureAudit(ctx, stream, "blocked_cursor_cleared");
    }
    // A key recovery's batch answers another operation (#548); never this stream's query.
    if (batch?.mode === "consChNFe") return deny("OPERATION_CONFLICT");
    // The ADN has no `consNSU`: reading does not consume the queue, so an uncertain NFS-e query is
    // reconciled by asking for the same page (ADR 0018, §4).
    const nfse = stream.service === "nfse-distribution";
    const mode = batch?.mode ?? (op.uncertain && !nfse ? "consNSU" : stream.mode);
    const probe = stream.recovery?.probe;
    const nsu =
      batch?.requestNsu ??
      (mode === "consNSU"
        ? probe && probe > stream.checkpoint
          ? probe
          : nsuAfter(stream.checkpoint)
        : stream.checkpoint);
    // The CT-e query names the author's state (`cUFAutor`), from the company's current address.
    const company =
      stream.service === "cte-distribution"
        ? await ctx.db.get("companies", stream.companyId)
        : null;
    const uf = company ? cteAuthorUf(company.address.state) : null;
    const platform = requirePlatformEnvironment();
    // Without a source to ask, the query ends here, before the quota, the window or the vault
    // (#1357), and does not wait for a window either; the worker ends it with `failed`, as a key
    // recovery's. The sources: the local synthetic answer; the site's production, which has no
    // CT-e (#542); and the #50 proof, the NF-e's only.
    if (
      !batch &&
      !(platform.local && platform.fiscalEnv === "disabled") &&
      !isSiteCapture(op) &&
      !(stream.service === "nfe-distribution" && platform.fiscalEnv !== "disabled")
    )
      return { stream, batch, mode, nsu, uf, waitUntil: 0, transport: false };
    if (!batch && stream.nextAllowedAt <= Date.now()) {
      if (platform.fiscalEnv !== "disabled") {
        const certificate = op.certificate
          ? await ctx.db.get("certificates", op.certificate.id)
          : null;
        if (!certificate || !(await fiscalProofAllowed(ctx, platform, op, certificate))) {
          await abandonBeforeEffect(ctx, op, "FISCAL_PROOF_DENIED");
          return null;
        }
      } else if (isSiteCapture(op)) {
        // Before any usage or window reservation: a refusal spends neither.
        const decision = await siteCaptureDecision(ctx, op, op.certificate?.id);
        if (!decision.allowed && "deferUntil" in decision) {
          await ctx.db.patch("captureStreams", stream._id, {
            nextAllowedAt: Math.max(stream.nextAllowedAt, decision.deferUntil),
          });
          // The worker answers `wait`: neither the hourly ceiling nor the Freecorps general stop
          // (#424) spends an attempt or a recovery, however long they last (#421).
          await captureAudit(ctx, stream, decision.audit);
          return {
            stream,
            batch: null,
            mode,
            nsu,
            uf,
            waitUntil: Math.max(stream.nextAllowedAt, decision.deferUntil),
            transport: true,
          };
        }
        if (!decision.allowed) {
          // The pause turns the stream to attention (`pauseOperation`).
          await abandonBeforeEffect(ctx, op, decision.code);
          return null;
        }
      }
      // The recovery budget, below the source's 20 `consNSU` per hour (#419): a wait, like the
      // site's ceiling, whatever scheduled this query (a checkpoint, a resume or a sync).
      if (mode === "consNSU") {
        const slot = await recoverySlot(ctx, stream._id, Date.now());
        if (slot > Date.now()) {
          await ctx.db.patch("captureStreams", stream._id, { nextAllowedAt: slot });
          await captureAudit(ctx, stream, "recovery_deferred");
          return { stream, batch: null, mode, nsu, uf, waitUntil: slot, transport: true };
        }
      }
      const previous = request.previousOperationId
        ? await ctx.db.get("operations", request.previousOperationId)
        : null;
      const usageKey =
        op.usageCaptureKey ??
        (previous?.organizationId === op.organizationId &&
        previous.uncertain &&
        previous.state !== "succeeded"
          ? previous.usageCaptureKey
          : undefined) ??
        attemptUsageKey(op);
      try {
        await admitCaptureUsage(ctx, op, usageKey);
      } catch (error) {
        const code = usageError(error);
        if (!code) throw error;
        await abandonBeforeEffect(ctx, op, code);
        // On the site the stream is now in attention; it resumes by itself when the plan admits
        // a query again: the next period, the plan's start or a new plan, bought by card or
        // assigned (`usage.assignPlan`), the only way out of PLAN_REQUIRED.
        if (isSiteCapture(op)) {
          const paused = (await ctx.db.get("captureStreams", stream._id))!;
          const at = await usageEligibleAt(ctx, op.organizationId, op.environment, usageKey);
          if (paused.state === "attention" && paused.code === code && at !== null)
            await scheduleResume(ctx, paused, Math.max(at, Date.now() + USAGE_RECHECK_MS));
        }
        return null;
      }
      await chargeCaptureUsage(ctx, op, usageKey);
      // What the window was before this attempt, for a refusal before the request (#421).
      await patchOperationDomain(ctx, op, {
        usageCaptureKey: usageKey,
        captureReservation: {
          fence: op.fence,
          nextAllowedAt: stream.nextAllowedAt,
          ...(stream.lastAttemptAt !== undefined ? { lastAttemptAt: stream.lastAttemptAt } : {}),
        },
      });
      // Reserve the worst-case source window before IO. A lost response cannot clear it.
      await ctx.db.patch("captureStreams", stream._id, {
        nextAllowedAt: Date.now() + (nfse ? ADN_RETRY_MS : CAPTURE_HOUR),
        lastAttemptAt: Date.now(),
        mode,
      });
      await captureAudit(
        ctx,
        stream,
        mode === "consNSU" ? "reconciliation_started" : "query_started",
      );
    }
    return {
      stream,
      batch,
      mode,
      nsu,
      uf,
      waitUntil: batch ? 0 : stream.nextAllowedAt,
      transport: true,
    };
  },
});

/**
 * The vault refused the attempt after `prepare` and before the request (#421). The proof that
 * nothing left is where the worker calls this: only on `RefusedBeforeSend`, which
 * `transportWithCertificate` throws before decrypting the A1 and making the request. So there is
 * nothing to reconcile, and on the site what `prepare` reserved for this attempt is undone: the
 * source window and last attempt go back to what they were, and the usage charged under this
 * attempt's own key is refunded (a key carried from an uncertain query stays, since that query
 * may have reached the source). The #50 proof keeps its conservative window. Then, in the same
 * transaction, a deferral makes the operation wait (`waitOperation`) and returns until when; any
 * other refusal pauses it with its code. Either way it keeps the uncertainty it already had and
 * gains none. Returns null when it paused, or when the attempt is no longer this claim's.
 * `cut` is the vault's reading of the Freecorps cut, made with the reading that decided the code:
 * the variables may be written again before this mutation runs (#601).
 */
export const refusedBeforeSend = internalMutation({
  args: {
    ...claimFields,
    code: v.string(),
    defer: v.union(v.object({ until: v.number(), audit: deferralAudit }), v.null()),
    cut: v.optional(v.boolean()),
  },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || op.stage !== "calling" || !isStreamQuery(op.task)) return null;
    const batch = await ctx.db
      .query("captureBatches")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    // A durable response contradicts the refusal: leave the attempt to the uncertain paths.
    if (batch) return null;
    if (!op.uncertain && op.usageCaptureKey === attemptUsageKey(op))
      await releaseCapacity(ctx, op.organizationId, "filesBytes", `capture:${op.usageCaptureKey}`);
    let stream = await streamOfOperation(ctx, op);
    let current = op;
    if (stream && isSiteCapture(op)) {
      const reserved = op.captureReservation?.fence === op.fence ? op.captureReservation : null;
      if (reserved) {
        await ctx.db.patch("captureStreams", stream._id, {
          nextAllowedAt: reserved.nextAllowedAt,
          lastAttemptAt: reserved.lastAttemptAt,
        });
        stream = (await ctx.db.get("captureStreams", stream._id))!;
      }
      const key = op.usageCaptureKey;
      if (key === attemptUsageKey(op)) {
        await refundUsage(ctx, op.organizationId, "captures", key);
        await refundUsage(ctx, op.organizationId, "bytes", `capture:${key}`);
      }
      const refunded = {
        captureReservation: undefined,
        ...(key === attemptUsageKey(op) ? { usageCaptureKey: undefined } : {}),
      };
      current = await patchOperationDomain(ctx, op, refunded);
    }
    const code = /^[A-Z0-9_]{1,80}$/.test(args.code) ? args.code : "TASK_FAILED";
    if (args.defer && Number.isSafeInteger(args.defer.until)) {
      const waitUntil = Math.max(stream?.nextAllowedAt ?? 0, args.defer.until);
      if (stream) {
        await ctx.db.patch("captureStreams", stream._id, { nextAllowedAt: waitUntil });
        await captureAudit(ctx, stream, args.defer.audit);
      }
      // Here and not through `recordOutcome`, which would take a renewed A1 for a lost access.
      await waitOperation(ctx, current, code, waitUntil);
      return waitUntil;
    }
    if (stream) await captureAudit(ctx, stream, "query_refused");
    // Back to `ready` first: a pause in `calling` would take the attempt for an uncertain one.
    await abandonBeforeEffect(ctx, current, code, { cut: args.cut });
    return null;
  },
});
export const raw = internalMutation({
  args: {
    ...claimFields,
    rawId: v.id("_storage"),
    rawHash: v.string(),
    nsu: v.string(),
    mode: v.union(v.literal("distNSU"), v.literal("consNSU")),
    httpStatus: v.optional(v.number()),
  },
  returns: v.union(v.id("captureBatches"), v.null()),
  handler: async (ctx, args) => {
    const current = await captureClaim(ctx, args);
    if (!current) return null;
    const previous = await ctx.db
      .query("captureBatches")
      .withIndex("by_operationId", (q) => q.eq("operationId", args.operationId))
      .unique();
    if (previous) {
      if (previous.rawId !== args.rawId) await ctx.storage.delete(args.rawId);
      return previous._id;
    }
    const metadata = await ctx.db.system.get("_storage", args.rawId);
    if (!metadata || metadata.size > 2 * 1024 * 1024) return deny("INVALID_FILE");
    await trackStoredFile(
      ctx,
      current.op.organizationId,
      args.rawId,
      current.op.usageCaptureKey ? `capture:${current.op.usageCaptureKey}` : undefined,
    );
    return ctx.db.insert("captureBatches", {
      usageKey: current.op.usageCaptureKey,
      storedBytes: metadata.size,
      streamId: current.stream._id,
      operationId: args.operationId,
      ownerVersion: current.stream.version,
      requestNsu: args.nsu,
      mode: args.mode,
      rawId: args.rawId,
      rawHash: args.rawHash,
      ...(args.httpStatus !== undefined ? { httpStatus: args.httpStatus } : {}),
      saved: 0,
      committed: false,
      createdAt: Date.now(),
    });
  },
});
export const describe = internalMutation({
  args: {
    ...claimFields,
    batchId: v.id("captureBatches"),
    status: v.string(),
    lastNsu: v.union(v.string(), v.null()),
    maxNsu: v.union(v.string(), v.null()),
    count: v.number(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (!(await captureClaim(ctx, args))) return false;
    const batch = await ctx.db.get("captureBatches", args.batchId);
    if (!batch || batch.operationId !== args.operationId || args.count < 0 || args.count > 50)
      return deny("OPERATION_CONFLICT");
    await ctx.db.patch("captureBatches", batch._id, {
      status: args.status,
      lastNsu: args.lastNsu ?? undefined,
      maxNsu: args.maxNsu ?? undefined,
      envelopeCount: args.count,
    });
    if (args.count === 0 && batch.usageKey) {
      const op = (await ctx.db.get("operations", args.operationId))!;
      await commitCapacity(ctx, op.organizationId, "filesBytes", `capture:${batch.usageKey}`, 0);
      await commitUsage(
        ctx,
        op.organizationId,
        "bytes",
        `capture:${batch.usageKey}`,
        batch.storedBytes ?? 0,
      );
    }
    return true;
  },
});
/** `tpEvento` as the parser reads it (#29); anything else never reaches `captureEnvelopes`. */
const EVENT_TYPE = /^\d{6}$/;
/** One envelope of an answer, as the worker parsed it and stored its file. */
const envelopeItem = v.object({
  nsu: v.string(),
  schema: v.string(),
  sha256: v.string(),
  // Optional: a worker started before #29 deployed sends no type and must not fail the slice.
  eventType: v.optional(v.union(v.string(), v.null())),
  storageId: v.id("_storage"),
  size: v.number(),
});
/**
 * How a slice ended. `saved`: how many items of the slice, from the first, are durable (written
 * now or already there); the worker deletes the files of the items from `saved` on. `stop` says
 * why the rest was not written: `changed`, the claim is no longer this attempt's and nothing of
 * the slice was written; `conflict`, the item at `saved` repeats a stored NSU of the stream with
 * other content, and the stream went to attention with `NSU_CONTENT_CONFLICT` in the same
 * transaction as the items before it.
 */
const sliceResult = v.object({
  saved: v.number(),
  stop: v.union(v.null(), v.literal("changed"), v.literal("conflict")),
});
type SliceResult = Infer<typeof sliceResult>;

/**
 * Writes one slice of an answer's envelopes, in order, at positions `from`, `from + 1`, ... in
 * the caller's transaction (#163). Each item keeps the rules of a single envelope: an entry
 * already at its position is idempotent (the repeated file is deleted); otherwise its position
 * must be the next one to save; a stored NSU of the stream with the same content is reused (the
 * file is deleted), with other content it stops in attention; a new one must fit
 * `CAPTURE_RESERVED_BYTES` and becomes a tracked file, an original and an envelope. Every item
 * gets its `captureBatchEntries` row. The slice that saves the batch's last envelope closes its
 * capacity and byte usage. A refusal (`deny`) rolls back the whole slice.
 */
async function saveSlice(
  ctx: MutationCtx,
  claim: Claim,
  batchId: Id<"captureBatches">,
  from: number,
  items: Infer<typeof envelopeItem>[],
): Promise<SliceResult> {
  const current = await captureClaim(ctx, claim);
  if (!current) return { saved: 0, stop: "changed" };
  const batch = await ctx.db.get("captureBatches", batchId);
  if (
    !batch ||
    batch.operationId !== claim.operationId ||
    batch.committed ||
    items.length < 1 ||
    items.length > CAPTURE_ENVELOPE_SLICE ||
    !Number.isSafeInteger(from)
  )
    return deny("OPERATION_CONFLICT");
  let saved = batch.saved;
  let storedBytes = batch.storedBytes ?? 0;
  let handled = 0;
  let stop: SliceResult["stop"] = null;
  for (const [index, item] of items.entries()) {
    const position = from + index;
    if (position < 0 || position >= (batch.envelopeCount ?? 0)) return deny("OPERATION_CONFLICT");
    const entry = await ctx.db
      .query("captureBatchEntries")
      .withIndex("by_batchId_position", (q) => q.eq("batchId", batch._id).eq("position", position))
      .unique();
    if (entry) {
      await ctx.storage.delete(item.storageId);
      handled++;
      continue;
    }
    if (
      position !== saved ||
      (typeof item.eventType === "string" && !EVENT_TYPE.test(item.eventType))
    )
      return deny("OPERATION_CONFLICT");
    // Sees the envelopes this slice inserted: a repeated NSU inside the slice is reused too.
    let existing = await ctx.db
      .query("captureEnvelopes")
      .withIndex("by_streamId_nsu", (q) => q.eq("streamId", current.stream._id).eq("nsu", item.nsu))
      .unique();
    if (existing && (existing.sha256 !== item.sha256 || existing.schema !== item.schema)) {
      await captureAttention(ctx, current.stream, "NSU_CONTENT_CONFLICT");
      stop = "conflict";
      break;
    }
    if (!existing) {
      const metadata = await ctx.db.system.get("_storage", item.storageId);
      if (
        !metadata ||
        metadata.size !== item.size ||
        storedBytes + item.size > CAPTURE_RESERVED_BYTES
      )
        return deny("INVALID_FILE");
      await trackStoredFile(
        ctx,
        current.op.organizationId,
        item.storageId,
        batch.usageKey ? `capture:${batch.usageKey}` : undefined,
      );
      const artifactId = await insertOriginal(ctx, {
        organizationId: current.op.organizationId,
        projectId: current.op.projectId,
        companyId: current.op.companyId,
        environment: current.op.environment,
        captureStreamId: current.stream._id,
        source: "distribution-xml",
        storageId: item.storageId,
        sha256: item.sha256,
        size: item.size,
        importedAt: Date.now(),
      });
      const id = await ctx.db.insert("captureEnvelopes", {
        streamId: current.stream._id,
        batchId: batch._id,
        nsu: item.nsu,
        schema: item.schema,
        sha256: item.sha256,
        ...(item.eventType ? { eventType: item.eventType } : {}),
        artifactId,
      });
      existing = (await ctx.db.get("captureEnvelopes", id))!;
      storedBytes += item.size;
    } else await ctx.storage.delete(item.storageId);
    await ctx.db.insert("captureBatchEntries", {
      batchId: batch._id,
      position,
      envelopeId: existing._id,
    });
    saved++;
    handled++;
  }
  if (saved === batch.saved) return { saved: handled, stop };
  await ctx.db.patch("captureBatches", batch._id, { saved, storedBytes });
  if (saved === batch.envelopeCount && batch.usageKey) {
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
      storedBytes,
    );
  }
  return { saved: handled, stop };
}
const claimOf = (args: Claim): Claim => ({
  operationId: args.operationId,
  generation: args.generation,
  fence: args.fence,
});
/**
 * Up to `CAPTURE_ENVELOPE_SLICE` envelopes of the batch, from position `from`, in one transaction
 * (#163): the worker's way to persist an answer.
 */
export const envelopes = internalMutation({
  args: {
    ...claimFields,
    batchId: v.id("captureBatches"),
    from: v.number(),
    items: v.array(envelopeItem),
  },
  returns: sliceResult,
  handler: (ctx, args) => saveSlice(ctx, claimOf(args), args.batchId, args.from, args.items),
});
export const failed = internalMutation({
  // `cut`: the worker's reading of the Freecorps cut, made with the reading that gave the code.
  // `discard`: the stored answer stays only as evidence, and the next query asks the source again
  // instead of reading it (the ADN, whose queue a read does not consume).
  args: {
    ...claimFields,
    code: v.string(),
    cut: v.optional(v.boolean()),
    discard: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const current = await captureClaim(ctx, args);
    if (current) {
      const batch = await ctx.db
        .query("captureBatches")
        .withIndex("by_operationId", (q) => q.eq("operationId", current.op._id))
        .unique();
      if (batch && args.discard)
        await ctx.db.patch("captureBatches", batch._id, { committed: true });
      if (batch?.usageKey)
        await commitUsage(
          ctx,
          current.op.organizationId,
          "bytes",
          `capture:${batch.usageKey}`,
          batch.storedBytes ?? 0,
        );
      else if (args.code === "FISCAL_TRANSPORT_DISABLED" && current.op.usageCaptureKey) {
        if (!current.op.uncertain)
          await releaseCapacity(
            ctx,
            current.op.organizationId,
            "filesBytes",
            `capture:${current.op.usageCaptureKey}`,
          );
        await releaseUsage(
          ctx,
          current.op.organizationId,
          "bytes",
          `capture:${current.op.usageCaptureKey}`,
        );
      }
      await captureAttention(ctx, current.stream, args.code, args.cut);
    }
    return null;
  },
});
export const checkpoint = internalMutation({
  args: { operationId: v.id("operations"), response: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = await ctx.db.get("operations", args.operationId);
    if (!op) return deny("NOT_FOUND");
    const current = await captureClaim(ctx, {
      operationId: op._id,
      generation: op.generation,
      fence: op.fence,
    });
    if (!current || op.stage !== "response") return deny("OPERATION_CONFLICT");
    const stream = current.stream;
    const batch = await ctx.db
      .query("captureBatches")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    if (!batch || batch.saved !== batch.envelopeCount) return deny("BATCH_INCOMPLETE");
    if (batch.committed) return null;
    if (batch.mode === "consChNFe") return deny("OPERATION_CONFLICT");
    const entries = await ctx.db
      .query("captureBatchEntries")
      .withIndex("by_batchId_position", (q) => q.eq("batchId", batch._id))
      .take(50);
    let checkpoint = stream.checkpoint,
      code: string | undefined,
      received = stream.received;
    let sourceCursor = stream.sourceCursor,
      mode = stream.mode,
      nextAllowedAt = stream.nextAllowedAt,
      queuePending = false,
      recovery = stream.recovery;
    /** The next query's time when a branch decides it; otherwise the source windows below. */
    let decided: number | undefined;
    /** Consecutive 999 with this one (#195); absent after any other answer or refusal. */
    let sourceErrors: number | undefined;
    if (batch.mode === "consNSU" && batch.status === "138") {
      const only =
        entries.length === 1 ? await ctx.db.get("captureEnvelopes", entries[0]!.envelopeId) : null;
      if (!only || only.nsu !== batch.requestNsu) {
        await captureAttention(ctx, stream, "RECONCILIATION_INCOMPLETE");
        await ctx.db.patch("captureBatches", batch._id, { committed: true });
        return null;
      }
    }
    // Only an answer's `ultNSU` bounds this stream: a 656 carries another system's last query of
    // the CNPJ, and a refusal may carry zero (#421).
    if (
      (batch.status === "137" || batch.status === "138") &&
      batch.lastNsu &&
      batch.mode === "distNSU" &&
      batch.lastNsu < stream.checkpoint
    ) {
      await captureAttention(ctx, stream, "SOURCE_CURSOR_REGRESSION");
      await ctx.db.patch("captureBatches", batch._id, { committed: true });
      return null;
    }
    if (batch.status === "138" && batch.mode === "distNSU" && batch.lastNsu === stream.checkpoint) {
      await captureAttention(ctx, stream, "REPEATED_NSU");
      await ctx.db.patch("captureBatches", batch._id, { committed: true });
      return null;
    }
    // The site waits the company's interval at the end of the queue (ADR 0007, §4).
    const endOfQueue = async () => {
      if (!isSiteCapture(op)) return CAPTURE_HOUR;
      const company = await ctx.db.get("companies", op.companyId);
      const release = company ? await captureRelease(ctx, company) : null;
      return releaseIntervalHours(release?.minIntervalHours) * CAPTURE_HOUR;
    };
    if (batch.mode === "consNSU" && (batch.status === "138" || batch.status === "137")) {
      // One step of a gap recovery, or of the reconciliation of an uncertain query (#419).
      const step = await recoveryStep(ctx, op, stream, batch, await endOfQueue());
      ({ checkpoint, received, sourceCursor, mode, code, recovery } = step);
      decided = step.window;
    } else if (batch.status === "138") {
      for (const entry of entries) {
        const envelope = (await ctx.db.get("captureEnvelopes", entry.envelopeId))!;
        if (envelope.nsu <= checkpoint) continue;
        if (BigInt(envelope.nsu) !== BigInt(checkpoint) + 1n && checkpoint !== ZERO_NSU) {
          code = "NSU_GAP";
          mode = "consNSU";
          break;
        }
        if (checkpoint === ZERO_NSU && BigInt(envelope.nsu) > 1n) code = "HISTORY_LIMITED";
        if (!envelope.operationId) {
          await admitEnvelope(ctx, op, envelope);
          received++;
        }
        checkpoint = envelope.nsu;
      }
      sourceCursor = batch.lastNsu;
      if (sourceCursor && checkpoint < sourceCursor) {
        mode = "consNSU";
        code ??= "RECONCILING_GAP";
      } else if (sourceCursor && checkpoint === sourceCursor) mode = "distNSU";
      if (mode === "distNSU" && checkpoint === batch.lastNsu && checkpoint !== batch.maxNsu) {
        nextAllowedAt = Date.now() + 1000;
        queuePending = true;
      }
    } else if (batch.status === "137") {
      code = "NO_DOCUMENTS";
      if (batch.lastNsu && batch.lastNsu > checkpoint) {
        sourceCursor = batch.lastNsu;
        mode = "consNSU";
        code = "RECONCILING_GAP";
      }
    } else if (batch.status === "656") {
      code = "SOURCE_CONSUMPTION_BLOCKED";
      // The operation succeeds (the response is durable), so the monitors count it here.
      await recordSourceFailure(ctx, op, code);
      // Someone spends the CNPJ's quota: a day of halved recovery budget (#419). Dated by the
      // answer, like the hour below: a 656 kept and committed only on a later resume (an
      // unreadable answer, adopted by the resume's operation) must not block from that resume.
      await captureAudit(ctx, stream, RECOVERY_BACKOFF, "system", {
        batchId: batch._id,
        at: batch.createdAt,
      });
      // Mode and cursor stay as they were (#421). In a 656, NT 2014.002 v1.40 (§3.11.4.1,
      // "Observação") returns in `ultNSU` the NSU of the last query made for the CNPJ, by any
      // application of the actor, not a bound of what this stream received nor of a gap in it.
      // Taking it as the source cursor turned the rest of the queue into a `consNSU` recovery
      // of one NSU per hour, while `distNSU` from the checkpoint reads up to 50 per query; and
      // the checkpoint never jumps there, which would skip documents. The value stays in the
      // batch for diagnosis; the stream only waits the source's hour, below.
    } else {
      code = `SOURCE_${batch.status}`;
      if (batch.status === "999") {
        sourceErrors = (stream.sourceErrors ?? 0) + 1;
        // Each 999 reaches the monitors, the retried ones too (#195).
        await recordSourceFailure(ctx, op, code);
      }
      // An uncertain first request can probe checkpoint + 1 before knowing
      // whether that NSU exists. Only a consistent source boundary can end
      // that probe; never discard a previously known gap or move checkpoint.
      if (rejectedProbeReachedEnd(stream, batch)) {
        sourceCursor = checkpoint;
        mode = "distNSU";
      }
    }
    // A `distNSU` answer that revealed a gap starts its recovery (#419). After a 138 the first
    // `consNSU` goes right away: the NT asks for an hour after a 137, not between `consNSU`.
    if (mode === "distNSU") recovery = undefined;
    else if (batch.mode === "distNSU") {
      recovery = newRecovery(stream, batch);
      if (batch.status === "138")
        decided = Math.max(
          Date.now() + RECOVERY_STEP_MS,
          await recoverySlot(ctx, stream._id, Date.now()),
        );
    }
    // The NT's hour after a 656 runs from the answer (`batch.createdAt`, saved right after it
    // arrived), not from this commit, which may be a resume hours later.
    let window =
      decided ??
      (batch.status === "138" && batch.mode === "distNSU"
        ? nextAllowedAt
        : Math.max(
            nextAllowedAt,
            (batch.status === "656" ? batch.createdAt : Date.now()) + CAPTURE_HOUR,
          ));
    // At the end of the queue the site waits the company's interval; pending queues,
    // reconciliation and rejections keep the source windows.
    if (
      isSiteCapture(op) &&
      batch.mode === "distNSU" &&
      mode === "distNSU" &&
      !queuePending &&
      (batch.status === "138" || (batch.status === "137" && code === "NO_DOCUMENTS"))
    )
      window = Math.max(window, Date.now() + (await endOfQueue()));
    // A retried 999 asks no sooner than the end of the queue would (#195): the retry spends no
    // more of the CNPJ's queries than the release allows.
    const retrying = sourceErrors !== undefined && sourceErrors < SOURCE_ERROR_ATTENTION;
    if (retrying) window = Math.max(window, Date.now() + (await endOfQueue()));
    // Only an answer (137/138) tells where the source's queue ends (#494): a refusal's `maxNSU`
    // (656, 589, …) may be zero or another bound, and stays in the batch for diagnosis.
    const answered = ["137", "138"].includes(batch.status!);
    // Receipt and checkpoint commit together, after raw response and every envelope are durable.
    await ctx.db.patch("captureBatches", batch._id, { committed: true });
    await ctx.db.patch("captureStreams", stream._id, {
      checkpoint,
      sourceCursor,
      sourceMaxNsu: answered ? (batch.maxNsu ?? stream.sourceMaxNsu) : stream.sourceMaxNsu,
      mode,
      nextAllowedAt: window,
      received,
      lastSuccessAt: answered ? Date.now() : stream.lastSuccessAt,
      code,
      recovery,
      // The count survives only while the stream retries; attention and any other answer clear it.
      sourceErrors: retrying ? sourceErrors : undefined,
    });
    const updated = (await ctx.db.get("captureStreams", stream._id))!;
    const own = { code, batchId: batch._id };
    await captureAudit(ctx, updated, "checkpoint_committed", "system", own);
    if (retrying) {
      await captureAudit(ctx, updated, SOURCE_RETRY, "system", own);
      return null;
    }
    if (
      code &&
      [
        "SOURCE_CURSOR_UNKNOWN",
        "RECONCILIATION_INCOMPLETE",
        "RECONCILIATION_UNAVAILABLE",
        "SOURCE_CONSUMPTION_BLOCKED",
      ].includes(code)
    )
      await captureAttention(ctx, updated, code);
    else if (!["137", "138", "108", "109"].includes(batch.status!))
      await captureAttention(ctx, updated, code!);
    return null;
  },
});
export const published = internalMutation({
  args: { operationId: v.id("operations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = await ctx.db.get("operations", args.operationId);
    if (!op || op.state !== "succeeded") return null;
    const request = JSON.parse(op.request) as { streamId: Id<"captureStreams"> };
    const stream = await ctx.db.get("captureStreams", request.streamId);
    if (
      !stream ||
      stream.operationId !== op._id ||
      stream.state !== "active" ||
      !captureServiceOpen(stream)
    )
      return null;
    if (!(await executionAllowed(ctx, op))) {
      await captureAttention(ctx, stream, "ACCESS_REVOKED");
      return null;
    }
    // A fiscal proof advances only by explicit operator action, preserving the
    // source window and committed checkpoint even if the caller disconnects.
    if (requirePlatformEnvironment().fiscalEnv !== "disabled") {
      await ctx.db.patch("captureStreams", stream._id, {
        state: "paused",
        version: stream.version + 1,
        code: "FISCAL_PROOF_STEP_COMPLETE",
      });
      await captureAudit(ctx, stream, "proof_step_complete", "system", {
        code: "FISCAL_PROOF_STEP_COMPLETE",
      });
      return null;
    }
    const operationId = await continueOperation(
      ctx,
      op,
      streamTaskOf(stream.service),
      JSON.stringify({ streamId: stream._id, version: stream.version }),
      stream.nextAllowedAt,
    );
    await ctx.db.patch("captureStreams", stream._id, { operationId });
    return null;
  },
});

/** Shortest wait before a quota pause is checked again, so a check never loops on itself. */
const USAGE_RECHECK_MS = 60_000;
/**
 * When the plan admits a new capture query in the environment: now, a later instant (the next period, or the start
 * of a plan not yet in force) or null when only a new plan can (an ended plan, or none with the
 * finite quotas a production capture requires, #429).
 */
async function usageEligibleAt(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  environment: UsageEnvironment,
  admittedKey?: string,
) {
  const now = Date.now();
  const plan = await planFor(ctx, organizationId);
  if (capturePlanRequired(environment) && capturePlanMissing(plan)) return null;
  if (plan && plan.startsAt > now) return plan.startsAt;
  if (plan && planEnded(plan, now)) return null;
  if (
    !admittedKey ||
    !(await capacityEvent(ctx, organizationId, "filesBytes", `capture:${admittedKey}`))
  ) {
    try {
      await checkCapacity(ctx, organizationId, "filesBytes", CAPTURE_RESERVED_BYTES);
      await checkCapacity(ctx, organizationId, "databaseBytes", 1);
    } catch (error) {
      if (!usageError(error)) throw error;
      // Stock has no monthly reset. A plan change, finished inventory or explicit resume
      // rechecks it; a full disk must not create a loop of scheduled fiscal attempts.
      return null;
    }
  }
  try {
    await requireQuota(ctx, organizationId, environment, "captures");
    await requireQuota(ctx, organizationId, environment, "bytes", CAPTURE_RESERVED_BYTES);
    return now;
  } catch (error) {
    if (!usageError(error)) throw error;
    // The quota resets when the plan's quota period ends: the civil month, or its anchor's month.
    return quotaPeriod(plan, now).endsAt;
  }
}

/**
 * Resumes by itself a production capture of the site that paused for a cause now gone (#418):
 * the quota or the plan's term (`USAGE_PAUSES`), or the lack of a usable A1 of the company's own
 * (`CERTIFICATE_UNAVAILABLE`). Scheduled by stream for its version, by the pause itself, by a new
 * plan, bought by card or assigned (`usage.assignPlan`), or by the activation of a certificate
 * (`certificates.finish`).
 * Nothing happens if a person acted in the meantime, if the cause holds (a quota check waits
 * again for its instant), or if the source of the paused query lost its access: then a person
 * resumes. The next query continues the paused one, as a resume in the console would, under the
 * company's release and its current A1.
 */
export const resumeEligible = internalMutation({
  args: { streamId: v.id("captureStreams"), version: v.number() },
  returns: v.null(),
  handler: async (ctx, { streamId, version }) => {
    const stream = await ctx.db.get("captureStreams", streamId);
    if (
      !stream ||
      stream.version !== version ||
      stream.state !== "attention" ||
      !stream.code ||
      !RESUMABLE_PAUSES.includes(stream.code) ||
      !captureServiceOpen(stream)
    )
      return null;
    const op = stream.operationId ? await ctx.db.get("operations", stream.operationId) : null;
    if (
      !op ||
      op.state !== "paused" ||
      op.code !== stream.code ||
      !isSiteCapture(op) ||
      op.organizationId !== stream.organizationId ||
      op.companyId !== stream.companyId ||
      op.projectId !== stream.projectId
    )
      return null;
    if (USAGE_PAUSES.includes(stream.code)) {
      const at = await usageEligibleAt(ctx, op.organizationId, op.environment, op.usageCaptureKey);
      if (at === null) return null;
      if (at > Date.now()) {
        await scheduleResume(ctx, stream, Math.max(at, Date.now() + USAGE_RECHECK_MS));
        return null;
      }
    }
    const pin = await siteCapturePin(ctx, op);
    const parent = pin ? { ...op, certificate: pin } : null;
    if (!parent || !(await executionAllowed(ctx, parent))) return null;
    const next = stream.version + 1;
    const operationId = await continueOperation(
      ctx,
      parent,
      streamTaskOf(stream.service),
      JSON.stringify({ streamId: stream._id, version: next, previousOperationId: op._id }),
      Math.max(Date.now(), stream.nextAllowedAt),
    );
    // An uncertain query is reconciled first, as a resume in the console does.
    await ctx.db.patch("captureStreams", stream._id, {
      state: "active",
      version: next,
      operationId,
      code: undefined,
      mode: op.uncertain && stream.service !== "nfse-distribution" ? "consNSU" : stream.mode,
    });
    await captureAudit(ctx, (await ctx.db.get("captureStreams", stream._id))!, "resumed");
    return null;
  },
});

/**
 * #50 runner only, through the deploy key: the console project that owns a stream activated
 * in the console (ADR 0005). The proof policy names it before transport is enabled.
 */
export const proofConsoleProject = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.id("projects"),
  handler: async (ctx, { organizationId }) => {
    if (requirePlatformEnvironment().profile !== "validation")
      throw new Error("FISCAL_PROOF_DENIED");
    const members = await ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_state", (q) =>
        q.eq("organizationId", organizationId).eq("state", "active"),
      )
      .take(2);
    if (members.length !== 1) throw new Error("FISCAL_PROOF_DENIED");
    return ensureConsoleProject(ctx, members[0]!);
  },
});
