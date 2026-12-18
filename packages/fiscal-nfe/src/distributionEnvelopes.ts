/**
 * The part of a `retDistDFeInt` answer the NF-e and CT-e distributions share (#688): status,
 * `ultNSU`/`maxNSU` and the `docZip` envelopes, with the same limits and checks. Each connector
 * validates the answer against its own XSD before calling this, and passes how to read the event
 * type of an envelope of its namespace.
 */
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { child, children, decodeXml, fail, text, value } from "./xml.js";

export const DISTRIBUTION_LIMITS = {
  response: 2 * 1024 * 1024,
  envelope: 2 * 1024 * 1024,
  expanded: 16 * 1024 * 1024,
  ratio: 200,
  envelopes: 50,
} as const;
/**
 * `eventType` is the `tpEvento` of an event envelope, read without depending on the parser
 * accepting that event (#29); `null` for any other envelope or when the field is missing or out of
 * the `^\d{6}$` format.
 */
export type DistributionEnvelope = {
  nsu: string;
  schema: string;
  xml: Uint8Array;
  sha256: string;
  eventType: string | null;
};
export type DistributionResponse = {
  status: string;
  lastNsu: string | null;
  maxNsu: string | null;
  envelopes: DistributionEnvelope[];
};
export function normalizeNsu(input: string): string {
  if (!/^\d{1,15}$/.test(input)) return fail("DISTRIBUTION_NSU_INVALID");
  return input.padStart(15, "0");
}
/**
 * Reads an answer root already checked against its XSD and environment, in the namespace `ns` of
 * its service. `bounded` is false only for an answer outside the queue (the NF-e `consChNFe`),
 * whose envelopes are not limited by its `ultNSU`.
 */
export function readDistributionAnswer(
  root: Element,
  ns: string,
  eventTypeOf: (xml: string) => string | null,
  bounded: boolean,
): DistributionResponse {
  const last = value(root, "ultNSU", true, ns),
    max = value(root, "maxNSU", true, ns);
  const status = text(root, "cStat", ns);
  const batch = child(root, "loteDistDFeInt", true, ns);
  const docs = batch ? children(batch, "docZip", ns) : [];
  if (docs.length > DISTRIBUTION_LIMITS.envelopes || (status !== "138" && docs.length))
    return fail("DISTRIBUTION_RESPONSE_INVALID");
  if (
    (status === "137" || status === "138") &&
    (!last || !max || (status === "138" && !docs.length))
  )
    return fail("DISTRIBUTION_RESPONSE_INVALID");
  const lastNsu = last ? normalizeNsu(last) : null,
    maxNsu = max ? normalizeNsu(max) : null;
  // Only an answer (137/138) bounds the queue. In a 656, `ultNSU` is the CNPJ's last query
  // (NT 2014.002 §3.11.4.1), and production sends `maxNSU` zeroed with it.
  if ((status === "137" || status === "138") && lastNsu && maxNsu && lastNsu > maxNsu)
    return fail("DISTRIBUTION_RESPONSE_INVALID");
  let expanded = 0;
  const seen = new Set<string>();
  const envelopes = docs.map((node): DistributionEnvelope => {
    const schema = node.getAttribute("schema");
    if (!schema?.trim()) return fail("DISTRIBUTION_RESPONSE_INVALID");
    const nsu = normalizeNsu(node.getAttribute("NSU") ?? "");
    if (seen.has(nsu)) return fail("DISTRIBUTION_DUPLICATE_NSU");
    seen.add(nsu);
    const encoded = (node.textContent ?? "").replace(/\s/g, "");
    if (
      !encoded ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
    )
      return fail("DISTRIBUTION_BASE64_INVALID");
    const compressed = Buffer.from(encoded, "base64");
    let xml: Buffer;
    try {
      xml = gunzipSync(compressed, {
        maxOutputLength: Math.min(
          DISTRIBUTION_LIMITS.envelope,
          compressed.length * DISTRIBUTION_LIMITS.ratio,
          DISTRIBUTION_LIMITS.expanded - expanded,
        ),
      });
    } catch {
      return fail("DISTRIBUTION_EXPANSION_LIMIT_OR_INVALID_GZIP");
    }
    expanded += xml.length;
    const decoded = decodeXml(xml);
    return {
      nsu,
      schema,
      xml,
      sha256: createHash("sha256").update(xml).digest("hex"),
      eventType: eventTypeOf(decoded),
    };
  });
  if (
    envelopes.some(
      (e, i) =>
        (i > 0 && e.nsu <= envelopes[i - 1]!.nsu) ||
        (bounded && lastNsu !== null && e.nsu > lastNsu),
    )
  )
    return fail("DISTRIBUTION_SEQUENCE_INVALID");
  return { status, lastNsu, maxNsu, envelopes };
}
