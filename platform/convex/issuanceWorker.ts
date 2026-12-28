"use node";
import { sha256HexSync } from "./lib/sha256Node";
import {
  MAX_XML_BYTES,
  NfseError,
  buildCancelEvent,
  buildDps,
  dpsUrl,
  gunzipB64,
  gzipB64,
  isNfseTargetId,
  nacional,
  nfseUrl,
  parseNfse,
  parseNfseEvent,
  previousDay,
  ptaxForReference,
  resolveEndpoint,
  signDps,
  signEvent,
  submitUrl,
  type CancelOutcome,
  type IssueOutcome,
  type NfseEndpoint,
  type NfseQueryContext,
  type NfseTarget,
  type NfseTransport,
  type PtaxSide,
  type SignerKeys,
} from "@freecorps/fiscal-nfse";
import { renderDanfse, type DanfseMark } from "@freecorps/fiscal-nfse/danfse";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { countedCall } from "./lib/authorityRecord";
import { withCertificate } from "./lib/certificateRuntime";
import { certificateRequest } from "./lib/certificateTransport";
import { certificateTlsPem } from "./lib/certificateValidation";
import { readOriginal } from "./lib/documentOriginalRead";
import type { CapturedNote } from "./lib/issuanceOriginal";
import { dpsInputOf, type FrozenSnapshot } from "./lib/issuanceDps";
import { exchangeRuleOf, ptaxReferenceDate } from "./lib/issuanceExchange";
import { VER_APLIC, dpsLayoutOf, type SefinApi } from "./lib/issuanceValues";
import { readLimitedBody } from "./lib/limitedBody";
import type { Claim } from "./lib/operationCore";
import { claimFields, outcome } from "./lib/operationValues";

/**
 * Executor and reconciler of `documents.issue` and `documents.cancel` (ADR 0004, §3 and §7).
 *
 * - The DPS (and the cancellation request) is built from the frozen snapshot, signed when the
 *   transport is real, and persisted before the first transmission; later attempts send the
 *   persisted text, never a rebuilt one.
 * - `submissions` is incremented before each transmission. When it is above zero, the next
 *   attempt consults the DPS by its Id first and only resends after a 404.
 * - Timeout, interrupted connection, unreadable answer and "DPS já existe" are `uncertain`: the
 *   operation goes to `reconciling` and this module's reconciler consults before anything else.
 */
type Outcome = Infer<typeof outcome>;
/** `mark`: the test marks of the DANFSe ("NFS-e SEM VALIDADE JURÍDICA"); only real production goes without them. */
type Io = NfseQueryContext & { signer: SignerKeys | null; mark: DanfseMark | null };

const claimOf = (args: Claim): Claim => ({
  operationId: args.operationId,
  generation: args.generation,
  fence: args.fence,
});
const CHANGED: Outcome = { kind: "transient", code: "ISSUANCE_CHANGED" };
/** mTLS origins of the fiscal production, fixed here: the Sefin Nacional of production. */
const PRODUCTION_ORIGINS: readonly string[] = ["https://sefin.nfse.gov.br"];
const PROLOG = '<?xml version="1.0" encoding="UTF-8"?>';

/**
 * The simulator speaks the Sefin paths (`/nfse`, `/dps/{id}`, `/nfse/{key}[/eventos]`); a target
 * with other paths (Campinas: `{base}`, `{base}/dps/{id}`, `{base}/{key}`) is mapped back to them.
 */
function simulatedPath(endpoint: NfseEndpoint, url: string): string {
  if (url === submitUrl(endpoint)) return "/nfse";
  const dps = dpsUrl(endpoint, "");
  if (url.startsWith(dps)) return `/dps/${url.slice(dps.length)}`;
  const nfse = nfseUrl(endpoint, "");
  if (url.startsWith(nfse)) return `/nfse/${url.slice(nfse.length)}`;
  throw new Error("SIMULATED_TARGET");
}

