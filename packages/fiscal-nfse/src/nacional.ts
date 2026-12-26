/**
 * Adaptador do contrato ADN (Sefin Nacional e API NFS-e de Campinas), portado de
 * `convex/engine/sefin.ts` com o transporte injetado. Cada chamada devolve um
 * desfecho classificado, alinhado a `platform/convex/lib/operationValues.ts`:
 *
 * - `success`: o fisco devolveu a NFS-e (ou registrou o evento);
 * - `transient`: indisponibilidade (5xx, 429) ou acesso negado pelo gateway
 *   (401/403), sem rejeição de conteúdo; repetir depois, consultando antes;
 * - `definitive`: rejeição estruturada do fisco (ex. E0714) ou erro local
 *   detectado antes do envio (`sent: false`);
 * - `uncertain`: o pedido pode ter produzido efeito e não sabemos qual —
 *   exceção do transporte, resposta ilegível ou "DPS já existe". Reconcilie
 *   com `consultByDps(dpsId)` antes de qualquer reenvio. Com resposta, o
 *   desfecho incerto traz `diagnostic` (status, tipo de mídia e nomes das
 *   chaves de topo do JSON, nunca valores) para descobrir o formato do fisco.
 *
 * Rejeições de negócio chegam como 4xx com JSON { erros: [...] } ou { erro: {...} }; o adaptador
 * nunca lança por status HTTP.
 */
import { DOMParser } from "@xmldom/xmldom";
import { NfseError } from "./errors.js";
import { buildDps } from "./build.js";
import { NFSE_NS, type DpsInput } from "./dps.js";
import { EVENTO_CANCELAMENTO, buildCancelEvent, type CancelEventInput } from "./events.js";
import { DPS_ID, NFSE_KEY } from "./key.js";
import { signDps, signEvent, type SignerKeys } from "./signer.js";
import {
  dpsUrl,
  eventsUrl,
  nfseUrl,
  resolveEndpoint,
  submitUrl,
  type NfseEndpoint,
  type NfseTarget,
} from "./targets.js";
import { gunzipB64, gzipB64, type NfseHttpResponse, type NfseTransport } from "./transport.js";

export interface Rejection {
  code: string | null;
  message: string;
  complement: string | null;
}

export interface NfseQueryContext {
  transport: NfseTransport;
  target: NfseTarget;
}

export interface NfseContext extends NfseQueryContext {
  signer: SignerKeys;
}

export interface IssueInput {
  dps: DpsInput;
}

export interface CancelInput {
  event: CancelEventInput;
}

/** DPS montada (e assinada) pelo chamador, persistida antes do envio. */
export interface SignedDps {
  dpsId: string;
  signedDpsXml: string;
}

/** Pedido de cancelamento montado (e assinado) pelo chamador. */
export interface SignedCancelEvent {
  eventId: string;
  chNFSe: string;
  signedEventXml: string;
}

/**
 * Forma de uma resposta que o adaptador não soube ler, para o chamador
 * persistir junto da tentativa. Só metadados: status, tipo de mídia sem
 * parâmetros, a natureza do corpo, os NOMES das chaves de topo do JSON (até
 * 20) e os códigos de erro do fisco (`codes`, até 10, como E0010, só quando
 * há). Nunca valores livres, que podem trazer XML fiscal, chave ou dados do
 * tomador.
 */
export interface ResponseDiagnostic {
  httpStatus: number;
  contentType: string | null;
  body: "empty" | "json-object" | "json-other" | "html" | "xml" | "text";
  keys: string[];
  codes?: string[];
  /** A NFS-e veio, mas em base64, gzip ou UTF-8 inválido, ou acima do teto. */
  xmlError?: "XML_DECOMPRESS_INVALID";
}

/** Campos comuns: o que o chamador persiste para reconciliar. */
interface Sent {
  dpsId: string;
  signedDpsXml: string;
  httpStatus: number | null;
}

export type IssueOutcome =
  | (Sent & { kind: "success"; chaveAcesso: string; nfseXml: string })
  | (Sent & { kind: "transient"; code: TransientCode; rejections: Rejection[] })
  | (Sent & { kind: "definitive"; code: "ADN_REJECTED"; sent: true; rejections: Rejection[] })
  | {
      kind: "definitive";
      code: string;
      sent: false;
      message: string;
      dpsId: string | null;
      signedDpsXml: null;
      httpStatus: null;
      rejections: [];
    }
  | (Sent & {
      kind: "uncertain";
      code: UncertainCode;
      rejections: Rejection[];
      /** Null quando não houve resposta (`TRANSPORT_UNCERTAIN`). */
      diagnostic: ResponseDiagnostic | null;
    });

export type ConsultOutcome =
  | { kind: "found"; dpsId: string; chaveAcesso: string; httpStatus: number }
  | { kind: "not-found"; dpsId: string; httpStatus: 404 }
  | {
      kind: "transient";
      dpsId: string;
      code: TransientCode | "TRANSPORT_FAILED";
      httpStatus: number | null;
    }
  | {
      kind: "uncertain";
      dpsId: string;
      code: ConsultUncertainCode;
      httpStatus: number;
      diagnostic: ResponseDiagnostic;
    };

