// @vitest-environment jsdom
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { PagePending, Pending } from "./session-layout";
import { ProtectedLayout, SESSION_REPLACE_MS } from "./protected-layout";
import { PageSkeleton } from "../ui/layout";
import { discardDrafts, hasDraft, useFormDraft } from "../lib/form-drafts";

const state = vi.hoisted(() => ({
  authenticated: true,
  loading: false,
  session: null as null | undefined | { name: string; email?: string; role: null | "operator" },
  profile: undefined as undefined | Error | { name: string },
  asked: [] as string[],
  signOut: vi.fn(async (): Promise<{ error: unknown }> => ({ error: null })),
  clearAuth: vi.fn(),
  leave: vi.fn(),
  /** Better Auth's session store, as `useSession` reads it. */
  authSession: {} as {
    data: unknown;
    isPending: boolean;
    isRefetching?: boolean;
    error: { status: number } | null;
  },
}));
vi.mock("./auth", () => ({
  authClient: { signOut: state.signOut, useSession: () => state.authSession },
}));
vi.mock("./session-handoff", async (original) => ({
  ...(await original<typeof import("./session-handoff")>()),
  leaveConsole: state.leave,
}));
// `useQueries` answers each entry as the `useQuery` mock does.
const withQueries = vi.hoisted(
  () =>
    <M extends { useQuery: (query: never, args: unknown) => unknown }>(mocked: M) => ({
      ...mocked,
      useQueries: (queries: Record<string, { query: never; args: unknown }>) =>
        Object.fromEntries(
          Object.entries(queries).map(([key, { query, args }]) => [
            key,
            mocked.useQuery(query, args),
          ]),
        ),
    }),
);
vi.mock("convex/react", async (original) =>
  withQueries({
    ...(await original<typeof import("convex/react")>()),
    ConvexReactClient: class {
      connectionState() {}
      prewarmQuery() {}
      clearAuth() {
        state.clearAuth();
      }
    },
    useConvexAuth: () => ({ isAuthenticated: state.authenticated, isLoading: state.loading }),
    useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
    useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      state.asked.push(name);
      if (name === "access:session") return state.session;
      if (name === "account:profile") return state.profile;
      return undefined;
    },
  }),
);
// The shell needs a router; here it only shows whether it waits (no account) or is ready, and
// its account menu's "Sair".
vi.mock("../organizations/app-shell", () => ({
  AppShell: ({
    account,
    children,
    onSignOut,
  }: {
    account: { name: string } | null;
    children: unknown;
    onSignOut: () => void;
  }) =>
    createElement(
      "div",
      { "data-shell": account ? `pronto:${account.name}` : "aguardando" },
      createElement("button", { onClick: onSignOut }, "Sair"),
      children as never,
    ),
  HomeLink: ({ children }: { children: unknown }) => createElement("a", null, children as never),
}));
// The login link navigates inside the console, so an invitation opened from the e-mail stays in
// memory; outside a router it renders as a plain anchor with the return path.
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Outlet: () => createElement("span", null, "página"),
  Link: ({ children, to, search }: { children: unknown; to: string; search?: object }) =>
    createElement(
      "a",
      { href: `${to}?${new URLSearchParams(search as Record<string, string>)}` },
      children as never,
    ),
}));

// Relógio fixo: as fixtures são relativas a este instante, longe de virada de dia e de mês
// (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  // Drafts live in this tab's memory across tests; each one starts without them.
  discardDrafts();
  state.authSession = { data: { session: { id: "s" } }, isPending: false, error: null };
  state.authenticated = true;
  state.loading = false;
  state.session = null;
  state.profile = undefined;
  state.asked = [];
  state.signOut.mockReset().mockResolvedValue({ error: null });
  state.clearAuth.mockReset();
  state.leave.mockReset();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(cleanup);

/** What the Better Auth cross-domain plugin keeps after a login in this browser. */
function storeSession() {
  window.localStorage.setItem(
    "better-auth_cookie",
    JSON.stringify({
      "better-auth.session_token": {
        value: "sintetico",
        expires: new Date(Date.now() + 3_600_000).toISOString(),
      },
    }),
  );
}

