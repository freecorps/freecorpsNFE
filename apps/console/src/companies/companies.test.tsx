// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Companies } from "./companies";
import { discardDrafts } from "../lib/form-drafts";
import { rememberedCompany } from "../lib/page-queries";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: {} as Record<string, unknown>,
  company: null as Record<string, unknown> | null,
  members: [] as Array<Record<string, unknown>>,
  list: [] as Array<Record<string, unknown>>,
  /** `companies.list` with `archived: true`. */
  archivedList: [] as Array<Record<string, unknown>>,
  listStatus: "Exhausted",
  loadMore: vi.fn(),
  /** Empty pages before each list ends, and how many each one asked for after its first. */
  emptyPages: { active: 0, archived: 0 },
  loaded: { active: 0, archived: 0 },
  onboarding: null as Record<string, unknown> | null,
  release: undefined as Record<string, unknown> | undefined,
  /** `companyArchive.effects`; undefined while the server has not answered. */
  effects: undefined as Record<string, unknown> | undefined,
  deletable: undefined as boolean | undefined,
  asked: [] as string[],
  mutate: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  lazyRouteComponent: (await importOriginal<typeof import("@tanstack/react-router")>())
    .lazyRouteComponent,
  useNavigate: () => state.navigate,
  useSearch: () => state.search,
  Link: ({
    children,
    search,
    hash,
    className,
    "aria-current": current,
  }: {
    children: React.ReactNode;
    search?: Record<string, string>;
    hash?: string;
    className?: string;
    "aria-current"?: "page";
  }) => (
    <a
      className={className}
      aria-current={current}
      data-ver={search?.ver ?? ""}
      href={`#${hash ?? ""}${search?.aba ? `?aba=${search.aba}` : ""}`}
      data-aba={search?.aba ?? ""}
      data-company={search?.company ?? ""}
      data-env={search?.env ?? ""}
    >
      {children}
    </a>
  ),
}));
vi.mock("convex/react", async () => {
  const { useCallback, useState } = await import("react");
  /** `companies.list` answering `emptyPages` empty pages, one subscription each, as Convex does. */
  function useEmptyPages(list: "active" | "archived") {
    const [pages, setPages] = useState(1);
    // Convex hands a new `loadMore` with each page.
    const loadMore = useCallback(() => {
      state.loaded[list]++;
      setPages(pages + 1);
    }, [list, pages]);
    const status = pages < state.emptyPages[list] ? "CanLoadMore" : "Exhausted";
    return state.emptyPages[list] ? { results: [], status, loadMore } : null;
  }
  return {
    useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(fn);
      state.asked.push(name);
      if (name === "deployment:current") return { environment: "sandbox" };
      if (name === "issuanceFiscal:status") return state.release;
      if (name === "companies:get") return state.company;
      if (name === "companyArchive:effects") return state.effects;
      if (name === "companies:deletion")
        return state.deletable === undefined ? undefined : { allowed: state.deletable };
      if (name === "onboarding:get") return state.onboarding;
      if (name === "nfseProfiles:get") return null;
      return undefined;
    },
    usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0], args: { archived?: boolean }) =>
      useEmptyPages(args.archived ? "archived" : "active") ?? {
        results:
          getFunctionName(fn) === "companies:members"
            ? state.members
            : getFunctionName(fn) === "companies:list"
              ? args.archived
                ? state.archivedList
                : state.list
              : [],
        status: getFunctionName(fn) === "companies:list" ? state.listStatus : "Exhausted",
        loadMore: state.loadMore,
      },
    useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
      state.mutate(getFunctionName(fn), args),
  };
});
vi.mock("./registry", () => ({
  registryLabels: { "not-consulted": "Ainda não consultada" },
  Registry: () => <section>Consulta stub</section>,
}));
vi.mock("./certificates", () => ({ Certificates: () => <section>Certificado stub</section> }));
vi.mock("../captures/captures", () => ({
  Captures: () => <section>Captura stub</section>,
  CteCaptures: () => <section>Captura CT-e stub</section>,
}));
vi.mock("../issuance/nfse-profile", () => ({ NfseProfile: () => <section>Fiscal stub</section> }));

