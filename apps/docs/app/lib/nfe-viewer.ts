import { accessKeyDigit, decimal, scanMarkup } from "../../../../packages/fiscal-core/src/index.ts";

/**
 * Leitura no navegador do XML de uma NF-e modelo 55 para `/docs/visualizar-xml-nfe` (#423).
 * O arquivo do visitante nunca sai da página: nada aqui faz rede, grava ou registra. Os campos
 * são os mesmos que o parser da plataforma (`packages/fiscal-nfe/src/parser.ts`) entrega ao
 * console, lidos como texto e conferidos como decimal exato; a exibição usa os helpers do
 * console. Não há validação de XSD, assinatura nem consulta ao fisco: isso é da importação.
 */

const NFE_NS = "http://www.portalfiscal.inf.br/nfe";
/** O mesmo teto de `LIMITS.bytes` do parser: um arquivo maior também seria recusado na importação. */
export const VIEWER_MAX_BYTES = 2 * 1024 * 1024;
/** O mesmo teto de `LIMITS.items` do parser. */
const MAX_ITEMS = 990;

export type ViewerProblem =
  | "too-large"
  | "encoding"
  | "unsafe"
  | "malformed"
  | "summary"
  | "event"
  | "not-nfe"
  | "model"
  | "version"
  | "field";

export class ViewerError extends Error {
  readonly problem: ViewerProblem;
  /** Nome da tag que falhou, nunca o conteúdo do XML. */
  readonly field: string | null;
  constructor(problem: ViewerProblem, field: string | null = null) {
    super(problem);
    this.name = "ViewerError";
    this.problem = problem;
    this.field = field;
  }
}
const fail = (problem: ViewerProblem, field: string | null = null): never => {
  throw new ViewerError(problem, field);
};

export interface ViewedParty {
  kind: "CNPJ" | "CPF" | "idEstrangeiro";
  document: string;
  name: string | null;
  stateRegistration: string | null;
  city: string | null;
  uf: string | null;
}

export interface ViewedItem {
  item: string;
  code: string;
  description: string;
  ncm: string;
  cfop: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  total: string;
}

export interface ViewedTotal {
  tag: string;
  label: string;
  /** Quantidade (base do ICMS monofásico, `qBC*`) ou valor em reais. */
  kind: "amount" | "quantity";
  value: string;
}

export interface ViewedNfe {
  key: string;
  environment: "1" | "2";
  number: string;
  series: string;
  issuedAt: string;
  operation: string;
  issuer: ViewedParty;
  recipient: ViewedParty | null;
  items: ViewedItem[];
  /** Todo campo do grupo ICMSTot que o XML declara, na ordem do arquivo. */
  totals: ViewedTotal[];
  /** `vNF`, o valor total da NF-e. */
  total: string;
  /** `vNFTot` da Reforma Tributária, quando declarado. */
  totalWithTaxes: string | null;
  /** Protocolo que acompanha o XML (`nfeProc`); não é consulta ao fisco. */
  protocol:
    | { matches: true; status: string; reason: string | null; number: string | null }
    | { matches: false }
    | null;
}

/** Bytes do arquivo para texto, com as mesmas recusas de leitura da importação. */
export function decodeNfeXml(bytes: Uint8Array): string {
  if (bytes.byteLength > VIEWER_MAX_BYTES) return fail("too-large");
  let xml: string;
  try {
    xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("encoding");
  }
  const encoding = /^\s*<\?xml\b[^?]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(xml)?.[1];
  if (encoding && !/^utf-8$/i.test(encoding)) return fail("encoding");
  // Como `checkXml`: DTD e entidades não entram, nem para o navegador expandir.
  const scan = scanMarkup(xml, { depth: Infinity, nodes: Infinity });
  if (scan === "declaration") return fail("unsafe");
  if (scan) return fail("malformed");
  return xml;
}

function elements(node: Element | null, name: string): Element[] {
  if (!node) return [];
  return Array.from(node.childNodes).filter(
    (n): n is Element =>
      n.nodeType === 1 &&
      (n as Element).namespaceURI === NFE_NS &&
      (n as Element).localName === name,
  );
}
function one(node: Element | null, name: string, optional = false): Element | null {
  const found = elements(node, name);
  if (found.length > 1 || (!optional && !found.length)) return fail("field", name);
  return found[0] ?? null;
}
function value(node: Element | null, name: string, optional = false): string | null {
  const found = one(node, name, optional);
  if (!found) return null;
  if (Array.from(found.childNodes).some((n) => n.nodeType === 1)) return fail("field", name);
  const text = found.textContent ?? "";
  if (!text) return fail("field", name);
  return text;
}
const text = (node: Element | null, name: string) => value(node, name)!;
/** Decimal exato como texto: confere a forma e devolve o que o XML declara, sem converter. */
function amount(node: Element | null, name: string, optional = false): string | null {
  const found = value(node, name, optional);
  if (found === null) return null;
  try {
    decimal(found);
  } catch {
    return fail("field", name);
  }
  if (found.startsWith("-")) return fail("field", name);
  return found;
}

