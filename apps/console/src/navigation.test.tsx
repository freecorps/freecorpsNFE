// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { RouterProvider } from "@tanstack/react-router";
import { homeDestination } from "../e2e/m0-headings.mjs";
import { clock } from "./lib/page-queries";
import { organizationDestinations } from "./organizations/organization-navigation";
import { menuPageChunks, menuPageRoutes } from "./organizations/menu-preload";

/**
 * The real route tree of the console (`routes.tsx`), with the Convex hooks answering as an
 * authenticated owner of one organization. Navigating inside it must keep the shell and the
 * authorized organization mounted: only the page below them changes.
 */
const state = vi.hoisted(() => ({
  contexts: 0,
  asked: [] as string[],
  /** Queries the route loaders asked ahead (`convex.prewarmQuery`), with their arguments. */
  prewarmed: [] as Array<{ name: string; args: Record<string, unknown> }>,
}));
// Better Auth holds the session the transport was opened with.
vi.mock("./session/auth", () => ({
  authClient: {
    signOut: vi.fn(),
    useSession: () => ({ data: { session: { id: "s" } }, isPending: false, error: null }),
  },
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
      prewarmQuery({
        query,
        args,
      }: {
        query: Parameters<typeof getFunctionName>[0];
        args: object;
      }) {
        state.prewarmed.push({
          name: getFunctionName(query),
          args: args as Record<string, unknown>,
        });
      }
    },
    useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
    useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
    useMutation: () => vi.fn().mockResolvedValue(null),
    useAction: () => vi.fn().mockResolvedValue(null),
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
    useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      state.asked.push(name);
      if (name === "access:session")
        return { name: "Ana Sintética", email: "a@x.invalid", role: null };
      if (name === "account:profile") return { name: "Ana Sintética" };
      if (name === "companies:get") return company;
      if (name === "organizations:context") {
        const key = (args as { contextKey: string }).contextKey;
        if (!seen.has(key)) {
          seen.add(key);
          state.contexts++;
        }
        return organization;
      }
      return undefined;
    },
  }),
);
const seen = new Set<string>();
const organization = {
  id: "org",
  name: "Equipe Ipê",
  slug: "equipe",
  role: "owner",
  membershipId: "m",
  membershipVersion: 1,
  memberCount: 1,
  ownerCount: 1,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  capabilities: {
    manageOrganization: true,
    manageMembers: true,
    manageIntegrations: true,
    operateDocuments: true,
    readDocuments: true,
  },
};

const company = {
  id: "c1",
  name: "Oficina Sintética",
  cnpj: "00000000000191",
  kind: "declared",
  version: 1,
  accessVersion: 1,
  registryStatus: "not-consulted",
  fiscalAccess: "not-configured",
  fieldSources: { name: "manual", address: "manual" },
  address: {
    street: "Rua A",
    number: "1",
    complement: "",
    district: "Centro",
    city: "Campinas",
    state: "SP",
    postalCode: "13010000",
  },
  capabilities: { read: true, manage: false, operateDocuments: false },
};

const { router } = await import("./routes");

beforeEach(() => {
  // jsdom has no layout: the list position and the router scroll restoration only record it.
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  localStorage.clear();
  seen.clear();
  state.contexts = 0;
  state.asked = [];
  state.prewarmed = [];
});
afterEach(cleanup);

async function go(to: string) {
  await act(async () => {
    await router.navigate({ href: to });
  });
}

