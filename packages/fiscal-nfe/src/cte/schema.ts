import {
  XmlBufferInputProvider,
  XmlDocument,
  XsdValidator,
  xmlRegisterInputProvider,
} from "libxml2-wasm";
import type { CheckResult } from "@freecorps/fiscal-core";
import schemas from "./schemas.json" with { type: "json" };
import { children, dom, parseOptions, serialize } from "../xml.js";
import { CTE_EVENTS, CTE_MODALS, CTE_NS, CTE_SCHEMA_PACKAGE } from "./parser.js";
import type { ParsedCte } from "./types.js";

// Own base URL and provider: the CT-e catalog never resolves an NF-e include, nor the reverse.
const base = "https://schemas.freecorps.invalid/cte/";
const catalog: Record<string, string> = { ...schemas };
xmlRegisterInputProvider(
  new XmlBufferInputProvider(
    Object.fromEntries(
      Object.entries(catalog).map(([path, xml]) => [base + path, new TextEncoder().encode(xml)]),
    ),
  ),
);

const validators = new Map<string, XsdValidator>();
function validate(xml: string, file: string): void {
  const path = `${CTE_SCHEMA_PACKAGE}/${file}`;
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
}
const ROOTS: Record<string, string> = {
  CTe: "cte_v4.00.xsd",
  cteProc: "procCTe_v4.00.xsd",
  CTeOS: "cteOS_v4.00.xsd",
  cteOSProc: "procCTeOS_v4.00.xsd",
  eventoCTe: "eventoCTe_v4.00.xsd",
  procEventoCTe: "procEventoCTe_v4.00.xsd",
};
const only = (node: Element, local: string): Element | null => {
  const found = children(node, local, CTE_NS);
  return found.length === 1 ? found[0]! : null;
};
/**
 * The layout leaves `infModal` and `detEvento` open (`xs:any processContents="skip"`); the
 * manual validates each with its own schema, and so does this check: the modal element against
 * its `cteModal*` XSD and the event detail against the schema of its type.
 */
export function validateCteSchema(xml: string, parsed: ParsedCte): CheckResult {
  const spec = parsed.metadata.versions.schema;
  const file = spec && spec.package === CTE_SCHEMA_PACKAGE ? ROOTS[spec.id] : undefined;
  if (!file) return { status: "unsupported", code: "XML_SCHEMA_UNSUPPORTED" };
  try {
    validate(xml, file);
    const root = dom(xml).documentElement;
    const doc = parsed.document;
    if (doc.kind === "transport") {
      const container = only(root, doc.model === "67" ? "CTeOS" : "CTe") ?? root;
      const norm = only(only(container, "infCte")!, "infCTeNorm");
      const modal = norm && only(norm, "infModal");
      // CT-e OS modal without a pinned schema (02 to 04): nothing to validate it against.
      const unchecked = doc.model === "67" && !CTE_MODALS["67"][doc.modal];
      if (modal && !unchecked) {
        // The element must be the one `ide/modal` declares for the model, as the manual picks
        // the modal schema by that code.
        const inner = children(modal, undefined, CTE_NS);
        const expected = CTE_MODALS[doc.model][doc.modal];
        if (
          !expected ||
          inner.length !== 1 ||
          inner[0]!.localName !== expected.element ||
          modal.getAttribute("versaoModal") !== "4.00"
        )
          return { status: "failed", code: "XSD_INVALID" };
        validate(serialize(inner[0]!), expected.schema);
      }
    } else {
      const envelope = only(root, "eventoCTe") ?? root;
      const detail = only(
        only(only(envelope, "infEvento")!, "detEvento")!,
        CTE_EVENTS[doc.type as keyof typeof CTE_EVENTS].element,
      );
      validate(serialize(detail!), CTE_EVENTS[doc.type as keyof typeof CTE_EVENTS].schema);
    }
    return { status: "passed", code: "XSD_VALID" };
  } catch {
    return { status: "failed", code: "XSD_INVALID" };
  }
}
