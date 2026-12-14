// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { organizationSlugPattern, suggestSlug } from "./organizations";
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
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    ({
      "organizations:context": state.context,
      "account:capabilities": state.capabilities,
      "termsOfUse:current": state.terms,
    })[getFunctionName(fn)],
}));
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

describe("endereço da organização", () => {
  // Same rule as organizations.create on the server.
  const server = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;
  it("usa um pattern que o navegador compila com a flag v", () => {
    const browser = new RegExp(`^(?:${organizationSlugPattern})$`, "v");
    for (const value of ["abc", "minha-equipe", "a1-b2", "x".repeat(48)])
      expect([value, browser.test(value)]).toEqual([value, true]);
    for (const value of ["ab", "-abc", "abc-", "Abc", "a b c", "ação", "x".repeat(49)])
      expect([value, browser.test(value)]).toEqual([value, server.test(value)]);
  });

  it("sugere o endereço sem acento, em minúsculas e com hífens", () => {
    expect(suggestSlug("Faturamento Jatobá")).toBe("faturamento-jatoba");
    expect(suggestSlug("  Ação & Cia. Ltda.  ")).toBe("acao-cia-ltda");
    expect(suggestSlug("Équipe São João")).toBe("equipe-sao-joao");
    expect(suggestSlug(`${"a".repeat(47)} b`)).toBe("a".repeat(47));
  });

  it("acompanha o nome até a pessoa editar o endereço à mão", () => {
    render(<OrganizationHome />);
    const name = screen.getByLabelText("Nome da organização");
    const slug = screen.getByLabelText("Endereço da organização") as HTMLInputElement;
    expect(slug.getAttribute("pattern")).toBe(organizationSlugPattern);
    fireEvent.change(name, { target: { value: "Padaria Pão Quente" } });
    expect(slug.value).toBe("padaria-pao-quente");
    fireEvent.change(slug, { target: { value: "padaria" } });
    fireEvent.change(name, { target: { value: "Padaria Pão Quente Ltda" } });
    expect(slug.value).toBe("padaria");
  });
});

describe("seções de configurações", () => {
  const context = (manage: boolean) => ({
    id: "org",
    slug: "equipe",
    name: "Equipe",
    role: manage ? "owner" : "viewer",
    membershipVersion: 1,
    closure: null,
    termsOfUse: null,
    custody: null,
    idleClosure: null,
    capabilities: {
      manageMembers: manage,
      manageOrganization: manage,
      manageIntegrations: manage,
      importDocuments: manage,
    },
  });

  it("responde página não encontrada para uma seção inexistente", () => {
    state.params = { organizationSlug: "equipe", section: "inexistente" };
    state.context = context(true);
    render(
      <OpenedEntry>
        <OrganizationFrame view="settings">
          <OrganizationSettingsRoute />
        </OrganizationFrame>
      </OpenedEntry>,
    );
    expect(screen.getByRole("heading", { name: "Página não encontrada" })).toBeTruthy();
    expect(screen.queryByText(/indisponível para seu papel/)).toBeNull();
  });

  it("mantém a falta de permissão distinta para uma seção existente", () => {
    state.params = { organizationSlug: "equipe", section: "members" };
    state.context = context(false);
    render(
      <OpenedEntry>
        <OrganizationFrame view="settings">
          <OrganizationSettingsRoute />
        </OrganizationFrame>
      </OpenedEntry>,
    );
    expect(
      screen.getByRole("heading", { name: "Página indisponível para seu papel" }),
    ).toBeTruthy();
    expect(screen.queryByText("Página não encontrada")).toBeNull();
  });
});

