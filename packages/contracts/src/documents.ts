import { decimal } from "@freecorps/fiscal-core";

export const documentContractVersion = "documents/1" as const;
import type { z } from "zod";
import type {
  documentSummary,
  documentVersion,
  fiscalSituation,
  document,
  documentFile,
  unclassifiedArtifact,
  nfePayload,
  nfsePayload,
  nfseEventPayload,
  ctePayload,
  nfeItem,
  documentModel,
} from "./external.js";
import {
  nfePaymentMeansLabels,
  nfePaymentTypeLabels,
  nfseCompanyRoles,
  nfseKeyPattern,
  nfseNationalKeyPattern,
  type NfseCompanyRole,
} from "./labels.js";
export {
  documentModels,
  fiscalStatuses,
  nfePaymentMeansLabels,
  nfePaymentMeansLabelsSource,
  nfePaymentTypeLabels,
  nfePaymentTypeLabelsSource,
  nfseCompanyRoles,
  nfseNationalKeyPattern,
  type FiscalStatus,
  type NfseCompanyRole,
} from "./labels.js";
export type DocumentModel = z.infer<typeof documentModel>;
/**
 * The model a stored key belongs to: the NFS-e key is prefixed, an access key carries the model
 * in positions 21 and 22 (#540). Index lookups by key ask here, never assume 55.
 */
export function documentModelOfKey(key: string): DocumentModel {
  // The national NFS-e key (ADR 0018) has 50 positions; its positions 21 and 22 are not a model.
  if (key.startsWith("nfse:") || nfseNationalKeyPattern.test(key)) return "nfse";
  const model = key.slice(20, 22);
  // CT-e 57 and CT-e OS 67 carry the model in the same positions (#560).
  return model === "65" || model === "57" || model === "67" ? model : "55";
}
export type PublicFiscalSituation = z.infer<typeof fiscalSituation>;
export type PublicDocumentSummary = z.infer<typeof documentSummary>;
export type PublicDocumentVersion = z.infer<typeof documentVersion>;
export type PublicDocument = z.infer<typeof document>;
export type PublicDocumentFile = z.infer<typeof documentFile>;
export type PublicUnclassifiedArtifact = z.infer<typeof unclassifiedArtifact>;
export interface DocumentPage<T> {
  page: T[];
  nextCursor: string | null;
}
export interface DocumentResponse<T> {
  data: T;
  requestId: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("DOCUMENT_INVALID");
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum = 6000): string {
  if (typeof value !== "string" || value.length > maximum) throw new Error("DOCUMENT_INVALID");
  return value;
}
const nullable = (value: unknown) => (value === null ? null : text(value));
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (!choices.includes(value as T)) throw new Error("DOCUMENT_INVALID");
  return value as T;
}
function exact(value: unknown): string {
  const input = object(value);
  const parsed = decimal(text(input.declared, 64));
  if (parsed.coefficient !== input.coefficient || parsed.scale !== input.scale)
    throw new Error("DOCUMENT_INVALID");
  return parsed.declared;
}
const optionalExact = (value: unknown) => (value === null ? null : exact(value));
/**
 * NT 2026.008 fields read by nfe-parser/4. A stored version without them was processed earlier:
 * `null` asks for reprocessing. Inside the object, `null` is a field the XML omits.
 */
function nt2026008<K extends string>(value: unknown, keys: readonly K[]) {
  if (value === undefined) return null;
  const input = object(value);
  return Object.fromEntries(keys.map((key) => [key, optionalExact(input[key])])) as Record<
    K,
    string | null
  >;
}
/**
 * NT 2026.006 `gPgtoVinc`, read by nfe-parser/6. As with `nt2026008`, a stored version without
 * it gives `null`; inside, `gPgtoVinc: null` is a group the XML omits. `tpMeioPgtoLabel` is
 * derived here, never stored: a code outside the IT table keeps its value with a `null` label.
 */
function nt2026006(value: unknown) {
  if (value === undefined) return null;
  const links = object(value).gPgtoVinc;
  if (links === null) return { gPgtoVinc: null };
  if (!Array.isArray(links) || links.length > 99) throw new Error("DOCUMENT_INVALID");
  return {
    gPgtoVinc: links.map((entry: unknown) => {
      const input = object(entry);
      const tpMeioPgto = text(input.tpMeioPgto, 2);
      return {
        nPag: text(input.nPag, 3),
        idTransacao: text(input.idTransacao, 35),
        tpMeioPgto,
        tpMeioPgtoLabel: label(nfePaymentMeansLabels, tpMeioPgto),
        CNPJReceb: text(input.CNPJReceb, 14),
        CNPJBasePSP: text(input.CNPJBasePSP, 8),
      };
    }),
  };
}
/**
 * `infNFe/pag`, read by nfe-parser/9. A stored version without it was processed earlier: `null`
 * asks for reprocessing. `tPagLabel` is derived here, never stored.
 */
