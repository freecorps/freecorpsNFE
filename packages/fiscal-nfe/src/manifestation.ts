/**
 * Ciência da Operação (evento 210210) do `NFeRecepcaoEvento4` do Ambiente Nacional: montagem e
 * assinatura do `evento`, envelope SOAP, leitura do `retEnvEvento` e montagem do `procEventoNFe`.
 * Funções puras, sem transporte, relógio, Convex nem efeito fiscal: o instante do evento, o
 * `idLote`, a chave e o certificado vêm do chamador (ADR 0007, emenda de 10/12/2026; #589).
 *
 * Só a ciência: Confirmação, Desconhecimento e Operação não Realizada ficam fora de propósito, e
 * `nSeqEvento` é sempre 1, porque a reconciliação reenvia o mesmo evento e nunca outro.
 */
import { normalizeCnpj, validateAccessKey } from "@freecorps/fiscal-core";
import { SignedXml } from "xml-crypto";
import { validateManifestationSchema } from "./schema.js";
import { verifyEnvelopedSignature } from "./signature.js";
import {
  child,
  children,
  decodeXml,
  dom,
  fail,
  NFE_NS,
  NfeError,
  serialize,
  text,
  value,
} from "./xml.js";

export const AWARENESS_EVENT_TYPE = "210210";
export const AWARENESS_DESCRIPTION = "Ciencia da Operacao";
/** O Ambiente Nacional recebe a manifestação do destinatário (NT 2012.002, `cOrgao` 91). */
export const AWARENESS_ORGAN = "91";
export const AWARENESS_SEQUENCE = "1";
export const AWARENESS_RESPONSE_LIMIT = 256 * 1024;
export const AWARENESS_ENDPOINTS = {
  sandbox: "https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx",
  production: "https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx",
} as const;
export type AwarenessEnvironment = keyof typeof AWARENESS_ENDPOINTS;

const SERVICE = "http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4";
const SOAP12 = "http://www.w3.org/2003/05/soap-envelope";
const DS = "http://www.w3.org/2000/09/xmldsig#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;

export interface AwarenessEventInput {
  /** Chave de acesso da NF-e, 44 posições sem espaço; modelo 55. */
  accessKey: string;
  /** CNPJ da empresa destinatária, autora do evento, só com dígitos. */
  cnpj: string;
  environment: AwarenessEnvironment;
  /** Instante do pedido, do relógio do chamador; vira `dhEvento` no fuso de Brasília. */
  at: Date;
}
export interface AwarenessEvent {
  /** `ID210210<chave>01`: o mesmo em toda retransmissão da mesma ciência. */
  id: string;
  accessKey: string;
  cnpj: string;
  environment: AwarenessEnvironment;
  dhEvento: string;
  /** `evento` sem assinatura, sem declaração XML. */
  xml: string;
}
export interface AwarenessSignerKeys {
  privateKeyPem: string;
  /** Só o certificado folha do A1: com a cadeia junto, a assinatura não confere e falha. */
  certificatePem: string;
}

/** `AAAA-MM-DDThh:mm:ss-03:00`: Brasília não tem horário de verão desde 2019. */
export function brasiliaDateTime(at: Date): string {
  const time = at instanceof Date ? at.getTime() : Number.NaN;
  if (!Number.isFinite(time)) return fail("MANIFESTATION_TIME_INVALID");
  return new Date(time + BRASILIA_OFFSET_MS).toISOString().slice(0, 19) + "-03:00";
}

export function awarenessEventId(accessKey: string): string {
  return `ID${AWARENESS_EVENT_TYPE}${accessKey}0${AWARENESS_SEQUENCE}`;
}

function checkedKey(accessKey: unknown): string {
  const key = typeof accessKey === "string" ? validateAccessKey(accessKey) : null;
  if (!key?.ok) return fail("MANIFESTATION_ACCESS_KEY_INVALID");
  return accessKey as string;
}
function checkedEnvironment(environment: unknown): AwarenessEnvironment {
  if (typeof environment !== "string" || !Object.hasOwn(AWARENESS_ENDPOINTS, environment))
    return fail("MANIFESTATION_ENVIRONMENT_INVALID");
  return environment as AwarenessEnvironment;
}
/**
 * Tira a declaração do namespace da NF-e da tag de abertura de um elemento serializado sozinho,
 * para encaixá-lo num pai que já a declara. O C14N do `infEvento` assinado não muda: o namespace
 * herdado é o mesmo.
 */
