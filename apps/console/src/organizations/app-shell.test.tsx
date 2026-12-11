// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import { getFunctionName } from "convex/server";
import {
  beforeAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  /**
   * A route for any address; `loadRouteChunk` records which page's code was asked. That each menu
   * address finds its page in the real tree is `navigation.test.tsx`'s.
   */
  router: {
    routesByPath: new Proxy({} as Record<string, { fullPath: string }>, {
      get: (_, fullPath) => (typeof fullPath === "string" ? { fullPath } : undefined),
    }),
    loadRouteChunk: vi.fn((_route: { fullPath: string }) => Promise.resolve()),
  },
  pathname: "/app/equipe",
  organizations: [] as Array<{ id: string; slug: string; name: string; role: string }>,
  /** The arguments of each `organizations.listMine` render, `"skip"` while not subscribed. */
  listMine: [] as unknown[],
  /** The first page of `listMine` has not arrived yet; `arrive` delivers it to the screen. */
  listLoading: false,
  listeners: new Set<() => void>(),
  capabilities: undefined as
    | {
        registration: boolean;
        emailRecovery: boolean;
        invitationEmail: boolean;
        emailChange: boolean;
      }
    | undefined,
  /** What `deployment.environments` answers for the open organization. */
  environments: ["sandbox"] as string[],
  /** What `organizations.context` answers for the address, and the page's mark on its route. */
  context: undefined as unknown,
  view: undefined as string | undefined,
  /** What `consoleHome.alerts` answers: the bell's pending items. */
  alerts: { pending: [], total: 0, partial: false } as {
    pending: Array<Record<string, unknown>>;
    total: number;
    partial: boolean;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    onClick,
    className,
    ...rest
  }: {
    children: React.ReactNode;
    to: string;
    params?: Record<string, string>;
    onClick?: () => void;
    className?: string;
    "aria-current"?: "page";
    "aria-label"?: string;
  }) => {
    let href = to;
    for (const [key, value] of Object.entries(params ?? {})) href = href.replace(`$${key}`, value);
    return (
      <a
        href={href}
        className={className}
        aria-current={rest["aria-current"]}
        aria-label={rest["aria-label"]}
        onClick={(event) => {
          event.preventDefault();
          onClick?.();
        }}
      >
        {children}
      </a>
    );
  },
  useNavigate: () => state.navigate,
  useRouter: () => state.router,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: state.pathname } }),
  useParams: () => {
    const slug = /^\/app\/([^/]+)/.exec(state.pathname)?.[1];
    return slug ? { organizationSlug: slug } : {};
  },
  useMatches: ({ select }: { select: (matches: Array<{ staticData: object }>) => unknown }) =>
    select([{ staticData: state.view ? { organizationView: state.view } : {} }]),
}));
vi.mock("convex/react", () => ({
  // As the real hook: "skip" holds no subscription, returns no page and forgets the pages that
  // "Carregar mais" had loaded; subscribing again starts from the first page.
  usePaginatedQuery: (
    query: unknown,
    args: unknown,
    { initialNumItems }: { initialNumItems: number },
  ) => {
    if (getFunctionName(query as never) === "organizations:listMine") state.listMine.push(args);
    const loading = useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => state.listLoading,
    );
    const [loaded, setLoaded] = useState(initialNumItems);
    if (args === "skip" && loaded !== initialNumItems) setLoaded(initialNumItems);
    if (args === "skip" || loading) {
      return { results: [], status: "LoadingFirstPage", loadMore: vi.fn() };
    }
    return {
      results: state.organizations.slice(0, loaded),
      status: loaded < state.organizations.length ? "CanLoadMore" : "Exhausted",
      loadMore: (count: number) => setLoaded((current) => current + count),
    };
  },
  useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  useQuery: (query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(query as never);
    if (name === "deployment:environments") return state.environments;
    if (name === "organizations:context") return state.context;
    if (name === "consoleHome:alerts") return state.alerts;
    return state.capabilities;
  },
}));

import { AppShell, SWITCHER_LIST_HOLD_MS, menuPreloadDelayMs, sectionRoot } from "./app-shell";
import { forgetOrganization, rememberOrganization } from "../session/session-handoff";
import type { Organization } from "./organizations";