function payment(value: unknown) {
  if (value === undefined) return null;
  const input = object(value);
  if (!Array.isArray(input.detPag) || input.detPag.length > 100)
    throw new Error("DOCUMENT_INVALID");
  return {
    detPag: input.detPag.map((entry: unknown) => {
      const detail = object(entry);
      const tPag = text(detail.tPag, 2);
      const card = detail.card === null ? null : object(detail.card);
      return {
        indPag: detail.indPag === null ? null : choice(detail.indPag, ["0", "1"]),
        tPag,
        tPagLabel: label(nfePaymentTypeLabels, tPag),
        xPag: nullable(detail.xPag),
        vPag: exact(detail.vPag),
        dPag: nullable(detail.dPag),
        CNPJPag: nullable(detail.CNPJPag),
        UFPag: nullable(detail.UFPag),
        card:
          card === null
            ? null
            : {
                tpIntegra: choice(card.tpIntegra, ["1", "2"]),
                CNPJ: nullable(card.CNPJ),
                tBand: nullable(card.tBand),
                cAut: nullable(card.cAut),
                CNPJReceb: nullable(card.CNPJReceb),
                idTermPag: nullable(card.idTermPag),
              },
      };
    }),
    vTroco: optionalExact(input.vTroco),
  };
}
function party(value: unknown) {
  const input = object(value);
  return {
    kind: choice(input.kind, ["CPF", "CNPJ"]),
    document: text(input.document, 14),
    name: nullable(input.name),
    stateRegistration: nullable(input.stateRegistration),
  };
}
function taxes(value: unknown) {
  if (!Array.isArray(value) || value.length > 400) throw new Error("DOCUMENT_INVALID");
  return value.map((entry: unknown) => {
    const input = object(entry);
    const representation = choice(input.representation, ["decimal", "code", "text"]);
    return {
      path: text(input.path, 160),
      representation,
      value: representation === "decimal" ? exact(input.value) : text(input.value),
      basis: "declared" as const,
    };
  });
}
/** Codes and descriptions of the pinned PL_010i XSD (`TFinNFe`, `TTpNFCredito`, `TTpNFDebito`). */
export const nfePurposeLabels: Readonly<Record<string, string>> = {
  "1": "NF-e normal",
  "2": "NF-e complementar",
  "3": "NF-e de ajuste",
  "4": "Devolução/retorno",
  "5": "Nota de crédito",
  "6": "Nota de débito",
};
export const nfeCreditNoteTypeLabels: Readonly<Record<string, string>> = {
  "01": "Multa e juros",
  "02": "Apropriação de crédito presumido de IBS sobre o saldo devedor na ZFM (art. 450, § 1º, LC 214/25)",
  "03": "Retorno por recusa na entrega ou por não localização do destinatário na tentativa de entrega",
  "04": "Redução de valores ou quantidades",
  "05": "Transferência de crédito na sucessão",
  "06": "Retorno por recusa parcial na entrega",
};
export const nfeDebitNoteTypeLabels: Readonly<Record<string, string>> = {
  "01": "Transferência de créditos para cooperativas",
  "02": "Anulação de crédito por saídas imunes/isentas",
  "03": "Débitos de notas fiscais não processadas na apuração",
  "04": "Multa e juros",
  "05": "Transferência de crédito na sucessão",
  "06": "Pagamento antecipado",
  "07": "Perda em estoque (perecimento, perda, furto, roubo)",
  "08": "Desenquadramento do SN",
  "09": "Retorno por recusa parcial na entrega (emitida pelo destinatário)",
};
const label = (labels: Readonly<Record<string, string>>, code: string | null) =>
  code !== null && Object.hasOwn(labels, code) ? labels[code]! : null;
