/**
 * Why a distribution answer was refused, for an operator: the answer is kept, but the worker only
 * records `SOURCE_RESPONSE_INVALID`. This reads the same bytes and returns the header fields of
 * `retDistDFeInt`, the shape around it and the parser's and the XSD's own reasons, never an
 * envelope's content, so it can be printed outside production.
 */
import { NfeError } from "./errors.js";
import { distributionSchemaProblem } from "./schema.js";
import { decodeXml, dom, NFE_NS, serialize } from "./xml.js";

const HEADER = ["tpAmb", "verAplic", "cStat", "xMotivo", "dhResp", "ultNSU", "maxNSU"] as const;
const SOAP_NS = [
  "http://schemas.xmlsoap.org/soap/envelope/",
  "http://www.w3.org/2003/05/soap-envelope",
];
const clip = (text: string, size: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > size ? `${flat.slice(0, size)}…` : flat;
};
// A schema message may quote a docZip's base64; long runs of it say nothing to the operator.
const withoutBlobs = (text: string) => text.replace(/[A-Za-z0-9+/=]{48,}/g, "<base64>");

type Header = Partial<Record<(typeof HEADER)[number], string>>;
export type DistributionDiagnosis = {
  bytes: number;
  decodeError: string | null;
  root: string | null;
  answerCount: number;
  answer: {
    version: string | null;
    children: string[];
    header: Header;
    docZip: { count: number; schemas: string[]; withoutNsu: number };
    schemaProblem: string | null;
  } | null;
  fault: string | null;
  head: string | null;
};

const qualified = (node: Element) =>
  node.namespaceURI === NFE_NS ? node.localName : `{${node.namespaceURI ?? ""}}${node.localName}`;

export function diagnoseDistribution(bytes: Uint8Array): DistributionDiagnosis {
  const empty: DistributionDiagnosis = {
    bytes: bytes.byteLength,
    decodeError: null,
    root: null,
    answerCount: 0,
    answer: null,
    fault: null,
    head: null,
  };
  let document: Document;
  try {
    document = dom(decodeXml(bytes));
  } catch (error) {
    return {
      ...empty,
      decodeError: error instanceof NfeError ? error.code : "XML_UNREADABLE",
      head: clip(new TextDecoder().decode(bytes.slice(0, 400)), 160),
    };
  }
  const root = document.documentElement!;
  const answers = document.getElementsByTagNameNS(NFE_NS, "retDistDFeInt");
  const faults = SOAP_NS.flatMap((ns) => Array.from(document.getElementsByTagNameNS(ns, "Fault")));
  const fault = faults[0] ? clip(faults[0].textContent ?? "", 300) : null;
  const node = answers.length === 1 ? answers[0]! : null;
  if (!node)
    return {
      ...empty,
      root: qualified(root),
      answerCount: answers.length,
      fault,
      head: answers.length ? null : clip(new TextDecoder().decode(bytes.slice(0, 400)), 160),
    };
  const elements: Element[] = [];
  for (let n = node.firstChild; n; n = n.nextSibling)
    if (n.nodeType === 1) elements.push(n as Element);
  const header: Header = {};
  for (const name of HEADER) {
    const found = elements.find((e) => e.namespaceURI === NFE_NS && e.localName === name);
    if (found) header[name] = clip(found.textContent ?? "", 255);
  }
  const docs = Array.from(node.getElementsByTagNameNS(NFE_NS, "docZip"));
  const problem = distributionSchemaProblem(serialize(node));
  return {
    ...empty,
    root: qualified(root),
    answerCount: 1,
    answer: {
      version: node.getAttribute("versao"),
      children: elements.map(qualified),
      header,
      docZip: {
        count: docs.length,
        schemas: [...new Set(docs.map((d) => clip(d.getAttribute("schema") ?? "", 60)))],
        withoutNsu: docs.filter((d) => !d.getAttribute("NSU")).length,
      },
      schemaProblem: problem === null ? null : clip(withoutBlobs(problem), 500),
    },
    fault,
  };
}
