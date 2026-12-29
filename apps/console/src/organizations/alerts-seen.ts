import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import { messageForError } from "../lib/errors";
import type { Organization } from "./organizations";
import type { Alerts, Pending } from "./pending-items";

export type AlertRef = Pick<Pending, "kind" | "companyId" | "recordId" | "version">;
/** What one call of `consoleHome.setAlertsSeen` takes. */
const BATCH = 200;

/** Identifica a pendência nas listas do sino e do Início. */
export const pendingKey = (item: AlertRef) =>
  `${item.kind}:${item.companyId}:${item.recordId ?? ""}`;

/** Tudo o que a resposta contou, inclusive o que não coube na lista. */
export const allAlerts = ({ pending, rest }: Alerts): AlertRef[] => [...pending, ...rest];

/** O mesmo para as vistas. */
export const allSeen = ({ seen, seenRest }: Alerts): AlertRef[] => [...seen, ...seenRest];

/**
 * Marcar como vista, no sino e no Início, e mostrar de novo. Vale só para a pessoa conectada. A
 * lista muda quando a assinatura traz a resposta do servidor, nas duas telas ao mesmo tempo.
 */
export function useAlertsSeen(org: Organization) {
  const setSeen = useMutation(api.consoleHome.setAlertsSeen);
  const [error, setError] = useState("");
  /** Devolve se o servidor aceitou. Cliques seguidos valem todos: o Convex envia um de cada vez. */
  async function mark(items: AlertRef[], seen: boolean) {
    setError("");
    try {
      for (let start = 0; start < items.length; start += BATCH)
        await setSeen({
          organizationId: org.id,
          seen,
          items: items
            .slice(start, start + BATCH)
            .map(({ kind, companyId, recordId, version }) => ({
              kind,
              companyId,
              recordId,
              version,
            })),
        });
      return true;
    } catch (caught) {
      setError(messageForError(caught, {}, "Não foi possível salvar. Tente de novo."));
      return false;
    }
  }
  return { mark, error };
}