const org = {
  id: "org",
  name: "Equipe Ipê",
  slug: "equipe",
  role: "operator",
  membershipId: "m",
  membershipVersion: 1,
  memberCount: 3,
  ownerCount: 1,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  capabilities: {
    manageOrganization: false,
    manageMembers: false,
    manageIntegrations: false,
    operateDocuments: true,
    readDocuments: true,
  },
} as unknown as Organization;

/** The router on a page of the organization the server authorized. */
function onOrganizationPage(pathname: string, view = "documents") {
  state.pathname = pathname;
  state.view = view;
  state.context = org;
}
function renderShell(
  children: React.ReactNode = <h1>Organizações</h1>,
  signOut = vi.fn(),
  environment: string | null = "Desenvolvimento local",
) {
  render(shell(children, signOut, environment));
  return signOut;
}
function shell(
  children: React.ReactNode = <h1>Organizações</h1>,
  signOut = vi.fn(),
  environment: string | null = "Desenvolvimento local",
) {
  return (
    <AppShell
      account={{ name: "Ana Sintética", role: "Conta verificada" }}
      tools={{ diagnostics: false, prototype: false, components: false }}
      environment={environment ?? undefined}
      version="abcdef1234"
      onSignOut={signOut}
      signingOut={false}
    >
      {children}
    </AppShell>
  );
}

beforeEach(() => {
  state.listLoading = false;
  state.navigate = vi.fn();
  state.environments = ["sandbox"];
  state.alerts = { pending: [], total: 0, partial: false };
  sessionStorage.clear();
  state.pathname = "/app";
  state.view = undefined;
  state.context = undefined;
  state.organizations = [
    { id: "org", slug: "equipe", name: "Equipe Ipê", role: "operator" },
    { id: "org2", slug: "jatoba", name: "Jatobá Serviços", role: "owner" },
  ];
  state.capabilities = {
    registration: true,
    emailRecovery: true,
    invitationEmail: true,
    emailChange: true,
  };
  localStorage.clear();
});
afterEach(() => cleanup());