/** Synthetic tax authority: the same ADN contract, answered by `issuanceSimulator.exchange`. */
function simulatedTransport(ctx: ActionCtx, claim: Claim, target: NfseTarget): NfseTransport {
  const endpoint = resolveEndpoint(target);
  return async (request) => {
    const path = simulatedPath(endpoint, request.url);
    let xml: string | undefined;
    if (request.body) {
      const body = JSON.parse(request.body) as Record<string, unknown>;
      const packed = body.dpsXmlGZipB64 ?? body.pedidoRegistroEventoXmlGZipB64;
      if (typeof packed === "string") xml = gunzipB64(packed);
    }
    const reply = await ctx.runMutation(internal.issuanceSimulator.exchange, {
      ...claim,
      method: request.method,
      path,
      ...(xml !== undefined ? { xml } : {}),
    });
    if (reply.kind === "lost") throw new Error("SIMULATED_TIMEOUT");
    const body = JSON.parse(reply.json) as Record<string, unknown>;
    if (reply.gzipField && reply.xml !== undefined) body[reply.gzipField] = gzipB64(reply.xml);
    return { status: reply.status, body: JSON.stringify(body), contentType: "application/json" };
  };
}

/** First certificate of a PEM chain: the signer's own certificate. */
function leafPem(chain: string) {
  const match = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(chain);
  if (!match) throw new Error("CERTIFICATE_UNAVAILABLE");
  return `${match[0]}\n`;
}

/** Where the note goes, all of it frozen at acceptance. */
type Route = { transport: string; target: string; sefinApi: SefinApi | undefined };

/**
 * Runs `use` with the transport of the frozen mode. Real modes open the company certificate of
 * the vault once per attempt: the same material signs and authenticates the mTLS calls to the
 * target's own origin only.
 */
async function withIo<T>(
  ctx: ActionCtx,
  claim: Claim,
  { transport: mode, target: targetId, sefinApi }: Route,
  use: (io: Io) => Promise<T>,
): Promise<T> {
  if (!isNfseTargetId(targetId)) throw new Error("ISSUANCE_TARGET_INVALID");
  const target: NfseTarget = {
    id: targetId,
    environment: mode === "producao" ? "producao" : "producao-restrita",
    ...(sefinApi ? { api: sefinApi } : {}),
  };
  if (mode === "simulated")
    return use({
      transport: simulatedTransport(ctx, claim, target),
      target,
      signer: null,
      mark: "simulated",
    });
  if (mode !== "producao-restrita" && mode !== "producao") throw new Error("ISSUANCE_MODE_INVALID");
  const origin = `https://${resolveEndpoint(target).host}`;
  // Checked before the attempt too (`withIoOrWait`); here once more, right before the vault.
  if (!originPinned(mode, targetId)) throw new Error("ISSUANCE_TARGET_INVALID");
  return withCertificate(ctx, claim, async (material) => {
    const pem = certificateTlsPem(material.pfx, material.password);
    let signer: SignerKeys;
    try {
      signer = {
        privateKeyPem: pem.key.toString("utf8"),
        certificatePem: leafPem(pem.cert.toString("utf8")),
      };
    } finally {
      pem.dispose();
    }
    const transport: NfseTransport = async (request) => {
      const send = () =>
        certificateRequest(
          {
            url: request.url,
            headers: request.headers,
            ...(request.body !== undefined ? { body: request.body } : {}),
            allowedOrigins: [origin],
            timeoutMs: 30_000,
            maxBytes: 2 * 1024 * 1024,
          },
          material,
        );
      // Only the production Sefin counts for the status page (#900); `record` checks the
      // operation's environment once more.
      const response =
        mode === "producao"
          ? await countedCall(ctx, claim.operationId, "sefin-nacional", send)
          : await send();
      return {
        status: response.status,
        body: response.body.toString("utf8"),
        contentType: response.contentType ?? null,
      };
    };
    return use({
      transport,
      target,
      signer,
      mark: mode === "producao" ? null : "restricted",
    });
  });
}

/**
 * Real production talks to the Sefin Nacional only (ADR 0004 §8, #198), whatever the package
 * resolves: the policy refuses any other target first, and this pins the origin once more.
 */
function originPinned(mode: string, targetId: string) {
  if (mode !== "producao") return true;
  if (!isNfseTargetId(targetId)) return false;
  const host = resolveEndpoint({ id: targetId, environment: "producao" }).host;
  return PRODUCTION_ORIGINS.includes(`https://${host}`);
}

/**
 * The vault refused the certificate before this attempt sent anything. What the attempt becomes is
 * decided in one transaction by `issuanceProcessing.stopIfClosed`, from what the database says:
 * keep reconciling if anything was submitted before, wait if the policy is still open (the
 * certificate itself was refused), and only otherwise stop for good, rejected there.
 */
