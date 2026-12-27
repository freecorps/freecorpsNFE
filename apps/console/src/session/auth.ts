import { createAuthClient } from "better-auth/react";
import { convexClient, crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import { emailOTPClient, twoFactorClient } from "better-auth/client/plugins";

const baseURL = import.meta.env.PROD
  ? window.location.origin
  : import.meta.env.VITE_CONVEX_SITE_URL;
/** Where the cross-domain plugin keeps the cookies of this browser. */
const COOKIES = "better-auth_cookie";

export const authClient = createAuthClient({
  baseURL,
  plugins: [convexClient(), crossDomainClient(), emailOTPClient(), twoFactorClient()],
});

/**
 * A login beside the open session, with its cookies in memory. With a second factor, the answer to
 * the password expires the session cookie, and the code opens a new session only without one: in
 * `authClient`, giving up at the code would log the person out (#1377). `adopt` puts the finished
 * login in place of the open session.
 */
export function createSideLogin() {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const client = createAuthClient({
    baseURL,
    plugins: [crossDomainClient({ storage }), twoFactorClient()],
  });
  const read = (source: Pick<Storage, "getItem">) =>
    JSON.parse(source.getItem(COOKIES) ?? "{}") as Record<string, unknown>;
  return {
    client,
    adopt() {
      localStorage.setItem(COOKIES, JSON.stringify({ ...read(localStorage), ...read(storage) }));
      authClient.$store.notify("$sessionSignal");
    },
  };
}

// The cross-domain cookie lives in localStorage. Refresh the session when another
// tab replaces or clears it; each protected Convex function still checks the DB.
if (typeof window !== "undefined") {
  const changed = (event: StorageEvent) => {
    if (event.key === COOKIES || event.key === null) authClient.$store.notify("$sessionSignal");
  };
  window.addEventListener("storage", changed);
  import.meta.hot?.dispose(() => window.removeEventListener("storage", changed));
}