it("never uses an answer before the server confirmed the token", () => {
  storeSession();
  state.loading = true;
  state.authenticated = false;
  // Whatever arrived meanwhile stays unused until `isAuthenticated`.
  state.session = { name: "Ana Sintética", role: null };
  state.profile = { name: "Ana Sintética" };
  const html = renderToString(createElement(ProtectedLayout));
  expect(html).toContain('data-shell="aguardando"');
  expect(html).not.toContain("Ana Sintética");
});

it("hands the account to the same shell once session and profile answered", () => {
  storeSession();
  state.session = { name: "Ana Sintética", role: null };
  state.profile = { name: "Ana Sintética" };
  expect(renderToString(createElement(ProtectedLayout))).toContain(
    'data-shell="pronto:Ana Sintética"',
  );
});

it("ignores the profile's refusal when the session is gone, and throws it when it matters", () => {
  state.profile = new Error("UNAUTHENTICATED");
  // An ended session: the session message, not the error page.
  expect(renderToString(createElement(ProtectedLayout))).toContain("Sua sessão não é mais válida");
  // A product account whose profile is refused (e-mail not verified): the error, as before.
  state.session = { name: "Ana Sintética", role: null };
  expect(() => renderToString(createElement(ProtectedLayout))).toThrow("UNAUTHENTICATED");
});

it("ends a token the server no longer accepts instead of sending it to the login", () => {
  // The login would see the authenticated transport and send the person back: no loop.
  const html = renderToString(createElement(ProtectedLayout));
  expect(html).toContain("Sua sessão não é mais válida");
  expect(html).toContain("Sair e entrar novamente");
  expect(html).not.toContain("Ir para o login");
  expect(html).not.toContain("Verificando sua sessão");
});

it("returns to the invitation or organization after the login, never to another place", () => {
  state.authenticated = false;
  state.session = undefined;
  window.history.replaceState(null, "", "/accept-invitation");
  const invitation = renderToString(createElement(ProtectedLayout));
  expect(invitation).toContain("/login?redirect=%2Faccept-invitation");
  expect(invitation).toContain("Entre com o e-mail que recebeu o convite");
  window.history.replaceState(null, "", "/app/equipe/documents");
  expect(renderToString(createElement(ProtectedLayout))).toContain(
    "/login?redirect=%2Fapp%2Fequipe%2Fdocuments",
  );
  // The deep link keeps its query: company, filters and the open record.
  window.history.replaceState(null, "", "/app/equipe/documents?company=c1&document=d1");
  expect(renderToString(createElement(ProtectedLayout))).toContain(
    "/login?redirect=%2Fapp%2Fequipe%2Fdocuments%3Fcompany%3Dc1%26document%3Dd1",
  );
  window.history.replaceState(null, "", "/console/diagnostico");
  expect(renderToString(createElement(ProtectedLayout))).toContain(
    "/login?redirect=%2Fconsole%2Fdiagnostico",
  );
  // A query the console does not build keeps the page, without the query.
  window.history.replaceState(null, "", "/app/equipe?x=%00");
  expect(renderToString(createElement(ProtectedLayout))).toContain(
    'href="/login?redirect=%2Fapp%2Fequipe"',
  );
});

it("sends the menu's logout to the landing, ending the session first", async () => {
  storeSession();
  window.localStorage.setItem("fnfe:console-organization", "equipe");
  state.session = { name: "Ana Sintética", role: "operator" };
  window.history.replaceState(null, "", "/app/equipe/documents");
  render(createElement(ProtectedLayout));
  fireEvent.click(screen.getByRole("button", { name: "Sair" }));
  // Until the next page replaces this one, the wait, never the invalid session screen.
  expect(await screen.findByText("Encerrando sua sessão…")).toBeTruthy();
  await vi.waitFor(() => expect(state.leave).toHaveBeenCalledWith("/"));
  expect(state.signOut).toHaveBeenCalledTimes(1);
  expect(state.clearAuth).toHaveBeenCalledTimes(1);
  expect(window.localStorage.getItem("fnfe:console-organization")).toBeNull();
  expect(screen.queryByText("Sua sessão não é mais válida")).toBeNull();
});

/** A company draft left in this tab's memory, as a disconnect leaves it. */
function leaveDraft() {
  const scope = {
    membershipId: "m1",
    membershipVersion: 1,
    organizationId: "org",
    companyId: "c1",
    accessVersion: "a1",
  };
  const values = {
    name: "Oficina",
    address: {
      street: "",
      number: "",
      complement: "",
      district: "",
      city: "",
      state: "",
      postalCode: "",
    },
  };
  const draft = renderHook(() =>
    useFormDraft("company-registration", scope, { version: 1, values }),
  );
  act(() => draft.result.current.edit({ ...values, name: "Oficina Renovada" }));
  draft.unmount();
  return scope;
}

