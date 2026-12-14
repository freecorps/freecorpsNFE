// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";

/**
 * The shell around the organization's layout, as the router mounts them: the shell shows the
 * organization the server authorized for the open address, and nothing else, on a cold load, while
 * moving between pages, when switching organizations, when leaving for a page without one and
 * across a reconnect.
 */

type Answer = Record<string, unknown> | null | undefined;
type World = {
  pathname: string;
  params: Record<string, string>;
  matches: Array<{ routeId: string; params: Record<string, string>; staticData: object }>;
  connection: { isWebSocketConnected: boolean; connectionCount: number };
  contexts: Record<string, Answer>;
};
/** The router and the server, as subscriptions hand them over: a change re-renders who reads it. */
const world = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let value = {} as World;
  return {
    get: () => value,
    set: (next: Partial<World>) => {
      value = { ...value, ...next };
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Every `organizations.context` subscription, in order. */
    asked: [] as Array<{ slug: string; contextKey: string }>,
    /** Every other subscription, by function name. */
    subscribed: [] as string[],
    /** The arguments of each `consoleHome.alerts` render, serialized. */
    alerts: [] as string[],
    navigate: vi.fn(),
    /** What the router's outlet shows below the layout; a heading unless a test sets a page. */
    page: null as null | (() => React.ReactNode),
  };
});
vi.mock("@tanstack/react-router", async () => {
  const { useSyncExternalStore } = await import("react");
  const useWorld = () => useSyncExternalStore(world.subscribe, world.get);
  return {
    Link: ({
      children,
      to,
      params,
      className,
      ...rest
    }: {
      children: React.ReactNode;
      to: string;
      params?: Record<string, string>;
      className?: string;
      "aria-current"?: "page";
      "aria-label"?: string;
    }) => {
      let href = to;
      for (const [key, value] of Object.entries(params ?? {}))
        href = href.replace(`$${key}`, value);
      return (
        <a
          href={href}
          className={className}
          aria-current={rest["aria-current"]}
          aria-label={rest["aria-label"]}
        >
          {children}
        </a>
      );
    },
    Outlet: () => (
      <>
        <h1>Página da organização</h1>
        {world.page?.()}
      </>
    ),
    useNavigate: () => world.navigate,
    // No route tree here: the menu's idle preload finds no page to download.
    useRouter: () => ({ routesByPath: {}, loadRouteChunk: () => undefined }),
    useParams: () => useWorld().params,
    useMatches: ({ select }: { select: (matches: World["matches"]) => unknown }) =>
      select(useWorld().matches),
    useRouterState: ({
      select,
    }: {
      select: (state: World & { location: { pathname: string } }) => unknown;
    }) => {
      const now = useWorld();
      return select({ ...now, location: { pathname: now.pathname } });
    },
  };
});
vi.mock("convex/react", async () => {
  const { useSyncExternalStore } = await import("react");
  const useWorld = () => useSyncExternalStore(world.subscribe, world.get);
  return {
    useConvexConnectionState: () => useWorld().connection,
    useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const now = useWorld();
      if (args === "skip") return undefined;
      const name = getFunctionName(fn);
      if (name === "organizations:context") {
        const { slug, contextKey } = args as { slug: string; contextKey: string };
        const last = world.asked.at(-1);
        if (last?.slug !== slug || last.contextKey !== contextKey)
          world.asked.push({ slug, contextKey });
        return now.contexts[slug];
      }
      // A closed organization refuses its functions as the server does: the environments while
      // its export lasts ("closing"), every other one from the request on.
      const organizationId = (args as { organizationId?: string } | undefined)?.organizationId;
      const closure = Object.values(now.contexts).find((org) => org?.id === organizationId)
        ?.closure as { state: string } | null | undefined;
      world.subscribed.push(name);
      if (name === "consoleHome:alerts") world.alerts.push(JSON.stringify(args));
      if (closure && (name !== "deployment:environments" || closure.state !== "closing"))
        throw new Error("ORGANIZATION_CLOSED");
      if (name === "deployment:environments") return ["sandbox"];
      return undefined;
    },
    usePaginatedQuery: () => ({
      results: [
        { id: "org-equipe", slug: "equipe", name: "Equipe Ipê", role: "operator" },
        { id: "org-jatoba", slug: "jatoba", name: "Jatobá Serviços", role: "owner" },
      ],
      status: "Exhausted",
      loadMore: vi.fn(),
    }),
    useMutation: () => vi.fn(),
    useAction: () => vi.fn(),
  };
});
vi.mock("../lib/convex-query", async (original) => ({
  ...(await original<typeof import("../lib/convex-query")>()),
  OrganizationQueryCache: ({ children }: { children: React.ReactNode }) => children,
}));

