import { useEffect, useState, useSyncExternalStore } from "react";
import { useConvexConnectionState } from "convex/react";

/**
 * What the console knows about its connection (#664), from two signals that already arrive as
 * events, never by asking the server again: the browser's `online`/`offline` and the state of the
 * Convex WebSocket. The browser knows at once that the network is gone; the WebSocket notices a
 * server that stopped answering, but can take a while to notice a cut network.
 *
 * - `offline`: the browser says there is no network.
 * - `unreachable`: the network is there, but the WebSocket has been closed for `UNREACHABLE_MS`
 *   (the server is down, blocked or out of reach). A reconnect that ends sooner shows nothing.
 *
 * Writes sent meanwhile wait in the Convex client and go when the connection comes back;
 * `pendingWrites` counts them so the screen can say nothing was confirmed yet.
 */
export type ConnectionProblem = {
  kind: "offline" | "unreachable";
  pendingWrites: number;
};

/** How long a closed WebSocket waits before the screen calls the server unreachable. */
export const UNREACHABLE_MS = 5_000;

function subscribeOnline(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}
/** The browser's own view of the network; without a browser (tests, server) there is network. */
export function useBrowserOnline() {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

/** True once `condition` has held for `ms` without a break; false again as soon as it stops. */
function useHeldFor(condition: boolean, ms: number) {
  const [heldSince, setHeldSince] = useState<boolean>(false);
  useEffect(() => {
    if (!condition) return;
    const timer = setTimeout(() => setHeldSince(true), ms);
    return () => {
      clearTimeout(timer);
      setHeldSince(false);
    };
  }, [condition, ms]);
  return condition && heldSince;
}

export function useConnectionProblem(): ConnectionProblem | null {
  const online = useBrowserOnline();
  const state = useConvexConnectionState();
  const closedLong = useHeldFor(!state.isWebSocketConnected, UNREACHABLE_MS);
  const pendingWrites = state.inflightMutations + state.inflightActions;
  if (!online) return { kind: "offline", pendingWrites };
  if (closedLong) return { kind: "unreachable", pendingWrites };
  return null;
}

/**
 * One message at a time: a screen that already tells about the connection in the place of the
 * page (the session wait, a page whose code did not arrive) claims it, and the banner at the
 * bottom stays hidden meanwhile.
 */
let claims = 0;
const claimListeners = new Set<() => void>();
function subscribeClaims(onChange: () => void) {
  claimListeners.add(onChange);
  return () => void claimListeners.delete(onChange);
}
function changeClaims(by: number) {
  claims += by;
  for (const listener of claimListeners) listener();
}
export function useClaimConnectionMessage(active: boolean) {
  useEffect(() => {
    if (!active) return;
    changeClaims(1);
    return () => changeClaims(-1);
  }, [active]);
}
export function useConnectionMessageClaimed() {
  return useSyncExternalStore(
    subscribeClaims,
    () => claims > 0,
    () => false,
  );
}

/**
 * A page's code that did not download because the browser is offline. `lazyRouteComponent`
 * reloads the document when a chunk is missing (a deploy replaced it), and offline that reload
 * ends on the browser's error page, outside the console. With another message the router keeps
 * the failure in place of the page (`RouteError`), which retries when the network comes back.
 */
export class PageOfflineError extends Error {
  constructor(cause: unknown) {
    super("A página não carregou: o navegador está sem conexão.", { cause });
    this.name = "PageOfflineError";
  }
}
/** Wraps a route's `import()`: offline, its failure becomes `PageOfflineError`. */
export function offlineAware<M>(load: () => Promise<M>) {
  return () =>
    load().catch((error: unknown) => {
      throw typeof navigator !== "undefined" && !navigator.onLine
        ? new PageOfflineError(error)
        : error;
    });
}
