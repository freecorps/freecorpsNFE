"use node";
import { sha256HexSync } from "./lib/sha256Node";
import { v, type Infer } from "convex/values";
import {
  processNfe,
  deriveFiscalSituation,
  fiscalEvidenceIdentity,
  nfeAttemptRejected,
  PARSER_VERSION,
  RULE_VERSION,
} from "@freecorps/fiscal-nfe";
import {
  CTE_PARSER_VERSION,
  cteAttemptRejected,
  cteEvidenceIdentity,
  deriveCteSituation,
  processCte,
  type ProcessedCte,
} from "@freecorps/fiscal-nfe/cte";
import {
  NFSE_PARSER_VERSION,
  nfseEvidence,
  nfseEvidenceIdentity,
  parseNfse,
  parseNfseEvent,
  type ParsedNfse,
  type ParsedNfseEvent,
} from "@freecorps/fiscal-nfse";
import { internalAction, type ActionCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { claimFields, outcome } from "./lib/operationValues";
import { ITEM_BYTES_PER_WRITE, ITEMS_PER_WRITE } from "./lib/importValues";
import { originalSourceOf, readOriginal } from "./lib/documentOriginalRead";
import type { CaptureService } from "./lib/captureValues";
import { declaredOf, scannedTpAmb } from "./lib/documentValues";

export const execute = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: async (ctx, args): Promise<Infer<typeof outcome>> => {
    const claim = { operationId: args.operationId, generation: args.generation, fence: args.fence };
    const input = await ctx.runMutation(internal.importProcessing.load, claim);
    if (!input) return { kind: "definitive" as const, code: "ACCESS_REVOKED" };
    // The original of a cold note (ADR 0010, decision 8) is read from the bucket; a missing or
    // damaged object is `UNAVAILABLE`, retried as transient and never ended as a lost original.
    const source = originalSourceOf(input.artifact);
    let bytes: Uint8Array | null;
    try {
      bytes = source ? await readOriginal(ctx.storage, source) : null;
    } catch {
      return { kind: "transient" as const, code: "UNAVAILABLE" };
    }
    if (!bytes) return { kind: "definitive" as const, code: "ORIGINAL_UNAVAILABLE" };
    if (sha256HexSync(bytes) !== input.artifact.sha256)
      return { kind: "definitive" as const, code: "ORIGINAL_HASH_MISMATCH" };
    if (!["xml-import/1", "xml-import/2", "xml-import/3"].includes(input.processorVersion))
      return { kind: "definitive" as const, code: "PROCESSOR_UNSUPPORTED" };
    // The national NFS-e the site issued or the ADN distributed (ADR 0018, §5); the manual import
    // of NFS-e stays closed.
    const captured = input.captureService === "nfse-distribution";
    if (input.artifact.source === "issued-xml" || captured) {
      const nfse = parseNfse(bytes, input.company.cnpj);
      if (nfse.ok || nfse.code !== "XML_NAMESPACE_UNSUPPORTED")
        return importNfse(ctx, claim, input, bytes, nfse);
      // The registered event of a cancellation the site asked for (#986).
      const event = parseNfseEvent(bytes);
      // Nothing else belongs to the ADN's queue: no other parser reads its records.
      if (captured || event.ok || event.code !== "XML_NAMESPACE_UNSUPPORTED")
        return importNfse(ctx, claim, input, bytes, event);
    }
    const options = { source: input.artifact.source, evaluatedAt: input.evaluatedAt };
    const processed = processNfe(bytes, options);
    // A file outside the NF-e namespace may be a CT-e or CT-e OS (#560), read by its own parser.
    // One that is neither keeps the NF-e refusal.
    if (processed.checks.parsing.code === "XML_NAMESPACE_UNSUPPORTED") {
      const cte = processCte(bytes, options);
      if (cte.checks.parsing.code !== "XML_NAMESPACE_UNSUPPORTED")
        return importCte(ctx, claim, input, bytes, cte);
    }
    // ABRASF NFS-e batches left the import on 2026-11-02: one now ends like any other unknown
    // namespace (`XML_NAMESPACE_UNSUPPORTED`). The NFS-e imported before stay read-only.
    const doc = processed.normalized?.document;
    const parties = !doc
      ? []
      : doc.kind === "invoice"
        ? [doc.issuer.document, doc.recipient?.document]
        : doc.kind === "summary"
          ? [doc.issuer.document]
          : [doc.author.document, doc.key.slice(6, 20)];
    // A distribution envelope was obtained through the authenticated actor's stream.
    // Summaries omit the recipient; carrier/autXML may also be absent from the public projection.
    const matches =
      input.artifact.source === "distribution-xml" || parties.includes(input.company.cnpj);
    // The CT-e distribution (#542) answers for the CT-e actors: an NF-e inside one of its envelopes
    // is outside the service, and never takes the distribution's waiver above. The original stays.
    const code = !doc
      ? processed.checks.parsing.code
      : input.captureService === "cte-distribution"
        ? "XML_NAMESPACE_UNSUPPORTED"
        : !matches
          ? "COMPANY_MISMATCH"
          : processed.checks.identity.status !== "passed"
            ? "IDENTITY_INVALID"
            : "IMPORTED";
    const accepted = code === "IMPORTED";
    const products = accepted && doc?.kind === "invoice" ? doc.products : [];
    const itemData = products.map((product) => JSON.stringify(product));
    const headerDoc =
      !accepted || !doc ? null : doc.kind === "invoice" ? { ...doc, products: undefined } : doc;
    const result = JSON.stringify({
      metadata: processed.metadata,
      document: headerDoc,
      checks: processed.checks,
      signature: processed.signature,
      ...(input.processorVersion !== "xml-import/1"
        ? { fiscalSituation: accepted ? deriveFiscalSituation([processed], RULE_VERSION) : null }
        : {}),
    });
    if (
      Buffer.byteLength(result) > 128_000 ||
      itemData.some((item) => Buffer.byteLength(item) > 200_000)
    )
      return { kind: "definitive" as const, code: "RESULT_TOO_LARGE" };
    const staged = await ctx.runMutation(internal.importProcessing.stage, {
      ...claim,
      artifactId: input.artifact._id,
      fiscalKey: accepted ? doc!.key : null,
      // A refused file has no document to carry its mark: the original keeps it (#108).
      ...(!accepted ? { tpAmb: (doc ? declaredOf(doc) : scannedTpAmb(bytes)) ?? undefined } : {}),
      code,
      kind: doc?.kind ?? "unknown",
      // A rejected attempt is not the note: its summary or its authorized XML takes the place.
      completeness: !accepted
        ? -1
        : doc?.kind === "invoice" && !nfeAttemptRejected(doc.protocol)
          ? 2
          : doc?.kind === "summary"
            ? 1
            : 0,
      schema: processed.metadata?.versions.schema
        ? JSON.stringify(processed.metadata.versions.schema)
        : null,
      parserVersion: processed.metadata?.versions.parser ?? PARSER_VERSION,
      normalizerVersion: processed.metadata?.versions.normalizer ?? null,
      processorVersion: input.processorVersion,
      result,
      ...(accepted
        ? {
            fiscalFingerprint: sha256HexSync(fiscalEvidenceIdentity(processed)),
            fiscalEvidence: JSON.stringify({
              ...processed,
              normalized: null,
              parsing: processed.parsing
                ? {
                    ...processed.parsing,
                    document:
                      processed.parsing.document.kind === "invoice"
                        ? { ...processed.parsing.document, products: [], totals: [] }
                        : processed.parsing.document,
                  }
                : null,
            }),
          }
        : {}),
      outputHash: sha256HexSync(JSON.stringify({ result, items: itemData })),
      publicHash: publicHashOf(result, itemData, input.processorVersion),
      itemCount: itemData.length,
    });
    if (!staged) return { kind: "definitive" as const, code: "ACCESS_REVOKED" };
    if ("code" in staged && staged.code) return { kind: "definitive" as const, code: staged.code };
    let offset = staged.writtenItems;
    while (offset < itemData.length) {
      const batch: string[] = [];
      let size = 0;
      while (offset + batch.length < itemData.length && batch.length < ITEMS_PER_WRITE) {
        const next = itemData[offset + batch.length]!;
        if (batch.length && size + Buffer.byteLength(next) > ITEM_BYTES_PER_WRITE) break;
        batch.push(next);
        size += Buffer.byteLength(next);
      }
      if (
        !(await ctx.runMutation(internal.importProcessing.items, {
          ...claim,
          versionId: staged.versionId,
          offset,
          items: batch,
        }))
      )
        return { kind: "definitive" as const, code: "ACCESS_REVOKED" };
      offset += batch.length;
    }
    return {
      kind: "success" as const,
      response: JSON.stringify({ versionId: staged.versionId, code, itemCount: itemData.length }),
    };
  },
});