it("the logout discards the unsaved drafts of this tab before leaving", async () => {
  const scope = leaveDraft();
  expect(hasDraft("company-registration", scope)).toBe(true);
  state.session = { name: "Ana Sintética", role: "operator" };
  state.profile = { name: "Ana Sintética" };
  render(createElement(ProtectedLayout));
  fireEvent.click(screen.getByRole("button", { name: "Sair" }));
  await vi.waitFor(() => expect(state.leave).toHaveBeenCalledWith("/"));
  expect(hasDraft("company-registration", scope)).toBe(false);
});

it("keeps the drafts when only the Convex token failed to refresh, offline", () => {
  const scope = leaveDraft();
  // Convex reports signed out; Better Auth kept its session through the network error.
  state.authenticated = false;
  state.authSession = { data: { session: { id: "s" } }, isPending: false, error: { status: 0 } };
  render(createElement(ProtectedLayout));
  // Without an answer the session did not end: the console says the server is out of reach
  // instead of sending the person to the login (#664).
  expect(screen.getByText("Não conseguimos falar com o servidor")).toBeTruthy();
  expect(screen.queryByText("Entre para continuar")).toBeNull();
  expect(hasDraft("company-registration", scope)).toBe(true);
});

it("a session Better Auth could not ask for is a connection problem, not a signed-out person (#664)", () => {
  state.authenticated = false;
  state.authSession = { data: null, isPending: false, error: { status: 0 } };
  render(createElement(ProtectedLayout));
  expect(screen.getByText("Não conseguimos falar com o servidor")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Recarregar a página" })).toBeTruthy();
  expect(screen.queryByText("Entre para continuar")).toBeNull();
});

it.each([
  ["no session (expired, signed out in another tab)", null],
  ["a 401", { status: 401 }],
])("discards the drafts when Better Auth answers %s", (_, error) => {
  const scope = leaveDraft();
  state.authenticated = false;
  state.authSession = { data: null, isPending: false, error };
  render(createElement(ProtectedLayout));
  expect(hasDraft("company-registration", scope)).toBe(false);
});

it("discards the drafts when the server refuses the session", () => {
  const scope = leaveDraft();
  state.session = null;
  render(createElement(ProtectedLayout));
  expect(screen.getByText("Sua sessão não é mais válida")).toBeTruthy();
  expect(hasDraft("company-registration", scope)).toBe(false);
});

it("sends an invalid session to the login, returning to the page it was on", async () => {
  window.history.replaceState(null, "", "/app/equipe/documents?company=c1");
  render(createElement(ProtectedLayout));
  fireEvent.click(screen.getByRole("button", { name: "Sair e entrar novamente" }));
  await vi.waitFor(() =>
    expect(state.leave).toHaveBeenCalledWith(
      "/login?redirect=%2Fapp%2Fequipe%2Fdocuments%3Fcompany%3Dc1",
    ),
  );
});

it("stays on the page and says so when the server does not confirm the logout", async () => {
  state.session = { name: "Ana Sintética", role: "operator" };
  // In local development the shell also waits for the profile (`local`): answer it too, so the
  // test does not depend on the worktree's VITE_APP_ENV.
  state.profile = { name: "Ana Sintética" };
  state.signOut.mockResolvedValue({ error: { status: 503 } });
  render(createElement(ProtectedLayout));
  fireEvent.click(screen.getByRole("button", { name: "Sair" }));
  expect(await screen.findByText("Não foi possível confirmar a saída")).toBeTruthy();
  expect(state.leave).not.toHaveBeenCalled();
  expect(state.clearAuth).not.toHaveBeenCalled();
});

it("a sessão e o código da página esperam com o mesmo esqueleto de página (#565)", () => {
  vi.spyOn(performance, "now").mockReturnValue(0);
  const markup = (node: ReactElement) => render(node).container.innerHTML;
  expect(markup(createElement(Pending))).toBe(
    markup(createElement(PageSkeleton, { label: "Verificando sua sessão…" })),
  );
  expect(markup(createElement(PagePending))).toBe(
    markup(createElement(PageSkeleton, { label: "Carregando a página…" })),
  );
  vi.restoreAllMocks();
});

it("a new login of the same person keeps the page mounted while the transport changes token (#1149)", () => {
  storeSession();
  const signedInAs = (session: string, user: string) => ({
    data: { session: { id: session }, user: { id: user, email: `${user}@exemplo.invalid` } },
    isPending: false,
    error: null,
  });
  state.authSession = signedInAs("s1", "ana");
  state.session = { name: "Ana Sintética", email: "ana@exemplo.invalid", role: null };
  state.profile = { name: "Ana Sintética" };
  const view = render(createElement(ProtectedLayout));
  const page = screen.getByText("página");
  const swapTo = (session: string, user: string) => {
    // Better Auth changes first; the transport still answers for the previous session.
    state.authSession = signedInAs(session, user);
    view.rerender(createElement(ProtectedLayout));
    state.authenticated = false;
    state.loading = true;
    view.rerender(createElement(ProtectedLayout));
  };
  swapTo("s2", "ana");
  expect(screen.getByText("página")).toBe(page);
  state.authenticated = true;
  state.loading = false;
  view.rerender(createElement(ProtectedLayout));
  expect(screen.getByText("página")).toBe(page);
  // Another account waits as on a first load, without the previous one's page or name.
  swapTo("s3", "bia");
  expect(screen.queryByText("página")).toBeNull();
  expect(view.container.innerHTML).not.toContain("Ana Sintética");
});

/** Ana with her page open, and the server refusing the session her transport still holds. */
function refusedWithPageOpen() {
  storeSession();
  const signedInAs = (session: string) => ({
    data: { session: { id: session }, user: { id: "ana", email: "ana@exemplo.invalid" } },
    isPending: false,
    error: null,
  });
  const account = { name: "Ana Sintética", email: "ana@exemplo.invalid", role: null };
  state.authSession = signedInAs("s1");
  state.session = account;
  state.profile = { name: "Ana Sintética" };
  const view = render(createElement(ProtectedLayout));
  expect(screen.getByText("página")).toBeTruthy();
  const update = () => view.rerender(createElement(ProtectedLayout));
  state.session = null;
  state.profile = new Error("UNAUTHENTICATED");
  update();
  return { account, signedInAs, update };
}

it("a session replaced under the open page waits for the new one, without the notice (#1195)", () => {
  const scope = leaveDraft();
  const { account, signedInAs, update } = refusedWithPageOpen();
  const waits = () => {
    expect(screen.queryByText("Sua sessão não é mais válida")).toBeNull();
    // The page's own queries are refused too: it does not stay to show that as an error.
    expect(screen.queryByText("página")).toBeNull();
    expect(screen.getByText("Verificando sua sessão…")).toBeTruthy();
  };
  waits();
  // Better Auth has the new session; the transport's last answer is still the refusal.
  state.authSession = signedInAs("s2");
  state.authenticated = false;
  state.loading = true;
  update();
  waits();
  state.authenticated = true;
  state.loading = false;
  state.session = account;
  state.profile = { name: "Ana Sintética" };
  update();
  expect(screen.getByText("página")).toBeTruthy();
  expect(hasDraft("company-registration", scope)).toBe(true);
});

it("a refused session Better Auth no longer has ends at once, without the wait (#1195)", () => {
  const scope = leaveDraft();
  const { update } = refusedWithPageOpen();
  state.authSession = { data: null, isPending: false, error: null };
  state.authenticated = false;
  update();
  expect(screen.getByText("Entre para continuar")).toBeTruthy();
  expect(hasDraft("company-registration", scope)).toBe(false);
});

it("a session that ended under the open page shows the notice and the way out (#1195)", () => {
  vi.useFakeTimers({ now: new Date("2026-06-15T15:00:00Z") });
  try {
    const scope = leaveDraft();
    refusedWithPageOpen();
    // No new session comes: the refusal stands.
    act(() => {
      vi.advanceTimersByTime(SESSION_REPLACE_MS);
    });
    expect(screen.getByText("Sua sessão não é mais válida")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sair e entrar novamente" })).toBeTruthy();
    expect(hasDraft("company-registration", scope)).toBe(false);
  } finally {
    vi.useRealTimers();
    vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
  }
});