import { useParams } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import { alertsArgs } from "../lib/page-queries";
import { useHourClock } from "./pending-items";
import { AppShell } from "./app-shell";
import { OrganizationLayout } from "./organization-layout";
import { prewarmOrganization } from "./organization-prewarm";
import { useOrganizationScope } from "./organization-scope";
import { discardDrafts, hasDraft, useFormDraft, type DraftScope } from "../lib/form-drafts";

const context = (slug: string, name: string, role: string) => ({
  id: `org-${slug}`,
  slug,
  name,
  role,
  membershipId: `m-${slug}`,
  membershipVersion: 1,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  capabilities: {
    manageOrganization: role === "owner",
    manageMembers: role === "owner",
    manageIntegrations: role === "owner",
    operateDocuments: true,
    readDocuments: true,
  },
});
const equipe = context("equipe", "Equipe Ipê", "operator");
const jatoba = context("jatoba", "Jatobá Serviços", "owner");

/** Where the router is: the address, its parameters and the page's mark (`staticData`). */
function route(pathname: string, view?: string, section?: string): Partial<World> {
  const slug = /^\/app\/([^/]+)/.exec(pathname)?.[1];
  const params: Record<string, string> = slug
    ? { organizationSlug: slug, ...(section ? { section } : {}) }
    : {};
  return {
    pathname,
    params,
    matches: [
      { routeId: "__root__", params, staticData: {} },
      ...(slug ? [{ routeId: "/app/$organizationSlug", params, staticData: {} }] : []),
      { routeId: "page", params, staticData: view ? { organizationView: view } : {} },
    ],
  };
}
const go = (...args: Parameters<typeof route>) => act(() => world.set(route(...args)));
const serve = (next: Partial<World>) => act(() => world.set(next));
/** The router's outlet below the shell: the organization's layout on its addresses. */
function Routed() {
  const { organizationSlug } = useParams({ strict: false });
  return organizationSlug ? <OrganizationLayout /> : <h1>Organizações</h1>;
}
function openConsole() {
  render(
    <AppShell
      account={{ name: "Ana Sintética", role: "Conta verificada" }}
      tools={{ diagnostics: false, prototype: false, components: false }}
      version="abcdef1234"
      onSignOut={vi.fn()}
      signingOut={false}
    >
      <Routed />
    </AppShell>,
  );
}
/** What the shell shows: the organization of its switcher (or none, the brand) and the topbar. */
function shown() {
  const switcher = screen.queryByRole("button", { name: /^Organização atual:/ });
  const topbar = document.querySelector(".app-topbar__title")?.textContent;
  return { organization: switcher?.querySelector("strong")?.textContent ?? null, topbar };
}
function currentItem() {
  const nav = screen.queryByRole("navigation", { name: "Navegação da organização" });
  return nav
    ? nav.querySelector('[aria-current="page"] .app-nav__text')?.textContent?.trim()
    : null;
}
/** What the shell showed after every DOM change, to catch a single wrong frame. */
function watchShell() {
  const seen: Array<string | null> = [];
  const observer = new MutationObserver(() => seen.push(shown().organization));
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return {
    seen,
    stop: () => {
      seen.push(...observer.takeRecords().map(() => shown().organization));
      observer.disconnect();
    },
  };
}

beforeEach(() => {
  world.set({
    ...route("/app"),
    connection: { isWebSocketConnected: true, connectionCount: 1 },
    contexts: { equipe, jatoba },
  });
  world.asked.length = 0;
  world.subscribed.length = 0;
  world.alerts.length = 0;
  world.navigate = vi.fn();
  world.page = null;
  discardDrafts();
  localStorage.clear();
  window.scrollTo = vi.fn() as typeof window.scrollTo;
});
afterEach(() => cleanup());

