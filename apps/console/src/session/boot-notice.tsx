import { useState, type ReactNode } from "react";
import { useRouterState, type AnyRouter } from "@tanstack/react-router";

/**
 * The notice of console.html ("Carregando o painel…") stays until the router shows its first
 * route. React clears `#root` on its first commit, and the router shows nothing until the page's
 * code arrives or its pending time passes: without this, a blank frame of 0.1 to 0.2 s sat between
 * the notice and the frame (#605). The notice leaves in the same commit the route arrives in.
 */
export function BootNotice({ router, notice }: { router: AnyRouter; notice: ReactNode }) {
  const waiting = useRouterState({ router, select: (state) => state.matches.length === 0 });
  return waiting ? notice : null;
}

/**
 * The same markup as the notice of console.html (`boot-loading.css`): React replaces that node
 * with this one on its first commit. `startedAt` is when the HTML spinner started turning, on the
 * `performance.now()` clock: the new spinner starts at the same angle, without a jump.
 */
export function BootLoading({ label, startedAt }: { label: string; startedAt: number }) {
  const [delay] = useState(() =>
    typeof performance === "undefined" ? 0 : -(performance.now() - startedAt),
  );
  return (
    <div className="boot-loading" role="status" aria-live="polite">
      <span
        className="boot-loading__spinner"
        style={{ animationDelay: `${Math.round(delay)}ms` }}
        aria-hidden="true"
      />
      <p className="boot-loading__label">{label}</p>
    </div>
  );
}

/**
 * What `#root` of the static HTML holds before React: the loading notice, as `BootLoading`, or
 * the text a static page put in its place (a legal page, `legal-static.tsx`), as plain text.
 */
export function readBootNotice(root: HTMLElement): ReactNode {
  const loading = root.querySelector(".boot-loading");
  if (!loading) return root.textContent;
  const label = loading.querySelector(".boot-loading__label")?.textContent?.trim() ?? "";
  const spinner = loading.querySelector(".boot-loading__spinner");
  const elapsed = Number(spinner?.getAnimations?.()[0]?.currentTime ?? 0);
  const startedAt = typeof performance === "undefined" ? 0 : performance.now() - elapsed;
  return <BootLoading label={label} startedAt={startedAt} />;
}
