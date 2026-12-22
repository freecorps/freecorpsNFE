import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { captureKeyTask } from "./lib/captureValues";
import { certificateAudit } from "./lib/certificateAccess";
import { companyArchived } from "./lib/companyArchive";
import { originalSource } from "./lib/documentValues";
import {
  MANIFEST_ACTION,
  MANIFEST_RESPONSE_BYTES,
  decide,
  manifestationOf,
  manifestProfile,
  noteForAwareness,
  sendsOf,
} from "./lib/manifestation";
import {
  MANIFEST_HOUR,
  awarenessDeadline,
  isBusy,
  isManifestTask,
  isRegistered,
  isSettled,
  isUncertain,
  outcomeOf,
} from "./lib/manifestationValues";
import { recordAudit } from "./lib/operationalAudit";
import {
  activeClaim,
  continueOperation,
  endManifestOperation,
  recordSourceFailure,
  retryOperation,
  waitOperation,
  type Claim,
} from "./lib/operationCore";
import { raiseOperationAlert } from "./lib/operationRecovery";
import { claimFields } from "./lib/operationValues";
import { siteCapturePin } from "./lib/siteCapture";

/**
 * The mutations of `manifestTask` (#590), around the one request `manifestationWorker.execute`
 * sends. Two rules hold them together: a send is marked only under a live claim and every gate
 * (`mark`), and what the service answered belongs to the send, so keeping it (`keep`) and reading
 * it (`record`) ask for no claim, certificate, access nor person.
 */

/** The call ends this long before the lease, so its answer is kept by the attempt that asked. */
const LEASE_MARGIN_MS = 10_000;
const CALL_TIMEOUT_MS = 25_000;
const MIN_CALL_MS = 5_000;
/** Waits of the watch over an answer nobody read; after the last one Freecorps is told. */
const WATCH_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * MANIFEST_HOUR, 12 * MANIFEST_HOUR];
/** Time the source takes to release the XML after the event, before the search by key. */
export const XML_SEARCH_DELAY_MS = 5 * 60_000;

async function claimed(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  return op && op.stage === "calling" && isManifestTask(op.task) ? op : null;
}

/**
 * What this attempt does now. A wait or an end is applied here, in the transaction that decided
 * it, and returns `null`, as does a claim already lost: the worker has nothing else to do.
 */