function officialCode(value: unknown, labels: Readonly<Record<string, string>>) {
  const code = value === null ? null : text(value, 2);
  return code === null ? null : { code, label: label(labels, code) };
}
/**
 * Stored invoices without `purpose` were processed before nfe-parser/3: `null` asks for
 * reprocessing, which reads the original XML again. Inconsistencies name the rules of NT 2025.002
 * v1.52, section 7, group B, page 32, that the declared combination breaks; they never change the
 * fiscal situation. The SEFAZ applies them at authorization; the pinned XSD accepts all four.
 *   B25.1-10: "Se informado tipo de nota de débito (tag: tpNFDebito) - Finalidade <> 6-Nota de débito"
 *   B25.1-20: "Se finalidade = 6-Nota de débito (tag:finNFe) - Não informado tipo de nota de débito"
 *   B25.2-10: "Se informado tipo de nota de crédito (tag: tpNFCredito) - Finalidade <> 5-Nota de crédito"
 *   B25.2-20: "Se finalidade = 5-Nota de crédito (tag:finNFe) - Não informado tipo de nota de crédito"
 */
function purpose(value: unknown) {
  if (value === undefined) return null;
  const input = object(value);
  const code = input.code === null ? null : text(input.code, 1);
  const creditNoteType = officialCode(input.creditType, nfeCreditNoteTypeLabels);
  const debitNoteType = officialCode(input.debitType, nfeDebitNoteTypeLabels);
  const inconsistencies: Array<"B25.1-10" | "B25.1-20" | "B25.2-10" | "B25.2-20"> = [];
  if (debitNoteType && code !== "6") inconsistencies.push("B25.1-10");
  if (code === "6" && !debitNoteType) inconsistencies.push("B25.1-20");
  if (creditNoteType && code !== "5") inconsistencies.push("B25.2-10");
  if (code === "5" && !creditNoteType) inconsistencies.push("B25.2-20");
  return {
    code,
    label: label(nfePurposeLabels, code),
    creditNoteType,
    debitNoteType,
    inconsistencies,
  };
}
/** `vNF` is `total`; `vNFTot` is read from the declared totals and never computed. */
function declaredTotals(total: string, totals: ReturnType<typeof taxes>) {
  const found = totals.filter((field) => field.path === "vNFTot");
  if (found.length > 1 || found.some((field) => field.representation !== "decimal"))
    throw new Error("DOCUMENT_INVALID");
  return { vNF: total, vNFTot: found[0]?.value ?? null };
}
/**
 * `cEAN`/`cEANTrib` read by nfe-parser/10, as with `nt2026008`: a stored version without them gives
 * `null`. Inside, each code is the declared text (`SEM GTIN`, leading zeros, `""`), or `null` when
 * the XML omits the element. 10 000 is the parser's limit for a declared field.
 */
