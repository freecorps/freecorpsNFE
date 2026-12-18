"use node";
import { createHash } from "node:crypto";
import {
  CANCELLATION_EVENT_TYPE,
  CANCELLATION_SEQUENCE,
  NfeError,
  buildEventProc,
  buildVoidingProc,
  eventReplyXml,
  prepareCancellation,
  prepareVoiding,
  readEventReply,
  readVoidingReply,
  voidingReplyXml,
  type NfeEventAuthorizer,
  type NfeSignerKeys,
} from "@freecorps/fiscal-nfe/issuance";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { syntheticSigner } from "./lib/nfeSyntheticSigner";
import type { Claim } from "./lib/operationCore";
import { claimFields, outcome } from "./lib/operationValues";

/**
 * Executors and reconcilers of `nfe.cancel` and `nfe.void` (#595; ADR 0016, §6). One path for
 * both roles, as the authorization's: the signed event or `inutNFe` is built, stored and never
 * rebuilt; with `submissions` above zero, the cancellation consults the authority by the key
 * before resending, and the voiding resends the same stored range, which the authority registers
 * only once (563 returns the protocol it kept).
 *
 * The provider is chosen by the transport frozen at the issuance's acceptance
 * (`eventAuthorizerFor`): today only the sandbox's `simulated`. The SEFAZ homologation of #594
 * plugs in there, with the company's A1 in place of the synthetic signer.
 */
type Outcome = Infer<typeof outcome>;

const MAX_XML_BYTES = 1024 * 1024;
const CHANGED: Outcome = { kind: "transient", code: "NFE_EVENT_CHANGED" };
const SIMULATED_APP = "SANDBOX-freecorpsNFE";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const claimOf = (args: Claim): Claim => ({
  operationId: args.operationId,
  generation: args.generation,
  fence: args.fence,
});

/** Synthetic authority of the sandbox, answered by `nfeIssuanceSimulator.exchangeEvent`. */
/** The range the synthetic authority answers about, as the stored request names it. */
type VoidingRange = Pick<
  Parameters<typeof voidingReplyXml>[0],
  "state" | "year" | "cnpj" | "series" | "first" | "last"
>;
function simulatedEvents(
  ctx: ActionCtx,
  claim: Claim,
  range: VoidingRange | null,
): NfeEventAuthorizer {
  const eventReply = (
    accessKey: string,
    answer: { status: string; reason: string; protocol: string | null; receivedAt: string },
  ) =>
    eventReplyXml({
      environment: "2",
      appVersion: SIMULATED_APP,
      accessKey,
      type: CANCELLATION_EVENT_TYPE,
      sequence: CANCELLATION_SEQUENCE,
      status: answer.status,
      reason: answer.reason,
      registeredAt: answer.receivedAt,
      protocol: answer.protocol,
    });
  const exchange = (method: "cancel" | "consult" | "void", id: string, xml?: string) =>
    ctx.runMutation(internal.nfeIssuanceSimulator.exchangeEvent, {
      ...claim,
      method,
      id,
      ...(xml !== undefined ? { xml } : {}),
    });
  const eventId = (accessKey: string) =>
    `ID${CANCELLATION_EVENT_TYPE}${accessKey}0${CANCELLATION_SEQUENCE}`;
  return {
    async sendEvent(signedEventXml, accessKey) {
      const reply = await exchange("cancel", eventId(accessKey), signedEventXml);
      if (reply.kind === "answer") return { kind: "reply", replyXml: eventReply(accessKey, reply) };
      if (reply.kind === "unavailable")
        return { kind: "transient", code: "NFE_AUTHORITY_UNAVAILABLE" };
      return { kind: "uncertain", code: "NFE_EVENT_TIMEOUT" };
    },
    async consultEvent(accessKey) {
      const reply = await exchange("consult", eventId(accessKey));
      if (reply.kind === "answer" && reply.digest)
        return { kind: "found", replyXml: eventReply(accessKey, reply), eventDigest: reply.digest };
      if (reply.kind === "absent") return { kind: "absent" };
      return { kind: "uncertain", code: "NFE_CONSULT_TIMEOUT" };
    },
    async voidRange(signedVoidingXml, id) {
      const reply = await exchange("void", id, signedVoidingXml);
      if (reply.kind === "answer" && range)
        return {
          kind: "reply",
          replyXml: voidingReplyXml({
            ...range,
            environment: "2",
            appVersion: SIMULATED_APP,
            status: reply.status,
            reason: reply.reason,
            receivedAt: reply.receivedAt,
            protocol: reply.protocol,
          }),
        };
      if (reply.kind === "unavailable")
        return { kind: "transient", code: "NFE_AUTHORITY_UNAVAILABLE" };
      return { kind: "uncertain", code: "NFE_VOIDING_TIMEOUT" };
    },
  };
}

