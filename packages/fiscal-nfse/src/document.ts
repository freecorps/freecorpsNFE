/**
 * Leitura do XML da NFS-e nacional autorizada (`NFSe/infNFSe`, leiautes 1.01 e 1.02) e dos seus eventos
 * registrados (`evento`) para os documentos `service-invoice` e `service-invoice-event` do
 * contrato `documents/1` (ADR 0018, §5). Só lê: não valida o XSD, não
 * confere assinatura e não consulta o fisco. Valores saem do texto declarado, sem ponto
 * flutuante. Como o leitor da NF-e, recusa o que teria mais de uma leitura (#1373): XML
 * malformado, campo repetido, elemento dentro de valor, data impossível e decimal fora do limite.
 * O XSD não repete nenhum dos campos lidos aqui.
 */
import { decimal, scanMarkup } from "@freecorps/fiscal-core";
import { DOMParser } from "@xmldom/xmldom";
import { isCalendarDate, isDateTime } from "./dates.js";
import { NFSE_NS } from "./dps.js";
import { NfseError, fail } from "./errors.js";
import { NFSE_KEY, isXmlCnpj } from "./key.js";
import { wellFormed } from "./schema.js";

/** Versão do leitor, gravada em cada versão de documento que ele produz. */
export const NFSE_PARSER_VERSION = "nfse-nacional-parser/4";

/**
 * O que o leitor aceita montar em memória. A maior NFS-e que o XSD de produção (v1.01-20260209)
 * admite tem cerca de 40,6 mil elementos em até 12 níveis, por causa das listas de até 1.000
 * documentos; o evento, menos de 100 em 10. O leiaute da produção restrita (20261208) admite mais no papel,
 * mas os 8 MiB de `MAX_XML_BYTES` o seguram perto de 180 mil: subir um teto pede rever o outro.
 * Sem este, um XML nesses 8 MiB ainda passaria de um milhão de elementos e de 1 GB de memória.
 */
const MARKUP_LIMITS = { depth: 64, nodes: 200_000 } as const;

/** Recusas da leitura do XML, antes de qualquer campo da NFS-e. */
export type NfseXmlRefusal = "XML_INVALID" | "XML_UNSAFE" | "XML_LIMIT_EXCEEDED";

export interface NfseParty {
  kind: "CPF" | "CNPJ";
  document: string;
  name: string | null;
  stateRegistration: null;
}
/** O payload `service-invoice` com a chave nacional, no formato do contrato. */
export interface NationalNfse {
  kind: "service-invoice";
  key: string;
  number: string;
  municipality: string;
  municipalRegistration: string | null;
  verificationCode: null;
  issuedAt: string;
  competence: string;
  issuer: NfseParty;
  recipient: NfseParty | null;
  total: string;
  serviceCode: string;
  description: string;
  values: Array<{ name: string; value: string }>;
}
export type NfseRole = "issuer" | "taker" | "intermediary";
export type ParsedNfse =
  | {
      ok: true;
      document: NationalNfse;
      /** `tpAmb` da DPS: 1 produção, 2 produção restrita (e o simulador). */
      tpAmb: "1" | "2";
      /** Papéis do CNPJ consultado, na ordem emitente, tomador, intermediário. */
      roles: NfseRole[];
      /** `Id` do `infDPS` que a nota traz: qual DPS a originou. Fora do payload publicado. */
      dpsId: string | null;
    }
  | { ok: false; code: NfseXmlRefusal | "XML_NAMESPACE_UNSUPPORTED" | "NFSE_INVALID" };

/**
 * O payload `service-invoice-event`: um evento registrado da NFS-e nacional (`evento`, TCEvento
 * de `tiposEventos_v1.01.xsd`), lido do pedido que ele carrega e do registro do ambiente gerador.
 */
