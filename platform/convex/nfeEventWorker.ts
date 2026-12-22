"use node";
import { sha256HexSync } from "./lib/sha256Node";
import {
  CANCELLATION_EVENT_TYPE,
  CANCELLATION_SEQUENCE,
  NfeError,
  buildEventProc,
  buildVoidingProc,
  consultRequest,
  eventReplyXml,
  eventRequest,
  nfeHomologationAuthority,
  prepareCancellation,
  prepareVoiding,
  readEventConsult,
  readEventReply,
  readEventSubmission,
  readStatus,
  readVoidingReply,
  readVoidingSubmission,
  statusRequest,
  voidingReplyXml,
  voidingRequest,
  type NfeAuthority,
  type NfeEventAuthorizer,
  type NfeSignerKeys,
} from "@freecorps/fiscal-nfe/issuance";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  NFE_AUTHORITY_WAIT_MS,
  NFE_HOMOLOGATION_TRANSPORT,
  NFE_SEFAZ_TIMEOUTS,
} from "./lib/nfeIssuanceValues";
import { sefazCaller, withHomologationA1, type SefazCall } from "./lib/nfeSefazRuntime";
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
 * The provider is chosen by the transport frozen at the issuance's acceptance (`withEventIo`):
 * the sandbox's `simulated`, signed by the synthetic signer, or the SEFAZ homologation of the
 * issuer's UF (#594), signed and called with the company's A1 pinned on this operation.
 */
type Outcome = Infer<typeof outcome>;
type Rejection = { code: string | null; message: string };

const MAX_XML_BYTES = 1024 * 1024;
const CHANGED: Outcome = { kind: "transient", code: "NFE_EVENT_CHANGED" };
const SIMULATED_APP = "SANDBOX-freecorpsNFE";

const claimOf = (args: Claim): Claim => ({
  operationId: args.operationId,
  generation: args.generation,
  fence: args.fence,
});

/** The range the synthetic authority answers about, as the stored request names it. */
type VoidingRange = Pick<
  Parameters<typeof voidingReplyXml>[0],
  "state" | "year" | "cnpj" | "series" | "first" | "last"
>;
/** Synthetic authority of the sandbox, answered by `nfeIssuanceSimulator.exchangeEvent`. */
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
 * `NFeRecepcaoEvento4`, `NFeInutilizacao4` and the key's `NFeConsultaProtocolo4` of the SEFAZ
 * homologation (`tpAmb` 2), over mTLS with the A1 opened for this attempt. A call that fails or
 * answers out of HTTP 200 proves nothing: the submission and the consultation become `uncertain`
 * (reconciled before any resend); only the status check, before anything is marked as sent, is
 * `transient`. The event uses the authorization's ceilings: `submit` for the submission,
 * `consult` for the consultation.
 */
function sefazEvents(
  call: SefazCall,
  authority: NfeAuthority,
  lotId: string,
): NfeEventAuthorizer & {
  status(): Promise<{ kind: "ready" } | { kind: "transient"; code: string }>;
} {
  return {
    async status() {
      try {
        const body = await call(statusRequest(authority), NFE_SEFAZ_TIMEOUTS.status);
        if (body) return readStatus(body);
      } catch {
        // Nothing was submitted: wait.
      }
      return { kind: "transient", code: "NFE_AUTHORITY_UNAVAILABLE" };
    },
    async sendEvent(signedEventXml) {
      try {
        const body = await call(
          eventRequest(authority, signedEventXml, lotId),
          NFE_SEFAZ_TIMEOUTS.submit,
        );
        if (body) return readEventSubmission(body);
      } catch {
        // Timeout or lost connection after the event may have left.
      }
      return { kind: "uncertain", code: "NFE_EVENT_TIMEOUT" };
    },
    async consultEvent(accessKey, type) {
      try {
        const body = await call(consultRequest(authority, accessKey), NFE_SEFAZ_TIMEOUTS.consult);
        if (body) return readEventConsult(body, accessKey, type);
      } catch {
        // Unknown: never a reason to resend.
      }
      return { kind: "uncertain", code: "NFE_CONSULT_TIMEOUT" };
    },
    async voidRange(signedVoidingXml) {
      try {
        const body = await call(
          voidingRequest(authority, signedVoidingXml),
          NFE_SEFAZ_TIMEOUTS.submit,
        );
        if (body) return readVoidingSubmission(body);
      } catch {
        // Timeout or lost connection after the range may have left.
      }
      return { kind: "uncertain", code: "NFE_VOIDING_TIMEOUT" };
    },
  };
}

/**
 * `deadline`: when the claim's lease ends minus a margin, given by a transport that talks to the
 * authority; nothing is submitted unless the whole submission (and, after a resend, the
 * consultation that may follow it) fits before it. `status`: the authority's service check.
 */
