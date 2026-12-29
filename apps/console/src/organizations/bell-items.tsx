import { formatBrasiliaDate, formatDate } from "../lib/format";
import type { IconName } from "../ui/icons";
import { MenuItem, MenuRow } from "../ui/menu";
import { pendingKey } from "./alerts-seen";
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
  busy,
  onPick,
  onSeen,
}: {
  pending: Pending[];
  busy: boolean;
  onPick: (item: Pending) => void;
  onSeen: (item: Pending) => void;
}) {
  return pending.map((item) => {
    const { title } = pendingText[item.kind](item);
    return (
      <MenuRow
        key={pendingKey(item)}
        action={{
          icon: "close",
          label: `Marcar como vista: ${title}, ${item.companyName}`,
          disabled: busy,
          onSelect: () => onSeen(item),
        }}
      >
        <MenuItem icon={pendingIcon(item)} onSelect={() => onPick(item)}>
          <span className="app-bell__title">{title}</span>
          <span className="app-bell__detail">
            <span className="app-bell__company">{item.companyName}</span>
            <span className="app-bell__date">{pendingDate(item)}</span>
          </span>
        </MenuItem>
      </MenuRow>
    );
  });
}