/**
 * The provider switch point of the events, the same as the authorization's (`authorizerFor` in
 * `nfeIssuanceWorker`). An unknown transport never reaches the network.
 */
function eventAuthorizerFor(
  ctx: ActionCtx,
  claim: Claim,
  transport: string,
  range: VoidingRange | null,
): { authorizer: NfeEventAuthorizer; signer: () => NfeSignerKeys } | null {
  if (transport === "simulated")
    return { authorizer: simulatedEvents(ctx, claim, range), signer: syntheticSigner };
  return null;
}

async function storeXml(ctx: ActionCtx, xml: string) {
  const size = Buffer.byteLength(xml, "utf8");
  if (size > MAX_XML_BYTES) return null;
  const storageId = await ctx.storage.store(new Blob([xml], { type: "application/xml" }));
  return { storageId, sha256: sha256(xml), size };
}
async function loadXml(ctx: ActionCtx, stored: { storageId: Id<"_storage">; sha256: string }) {
  const blob = await ctx.storage.get(stored.storageId);
  const xml = blob ? await blob.text() : null;
  return xml !== null && sha256(xml) === stored.sha256 ? xml : null;
}
const reasonOf = (error: unknown) =>
  error instanceof NfeError
    ? [{ code: null, message: error.field ? `Campo ${error.field}.` : error.message }]
    : null;

// ---------------------------------------------------------------------------------------------
// Cancellation

async function rejectCancel(
  ctx: ActionCtx,
  claim: Claim,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
): Promise<Outcome> {
  const saved = await ctx.runMutation(internal.nfeEventProcessing.rejectCancel, {
    ...claim,
    code,
    rejections,
  });
  return saved ? { kind: "definitive", code } : CHANGED;
}

/** Binds a `retEvento` to the request only if it is this event's: same key, type, sequence and environment. */
async function decideCancel(
  ctx: ActionCtx,
  claim: Claim,
  eventXml: string,
  accessKey: string,
  replyXml: string,
  recoveredByConsult: boolean,
): Promise<Outcome> {
  let reply: ReturnType<typeof readEventReply>;
  try {
    reply = readEventReply(replyXml, {
      accessKey,
      environment: "2",
      type: CANCELLATION_EVENT_TYPE,
      sequence: CANCELLATION_SEQUENCE,
    });
  } catch (error) {
    if (error instanceof NfeError) return { kind: "uncertain", code: "NFE_EVENT_REPLY_INVALID" };
    throw error;
  }
  // 573 after a submission of unknown fate: the next attempt consults before anything else.
  if (reply.kind === "duplicate") return { kind: "uncertain", code: "NFE_EVENT_DUPLICATE" };
  if (reply.kind === "rejected")
    return rejectCancel(ctx, claim, "NFE_AUTHORITY_REJECTED", [
      { code: reply.status, message: reply.reason ?? "Rejeição do autorizador." },
    ]);
  let proc: string;
  try {
    proc = buildEventProc(eventXml, replyXml);
  } catch (error) {
    if (error instanceof NfeError) return { kind: "uncertain", code: "NFE_EVENT_REPLY_INVALID" };
    throw error;
  }
  const stored = await storeXml(ctx, proc);
  if (!stored) return { kind: "uncertain", code: "NFE_XML_LIMIT" };
  const saved = await ctx.runMutation(internal.nfeEventProcessing.recordCancelProtocol, {
    ...claim,
    ...stored,
    protocol: {
      status: reply.status,
      number: reply.protocol,
      receivedAt: reply.registeredAt,
      reason: reply.reason,
    },
    recoveredByConsult,
  });
  if (!saved) {
    await ctx.storage.delete(stored.storageId);
    return { kind: "uncertain", code: "NFE_EVENT_CHANGED" };
  }
  return { kind: "success", response: JSON.stringify({ accessKey, outcome: "cancelled" }) };
}