async function withIoOrWait(
  ctx: ActionCtx,
  claim: Claim,
  route: Route,
  task: "issue" | "cancel",
  use: (io: Io) => Promise<Outcome>,
): Promise<Outcome> {
  // The production origin is not the fixed one: refused before the vault and before `use`, so
  // nothing leaves now. The database decides: reconciling if anything was ever sent, otherwise
  // rejected for good.
  if (!originPinned(route.transport, route.target))
    return stopped(ctx, claim, task, TARGET_INVALID);
  try {
    return await withIo(ctx, claim, route, use);
  } catch (error) {
    if (error instanceof Error && error.message === TARGET_INVALID)
      return stopped(ctx, claim, task, TARGET_INVALID);
    if (!(error instanceof Error) || error.message !== "CERTIFICATE_UNAVAILABLE") throw error;
    return stopped(ctx, claim, task);
  }
}

const TARGET_INVALID = "ISSUANCE_TARGET_INVALID";
/** The outcome of an attempt refused before anything left, from `stopIfClosed`. */
async function stopped(
  ctx: ActionCtx,
  claim: Claim,
  task: "issue" | "cancel",
  code?: string,
): Promise<Outcome> {
  const reason = code ?? "CERTIFICATE_UNAVAILABLE";
  const stop = await ctx.runMutation(internal.issuanceProcessing.stopIfClosed, {
    ...claimOf(claim),
    task,
    ...(code !== undefined ? { code } : {}),
  });
  if (stop === "lost") return CHANGED;
  if (stop === "uncertain") return { kind: "uncertain", code: reason };
  if (stop === "open") return { kind: "transient", code: reason };
  return { kind: "definitive", code: code ?? "ISSUANCE_TRANSPORT_DISABLED" };
}

async function storeXml(ctx: ActionCtx, xml: string) {
  // The caller knows whether the XML is a local request or evidence of a fiscal effect.
  if (Buffer.byteLength(xml, "utf8") > MAX_XML_BYTES) return null;
  const storageId = await ctx.storage.store(new Blob([xml], { type: "application/xml" }));
  return { storageId, sha256: sha256HexSync(xml), size: Buffer.byteLength(xml, "utf8") };
}
async function loadXml(
  ctx: ActionCtx,
  stored: { storageId: Id<"_storage">; sha256: string },
): Promise<string | null> {
  const blob = await ctx.storage.get(stored.storageId);
  const xml = blob ? await blob.text() : null;
  return xml !== null && sha256HexSync(xml) === stored.sha256 ? xml : null;
}

// ---------------------------------------------------------------------------------------------
// PTAX

/**
 * Deterministic sandbox quotation: the rate of the rule's side on the weekday before the
 * reference date, no network. Purchase is a little below sale, as in a real bulletin.
 */