function withoutRootNamespace(xml: string): string {
  const end = xml.indexOf(">");
  return xml.slice(0, end).replace(` xmlns="${NFE_NS}"`, "") + xml.slice(end);
}
const tpAmb = (environment: AwarenessEnvironment) => (environment === "production" ? "1" : "2");

/** Monta o `evento` 210210, ainda sem assinatura; nada aqui fala com a rede. */
export function buildAwarenessEvent(input: AwarenessEventInput): AwarenessEvent {
  const accessKey = checkedKey(input.accessKey);
  const cnpj = typeof input.cnpj === "string" ? normalizeCnpj(input.cnpj) : null;
  if (!cnpj || cnpj !== input.cnpj) return fail("MANIFESTATION_CNPJ_INVALID");
  const environment = checkedEnvironment(input.environment);
  const dhEvento = brasiliaDateTime(input.at);
  const id = awarenessEventId(accessKey);
  const xml =
    `<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="${id}">` +
    `<cOrgao>${AWARENESS_ORGAN}</cOrgao><tpAmb>${tpAmb(environment)}</tpAmb><CNPJ>${cnpj}</CNPJ>` +
    `<chNFe>${accessKey}</chNFe><dhEvento>${dhEvento}</dhEvento>` +
    `<tpEvento>${AWARENESS_EVENT_TYPE}</tpEvento><nSeqEvento>${AWARENESS_SEQUENCE}</nSeqEvento>` +
    `<verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>${AWARENESS_DESCRIPTION}</descEvento></detEvento>` +
    `</infEvento></evento>`;
  return { id, accessKey, cnpj, environment, dhEvento, xml };
}

/**
 * Assina o `infEvento` (XMLDSig enveloped, RSA-SHA1 e C14N, como o manual da NF-e pede) e põe a
 * `Signature` dentro do `evento`, depois do `infEvento`. A assinatura gerada passa pela mesma
 * verificação da importação antes de voltar; nenhuma mensagem de erro carrega material de chave.
 */
export function signAwarenessEvent(event: AwarenessEvent, keys: AwarenessSignerKeys): string {
  const xpath = "/*[local-name(.)='evento']/*[local-name(.)='infEvento']";
  let signed: string;
  try {
    const signer = new SignedXml({
      privateKey: keys.privateKeyPem,
      publicCert: keys.certificatePem,
      signatureAlgorithm: DS + "rsa-sha1",
      canonicalizationAlgorithm: C14N,
    });
    signer.addReference({
      xpath,
      transforms: [DS + "enveloped-signature", C14N],
      digestAlgorithm: DS + "sha1",
      uri: event.id,
    });
    signer.computeSignature(event.xml, { location: { reference: xpath, action: "after" } });
    signed = signer.getSignedXml();
  } catch {
    return fail("MANIFESTATION_SIGNATURE_FAILED");
  }
  const verified = verifyEnvelopedSignature(signed, {
    container: "evento",
    target: "infEvento",
    ns: NFE_NS,
    scope: "document",
  });
  if (verified.integrity.status !== "passed" || verified.referenceId !== event.id)
    return fail("MANIFESTATION_SIGNATURE_NOT_VERIFIED");
  return signed;
}

/**
 * Roda `read` e troca qualquer falha (XML malformado, campo ausente, XSD) por `code`, sem a
 * mensagem original, para que nenhuma mensagem leve XML; só os códigos de `keep` passam como
 * vieram.
 */
function guarded<T>(code: string, read: () => T, keep: readonly string[] = []): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof NfeError && keep.includes(error.code)) throw error;
    return fail(code);
  }
}

/**
 * O `evento` assinado, conferido contra o que esta ciência pode ser: uma 210210 de `nSeqEvento`
 * 1, com a assinatura conferindo. Um evento alterado depois de assinado falha aqui, antes de
 * chegar ao fisco.
 */
