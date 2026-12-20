"use node";
import { createHash, randomInt } from "node:crypto";
import type { FunctionArgs } from "convex/server";
import { v, type Infer } from "convex/values";
import { NfeError, parseNfeModel } from "@freecorps/fiscal-nfe";
import {
  AWARENESS_ENDPOINTS,
  awarenessEventProc,
  awarenessRequest,
  brasiliaDateTime,
  buildAwarenessEvent,
  parseAwarenessResponse,
  signAwarenessEvent,
  type AwarenessSignerKeys,
} from "@freecorps/fiscal-nfe/manifestation";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { withCertificate } from "./lib/certificateRuntime";
import { certificateRequest, provenUnsent, type TransportReply } from "./lib/certificateTransport";
import { readOriginal } from "./lib/documentOriginalRead";
import type { OriginalSource } from "./lib/documentValues";
import { MANIFEST_RESPONSE_BYTES } from "./lib/manifestation";
import { awarenessDeadline } from "./lib/manifestationValues";
import { signerKeys } from "./lib/nfeSefazRuntime";
import { ROOT_YR_BY_X1 } from "./lib/nfePortalTrust";
import { syntheticSigner } from "./lib/nfeSyntheticSigner";
import type { Claim } from "./lib/operationCore";
import { claimFields, outcome } from "./lib/operationValues";

type Outcome = Infer<typeof outcome>;
type SendStep = {
  profile: "site" | "local";
  accessKey: string;
  event: string | null;
  note: { source: OriginalSource; cnpj: string } | null;
};
/** Returned once `prepare` ended or rescheduled the operation: its claim is gone, so is this. */
const CLOSED: Outcome = { kind: "definitive", code: "MANIFESTATION_CLOSED" };
const RETRY_MS = 60_000;

/**
 * The awareness event (210210) of one received NF-e, executor and reconciler alike: every pass
 * starts by `prepare`, which reads what the row's earlier sends proved, so a retry repeats the same
 * signed event while any of them is of unknown fate. The answer is kept before anything reads it.
 */
export const execute = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    const claim = { operationId: args.operationId, generation: args.generation, fence: args.fence };
    let code = "MANIFESTATION_NOT_MARKED";
    let sent = false;
    for (let pass = 0; pass < 4; pass++) {
      const step = await ctx.runMutation(internal.manifestationProcessing.prepare, claim);
      if (!step) return CLOSED;
      if (step.kind === "read") {
        await readAnswer(ctx, step.sendId);
        continue;
      }
      // One send per attempt, whatever `prepare` says: its claim names one send.
      if (sent) break;
      const result = await send(ctx, claim, step);
      if (result === "refused") return CLOSED;
      if (result === "sent") sent = true;
      else if (result !== "not-marked") {
        code = result.code;
        // Nothing left: the gates say whether the operation ends, waits or tries again.
        if (!(await ctx.runMutation(internal.manifestationProcessing.prepare, claim)))
          return CLOSED;
        break;
      }
    }
    return { kind: "transient", code, notBefore: Date.now() + RETRY_MS };
  },
});

/** Reads one kept answer; scheduled with it and by its watch, and safe to repeat. */
export const read = internalAction({
  args: { sendId: v.id("nfeManifestationSends") },
  returns: v.null(),
  handler: async (ctx, { sendId }) => {
    await readAnswer(ctx, sendId);
    return null;
  },
});

