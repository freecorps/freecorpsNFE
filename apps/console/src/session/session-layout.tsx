import { Suspense, useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { useConvexAuth, useConvexConnectionState } from "convex/react";
import {
  Outlet,
  useRouter,
  useRouterState,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { ErrorBoundary, ErrorNotice, Notice } from "../lib/route-errors";
import { Button } from "../ui/button";
import { AuthLayout } from "./auth-layout";
import { PageSkeleton } from "../ui/layout";
import {
  PageOfflineError,
  useBrowserOnline,
  useClaimConnectionMessage,
  useConnectionProblem,
} from "../lib/connection";
import { ConnectionBanner, ConnectionNotice } from "../lib/connection-notice";
import { ScreenAnnouncer } from "../lib/screen";
import { FocusKeeper } from "../lib/focus-keeper";
/**
 * The session is being checked: the authentication transport or the server's answer. The same
 * page skeleton as the organization's wait and the page's code (`PageSkeleton`), so the cold load
 * goes from one to the next without anything on screen changing (#565). Without network, or with
 * a server that does not answer, the wait says so instead of checking forever (#664); the check
 * goes on by itself and the console opens when the connection comes back.
 */
export function Pending({ sessionUnanswered = false }: { sessionUnanswered?: boolean }) {
  // Better Auth could not answer the session (network or server): the server is out of reach
  // even while the WebSocket has not noticed it yet.
  const problem =
    useConnectionProblem() ??
    (sessionUnanswered
      ? { kind: "unreachable" as const, pendingWrites: 0, pendingActions: 0 }
      : null);
  if (problem) return <ConnectionNotice problem={problem} />;
  return <PageSkeleton label="Verificando sua sessão…" />;
}
/**
 * A page's code is still arriving. Inside the console it takes the place of the page only, under
 * the shell; on the account screens (outside the shell), of the whole page.
 */
export function PagePending() {
  return <PageSkeleton label="Carregando a página…" />;
}

/** Error of a route, in the place of that route: the shell stays around a page that failed. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const retry = () => {
    reset();
    // A chunk or a load that failed is fetched again; a page that threw renders again.
    void router.invalidate();
  };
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
        title="Esta página não carregou: sem conexão com a internet."
        action={<Button onClick={retry}>Tentar novamente</Button>}
      >
        Ela abre sozinha quando a conexão voltar. Você continua no painel e nada foi alterado.
      </Notice>
    );
  return <ErrorNotice error={error} onRetry={retry} />;
}

/**
 * Root frame: the skip link and the last error boundary. Each layout draws its own chrome: the
 * account pages (`AuthLayout`) show the environment and the version; the console (`AppShell`)
 * shows them in the sidebar. The boundary forgets a failure when the address or the session
 * changes, without remounting the tree while nothing failed. It also names each screen in the
 * tab and keeps the focus where a keyboard user can find it (#657).
 */
export function Frame() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { isAuthenticated } = useConvexAuth();
  return (
    <>
      <a className="app-skip-link" href="#main">
        Pular para o conteúdo
      </a>
      <ErrorBoundary resetKey={`${pathname}:${isAuthenticated}`}>
        <Suspense fallback={<PagePending />}>
          <Outlet />
        </Suspense>
      </ErrorBoundary>
      <ConnectionBanner />
      <ScreenAnnouncer />
      <FocusKeeper />
    </>
  );
}

/** Session states outside the shell: ending, failed to end, signed out. */
export function SessionMessage({
  eyebrow,
  title,
  children,
  role,
}: {
  eyebrow?: string;
  title: string;
  children: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <AuthLayout>
      <section className="auth-card" role={role} aria-labelledby="session-title">
        {eyebrow && <p className="auth-card__eyebrow">{eyebrow}</p>}
        <h1 id="session-title" className="auth-card__title">
          {title}
        </h1>
        <div className="auth-status">{children}</div>
      </section>
    </AuthLayout>
  );
}