async function runCancel(ctx: ActionCtx, claim: Claim): Promise<Outcome> {
  const prep = await ctx.runMutation(internal.nfeEventProcessing.prepareCancel, claim);
  if (!prep) return CHANGED;
  if (prep.state === "rejected")
    return { kind: "definitive", code: prep.code ?? "NFE_CANCEL_REJECTED" };
  if (prep.state !== "processing") return CHANGED;
  if (prep.decided)
    return {
      kind: "success",
      response: JSON.stringify({ accessKey: prep.accessKey, outcome: "cancelled" }),
    };
  const io = prep.allowed ? eventAuthorizerFor(ctx, claim, prep.transport, null) : null;
  if (!io)
    return prep.submissions > 0
      ? { kind: "uncertain", code: "NFE_TRANSPORT_DISABLED" }
      : rejectCancel(ctx, claim, "NFE_TRANSPORT_DISABLED", []);

  let xml: string;
  let digest: string;
  if (prep.event && prep.digest) {
    const loaded = await loadXml(ctx, prep.event);
    if (loaded === null) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
    xml = loaded;
    digest = prep.digest;
  } else {
    if (prep.submissions > 0) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
    let prepared: ReturnType<typeof prepareCancellation>;
    try {
      prepared = prepareCancellation(
        {
          accessKey: prep.accessKey,
          cnpj: prep.cnpj,
          environment: "2",
          at: prep.requestedAt,
          protocolNumber: prep.protocolNumber,
          justification: prep.justification,
        },
        io.signer(),
      );
    } catch (error) {
      const rejections = reasonOf(error);
      if (rejections) return rejectCancel(ctx, claim, (error as NfeError).code, rejections);
      throw error;
    }
    const stored = await storeXml(ctx, prepared.xml);
    if (!stored) return rejectCancel(ctx, claim, "NFE_XML_LIMIT", []);
    const saved = await ctx.runMutation(internal.nfeEventProcessing.saveCancelEvent, {
      ...claim,
      ...stored,
      digest: prepared.digest,
    });
    if (!saved) {
      await ctx.storage.delete(stored.storageId);
      return CHANGED;
    }
    xml = prepared.xml;
    digest = prepared.digest;
  }

  // Anything that may have reached the authority is consulted by key before it is sent again.
  if (prep.submissions > 0) {
    const found = await io.authorizer.consultEvent(prep.accessKey, CANCELLATION_EVENT_TYPE);
    if (found.kind === "found") {
      // A registration of another event (another request's bytes) never closes this one.
      if (found.eventDigest !== digest) return { kind: "uncertain", code: "NFE_EVENT_MISMATCH" };
      return decideCancel(ctx, claim, xml, prep.accessKey, found.replyXml, true);
    }
    if (found.kind !== "absent") return { kind: "uncertain", code: found.code };
  }
  const mark = await ctx.runMutation(internal.nfeEventProcessing.markCancelSubmitted, claim);
  if (mark === "lost") return CHANGED;
  if (mark === "blocked") return { kind: "uncertain", code: "NFE_RESEND_BLOCKED" };
  if (mark === "rejected") return { kind: "definitive", code: "NFE_TRANSPORT_DISABLED" };
  const result = await io.authorizer.sendEvent(xml, prep.accessKey);
  if (result.kind === "reply")
    return decideCancel(ctx, claim, xml, prep.accessKey, result.replyXml, false);
  return { kind: result.kind, code: result.code };
}

// ---------------------------------------------------------------------------------------------
// Voiding

async function rejectVoid(
  ctx: ActionCtx,
  claim: Claim,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
): Promise<Outcome> {
  const saved = await ctx.runMutation(internal.nfeEventProcessing.rejectVoid, {
    ...claim,
    code,
    rejections,
  });
  return saved ? { kind: "definitive", code } : CHANGED;
}

