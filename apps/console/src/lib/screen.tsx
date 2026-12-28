import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouterState } from "@tanstack/react-router";

/**
 * The name of each screen (#657): every route that shows a page declares it in `staticData`
 * (`routes.tsx`), a text or one made from the route's parameters. The deepest match that has one
 * names the browser tab, so each screen has its own title (WCAG 2.4.2).
 */
declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    title?: string | ((params: Record<string, string>) => string);
  }
}

export const productName = "Freecorps Fiscal";
export const notFoundTitle = "Página não encontrada";

type TitledMatch = {
  staticData?: { title?: string | ((params: Record<string, string>) => string) };
  params: Record<string, string>;
};
/** The screen's name for the matches the router shows; no named match is a missing page. */
export function screenTitle(matches: readonly TitledMatch[]): string {
  for (let index = matches.length - 1; index >= 0; index--) {
    const match = matches[index];
    const title = match?.staticData?.title;
    if (title) return typeof title === "function" ? title(match.params) : title;
  }
  return notFoundTitle;
}
export const documentTitle = (screen: string) => `${screen} · ${productName}`;

/**
 * The record a detail screen shows (a company, a document, an issuance) arrives with its data,
 * not with the address: the detail names it here while mounted, and the tab reads
 * "<record> · <screen>". Pass the heading's name, never an access key, CNPJ or value: the tab
 * title stays in the browser history.
 */
let recordName: string | null = null;
const recordListeners = new Set<() => void>();
function setRecordName(name: string | null) {
  recordName = name;
  for (const listener of recordListeners) listener();
}
function subscribeRecordName(listener: () => void) {
  recordListeners.add(listener);
  return () => {
    recordListeners.delete(listener);
  };
}
export function useRecordTitle(name: string | null | undefined) {
  useEffect(() => {
    if (!name) return;
    setRecordName(name);
    return () => setRecordName(null);
  }, [name]);
}
export const recordScreenTitle = (screen: string, record: string | null) =>
  record ? `${record} · ${screen}` : screen;

/**
 * Whether the person already pressed a key or a pointer on this page. The redirects of a cold
 * load (`/` to `/console` to the organization) are navigations too, and none of them is the
 * person's: until they act, the focus stays where the browser put it, so the first Tab still
 * reaches "Pular para o conteúdo".
 */
let acted = false;
export function personActed(): boolean {
  return acted;
}
if (typeof document !== "undefined") {
  const mark = () => {
    acted = true;
  };
  document.addEventListener("keydown", mark, { capture: true, once: true });
  document.addEventListener("pointerdown", mark, { capture: true, once: true });
}

/**
 * The page's main heading, ready to take the focus: inside the content when there is a shell,
 * else the first one.
 */
export function pageHeading(): HTMLElement | null {
  const heading =
    document.querySelector<HTMLElement>("#main h1") ?? document.querySelector<HTMLElement>("h1");
  if (heading && !heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  return heading;
}

/**
 * Says which screen opened (#657). The tab takes the screen's title; after a navigation to
 * another address (not the first load, nor a change of filters in the query), the focus goes to
 * the new page's `h1`, which a screen reader then reads, as a page load would; never before the
 * person acted on the page (`personActed`). A page whose
 * heading arrives with its data gets the focus when the heading shows. The focus stays where it
 * is when it is inside the page (a section link that stays on screen, or a control the person
 * already reached) or when the person moved it elsewhere meanwhile.
 */
export function ScreenAnnouncer() {
  const screen = useRouterState({ select: (state) => screenTitle(state.matches) });
  const record = useSyncExternalStore(subscribeRecordName, () => recordName);
  const title = recordScreenTitle(screen, record);
  useEffect(() => {
    document.title = documentTitle(title);
  }, [title]);

  const pathname = useRouterState({ select: (state) => state.resolvedLocation?.pathname });
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    const first = shown.current === undefined;
    shown.current = pathname;
    if (first || !personActed()) return;
    // The element that had the focus when the navigation finished: usually the link followed.
    const start = document.activeElement;
    const settle = () => {
      const active = document.activeElement;
      // A control of the page keeps the focus; a link of the menu gives it to the heading.
      if (!focusLost() && (active !== start || document.getElementById("main")?.contains(active)))
        return true;
      const heading = pageHeading();
      if (!heading) return false;
      heading.focus({ preventScroll: true });
      return true;
    };
    if (settle()) return;
    const observer = new MutationObserver(() => {
      if (settle()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname]);
  return null;
}

/**
 * Call it right before a control that leaves the screen when it works, as "Tentar novamente" does.
 * Once the control is gone, the focus goes to the last heading before it that stayed; when the
 * whole page left with it, to the page's heading as soon as one shows. A focus that already has
 * another place stays there.
 */
export function keepPlace() {
  const pressed = document.activeElement;
  if (!pressed || focusLost()) return;
  const headings = [...document.querySelectorAll<HTMLElement>("#main :is(h1, h2, h3, h4)")]
    .filter(
      (heading) => heading.compareDocumentPosition(pressed) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
    .reverse();
  const observer = new MutationObserver(() => {
    if (document.activeElement === pressed) return;
    if (focusLost()) {
      const heading =
        headings.find(
          (candidate) =>
            candidate.isConnected && !candidate.closest("[hidden], details:not([open])"),
        ) ?? pageHeading();
      if (!heading) return;
      if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    observer.disconnect();
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

/**
 * Whether the focus has nowhere useful: on the body, on the content's frame, or on a control the
 * screen just hid (the browser moves it to the body only later).
 */
export function focusLost(): boolean {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    active === document.getElementById("main") ||
    !!active.closest("[hidden]")
  );
}
