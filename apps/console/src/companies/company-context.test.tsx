// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { CompanyContext, rememberedCompany } from "./company-context";
import { FixedProductEnvironment } from "../lib/product-environment";

type Company = { id: string; name: string; cnpj: string; archived?: true };
const state = vi.hoisted(() => ({
  companies: [] as Company[],
  loading: false,
  /** The list still has pages to read; an empty page among them is not an empty list. */
  more: false,
  loadMore: vi.fn(),
  /** consoleCompany.context answers by id; absent ids are inaccessible (`null`). */
  access: {} as Record<
    string,
    { canRead: boolean; canWrite: boolean; canManage: boolean } | undefined
  >,
  asked: [] as string[],
  /** consoleCompany.sole still on its way (the list has its own `loading`). */
  solePending: false,
  askedSole: 0,
  /** deployment.current; `undefined` while the server has not answered. */
  deployment: undefined as { environment: string } | undefined,
  /** companies.searchReachable by text; absent text is still on its way. */
  search: {} as Record<string, { companies: Company[]; more: boolean; partial: boolean }>,
  searched: [] as unknown[],
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({
    // As the server answers: the archived companies are not in the list.
    results: state.loading ? [] : state.companies.filter((row) => !row.archived),
    status: state.loading ? "LoadingFirstPage" : state.more ? "CanLoadMore" : "Exhausted",
    loadMore: state.loadMore,
  }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (getFunctionName(fn) === "deployment:current") return state.deployment;
    if (getFunctionName(fn) === "companies:searchReachable") {
      if (args === "skip") return undefined;
      state.searched.push(args);
      return state.search[(args as { text: string }).text];
    }
    if (args !== "skip" && getFunctionName(fn) === "consoleCompany:sole") {
      state.askedSole++;
      if (state.solePending) return undefined;
      // The server's answer: the only company the member can open, else nothing.
      const open = state.companies.filter((row) => state.access[row.id] && !row.archived);
      return open.length === 1
        ? { ...open[0]!, kind: "declared", ...state.access[open[0]!.id] }
        : null;
    }
    if (args === "skip" || getFunctionName(fn) !== "consoleCompany:context") return undefined;
    const id = (args as { company: string }).company;
    state.asked.push(id);
    const company = state.companies.find((row) => row.id === id);
    const access = state.access[id];
    return company && access ? { ...company, kind: "declared", ...access } : null;
  },
}));

const manager = {
  id: "org",
  slug: "equipe",
  role: "owner",
  capabilities: { manageOrganization: true },
} as unknown as Parameters<typeof CompanyContext>[0]["org"];
const role = (value: string, manage = false) =>
  ({ ...manager, role: value, capabilities: { manageOrganization: manage } }) as typeof manager;
const full = { canRead: true, canWrite: true, canManage: true };
const a = { id: "a", name: "Empresa A", cnpj: "11222333000181" };
const b = { id: "b", name: "Empresa B", cnpj: "11444777000161" };

function view(
  org = manager,
  selected = "",
  onSelect = vi.fn(),
  chosen: "sandbox" | "production" = "sandbox",
) {
  render(
    <FixedProductEnvironment environment={chosen}>
      <CompanyContext
        org={org}
        contextKey="k"
        selected={selected}
        onSelect={onSelect}
        id="empresa"
        label="Empresa"
      >
        {(company, scope) => (
          <p>
            Trabalhando em {company.name} ({scope.companyId}, {scope.environment})
          </p>
        )}
      </CompanyContext>
    </FixedProductEnvironment>,
  );
  return onSelect;
}
beforeEach(() => {
  localStorage.clear();
  state.companies = [a, b];
  state.loading = false;
  state.more = false;
  state.loadMore.mockReset();
  state.access = { a: full, b: full };
  state.asked = [];
  state.solePending = false;
  state.askedSole = 0;
  state.deployment = { environment: "sandbox" };
  state.search = {};
  state.searched = [];
});
afterEach(cleanup);

it("a URL prevalece sobre a empresa lembrada", () => {
  localStorage.setItem("fnfe:console-company:org", "b");
  view(manager, "a");
  expect(screen.getByText("Trabalhando em Empresa A (a, sandbox)")).toBeTruthy();
});

