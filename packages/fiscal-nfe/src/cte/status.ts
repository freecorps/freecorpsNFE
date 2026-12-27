import { decimal, quantize } from "@freecorps/fiscal-core";
import type { ProcessedCte } from "./types.js";

/**
 * Rule of the CT-e situation: the same preserved-claims reading as `nfe-status/1`, over the
 * protocol of the CT-e or CT-e OS and its cancellation event. One schema catalog is pinned, so no
 * interpretation of an older catalog is replaced; disagreements stay conflicts.
 */
export const CTE_RULE_VERSION = "cte-status/1";
export interface CteFiscalSituation {
  ruleVersion: typeof CTE_RULE_VERSION;
  key: string | null;
  reportedStatus: "unknown" | "authorized" | "cancelled" | "denied" | "conflict";
  basis: "preserved-claims";
  assurance: "unverified-origin";
  liveConsultation: false;
  evidenceIds: string[];
  excluded: Array<{ id: string; reason: string }>;
  conflicts: string[];
}
/**
 * `cStat` of `protCTe` (MOC CT-e 4.00, tabela de códigos de resultado): 100 "Autorizado o uso do
 * CT-e" and 150 "Autorizado o uso do CT-e, autorização concedida fora de prazo"; 110 "Uso
 * Denegado" and 301 "Uso Denegado: Irregularidade fiscal do emitente". Any other code does not
 * change the situation.
 */
const AUTHORIZED = ["100", "150"];
const DENIED = ["110", "301"];
/** The authority answered this attempt without authorizing or denying the use: the CT-e is none. */
export const cteAttemptRejected = (protocol: { status: string } | null) =>
  protocol !== null && ![...AUTHORIZED, ...DENIED].includes(protocol.status);
