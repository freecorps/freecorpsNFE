"use node";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  NfeError,
  buildNfeProc,
  newNumericCode,
  prepareNfe,
  protocolMatches,
  protocolXml,
  readProtocol,
  type NfeAuthorizer,
  type NfeProtocol,
  type NfeSignerKeys,
} from "@freecorps/fiscal-nfe/issuance";
import { v, type Infer } from "convex/values";
import forge from "node-forge";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import type { NfeSnapshot } from "./lib/nfeIssuanceCore";
import type { Claim } from "./lib/operationCore";
import { claimFields, outcome } from "./lib/operationValues";

/**
 * Executor and reconciler of `nfe.issue` (ADR 0016, §4 to §6). One path for both: with
 * `submissions` above zero the attempt consults the authority by the stored key before anything
 * else, and only a conclusive "não consta" lets the same stored bytes leave again. The NFe is
 * built, signed and stored before the first submission and never rebuilt afterwards.
 *
 * The authorizer is chosen by the transport frozen at acceptance (`authorizerFor`). Today only the
 * sandbox's `simulated` exists; the SEFAZ homologation web service of #594 plugs in there, with
 * the company certificate from the vault in place of the synthetic signer.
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
 * The provider switch point (#594): the transport frozen at acceptance picks the authorizer and
 * the signer. An unknown transport never reaches the network.
 */
function authorizerFor(
  ctx: ActionCtx,
  claim: Claim,
  transport: string,
): { authorizer: NfeAuthorizer; signer: () => NfeSignerKeys } | null {
  if (transport === "simulated")
    return { authorizer: simulatedAuthorizer(ctx, claim), signer: syntheticSigner };
  return null;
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
  const io = authorizerFor(ctx, claim, prep.transport);
  if (!io)
    return prep.submissions > 0
      ? { kind: "uncertain", code: "NFE_TRANSPORT_DISABLED" }
      : reject(ctx, claim, "NFE_TRANSPORT_DISABLED", []);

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

  // Anything that may have reached the authority is consulted by key before it is sent again.
  if (prep.submissions > 0) {
    const found = await io.authorizer.consult(expected.accessKey);
    if (found.kind === "found") return decide(ctx, claim, xml, expected, found.protocolXml, true);
    if (found.kind !== "absent") return { kind: "uncertain", code: found.code };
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