/**
 * Como `party` do parser: exatamente um entre CNPJ e CPF. O destinatário do exterior tem
 * `idEstrangeiro`, que o parser só mantém no original e aqui aparece como veio, inclusive vazio.
 */
function party(node: Element, address: string): ViewedParty {
  const cnpj = value(node, "CNPJ", true),
    cpf = value(node, "CPF", true),
    foreign = address === "enderDest" ? one(node, "idEstrangeiro", true) : null;
  if ([cnpj, cpf, foreign].filter((id) => id !== null).length !== 1)
    return fail("field", "CNPJ ou CPF");
  const place = one(node, address, true);
  return {
    kind: foreign ? "idEstrangeiro" : cnpj ? "CNPJ" : "CPF",
    document: cnpj ?? cpf ?? foreign!.textContent ?? "",
    name: value(node, "xNome", true),
    stateRegistration: value(node, "IE", true),
    city: value(place, "xMun", true),
    uf: value(place, "UF", true),
  };
}

/** Rótulos do grupo ICMSTot nos termos do DANFE; campo sem rótulo aparece pela tag. */
const TOTAL_LABELS: Readonly<Record<string, string>> = {
  vBC: "Base de cálculo do ICMS",
  vICMS: "Valor do ICMS",
  vICMSDeson: "ICMS desonerado",
  vFCPUFDest: "FCP da UF de destino",
  vICMSUFDest: "ICMS da UF de destino",
  vICMSUFRemet: "ICMS da UF do remetente",
  vFCP: "Fundo de Combate à Pobreza",
  vBCST: "Base de cálculo do ICMS ST",
  vST: "Valor do ICMS ST",
  vFCPST: "FCP retido por ST",
  vFCPSTRet: "FCP retido anteriormente por ST",
  qBCMono: "Quantidade tributada do ICMS monofásico",
  vICMSMono: "ICMS monofásico próprio",
  qBCMonoReten: "Quantidade tributada do ICMS monofásico sujeito a retenção",
  vICMSMonoReten: "ICMS monofásico sujeito a retenção",
  qBCMonoRet: "Quantidade tributada do ICMS monofásico retido anteriormente",
  vICMSMonoRet: "ICMS monofásico retido anteriormente",
  vProd: "Valor total dos produtos",
  vFrete: "Valor do frete",
  vSeg: "Valor do seguro",
  vDesc: "Desconto",
  vII: "Imposto de importação",
  vIPI: "Valor do IPI",
  vIPIDevol: "IPI devolvido",
  vPIS: "Valor do PIS",
  vCOFINS: "Valor da COFINS",
  vOutro: "Outras despesas acessórias",
  vNF: "Valor total da NF-e",
  vTotTrib: "Tributos aproximados",
};

/** Data e hora como o parser aceita (`dateField`): ISO com fuso e dia do calendário. */
function dateTime(node: Element, name: string): string {
  const result = text(node, name);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?!24)\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.exec(
    result,
  );
  if (!match || !Number.isFinite(Date.parse(result))) return fail("field", name);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() + 1 !== month ||
    calendar.getUTCDate() !== day
  )
    return fail("field", name);
  return result;
}
function checked(found: string, pattern: RegExp, name: string): string {
  return pattern.test(found) ? found : fail("field", name);
}

/**
 * Lê uma NF-e (`NFe` ou `nfeProc`, leiaute 4.00, modelo 55). `parse` é o `DOMParser` do
 * ambiente: o do navegador na página, o do jsdom nos testes.
 */