type Io = {
  authorizer: NfeEventAuthorizer;
  signer: () => NfeSignerKeys;
  deadline?: number;
  status?: () => Promise<{ kind: "ready" } | { kind: "transient"; code: string }>;
  /** The sandbox's synthetic authority, whose rejections carry `SIM` codes. */
  simulated: boolean;
};
type Common = {
  transport: string;
  submissions: number;
  leaseUntil: number;
  issuerState: string;
  number: number;
};

/**
 * The provider switch point of the events, the same as the authorization's (`withAuthorizer` in
 * `nfeIssuanceWorker`). The SEFAZ homologation opens the A1 pinned at the request's acceptance
 * through the vault, whose policy (`nfeCertificateAllowed`) reads the deployment's list again. An
 * unknown transport, or an issuer UF without an authority, returns `null` and never reaches the
 * network; `refuse` is how the caller rejects a request that never left.
 */
async function withEventIo(
  ctx: ActionCtx,
  claim: Claim,
  prep: Common,
  range: VoidingRange | null,
  refuse: (code: string) => Promise<Outcome>,
  use: (io: Io) => Promise<Outcome>,
): Promise<Outcome | null> {
  if (prep.transport === "simulated")
    return use({
      authorizer: simulatedEvents(ctx, claim, range),
      signer: syntheticSigner,
      simulated: true,
    });
  if (prep.transport !== NFE_HOMOLOGATION_TRANSPORT) return null;
  const authority = nfeHomologationAuthority(prep.issuerState);
  if (!authority) return null;
  // `idLote` only labels the batch: the number and the submission, 15 digits.
  const lotId =
    String(prep.number).padStart(9, "0") + String((prep.submissions + 1) % 1e6).padStart(6, "0");
  const deadline = prep.leaseUntil - NFE_SEFAZ_TIMEOUTS.margin;
  const done = await withHomologationA1(ctx, claim, (material, keys) => {
    const authorizer = sefazEvents(sefazCaller(material, authority, deadline), authority, lotId);
    return use({
      authorizer,
      signer: () => keys,
      deadline,
      status: () => authorizer.status(),
      simulated: false,
    });
  });
  // The vault refused before anything left: a request never sent is rejected (the invoice stays
  // authorized, the numbers are freed), one already sent keeps reconciling.
  if (done === "CERTIFICATE_UNAVAILABLE")
    return prep.submissions > 0
      ? { kind: "uncertain", code: "CERTIFICATE_UNAVAILABLE" }
      : refuse("CERTIFICATE_UNAVAILABLE");
  if (done === "CERTIFICATE_CHANGED") return { kind: "uncertain", code: "NFE_EVENT_CHANGED" };
  return done;
}

/**
 * Whether this attempt may submit: enough of the lease for the status check and the whole
 * submission (plus, for a resent cancellation, the consultation of its answer), and the service
 * operating. With nothing ever sent, a short lease or a service down only waits, spending no
 * attempt; with something sent, the attempt stays uncertain and the next one consults first.
 */
async function readyToSubmit(io: Io, submissions: number, after: number): Promise<Outcome | null> {
  if (
    io.deadline !== undefined &&
    io.deadline - Date.now() < NFE_SEFAZ_TIMEOUTS.status + NFE_SEFAZ_TIMEOUTS.submit + after
  )
    return submissions > 0
      ? { kind: "uncertain", code: "NFE_LEASE_SHORT" }
      : { kind: "wait", code: "NFE_LEASE_SHORT", notBefore: Date.now() };
  if (!io.status) return null;
  const status = await io.status();
  if (status.kind === "ready") return null;
  return submissions > 0
    ? { kind: "uncertain", code: status.code }
    : { kind: "wait", code: status.code, notBefore: Date.now() + NFE_AUTHORITY_WAIT_MS };
}

async function storeXml(ctx: ActionCtx, xml: string) {
  const size = Buffer.byteLength(xml, "utf8");
  if (size > MAX_XML_BYTES) return null;
  const storageId = await ctx.storage.store(new Blob([xml], { type: "application/xml" }));
  return { storageId, sha256: sha256HexSync(xml), size };
}
async function loadXml(ctx: ActionCtx, stored: { storageId: Id<"_storage">; sha256: string }) {
  const blob = await ctx.storage.get(stored.storageId);
  const xml = blob ? await blob.text() : null;
  return xml !== null && sha256HexSync(xml) === stored.sha256 ? xml : null;
}
type HeldCode = "NFE_EVENT_MISMATCH" | "NFE_VOIDING_CONFLICT" | "NFE_VOIDING_REJECTED_AFTER_RESEND";
/**
 * An answer that neither registers nor frees the request (#919): kept on it with the authority's
 * words, for the person who may end the hold once they checked the authority. Still uncertain:
 * the next attempt reconciles as before, and nothing here is ever sent again because of it.
 */
