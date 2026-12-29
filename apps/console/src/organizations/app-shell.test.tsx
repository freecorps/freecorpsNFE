// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import { getFunctionName } from "convex/server";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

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
  alerts: {
    pending: [],
    total: 0,
    rest: [],
    seen: [],
    seenRest: [],
    seenTotal: 0,
    partial: false,
  } as {
    pending: Array<Record<string, unknown>>;
    total: number;
    rest: unknown[];
    seen: unknown[];
    seenRest: unknown[];
    seenTotal: number;
    partial: boolean;
  },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  trimPathRight: (await importOriginal<typeof import("@tanstack/react-router")>()).trimPathRight,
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
  useBlocker: () => undefined,
  useRouter: () => state.router,
  useRouterState: ({
    select,
  }: {
    select: (s: { location: { pathname: string; search: object } }) => unknown;
  }) => select({ location: { pathname: state.pathname, search: {} } }),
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
  useMutation: () => vi.fn(),
  useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  useQuery: (query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(query as never);
    if (name === "deployment:environments") return state.environments;
    if (name === "deployment:current") return { environment: "sandbox" };
    if (name === "organizations:context") return state.context;
    if (name === "consoleHome:alerts") return state.alerts;
    return state.capabilities;
  },
}));

import { AppShell, sectionRoot } from "./app-shell";
import type { Organization } from "./organizations";
import { useLeaveGuard } from "../lib/leave-guard";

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
  delinquency: null,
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
  state.alerts = {
    pending: [],
    total: 0,
    rest: [],
    seen: [],
    seenRest: [],
    seenTotal: 0,
    partial: false,
  };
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
  // The palette, the help (#566) and the bell's items are lazy chunks: imported once, before
  // `findBy` waits for them.
  beforeAll(() =>
    Promise.all([import("./shell-palette"), import("./shortcuts-help"), import("./bell-items")]),
  );

  it("o sino mostra o último dia do prazo dos novos termos, como a aba Captura (#1188)", async () => {
    state.alerts = {
      pending: [
        {
          kind: "capture-terms",
          companyId: "c1",
          companyName: "Ipê Serviços",
          recordId: "s1",
          // Midnight in Brasília: the deadline ends 20/11.
          at: Date.UTC(2026, 10, 21, 3),
        },
      ],
      total: 1,
      rest: [],
      seen: [],
      seenRest: [],
      seenTotal: 0,
      partial: false,
    };
    onOrganizationPage("/app/equipe/documents");
    renderShell(<h1>Documentos</h1>);
    fireEvent.click(screen.getByRole("button", { name: "Alertas: 1 pendência" }));
    expect(
      await screen.findByText("Captura de NF-e (Produção) aguardando novos termos"),
    ).toBeTruthy();
    expect(screen.getByText("20/11/2026")).toBeTruthy();
  });

  it("sem pendência, o sino só diz que nada pede ação quando a conferência foi inteira (#1356)", () => {
    onOrganizationPage("/app/equipe/documents");
    renderShell(<h1>Documentos</h1>);
    expect(screen.getByRole("button", { name: "Alertas: nada pede ação" })).toBeTruthy();
    cleanup();
    state.alerts = {
      pending: [],
      total: 0,
      rest: [],
      seen: [],
      seenRest: [],
      seenTotal: 0,
      partial: true,
    };
    renderShell(<h1>Documentos</h1>);
    fireEvent.click(
      screen.getByRole("button", { name: "Alertas: nada pede ação no que foi conferido" }),
    );
    expect(screen.queryByText("Nada pede ação agora.")).toBeNull();
    expect(screen.getByText(/O Início diz o limite/)).toBeTruthy();
  });

  it("o sino abre a emissão no ambiente dela, com o Painel em Produção (#1353)", async () => {
    state.environments = ["sandbox", "production"];
    state.alerts = {
      pending: [
        {
          kind: "issuance-rejected",
          companyId: "c1",
          companyName: "Ipê Serviços",
          recordId: "i1",
          environment: "sandbox",
          at: 0,
        },
      ],
      total: 1,
      rest: [],
      seen: [],
      seenRest: [],
      seenTotal: 0,
      partial: false,
    };
    onOrganizationPage("/app/equipe/documents");
    renderShell(<h1>Documentos</h1>);
    const group = screen.getByRole("radiogroup", { name: "Ambiente do painel" });
    fireEvent.click(within(group).getByRole("radio", { name: "Produção" }));
    fireEvent.click(screen.getByRole("button", { name: "Alertas: 1 pendência" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Emissão de.*Ipê Serviços/ }));
    expect(state.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: { company: "c1", env: "sandbox", issuance: "i1" } }),
    );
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