it.each([
  ["sandbox", "sandbox", "sandbox"],
  ["sandbox", "production", "production"],
  ["production", "sandbox", "production"],
] as const)(
  "num deployment %s com %s na lateral, o escopo traz %s",
  (environment, chosen, expected) => {
    state.deployment = { environment };
    view(manager, "a", undefined, chosen);
    expect(screen.getByText(`Trabalhando em Empresa A (a, ${expected})`)).toBeTruthy();
  },
);

it("explica a empresa da URL sem acesso e não a lembra", () => {
  state.access = { a: full };
  view(role("operator"), "b");
  expect(screen.getByRole("heading", { name: "Empresa indisponível" })).toBeTruthy();
  expect(screen.getByText(/Peça a um proprietário ou administrador/)).toBeTruthy();
  expect(screen.queryByText(/Trabalhando em/)).toBeNull();
  expect(rememberedCompany("org")).toBe("");
});

it("developer não lê o trabalho fiscal pelo console e sabe o papel necessário", () => {
  state.access = { a: { canRead: false, canWrite: false, canManage: false } };
  view(role("developer"), "a");
  expect(screen.queryByText(/Trabalhando em/)).toBeNull();
  expect(screen.getByRole("alert").textContent).toMatch(/Leitura, Operador, Administrador/);
});

it("sem a resposta do deployment, espera: nenhuma tela parte com o ambiente da dica do build", () => {
  state.companies = [a];
  state.deployment = undefined;
  view();
  expect(screen.queryByText(/Trabalhando em/)).toBeNull();
  expect(screen.getByText("Carregando empresas disponíveis…")).toBeTruthy();
  cleanup();
  state.deployment = { environment: "sandbox" };
  view();
  expect(screen.getByText("Trabalhando em Empresa A (a, sandbox)")).toBeTruthy();
});