const SIMULATED_RATES: Record<PtaxSide, Record<string, string>> = {
  sale: { USD: "5.432100", CAD: "3.987600", EUR: "6.012300", GBP: "7.123400" },
  purchase: { USD: "5.431500", CAD: "3.986200", EUR: "6.011700", GBP: "7.122800" },
};
function simulatedPtax(currency: string, referenceDate: string, side: PtaxSide) {
  let day = previousDay(referenceDate);
  while ([0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) day = previousDay(day);
  const rate = SIMULATED_RATES[side][currency];
  if (!rate) throw new NfseError("PTAX_CURRENCY_INVALID", "Moeda sem cotação simulada.");
  return { rate, quoteDate: day };
}
const OLINDA = "https://olinda.bcb.gov.br/";
/** Public BCB/Olinda API, plain HTTPS without the company certificate. */
const olinda: NfseTransport = async (request) => {
  if (!request.url.startsWith(OLINDA)) throw new Error("PTAX_HOST_DENIED");
  const response = await fetch(request.url, {
    method: "GET",
    headers: request.headers,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const body = await readLimitedBody(response.body, 256 * 1024);
  if (!body) throw new Error("PTAX_RESPONSE_LIMIT");
  return { status: response.status, body: new TextDecoder().decode(body) };
};

// ---------------------------------------------------------------------------------------------
// Issue

/**
 * A local XSD failure names the element and the facet that failed: kept as the rejection
 * detail, so the operator sees which field to fix. Other local errors keep their code only.
 */
const schemaDetail = (error: NfseError) =>
  error.code === "DPS_SCHEMA_INVALID" || error.code === "EVENT_SCHEMA_INVALID"
    ? [{ code: null, message: error.message }]
    : [];

async function rejectIssue(
  ctx: ActionCtx,
  claim: Claim,
  code: string,
  rejections: Array<{ code: string | null; message: string; complement?: string | null }>,
): Promise<Outcome> {
  await ctx.runMutation(internal.issuanceProcessing.rejectIssue, {
    ...claim,
    code,
    rejections: rejections.map((item) => ({
      code: item.code,
      message: [item.message, item.complement].filter(Boolean).join(" — "),
    })),
  });
  return { kind: "definitive", code };
}

/**
 * DANFSe of the authorized XML, rendered once and preserved next to it. Best effort: a PDF that
 * cannot be rendered never holds back the authorization; the failure is recorded instead.
 */
async function storeDanfse(ctx: ActionCtx, nfseXml: string, mark: DanfseMark | null) {
  try {
    const pdf = await renderDanfse(nfseXml, mark ? { mark } : {});
    if (pdf.byteLength > 2 * 1024 * 1024) throw new Error("DANFSE_SIZE_LIMIT");
    const storageId = await ctx.storage.store(
      new Blob([Buffer.from(pdf)], { type: "application/pdf" }),
    );
    return {
      danfse: {
        storageId,
        sha256: sha256HexSync(pdf),
        size: pdf.byteLength,
      },
    };
  } catch (error) {
    return { danfseError: error instanceof NfseError ? error.code : "DANFSE_RENDER_FAILED" };
  }
}

async function authorize(
  ctx: ActionCtx,
  claim: Claim,
  io: Io,
  accessKey: string,
  nfseXml: string,
  recoveredByConsult: boolean,
): Promise<Outcome> {
  const stored = await storeXml(ctx, nfseXml);
  if (!stored) return { kind: "uncertain", code: "NFSE_XML_LIMIT" };
  const pdf = await storeDanfse(ctx, nfseXml, io.mark);
  const saved = await ctx.runMutation(internal.issuanceProcessing.recordAuthorization, {
    ...claim,
    ...stored,
    ...pdf,
    accessKey,
    nfseNumber: /<nNFSe>(\d{1,15})<\/nNFSe>/.exec(nfseXml)?.[1] ?? null,
    recoveredByConsult,
  });
  if (!saved) {
    await ctx.storage.delete(stored.storageId);
    if (pdf.danfse) await ctx.storage.delete(pdf.danfse.storageId);
    // The invoice exists at the authority; the next reconciliation finds it again.
    return { kind: "uncertain", code: "ISSUANCE_CHANGED" };
  }
  return { kind: "success", response: JSON.stringify({ accessKey, recoveredByConsult }) };
}

/**
 * The invoice the authority returned is the one of this DPS: it embeds the `infDPS` with the Id
 * sent, and its own key (`infNFSe/@Id`) is the key of the answer. The IMA once answered a DPS with
 * the key of an invoice of another DPS (`4success/nfse-campinas`, 29/07/2026), so no path
 * authorizes without this; a mismatch is uncertain and the next attempt consults by the DPS Id.
 * So is an XML the document reader refuses (#1373): an issuance is only authorized with an invoice
 * the document can show, and the refusal is ours, never a rejection.
 */
async function authorizeMatching(
  ctx: ActionCtx,
  claim: Claim,
  io: Io,
  dpsId: string,
  nfse: { chaveAcesso: string; nfseXml: string },
  recoveredByConsult: boolean,
): Promise<Outcome> {
  const carries = (element: string, id: string) =>
    new RegExp(`<(?:[\\w.-]+:)?${element}\\b[^>]*\\sId=["']${id}["']`).test(nfse.nfseXml);
  if (!carries("infDPS", dpsId) || !carries("infNFSe", `NFS${nfse.chaveAcesso}`))
    return { kind: "uncertain", code: "NFSE_DPS_MISMATCH" };
  if (!parseNfse(nfse.nfseXml, "").ok) {
    const kept = await storeXml(ctx, nfse.nfseXml);
    if (kept)
      await ctx.runMutation(internal.issuanceProcessing.keepRefusedNfse, { ...claim, nfse: kept });
    return { kind: "uncertain", code: "NFSE_XML_UNREADABLE" };
  }
  return authorize(ctx, claim, io, nfse.chaveAcesso, nfse.nfseXml, recoveredByConsult);
}

/**
 * Found by the consultation: download the authorized XML by its key (`GET {base}{nfsePath}/{key}`),
 * never send the DPS again. The key comes from the consultation, not from our submission.
 */
async function recover(
  ctx: ActionCtx,
  claim: Claim,
  io: Io,
  dpsId: string,
  accessKey: string,
): Promise<Outcome> {
  const nfse = await nacional.consultByAccessKey(accessKey, io);
  if (nfse.kind !== "found")
    return {
      kind: "uncertain",
      code: "NFSE_DOWNLOAD_PENDING",
      ...(nfse.kind === "uncertain" ? { diagnostic: nfse.diagnostic } : {}),
    };
  return authorizeMatching(ctx, claim, io, dpsId, nfse, true);
}

async function settleIssue(ctx: ActionCtx, claim: Claim, io: Io, result: IssueOutcome) {
  if (result.kind === "success")
    return authorizeMatching(ctx, claim, io, result.dpsId, result, false);
  if (result.kind === "definitive") return rejectIssue(ctx, claim, result.code, result.rejections);
  if (result.kind === "uncertain" && result.diagnostic)
    return {
      kind: "uncertain",
      code: result.code,
      diagnostic: result.diagnostic,
    } satisfies Outcome;
  return { kind: result.kind, code: result.code } satisfies Outcome;
}

/**
 * Whether a captured original is of this note: the NFS-e with its key that embeds the DPS sent, or
 * an event of its key. The company and the environment are the document's own.
 */
function sameNote(xml: string, { accessKey, dpsId }: CapturedNote) {
  const nfse = parseNfse(xml, "");
  if (nfse.ok) return nfse.document.key === accessKey && nfse.dpsId === dpsId;
  const event = parseNfseEvent(xml);
  return event.ok && event.document.key === accessKey;
}
/**
 * The checkpoint of an issuance whose document may already exist: the capture may have created it
 * while the issuance waited, after a timeout or a pause (#1346). Read here because a mutation
 * cannot open the originals. True when the checkpoint is done; an original of another note leaves
 * everything as it is, and the ordinary checkpoint refuses it with `DOCUMENT_CONFLICT`.
 */
export const adoptCaptured = internalAction({
  args: claimFields,
  returns: v.boolean(),
  handler: async (ctx, claim): Promise<boolean> => {
    const note = await ctx.runMutation(internal.issuanceProcessing.capturedBefore, claim);
    if (!note) return false;
    for (const { source } of note.originals) {
      const bytes = source && (await readOriginal(ctx.storage, source));
      if (!bytes || sha256HexSync(bytes) !== source.sha256) return false;
      if (!sameNote(new TextDecoder().decode(bytes), note)) return false;
    }
    return ctx.runMutation(internal.issuanceProcessing.adoptCaptured, {
      ...claim,
      artifactIds: note.originals.map((row) => row.artifactId),
    });
  },
});

async function runIssue(ctx: ActionCtx, claim: Claim): Promise<Outcome> {
  const prep = await ctx.runMutation(internal.issuanceProcessing.prepareIssue, claim);
  if (!prep) return CHANGED;
  if (prep.state === "rejected") return { kind: "definitive", code: prep.code ?? "ADN_REJECTED" };
  if (prep.state !== "processing") return CHANGED;
  if (prep.accessKey && prep.nfse)
    return { kind: "success", response: JSON.stringify({ accessKey: prep.accessKey }) };
  if (!prep.allowed)
    return prep.submissions > 0
      ? { kind: "uncertain", code: "ISSUANCE_TRANSPORT_DISABLED" }
      : rejectIssue(ctx, claim, "ISSUANCE_TRANSPORT_DISABLED", []);
  const snapshot = JSON.parse(prep.snapshot) as FrozenSnapshot;
  const route = { ...prep, sefinApi: snapshot.sefinApi };
  return withIoOrWait(ctx, claim, route, "issue", async (io) => {
    // Anything that may have reached the authority is consulted before it is sent again. Without
    // the persisted DPS there is nothing to consult nor to resend: a new DPS is never built then.
    if (prep.submissions > 0) {
      if (!prep.dps) return { kind: "uncertain", code: "DPS_UNAVAILABLE" };
      const found = await nacional.consultByDps(prep.dpsId, io);
      if (found.kind === "found") return recover(ctx, claim, io, prep.dpsId, found.chaveAcesso);
      // Only a 404 with the authority's JSON allows the resend; anything else keeps reconciling.
      if (found.kind === "uncertain")
        return { kind: "uncertain", code: found.code, diagnostic: found.diagnostic };
      if (found.kind !== "not-found") return { kind: "uncertain", code: found.code };
      // The resend is a new submission: in production it needs the gate on, which `markSubmitted`
      // decides right before it leaves.
    }
    let brl = snapshot.serviceBrl ?? prep.exchange?.brlAmount ?? null;
    const rule = exchangeRuleOf(snapshot);
    if (brl === null && rule) {
      // The rule frozen at acceptance picks the side of the bulletin (#369) and the reference
      // date, the issue date or the invoice date (#381).
      const { currency } = snapshot.amount;
      let quote: { rate: string; quoteDate: string };
      try {
        const reference = ptaxReferenceDate(snapshot);
        quote =
          prep.transport === "simulated"
            ? simulatedPtax(currency, reference, rule.quote)
            : await ptaxForReference(currency, reference, rule.quote, olinda);
      } catch {
        // No quotation, no DPS: nothing left for the authority yet.
        return { kind: "transient", code: "PTAX_UNAVAILABLE" };
      }
      brl = await ctx.runMutation(internal.issuanceProcessing.freezeExchange, {
        ...claim,
        rate: quote.rate,
        quoteDate: quote.quoteDate,
        source: prep.transport === "simulated" ? "simulated" : "ptax-bcb",
      });
      if (brl === null) return CHANGED;
    }
    let xml: string | null;
    if (prep.dps) {
      xml = await loadXml(ctx, prep.dps);
      if (xml === null) return { kind: "uncertain", code: "DPS_UNAVAILABLE" };
    } else {
      let built: ReturnType<typeof buildDps>;
      try {
        built = buildDps(dpsInputOf(snapshot, brl));
        if (built.id !== prep.dpsId)
          throw new NfseError("DPS_ID_MISMATCH", "Id da DPS diverge do número reservado.");
        xml = io.signer
          ? signDps(built, io.signer, resolveEndpoint(io.target).signature)
          : `${PROLOG}${built.xml}`;
      } catch (error) {
        if (error instanceof NfseError)
          return rejectIssue(ctx, claim, error.code, schemaDetail(error));
        throw error;
      }
      const stored = await storeXml(ctx, xml);
      if (!stored) return rejectIssue(ctx, claim, "NFSE_XML_LIMIT", []);
      const saved = await ctx.runMutation(internal.issuanceProcessing.saveDps, {
        ...claim,
        ...stored,
        signed: io.signer !== null,
      });
      if (!saved) {
        await ctx.storage.delete(stored.storageId);
        return CHANGED;
      }
    }
    const mark = await ctx.runMutation(internal.issuanceProcessing.markSubmitted, claim);
    if (mark === "lost") return CHANGED;
    // With the gate off, a resend never leaves: the issuance stays uncertain, consulted again on
    // each attempt, until the gate is on again and the operation is resumed, or someone decides.
    if (mark === "blocked") return { kind: "uncertain", code: "ISSUANCE_RESEND_BLOCKED" };
    if (mark === "rejected") return { kind: "definitive", code: "ISSUANCE_TRANSPORT_DISABLED" };
    const result = await nacional.submitDps({ dpsId: prep.dpsId, signedDpsXml: xml }, io);
    return settleIssue(ctx, claim, io, result);
  });
}

export const issue = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: (ctx, args) => runIssue(ctx, claimOf(args)),
});
/** Same path: with `submissions` above zero it consults by DPS Id before anything else. */
export const reconcileIssue = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: (ctx, args) => runIssue(ctx, claimOf(args)),
});

