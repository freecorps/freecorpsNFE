import {
  Children,
  createContext,
  isValidElement,
  use,
  useId,
  useRef,
  type ReactNode,
  type Ref,
} from "react";

// Native elements in place of the Base UI Select and Menu that
// fumadocs-openapi renders on the API reference pages (vite.config.ts swaps
// the imports of the library's modules, in the prerender and in the browser
// alike, so both render the same markup). The two pull Base UI's floating
// layer, about 40 KB compressed. The select becomes a <select>, with its own
// keyboard, popup and name; the menu a button with a popover. Only the members
// and props the library uses are here.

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

// A button and a popover in the top layer, so the list is not clipped by the
// schema card. Not a <select>: on a closed select the arrow keys already pick
// an option, and the first key would jump to the first hidden crumb.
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
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`${className ?? ""} api-crumb-menu`}
        aria-label={label}
        popoverTarget={id}
      >
        {children}
      </button>
      <div
        ref={popup}
        id={id}
        popover="auto"
        className="api-crumb-popup"
        onToggle={(event) => {
          const box = trigger.current?.getBoundingClientRect();
          if (event.newState !== "open" || !box || !popup.current) return;
          // Under the crumb, as the library placed it, in page coordinates so
          // it scrolls with the page; set through the CSSOM, which the CSP allows.
          popup.current.style.top = `${box.bottom + window.scrollY + 4}px`;
          popup.current.style.left = `${box.left + window.scrollX}px`;
        }}
      >
        {items.map((item, index) => (
          <button
            key={index}
            type="button"
            className="api-crumb-item"
            onClick={() => {
              popup.current?.hidePopover();
              item.onClick?.();
            }}
          >
            {textOf(item.children)}
          </button>
        ))}
      </div>
    </>
  );
}

export const Menu = {
  Root: MenuRoot,
  Trigger: MenuTrigger,
  // The items render inside the trigger's popover.
  Portal: none,
  Positioner: none,
  Popup: none,
  Item: MenuItem,
};