it("navegar entre páginas da organização mantém o shell, o seletor e o contexto autorizado", async () => {
  window.history.replaceState(null, "", "/app/equipe/documents");
  // The first load compiles the route chunks on demand, which under the full suite took more than
  // the 5 s a `findByRole` waited. The test awaits that load, bounded only by the test timeout, and
  // the provider then renders the already loaded location without loading it again.
  await router.load();
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { level: 1, name: "Documentos fiscais" });
  const sidebar = screen.getByRole("complementary", { name: "Menu do painel" });
  const switcher = within(sidebar).getByRole("button", { name: /Organização atual: Equipe Ipê/ });
  const nav = within(sidebar).getByRole("navigation", { name: "Navegação da organização" });
  expect(within(nav).getByRole("link", { name: "Documentos" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(state.contexts).toBe(1);

  for (const [path, heading, item] of [
    ["/app/equipe/issuances", "Emissão de NFS-e", "Emissões NFS-e"],
    ["/app/equipe/imports?company=c1", "Importar XML", "Importar XML"],
    ["/app/equipe/documents?company=c1&status=cancelled", "Documentos fiscais", "Documentos"],
    ["/app/equipe/settings/members", "Membros", "Membros"],
  ] as const) {
    await go(path);
    await screen.findByRole("heading", { level: 1, name: heading });
    // The same nodes: the shell and the switcher were not remounted, and the menu follows.
    expect(screen.getByRole("complementary", { name: "Menu do painel" })).toBe(sidebar);
    expect(within(sidebar).getByRole("button", { name: /Organização atual: Equipe Ipê/ })).toBe(
      switcher,
    );
    await waitFor(() =>
      expect(within(sidebar).getByRole("link", { name: item }).getAttribute("aria-current")).toBe(
        "page",
      ),
    );
    expect(within(sidebar).queryByRole("navigation", { name: "Navegação do painel" })).toBeNull();
  }
  // One entry of the organization context for the whole visit: no new query key per page.
  expect(state.contexts).toBe(1);
  // The fiscal pages' loaders asked for the company picker ahead, inside the shown organization
  // and with its query key: the company in the URL when there is one, else the only company.
  // (`organizations:context` is the cold load's own head start, organization-prewarm.ts.)
  const pages = state.prewarmed.filter((entry) => entry.name !== "organizations:context");
  const key = (pages[0]?.args.contextKey as string) ?? "";
  expect(key).toMatch(/:1$/);
  expect(state.prewarmed).toContainEqual({
    name: "consoleCompany:sole",
    args: { organizationId: "org", contextKey: key },
  });
  expect(state.prewarmed).toContainEqual({
    name: "consoleCompany:context",
    args: { organizationId: "org", company: "c1", contextKey: key },
  });
  expect(state.prewarmed).toContainEqual({
    name: "companies:list",
    args: {
      organizationId: "org",
      contextKey: key,
      paginationOpts: { numItems: 20, cursor: null, id: 0 },
    },
  });
  expect(pages.every((entry) => entry.args.contextKey === key)).toBe(true);

  // Leaving the organization clears its menu; the shell itself stays.
  await go("/app");
  // Outside the organization, a loader of its pages has no scope to ask with.
  state.prewarmed = [];
  await act(async () => {
    await router.preloadRoute({
      to: "/app/$organizationSlug/usage",
      params: { organizationSlug: "equipe" },
    });
  });
  expect(state.prewarmed.filter((entry) => entry.name !== "organizations:context")).toEqual([]);
  // The heading the M0 journey waits for when `/console` sends an account without a role here.
  await screen.findByRole("heading", { level: 1, name: homeDestination("none").heading });
  expect(screen.getByRole("complementary", { name: "Menu do painel" })).toBe(sidebar);
  expect(within(sidebar).getByRole("navigation", { name: "Navegação do painel" })).toBeTruthy();
  // The brand opens the organization remembered by this visit, straight.
  expect(
    within(sidebar).getByRole("link", { name: "Freecorps Fiscal, início" }).getAttribute("href"),
  ).toBe("/app/equipe");
});

it("as páginas da organização pedem a primeira consulta enquanto o código chega (#564)", async () => {
  // The module's router: the provider loads the address the test sends it to.
  render(<RouterProvider router={router} />);
  await go("/app/equipe/documents");
  await screen.findByRole("heading", { level: 1, name: "Documentos fiscais" });
  // What each route's loader asks, on hover or focus of its link, before the page's code ran.
  async function preload(to: string, params: Record<string, string> = {}) {
    state.prewarmed = [];
    await act(async () => {
      await router.preloadRoute({ to, params: { organizationSlug: "equipe", ...params } } as never);
    });
    return state.prewarmed.filter((entry) => entry.name !== "organizations:context");
  }
  const firstPage = (numItems: number) => ({ paginationOpts: { numItems, cursor: null, id: 0 } });
  const home = await preload("/app/$organizationSlug");
  const key = home[0]?.args.contextKey as string;
  expect(key).toMatch(/:1$/);
  const { monthStart, asOf } = clock();
  expect(home).toContainEqual({
    name: "consoleHome:summary",
    args: { organizationId: "org", monthStart, asOf, contextKey: key },
  });
  expect(home).toContainEqual({
    name: "companies:list",
    args: { organizationId: "org", contextKey: key, ...firstPage(20) },
  });
  expect(home.map((entry) => entry.name)).toContain("consoleCompany:sole");
  expect(await preload("/app/$organizationSlug/settings/$section", { section: "members" })).toEqual(
    [
      {
        name: "organizations:members",
        args: { organizationId: "org", contextKey: key, ...firstPage(20) },
      },
    ],
  );
  // The organization's own settings ask nothing of the members.
  expect(
    await preload("/app/$organizationSlug/settings/$section", { section: "organization" }),
  ).toEqual([]);
  expect(await preload("/app/$organizationSlug/onboarding")).toEqual([
    { name: "onboarding:get", args: { organizationId: "org", contextKey: key } },
  ]);
  expect(await preload("/app/$organizationSlug/exports")).toEqual([
    { name: "exports:list", args: { organizationId: "org", ...firstPage(10) } },
  ]);
  expect(
    await preload("/app/$organizationSlug/developer/$developerSection", {
      developerSection: "projects",
    }),
  ).toEqual([
    { name: "projects:list", args: { organizationId: "org", contextKey: key, ...firstPage(20) } },
  ]);
  // "Conectar meu sistema" without a project lists none.
  expect(
    await preload("/app/$organizationSlug/developer/$developerSection", {
      developerSection: "connect",
    }),
  ).toEqual([]);
  expect(
    await preload("/app/$organizationSlug/developer/$developerSection/$projectId", {
      developerSection: "keys",
      projectId: "p1",
    }),
  ).toEqual([
    { name: "projects:get", args: { organizationId: "org", projectId: "p1", contextKey: key } },
  ]);
}, 60_000);

it("a pré-carga do menu baixa o código de cada página do menu, sem pedir consulta (#605)", async () => {
  render(<RouterProvider router={router} />);
  await go("/app/equipe/documents");
  await screen.findByRole("heading", { level: 1, name: "Documentos fiscais" });
  // The owner's full menu: each destination finds its page's route, not the layout above it.
  const destinations = organizationDestinations(organization as never);
  const routes = menuPageRoutes(router, destinations);
  const pages = new Set(destinations.map((destination) => destination.to));
  expect(routes.map((route) => route.fullPath.replace(/\/$/, "") || "/")).toEqual([...pages]);
  // Inside the organization, a loader would ask for its page's queries (#564); the chunks do not.
  state.prewarmed = [];
  await act(async () => {
    await Promise.all(menuPageChunks(router, destinations).map((load) => load()));
  });
  expect(state.prewarmed).toEqual([]);
  // The code arrived: `lazyRouteComponent` drops its `preload` once its module loaded.
  for (const route of routes)
    expect((route.options.component as { preload?: unknown }).preload).toBeUndefined();
}, 60_000);

it("cada tela tem título próprio na aba do navegador (#657)", async () => {
  // Every leaf route names its screen; a layout route without a page needs no name.
  const leaves = Object.values(router.routesById).filter(
    (route) => !(route as { children?: unknown }).children,
  );
  const untitled = leaves
    .filter((route) => !route.options.staticData?.title)
    .map((route) => route.id);
  expect(untitled).toEqual([]);

  // Signed in, the account screens lead to the console: their names are checked above.
  render(<RouterProvider router={router} />);
  const titles = new Map<string, string>();
  for (const [path, title] of [
    ["/termos", "Termos de uso"],
    ["/privacidade", "Política de privacidade"],
    // An earlier version carries its date in the tab, like the static HTML of the build (#711).
    ["/termos/uso/termos-de-uso-2026-11-01", "Termos de uso de 01/11/2026"],
    ["/privacidade/politica-de-privacidade-2026-11-09", "Política de privacidade de 09/11/2026"],
    ["/termos/uso/inexistente", "Página não encontrada"],
    ["/privacidade/constructor", "Página não encontrada"],
    ["/app", "Organizações"],
    ["/app/equipe", "Início"],
    ["/app/equipe/documents", "Documentos"],
    ["/app/equipe/settings/members", "Membros"],
    ["/app/equipe/settings/organization", "Configurações"],
    ["/app/equipe/settings/outra", "Página não encontrada"],
    ["/app/equipe/companies", "Empresas"],
    ["/app/equipe/developer/projects", "Projetos"],
    ["/app/equipe/developer/connect", "Conectar meu sistema"],
    ["/app/equipe/developer/connect/p1", "Conectar meu sistema"],
    ["/app/equipe/developer/keys/p1", "Chaves de API · Projeto"],
    ["/app/equipe/imports/danfe", "Consultar DANFE"],
    ["/endereco-inexistente", "Página não encontrada"],
  ] as const) {
    await go(path);
    await waitFor(() => expect(document.title).toBe(`${title} · Freecorps Fiscal`));
    titles.set(path, document.title);
  }
  // The screens of the menu are told apart by the title alone.
  const menu = [...titles.entries()].filter(([path]) =>
    /^\/app\/equipe\/(?!settings\/outra|developer\/connect\/)/.test(path),
  );
  expect(new Set(menu.map(([, title]) => title)).size).toBe(menu.length);
}, 60_000);

it("trocar de tela pela lateral leva o foco ao título da tela nova (#657)", async () => {
  render(<RouterProvider router={router} />);
  await go("/app/equipe/settings/organization");
  await go("/app/equipe/documents");
  const list = await screen.findByRole("heading", { level: 1, name: "Documentos fiscais" });
  // Before the person acts, a navigation is a redirect of the load: the focus stays put, and
  // the first Tab still reaches "Pular para o conteúdo".
  expect(document.activeElement).toBe(document.body);
  const nav = screen.getByRole("navigation", { name: "Navegação da organização" });
  for (const [item, heading] of [
    ["Membros", "Membros"],
    ["Emissões NFS-e", "Emissão de NFS-e"],
  ] as const) {
    const link = within(nav).getByRole("link", { name: item });
    link.focus();
    fireEvent.keyDown(link, { key: "Enter" });
    await act(async () => {
      link.click();
    });
    const title = await screen.findByRole("heading", { level: 1, name: heading });
    await waitFor(() => expect(document.activeElement).toBe(title));
  }
  // A change of the query only (filters, an open record) is the same screen: the focus stays.
  const issuances = document.activeElement;
  await go("/app/equipe/issuances?view=new");
  expect(document.activeElement).toBe(issuances);
  expect(list.isConnected).toBe(false);
}, 60_000);

it("só o destino da tela leva aria-current, nunca o link para a rota acima dela (#658)", async () => {
  render(<RouterProvider router={router} />);
  for (const [path, current] of [
    ["/app/equipe/imports/danfe", "Consultar DANFE"],
    ["/app/equipe/companies/c1", "Empresas"],
    ["/app/equipe/developer/connect/p1", "Projetos"],
    ["/app/equipe/developer/keys/p1", "Projetos"],
    ["/app/equipe/settings/outra", null],
    ["/app/equipe/endereco-inexistente", null],
  ] as const) {
    await go(path);
    // The page links back to its parent ("Todas as empresas", "Importar XML") once loaded.
    if (path.endsWith("/danfe")) await screen.findAllByRole("link", { name: "Importar XML" });
    if (path.endsWith("/c1")) await screen.findByRole("link", { name: "Todas as empresas" });
    const marked = [...document.querySelectorAll('[aria-current="page"]')].map(
      (element) => element.querySelector(".app-nav__text")?.textContent ?? element.textContent,
    );
    expect({ path, marked }).toEqual({ path, marked: current ? [current] : [] });
  }
}, 60_000);
