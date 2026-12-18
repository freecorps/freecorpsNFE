"use node";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  NfeError,
  authorizeRequest,
  buildNfeProc,
  consultRequest,
  newNumericCode,
  nfeHomologationAuthority,
  prepareNfe,
  protocolMatches,
  protocolXml,
  readAuthorization,
  readConsult,
  readProtocol,
  readReceipt,
  readStatus,
  receiptRequest,
  statusRequest,
  type NfeAuthority,
  type NfeAuthorizer,
  type NfeProtocol,
  type NfeSignerKeys,
  type NfeSoapRequest,
} from "@freecorps/fiscal-nfe/issuance";
import { v, type Infer } from "convex/values";
import forge from "node-forge";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { withCertificate } from "./lib/certificateRuntime";
import { certificateRequest } from "./lib/certificateTransport";
import { certificateTlsPem } from "./lib/certificateValidation";
import { NFE_AUTHORITY_ROOTS } from "./lib/nfeAuthorityTrust";
import type { NfeSnapshot } from "./lib/nfeIssuanceCore";
import {
  NFE_AUTHORITY_WAIT_MS,
  NFE_HOMOLOGATION_TRANSPORT,
  NFE_SEFAZ_TIMEOUTS,
} from "./lib/nfeIssuanceValues";
import type { Claim } from "./lib/operationCore";
import { claimFields, outcome } from "./lib/operationValues";

/**
 * Executor and reconciler of `nfe.issue` (ADR 0016, §4 to §6). One path for both: with
 * `submissions` above zero the attempt consults the authority by the stored key before anything
 * else, and only a conclusive "não consta" lets the same stored bytes leave again. The NFe is
 * built, signed and stored before the first submission and never rebuilt afterwards.
 *
 * The authorizer is chosen by the transport frozen at acceptance (`withAuthorizer`): the sandbox's
 * `simulated`, or the SEFAZ homologation of the issuer's UF (#594), signed and called with the
 * company's A1 from the vault, opened once per attempt, only towards the authority's fixed origin.
 */
type Outcome = Infer<typeof outcome>;

const MAX_XML_BYTES = 1024 * 1024;
const CHANGED: Outcome = { kind: "transient", code: "NFE_ISSUANCE_CHANGED" };
/** `verAplic` of the synthetic protocol: says where it came from. */
const SIMULATED_APP = "SANDBOX-freecorpsNFE";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const claimOf = (args: Claim): Claim => ({
  operationId: args.operationId,
  generation: args.generation,
  fence: args.fence,
});

let syntheticKeys: NfeSignerKeys | null = null;
/**
 * Self-signed key of the sandbox, generated once per process: the simulated NFe carries a real
 * XMLDSig (so the import's signature check runs on it) but no company certificate, and so no
 * fiscal value. It never signs anything outside the simulated transport.
 */
function syntheticSigner(): NfeSignerKeys {
  if (syntheticKeys) return syntheticKeys;
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  cert.serialNumber = `01${randomBytes(12).toString("hex")}`;
  cert.validity.notBefore = new Date(Date.UTC(2026, 0, 1));
  cert.validity.notAfter = new Date(Date.UTC(2036, 0, 1));
  const subject = [{ name: "commonName", value: "freecorpsNFE sandbox, sem validade fiscal" }];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.setExtensions([
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true },
  ]);
  cert.sign(forge.pki.privateKeyFromPem(privateKeyPem), forge.md.sha256.create());
  syntheticKeys = { privateKeyPem, certificatePem: forge.pki.certificateToPem(cert) };
  return syntheticKeys;
}