function gtin(value: unknown) {
  if (value === undefined) return null;
  const input = object(value);
  const code = (field: unknown) => (field === null ? null : text(field, 10_000));
  return { commercial: code(input.commercial), tributary: code(input.tributary) };
}
export function projectNfeItem(value: unknown) {
  const input = object(value);
  return {
    item: text(input.item, 8),
    code: text(input.code),
    description: text(input.description),
    ncm: text(input.ncm, 8),
    cfop: text(input.cfop, 4),
    cest: nullable(input.cest),
    purchaseOrder: nullable(input.purchaseOrder),
    purchaseOrderItem: nullable(input.purchaseOrderItem),
    unit: text(input.unit),
    quantity: exact(input.quantity),
    unitPrice: exact(input.unitPrice),
    total: exact(input.total),
    tributaryUnit: text(input.tributaryUnit),
    tributaryQuantity: exact(input.tributaryQuantity),
    tributaryUnitPrice: exact(input.tributaryUnitPrice),
    gtin: gtin(input.gtin),
    nt2026008: nt2026008(input.nt2026008, ["vUnComLiq", "vProdLiq", "vICMSPrevisto"]),
    taxes: taxes(input.taxes),
  };
}
/** Explicit allowlist: never spread a stored result into a public response. */
export function projectNfePayload(value: unknown) {
  const input = object(value),
    key = text(input.key, 44);
  const kind = choice(input.kind, ["invoice", "summary", "event", "event-summary"]);
  // Only a full note may be an NFC-e 65 (#540); summaries and events come from the NF-e 55 flows.
  const model = key.slice(20, 22);
  if (!/^[0-9A-Z]{44}$/.test(key) || !(model === "55" || (model === "65" && kind === "invoice")))
    throw new Error("DOCUMENT_MODEL_INVALID");
  if (kind === "invoice") {
    const p = input.protocol === null ? null : object(input.protocol);
    const total = exact(input.total),
      totals = taxes(input.totals);
    return {
      kind,
      key,
      environment: choice(input.environment, ["1", "2"]),
      number: text(input.number),
      series: text(input.series),
      issuedAt: text(input.issuedAt),
      operation: text(input.operation),
      purpose: purpose(input.purpose),
      issuer: party(input.issuer),
      recipient: input.recipient === null ? null : party(input.recipient),
      total,
      declaredTotals: declaredTotals(total, totals),
      totals,
      nt2026008: nt2026008(input.nt2026008, ["vProdLiqTot"]),
      nt2026006: nt2026006(input.nt2026006),
      payment: payment(input.payment),
      protocol:
        p === null
          ? null
          : {
              key: text(p.key, 44),
              environment: choice(p.environment, ["1", "2"]),
              status: text(p.status),
              number: nullable(p.number),
              receivedAt: nullable(p.receivedAt),
            },
    };
  }
  if (kind === "summary")
    return {
      kind,
      key,
      issuer: party(input.issuer),
      issuedAt: text(input.issuedAt),
      total: exact(input.total),
      status: text(input.status),
      protocolNumber: text(input.protocolNumber),
      receivedAt: text(input.receivedAt),
    };
  const common = {
    key,
    author: party(input.author),
    type: text(input.type, 6),
    sequence: text(input.sequence, 8),
    occurredAt: text(input.occurredAt),
    description: text(input.description),
  };
  if (kind === "event-summary")
    return {
      kind,
      ...common,
      protocolNumber: text(input.protocolNumber),
      registeredAt: text(input.registeredAt),
    };
  const c = input.cancellation === null ? null : object(input.cancellation);
  const correction = input.correction === null ? null : object(input.correction);
  const manifestation = input.manifestation === null ? null : object(input.manifestation);
  const receipt = input.receipt === null ? null : object(input.receipt);
  return {
    kind,
    ...common,
    environment: choice(input.environment, ["1", "2"]),
    cancellation:
      c === null ? null : { protocolNumber: text(c.protocolNumber), reason: text(c.reason) },
    correction:
      correction === null
        ? null
        : { text: text(correction.text), conditions: text(correction.conditions) },
    manifestation: manifestation === null ? null : { reason: nullable(manifestation.reason) },
    receipt:
      receipt === null
        ? null
        : {
            key: text(receipt.key, 44),
            environment: choice(receipt.environment, ["1", "2"]),
            type: text(receipt.type),
            sequence: text(receipt.sequence),
            status: text(receipt.status),
            number: nullable(receipt.number),
            registeredAt: nullable(receipt.registeredAt),
          },
  };
}
const cteParty = (value: unknown) => (value === null ? null : party(value));
function ctePlace(value: unknown) {
  if (value === null) return null;
  const input = object(value);
  return {
    municipalityCode: text(input.municipalityCode, 7),
    municipality: text(input.municipality),
    state: text(input.state, 2),
  };
}
function keys(value: unknown) {
  if (!Array.isArray(value) || value.length > 10_000) throw new Error("DOCUMENT_INVALID");
  return value.map((entry) => text(entry, 44));
}
/**
 * CT-e 57 and CT-e OS 67 (#560), stored with `kind` "transport" or "transport-event". Explicit
 * allowlist, as `projectNfePayload`: the key must name the model of a CT-e.
 */
