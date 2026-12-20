import policy from "./schema-policy.json" with { type: "json" };
import { decimal, type ExactDecimal } from "@freecorps/fiscal-core";
import { fail } from "../xml.js";
import type { DeclaredTaxField, NormalizedTaxField } from "../types.js";
import {
  CTE_NORMALIZER_VERSION,
  CTE_PARSER_VERSION,
  type NormalizedCte,
  type ParsedCte,
} from "./types.js";

const decimalFields: Record<string, { scale: number; xsdType: string }> = policy.decimalFields;
/** Scale of a field from the pinned XSD (policy path from `infCte`); declared values never round. */
function exact(value: string, path: string): ExactDecimal {
  const scale = decimalFields[path]?.scale;
  const result = decimal(value);
  if (scale === undefined || result.scale > scale) return fail("NORMALIZATION_SCALE_EXCEEDED");
  return result;
}
function optional(value: string | null, path: string): ExactDecimal | null {
  return value === null ? null : exact(value, path);
}
function taxes(fields: DeclaredTaxField[]): NormalizedTaxField[] {
  return fields.map((field) => ({
    ...field,
    value:
      field.representation === "decimal"
        ? exact(field.value, "imp." + field.path.replace(/\[\d+\]/g, ""))
        : field.value,
  }));
}
/** Creates a separate model. Parsing structures and original bytes are never mutated. */
export function normalizeCte(parsed: ParsedCte): NormalizedCte {
  if (
    parsed.metadata.versions.parser !== CTE_PARSER_VERSION ||
    parsed.metadata.versions.normalizer !== null
  )
    return fail("NORMALIZATION_INPUT_UNSUPPORTED");
  const result = structuredClone(parsed),
    doc = result.document;
  result.metadata.versions.normalizer = CTE_NORMALIZER_VERSION;
  if (doc.kind === "event") return { metadata: result.metadata, document: doc };
  const ibs = doc.ibsCbs,
    group = "imp.IBSCBS.gIBSCBS.";
  return {
    metadata: result.metadata,
    document: {
      ...doc,
      values: {
        total: exact(doc.values.total, "vPrest.vTPrest"),
        net: optional(doc.values.net, "vPrest.vTPrestLiq"),
        receivable: exact(doc.values.receivable, "vPrest.vRec"),
        components: doc.values.components.map((comp) => ({
          name: comp.name,
          value: exact(comp.value, "vPrest.Comp.vComp"),
        })),
      },
      taxes: taxes(doc.taxes),
      ibsCbs: ibs
        ? {
            cst: ibs.cst,
            classification: ibs.classification,
            base: optional(ibs.base, group + "vBC"),
            ibsState: optional(ibs.ibsState, group + "gIBSUF.vIBSUF"),
            ibsMunicipality: optional(ibs.ibsMunicipality, group + "gIBSMun.vIBSMun"),
            ibs: optional(ibs.ibs, group + "vIBS"),
            cbs: optional(ibs.cbs, group + "gCBS.vCBS"),
            simpleNational: ibs.simpleNational
              ? {
                  ibs: optional(ibs.simpleNational.ibs, "imp.IBSCBS.gTribSN.gIBSSN.vIBSSN"),
                  cbs: optional(ibs.simpleNational.cbs, "imp.IBSCBS.gTribSN.gCBSSN.vCBSSN"),
                }
              : null,
          }
        : null,
      documentTotal: optional(doc.documentTotal, "imp.vTotDFe"),
    },
  };
}