// ---------------------------------------------------------------------------------------------
// Cancellation

async function rejectCancel(
  ctx: ActionCtx,
  claim: Claim,
  code: string,
  rejections: Array<{ code: string | null; message: string; complement?: string | null }>,
): Promise<Outcome> {
  await ctx.runMutation(internal.issuanceProcessing.rejectCancel, {
    ...claim,
    code,
    rejections: rejections.map((item) => ({
      code: item.code,
      message: [item.message, item.complement].filter(Boolean).join(" — "),
    })),
  });
  return { kind: "definitive", code };
}

/**
 * The event XML of a cancellation the authority answered with "evento já registrado" (#1001): that
 * reply brings none, so the registered events of the invoice are read, through the same transport
 * and gate as the resend just made. Only our own request (`101101`, the only one this cancellation
 * sends) is preserved. A transient failure of the read retries the attempt, which resends the same
 * request and reads again, but not past the last attempt: the authority already confirmed the
 * cancellation, and a read that keeps failing must not hold it. That, or an answer that is not
 * that event (none, unreadable, another type), settles the cancellation without the XML: the
 * document says so and the event is read again later (`readCancelEvent`, #1056); `unread` says why,
 * in the issuance's history. That event with an XML the document reader refuses is kept, with
 * `unread` too (#1373): the later reads open the kept XML, for a later reader to take it.
 */
