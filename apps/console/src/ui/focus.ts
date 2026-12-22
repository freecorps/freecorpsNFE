/** Foco dentro de diálogos, gavetas e menus: o que recebe Tab e como prendê-lo. */
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function focusableIn(container: HTMLElement | null) {
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => !element.closest("[inert]") && !element.hasAttribute("hidden"),
  );
}

/** Mantém Tab e Shift+Tab dentro do contêiner. Devolve true quando tratou a tecla. */
export function trapTab(
  event: { key: string; shiftKey: boolean; preventDefault(): void },
  container: HTMLElement | null,
) {
  if (event.key !== "Tab" || !container) return false;
  const items = focusableIn(container);
  if (!items.length) {
    event.preventDefault();
    container.focus();
    return true;
  }
  const first = items[0]!,
    last = items[items.length - 1]!;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !container.contains(active))) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && (active === last || !container.contains(active))) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/**
 * Enquanto uma camada modal está aberta, o resto do console fica `inert` (fora do Tab e do leitor
 * de tela). Conta as camadas abertas para que fechar uma não libere a outra.
 */
let layers = 0;
export function holdModalLayer() {
  const root = typeof document === "undefined" ? null : document.getElementById("root");
  layers++;
  root?.setAttribute("inert", "");
  const unlock = lockDocumentScroll();
  return () => {
    layers = Math.max(0, layers - 1);
    if (!layers) root?.removeAttribute("inert");
    unlock();
  };
}

/** The palette and the menus open now, by what closes each. */
const popups = new Set<() => void>();
/** Keeps `close` within reach of `closePopups` while the layer is open; returns the release. */
export function holdPopup(close: () => void) {
  popups.add(close);
  return () => void popups.delete(close);
}
/**
 * Closes the palette or menu open over the console, for a question that no click or key asked, as
 * the browser's Back: one of their commands would take the place of the exit waiting for the
 * answer. Call it together with opening the dialog, so the focus goes back to whoever opened the
 * layer before the dialog takes it.
 */
export function closePopups() {
  for (const close of popups) close();
}

/**
 * Trava a rolagem da página enquanto uma camada cobre o console (gaveta, diálogo, paleta): sem
 * isso, o arrasto no fundo rola o conteúdo atrás, sobretudo no iOS. Conta as travas como
 * `holdModalLayer`. Quando a página tinha barra de rolagem, a calha fica reservada (`gutter`)
 * para o conteúdo não pular de lado ao travar.
 */
let scrollLocks = 0;
export function lockDocumentScroll() {
  const html = typeof document === "undefined" ? null : document.documentElement;
  if (html && !scrollLocks++) {
    const scrollbar = window.innerWidth > html.clientWidth;
    html.dataset.scrollLock = scrollbar ? "gutter" : "";
  }
  let released = false;
  return () => {
    if (released || !html) return;
    released = true;
    if (!--scrollLocks) delete html.dataset.scrollLock;
  };
}

/**
 * Devolve o foco a quem abriu, se ainda estiver na página. O Safari não foca o botão no clique:
 * quem abriu fica sendo o `body`, e o foco vai para `fallback`, como se o botão tivesse saído. O
 * mesmo vale para quem abriu e ficou escondido, como o link da gaveta que fechou.
 */
export function restoreFocus(target: Element | null, fallback?: HTMLElement | null) {
  const element =
    target instanceof HTMLElement && target !== document.body && target.isConnected
      ? target
      : fallback;
  element?.focus({ preventScroll: true });
  if (fallback && document.activeElement !== element) fallback.focus({ preventScroll: true });
}
