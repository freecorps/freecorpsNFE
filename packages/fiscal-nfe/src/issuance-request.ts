/**
 * Conferência do pedido de emissão NF-e 55 sem parser, XSD nem assinatura: o subconjunto que roda
 * fora do Node, como a mutation do Convex que aceita o pedido e só então reserva o número
 * (ADR 0016, §1 e §4). Montagem, assinatura e validação ficam em `@freecorps/fiscal-nfe/issuance`.
 */
export { NfeError } from "./errors.js";
export { ACCEPTED, checkNfeRequest } from "./issuance/request.js";
export { checkJustification } from "./issuance/justification.js";
export type {
  NfeAddress,
  NfeContribution,
  NfeIbsCbs,
  NfeIcms,
  NfeIssueRequest,
  NfeIssuer,
  NfeItem,
  NfePayment,
  NfeRecipient,
  NfeTotals,
} from "./issuance/request.js";
// A logo do perfil NF-e é conferida na mutation que a guarda, com a mesma regra do gerador.
export { MAX_DANFE_LOGO_BYTES, MAX_DANFE_LOGO_SIDE, inspectDanfeLogo } from "./danfe/logo.js";
export type { DanfeLogoInfo } from "./danfe/logo.js";
// A tabela dos autorizadores não usa parser: o aceite recusa a UF sem autorizador antes do número.
export { nfeHomologationAuthority } from "./issuance/authorities.js";
export type { NfeAuthority } from "./issuance/authorities.js";
