import { ConvexReactClient } from "convex/react";

/**
 * A new login of the same person swaps the token under the open page (`useRecentLogin`). The auth
 * provider does it as `clearAuth` followed by `setAuth` in the same commit, and the first would
 * run every query of the page again without a session, all refused. Here a `clearAuth` right
 * before a `setAuth` is dropped: the new token replaces the old one on the connection (#1149).
 */
export class ConsoleConvexClient extends ConvexReactClient {
  #clearing = false;
  #turn = 0;
  override clearAuth() {
    this.#clearing = true;
    queueMicrotask(() => {
      if (this.#clearing) super.clearAuth();
      this.#clearing = false;
    });
  }
  override setAuth(...[fetchToken, onChange, ...rest]: Parameters<ConvexReactClient["setAuth"]>) {
    this.#clearing = false;
    const turn = ++this.#turn;
    const changed = (isAuthenticated: boolean) => {
      // No new token came: the clear dropped above is due after all, or the connection would keep
      // the previous session. Only once the client resumed the socket it paused for the token.
      if (!isAuthenticated)
        setTimeout(() => {
          if (turn === this.#turn) this.clearAuth();
        }, 0);
      onChange?.(isAuthenticated);
    };
    super.setAuth(fetchToken, changed, ...rest);
  }
}