/** A page with a form the console does not keep (#1026). */
function UnsavedForm() {
  const [text, setText] = useState("");
  const { dialog } = useLeaveGuard({
    value: text,
    description: "O que você preencheu se perde.",
    // As the issuance form: the environment switch goes to the page's list.
    stays: () => false,
  });
  return (
    <>
      <input aria-label="Tomador" value={text} onChange={(event) => setText(event.target.value)} />
      {dialog}
    </>
  );
}
describe("formulário alterado na troca de organização e de ambiente (#1026)", () => {
  const typed = () => (screen.getByLabelText("Tomador") as HTMLInputElement).value;
  const fill = () =>
    fireEvent.change(screen.getByLabelText("Tomador"), { target: { value: "Ipê" } });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onOrganizationPage("/app/equipe/issuances", "issuances");
    state.environments = ["sandbox", "production"];
    view = render(shell(<UnsavedForm />));
  });
  let view: ReturnType<typeof render>;
  afterEach(() => vi.useRealTimers());
  /** Past the dialog's settling time, then the answer. */
  function answer(name: string) {
    vi.setSystemTime(Date.now() + 400);
    fireEvent.click(screen.getByRole("button", { name }));
  }
  const chooseOther = () => {
    fireEvent.click(screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Jatobá Serviços/ }));
  };

  it("trocar de organização só solta a atual depois da confirmação", () => {
    fill();
    chooseOther();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    answer("Continuar preenchendo");
    expect(typed()).toBe("Ipê");
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ })).toBeTruthy();
    chooseOther();
    answer("Descartar e sair");
    expect(screen.queryByRole("button", { name: /^Organização atual:/ })).toBeNull();
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug",
      params: { organizationSlug: "jatoba" },
    });
  });

  it("trocar de ambiente mantém o atual, e o foco nele, até a confirmação", () => {
    fill();
    const sandbox = screen.getByRole("radio", { name: "Sandbox" });
    sandbox.focus();
    fireEvent.keyDown(sandbox, { key: "ArrowRight" });
    answer("Continuar preenchendo");
    expect(sandbox.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(sandbox);
    expect(typed()).toBe("Ipê");
    expect(state.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Produção" }));
    answer("Descartar e sair");
    expect(screen.getByRole("radio", { name: "Produção" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(state.navigate).toHaveBeenCalledWith({ href: "/app/equipe/issuances" });
  });

  it("se o formulário some com a pergunta aberta, a troca sem resposta não acontece", () => {
    fill();
    chooseOther();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    view.rerender(shell(<h1>Sem conexão</h1>));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Organização atual: Equipe Ipê/ })).toBeTruthy();
  });

  it("Ctrl+K só abre a paleta depois da resposta", async () => {
    await import("./shell-palette");
    fill();
    chooseOther();
    // Inside `act`, the palette's chunk, already loaded, reaches the screen.
    const press = () =>
      act(async () => {
        fireEvent.keyDown(document.activeElement!, { key: "k", ctrlKey: true });
      });
    await press();
    expect(screen.queryByRole("dialog", { name: "Buscar ou ir para" })).toBeNull();
    answer("Continuar preenchendo");
    expect(screen.queryByRole("dialog", { name: "Buscar ou ir para" })).toBeNull();
    await press();
    expect(screen.getByRole("dialog", { name: "Buscar ou ir para" })).toBeTruthy();
    // The palette is a modal layer too, and the same keys close it.
    await press();
    expect(screen.queryByRole("dialog", { name: "Buscar ou ir para" })).toBeNull();
  });

  it("intacto, troca sem perguntar", () => {
    chooseOther();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(state.navigate).toHaveBeenCalledTimes(1);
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
