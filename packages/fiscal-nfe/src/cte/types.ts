import type { CheckResult, ExactDecimal, ProcessingVersions } from "@freecorps/fiscal-core";
import type { DeclaredTaxField, NormalizedTaxField, Party, Source, Validation } from "../types.js";

export const CTE_PARSER_VERSION = "cte-parser/1";
export const CTE_NORMALIZER_VERSION = "cte-normalizer/1";
/** CT-e (57) and CT-e OS (67) share the 4.00 layout package, the key and the events. */
export type CteModel = "57" | "67";
export interface CteMetadata {
  model: CteModel | null;
  source: Source;
  originalSha256: string;
  versions: ProcessingVersions;
  unsupportedFields: string[];
}
/** Start or end of the service, as declared (`cMunIni`/`xMunIni`/`UFIni` and the `Fim` trio). */
export interface CtePlace {
  municipalityCode: string;
  municipality: string;
  state: string;
}
/**
 * Who pays for the service. In the CT-e, `toma3/toma` points to one of the parties already in the
 * document (0 remetente, 1 expedidor, 2 recebedor, 3 destinatário) and `toma4` (code 4) brings
 * another one; `party` is the resolved participant, `null` when the pointed group is absent. In
 * the CT-e OS the `toma` group is the taker itself, with no code.
 */
export interface CteTaker {
  role: "0" | "1" | "2" | "3" | "4" | null;
  party: Party | null;
}
/** `vPrest`, as declared: `vTPrest`, `vTPrestLiq` (RTC), `vRec` and each `Comp`. */
export interface CteServiceValues<D = string> {
  total: D;
  net: D | null;
  receivable: D;
  components: Array<{ name: string; value: D }>;
}
/**
 * The IBS/CBS headline of `imp/IBSCBS` and `imp/vTotDFe`. Every other field of the group stays
 * in `taxes`, with its path; `null` means the XML omits the field.
 */
export interface CteIbsCbs<D = string> {
  cst: string;
  classification: string;
  base: D | null;
  ibsState: D | null;
  ibsMunicipality: D | null;
  ibs: D | null;
  cbs: D | null;
  /** `gTribSN` of NT 2026.005 (Simples Nacional): `vIBSSN` and `vCBSSN`; `null` without it. */
  simpleNational: { ibs: D | null; cbs: D | null } | null;
}
export interface CteProtocol {
  key: string;
  environment: "1" | "2";
  status: string;
  number: string | null;
  receivedAt: string;
  digest: string | null;
}
export interface CteTransport<D = string, T = DeclaredTaxField> {
  kind: "transport";
  model: CteModel;
  key: string;
  environment: "1" | "2";
  number: string;
  series: string;
  issuedAt: string;
  cfop: string;
  operation: string;
  /** `tpCTe`: 0 normal, 1 complementar, 3 substituto. */
  purpose: string;
  modal: string;
  serviceType: string;
  start: CtePlace | null;
  end: CtePlace | null;
  issuer: Party;
  sender: Party | null;
  shipper: Party | null;
  receiver: Party | null;
  recipient: Party | null;
  taker: CteTaker;
  values: CteServiceValues<D>;
  /** `imp`, every leaf with its path; the decimal ones follow the pinned XSD scale. */
  taxes: T[];
  ibsCbs: CteIbsCbs<D> | null;
  /** `imp/vTotDFe`, the document total of the RTC layout. */
  documentTotal: D | null;
  /** NF-e keys of `infCTeNorm/infDoc/infNFe`, in XML order. Empty in the CT-e OS. */
  nfeKeys: string[];
  /** `infCteComp/chCTe` of a complementary CT-e, in XML order. */
  complementedKeys: string[];
  protocol: CteProtocol | null;
}
export interface CteEventReceipt {
  key: string | null;
  environment: "1" | "2";
  type: string | null;
  sequence: string | null;
  status: string;
  number: string | null;
  registeredAt: string | null;
}
export interface CteEvent {
  kind: "event";
  model: CteModel;
  key: string;
  environment: "1" | "2";
  author: Party;
  type: string;
  sequence: string;
  occurredAt: string;
  description: string;
  cancellation: { protocolNumber: string; reason: string } | null;
  correction: {
    items: Array<{ group: string; field: string; value: string; item: string | null }>;
    conditions: string;
  } | null;
  /** 610110, the taker's statement that the service was not performed as agreed. */
  disagreement: { observation: string } | null;
  /** 610111, the taker withdrawing a 610110. */
  disagreementCancellation: { protocolNumber: string } | null;
  receipt: CteEventReceipt | null;
}
export type CteDocument = CteTransport | CteEvent;
export type NormalizedCteDocument = CteTransport<ExactDecimal, NormalizedTaxField> | CteEvent;
export interface ParsedCte {
  metadata: CteMetadata;
  document: CteDocument;
}
export interface NormalizedCte {
  metadata: CteMetadata;
  document: NormalizedCteDocument;
}
export interface ProcessedCte {
  metadata: CteMetadata | null;
  parsing: ParsedCte | null;
  normalized: NormalizedCte | null;
  checks: Validation;
  signature: {
    referenceId: string | null;
    referenceSha256: string | null;
    certificateSha256: string | null;
    evaluatedAt: string | null;
  };
}
export type { CheckResult };