async function held(
  ctx: ActionCtx,
  claim: Claim,
  request: "cancel" | "void",
  code: HeldCode,
  rejections: Rejection[] = [],
): Promise<Outcome> {
  await ctx.runMutation(
    request === "cancel"
      ? internal.nfeEventProcessing.holdCancel
      : internal.nfeEventProcessing.holdVoid,
    { ...claim, code, rejections },
  );
  return { kind: "uncertain", code };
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
  rejections: Rejection[],
): Promise<Outcome> {
  const saved = await ctx.runMutation(internal.nfeEventProcessing.rejectCancel, {
    ...claim,
    code,
    rejections,
  });
  return saved ? { kind: "definitive", code } : CHANGED;
}

type CancelTarget = { xml: string; digest: string; accessKey: string };

/**
 * A rejection is definitive only when nothing of this request may already be registered. After a
 * resend, the first submission's fate is unknown, and the rejection of the second (580, 501, a
 * rejected batch) does not tell it: the key is consulted first, and only a conclusive "not there"
 * rejects; the stored event found there registers instead.
 */
async function rejectionOf(
  ctx: ActionCtx,
  claim: Claim,
  io: Io,
  target: CancelTarget,
  resent: boolean,
  rejection: Rejection,
): Promise<Outcome> {
  if (!resent) return rejectCancel(ctx, claim, "NFE_AUTHORITY_REJECTED", [rejection]);
  const found = await io.authorizer.consultEvent(target.accessKey, CANCELLATION_EVENT_TYPE);
  if (found.kind === "absent")
    return rejectCancel(ctx, claim, "NFE_AUTHORITY_REJECTED", [rejection]);
  if (found.kind !== "found") return { kind: "uncertain", code: found.code };
  if (found.eventDigest !== target.digest) return held(ctx, claim, "cancel", "NFE_EVENT_MISMATCH");
  return decideCancel(ctx, claim, io, target, found.replyXml, true, false);
}

