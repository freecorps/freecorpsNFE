/**
 * Cancelamento (evento 110111) e inutilização da NF-e emitida (ADR 0016, §6), sem rede: montagem e
 * assinatura do `evento` e do `inutNFe`, leitura do `retEvento` e do `retInutNFe` e montagem do
 * `procEventoNFe` e do `ProcInutNFe`. Quem fala com o autorizador é a plataforma, pelo mesmo ponto
 * de troca do provedor da autorização (`NfeAuthorizer`); aqui só o formato.
 */
import { validateAccessKey } from "@freecorps/fiscal-core";
import { SignedXml } from "xml-crypto";
import { processNfe } from "../process.js";
import { verifyEnvelopedSignature } from "../signature.js";
import { DS_NS, NFE_NS, NfeError, child, checkXml, dom, fail, text, value } from "../xml.js";
import { checkJustification } from "./justification.js";
import type { NfeSignerKeys } from "./sign.js";

export { checkJustification };

export const CANCELLATION_EVENT_TYPE = "110111";
/**
 * `nSeqEvento` do cancelamento é sempre 1 (MOC, regra P15-10, rejeição 594). Um evento rejeitado
 * não fica registrado, então o pedido seguinte sai com o mesmo Id; a ordem dos pedidos é da
 * plataforma, fora do XML.
 */
export const CANCELLATION_SEQUENCE = 1;

const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
const BRASILIA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/;
const escapeXml = (raw: string) => raw.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const PROLOG = /^\s*<\?xml[^?]*\?>\s*/;
const withoutProlog = (xml: string) => xml.replace(PROLOG, "");
/** Tira o `xmlns` da NF-e da raiz de um elemento que vai dentro de um pai que já o declara. */
function withoutRootNamespace(xml: string): string {
  const end = xml.indexOf(">");
  return xml.slice(0, end).replace(` xmlns="${NFE_NS}"`, "") + xml.slice(end);
}

function checkedKey(accessKey: string) {
  if (
    typeof accessKey !== "string" ||
    !validateAccessKey(accessKey).ok ||
    accessKey.slice(20, 22) !== "55"
  )
    fail("NFE_EVENT_INVALID", "accessKey");
  return accessKey;
}
function checkedEnvironment(environment: string): "1" | "2" {
  return environment === "1" || environment === "2"
    ? environment
    : fail("NFE_EVENT_INVALID", "environment");
}
function checkedInstant(at: string) {
  return typeof at === "string" && BRASILIA.test(at) ? at : fail("NFE_EVENT_INVALID", "at");
}

/**
 * Assina `infEvento` ou `infInut` (XMLDSig enveloped, RSA-SHA1, C14N, como o manual pede), com a
 * `Signature` depois dele, e confere a assinatura antes de devolver. Nenhuma mensagem leva chave.
 */
function signEnveloped(
  xml: string,
  container: string,
  target: string,
  id: string,
  keys: NfeSignerKeys,
) {
  const xpath = `/*[local-name(.)='${container}']/*[local-name(.)='${target}']`;
  let signed: string;
  try {
    const signer = new SignedXml({
      privateKey: keys.privateKeyPem,
      publicCert: keys.certificatePem,
      signatureAlgorithm: DS_NS + "rsa-sha1",
      canonicalizationAlgorithm: C14N,
    });
    signer.addReference({
      xpath,
      transforms: [DS_NS + "enveloped-signature", C14N],
      digestAlgorithm: DS_NS + "sha1",
      uri: id,
    });
    signer.computeSignature(xml, { location: { reference: xpath, action: "after" } });
    signed = signer.getSignedXml();
  } catch {
    return fail("NFE_EVENT_SIGNATURE_FAILED");
  }
  const verified = verifyEnvelopedSignature(signed, {
    container,
    target,
    ns: NFE_NS,
    scope: "document",
  });
  if (verified.integrity.status !== "passed" || verified.referenceId !== id)
    return fail("NFE_EVENT_SIGNATURE_FAILED");
  const digest = dom(signed).getElementsByTagNameNS(DS_NS, "DigestValue")[0]?.textContent ?? "";
  return { xml: signed, digest: digest.replace(/\s/g, "") };
}

// ---------------------------------------------------------------------------------------------
// Cancelamento

