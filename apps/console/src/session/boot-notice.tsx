import { useRouterState, type AnyRouter } from "@tanstack/react-router";

/**
 * The notice of console.html ("Carregando o painel…") stays until the router shows its first
 * route. React clears `#root` on its first commit, and the router shows nothing until the page's
 * code arrives or its pending time passes: without this, a blank frame of 0.1 to 0.2 s sat between
 * the notice and the frame (#605). The notice leaves in the same commit the route arrives in.
 */
export function BootNotice({ router, notice }: { router: AnyRouter; notice: string | null }) {
  const waiting = useRouterState({ router, select: (state) => state.matches.length === 0 });
  return waiting ? notice : null;
}