async function readAnswer(ctx: ActionCtx, sendId: Id<"nfeManifestationSends">) {
  const kept = await ctx.runQuery(internal.manifestationProcessing.unread, { sendId });
  if (!kept) return;
  await ctx.runMutation(internal.manifestationProcessing.record, {
    sendId,
    reading: interpret(kept),
  });
}
function interpret(kept: {
  environment: "sandbox" | "production";
  accessKey: string;
  lot: string;
  event: string;
  response: ArrayBuffer;
}) {
  try {
    const answer = parseAwarenessResponse(new Uint8Array(kept.response), {
      environment: kept.environment,
      accessKey: kept.accessKey,
      batchId: kept.lot,
    });
    return {
      kind: "read" as const,
      batchStatus: answer.batchStatus,
      status: answer.status,
      protocol: answer.protocol,
      registeredAt: answer.registeredAt,
      proc:
        answer.outcome === "registered" && answer.retEvento
          ? procOf(kept.event, answer.retEvento)
          : null,
    };
  } catch (error) {
    return {
      kind: "unreadable" as const,
      code: error instanceof NfeError ? error.code : "MANIFESTATION_RESPONSE_INVALID",
    };
  }
}
/** The registration stands on its protocol: failing to assemble the file never undoes it. */
function procOf(event: string, retEvento: string) {
  try {
    return awarenessEventProc(event, retEvento);
  } catch {
    return null;
  }
}

/** What the original says about a new event: the summary of this note, authorized and in time. */
async function checkOriginal(ctx: ActionCtx, accessKey: string, source: OriginalSource) {
  let bytes: Uint8Array | null;
  try {
    bytes = await readOriginal(ctx.storage, source);
  } catch {
    return { retry: "MANIFESTATION_ORIGINAL_UNAVAILABLE" };
  }
  if (!bytes || createHash("sha256").update(bytes).digest("hex") !== source.sha256)
    return { refused: "MANIFESTATION_ORIGINAL_UNAVAILABLE" };
  let document: ReturnType<typeof parseNfeModel>["document"];
  try {
    document = parseNfeModel(bytes, "distribution-xml").document;
  } catch {
    return { refused: "MANIFESTATION_ORIGINAL_UNAVAILABLE" };
  }
  if (document.kind !== "summary" || document.key !== accessKey)
    return { refused: "MANIFESTATION_NOT_ELIGIBLE" };
  if (document.status !== "1") return { refused: "MANIFESTATION_NOT_AUTHORIZED" };
  const deadline = awarenessDeadline(document.receivedAt);
  if (deadline === null) return { refused: "MANIFESTATION_DEADLINE_UNKNOWN" };
  if (Date.now() >= deadline) return { refused: "MANIFESTATION_DEADLINE_PASSED" };
  return { receivedAt: document.receivedAt };
}

const KEEP_TRIES = 3;
/**
 * Keeps the answer or the failure, again when the mutation itself fails: these bytes are the only
 * copy of the protocol, and the proof that nothing left is known only here. `keep` writes once.
 * Left unkept, the send stays uncertain.
 */
async function keepAnswer(
  ctx: ActionCtx,
  args: FunctionArgs<typeof internal.manifestationProcessing.keep>,
) {
  for (let attempt = 1; ; attempt++)
    try {
      return await ctx.runMutation(internal.manifestationProcessing.keep, args);
    } catch (error) {
      if (attempt < KEEP_TRIES) continue;
      console.error(JSON.stringify({ type: "manifestation_answer_lost", sendId: args.sendId }));
      throw error;
    }
}

/** Closes the vault as a failed use; the send already kept why. */
class SendFailed extends Error {}

type Call = (
  request: ReturnType<typeof awarenessRequest>,
  lot: string,
  timeoutMs: number,
) => Promise<TransportReply>;

/**
 * One send. `sent` once it was marked, whatever came of it: its row says, and `prepare` reads it.
 * `refused` when the original ended the operation; `{ code }` when nothing was marked because the
 * vault or the storage refused.
 */
