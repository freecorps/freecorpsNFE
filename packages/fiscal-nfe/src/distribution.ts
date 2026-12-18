/**
 * Conector de distribuição DF-e: montagem do pedido, interpretação da resposta e `distribute` com
 * transporte e credencial injetados. Subpath próprio (`@freecorps/fiscal-nfe/distribution`) para
 * que a captura carregue só o XML protegido e o XSD, sem a verificação de assinatura (xml-crypto)
 * nem a normalização de `processNfe`. A entrada principal continua reexportando tudo.
 */
import { normalizeCnpj, validateAccessKey } from "@freecorps/fiscal-core";
import { child, children, decodeXml, dom, fail, NFE_NS, serialize, text, value } from "./xml.js";
import { validateDistributionSchema } from "./schema.js";
import {
  DISTRIBUTION_LIMITS,
  normalizeNsu,
  readDistributionAnswer,
  type DistributionEnvelope,
  type DistributionResponse,
} from "./distributionEnvelopes.js";

export { DISTRIBUTION_LIMITS, normalizeNsu, type DistributionEnvelope, type DistributionResponse };
export { diagnoseDistribution, type DistributionDiagnosis } from "./distributionDiagnosis.js";
export { NfeError } from "./errors.js";
export const DISTRIBUTION_VERSION = "nfe-distribution/1";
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
 * The Ambiente Nacional leaves `ultNSU` and `maxNSU` out of a rejection: a `consChNFe` 217 of
 * production came with neither (#550), and the XSD requires both. Without the two, the copy that
 * the XSD reads gets zeroed ones, so every other field is still checked; the answer itself is not
 * changed, and `readDistributionAnswer` still refuses a 137 or 138 that lacks them.
 */
function withNsuForSchema(root: Element): string {
  const has = (local: string) => children(root, local).length > 0;
  if (has("ultNSU") || has("maxNSU")) return serialize(root);
  const copy = root.cloneNode(true) as Element;
  const before = children(copy, "loteDistDFeInt")[0] ?? null;
  for (const local of ["ultNSU", "maxNSU"]) {
    const field = copy.ownerDocument!.createElementNS(NFE_NS, local);
    field.appendChild(copy.ownerDocument!.createTextNode("0".repeat(15)));
    copy.insertBefore(field, before);
  }
  return serialize(copy);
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
  validateDistributionSchema(withNsuForSchema(root), "retDistDFeInt");
  if (text(root, "tpAmb") !== (environment === "production" ? "1" : "2"))
    return fail("DISTRIBUTION_ENVIRONMENT_MISMATCH");
  return readDistributionAnswer(root, NFE_NS, envelopeEventType, mode !== "consChNFe");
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
