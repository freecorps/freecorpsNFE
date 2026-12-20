/**
 * Why a distribution answer was refused, for an operator: the answer is kept, but the worker only
 * records `SOURCE_RESPONSE_INVALID`. This reads the same bytes and says what shape they have. The
 * result is printed outside production, so nothing the answer wrote leaves as it came: element
 * names and schemas only from closed lists, a field only in its known format (otherwise only its
 * size), `xMotivo` only as its size and a class from a closed list (the 656 has several causes
 * that `cStat` does not tell apart), the XSD's reasons as rules of a closed list (its free text
 * quotes values), and never an envelope.
 */
import { NfeError } from "./errors.js";
import { distributionSchemaProblem } from "./schema.js";
import { decodeXml, dom, NFE_NS, serialize } from "./xml.js";

const FORMATS = {
  tpAmb: /^[12]$/,
  verAplic: /^\d{1,2}(?:\.\d{1,2}){1,3}$/,
  cStat: /^\d{3}$/,
  // At most milliseconds: longer digit runs could carry a key or a CNPJ out.
  dhResp: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/,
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

/**
 * Causes of an `xMotivo` the operator needs, first match wins. Only the class name leaves, never
 * the text: a phrase found inside an otherwise unknown text still names the class, and anything
 * else the text carries stays behind. The 656 phrases are those of NT 2014.002 §3.11.4.
 */
const MOTIVES = [
  ["consumo_indevido_ultnsu", ["consumo indevido", "ultnsu"]],
  ["consumo_indevido_limite", ["consumo indevido", "limite"]],
  ["consumo_indevido", ["consumo indevido"]],
  ["nenhum_documento", ["nenhum documento localizado"]],
  ["documento_localizado", ["documento localizado"]],
] as const;
type MotiveClass = (typeof MOTIVES)[number][0];
const motiveClass = (text: string): MotiveClass | null => {
  const plain = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
  return MOTIVES.find(([, phrases]) => phrases.every((p) => plain.includes(p)))?.[0] ?? null;
};

type Field = string | { unexpected: number };
const known = (text: string, format: RegExp): Field =>
  format.test(text) ? text : { unexpected: text.length };
const name = (ns: string | null, local: string | null) =>
  ns === NFE_NS && local && ELEMENTS.has(local)
    ? local
    : ns && SOAP_NS.includes(ns) && local && SOAP_ELEMENTS.has(local)
      ? `soap:${local}`
      : "<outro>";
const RULES = [
  ["missing", "Missing child element"],
  ["not_expected", "This element is not expected"],
  ["facet", "[facet '"],
  ["atomic_type", "is not a valid value of the atomic type"],
  ["not_in_set", "is not an element of the set"],
  ["text_not_allowed", "Character content other than whitespace is not allowed"],
  ["attribute", "attribute '"],
] as const;
type Rule = (typeof RULES)[number][0] | "other";
type SchemaProblem = { element: string; rule: Rule; facet?: string; expected?: string[] };
const KNOWN = [...ELEMENTS].map((local) => `{${NFE_NS}}${local}`);
/**
 * The validator's message quotes values, and libxml does not escape an apostrophe inside them, so
 * no part of its free text is returned: each error becomes the element, rule and facet from the
 * lists above, and the expected elements only when they are names we know.
 */
function schemaProblems(text: string): SchemaProblem[] {
  return text
    .split(/(?=Element ')/)
    .filter((part) => part.startsWith("Element '"))
    .slice(0, 5)
    .map((part) => {
      const element = KNOWN.find((full) => part.startsWith(`Element '${full}'`));
      const rule = RULES.find(([, phrase]) => part.includes(phrase))?.[0] ?? "other";
      const facet = [...FACETS].find((f) => part.includes(`[facet '${f}']`));
      const after = part.split("Expected is")[1] ?? "";
      const expected = KNOWN.filter((full) => after.includes(full));
      return {
        element: element ? element.slice(NFE_NS.length + 2) : "<outro>",
        rule,
        ...(facet ? { facet } : {}),
        ...(expected.length
          ? { expected: expected.map((full) => full.slice(NFE_NS.length + 2)) }
          : {}),
      };
    });
}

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
    xMotivo: { length: number; class: MotiveClass | null } | null;
    docZip: { count: number; schemas: Field[]; withoutNsu: number };
    schemaProblems: SchemaProblem[] | null;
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
      xMotivo: motive === null ? null : { length: motive.length, class: motiveClass(motive) },
      docZip: {
        count: docs.length,
        schemas: [...new Set(docs.map((d) => d.getAttribute("schema") ?? ""))].map((schema) =>
          known(schema, SCHEMA),
        ),
        withoutNsu: docs.filter((d) => !d.getAttribute("NSU")).length,
      },
      schemaProblems: problem === null ? null : schemaProblems(problem),
    },
  };
}