async function send(
  ctx: ActionCtx,
  claim: Claim,
  step: SendStep,
): Promise<"sent" | "not-marked" | "refused" | { code: string }> {
  let receivedAt: string | null = null;
  if (step.note) {
    const original = await checkOriginal(ctx, step.accessKey, step.note.source);
    if ("retry" in original) return { code: original.retry! };
    if ("refused" in original) {
      const code = original.refused!;
      await ctx.runMutation(internal.manifestationProcessing.refuse, { ...claim, code });
      return "refused";
    }
    receivedAt = original.receivedAt;
  }
  const environment = step.profile === "site" ? "production" : "sandbox";
  let marked = false;
  const transmit = async (keys: () => AwarenessSignerKeys, call: Call) => {
    const event =
      step.event ??
      signAwarenessEvent(
        buildAwarenessEvent({
          accessKey: step.accessKey,
          cnpj: step.note!.cnpj,
          environment,
          at: new Date(),
        }),
        keys(),
      );
    const lot = `${Date.now()}${randomInt(10, 100)}`;
    const request = awarenessRequest({ signedEvent: event, environment, batchId: lot });
    const mark = await ctx.runMutation(internal.manifestationProcessing.mark, {
      ...claim,
      lot,
      event,
      receivedAt,
    });
    if (!mark) return;
    marked = true;
    const target = { sendId: mark.sendId, operationId: claim.operationId };
    let reply: TransportReply;
    try {
      reply = await call(request, lot, mark.timeoutMs);
    } catch (error) {
      await keepAnswer(ctx, {
        ...target,
        result: {
          kind: "failure",
          code:
            error instanceof Error && /^CERTIFICATE_[A-Z_]{1,60}$/.test(error.message)
              ? error.message
              : "MANIFESTATION_CALL_FAILED",
          unsent: provenUnsent(error),
        },
      });
      throw new SendFailed();
    }
    const body = Uint8Array.from(reply.body);
    await keepAnswer(ctx, {
      ...target,
      result: {
        kind: "answer",
        httpStatus: reply.status,
        body: body.buffer,
        sha256: createHash("sha256").update(body).digest("hex"),
      },
    });
  };
  try {
    if (step.profile === "local")
      await transmit(syntheticSigner, (_request, lot) =>
        Promise.resolve(simulatedReply(step.accessKey, lot)),
      );
    else
      await withCertificate(ctx, claim, (material) =>
        transmit(
          () => signerKeys(material),
          (request, _lot, timeoutMs) =>
            certificateRequest(
              {
                ...request,
                allowedOrigins: [new URL(AWARENESS_ENDPOINTS.production).origin],
                chainLink: ROOT_YR_BY_X1,
                timeoutMs,
                maxBytes: MANIFEST_RESPONSE_BYTES,
              },
              material,
            ),
        ),
      );
  } catch (error) {
    // Once marked, what the send proves is on its row, also when the vault then closed with
    // `CERTIFICATE_CHANGED`. Before that, nothing of this attempt left.
    if (!marked)
      return {
        code:
          error instanceof Error && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.message)
            ? error.message
            : "MANIFESTATION_NOT_MARKED",
      };
  }
  return marked ? "sent" : "not-marked";
}

/** The local stack's synthetic registration: no network, no certificate, no fiscal value. */
function simulatedReply(accessKey: string, lot: string): TransportReply {
  const at = brasiliaDateTime(new Date());
  return {
    status: 200,
    body: Buffer.from(
      `<retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><idLote>${lot}</idLote>` +
        `<tpAmb>2</tpAmb><verAplic>SIMULADO</verAplic><cOrgao>91</cOrgao><cStat>128</cStat>` +
        `<xMotivo>Lote de evento processado</xMotivo><retEvento versao="1.00"><infEvento>` +
        `<tpAmb>2</tpAmb><verAplic>SIMULADO</verAplic><cOrgao>91</cOrgao><cStat>135</cStat>` +
        `<xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>${accessKey}</chNFe>` +
        `<tpEvento>210210</tpEvento><xEvento>Ciencia da Operacao</xEvento><nSeqEvento>1</nSeqEvento>` +
        `<dhRegEvento>${at}</dhRegEvento><nProt>${lot}</nProt></infEvento></retEvento></retEnvEvento>`,
      "utf8",
    ),
  };
}
