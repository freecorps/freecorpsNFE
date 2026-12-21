import {
  XmlBufferInputProvider,
  XmlDocument,
  XsdValidator,
  xmlRegisterInputProvider,
} from "libxml2-wasm";
import type { CheckResult } from "@freecorps/fiscal-core";
import schemas from "./schemas.json" with { type: "json" };
import { child, dom, NFE_NS, NfeError, parseOptions, required, serialize, value } from "./xml.js";
import type { ParsedNfe } from "./types.js";
import { eventSchemaPackage } from "./parser.js";

const base = "https://schemas.freecorps.invalid/";
const catalog: Record<string, string> = { ...schemas };
const provider = new XmlBufferInputProvider(
  Object.fromEntries(
    Object.entries(catalog).map(([path, xml]) => [base + path, new TextEncoder().encode(xml)]),
  ),
);
xmlRegisterInputProvider(provider);

// Compilado uma vez por esquema e processo, como em fiscal-nfse; o catálogo é
// imutável. Compilar o XSD custava mais que validar o documento.
const validators = new Map<string, XsdValidator>();
function validatorFor(schemaText: string, path: string): XsdValidator {
  let validator = validators.get(path);
  if (!validator) {
    const schema = XmlDocument.fromString(schemaText, { ...parseOptions, url: base + path });
    try {
      validator = XsdValidator.fromDoc(schema);
    } finally {
      schema.dispose();
    }
    validators.set(path, validator);
  }
  return validator;
}

function validate(xml: string, schemaText: string, path: string): void {
  const validator = validatorFor(schemaText, path);
  const doc = XmlDocument.fromString(xml, parseOptions);
  try {
    validator.validate(doc);
  } finally {
    doc.dispose();
  }
}
export function validateSchema(xml: string, parsed: ParsedNfe, root: Element): CheckResult {
  const spec = parsed.metadata.versions.schema!;
  let path: string, schemaText: string;
  if (spec.id === "NFe" || spec.id === "nfeProc") {
    path = "nfe-4.00-010i/" + (spec.id === "NFe" ? "nfe_v4.00.xsd" : "procNFe_v4.00.xsd");
    schemaText = catalog[path]!;
  } else if (spec.id === "evento" || spec.id === "procEventoNFe") {
    path =
      "events-1.00-alphanumeric/" +
      (spec.id === "evento" ? "evento_v1.00.xsd" : "procEventoNFe_v1.00.xsd");
    schemaText = catalog[path]!;
  } else {
    path = spec.package + "/" + spec.id + "_v" + spec.version + ".xsd";
    schemaText = catalog[path]!;
  }
  if (!schemaText) return { status: "unsupported", code: "XML_SCHEMA_UNSUPPORTED" };
  try {
    validate(xml, schemaText, path);
    if (parsed.document.kind === "event") {
      const type = parsed.document.type;
      const event = child(root, "evento", true) ?? root;
      const detail = required(required(event, "infEvento"), "detEvento");
      const group = eventSchemaPackage(type, value(detail, "tpAutor", true));
      const detailPath = `${group}/e${type}_v1.00.xsd`;
      if (!group || !catalog[detailPath])
        return { status: "unsupported", code: "XML_SCHEMA_UNSUPPORTED" };
      validate(serialize(detail), catalog[detailPath]!, detailPath);
    }
    return { status: "passed", code: "XSD_VALID" };
  } catch {
    return { status: "failed", code: "XSD_INVALID" };
  }
}

const MANIFESTATION_SCHEMAS = {
  envEvento: "manifestation-1.01/envConfRecebto_v1.00.xsd",
  retEnvEvento: "manifestation-1.01/retEnvConfRecebto_v1.00.xsd",
  procEventoNFe: "manifestation-1.01/procConfRecebtoNFe_v1.00.xsd",
} as const;
/**
 * Leiaute da manifestação do destinatário (pacote 1.01). No pedido e no processo, o `detEvento`
 * também passa pelo XSD próprio da Ciência da Operação (`e210210`), mais estrito que o genérico.
 */
export function validateManifestationSchema(xml: string, root: keyof typeof MANIFESTATION_SCHEMAS) {
  try {
    const path = MANIFESTATION_SCHEMAS[root];
    validate(xml, catalog[path]!, path);
    if (root !== "retEnvEvento") {
      const detail = dom(xml).getElementsByTagNameNS(NFE_NS, "detEvento");
      if (detail.length !== 1) throw new Error();
      const detailPath = "manifestation-1.01/e210210_v1.00.xsd";
      validate(serialize(detail[0]!), catalog[detailPath]!, detailPath);
    }
  } catch {
    throw new NfeError("MANIFESTATION_SCHEMA_INVALID");
  }
}

export function validateDistributionSchema(xml: string, root: "distDFeInt" | "retDistDFeInt") {
  const path = `distribution-1.04/${root}_v1.01.xsd`;
  try {
    validate(xml, catalog[path]!, path);
  } catch {
    throw new Error("DISTRIBUTION_SCHEMA_INVALID");
  }
}

/** The validator's own message for a distribution answer, or `null` when the XSD accepts it. */
export function distributionSchemaProblem(xml: string): string | null {
  const path = "distribution-1.04/retDistDFeInt_v1.01.xsd";
  try {
    validate(xml, catalog[path]!, path);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
