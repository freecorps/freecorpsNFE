/**
 * Conector da distribuição DF-e de interesse dos atores do CT-e (NT 2015.002 v1.05, #688):
 * montagem do pedido, interpretação da resposta e `distributeCte` com transporte e credencial
 * injetados, como o conector de NF-e (`./distribution`). Subpath próprio
 * (`@freecorps/fiscal-nfe/cte-distribution`), com catálogo próprio (`PL_CTeDistDFe_100`): não
 * carrega o leiaute do CT-e, a assinatura nem a normalização, e não muda o `catalogSha256` que os
 * CT-e importados registram.
 *
 * Diferenças da distribuição de NF-e, todas do XSD e da NT: namespace do CT-e, versão 1.00,
 * `cUFAutor` obrigatório, CNPJ só numérico e nenhuma consulta pela chave (só `distNSU` e
 * `consNSU`).
 */
import {
  XmlBufferInputProvider,
  XmlDocument,
  XsdValidator,
  xmlRegisterInputProvider,
} from "libxml2-wasm";
import { normalizeCnpj } from "@freecorps/fiscal-core";
import schemas from "./cte-distribution/schemas.json" with { type: "json" };
import { child, decodeXml, dom, fail, parseOptions, serialize, text, value } from "./xml.js";
import {
  DISTRIBUTION_LIMITS,
  normalizeNsu,
  readDistributionAnswer,
  type DistributionEnvelope,
  type DistributionResponse,
} from "./distributionEnvelopes.js";

export {
  DISTRIBUTION_LIMITS as CTE_DISTRIBUTION_LIMITS,
  normalizeNsu,
  type DistributionEnvelope,
  type DistributionResponse,
};
/** The CT-e namespace, repeated here so this subpath does not load the CT-e parser. */
const CTE_NS = "http://www.portalfiscal.inf.br/cte";
export const CTE_DISTRIBUTION_VERSION = "cte-distribution/1";
const PACKAGE = "cte-distribution-1.00";
/** "Relação de Serviços Web" of the CT-e portals (production and homologation), 2026-12-11. */
export const CTE_DISTRIBUTION_ENDPOINTS = {
  sandbox: "https://hom1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx",
  production: "https://www1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx",
} as const;
/**
 * `distNSU` reads the queue from a cursor and `consNSU` asks one NSU (NT 2015.002 §2.5 and §2.6).
 * `uf` is the IBGE code of the author's state (`cUFAutor`); the schema lists the valid codes.
 */
export type CteDistributionRequest = {
  cnpj: string;
  uf: string;
  environment: "sandbox" | "production";
  mode?: "distNSU" | "consNSU";
  nsu: string;
};
export type CteDistributionMode = NonNullable<CteDistributionRequest["mode"]>;

// Own base URL and provider: this catalog never resolves an include of another one.
const base = "https://schemas.freecorps.invalid/cte-distribution/";
const catalog: Record<string, string> = { ...schemas };
xmlRegisterInputProvider(
  new XmlBufferInputProvider(
    Object.fromEntries(
      Object.entries(catalog).map(([path, xml]) => [base + path, new TextEncoder().encode(xml)]),
    ),
  ),
);
const validators = new Map<string, XsdValidator>();
function validateCteDistributionSchema(xml: string, root: "distDFeInt" | "retDistDFeInt") {
  const path = `${PACKAGE}/${root}_v1.00.xsd`;
  try {
    let validator = validators.get(path);
    if (!validator) {
      const schema = XmlDocument.fromString(catalog[path]!, { ...parseOptions, url: base + path });
      try {
        validator = XsdValidator.fromDoc(schema);
      } finally {
        schema.dispose();
      }
      validators.set(path, validator);
    }
    const doc = XmlDocument.fromString(xml, parseOptions);
    try {
      validator.validate(doc);
    } finally {
      doc.dispose();
    }
  } catch {
    throw new Error("DISTRIBUTION_SCHEMA_INVALID");
  }
}

