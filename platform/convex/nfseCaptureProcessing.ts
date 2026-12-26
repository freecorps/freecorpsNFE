import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { releaseCapacity } from "./lib/capacityCore";
import { captureAttention, captureAudit, captureClaim } from "./lib/captureCore";
import { admitEnvelope, nsuAfter } from "./lib/captureGap";
import {
  ADN_DOCUMENTS,
  ADN_EMPTY,
  ADN_RETRY_MS,
  CAPTURE_HOUR,
  isNfseCapture,
  releaseIntervalHours,
  ZERO_NSU,
} from "./lib/captureValues";
import { nfseCaptureRelease } from "./lib/nfseCaptureRelease";
import { recordSourceFailure } from "./lib/operationCore";
import { claimFields } from "./lib/operationValues";
import { deny } from "./lib/organizationAccess";
import { isSiteCapture } from "./lib/siteCapture";
import { releaseUsage } from "./lib/usageCore";

/** Consecutive 401 or 403 that stop the stream: the first ones may be the ADN's own failure. */
const ACCESS_DENIED_ATTENTION = 3;
const MIN_RETRY_MS = 60_000;
const MAX_RETRY_MS = 24 * CAPTURE_HOUR;

/** Until when the queue rests after its end: the company's interval, chosen at the release. */
async function endOfQueue(ctx: MutationCtx, op: Doc<"operations">) {
  if (!isSiteCapture(op)) return CAPTURE_HOUR;
  const company = await ctx.db.get("companies", op.companyId);
  const release = company ? await nfseCaptureRelease(ctx, company) : null;
  return releaseIntervalHours(release?.minIntervalHours) * CAPTURE_HOUR;
}

/**
 * Commits a page of the ADN (ADR 0018, §4): the checkpoint moves only over the contiguous records
 * already stored, never to a number of the answer. A skipped NSU, a page that brings nothing new
 * or a record without a legible XML stops the stream in attention at the last contiguous record,
 * and a resume asks for the same page again.
 */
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
    if (!current || op.stage !== "response" || !isNfseCapture(op.task))
      return deny("OPERATION_CONFLICT");
    const { stream } = current;
    const batch = await ctx.db
      .query("captureBatches")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    if (!batch || batch.saved !== batch.envelopeCount) return deny("BATCH_INCOMPLETE");
    if (batch.committed) return null;
    if (batch.status !== ADN_DOCUMENTS && batch.status !== ADN_EMPTY)
      return deny("OPERATION_CONFLICT");
    const { full, stop } = JSON.parse(args.response) as {
      full: boolean;
      stop?: "ADN_XML_UNREADABLE";
    };
    const entries = await ctx.db
      .query("captureBatchEntries")
      .withIndex("by_batchId_position", (q) => q.eq("batchId", batch._id))
      .take(50);
    let { checkpoint, received } = stream;
    let code: string | undefined = batch.status === ADN_EMPTY ? "NO_DOCUMENTS" : undefined;
    let attention: typeof stop | "NSU_GAP" | "REPEATED_NSU" = stop;
    for (const entry of entries) {
      const envelope = (await ctx.db.get("captureEnvelopes", entry.envelopeId))!;
      if (envelope.nsu <= checkpoint) continue;
      if (envelope.nsu !== nsuAfter(checkpoint)) {
        // The first record of a new stream is where the ADN's history begins, not a gap.
        if (checkpoint !== ZERO_NSU) {
          attention = "NSU_GAP";
          break;
        }
        code = "HISTORY_LIMITED";
      }
      if (!envelope.operationId) {
        await admitEnvelope(ctx, op, envelope);
        received++;
      }
      checkpoint = envelope.nsu;
    }
    if (batch.status === ADN_DOCUMENTS && checkpoint === stream.checkpoint)
      attention ??= "REPEATED_NSU";
    await ctx.db.patch("captureBatches", batch._id, { committed: true });
    await ctx.db.patch("captureStreams", stream._id, {
      checkpoint,
      received,
      code,
      // A stop waits for a person, who resumes without the interval of the queue's end.
      nextAllowedAt:
        Date.now() + (attention ? ADN_RETRY_MS : full ? 1000 : await endOfQueue(ctx, op)),
      lastSuccessAt: Date.now(),
      sourceErrors: undefined,
    });
    const updated = (await ctx.db.get("captureStreams", stream._id))!;
    await captureAudit(ctx, updated, "checkpoint_committed", "system", {
      code,
      batchId: batch._id,
    });
    if (attention) await captureAttention(ctx, updated, attention);
    return null;
  },
});

/** `Retry-After` in milliseconds from `now`, seconds or an HTTP date, within our own bounds. */
export function retryDelay(retryAfter: string | null, now: number) {
  const value = retryAfter?.trim() ?? "";
  const asked = /^\d{1,9}$/.test(value)
    ? Number(value) * 1000
    : value
      ? Date.parse(value) - now
      : NaN;
  if (!Number.isFinite(asked)) return ADN_RETRY_MS;
  return Math.min(MAX_RETRY_MS, Math.max(MIN_RETRY_MS, asked));
}

/**
 * The ADN answered that it cannot serve the query now (401, 403, 429 or 5xx): the checkpoint
 * stays, the failure reaches the monitors and the same query goes again after `Retry-After`,
 * under the usage it already charged. Returns until when, or null when the third access refusal
 * in a row stopped the stream.
 */
export const postponed = internalMutation({
  args: { ...claimFields, code: v.string(), retryAfter: v.union(v.string(), v.null()) },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const current = await captureClaim(ctx, args);
    if (!current || !isNfseCapture(current.op.task)) return null;
    const { op, stream } = current;
    await recordSourceFailure(ctx, op, args.code);
    const denied = args.code === "ADN_ACCESS_DENIED" ? (stream.sourceErrors ?? 0) + 1 : undefined;
    const until = Date.now() + retryDelay(args.retryAfter, Date.now());
    await ctx.db.patch("captureStreams", stream._id, {
      nextAllowedAt: until,
      code: args.code,
      sourceErrors: denied,
    });
    const updated = (await ctx.db.get("captureStreams", stream._id))!;
    if (denied === undefined || denied < ACCESS_DENIED_ATTENTION) {
      await captureAudit(ctx, updated, "source_postponed", "system", { code: args.code });
      return until;
    }
    // No answer will come under this usage: what it reserved goes back.
    if (op.usageCaptureKey) {
      const key = `capture:${op.usageCaptureKey}`;
      await releaseCapacity(ctx, op.organizationId, "filesBytes", key);
      await releaseUsage(ctx, op.organizationId, "bytes", key);
    }
    await captureAttention(ctx, updated, args.code);
    return null;
  },
});
