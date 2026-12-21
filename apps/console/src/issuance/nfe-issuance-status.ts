import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";

// No React here: the platform's tests compare the label of a list row with the detail's.
type View = FunctionReturnType<typeof api.nfeIssuanceConsole.detail>;

type Tone = "success" | "warning" | "danger" | "neutral";
/**
 * The state shown to the person. "Autorizada" only once the simulated authority's answer was
 * persisted; while the operation runs, the label says what is pending, never success. Without
 * `transport` (a list row), the note assumes the simulated authorizer.
 */
export function nfeIssuanceStatus(
  // A list row's operation state is null once the issuance's state is final.
  view: Pick<View, "state"> & { operationState: string | null } & Partial<Pick<View, "transport">>,
): {
  label: string;
  tone: Tone;
  note: string;
} {
  switch (view.state) {
    case "authorized":
      return {
        label: "Autorizada",
        tone: "success",
        note:
          view.transport === "sefaz-homologacao"
            ? "Autorizada pela homologação da SEFAZ (tpAmb 2). Sem validade fiscal."
            : "Autorizada pelo autorizador simulado do sandbox. Sem validade fiscal.",
      };
    case "rejected":
      return {
        label: "Rejeitada",
        tone: "danger",
        note: "Série e número ficam consumidos. A correção sai em um novo pedido, com outro número.",
      };
    case "denied":
      return {
        label: "Denegada",
        tone: "danger",
        note: "O autorizador denegou o uso da NF-e. O número fica consumido e o XML da denegação é preservado.",
      };
    case "cancelled":
      return {
        label: "Cancelada",
        tone: "danger",
        note:
          view.transport === "sefaz-homologacao"
            ? "Evento de cancelamento registrado pela homologação da SEFAZ (tpAmb 2). Sem validade fiscal."
            : "Evento de cancelamento registrado pelo autorizador simulado. Sem validade fiscal.",
      };
    case "voided":
      return {
        label: "Inutilizada",
        tone: "neutral",
        note:
          view.transport === "sefaz-homologacao"
            ? "A emissão foi rejeitada e o número foi inutilizado pela homologação da SEFAZ (tpAmb 2)."
            : "A emissão foi rejeitada e o número foi inutilizado pelo autorizador simulado.",
      };
    case "processing":
      break;
  }
  switch (view.operationState) {
    case "queued":
      return {
        label: "Processando · na fila",
        tone: "neutral",
        note: "Pedido aceito, série e número reservados. A transmissão começa em seguida.",
      };
    case "running":
      return {
        label: "Processando · transmitindo",
        tone: "neutral",
        note: "A NF-e está sendo montada, assinada ou enviada. Aguardando a resposta do autorizador.",
      };
    case "retry_wait":
      return {
        label: "Processando · nova tentativa",
        tone: "warning",
        note: "O envio não terminou e será repetido automaticamente.",
      };
    case "reconciling":
      return {
        label: "Processando · em reconciliação",
        tone: "warning",
        note: "A resposta do autorizador não chegou. A plataforma consulta a NF-e antes de qualquer reenvio; não emita de novo.",
      };
    case "paused":
      return {
        label: "Processando · pausada",
        tone: "danger",
        note: "As tentativas foram suspensas. Um administrador pode retomar em Operação e suporte; a retomada consulta antes de reenviar.",
      };
    case "failed":
      return {
        label: "Processando · sem desfecho",
        tone: "danger",
        note: "A operação terminou sem resposta registrada do autorizador. Procure o suporte antes de emitir de novo.",
      };
    default:
      return {
        label: "Processando",
        tone: "neutral",
        note: "Pedido aceito. Aguardando a resposta do autorizador.",
      };
  }
}
