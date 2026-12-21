import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";

export type ComboboxOption = { id: string; label: string; detail?: string };

/**
 * Campo de texto com uma lista de opções que a pessoa filtra digitando (combobox WAI-ARIA, com
 * `aria-activedescendant`): setas percorrem, Enter escolhe, Esc fecha e devolve o texto da
 * escolha. Quem filtra é quem chama (`onQueryChange`), no servidor ou na memória; `status` diz o
 * que a lista mostra (carregando, vazia, cortada), numa região lida pelo leitor de tela.
 */
export function Combobox({
  id,
  options,
  selectedId,
  selectedLabel,
  query,
  onQueryChange,
  onSelect,
  status,
  disabled,
  placeholder,
  maxLength,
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
  status?: ReactNode;
  disabled?: boolean;
  placeholder?: string;
  maxLength?: number;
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
  const choose = (option: ComboboxOption) => {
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
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (!open) show(Math.max(selectedIndex, 0));
            else setActive(Math.min(current + 1, options.length - 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) show(Math.max(selectedIndex, 0));
            else setActive(Math.max(current - 1, 0));
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            const option = options[current];
            if (option) choose(option);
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
      <div className="ui-combobox__popup" hidden={!open}>
        <ul ref={list} id={listId} role="listbox" aria-label={toggleLabel}>
          {options.map((option, index) => (
            <li
              key={option.id}
              id={`${optionId}-${index}`}
              data-index={index}
              data-value={option.id}
              role="option"
              aria-selected={option.id === selectedId}
              className={
                index === current
                  ? "ui-combobox__option ui-combobox__option--active"
                  : "ui-combobox__option"
              }
              // A click chooses without taking the focus from the field first.
              onMouseDown={(event) => event.preventDefault()}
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
        <p className="ui-combobox__status" role="status">
          {open ? status : null}
        </p>
      </div>
    </div>
  );
}