export type NfseConsultOutcome =
  | { kind: "found"; chaveAcesso: string; nfseXml: string; httpStatus: number }
  | { kind: "not-found"; chaveAcesso: string; httpStatus: 404 }
  | {
      kind: "transient";
      chaveAcesso: string;
      code: TransientCode | "TRANSPORT_FAILED";
      httpStatus: number | null;
    }
  | {
      kind: "uncertain";
      chaveAcesso: string;
      code: ConsultUncertainCode;
      httpStatus: number;
      diagnostic: ResponseDiagnostic;
    };

/** Um evento registrado na NFS-e, lido do XML `evento` que o fisco devolveu. */
export interface NfseEventSummary {
  /** Código do tipo (`101101`, cancelamento por solicitação do emitente). */
  type: string;
  /** `nSeqEvento`: 1 para os eventos que só ocorrem uma vez, como o cancelamento. */
  sequence: number;
  /** `dhProc`, data e hora do registro pelo ambiente gerador, como o fisco escreveu. */
  processedAt: string;
  /**
   * O XML `evento` descompactado, como o fisco o devolveu: o original que a plataforma preserva
   * quando o envio respondeu "evento já registrado" sem o evento (#1001).
   */
  xml: string;
}

export type NfseEventsOutcome =
  | { kind: "found"; chaveAcesso: string; events: NfseEventSummary[]; httpStatus: number }
  /** O fisco respondeu que a NFS-e não tem evento: 404 com o JSON do fisco ou lista vazia. */
  | { kind: "none"; chaveAcesso: string; httpStatus: number }
  | {
      kind: "transient";
      chaveAcesso: string;
      code: TransientCode | "TRANSPORT_FAILED";
      httpStatus: number | null;
    }
  | {
      kind: "uncertain";
      chaveAcesso: string;
      code: ConsultUncertainCode;
      httpStatus: number;
      diagnostic: ResponseDiagnostic;
    };

interface EventSent {
  eventId: string;
  signedEventXml: string;
  httpStatus: number | null;
}

export type CancelOutcome =
  | (EventSent & { kind: "success"; eventXml: string | null; alreadyRegistered: boolean })
  | (EventSent & { kind: "transient"; code: TransientCode; rejections: Rejection[] })
  | (EventSent & { kind: "definitive"; code: "ADN_REJECTED"; sent: true; rejections: Rejection[] })
  | {
      kind: "definitive";
      code: string;
      sent: false;
      message: string;
      eventId: string | null;
      signedEventXml: null;
      httpStatus: null;
      rejections: [];
    }
  | (EventSent & { kind: "uncertain"; code: UncertainCode; rejections: Rejection[] });

export type ConsultUncertainCode =
  | "RESPONSE_UNREADABLE"
  | "HTTP_UNEXPECTED"
  | "CONSULT_INCONCLUSIVE";
export type TransientCode = "ADN_UNAVAILABLE" | "ADN_RATE_LIMITED" | "ADN_ACCESS_DENIED";
export type UncertainCode =
  | "TRANSPORT_UNCERTAIN"
  | "RESPONSE_UNREADABLE"
  | "HTTP_UNEXPECTED"
  | "DPS_ALREADY_EXISTS";

export interface NfseProvider {
  readonly id: "nacional";
  issue(input: IssueInput, ctx: NfseContext): Promise<IssueOutcome>;
  /** Envia uma DPS já montada; não remonta nem reassina. */
  submitDps(input: SignedDps, ctx: NfseQueryContext): Promise<IssueOutcome>;
  consultByDps(dpsId: string, ctx: NfseQueryContext): Promise<ConsultOutcome>;
  consultByAccessKey(chaveAcesso: string, ctx: NfseQueryContext): Promise<NfseConsultOutcome>;
  /** Eventos registrados na NFS-e (`GET .../{chave}/eventos`); só leitura. */
  consultEvents(chaveAcesso: string, ctx: NfseQueryContext): Promise<NfseEventsOutcome>;
  cancel(input: CancelInput, ctx: NfseContext): Promise<CancelOutcome>;
  /** Envia um pedido de cancelamento já montado; não remonta nem reassina. */
  submitCancelEvent(input: SignedCancelEvent, ctx: NfseQueryContext): Promise<CancelOutcome>;
}

const JSON_HEADERS = { "Content-Type": "application/json", Accept: "application/json" };

