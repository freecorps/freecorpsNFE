import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";

// No React here: the platform's tests compare the label of a list row with the detail's.
type View = FunctionReturnType<typeof api.issuanceConsole.detail>["issuance"];

// ---------------------------------------------------------------------------------------------
// State shown to the person. "Autorizada" only after the answer of the tax authority (or of the
// sandbox simulator) was persisted; while the operation runs, the label says what is pending.

/** Tone of the `StatusBadge`; the label always says the state, the color only reinforces it. */
type StatusTone = "success" | "warning" | "danger" | "neutral";
/** What the label reads: the detail's view or a list row, whose operation state is null once final. */
type StatusFacts = Pick<View, "state"> & {
  operationState: string | null;
  cancellation: Pick<NonNullable<View["cancellation"]>, "state"> | null;
};
export function issuanceStatus(view: StatusFacts): {
  label: string;
  tone: StatusTone;
  note: string;
} {
  if (view.state === "authorized") {
    const cancellation = view.cancellation;
    if (cancellation?.state === "processing")
      return {
        label: "Cancelamento em andamento",
        tone: "warning",
        note: "A nota segue autorizada até o evento de cancelamento ser registrado.",
      };
    if (cancellation?.state === "rejected")
      return {
        label: "Autorizada",
        tone: "success",
        note: "O último pedido de cancelamento foi rejeitado; a nota segue autorizada.",
      };
    return { label: "Autorizada", tone: "success", note: "" };
  }
  if (view.state === "cancelled")
    return {
      label: "Cancelada",
      tone: "danger",
      note: "Evento de cancelamento registrado.",
    };
  if (view.state === "rejected")
    return {
      label: "Rejeitada",
      tone: "danger",
      note: "O número da DPS fica consumido. A correção sai em um novo pedido, com outro número.",
    };
  switch (view.operationState) {
    case "queued":
      return {
        label: "Aceita, na fila",
        tone: "neutral",
        note: "Pedido aceito e número da DPS reservado. A transmissão começa em seguida.",
      };
    case "running":
      return {
        label: "Transmitindo",
        tone: "neutral",
        note: "A DPS está sendo montada ou enviada. Aguardando a resposta do fisco.",
      };
    case "retry_wait":
      return {
        label: "Aguardando nova tentativa",
        tone: "warning",
        note: "O envio não foi concluído e será repetido automaticamente.",
      };
    case "reconciling":
      return {
        label: "Em reconciliação",
        tone: "warning",
        note: "A resposta do fisco não chegou. A plataforma consulta a DPS antes de qualquer reenvio; não emita de novo.",
      };
    case "paused":
      return {
        label: "Pausada",
        tone: "danger",
        note: "As tentativas foram suspensas. Um administrador pode retomar em Operação e suporte; a retomada consulta antes de reenviar.",
      };
    case "failed":
      return {
        label: "Sem desfecho",
        tone: "danger",
        note: "A operação terminou sem resposta registrada do fisco. Procure o suporte antes de emitir de novo.",
      };
    default:
      return {
        label: "Em processamento",
        tone: "neutral",
        note: "Pedido aceito. Aguardando a resposta do fisco.",
      };
  }
}
