import { Children, createContext, isValidElement, use, type ReactNode, type Ref } from "react";

// Native <select> elements in place of the Base UI Select and Menu that
// fumadocs-openapi renders on the API reference pages (vite.config.ts swaps
// the imports of the library's modules, in the prerender and in the browser
// alike, so both render the same markup). The two pull Base UI's floating
// layer, about 40 KB compressed; a native select brings its own keyboard,
// popup and name, and is not clipped by the schema card. Only the members and
// props the library uses are here.

/** The text of a label the library passes as an element, such as <code>. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

const none = () => null;

type SelectState = {
  items: { label: ReactNode; value: string }[];
  value: string | null;
  onValueChange: (value: string) => void;
};
const SelectContext = createContext<SelectState | null>(null);

function SelectRoot({ children, ...state }: SelectState & { children: ReactNode }) {
  return <SelectContext value={state}>{children}</SelectContext>;
}

// The library picks a media type (request and response bodies) or the variant
// of a union type (schema breadcrumbs) with it; neither names the control.
const mediaType = /^[\w.+-]+\/[\w.+-]+$/;

function SelectTrigger({
  className,
  ref,
  "aria-label": label,
}: {
  className?: string;
  ref?: Ref<HTMLSelectElement>;
  "aria-label"?: string;
  children?: ReactNode;
}) {
  const state = use(SelectContext);
  if (!state) throw new Error("Select.Trigger fora de Select.Root");
  const options = state.items.map((item) => ({ value: item.value, text: textOf(item.label) }));
  const name =
    label ??
    (options.every((option) => mediaType.test(option.text))
      ? "Tipo de conteúdo"
      : "Variante do tipo");
  return (
    <select
      ref={ref}
      className={`${className ?? ""} api-native-select`}
      aria-label={name}
      value={state.value ?? ""}
      onChange={(event) => state.onValueChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.text}
        </option>
      ))}
    </select>
  );
}

export const Select = {
  Root: SelectRoot,
  Trigger: SelectTrigger,
  // Inside the trigger or the popup: the native select draws them itself.
  Group: none,
  Value: none,
  Icon: none,
  ScrollUpArrow: none,
  ScrollDownArrow: none,
  Portal: none,
  Positioner: none,
  Popup: none,
  List: none,
  Item: none,
  ItemText: none,
  ItemIndicator: none,
};

// The menu of the schema breadcrumbs: the crumbs that do not fit collapse
// into "…", and picking one goes back to it.
type MenuItemProps = { onClick?: () => void; children?: ReactNode };
// Read by MenuRoot from its children; renders nothing itself.
const MenuItem: (props: MenuItemProps & { className?: string }) => null = () => null;
const MenuContext = createContext<MenuItemProps[]>([]);

function itemsOf(node: ReactNode, found: MenuItemProps[] = []) {
  Children.forEach(node, (child) => {
    if (!isValidElement<MenuItemProps>(child)) return;
    if (child.type === MenuItem) found.push(child.props);
    else itemsOf(child.props.children, found);
  });
  return found;
}

function MenuRoot({ children }: { children: ReactNode }) {
  return <MenuContext value={itemsOf(children)}>{children}</MenuContext>;
}

function MenuTrigger({
  className,
  children,
  "aria-label": label,
}: {
  className?: string;
  children?: ReactNode;
  "aria-label"?: string;
}) {
  const items = use(MenuContext);
  return (
    <select
      className={`${className ?? ""} api-native-select api-native-menu`}
      aria-label={label}
      value=""
      onChange={(event) => items[Number(event.target.value)]?.onClick?.()}
    >
      <option value="" disabled>
        {textOf(children)}
      </option>
      {items.map((item, index) => (
        <option key={index} value={index}>
          {textOf(item.children)}
        </option>
      ))}
    </select>
  );
}

export const Menu = {
  Root: MenuRoot,
  Trigger: MenuTrigger,
  // The items render inside the trigger's select.
  Portal: none,
  Positioner: none,
  Popup: none,
  Item: MenuItem,
};
