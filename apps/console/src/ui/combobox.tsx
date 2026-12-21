import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";

export type ComboboxOption = { id: string; label: string; detail?: string };

/**
 * Campo de texto com uma lista de opções que a pessoa filtra digitando (combobox WAI-ARIA, com
 * `aria-activedescendant`): setas, Home e End percorrem, Enter escolhe, Esc fecha e devolve o
 * texto da escolha. Quem filtra é quem chama (`onQueryChange`), no servidor ou na memória.
 * `busy` diz que as opções ainda são de outro texto: elas ficam à vista, mas não se escolhem.
 * `status` aparece sob as opções; `announcement` (o mesmo aviso, ou a contagem) vai para uma
 * região viva que fica sempre no DOM, fora da lista escondida: uma região criada junto com o
 * texto não seria lida.
 */
export function Combobox({
  id,
  options,
  selectedId,
  selectedLabel,
  query,
  onQueryChange,
  onSelect,
  busy = false,
  status,
  announcement,
  disabled,
  placeholder,
  maxLength,
  listLabel,
  toggleLabel,
}: {
  id: string;
  options: ComboboxOption[];
  selectedId?: string;
  /** O texto do campo fora da edição: a escolha atual, ou vazio. */
  selectedLabel: string;
  query: string;
  onQueryChange: (text: string) => void;
  onSelect: (id: string) => void;
  busy?: boolean;
  status?: ReactNode;
  announcement?: string;
  disabled?: boolean;
  placeholder?: string;
  maxLength?: number;
  /** Nome da lista de opções, como "Empresas". */
  listLabel: string;
  /** Nome do botão que abre a lista, como "Mostrar empresas". */
  toggleLabel: string;
}) {
  const listId = `${id}-list`;
  const optionId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const current = options.length ? Math.min(active, options.length - 1) : -1;
  useEffect(() => {
    if (!open || current < 0) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${current}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, current]);
  const show = (index: number) => {
    setOpen(true);
    setActive(index);
  };
  const close = () => {
    setOpen(false);
    setActive(-1);
    onQueryChange("");
  };
  const choose = (option: ComboboxOption | undefined) => {
    // Options of an earlier text are not what the field asks for now.
    if (!option || busy) return;
    close();
    onSelect(option.id);
  };
  const selectedIndex = options.findIndex((option) => option.id === selectedId);
  return (
    <div className="ui-combobox">
      <input
        ref={input}
        id={id}
        className="ui-input ui-combobox__input"
        type="text"
        role="combobox"
        // The chosen option's id, for the journeys that check the choice; the text is its label.
        data-value={selectedId ?? ""}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && current >= 0 ? `${optionId}-${current}` : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        placeholder={placeholder}
        maxLength={maxLength}
        value={open ? query : selectedLabel}
        // Coming in by Tab, the label of the choice is selected: typing replaces it.
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          onQueryChange(event.target.value);
          show(0);
        }}
        onClick={() => {
          if (!open) show(Math.max(selectedIndex, 0));
        }}
        onBlur={() => {
          if (open) close();
        }}
        onKeyDown={(event) => {
          // The first key typed on the closed field starts a search, never edits the label,
          // wherever the caret was moved in it.
          if (
            !open &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            (event.key.length === 1 || event.key === "Backspace" || event.key === "Delete")
          ) {
            event.preventDefault();
            onQueryChange(event.key.length === 1 ? event.key : "");
            show(0);
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (!open) show(Math.max(selectedIndex, 0));
            else setActive(Math.min(current + 1, options.length - 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) show(Math.max(selectedIndex, 0));
            else setActive(Math.max(current - 1, 0));
          } else if ((event.key === "Home" || event.key === "End") && open && options.length) {
            event.preventDefault();
            setActive(event.key === "Home" ? 0 : options.length - 1);
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            choose(options[current]);
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
          }
        }}
      />
      <button
        type="button"
        className="ui-combobox__toggle"
        tabIndex={-1}
        aria-label={toggleLabel}
        aria-controls={listId}
        aria-expanded={open}
        disabled={disabled}
        // The focus stays in the field: the list opens and closes under it.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          input.current?.focus();
          if (open) close();
          else show(Math.max(selectedIndex, 0));
        }}
      >
        <Icon name="chevronDown" />
      </button>
      {/* A press anywhere on the list keeps the focus in the field, so it does not close first. */}
      <div
        className="ui-combobox__popup"
        hidden={!open}
        onMouseDown={(event) => event.preventDefault()}
      >
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label={listLabel}
          aria-busy={busy || undefined}
          className={busy ? "ui-combobox__list ui-combobox__list--busy" : "ui-combobox__list"}
        >
          {options.map((option, index) => (
            <li
              key={option.id}
              id={`${optionId}-${index}`}
              data-index={index}
              data-value={option.id}
              role="option"
              aria-selected={option.id === selectedId}
              aria-disabled={busy || undefined}
              className={
                index === current
                  ? "ui-combobox__option ui-combobox__option--active"
                  : "ui-combobox__option"
              }
              onClick={() => choose(option)}
            >
              <span className="ui-combobox__label">{option.label}</span>
              {option.detail ? (
                <span className="ui-combobox__detail ui-mono">{option.detail}</span>
              ) : null}
              {option.id === selectedId ? (
                <Icon name="check" className="ui-combobox__check" />
              ) : null}
            </li>
          ))}
        </ul>
        {status ? (
          // Read out by the live region below, not twice.
          <p className="ui-combobox__status" aria-hidden="true">
            {status}
          </p>
        ) : null}
      </div>
      <p className="ui-visually-hidden" role="status">
        {open ? (announcement ?? "") : ""}
      </p>
    </div>
  );
}
