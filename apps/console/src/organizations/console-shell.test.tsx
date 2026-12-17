// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  captureInvitationLink,
  hasPendingInvitation,
  rememberEmail,
  safeRedirect,
  takePendingInvitation,
} from "../session/session-handoff";
import { OrganizationStart } from "./organization-home";
import { AccountForm } from "../session/account-forms";
import { taskEntryHref, taskOnTheWay, taskSearch } from "../console-task";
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
  it("um redirecionamento para fora do painel cai na casa", () => {
    state.convexAuth = { isAuthenticated: true, isLoading: false };
    state.search = { redirect: "https://evil.example/console?destino=plano" };
    render(<AccountForm mode="signup" />);
    expect(state.navigate).toHaveBeenCalledWith({ href: "/console", replace: true });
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
