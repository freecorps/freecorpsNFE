/**
 * Conector de distribuição DF-e: montagem do pedido, interpretação da resposta e `distribute` com
 * transporte e credencial injetados. Subpath próprio (`@freecorps/fiscal-nfe/distribution`) para
 * que a captura carregue só o XML protegido e o XSD, sem a verificação de assinatura (xml-crypto)
 * nem a normalização de `processNfe`. A entrada principal continua reexportando tudo.
 */
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { normalizeCnpj, validateAccessKey } from "@freecorps/fiscal-core";
import { child, children, decodeXml, dom, fail, NFE_NS, serialize, text, value } from "./xml.js";
import { validateDistributionSchema } from "./schema.js";

export const DISTRIBUTION_VERSION = "nfe-distribution/1";
export const DISTRIBUTION_LIMITS = {
  response: 2 * 1024 * 1024,
  envelope: 2 * 1024 * 1024,
  expanded: 16 * 1024 * 1024,
  ratio: 200,
  envelopes: 50,
} as const;
export const DISTRIBUTION_ENDPOINTS = {
  sandbox: "https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx",
  production: "https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx",
} as const;
/**
 * `distNSU` reads the queue from a cursor and `consNSU` asks one NSU; `consChNFe` asks one NF-e by
 * its access key (NT 2014.002 §3.6), outside the queue: its answer moves no cursor.
 */
export type DistributionRequest = {
  cnpj: string;
  environment: "sandbox" | "production";
} & (
  | { mode?: "distNSU" | "consNSU"; nsu: string; accessKey?: never }
  | { mode: "consChNFe"; accessKey: string; nsu?: never }
);
export type DistributionMode = NonNullable<DistributionRequest["mode"]>;
/**
 * `eventType` is the `tpEvento` of a `resEvento` or `procEventoNFe` envelope, read without
 * depending on the parser accepting that event (#29); `null` for any other envelope or when the
 * field is missing or out of the `^\d{6}$` format.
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
export function distributionRequest(input: DistributionRequest) {
  const cnpj = normalizeCnpj(input.cnpj);
  if (!cnpj || cnpj !== input.cnpj) return fail("DISTRIBUTION_CNPJ_INVALID");
  const mode = input.mode ?? "distNSU";
  if (
    !["distNSU", "consNSU", "consChNFe"].includes(mode) ||
    !Object.hasOwn(DISTRIBUTION_ENDPOINTS, input.environment)
  )
    return fail("DISTRIBUTION_REQUEST_INVALID");
  let query: string;
  if (mode === "consChNFe") {
    // The XSD only checks the characters; the key's own rules (check digit, model 55, issuer) fail
    // here, before a query that would spend the hourly limit the NT shares with `consNSU`.
    const key = typeof input.accessKey === "string" ? validateAccessKey(input.accessKey) : null;
    if (!key?.ok) return fail("DISTRIBUTION_ACCESS_KEY_INVALID");
    query = `<consChNFe><chNFe>${key.key}</chNFe></consChNFe>`;
  } else {
    const nsu = normalizeNsu(input.nsu ?? "");
    const field = mode === "distNSU" ? "ultNSU" : "NSU";
    query = `<${mode}><${field}>${nsu}</${field}></${mode}>`;
  }
  const data = `<distDFeInt xmlns="${NFE_NS}" versao="1.01"><tpAmb>${input.environment === "production" ? "1" : "2"}</tpAmb><CNPJ>${cnpj}</CNPJ>${query}</distDFeInt>`;
  validateDistributionSchema(data, "distDFeInt");
  const service = "http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe";
  return {
    url: DISTRIBUTION_ENDPOINTS[input.environment],
    headers: {
      "Content-Type": "text/xml; charset=utf-8",
      SOAPAction: `"${service}/nfeDistDFeInteresse"`,
    },
    body: `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><nfeDistDFeInteresse xmlns="${service}"><nfeDadosMsg>${data}</nfeDadosMsg></nfeDistDFeInteresse></soap:Body></soap:Envelope>`,
  };
}
/**
 * Interpretation has no cursor, clock, retry policy or implicit network access. In the queue modes
 * every envelope sits at or below the answer's `ultNSU`; a `consChNFe` answer is outside the queue,
 * so that bound does not apply and its `ultNSU`/`maxNSU` are no cursor for the caller.
 */
