import type { Processor } from "./oracle";

/**
 * Candidatos com divergência intencional, para provar que o oráculo a detecta. Cada um embrulha
 * a referência e muda uma coisa só, sem tocar nos bytes de entrada.
 */
type Node = Record<string, unknown>;

/**
 * Repete o desvio do protótipo Wasm de #922: o XSD do detalhe do evento reprova onde a
 * referência aprova, e a evidência fiscal, que depende do XSD, passa a inconsistente.
 */
const xsdEventDetail =
  (reference: Processor): Processor =>
  (bytes, options) => {
    const result = structuredClone(reference(bytes, options)) as Node;
    const checks = result.checks as Record<string, { status: string; code: string }>;
    const kind = ((result.parsing as Node | null)?.document as Node | undefined)?.kind;
    if (kind === "event" && checks.xsd!.status === "passed") {
      checks.xsd = { status: "failed", code: "XSD_INVALID" };
      if (checks.fiscalEvidence!.status === "passed")
        checks.fiscalEvidence = { status: "failed", code: "FISCAL_EVIDENCE_INCONSISTENT" };
    }
    return result;
  };

const QUANTITIES = new Set(["quantity", "tributaryQuantity"]);
/** `Number` e volta: "2.0000" vira "2", o mesmo valor com outra escala. */
function floatRoundTrip(node: unknown): void {
  if (node === null || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node as Node)) {
    if (QUANTITIES.has(key) && typeof value === "string" && /^\d+\.\d+$/.test(value))
      (node as Node)[key] = String(Number(value));
    else if (
      QUANTITIES.has(key) &&
      value !== null &&
      typeof value === "object" &&
      "scale" in value
    ) {
      const text = String(Number((value as Node).declared));
      const [whole, fraction = ""] = text.split(".");
      (node as Node)[key] = {
        ...value,
        coefficient: String(BigInt(whole! + fraction)),
        scale: fraction.length,
        declared: text,
      };
    } else floatRoundTrip(value);
  }
}
/** Lê as quantidades como ponto flutuante: perde a escala declarada no campo e no normalizado. */
const decimalScale =
  (reference: Processor): Processor =>
  (bytes, options) => {
    const result = structuredClone(reference(bytes, options)) as Node;
    floatRoundTrip(result.parsing);
    floatRoundTrip(result.normalized);
    return result;
  };

export const MUTANTS: Record<string, (reference: Processor) => Processor> = {
  "xsd-event-detail": xsdEventDetail,
  "decimal-scale": decimalScale,
};