it("busca a empresa por nome ou CNPJ no servidor e escolhe pelo teclado", () => {
  const c = { id: "c", name: "Ótica Sul", cnpj: "55666777000100" };
  state.search = {
    otica: { companies: [c], more: false, partial: false },
    nada: { companies: [], more: false, partial: false },
  };
  const onSelect = view(manager, "a");
  const field = screen.getByRole("combobox", { name: "Empresa" });
  // Fora da edição, o campo mostra a empresa em uso.
  expect((field as HTMLInputElement).value).toBe("Empresa A · 11.222.333/0001-81");
  expect(field.getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  const list = screen.getByRole("listbox", { name: "Empresas" });
  expect(
    within(list)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Empresa A11.222.333/0001-81", "Empresa B11.444.777/0001-61"]);
  fireEvent.change(field, { target: { value: "otica" } });
  expect(state.searched.at(-1)).toEqual({ organizationId: "org", contextKey: "k", text: "otica" });
  expect(
    within(list)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Ótica Sul55.666.777/0001-00"]);
  expect(field.getAttribute("aria-activedescendant")).toBe(
    within(list).getByRole("option").getAttribute("id"),
  );
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onSelect).toHaveBeenLastCalledWith("c");
  expect(field.getAttribute("aria-expanded")).toBe("false");
  // Sem resposta, diz que não achou; Esc fecha e devolve a empresa em uso ao campo.
  fireEvent.change(field, { target: { value: "nada" } });
  expect(screen.getByRole("status").textContent).toBe(
    "Nenhuma empresa encontrada com esse nome ou CNPJ.",
  );
  fireEvent.keyDown(field, { key: "Escape" });
  expect((field as HTMLInputElement).value).toBe("Empresa A · 11.222.333/0001-81");
});

it("avisa quando a busca cortou a resposta e quando a lista carregada não é a inteira", () => {
  state.search = { filial: { companies: [a, b], more: true, partial: false } };
  view(manager, "a");
  const field = screen.getByRole("combobox", { name: "Empresa" });
  fireEvent.change(field, { target: { value: "filial" } });
  expect(screen.getByRole("status").textContent).toBe(
    "Mostrando as 2 primeiras. Refine a busca para achar outra.",
  );
  // Um clique escolhe a opção.
  fireEvent.click(screen.getByRole("option", { name: /Empresa B/ }));
  expect(screen.getByRole("combobox").getAttribute("aria-expanded")).toBe("false");
});

it("não escolhe a resposta de um texto anterior enquanto a do texto atual carrega", () => {
  const c = { id: "c", name: "Ótica Sul", cnpj: "55666777000100" };
  // "oticax" ainda não respondeu: o mock devolve undefined, como a assinatura pendente.
  state.search = { otica: { companies: [c], more: false, partial: false } };
  const onSelect = view(manager, "a");
  const field = screen.getByRole("combobox", { name: "Empresa" });
  fireEvent.change(field, { target: { value: "otica" } });
  expect(screen.getByRole("status").textContent).toBe("1 empresa encontrada.");
  fireEvent.change(field, { target: { value: "oticax" } });
  const list = screen.getByRole("listbox", { name: "Empresas" });
  // As opções antigas ficam à vista, marcadas como ocupadas, e não se escolhem.
  expect(list.getAttribute("aria-busy")).toBe("true");
  expect(within(list).getByRole("option").textContent).toContain("Ótica Sul");
  // A espera aparece na tela; a região viva só anuncia a resposta final.
  expect(screen.getByText("Buscando empresas…")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("");
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.click(within(list).getByRole("option"));
  expect(onSelect).not.toHaveBeenCalled();
  // A resposta do texto atual chega: agora a escolha vale.
  state.search.oticax = { companies: [c], more: false, partial: false };
  fireEvent.change(field, { target: { value: "oticax " } });
  expect(list.getAttribute("aria-busy")).toBeNull();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onSelect).toHaveBeenLastCalledWith("c");
});

it("a mesma busca repetida espera a resposta nova, sem escolher a que já foi mostrada", () => {
  const c = { id: "c", name: "Ótica Sul", cnpj: "55666777000100" };
  state.search = { otica: { companies: [c], more: false, partial: false } };
  const onSelect = view(manager, "a");
  const field = screen.getByRole("combobox", { name: "Empresa" });
  fireEvent.change(field, { target: { value: "otica" } });
  expect(screen.getByRole("status").textContent).toBe("1 empresa encontrada.");
  fireEvent.change(field, { target: { value: "otic" } });
  // Volta ao mesmo texto com a assinatura dele ainda pendente.
  delete state.search.otica;
  fireEvent.change(field, { target: { value: "otica" } });
  const list = screen.getByRole("listbox", { name: "Empresas" });
  expect(list.getAttribute("aria-busy")).toBe("true");
  expect(within(list).getByRole("option").textContent).toContain("Ótica Sul");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onSelect).not.toHaveBeenCalled();
});

it("a primeira tecla no campo fechado começa a busca onde quer que esteja o cursor", () => {
  view(manager, "a");
  const field = screen.getByRole("combobox", { name: "Empresa" }) as HTMLInputElement;
  field.focus();
  field.setSelectionRange(3, 3);
  fireEvent.keyDown(field, { key: "o" });
  expect(field.value).toBe("o");
  expect(field.getAttribute("aria-expanded")).toBe("true");
  expect(state.searched.at(-1)).toMatchObject({ text: "o" });
});

it("entrar pelo Tab e digitar começa uma busca, sem somar ao nome da empresa em uso", async () => {
  const user = userEvent.setup();
  view(manager, "a");
  const field = screen.getByRole("combobox", { name: "Empresa" }) as HTMLInputElement;
  // A região viva existe antes de a lista abrir, vazia.
  expect(screen.getByRole("status").textContent).toBe("");
  await user.tab();
  expect(document.activeElement).toBe(field);
  await user.keyboard("ot");
  expect(field.value).toBe("ot");
  expect(state.searched.at(-1)).toMatchObject({ text: "ot" });
  // Home e End vão à primeira e à última opção; Esc devolve o nome da empresa em uso.
  await act(async () => {
    await user.keyboard("{Escape}{ArrowDown}{End}");
  });
  const options = screen.getAllByRole("option");
  expect(field.getAttribute("aria-activedescendant")).toBe(options.at(-1)!.id);
  await user.keyboard("{Home}");
  expect(field.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
  await user.keyboard("{Escape}");
  expect(field.value).toBe("Empresa A · 11.222.333/0001-81");
});

it("busca que não cobriu todas as concessões não diz que a empresa não existe", () => {
  state.search = { farol: { companies: [], more: false, partial: true } };
  view(role("viewer"), "a");
  fireEvent.change(screen.getByRole("combobox", { name: "Empresa" }), {
    target: { value: "farol" },
  });
  expect(screen.getByRole("status").textContent).toBe(
    "Nenhuma empresa encontrada entre as consultadas. Digite o CNPJ inteiro ou apague a busca e percorra a lista.",
  );
});

describe("empresa arquivada (#1040)", () => {
  const archived = { ...b, archived: true as const };

  it("a lembrada que foi arquivada é esquecida e não vira a empresa padrão", () => {
    localStorage.setItem("fnfe:console-company:org", "b");
    state.companies = [a, { id: "c", name: "Empresa C", cnpj: "00000000000191" }, archived];
    state.access = { a: full, b: full, c: full };
    view();
    expect(rememberedCompany("org")).toBe("");
    expect(screen.queryByText(/Trabalhando em/)).toBeNull();
    expect(screen.queryByText("Empresa arquivada")).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Empresa" }), { key: "ArrowDown" });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Empresa A11.222.333/0001-81",
      "Empresa C00.000.000/0001-91",
    ]);
  });

  it("esquecida a arquivada, a única ativa abre no lugar dela", () => {
    localStorage.setItem("fnfe:console-company:org", "b");
    state.companies = [a, archived];
    view();
    expect(screen.getByText("Trabalhando em Empresa A (a, sandbox)")).toBeTruthy();
    expect(rememberedCompany("org")).toBe("a");
  });

  it("a rota direta abre a arquivada, avisa e não troca a empresa lembrada", () => {
    localStorage.setItem("fnfe:console-company:org", "a");
    state.companies = [a, archived];
    view(manager, "b");
    expect(screen.getByText("Trabalhando em Empresa B (b, sandbox)")).toBeTruthy();
    expect(screen.getByText("Empresa arquivada")).toBeTruthy();
    expect(rememberedCompany("org")).toBe("a");
  });

  it("a rota direta da própria lembrada abre a arquivada e a esquece", () => {
    localStorage.setItem("fnfe:console-company:org", "b");
    state.companies = [a, archived];
    view(manager, "b");
    expect(screen.getByText("Trabalhando em Empresa B (b, sandbox)")).toBeTruthy();
    expect(rememberedCompany("org")).toBe("");
  });

  it("sem acesso, a rota direta da arquivada não conta que ela existe", () => {
    state.companies = [a, archived];
    state.access = { a: full };
    view(role("operator"), "b");
    expect(screen.getByRole("heading", { name: "Empresa indisponível" })).toBeTruthy();
    expect(screen.queryByText(/arquivada/)).toBeNull();
  });
});

describe("lista lida em partes (#1040)", () => {
  it("página vazia com mais por carregar lê a próxima e não diz que não há empresa", () => {
    state.companies = [];
    state.more = true;
    state.solePending = true;
    view(role("operator"));
    expect(state.loadMore).toHaveBeenCalled();
    expect(screen.getByText("Carregando empresas disponíveis…")).toBeTruthy();
    expect(screen.queryByText(/Nenhuma empresa/)).toBeNull();
  });

  it("mantém `sole` assinado enquanto há páginas e nada foi escolhido, e abre a única", () => {
    state.companies = [a];
    state.more = true;
    view(role("operator"));
    expect(state.askedSole).toBeGreaterThan(0);
    expect(screen.getByText("Trabalhando em Empresa A (a, sandbox)")).toBeTruthy();
  });

  it("com a lista completa ou uma empresa escolhida, não pergunta por `sole`", () => {
    view();
    expect(state.askedSole).toBe(0);
    cleanup();
    state.more = true;
    view(manager, "a");
    expect(state.askedSole).toBe(0);
  });
});
