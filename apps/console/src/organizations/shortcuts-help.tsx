import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "../ui/button";
import { holdModalLayer, restoreFocus, trapTab } from "../ui/focus";

export type ShortcutRow = {
  keys: string[];
  label: string;
  /** Teclas em sequência ("G depois D"), não juntas. */
  sequence?: boolean;
  /** Outra tecla que faz o mesmo. */
  or?: string;
};
export type ShortcutSection = { title: string; rows: ShortcutRow[] };

/**
 * A lista dos atalhos do console, aberta com `?` ou pela paleta. Abre sem animação, como a
 * paleta: é um gesto de teclado. Esc, o botão ou um clique fora fecham e devolvem o foco.
 */
export function ShortcutsHelp({
  open,
  onClose,
  sections,
}: {
  open: boolean;
  onClose: () => void;
  sections: ShortcutSection[];
}) {
  if (!open || typeof document === "undefined") return null;
  return createPortal(<Panel onClose={onClose} sections={sections} />, document.body);
}

function Panel({ onClose, sections }: { onClose: () => void; sections: ShortcutSection[] }) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    const release = holdModalLayer();
    panel.current?.focus();
    return () => {
      release();
      restoreFocus(opener);
    };
  }, []);
  return (
    <div
      className="ui-dialog-backdrop ui-dialog-backdrop--instant"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        className="ui-dialog app-shortcuts"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "?") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
          }
          trapTab(event, panel.current);
        }}
      >
        <div className="app-shortcuts__head">
          <h2 id={`${id}-title`} className="ui-dialog__title">
            Atalhos de teclado
          </h2>
          <IconButton icon="close" label="Fechar" onClick={onClose} />
        </div>
        <p className="ui-dialog__description">
          Funcionam fora dos campos de texto. Em “G depois D”, aperte G, solte e aperte D.
        </p>
        {sections.map((section) => (
          <section key={section.title} className="app-shortcuts__section">
            <h3 className="app-shortcuts__title">{section.title}</h3>
            <dl className="app-shortcuts__list">
              {section.rows.map((row) => (
                <div key={row.label} className="app-shortcuts__row">
                  <dt>{row.label}</dt>
                  <dd>
                    {row.keys.map((key, index) => (
                      <span key={key} className="app-shortcuts__key">
                        {index > 0 && row.sequence && (
                          <span className="app-shortcuts__then">depois</span>
                        )}
                        <kbd className="ui-kbd">{key}</kbd>
                      </span>
                    ))}
                    {row.or && (
                      <>
                        <span className="app-shortcuts__then">ou</span>
                        <kbd className="ui-kbd">{row.or}</kbd>
                      </>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
