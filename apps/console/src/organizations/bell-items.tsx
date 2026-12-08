import { formatDate } from "../lib/format";
import type { IconName } from "../ui/icons";
import { MenuItem } from "../ui/menu";
import type { Pending } from "./pending-items";
import { pendingText } from "./pending-text";

const urgent = (item: Pending) =>
  item.kind.startsWith("certificate") || item.kind.startsWith("capture");
const pendingIcon = (item: Pending): IconName => (urgent(item) ? "warning" : "info");

/**
 * Os itens do sino, com o texto de cada pendência. Carregado só quando o sino tem algo a mostrar,
 * porque o texto da captura é grande e o resto do console não precisa dele.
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
      meta={formatDate(item.at)}
      onSelect={() => onPick(item)}
    >
      <span className="app-bell__title">{pendingText[item.kind](item).title}</span>
      <span className="app-bell__company">{item.companyName}</span>
    </MenuItem>
  ));
}
