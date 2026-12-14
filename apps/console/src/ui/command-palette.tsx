import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";
import { holdModalLayer, restoreFocus } from "./focus";
import { usePresence } from "./presence";

export type Command = {
  id: string;
  label: string;
  group: string;
  icon?: IconName;
  /** Outros termos que encontram o comando ("nfse", "xml"). */
  keywords?: string;
  hint?: string;
  /** Atalho de teclado que faz o mesmo fora da paleta (`["G", "D"]`). */
  shortcut?: string[];
  run: () => void;
};

/** Quantos comandos usados por último a paleta lembra neste navegador. */
const RECENT_LIMIT = 4;
const RECENT_KEY = "freecorps:palette:recent";
function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string").slice(0, RECENT_LIMIT)
      : [];
  } catch {
    return [];
  }
}
function rememberRecent(id: string) {
  try {
    const next = [id, ...readRecent().filter((item) => item !== id)].slice(0, RECENT_LIMIT);
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Sem armazenamento (navegação privada, cota): a paleta só não lembra.
  }
}

/**
 * A busca vazia abre com os comandos usados por último, num grupo próprio no topo e fora dos
 * grupos de origem, para cada item aparecer uma vez. Só entram os que ainda existem aqui: o
 * papel ou a organização podem ter mudado desde então.
 */
function withRecent(commands: Command[], recent: string[]): Command[] {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const first = recent.flatMap((id) => {
    const command = byId.get(id);
    return command ? [{ ...command, group: "Recentes" }] : [];
  });
  if (!first.length) return commands;
  const taken = new Set(first.map((command) => command.id));
  return [...first, ...commands.filter((command) => !taken.has(command.id))];
}

const normalize = (text: string) =>
  text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("pt-BR");
export function filterCommands(commands: Command[], query: string) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return commands;
  // Quem começa pelo que foi digitado vem antes: "doc" acha Documentos antes de "Importar XML
  // (documentos)". A ordem original desempata, então os grupos continuam juntos.
  const rank = (command: Command) => {
    const label = normalize(command.label);
    if (label.startsWith(terms[0]!)) return 0;
    if (label.split(/[\s·:-]+/).some((word) => word.startsWith(terms[0]!))) return 1;
    return 2;
  };
  return commands
    .filter((command) => {
      const text = normalize(`${command.label} ${command.group} ${command.keywords ?? ""}`);
      return terms.every((term) => text.includes(term));
    })
    .map((command, index) => ({ command, index, rank: rank(command) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ command }) => command);
}

/**
 * Paleta de comandos (⌘K / Ctrl+K): navegação e ações rápidas. Uma caixa de busca com lista
 * (`combobox` + `listbox`); setas escolhem, Enter executa, Esc fecha e devolve o foco. Entra e sai
 * com o fade curto (`--duration-fast`) do diálogo: no toque ela é aberta pela lupa, e sumir de
 * uma vez parecia falha; no teclado, 120 ms não atrasam quem digita, porque o foco já está na
 * busca desde o primeiro quadro.
 */
export function CommandPalette({
  open,
  onClose,
  onExited,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  /** Chamado quando a saída termina, para quem monta a paleta só enquanto ela aparece. */
  onExited?: () => void;
  commands: Command[];
}) {
  const backdrop = useRef<HTMLDivElement>(null);
  const { mounted: shown, closing } = usePresence(open, backdrop);
  const exited = !open && !shown;
  useEffect(() => {
    if (exited) onExited?.();
  }, [exited, onExited]);
  if (!shown || typeof document === "undefined") return null;
  return createPortal(
    <Palette ref={backdrop} closing={closing} onClose={onClose} commands={commands} />,
    document.body,
  );
}