type Org = Parameters<typeof Companies>[0]["org"];
const org = (role = "owner") =>
  ({
    id: "org",
    slug: "equipe",
    role,
    membershipId: "m1",
    membershipVersion: 1,
    capabilities: {
      manageOrganization: role === "owner" || role === "admin",
      operateDocuments: ["owner", "admin", "operator"].includes(role),
    },
  }) as unknown as Org;
const declared = (manage = true) => ({
  id: "c1",
  name: "Oficina Sintética",
  cnpj: "00000000000191",
  kind: "declared",
  version: 3,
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
  capabilities: { read: true, manage, operateDocuments: manage },
});
const flushFrames = () => act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
const renderCompany = (role = "owner") =>
  render(<Companies org={org(role)} contextKey="k" companyId="c1" />);

beforeEach(() => {
  state.search = {};
  state.company = declared();
  state.members = [];
  state.list = [];
  state.archivedList = [];
  state.listStatus = "Exhausted";
  state.emptyPages = { active: 0, archived: 0 };
  state.loaded = { active: 0, archived: 0 };
  state.release = undefined;
  state.asked = [];
});
afterEach(() => {
  cleanup();
  // Unsaved edits stay in this tab's memory across remounts; each test starts without them.
  discardDrafts();
  localStorage.clear();
  vi.resetAllMocks();
});

it("a empresa aberta é a que as telas fiscais do menu abrem depois; a arquivada não (#1158)", () => {
  localStorage.setItem("fnfe:console-company:org", "demo");
  state.company = { ...declared(), archived: true };
  renderCompany();
  expect(rememberedCompany("org")).toBe("demo");
  cleanup();
  state.company = declared();
  renderCompany();
  expect(rememberedCompany("org")).toBe("c1");
});

describe("abas da empresa", () => {
  it("a emissão real vem da liberação da empresa (ADR 0013)", () => {
    const line = () =>
      screen.getByText("Emissão real").nextElementSibling?.textContent?.replace(/\s+/g, " ");
    state.release = { available: true, state: "none" };
    const view = renderCompany();
    expect(line()).toBe("Não ativadaAtive em Emissões NFS-e, no ambiente Produção.");
    for (const [release, text] of [
      [
        { available: false, state: "none" },
        "Não ativadaEmissão e consultas usam somente o sandbox.",
      ],
      [{ available: false, state: "cut" }, "SuspensaNovos pedidos de produção são recusados."],
    ] as const) {
      state.release = release;
      view.rerender(<Companies org={org("owner")} contextKey="k" companyId="c1" />);
      expect(line()).toBe(text);
    }
  });
});

describe("selos das capturas em Produção (#433, #1133)", () => {
  const listed = (name: string, fiscalCapture: string | null, nfseCapture: string | null) => ({
    ...declared(),
    id: name,
    name,
    fiscalCapture,
    fiscalCaptureTermsDeadline: null,
    nfseCapture,
  });
  const badges = (area: HTMLElement) =>
    [...area.querySelectorAll(".ui-badge")].map((badge) => [
      badge.textContent,
      badge.classList.contains("ui-badge--warning"),
    ]);

  it("na lista, um selo por captura diz qual delas precisa de atenção", () => {
    state.list = [
      listed("Nenhuma", null, null),
      listed("Só NFS-e", null, "attention"),
      listed("As duas", "active", "attention"),
      listed("Paradas", "halted", "halted"),
    ];
    render(<Companies org={org()} contextKey="k" />);
    expect(screen.getByRole("columnheader", { name: "Capturas em Produção" })).toBeTruthy();
    const row = (name: string) => screen.getByRole("link", { name }).closest("tr")!;
    expect(row("Nenhuma").textContent).toContain("Nenhuma ativa");
    expect(badges(row("Só NFS-e"))).toEqual([["Captura de NFS-e precisa de atenção", true]]);
    expect(badges(row("As duas"))).toEqual([
      ["Captura de NF-e ativa", false],
      ["Captura de NFS-e precisa de atenção", true],
    ]);
    expect(badges(row("Paradas"))).toEqual([
      ["Captura de NF-e parada pela Freecorps", false],
      ["Captura de NFS-e parada pela Freecorps", false],
    ]);
  });

  it("sem captura para mostrar, a lista não tem a coluna", () => {
    state.list = [listed("Nenhuma", null, null)];
    render(<Companies org={org()} contextKey="k" />);
    expect(screen.queryByRole("columnheader", { name: "Capturas em Produção" })).toBeNull();
  });

  it("no cabeçalho da empresa, os mesmos selos", () => {
    state.company = listed("Só NFS-e", null, "attention");
    renderCompany();
    expect(badges(document.querySelector<HTMLElement>(".company-identity")!)).toEqual([
      ["Captura de NFS-e precisa de atenção", true],
    ]);
  });
});