export interface NfeCancellationInput {
  accessKey: string;
  /** CNPJ do emitente, autor do evento. */
  cnpj: string;
  environment: "1" | "2";
  /** `dhEvento`, congelado no aceite em hora de Brasília (`-03:00`). */
  at: string;
  /** `nProt` da autorização. */
  protocolNumber: string;
  justification: string;
}
export interface PreparedNfeEvent {
  /** O `evento` assinado: os bytes que toda retransmissão repete. */
  xml: string;
  id: string;
  digest: string;
}

export const cancellationEventId = (accessKey: string) =>
  `ID${CANCELLATION_EVENT_TYPE}${accessKey}0${CANCELLATION_SEQUENCE}`;

/**
 * Monta e assina o evento 110111 e o passa pela mesma leitura da importação (XSD do evento e do
 * `detEvento` de cancelamento, assinatura), antes de qualquer envio. `cOrgao` é a UF da chave: o
 * cancelamento vai ao autorizador que autorizou.
 */
export function prepareCancellation(
  input: NfeCancellationInput,
  keys: NfeSignerKeys,
): PreparedNfeEvent {
  const accessKey = checkedKey(input.accessKey);
  const environment = checkedEnvironment(input.environment);
  const at = checkedInstant(input.at);
  if (typeof input.protocolNumber !== "string" || !/^\d{15}$/.test(input.protocolNumber))
    fail("NFE_EVENT_INVALID", "protocolNumber");
  if (input.cnpj !== accessKey.slice(6, 20)) fail("NFE_EVENT_INVALID", "cnpj");
  const justification = checkJustification(input.justification);
  const id = cancellationEventId(accessKey);
  const xml =
    `<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="${id}">` +
    `<cOrgao>${accessKey.slice(0, 2)}</cOrgao><tpAmb>${environment}</tpAmb><CNPJ>${input.cnpj}</CNPJ>` +
    `<chNFe>${accessKey}</chNFe><dhEvento>${at}</dhEvento><tpEvento>${CANCELLATION_EVENT_TYPE}</tpEvento>` +
    `<nSeqEvento>${CANCELLATION_SEQUENCE}</nSeqEvento><verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>${input.protocolNumber}</nProt>` +
    `<xJust>${escapeXml(justification)}</xJust></detEvento></infEvento></evento>`;
  const signed = signEnveloped(xml, "evento", "infEvento", id, keys);
  const result = processNfe(new TextEncoder().encode(signed.xml), { evaluatedAt: at });
  for (const stage of ["parsing", "xsd", "signature"] as const)
    if (result.checks[stage].status !== "passed") fail("NFE_EVENT_SELF_CHECK_FAILED", stage);
  return { xml: signed.xml, id, digest: signed.digest };
}

/**
 * Resposta do autorizador a um evento. `registered`: 135 (registrado e vinculado) ou 155
 * (cancelamento homologado fora de prazo), com protocolo. `duplicate`: 573, o evento desta
 * sequência já existe, resolvido pela consulta. `inconclusive`: 136 (registrado sem vínculo à
 * NF-e) ou o serviço que não processou (108, 109, 286, 656, 999): nada prova registro nem recusa.
 * `rejected`: qualquer outro `cStat`.
 */
export interface NfeEventReply {
  kind: "registered" | "duplicate" | "inconclusive" | "rejected";
  status: string;
  reason: string | null;
  protocol: string | null;
  registeredAt: string | null;
}

/** `cStat` do leiaute: três dígitos. Fora disso não é resposta, nem rejeição. */
const statusPattern = (simulated = false) => (simulated ? /^(?:SIM)?\d{3}$/ : /^\d{3}$/);

const INCONCLUSIVE_EVENT = new Set(["136", "108", "109", "286", "656", "999"]);

/**
 * Lê um `retEvento` e confere que é deste evento: mesma chave, ambiente, tipo e sequência. Um
 * retorno de outro evento nunca prova nada sobre este; lança `NfeError("NFE_EVENT_REPLY_INVALID")`.
 */
