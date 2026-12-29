// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";

const state = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  params: {} as Record<string, string>,
  navigate: vi.fn(),
  queries: {} as Record<string, unknown>,
  actions: {} as Record<string, (args: unknown) => Promise<unknown>>,
  mutations: {} as Record<string, (args: unknown) => Promise<unknown>>,
  paginated: {} as Record<string, unknown[]>,
  convexAuth: { isAuthenticated: false, isLoading: false },
  auth: {
    signUp: vi.fn(),
    verify: vi.fn(),
    signIn: vi.fn(),
    resend: vi.fn(),
    recover: vi.fn(),
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search,
    onClick,
    ...rest
  }: {
    children: React.ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string | undefined>;
    onClick?: () => void;
    "aria-current"?: "page";
    className?: string;
  }) => {
    let href = to;
    for (const [key, value] of Object.entries(params ?? {})) href = href.replace(`$${key}`, value);
    const query = new URLSearchParams(
      Object.entries(search ?? {}).filter((entry): entry is [string, string] => !!entry[1]),
    ).toString();
    return (
      <a
        href={query ? `${href}?${query}` : href}
        aria-current={rest["aria-current"]}
        className={rest.className}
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
  useSearch: () => state.search,
  useParams: () => state.params,
}));
/** A fixed answer, or a function of the arguments. */
function answerOf(name: string, args: unknown) {
  const answer = state.queries[name];
  return typeof answer === "function" ? (answer as (args: unknown) => unknown)(args) : answer;
}
vi.mock("convex/react", () => ({
  useConvexAuth: () => state.convexAuth,
  useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip" ? undefined : answerOf(getFunctionName(fn), args),
  useQueries: (queries: Record<string, { query: Parameters<typeof getFunctionName>[0] }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query }]) => [
        key,
        state.queries[getFunctionName(query)],
      ]),
    ),
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0]) => ({
    results: state.paginated[getFunctionName(fn)] ?? [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) =>
    state.mutations[getFunctionName(fn)] ?? vi.fn(),
  useAction: (fn: Parameters<typeof getFunctionName>[0]) =>
    state.actions[getFunctionName(fn)] ?? vi.fn(),
}));
vi.mock("../session/auth", () => ({
  authClient: {
    useSession: () => ({ data: null }),
    signUp: { email: state.auth.signUp },
    signIn: { email: state.auth.signIn },
    emailOtp: {
      verifyEmail: state.auth.verify,
      sendVerificationOtp: state.auth.resend,
      requestPasswordReset: state.auth.recover,
      resetPassword: vi.fn(),
    },
  },
}));

import {
  captureInvitationLink,
  hasPendingInvitation,
  rememberEmail,
  safeRedirect,
  takePendingInvitation,
} from "../session/session-handoff";
import { OrganizationStart } from "./organization-home";
import { FixedProductEnvironment } from "../lib/product-environment";
import { AccountForm } from "../session/account-forms";
import { destinationEntryHref, taskEntryHref, taskOnTheWay, taskSearch } from "../console-task";
import { redirectWithPlan } from "../session/signup-plan";
import { OrganizationHome } from "./organization-list";
import type { Organization } from "./organizations";
import { OrganizationFrame } from "./organization-layout";
import { OrganizationSettingsRoute } from "./organization-settings";
import { OrganizationEntryProvider, useOpenOrganizationEntry } from "./organization-entry";

/** The shell opens the organization's entry (`organization-entry.tsx`); without it, the test does. */
function OpenedEntry({ children }: { children: React.ReactNode }) {
  return (
    <OrganizationEntryProvider value={useOpenOrganizationEntry(true)}>
      {children}
    </OrganizationEntryProvider>
  );
}

const code = "ab".repeat(32);
function org(role: Organization["role"]): Organization {
  const manager = role === "owner" || role === "admin";
  return {
    id: "org" as Organization["id"],
    name: "Equipe Ipê",
    slug: "equipe",
    role,
    membershipId: "m" as Organization["membershipId"],
    membershipVersion: 1,
    memberCount: 3,
    ownerCount: 1,
    closure: null,
    termsOfUse: null,
    custody: null,
    idleClosure: null,
    delinquency: null,
    capabilities: {
      manageOrganization: manager,
      manageMembers: manager,
      manageIntegrations: manager || role === "developer",
      operateDocuments: manager || role === "operator",
      readDocuments: role !== "developer",
    },
  };
}
/**
 * What the Início shows, split into the two queries it reads: the pending items and the month's
 * failed imports come from `consoleHome.alerts`, the bell's subscription (#569); the rest from
 * `consoleHome.summary`.
 */