async function registeredCancelEvent(
  accessKey: string,
  io: Io,
  lastAttempt: boolean,
): Promise<{ xml: string; unread: string | null } | { xml: null; unread: string } | Outcome> {
  const read = await nacional.consultEvents(accessKey, io);
  if (read.kind === "transient")
    return lastAttempt ? { xml: null, unread: read.code } : { kind: "transient", code: read.code };
  if (read.kind === "uncertain") return { xml: null, unread: read.code };
  if (read.kind === "none") return { xml: null, unread: "NFSE_EVENT_NONE" };
  const xml = read.events.find((item) => item.type === "101101")?.xml;
  if (!xml) return { xml: null, unread: "NFSE_EVENT_NOT_FOUND" };
  return { xml, unread: refusedEvent(xml) };
}
const refusedEvent = (xml: string) => (parseNfseEvent(xml).ok ? null : "NFSE_EVENT_UNREADABLE");

async function settleCancel(
  ctx: ActionCtx,
  claim: Claim,
  result: CancelOutcome,
  prep: { accessKey: string; lastAttempt: boolean },
  io: Io,
) {
  if (result.kind === "definitive") return rejectCancel(ctx, claim, result.code, result.rejections);
  if (result.kind !== "success") return { kind: result.kind, code: result.code } satisfies Outcome;
  let eventXml = result.eventXml,
    unread: string | null = null;
  if (eventXml === null && result.alreadyRegistered) {
    const read = await registeredCancelEvent(prep.accessKey, io, prep.lastAttempt);
    if ("kind" in read) return read;
    ({ xml: eventXml, unread } = read);
  } else if (eventXml !== null)
    // The authority confirmed the cancellation: an event the reader refuses is kept and the
    // document says it could not be read (#1373), without sending the request again.
    unread = refusedEvent(eventXml);
  const event = eventXml ? await storeXml(ctx, eventXml) : null;
  if (eventXml && !event) return { kind: "uncertain", code: "NFSE_XML_LIMIT" } satisfies Outcome;
  const saved = await ctx.runMutation(internal.issuanceProcessing.recordCancelEvent, {
    ...claim,
    event,
    alreadyRegistered: result.alreadyRegistered,
    ...(unread ? { unread } : {}),
  });
  if (!saved) {
    if (event) await ctx.storage.delete(event.storageId);
    return { kind: "uncertain", code: "ISSUANCE_CHANGED" } satisfies Outcome;
  }
  return {
    kind: "success",
    response: JSON.stringify({ alreadyRegistered: result.alreadyRegistered }),
  } satisfies Outcome;
}