export const prepare = internalMutation({
  args: claimFields,
  returns: v.union(
    v.null(),
    v.object({ kind: v.literal("read"), sendId: v.id("nfeManifestationSends") }),
    v.object({
      kind: v.literal("send"),
      profile: v.union(v.literal("site"), v.literal("local")),
      accessKey: v.string(),
      /** Signed bytes to repeat, or the original a new event is signed from. */
      event: v.union(v.string(), v.null()),
      note: v.union(v.object({ source: originalSource, cnpj: v.string() }), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const op = await claimed(ctx, args);
    if (!op) return null;
    const step = await decide(ctx, op);
    if (step.kind === "read") return { kind: "read" as const, sendId: step.sendId };
    if (step.kind === "stop") {
      await endManifestOperation(ctx, op, step.registered ? "succeeded" : "failed", step.code);
      return null;
    }
    if (step.kind === "wait") {
      const own = await ctx.db
        .query("nfeManifestationSends")
        .withIndex("by_operationId_and_generation_and_fence", (q) =>
          q.eq("operationId", op._id).eq("generation", op.generation).eq("fence", op.fence),
        )
        .first();
      // Only an attempt whose own request may have left unanswered spends an attempt; a busy
      // service or a window gives it back.
      if (own && isUncertain(own)) await retryOperation(ctx, op, true, step.code, step.until);
      else await waitOperation(ctx, op, step.code, step.until);
      return null;
    }
    const profile = manifestProfile(op.environment);
    const row = await manifestationOf(ctx, op);
    if (!profile || !row) return null;
    return {
      kind: "send" as const,
      profile,
      accessKey: row.accessKey,
      event: step.event,
      note: step.event === null ? step.note : null,
    };
  },
});

/** The worker read the original and the note may not be acknowledged: the operation ends. */
export const refuse = internalMutation({
  args: { ...claimFields, code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = await claimed(ctx, args);
    if (op) await endManifestOperation(ctx, op, "failed", args.code);
    return null;
  },
});

/**
 * Marks one send, with its signed bytes, before the network. Every gate and every send of the row
 * is read again here: with a different event while another is of unknown fate, a note that got its
 * XML or was cancelled, or a wait another note of the company opened, nothing is marked.
 */
export const mark = internalMutation({
  args: {
    ...claimFields,
    lot: v.string(),
    event: v.string(),
    /** `dhRecbto` of the original a new event was signed from. */
    receivedAt: v.union(v.string(), v.null()),
  },
  returns: v.union(
    v.null(),
    v.object({ sendId: v.id("nfeManifestationSends"), timeoutMs: v.number() }),
  ),
  handler: async (ctx, args) => {
    const op = await claimed(ctx, args);
    if (!op) return null;
    const now = Date.now();
    const timeoutMs = Math.min(CALL_TIMEOUT_MS, op.leaseUntil - LEASE_MARGIN_MS - now);
    if (timeoutMs < MIN_CALL_MS) return null;
    const step = await decide(ctx, op, now);
    const row = await manifestationOf(ctx, op);
    if (step.kind !== "send" || !row) return null;
    if (step.event === null) {
      const deadline = awarenessDeadline(args.receivedAt);
      if (deadline === null || now >= deadline) return null;
    } else if (step.event !== args.event) return null;
    const signer = step.event === null ? op.certificate?.id : step.signer;
    const sendId = await ctx.db.insert("nfeManifestationSends", {
      organizationId: op.organizationId,
      companyId: op.companyId,
      environment: op.environment,
      manifestationId: row._id,
      operationId: op._id,
      generation: op.generation,
      fence: op.fence,
      request: row.request,
      lot: args.lot,
      event: args.event,
      ...(signer ? { signerCertificateId: signer } : {}),
      ...(op.certificate ? { certificateId: op.certificate.id } : {}),
      startedAt: now,
      deadline: now + timeoutMs,
    });
    return { sendId, timeoutMs };
  },
});

/**
 * Keeps what came back for a marked send: the answer, or why there is none. It checks only the
 * send (marked by this operation, still without an answer), since the authority's answer is a fact
 * whatever happened to the claim, the access or the certificate during the call.
 */
export const keep = internalMutation({
  args: {
    sendId: v.id("nfeManifestationSends"),
    operationId: v.id("operations"),
    result: v.union(
      v.object({
        kind: v.literal("answer"),
        httpStatus: v.number(),
        body: v.bytes(),
        sha256: v.string(),
      }),
      v.object({ kind: v.literal("failure"), code: v.string(), unsent: v.boolean() }),
    ),
  },
  returns: v.boolean(),
  handler: async (ctx, { sendId, operationId, result }) => {
    const send = await ctx.db.get("nfeManifestationSends", sendId);
    if (!send || send.operationId !== operationId || send.answeredAt !== undefined) return false;
    if (result.kind === "failure") {
      if (send.failure !== undefined || send.unsent !== undefined) return false;
      const facts = result.unsent ? { unsent: result.code } : { failure: result.code };
      await ctx.db.patch("nfeManifestationSends", sendId, facts);
      return true;
    }
    if (result.body.byteLength > MANIFEST_RESPONSE_BYTES) return false;
    await ctx.db.patch("nfeManifestationSends", sendId, {
      httpStatus: result.httpStatus,
      response: result.body,
      responseSha256: result.sha256,
      answeredAt: Date.now(),
    });
    // The reading is scheduled with the answer, so a worker that dies here loses nothing; the
    // watch is a mutation, which Convex runs exactly once, and covers a reading action that dies.
    await ctx.scheduler.runAfter(0, internal.manifestationWorker.read, { sendId });
    await ctx.scheduler.runAfter(WATCH_MS[0]!, internal.manifestationProcessing.watch, {
      sendId,
      round: 0,
    });
    return true;
  },
});

/** An answer kept and not read yet: what the reader needs, or `null` once it was read. */
export const unread = internalQuery({
  args: { sendId: v.id("nfeManifestationSends") },
  returns: v.union(
    v.null(),
    v.object({
      environment: v.union(v.literal("sandbox"), v.literal("production")),
      accessKey: v.string(),
      lot: v.string(),
      event: v.string(),
      response: v.bytes(),
    }),
  ),
  handler: async (ctx, { sendId }) => {
    const send = await ctx.db.get("nfeManifestationSends", sendId);
    if (!send?.response || send.readAt !== undefined) return null;
    const row = await ctx.db.get("nfeManifestations", send.manifestationId);
    return (
      row && {
        environment: send.environment,
        accessKey: row.accessKey,
        lot: send.lot,
        event: send.event,
        response: send.response,
      }
    );
  },
});

/** Reads again an answer whose reading was lost, a bounded number of times, then tells Freecorps. */
export const watch = internalMutation({
  args: { sendId: v.id("nfeManifestationSends"), round: v.number() },
  returns: v.null(),
  handler: async (ctx, { sendId, round }) => {
    const send = await ctx.db.get("nfeManifestationSends", sendId);
    if (!send || send.answeredAt === undefined || send.readAt !== undefined) return null;
    const next = WATCH_MS[round + 1];
    if (next === undefined) {
      const op = await ctx.db.get("operations", send.operationId);
      if (op)
        await raiseOperationAlert(ctx, op, "operation_stalled", "MANIFESTATION_ANSWER_UNREAD");
      return null;
    }
    await ctx.scheduler.runAfter(0, internal.manifestationWorker.read, { sendId });
    await ctx.scheduler.runAfter(next, internal.manifestationProcessing.watch, {
      sendId,
      round: round + 1,
    });
    return null;
  },
});

const reading = v.union(
  v.object({ kind: v.literal("unreadable"), code: v.string() }),
  v.object({
    kind: v.literal("read"),
    batchStatus: v.string(),
    status: v.union(v.string(), v.null()),
    protocol: v.union(v.string(), v.null()),
    registeredAt: v.union(v.string(), v.null()),
    proc: v.union(v.string(), v.null()),
  }),
);

/**
 * What the kept answer says, written once. It closes the row's current operation, whatever state
 * it is in, when the answer settles the result or is a refusal that does not ask to come back.
 */
export const record = internalMutation({
  args: { sendId: v.id("nfeManifestationSends"), reading },
  returns: v.null(),
  handler: async (ctx, args) => {
    const send = await ctx.db.get("nfeManifestationSends", args.sendId);
    if (!send || send.answeredAt === undefined || send.readAt !== undefined) return null;
    const now = Date.now();
    // Only the batch asks to come back; the same code on the event itself is a rejection.
    const refused =
      args.reading.kind === "read" && args.reading.status === null
        ? args.reading.batchStatus
        : null;
    const busy = refused !== null && isBusy(refused);
    const facts =
      args.reading.kind === "unreadable"
        ? { unreadable: args.reading.code }
        : {
            batchStatus: args.reading.batchStatus,
            status: args.reading.status ?? undefined,
            protocol: args.reading.protocol ?? undefined,
            registeredAt: args.reading.registeredAt ?? undefined,
            proc: args.reading.proc ?? undefined,
            blockedUntil: busy ? now + MANIFEST_HOUR : undefined,
          };
    await ctx.db.patch("nfeManifestationSends", send._id, { readAt: now, ...facts });
    const [row, sender] = await Promise.all([
      ctx.db.get("nfeManifestations", send.manifestationId),
      ctx.db.get("operations", send.operationId),
    ]);
    if (!row || !sender) return null;
    if (busy) await recordSourceFailure(ctx, sender, `CSTAT_${refused}`);
    await auditAnswer(ctx, (await ctx.db.get("nfeManifestationSends", send._id))!, sender);
    const outcome = outcomeOf(await sendsOf(ctx, row._id));
    if (isRegistered(outcome)) await searchXml(ctx, row, sender);
    const current = row.operationId ? await ctx.db.get("operations", row.operationId) : null;
    if (!current) return null;
    if (isSettled(outcome) && "code" in outcome && outcome.code)
      await endManifestOperation(
        ctx,
        current,
        isRegistered(outcome) ? "succeeded" : "failed",
        outcome.code,
      );
    else if (args.reading.kind === "read" && !busy && send.request === row.request)
      await endManifestOperation(
        ctx,
        current,
        "failed",
        args.reading.status ?? args.reading.batchStatus,
      );
    return null;
  },
});

/**
 * The customer's trail of one answer: who asked, the operation and the code and, for a
 * registration, the certificate that sent it and its protocol (ADR 0007). `573` names no protocol.
 */
async function auditAnswer(
  ctx: MutationCtx,
  send: Doc<"nfeManifestationSends">,
  op: Doc<"operations">,
) {
  const actor = `membership:${op.sourceMembershipId}`;
  await recordAudit(ctx, {
    organizationId: send.organizationId,
    projectId: op.projectId,
    companyId: send.companyId,
    environment: send.environment,
    actor,
    action: "manifestation.answered",
    target: send.manifestationId,
    operationId: op._id,
    code: send.unreadable ?? send.status ?? send.batchStatus,
  });
  if (!send.protocol || !send.certificateId) return;
  const cert = await ctx.db.get("certificates", send.certificateId);
  if (cert)
    await certificateAudit(ctx, cert, MANIFEST_ACTION, "registered", actor, op._id, send.protocol);
}

/**
 * The search of the full XML by key once the awareness is registered, once per row, under the
 * person who asked. In its own subtransaction: whatever refuses it never undoes the registration,
 * and the note still offers the search.
 */
async function searchXml(
  ctx: MutationCtx,
  row: Doc<"nfeManifestations">,
  parent: Doc<"operations">,
) {
  if (row.xmlOperationId) return;
  try {
    await ctx.runMutation(internal.manifestationProcessing.openXmlSearch, {
      manifestationId: row._id,
      operationId: parent._id,
    });
  } catch (error) {
    console.warn(
      JSON.stringify({
        type: "manifestation_xml_search_refused",
        operationId: parent._id,
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
  }
}
export const openXmlSearch = internalMutation({
  args: { manifestationId: v.id("nfeManifestations"), operationId: v.id("operations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const [row, parent] = await Promise.all([
      ctx.db.get("nfeManifestations", args.manifestationId),
      ctx.db.get("operations", args.operationId),
    ]);
    if (!row || !parent || row.xmlOperationId) return null;
    // The search is a new query, and it does not go through `reserve` (#1040). The awareness stays
    // registered, and a person asks for the XML once the company is active again.
    if (companyArchived((await ctx.db.get("companies", row.companyId))!)) return null;
    const note = await noteForAwareness(ctx, row);
    // A key query belongs to the stream's own project (`captureKeyProcessing`): an integration's
    // stream brings the XML at its next query, and the console says so.
    if (note.code !== null || note.stream.projectId !== parent.projectId) return null;
    const site = row.environment === "production";
    const pin = site ? await siteCapturePin(ctx, parent) : null;
    if (site && !pin) return null;
    const xmlOperationId = await continueOperation(
      ctx,
      { ...parent, certificate: pin ?? undefined },
      captureKeyTask,
      JSON.stringify({ streamId: note.stream._id, accessKey: row.accessKey }),
      Date.now() + XML_SEARCH_DELAY_MS,
    );
    await ctx.db.patch("nfeManifestations", row._id, { xmlOperationId });
    return null;
  },
});