/** 135 "Evento registrado e vinculado a CT-e"; 136 registers without linking, and changes nothing. */
const LINKED = "135";
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
/** Canonical interpretation used to detect disagreements for the same original bytes. */
export function cteEvidenceIdentity(item: ProcessedCte): string {
  return canonical({
    document: item.parsing?.document,
    parsing: item.checks.parsing,
    xsd: item.checks.xsd,
    referenceSha256: item.signature.referenceSha256,
    identity: item.checks.identity,
    signature: item.checks.signature,
    fiscalEvidence: item.checks.fiscalEvidence,
  });
}
/** Rebuild the reported situation of a CT-e from preserved evidence, never from arrival order. */
export function deriveCteSituation(evidence: readonly ProcessedCte[]): CteFiscalSituation {
  const result: CteFiscalSituation = {
    ruleVersion: CTE_RULE_VERSION,
    key: null,
    reportedStatus: "unknown",
    basis: "preserved-claims",
    assurance: "unverified-origin",
    liveConsultation: false,
    evidenceIds: [],
    excluded: [],
    conflicts: [],
  };
  const grouped = new Map<string, Map<string, ProcessedCte>>();
  for (const item of evidence) {
    const id = item.metadata?.originalSha256;
    if (!id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("FISCAL_EVIDENCE_ID_INVALID");
    const versions = grouped.get(id) ?? new Map<string, ProcessedCte>();
    versions.set(cteEvidenceIdentity(item), item);
    grouped.set(id, versions);
  }
  const keys = new Set<string>(),
    environments = new Set<string>(),
    statuses = new Set<string>(),
    protocols = new Set<string>(),
    immutable = new Map<string, Set<string>>(),
    eventIdentities = new Map<string, Set<string>>(),
    cancellations: string[] = [];
  const claim = (field: string, value: string) => {
    const values = immutable.get(field) ?? new Set<string>();
    values.add(value);
    immutable.set(field, values);
  };
  const add = (id: string, status: string) => {
    result.evidenceIds.push(id);
    statuses.add(status);
  };
  for (const [id, versions] of [...grouped].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (versions.size > 1) {
      result.conflicts.push("PROCESSING_DISAGREEMENT:" + id);
      continue;
    }
    const item = versions.values().next().value!;
    const doc = item.parsing?.document;
    if (
      !doc ||
      [item.checks.parsing, item.checks.xsd, item.checks.identity].some(
        (c) => c.status !== "passed",
      )
    ) {
      result.excluded.push({ id, reason: "TECHNICAL_VALIDATION_FAILED" });
      continue;
    }
    if (item.checks.signature.status !== "passed") {
      result.excluded.push({ id, reason: "SIGNATURE_NOT_VERIFIED" });
      continue;
    }
    if (item.checks.fiscalEvidence.status !== "passed") {
      result.excluded.push({ id, reason: "FISCAL_EVIDENCE_ABSENT_OR_INVALID" });
      continue;
    }
    if (doc.kind === "event" && doc.receipt?.status !== LINKED) {
      result.excluded.push({ id, reason: "EVENT_DOES_NOT_CHANGE_FISCAL_STATUS" });
      continue;
    }
    // As in the NF-e, a rejected attempt claims nothing about the CT-e resent under the same key.
    if (doc.kind !== "event" && cteAttemptRejected(doc.protocol)) {
      result.excluded.push({ id, reason: "PROTOCOL_DOES_NOT_AUTHORIZE" });
      continue;
    }
    keys.add(doc.key);
    environments.add(doc.environment);
    if (doc.kind === "event") {
      const eventKey = doc.key + ":" + doc.type + ":" + doc.sequence;
      claim("EVENT_AUTHOR:" + eventKey, doc.author.document);
      claim("EVENT_TIME:" + eventKey, String(Date.parse(doc.occurredAt)));
      claim("EVENT_PROTOCOL:" + eventKey, doc.receipt!.number!);
      claim("EVENT_REGISTERED_AT:" + eventKey, String(Date.parse(doc.receipt!.registeredAt!)));
      const contents = eventIdentities.get(eventKey) ?? new Set<string>();
      contents.add(item.signature.referenceSha256 ?? canonical(doc));
      eventIdentities.set(eventKey, contents);
      if (doc.type === "110111") {
        add(id, "cancelled");
        if (doc.cancellation) cancellations.push(doc.cancellation.protocolNumber);
      } else result.excluded.push({ id, reason: "EVENT_DOES_NOT_CHANGE_FISCAL_STATUS" });
      continue;
    }
    claim("ISSUER_DOCUMENT", doc.issuer.document);
    claim("ISSUED_AT", String(Date.parse(doc.issuedAt)));
    claim("TOTAL", quantize(decimal(doc.values.total), 20, "reject"));
    if (doc.issuer.name) claim("ISSUER_NAME", doc.issuer.name);
    if (item.signature.referenceSha256) claim("SIGNED_CONTENT", item.signature.referenceSha256);
    if (doc.protocol?.digest) claim("DOCUMENT_DIGEST", doc.protocol.digest.replace(/\s/g, ""));
    // The fiscal evidence check passed, so the protocol is there.
    if (AUTHORIZED.includes(doc.protocol!.status)) {
      add(id, "authorized");
      protocols.add(doc.protocol!.number!);
    } else add(id, "denied");
  }
  for (const [field, values] of immutable)
    if (values.size > 1) result.conflicts.push("IMMUTABLE_CLAIM_CONFLICT:" + field);
  if (keys.size > 1) result.conflicts.push("DOCUMENT_KEY_MISMATCH");
  if (environments.size > 1) result.conflicts.push("ENVIRONMENT_MISMATCH");
  if (protocols.size > 1) result.conflicts.push("AUTHORIZATION_PROTOCOL_CONFLICT");
  if (statuses.has("denied") && (statuses.has("authorized") || statuses.has("cancelled")))
    result.conflicts.push("FISCAL_STATUS_CONFLICT");
  if (protocols.size && cancellations.some((p) => !protocols.has(p)))
    result.conflicts.push("CANCELLATION_PROTOCOL_CONFLICT");
  for (const [key, contents] of eventIdentities)
    if (contents.size > 1) result.conflicts.push("EVENT_IDENTITY_CONFLICT:" + key);
  result.key = keys.size === 1 ? [...keys][0]! : null;
  result.reportedStatus = result.conflicts.length
    ? "conflict"
    : statuses.has("cancelled")
      ? "cancelled"
      : statuses.has("authorized")
        ? "authorized"
        : statuses.has("denied")
          ? "denied"
          : "unknown";
  result.conflicts.sort();
  result.evidenceIds.sort();
  result.excluded.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return result;
}
