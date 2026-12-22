/**
 * Situação fiscal da NFS-e nacional (`nfse-status/1`, ADR 0018, §5), reconstruída das evidências
 * preservadas e nunca da ordem de chegada: a NFS-e autorizada e os seus eventos registrados, cada
 * um como o XML que o ADN devolveu. Como `nfe-status/1` e `cte-status/1`, a base são as
 * afirmações preservadas, sem consulta ao fisco. Diferente delas, a assinatura não é conferida: o
 * XML nacional só entra por transporte do próprio servidor com o ADN (emissão e, depois, a
 * captura), e a importação manual de NFS-e segue fechada.
 */
import { decimal, quantize } from "@freecorps/fiscal-core";
import {
  NFSE_PARSER_VERSION,
  parseNfse,
  parseNfseEvent,
  type NationalNfse,
  type NationalNfseEvent,
} from "./document.js";
import { EVENTOS_QUE_CANCELAM } from "./events.js";

export const NFSE_RULE_VERSION = "nfse-status/1";

/** A leitura de um original, guardada como evidência da situação. */
export interface NfseEvidence {
  metadata: { originalSha256: string; parser: string };
  /** `IMPORTED` quando o XML foi lido; senão, o motivo da recusa. */
  code: string;
  /** `tpAmb` da DPS na nota, ou do pedido no evento; null quando o XML não foi lido. */
  tpAmb: "1" | "2" | null;
  document: NationalNfse | NationalNfseEvent | null;
}
export interface NfseFiscalSituation {
  ruleVersion: typeof NFSE_RULE_VERSION;
  key: string | null;
  reportedStatus: "unknown" | "authorized" | "cancelled" | "conflict";
  basis: "preserved-claims";
  assurance: "unverified-origin";
  liveConsultation: false;
  evidenceIds: string[];
  excluded: Array<{ id: string; reason: string }>;
  conflicts: string[];
}

/** Lê a NFS-e ou o evento de um original, sem depender da empresa que o guarda. */
export function nfseEvidence(bytes: Uint8Array | string, originalSha256: string): NfseEvidence {
  if (!/^[a-f0-9]{64}$/.test(originalSha256)) throw new Error("FISCAL_EVIDENCE_ID_INVALID");
  const metadata = { originalSha256, parser: NFSE_PARSER_VERSION };
  // The roles of a CNPJ do not enter the evidence: none is asked for.
  const invoice = parseNfse(bytes, "");
  if (invoice.ok)
    return { metadata, code: "IMPORTED", tpAmb: invoice.tpAmb, document: invoice.document };
  if (invoice.code !== "XML_NAMESPACE_UNSUPPORTED")
    return { metadata, code: invoice.code, tpAmb: null, document: null };
  const event = parseNfseEvent(bytes);
  return event.ok
    ? { metadata, code: "IMPORTED", tpAmb: event.document.environment, document: event.document }
    : { metadata, code: event.code, tpAmb: null, document: null };
}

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
/**
 * Interpretação canônica, para achar leituras diferentes dos mesmos bytes. A versão do leitor
 * fica fora: um leitor novo que lê igual não cria divergência.
 */
export function nfseEvidenceIdentity(item: NfseEvidence): string {
  return canonical({ code: item.code, tpAmb: item.tpAmb, document: item.document });
}

/** Reconstrói a situação de uma NFS-e nacional das evidências preservadas. */
export function deriveNfseSituation(evidence: readonly NfseEvidence[]): NfseFiscalSituation {
  const result: NfseFiscalSituation = {
    ruleVersion: NFSE_RULE_VERSION,
    key: null,
    reportedStatus: "unknown",
    basis: "preserved-claims",
    assurance: "unverified-origin",
    liveConsultation: false,
    evidenceIds: [],
    excluded: [],
    conflicts: [],
  };
  const grouped = new Map<string, Map<string, NfseEvidence>>();
  for (const item of evidence) {
    const id = item.metadata?.originalSha256;
    if (!id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("FISCAL_EVIDENCE_ID_INVALID");
    const versions = grouped.get(id) ?? new Map<string, NfseEvidence>();
    versions.set(nfseEvidenceIdentity(item), item);
    grouped.set(id, versions);
  }
  const keys = new Set<string>(),
    environments = new Set<string>(),
    statuses = new Set<string>(),
    immutable = new Map<string, Set<string>>(),
    eventIdentities = new Map<string, Set<string>>();
  const claim = (field: string, value: string) => {
    const values = immutable.get(field) ?? new Set<string>();
    values.add(value);
    immutable.set(field, values);
  };
  for (const [id, versions] of [...grouped].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (versions.size > 1) {
      result.conflicts.push("PROCESSING_DISAGREEMENT:" + id);
      continue;
    }
    const item = versions.values().next().value!;
    const doc = item.document;
    if (!doc || item.code !== "IMPORTED" || !item.tpAmb) {
      result.excluded.push({ id, reason: "TECHNICAL_VALIDATION_FAILED" });
      continue;
    }
    keys.add(doc.key);
    environments.add(item.tpAmb);
    if (doc.kind === "service-invoice-event") {
      // nSeqEvento as declared may carry zeros on the left; the event is the same.
      const eventKey = `${doc.key}:${doc.type}:${Number(doc.sequence)}`;
      claim("EVENT_AUTHOR:" + eventKey, doc.author.document);
      claim("EVENT_TIME:" + eventKey, String(Date.parse(doc.occurredAt)));
      claim("EVENT_REGISTERED_AT:" + eventKey, String(Date.parse(doc.registeredAt)));
      const contents = eventIdentities.get(eventKey) ?? new Set<string>();
      contents.add(canonical({ ...doc, sequence: Number(doc.sequence) }));
      eventIdentities.set(eventKey, contents);
      if (EVENTOS_QUE_CANCELAM.includes(doc.type)) {
        result.evidenceIds.push(id);
        statuses.add("cancelled");
      } else result.excluded.push({ id, reason: "EVENT_DOES_NOT_CHANGE_FISCAL_STATUS" });
      continue;
    }
    // A national NFS-e only exists once the authority generated it: the XML is the authorization.
    claim("ISSUER_DOCUMENT", doc.issuer.document);
    claim("NUMBER", doc.number);
    claim("MUNICIPALITY", doc.municipality);
    claim("ISSUED_AT", String(Date.parse(doc.issuedAt)));
    claim("TOTAL", quantize(decimal(doc.total), 20, "reject"));
    result.evidenceIds.push(id);
    statuses.add("authorized");
  }
  for (const [field, values] of immutable)
    if (values.size > 1) result.conflicts.push("IMMUTABLE_CLAIM_CONFLICT:" + field);
  if (keys.size > 1) result.conflicts.push("DOCUMENT_KEY_MISMATCH");
  if (environments.size > 1) result.conflicts.push("ENVIRONMENT_MISMATCH");
  for (const [key, contents] of eventIdentities)
    if (contents.size > 1) result.conflicts.push("EVENT_IDENTITY_CONFLICT:" + key);
  result.key = keys.size === 1 ? [...keys][0]! : null;
  result.reportedStatus = result.conflicts.length
    ? "conflict"
    : statuses.has("cancelled")
      ? "cancelled"
      : statuses.has("authorized")
        ? "authorized"
        : "unknown";
  result.conflicts.sort();
  result.evidenceIds.sort();
  result.excluded.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return result;
}