function setHome(home: {
  pending?: unknown[];
  month?: ({ failedImports?: number; partial?: boolean } & Record<string, unknown>) | null;
  [key: string]: unknown;
}) {
  const { pending = [], ...summary } = home;
  const { failedImports = 0, ...month } = home.month ?? {};
  state.queries["consoleHome:summary"] = { ...summary, month: home.month ? month : home.month };
  state.queries["consoleHome:alerts"] = {
    pending,
    total: pending.length,
    rest: [],
    seen: [],
    seenRest: [],
    seenTotal: 0,
    failedImports,
    partial: home.month?.partial ?? false,
  };
}

beforeEach(() => {
  state.search = {};
  state.params = {};
  state.queries = {
    "account:capabilities": {
      registration: true,
      emailRecovery: true,
      invitationEmail: true,
      emailChange: true,
    },
  };
  state.actions = {};
  state.mutations = {};
  state.paginated = {};
  state.navigate = vi.fn();
  state.convexAuth = { isAuthenticated: false, isLoading: false };
  for (const fn of Object.values(state.auth)) fn.mockReset();
  rememberEmail("");
  takePendingInvitation();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("passagem em memória entre as telas de conta", () => {
  it("lê o convite do fragmento e o tira do endereço", () => {
    window.history.replaceState(
      null,
      "",
      `/accept-invitation?origem=email#code=${code.toUpperCase()}`,
    );
    captureInvitationLink(window.location, window.history);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/accept-invitation?origem=email",
    );
    expect(hasPendingInvitation()).toBe(true);
    expect(takePendingInvitation()).toBe(code);
    expect(takePendingInvitation()).toBe("");
    expect(
      [localStorage, sessionStorage].some((storage) =>
        Object.keys(storage).some((key) => storage.getItem(key)?.includes(code)),
      ),
    ).toBe(false);
  });

  it("volta do login à página do console que pediu, com a consulta, nunca a outro lugar", () => {
    for (const value of [
      "/accept-invitation",
      "/app/",
      "/app/equipe/documents?company=k57abc&status=cancelled&from=2026-09-01",
      "/app/equipe/documents?company=k57abc&key=nfse%3A3550308%3A11222333000181%3A1%3A42",
      "/console",
      // The task entry of the landing (#510, `taskEntryHref`).
      "/console?tarefa=importar",
      // URL-safe, so it passes; the console home keeps only a known `tarefa` (`taskSearch`).
      "/console?tarefa=x&redirect=%2F%2Fevil.example",
    ])
      expect([value, safeRedirect(value)]).toEqual([value, value]);
    for (const value of [
      "//evil.example",
      "https://evil.example/app",
      "javascript:alert(1)",
      "/\\evil.example",
      "/app/../login",
      "/app//evil.example",
      "/login",
      "/signup",
      "/docs/",
      "/accept-invitation/x",
      "/accept-invitation#code=x",
      "/app?next=//evil.example\\x",
      "/app?x=%0d%0aSet-Cookie:1",
      "/app?x=<script>",
      "/console?tarefa=x&redirect=//evil.example",
      "javascript:/console?tarefa=importar",
      "//evil.example/console?tarefa=importar",
      "app",
      "",
      null,
    ])
      expect([value, safeRedirect(value)]).toEqual([value, undefined]);
  });
});

describe("Início", () => {
  const summary = {
    environment: "sandbox",
    companies: { count: 1, truncated: false },
    month: {
      environment: "sandbox",
      issuances: { authorized: 3, processing: 1, rejected: 1, cancelled: 0 },
      received: 7,
      failedImports: 1,
      partial: false,
    },
    pending: [
      {
        kind: "certificate-expiring",
        companyId: "c1",
        companyName: "Ipê Serviços",
        recordId: null,
        at: Date.UTC(2026, 9, 20),
      },
      {
        kind: "issuance-rejected",
        companyId: "c1",
        companyName: "Ipê Serviços",
        recordId: "i1",
        environment: "sandbox",
        at: Date.UTC(2026, 9, 9),
      },
      {
        kind: "import-failed",
        companyId: "c1",
        companyName: "Ipê Serviços",
        recordId: "b1",
        at: Date.UTC(2026, 9, 8),
      },
    ],
    tasks: homeTasks(),
  };
  it("abre a emissão rejeitada no ambiente dela e diz qual é (#1353, #1356)", () => {
    const show = (fields: Record<string, unknown>) => {
      cleanup();
      setHome({ ...summary, pending: [{ ...summary.pending[1], ...fields }] });
      render(<OrganizationStart org={org("viewer")} contextKey="k" />);
      const pending = screen.getByRole("region", { name: "Pendências" });
      return [
        within(pending).getByText(/^Emissão de/).textContent,
        within(pending)
          .getByRole("link", { name: /Ver rejeição/ })
          .getAttribute("href"),
      ];
    };
    expect(show({})).toEqual([
      "Emissão de NFS-e (Sandbox) rejeitada",
      "/app/equipe/issuances?company=c1&issuance=i1&env=sandbox",
    ]);
    expect(show({ environment: "production" })).toEqual([
      "Emissão de NFS-e (Produção) rejeitada",
      "/app/equipe/issuances?company=c1&issuance=i1&env=production",
    ]);
    expect(show({ model: "nfe" })).toEqual([
      "Emissão de NF-e (Sandbox) rejeitada",
      "/app/equipe/nfe-issuances?company=c1&issuance=i1",
    ]);
  });
  it('só diz "Tudo em dia" quando a conferência foi inteira (#1356)', () => {
    const show = (partial: boolean, pending: unknown[] = []) => {
      cleanup();
      setHome({ ...summary, month: { ...summary.month, partial }, pending });
      render(<OrganizationStart org={org("owner")} contextKey="k" />);
      return screen.getByRole("region", { name: "Pendências" });
    };
    expect(within(show(false)).getByRole("heading", { name: "Tudo em dia" })).toBeTruthy();
    const partial = show(true);
    expect(within(partial).queryByText("Tudo em dia")).toBeNull();
    expect(within(partial).getByRole("heading", { name: "Conferência parcial" })).toBeTruthy();
    expect(within(partial).getByText(/até 10 empresas/)).toBeTruthy();
    expect(within(show(true, summary.pending)).getByText(/^Pelo menos 3 itens/)).toBeTruthy();
  });
  /** The server of `summary`: it counts the environment asked for, or the deployment's own. */
  const counting = (base: "sandbox" | "production") => {
    const month = (environment: string, authorized: number, received: number) => ({
      environment,
      issuances: { authorized, processing: 0, rejected: 2, cancelled: 0 },
      received,
      partial: false,
    });
    const answers: Record<string, unknown> = {
      sandbox: { ...summary, environment: base, month: month("sandbox", 3, 7) },
      production: { ...summary, environment: base, month: month("production", 5, 4) },
    };
    const asked = vi.fn(({ environment = base }: { environment?: string }) => answers[environment]);
    setHome({ ...summary, pending: [] });
    state.queries["deployment:current"] = { environment: base };
    state.queries["consoleHome:summary"] = asked;
    return asked;
  };
  const openHome = (environment: "sandbox" | "production") => {
    cleanup();
    return render(
      <FixedProductEnvironment environment={environment}>
        <OrganizationStart org={org("owner")} contextKey="k" />
      </FixedProductEnvironment>,
    );
  };
  /** Label, number and link of a panel of "Neste mês". */
  const panel = (name: string) => {
    const card = screen.getByRole("region", { name });
    return [
      card.querySelector("dt")?.textContent,
      card.querySelector("dd")?.textContent,
      within(card)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ];
  };
  it("o mês conta e nomeia o ambiente da lateral, e cada lista abre nele a partir do dia 1 (#1511)", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 15, 12) });
    const issuances = (env: string) => [`/app/equipe/issuances?env=${env}&from=2026-10-01`];
    const documents = (env: string) => [`/app/equipe/documents?env=${env}&from=2026-10-01`];
    const asked = counting("sandbox");
    openHome("sandbox");
    expect(panel("Emissões NFS-e")).toEqual(["Autorizadas no Sandbox", "3", issuances("sandbox")]);
    expect(panel("Documentos")).toEqual(["Recebidos no Sandbox", "7", documents("sandbox")]);
    // The same arguments the route asks ahead.
    expect(asked.mock.calls.at(-1)![0]).not.toHaveProperty("environment");
    openHome("production");
    expect(panel("Emissões NFS-e")).toEqual([
      "Autorizadas em Produção",
      "5",
      issuances("production"),
    ]);
    expect(panel("Documentos")).toEqual(["Recebidos em Produção", "4", documents("production")]);
    // Imports never leave the deployment's environment.
    expect(panel("Importações com falha")).toEqual([
      "Com falha no Sandbox",
      "1",
      ["/app/equipe/imports"],
    ]);
    // A production deployment: its own environment, whatever the tab chose.
    counting("production");
    openHome("sandbox");
    expect(panel("Emissões NFS-e")[0]).toBe("Autorizadas em Produção");
    expect(panel("Importações com falha")[0]).toBe("Com falha em Produção");
  });
  it("com Produção escolhida, não pede o resumo antes de o servidor dizer o ambiente dele", () => {
    const asked = counting("sandbox");
    state.queries["deployment:current"] = undefined;
    openHome("production");
    expect(asked).not.toHaveBeenCalled();
    expect(screen.getByText("Carregando o resumo…")).toBeTruthy();
  });
  it("as pendências usam o total do sino e dizem que listam as mais urgentes (#1511)", () => {
    setHome(summary);
    Object.assign(state.queries["consoleHome:alerts"] as object, { total: 14 });
    render(<OrganizationStart org={org("owner")} contextKey="k" />);
    expect(
      within(screen.getByRole("region", { name: "Pendências" })).getByText(
        "14 itens precisam de atenção. Aqui, os 3 mais urgentes.",
      ),
    ).toBeTruthy();
  });
  it("o limite da conferência das pendências não marca os totais do mês como parciais", () => {
    setHome({ ...summary, pending: [] });
    Object.assign(state.queries["consoleHome:alerts"] as object, { partial: true });
    render(<OrganizationStart org={org("owner")} contextKey="k" />);
    expect(panel("Emissões NFS-e")[1]).toBe("3");
    expect(panel("Importações com falha")[1]).toBe("1 ou mais+");
  });
  it("a captura que espera os novos termos diz quem os aceita e leva à aba Captura (#1188)", () => {
    setHome({
      ...summary,
      pending: [
        {
          kind: "capture-terms",
          companyId: "c1",
          companyName: "Ipê Serviços",
          recordId: "s1",
          at: Date.UTC(2026, 10, 21, 3),
        },
      ],
    });
    render(<OrganizationStart org={org("owner")} contextKey="k" />);
    const pending = screen.getByRole("region", { name: "Pendências" });
    expect(
      within(pending).getByText("Captura de NF-e (Produção) aguardando novos termos"),
    ).toBeTruthy();
    expect(within(pending).getByText(/Um Proprietário ou Administrador aceita/)).toBeTruthy();
    expect(
      within(pending)
        .getByRole("link", { name: /Ver termos/ })
        .getAttribute("href"),
    ).toBe("/app/equipe/companies/c1?aba=captura");
  });
  it("não mostra as importações recentes a quem não importa", () => {
    localStorage.setItem("fnfe:console-company:org", "c1");
    setHome({ ...summary, pending: [] });
    state.queries["deployment:current"] = { environment: "sandbox" };
    state.queries["consoleCompany:context"] = {
      id: "c1",
      name: "Ipê Serviços",
      cnpj: "12345678000195",
      kind: "declared",
      canRead: true,
      canWrite: false,
      canManage: false,
    };
    state.queries["documents:list"] = { page: [], nextCursor: null };
    render(<OrganizationStart org={org("viewer")} contextKey="k" />);
    const recent = screen.getByRole("region", { name: "Recentes" });
    expect(within(recent).getByText("Nenhum documento recebido nesta empresa ainda.")).toBeTruthy();
    expect(within(recent).queryByRole("region", { name: "Últimas importações" })).toBeNull();
    // A subsection of "Recentes", one level below it (#658).
    expect(
      within(recent).getByRole("heading", { level: 3, name: "Últimos documentos" }),
    ).toBeTruthy();
  });

  describe("Recentes no ambiente da lateral", () => {
    const row = (environment: string) => ({
      id: `doc-${environment}`,
      model: "nfse",
      number: environment === "production" ? "8" : "100004",
      issuer: "Ipê Serviços",
      total: "10.00",
      fiscalStatus: "authorized",
      importedAt: Date.UTC(2026, 9, 9),
    });
    const listed = vi.fn(({ environment }: { environment: string }) => ({
      page: [row(environment)],
      nextCursor: null,
    }));
    const imported = vi.fn(() => []);
    const open = (environment: "sandbox" | "production") =>
      render(
        <FixedProductEnvironment environment={environment}>
          <OrganizationStart org={org("owner")} contextKey="k" />
        </FixedProductEnvironment>,
      );
    const recent = () => within(screen.getByRole("region", { name: "Recentes" }));
    beforeEach(() => {
      listed.mockClear();
      imported.mockClear();
      localStorage.setItem("fnfe:console-company:org", "c1");
      setHome({ ...summary, pending: [] });
      state.queries["deployment:current"] = { environment: "sandbox" };
      state.queries["consoleCompany:context"] = {
        id: "c1",
        name: "Ipê Serviços",
        cnpj: "12345678000195",
        kind: "declared",
        canRead: true,
        canWrite: true,
        canManage: true,
      };
      state.queries["documents:list"] = listed;
      state.queries["imports:recent"] = imported;
      state.queries["documents:served"] = true;
    });

    it("em Produção, lista os documentos de Produção e leva à mesma lista, sem as importações", () => {
      open("production");
      expect(recent().getByText(/por último em Produção/)).toBeTruthy();
      expect(
        recent()
          .getByRole("link", { name: /NFS-e 8/ })
          .getAttribute("href"),
      ).toBe("/app/equipe/documents?company=c1&env=production&document=doc-production");
      expect(
        recent()
          .getByRole("link", { name: /Ver todos/ })
          .getAttribute("href"),
      ).toBe("/app/equipe/documents?company=c1&env=production");
      expect(listed.mock.calls.map(([args]) => args.environment)).not.toContain("sandbox");
      // The server refuses `imports.recent` in Produção on a sandbox deployment.
      expect(imported).not.toHaveBeenCalled();
      expect(recent().queryByRole("heading", { name: "Últimas importações" })).toBeNull();
    });

    it("no Sandbox, lista os documentos e as importações do Sandbox", () => {
      open("sandbox");
      expect(recent().getByText(/por último no Sandbox/)).toBeTruthy();
      expect(recent().getByRole("link", { name: /NFS-e 100004/ })).toBeTruthy();
      expect(recent().getByRole("heading", { name: "Últimas importações" })).toBeTruthy();
      expect(listed.mock.calls.map(([args]) => args.environment)).not.toContain("production");
    });

    it("empresa sem Produção diz isso e não pede a lista", () => {
      state.queries["documents:served"] = false;
      open("production");
      expect(recent().getByText(/Ipê Serviços ainda não usa Produção/)).toBeTruthy();
      expect(listed).not.toHaveBeenCalled();
    });
  });
});