function Palette({
  ref,
  closing,
  onClose,
  commands,
}: {
  ref: Ref<HTMLDivElement>;
  closing: boolean;
  onClose: () => void;
  commands: Command[];
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<Element | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [recent] = useState(readRecent);
  // Reaberta durante a saída, a paleta recomeça vazia, como numa abertura nova.
  const [wasClosing, setWasClosing] = useState(closing);
  if (wasClosing !== closing) {
    setWasClosing(closing);
    if (!closing) {
      setQuery("");
      setActive(0);
    }
  }
  const results = useMemo(
    () => (query.trim() ? filterCommands(commands, query) : withRecent(commands, recent)),
    [commands, query, recent],
  );
  const groups = useMemo(() => {
    const map = new Map<string, Array<{ command: Command; index: number }>>();
    results.forEach((command, index) => {
      const list = map.get(command.group) ?? [];
      list.push({ command, index });
      map.set(command.group, list);
    });
    return [...map.entries()];
  }, [results]);
  // A camada modal vale enquanto a paleta está aberta, não durante a saída.
  useEffect(() => {
    if (closing) return;
    opener.current = document.activeElement;
    const release = holdModalLayer();
    input.current?.focus();
    return () => {
      release();
      restoreFocus(opener.current);
    };
  }, [closing]);
  useEffect(() => {
    document.getElementById(`${id}-option-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, id]);
  const current = Math.min(active, Math.max(results.length - 1, 0));
  function run(command: Command | undefined) {
    if (!command) return;
    rememberRecent(command.id);
    onClose();
    command.run();
  }
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "ArrowDown" && results.length) {
      event.preventDefault();
      setActive((current + 1) % results.length);
    } else if (event.key === "ArrowUp" && results.length) {
      event.preventDefault();
      setActive((current - 1 + results.length) % results.length);
    } else if (event.key === "Home" && event.ctrlKey) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End" && event.ctrlKey) {
      event.preventDefault();
      setActive(results.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(results[current]);
    } else if (event.key === "Tab") {
      // Só a busca recebe foco; a lista se percorre com as setas.
      event.preventDefault();
    }
  }
  return (
    <div
      ref={ref}
      className="ui-palette-backdrop"
      data-state={closing ? "closed" : "open"}
      inert={closing || undefined}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="ui-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Buscar ou ir para"
        onKeyDown={onKey}
      >
        <div className="ui-palette__search">
          <Icon name="search" />
          <input
            ref={input}
            className="ui-palette__input"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={results.length ? `${id}-list` : undefined}
            aria-autocomplete="list"
            aria-activedescendant={results.length ? `${id}-option-${current}` : undefined}
            aria-label="Buscar telas e ações"
            placeholder="Buscar telas e ações…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
          />
        </div>
        {results.length > 0 && (
          <div
            id={`${id}-list`}
            className="ui-palette__list"
            role="listbox"
            aria-label="Resultados"
          >
            {groups.map(([group, entries], groupIndex) => (
              <div key={group} role="group" aria-labelledby={`${id}-group-${groupIndex}`}>
                <p id={`${id}-group-${groupIndex}`} className="ui-palette__group">
                  {group}
                </p>
                {entries.map(({ command, index }) => (
                  <div
                    key={command.id}
                    id={`${id}-option-${index}`}
                    role="option"
                    aria-selected={index === current}
                    className="ui-palette__option"
                    onMouseMove={() => setActive(index)}
                    onClick={() => run(command)}
                  >
                    {command.icon && <Icon name={command.icon} />}
                    <span>{command.label}</span>
                    {command.hint && <span className="ui-palette__hint">{command.hint}</span>}
                    {command.shortcut && (
                      <span className="ui-palette__keys" aria-hidden="true">
                        {command.shortcut.map((key) => (
                          <kbd key={key} className="ui-kbd">
                            {key}
                          </kbd>
                        ))}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
        {!results.length && (
          <p className="ui-palette__empty" role="status">
            Nada encontrado para “{query}”.
          </p>
        )}
        <div className="ui-palette__footer" aria-hidden="true">
          <span>
            <kbd className="ui-kbd">↑</kbd>
            <kbd className="ui-kbd">↓</kbd> escolher
          </span>
          <span>
            <kbd className="ui-kbd">Enter</kbd> abrir
          </span>
          <span>
            <kbd className="ui-kbd">Esc</kbd> fechar
          </span>
        </div>
      </div>
    </div>
  );
}
