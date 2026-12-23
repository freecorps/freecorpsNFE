import type { ReactNode } from "react";
import { formatDate } from "../lib/format";
import { Callout, StatusBadge } from "../ui/layout";

/** Marks an archived company (#1040) in a list or in its header. */
export const ArchivedBadge = () => <StatusBadge tone="neutral">Arquivada</StatusBadge>;
/**
 * What an archived company still does, above the screen that works on it. The server refuses the
 * rest (`COMPANY_ARCHIVED`); each screen only stops offering it.
 */
export function ArchivedNotice({ at, actions }: { at?: number; actions?: ReactNode }) {
  return (
    <Callout tone="info" title="Empresa arquivada" actions={actions}>
      {at === undefined ? "" : `Arquivada em ${formatDate(at)}. `}Ela não recebe operações novas. O
      histórico e os documentos continuam disponíveis para consulta, download e exportação, e ainda
      é possível cancelar notas e inutilizar números.
    </Callout>
  );
}
