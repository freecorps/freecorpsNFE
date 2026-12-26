/**
 * Leitura da distribuição de DF-e do ADN (`GET /contribuintes/DFe/{NSU}`),
 * a fila por NSU em que o contribuinte figura como emitente, tomador ou
 * intermediário (Manual dos Contribuintes v1.1, item 1.1). Só leitura.
 *
 * O manual dá o caminho, mas não o envelope: os nomes de campo seguem os
 * consumidores da API (`LoteDFe`, `NSU`, `ChaveAcesso`, `TipoDocumento`,
 * `TipoEvento`, `ArquivoXml` em gzip+base64, `DataHoraGeracao`,
 * `StatusProcessamento`), lidos sem diferenciar maiúsculas. Uma resposta fora
 * dessa forma é `uncertain`, com o `diagnostic` das chaves, para ajustar a
 * leitura pela resposta real (#16). Fila vazia só se conclui pelo código do
 * corpo (`E2220`/`E2230` do manual, ou `NENHUM_DOCUMENTO_LOCALIZADO`), nunca
 * pelo status: um 404 sem esse código pode ser rota ou proxy.
 */
import { diagnose, type ResponseDiagnostic } from "./nacional.js";
import { DPS_ID, NFSE_KEY } from "./key.js";
import { gunzipB64, type NfseHttpResponse } from "./transport.js";

/**
 * Caminho da fila a partir de um NSU. Os parâmetros são os do OpenAPI da API
 * de contribuintes lido em 18/12/2026 (`cnpjConsulta`, `cpfConsulta` e `lote`,
 * todos opcionais); sem `cnpjConsulta`, o ADN de produção respondeu 400
 * `REJEICAO` sem itens de erro. O `tipoNSU` do fórum NFS-e Brasil não existe
 * no contrato. O CNPJ consultado segue só numérico: o ADN de produção usa o
 * leiaute que só tem dígitos, e nenhuma fonte diz que `cnpjConsulta` aceita letras.
 */
export function distributionPath(nsu: number, options: { cnpj?: string; lote?: boolean } = {}) {
  if (!Number.isSafeInteger(nsu) || nsu < 0) throw new RangeError("NSU inválido");
  if (options.cnpj !== undefined && !/^\d{14}$/.test(options.cnpj))
    throw new RangeError("CNPJ inválido");
  const query = new URLSearchParams();
  if (options.cnpj) query.set("cnpjConsulta", options.cnpj);
  if (options.lote) query.set("lote", "true");
  const search = query.toString();
  return `/contribuintes/DFe/${nsu}${search ? `?${search}` : ""}`;
}

export interface DistributedDocument {
  nsu: number;
  /** 50 posições; null quando a entrada não trouxe chave legível. */
  accessKey: string | null;
  documentType: string | null;
  eventType: string | null;
  generatedAt: string | null;
  /** XML descompactado; null quando não veio ou não pôde ser lido (`xmlError`). */
  xml: string | null;
  xmlError: "XML_MISSING" | "XML_DECOMPRESS_INVALID" | null;
}

export type DistributionOutcome =
  | {
      kind: "documents";
      httpStatus: number;
      documents: DistributedDocument[];
      status: string | null;
      codes: string[];
      alerts: string[];
    }
  | { kind: "empty"; httpStatus: number; status: string | null; codes: string[] }
  | {
      kind: "transient";
      code: "ADN_ACCESS_DENIED" | "ADN_RATE_LIMITED" | "ADN_UNAVAILABLE";
      httpStatus: number;
      codes: string[];
    }
  | {
      /**
       * 4xx com o envelope da distribuição: o ADN recusou a consulta (em
       * 18/12/2026, o NSU 0 deu 400). `itemKeys` são os nomes dos campos dos
       * itens de `Erros`/`Alertas`, nunca os valores, para achar o código
       * quando ele vier num campo que a leitura não conhece.
       */
      kind: "rejected";
      httpStatus: number;
      status: string | null;
      codes: string[];
      alerts: string[];
      itemKeys: string[];
    }
  | {
      kind: "uncertain";
      code: "RESPONSE_UNREADABLE";
      httpStatus: number;
      diagnostic: ResponseDiagnostic;
    };

/** Códigos que o manual dá para "nenhum documento" na distribuição. */
export const EMPTY_QUEUE_CODES: readonly string[] = ["E2220", "E2230"];
const EMPTY_STATUS = /^NENHUM_DOCUMENTO/;
/** Só identificador em maiúsculas: nada de texto livre do fisco no resultado. */
const STATUS_CODE = /^[A-Z][A-Z0-9_]{0,59}$/;
/**
 * Código do fisco (`E2220`, `RNG6110`) ou identificador em maiúsculas; no
 * máximo 6 dígitos seguidos, para que CNPJ, CPF ou chave nunca passem.
 */
const FISCAL_CODE = /^(?:[A-Z]{0,4}\d{1,6}|[A-Z][A-Z0-9_]{1,39})$/;
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const MAX_CODES = 10;

function parseObject(body: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Campo por nome, sem diferenciar maiúsculas (`LoteDFe`, `loteDFe`). */
function field(object: Record<string, unknown>, name: string): unknown {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(object)) if (key.toLowerCase() === wanted) return value;
  return undefined;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : null;

/** Códigos de uma lista do envelope (`Erros`, `Alertas`), sem as mensagens. */
function codesOf(object: Record<string, unknown> | null, list: string): string[] {
  if (!object) return [];
  const value = field(object, list);
  const codes: string[] = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    if (!item || typeof item !== "object") continue;
    const code = text(field(item as Record<string, unknown>, "codigo"));
    if (code && FISCAL_CODE.test(code)) codes.push(code);
  }
  return [...new Set(codes)].slice(0, MAX_CODES);
}