describe("convidar uma pessoa segue o e-mail de convites (#538)", () => {
  const promise = /O e-mail só será enviado quando você confirmar abaixo/;
  const explanation = "Este painel não envia convites";
  function revocationText() {
    fireEvent.click(screen.getByRole("button", { name: "Revogar convite" }));
    const dialog = screen.getByRole("alertdialog");
    return within(dialog).getByText(/O link e o código deixam de valer na hora\./).textContent;
  }
  function renderMembers(invitationEmail: boolean | undefined, withInvitation = true) {
    state.params = { organizationSlug: "equipe", section: "members" };
    state.context = {
      id: "org",
      slug: "equipe",
      name: "Equipe",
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
        manageMembers: true,
        manageOrganization: true,
        manageIntegrations: true,
        operateDocuments: true,
        readDocuments: true,
      },
    };
    state.invitations = withInvitation
      ? [
          {
            id: "inv",
            email: "convidada@exemplo.invalid",
            role: "viewer",
            status: "pending",
            expiresAt: Date.UTC(2026, 10, 1),
            companyAccess: "granted",
            companies: [],
          },
        ]
      : [];
    state.capabilities =
      invitationEmail === undefined
        ? undefined
        : {
            registration: invitationEmail,
            emailRecovery: invitationEmail,
            invitationEmail,
            emailChange: invitationEmail,
          };
    render(
      <OpenedEntry>
        <OrganizationFrame view="settings">
          <OrganizationSettingsRoute />
        </OrganizationFrame>
      </OpenedEntry>,
    );
  }

  it("com e-mail (Cloudflare ou perfil local), promete o envio e oferece o formulário", () => {
    renderMembers(true);
    expect(screen.getByRole("heading", { name: "Convidar uma pessoa" })).toBeTruthy();
    expect(screen.getByText(promise)).toBeTruthy();
    expect(screen.getByLabelText("E-mail da pessoa")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enviar convite" })).toBeTruthy();
    expect(screen.queryByText(explanation)).toBeNull();
    expect(revocationText()).toBe(
      "O link e o código deixam de valer na hora. Para convidar de novo, envie outro convite.",
    );
  });

  it("sem e-mail, explica que o painel não envia convites e não oferece o envio", () => {
    renderMembers(false);
    expect(screen.getByRole("heading", { name: "Convidar uma pessoa" })).toBeTruthy();
    expect(screen.getByText(explanation)).toBeTruthy();
    expect(
      screen.getByText(
        "O código do convite só chega à pessoa por e-mail, e este painel não envia e-mails de conta. Para convidar alguém, peça a quem administra o painel que ative o envio de e-mails de conta.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(promise)).toBeNull();
    expect(screen.queryByLabelText("E-mail da pessoa")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enviar convite" })).toBeNull();
    // The list of invitations already created stays.
    expect(screen.getByRole("heading", { name: "Convites" })).toBeTruthy();
    expect(revocationText()).toBe("O link e o código deixam de valer na hora.");
  });

  it("a lista vazia só fala de convites enviados quando o painel envia", () => {
    renderMembers(true, false);
    expect(
      screen.getByRole("heading", { name: "Nenhum convite enviado nesta organização" }),
    ).toBeTruthy();
    expect(screen.getByText(/Os convites enviados aparecem aqui/)).toBeTruthy();
    cleanup();
    renderMembers(false, false);
    expect(screen.getByRole("heading", { name: "Nenhum convite nesta organização" })).toBeTruthy();
    expect(screen.queryByText(/enviado/)).toBeNull();
  });

  it("enquanto o servidor não respondeu, não afirma nem o envio nem a falta dele", () => {
    renderMembers(undefined);
    expect(screen.getByRole("heading", { name: "Convidar uma pessoa" })).toBeTruthy();
    // The form is drawn in its final size (#645): the promise keeps its place hidden from
    // everyone, and the submit waits for the answer.
    expect(screen.getByText(promise).closest('[aria-hidden="true"]')?.className).toBe("ui-reserve");
    expect(screen.queryByText(explanation)).toBeNull();
    expect(screen.getByLabelText("E-mail da pessoa")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Enviar convite" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText("Carregando as opções de convite…")).toBeTruthy();
    state.send.mockClear();
    fireEvent.change(screen.getByLabelText("E-mail da pessoa"), {
      target: { value: "convidada@exemplo.invalid" },
    });
    fireEvent.submit(screen.getByLabelText("E-mail da pessoa").closest("form")!);
    expect(state.send).not.toHaveBeenCalled();
    // Only an explicit `false` drops the hint to send another invitation.
    expect(revocationText()).toBe(
      "O link e o código deixam de valer na hora. Para convidar de novo, envie outro convite.",
    );
  });
});

describe("lista de organizações segue o e-mail de convites (#538)", () => {
  it("com e-mail, oferece aceitar um convite", () => {
    state.capabilities = {
      registration: true,
      emailRecovery: true,
      invitationEmail: true,
      emailChange: true,
    };
    render(<OrganizationHome />);
    expect(screen.getByText("Aceitar um convite").getAttribute("href")).toBe("/accept-invitation");
    expect(
      screen.getByText(
        "Use o formulário para criar uma organização ou aceite o convite da sua equipe.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Você será o primeiro proprietário e poderá convidar outras pessoas."),
    ).toBeTruthy();
  });

  it("sem e-mail, não oferece convite nem o promete", () => {
    state.capabilities = {
      registration: false,
      emailRecovery: false,
      invitationEmail: false,
      emailChange: false,
    };
    render(<OrganizationHome />);
    expect(screen.queryByText("Aceitar um convite")).toBeNull();
    expect(screen.getByText("Use o formulário para criar uma organização.")).toBeTruthy();
    expect(screen.getByText("Você será o primeiro proprietário.")).toBeTruthy();
    expect(screen.queryByText(/convite/)).toBeNull();
  });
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

  it("diz o que sai depois do prazo: documentos fiscais guardados no D01 ou apagados sem guarda (#499)", () => {
    const now = Date.UTC(2027, 0, 20, 12);
    const owner = (withoutGuard: boolean) => ({
      id: "org",
      slug: "equipe",
      name: "Equipe",
      role: "owner",
      membershipVersion: 1,
      closure: {
        state: "closing",
        requestedAt: now - 86_400_000,
        exportUntil: now + 86_400_000,
        withoutGuard,
      },
      termsOfUse: null,
      custody: null,
      idleClosure: null,
      capabilities: { manageMembers: true, manageOrganization: true, readDocuments: true },
    });
    const notice = (withoutGuard: boolean) => {
      vi.useFakeTimers();
      vi.setSystemTime(now);
      state.params = { organizationSlug: "equipe" };
      state.context = owner(withoutGuard);
      render(
        <OpenedEntry>
          <OrganizationFrame view="overview">
            <p>Início</p>
          </OrganizationFrame>
        </OpenedEntry>,
      );
    };
    notice(false);
    expect(screen.getByText(/continuam guardados pelos prazos legais/)).toBeTruthy();
    expect(screen.queryByText(/inclusive os documentos fiscais/)).toBeNull();
    cleanup();
    notice(true);
    expect(screen.getByText(/inclusive os documentos fiscais, são excluídos/)).toBeTruthy();
    expect(screen.getByText(/obrigação do emitente e do destinatário/)).toBeTruthy();
    expect(screen.queryByText(/continuam guardados/)).toBeNull();
  });
});

describe("encerrar organização (#499)", () => {
  it("a partir de 08/01/2027 avisa que os documentos fiscais saem com a organização, com a página aberta", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2027-01-08T00:00:00-03:00") - 1_000);
    state.params = { organizationSlug: "equipe", section: "organization" };
    state.context = {
      id: "org",
      slug: "equipe",
      name: "Equipe",
      role: "owner",
      membershipVersion: 1,
      closure: null,
      termsOfUse: null,
      custody: null,
      idleClosure: null,
      capabilities: { manageMembers: true, manageOrganization: true, manageIntegrations: true },
    };
    render(
      <OpenedEntry>
        <OrganizationFrame view="settings">
          <OrganizationSettingsRoute />
        </OrganizationFrame>
      </OpenedEntry>,
    );
    expect(screen.getByText(/continuam guardados pelos prazos legais/)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(
      screen.getByText(/inclusive os documentos fiscais, são excluídos em até 7 dias/),
    ).toBeTruthy();
    expect(screen.getByText(/Durante 30 dias, proprietários e administradores/)).toBeTruthy();
    expect(screen.queryByText(/continuam guardados/)).toBeNull();
  });
});

describe("termos de uso baixados sob demanda (#566)", () => {
  // The chunk is the module itself here: imported once, before the clock of `findBy` starts.
  beforeAll(() => import("../terms/terms-of-use"));
  const pending = { version: "termos-de-uso-2026-12-10", effectiveAt: Date.UTC(2027, 0, 9, 3) };
  // A version whose text this page has: without it the box stays disabled (see `TermsOfUseText`).
  const archived = { version: "termos-de-uso-2026-12-12" };

  it("o layout mostra o aviso de versão pendente quando o servidor o aponta", async () => {
    // Before the version takes effect, fixed: only the date is faked, so `findBy` keeps its timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(pending.effectiveAt - 86_400_000);
    state.params = { organizationSlug: "equipe" };
    state.context = {
      id: "org",
      slug: "equipe",
      name: "Equipe",
      role: "viewer",
      membershipVersion: 1,
      closure: null,
      termsOfUse: pending,
      capabilities: { manageMembers: false, manageOrganization: false },
    };
    render(
      <OpenedEntry>
        <OrganizationFrame view="overview">
          <h1>Início</h1>
        </OrganizationFrame>
      </OpenedEntry>,
    );
    // The page does not wait for the notice's chunk.
    expect(screen.getByRole("heading", { name: "Início" })).toBeTruthy();
    expect(await screen.findByText(/passam a valer em 09\/01\/2027/)).toBeTruthy();
  });

  it("a criação de organização mostra o aceite da versão vigente", async () => {
    state.terms = archived;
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
    expect(screen.getByText("Termos de uso de 12/12/2026")).toBeTruthy();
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

  it("os termos completos abrem num diálogo de leitura; aceitar ali marca a caixa (#762)", async () => {
    state.terms = archived;
    render(<OrganizationHome />);
    const box = (await screen.findByRole("checkbox", {
      name: /Li e aceito os termos de uso/,
    })) as HTMLInputElement;
    const open = () =>
      fireEvent.click(screen.getByRole("button", { name: "Ler os termos de uso" }));
    open();
    let dialog = screen.getByRole("alertdialog", { name: "Termos de uso" });
    // The whole archived text, its headings one level below the dialog's title.
    const text = within(dialog).getByRole("region", { name: /Texto dos termos de uso/ });
    expect(text.getAttribute("tabindex")).toBe("0");
    expect(within(text).getAllByRole("heading", { level: 3 }).length).toBeGreaterThan(5);
    expect(text.textContent).toContain("Cláusula de operadora");
    // Closing leaves the box as it was.
    fireEvent.click(within(dialog).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(box.checked).toBe(false);
    open();
    dialog = screen.getByRole("alertdialog", { name: "Termos de uso" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Aceitar os termos" }));
    expect(await screen.findByRole("checkbox", { checked: true })).toBe(box);
    // Accepting only checks the box: the organization is created when the form is sent.
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("sem o texto da versão, pede para recarregar em vez de marcar a caixa (#658)", async () => {
    state.terms = pending;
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

  it("aponta o primeiro campo que falta, na ordem do formulário (#658)", async () => {
    state.terms = archived;
    render(<OrganizationHome />);
    await screen.findByRole("checkbox", { name: /Li e aceito os termos de uso/ });
    fireEvent.click(screen.getByRole("button", { name: "Criar organização" }));
    const name = screen.getByRole("textbox", { name: "Nome da organização" });
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByRole("textbox", { name: "Endereço da organização" }).getAttribute("aria-invalid"),
    ).toBe("true");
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
  fireEvent.click(screen.getByRole("button", { name: "Remover membro" }));
  const dialog = screen.getByRole("alertdialog");
  expect(within(dialog).getByText("Remover Bia Operadora?")).toBeTruthy();
  expect(
    within(dialog).getByText(
      "A pessoa perde o acesso a esta organização na hora, também nas telas que já tem abertas. Os convites pendentes para o e-mail dela são revogados; para voltar, ela precisa de um novo convite.",
    ),
  ).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Confirmar remoção" })).toBeTruthy();
});
