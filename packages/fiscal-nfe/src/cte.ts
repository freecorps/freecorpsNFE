/**
 * CT-e (modelo 57) and CT-e OS (modelo 67), leiaute 4.00, with their cancellation, correction
 * and disagreement events. Reuses the guarded XML reading and the signature check of the NF-e;
 * the schema catalog is its own (docs/plataforma/CTE-SCHEMAS.md).
 */
export { processCte } from "./cte/process.js";
export {
  parseCteModel,
  CTE_EVENTS,
  CTE_MODALS,
  CTE_NS,
  CTE_SCHEMA_PACKAGE,
  supportedCteEvent,
} from "./cte/parser.js";
export { normalizeCte } from "./cte/normalize.js";
export {
  CTE_RULE_VERSION,
  cteAttemptRejected,
  cteEvidenceIdentity,
  deriveCteSituation,
  type CteFiscalSituation,
} from "./cte/status.js";
export { NfeError, LIMITS } from "./xml.js";
export * from "./cte/types.js";