/** Nomes dos campos dos itens de `Erros` e `Alertas`; nunca valores. */
function itemKeysOf(object: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const list of ["Erros", "Alertas"]) {
    const value = field(object, list);
    for (const item of Array.isArray(value) ? value : [value])
      if (item && typeof item === "object" && !Array.isArray(item))
        keys.push(...Object.keys(item).filter((key) => KEY_NAME.test(key)));
  }
  return [...new Set(keys)].slice(0, 20);
}

function documentOf(entry: unknown): DistributedDocument | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const item = entry as Record<string, unknown>;
  const rawNsu = text(field(item, "NSU"));
  // `Number(null)` daria 0: NSU ausente não é o início da fila.
  if (rawNsu === null || !/^\d{1,15}$/.test(rawNsu)) return null;
  const nsu = Number(rawNsu);
  const key = (text(field(item, "ChaveAcesso")) ?? "").replace(/^NFS/, "");
  const payload = text(field(item, "ArquivoXml"));
  let xml: string | null = null;
  let xmlError: DistributedDocument["xmlError"] = payload ? null : "XML_MISSING";
  if (payload) {
    try {
      xml = gunzipB64(payload);
    } catch {
      xmlError = "XML_DECOMPRESS_INVALID";
    }
  }
  const code = (name: string) => {
    const value = text(field(item, name));
    return value && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : null;
  };
  const generated = text(field(item, "DataHoraGeracao"));
  return {
    nsu,
    accessKey: NFSE_KEY.test(key) ? key : null,
    documentType: code("TipoDocumento"),
    eventType: code("TipoEvento"),
    generatedAt:
      generated && /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?$/.test(generated)
        ? generated
        : null,
    xml,
    xmlError,
  };
}

/** Classifica uma resposta da distribuição; veja o comentário do módulo. */
export function readDistribution(response: NfseHttpResponse): DistributionOutcome {
  const { status: httpStatus } = response;
  const body = parseObject(response.body);
  const codes = codesOf(body, "Erros");
  if (httpStatus === 401 || httpStatus === 403)
    return { kind: "transient", code: "ADN_ACCESS_DENIED", httpStatus, codes };
  if (httpStatus === 429) return { kind: "transient", code: "ADN_RATE_LIMITED", httpStatus, codes };
  if (httpStatus >= 500 && httpStatus < 600)
    return { kind: "transient", code: "ADN_UNAVAILABLE", httpStatus, codes };
  const unreadable = () => ({
    kind: "uncertain" as const,
    code: "RESPONSE_UNREADABLE" as const,
    httpStatus,
    diagnostic: diagnose(response),
  });
  if (!body) return unreadable();
  const rawStatus = text(field(body, "StatusProcessamento"));
  const status = rawStatus && STATUS_CODE.test(rawStatus) ? rawStatus : null;
  const lot = field(body, "LoteDFe");
  const entries = Array.isArray(lot) ? lot : [];
  const emptyByCode =
    codes.some((code) => EMPTY_QUEUE_CODES.includes(code)) ||
    (status !== null && EMPTY_STATUS.test(status));
  if (entries.length === 0 && emptyByCode && (httpStatus === 200 || httpStatus === 404))
    return { kind: "empty", httpStatus, status, codes };
  const envelope = lot !== undefined || rawStatus !== null || field(body, "Erros") !== undefined;
  if (httpStatus >= 400 && httpStatus < 500 && envelope)
    return {
      kind: "rejected",
      httpStatus,
      status,
      codes,
      alerts: codesOf(body, "Alertas"),
      itemKeys: itemKeysOf(body),
    };
  if (httpStatus < 200 || httpStatus >= 300 || !Array.isArray(lot) || entries.length === 0)
    return unreadable();
  const documents = entries.map(documentOf);
  // Uma entrada sem NSU legível impede dizer até onde a fila foi lida.
  if (documents.some((document) => document === null)) return unreadable();
  return {
    kind: "documents",
    httpStatus,
    documents: documents as DistributedDocument[],
    status,
    codes,
    alerts: codesOf(body, "Alertas"),
  };
}

/**
 * Papel do CNPJ no XML de uma NFS-e: `emit` (emitente da nota), `prest`,
 * `toma` e `interm` da DPS. Só os grupos em que o CNPJ aparece, para dizer
 * por que a nota está na fila da empresa; leitura por texto, sem validar o
 * leiaute.
 */
export function rolesOf(xml: string, cnpj: string): ("emit" | "prest" | "toma" | "interm")[] {
  const roles: ("emit" | "prest" | "toma" | "interm")[] = [];
  for (const role of ["emit", "prest", "toma", "interm"] as const) {
    const group = new RegExp(
      `<(?:[\\w.-]+:)?${role}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${role}>`,
    ).exec(xml)?.[1];
    const found = group && /<(?:[\w.-]+:)?CNPJ>([0-9A-Z]{14})</.exec(group)?.[1];
    if (found === cnpj) roles.push(role);
  }
  return roles;
}

/** Id da DPS (`DPS` + 42 posições) que originou a NFS-e, lido do `infDPS`; null fora dele. */
export function dpsIdOf(xml: string): string | null {
  const id = /<(?:[\w.-]+:)?infDPS\b[^>]*\sId=["'](DPS[0-9A-Z]{42})["']/.exec(xml)?.[1];
  return id && DPS_ID.test(id) ? id : null;
}