function parseJson(body: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== ""
    ? value
    : typeof value === "number"
      ? String(value)
      : null;

/**
 * Chave de acesso. Aceita também o Id da NFS-e do leiaute nacional (`NFS` +
 * chave, o `infNFSe/@Id`), que a biblioteca `4success/nfse-campinas` admite na
 * resposta da IMA; devolve só a chave.
 */
function accessKeyOf(value: unknown): string | null {
  const key = (str(value) ?? "").replace(/^NFS/, "");
  return NFSE_KEY.test(key) ? key : null;
}

const DIAGNOSTIC_KEYS = 20;
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const DIAGNOSTIC_CODES = 10;
/** Só o formato de código do fisco (E0010, L0006, 1235): nada de texto livre. */
const FISCAL_CODE = /^[A-Z]{0,2}\d{1,5}$/;

const LIST_FIELDS = ["erros", "errors", "Erros"];
/**
 * Campos do envelope que trazem erros, cada um objeto ou lista. A rejeição, o diagnóstico e a
 * prova de ausência (sem `errors`) leem daqui: um nome aceito só num deles deixava a rejeição sem
 * leitura (#1401).
 */
const ERROR_FIELDS = [...LIST_FIELDS, "erro", "Erro"];

/**
 * Itens legíveis de `fields`: objetos com código ou mensagem. A Sefin varia a caixa dos campos
 * entre endpoints (codigo/Codigo, mensagem/Descricao...). Texto solto, vazio e objeto sem nenhum
 * dos dois ficam de fora: não dizem quem respondeu nem por quê.
 */
function envelopeItems(body: Record<string, unknown>, fields = ERROR_FIELDS): Rejection[] {
  const items: Rejection[] = [];
  for (const field of fields) {
    const value = body[field];
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      const code = str(e.codigo ?? e.Codigo ?? e.code ?? e.Code);
      const message =
        str(e.mensagem ?? e.Mensagem ?? e.Descricao ?? e.descricao ?? e.message ?? e.Message) ?? "";
      const complement = str(e.complemento ?? e.Complemento ?? e.complement);
      if (!message && !code) continue;
      if (
        !items.some((r) => r.code === code && r.message === message && r.complement === complement)
      )
        items.push({ code, message, complement });
    }
  }
  return items;
}

/** Campo com algum conteúdo, legível ou não: nem nulo, nem texto, lista ou objeto vazio. */
const filled = (value: unknown) =>
  value && typeof value === "object" ? Object.keys(value).length > 0 : !!value;

/** Códigos de erro do envelope, sem mensagens. */
function errorCodes(body: Record<string, unknown>): string[] {
  const codes = envelopeItems(body).flatMap(({ code }) =>
    code && FISCAL_CODE.test(code) ? [code] : [],
  );
  return [...new Set(codes)].slice(0, DIAGNOSTIC_CODES);
}
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;

