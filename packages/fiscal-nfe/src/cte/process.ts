import { createHash } from "node:crypto";
import type { CheckResult } from "@freecorps/fiscal-core";
import { decodeXml, NfeError } from "../xml.js";
import { verifyEnvelopedSignature } from "../signature.js";
import type { Source } from "../types.js";
import { CTE_NS, parseCteModel, parseDerivedCte } from "./parser.js";
import { normalizeCte } from "./normalize.js";
import { validateCteIdentity } from "./identity.js";
import { validateCteSchema } from "./schema.js";
import { CTE_PARSER_VERSION, type ProcessedCte } from "./types.js";

const pending = (): CheckResult => ({ status: "not_checked", code: "NOT_CHECKED" });
/**
 * Technical checks of a CT-e, CT-e OS or event, independent of each other and in the shape of
 * `processNfe`. No result here represents a live fiscal query.
 */
export function processCte(
  bytes: Uint8Array,
  options: { source?: Source; evaluatedAt?: string } = {},
): ProcessedCte {
  const evaluatedAt = options.evaluatedAt ?? null;
  const empty = (): ProcessedCte => ({
    metadata: null,
    parsing: null,
    normalized: null,
    checks: {
      parsing: pending(),
      normalization: pending(),
      xsd: pending(),
      identity: pending(),
      signature: pending(),
      certificateTrust: pending(),
      certificateTime: pending(),
      fiscalEvidence: pending(),
      originTrust: { status: "not_checked", code: "FISCAL_ORIGIN_NOT_AUTHENTICATED" },
    },
    signature: { referenceId: null, referenceSha256: null, certificateSha256: null, evaluatedAt },
  });
  let result = empty();
  try {
    const parsed = parseCteModel(bytes, options.source),
      xml = decodeXml(bytes);
    result.parsing = parsed;
    result.metadata = parsed.metadata;
    result.checks.parsing = { status: "passed", code: "XML_PARSED" };
    result.checks.xsd = validateCteSchema(xml, parsed);
    result.checks.identity = validateCteIdentity(xml, parsed);
    const doc = parsed.document;
    const transport = doc.kind === "transport";
    const signature = verifyEnvelopedSignature(
      xml,
      {
        container: transport ? (doc.model === "67" ? "CTeOS" : "CTe") : "eventoCTe",
        target: transport ? "infCte" : "infEvento",
        ns: CTE_NS,
        scope: "container",
      },
      evaluatedAt,
    );
    result.checks.signature = signature.integrity;
    result.checks.certificateTrust = signature.trust;
    result.checks.certificateTime = signature.time;
    result.signature = {
      referenceId: signature.referenceId,
      referenceSha256: signature.referenceSha256,
      certificateSha256: signature.certificateSha256,
      evaluatedAt: signature.evaluatedAt,
    };
    if (signature.authenticatedXml)
      // Read again from the verified reference; the protocol stays separate evidence.
      result.parsing = parseDerivedCte(
        signature.authenticatedXml,
        options.source ?? "imported-xml",
        parsed.metadata.originalSha256,
      );
    try {
      result.normalized = normalizeCte(result.parsing!);
      result.checks.normalization = { status: "passed", code: "NORMALIZATION_VALID" };
      result.metadata = result.normalized.metadata;
    } catch {
      result.checks.normalization = { status: "failed", code: "NORMALIZATION_INVALID" };
    }
    const hasEvidence = transport ? doc.protocol !== null : doc.receipt !== null;
    result.checks.fiscalEvidence = !hasEvidence
      ? { status: "not_checked", code: "FISCAL_EVIDENCE_ABSENT" }
      : result.checks.identity.status !== "passed" || result.checks.xsd.status !== "passed"
        ? { status: "failed", code: "FISCAL_EVIDENCE_INCONSISTENT" }
        : { status: "passed", code: "PRESERVED_FISCAL_CLAIM_CONSISTENT" };
    return result;
  } catch (error) {
    const code = error instanceof NfeError ? error.code : "XML_PROCESSING_FAILED";
    // A parsing failure discards every stage already computed: none of them read a valid model.
    result = empty();
    result.checks.parsing = {
      status: code.includes("UNSUPPORTED") ? "unsupported" : "failed",
      code,
    };
    if (bytes instanceof Uint8Array && bytes.byteLength <= 2 * 1024 * 1024)
      result.metadata = {
        model: null,
        source: options.source ?? "imported-xml",
        originalSha256: createHash("sha256").update(bytes).digest("hex"),
        versions: { parser: CTE_PARSER_VERSION, normalizer: null, schema: null },
        unsupportedFields: [],
      };
    return result;
  }
}