export function cteDistributionRequest(input: CteDistributionRequest) {
  const cnpj = normalizeCnpj(input.cnpj);
  // `TCnpj` of this service is `[0-9]{14}`: an alphanumeric CNPJ fails here, before a query.
  if (!cnpj || cnpj !== input.cnpj || !/^\d{14}$/.test(cnpj))
    return fail("DISTRIBUTION_CNPJ_INVALID");
  if (typeof input.uf !== "string" || !/^\d{2}$/.test(input.uf))
    return fail("DISTRIBUTION_UF_INVALID");
  const mode = input.mode ?? "distNSU";
  if (
    !["distNSU", "consNSU"].includes(mode) ||
    !Object.hasOwn(CTE_DISTRIBUTION_ENDPOINTS, input.environment)
  )
    return fail("DISTRIBUTION_REQUEST_INVALID");
  const nsu = normalizeNsu(input.nsu ?? "");
  const field = mode === "distNSU" ? "ultNSU" : "NSU";
  const data = `<distDFeInt xmlns="${CTE_NS}" versao="1.00"><tpAmb>${input.environment === "production" ? "1" : "2"}</tpAmb><cUFAutor>${input.uf}</cUFAutor><CNPJ>${cnpj}</CNPJ><${mode}><${field}>${nsu}</${field}></${mode}></distDFeInt>`;
  // The schema also refuses a state code outside the IBGE list.
  validateCteDistributionSchema(data, "distDFeInt");
  // Method `cteDistDFeInteresse` (NT 2015.002 §2), in the WSDL namespace of the service, as the
  // NF-e connector does with its own. The WSDL only opens with mTLS: the first real query checks it
  // (#690).
  const service = "http://www.portalfiscal.inf.br/cte/wsdl/CTeDistribuicaoDFe";
  return {
    url: CTE_DISTRIBUTION_ENDPOINTS[input.environment],
    headers: {
      "Content-Type": "text/xml; charset=utf-8",
      SOAPAction: `"${service}/cteDistDFeInteresse"`,
    },
    body: `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><cteDistDFeInteresse xmlns="${service}"><cteDadosMsg>${data}</cteDadosMsg></cteDistDFeInteresse></soap:Body></soap:Envelope>`,
  };
}
/**
 * Interpretation has no cursor, clock, retry policy or implicit network access. Both modes are in
 * the queue: every envelope sits at or below the answer's `ultNSU`.
 */
export function parseCteDistribution(
  bytes: Uint8Array,
  environment: CteDistributionRequest["environment"],
): DistributionResponse {
  if (bytes.byteLength > DISTRIBUTION_LIMITS.response) return fail("DISTRIBUTION_RESPONSE_LIMIT");
  const document = dom(decodeXml(bytes));
  const nodes = document.getElementsByTagNameNS(CTE_NS, "retDistDFeInt");
  if (nodes.length !== 1) return fail("DISTRIBUTION_RESPONSE_INVALID");
  const root = nodes[0]!;
  validateCteDistributionSchema(serialize(root), "retDistDFeInt");
  if (text(root, "tpAmb", CTE_NS) !== (environment === "production" ? "1" : "2"))
    return fail("DISTRIBUTION_ENVIRONMENT_MISMATCH");
  return readDistributionAnswer(root, CTE_NS, cteEnvelopeEventType, true);
}
// Root of an event envelope, after the optional declaration and comments; only these are parsed
// again (see `envelopeEventType` of the NF-e connector).
const EVENT_ROOT =
  /^﻿?\s*(?:<\?xml[^?]*\?>\s*)?(?:<!--(?:[^-]|-(?!->))*-->\s*)*<(?:[\w.-]+:)?procEventoCTe[\s/>]/;
/**
 * Shallow read of the `tpEvento` of a `procEventoCTe` envelope (CT-e and CT-e OS events). It never
 * fails the answer: any other envelope, an unknown layout or a malformed field is `null`.
 */
export function cteEnvelopeEventType(xml: string): string | null {
  if (!EVENT_ROOT.test(xml)) return null;
  try {
    const root = dom(xml).documentElement!;
    if (root.namespaceURI !== CTE_NS || root.localName !== "procEventoCTe") return null;
    const event = child(root, "eventoCTe", true, CTE_NS);
    const info = event ? child(event, "infEvento", true, CTE_NS) : null;
    const type = info ? value(info, "tpEvento", true, CTE_NS) : null;
    return type && /^\d{6}$/.test(type) ? type : null;
  } catch {
    return null;
  }
}
/** Credentials are opaque to the connector and live only in the caller's transport. */
export async function distributeCte<Credential>(
  input: CteDistributionRequest & {
    credential: Credential;
    transport: (
      request: ReturnType<typeof cteDistributionRequest>,
      credential: Credential,
    ) => Promise<Uint8Array>;
  },
) {
  const raw = await input.transport(cteDistributionRequest(input), input.credential);
  return { raw, ...parseCteDistribution(raw, input.environment) };
}