export interface NationalNfseEvent {
  kind: "service-invoice-event";
  /** `chNFSe`, a chave da NFS-e a que o evento pertence. */
  key: string;
  /** `infPedReg/tpAmb`: 1 produção, 2 produção restrita (e o simulador). */
  environment: "1" | "2";
  /** `CNPJAutor` ou `CPFAutor`; o pedido não traz nome. */
  author: NfseParty;
  /** Código do tipo, do grupo `e{tipo}` (`101101`, cancelamento pelo emitente). */
  type: string;
  /** `nSeqEvento`, como declarado. */
  sequence: string;
  /** `dhEvento`, quando o autor pediu. */
  occurredAt: string;
  /** `dhProc`, quando o ambiente gerador registrou. */
  registeredAt: string;
  /** `xDesc` do grupo do tipo. */
  description: string;
  /** `cMotivo` e `xMotivo` do grupo, quando o tipo os tem; cada um pode faltar. */
  reason: { code: string | null; text: string | null } | null;
  /** `chSubstituta` do cancelamento por substituição (105102); null nos demais. */
  replacementKey: string | null;
}
export type ParsedNfseEvent =
  | { ok: true; document: NationalNfseEvent }
  | { ok: false; code: NfseXmlRefusal | "XML_NAMESPACE_UNSUPPORTED" | "NFSE_EVENT_INVALID" };

type El = {
  getElementsByTagNameNS(ns: string, name: string): ArrayLike<El>;
  textContent: string | null;
  getAttribute(name: string): string | null;
  namespaceURI?: string | null;
  localName?: string | null;
  childNodes: ArrayLike<{ nodeType: number; localName?: string | null }>;
};
/** Recusa o documento inteiro: `readable` a converte no código da nota ou do evento. */
const refuse = (name: string) => fail("NFSE_FIELD_INVALID", name);
function readable<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof NfseError) return null;
    throw error;
  }
}
/**
 * Filho direto no namespace da NFS-e: `valores` da NFS-e não se confunde com o da DPS. Repetido, é
 * recusado: escolher um dos dois seria adivinhar.
 */
function child(scope: El | null | undefined, name: string): El | null {
  let found: El | null = null;
  for (let i = 0; i < (scope?.childNodes.length ?? 0); i++) {
    const node = scope!.childNodes[i] as unknown as El & { nodeType: number };
    if (node.nodeType !== 1 || node.localName !== name || node.namespaceURI !== NFSE_NS) continue;
    if (found) return refuse(name);
    found = node;
  }
  return found;
}
const path = (scope: El | null, ...names: string[]) =>
  names.reduce<El | null>((node, name) => child(node, name), scope);
/** O texto de um campo. Com um elemento dentro, o texto concatenado seria outro valor. */
const own = (scope: El | null, ...names: string[]) => {
  const node = path(scope, ...names);
  for (let i = 0; i < (node?.childNodes.length ?? 0); i++)
    if (node!.childNodes[i]!.nodeType === 1) return refuse(names.at(-1)!);
  return node?.textContent?.trim() || null;
};

/** Decimal não negativo que `fiscal-core` calcula: além do limite, a situação não sairia. */
function isAmount(value: string): boolean {
  try {
    decimal(value);
    return !value.startsWith("-");
  } catch {
    return false;
  }
}
/**
 * Os campos decimais projetados, pelo caminho no leiaute (`TCValoresNFSe` da NFS-e e
 * `TCInfoValores` da DPS). Só tipos `TSDec*`: códigos e indicadores ficam no XML original.
 */
const NFSE_VALUES = ["vCalcDR", "vCalcBM", "vBC", "pAliqAplic", "vISSQN", "vTotalRet", "vLiq"];
const DPS_VALUES = [
  ["vServPrest", "vReceb"],
  ["vServPrest", "vServ"],
  ["vDescCondIncond", "vDescIncond"],
  ["vDescCondIncond", "vDescCond"],
  ["trib", "tribMun", "pAliq"],
];

function party(scope: El | null): NfseParty | null {
  const cnpj = own(scope, "CNPJ"),
    cpf = own(scope, "CPF");
  // Escolha no XSD: com os dois, ficar com um seria adivinhar de quem é a nota.
  if (cnpj && cpf) return refuse("CPF");
  if (cnpj && isXmlCnpj(cnpj))
    return { kind: "CNPJ", document: cnpj, name: own(scope, "xNome"), stateRegistration: null };
  if (cpf && /^\d{11}$/.test(cpf))
    return { kind: "CPF", document: cpf, name: own(scope, "xNome"), stateRegistration: null };
  return null;
}