export function projectCtePayload(value: unknown) {
  const input = object(value),
    key = text(input.key, 44);
  const kind = choice(input.kind, ["transport", "transport-event"]);
  if (!/^[0-9]{6}[A-Z0-9]{12}[0-9]{2}(57|67)[0-9]{22}$/.test(key))
    throw new Error("DOCUMENT_MODEL_INVALID");
  const environment = choice(input.environment, ["1", "2"]);
  if (kind === "transport") {
    const values = object(input.values),
      taker = object(input.taker),
      ibs = input.ibsCbs === null ? null : object(input.ibsCbs),
      sn = ibs === null || ibs.simpleNational === null ? null : object(ibs.simpleNational),
      p = input.protocol === null ? null : object(input.protocol);
    if (!Array.isArray(values.components) || values.components.length > 990)
      throw new Error("DOCUMENT_INVALID");
    return {
      kind,
      key,
      environment,
      number: text(input.number, 9),
      series: text(input.series, 3),
      issuedAt: text(input.issuedAt),
      cfop: text(input.cfop, 4),
      operation: text(input.operation),
      purpose: text(input.purpose, 1),
      modal: text(input.modal, 2),
      serviceType: text(input.serviceType, 1),
      start: ctePlace(input.start),
      end: ctePlace(input.end),
      issuer: party(input.issuer),
      sender: cteParty(input.sender),
      shipper: cteParty(input.shipper),
      receiver: cteParty(input.receiver),
      recipient: cteParty(input.recipient),
      taker: {
        role: taker.role === null ? null : choice(taker.role, ["0", "1", "2", "3", "4"]),
        party: cteParty(taker.party),
      },
      values: {
        total: exact(values.total),
        net: optionalExact(values.net),
        receivable: exact(values.receivable),
        components: values.components.map((entry: unknown) => {
          const component = object(entry);
          return { name: text(component.name), value: exact(component.value) };
        }),
      },
      taxes: taxes(input.taxes),
      ibsCbs:
        ibs === null
          ? null
          : {
              cst: text(ibs.cst, 3),
              classification: text(ibs.classification, 6),
              base: optionalExact(ibs.base),
              ibsState: optionalExact(ibs.ibsState),
              ibsMunicipality: optionalExact(ibs.ibsMunicipality),
              ibs: optionalExact(ibs.ibs),
              cbs: optionalExact(ibs.cbs),
              simpleNational:
                sn === null ? null : { ibs: optionalExact(sn.ibs), cbs: optionalExact(sn.cbs) },
            },
      documentTotal: optionalExact(input.documentTotal),
      nfeKeys: keys(input.nfeKeys),
      complementedKeys: keys(input.complementedKeys),
      protocol:
        p === null
          ? null
          : {
              key: text(p.key, 44),
              environment: choice(p.environment, ["1", "2"]),
              status: text(p.status),
              number: nullable(p.number),
              receivedAt: text(p.receivedAt),
            },
    };
  }
  const c = input.cancellation === null ? null : object(input.cancellation);
  const correction = input.correction === null ? null : object(input.correction);
  const disagreement = input.disagreement === null ? null : object(input.disagreement);
  const withdrawal =
    input.disagreementCancellation === null ? null : object(input.disagreementCancellation);
  const receipt = input.receipt === null ? null : object(input.receipt);
  if (correction !== null && (!Array.isArray(correction.items) || correction.items.length > 990))
    throw new Error("DOCUMENT_INVALID");
  return {
    kind,
    key,
    environment,
    author: party(input.author),
    type: text(input.type, 6),
    sequence: text(input.sequence, 3),
    occurredAt: text(input.occurredAt),
    description: text(input.description),
    cancellation:
      c === null ? null : { protocolNumber: text(c.protocolNumber), reason: text(c.reason) },
    correction:
      correction === null
        ? null
        : {
            items: (correction.items as unknown[]).map((entry) => {
              const item = object(entry);
              return {
                group: text(item.group),
                field: text(item.field),
                value: text(item.value),
                item: nullable(item.item),
              };
            }),
            conditions: text(correction.conditions),
          },
    disagreement: disagreement === null ? null : { observation: text(disagreement.observation) },
    disagreementCancellation:
      withdrawal === null ? null : { protocolNumber: text(withdrawal.protocolNumber) },
    receipt:
      receipt === null
        ? null
        : {
            key: nullable(receipt.key),
            environment: choice(receipt.environment, ["1", "2"]),
            type: nullable(receipt.type),
            sequence: nullable(receipt.sequence),
            status: text(receipt.status),
            number: nullable(receipt.number),
            registeredAt: nullable(receipt.registeredAt),
          },
  };
}
/** An object with exactly `keys`, as the strict schemas of `external.ts` accept it. */
function strict(value: unknown, keys: readonly string[]) {
  const input = object(value);
  if (Object.keys(input).some((key) => !keys.includes(key))) throw new Error("DOCUMENT_INVALID");
  return input;
}
function matching(value: unknown, pattern: RegExp, maximum = Infinity) {
  const declared = text(value, maximum);
  if (!pattern.test(declared)) throw new Error("DOCUMENT_INVALID");
  return declared;
}
const decimalText = /^-?\d+(?:\.\d+)?$/;
/**
 * The company's role stored with a national NFS-e version (ADR 0018, §5), or `undefined` for
 * every other document: their envelope does not change shape.
 */
