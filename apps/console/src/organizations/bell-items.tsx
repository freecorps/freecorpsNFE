import { formatBrasiliaDate, formatDate } from "../lib/format";
import type { IconName } from "../ui/icons";
import { MenuItem } from "../ui/menu";
import type { Pending } from "./pending-items";
import { pendingText } from "./pending-text";

const urgent = (item: Pending) =>
  item.kind.startsWith("certificate") || item.kind.startsWith("capture");
const pendingIcon = (item: Pending): IconName => (urgent(item) ? "warning" : "info");

/** O prazo dos termos é a meia-noite de Brasília que encerra o último dia, como na aba Captura. */
const pendingDate = (item: Pending) =>
  item.kind === "capture-terms" ? formatBrasiliaDate(item.at - 1) : formatDate(item.at);

/**
 * Os itens do sino, com o texto de cada pendência. Carregado só quando o sino tem algo a mostrar,
 * porque o texto da captura é grande e, fora o Início e a aba Captura, o console não precisa dele.
 */
export default function BellItems({
  pending,
  onPick,
}: {
  pending: Pending[];
  onPick: (item: Pending) => void;
}) {
  return pending.map((item) => (
    <MenuItem
      key={`${item.kind}:${item.companyId}:${item.recordId ?? ""}`}
      icon={pendingIcon(item)}
      meta={pendingDate(item)}
      onSelect={() => onPick(item)}
    >
      <span className="app-bell__title">{pendingText[item.kind](item).title}</span>
      <span className="app-bell__company">{item.companyName}</span>
    </MenuItem>
  ));
}