type StepRow = [key: string, state: string, companyId?: string | null, reason?: string];
const homeTask = (complete: boolean, ...rows: StepRow[]) => ({
  complete,
  steps: rows.map(([key, state, companyId = null, reason]) => ({
    key,
    state,
    companyId,
    ...(reason ? { reason } : {}),
  })),
});
/** `consoleHome.summary.tasks` of an owner who has a demonstration company and a declared one. */
function homeTasks(overrides: Record<string, unknown> = {}) {
  return {
    import: {
      ...homeTask(
        false,
        ["company", "done", "demo"],
        ["permission", "done"],
        ["document", "todo", "demo"],
      ),
      demonstrationCompanyId: "demo",
    },
    issue: homeTask(
      false,
      ["company", "done", "c1"],
      ["permission", "done"],
      ["certificate", "todo", "c1"],
      ["profile", "todo", "c1"],
    ),
    capture: homeTask(
      false,
      ["company", "done", "c1"],
      ["certificate", "todo", "c1"],
      ["authorize", "blocked", "c1", "previous"],
      ["start", "blocked", "c1", "previous"],
    ),
    integrate: homeTask(false, ["project", "todo"], ["key", "blocked", null, "previous"]),
    ...overrides,
  };
}
describe("tarefa concluída no Início (#1154)", () => {
  const done = homeTask(true);
  const show = (role: "owner" | "viewer", tasks: Record<string, unknown>) => {
    cleanup();
    state.search = { tarefa: "importar" };
    setHome({
      environment: "sandbox",
      companies: { count: 1, truncated: false },
      month: null,
      pending: [],
      tasks: homeTasks({ import: { ...done, demonstrationCompanyId: "demo" }, ...tasks }),
    });
    render(<OrganizationStart org={org(role)} contextKey="k" />);
    const card = screen.queryByRole("region", { name: "Sua tarefa" });
    return (
      card && [
        within(card).getByRole("heading", { level: 3 }).textContent,
        within(card)
          .queryAllByRole<HTMLInputElement>("radio")
          .map((radio) => [radio.value, radio.checked]),
      ]
    );
  };
  it("o cartão passa para a próxima aberta, e sai quando todas terminam", () => {
    expect(show("owner", {})).toEqual([
      "Emitir NFS-e (simulada)",
      [
        ["emitir", true],
        ["capturar", false],
        ["integrar", false],
      ],
    ]);
    expect(show("owner", { issue: done, capture: done })).toEqual(["Integrar meu sistema", []]);
    expect(show("owner", { issue: done, capture: done, integrate: done })).toBeNull();
  });
  it("a que a pessoa não pode avançar não segura o cartão; a que espera o plano, sim", () => {
    const role = homeTask(false, ["project", "blocked", null, "role"]);
    const start = (reason: string) => homeTask(false, ["start", "blocked", "c1", reason]);
    const unavailable = homeTask(false, ["company", "unavailable", null, "deployment"]);
    expect(
      show("viewer", { issue: unavailable, capture: start("role"), integrate: role }),
    ).toBeNull();
    expect(show("owner", { issue: done, capture: start("plan"), integrate: done })).toEqual([
      "Capturar NF-e",
      [],
    ]);
  });
});
describe("tarefa pelo cadastro (#510)", () => {
  it("leva adiante só uma tarefa conhecida, nunca o resto da consulta", () => {
    expect(taskSearch("importar")).toEqual({ tarefa: "importar" });
    expect(taskSearch("integrar")).toEqual({ tarefa: "integrar" });
    for (const value of ["x", "//evil.example", undefined])
      expect([value, taskSearch(value)]).toEqual([value, {}]);
    // The `validateSearch` of `/console` and `/app`: the rest of the query never follows.
    expect(taskOnTheWay({ tarefa: "importar", redirect: "//x" })).toEqual({ tarefa: "importar" });
    expect(taskOnTheWay({ tarefa: "x", redirect: "//x", company: "k57" })).toEqual({});
    expect(taskOnTheWay({})).toEqual({});
    expect(taskEntryHref("emitir")).toBe("/signup?redirect=%2Fconsole%3Ftarefa%3Demitir");
  });
});