/**
 * Identifies the public result of a version, to tell whether a reprocessing changed it (#943):
 * everything REST answers from the content (`result` whole, in imports and their history, and the
 * items) and the processor version. Only `signature.evaluatedAt` stays out, since it is when the
 * evaluation ran and moves on its own; what the date decides, `checks.certificateTime`, stays in.
 */
function publicHashOf(result: string, items: string[], processorVersion: string) {
  const { signature, ...rest } = JSON.parse(result) as { signature: { evaluatedAt: unknown } };
  const { evaluatedAt: _evaluatedAt, ...evidence } = signature;
  return sha256HexSync(
    JSON.stringify({ processorVersion, result: rest, signature: evidence, items }),
  );
}
/**
 * A CT-e 57, CT-e OS 67 or one of their events (#560), staged like an NF-e without items. The
 * stored document keeps the parser's fields; an event is stored as `transport-event`, its own
 * `payload.kind`, so it never reads as an NF-e event.
 */
async function importCte(
  ctx: ActionCtx,
  claim: { operationId: Id<"operations">; generation: number; fence: number },
  input: {
    artifact: Doc<"documentArtifacts">;
    company: Doc<"companies">;
    processorVersion: string;
  },
  bytes: Uint8Array,
  processed: ProcessedCte,
): Promise<Infer<typeof outcome>> {
  const doc = processed.normalized?.document;
  const parties = !doc
    ? []
    : doc.kind === "transport"
      ? [doc.issuer, doc.sender, doc.shipper, doc.receiver, doc.recipient, doc.taker.party].map(
          (party) => party?.document,
        )
      : [doc.author.document, doc.key.slice(6, 20)];
  // A captured CT-e (#542) passes the same party check as an imported one: the distribution also
  // serves `autXML` third parties, whose CT-e is not the company's.
  let matches = parties.includes(input.company.cnpj);
  // The taker signs none of the issuer's events: an event of a CT-e the company already holds in
  // this environment belongs to it, as the CT-e itself did. A captured one whose round still
  // has a document to import waits for it (a wait spends no attempt and is no failure), then is
  // judged. `eventDocument` already recorded the wait, so `recordOutcome` ignores this outcome.
  if (doc?.kind === "event" && !matches) {
    const found = await ctx.runMutation(internal.importProcessing.eventDocument, {
      ...claim,
      fiscalKey: doc.key,
    });
    if (found === "pending")
      return { kind: "wait" as const, code: "DOCUMENT_PENDING", notBefore: Date.now() };
    matches = found === "held";
  }
  const code = !doc
    ? processed.checks.parsing.code
    : !matches
      ? "COMPANY_MISMATCH"
      : processed.checks.identity.status !== "passed"
        ? "IDENTITY_INVALID"
        : "IMPORTED";
  const accepted = code === "IMPORTED";
  const kind = !doc ? "unknown" : doc.kind === "event" ? "transport-event" : "transport";
  const result = JSON.stringify({
    metadata: processed.metadata,
    document: accepted ? { ...doc, kind } : null,
    checks: processed.checks,
    signature: processed.signature,
    ...(input.processorVersion !== "xml-import/1"
      ? { fiscalSituation: accepted ? deriveCteSituation([processed]) : null }
      : {}),
  });
  if (Buffer.byteLength(result) > 128_000)
    return { kind: "definitive" as const, code: "RESULT_TOO_LARGE" };
  const staged = await ctx.runMutation(internal.importProcessing.stage, {
    ...claim,
    artifactId: input.artifact._id,
    fiscalKey: accepted ? doc!.key : null,
    // A refused file has no document to carry its mark: the original keeps it (#108).
    ...(!accepted ? { tpAmb: (doc ? declaredOf(doc) : scannedTpAmb(bytes)) ?? undefined } : {}),
    code,
    kind,
    // A rejected attempt is not the CT-e: its authorized XML takes the place.
    completeness: !accepted
      ? -1
      : doc?.kind !== "event" && !cteAttemptRejected(doc!.protocol)
        ? 2
        : 0,
    schema: processed.metadata?.versions.schema
      ? JSON.stringify(processed.metadata.versions.schema)
      : null,
    parserVersion: processed.metadata?.versions.parser ?? CTE_PARSER_VERSION,
    normalizerVersion: processed.metadata?.versions.normalizer ?? null,
    processorVersion: input.processorVersion,
    result,
    ...(accepted
      ? {
          fiscalFingerprint: sha256HexSync(cteEvidenceIdentity(processed)),
          fiscalEvidence: JSON.stringify({ ...processed, normalized: null }),
        }
      : {}),
    outputHash: sha256HexSync(JSON.stringify({ result, items: [] })),
    publicHash: publicHashOf(result, [], input.processorVersion),
    itemCount: 0,
  });
  if (!staged) return { kind: "definitive" as const, code: "ACCESS_REVOKED" };
  if ("code" in staged && staged.code) return { kind: "definitive" as const, code: staged.code };
  return {
    kind: "success" as const,
    response: JSON.stringify({ versionId: staged.versionId, code, itemCount: 0 }),
  };
}
/**
 * The national NFS-e issued by the site or captured from the ADN, and its registered events (ADR 0018, §5), staged without
 * items: `service-invoice` and `service-invoice-event`, each with its evidence for the situation
 * (`nfse-status/1`). The company must be the issuer (`emit`) of the NFS-e, or the author of the
 * event or hold its NFS-e; the XML must declare the `tpAmb` of the transport that sent it, recorded
 * on the original. A captured record came through the queue of the company's own A1, so it concerns
 * the company whoever issued it, and declares the `tpAmb` of the stream's environment. Any other
 * XML is refused and stays preserved.
 */
