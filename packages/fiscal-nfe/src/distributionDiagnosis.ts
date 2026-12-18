/**
 * Why a distribution answer was refused, for an operator: the answer is kept, but the worker only
 * records `SOURCE_RESPONSE_INVALID`. This reads the same bytes and says what shape they have. The
 * result is printed outside production, so no text of the answer leaves as it came: a field is
 * returned only in its known format (otherwise only its size), `xMotivo` without digit runs or
 * long tokens, the XSD's reason without the values it quotes, and never an envelope.
 */
import { NfeError } from "./errors.js";
import { distributionSchemaProblem } from "./schema.js";
import { decodeXml, dom, NFE_NS, serialize } from "./xml.js";

const FORMATS = {
  tpAmb: /^[12]$/,
  verAplic: /^[\w.-]{1,20}$/,
  cStat: /^\d{3}$/,
  dhResp: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  ultNSU: /^\d{15}$/,
  maxNSU: /^\d{15}$/,
} as const;
const SOAP_NS = [
  "http://schemas.xmlsoap.org/soap/envelope/",
  "http://www.w3.org/2003/05/soap-envelope",
];
const NAME = /^[A-Za-z][\w.-]{0,59}$/;

type Field = string | { unexpected: number };
const known = (text: string, format: RegExp): Field =>
  format.test(text) ? text : { unexpected: text.length };
/** Words only: a key, CNPJ or base64 quoted in the reason becomes a marker. */
const reason = (text: string) =>
  text
    .replace(/\d{6,}/g, "<dígitos>")
    .replace(/[A-Za-z0-9+/=]{24,}/g, "<token>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
/** The validator names the element and the rule; the values it quotes are dropped. */
const schemaReason = (text: string) =>
  text
    .replace(/'([^']*)'/g, (_, quoted: string) =>
      /^\{[^}]*\}[A-Za-z]\w*$/.test(quoted) || /^[A-Za-z]{1,20}$/.test(quoted)
        ? `'${quoted}'`
        : "'…'",
    )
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
    xMotivo: string | null;
    docZip: { count: number; schemas: Field[]; withoutNsu: number };
    schemaProblem: string | null;
  } | null;
};

const qualified = (node: Element) => {
  const local = NAME.test(node.localName ?? "") ? node.localName! : "…";
  return node.namespaceURI === NFE_NS ? local : `{${node.namespaceURI ?? ""}}${local}`;
};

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
      xMotivo: motive === null ? null : reason(motive),
      docZip: {
        count: docs.length,
        schemas: [...new Set(docs.map((d) => d.getAttribute("schema") ?? ""))].map((schema) =>
          known(schema, /^[A-Za-z]\w{0,30}_v\d\.\d{2}\.xsd$/),
        ),
        withoutNsu: docs.filter((d) => !d.getAttribute("NSU")).length,
      },
      schemaProblem: problem === null ? null : schemaReason(problem),
    },
  };
}
