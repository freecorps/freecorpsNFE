import { useEffect, useRef } from "react";

/**
 * Atalhos de teclado de uma tecla só, no estilo "G depois D". Valem fora de campos de texto e de
 * camadas modais: quem digita num formulário nunca dispara navegação, e um diálogo aberto fica
 * com o teclado. Teclas com Ctrl, ⌘ ou Alt passam direto (são do navegador ou de ⌘K).
 */
export type KeyBindings = {
  /** Tecla solta ("?", "["), em minúscula quando é letra. */
  single?: Record<string, () => void>;
  /** Segunda tecla depois de `g`. */
  go?: Record<string, () => void>;
};

/** Quanto a sequência espera pela segunda tecla. */
const SEQUENCE_MS = 1500;

export function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (target as HTMLInputElement).type;
  return !["button", "checkbox", "radio", "submit", "reset", "file", "range", "color"].includes(
    type,
  );
}

/** Com uma camada modal aberta (paleta, diálogo, confirmação), o teclado é dela. */
export function modalOpen() {
  return (
    !!document.getElementById("root")?.hasAttribute("inert") ||
    !!document.querySelector('[aria-modal="true"]')
  );
}

export function useKeyBindings(bindings: KeyBindings, enabled = true) {
  const current = useRef(bindings);
  current.current = bindings;
  useEffect(() => {
    if (!enabled) return;
    let pendingGo = 0;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target) || modalOpen()) {
        pendingGo = 0;
        return;
      }
      const key = event.key.length === 1 ? event.key.toLocaleLowerCase("pt-BR") : event.key;
      const { single, go } = current.current;
      if (pendingGo && event.timeStamp - pendingGo <= SEQUENCE_MS) {
        pendingGo = 0;
        const run = go?.[key];
        if (run) {
          event.preventDefault();
          run();
        }
        return;
      }
      pendingGo = 0;
      if (key === "g" && go && Object.keys(go).length) {
        pendingGo = event.timeStamp || 1;
        return;
      }
      const run = single?.[event.key] ?? single?.[key];
      if (run) {
        event.preventDefault();
        run();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