describe("a organização no shell", () => {
  it("mostra a organização da página, com o item atual, e acompanha a navegação dentro dela", () => {
    world.set(route("/app/equipe/documents", "documents"));
    openConsole();
    expect(shown()).toEqual({ organization: "Equipe Ipê", topbar: "Equipe Ipê" });
    expect(currentItem()).toBe("Documentos");
    expect(screen.getByRole("heading", { name: "Página da organização" })).toBeTruthy();
    const entry = world.asked.length;
    go("/app/equipe/companies", "companies");
    expect(shown().organization).toBe("Equipe Ipê");
    expect(currentItem()).toBe("Empresas");
    go("/app/equipe/settings/organization", "settings", "organization");
    expect(shown().organization).toBe("Equipe Ipê");
    expect(screen.getByRole("heading", { name: "Página da organização" })).toBeTruthy();
    // Moving between pages keeps the entry: no new query key.
    expect(world.asked).toHaveLength(entry);
  });

  it("na carga a frio, a organização já respondida aparece sem quadro intermediário, com a chave pedida junto da sessão", () => {
    const prewarm = vi.fn();
    prewarmOrganization({ prewarmQuery: prewarm }, "equipe");
    const [[asked]] = prewarm.mock.calls as [[{ args: { contextKey: string } }]];
    const key = asked.args.contextKey;
    world.set(route("/app/equipe", "overview"));
    const watch = watchShell();
    openConsole();
    watch.stop();
    expect(shown().organization).toBe("Equipe Ipê");
    expect(currentItem()).toBe("Início");
    expect(world.asked[0]).toEqual({ slug: "equipe", contextKey: key });
    expect(watch.seen.length).toBeGreaterThan(0);
    expect(watch.seen.every((name) => name === "Equipe Ipê")).toBe(true);
  });

  it("na carga a frio, enquanto o servidor não responde, o shell fica sem organização e a página espera", () => {
    world.set({ ...route("/app/equipe", "overview"), contexts: { equipe: undefined } });
    openConsole();
    expect(shown()).toEqual({ organization: null, topbar: "Freecorps Fiscal" });
    expect(screen.getByRole("navigation", { name: "Navegação do painel" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Página da organização" })).toBeNull();
    serve({ contexts: { equipe } });
    expect(shown().organization).toBe("Equipe Ipê");
    expect(screen.getByRole("heading", { name: "Página da organização" })).toBeTruthy();
  });

  it("uma organização que não abre deixa o shell sem organização", () => {
    world.set({ ...route("/app/equipe", "overview"), contexts: { equipe: null } });
    openConsole();
    expect(shown().organization).toBeNull();
    expect(screen.getByRole("heading", { name: "Organização indisponível" })).toBeTruthy();
  });

  it("trocar de organização tira a anterior antes de navegar e só mostra a nova quando ela responde", () => {
    world.set(route("/app/equipe/documents", "documents"));
    openConsole();
    const watch = watchShell();
    fireEvent.click(screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Jatobá Serviços/ }));
    expect(world.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug",
      params: { organizationSlug: "jatoba" },
    });
    // Before the router moves, the previous organization is already gone from shell and page.
    expect(shown().organization).toBeNull();
    expect(screen.queryByRole("heading", { name: "Página da organização" })).toBeNull();
    serve({ contexts: { equipe, jatoba: undefined } });
    go("/app/jatoba", "overview");
    expect(shown().organization).toBeNull();
    serve({ contexts: { equipe, jatoba } });
    watch.stop();
    expect(shown()).toEqual({ organization: "Jatobá Serviços", topbar: "Jatobá Serviços" });
    expect(currentItem()).toBe("Início");
    // From the moment it left, the shell never showed Equipe Ipê again.
    expect(watch.seen.slice(watch.seen.indexOf(null))).not.toContain("Equipe Ipê");
    expect(world.asked.at(-1)?.slug).toBe("jatoba");
  });

  it("sair para uma página sem organização volta à marca e aos destinos gerais", () => {
    world.set(route("/app/equipe/documents", "documents"));
    openConsole();
    expect(shown().organization).toBe("Equipe Ipê");
    go("/app");
    expect(shown()).toEqual({ organization: null, topbar: "Freecorps Fiscal" });
    expect(screen.getByRole("link", { name: "Freecorps Fiscal, início" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Navegação do painel" });
    expect(within(nav).getByRole("link", { name: "Organizações" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Navegação da organização" })).toBeNull();
  });

  it("voltar à mesma organização é outra entrada, com outra chave", () => {
    world.set(route("/app/equipe", "overview"));
    openConsole();
    const first = world.asked.at(-1)!.contextKey;
    go("/app");
    go("/app/equipe", "overview");
    expect(shown().organization).toBe("Equipe Ipê");
    expect(world.asked.at(-1)!.contextKey).not.toBe(first);
  });

  it("a queda de conexão tira a organização do shell e a reconexão a confirma com outra chave", () => {
    world.set(route("/app/equipe/documents", "documents"));
    openConsole();
    const first = world.asked.at(-1)!.contextKey;
    serve({ connection: { isWebSocketConnected: false, connectionCount: 1 } });
    expect(shown().organization).toBeNull();
    expect(screen.getByText("Reconectando ao servidor…")).toBeTruthy();
    serve({ connection: { isWebSocketConnected: true, connectionCount: 2 } });
    expect(shown().organization).toBe("Equipe Ipê");
    expect(world.asked.at(-1)!.contextKey).not.toBe(first);
  });

  it("sair pela lista de organizações descarta os rascunhos, mesmo voltando à mesma organização", () => {
    const address = {
      street: "Rua A",
      number: "1",
      complement: "",
      district: "Centro",
      city: "Campinas",
      state: "SP",
      postalCode: "13010000",
    };
    const scopeOf = (membershipId: string): DraftScope => ({
      membershipId,
      membershipVersion: 1,
      organizationId: "org-equipe",
      companyId: "c1",
      accessVersion: "a1",
    });
    function CompanyForm() {
      const { org } = useOrganizationScope();
      const draft = useFormDraft("company-registration", scopeOf(org.membershipId), {
        version: 1,
        values: { name: "Oficina Sintética" as string, address },
      });
      return (
        <button type="button" onClick={() => draft.edit({ ...draft.values, name: "Renovada" })}>
          Editar
        </button>
      );
    }
    world.page = () => <CompanyForm />;
    world.set(route("/app/equipe/companies", "companies"));
    openConsole();
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    expect(hasDraft("company-registration", scopeOf("m-equipe"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Todas as organizações" }));
    expect(world.navigate).toHaveBeenCalledWith({ to: "/app" });
    go("/app");
    // Same membership on the way back: only leaving could have dropped the draft.
    go("/app/equipe/companies", "companies");
    expect(shown().organization).toBe("Equipe Ipê");
    expect(hasDraft("company-registration", scopeOf("m-equipe"))).toBe(false);
  });

  it("uma reconexão sem render desconectado no meio também é outra entrada, com outra chave", () => {
    world.set(route("/app/equipe/documents", "documents"));
    openConsole();
    const first = world.asked.at(-1)!.contextKey;
    serve({ connection: { isWebSocketConnected: true, connectionCount: 2 } });
    expect(shown().organization).toBe("Equipe Ipê");
    expect(world.asked.at(-1)!.contextKey).not.toBe(first);
  });
});

describe("a organização encerrada no shell (#524)", () => {
  // The palette is a lazy chunk (#566): imported once, before `findBy` waits for it.
  beforeAll(() => import("./shell-palette"));
  const day = 86_400_000;
  const closed = (state: "closing" | "purging") => ({
    ...jatoba,
    closure: {
      state,
      requestedAt: Date.UTC(2026, 11, 9, 14),
      exportUntil: Date.UTC(2026, 11, 9, 14) + 30 * day,
      purgeBy: Date.UTC(2026, 11, 9, 14) + 37 * day,
    },
  });
  // The notice compares the export deadline with the clock: one hour after the request.
  beforeEach(() => vi.setSystemTime(Date.UTC(2026, 11, 9, 15)));
  afterEach(() => vi.useRealTimers());

  it("logo depois de encerrar, toda rota mostra o aviso com as datas e a de exportações abre, sem a tela de erro", () => {
    world.set(route("/app/jatoba/documents", "documents"));
    openConsole();
    expect(currentItem()).toBe("Documentos");
    // The owner closes the organization with the page open: the context brings the closure.
    serve({ contexts: { equipe, jatoba: closed("closing") } });
    expect(screen.getByRole("heading", { name: "Organização encerrada" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "O encerramento foi solicitado em 09/12/2026",
    );
    expect(screen.getByRole("link", { name: "Exportar dados" }).getAttribute("href")).toBe(
      "/app/jatoba/exports",
    );
    expect(screen.queryByRole("heading", { name: "Página da organização" })).toBeNull();
    go("/app/jatoba/exports", "exports");
    expect(screen.getByRole("heading", { name: "Página da organização" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Exporte os dados da organização até");
    // The selector still serves the export's environment, and the bell is gone. Any other
    // function of the organization would throw in the mock, as on the server.
    expect(world.subscribed).toContain("deployment:environments");
    expect(screen.queryByRole("button", { name: /^Alertas/ })).toBeNull();
  });

  it("depois da janela, o aviso de prazo encerrado aparece sem pedir nada da organização", () => {
    world.set({
      ...route("/app/jatoba", "overview"),
      contexts: { equipe, jatoba: closed("purging") },
    });
    openConsole();
    expect(screen.getByRole("heading", { name: "Organização encerrada" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("O prazo de exportação terminou.");
    expect(world.subscribed).not.toContain("deployment:environments");
    expect(world.subscribed).not.toContain("consoleHome:alerts");
  });

  /** What the shell offers to create: the "Novo" menu and the palette's groups. */
  async function offered() {
    const menu = !!screen.queryByRole("button", { name: /^Novo/ });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    // The palette arrives in its own chunk (#566).
    const palette = await screen.findByRole("dialog");
    const actions = !!within(palette).queryByRole("group", { name: "Ações" });
    const exports = !!within(palette).queryByRole("option", { name: /Exportações/ });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    return { menu, actions, exports };
  }

  it("encerrada, o menu Novo e a paleta não oferecem criação, e a paleta segue levando às exportações (#529)", async () => {
    world.set(route("/app/jatoba/documents", "documents"));
    openConsole();
    expect(await offered()).toEqual({ menu: true, actions: true, exports: true });
    serve({ contexts: { equipe, jatoba: closed("closing") } });
    expect(await offered()).toEqual({ menu: false, actions: false, exports: true });
  });

  it("o Início e o sino pedem as pendências com os mesmos argumentos, uma assinatura só (#569)", () => {
    // The Início's call, as `OrganizationStart` makes it: the page's scope and the shared clock.
    function HomeAlerts() {
      const scope = useOrganizationScope();
      useQuery(api.consoleHome.alerts, alertsArgs(scope, useHourClock()));
      return null;
    }
    world.page = () => <HomeAlerts />;
    world.set(route("/app/equipe", "overview"));
    openConsole();
    expect(new Set(world.alerts).size).toBe(1);
    expect(world.alerts.length).toBeGreaterThan(1);
  });

  it("a organização aberta continua com o sino e o seletor", () => {
    world.set(route("/app/jatoba/documents", "documents"));
    openConsole();
    expect(world.subscribed).toEqual(
      expect.arrayContaining(["deployment:environments", "consoleHome:alerts"]),
    );
  });
});

describe("os avisos de arquivamento e encerramento (#621)", () => {
  const day = 86_400_000;
  const idle = (canAct: boolean) => ({
    noticeId: "notice-1",
    kind: "sandbox",
    closeAt: Date.UTC(2027, 0, 8, 3),
    canAct,
  });
  const custody = {
    runId: "run-1",
    state: "archived",
    reason: "free_inactive",
    archivedAt: Date.UTC(2026, 11, 1, 15) - day,
  };

  it("chegam com o contexto, no mesmo desenho da página, sem assinatura própria", () => {
    world.set({
      ...route("/app/jatoba/documents", "documents"),
      contexts: { equipe, jatoba: { ...jatoba, custody, idleClosure: idle(true) } },
    });
    openConsole();
    // The first render that shows the page already has both notices above it: nothing of theirs
    // is still on its way to push it down.
    const page = screen.getByRole("heading", { name: "Página da organização" });
    // The privacy policy notice shares the layout but depends on the day; it is proven in
    // `terms/privacy-policy-notice.test.tsx`.
    const notices = [...document.querySelectorAll(".gestao-closure")].filter(
      (notice) => !notice.textContent?.includes("Nova política de privacidade"),
    );
    expect(notices).toHaveLength(2);
    for (const notice of notices)
      expect(notice.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Organização arquivada desde 30/11/2026.")).toBeTruthy();
    expect(screen.getByText("Organização será encerrada a partir de 08/01/2027")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manter ativa" })).toBeTruthy();
    expect(world.subscribed).not.toContain("archiveNotice:status");
    expect(world.subscribed).not.toContain("sandboxClosure:status");
  });

  it("quem não pode manter a organização ativa vê o aviso sem a ação", () => {
    world.set({
      ...route("/app/equipe/documents", "documents"),
      contexts: { equipe: { ...equipe, idleClosure: idle(false) }, jatoba },
    });
    openConsole();
    expect(
      screen.getByText("Um proprietário ou administrador pode manter a organização ativa."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Manter ativa" })).toBeNull();
  });

  it("o aviso some quando o contexto deixa de trazê-lo", () => {
    world.set({
      ...route("/app/jatoba/documents", "documents"),
      contexts: { equipe, jatoba: { ...jatoba, idleClosure: idle(true) } },
    });
    openConsole();
    serve({ contexts: { equipe, jatoba } });
    expect(screen.queryByText(/Organização será encerrada/)).toBeNull();
  });
});