/**
 * Lê a NFS-e e os papéis de `cnpj` nela. Recusa XML ilegível, fora do namespace nacional ou sem
 * os campos que o contrato exige; o original fica preservado de qualquer forma.
 */
export function parseNfse(bytes: Uint8Array | string, cnpj: string): ParsedNfse {
  const root = parseRoot(bytes);
  if (typeof root === "string") return { ok: false, code: root };
  if (root.namespaceURI !== NFSE_NS || root.localName !== "NFSe")
    return { ok: false, code: "XML_NAMESPACE_UNSUPPORTED" };
  return readable(() => readNfse(root, cnpj)) ?? { ok: false, code: "NFSE_INVALID" };
}
/**
 * O elemento raiz do XML, ou por que ele não é lido. Como o leitor da NF-e, recusa DTD e limita
 * profundidade e elementos antes de o parser tocar o texto.
 */
function parseRoot(bytes: Uint8Array | string): El | NfseXmlRefusal {
  try {
    const xml =
      typeof bytes === "string" ? bytes : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const scan = scanMarkup(xml, MARKUP_LIMITS);
    if (scan === "declaration") return "XML_UNSAFE";
    if (scan === "limit") return "XML_LIMIT_EXCEEDED";
    // O xmldom deixa passar parte do que é malformado (`&` solto, caractere de controle).
    if (scan === "malformed" || !wellFormed(xml)) return "XML_INVALID";
    const malformed = (message: string) => {
      throw new Error(message);
    };
    const doc = new DOMParser({
      errorHandler: { warning: malformed, error: malformed, fatalError: malformed },
    }).parseFromString(xml, "text/xml") as unknown as { documentElement: El | null };
    return doc.documentElement ?? "XML_INVALID";
  } catch {
    return "XML_INVALID";
  }
}
function readNfse(root: El, cnpj: string): ParsedNfse {
  const inf = child(root, "infNFSe");
  const infDps = path(inf, "DPS", "infDPS");
  const id = inf?.getAttribute("Id") ?? "";
  const key = id.startsWith("NFS") ? id.slice(3) : "";
  const tpAmb = own(infDps, "tpAmb");
  const emit = child(inf, "emit"),
    prest = child(infDps, "prest"),
    toma = child(infDps, "toma"),
    interm = child(infDps, "interm");
  const issuer = party(emit);
  const values: Array<{ name: string; value: string }> = [];
  for (const name of NFSE_VALUES) {
    const value = own(inf, "valores", name);
    if (value !== null) values.push({ name: `valores/${name}`, value });
  }
  for (const names of DPS_VALUES) {
    const value = own(infDps, "valores", ...names);
    if (value !== null) values.push({ name: `DPS/valores/${names.join("/")}`, value });
  }
  const fields = {
    number: own(inf, "nNFSe"),
    municipality: own(infDps, "cLocEmi"),
    issuedAt: own(inf, "dhProc"),
    competence: own(infDps, "dCompet"),
    total: own(infDps, "valores", "vServPrest", "vServ"),
    serviceCode: own(infDps, "serv", "cServ", "cTribNac"),
    description: own(infDps, "serv", "cServ", "xDescServ"),
  };
  if (
    !NFSE_KEY.test(key) ||
    (tpAmb !== "1" && tpAmb !== "2") ||
    !issuer ||
    Object.values(fields).some((value) => value === null) ||
    !/^\d{7}$/.test(fields.municipality!) ||
    !isDateTime(fields.issuedAt!) ||
    !isCalendarDate(fields.competence!) ||
    !isAmount(fields.total!) ||
    values.some(({ value }) => !isAmount(value))
  )
    return { ok: false, code: "NFSE_INVALID" };
  // `emit` tem inscrição própria; a do prestador só vale quando ele é o emitente.
  const prestIsIssuer = party(prest)?.document === issuer.document;
  const roles: NfseRole[] = [];
  if (issuer.document === cnpj) roles.push("issuer");
  if (party(toma)?.document === cnpj) roles.push("taker");
  if (party(interm)?.document === cnpj) roles.push("intermediary");
  return {
    ok: true,
    tpAmb,
    roles,
    dpsId: infDps?.getAttribute("Id") || null,
    document: {
      kind: "service-invoice",
      key,
      number: fields.number!,
      municipality: fields.municipality!,
      municipalRegistration: own(emit, "IM") ?? (prestIsIssuer ? own(prest, "IM") : null),
      verificationCode: null,
      issuedAt: fields.issuedAt!,
      competence: fields.competence!,
      issuer,
      // Tomador no exterior (NIF) não cabe em `party`: fica só no original.
      recipient: party(toma),
      total: fields.total!,
      serviceCode: fields.serviceCode!,
      description: fields.description!,
      values,
    },
  };
}

