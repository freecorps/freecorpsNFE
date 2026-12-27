// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import {
  TERMS_OF_USE_ARCHIVE,
  TERMS_OF_USE_VERSION,
} from "../../../../platform/convex/lib/termsOfUseArchive";
import { formatIsoDate } from "../lib/format";
import { ErrorBoundary } from "../lib/route-errors";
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

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  context: undefined as unknown,
  capabilities: undefined as unknown,
  send: vi.fn(),
  mutate: vi.fn(),
  invitations: [] as unknown[],
  members: [] as unknown[],
  terms: null as unknown,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => state.params,
  useSearch: () => ({}),
  useLocation: () => "/app/equipe",
  Link: ({ children, to }: { children: React.ReactNode; to?: string }) => (
    <a href={to}>{children}</a>
  ),
}));
// The organization's pages read their lists through the query cache, without a Convex client
// here; one invitation for the revocation dialog, nothing else.
vi.mock("../lib/convex-query", async (original) => ({
  ...(await original<typeof import("../lib/convex-query")>()),
  OrganizationQueryCache: ({ children }: { children: React.ReactNode }) => children,
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0]) => ({
    results:
      getFunctionName(fn) === "invitations:list"
        ? state.invitations
        : getFunctionName(fn) === "organizations:members"
          ? state.members
          : [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useQuery: () => undefined,
}));
vi.mock("convex/react", () => ({
  useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: () => state.mutate,
  useAction: () => state.send,
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) => {
    const value = answer(fn);
    if (value instanceof Error) throw value;
    return value;
  },
  // `useQueries` hands a failure back instead of throwing it.
  useQueries: (queries: Record<string, { query: Parameters<typeof getFunctionName>[0] }>) =>
    Object.fromEntries(Object.entries(queries).map(([key, { query }]) => [key, answer(query)])),
}));
const answer = (fn: Parameters<typeof getFunctionName>[0]) =>
  ({
    "organizations:context": state.context,
    "account:capabilities": state.capabilities,
    "termsOfUse:current": state.terms,
  })[getFunctionName(fn)];
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.params = {};
  state.context = undefined;
  state.capabilities = undefined;
  state.invitations = [];
  state.mutate.mockReset();
  state.members = [];
  state.terms = null;
});

describe("organização encerrada", () => {
  it("a exportação sai da tela quando o prazo passa, com a página aberta", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 7, 12);
    vi.setSystemTime(now);
    state.params = { organizationSlug: "equipe" };
    state.context = {
      id: "org",
      slug: "equipe",
      name: "Equipe",
      role: "owner",
      membershipVersion: 1,
      closure: {
        state: "closing",
        requestedAt: now - 86_400_000,
        exportUntil: now + 1_000,
        withoutGuard: false,
      },
      termsOfUse: null,
      custody: null,
      idleClosure: null,
      delinquency: null,
      capabilities: {
        manageMembers: true,
        manageOrganization: true,
        manageIntegrations: true,
        operateDocuments: true,
        readDocuments: true,
      },
    };
    render(
      <OpenedEntry>
        <OrganizationFrame view="overview">
          <p>Início</p>
        </OrganizationFrame>
      </OpenedEntry>,
    );
    expect(screen.getByRole("link", { name: "Exportar dados" })).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.queryByRole("link", { name: "Exportar dados" })).toBeNull();
    expect(screen.getByText(/O prazo de exportação terminou\./)).toBeTruthy();
  });
});

