import { codeLabel } from "../operations/operation-codes";

/**
 * Texto de cada `NFE_*` que a emissão, o cancelamento e a inutilização da NF-e gravam: o que
 * aconteceu e o que fazer. O mesmo código pode encerrar o pedido (nada saiu) ou só adiar o
 * desfecho (algo saiu antes), e a auditoria mostra o código sem o estado: cada texto vale nos dois
 * casos, e falta de resposta nunca vira registro nem rejeição. `nfe-codes.test.ts` confere que
 * nenhum código gravado fica sem texto.
 */
const rejectedBefore = "O pedido já estava rejeitado. Veja o motivo em Emissões NF-e.",
  changed =
    "O pedido ou o certificado mudou durante a tentativa. Aguarde: a plataforma continua do que ficou salvo.",
  unreadable =
    "A resposta do autorizador não pôde ser lida ou conferida com o pedido, e isso não prova registro nem rejeição. Aguarde a próxima tentativa; se a operação pausar, fale com a Freecorps.",
  notBuilt =
    "A plataforma não conseguiu montar ou assinar o XML, e nada foi enviado ao autorizador. Fale com a Freecorps antes de pedir de novo.";
const fix = (what: string) =>
  `${what}, e nada foi enviado ao autorizador. Corrija o pedido ou o cadastro da empresa e peça uma nova emissão.`;

