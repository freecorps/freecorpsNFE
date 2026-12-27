import type { Infer } from "convex/values";
import type { operationState } from "./operationValues";

/**
 * One name and one tone for each state of an operation (#1518), read by the console's Emissões and
 * Operação e suporte and by the competence report (`nfseExport.ts`).
 */
export const operationLabels = {
  queued: { label: "Na fila", tone: "info" },
  running: { label: "Em execução", tone: "info" },
  retry_wait: { label: "Aguardando nova tentativa", tone: "warning" },
  reconciling: { label: "Em reconciliação", tone: "warning" },
  // Not a failure, but nothing moves it until someone does.
  paused: { label: "Pausada", tone: "warning" },
  succeeded: { label: "Concluída", tone: "success" },
  failed: { label: "Falhou", tone: "danger" },
} as const satisfies Record<
  Infer<typeof operationState>,
  { label: string; tone: "info" | "success" | "warning" | "danger" }
>;
/** The operation of a fiscal request failed and the tax authority's outcome is unknown. */
export const FAILED_NO_OUTCOME = "Falhou · sem desfecho";

/** A cancellation without an outcome yet, by what its operation is doing. */
export function pendingCancellationLabel(operationState: string | null | undefined) {
  if (operationState === "paused") return "Cancelamento pausado";
  if (operationState === "failed") return "Cancelamento falhou · sem desfecho";
  return "Cancelamento aguardando o fisco";
}