/**
 * The event Id is deterministic (`PRE` + access key + `101101`), and the authority answers a
 * repeated event with "evento já registrado", which the adapter reports as success. So the
 * reconciliation of a cancellation resends the persisted request: it cannot register twice.
 */
async function runCancel(ctx: ActionCtx, claim: Claim): Promise<Outcome> {
  const prep = await ctx.runMutation(internal.issuanceProcessing.prepareCancel, claim);
  if (!prep) return CHANGED;
  if (prep.state === "rejected") return { kind: "definitive", code: prep.code ?? "ADN_REJECTED" };
  if (prep.state !== "processing") return CHANGED;
  if (!prep.allowed)
    return prep.submissions > 0
      ? { kind: "uncertain", code: "ISSUANCE_TRANSPORT_DISABLED" }
      : rejectCancel(ctx, claim, "ISSUANCE_TRANSPORT_DISABLED", []);
  const snapshot = JSON.parse(prep.snapshot) as FrozenSnapshot;
  const route = { ...prep, sefinApi: snapshot.sefinApi };
  return withIoOrWait(ctx, claim, route, "cancel", async (io) => {
    let xml: string | null;
    const eventId = `PRE${prep.accessKey}101101`;
    if (prep.event) {
      xml = await loadXml(ctx, prep.event);
      if (xml === null) return { kind: "uncertain", code: "EVENT_UNAVAILABLE" };
    } else {
      try {
        const built = buildCancelEvent({
          layout: dpsLayoutOf(snapshot.target, snapshot.tpAmb, snapshot.sefinApi),
          tpAmb: snapshot.tpAmb,
          verAplic: VER_APLIC,
          dhEvento: prep.requestedAt,
          cnpjAutor: snapshot.issuer.cnpj,
          chNFSe: prep.accessKey,
          cMotivo: prep.reasonCode as "1" | "2" | "9",
          xMotivo: prep.reason,
        });
        xml = io.signer
          ? signEvent(built, io.signer, resolveEndpoint(io.target).signature)
          : `${PROLOG}${built.xml}`;
      } catch (error) {
        if (error instanceof NfseError)
          return rejectCancel(ctx, claim, error.code, schemaDetail(error));
        throw error;
      }
      const stored = await storeXml(ctx, xml);
      if (!stored) return rejectCancel(ctx, claim, "NFSE_XML_LIMIT", []);
      const saved = await ctx.runMutation(internal.issuanceProcessing.saveCancelEvent, {
        ...claim,
        ...stored,
        signed: io.signer !== null,
      });
      if (!saved) {
        await ctx.storage.delete(stored.storageId);
        return CHANGED;
      }
    }
    const mark = await ctx.runMutation(internal.issuanceProcessing.markCancelSubmitted, claim);
    if (mark === "lost") return CHANGED;
    if (mark === "blocked") return { kind: "uncertain", code: "ISSUANCE_TRANSPORT_DISABLED" };
    if (mark === "rejected") return { kind: "definitive", code: "ISSUANCE_TRANSPORT_DISABLED" };
    const result = await nacional.submitCancelEvent(
      { eventId, chNFSe: prep.accessKey, signedEventXml: xml },
      io,
    );
    return settleCancel(ctx, claim, result, prep, io);
  });
}