export function projectCompanyRole(value: unknown): NfseCompanyRole | undefined {
  return value === undefined ? undefined : choice(value, nfseCompanyRoles);
}
/**
 * A stored NFS-e: what `nfsePayload` of `external.ts` accepts, without zod, since the import
 * writes its card inside a mutation (#947). `documents.test.ts` compares the two.
 */
export function projectNfsePayload(value: unknown): PublicNfsePayload {
  const doc = strict(value, [
    "kind",
    "key",
    "number",
    "municipality",
    "municipalRegistration",
    "verificationCode",
    "issuedAt",
    "competence",
    "issuer",
    "recipient",
    "total",
    "serviceCode",
    "description",
    "values",
  ]);
  const long = (field: unknown) => text(field, Infinity);
  const longOrNull = (field: unknown) => (field === null ? null : long(field));
  const person = (field: unknown) => {
    const input = strict(field, ["kind", "document", "name", "stateRegistration"]);
    return {
      kind: choice(input.kind, ["CPF", "CNPJ"]),
      document: long(input.document),
      name: longOrNull(input.name),
      stateRegistration: longOrNull(input.stateRegistration),
    };
  };
  if (!Array.isArray(doc.values)) throw new Error("DOCUMENT_INVALID");
  const key = text(doc.key, 128);
  if (!nfseNationalKeyPattern.test(key) && !nfseKeyPattern.test(key))
    throw new Error("DOCUMENT_INVALID");
  return {
    kind: choice(doc.kind, ["service-invoice"]),
    key,
    number: long(doc.number),
    municipality: long(doc.municipality),
    municipalRegistration: longOrNull(doc.municipalRegistration),
    // Only the ABRASF layout has a verification code; the national one stores null.
    verificationCode: longOrNull(doc.verificationCode),
    issuedAt: long(doc.issuedAt),
    competence: long(doc.competence),
    issuer: person(doc.issuer),
    recipient: doc.recipient === null ? null : person(doc.recipient),
    total: matching(doc.total, decimalText),
    serviceCode: long(doc.serviceCode),
    description: long(doc.description),
    values: doc.values.map((entry: unknown) => {
      const input = strict(entry, ["name", "value"]);
      return { name: long(input.name), value: matching(input.value, decimalText) };
    }),
  };
}
/**
 * A stored event of a national NFS-e (ADR 0018, §5): what `nfseEventPayload` of `external.ts`
 * accepts, without zod, as `projectNfsePayload`.
 */
export function projectNfseEventPayload(value: unknown): PublicNfseEventPayload {
  const doc = strict(value, [
    "kind",
    "key",
    "environment",
    "author",
    "type",
    "sequence",
    "occurredAt",
    "registeredAt",
    "description",
    "reason",
    "replacementKey",
  ]);
  const long = (field: unknown) => text(field, Infinity);
  const longOrNull = (field: unknown) => (field === null ? null : long(field));
  const author = strict(doc.author, ["kind", "document", "name", "stateRegistration"]);
  const reason = doc.reason === null ? null : strict(doc.reason, ["code", "text"]);
  return {
    kind: choice(doc.kind, ["service-invoice-event"]),
    key: matching(doc.key, nfseNationalKeyPattern),
    environment: choice(doc.environment, ["1", "2"]),
    author: {
      kind: choice(author.kind, ["CPF", "CNPJ"]),
      document: long(author.document),
      name: longOrNull(author.name),
      stateRegistration: longOrNull(author.stateRegistration),
    },
    type: long(doc.type),
    sequence: long(doc.sequence),
    occurredAt: long(doc.occurredAt),
    registeredAt: long(doc.registeredAt),
    description: long(doc.description),
    reason:
      reason === null ? null : { code: longOrNull(reason.code), text: longOrNull(reason.text) },
    replacementKey:
      doc.replacementKey === null ? null : matching(doc.replacementKey, nfseNationalKeyPattern),
  };
}
export function projectDocumentPayload(value: unknown) {
  const kind = object(value).kind;
  if (kind === "service-invoice") return projectNfsePayload(value);
  if (kind === "service-invoice-event") return projectNfseEventPayload(value);
  if (kind === "transport" || kind === "transport-event") return projectCtePayload(value);
  return projectNfePayload(value);
}
export type PublicNfsePayload = z.infer<typeof nfsePayload>;
export type PublicNfseEventPayload = z.infer<typeof nfseEventPayload>;
export type PublicCtePayload = z.infer<typeof ctePayload>;
export type PublicNfePayload = z.infer<typeof nfePayload>;
export type PublicNfeItem = z.infer<typeof nfeItem>;
