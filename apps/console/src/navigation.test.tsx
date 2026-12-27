// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { RouterProvider } from "@tanstack/react-router";
import { homeDestination } from "../e2e/m0-headings.mjs";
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
  /** Answers that replace the default ones, by query; an `Error` is thrown, as Convex does. */
  answers: {} as Record<string, unknown>,
  /** The rows of a paginated query, by name; empty by default. */
  rows: {} as Record<string, unknown[]>,
}));
// Better Auth holds the session the transport was opened with.
vi.mock("./session/auth", () => ({
  authClient: {
    signOut: vi.fn(),
    useSession: () => ({
      data: { session: { id: "s" }, user: { email: "ana@exemplo.invalid" } },
      isPending: false,
      error: null,
    }),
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
    usePaginatedQuery: (reference: Parameters<typeof getFunctionName>[0]) => ({
      results: state.rows[getFunctionName(reference)] ?? [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }),
    useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      state.asked.push(name);
      if (Object.hasOwn(state.answers, name)) {
        if (state.answers[name] instanceof Error) throw state.answers[name];
        return state.answers[name];
      }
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
  delinquency: null,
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
  sessionStorage.clear();
  seen.clear();
  state.contexts = 0;
  state.asked = [];
  state.prewarmed = [];
  state.answers = {};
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
    ["/app/equipe/issuances", "Emissões NFS-e", "Emissões NFS-e"],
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

it("o endereço das tabelas de referência aceita só valores que a tela entende (#1140)", async () => {
  render(<RouterProvider router={router} />);
  // The router reads digits as a number; the code typed by hand in the address stays a text.
  await go("/app/equipe/references?table=cfop&q=5102&mode=exact&date=2026-10-05");
  await screen.findByRole("heading", { level: 1, name: "Tabelas de referência" });
  expect(router.state.location.search).toEqual({
    table: "cfop",
    q: "5102",
    mode: "exact",
    date: "2026-10-05",
  });
  await go("/app/equipe/references?table=ncm&q=84.71");
  expect(router.state.location.search).toEqual({ table: "ncm", q: "84.71" });
  await go("/app/equipe/references?table=1&q=true&mode=outro&date=20261005");
  expect(router.state.location.search).toEqual({});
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
    ["Emissões NFS-e", "Emissões NFS-e"],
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

it("registro que não existe ou sem acesso leva de volta à lista, sem nova tentativa (#1029)", async () => {
  // React reports each caught error on the console.
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const gone = new ConvexError({ code: "NOT_FOUND" });
  render(<RouterProvider router={router} />);
  for (const { path, answers, heading, link, href } of [
    // The record itself: the server answers `null`, missing or not allowed.
    {
      path: "/app/equipe/companies/c9",
      answers: { "companies:get": null },
      heading: "Empresa indisponível",
      link: "Voltar às empresas",
      href: "/app/equipe/companies",
    },
    {
      path: "/app/equipe/developer/keys/p9",
      answers: { "projects:get": null },
      heading: "Projeto indisponível",
      link: "Ver os projetos",
      href: "/app/equipe/developer/projects",
    },
    // A reading of the page refused because the access went away meanwhile.
    {
      path: "/app/equipe/companies/c8",
      answers: { "companies:get": gone },
      heading: "Registro não encontrado",
      link: "Voltar às empresas",
      href: "/app/equipe/companies",
    },
    {
      path: "/app/equipe/developer/projects/p8",
      answers: { "projects:get": gone },
      heading: "Registro não encontrado",
      link: "Ver os projetos",
      href: "/app/equipe/developer/projects",
    },
  ]) {
    state.answers = answers;
    await go(path);
    await screen.findByRole("heading", { level: 1, name: heading });
    expect(screen.getByRole("link", { name: link }).getAttribute("href")).toBe(href);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  }
  // Without an answer from the domain, the same page can be asked again where it is.
  state.answers = { "companies:get": new Error("Connection lost") };
  await go("/app/equipe/companies/c7");
  await screen.findByRole("heading", { level: 1, name: "Não foi possível carregar esta página" });
  state.answers = {};
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  });
  await screen.findByRole("heading", { level: 1, name: "Oficina Sintética" });
  quiet.mockRestore();
}, 60_000);

describe("o ambiente no endereço, com a lateral e o histórico do navegador (#1512)", () => {
  const issuance = {
    id: "is1",
    series: "1",
    number: "7",
    nfseNumber: null,
    market: "domestic",
    target: "",
    origin: { kind: "console" },
    takerName: "Tomador Sintético",
    issueDate: "2026-12-01",
    competence: "2026-12-01",
    state: "rejected",
    rejections: [],
    code: null,
    transport: "producao",
    amount: { value: "10.00", currency: "BRL" },
  };
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    state.rows = { "issuanceConsole:list": [issuance] };
    state.answers = {
      "deployment:current": { environment: "sandbox" },
      "deployment:environments": ["sandbox", "production"],
      "consoleCompany:context": { ...company, canRead: true, archived: false },
      "documents:served": true,
      "issuanceConsole:context": {
        companyId: "c1",
        company: { name: company.name, cnpj: company.cnpj, demonstration: false },
        canIssue: false,
        transport: "producao",
        productionGate: { open: true, since: 0 },
      },
      "issuanceFiscal:status": {
        available: true,
        state: "released",
        blocked: false,
        updatedAt: 0,
        canManage: false,
        requirements: { declared: true, certificate: true, profile: true },
        terms: "t",
        acceptedTerms: null,
        stripe: { on: 0, awaiting: 0, projects: [] },
      },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
    state.rows = {};
  });
  const address = () => `${router.state.location.pathname}${router.state.location.searchStr}`;
  const search = () => router.state.location.search;
  const press = (button: HTMLElement) =>
    act(async () => {
      fireEvent.click(button);
    });
  const back = () =>
    act(async () => {
      const landed = new Promise<void>((resolve) => {
        const off = router.subscribe("onResolved", () => (off(), resolve()));
      });
      router.history.back();
      await landed;
    });
  const forward = () =>
    act(async () => {
      const landed = new Promise<void>((resolve) => {
        const off = router.subscribe("onResolved", () => (off(), resolve()));
      });
      router.history.forward();
      await landed;
    });
  /** The choice in the sidebar, and the notice that follows it. */
  async function choose(name: "Sandbox" | "Produção") {
    await press(screen.getByRole("radio", { name }));
    vi.setSystemTime(Date.now() + 1000);
    await press(screen.getByRole("button", { name: "Entendi" }));
  }
  const chosen = () =>
    screen.getAllByRole("radio").find((radio) => radio.getAttribute("aria-checked") === "true")
      ?.textContent;

  it("Emissões: filtrar, abrir e voltar mantêm o ambiente", async () => {
    sessionStorage.setItem("fnfe:console-env:org", "production");
    render(<RouterProvider router={router} />);
    await go("/app/equipe/issuances?company=c1");
    fireEvent.change(await screen.findByLabelText("Situação"), { target: { value: "rejected" } });
    await press(screen.getByRole("button", { name: "Filtrar" }));
    const list = { company: "c1", env: "production", state: "rejected" };
    expect(search()).toEqual(list);
    await press(screen.getByRole("button", { name: /DPS série 1 nº 7/ }));
    expect(search()).toEqual({ ...list, issuance: "is1" });
    await press(screen.getByRole("button", { name: "Voltar à lista de emissões" }));
    expect(search()).toEqual(list);
    await press(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(search()).toEqual({ company: "c1", env: "production" });
  }, 60_000);

  it.each([
    ["issuances", "Situação", "state", "Sandbox", "sandbox", "Produção", "production"],
    ["issuances", "Situação", "state", "Produção", "production", "Sandbox", "sandbox"],
    ["documents", "Situação fiscal", "status", "Sandbox", "sandbox", "Produção", "production"],
    ["documents", "Situação fiscal", "status", "Produção", "production", "Sandbox", "sandbox"],
  ] as const)(
    "%s (%s, %s): de %s para o outro e de volta, o aviso não prende e o filtro fica",
    async (section, label, filter, from, env, to, other) => {
      sessionStorage.setItem("fnfe:console-env:org", env);
      const root = `/app/equipe/${section}`;
      const filtered = `${root}?company=c1&env=${env}&${filter}=cancelled`;
      render(<RouterProvider router={router} />);
      await go(root);
      await go(filtered);
      await screen.findByLabelText(label);
      await choose(to);
      // The section starts over, without the notice of the environment just left.
      expect(address()).toBe(root);
      expect(screen.queryByText(`Endereço de ${from}`)).toBeNull();
      await back();
      expect(address()).toBe(filtered);
      expect(chosen()).toBe(to);
      expect(screen.getByText(`Endereço de ${from}`)).toBeTruthy();
      // The address already is of the environment chosen now: it stays, filters included.
      await choose(from);
      expect(address()).toBe(filtered);
      expect(screen.queryByText(`Endereço de ${from}`)).toBeNull();
      expect(screen.getByLabelText<HTMLSelectElement>(label).value).toBe("cancelled");
      await forward();
      expect(address()).toBe(root);
      expect(screen.queryByText(/^Endereço de /)).toBeNull();
      // The notice's own button does the same.
      await go(`${root}?company=c1&env=${other}&${filter}=cancelled`);
      await press(screen.getByRole("button", { name: `Trocar para ${to}` }));
      expect(search()).toEqual({ company: "c1", env: other, [filter]: "cancelled" });
      expect(screen.getByLabelText<HTMLSelectElement>(label).value).toBe("cancelled");
    },
    60_000,
  );

  it.each([
    ["issuances", "Empresa prestadora"],
    ["documents", "Empresa dos documentos"],
  ])(
    "%s: escolher outra empresa mantém o ambiente",
    async (section, label) => {
      sessionStorage.setItem("fnfe:console-env:org", "production");
      state.rows["companies:list"] = [{ ...company, id: "c2", name: "Outra Sintética" }];
      render(<RouterProvider router={router} />);
      await go(`/app/equipe/${section}?company=c1&env=production`);
      const pick = async () => {
        await press(await screen.findByRole("combobox", { name: label }));
        await press(screen.getByRole("option", { name: /Outra Sintética/ }));
      };
      await pick();
      expect(search()).toEqual({ company: "c2", env: "production" });
      // The Início links to the list of an environment without a company: the choice keeps it.
      await choose("Sandbox");
      await go(`/app/equipe/${section}?env=production`);
      await pick();
      expect(search()).toEqual({ company: "c2", env: "production" });
      expect(screen.getByText("Endereço de Produção")).toBeTruthy();
    },
    60_000,
  );

  it("Documentos: voltar à lista a partir do aviso fica no ambiente do documento", async () => {
    render(<RouterProvider router={router} />);
    await go("/app/equipe/documents?company=c1&env=production&status=cancelled&document=d1");
    expect(await screen.findByText("Endereço de Produção")).toBeTruthy();
    await press(screen.getByRole("button", { name: "Voltar à lista de documentos" }));
    expect(search()).toEqual({ company: "c1", env: "production", status: "cancelled" });
  }, 60_000);

  it("Webhooks: o endereço de um destino abre só no ambiente dele, e a empresa trocada o mantém", async () => {
    const grant = {
      companyId: "c1",
      name: company.name,
      kind: "declared",
      archived: false,
      scopes: ["webhooks:manage"],
      environments: ["sandbox", "production"],
      offeredEnvironments: ["sandbox", "production"],
      webhookProduction: "served",
      version: 1,
    };
    state.rows["projects:companies"] = [
      grant,
      { ...grant, companyId: "c2", name: "Outra Sintética" },
    ];
    Object.assign(state.answers, {
      "projects:get": {
        id: "p1",
        name: "ERP",
        externalReference: "erp",
        state: "active",
        version: 1,
        accessVersion: 1,
      },
      "webhooks:list": [],
    });
    const destination = "/app/equipe/developer/webhooks/p1?company=c1&env=production&endpoint=e1";
    render(<RouterProvider router={router} />);
    // `go` awaits the route's chunk; the section is another one, asked only when it renders.
    await import("./webhooks/webhooks");
    await go(destination);
    await screen.findByText("Endereço de Produção");
    expect(state.asked).not.toContain("webhooks:list");
    expect(screen.queryByText(/Destino indisponível/)).toBeNull();
    // The sidebar, as the notice's button, opens the destination of the address.
    await choose("Produção");
    expect(address()).toBe(destination);
    expect(screen.queryByText("Endereço de Produção")).toBeNull();
    expect(state.asked).toContain("webhooks:list");
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Empresa do destino"), { target: { value: "c2" } });
    });
    expect(search()).toEqual({ company: "c2", env: "production" });
    // The other way: the Sandbox starts the section over, and going back only offers the switch.
    await choose("Sandbox");
    expect(address()).toBe("/app/equipe/developer/webhooks");
    await back();
    expect(search()).toEqual({ company: "c2", env: "production" });
    await press(screen.getByRole("button", { name: "Trocar para Produção" }));
    expect(search()).toEqual({ company: "c2", env: "production" });
    expect(screen.queryByText("Endereço de Produção")).toBeNull();
  }, 60_000);
});

it("Emissões NF-e com Produção escolhida oferece a troca em toda a área, e o registro abre depois dela (#1513)", async () => {
  sessionStorage.setItem("fnfe:console-env:org", "production");
  const issuance = {
    id: "n1",
    companyId: "c1",
    environment: "sandbox",
    operationId: "op1",
    operationState: "succeeded",
    state: "authorized",
    transport: "simulated",
    series: "1",
    number: 7,
    issuedAt: "2026-12-10T10:00:00-03:00",
    recipient: { cnpj: "11444777000161", name: "Destinatário Fictício" },
    invoiceAmount: "10.00",
    accessKey: null,
    protocol: null,
    recoveredByConsult: false,
    documentId: "d1",
    code: null,
    rejections: [],
    cancellations: [],
    cancellationDecisions: [],
    voiding: null,
    voidingHeld: false,
    artifacts: [],
    createdAt: Date.UTC(2026, 11, 10, 13),
  };
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "deployment:environments": ["sandbox", "production"],
    "consoleCompany:context": { ...company, canRead: true, canManage: true },
    "nfeIssuanceConsole:detail": issuance,
  };
  const sandboxAsked = () => state.asked.filter((name) => name.startsWith("nfeIssuanceConsole:"));
  const area = "/app/equipe/nfe-issuances";
  render(<RouterProvider router={router} />);
  for (const path of [
    area,
    `${area}?company=c1&state=rejected`,
    `${area}?company=c1&voidings=held`,
    // The address of the Início, the bell and Pendências (`pendingTarget`).
    `${area}?company=c1&issuance=n1`,
  ]) {
    await go(path);
    await screen.findByRole("heading", { level: 2, name: "Disponível só no Sandbox" });
    expect(screen.getByRole("heading", { level: 1, name: "Emissões NF-e" })).toBeTruthy();
    expect(sandboxAsked()).toEqual([]);
  }
  fireEvent.click(screen.getByRole("button", { name: "Trocar para o Sandbox" }));
  await screen.findByRole("heading", { level: 1, name: "NF-e série 1 nº 7" });
  // The published document opens in the environment of the issuance, now the one chosen.
  await act(async () => {
    screen.getByRole("link", { name: /Abrir o documento publicado/ }).click();
  });
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ company: "c1", document: "d1", env: "sandbox" }),
  );
  expect(screen.queryByRole("heading", { name: /^Endereço de/ })).toBeNull();
}, 60_000);