export function parseDistribution(
  bytes: Uint8Array,
  environment: DistributionRequest["environment"],
  mode: DistributionMode = "distNSU",
): DistributionResponse {
  if (bytes.byteLength > DISTRIBUTION_LIMITS.response) return fail("DISTRIBUTION_RESPONSE_LIMIT");
  const document = dom(decodeXml(bytes));
  const nodes = document.getElementsByTagNameNS(NFE_NS, "retDistDFeInt");
  if (nodes.length !== 1) return fail("DISTRIBUTION_RESPONSE_INVALID");
  const root = nodes[0]!;
  validateDistributionSchema(serialize(root), "retDistDFeInt");
  if (text(root, "tpAmb") !== (environment === "production" ? "1" : "2"))
    return fail("DISTRIBUTION_ENVIRONMENT_MISMATCH");
  const last = value(root, "ultNSU", true),
    max = value(root, "maxNSU", true);
  const status = text(root, "cStat");
  const batch = child(root, "loteDistDFeInt", true);
  const docs = batch ? children(batch, "docZip") : [];
  if (docs.length > DISTRIBUTION_LIMITS.envelopes || (status !== "138" && docs.length))
    return fail("DISTRIBUTION_RESPONSE_INVALID");
  if (
    (status === "137" || status === "138") &&
    (!last || !max || (status === "138" && !docs.length))
  )
    return fail("DISTRIBUTION_RESPONSE_INVALID");
  const lastNsu = last ? normalizeNsu(last) : null,
    maxNsu = max ? normalizeNsu(max) : null;
  if (lastNsu && maxNsu && lastNsu > maxNsu) return fail("DISTRIBUTION_RESPONSE_INVALID");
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
      eventType: envelopeEventType(decoded),
    };
  });
  if (
    envelopes.some(
      (e, i) =>
        (i > 0 && e.nsu <= envelopes[i - 1]!.nsu) ||
        (mode !== "consChNFe" && lastNsu !== null && e.nsu > lastNsu),
    )
  )
    return fail("DISTRIBUTION_SEQUENCE_INVALID");
  return { status, lastNsu, maxNsu, envelopes };
}
// Root of an event envelope, after the optional declaration and comments. Only these are parsed
// again, so a 2 MiB `procNFe` does not pay a second DOM to answer `null`. A comment body cannot
// contain `-->`, so each comment has one match and the pattern does not backtrack across them.
const EVENT_ROOT =
  /^\uFEFF?\s*(?:<\?xml[^?]*\?>\s*)?(?:<!--(?:[^-]|-(?!->))*-->\s*)*<(?:[\w.-]+:)?(?:resEvento|procEventoNFe)[\s/>]/;
/**
 * Shallow read of the event type of an envelope already checked by `decodeXml`. It never fails the
 * answer: an unknown or malformed field is just `null`, and the envelope keeps its own processing.
 */
export function envelopeEventType(xml: string): string | null {
  if (!EVENT_ROOT.test(xml)) return null;
  try {
    const root = dom(xml).documentElement!;
    if (root.namespaceURI !== NFE_NS) return null;
    let holder: Element | null = null;
    if (root.localName === "resEvento") holder = root;
    else if (root.localName === "procEventoNFe") {
      const event = child(root, "evento", true);
      holder = event ? child(event, "infEvento", true) : null;
    }
    const type = holder ? value(holder, "tpEvento", true) : null;
    return type && /^\d{6}$/.test(type) ? type : null;
  } catch {
    return null;
  }
}
/**
 * The access key an envelope is about, read shallowly so the caller of a `consChNFe` can check
 * every envelope against the key it asked for (#548): `chNFe` of a `resNFe` or `resEvento`; in a
 * `nfeProc`, the `infNFe` `Id` and the `chNFe` of its protocol; in a `procEventoNFe`, the `chNFe`
 * of the event and of its return. When a document carries the key more than once, every copy must
 * agree. Any other root, a missing key or a disagreement is `null`, never an error: the caller
 * refuses what it cannot confirm.
 */
export function envelopeAccessKey(xml: Uint8Array): string | null {
  try {
    const root = dom(decodeXml(xml)).documentElement!;
    if (root.namespaceURI !== NFE_NS) return null;
    const keys: (string | null)[] = [];
    const field = (node: Element | null, local: string) =>
      keys.push(node ? value(node, local, true) : null);
    if (root.localName === "resNFe" || root.localName === "resEvento") field(root, "chNFe");
    else if (root.localName === "nfeProc") {
      const info = child(child(root, "NFe")!, "infNFe");
      const id = info!.getAttribute("Id") ?? "";
      keys.push(id.startsWith("NFe") ? id.slice(3) : null);
      field(child(child(root, "protNFe")!, "infProt"), "chNFe");
    } else if (root.localName === "procEventoNFe") {
      field(child(child(root, "evento")!, "infEvento"), "chNFe");
      const answer = child(root, "retEvento", true);
      if (answer) field(child(answer, "infEvento"), "chNFe");
    } else return null;
    const first = keys[0];
    return first && keys.every((key) => key === first) ? first : null;
  } catch {
    return null;
  }
}
/** Credentials are opaque to the connector and live only in the caller's transport. */
export async function distribute<Credential>(
  input: DistributionRequest & {
    credential: Credential;
    transport: (
      request: ReturnType<typeof distributionRequest>,
      credential: Credential,
    ) => Promise<Uint8Array>;
  },
) {
  const raw = await input.transport(distributionRequest(input), input.credential);
  return { raw, ...parseDistribution(raw, input.environment, input.mode) };
}
