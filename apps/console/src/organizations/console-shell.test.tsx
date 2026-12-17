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
vi.mock("convex/react", () => ({
  useConvexAuth: () => state.convexAuth,
  useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip" ? undefined : state.queries[getFunctionName(fn)],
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
  afterLoginHref,
  captureInvitationLink,
  forgetOrganization,
  hasPendingInvitation,
  homeHref,
  rememberEmail,
  rememberOrganization,
  safeRedirect,
  takePendingInvitation,
} from "../session/session-handoff";
import { OrganizationStart } from "./organization-home";
import { AccountForm } from "../session/account-forms";
import { taskEntryHref, taskOnTheWay, taskSearch } from "../console-task";
import type { Organization } from "./organizations";
import { AcceptInvitation } from "./accept-invitation";
import { OrganizationFrame } from "./organization-layout";
import { OrganizationHome } from "./organization-list";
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
afterEach(() => cleanup());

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

  it("aceita o código antigo na query, também removido, e ignora outras páginas", () => {
    window.history.replaceState(null, "", `/accept-invitation?code=${code}`);
    captureInvitationLink(window.location, window.history);
    expect(window.location.search).toBe("");
    expect(takePendingInvitation()).toBe(code);
    window.history.replaceState(null, "", `/login#code=${code}`);
    captureInvitationLink(window.location, window.history);
    expect(hasPendingInvitation()).toBe(false);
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

  it("abre a última organização deste navegador, só por um endereço válido", () => {
    localStorage.clear();
    expect(homeHref()).toBe("/console");
    expect(afterLoginHref(undefined)).toBe("/console");
    rememberOrganization("equipe-ipe");
    expect(homeHref()).toBe("/app/equipe-ipe");
    expect(afterLoginHref(undefined)).toBe("/app/equipe-ipe");
    expect(afterLoginHref("/app/outra/documents?company=c1")).toBe(
      "/app/outra/documents?company=c1",
    );
    // Storage is not trusted: anything other than an organization address opens the home.
    for (const forged of ["//evil.example", "../login", "EQUIPE", "a", "equipe/../x"]) {
      localStorage.setItem("fnfe:console-organization", forged);
      expect([forged, homeHref()]).toEqual([forged, "/console"]);
    }
    forgetOrganization();
    expect(homeHref()).toBe("/console");
  });
});

describe("Início", () => {
  const summary = {
    environment: "sandbox",
    companies: { count: 1, truncated: false },
    month: {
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
  it("não mostra as importações recentes a quem não importa", () => {
    localStorage.setItem("fnfe:console-company:org", "c1");
    setHome({ ...summary, pending: [] });
    state.queries["consoleCompany:context"] = {
      id: "c1",
      name: "Ipê Serviços",
      cnpj: "12345678000195",
      kind: "declared",
      canRead: true,
      canWrite: false,
      canManage: false,
    };
    state.queries["documents:list"] = { page: [], nextCursor: null, indexing: false };
    render(<OrganizationStart org={org("viewer")} contextKey="k" />);
    const recent = screen.getByRole("region", { name: "Recentes" });
    expect(within(recent).getByText("Nenhum documento recebido nesta empresa ainda.")).toBeTruthy();
    expect(within(recent).queryByRole("region", { name: "Últimas importações" })).toBeNull();
    // A subsection of "Recentes", one level below it (#658).
    expect(
      within(recent).getByRole("heading", { level: 3, name: "Últimos documentos" }),
    ).toBeTruthy();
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
describe("Início por tarefa (#510)", () => {
  const summary = {
    environment: "sandbox",
    companies: { count: 2, truncated: false },
    month: {
      issuances: { authorized: 0, processing: 0, rejected: 0, cancelled: 0 },
      received: 0,
      production: null,
      failedImports: 0,
      partial: false,
    },
    pending: [],
    tasks: homeTasks(),
  };
  const checked = () =>
    (screen.getAllByRole("radio") as HTMLInputElement[]).find((radio) => radio.checked)?.value;
  beforeEach(() => {
    localStorage.clear();
    setHome(summary);
  });

  it("funciona sem armazenamento do navegador", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      render(<OrganizationStart org={org("owner")} contextKey="k" />);
      expect(checked()).toBe("importar");
      fireEvent.click(screen.getByRole("radio", { name: /Capturar NF-e/ }));
      await waitFor(() => expect(checked()).toBe("capturar"));
      expect(set).toHaveBeenCalled();
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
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

  it("sem organização, cria a primeira e abre o Início com a tarefa", async () => {
    state.search = { tarefa: "importar" };
    const create = vi.fn().mockResolvedValue({ slug: "padaria" });
    state.mutations["organizations:create"] = create;
    // No version of the terms of use is current (#586): nothing to accept.
    state.queries["termsOfUse:current"] = null;
    render(<OrganizationHome />);
    fireEvent.change(screen.getByLabelText("Nome da organização"), {
      target: { value: "Padaria" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar organização" }));
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith({
        to: "/app/$organizationSlug",
        params: { organizationSlug: "padaria" },
        search: { tarefa: "importar" },
      }),
    );
    expect(create).toHaveBeenCalledWith({ name: "Padaria", slug: "padaria" });
  });
});

describe("plano pelo cadastro (#758)", () => {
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

  it("cria a organização e abre a contratação do plano escolhido", async () => {
    state.search = { plano: "essencial", ciclo: "anual" };
    const create = vi.fn().mockResolvedValue({ slug: "padaria" });
    state.mutations["organizations:create"] = create;
    state.queries["termsOfUse:current"] = null;
    render(<OrganizationHome />);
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
});

describe("convites", () => {
  it("abre o convite do link sem pedir o código e mostra o campo visível como alternativa", async () => {
    window.history.replaceState(null, "", `/accept-invitation#code=${code}`);
    captureInvitationLink(window.location, window.history);
    const preview = vi.fn().mockResolvedValue({
      organizationName: "Equipe Ipê",
      role: "viewer",
      expiresAt: Date.UTC(2026, 9, 12),
      companyAccess: "granted",
      companies: [],
    });
    state.actions["invitations:preview"] = preview;
    render(<AcceptInvitation />);
    expect(await screen.findByRole("heading", { name: "Equipe Ipê" })).toBeTruthy();
    expect(preview).toHaveBeenCalledWith({ token: code });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    const field = screen.getByLabelText("Código do convite") as HTMLInputElement;
    expect(field.type).toBe("text");
    fireEvent.change(field, { target: { value: "curto" } });
    fireEvent.click(screen.getByRole("button", { name: /Conferir convite/ }));
    expect(await screen.findByText(/O código tem 64 caracteres/)).toBeTruthy();
    expect(preview).toHaveBeenCalledTimes(1);
  });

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
        expiresAt: Date.UTC(2026, 9, 12),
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
    fireEvent.click(screen.getByRole("button", { name: "Revogar convite" }));
    expect(revoke).not.toHaveBeenCalled();
    expect(screen.getByText(/Revogar o convite de convidada@development.invalid\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.click(screen.getByRole("button", { name: "Revogar convite" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
    });
    expect(revoke).toHaveBeenCalledWith({ organizationId: "org", invitationId: "inv1" });
  });
});
