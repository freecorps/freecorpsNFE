import { useEffect, useMemo, useRef, useState } from "react";
import {
  useConvexAuth,
  useConvexConnectionState,
  useQueries,
  useQuery,
  type RequestForQueries,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Link, Outlet } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import { authClient } from "./auth";
import { convex } from "../lib/convex-client";
import { browserSessionHint } from "./session-hint";
import { organizationSlugOf, prewarmOrganization } from "../organizations/organization-prewarm";
import {
  forgetOrganization,
  hasPendingInvitation,
  leaveConsole,
  safeRedirect,
} from "./session-handoff";
import { Notice } from "../lib/route-errors";
import { AppShell } from "../organizations/app-shell";
import { useBaseEnvironment } from "../lib/deployment";
import { deploymentLabel, local, version } from "../lib/environment";
import { Button, buttonClass } from "../ui/button";
import { discardDrafts } from "../lib/form-drafts";
import { leaveForm } from "../lib/leave-guard";
import { Pending, SessionMessage } from "./session-layout";
type Profile = FunctionReturnType<typeof api.account.profile>;

/** How long a session refused under an open page waits for the one that replaces it. */
export const SESSION_REPLACE_MS = 5_000;

export function ProtectedLayout() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  // A session this browser holds (only a hint): the shell's frame instead of a full-screen wait,
  // and the session, the profile and the organization of the address asked all at once.
  const hint = browserSessionHint();
  // While the transport is still authenticating, the subscriptions travel after its token on the
  // connection; their answers count only once the server confirmed it (`isAuthenticated`).
  const asking = isAuthenticated || (isLoading && hint);
  const session = useQuery(api.access.session, asking ? {} : "skip");
  // The environment travels with the session, never before it (the wait asks nothing).
  const deployment = useBaseEnvironment(asking);
  // The profile goes together with the session, not after it. It refuses an ended session or an
  // unverified e-mail: `useQueries` hands that refusal back instead of throwing, so it is thrown
  // below only where the profile is needed, as the separate subscription did.
  // (`useQueries` resubscribes whenever this object changes identity: memoized.)
  const profileQuery = useMemo(
    (): RequestForQueries =>
      asking
        ? {
            profile: { query: api.account.profile, args: {} },
          }
        : {},
    [asking],
  );
  const answers: {
    profile?: Profile | Error;
  } = useQueries(profileQuery);
  const current = isAuthenticated ? session : undefined;
  const needsProfile = !!current && (local || !current.role);
  const profileAnswer = needsProfile ? answers.profile : undefined;
  const profile = profileAnswer instanceof Error ? undefined : profileAnswer;
  const pending =
    isLoading || (isAuthenticated && (current === undefined || (needsProfile && !profile)));
  // On `/app/<slug>`, the organization's context goes with the session too (organization-prewarm).
  const organizationSlug =
    typeof window === "undefined" ? undefined : organizationSlugOf(window.location.pathname);
  useEffect(() => {
    if (pending && asking && organizationSlug) prewarmOrganization(convex, organizationSlug);
  }, [pending, asking, organizationSlug]);
  // A session that ended without the menu's "Sair" takes this tab's unsaved drafts with it, like
  // the logout (form-drafts.ts), but only on an answer that says so: the server refused the
  // session and none replaced it, or Better Auth finished asking and has none (expired, signed
  // out in another tab, a 401). Convex's `isAuthenticated` alone also turns false when a token
  // refresh fails offline, the very drop the drafts survive; Better Auth keeps its data on a
  // network error. Drafts of another person never reach this one anyway (`claimDrafts`).
  const authSession = authClient.useSession();
  const person = authSession.data?.user;
  const [shown, setShown] = useState<{
    person: string;
    account: NonNullable<typeof current>;
    profile: Profile | undefined;
  } | null>(null);
  // Turning the second factor on or off replaces the session: the server deletes the old one, and
  // says so on the connection, before this browser receives the new one. The refusal of a session
  // whose page was open counts as its end only when no other took its place meanwhile (#1195). It
  // lasts until the new token's own answer, so also while the transport authenticates again.
  const refused = asking && session === null;
  const [refusalStands, setRefusalStands] = useState(false);
  if (!refused && refusalStands) setRefusalStands(false);
  const replacing =
    refused && !refusalStands && shown && shown.person === person?.id ? shown : null;
  const awaitingReplacement = !!replacing;
  useEffect(() => {
    if (!awaitingReplacement) return;
    const timer = setTimeout(() => setRefusalStands(true), SESSION_REPLACE_MS);
    return () => clearTimeout(timer);
  }, [awaitingReplacement]);
  const ended =
    (isAuthenticated && current === null && !replacing) ||
    (!authSession.isPending &&
      authSession.data === null &&
      (!authSession.error || authSession.error.status === 401));
  useEffect(() => {
    if (ended) discardDrafts();
  }, [ended]);
  // Better Auth did not answer (network down, server out of reach): no session is not proof the
  // session ended, so the person is not sent to the login (#664). It asks again by itself when
  // the browser goes back online; a server that comes back shows as a new Convex connection.
  // While asking again it stays so: Better Auth clears the error during the refetch, which
  // would flash "Entre para continuar." before the answer.
  const [unanswered, setUnanswered] = useState(false);
  const failedNow =
    !isAuthenticated &&
    !authSession.isPending &&
    !!authSession.error &&
    authSession.error.status !== 401;
  if (failedNow !== unanswered && (failedNow || !authSession.isRefetching))
    setUnanswered(failedNow);
  const sessionUnanswered = failedNow || (unanswered && !isAuthenticated);
  const connections = useConvexConnectionState().connectionCount;
  const seenConnections = useRef(connections);
  useEffect(() => {
    if (connections === seenConnections.current) return;
    seenConnections.current = connections;
    if (sessionUnanswered) authClient.$store.notify("$sessionSignal");
  }, [connections, sessionUnanswered]);
  // A new login of the same person (`useRecentLogin`) makes the transport authenticate again. The
  // page stays mounted meanwhile: the action it repeats answers there, and a secret shown only
  // once has nowhere else to appear (#1149). Another person, or none, waits as on a first load.
  // Better Auth changes the person before the transport does: only the account the server answered
  // for this same person is kept.
  if (!pending && !replacing) {
    const next =
      person && current?.email === person.email
        ? { person: person.id, account: current, profile }
        : null;
    if (
      next?.person !== shown?.person ||
      next?.account !== shown?.account ||
      next?.profile !== shown?.profile
    )
      setShown(next);
  }
  // A refused session keeps no page: its queries were refused too, and would show as errors.
  const kept =
    pending && !refused && !sessionUnanswered && shown && shown.person === person?.id
      ? shown
      : null;
  const [signOutError, setSignOutError] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  if (profileAnswer instanceof Error) throw profileAnswer;
  /**
   * Ends the session, then leaves the console with a full load: the menu's "Sair" goes to the
   * landing (`/`, served outside the SPA), an invalid session to the login with the page it was
   * on. The load closes every subscription at once, so the ended session never shows the
   * "invalid session" screen on the way out, and `replace` keeps Back from reopening the page.
   */
  async function signOut(destination: string) {
    setSigningOut(true);
    setSignOutError(false);
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error("Sign out failed");
      forgetOrganization();
      discardDrafts();
      convex.clearAuth();
      // "Encerrando sua sessão…" stays until the next page replaces this one.
      leaveConsole(destination);
    } catch {
      setSignOutError(true);
      setSigningOut(false);
    }
  }
  function loginReturningHere() {
    // The return address keeps the page's query (company, filters, the open record).
    const path = typeof window === "undefined" ? "" : window.location.pathname;
    const search = typeof window === "undefined" ? "" : window.location.search;
    return safeRedirect(path + search) ?? safeRedirect(path);
  }
  if (signingOut)
    return (
      <SessionMessage title="Encerrando sua sessão…" role="status">
        <p className="auth-card__description">Aguardando a confirmação do servidor.</p>
      </SessionMessage>
    );
  if (signOutError)
    return (
      <SessionMessage title="Não foi possível confirmar a saída" role="alert">
        <p className="auth-card__description">
          Verifique sua conexão. Entre novamente e tente encerrar a sessão.
        </p>
        <a className={buttonClass({ variant: "primary", block: true })} href="/login">
          Ir para o login
        </a>
      </SessionMessage>
    );
  const shell = {
    tools: {
      diagnostics: current?.role === "operator",
      prototype: import.meta.env.DEV,
      components: import.meta.env.DEV,
    },
    environment: deploymentLabel,
    deployment,
    version,
    onSignOut: () => leaveForm(() => void signOut("/")),
    signingOut,
  };
  // With a session in this browser the wait happens inside the shell's frame, without any private
  // data; it is the same AppShell that then receives the account, so nothing remounts.
  if ((pending && !kept) || replacing || sessionUnanswered)
    return hint ? (
      <AppShell account={null} {...shell}>
        <Pending sessionUnanswered={sessionUnanswered} />
      </AppShell>
    ) : (
      <Pending sessionUnanswered={sessionUnanswered} />
    );
  // The transport still holds a token the server no longer accepts (an ended session, a removed
  // account). The login would see the token and send the person back here: end it instead.
  if (isAuthenticated && current === null)
    return (
      <SessionMessage eyebrow="Acesso protegido" title="Sua sessão não é mais válida">
        <p className="auth-card__description">
          O servidor não reconheceu a sessão deste navegador. Saia e entre novamente para continuar.
        </p>
        <Button
          variant="primary"
          block
          onClick={() => {
            const redirect = loginReturningHere();
            void signOut(redirect ? `/login?${new URLSearchParams({ redirect })}` : "/login");
          }}
        >
          Sair e entrar novamente
        </Button>
      </SessionMessage>
    );
  const account = kept?.account ?? current;
  if (!account || !(isAuthenticated || kept)) {
    // Client-side navigation keeps an invitation opened from the e-mail link in memory.
    const redirect = loginReturningHere();
    const invitation =
      typeof window !== "undefined" && window.location.pathname === "/accept-invitation";
    return (
      <SessionMessage
        eyebrow={invitation ? "Convite" : "Acesso protegido"}
        title="Entre para continuar"
      >
        <p className="auth-card__description">
          {invitation
            ? hasPendingInvitation()
              ? "Entre com o e-mail que recebeu o convite. Em seguida você confere a organização e o papel antes de aceitar."
              : "Entre com o e-mail que recebeu o convite para aceitá-lo."
            : "Sua sessão terminou ou você ainda não entrou neste navegador."}
        </p>
        <Link
          to="/login"
          search={redirect ? { redirect } : {}}
          className={buttonClass({ variant: "primary", block: true })}
        >
          Ir para o login
        </Link>
      </SessionMessage>
    );
  }
  const accountProfile = kept ? kept.profile : profile;
  const roleLabel =
    account.role === "operator"
      ? "Operador"
      : account.role === "viewer"
        ? "Leitura"
        : accountProfile
          ? "Conta verificada"
          : "Sem permissão";
  return (
    <AppShell account={{ name: account.name, role: roleLabel }} {...shell}>
      {account.role || accountProfile ? (
        <Outlet />
      ) : (
        <Notice eyebrow="Permissão necessária" title="Acesso não autorizado">
          Sua conta está autenticada, mas não tem permissão para este painel. Peça acesso a quem
          administra este painel.
        </Notice>
      )}
    </AppShell>
  );
}