export function readEventReply(
  retEventoXml: string,
  expected: {
    accessKey: string;
    environment: "1" | "2";
    type: string;
    sequence: number;
    /** O autorizador simulado do sandbox rejeita com `SIM` e três dígitos; o fisco, nunca. */
    simulated?: boolean;
  },
): NfeEventReply {
  try {
    const root = dom(checkXml(withoutProlog(retEventoXml))).documentElement!;
    if (root.namespaceURI !== NFE_NS || root.localName !== "retEvento") throw new Error();
    const info = child(root, "infEvento")!;
    const status = text(info, "cStat");
    const key = value(info, "chNFe", true);
    const type = value(info, "tpEvento", true);
    const sequence = value(info, "nSeqEvento", true);
    const protocol = value(info, "nProt", true);
    const registered = status === "135" || status === "155";
    // A malformed field is no answer from the authority: never a definitive rejection.
    if (
      !statusPattern(expected.simulated).test(status) ||
      (sequence !== null && !/^[1-9]\d?$/.test(sequence)) ||
      text(info, "tpAmb") !== expected.environment ||
      (key !== null && key !== expected.accessKey) ||
      (type !== null && type !== expected.type) ||
      (sequence !== null && Number(sequence) !== expected.sequence) ||
      ((registered || status === "573") && (key === null || type === null || sequence === null)) ||
      (registered && (protocol === null || !/^\d{15}$/.test(protocol)))
    )
      throw new Error();
    return {
      kind: registered
        ? "registered"
        : status === "573"
          ? "duplicate"
          : INCONCLUSIVE_EVENT.has(status)
            ? "inconclusive"
            : "rejected",
      status,
      reason: value(info, "xMotivo", true),
      protocol,
      registeredAt: value(info, "dhRegEvento", true),
    };
  } catch {
    return fail("NFE_EVENT_REPLY_INVALID");
  }
}

/**
 * `procEventoNFe` do evento assinado guardado com o retorno que o registrou, conferido pela mesma
 * leitura da importação: é ele que entra no acervo e marca o documento como cancelado.
 */
export function buildEventProc(signedEventXml: string, retEventoXml: string): string {
  const event = withoutProlog(signedEventXml);
  const reply = withoutProlog(retEventoXml);
  if (!event.startsWith("<evento") || !reply.startsWith("<retEvento"))
    fail("NFE_EVENT_REPLY_INVALID", "procEventoNFe");
  const proc =
    `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="${NFE_NS}" versao="1.00">` +
    withoutRootNamespace(event) +
    withoutRootNamespace(reply) +
    `</procEventoNFe>`;
  const result = processNfe(new TextEncoder().encode(proc));
  for (const stage of ["parsing", "xsd", "signature"] as const)
    if (result.checks[stage].status !== "passed") fail("NFE_EVENT_SELF_CHECK_FAILED", stage);
  return proc;
}

/** Serializa um `retEvento`. Só o autorizador simulado do sandbox monta um: o real vem do fisco. */
export function eventReplyXml(fields: {
  environment: "1" | "2";
  appVersion: string;
  accessKey: string;
  type: string;
  sequence: number;
  status: string;
  reason: string;
  registeredAt: string;
  protocol: string | null;
}): string {
  return (
    `<retEvento xmlns="${NFE_NS}" versao="1.00"><infEvento>` +
    `<tpAmb>${fields.environment}</tpAmb><verAplic>${escapeXml(fields.appVersion)}</verAplic>` +
    `<cOrgao>${fields.accessKey.slice(0, 2)}</cOrgao><cStat>${fields.status}</cStat>` +
    `<xMotivo>${escapeXml(fields.reason)}</xMotivo><chNFe>${fields.accessKey}</chNFe>` +
    `<tpEvento>${fields.type}</tpEvento><xEvento>Cancelamento</xEvento>` +
    `<nSeqEvento>${fields.sequence}</nSeqEvento><dhRegEvento>${fields.registeredAt}</dhRegEvento>` +
    (fields.protocol ? `<nProt>${fields.protocol}</nProt>` : "") +
    `</infEvento></retEvento>`
  );
}

// ---------------------------------------------------------------------------------------------
// Inutilização

export interface NfeVoidingInput {
  environment: "1" | "2";
  /** cUF do emitente (código IBGE de 2 dígitos). */
  state: string;
  /** `ano`, dois dígitos. */
  year: string;
  cnpj: string;
  series: string;
  first: number;
  last: number;
  justification: string;
}

export function voidingId(
  input: Pick<NfeVoidingInput, "state" | "year" | "cnpj" | "series" | "first" | "last">,
) {
  return (
    `ID${input.state}${input.year}${input.cnpj}55${input.series.padStart(3, "0")}` +
    `${String(input.first).padStart(9, "0")}${String(input.last).padStart(9, "0")}`
  );
}

/**
 * Monta e assina o `inutNFe` 4.00 de uma faixa da série. O Id é o mesmo em toda retransmissão: o
 * autorizador registra a faixa uma vez só. O catálogo da importação não tem o XSD da inutilização;
 * a conferência aqui é a do leiaute (formato de cada campo) e a da assinatura.
 */