/**
 * Lê um evento registrado da NFS-e nacional: `evento/infEvento` com `nSeqEvento`, `dhProc` e o
 * `pedRegEvento`, cujo `infPedReg` traz ambiente, autor, chave e um único grupo `e{tipo}`. Recusa
 * a forma incompleta; o original fica preservado de qualquer forma. Não confere assinatura.
 */
export function parseNfseEvent(bytes: Uint8Array | string): ParsedNfseEvent {
  const root = parseRoot(bytes);
  if (typeof root === "string") return { ok: false, code: root };
  if (root.namespaceURI !== NFSE_NS || root.localName !== "evento")
    return { ok: false, code: "XML_NAMESPACE_UNSUPPORTED" };
  return readable(() => readEvent(root)) ?? { ok: false, code: "NFSE_EVENT_INVALID" };
}
function readEvent(root: El): ParsedNfseEvent {
  const info = child(root, "infEvento");
  const request = path(info, "pedRegEvento", "infPedReg");
  const groups: El[] = [];
  for (let i = 0; i < (request?.childNodes.length ?? 0); i++) {
    const node = request!.childNodes[i] as unknown as El & { nodeType: number };
    if (node.nodeType === 1 && node.namespaceURI === NFSE_NS && /^e\d{6}$/.test(node.localName!))
      groups.push(node);
  }
  const group = groups.length === 1 ? groups[0]! : null;
  const environment = own(request, "tpAmb");
  const cnpj = own(request, "CNPJAutor"),
    cpf = own(request, "CPFAutor");
  if (cnpj && cpf) return refuse("CPFAutor");
  const author: NfseParty | null =
    cnpj && isXmlCnpj(cnpj)
      ? { kind: "CNPJ", document: cnpj, name: null, stateRegistration: null }
      : cpf && /^\d{11}$/.test(cpf)
        ? { kind: "CPF", document: cpf, name: null, stateRegistration: null }
        : null;
  const fields = {
    key: own(request, "chNFSe"),
    sequence: own(info, "nSeqEvento"),
    occurredAt: own(request, "dhEvento"),
    registeredAt: own(info, "dhProc"),
    description: own(group, "xDesc"),
  };
  const replacementKey = own(group, "chSubstituta");
  if (
    !group ||
    !author ||
    (environment !== "1" && environment !== "2") ||
    Object.values(fields).some((value) => value === null) ||
    !NFSE_KEY.test(fields.key!) ||
    !/^\d{1,3}$/.test(fields.sequence!) ||
    !isDateTime(fields.occurredAt!) ||
    !isDateTime(fields.registeredAt!) ||
    (replacementKey !== null && !NFSE_KEY.test(replacementKey))
  )
    return { ok: false, code: "NFSE_EVENT_INVALID" };
  const code = own(group, "cMotivo"),
    text = own(group, "xMotivo");
  return {
    ok: true,
    document: {
      kind: "service-invoice-event",
      key: fields.key!,
      environment,
      author,
      type: group.localName!.slice(1),
      sequence: fields.sequence!,
      occurredAt: fields.occurredAt!,
      registeredAt: fields.registeredAt!,
      description: fields.description!,
      reason: code === null && text === null ? null : { code, text },
      replacementKey,
    },
  };
}