/** Metadados de uma resposta ilegível; veja `ResponseDiagnostic`. */
export function diagnose(response: NfseHttpResponse): ResponseDiagnostic {
  const media = (response.contentType ?? "").split(";")[0]!.trim().toLowerCase();
  const text = response.body.trim();
  let body: ResponseDiagnostic["body"] = "text";
  let keys: string[] = [];
  let codes: string[] = [];
  if (!text) body = "empty";
  else if (/^[{["]/.test(text)) {
    const parsed = parseJson(text);
    if (parsed) {
      body = "json-object";
      // Nomes fora do padrão de identificador (números, chaves, textos) ficam de fora.
      keys = Object.keys(parsed)
        .filter((key) => KEY_NAME.test(key))
        .slice(0, DIAGNOSTIC_KEYS);
      codes = errorCodes(parsed);
    } else if (isJson(text)) body = "json-other";
  } else if (/^<(!doctype\s+html|html[\s>])/i.test(text)) body = "html";
  else if (text.startsWith("<")) body = "xml";
  return {
    httpStatus: response.status,
    contentType: MEDIA_TYPE.test(media) ? media : null,
    body,
    keys,
    ...(codes.length ? { codes } : {}),
  };
}

const XML_ERROR = { xmlError: "XML_DECOMPRESS_INVALID" } as const;

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Um 404 só prova que a DPS (ou a NFS-e) não existe quando o corpo é o JSON do
 * fisco: o envelope do padrão nacional (`tipoAmbiente`, `versaoAplicativo`,
 * `dataHoraProcessamento`, que a IMA devolve até no 404) ou erro/alerta
 * legível. `errors` é também o nome que gateways usam e fica de fora. 404
 * vazio, HTML ou outro JSON (como o erro de rota do servidor de aplicação,
 * `timestamp`/`status`/`error`/`path`) pode vir de uma rota que não existe ou
 * de um proxy, e não autoriza reenvio: em 09/10/2026 a IMA respondeu 404 a uma
 * rota errada e a DPS foi reenviada (#197).
 */
const ABSENCE_ENVELOPE = ["tipoAmbiente", "versaoAplicativo", "dataHoraProcessamento"];
const ABSENCE_FIELDS = [...ERROR_FIELDS.filter((f) => f !== "errors"), "alertas", "Alertas"];
export function fiscalAbsence(response: NfseHttpResponse): boolean {
  if (response.status !== 404) return false;
  const body = parseJson(response.body);
  if (!body) return false;
  if (ABSENCE_ENVELOPE.some((key) => body[key] !== undefined && body[key] !== null)) return true;
  return envelopeItems(body, ABSENCE_FIELDS).length > 0;
}

/**
 * Rejeições do envelope. Sem a lista `erros`, a mensagem de topo entra junto: ela pode ser o único
 * texto, ou o único lugar em que o fisco diz que a DPS já existe. Com a lista, a mensagem é
 * genérica e não pode dar texto a uma rejeição só com código; nem ela, nem o texto de `erro`.
 * Vazio quando nada é legível.
 */
export function extractRejections(body: Record<string, unknown> | null): Rejection[] {
  if (!body) return [];
  const items = envelopeItems(body);
  if (Array.isArray(body.erros ?? body.errors ?? body.Erros)) {
    const listed = envelopeItems(body, LIST_FIELDS);
    return listed.length && codeOnly(listed) ? listed : items;
  }
  const message = str(body.mensagem ?? body.message);
  return message && !items.some((item) => item.message === message)
    ? [...items, { code: null, message, complement: null }]
    : items;
}

type Classified =
  | { kind: "ok"; status: number; body: Record<string, unknown> | null }
  | { kind: "transient"; code: TransientCode; status: number; rejections: Rejection[] }
  | { kind: "rejected"; status: number; rejections: Rejection[] }
  | {
      kind: "uncertain";
      code: "RESPONSE_UNREADABLE" | "HTTP_UNEXPECTED";
      status: number;
      rejections: Rejection[];
    };

/** Classificação comum a todos os endpoints, por status e corpo. */
function classify(response: NfseHttpResponse): Classified {
  const { status } = response;
  const body = parseJson(response.body);
  const rejections = extractRejections(body);
  if (status >= 200 && status < 300) return { kind: "ok", status, body };
  if (status === 429) return { kind: "transient", code: "ADN_RATE_LIMITED", status, rejections };
  if (status >= 500 && status < 600)
    return { kind: "transient", code: "ADN_UNAVAILABLE", status, rejections };
  // 401/403 vêm do gateway/credencial (ex.: produção da NovaNFSe fechada,
  // 401 para todos em ago/2026), nunca do conteúdo da DPS.
  if (status === 401 || status === 403)
    return { kind: "transient", code: "ADN_ACCESS_DENIED", status, rejections };
  if (status >= 400 && status < 500 && status !== 408) {
    // Sem corpo estruturado não há prova de que o pedido foi recusado.
    if (rejections.length) return { kind: "rejected", status, rejections };
    return { kind: "uncertain", code: "RESPONSE_UNREADABLE", status, rejections };
  }
  return { kind: "uncertain", code: "HTTP_UNEXPECTED", status, rejections };
}

const localFailure = (error: unknown) => {
  if (!(error instanceof NfseError)) throw error;
  return { code: error.code, message: error.message };
};

async function send(
  transport: NfseTransport,
  request: Parameters<NfseTransport>[0],
): Promise<NfseHttpResponse | null> {
  try {
    const response = await transport(request);
    if (!response || !Number.isInteger(response.status) || typeof response.body !== "string")
      return null;
    return response;
  } catch {
    // Timeout, conexão encerrada, TLS: o pedido pode ter chegado.
    return null;
  }
}

function checkEnvironment(endpoint: NfseEndpoint, tpAmb: number) {
  if (tpAmb !== endpoint.tpAmb)
    throw new NfseError(
      "ENVIRONMENT_MISMATCH",
      `tpAmb ${tpAmb} não corresponde ao ambiente ${endpoint.environment} do alvo.`,
    );
}

/** E0014 é o código da Sefin para a DPS que já gerou NFS-e: vale sem o texto. */
const DUPLICATE_DPS = /j[áa] existe|duplicad|^E0014\b/i;
const DUPLICATE_EVENT = /j[áa].{0,20}registrad|duplicad/i;

// O sinal de duplicidade pode vir no código, na mensagem ou no complemento.
const mentions = (rejections: Rejection[], pattern: RegExp) =>
  rejections.some((r) => pattern.test(`${r.code ?? ""} ${r.message} ${r.complement ?? ""}`));
// Rejeição só com código: sem texto, não dá para descartar duplicidade.
const codeOnly = (rejections: Rejection[]) =>
  rejections.every((r) => r.message.trim() === "" && !r.complement);

async function issue(input: IssueInput, ctx: NfseContext): Promise<IssueOutcome> {
  let dpsId: string | null = null,
    signed: string;
  try {
    const endpoint = resolveEndpoint(ctx.target);
    checkEnvironment(endpoint, input.dps.tpAmb);
    const built = buildDps(input.dps);
    dpsId = built.id;
    signed = signDps(built, ctx.signer, endpoint.signature);
  } catch (error) {
    return issueLocalFailure(error, dpsId);
  }
  return submitDps({ dpsId: dpsId!, signedDpsXml: signed }, ctx);
}

function issueLocalFailure(error: unknown, dpsId: string | null): IssueOutcome {
  const { code, message } = localFailure(error);
  return {
    kind: "definitive",
    code,
    sent: false,
    message,
    dpsId,
    signedDpsXml: null,
    httpStatus: null,
    rejections: [],
  };
}

interface SignedTarget {
  root: "DPS" | "pedRegEvento";
  element: "infDPS" | "infPedReg";
  code: "DPS_ID_MISMATCH" | "EVENT_ID_MISMATCH";
  message: string;
}

const DPS_TARGET: SignedTarget = {
  root: "DPS",
  element: "infDPS",
  code: "DPS_ID_MISMATCH",
  message: "O XML da DPS não corresponde ao Id informado.",
};
const EVENT_TARGET: SignedTarget = {
  root: "pedRegEvento",
  element: "infPedReg",
  code: "EVENT_ID_MISMATCH",
  message: "O XML do evento não corresponde à NFS-e informada.",
};

/**
 * Lê o XML já montado e devolve o `tpAmb` do elemento que vai ao fisco
 * (`DPS/infDPS` ou `pedRegEvento/infPedReg`) depois de conferir que o `Id`
 * dele é o esperado. A conferência é sobre o documento parseado, não sobre o
 * texto: comentário, CDATA ou elemento fora do alvo não a satisfazem. Recusa
 * XML malformado, DTD, encoding diferente de UTF-8 e documento com mais de um
 * alvo. Sem um `tpAmb` único e
 * válido no alvo, devolve 0, que nenhum ambiente aceita.
 */
function signedTargetTpAmb(xml: string, target: SignedTarget, expectedId: string): number {
  const refuse = (): never => {
    throw new NfseError(target.code, target.message);
  };
  // Outro parser leria o mesmo texto de outro jeito com encoding diferente de
  // UTF-8 ou com DTD (valores padrão de atributo): ficam de fora. O BOM pode
  // preceder a declaração.
  const encoding = /^﻿?\s*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']*)["']/.exec(xml)?.[1];
  if (encoding !== undefined && encoding.toUpperCase() !== "UTF-8") return refuse();
  let doc: ReturnType<DOMParser["parseFromString"]>;
  try {
    // O xmldom tolera como aviso o que um parser estrito recusa.
    doc = new DOMParser({
      errorHandler: { warning: refuse, error: refuse, fatalError: refuse },
    }).parseFromString(xml, "text/xml");
  } catch {
    return refuse();
  }
  const root = doc.documentElement;
  if (doc.doctype || !root || root.namespaceURI !== NFSE_NS || root.localName !== target.root)
    return refuse();
  const elements = doc.getElementsByTagNameNS("*", target.element);
  const element = elements[0];
  if (
    elements.length !== 1 ||
    !element ||
    element.parentNode !== root ||
    element.namespaceURI !== NFSE_NS ||
    element.getAttribute("Id") !== expectedId
  )
    return refuse();
  const tpAmb = Array.from(element.childNodes)
    .filter((node): node is Element => node.nodeType === 1)
    .filter((child) => child.namespaceURI === NFSE_NS && child.localName === "tpAmb");
  const value = tpAmb.length === 1 ? tpAmb[0]!.textContent : null;
  return value === "1" || value === "2" ? Number(value) : 0;
}

/**
 * Envia uma DPS já montada (e assinada), sem remontar nem reassinar. É o
 * caminho da plataforma: o XML é persistido antes do primeiro envio e o mesmo
 * texto é reenviado depois de uma reconciliação que confirme ausência.
 */
async function submitDps(input: SignedDps, ctx: NfseQueryContext): Promise<IssueOutcome> {
  let endpoint: NfseEndpoint;
  try {
    endpoint = resolveEndpoint(ctx.target);
    if (!DPS_ID.test(input.dpsId))
      throw new NfseError("DPS_ID_INVALID", "Id da DPS fora do formato de 45 caracteres.");
    checkEnvironment(endpoint, signedTargetTpAmb(input.signedDpsXml, DPS_TARGET, input.dpsId));
  } catch (error) {
    return issueLocalFailure(error, input.dpsId);
  }
  const signed = input.signedDpsXml;
  const base = { dpsId: input.dpsId, signedDpsXml: signed };
  const response = await send(ctx.transport, {
    method: "POST",
    url: submitUrl(endpoint),
    headers: { ...JSON_HEADERS },
    body: JSON.stringify({ dpsXmlGZipB64: gzipB64(signed) }),
  });
  if (!response)
    return {
      ...base,
      kind: "uncertain",
      code: "TRANSPORT_UNCERTAIN",
      httpStatus: null,
      rejections: [],
      diagnostic: null,
    };
  const result = classify(response);
  if (result.kind === "ok") {
    const chave = accessKeyOf(result.body?.chaveAcesso);
    const gz = str(result.body?.nfseXmlGZipB64);
    let nfseXml: string | null = null,
      unpacked = true;
    try {
      nfseXml = gz ? gunzipB64(gz) : null;
    } catch {
      unpacked = false;
    }
    if (chave && nfseXml)
      return { ...base, kind: "success", httpStatus: result.status, chaveAcesso: chave, nfseXml };
    // 2xx fora do formato da Sefin: o pedido pode ter virado NFS-e.
    return {
      ...base,
      kind: "uncertain",
      code: "RESPONSE_UNREADABLE",
      httpStatus: result.status,
      rejections: [],
      diagnostic: { ...diagnose(response), ...(unpacked ? {} : XML_ERROR) },
    };
  }
  if (result.kind === "transient")
    return {
      ...base,
      kind: "transient",
      code: result.code,
      httpStatus: result.status,
      rejections: result.rejections,
    };
  if (result.kind === "uncertain")
    return {
      ...base,
      kind: "uncertain",
      code: result.code,
      httpStatus: result.status,
      rejections: result.rejections,
      diagnostic: diagnose(response),
    };
  // "Já existe NFS-e para a DPS": a autorização anterior pode ter se perdido.
  if (mentions(result.rejections, DUPLICATE_DPS))
    return {
      ...base,
      kind: "uncertain",
      code: "DPS_ALREADY_EXISTS",
      httpStatus: result.status,
      rejections: result.rejections,
      diagnostic: diagnose(response),
    };
  if (codeOnly(result.rejections))
    return {
      ...base,
      kind: "uncertain",
      code: "RESPONSE_UNREADABLE",
      httpStatus: result.status,
      rejections: result.rejections,
      diagnostic: diagnose(response),
    };
  return {
    ...base,
    kind: "definitive",
    code: "ADN_REJECTED",
    sent: true,
    httpStatus: result.status,
    rejections: result.rejections,
  };
}

/**
 * Consulta-antes-de-reemitir: o Id da DPS é determinístico (emitente, série e
 * número), então dá para perguntar se ela já virou NFS-e. Só um 404 com o
 * JSON do fisco (`fiscalAbsence`) confirma inexistência; qualquer outra
 * resposta sem chave, inclusive 404 vazio ou HTML, é inconclusiva.
 */
async function consultByDps(dpsId: string, ctx: NfseQueryContext): Promise<ConsultOutcome> {
  const endpoint = resolveEndpoint(ctx.target);
  if (!DPS_ID.test(dpsId))
    throw new NfseError("DPS_ID_INVALID", "Id da DPS fora do formato de 45 caracteres.");
  const response = await send(ctx.transport, {
    method: "GET",
    url: dpsUrl(endpoint, dpsId),
    headers: { Accept: "application/json" },
  });
  // GET não tem efeito: falha de transporte só adia a resposta.
  if (!response) return { kind: "transient", dpsId, code: "TRANSPORT_FAILED", httpStatus: null };
  if (fiscalAbsence(response)) return { kind: "not-found", dpsId, httpStatus: 404 };
  if (response.status === 404)
    return {
      kind: "uncertain",
      dpsId,
      code: "CONSULT_INCONCLUSIVE",
      httpStatus: 404,
      diagnostic: diagnose(response),
    };
  const result = classify(response);
  if (result.kind === "transient")
    return { kind: "transient", dpsId, code: result.code, httpStatus: result.status };
  const chave = result.kind === "ok" ? accessKeyOf(result.body?.chaveAcesso) : null;
  if (chave) return { kind: "found", dpsId, chaveAcesso: chave, httpStatus: result.status };
  return {
    kind: "uncertain",
    dpsId,
    code: result.kind === "uncertain" ? result.code : "CONSULT_INCONCLUSIVE",
    httpStatus: result.status,
    diagnostic: diagnose(response),
  };
}

/** Baixa a NFS-e autorizada pela chave (para persistir o XML após reconciliar). */
async function consultByAccessKey(
  chaveAcesso: string,
  ctx: NfseQueryContext,
): Promise<NfseConsultOutcome> {
  const endpoint = resolveEndpoint(ctx.target);
  if (!NFSE_KEY.test(chaveAcesso))
    throw new NfseError("ACCESS_KEY_INVALID", "Chave de acesso da NFS-e deve ter 50 posições.");
  const response = await send(ctx.transport, {
    method: "GET",
    url: nfseUrl(endpoint, chaveAcesso),
    headers: { Accept: "application/json" },
  });
  if (!response)
    return { kind: "transient", chaveAcesso, code: "TRANSPORT_FAILED", httpStatus: null };
  // Mesmo critério da consulta por DPS: 404 sem o JSON do fisco é inconclusivo.
  if (fiscalAbsence(response)) return { kind: "not-found", chaveAcesso, httpStatus: 404 };
  if (response.status === 404)
    return {
      kind: "uncertain",
      chaveAcesso,
      code: "CONSULT_INCONCLUSIVE",
      httpStatus: 404,
      diagnostic: diagnose(response),
    };
  const result = classify(response);
  if (result.kind === "transient")
    return { kind: "transient", chaveAcesso, code: result.code, httpStatus: result.status };
  let unpacked = true;
  if (result.kind === "ok") {
    const gz = str(result.body?.nfseXmlGZipB64);
    try {
      if (gz)
        return { kind: "found", chaveAcesso, nfseXml: gunzipB64(gz), httpStatus: result.status };
    } catch {
      unpacked = false;
    }
  }
  return {
    kind: "uncertain",
    chaveAcesso,
    code: result.kind === "uncertain" ? result.code : "CONSULT_INCONCLUSIVE",
    httpStatus: result.status,
    diagnostic: { ...diagnose(response), ...(unpacked ? {} : XML_ERROR) },
  };
}

const EVENT_LIMIT = 50;
const EVENT_FIELD = /^eventoXmlGZipB64$/i;

/**
 * Os XMLs de evento de uma resposta da consulta de eventos. O manual dos
 * contribuintes (v1.2, out/2025) dá o caminho, mas não o corpo da lista:
 * procura o campo `eventoXmlGZipB64`, o mesmo da resposta do registro, no
 * objeto ou em listas dentro dele, até 3 níveis. `empty` só quando a resposta
 * é uma lista vazia ou traz `eventos` como lista vazia, sem nenhum evento.
 */
function eventPayloads(body: string): { payloads: string[]; empty: boolean } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const payloads: string[] = [];
  let empty = Array.isArray(parsed) && parsed.length === 0;
  const walk = (value: unknown, depth: number) => {
    if (depth > 3 || payloads.length > EVENT_LIMIT) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      // Um campo que não é texto fica vazio e torna a resposta ilegível.
      if (EVENT_FIELD.test(key)) payloads.push(typeof item === "string" ? item : "");
      else if (/^eventos$/i.test(key) && Array.isArray(item) && item.length === 0) empty = true;
      else walk(item, depth + 1);
    }
  };
  walk(parsed, 0);
  return { payloads, empty: empty && payloads.length === 0 };
}

/** `dhProc` (TSDateTimeUTC): só data e hora com fuso vão ao resumo, nunca texto livre. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/;

/** Filhos elemento de `parent` com o nome local dado, no namespace da NFS-e ou sem ele. */
function childrenNamed(parent: Element, name: string): Element[] {
  return Array.from(parent.childNodes).filter(
    (node): node is Element =>
      node.nodeType === 1 &&
      (node as Element).localName === name &&
      ((node as Element).namespaceURI === NFSE_NS || !(node as Element).namespaceURI),
  );
}
const onlyChild = (parent: Element | undefined, name: string) => {
  const found = parent ? childrenNamed(parent, name) : [];
  return found.length === 1 ? found[0]! : undefined;
};

/**
 * Lê um XML `evento` (TCEvento, `tiposEventos_v1.01.xsd`): `infEvento` com
 * `nSeqEvento`, `dhProc` e o `pedRegEvento`, cujo `infPedReg` traz a chave
 * (`chNFSe`) e o grupo do tipo (`e101101`...). Null quando a forma não é essa
 * ou a chave é de outra NFS-e.
 */
function eventSummary(xml: string, chaveAcesso: string): NfseEventSummary | null {
  let doc: ReturnType<DOMParser["parseFromString"]>;
  const refuse = (): never => {
    throw new Error("EVENT_UNREADABLE");
  };
  try {
    doc = new DOMParser({
      errorHandler: { warning: refuse, error: refuse, fatalError: refuse },
    }).parseFromString(xml, "text/xml");
  } catch {
    return null;
  }
  const root = doc.documentElement;
  if (doc.doctype || !root || root.namespaceURI !== NFSE_NS || root.localName !== "evento")
    return null;
  const info = onlyChild(root, "infEvento");
  const request = onlyChild(onlyChild(info, "pedRegEvento"), "infPedReg");
  const text = (parent: Element | undefined, name: string) =>
    onlyChild(parent, name)?.textContent?.trim() ?? null;
  const sequence = text(info, "nSeqEvento");
  const processedAt = text(info, "dhProc");
  const groups = request
    ? Array.from(request.childNodes).filter(
        (node): node is Element =>
          node.nodeType === 1 && /^e\d{6}$/.test((node as Element).localName ?? ""),
      )
    : [];
  if (
    !sequence ||
    !/^\d{1,3}$/.test(sequence) ||
    !processedAt ||
    !DATE_TIME.test(processedAt) ||
    text(request, "chNFSe") !== chaveAcesso ||
    groups.length !== 1
  )
    return null;
  return { type: groups[0]!.localName!.slice(1), sequence: Number(sequence), processedAt, xml };
}

/**
 * Consulta os eventos registrados na NFS-e (`GET {base}{nfsePath}/{chave}/eventos`,
 * manual dos contribuintes, API Eventos, item b). Só leitura. Como nas outras
 * consultas, só o 404 com o JSON do fisco prova ausência (`none`); um evento
 * ilegível ou de outra chave torna a resposta inteira `uncertain`.
 */
async function consultEvents(
  chaveAcesso: string,
  ctx: NfseQueryContext,
): Promise<NfseEventsOutcome> {
  const endpoint = resolveEndpoint(ctx.target);
  if (!NFSE_KEY.test(chaveAcesso))
    throw new NfseError("ACCESS_KEY_INVALID", "Chave de acesso da NFS-e deve ter 50 posições.");
  const response = await send(ctx.transport, {
    method: "GET",
    url: eventsUrl(endpoint, chaveAcesso),
    headers: { Accept: "application/json" },
  });
  if (!response)
    return { kind: "transient", chaveAcesso, code: "TRANSPORT_FAILED", httpStatus: null };
  if (fiscalAbsence(response)) return { kind: "none", chaveAcesso, httpStatus: 404 };
  const inconclusive = (code: ConsultUncertainCode, status: number): NfseEventsOutcome => ({
    kind: "uncertain",
    chaveAcesso,
    code,
    httpStatus: status,
    diagnostic: diagnose(response),
  });
  if (response.status === 404) return inconclusive("CONSULT_INCONCLUSIVE", 404);
  const result = classify(response);
  if (result.kind === "transient")
    return { kind: "transient", chaveAcesso, code: result.code, httpStatus: result.status };
  if (result.kind !== "ok")
    return inconclusive(
      result.kind === "uncertain" ? result.code : "CONSULT_INCONCLUSIVE",
      result.status,
    );
  const read = eventPayloads(response.body);
  if (!read) return inconclusive("RESPONSE_UNREADABLE", result.status);
  if (read.empty) return { kind: "none", chaveAcesso, httpStatus: result.status };
  if (read.payloads.length === 0 || read.payloads.length > EVENT_LIMIT)
    return inconclusive("CONSULT_INCONCLUSIVE", result.status);
  const events: NfseEventSummary[] = [];
  for (const payload of read.payloads) {
    let xml: string;
    try {
      xml = gunzipB64(payload);
    } catch {
      return inconclusive("RESPONSE_UNREADABLE", result.status);
    }
    const summary = eventSummary(xml, chaveAcesso);
    if (!summary) return inconclusive("RESPONSE_UNREADABLE", result.status);
    events.push(summary);
  }
  return { kind: "found", chaveAcesso, events, httpStatus: result.status };
}

/** Registra o cancelamento (e101101) na NFS-e indicada. */
async function cancel(input: CancelInput, ctx: NfseContext): Promise<CancelOutcome> {
  let eventId: string | null = null,
    signed: string;
  try {
    const endpoint = resolveEndpoint(ctx.target);
    checkEnvironment(endpoint, input.event.tpAmb);
    const built = buildCancelEvent(input.event);
    eventId = built.id;
    signed = signEvent(built, ctx.signer, endpoint.signature);
  } catch (error) {
    return cancelLocalFailure(error, eventId);
  }
  return submitCancelEvent(
    { eventId: eventId!, chNFSe: input.event.chNFSe, signedEventXml: signed },
    ctx,
  );
}

function cancelLocalFailure(error: unknown, eventId: string | null): CancelOutcome {
  const { code, message } = localFailure(error);
  return {
    kind: "definitive",
    code,
    sent: false,
    message,
    eventId,
    signedEventXml: null,
    httpStatus: null,
    rejections: [],
  };
}

/** Envia um pedido de cancelamento já montado (e assinado), sem remontar nem reassinar. */
async function submitCancelEvent(
  input: SignedCancelEvent,
  ctx: NfseQueryContext,
): Promise<CancelOutcome> {
  let endpoint: NfseEndpoint;
  try {
    endpoint = resolveEndpoint(ctx.target);
    if (!NFSE_KEY.test(input.chNFSe))
      throw new NfseError("EVENT_FIELD_INVALID", "chNFSe deve ser uma chave de 50 posições.");
    if (input.eventId !== `PRE${input.chNFSe}${EVENTO_CANCELAMENTO}`)
      throw new NfseError(EVENT_TARGET.code, EVENT_TARGET.message);
    checkEnvironment(
      endpoint,
      signedTargetTpAmb(input.signedEventXml, EVENT_TARGET, input.eventId),
    );
  } catch (error) {
    return cancelLocalFailure(error, input.eventId);
  }
  const signed = input.signedEventXml;
  const base = { eventId: input.eventId, signedEventXml: signed };
  const response = await send(ctx.transport, {
    method: "POST",
    url: eventsUrl(endpoint, input.chNFSe),
    headers: { ...JSON_HEADERS },
    body: JSON.stringify({ pedidoRegistroEventoXmlGZipB64: gzipB64(signed) }),
  });
  if (!response)
    return {
      ...base,
      kind: "uncertain",
      code: "TRANSPORT_UNCERTAIN",
      httpStatus: null,
      rejections: [],
    };
  const result = classify(response);
  if (result.kind === "ok") {
    const gz = str(result.body?.eventoXmlGZipB64);
    let eventXml: string | null = null;
    if (gz)
      try {
        eventXml = gunzipB64(gz);
      } catch {
        return {
          ...base,
          kind: "uncertain",
          code: "RESPONSE_UNREADABLE",
          httpStatus: result.status,
          rejections: [],
        };
      }
    // Sem o evento, um erro no corpo, mesmo sem leitura, desmente o 2xx: o reenvio esclarece.
    const body = eventXml === null ? (result.body ?? {}) : {};
    const errors = envelopeItems(body);
    const alreadyRegistered = mentions(errors, DUPLICATE_EVENT);
    if (!alreadyRegistered && ERROR_FIELDS.some((field) => filled(body[field])))
      return {
        ...base,
        kind: "uncertain",
        code: "RESPONSE_UNREADABLE",
        httpStatus: result.status,
        rejections: errors,
      };
    return { ...base, kind: "success", httpStatus: result.status, eventXml, alreadyRegistered };
  }
  if (result.kind === "transient")
    return {
      ...base,
      kind: "transient",
      code: result.code,
      httpStatus: result.status,
      rejections: result.rejections,
    };
  if (result.kind === "uncertain")
    return {
      ...base,
      kind: "uncertain",
      code: result.code,
      httpStatus: result.status,
      rejections: result.rejections,
    };
  // Evento já registrado: o cancelamento anterior foi aceito e a resposta se perdeu.
  if (mentions(result.rejections, DUPLICATE_EVENT))
    return {
      ...base,
      kind: "success",
      httpStatus: result.status,
      eventXml: null,
      alreadyRegistered: true,
    };
  if (codeOnly(result.rejections))
    return {
      ...base,
      kind: "uncertain",
      code: "RESPONSE_UNREADABLE",
      httpStatus: result.status,
      rejections: result.rejections,
    };
  return {
    ...base,
    kind: "definitive",
    code: "ADN_REJECTED",
    sent: true,
    httpStatus: result.status,
    rejections: result.rejections,
  };
}

export const nacional: NfseProvider = {
  id: "nacional",
  issue,
  submitDps,
  consultByDps,
  consultByAccessKey,
  consultEvents,
  cancel,
  submitCancelEvent,
};