/**
 * A later read of the event of a cancellation already registered (#1056): the invoice's events
 * only, through the transport and gate of the cancellation, and never a submission. Whatever ends
 * the read without the event is an answer, not a failure: the checkpoint schedules the next one.
 */
export const readCancelEvent = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    const claim = claimOf(args);
    const prep = await ctx.runMutation(internal.issuanceProcessing.prepareCancelEventRead, claim);
    if (!prep) return CHANGED;
    const answered = (unread: string | null): Outcome => ({
      kind: "success",
      response: JSON.stringify({ unread }),
    });
    if (prep.saved) {
      const xml = await loadXml(ctx, prep.saved);
      return answered(xml === null ? "EVENT_UNAVAILABLE" : refusedEvent(xml));
    }
    if (!prep.allowed) return answered("ISSUANCE_TRANSPORT_DISABLED");
    let read: Awaited<ReturnType<typeof registeredCancelEvent>>;
    try {
      read = await withIo(ctx, claim, { ...prep, sefinApi: prep.sefinApi ?? undefined }, (io) =>
        registeredCancelEvent(prep.accessKey, io, prep.lastAttempt),
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code !== "CERTIFICATE_UNAVAILABLE" && code !== TARGET_INVALID) throw error;
      return answered(code);
    }
    if ("kind" in read) return read;
    if (read.xml === null) return answered(read.unread);
    const event = await storeXml(ctx, read.xml);
    if (!event) return answered("NFSE_XML_LIMIT");
    if (
      !(await ctx.runMutation(internal.issuanceProcessing.saveReadCancelEvent, { ...claim, event }))
    ) {
      await ctx.storage.delete(event.storageId);
      return CHANGED;
    }
    return answered(read.unread);
  },
});

export const cancel = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: (ctx, args) => runCancel(ctx, claimOf(args)),
});
export const reconcileCancel = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: (ctx, args) => runCancel(ctx, claimOf(args)),
});