export function prepareVoiding(input: NfeVoidingInput, keys: NfeSignerKeys): PreparedNfeEvent {
  const environment = checkedEnvironment(input.environment);
  if (!/^\d{2}$/.test(input.state)) fail("NFE_VOIDING_INVALID", "state");
  if (!/^\d{2}$/.test(input.year)) fail("NFE_VOIDING_INVALID", "year");
  if (!/^[0-9A-Z]{12}\d{2}$/.test(input.cnpj)) fail("NFE_VOIDING_INVALID", "cnpj");
  if (!/^(?:0|[1-9]\d{0,2})$/.test(input.series) || Number(input.series) > 889)
    fail("NFE_VOIDING_INVALID", "series");
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 1 && n <= 999_999_999;
  if (!valid(input.first) || !valid(input.last) || input.last < input.first)
    fail("NFE_VOIDING_INVALID", "range");
  const justification = checkJustification(input.justification);
  const id = voidingId(input);
  const xml =
    `<inutNFe xmlns="${NFE_NS}" versao="4.00"><infInut Id="${id}">` +
    `<tpAmb>${environment}</tpAmb><xServ>INUTILIZAR</xServ><cUF>${input.state}</cUF>` +
    `<ano>${input.year}</ano><CNPJ>${input.cnpj}</CNPJ><mod>55</mod><serie>${input.series}</serie>` +
    `<nNFIni>${input.first}</nNFIni><nNFFin>${input.last}</nNFFin>` +
    `<xJust>${escapeXml(justification)}</xJust></infInut></inutNFe>`;
  const signed = signEnveloped(xml, "inutNFe", "infInut", id, keys);
  return { xml: signed.xml, id, digest: signed.digest };
}

/**
 * Resposta do autorizador à inutilização. `voided`: 102, homologada, ou 563, a mesma faixa já
 * inutilizada antes, com o protocolo anterior (`duplicate`); os dois só com protocolo e com
 * CNPJ, modelo, série e números do pedido. `conflict`: 241 (número da faixa já usado) ou 256
 * (parte da faixa já inutilizada): a plataforma não sabe mais o que vale para cada número e não
 * libera a faixa. `rejected`: qualquer outro `cStat`; nada foi inutilizado.
 */
export interface NfeVoidingReply {
  kind: "voided" | "conflict" | "rejected";
  duplicate: boolean;
  status: string;
  reason: string | null;
  protocol: string | null;
  receivedAt: string | null;
}

/**
 * Lê um `retInutNFe` e confere que é desta faixa: ambiente, e, na homologação, UF, ano, CNPJ,
 * série e números do pedido. Lança `NfeError("NFE_VOIDING_REPLY_INVALID")` se não for.
 */
export function readVoidingReply(
  retInutXml: string,
  expected: Omit<NfeVoidingInput, "justification"> & { simulated?: boolean },
): NfeVoidingReply {
  try {
    const root = dom(checkXml(withoutProlog(retInutXml))).documentElement!;
    if (root.namespaceURI !== NFE_NS || root.localName !== "retInutNFe") throw new Error();
    const info = child(root, "infInut")!;
    const status = text(info, "cStat");
    // Malformed `cStat`: no answer, so never a rejection that frees the range.
    if (
      !statusPattern(expected.simulated).test(status) ||
      text(info, "tpAmb") !== expected.environment
    )
      throw new Error();
    const protocol = value(info, "nProt", true);
    if (status === "102" || status === "563") {
      // A duplicidade é da faixa (CNPJ, modelo, série e números), não do ano do pedido. Os números
      // se comparam no formato do leiaute (TSerie, TNF): `1e2` ou `0100` não são 100.
      const same =
        text(info, "cUF") === expected.state &&
        (status === "563" || text(info, "ano") === expected.year) &&
        text(info, "CNPJ") === expected.cnpj &&
        text(info, "mod") === "55" &&
        text(info, "serie") === String(Number(expected.series)) &&
        text(info, "nNFIni") === String(expected.first) &&
        text(info, "nNFFin") === String(expected.last);
      if (!same || protocol === null || !/^\d{15}$/.test(protocol)) throw new Error();
    }
    return {
      kind:
        status === "102" || status === "563"
          ? "voided"
          : status === "241" || status === "256"
            ? "conflict"
            : "rejected",
      duplicate: status === "563",
      status,
      reason: value(info, "xMotivo", true),
      protocol,
      receivedAt: value(info, "dhRecbto", true),
    };
  } catch {
    return fail("NFE_VOIDING_REPLY_INVALID");
  }
}