it("num deployment de produção, Emissões NF-e diz que não existe ali, sem troca a oferecer (#1513)", async () => {
  state.answers = {
    "deployment:current": { environment: "production" },
    "consoleCompany:context": { ...company, canRead: true, canManage: true },
  };
  render(<RouterProvider router={router} />);
  await go("/app/equipe/nfe-issuances?company=c1&issuance=n1");
  await screen.findByRole("heading", { level: 2, name: "Disponível só no Sandbox" });
  expect(screen.queryByRole("button", { name: "Trocar para o Sandbox" })).toBeNull();
  expect(state.asked.filter((name) => name.startsWith("nfeIssuanceConsole:"))).toEqual([]);
  // The import exists in the environment of any deployment.
  await go("/app/equipe/imports?company=c1");
  await screen.findByRole("heading", { level: 1, name: "Importar XML" });
  expect(screen.queryByRole("heading", { name: "Disponível só no Sandbox" })).toBeNull();
}, 60_000);

it("a aba Captura só consulta depois que o servidor diz o ambiente do deployment (#1387)", async () => {
  state.answers = {
    "captureRelease:status": { available: false, state: "none" },
    "captures:get": null,
  };
  // The tab compiles on demand, which under the full suite takes more than a `findBy` waits.
  await import("./captures/captures");
  render(<RouterProvider router={router} />);
  await go("/app/equipe/companies/c1?aba=captura");
  await screen.findByText("Carregando captura…");
  expect(state.asked.filter((name) => name.startsWith("capture"))).toEqual([]);
  state.answers["deployment:current"] = { environment: "production" };
  await go("/app/equipe/companies/c1");
  await go("/app/equipe/companies/c1?aba=captura");
  await screen.findByRole("heading", { name: "Captura de NF-e (Produção)" });
}, 60_000);
