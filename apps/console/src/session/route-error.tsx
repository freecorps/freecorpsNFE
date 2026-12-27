import { useEffect, useEffectEvent, useRef } from "react";
import { useConvexConnectionState } from "convex/react";
import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { PageOfflineError, useBrowserOnline, useClaimConnectionMessage } from "../lib/connection";
import { retrySections } from "../lib/route-component";
import { ErrorNotice, Notice } from "../lib/route-errors";
import { keepPlace } from "../lib/screen";
import { Button } from "../ui/button";

/** Error of a route, in the place of that route: the shell stays around a page that failed. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const retry = () => {
    retrySections();
    reset();
    // A chunk or a load that failed is fetched again; a page that threw renders again.
    void router.invalidate();
  };
  // Only for the click: a retry that comes with the network leaves the focus where it is.
  const pressRetry = () => {
    keepPlace();
    retry();
  };
  // Leaving by the menu too: the section would open next time on the failure it kept.
  useEffect(() => retrySections, []);
  const offline = error instanceof PageOfflineError;
  const online = useBrowserOnline();
  const connections = useConvexConnectionState().connectionCount;
  useClaimConnectionMessage(offline && !online);
  // A page whose code did not arrive offline downloads it again when the network is back, and
  // again on each new Convex connection, which proves the network answers (the `online` event
  // can come before DNS does).
  const retryOffline = useEffectEvent(() => {
    if (offline && online) retry();
  });
  // Only on a change after the notice showed (the network or a connection coming back), never on
  // its first render: a failure right after `online` would otherwise retry again at once, in a
  // burst until the grace ends.
  const seen = useRef({ online, connections });
  useEffect(() => {
    const before = seen.current;
    seen.current = { online, connections };
    if (before.online !== online || before.connections !== connections) retryOffline();
  }, [online, connections]);
  if (offline)
    return (
      <Notice
        eyebrow="Conexão"
        title="Esta página não carregou: sem conexão com a internet"
        action={<Button onClick={pressRetry}>Tentar novamente</Button>}
      >
        Ela abre sozinha quando a conexão voltar. Você continua no painel e nada foi alterado.
      </Notice>
    );
  return <ErrorNotice error={error} onRetry={pressRetry} />;
}