async function runVoid(ctx: ActionCtx, claim: Claim): Promise<Outcome> {
  const prep = await ctx.runMutation(internal.nfeEventProcessing.prepareVoid, claim);
  if (!prep) return CHANGED;
  if (prep.state === "rejected")
    return { kind: "definitive", code: prep.code ?? "NFE_VOIDING_REJECTED" };
  if (prep.state !== "processing") return CHANGED;
  if (prep.decided) return { kind: "success", response: JSON.stringify({ outcome: "voided" }) };
  const input = { ...prep.request, environment: "2" as const };
  const { justification: _justification, ...expected } = input;
  const io = prep.allowed ? eventAuthorizerFor(ctx, claim, prep.transport, expected) : null;
  if (!io)
    return prep.submissions > 0
      ? { kind: "uncertain", code: "NFE_TRANSPORT_DISABLED" }
      : rejectVoid(ctx, claim, "NFE_TRANSPORT_DISABLED", []);

  let xml: string;
  let id: string;
  if (prep.stored) {
    const loaded = await loadXml(ctx, prep.stored);
    if (loaded === null) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
    xml = loaded;
    id = /Id="(ID[0-9A-Z]{41})"/.exec(loaded)?.[1] ?? "";
    if (!id) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
  } else {
    if (prep.submissions > 0) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
    let prepared: ReturnType<typeof prepareVoiding>;
    try {
      prepared = prepareVoiding(input, io.signer());
    } catch (error) {
      const rejections = reasonOf(error);
      if (rejections) return rejectVoid(ctx, claim, (error as NfeError).code, rejections);
      throw error;
    }
    const stored = await storeXml(ctx, prepared.xml);
    if (!stored) return rejectVoid(ctx, claim, "NFE_XML_LIMIT", []);
    const saved = await ctx.runMutation(internal.nfeEventProcessing.saveVoidRequest, {
      ...claim,
      ...stored,
      rangeId: prepared.id,
    });
    if (!saved) {
      await ctx.storage.delete(stored.storageId);
      return CHANGED;
    }
    xml = prepared.xml;
    id = prepared.id;
  }

  // No consultation of a voiding exists: the reconciliation resends the same stored range, which
  // the authority registers once; 563 brings back the protocol of the first registration.
  const mark = await ctx.runMutation(internal.nfeEventProcessing.markVoidSubmitted, claim);
  if (mark === "lost") return CHANGED;
  if (mark === "blocked") return { kind: "uncertain", code: "NFE_RESEND_BLOCKED" };
  if (mark === "rejected") return { kind: "definitive", code: "NFE_TRANSPORT_DISABLED" };
  const result = await io.authorizer.voidRange(xml, id);
  if (result.kind !== "reply") return { kind: result.kind, code: result.code };
  let reply: ReturnType<typeof readVoidingReply>;
  try {
    reply = readVoidingReply(result.replyXml, expected);
  } catch (error) {
    if (error instanceof NfeError) return { kind: "uncertain", code: "NFE_VOIDING_REPLY_INVALID" };
    throw error;
  }
  // 241 or 256: the authority knows something else about these numbers; nothing is freed.
  if (reply.kind === "conflict") return { kind: "uncertain", code: "NFE_VOIDING_CONFLICT" };
  if (reply.kind === "rejected")
    return rejectVoid(ctx, claim, "NFE_AUTHORITY_REJECTED", [
      { code: reply.status, message: reply.reason ?? "Rejeição do autorizador." },
    ]);
  let proc: string;
  try {
    proc = buildVoidingProc(xml, result.replyXml);
  } catch (error) {
    if (error instanceof NfeError) return { kind: "uncertain", code: "NFE_VOIDING_REPLY_INVALID" };
    throw error;
  }
  const stored = await storeXml(ctx, proc);
  if (!stored) return { kind: "uncertain", code: "NFE_XML_LIMIT" };
  const saved = await ctx.runMutation(internal.nfeEventProcessing.recordVoidProtocol, {
    ...claim,
    ...stored,
    protocol: {
      status: reply.status,
      number: reply.protocol,
      receivedAt: reply.receivedAt,
      reason: reply.reason,
    },
    duplicate: reply.duplicate,
  });
  if (!saved) {
    await ctx.storage.delete(stored.storageId);
    return { kind: "uncertain", code: "NFE_EVENT_CHANGED" };
  }
  return { kind: "success", response: JSON.stringify({ outcome: "voided" }) };
}

export const cancel = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: (ctx, args) => runCancel(ctx, claimOf(args)),
});

export const voidRange = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: (ctx, args) => runVoid(ctx, claimOf(args)),
});
