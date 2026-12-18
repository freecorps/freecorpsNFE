/**
 * Why a distribution answer was refused, for an operator: the answer is kept, but the worker only
 * records `SOURCE_RESPONSE_INVALID`. This reads the same bytes and says what shape they have. The
 * result is printed outside production, so nothing the answer wrote leaves as it came: element
 * names and schemas only from closed lists, a field only in its known format (otherwise only its
 * size), `xMotivo` only as its size (`cStat` says the reason), the XSD's reason with element and
 * facet names from the same lists and every quoted value dropped, and never an envelope.
 */
import { NfeError } from "./errors.js";
import { distributionSchemaProblem } from "./schema.js";
import { decodeXml, dom, NFE_NS, serialize } from "./xml.js";

const FORMATS = {
  tpAmb: /^[12]$/,
  verAplic: /^[A-Za-z_]{0,8}\d{1,2}(?:\.\d{1,2}){1,3}$/,
  cStat: /^\d{3}$/,
  dhResp: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  ultNSU: /^\d{15}$/,
  maxNSU: /^\d{15}$/,
} as const;
const SOAP_NS = [
  "http://schemas.xmlsoap.org/soap/envelope/",
  "http://www.w3.org/2003/05/soap-envelope",
];
const ELEMENTS = new Set([
  "retDistDFeInt",
  ...Object.keys(FORMATS),
  "xMotivo",
  "loteDistDFeInt",
  "docZip",
]);
const SOAP_ELEMENTS = new Set(["Envelope", "Header", "Body", "Fault"]);
const FACETS = new Set([
  "pattern",
  "length",
  "minLength",
  "maxLength",
  "enumeration",
  "minInclusive",
  "maxInclusive",
  "totalDigits",
  "fractionDigits",
  "whiteSpace",
]);
const SCHEMA = /^(?:resNFe|procNFe|resEvento|procEventoNFe)_v\d\.\d{2}\.xsd$/;

type Field = string | { unexpected: number };
const known = (text: string, format: RegExp): Field =>
  format.test(text) ? text : { unexpected: text.length };
const name = (ns: string | null, local: string | null) =>
  ns === NFE_NS && local && ELEMENTS.has(local)
    ? local
    : ns && SOAP_NS.includes(ns) && local && SOAP_ELEMENTS.has(local)
      ? `soap:${local}`
      : "<outro>";
/**
 * The validator names elements and facets and quotes values: only the names from the lists stay,
 * every other quoted text becomes '…', and so does a `{ns}name` it writes without quotes.
 */
const schemaReason = (text: string) =>
  text
    .replace(/'([^']*)'/g, (_, quoted: string) => {
      const element = /^\{([^}]*)\}(.*)$/.exec(quoted);
      if (element) return `'${name(element[1]!, element[2]!)}'`;
      return FACETS.has(quoted) ? `'${quoted}'` : "'…'";
    })
    .replace(/\{([^}\s]*)\}([\w.-]+)/g, (_, ns: string, local: string) => name(ns, local))
    .replace(/\d{6,}/g, "<dígitos>")
    .replace(/[A-Za-z0-9+/=]{24,}/g, "<token>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);

export type DistributionDiagnosis = {
  bytes: number;
  decodeError: string | null;
  root: string | null;
  answerCount: number;
  soapFault: boolean;
  answer: {
    version: Field | null;
    children: string[];
    header: Partial<Record<keyof typeof FORMATS, Field>>;
    xMotivo: { length: number } | null;
    docZip: { count: number; schemas: Field[]; withoutNsu: number };
    schemaProblem: string | null;
  } | null;
};

const qualified = (node: Element) => name(node.namespaceURI, node.localName);

export function diagnoseDistribution(bytes: Uint8Array): DistributionDiagnosis {
  const empty: DistributionDiagnosis = {
    bytes: bytes.byteLength,
    decodeError: null,
    root: null,
    answerCount: 0,
    soapFault: false,
    answer: null,
  };
  let document: Document;
  try {
    document = dom(decodeXml(bytes));
  } catch (error) {
    return { ...empty, decodeError: error instanceof NfeError ? error.code : "XML_UNREADABLE" };
  }
  const answers = document.getElementsByTagNameNS(NFE_NS, "retDistDFeInt");
  const base = {
    ...empty,
    root: qualified(document.documentElement!),
    answerCount: answers.length,
    soapFault: SOAP_NS.some((ns) => document.getElementsByTagNameNS(ns, "Fault").length > 0),
  };
  if (answers.length !== 1) return base;
  const node = answers[0]!;
  const elements: Element[] = [];
  for (let n = node.firstChild; n; n = n.nextSibling)
    if (n.nodeType === 1) elements.push(n as Element);
  // Only a leaf counts as a header field: nested markup is not echoed through `textContent`.
  const leaf = (name: string) => {
    const found = elements.find((e) => e.namespaceURI === NFE_NS && e.localName === name);
    if (!found) return null;
    for (let n = found.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) return "";
    return found.textContent ?? "";
  };
  const header: Partial<Record<keyof typeof FORMATS, Field>> = {};
  for (const [name, format] of Object.entries(FORMATS) as [keyof typeof FORMATS, RegExp][]) {
    const text = leaf(name);
    if (text !== null) header[name] = known(text, format);
  }
  const motive = leaf("xMotivo");
  const docs = Array.from(node.getElementsByTagNameNS(NFE_NS, "docZip"));
  const problem = distributionSchemaProblem(serialize(node));
  const version = node.getAttribute("versao");
  return {
    ...base,
    answer: {
      version: version === null ? null : known(version, /^\d\.\d{2}$/),
      children: elements.map(qualified),
      header,
      xMotivo: motive === null ? null : { length: motive.length },
      docZip: {
        count: docs.length,
        schemas: [...new Set(docs.map((d) => d.getAttribute("schema") ?? ""))].map((schema) =>
          known(schema, SCHEMA),
        ),
        withoutNsu: docs.filter((d) => !d.getAttribute("NSU")).length,
      },
      schemaProblem: problem === null ? null : schemaReason(problem),
    },
  };
}