describe("plano pelo cadastro (#758)", () => {
  it("o botão dos preços leva ao cadastro com o destino plano, e só nomes conhecidos seguem", () => {
    const href = destinationEntryHref("plano");
    expect(href).toBe("/signup?redirect=%2Fconsole%3Fdestino%3Dplano");
    // O cadastro aceita o retorno como caminho interno do painel.
    expect(safeRedirect(new URLSearchParams(href.split("?")[1]).get("redirect"))).toBe(
      "/console?destino=plano",
    );
    expect(taskOnTheWay({ destino: "plano", redirect: "//x" })).toEqual({ destino: "plano" });
    for (const destino of ["planos", "/app/x/usage", "https://evil.example", ["plano"], 1])
      expect([destino, taskOnTheWay({ destino })]).toEqual([destino, {}]);
  });

  it("sem sessão, o cadastro entra no destino plano depois da verificação", async () => {
    state.search = { redirect: "/console?destino=plano" };
    state.auth.signUp.mockResolvedValue({ data: {}, error: null });
    state.auth.verify.mockResolvedValue({ data: {}, error: null });
    state.auth.signIn.mockResolvedValue({ data: {}, error: null });
    render(<AccountForm mode="signup" />);
    fireEvent.change(screen.getByLabelText("Seu nome"), { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText("E-mail"), {
      target: { value: "ana@development.invalid" },
    });
    fireEvent.change(screen.getByLabelText("Senha"), {
      target: { value: "frase longa de teste 123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar conta" }));
    fireEvent.change(await screen.findByLabelText("Código de oito dígitos"), {
      target: { value: "12345678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verificar e-mail" }));
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith({
        href: "/console?destino=plano",
        replace: true,
      }),
    );
  });

  it("um redirecionamento para fora do painel cai na casa", () => {
    state.convexAuth = { isAuthenticated: true, isLoading: false };
    state.search = { redirect: "https://evil.example/console?destino=plano" };
    render(<AccountForm mode="signup" />);
    expect(state.navigate).toHaveBeenCalledWith({ href: "/console", replace: true });
  });

  it("sem organização, cria a primeira e abre Uso e plano", async () => {
    state.search = { destino: "plano", tarefa: "importar" };
    const create = vi.fn().mockResolvedValue({ slug: "padaria" });
    state.mutations["organizations:create"] = create;
    state.queries["termsOfUse:current"] = null;
    render(<OrganizationHome />);
    fireEvent.change(screen.getByLabelText("Nome da organização"), {
      target: { value: "Padaria" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar organização" }));
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith({
        to: "/app/$organizationSlug/usage",
        params: { organizationSlug: "padaria" },
      }),
    );
  });

  it("plano pago: só nomes conhecidos seguem, e o ciclo desconhecido vira mensal", () => {
    expect(taskOnTheWay({ plano: "grande", ciclo: "anual" })).toEqual({
      plano: "grande",
      ciclo: "anual",
    });
    expect(taskOnTheWay({ plano: "grande", ciclo: "semanal" })).toEqual({
      plano: "grande",
      ciclo: "mensal",
    });
    // O Sandbox não é valor: é onde toda organização começa. Nome interno também não passa.
    for (const plano of ["sandbox", "essential", "toString", "/app/x", ["grande"]])
      expect([plano, taskOnTheWay({ plano, ciclo: "anual" })]).toEqual([plano, {}]);
  });

  it("o plano entra no retorno do cadastro, que guarda a tarefa e o destino", () => {
    expect(redirectWithPlan(undefined, "intermediario", "mensal")).toBe(
      "/console?plano=intermediario&ciclo=mensal",
    );
    expect(redirectWithPlan("/console?tarefa=importar&destino=plano", "grande", "anual")).toBe(
      "/console?tarefa=importar&destino=plano&plano=grande&ciclo=anual",
    );
    // Voltar ao Sandbox tira o plano escolhido antes.
    expect(redirectWithPlan("/console?plano=grande&ciclo=anual", undefined, "anual")).toBe(
      "/console",
    );
    expect(redirectWithPlan(undefined, undefined, "mensal")).toBeUndefined();
    // O convite entra numa organização que já existe: o retorno não muda.
    expect(redirectWithPlan("/accept-invitation", "grande", "mensal")).toBe("/accept-invitation");
  });

  it("o cadastro oferece os planos e entra com o escolhido depois da verificação", async () => {
    state.search = {};
    state.auth.signUp.mockResolvedValue({ data: {}, error: null });
    state.auth.verify.mockResolvedValue({ data: {}, error: null });
    state.auth.signIn.mockResolvedValue({ data: {}, error: null });
    render(<AccountForm mode="signup" />);
    const plans = screen.getByRole("radiogroup", { name: "Plano" });
    const checked = (name: RegExp) =>
      (within(plans).getByRole("radio", { name }) as HTMLInputElement).checked;
    expect(checked(/^Sandbox.*Grátis$/)).toBe(true);
    // O ciclo muda os preços da lista: anual mostra o valor dos 12 meses.
    expect(checked(/^Intermediário.*R\$\s149 por mês$/)).toBe(false);
    fireEvent.click(within(plans).getByRole("radio", { name: /Intermediário/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Anual/ }));
    expect(checked(/^Intermediário.*R\$\s1\.490 por ano$/)).toBe(true);
    fireEvent.change(screen.getByLabelText("Seu nome"), { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText("E-mail"), {
      target: { value: "ana@development.invalid" },
    });
    fireEvent.change(screen.getByLabelText("Senha"), {
      target: { value: "frase longa de teste 123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar conta" }));
    fireEvent.change(await screen.findByLabelText("Código de oito dígitos"), {
      target: { value: "12345678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verificar e-mail" }));
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith({
        href: "/console?plano=intermediario&ciclo=anual",
        replace: true,
      }),
    );
  });

  it("o cadastro a caminho de um convite não oferece planos", () => {
    state.search = { redirect: "/accept-invitation" };
    render(<AccountForm mode="signup" />);
    expect(screen.queryByRole("radiogroup", { name: "Plano" })).toBeNull();
  });

  it("cria a organização e abre a contratação do plano escolhido", async () => {
    state.search = { plano: "essencial", ciclo: "anual" };
    const create = vi.fn().mockResolvedValue({ slug: "padaria" });
    state.mutations["organizations:create"] = create;
    state.queries["termsOfUse:current"] = null;
    render(<OrganizationHome />);
    expect(screen.getByText("Plano escolhido: Essencial anual")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Nome da organização"), {
      target: { value: "Padaria" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar organização e contratar" }));
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith({
        to: "/app/$organizationSlug/contratar",
        params: { organizationSlug: "padaria" },
        search: { plano: "essencial", ciclo: "anual" },
      }),
    );
  });

  it("na lista, quem gerencia abre Uso e plano; os outros papéis, o Início", () => {
    state.paginated["organizations:listMine"] = [
      { id: "o1", name: "Equipe Ipê", slug: "equipe", role: "owner" },
      { id: "o2", name: "Filial", slug: "filial", role: "admin" },
      { id: "o3", name: "Cliente", slug: "cliente", role: "viewer" },
      { id: "o4", name: "Operação", slug: "operacao", role: "operator" },
      { id: "o5", name: "Integração", slug: "integracao", role: "developer" },
    ];
    state.search = { destino: "plano", tarefa: "importar" };
    render(<OrganizationHome />);
    const list = screen.getByRole("list", { name: "Organizações disponíveis" });
    expect(Array.from(list.querySelectorAll("a"), (a) => a.getAttribute("href"))).toEqual([
      "/app/equipe/usage",
      "/app/filial/usage",
      "/app/cliente?tarefa=importar",
      "/app/operacao?tarefa=importar",
      "/app/integracao?tarefa=importar",
    ]);
  });
});

describe("convites", () => {
  it("pede confirmação antes de revogar um convite", async () => {
    state.params = { organizationSlug: "equipe", section: "members" };
    state.queries["organizations:context"] = org("owner");
    const revoke = vi.fn().mockResolvedValue(null);
    state.mutations["invitations:revoke"] = revoke;
    state.paginated["invitations:list"] = [
      {
        id: "inv1",
        email: "convidada@development.invalid",
        role: "viewer",
        status: "pending",
        expiresAt: Date.UTC(2099, 9, 12),
        companyAccess: "granted",
        companies: [],
      },
    ];
    render(
      <OpenedEntry>
        <OrganizationFrame view="settings">
          <OrganizationSettingsRoute />
        </OrganizationFrame>
      </OpenedEntry>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Membros" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Revogar convite de convidada@development.invalid" }),
    );
    expect(revoke).not.toHaveBeenCalled();
    expect(screen.getByText(/Revogar o convite de convidada@development.invalid\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Revogar convite de convidada@development.invalid" }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
    });
    expect(revoke).toHaveBeenCalledWith({ organizationId: "org", invitationId: "inv1" });
  });
});