describe("termos de uso baixados sob demanda (#566)", () => {
  // The chunk is the module itself here: imported once, before the clock of `findBy` starts.
  beforeAll(() => import("../terms/terms-of-use"));
  const pending = { version: "termos-de-uso-2026-12-10", effectiveAt: Date.UTC(2027, 0, 9, 3) };
  // The version whose text this page has: without it the box stays disabled (see `TermsOfUseText`).
  const current = { version: TERMS_OF_USE_VERSION! };

  it("a criação de organização mostra o aceite da versão vigente", async () => {
    state.terms = current;
    render(<OrganizationHome />);
    expect(
      await screen.findByRole("checkbox", { name: /Li e aceito os termos de uso/ }),
    ).toBeTruthy();
    // The form names the version and keeps the long text out of it (#762).
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Suas organizações",
      "Criar organização",
    ]);
    expect(screen.queryByRole("heading", { name: "Cláusula de operadora" })).toBeNull();
    const { since } = TERMS_OF_USE_ARCHIVE[current.version]!;
    expect(screen.getByText(`Termos de uso de ${formatIsoDate(since)}`)).toBeTruthy();
    const send = screen.getByRole("button", { name: "Criar organização" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "Nome da organização" }), {
      target: { value: "Equipe Ipê" },
    });
    fireEvent.click(send);
    const box = screen.getByRole("checkbox", { name: /Li e aceito os termos de uso/ });
    expect(document.activeElement).toBe(box);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Marque o aceite dos termos de uso para criar a organização.",
    );
    expect(state.mutate).not.toHaveBeenCalled();
    // Checking the box takes the message away.
    fireEvent.click(box);
    expect(box.getAttribute("aria-invalid")).toBeNull();
  });

  it.each([
    ["ainda carregando", undefined, "Os termos de uso ainda estão carregando."],
    [
      "que não carregaram",
      new Error("Server Error"),
      "Sem os termos de uso, não é possível criar a organização.",
    ],
  ])("com os termos %s, o botão desabilitado diz o motivo (#1141)", async (_, terms, reason) => {
    state.terms = terms;
    const view = render(<OrganizationHome />);
    fireEvent.change(screen.getByRole("textbox", { name: "Nome da organização" }), {
      target: { value: "Equipe Ipê" },
    });
    const send = screen.getByRole("button", { name: "Criar organização" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(document.getElementById(send.getAttribute("aria-describedby")!)?.textContent).toBe(
      reason,
    );
    if (terms) {
      expect(screen.getByRole("alert").textContent).toContain(
        "Não foi possível carregar os termos",
      );
      expect(screen.getByRole("button", { name: "Recarregar a página" })).toBeTruthy();
    } else {
      expect(screen.getByText("Carregando os termos de uso…")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    }
    // The answer releases the button, asks for the acceptance and keeps what was typed.
    state.terms = current;
    view.rerender(<OrganizationHome />);
    await screen.findByRole("checkbox", { name: /Li e aceito os termos de uso/ });
    expect(send.disabled).toBe(false);
    expect(send.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(send);
    expect(
      screen.getByText("Marque o aceite dos termos de uso para criar a organização."),
    ).toBeTruthy();
    expect(screen.getByDisplayValue("Equipe Ipê")).toBeTruthy();
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("sessão perdida na consulta dos termos leva ao aviso de acesso, não ao formulário", () => {
    state.terms = new ConvexError({ code: "UNAUTHENTICATED" });
    render(
      <ErrorBoundary>
        <OrganizationHome />
      </ErrorBoundary>,
    );
    expect(
      screen.getByRole("heading", { name: "Não foi possível confirmar o acesso" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Criar organização" })).toBeNull();
  });

  it.each([
    ["que a página não conhece", pending.version],
    ["substituída, que só abre na página dela", "termos-de-uso-2026-12-12"],
  ])("sem o texto da versão %s, pede para recarregar (#658)", async (_, version) => {
    state.terms = { version };
    render(<OrganizationHome />);
    const box = await screen.findByRole("checkbox", { name: /Li e aceito os termos de uso/ });
    expect((box as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Nome da organização" }), {
      target: { value: "Equipe Ipê" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar organização" }));
    expect(screen.getByRole("alert").textContent).toContain("Recarregue a página");
    expect(box.getAttribute("aria-invalid")).toBeNull();
    expect(state.mutate).not.toHaveBeenCalled();
  });
});

it("remover membro pede confirmação e diz que o acesso acaba na hora (#732)", () => {
  state.params = { organizationSlug: "equipe", section: "members" };
  state.context = {
    id: "org",
    slug: "equipe",
    name: "Equipe",
    role: "owner",
    membershipId: "m",
    membershipVersion: 1,
    memberCount: 2,
    ownerCount: 1,
    closure: null,
    termsOfUse: null,
    custody: null,
    idleClosure: null,
    delinquency: null,
    capabilities: {
      manageMembers: true,
      manageOrganization: true,
      manageIntegrations: true,
      operateDocuments: true,
      readDocuments: true,
    },
  };
  state.members = [
    { id: "m2", name: "Bia Operadora", email: "bia@exemplo.invalid", role: "operator", version: 1 },
  ];
  render(
    <OpenedEntry>
      <OrganizationFrame view="settings">
        <OrganizationSettingsRoute />
      </OrganizationFrame>
    </OpenedEntry>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Remover membro Bia Operadora, bia@exemplo.invalid" }),
  );
  const dialog = screen.getByRole("alertdialog");
  expect(within(dialog).getByText("Remover Bia Operadora?")).toBeTruthy();
  expect(
    within(dialog).getByText(
      "A pessoa perde o acesso a esta organização na hora, também nas telas que já tem abertas. Os convites pendentes para o e-mail dela são revogados; para voltar, ela precisa de um novo convite.",
    ),
  ).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Confirmar remoção" })).toBeTruthy();
});

describe("convite vencido (#1362)", () => {
  const now = Date.UTC(2026, 11, 7, 12);
  const row = (id: string, email: string, expiresAt: number, status = "pending") => ({
    id,
    email,
    role: "operator",
    status,
    expiresAt,
    companyAccess: "granted",
    companies: [
      { companyId: "c1", name: "Padaria Ipê" },
      { companyId: "c2", name: null },
    ],
  });
  function open(role: "owner" | "admin" = "owner") {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    state.params = { organizationSlug: "equipe", section: "members" };
    state.context = {
      id: "org",
      slug: "equipe",
      name: "Equipe",
      role,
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
        manageMembers: true,
        manageOrganization: true,
        manageIntegrations: true,
        operateDocuments: true,
        readDocuments: true,
      },
    };
    return render(
      <OpenedEntry>
        <OrganizationFrame view="settings">
          <OrganizationSettingsRoute />
        </OrganizationFrame>
      </OpenedEntry>,
    );
  }
  const line = (email: string) =>
    within(screen.getByText(email, { selector: "[data-primary] *" }).closest("tr")!);

  it("vira Expirado quando o prazo passa com a tela aberta, sem Revogar", () => {
    state.capabilities = { invitationEmail: true };
    state.invitations = [
      row("i1", "logo@exemplo.invalid", now + 1_000),
      row("i2", "depois@exemplo.invalid", now + 60_000),
      row("i3", "preso@exemplo.invalid", now - 1, "sending"),
      row("i4", "aceito@exemplo.invalid", now - 1, "accepted"),
    ];
    open();
    expect(line("logo@exemplo.invalid").getByText("Pendente")).toBeTruthy();
    expect(line("preso@exemplo.invalid").getByText("Expirado")).toBeTruthy();
    expect(line("aceito@exemplo.invalid").getByText("Aceito")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1_100));
    const expired = line("logo@exemplo.invalid");
    expect(expired.getByText("Expirado")).toBeTruthy();
    expect(expired.queryByRole("button", { name: /Revogar/ })).toBeNull();
    expect(expired.getByRole("button", { name: /Convidar de novo/ })).toBeTruthy();
    expect(line("depois@exemplo.invalid").getByText("Pendente")).toBeTruthy();
    expect(line("depois@exemplo.invalid").getByRole("button", { name: /Revogar/ })).toBeTruthy();
  });

  it("convidar de novo preenche o formulário, e só a pessoa envia, com as empresas que ainda existem", async () => {
    state.capabilities = { invitationEmail: true };
    state.invitations = [row("i1", "bia@exemplo.invalid", now - 1)];
    state.send.mockResolvedValue({ invitationId: "i9", delivered: true });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Convidar de novo bia@exemplo.invalid" }));
    const email = screen.getByLabelText<HTMLInputElement>("E-mail da pessoa");
    expect(document.activeElement).toBe(email);
    expect(email.value).toBe("bia@exemplo.invalid");
    expect(screen.getByLabelText<HTMLSelectElement>("Papel no convite").value).toBe("operator");
    expect(screen.getByLabelText<HTMLInputElement>("Padaria Ipê").checked).toBe(true);
    expect(state.send).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Enviar convite" }));
    });
    expect(state.send).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org",
      email: "bia@exemplo.invalid",
      role: "operator",
      companyIds: ["c1"],
    });
    expect(screen.getByLabelText<HTMLInputElement>("E-mail da pessoa").value).toBe("");
  });

  it("com o relógio adiantado, a recusa do servidor traz Revogar de volta", async () => {
    state.capabilities = { invitationEmail: true };
    state.invitations = [
      row("i1", "bia@exemplo.invalid", now - 1),
      row("i2", "caio@exemplo.invalid", now - 1),
    ];
    let refuse!: (error: unknown) => void;
    state.send.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    open();
    const again = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /Convidar de novo bia/ });
    fireEvent.click(again());
    // Desmarcada, a empresa que a lista não traz continua ali para ser marcada de novo.
    fireEvent.click(screen.getByLabelText("Padaria Ipê"));
    expect(screen.getByLabelText<HTMLInputElement>("Padaria Ipê").checked).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Enviar convite" }));
    });
    expect(again().disabled).toBe(true);
    await act(async () => refuse(new ConvexError({ code: "INVITATION_PENDING" })));
    expect(line("bia@exemplo.invalid").getByText("Pendente")).toBeTruthy();
    expect(line("bia@exemplo.invalid").getByRole("button", { name: /Revogar/ })).toBeTruthy();
    // A recusa fala de um convite só: os outros vencidos continuam como estão.
    expect(line("caio@exemplo.invalid").getByText("Expirado")).toBeTruthy();
  });

  it("sem e-mail de contas, o convite vencido não oferece um envio que não existe", () => {
    state.capabilities = { invitationEmail: false };
    state.invitations = [row("i1", "bia@exemplo.invalid", now - 1)];
    open();
    const expired = line("bia@exemplo.invalid");
    expect(expired.getByText("Expirado")).toBeTruthy();
    expect(expired.queryByRole("button")).toBeNull();
  });
});