function readSignedEvent(signedEvent: string) {
  return guarded("MANIFESTATION_EVENT_INVALID", () => {
    const root = dom(signedEvent).documentElement;
    if (root.namespaceURI !== NFE_NS || root.localName !== "evento") throw new Error();
    const info = child(root, "infEvento")!;
    const accessKey = checkedKey(text(info, "chNFe"));
    if (
      text(info, "tpEvento") !== AWARENESS_EVENT_TYPE ||
      text(info, "nSeqEvento") !== AWARENESS_SEQUENCE ||
      text(info, "cOrgao") !== AWARENESS_ORGAN ||
      info.getAttribute("Id") !== awarenessEventId(accessKey)
    )
      throw new Error();
    const verified = verifyEnvelopedSignature(signedEvent, {
      container: "evento",
      target: "infEvento",
      ns: NFE_NS,
      scope: "document",
    });
    if (verified.integrity.status !== "passed") throw new Error();
    return { root, accessKey, tpAmb: text(info, "tpAmb") };
  });
}

/**
 * Pedido HTTP do envio: SOAP 1.2 com o `envEvento` de um só evento. O `idLote` é do chamador
 * (1 a 15 dígitos) e pode mudar entre retransmissões; o evento assinado não muda.
 */
export function awarenessRequest(input: {
  signedEvent: string;
  environment: AwarenessEnvironment;
  batchId: string;
}) {
  const environment = checkedEnvironment(input.environment);
  if (typeof input.batchId !== "string" || !/^[0-9]{1,15}$/.test(input.batchId))
    return fail("MANIFESTATION_BATCH_INVALID");
  const event = readSignedEvent(input.signedEvent);
  if (event.tpAmb !== tpAmb(environment)) return fail("MANIFESTATION_ENVIRONMENT_MISMATCH");
  const data =
    `<envEvento xmlns="${NFE_NS}" versao="1.00"><idLote>${input.batchId}</idLote>` +
    withoutRootNamespace(serialize(event.root)) +
    `</envEvento>`;
  validateManifestationSchema(data, "envEvento");
  return {
    url: AWARENESS_ENDPOINTS[environment],
    headers: {
      "Content-Type": `application/soap+xml; charset=utf-8; action="${SERVICE}/nfeRecepcaoEvento"`,
    },
    body: `<soap12:Envelope xmlns:soap12="${SOAP12}"><soap12:Body><nfeDadosMsg xmlns="${SERVICE}">${data}</nfeDadosMsg></soap12:Body></soap12:Envelope>`,
  };
}

/**
 * - `registered`: `135` ou `136`, ciência registrada, com protocolo.
 * - `already-registered`: `573`, duplicidade de evento: a ciência desta chave já existia.
 * - `rejected`: outro `cStat` no retorno do evento; o fisco leu e recusou esta ciência.
 * - `not-processed`: o lote não foi processado (`cStat` do lote diferente de `128`, como `108`
 *   e `109` serviço paralisado, `656` consumo indevido ou `215` falha de schema) e não há
 *   retorno do evento. Nada foi registrado por este envio, então reenviar o mesmo evento não
 *   duplica efeito; se e quando reenviar é decisão do chamador, pelo `batchStatus`.
 */
export type AwarenessOutcome = "registered" | "already-registered" | "rejected" | "not-processed";
export interface AwarenessResponse {
  outcome: AwarenessOutcome;
  batchStatus: string;
  /** `cStat` do evento; `null` quando o lote não chegou a processá-lo. */
  status: string | null;
  protocol: string | null;
  registeredAt: string | null;
  /** O `retEvento` como veio, para o `procEventoNFe`; `null` sem retorno do evento. */
  retEvento: string | null;
}

/**
 * Os fatos de um `infEvento` de retorno sobre esta ciência. Um retorno de outra chave, outro
 * tipo de evento ou outro `nSeqEvento` não prova nada sobre ela e falha. `135`, `136` e `573`
 * exigem a chave; `135` e `136` também o protocolo. Uma rejeição pode vir sem a chave: o que a
 * liga a este pedido é o `idLote`, conferido por quem chama, num lote de um evento só.
 */
function answerFacts(info: Element, accessKey: string) {
  const status = text(info, "cStat");
  const key = value(info, "chNFe", true);
  const type = value(info, "tpEvento", true);
  const sequence = value(info, "nSeqEvento", true);
  const protocol = value(info, "nProt", true);
  const registered = status === "135" || status === "136";
  if (
    (key !== null && key !== accessKey) ||
    (type !== null && type !== AWARENESS_EVENT_TYPE) ||
    (sequence !== null && Number(sequence) !== Number(AWARENESS_SEQUENCE)) ||
    ((registered || status === "573") && key === null) ||
    (registered && protocol === null)
  )
    throw new Error();
  return {
    status,
    registered,
    protocol,
    registeredAt: text(info, "dhRegEvento"),
    tpAmb: text(info, "tpAmb"),
  };
}

