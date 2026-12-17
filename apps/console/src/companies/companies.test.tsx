// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { Companies } from "./companies";
import { companyErrors } from "./company-form";
import { Onboarding } from "./onboarding";
import { discardDrafts } from "../lib/form-drafts";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: {} as Record<string, unknown>,
  company: null as Record<string, unknown> | null,
  members: [] as Array<Record<string, unknown>>,
  list: [] as Array<Record<string, unknown>>,
  onboarding: null as Record<string, unknown> | null,
  release: undefined as Record<string, unknown> | undefined,
  asked: [] as string[],
  mutate: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => state.navigate,
  useSearch: () => state.search,
  Link: ({
    children,
    search,
    hash,
    className,
  }: {
    children: React.ReactNode;
    search?: Record<string, string>;
    hash?: string;
    className?: string;
  }) => (
    <a
      className={className}
      href={`#${hash ?? ""}${search?.aba ? `?aba=${search.aba}` : ""}`}
      data-aba={search?.aba ?? ""}
      data-company={search?.company ?? ""}
    >
      {children}
    </a>
  ),
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(fn);
    state.asked.push(name);
    if (name === "issuanceFiscal:status") return state.release;
    if (name === "companies:get") return state.company;
    if (name === "onboarding:get") return state.onboarding;
    if (name === "nfseProfiles:get") return null;
    return undefined;
  },
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0]) => ({
    results:
      getFunctionName(fn) === "companies:members"
        ? state.members
        : getFunctionName(fn) === "companies:list"
          ? state.list
          : [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
vi.mock("./registry", () => ({
  registryLabels: { "not-consulted": "Ainda não consultada" },
  Registry: () => <section>Consulta stub</section>,
}));
vi.mock("./certificates", () => ({ Certificates: () => <section>Certificado stub</section> }));
vi.mock("../captures/captures", () => ({ Captures: () => <section>Captura stub</section> }));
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
  state.release = undefined;
  state.asked = [];
});
afterEach(() => {
  cleanup();
  // Unsaved edits stay in this tab's memory across remounts; each test starts without them.
  discardDrafts();
  vi.resetAllMocks();
});

describe("abas da empresa", () => {
  it("abre a aba da URL e cai no Resumo quando a aba não existe para o papel", () => {
    state.search = { aba: "fiscal" };
    renderCompany();
    const fiscal = screen.getByRole("tab", { name: "Fiscal" });
    expect(fiscal.getAttribute("aria-selected")).toBe("true");
    expect(fiscal.tabIndex).toBe(0);
    expect(screen.getByRole("tab", { name: "Resumo" }).tabIndex).toBe(-1);
    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(fiscal.id);
    // Every aria-controls points at an element that exists.
    const controls = screen
      .getAllByRole("tab")
      .map((tab) => tab.getAttribute("aria-controls"))
      .filter(Boolean);
    expect(controls).toEqual([panel.id]);
    expect(panel.textContent).toBe("Fiscal stub");
    cleanup();
    state.search = { aba: "acesso" };
    state.company = declared(false);
    renderCompany("viewer");
    expect(screen.queryByRole("tab", { name: "Acesso" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Resumo" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("heading", { name: "Situação" })).toBeTruthy();
  });

  it("a emissão real vem da liberação da empresa (ADR 0013)", () => {
    const line = () =>
      screen.getByText("Emissão real").nextElementSibling?.textContent?.replace(/\s+/g, " ");
    state.release = { available: true, state: "none" };
    const view = renderCompany();
    expect(line()).toBe("Não ativadaAtive em Emissão NFS-e, no ambiente Produção.");
    for (const [release, text] of [
      [
        { available: false, state: "none" },
        "Não ativadaEmissão e consultas usam somente o sandbox.",
      ],
      [{ available: true, state: "released" }, "Ativa"],
      [{ available: true, state: "withdrawn" }, "Desativada"],
      [{ available: false, state: "cut" }, "SuspensaNovos pedidos de produção são recusados."],
    ] as const) {
      state.release = release;
      view.rerender(<Companies org={org("owner")} contextKey="k" companyId="c1" />);
      expect(line()).toBe(text);
    }
  });

  it("um atalho de fora da lista de abas leva o foco ao painel", () => {
    const view = renderCompany();
    expect(document.activeElement).toBe(document.body);
    state.search = { aba: "certificado" };
    view.rerender(<Companies org={org()} contextKey="k" companyId="c1" />);
    expect(document.activeElement).toBe(screen.getByRole("tabpanel"));
  });
});

describe("cadastro em modo leitura", () => {
  it("valida em pt-BR junto ao campo, sem balão nativo, e salva com a versão", async () => {
    state.mutate.mockResolvedValue(null);
    renderCompany();
    fireEvent.click(screen.getByRole("button", { name: "Editar cadastro" }));
    const form = screen.getByRole("button", { name: "Salvar alterações" }).closest("form")!;
    expect(form.noValidate).toBe(true);
    fireEvent.change(screen.getByLabelText("CEP"), { target: { value: "130" } });
    fireEvent.change(screen.getByLabelText("UF"), { target: { value: "XX" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(state.mutate).not.toHaveBeenCalled();
    const cep = screen.getByLabelText("CEP");
    expect(cep.getAttribute("aria-invalid")).toBe("true");
    expect(cep.getAttribute("aria-describedby")).toBe("company-postalCode-error");
    expect(document.getElementById("company-postalCode-error")!.textContent).toBe(
      "O CEP tem oito dígitos, como 13010-000.",
    );
    const summary = screen.getByRole("alert");
    expect(document.activeElement).toBe(summary);
    expect(summary.textContent).toContain("UF: Informe a sigla de uma UF brasileira");
    fireEvent.change(screen.getByLabelText("CEP"), { target: { value: "13010-000" } });
    fireEvent.change(screen.getByLabelText("UF"), { target: { value: "sp" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "companies:update",
      expect.objectContaining({ companyId: "c1", expectedVersion: 3 }),
    );
    expect(screen.getByText("Cadastro salvo.")).toBeTruthy();
    expect(screen.queryByLabelText("CEP")).toBeNull();
  });

  it("aponta todos os campos do cadastro novo de uma vez", () => {
    expect(
      Object.keys(
        companyErrors({
          cnpj: "00000000000190",
          name: " ",
          address: {
            street: "",
            number: "",
            complement: "",
            district: "",
            city: "",
            state: "",
            postalCode: "",
          },
        }),
      ),
    ).toEqual([
      "company-cnpj",
      "company-name",
      "company-street",
      "company-number",
      "company-district",
      "company-city",
      "company-state",
      "company-postalCode",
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

    it("recusado, o rascunho volta a ser da pessoa e a versão de outra sessão é conflito", async () => {
      const answer = sendThenDrop();
      state.company = { ...declared(), version: 4, name: "Oficina Deles" };
      await act(async () => answer.reject(new Error("COMPANY_CHANGED")));
      renderCompany();
      expect(screen.getByRole("alert").textContent).toContain(
        "Outra sessão salvou o cadastro desta empresa enquanto você editava",
      );
      expect(nameField().value).toBe("Oficina Renovada");
    });
  });

  it("a empresa que deixa de abrir leva o rascunho junto", () => {
    const view = renderCompany();
    editName("Oficina Renovada");
    state.company = null;
    view.rerender(<Companies org={org()} contextKey="k" companyId="c1" />);
    expect(screen.getByRole("heading", { name: "Empresa indisponível" })).toBeTruthy();
    // Access comes back: the company opens, the draft does not.
    state.company = declared();
    view.rerender(<Companies org={org()} contextKey="k" companyId="c1" />);
    expect(screen.getByRole("button", { name: "Editar cadastro" })).toBeTruthy();
    expect(screen.queryByLabelText("Nome da empresa")).toBeNull();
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
  it("revogar pede confirmação num diálogo, com o foco no Cancelar, e o devolve ao fechar", async () => {
    state.search = { aba: "acesso" };
    state.members = [member];
    renderCompany();
    const trigger = screen.getByRole("button", { name: "Revogar acesso" });
    // A click focuses the button in the browser; jsdom does not.
    trigger.focus();
    fireEvent.click(trigger);
    expect(state.mutate).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog", {
      name: "Revogar o acesso de Operadora Sintética a Oficina Sintética?",
    });
    expect(dialog.textContent).toContain("deixa de ver a empresa");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Revogar acesso" }));
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Revogar acesso" }));
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("confirmar revoga com as versões esperadas e anuncia o resultado", async () => {
    state.search = { aba: "acesso" };
    state.members = [member];
    state.mutate.mockResolvedValue(null);
    renderCompany();
    fireEvent.click(screen.getByRole("button", { name: "Revogar acesso" }));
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

describe("primeiros passos", () => {
  const base = {
    mode: null,
    company: null,
    guidanceDismissed: false,
    version: 1,
    canManage: true,
    firstDocument: "pending-import",
    certificateRequired: false,
  };

  it("com o cadastro manual escolhido, os caminhos continuam disponíveis e diretos", async () => {
    state.onboarding = { ...base, mode: "manual" };
    render(<Onboarding org={org()} contextKey="k" />);
    expect(screen.getByRole("link", { name: "Cadastrar a empresa" }).getAttribute("href")).toBe(
      "#cadastrar-empresa",
    );
    const open = screen.getByRole("button", { name: "Abrir cadastro de empresa" });
    expect((open as HTMLButtonElement).disabled).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Explorar demonstração" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    await act(async () => {
      fireEvent.click(open);
    });
    expect(state.mutate).not.toHaveBeenCalled();
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ hash: "cadastrar-empresa" }),
    );
    expect(document.body.textContent).not.toContain("↗");
  });
});
