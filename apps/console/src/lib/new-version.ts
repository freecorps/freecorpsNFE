import { useSyncExternalStore } from "react";
import { version } from "./environment";

/**
 * A tab opened before a deploy keeps the old bundle against the new backend (#682). The console
 * reads the revision the site serves (`/build.json`, the same file the uptime monitor reads) when
 * the tab comes back to the front, and every `CHECK_EVERY_MS` while it is visible, and suggests a
 * reload once the revision differs from its own. Never in a hidden tab, never more than once per
 * `MIN_GAP_MS`, and not at all in a build without a published revision (local and dirty builds).
 */
export const CHECK_EVERY_MS = 15 * 60_000;
export const MIN_GAP_MS = 60_000;
const SHA = /^[a-f0-9]{40}$/;

/**
 * Watches the published revision until it differs from `current`, then calls `onNewer` once and
 * stops. A failed read (offline, server down, not JSON) waits for the next chance: the connection
 * has its own message.
 */
export function watchPublishedVersion(
  current: string,
  onNewer: () => void,
  { request = fetch, now = Date.now }: { request?: typeof fetch; now?: () => number } = {},
) {
  if (!SHA.test(current)) return () => {};
  // The page has just loaded this revision: the first read waits for the gap.
  let lastAt = now();
  let stopped = false;
  const check = () => {
    if (stopped || document.visibilityState !== "visible" || now() - lastAt < MIN_GAP_MS) return;
    lastAt = now();
    request("/build.json", { cache: "no-store", headers: { accept: "application/json" } })
      .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
      .then((body) => {
        const sha = (body as { sha?: unknown } | null)?.sha;
        if (stopped || typeof sha !== "string" || !SHA.test(sha) || sha === current) return;
        stop();
        onNewer();
      })
      .catch(() => {});
  };
  const timer = setInterval(check, CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  function stop() {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("focus", check);
  }
  return stop;
}

/** One watch for the whole tab, alive while some component asks for it. */
let published = false;
let stopWatch: (() => void) | null = null;
const listeners = new Set<() => void>();
function subscribe(onChange: () => void) {
  listeners.add(onChange);
  if (!stopWatch && !published)
    stopWatch = watchPublishedVersion(version, () => {
      published = true;
      stopWatch = null;
      for (const listener of listeners) listener();
    });
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      stopWatch?.();
      stopWatch = null;
    }
  };
}

/** True once the site serves a revision other than the one running in this tab. */
export function useNewVersionPublished() {
  return useSyncExternalStore(
    subscribe,
    () => published,
    () => false,
  );
}