/**
 * Lê a resposta do `NFeRecepcaoEvento4`, com ou sem o envelope SOAP. Resposta malformada, fora
 * do XSD, sobre outra chave ou outro evento falha com `MANIFESTATION_RESPONSE_INVALID`, e de
 * outro ambiente com `MANIFESTATION_ENVIRONMENT_MISMATCH`, sem ecoar o XML. Para o chamador, as
 * duas falhas são resultado incerto, como um timeout.
 */
export function parseAwarenessResponse(
  bytes: Uint8Array,
  expected: { environment: AwarenessEnvironment; accessKey: string; batchId: string },
): AwarenessResponse {
  const environment = checkedEnvironment(expected.environment);
  const accessKey = checkedKey(expected.accessKey);
  if (typeof expected.batchId !== "string" || !/^[0-9]{1,15}$/.test(expected.batchId))
    return fail("MANIFESTATION_BATCH_INVALID");
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > AWARENESS_RESPONSE_LIMIT)
    return fail("MANIFESTATION_RESPONSE_INVALID");
  return guarded(
    "MANIFESTATION_RESPONSE_INVALID",
    () => {
      const nodes = dom(decodeXml(bytes)).getElementsByTagNameNS(NFE_NS, "retEnvEvento");
      if (nodes.length !== 1) throw new Error();
      const root = nodes[0]!;
      validateManifestationSchema(serialize(root), "retEnvEvento");
      if (text(root, "tpAmb") !== tpAmb(environment))
        return fail("MANIFESTATION_ENVIRONMENT_MISMATCH");
      // O retorno é deste lote: o `idLote` volta como foi enviado.
      if (text(root, "idLote").replace(/^0+(?=.)/, "") !== expected.batchId.replace(/^0+(?=.)/, ""))
        throw new Error();
      const batchStatus = text(root, "cStat");
      const answers = children(root, "retEvento");
      if (batchStatus !== "128") {
        if (answers.length) throw new Error();
        return {
          outcome: "not-processed",
          batchStatus,
          status: null,
          protocol: null,
          registeredAt: null,
          retEvento: null,
        };
      }
      if (answers.length !== 1) throw new Error();
      const answer = answers[0]!;
      const facts = answerFacts(child(answer, "infEvento")!, accessKey);
      if (facts.tpAmb !== tpAmb(environment)) return fail("MANIFESTATION_ENVIRONMENT_MISMATCH");
      return {
        outcome: facts.registered
          ? "registered"
          : facts.status === "573"
            ? "already-registered"
            : "rejected",
        batchStatus,
        status: facts.status,
        protocol: facts.protocol,
        registeredAt: facts.registeredAt,
        retEvento: serialize(answer),
      };
    },
    ["MANIFESTATION_ENVIRONMENT_MISMATCH"],
  );
}

/**
 * `procEventoNFe` com o evento assinado e o retorno que o registrou, validado no XSD, para guardar
 * como original. Só o retorno `135` ou `136` desta ciência (mesma chave, ambiente, tipo e
 * `nSeqEvento`, com protocolo) forma o processo: `573` não traz o protocolo da ciência anterior.
 */
export function awarenessEventProc(signedEvent: string, retEvento: string): string {
  const event = readSignedEvent(signedEvent);
  return guarded("MANIFESTATION_PROC_INVALID", () => {
    const answer = dom(retEvento).documentElement;
    if (answer.namespaceURI !== NFE_NS || answer.localName !== "retEvento") throw new Error();
    const facts = answerFacts(child(answer, "infEvento")!, event.accessKey);
    if (!facts.registered || facts.tpAmb !== event.tpAmb) throw new Error();
    const proc =
      `<procEventoNFe xmlns="${NFE_NS}" versao="1.00">` +
      withoutRootNamespace(serialize(event.root)) +
      withoutRootNamespace(serialize(answer)) +
      `</procEventoNFe>`;
    validateManifestationSchema(proc, "procEventoNFe");
    return proc;
  });
}
