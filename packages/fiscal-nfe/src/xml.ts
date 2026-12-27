import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { XmlDocument, ParseOption } from "libxml2-wasm";
import { scanMarkup } from "@freecorps/fiscal-core";

export const NFE_NS = "http://www.portalfiscal.inf.br/nfe";
export const DS_NS = "http://www.w3.org/2000/09/xmldsig#";
import { LIMITS, fail } from "./errors.js";
export { LIMITS, NfeError, fail } from "./errors.js";
export const parseOptions = {
  option:
    ParseOption.XML_PARSE_NO_XXE |
    ParseOption.XML_PARSE_NONET |
    ParseOption.XML_PARSE_NO_SYS_CATALOG |
    ParseOption.XML_PARSE_NOERROR |
    ParseOption.XML_PARSE_NOWARNING,
};
export function decodeXml(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) return fail("XML_INPUT_INVALID");
  if (bytes.byteLength > LIMITS.bytes) return fail("XML_TOO_LARGE");
  let xml: string;
  try {
    xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("XML_ENCODING_INVALID");
  }
  return checkXml(xml);
}
/**
 * Every check of `decodeXml` that reads the text, without the byte limit. The limit applies to the
 * bytes received; XML re-serialized in memory from them (the signed reference) can grow, up to about
 * six times when every character becomes an entity (`"` as `&quot;`). The depth and node limits
 * below still bound its structure.
 */
export function checkXml(xml: string): string {
  const encoding = /^\s*<\?xml\b[^?]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(xml)?.[1];
  if (encoding && !/^utf-8$/i.test(encoding)) return fail("XML_ENCODING_UNSUPPORTED");
  const scan = scanMarkup(xml, { ...LIMITS, refuseInstructions: true });
  if (scan === "declaration") return fail("XML_UNSAFE");
  if (scan === "instruction") return fail("XML_PROCESSING_INSTRUCTION_UNSUPPORTED");
  if (scan === "malformed") return fail("XML_MALFORMED");
  if (scan === "limit") return fail("XML_LIMIT_EXCEEDED");
  let doc: XmlDocument | undefined;
  try {
    doc = XmlDocument.fromString(xml, parseOptions);
  } catch {
    return fail("XML_MALFORMED");
  } finally {
    doc?.dispose();
  }
  return xml;
}
export function dom(xml: string): Document {
  let bad = false;
  const doc = new DOMParser({
    errorHandler: {
      warning: () => {
        bad = true;
      },
      error: () => {
        bad = true;
      },
      fatalError: () => {
        bad = true;
      },
    },
  }).parseFromString(xml, "application/xml");
  if (bad || !doc.documentElement) return fail("XML_MALFORMED");
  return doc;
}
export function children(node: Element, local?: string, ns = NFE_NS): Element[] {
  const found: Element[] = [];
  for (let n = node.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;
    const element = n as Element;
    if (element.namespaceURI === ns && (!local || element.localName === local)) found.push(element);
  }
  return found;
}
export function child(node: Element, local: string, optional = false, ns = NFE_NS): Element | null {
  const found = children(node, local, ns);
  if (found.length > 1 || (!optional && !found.length)) return fail("XML_FIELD_INVALID", local);
  return found[0] ?? null;
}
export function required(node: Element, local: string, ns = NFE_NS): Element {
  return child(node, local, false, ns)!;
}
export function value(node: Element, local: string, optional = false, ns = NFE_NS): string | null {
  const found = child(node, local, optional, ns);
  if (!found) return null;
  for (let n = found.firstChild; n; n = n.nextSibling)
    if (n.nodeType === 1) return fail("XML_FIELD_INVALID", local);
  const text = found.textContent ?? "";
  if (!text || text.length > 10_000) return fail("XML_FIELD_INVALID", local);
  return text;
}
export function text(node: Element, local: string, ns = NFE_NS): string {
  return value(node, local, false, ns)!;
}
/** A real day and hour of an ISO date-time: `Date.parse` alone rolls 02-31 and hour 24 over. */
export function realDateTime(value: string): boolean {
  if (!Number.isFinite(Date.parse(value)) || value.slice(11, 13) === "24") return false;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const calendar = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() + 1 === month &&
    calendar.getUTCDate() === day
  );
}
/** A date-time with its zone and a real calendar day, kept as declared; `name` is the refused field. */
export function dateTime(result: string, name: string): string {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(result) ||
    !realDateTime(result)
  )
    return fail("XML_FIELD_INVALID", name);
  return result;
}
export function serialize(node: Node): string {
  return new XMLSerializer().serializeToString(node);
}
/** checkXml já limitou a profundidade. Inclua a raiz, a assinatura e os
 * elementos de outros namespaces na mesma verificação global de IDs. */
export function inspectXmlTree(root: Element, namespace: string): Set<string> {
  const seen = new Set<string>();
  const unsupported = new Set<string>();
  function visit(node: Element) {
    if (node.namespaceURI !== namespace && node.namespaceURI !== DS_NS)
      unsupported.add("foreign-namespace");
    for (let i = 0; i < node.attributes.length; i++) {
      const attribute = node.attributes[i]!;
      if (attribute.localName?.toLowerCase() !== "id") continue;
      if (!attribute.value || seen.has(attribute.value)) return fail("XML_DUPLICATE_ID");
      seen.add(attribute.value);
    }
    for (let child = node.firstChild; child; child = child.nextSibling)
      if (child.nodeType === 1) visit(child as Element);
  }
  visit(root);
  return unsupported;
}