async function importNfse(
  ctx: ActionCtx,
  claim: { operationId: Id<"operations">; generation: number; fence: number },
  input: {
    artifact: Doc<"documentArtifacts">;
    company: Doc<"companies">;
    processorVersion: string;
    captureService: CaptureService | null;
  },
  bytes: Uint8Array,
  parsed: ParsedNfse | ParsedNfseEvent,
): Promise<Infer<typeof outcome>> {
  const document = parsed.ok ? parsed.document : null;
  const tpAmb =
    document?.kind === "service-invoice-event"
      ? document.environment
      : parsed.ok && "tpAmb" in parsed
        ? parsed.tpAmb
        : null;
  const captured = input.captureService === "nfse-distribution";
  const expected = captured
    ? input.artifact.environment === "production"
      ? "1"
      : "2"
    : input.artifact.tpAmb;
  const role = !parsed.ok || !("roles" in parsed) ? null : captured ? parsed.roles[0] : "issuer";
  const concerns = !parsed.ok
    ? false
    : captured
      ? true
      : "roles" in parsed
        ? parsed.roles.includes("issuer")
        : parsed.document.author.document === input.company.cnpj ||
          (await ctx.runMutation(internal.importProcessing.holdsDocument, {
            ...claim,
            fiscalKey: parsed.document.key,
          }));
  const code = !parsed.ok
    ? parsed.code
    : !concerns
      ? "COMPANY_MISMATCH"
      : tpAmb !== expected
        ? "IDENTITY_INVALID"
        : "IMPORTED";
  const accepted = document !== null && code === "IMPORTED";
  // No signature evaluation and no date: the same XML gives the same `result`, so a reprocessing
  // that changes nothing keeps `publicHash` and sends no `document.updated`.
  const result = JSON.stringify({
    metadata: {
      source: input.artifact.source,
      versions: { parser: NFSE_PARSER_VERSION, normalizer: null, schema: null },
    },
    document: accepted ? document : null,
    // The role is the invoice's: an event carries none of its own.
    ...(accepted && role ? { companyRole: role } : {}),
    ...(accepted ? { tpAmb } : {}),
  });
  if (Buffer.byteLength(result) > 128_000)
    return { kind: "definitive" as const, code: "RESULT_TOO_LARGE" };
  const evidence = accepted ? nfseEvidence(bytes, input.artifact.sha256) : null;
  const staged = await ctx.runMutation(internal.importProcessing.stage, {
    ...claim,
    artifactId: input.artifact._id,
    fiscalKey: accepted ? document.key : null,
    code,
    kind: accepted ? document.kind : "unknown",
    completeness: !accepted ? -1 : document.kind === "service-invoice" ? 2 : 0,
    schema: null,
    parserVersion: NFSE_PARSER_VERSION,
    normalizerVersion: null,
    processorVersion: input.processorVersion,
    result,
    ...(evidence
      ? {
          fiscalEvidence: JSON.stringify(evidence),
          fiscalFingerprint: sha256HexSync(nfseEvidenceIdentity(evidence)),
        }
      : {}),
    outputHash: sha256HexSync(JSON.stringify({ result, items: [] })),
    publicHash: sha256HexSync(
      JSON.stringify({ processorVersion: input.processorVersion, result, items: [] }),
    ),
    itemCount: 0,
  });
  if (!staged) return { kind: "definitive" as const, code: "ACCESS_REVOKED" };
  if ("code" in staged && staged.code) return { kind: "definitive" as const, code: staged.code };
  return {
    kind: "success" as const,
    response: JSON.stringify({ versionId: staged.versionId, code, itemCount: 0 }),
  };
}