describe("rascunho do cadastro (#31)", () => {
  const nameField = () => screen.getByLabelText<HTMLInputElement>("Nome da empresa");
  const saveButton = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Salvar alterações" });
  function editName(value: string) {
    fireEvent.click(screen.getByRole("button", { name: "Editar cadastro" }));
    fireEvent.change(nameField(), { target: { value } });
  }
  /** Another session saved a new version: the subscription hands it over with a new render. */
  function serverSaves(view: ReturnType<typeof renderCompany>, name: string) {
    state.company = { ...declared(), version: 4, name };
    view.rerender(<Companies org={org()} contextKey="k" companyId="c1" />);
  }

  it("com alterações locais, a versão nova vira conflito: salvar fica bloqueado e dá para comparar", async () => {
    const view = renderCompany();
    editName("Oficina Minha");
    serverSaves(view, "Oficina Deles");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Outra sessão salvou o cadastro desta empresa enquanto você editava",
    );
    expect(alert.textContent).toContain("Nada foi sobrescrito.");
    // Mine stays on screen; saving waits for a decision.
    expect(nameField().value).toBe("Oficina Minha");
    expect(saveButton().disabled).toBe(true);
    await act(async () => {
      fireEvent.submit(saveButton().closest("form")!);
    });
    expect(state.mutate).not.toHaveBeenCalled();
    expect(within(alert).getByText("Comparar as versões (1 campo diferente)")).toBeTruthy();
    const row = within(alert).getByRole("row", { name: /Nome da empresa/ });
    expect(row.textContent).toContain("Oficina Deles");
    expect(row.textContent).toContain("Oficina Minha");
  });

  describe("salvamento em andamento quando a conexão cai", () => {
    /** The save the person sent, answered by the test; the server keeps CEP without hyphen. */
    function sendThenDrop() {
      let answer: { resolve: () => void; reject: (error: unknown) => void } | undefined;
      state.mutate.mockImplementation(
        () =>
          new Promise<null>((resolve, reject) => {
            answer = { resolve: () => resolve(null), reject };
          }),
      );
      const first = renderCompany();
      editName("Oficina Renovada");
      fireEvent.change(screen.getByLabelText("CEP"), { target: { value: "13010-999" } });
      fireEvent.submit(saveButton().closest("form")!);
      first.unmount();
      return answer!;
    }
    const committed = () => {
      state.company = {
        ...declared(),
        version: 4,
        name: "Oficina Renovada",
        address: { ...declared().address, postalCode: "13010999" },
      };
    };

    it("de volta antes da resposta, espera por ela e segue a própria versão, sem conflito", async () => {
      const answer = sendThenDrop();
      committed();
      renderCompany();
      // Recovered, but nothing to edit or save until the answer arrives.
      expect(nameField().disabled).toBe(true);
      expect(saveButton().disabled).toBe(true);
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => answer.resolve());
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText("Recuperamos as alterações que você ainda não salvou")).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>("CEP").value).toBe("13010999");
      expect(saveButton().disabled).toBe(false);
      cleanup();
      renderCompany();
      expect(screen.queryByLabelText("Nome da empresa")).toBeNull();
    });
  });
});

