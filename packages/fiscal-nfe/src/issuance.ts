/**
 * Emissão de NF-e 55, núcleo puro (ADR 0016, fatia 2): pedido → `NFe` 4.00 assinado, conferido
 * pelo XSD fixado, pelo parser da importação e pela verificação de assinatura. Sem rede, sem
 * Convex e sem certificado real. Subcaminho próprio (`@freecorps/fiscal-nfe/issuance`) para que
 * quem só importa não carregue a montagem. Recorte e códigos em docs/plataforma/NFE-ISSUANCE.md.
 */
import { createHash } from "node:crypto";
import { processNfe } from "./process.js";
import { DS_NS, dom, fail } from "./xml.js";
import { buildNfe, type NfeAssignment } from "./issuance/build.js";
import type { NfeIssueRequest } from "./issuance/request.js";
import { signNfe, type NfeSignerKeys } from "./issuance/sign.js";

export { NfeError } from "./errors.js";
export { ACCEPTED, checkNfeRequest } from "./issuance/request.js";
export type {
  NfeAddress,
  NfeContribution,
  NfeIbsCbs,
  NfeIbsCbsSimples,
  NfeIcms,
  NfeIssueRequest,
  NfeIssuer,
  NfeItem,
  NfePayment,
  NfeRecipient,
  NfeTotals,
} from "./issuance/request.js";
export { buildNfe, HOMOLOGATION_RECIPIENT_NAME, newNumericCode } from "./issuance/build.js";
export type { BuiltNfe, NfeAssignment } from "./issuance/build.js";
export { signNfe } from "./issuance/sign.js";
export {
  buildNfeProc,
  protocolMatches,
  protocolXml,
  readProtocol,
} from "./issuance/authorization.js";
export type {
  NfeAuthorizer,
  NfeConsultOutcome,
  NfeProtocol,
  NfeReceiptOutcome,
  NfeSubmitOutcome,
} from "./issuance/authorization.js";
export { nfeHomologationAuthority, nfeSoapRequest } from "./issuance/authorities.js";
export type { NfeAuthority, NfeService, NfeSoapRequest } from "./issuance/authorities.js";
export {
  authorizeRequest,
  consultRequest,
  eventRequest,
  readAuthorization,
  readConsult,
  readEventConsult,
  readEventSubmission,
  readReceipt,
  readStatus,
  readVoidingSubmission,
  receiptRequest,
  soapResult,
  statusRequest,
  voidingRequest,
} from "./issuance/sefaz.js";
export type { NfeAuthorizationReply } from "./issuance/sefaz.js";
export type { NfeSignerKeys } from "./issuance/sign.js";
export {
  CANCELLATION_EVENT_TYPE,
  CANCELLATION_SEQUENCE,
  buildEventProc,
  buildVoidingProc,
  cancellationEventId,
  checkJustification,
  eventReplyXml,
  prepareCancellation,
  prepareVoiding,
  readEventReply,
  readVoidingReply,
  voidingId,
  voidingReplyXml,
} from "./issuance/events.js";
export type {
  NfeCancellationInput,
  NfeEventAuthorizer,
  NfeEventConsultOutcome,
  NfeEventOutcome,
  NfeEventReply,
  NfeVoidingInput,
  NfeVoidingReply,
  PreparedNfeEvent,
} from "./issuance/events.js";

export interface PreparedNfe {
  /** O `NFe` assinado, os bytes que toda transmissão repete. */
  xml: string;
  accessKey: string;
  issuedAt: string;
  /** `DigestValue` da assinatura, que o `digVal` do protocolo repete. */
  digest: string;
  sha256: string;
}

/**
 * Confere, monta, assina e valida antes de qualquer envio. Lança `NfeError`: os códigos
 * `NFE_ISSUE_*` do pedido e da numeração, ou `NFE_ISSUE_SELF_CHECK_FAILED` com a etapa (`xsd`,
 * `identity`, `signature`, `normalization`) quando o próprio resultado não passa no que a
 * importação exige.
 */
export function prepareNfe(
  request: NfeIssueRequest,
  assignment: NfeAssignment,
  keys: NfeSignerKeys,
): PreparedNfe {
  const built = buildNfe(request, assignment);
  const xml = signNfe(built.xml, built.accessKey, keys);
  const bytes = new TextEncoder().encode(xml);
  // A origem não importa aqui: o resultado só decide se o XML sai, e não é guardado.
  const result = processNfe(bytes, { evaluatedAt: assignment.issuedAt });
  for (const stage of ["parsing", "xsd", "identity", "signature", "normalization"] as const)
    if (result.checks[stage].status !== "passed") fail("NFE_ISSUE_SELF_CHECK_FAILED", stage);
  // O documento lido de volta tem de ser o pedido: mesma chave, emitente e ambiente.
  const document = result.parsing?.document;
  if (
    document?.kind !== "invoice" ||
    document.key !== built.accessKey ||
    document.issuer.document !== request.issuer.cnpj ||
    document.environment !== (assignment.environment === "production" ? "1" : "2")
  )
    fail("NFE_ISSUE_SELF_CHECK_FAILED", "identity");
  const digests = dom(xml).getElementsByTagNameNS(DS_NS, "DigestValue");
  return {
    xml,
    accessKey: built.accessKey,
    issuedAt: built.issuedAt,
    digest: (digests[0]!.textContent ?? "").replace(/\s/g, ""),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