describe("shell do console", () => {
  // The palette and the help are lazy chunks (#566): imported once, before `findBy` waits for them.
  beforeAll(() => Promise.all([import("./shell-palette"), import("./shortcuts-help")]));
  it("o indicador leva o perfil do build no texto e no título, quando há um", () => {
    renderShell();
    const badge = document.querySelector(".app-env");
    expect(badge?.getAttribute("title")).toBe("Desenvolvimento local · Versão abcdef1");
    expect(badge?.textContent).toBe("SandboxEmissão sem validade fiscal · Desenvolvimento local");
  });

  it("sem perfil (installation, #517), o indicador mostra só o deployment e a versão", () => {
    renderShell(undefined, undefined, null);
    const badge = document.querySelector(".app-env");
    expect(badge?.getAttribute("title")).toBe("Versão abcdef1");
    expect(badge?.textContent).toBe("SandboxEmissão sem validade fiscal");
  });

  it("sem organização: marca, destinos gerais, ambiente e o menu da conta com tema e saída", () => {
    const signOut = renderShell();
    expect(screen.getByRole("link", { name: "Freecorps Fiscal, início" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Navegação do painel" });
    expect(
      within(nav).getByRole("link", { name: "Organizações" }).getAttribute("aria-current"),
    ).toBe("page");
    const sidebar = screen.getByRole("complementary", { name: "Menu do painel" });
    expect(within(sidebar).getByText("Sandbox")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /menu da conta/ }));
    const themes = screen.getAllByRole("menuitemradio").map((item) => item.textContent);
    expect(themes).toEqual(["Claro", "Escuro", "Sistema"]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Escuro" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("fnfe:console-theme")).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: /menu da conta/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sair" }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  describe("Aceitar convite segue o e-mail de convites (#538)", () => {
    async function offered() {
      const nav = screen.getByRole("navigation", { name: "Navegação do painel" });
      const link = within(nav).queryByRole("link", { name: "Aceitar convite" });
      fireEvent.click(screen.getByRole("button", { name: /menu da conta/ }));
      const item = screen.queryByRole("menuitem", { name: "Aceitar convite" });
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      // The palette arrives in its own chunk (#566).
      fireEvent.change(await screen.findByRole("combobox", { name: "Buscar telas e ações" }), {
        target: { value: "aceitar convite" },
      });
      const option = screen.queryByRole("option", { name: /Aceitar convite/ });
      return { link: !!link, menu: !!item, palette: !!option };
    }

    it("com e-mail, a lateral, o menu da conta e a paleta oferecem o convite", async () => {
      renderShell();
      expect(await offered()).toEqual({ link: true, menu: true, palette: true });
    });

    it("sem e-mail, nenhum deles oferece o convite", async () => {
      state.capabilities = {
        registration: false,
        emailRecovery: false,
        invitationEmail: false,
        emailChange: false,
      };
      renderShell();
      expect(await offered()).toEqual({ link: false, menu: false, palette: false });
    });

    it("enquanto o servidor não respondeu, a entrada continua", async () => {
      state.capabilities = undefined;
      renderShell();
      expect(await offered()).toEqual({ link: true, menu: true, palette: true });
    });
  });

  it("a paleta sai animada e só então deixa de existir (#576)", async () => {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // O jsdom não anima: a saída fica pendente até o teste terminá-la.
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [{ effect: { getComputedTiming: () => ({ endTime: 120 }) }, finished }],
    });
    try {
      renderShell();
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      const input = await screen.findByRole("combobox", { name: "Buscar telas e ações" });
      fireEvent.keyDown(input, { key: "Escape" });
      const backdrop = document.querySelector(".ui-palette-backdrop")!;
      expect(backdrop.getAttribute("data-state")).toBe("closed");
      await act(async () => finish());
      expect(backdrop.isConnected).toBe(false);
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      expect(await screen.findByRole("combobox", { name: "Buscar telas e ações" })).toBeTruthy();
    } finally {
      delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
    }
  });

  it("o seletor assina a lista de organizações só com o ponteiro, o foco ou o menu aberto (#567)", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    onOrganizationPage("/app/equipe/documents");
    state.listMine = [];
    renderShell(<h1>Documentos</h1>);
    const subscribed = () => state.listMine.at(-1) !== "skip";
    expect(state.listMine.length).toBeGreaterThan(0);
    // Unused, the switcher never subscribes, however long the page stays open.
    act(() => void vi.advanceTimersByTime(SWITCHER_LIST_HOLD_MS * 3));
    expect(state.listMine.every((args) => args === "skip")).toBe(true);
    const switcher = screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ });
    // Hovering asks ahead of the click; leaving without opening lets it go after the hold.
    fireEvent.pointerOver(switcher);
    expect(subscribed()).toBe(true);
    fireEvent.pointerOut(switcher);
    act(() => void vi.advanceTimersByTime(SWITCHER_LIST_HOLD_MS - 1));
    expect(subscribed()).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(subscribed()).toBe(false);
    // Opened by the keyboard: the focus asks, and the open menu keeps it.
    state.listLoading = true;
    fireEvent.focus(switcher);
    expect(subscribed()).toBe(true);
    fireEvent.keyDown(switcher, { key: "ArrowDown" });
    const current = screen.getByRole("menuitemradio", { name: /Equipe Ipê/ });
    expect(document.activeElement).toBe(current);
    // The list arrives with the menu open: the current organization keeps the menu's focus.
    act(() => {
      state.listLoading = false;
      for (const listener of state.listeners) listener();
    });
    expect(screen.getByRole("menuitemradio", { name: /Jatobá Serviços/ })).toBeTruthy();
    // The address, a second line, tells organizations of the same name apart (#649).
    expect(
      screen
        .getAllByRole("menuitemradio")
        .map((item) => item.querySelector(".ui-menu__item-detail")?.textContent),
    ).toEqual(["endereço equipe", "endereço jatoba"]);
    expect(document.activeElement).toBe(current);
    expect(subscribed()).toBe(true);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.blur(switcher);
    expect(screen.queryByRole("menu")).toBeNull();
    act(() => void vi.advanceTimersByTime(SWITCHER_LIST_HOLD_MS));
    expect(subscribed()).toBe(false);
  });

  it("reabrir o seletor logo depois de carregar mais mostra a lista inteira (#627)", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    state.organizations = Array.from({ length: 25 }, (_, index) =>
      index === 0
        ? { id: "org", slug: "equipe", name: "Equipe Ipê", role: "operator" }
        : { id: `org${index}`, slug: `org-${index}`, name: `Organização ${index}`, role: "viewer" },
    );
    onOrganizationPage("/app/equipe/documents");
    renderShell(<h1>Documentos</h1>);
    const switcher = screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ });
    const options = () => screen.getAllByRole("menuitemradio").length;
    fireEvent.click(switcher);
    expect(options()).toBe(20);
    fireEvent.click(screen.getByRole("menuitem", { name: "Carregar mais" }));
    expect(options()).toBe(25);
    expect(screen.queryByRole("menuitem", { name: "Carregar mais" })).toBeNull();
    const closedAt = state.listMine.length;
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.blur(switcher);
    expect(screen.queryByRole("menu")).toBeNull();
    // Reopened shortly after: the same subscription, never released, so the same list and no
    // first page to load again.
    act(() => void vi.advanceTimersByTime(SWITCHER_LIST_HOLD_MS - 1));
    fireEvent.click(switcher);
    expect(options()).toBe(25);
    expect(state.listMine.slice(closedAt)).not.toContain("skip");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.blur(switcher);
    // Unused past the hold, the subscription goes and the next opening starts over.
    act(() => void vi.advanceTimersByTime(SWITCHER_LIST_HOLD_MS));
    expect(state.listMine.at(-1)).toBe("skip");
    fireEvent.click(switcher);
    expect(options()).toBe(20);
  });

  it("com organização: seletor no topo, menu pelo papel e troca que desmonta antes de navegar", () => {
    onOrganizationPage("/app/equipe/documents");
    renderShell(<h1>Documentos</h1>);
    const switcher = screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ });
    const nav = screen.getByRole("navigation", { name: "Navegação da organização" });
    expect(within(nav).getByRole("link", { name: "Documentos" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Importar XML" })).toBeTruthy();
    expect(within(nav).queryByRole("link", { name: "Membros" })).toBeNull();
    fireEvent.click(switcher);
    const current = screen.getByRole("menuitemradio", { name: /Equipe Ipê/ });
    expect(current.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(current);
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ })).toBeTruthy();
    fireEvent.click(switcher);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Jatobá Serviços/ }));
    // The organization leaves the shell before the router moves.
    expect(screen.queryByRole("button", { name: /^Organização atual:/ })).toBeNull();
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug",
      params: { organizationSlug: "jatoba" },
    });
  });

  it("com organização, o navegador ocioso baixa o código das páginas do menu do papel (#605)", async () => {
    vi.useFakeTimers();
    // As in Safari: no idle callbacks.
    vi.stubGlobal("requestIdleCallback", undefined);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    state.router.loadRouteChunk.mockClear();
    renderShell(<h1>Organizações</h1>);
    // Outside an organization there is no menu of its pages to download.
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(state.router.loadRouteChunk).not.toHaveBeenCalled();
    cleanup();
    onOrganizationPage("/app/equipe/documents");
    renderShell(<h1>Documentos</h1>);
    // Not while the page on screen arrives; then the menu's pages in its order, one at a time
    // (`when-idle.test.ts`).
    await act(() => vi.advanceTimersByTimeAsync(menuPreloadDelayMs - 1));
    expect(state.router.loadRouteChunk).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    const nav = screen.getByRole("navigation", { name: "Navegação da organização" });
    const menu = within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")!.replace("/app/equipe", "/app/$organizationSlug"));
    expect(state.router.loadRouteChunk.mock.calls.map(([route]) => route.fullPath)).toEqual(menu);
  });

  it("⌘K abre a paleta com as ações do papel; Enter navega", async () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Página</h1>);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("combobox", { name: "Buscar telas e ações" });
    fireEvent.change(input, { target: { value: "nova emissao" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug/issuances",
      params: { organizationSlug: "equipe" },
      search: { view: "new" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "K", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "Buscar ou ir para" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "membros" } });
    // Operator does not manage members: the palette follows the same menu by role.
    expect(screen.queryByRole("option", { name: /Membros/ })).toBeNull();
  });

  it("a paleta mostra o atalho de cada tela, marca a aberta e troca de organização", async () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Documentos</h1>);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const documents = await screen.findByRole("option", { name: /^Documentos/ });
    expect(documents.textContent).toContain("Aberta");
    expect([...documents.querySelectorAll("kbd")].map((kbd) => kbd.textContent)).toEqual([
      "G",
      "D",
    ]);
    // Only the other organizations: the open one is where the person already is.
    expect(screen.queryByRole("option", { name: /^Equipe Ipê/ })).toBeNull();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "jatoba" } });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(screen.queryByRole("button", { name: /^Organização atual:/ })).toBeNull();
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug",
      params: { organizationSlug: "jatoba" },
    });
  });

  it("a paleta abre com os comandos usados por último no topo, sem repeti-los", async () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Documentos</h1>);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "exportacoes" } });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const recent = await screen.findByRole("group", { name: "Recentes" });
    expect(within(recent).getByRole("option", { name: /Exportações/ })).toBeTruthy();
    expect(screen.getAllByRole("option", { name: /^Exportações/ })).toHaveLength(1);
  });

  it("G depois uma letra navega; num campo de texto ou com um diálogo aberto, não", async () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<input aria-label="Filtro" />);
    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "x" });
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug/imports",
      params: { organizationSlug: "equipe" },
    });
    state.navigate.mockClear();
    const field = screen.getByRole("textbox", { name: "Filtro" });
    fireEvent.keyDown(field, { key: "g" });
    fireEvent.keyDown(field, { key: "d" });
    expect(state.navigate).not.toHaveBeenCalled();
    // The operator does not manage members: no shortcut to a screen the role does not see.
    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "m" });
    expect(state.navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "?" });
    const help = await screen.findByRole("dialog", { name: "Atalhos de teclado" });
    expect(within(help).getByText("Importar XML")).toBeTruthy();
    expect(within(help).queryByText("Membros")).toBeNull();
    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "d" });
    expect(state.navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(help, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("[ recolhe a lateral só com ícones e o navegador lembra a escolha", () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    const view = render(shell(<h1>Documentos</h1>));
    const frame = () => document.querySelector(".app-shell")?.getAttribute("data-sidebar");
    expect(frame()).toBe("expanded");
    fireEvent.keyDown(window, { key: "[" });
    expect(frame()).toBe("collapsed");
    // The names stay for screen readers: only the eye loses them.
    const nav = screen.getByRole("navigation", { name: "Navegação da organização" });
    expect(within(nav).getByRole("link", { name: "Documentos" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expandir menu" })).toBeTruthy();
    view.unmount();
    render(shell(<h1>Documentos</h1>));
    expect(frame()).toBe("collapsed");
    fireEvent.click(screen.getByRole("button", { name: /^Ambiente: Sandbox/ }));
    expect(frame()).toBe("expanded");
  });

  it("o sino conta as pendências e leva direto a cada uma", async () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    state.alerts = {
      pending: [
        {
          kind: "certificate-expiring",
          companyId: "c1",
          companyName: "Ipê Serviços",
          recordId: null,
          at: Date.UTC(2026, 11, 20),
        },
        {
          kind: "issuance-rejected",
          companyId: "c1",
          companyName: "Ipê Serviços",
          recordId: "i1",
          at: Date.UTC(2026, 11, 5),
        },
      ],
      total: 12,
      partial: false,
    };
    renderShell(<h1>Documentos</h1>);
    const bell = screen.getByRole("button", { name: "Alertas: 12 pendências" });
    expect(bell.textContent).toContain("9+");
    fireEvent.click(bell);
    // The item texts load with the bell's own chunk.
    await screen.findByRole("menuitem", { name: /Certificado vencendo/ });
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Certificado vencendo"),
      expect.stringContaining("Emissão rejeitada"),
      "Abrir o Início",
    ]);
    // The Início shows the same capped list: the bell says how many it shows, not "the others".
    expect(screen.getByText("12 pendências; aqui as 2 mais urgentes.")).toBeTruthy();
    fireEvent.click(items[1]!);
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug/issuances",
      params: { organizationSlug: "equipe" },
      search: { company: "c1", issuance: "i1" },
    });
  });

  it("sem pendências o sino fica sem número, e Novo segue o papel", () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Documentos</h1>);
    expect(screen.getByRole("button", { name: "Alertas: nada pede ação" }).textContent).not.toMatch(
      /\d/,
    );
    fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
    // The operator issues, imports and looks up; inviting is for who manages members.
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Emitir NFS-e",
      "Importar XML",
      "Consultar DANFE",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Emitir NFS-e" }));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug/issuances",
      params: { organizationSlug: "equipe" },
      search: { view: "new" },
    });
  });

  it("a gaveta prende o conteúdo atrás e fecha com Esc, devolvendo o foco", () => {
    renderShell();
    const open = screen.getByRole("button", { name: "Abrir menu" });
    expect(document.documentElement.hasAttribute("data-scroll-lock")).toBe(false);
    fireEvent.click(open);
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".app-shell")?.getAttribute("data-drawer")).toBe("open");
    expect(document.getElementById("main")?.hasAttribute("inert")).toBe(true);
    // A página atrás da gaveta não rola (#576).
    expect(document.documentElement.hasAttribute("data-scroll-lock")).toBe(true);
    const sidebar = screen.getByRole("complementary", { name: "Menu do painel" });
    expect(sidebar.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.querySelector(".app-shell")?.getAttribute("data-drawer")).toBe("closed");
    expect(document.activeElement).toBe(open);
    expect(document.documentElement.hasAttribute("data-scroll-lock")).toBe(false);
  });

  it("a marca deixa de levar à organização esquecida", () => {
    rememberOrganization("sumiu");
    state.pathname = "/app/sumiu";
    const view = render(shell());
    const brand = () =>
      screen.getByRole("link", { name: "Freecorps Fiscal, início" }).getAttribute("href");
    expect(brand()).toBe("/app/sumiu");
    // The organization's layout forgets an address the server no longer opens.
    forgetOrganization();
    state.pathname = "/app";
    view.rerender(shell());
    expect(brand()).toBe("/console");
  });

  it("a gaveta fecha ao navegar", () => {
    const view = render(shell());
    fireEvent.click(screen.getByRole("button", { name: "Abrir menu" }));
    expect(document.querySelector(".app-shell")?.getAttribute("data-drawer")).toBe("open");
    view.rerender(shell());
    expect(document.querySelector(".app-shell")?.getAttribute("data-drawer")).toBe("open");
    state.pathname = "/app/equipe/documents";
    view.rerender(shell());
    expect(document.querySelector(".app-shell")?.getAttribute("data-drawer")).toBe("closed");
    expect(document.getElementById("main")?.hasAttribute("inert")).toBe(false);
  });

  it("sem Produção oferecida, não há seletor: só o selo do Sandbox", () => {
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Página</h1>);
    expect(screen.queryByRole("radiogroup", { name: "Ambiente do painel" })).toBeNull();
    const sidebar = screen.getByRole("complementary", { name: "Menu do painel" });
    expect(within(sidebar).getByText("Sandbox")).toBeTruthy();
    expect(document.querySelector(".app-shell")?.getAttribute("data-environment")).toBe("sandbox");
  });

  it("o Sandbox mostra a faixa no topo, e Produção a tira", () => {
    state.environments = ["sandbox", "production"];
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Página</h1>);
    const banner = () => document.querySelector(".app-env-banner");
    expect(banner()?.textContent).toContain("A emissão é simulada e não tem validade fiscal.");
    fireEvent.click(screen.getByRole("radio", { name: "Produção" }));
    expect(banner()).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Sandbox" }));
    expect(banner()).not.toBeNull();
  });

  it("o seletor troca o console inteiro e volta ao início da seção", () => {
    state.environments = ["sandbox", "production"];
    onOrganizationPage("/app/equipe/companies/abc", "companies");
    renderShell(<h1>Página</h1>);
    const group = screen.getByRole("radiogroup", { name: "Ambiente do painel" });
    const sandbox = within(group).getByRole("radio", { name: "Sandbox" });
    const production = within(group).getByRole("radio", { name: "Produção" });
    // Opens in the Sandbox: nobody lands in Produção without choosing it.
    expect(sandbox.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Emissão sem validade fiscal")).toBeTruthy();
    fireEvent.click(production);
    expect(production.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Notas reais, com validade fiscal")).toBeTruthy();
    expect(document.querySelector(".app-shell")?.getAttribute("data-environment")).toBe(
      "production",
    );
    expect(state.navigate).toHaveBeenCalledWith({ href: "/app/equipe/companies" });
    // The keyboard moves between the two, like any radio group.
    state.navigate.mockClear();
    fireEvent.keyDown(production, { key: "ArrowLeft" });
    expect(sandbox.getAttribute("aria-checked")).toBe("true");
    expect(state.navigate).toHaveBeenCalledTimes(1);
    // Choosing the environment already chosen does nothing.
    state.navigate.mockClear();
    fireEvent.click(sandbox);
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it("cada troca de ambiente abre um aviso que só fecha no botão", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-02T12:00:00Z"));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    state.environments = ["sandbox", "production"];
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Página</h1>);
    expect(screen.queryByRole("dialog")).toBeNull();
    const group = screen.getByRole("radiogroup", { name: "Ambiente do painel" });
    const radio = within(group).getByRole("radio", { name: "Produção" });
    radio.focus();
    fireEvent.click(radio);
    const production = screen.getByRole("dialog", { name: "Você está agora em Produção" });
    expect(production.textContent).toContain("com validade fiscal");
    expect(document.activeElement).toBe(
      within(production).getByRole("button", { name: "Entendi" }),
    );
    // Only the button closes it: a click outside or Esc does nothing.
    fireEvent.mouseDown(production.parentElement!);
    fireEvent.keyDown(production, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBe(production);
    // The rest of a double click that opened it does not dismiss it before it is read.
    fireEvent.click(within(production).getByRole("button", { name: "Entendi" }), { detail: 2 });
    expect(screen.getByRole("dialog")).toBe(production);
    vi.setSystemTime(new Date("2026-03-02T12:00:01Z"));
    fireEvent.click(within(production).getByRole("button", { name: "Entendi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Closing gives the focus back to the selector that opened it.
    expect(document.activeElement).toBe(radio);
    fireEvent.click(within(group).getByRole("radio", { name: "Sandbox" }));
    const sandbox = screen.getByRole("dialog", { name: "Você está agora no Sandbox" });
    vi.setSystemTime(new Date("2026-03-02T12:00:03Z"));
    fireEvent.click(within(sandbox).getByRole("button", { name: "Entendi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uma Produção que deixa de ser oferecida volta ao Sandbox", () => {
    state.environments = ["sandbox", "production"];
    sessionStorage.setItem("fnfe:console-env:org", "production");
    onOrganizationPage("/app/equipe/documents", "documents");
    renderShell(<h1>Página</h1>);
    expect(document.querySelector(".app-shell")?.getAttribute("data-environment")).toBe(
      "production",
    );
    cleanup();
    state.environments = ["sandbox"];
    renderShell(<h1>Página</h1>);
    expect(document.querySelector(".app-shell")?.getAttribute("data-environment")).toBe("sandbox");
  });
});

describe("início da seção ao trocar de ambiente", () => {
  it("guarda a seção, e a subseção de configurações e de integrações", () => {
    expect(sectionRoot("/app/equipe")).toBe("/app/equipe");
    expect(sectionRoot("/app/equipe/documents")).toBe("/app/equipe/documents");
    expect(sectionRoot("/app/equipe/companies/abc")).toBe("/app/equipe/companies");
    expect(sectionRoot("/app/equipe/imports/danfe")).toBe("/app/equipe/imports");
    expect(sectionRoot("/app/equipe/developer/webhooks/p1")).toBe("/app/equipe/developer/webhooks");
    expect(sectionRoot("/app/equipe/settings/members")).toBe("/app/equipe/settings/members");
    expect(sectionRoot("/app")).toBeNull();
    expect(sectionRoot("/console/diagnostico")).toBeNull();
  });
});