/** Synthetic authority: the same contract as the SEFAZ, answered by `nfeIssuanceSimulator.exchange`. */
function simulatedAuthorizer(ctx: ActionCtx, claim: Claim): NfeAuthorizer {
  const protocolOf = (reply: {
    status: string;
    reason: string;
    number: string;
    receivedAt: string;
    digest: string;
    accessKey: string;
  }) =>
    protocolXml({
      environment: "2",
      appVersion: SIMULATED_APP,
      accessKey: reply.accessKey,
      receivedAt: reply.receivedAt,
      number: reply.number,
      digest: reply.digest,
      status: reply.status,
      reason: reply.reason,
    });
  return {
    async submit(signedNfeXml, accessKey) {
      const reply = await ctx.runMutation(internal.nfeIssuanceSimulator.exchange, {
        ...claim,
        method: "submit",
        accessKey,
        xml: signedNfeXml,
      });
      switch (reply.kind) {
        case "protocol":
          return { kind: "protocol", protocolXml: protocolOf({ ...reply, accessKey }) };
        case "rejected":
          return { kind: "rejected", code: reply.code, message: reply.message };
        case "duplicate":
          return { kind: "duplicate", code: "NFE_DUPLICATE" };
        case "unavailable":
          return { kind: "transient", code: "NFE_AUTHORITY_UNAVAILABLE" };
        default:
          return { kind: "uncertain", code: "NFE_SUBMIT_TIMEOUT" };
      }
    },
    async consult(accessKey) {
      const reply = await ctx.runMutation(internal.nfeIssuanceSimulator.exchange, {
        ...claim,
        method: "consult",
        accessKey,
      });
      if (reply.kind === "protocol")
        return { kind: "found", protocolXml: protocolOf({ ...reply, accessKey }) };
      if (reply.kind === "absent") return { kind: "absent" };
      return { kind: "uncertain", code: "NFE_CONSULT_TIMEOUT" };
    },
  };
}

/**
 * `deadline`: when the claim's lease ends minus a margin. A transport that talks to the authority
 * gives it; nothing is submitted unless the whole submission ceiling fits before it.
 */
type Io = { authorizer: NfeAuthorizer; signer: () => NfeSignerKeys; deadline?: number };
type Material = { pfx: Buffer; password: Buffer };

function leafPem(chain: string) {
  const match = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(chain);
  if (!match) throw new Error("CERTIFICATE_UNAVAILABLE");
  return `${match[0]}\n`;
}

/**
 * The SEFAZ homologation web services (`tpAmb` 2) of one authority, over mTLS with the opened A1.
 * The URL, the only allowed origin and the TLS root come from the fixed table, never from the
 * request. A call that fails or answers out of HTTP 200 proves nothing: submission, receipt and
 * consultation become `uncertain` (reconciled before any resend); only the status check, which
 * runs before anything is marked as sent, is `transient`.
 */
function sefazAuthorizer(
  material: Material,
  authority: NfeAuthority,
  lotId: string,
  deadline: number,
): NfeAuthorizer {
  const call = async (request: NfeSoapRequest, ceilingMs: number) => {
    // Cut at the lease: an answer that arrives after it could not be recorded.
    const timeoutMs = Math.min(ceilingMs, deadline - Date.now());
    if (timeoutMs < 1_000) return null;
    const reply = await certificateRequest(
      {
        url: request.url,
        headers: request.headers,
        body: request.body,
        allowedOrigins: [authority.origin],
        ca: NFE_AUTHORITY_ROOTS[authority.trust],
        timeoutMs,
        maxBytes: 2 * 1024 * 1024,
      },
      material,
    );
    return reply.status === 200 ? reply.body : null;
  };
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
    async submit(signedNfeXml, accessKey) {
      const request = authorizeRequest(authority, signedNfeXml, lotId);
      try {
        const body = await call(request, NFE_SEFAZ_TIMEOUTS.submit);
        if (body) return readAuthorization(body, accessKey);
      } catch {
        // Timeout or lost connection after the request may have left.
      }
      return { kind: "uncertain", code: "NFE_SUBMIT_TIMEOUT" };
    },
    async receipt(receipt, accessKey) {
      try {
        const body = await call(receiptRequest(authority, receipt), NFE_SEFAZ_TIMEOUTS.receipt);
        if (body) return readReceipt(body, accessKey);
      } catch {
        // Unknown: the next attempt asks again.
      }
      return { kind: "uncertain", code: "NFE_RECEIPT_TIMEOUT" };
    },
    async consult(accessKey) {
      try {
        const body = await call(consultRequest(authority, accessKey), NFE_SEFAZ_TIMEOUTS.consult);
        if (body) return readConsult(body, accessKey);
      } catch {
        // Unknown: never a reason to resend.
      }
      return { kind: "uncertain", code: "NFE_CONSULT_TIMEOUT" };
    },
  };
}

type Prep = {
  transport: string;
  snapshot: string;
  number: number;
  submissions: number;
  accessKey: string | null;
  digest: string | null;
  receipt: string | null;
  leaseUntil: number;
  nfe: { storageId: Id<"_storage">; sha256: string; size: number } | null;
};