export function readNfe(xml: string, parse: (xml: string) => Document): ViewedNfe {
  let doc: Document;
  try {
    doc = parse(xml);
  } catch {
    return fail("malformed");
  }
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName("parsererror").length) return fail("malformed");
  if (root.namespaceURI !== NFE_NS) return fail("not-nfe");
  if (root.localName === "resNFe") return fail("summary");
  if (["evento", "procEventoNFe", "resEvento"].includes(root.localName)) return fail("event");
  if (root.localName !== "NFe" && root.localName !== "nfeProc") return fail("not-nfe");
  const nfe = root.localName === "NFe" ? root : one(root, "NFe")!;
  const info = one(nfe, "infNFe")!,
    ide = one(info, "ide")!,
    emit = one(info, "emit")!,
    dest = one(info, "dest", true),
    total = one(info, "total")!,
    icmsTotal = one(total, "ICMSTot")!;
  if (text(ide, "mod") !== "55") return fail("model");
  if (
    info.getAttribute("versao") !== "4.00" ||
    (root.localName === "nfeProc" && root.getAttribute("versao") !== "4.00")
  )
    return fail("version");
  const id = info.getAttribute("Id") ?? "";
  if (!/^NFe[0-9]{6}[A-Z0-9]{12}[0-9]{26}$/.test(id)) return fail("field", "Id");
  const key = id.slice(3);
  // O leitor do DANFE confere o dígito; uma chave adulterada não aparece como desta nota.
  if (accessKeyDigit(key.slice(0, 43)) !== key[43]) return fail("field", "Id");
  const environment = text(ide, "tpAmb");
  if (environment !== "1" && environment !== "2") return fail("field", "tpAmb");
  const detail = elements(info, "det");
  if (!detail.length || detail.length > MAX_ITEMS) return fail("field", "det");
  const seen = new Set<string>();
  const protocol = root.localName === "nfeProc" ? one(root, "protNFe", true) : null;
  const protocolInfo = protocol ? one(protocol, "infProt") : null;
  return {
    key,
    environment,
    number: checked(text(ide, "nNF"), /^\d{1,9}$/, "nNF"),
    series: checked(text(ide, "serie"), /^\d{1,3}$/, "serie"),
    issuedAt: dateTime(ide, "dhEmi"),
    operation: text(ide, "natOp"),
    issuer: party(emit, "enderEmit"),
    recipient: dest ? party(dest, "enderDest") : null,
    items: detail.map((det) => {
      const product = one(det, "prod")!;
      const item = checked(det.getAttribute("nItem") ?? "", /^[1-9]\d{0,2}$/, "nItem");
      if (seen.has(item)) return fail("field", "nItem");
      seen.add(item);
      return {
        item,
        code: text(product, "cProd"),
        description: text(product, "xProd"),
        ncm: text(product, "NCM"),
        cfop: text(product, "CFOP"),
        unit: text(product, "uCom"),
        quantity: amount(product, "qCom")!,
        unitPrice: amount(product, "vUnCom")!,
        total: amount(product, "vProd")!,
      };
    }),
    totals: Array.from(icmsTotal.childNodes)
      .filter((n): n is Element => n.nodeType === 1 && (n as Element).namespaceURI === NFE_NS)
      .map(({ localName: tag }) => ({
        tag,
        label: TOTAL_LABELS[tag] ?? tag,
        kind: tag.startsWith("q") ? ("quantity" as const) : ("amount" as const),
        value: amount(icmsTotal, tag)!,
      })),
    total: amount(icmsTotal, "vNF")!,
    totalWithTaxes: amount(total, "vNFTot", true),
    // Protocolo de outra chave ou de outro ambiente não vale para esta nota: a importação o
    // recusa (NFE_PROTOCOL_MISMATCH), e o visualizador não mostra a situação dele.
    protocol: !protocolInfo
      ? null
      : value(protocolInfo, "chNFe", true) !== key ||
          value(protocolInfo, "tpAmb", true) !== environment
        ? { matches: false }
        : {
            matches: true,
            status: text(protocolInfo, "cStat"),
            reason: value(protocolInfo, "xMotivo", true),
            number: value(protocolInfo, "nProt", true),
          },
  };
}

/** O que dizer ao visitante para cada recusa; nunca repete o conteúdo do arquivo. */
export function problemMessage(error: ViewerError): string {
  switch (error.problem) {
    case "too-large":
      return "O arquivo passa de 2 MB, o limite de um XML de NF-e na plataforma.";
    case "encoding":
      return "O arquivo não está em UTF-8, a codificação que o leiaute da NF-e exige.";
    case "unsafe":
      return "O arquivo declara DOCTYPE ou entidades, que um XML de NF-e não usa.";
    case "malformed":
      return "O arquivo não é um XML bem formado. Confira se ele não foi cortado ou editado.";
    case "summary":
      return "Este é o resumo da NF-e (resNFe), que não traz itens. Peça o XML completo a quem emitiu.";
    case "event":
      return "Este é o XML de um evento da NF-e, como cancelamento ou carta de correção, não da nota.";
    case "not-nfe":
      return "O arquivo não é o XML de uma NF-e (NFe ou nfeProc).";
    case "model":
      return "O visualizador lê só a NF-e modelo 55. A NFC-e (modelo 65) não é aceita.";
    case "version":
      return "O visualizador lê só o leiaute 4.00 da NF-e.";
    case "field":
      return `O campo ${error.field ?? "do XML"} está ausente, repetido ou com valor inválido.`;
  }
}