/** Binds a `retEvento` to the request only if it is this event's: same key, type, sequence and environment. */
async function decideCancel(
  ctx: ActionCtx,
  claim: Claim,
  io: Io,
  target: CancelTarget,
  replyXml: string,
  recoveredByConsult: boolean,
  resent: boolean,
): Promise<Outcome> {
  let reply: ReturnType<typeof readEventReply>;
  try {
    reply = readEventReply(replyXml, {
      accessKey: target.accessKey,
      environment: "2",
      type: CANCELLATION_EVENT_TYPE,
      sequence: CANCELLATION_SEQUENCE,
      simulated: io.simulated,
    });
  } catch (error) {
    if (error instanceof NfeError) return { kind: "uncertain", code: "NFE_EVENT_REPLY_INVALID" };
    throw error;
  }
  // 573 after a submission of unknown fate: the next attempt consults before anything else.
  if (reply.kind === "duplicate") return { kind: "uncertain", code: "NFE_EVENT_DUPLICATE" };
  // 136 or a service that did not process it: neither registered nor refused.
  if (reply.kind === "inconclusive") return { kind: "uncertain", code: "NFE_EVENT_INCONCLUSIVE" };
  if (reply.kind === "rejected")
    return rejectionOf(ctx, claim, io, target, resent, {
      code: reply.status,
      message: reply.reason ?? "Rejeição do autorizador.",
    });
  let proc: string;
  try {
    proc = buildEventProc(target.xml, replyXml);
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
  return {
    kind: "success",
    response: JSON.stringify({ accessKey: target.accessKey, outcome: "cancelled" }),
  };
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
  const refuse = (code: string) => rejectCancel(ctx, claim, code, []);
  const done = prep.allowed
    ? await withEventIo(ctx, claim, prep, null, refuse, (io) => attemptCancel(ctx, claim, prep, io))
    : null;
  if (done) return done;
  return prep.submissions > 0
    ? { kind: "uncertain", code: "NFE_TRANSPORT_DISABLED" }
    : refuse("NFE_TRANSPORT_DISABLED");
}

async function attemptCancel(
  ctx: ActionCtx,
  claim: Claim,
  prep: {
    submissions: number;
    accessKey: string;
    cnpj: string;
    requestedAt: string;
    protocolNumber: string;
    justification: string;
    digest: string | null;
    event: { storageId: Id<"_storage">; sha256: string; size: number } | null;
  },
  io: Io,
): Promise<Outcome> {
  let target: CancelTarget;
  if (prep.event && prep.digest) {
    const loaded = await loadXml(ctx, prep.event);
    if (loaded === null) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
    target = { xml: loaded, digest: prep.digest, accessKey: prep.accessKey };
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
    target = { xml: prepared.xml, digest: prepared.digest, accessKey: prep.accessKey };
  }

  // Anything that may have reached the authority is consulted by key before it is sent again.
  const resend = prep.submissions > 0;
  if (resend) {
    const found = await io.authorizer.consultEvent(prep.accessKey, CANCELLATION_EVENT_TYPE);
    if (found.kind === "found") {
      // A registration of another event (another request's bytes) never closes this one.
      if (found.eventDigest !== target.digest)
        return held(ctx, claim, "cancel", "NFE_EVENT_MISMATCH");
      return decideCancel(ctx, claim, io, target, found.replyXml, true, false);
    }
    if (found.kind !== "absent") return { kind: "uncertain", code: found.code };
  }
  const blocked = await readyToSubmit(
    io,
    prep.submissions,
    resend ? NFE_SEFAZ_TIMEOUTS.consult : 0,
  );
  if (blocked) return blocked;
  const mark = await ctx.runMutation(internal.nfeEventProcessing.markCancelSubmitted, claim);
  if (mark === "lost") return CHANGED;
  if (mark === "blocked") return { kind: "uncertain", code: "NFE_RESEND_BLOCKED" };
  if (mark === "rejected") return { kind: "definitive", code: "NFE_TRANSPORT_DISABLED" };
  const result = await io.authorizer.sendEvent(target.xml, prep.accessKey);
  if (result.kind === "reply")
    return decideCancel(ctx, claim, io, target, result.replyXml, false, resend);
  if (result.kind === "rejected")
    return rejectionOf(ctx, claim, io, target, resend, {
      code: result.code,
      message: result.message,
    });
  return { kind: result.kind, code: result.code };
}

// ---------------------------------------------------------------------------------------------
// Voiding

async function rejectVoid(
  ctx: ActionCtx,
  claim: Claim,
  code: string,
  rejections: Rejection[],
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
  const refuse = (code: string) => rejectVoid(ctx, claim, code, []);
  const done = prep.allowed
    ? await withEventIo(
        ctx,
        claim,
        { ...prep, number: prep.request.first },
        expected,
        refuse,
        (io) => attemptVoid(ctx, claim, prep, input, io),
      )
    : null;
  if (done) return done;
  return prep.submissions > 0
    ? { kind: "uncertain", code: "NFE_TRANSPORT_DISABLED" }
    : refuse("NFE_TRANSPORT_DISABLED");
}

async function attemptVoid(
  ctx: ActionCtx,
  claim: Claim,
  prep: {
    submissions: number;
    stored: { storageId: Id<"_storage">; sha256: string; size: number } | null;
  },
  input: Parameters<typeof prepareVoiding>[0],
  io: Io,
): Promise<Outcome> {
  const { justification: _justification, ...expected } = input;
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
  const resend = prep.submissions > 0;
  const blocked = await readyToSubmit(io, prep.submissions, 0);
  if (blocked) return blocked;
  const mark = await ctx.runMutation(internal.nfeEventProcessing.markVoidSubmitted, claim);
  if (mark === "lost") return CHANGED;
  if (mark === "blocked") return { kind: "uncertain", code: "NFE_RESEND_BLOCKED" };
  if (mark === "rejected") return { kind: "definitive", code: "NFE_TRANSPORT_DISABLED" };
  const result = await io.authorizer.voidRange(xml, id);
  if (result.kind === "transient" || result.kind === "uncertain")
    return { kind: result.kind, code: result.code };
  let reply: ReturnType<typeof readVoidingReply> | null = null;
  if (result.kind === "reply") {
    try {
      reply = readVoidingReply(result.replyXml, { ...expected, simulated: io.simulated });
    } catch (error) {
      if (error instanceof NfeError)
        return { kind: "uncertain", code: "NFE_VOIDING_REPLY_INVALID" };
      throw error;
    }
    // 241 or 256: the authority knows something else about these numbers; nothing is freed.
    if (reply.kind === "conflict")
      return held(ctx, claim, "void", "NFE_VOIDING_CONFLICT", [
        { code: reply.status, message: reply.reason ?? "Resposta do autorizador." },
      ]);
  }
  if (!reply || reply.kind === "rejected") {
    // After a resend, the first submission may have voided the range, and this rejection does
    // not say otherwise: the numbers stay held until a 102 or a 563 with the range proves it.
    const rejection =
      result.kind === "rejected"
        ? { code: result.code, message: result.message }
        : { code: reply!.status, message: reply!.reason ?? "Rejeição do autorizador." };
    if (resend) return held(ctx, claim, "void", "NFE_VOIDING_REJECTED_AFTER_RESEND", [rejection]);
    return rejectVoid(ctx, claim, "NFE_AUTHORITY_REJECTED", [rejection]);
  }
  if (result.kind !== "reply") return { kind: "uncertain", code: "NFE_VOIDING_REPLY_INVALID" };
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