export const nfeCodes: Record<string, string> = {
  NFE_AUTHORITY_REJECTED: "O autorizador recusou o pedido. Veja o motivo em Emissões NF-e.",
  NFE_REJECTED: rejectedBefore,
  NFE_CANCEL_REJECTED: rejectedBefore,
  NFE_VOIDING_REJECTED: rejectedBefore,

  NFE_AUTHORITY_UNAVAILABLE:
    "O autorizador não atendeu esta tentativa. Aguarde: a plataforma tenta de novo sozinha.",
  NFE_LEASE_SHORT:
    "Faltou tempo nesta tentativa para um envio completo, e o envio não saiu nela. Aguarde: a plataforma tenta de novo sozinha.",
  NFE_TRANSPORT_DISABLED:
    "A empresa saiu da homologação da SEFAZ, e nada foi enviado nesta tentativa. Fale com a Freecorps.",
  NFE_RESEND_BLOCKED:
    "A empresa saiu da homologação da SEFAZ, e o reenvio não saiu. O envio anterior pode ter sido registrado. Fale com a Freecorps.",
  NFE_ISSUANCE_CHANGED: changed,
  NFE_EVENT_CHANGED: changed,
  NFE_XML_UNAVAILABLE:
    "O XML assinado que a plataforma guardou não pôde ser lido ou conferido, e nada foi enviado nesta tentativa. Fale com a Freecorps.",
  NFE_XML_LIMIT:
    "O XML passou de 1 MB, o limite da plataforma. Se a emissão foi rejeitada, nada foi enviado: divida os itens em mais de uma NF-e. Nos outros casos, fale com a Freecorps.",

  NFE_SUBMIT_TIMEOUT:
    "O envio da NF-e ficou sem resposta conclusiva do autorizador, e isso não prova rejeição. Aguarde: a plataforma consulta a nota antes de reenviar.",
  NFE_EVENT_TIMEOUT:
    "O envio do cancelamento ficou sem resposta conclusiva do autorizador e pode ter sido registrado. Aguarde: a plataforma consulta a nota antes de reenviar.",
  NFE_VOIDING_TIMEOUT:
    "O envio da inutilização ficou sem resposta conclusiva do autorizador e pode ter sido registrado. Aguarde: a plataforma reenvia o mesmo pedido, que o autorizador registra uma vez só.",
  NFE_CONSULT_TIMEOUT:
    "A consulta ao autorizador ficou sem resposta, e o resultado ainda não é conhecido. Aguarde: a plataforma consulta de novo.",
  NFE_CONSULT_UNCERTAIN:
    "A resposta da consulta ao autorizador não basta para decidir este pedido. Aguarde a próxima consulta; se a operação pausar, confira a chave de acesso no portal do autorizador.",
  NFE_RECEIPT_PENDING:
    "O autorizador recebeu a NF-e e ainda não informou o resultado. Aguarde: a plataforma consulta o recibo de novo.",
  NFE_RECEIPT_TIMEOUT:
    "A consulta do recibo ficou sem resposta do autorizador, e o resultado da NF-e ainda não é conhecido. Aguarde: a plataforma consulta de novo.",
  NFE_RECEIPT_UNCERTAIN:
    "O autorizador respondeu ao recibo sem informar o resultado da NF-e. Aguarde: a plataforma consulta de novo.",
  NFE_DUPLICATE:
    "O autorizador respondeu que já tem esta NF-e. Aguarde: a plataforma consulta a nota para saber o resultado.",
  NFE_EVENT_DUPLICATE:
    "O autorizador respondeu que já tem um cancelamento desta NF-e. Aguarde: a plataforma consulta a nota para saber se é o deste pedido.",
  NFE_EVENT_INCONCLUSIVE:
    "O autorizador respondeu sem confirmar nem recusar o cancelamento. Aguarde: a plataforma consulta a nota antes de reenviar.",
  NFE_RESPONSE_INVALID: unreadable,
  NFE_PROTOCOL_INVALID: unreadable,
  NFE_PROTOCOL_INCOMPLETE: unreadable,
  NFE_EVENT_REPLY_INVALID: unreadable,
  NFE_VOIDING_REPLY_INVALID: unreadable,
  NFE_PROTOCOL_MISMATCH:
    "A resposta do autorizador não corresponde à NF-e deste pedido e não foi aceita. Aguarde a próxima consulta; se a operação pausar, confira a chave de acesso no portal do autorizador.",

  NFE_EVENT_MISMATCH:
    "Cancelamento retido: o autorizador tem um cancelamento desta NF-e com outro conteúdo. Abra a nota em Emissões NF-e para ver o que fazer.",
  NFE_VOIDING_CONFLICT:
    "Inutilização retida: o autorizador respondeu que parte da faixa já foi usada ou inutilizada. Veja o que fazer na lista de inutilizações, em Emissões NF-e.",
  NFE_VOIDING_REJECTED_AFTER_RESEND:
    "Inutilização retida: o reenvio foi rejeitado, mas o primeiro envio pode ter sido registrado. Veja o que fazer na lista de inutilizações, em Emissões NF-e.",

  NFE_JUSTIFICATION_INVALID:
    "A justificativa está fora do formato aceito, e nada foi enviado ao autorizador. Peça de novo com 15 a 255 caracteres, sem caracteres especiais.",
  NFE_ISSUE_FIELD_INVALID: fix("Um campo do pedido falta ou está em formato inválido"),
  NFE_ISSUE_TEXT_INVALID: fix("Um texto do pedido tem tamanho ou caractere que a NF-e não aceita"),
  NFE_ISSUE_VALUE_INVALID: fix("Um valor do pedido está em formato inválido ou zerado"),
  NFE_ISSUE_CNPJ_INVALID: fix("Um CNPJ do pedido é inválido"),
  NFE_ISSUE_STATE_INVALID: fix("A UF de um endereço é inválida"),
  NFE_ISSUE_CITY_STATE_MISMATCH: fix("O município de um endereço não é da UF informada"),
  NFE_ISSUE_GTIN_INVALID: fix("O GTIN de um item é inválido"),
  NFE_ISSUE_OPERATION_UNSUPPORTED: fix("A plataforma ainda não emite este tipo de operação"),
  NFE_ISSUE_REGIME_UNSUPPORTED: fix("A plataforma ainda não emite para este regime tributário"),
  NFE_ISSUE_GROUP_UNSUPPORTED: fix("A plataforma não aceita um grupo de tributos do pedido"),
  NFE_ISSUE_PAYMENT_UNSUPPORTED: fix("A plataforma não aceita uma forma de pagamento do pedido"),
  NFE_ISSUE_ITEM_TOTAL_MISMATCH: fix("O total de um item não bate com quantidade e preço"),
  NFE_ISSUE_TAX_AMOUNT_MISMATCH: fix("O valor de um tributo não bate com a base e a alíquota"),
  NFE_ISSUE_TOTAL_MISMATCH: fix("Um total da nota não bate com a soma dos itens"),
  NFE_ISSUE_PAYMENT_MISMATCH: fix("Os pagamentos não somam o total da nota"),
  NFE_ISSUE_ENVIRONMENT_INVALID: notBuilt,
  NFE_ISSUE_ISSUED_AT_INVALID: notBuilt,
  NFE_ISSUE_SERIES_INVALID: notBuilt,
  NFE_ISSUE_NUMBER_INVALID: notBuilt,
  NFE_ISSUE_NUMERIC_CODE_INVALID: notBuilt,
  NFE_ISSUE_SELF_CHECK_FAILED: notBuilt,
  NFE_ISSUE_SIGNATURE_FAILED: notBuilt,
  NFE_ISSUE_SIGNATURE_TARGET_INVALID: notBuilt,
  NFE_EVENT_INVALID: notBuilt,
  NFE_EVENT_SELF_CHECK_FAILED: notBuilt,
  NFE_EVENT_SIGNATURE_FAILED: notBuilt,
  NFE_VOIDING_INVALID: notBuilt,
};

/** O texto do código de uma NF-e; o que não é dela tem o rótulo comum das operações. */
export const nfeCodeLabel = (code: string) => nfeCodes[code] ?? codeLabel(code);

/**
 * The reasons that came with a refusal. An XML the platform could not build has the internal code
 * as its message: the text of the code already says it.
 */
export const refusalReasons = <T extends { message: string }>(rejections: T[]) =>
  rejections.filter(({ message }) => !nfeCodes[message]);

/**
 * The code a line of the audit explains. A step of the operation is named after its own code and
 * carries the one from before it, and the release of a hold carries the hold it ended: neither
 * text describes the line.
 */
export function auditedCode(action: string, code: string | undefined) {
  if (action.startsWith("operation.NFE_")) return action.slice("operation.".length);
  return code?.startsWith("NFE_") && /^operation\.|released$/.test(action) ? undefined : code;
}