describe("acesso à empresa", () => {
  const member = {
    membershipId: "m1",
    membershipVersion: 1,
    grantVersion: 2,
    name: "Operadora Sintética",
    email: "op@development.invalid",
    role: "operator",
    inherited: false,
    granted: true,
  };

  it("confirmar revoga com as versões esperadas e anuncia o resultado", async () => {
    state.search = { aba: "acesso" };
    state.members = [member];
    state.mutate.mockResolvedValue(null);
    renderCompany();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Revogar acesso de Operadora Sintética, op@development.invalid",
      }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
    });
    await flushFrames();
    expect(state.mutate).toHaveBeenCalledWith("companies:setGrant", {
      organizationId: "org",
      companyId: "c1",
      membershipId: "m1",
      allowed: false,
      expectedMembershipVersion: 1,
      expectedGrantVersion: 2,
    });
    expect(screen.getByRole("status").textContent).toBe("Acesso revogado.");
  });
});

describe("empresas arquivadas (#1040)", () => {
  const list = () => render(<Companies org={org()} contextKey="k" />);
  const kept = () => ({
    ...declared(),
    id: "c2",
    name: "Padaria Encerrada",
    archived: true,
    archivedAt: Date.UTC(2026, 10, 20, 15),
  });

  it("sem arquivada, a lista não ganha abas", () => {
    state.list = [declared()];
    list();
    expect(screen.queryByRole("link", { name: "Arquivadas" })).toBeNull();
  });

  it("com arquivada, a aba leva às arquivadas e cada lista mostra só as suas", () => {
    state.list = [declared()];
    state.archivedList = [kept()];
    list();
    expect(screen.getByText("Oficina Sintética")).toBeTruthy();
    expect(screen.queryByText("Padaria Encerrada")).toBeNull();
    expect(screen.getByRole("link", { name: "Ativas" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Arquivadas" }).getAttribute("data-ver")).toBe(
      "arquivadas",
    );
    cleanup();
    state.search = { ver: "arquivadas" };
    list();
    expect(screen.queryByText("Oficina Sintética")).toBeNull();
    const row = screen.getByText("Padaria Encerrada").closest("tr")!;
    expect(within(row).getByText("Arquivada")).toBeTruthy();
  });

  it("a rota direta das arquivadas, sem nenhuma, diz isso e mantém a volta", () => {
    state.search = { ver: "arquivadas" };
    state.list = [declared()];
    list();
    expect(screen.getByText("Nenhuma empresa arquivada")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ativas" })).toBeTruthy();
  });

  it("páginas vazias em sequência só são lidas na aba aberta", () => {
    // Who is not a manager lists by grants, filtered afterwards: 120 of them with nothing archived
    // are six empty pages. On the active tab only the first one is subscribed.
    state.list = [declared()];
    state.emptyPages.archived = 6;
    list();
    expect(state.loaded).toEqual({ active: 0, archived: 0 });
    expect(screen.getByText("Oficina Sintética")).toBeTruthy();
    // Something archived may be further on, so the way to look for it is offered.
    expect(screen.getByRole("link", { name: "Arquivadas" })).toBeTruthy();
    cleanup();
    state.search = { ver: "arquivadas" };
    state.emptyPages = { active: 6, archived: 6 };
    list();
    expect(state.loaded).toEqual({ active: 0, archived: 5 });
    expect(screen.getByText("Nenhuma empresa arquivada")).toBeTruthy();
  });

  it("página vazia com mais por carregar segue carregando, sem dizer que não há empresa", () => {
    state.listStatus = "CanLoadMore";
    list();
    expect(state.loadMore).toHaveBeenCalled();
    expect(screen.getByText("Carregando empresas…")).toBeTruthy();
    expect(screen.queryByText(/Nenhuma empresa/)).toBeNull();
  });

  it("a página da arquivada diz a data e o que continua, sem edição nem pendência", () => {
    state.company = kept();
    renderCompany();
    const notice = screen.getByText("Empresa arquivada").closest(".ui-callout")!;
    expect(notice.textContent).toContain("Arquivada em 20/11/2026");
    expect(notice.textContent).toMatch(/cancelar notas e inutilizar números/);
    expect(screen.queryByRole("button", { name: "Editar cadastro" })).toBeNull();
    expect(
      screen.getByText("O cadastro de uma empresa arquivada não pode ser alterado."),
    ).toBeTruthy();
    expect(screen.queryByText(/Consultar CNPJ|Enviar certificado|Configurar perfil/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Arquivar empresa" })).toBeNull();
    expect(
      within(notice as HTMLElement).getByRole("button", { name: "Reativar empresa" }),
    ).toBeTruthy();
  });

  it("o acesso de membros continua sendo revogado na arquivada", () => {
    state.company = kept();
    state.search = { aba: "acesso" };
    state.members = [
      {
        membershipId: "m2",
        membershipVersion: 1,
        grantVersion: 2,
        name: "Operadora Sintética",
        email: "op@development.invalid",
        role: "operator",
        inherited: false,
        granted: true,
      },
    ];
    render(<Companies org={org()} contextKey="k" companyId="c2" />);
    expect(screen.getByRole("button", { name: /^Revogar acesso de/ })).toBeTruthy();
  });
});

describe("arquivar e reativar (#1040)", () => {
  const nothing = {
    capture: false,
    nfseCapture: false,
    issuance: false,
    streams: 0,
    monitors: 0,
    connections: 0,
  };
  const everything = {
    capture: true,
    nfseCapture: true,
    issuance: true,
    streams: 1,
    monitors: 2,
    connections: 1,
  };
  const page = (role = "owner") => <Companies org={org(role)} contextKey="k" companyId="c1" />;
  const button = (name: string) => screen.getByRole("button", { name });
  const dialog = () => screen.getByRole("alertdialog");
  beforeEach(() => {
    state.search = {};
    state.company = declared();
    state.effects = nothing;
    state.deletable = false;
    state.mutate.mockReset().mockResolvedValue({ changed: true });
  });
  afterEach(() => {
    state.effects = undefined;
    state.deletable = undefined;
  });

  it("só quem gere vê os comandos, e a demonstração não se arquiva", () => {
    for (const [company, role] of [
      [declared(false), "operator"],
      [{ ...declared(false), archived: true, archivedAt: 1 }, "viewer"],
      [{ ...declared(), kind: "demonstration" }, "owner"],
    ] as const) {
      state.company = company;
      render(page(role));
      expect(screen.queryByRole("button", { name: /Arquivar|Reativar/ })).toBeNull();
      cleanup();
    }
  });

  it("o diálogo só confirma depois de ler o que está ligado, e nomeia só isso", async () => {
    state.effects = undefined;
    const { rerender } = render(page());
    expect(state.asked).not.toContain("companyArchive:effects");
    fireEvent.click(button("Arquivar empresa"));
    expect(within(dialog()).getByText("Conferindo o que está ligado…")).toBeTruthy();
    const confirm = () =>
      within(dialog()).getByRole<HTMLButtonElement>("button", { name: "Arquivar empresa" });
    expect(confirm().disabled).toBe(true);
    state.effects = nothing;
    rerender(page());
    expect(confirm().disabled).toBe(false);
    expect(dialog().textContent).toMatch(/Cancelar notas e inutilizar números/);
    expect(dialog().textContent).toMatch(/mesma vaga no plano/);
    expect(dialog().textContent).not.toMatch(/Produção|Stripe|90 dias|O que não volta sozinho/);
    state.effects = everything;
    rerender(page());
    expect(dialog().textContent).toMatch(/captura de NF-e em Produção/);
    expect(dialog().textContent).toMatch(/1 outra captura/);
    expect(dialog().textContent).toMatch(/2 monitores/);
    expect(dialog().textContent).toMatch(/90 dias.*só o Proprietário/);
    expect(dialog().textContent).toMatch(/revoga as chaves de Produção.*outras empresas/);
    expect(dialog().textContent).toMatch(/conclua a transferência antes/);
    // The release leaves with it, so an unsent note is refused: no promise that all of it ends.
    expect(dialog().textContent).toMatch(/ainda não enviada é recusada/);
    expect(dialog().textContent).not.toMatch(/O que já foi aceito termina/);
    expect(
      within(dialog())
        .getAllByText(/^O que /, { selector: "strong" })
        .map((title) => title.textContent),
    ).toEqual(["O que para", "O que continua", "O que não volta sozinho"]);
    // The capture alone has its own exception: an unsent awareness never goes out.
    state.effects = { ...nothing, capture: true };
    rerender(page());
    expect(dialog().textContent).toMatch(/ciência já pedida e ainda não enviada não sai/);
    expect(dialog().textContent).not.toMatch(/O que já foi aceito termina/);
  });

  it("arquiva com a versão lida; a recusa fica no diálogo, e o foco vai para o aviso", async () => {
    state.mutate.mockRejectedValueOnce(new ConvexError({ code: "COMPANY_CHANGED" }));
    const { rerender } = render(page());
    fireEvent.click(button("Arquivar empresa"));
    const confirm = () => within(dialog()).getByRole("button", { name: "Arquivar empresa" });
    await act(async () => fireEvent.click(confirm()));
    expect(within(dialog()).getByRole("alert").textContent).toMatch(/O cadastro mudou/);
    await act(async () => fireEvent.click(confirm()));
    expect(state.mutate).toHaveBeenLastCalledWith("companyArchive:archive", {
      organizationId: "org",
      companyId: "c1",
      expectedVersion: 3,
    });
    state.company = { ...declared(), archived: true, archivedAt: 1 };
    rerender(page());
    expect(document.activeElement?.textContent).toMatch(/^Empresa arquivada/);
  });

  it("reativada, a página diz o que falta ligar ou confirmar e onde, com o foco no aviso", async () => {
    state.company = { ...declared(), archived: true, archivedAt: Date.UTC(2026, 10, 20) };
    state.effects = everything;
    const { rerender } = render(page());
    fireEvent.click(button("Reativar empresa"));
    expect(dialog().textContent).toMatch(/Falta ligar ou confirmar.*aba Captura.*Emissões NFS-e/);
    state.mutate.mockImplementation(async () => {
      // The subscription brings the active company, and what is on, before the answer.
      state.company = { ...declared(), version: 5 };
      state.effects = nothing;
      return { changed: true };
    });
    await act(async () =>
      fireEvent.click(within(dialog()).getByRole("button", { name: "Reativar empresa" })),
    );
    rerender(page());
    const notice = screen.getByText("Empresa reativada").closest<HTMLElement>(".ui-callout")!;
    expect(
      within(notice)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["aba Captura", "Emissões NFS-e", "Operação e suporte", "Projetos"]);
    // The issuance that archiving turned off is this company's, in Produção (#1517).
    expect(within(notice).getByRole("link", { name: "Emissões NFS-e" }).dataset).toMatchObject({
      company: "c1",
      env: "production",
    });
    expect(notice.parentElement).toBe(document.activeElement);
  });

  it("sem registro do que ela desligou, o aviso não afirma que nada estava ligado", () => {
    state.company = { ...declared(), archived: true, archivedAt: 1 };
    state.effects = nothing;
    render(page());
    fireEvent.click(button("Reativar empresa"));
    expect(dialog().textContent).toMatch(/Confira a captura e a emissão antes/);
    expect(dialog().textContent).not.toMatch(/Nada estava/);
  });

  it("a exclusão recusada por histórico indica o arquivamento, e na arquivada não", () => {
    render(page());
    fireEvent.click(screen.getByText("Excluir empresa", { selector: "summary, summary *" }));
    expect(screen.getByText(/não pode ser excluída.*arquive a empresa/)).toBeTruthy();
    cleanup();
    state.company = { ...declared(), archived: true, archivedAt: 1 };
    render(page());
    expect(screen.queryByText(/arquive a empresa/)).toBeNull();
  });
});