/** `ProcInutNFe`: o pedido assinado guardado seguido do retorno que homologou a faixa. */
export function buildVoidingProc(signedVoidingXml: string, retInutXml: string): string {
  const request = withoutProlog(signedVoidingXml);
  const reply = withoutProlog(retInutXml);
  if (!request.startsWith("<inutNFe") || !reply.startsWith("<retInutNFe"))
    fail("NFE_VOIDING_REPLY_INVALID", "ProcInutNFe");
  const proc =
    `<?xml version="1.0" encoding="UTF-8"?><ProcInutNFe xmlns="${NFE_NS}" versao="4.00">` +
    withoutRootNamespace(request) +
    withoutRootNamespace(reply) +
    `</ProcInutNFe>`;
  try {
    checkXml(proc);
  } catch (error) {
    if (error instanceof NfeError) fail("NFE_VOIDING_REPLY_INVALID", "ProcInutNFe");
    throw error;
  }
  return proc;
}

/** Serializa um `retInutNFe`. Só o autorizador simulado do sandbox monta um. */
export function voidingReplyXml(fields: {
  environment: "1" | "2";
  appVersion: string;
  status: string;
  reason: string;
  state: string;
  year: string;
  cnpj: string;
  series: string;
  first: number;
  last: number;
  receivedAt: string;
  protocol: string | null;
}): string {
  const decided = fields.protocol
    ? `<ano>${fields.year}</ano><CNPJ>${fields.cnpj}</CNPJ><mod>55</mod><serie>${fields.series}</serie>` +
      `<nNFIni>${fields.first}</nNFIni><nNFFin>${fields.last}</nNFFin>` +
      `<dhRecbto>${fields.receivedAt}</dhRecbto><nProt>${fields.protocol}</nProt>`
    : "";
  return (
    `<retInutNFe xmlns="${NFE_NS}" versao="4.00"><infInut>` +
    `<tpAmb>${fields.environment}</tpAmb><verAplic>${escapeXml(fields.appVersion)}</verAplic>` +
    `<cStat>${fields.status}</cStat><xMotivo>${escapeXml(fields.reason)}</xMotivo>` +
    `<cUF>${fields.state}</cUF>${decided}</infInut></retInutNFe>`
  );
}

// ---------------------------------------------------------------------------------------------
// Ponto de troca do provedor

/**
 * Resposta do autorizador a um envio de evento ou de inutilização. `reply`: o `retEvento` ou o
 * `retInutNFe`, lido por `readEventReply` ou `readVoidingReply`. `rejected`: o lote de eventos
 * inteiro foi recusado, sem `retEvento` (nada registrado). `transient`: o fisco não processou
 * (serviço paralisado, lote não processado). `uncertain`: não se sabe se chegou.
 */
export type NfeEventOutcome =
  | { kind: "reply"; replyXml: string }
  | { kind: "rejected"; code: string; message: string }
  | { kind: "transient"; code: string }
  | { kind: "uncertain"; code: string };

/**
 * Consulta de um evento pela chave (na SEFAZ, os `procEventoNFe` do `NFeConsultaProtocolo4`).
 * Só `absent`, a resposta conclusiva de que o evento não consta, libera o reenvio.
 */
export type NfeEventConsultOutcome =
  | { kind: "found"; replyXml: string; eventDigest: string }
  | { kind: "absent" }
  | { kind: "uncertain"; code: string };

/**
 * O provedor dos eventos da NF-e emitida, escolhido pelo mesmo transporte da autorização: o
 * simulado do sandbox ou o web service da SEFAZ de homologação (`sefaz.ts`). `found` traz o
 * `retEvento` registrado e o `DigestValue` do evento que ele registrou, para a plataforma
 * conferir que é o evento guardado. A SEFAZ não tem consulta de inutilização: a reconciliação
 * reenvia a mesma faixa assinada, que não cria outro efeito, e a duplicidade (563) devolve o
 * protocolo anterior.
 */
export interface NfeEventAuthorizer {
  sendEvent(signedEventXml: string, accessKey: string): Promise<NfeEventOutcome>;
  consultEvent(accessKey: string, type: string): Promise<NfeEventConsultOutcome>;
  voidRange(signedVoidingXml: string, id: string): Promise<NfeEventOutcome>;
}
