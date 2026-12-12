import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "./button";
import { holdModalLayer, restoreFocus, trapTab } from "./focus";
import { useOpenSnapshot, usePresence } from "./presence";

/**
 * Confirmação modal de uma ação com efeito. Abre com o foco em "Cancelar" (a opção segura),
 * prende o Tab, fecha com Esc ou no fundo e devolve o foco a quem abriu. O resto do console
 * fica `inert` enquanto está aberta. `onConfirm` resolve com a mensagem de erro, ou vazio no
 * sucesso; o diálogo espera o servidor e não fecha numa recusa.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  busyLabel,
  cancelLabel = "Cancelar",
  tone = "danger",
  onConfirm,
  returnFocusTo,
  settleMs = 0,
  initialFocus,
  confirmDisabled = false,
  wide = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  /** O que o botão diz enquanto o servidor responde, com o verbo da ação ("Revogando…"). */
  busyLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  onConfirm: () => Promise<string>;
  /** Para onde vai o foco se quem abriu sumiu (por exemplo, a linha removida). */
  returnFocusTo?: () => HTMLElement | null;
  /**
   * Tempo, depois de abrir, em que cliques no fundo e nos botões não contam, nem cliques
   * repetidos (`detail > 1`): o segundo clique ou toque de quem abriu com clique duplo não fecha
   * nem confirma. Zero mantém o comportamento de sempre.
   */
  settleMs?: number;
  /** Campo que recebe o foco ao abrir, quando a decisão pede um dado; senão, o Cancelar. */
  initialFocus?: () => HTMLElement | null;
  /** Confirmar fica desabilitado enquanto falta o dado que a decisão pede. */
  confirmDisabled?: boolean;
  /** Mais largo, para um texto longo de ler antes de decidir, como os termos de uso. */
  wide?: boolean;
}) {
  const id = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const { mounted: shown, closing } = usePresence(open, backdrop);
  const panel = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const openedAt = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    if (!open) return;
    mounted.current = true;
    opener.current = document.activeElement;
    openedAt.current = Date.now();
    const release = holdModalLayer();
    (initialFocus?.() ?? cancel.current)?.focus();
    return () => {
      release();
      restoreFocus(opener.current, returnFocusTo?.());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- returnFocusTo and initialFocus are read when opening or closing, not a reason to reopen.
  }, [open]);
  const view = useOpenSnapshot(open, {
    title,
    description,
    children,
    confirmLabel,
    busyLabel,
    cancelLabel,
    tone,
    confirmDisabled,
    busy,
    error,
  });
  if (!shown || typeof document === "undefined") return null;
  /** A click that belongs to the gesture that opened the dialog, not a decision. */
  function settling(event: { detail: number }) {
    return settleMs > 0 && (event.detail > 1 || Date.now() - openedAt.current < settleMs);
  }
  function close() {
    if (busy) return;
    setError("");
    onOpenChange(false);
  }
  async function confirm() {
    // The buttons are disabled while waiting: keep the focus inside the dialog.
    panel.current?.focus();
    setBusy(true);
    setError("");
    let failure: string;
    try {
      failure = await onConfirm();
    } catch {
      failure = "Não foi possível concluir. Confira sua conexão e tente novamente.";
    }
    if (!mounted.current) return;
    setBusy(false);
    if (failure) setError(failure);
    else onOpenChange(false);
  }
  return createPortal(
    <div
      ref={backdrop}
      className="ui-dialog-backdrop"
      data-state={closing ? "closed" : "open"}
      // Na saída, a camada só anima: nada nela recebe clique, toque ou foco.
      inert={closing || undefined}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !settling(event)) close();
      }}
    >
      <div
        ref={panel}
        className={wide ? "ui-dialog ui-dialog--wide" : "ui-dialog"}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={view.description ? `${id}-description` : undefined}
        aria-busy={view.busy || undefined}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            close();
            return;
          }
          trapTab(event, panel.current);
        }}
      >
        <h2 id={`${id}-title`} className="ui-dialog__title">
          {view.title}
        </h2>
        {view.description && (
          <p id={`${id}-description`} className="ui-dialog__description">
            {view.description}
          </p>
        )}
        {view.children && <div className="ui-dialog__body">{view.children}</div>}
        {view.error && (
          <p className="ui-error-text" role="alert">
            {view.error}
          </p>
        )}
        <div className="ui-dialog__actions">
          <Button
            ref={cancel}
            variant="secondary"
            onClick={(event) => {
              if (!settling(event)) close();
            }}
            disabled={view.busy}
          >
            {view.cancelLabel}
          </Button>
          <Button
            variant={view.tone}
            loading={view.busy}
            loadingLabel={view.busyLabel}
            disabled={view.confirmDisabled}
            onClick={(event) => {
              if (!settling(event)) void confirm();
            }}
          >
            {view.confirmLabel}
          </Button>
        </div>
        {view.busy && (
          <p className="ui-visually-hidden" role="status">
            Aguardando a confirmação do servidor.
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Aviso modal sem decisão: só informa e fecha apenas no botão. Clique no fundo e Esc não fazem
 * nada, para que ninguém o dispense sem ler. Mesmo foco e camada `inert` da confirmação.
 */
export function NoticeDialog({
  open,
  onClose,
  title,
  description,
  children,
  closeLabel = "Entendi",
  returnFocusTo,
  settleMs = 400,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  closeLabel?: string;
  /** Para onde vai o foco se quem abriu sumiu (por exemplo, o botão "Trocar para…"). */
  returnFocusTo?: () => HTMLElement | null;
  /** Como na confirmação: cliques do gesto que abriu (clique duplo) não fecham o aviso. */
  settleMs?: number;
}) {
  const id = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const { mounted: shown, closing } = usePresence(open, backdrop);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const openedAt = useRef(0);
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    openedAt.current = Date.now();
    const release = holdModalLayer();
    button.current?.focus();
    return () => {
      release();
      restoreFocus(opener.current, returnFocusTo?.());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- returnFocusTo is read when closing, not a reason to reopen.
  }, [open]);
  const view = useOpenSnapshot(open, { title, description, children, closeLabel });
  if (!shown || typeof document === "undefined") return null;
  /** A click that belongs to the gesture that opened the notice, not a dismissal. */
  function settling(event: { detail: number }) {
    return settleMs > 0 && (event.detail > 1 || Date.now() - openedAt.current < settleMs);
  }
  return createPortal(
    <div
      ref={backdrop}
      className="ui-dialog-backdrop"
      data-state={closing ? "closed" : "open"}
      // Na saída, a camada só anima: nada nela recebe clique, toque ou foco.
      inert={closing || undefined}
      // Only the button closes it: a click outside does nothing, not even take the focus away.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
    >
      <div
        ref={panel}
        className="ui-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={view.description ? `${id}-description` : undefined}
        tabIndex={-1}
        onKeyDown={(event) => {
          // Esc does not close it either; it only stays away from the console's shortcuts.
          if (event.key === "Escape") {
            event.stopPropagation();
            return;
          }
          trapTab(event, panel.current);
        }}
      >
        <h2 id={`${id}-title`} className="ui-dialog__title">
          {view.title}
        </h2>
        {view.description && (
          <p id={`${id}-description`} className="ui-dialog__description">
            {view.description}
          </p>
        )}
        {view.children && <div className="ui-dialog__body">{view.children}</div>}
        <div className="ui-dialog__actions">
          <Button
            ref={button}
            variant="primary"
            onClick={(event) => {
              if (!settling(event)) onClose();
            }}
          >
            {view.closeLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