/**
 * The provider switch point (#594): the transport frozen at acceptance picks the authorizer and
 * the signer. The SEFAZ homologation opens the company's A1 through the vault, whose policy
 * (`nfeCertificateAllowed`) reads the deployment's list again; a refusal there means nothing left
 * in this attempt. An unknown transport, or an issuer UF without an authority, returns `null`
 * and never reaches the network.
 */
async function withAuthorizer(
  ctx: ActionCtx,
  claim: Claim,
  prep: Prep,
  use: (io: Io) => Promise<Outcome>,
): Promise<Outcome | null> {
  if (prep.transport === "simulated")
    return use({ authorizer: simulatedAuthorizer(ctx, claim), signer: syntheticSigner });
  if (prep.transport !== NFE_HOMOLOGATION_TRANSPORT) return null;
  const snapshot = JSON.parse(prep.snapshot) as NfeSnapshot;
  const authority = nfeHomologationAuthority(snapshot.request.issuer.address.state);
  if (!authority) return null;
  // `idLote` only labels the batch: the number and the submission, 15 digits.
  const lotId =
    String(prep.number).padStart(9, "0") + String((prep.submissions + 1) % 1e6).padStart(6, "0");
  let opened = false;
  try {
    return await withCertificate(ctx, claim, async (material) => {
      opened = true;
      const tls = certificateTlsPem(material.pfx, material.password);
      let keys: NfeSignerKeys;
      try {
        keys = {
          privateKeyPem: tls.key.toString("utf8"),
          certificatePem: leafPem(tls.cert.toString("utf8")),
        };
      } finally {
        tls.dispose();
      }
      const deadline = prep.leaseUntil - NFE_SEFAZ_TIMEOUTS.margin;
      return use({
        authorizer: sefazAuthorizer(material, authority, lotId, deadline),
        signer: () => keys,
        deadline,
      });
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    // The vault refused before anything left: with nothing ever sent the issuance is rejected
    // (its number goes to the inutilização), otherwise it keeps reconciling what was sent.
    if (!opened && error.message === "CERTIFICATE_UNAVAILABLE")
      return prep.submissions > 0
        ? { kind: "uncertain", code: "CERTIFICATE_UNAVAILABLE" }
        : reject(ctx, claim, "CERTIFICATE_UNAVAILABLE", []);
    // The certificate changed during the attempt: what was persisted stays, the next reads it.
    if (error.message === "CERTIFICATE_CHANGED")
      return { kind: "uncertain", code: "NFE_ISSUANCE_CHANGED" };
    throw error;
  }
}

async function storeXml(ctx: ActionCtx, xml: string) {
  const size = Buffer.byteLength(xml, "utf8");
  if (size > MAX_XML_BYTES) return null;
  const storageId = await ctx.storage.store(new Blob([xml], { type: "application/xml" }));
  return { storageId, sha256: sha256(xml), size };
}
/** The stored bytes, only if they still hash to what was recorded. */
async function loadXml(ctx: ActionCtx, stored: { storageId: Id<"_storage">; sha256: string }) {
  const blob = await ctx.storage.get(stored.storageId);
  const xml = blob ? await blob.text() : null;
  return xml !== null && sha256(xml) === stored.sha256 ? xml : null;
}

async function reject(
  ctx: ActionCtx,
  claim: Claim,
  code: string,
  rejections: Array<{ code: string | null; message: string }>,
): Promise<Outcome> {
  const saved = await ctx.runMutation(internal.nfeIssuanceProcessing.rejectIssue, {
    ...claim,
    code,
    rejections,
  });
  // Not saved: the claim moved or the issuance was decided; the next attempt reads it again.
  return saved ? { kind: "definitive", code } : CHANGED;
}

/**
 * The authority's decision, bound to this issuance only if the protocol is the stored NFe's: same
 * key, environment and digest. A protocol of another XML with the same key is never accepted; the
 * issuance keeps reconciling and someone looks at it.
 */
async function decide(
  ctx: ActionCtx,
  claim: Claim,
  nfeXml: string,
  expected: { accessKey: string; digest: string },
  rawProtocol: string,
  recoveredByConsult: boolean,
): Promise<Outcome> {
  let protocol: NfeProtocol;
  try {
    protocol = readProtocol(rawProtocol);
  } catch (error) {
    if (error instanceof NfeError) return { kind: "uncertain", code: "NFE_PROTOCOL_INVALID" };
    throw error;
  }
  if (!protocolMatches(protocol, { ...expected, environment: "2" }))
    return { kind: "uncertain", code: "NFE_PROTOCOL_MISMATCH" };
  if (protocol.kind === "other")
    // A protocol without authorization nor denial is a rejection with the authority's code.
    return reject(ctx, claim, "NFE_AUTHORITY_REJECTED", [
      { code: protocol.status, message: protocol.reason ?? "Rejeição do autorizador." },
    ]);
  if (!protocol.number || !protocol.receivedAt)
    return { kind: "uncertain", code: "NFE_PROTOCOL_INCOMPLETE" };
  const stored = await storeXml(ctx, buildNfeProc(nfeXml, rawProtocol));
  if (!stored) return { kind: "uncertain", code: "NFE_XML_LIMIT" };
  const saved = await ctx.runMutation(internal.nfeIssuanceProcessing.recordProtocol, {
    ...claim,
    ...stored,
    accessKey: expected.accessKey,
    outcome: protocol.kind,
    protocol: {
      status: protocol.status,
      number: protocol.number,
      receivedAt: protocol.receivedAt,
      reason: protocol.reason,
    },
    recoveredByConsult,
  });
  if (!saved) {
    await ctx.storage.delete(stored.storageId);
    // The decision exists at the authority; the next reconciliation finds it again.
    return { kind: "uncertain", code: "NFE_ISSUANCE_CHANGED" };
  }
  return {
    kind: "success",
    response: JSON.stringify({ accessKey: expected.accessKey, outcome: protocol.kind }),
  };
}

async function runIssue(ctx: ActionCtx, claim: Claim): Promise<Outcome> {
  const prep = await ctx.runMutation(internal.nfeIssuanceProcessing.prepareIssue, claim);
  if (!prep) return CHANGED;
  if (prep.state === "rejected") return { kind: "definitive", code: prep.code ?? "NFE_REJECTED" };
  if (prep.state !== "processing") return CHANGED;
  // Decided and recorded: the checkpoint publishes it.
  if (prep.outcome)
    return {
      kind: "success",
      response: JSON.stringify({ accessKey: prep.accessKey, outcome: prep.outcome }),
    };
  if (!prep.allowed)
    return prep.submissions > 0
      ? { kind: "uncertain", code: "NFE_TRANSPORT_DISABLED" }
      : reject(ctx, claim, "NFE_TRANSPORT_DISABLED", []);
  const done = await withAuthorizer(ctx, claim, prep, (io) => attempt(ctx, claim, prep, io));
  if (done) return done;
  return prep.submissions > 0
    ? { kind: "uncertain", code: "NFE_TRANSPORT_DISABLED" }
    : reject(ctx, claim, "NFE_TRANSPORT_DISABLED", []);
}

async function attempt(ctx: ActionCtx, claim: Claim, prep: Prep, io: Io): Promise<Outcome> {
  let xml: string;
  let expected: { accessKey: string; digest: string };
  if (prep.nfe && prep.accessKey && prep.digest) {
    // The stored bytes are the only ones that may leave again; altered or missing, nothing does.
    const loaded = await loadXml(ctx, prep.nfe);
    if (loaded === null) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
    xml = loaded;
    expected = { accessKey: prep.accessKey, digest: prep.digest };
  } else {
    // Anything submitted without a stored NFe cannot be consulted nor resent: never rebuilt.
    if (prep.submissions > 0) return { kind: "uncertain", code: "NFE_XML_UNAVAILABLE" };
    const snapshot = JSON.parse(prep.snapshot) as NfeSnapshot;
    let prepared: ReturnType<typeof prepareNfe>;
    try {
      prepared = prepareNfe(
        snapshot.request,
        { ...snapshot.assignment, numericCode: newNumericCode(snapshot.assignment.number) },
        io.signer(),
      );
    } catch (error) {
      if (error instanceof NfeError)
        return reject(ctx, claim, error.code, [
          { code: null, message: error.field ? `Campo ${error.field}.` : error.message },
        ]);
      throw error;
    }
    const stored = await storeXml(ctx, prepared.xml);
    if (!stored) return reject(ctx, claim, "NFE_XML_LIMIT", []);
    const saved = await ctx.runMutation(internal.nfeIssuanceProcessing.saveNfe, {
      ...claim,
      ...stored,
      accessKey: prepared.accessKey,
      digest: prepared.digest,
    });
    if (!saved) {
      await ctx.storage.delete(stored.storageId);
      return CHANGED;
    }
    xml = prepared.xml;
    expected = { accessKey: prepared.accessKey, digest: prepared.digest };
  }

  // Anything that may have reached the authority is consulted before it is sent again: the
  // receipt of a batch first (while it processes, the key reads "não consta"), then the key.
  if (prep.submissions > 0) {
    // A receipt that could not be read: the key may still show the decision, but its absence
    // proves nothing while the batch is unresolved.
    let openReceipt: string | null = null;
    if (prep.receipt && io.authorizer.receipt) {
      const batch = await io.authorizer.receipt(prep.receipt, expected.accessKey);
      if (batch.kind === "protocol")
        return decide(ctx, claim, xml, expected, batch.protocolXml, true);
      if (batch.kind === "rejected")
        return reject(ctx, claim, "NFE_AUTHORITY_REJECTED", [
          { code: batch.code, message: batch.message },
        ]);
      if (batch.kind === "pending") return { kind: "uncertain", code: "NFE_RECEIPT_PENDING" };
      // `missing` and a duplicate: only the key says whether the NF-e exists.
      if (batch.kind !== "missing" && batch.kind !== "duplicate") openReceipt = batch.code;
    }
    const found = await io.authorizer.consult(expected.accessKey);
    if (found.kind === "found") return decide(ctx, claim, xml, expected, found.protocolXml, true);
    if (openReceipt) return { kind: "uncertain", code: openReceipt };
    if (found.kind !== "absent") return { kind: "uncertain", code: found.code };
  }
  // Not enough of the lease left for a whole submission: nothing leaves in this attempt.
  if (
    io.deadline !== undefined &&
    io.deadline - Date.now() < NFE_SEFAZ_TIMEOUTS.status + NFE_SEFAZ_TIMEOUTS.submit
  )
    return prep.submissions > 0
      ? { kind: "uncertain", code: "NFE_LEASE_SHORT" }
      : { kind: "wait", code: "NFE_LEASE_SHORT", notBefore: Date.now() };
  // The service must be operating before anything is marked as sent. With nothing ever sent,
  // a service down only waits: it spends no attempt, so a long maintenance never exhausts it.
  if (io.authorizer.status) {
    const status = await io.authorizer.status();
    if (status.kind !== "ready")
      return prep.submissions > 0
        ? { kind: "uncertain", code: status.code }
        : { kind: "wait", code: status.code, notBefore: Date.now() + NFE_AUTHORITY_WAIT_MS };
  }
  const mark = await ctx.runMutation(internal.nfeIssuanceProcessing.markSubmitted, claim);
  if (mark === "lost") return CHANGED;
  if (mark === "blocked") return { kind: "uncertain", code: "NFE_RESEND_BLOCKED" };
  if (mark === "rejected") return { kind: "definitive", code: "NFE_TRANSPORT_DISABLED" };
  const result = await io.authorizer.submit(xml, expected.accessKey);
  switch (result.kind) {
    case "protocol":
      return decide(ctx, claim, xml, expected, result.protocolXml, false);
    case "rejected":
      return reject(ctx, claim, "NFE_AUTHORITY_REJECTED", [
        { code: result.code, message: result.message },
      ]);
    case "transient":
      return { kind: "transient", code: result.code };
    case "receipt": {
      // Processed later: the next attempt asks this receipt before the key.
      const saved = await ctx.runMutation(internal.nfeIssuanceProcessing.saveReceipt, {
        ...claim,
        receipt: result.receipt,
      });
      return { kind: "uncertain", code: saved ? "NFE_RECEIPT_PENDING" : "NFE_ISSUANCE_CHANGED" };
    }
    default:
      // Duplicate key or unknown fate: the next attempt consults before anything else.
      return { kind: "uncertain", code: result.code };
  }
}

/** Executor and reconciler: the same path, which consults first once anything was submitted. */
export const issue = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: (ctx, args) => runIssue(ctx, claimOf(args)),
});
