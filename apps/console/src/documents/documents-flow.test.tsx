// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Documents } from "./documents";
import { ErrorBoundary } from "../lib/route-errors";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  mutate: vi.fn().mockResolvedValue(null),
  search: {} as Record<string, string | number | undefined>,
  loading: false,
  company: true,
  /** Whether the member's role reads the company's fiscal data. */
  canRead: true,
  queries: {} as Record<string, unknown>,
  /** The last arguments each query was asked with. */
  args: {} as Record<string, unknown>,
  /** The environment chosen in the shell. */
  environment: "sandbox" as "sandbox" | "production",
  choose: vi.fn(),
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
    offered: ["sandbox", "production"],
    choose: state.choose,
  }),
}));
/** The address follows each navigation, as the router does; `state.search` starts it. */
vi.mock("@tanstack/react-router", async () => {
  const { useSyncExternalStore } = await import("react");
  const screens = new Set<() => void>();
  const subscribe = (screen: () => void) => {
    screens.add(screen);
    return () => screens.delete(screen);
  };
  return {
    useNavigate: () => (options: { search: typeof state.search }) => {
      state.navigate(options);
      state.search = options.search;
      for (const screen of screens) screen();
    },
    useSearch: () => useSyncExternalStore(subscribe, () => state.search),
    useParams: () => ({}),
    Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  };
});
vi.mock("./content", async () => {
  const { useQuery } = await import("convex/react");
  const { getFunctionName, makeFunctionReference } = await import("convex/server");
  // The B6 readers answer, in these tests, under the names of the queries they replaced.
  const names: Record<string, string> = {
    "documentContentNode:documentDetailRead": "documents:detail",
    "documentContentNode:documentItemsRead": "documents:items",
    "documentContentNode:documentVersionsRead": "documents:versions",
    "documentContentNode:importDetailRead": "imports:detail",
    "documentContentNode:importHistoryRead": "importHistory:get",
  };
  return {
    useContent: (_token: unknown, read: Parameters<typeof getFunctionName>[0], args: unknown) =>
      useQuery(makeFunctionReference<"query">(names[getFunctionName(read)]!), args as never),
  };
});
vi.mock("convex/react", () => ({
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0]) => ({
    results:
      state.loading || !state.company
        ? []
        : getFunctionName(fn) === "companies:list"
          ? [{ id: "company", name: "Empresa de teste", cnpj: "00000000000000" }]
          : [],
    status: state.loading ? "LoadingFirstPage" : "Exhausted",
    loadMore: vi.fn(),
  }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip" || state.loading) return undefined;
    if (getFunctionName(fn) === "consoleCompany:context")
      return state.company
        ? {
            id: "company",
            name: "Empresa de teste",
            cnpj: "00000000000000",
            kind: "declared",
            canRead: state.canRead,
            canWrite: true,
            canManage: true,
          }
        : null;
    const name = getFunctionName(fn);
    state.args[name] = args;
    if (name in state.queries) {
      if (state.queries[name] instanceof Error) throw state.queries[name];
      return state.queries[name];
    }
    return { page: [], nextCursor: null };
  },
}));
const org = {
  id: "organization",
  slug: "equipe",
  role: "owner",
  capabilities: { manageOrganization: true },
} as Parameters<typeof Documents>[0]["org"];
beforeEach(() => {
  // jsdom has no layout: the list position and the router scroll restoration only record it.
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  localStorage.clear();
  state.search = { company: "company" };
  state.loading = false;
  state.company = true;
  state.canRead = true;
  // No release opened Produção: only the default environment.
  state.queries = {
    "documents:served": false,
    "deployment:current": { environment: "sandbox" },
  };
  state.environment = "sandbox";
  state.choose.mockClear();
  state.args = {};
  state.navigate.mockClear();
  state.mutate.mockClear();
});
afterEach(cleanup);

describe("o ambiente escolhido na lateral (ADR 0007, §1)", () => {
  it("reads no environment while the server has not said whether it serves Produção", () => {
    state.environment = "production";
    state.queries["documents:served"] = undefined;
    render(<Documents org={org} contextKey="test" />);
    expect(state.args).not.toHaveProperty("documents:list");
    expect(screen.getByText("Carregando documentos…")).toBeTruthy();
  });
  it("Produção aberta só pela emissão, valendo ou retirada, lista e abre a nota (#1131)", () => {
    state.environment = "production";
    // The server's answer for a company whose captures were never released.
    state.queries["documents:served"] = true;
    state.queries["nfseCaptureRelease:status"] = { state: "none" };
    render(<Documents org={org} contextKey="test" />);
    expect(state.args["documents:served"]).toEqual({
      organizationId: "organization",
      companyId: "company",
      environment: "production",
    });
    expect(state.args["documents:list"]).toMatchObject({ environment: "production" });
    expect(screen.getByText("Ainda não há documentos para consultar")).toBeTruthy();
    expect(screen.getByText(/chegam pela captura e pela emissão real/)).toBeTruthy();
    cleanup();
    state.search = { company: "company", env: "production", document: "document" };
    state.queries["documents:detail"] = detailFixture;
    state.queries["documents:canProcess"] = false;
    state.queries["documents:canReprocess"] = false;
    render(<Documents org={org} contextKey="test" />);
    expect(screen.getByRole("button", { name: "Exportar documento e histórico" })).toBeTruthy();
  });
  it("a empresa que nunca abriu Produção lê o que falta ativar, sem afirmar sobre documentos", () => {
    state.environment = "production";
    state.queries["documents:served"] = false;
    render(<Documents org={org} contextKey="test" />);
    expect(state.args).not.toHaveProperty("documents:list");
    const notice = screen.getByText(/ainda não usa Produção/).textContent;
    expect(notice).toMatch(/nem uma captura nem a emissão real/);
    expect(notice).not.toMatch(/não tem documentos/);
  });
  it("no ambiente do deployment, não pergunta por Produção", () => {
    render(<Documents org={org} contextKey="test" />);
    expect(state.args).toHaveProperty("documents:list");
    expect(state.args).not.toHaveProperty("documents:served");
  });
  it("an address of the other environment does not move the console: it offers the switch", () => {
    state.queries["documents:served"] = true;
    state.search = { company: "company", env: "production", document: "document" };
    render(<Documents org={org} contextKey="test" />);
    expect(state.args).not.toHaveProperty("documents:list");
    expect(state.choose).not.toHaveBeenCalled();
    expect(screen.getByText(/Este endereço abre documentos de Produção/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Trocar para Produção" }));
    expect(state.choose).toHaveBeenCalledWith("production");
  });
});
it("cuts the \"Recebido\" days at Brasília's midnight, not UTC's", () => {
  state.search = { company: "company", from: "2026-10-09", to: "2026-10-10" };
  render(<Documents org={org} contextKey="test" />);
  // 09/10 begins at 03:00 UTC in Brasília; 10/10 ends right before 03:00 UTC of 11/10.
  expect(state.args["documents:list"]).toEqual(
    expect.objectContaining({ from: Date.UTC(2026, 9, 9, 3), to: Date.UTC(2026, 9, 11, 3) - 1 }),
  );
});

it("a choice of situation applies at once; the typed key waits for the button or goes along", () => {
  render(<Documents org={org} contextKey="test" />);
  const key = screen.getByLabelText("Identidade do documento");
  fireEvent.change(key, { target: { value: "35261011222333000181550010000000071000000079" } });
  // Typing alone does not filter.
  expect(state.navigate).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Situação fiscal"), { target: { value: "authorized" } });
  expect(state.navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      search: expect.objectContaining({
        company: "company",
        status: "authorized",
        key: "35261011222333000181550010000000071000000079",
      }),
    }),
  );
  fireEvent.change(screen.getByLabelText("Origem"), { target: { value: "imported-xml" } });
  expect(state.navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      search: expect.objectContaining({ status: "authorized", source: "imported-xml" }),
    }),
  );
});

describe("identidade no filtro (#1360)", () => {
  const apply = (typed: string) => {
    fireEvent.change(screen.getByLabelText("Identidade do documento"), {
      target: { value: typed },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
  };
  const nfe = "35261011222333000181550010000000071000000079";
  const alphanumeric = "352610AB222333000181550010000000071000000079";
  const national = "35503082211222333000181000000000000726100000000712";
  const lettered = "35503082212ABC345000188000000000004226080000000012";
  const abrasf = "nfse:3550308:11222333000181:nf-e.a%2Fb:7";
  it.each([
    ["NF-e em grupos de quatro", nfe.replace(/(.{4})(?=.)/g, "$1 "), nfe],
    ["NF-e com pontuação", `${nfe.slice(0, 20)}-${nfe.slice(20, 30)}.${nfe.slice(30)}`, nfe],
    ["NF-e alfanumérica em minúsculas", alphanumeric.toLowerCase(), alphanumeric],
    ["NFS-e nacional em grupos", national.replace(/(.{5})(?=.)/g, "$1 "), national],
    [
      "NFS-e nacional alfanumérica em minúsculas",
      lettered.toLowerCase().replace(/(.{4})(?=.)/g, "$1 "),
      lettered,
    ],
    ["NFS-e ABRASF, intacta", ` ${abrasf} `, abrasf],
  ])("%s", (_name, typed, key) => {
    render(<Documents org={org} contextKey="test" />);
    apply(typed);
    expect(state.search.key).toBe(key);
    expect(state.args["documents:list"]).toMatchObject({ key });
    expect(
      screen.getByLabelText("Identidade do documento").getAttribute("aria-invalid"),
    ).toBeNull();
  });
  it("a recusada fica no campo, com o formato esperado, e não consulta", () => {
    render(<Documents org={org} contextKey="test" />);
    apply("3526 1011");
    const field = screen.getByRole("textbox", {
      name: "Identidade do documento",
      description: /chave de 44 caracteres da NF-e.*50 caracteres.*nfse:/,
    });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(state.navigate).not.toHaveBeenCalled();
    apply(nfe);
    expect(state.search.key).toBe(nfe);
  });
  it("a recusada que veio no endereço também marca o campo", () => {
    state.search = { company: "company", key: "3526" };
    render(<Documents org={org} contextKey="test" />);
    const field = screen.getByRole("textbox", { description: /44 caracteres/ });
    expect(state.args).not.toHaveProperty("documents:list");
    // As a refused submit, the error leaves with the edit.
    fireEvent.change(field, { target: { value: nfe } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });
  it("o período invertido marca a data final e abre o painel dela", () => {
    render(<Documents org={org} contextKey="test" />);
    fireEvent.change(screen.getByLabelText("Recebido desde"), { target: { value: "2026-10-10" } });
    const to = screen.getByLabelText("Recebido até");
    fireEvent.change(to, { target: { value: "2026-10-09" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    expect(document.activeElement).toBe(to);
    expect(to.closest("details")!.open).toBe(true);
    expect(screen.getByText("A data final não pode ser anterior à inicial.")).toBeTruthy();
    expect(state.navigate).not.toHaveBeenCalled();
  });
});

const captured = {
  id: "document",
  model: "55",
  key: "35261011222333000181550010000000071000000079",
  kind: "invoice",
  importedAt: Date.UTC(2026, 9, 8, 15, 30),
  issuedAt: "2026-10-02T10:00:00-03:00",
  number: "7",
  issuer: "Fornecedor Sintético Ltda",
  total: "150.00",
  completeness: "full-xml",
  source: "distribution-xml",
  fiscalStatus: "unknown",
  projectionState: "ready",
  versionId: "version",
  resourceVersion: 1,
  processing: "complete",
} as const;

const detailFixture = {
  contractVersion: "documents/1",
  model: "55",
  summary: captured,
  payload: {
    kind: "event",
    type: "110111",
    sequence: 1,
    occurredAt: "2026-10-03T09:00:00-03:00",
    description: "Cancelamento",
    author: { kind: "CNPJ", document: "11222333000181" },
  },
  version: {
    id: "version",
    source: "distribution-xml",
    sha256: "ab".repeat(32),
    processorVersion: "1",
    parserVersion: "1",
    normalizerVersion: "1",
  },
  previousFiscalSituation: null,
  fiscalSituation: null,
};

it("exports a production document in its own environment", async () => {
  state.environment = "production";
  state.queries["documents:served"] = true;
  state.search = { company: "company", env: "production", document: "document" };
  state.queries["documents:detail"] = detailFixture;
  state.queries["documents:canProcess"] = false;
  render(<Documents org={org} contextKey="test" />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar documento e histórico" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(state.mutate).toHaveBeenCalledWith(
    "exports:create",
    expect.objectContaining({
      environment: "production",
      selection: { kind: "document", documentId: "document", companyId: "company" },
    }),
  );
});

it("lets a person rebuild a situation whose projection is still pending (#942)", () => {
  state.search = { company: "company", document: "document" };
  state.queries["documents:detail"] = {
    ...detailFixture,
    summary: { ...captured, projectionState: "pending" },
  };
  state.queries["documents:canProcess"] = true;
  render(<Documents org={org} contextKey="test" />);
  state.mutate.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Reconstruir a situação pelos originais" }));
  expect(state.mutate).toHaveBeenCalledWith(
    "documents:rebuild",
    expect.objectContaining({ companyId: "company", documentId: "document" }),
  );
});

it("pede uma só reconstrução no clique duplo, mostra a espera e aceita outra depois (#1361)", async () => {
  state.search = { company: "company", document: "document" };
  state.queries["documents:detail"] = {
    ...detailFixture,
    summary: { ...captured, projectionState: "pending" },
  };
  state.queries["documents:canProcess"] = true;
  render(<Documents org={org} contextKey="test" />);
  let fail!: (error: Error) => void;
  state.mutate.mockClear();
  state.mutate.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Reconstruir a situação pelos originais",
  });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(state.mutate).toHaveBeenCalledTimes(1);
  expect(button.textContent).toBe("Pedindo a reconstrução da situação…");
  expect(button.getAttribute("aria-busy")).toBe("true");
  await act(async () => fail(new Error("response lost")));
  expect(screen.getByRole("alert").textContent).toContain(
    "Não foi possível pedir a reconstrução da situação.",
  );
  // Still pending on the server: asking again is allowed and replaces the one in progress.
  expect(screen.getByText(/Já há uma reconstrução em andamento/)).toBeTruthy();
  await act(async () => fireEvent.click(button, { detail: 1 }));
  expect(state.mutate).toHaveBeenCalledTimes(2);
  // The answer was faster than the double click: its second click still asks for nothing.
  await act(async () => fireEvent.click(button, { detail: 2 }));
  expect(state.mutate).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(button.disabled).toBe(false);
});

it.each([
  ["pending", "em andamento"],
  ["unavailable", "incompleta"],
])(
  "dá o mesmo nome à reconstrução %s na lista e no documento (#1361)",
  (projectionState, words) => {
    const summary = { ...captured, projectionState };
    state.search = { company: "company" };
    state.queries["documents:list"] = { page: [summary], nextCursor: null };
    render(<Documents org={org} contextKey="test" />);
    expect(screen.getByText(`Reconstrução ${words}`)).toBeTruthy();
    cleanup();
    state.search = { company: "company", document: "document" };
    state.queries["documents:detail"] = { ...detailFixture, summary };
    const view = render(<Documents org={org} contextKey="test" />);
    expect(screen.getByText(new RegExp(`^Reconstrução da situação ${words}`))).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/conferência|reconstrução fiscal/i);
  },
);

it("offers the reprocessing of a captured production document without the import's rebuild (#962)", () => {
  state.environment = "production";
  state.queries["documents:served"] = true;
  state.search = { company: "company", env: "production", document: "document" };
  state.queries["documents:detail"] = detailFixture;
  state.queries["documents:canProcess"] = false;
  state.queries["documents:canReprocess"] = true;
  render(<Documents org={org} contextKey="test" />);
  expect(state.args["documents:canReprocess"]).toMatchObject({
    environment: "production",
    documentId: "document",
  });
  expect(screen.getByRole("button", { name: "Reprocessar XML atual" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Reconstruir a situação pelos originais" }),
  ).toBeNull();
});

const invoice = (payload: Record<string, unknown>) => ({
  ...detailFixture,
  payload: {
    kind: "invoice",
    key: captured.key,
    environment: "2",
    number: "7",
    series: "1",
    issuedAt: "2026-10-02T10:00:00-03:00",
    operation: "VENDA DE MERCADORIA",
    issuer: {
      kind: "CNPJ",
      document: "11222333000181",
      name: "Fornecedor",
      stateRegistration: null,
    },
    recipient: null,
    total: "150.00",
    declaredTotals: { vNF: "150.00", vNFTot: "165.30" },
    totals: [],
    nt2026008: { vProdLiqTot: null },
    nt2026006: { gPgtoVinc: null },
    protocol: null,
    purpose: {
      code: "5",
      label: "Nota de crédito",
      creditNoteType: { code: "04", label: "Redução de valores ou quantidades" },
      debitNoteType: null,
      inconsistencies: [],
    },
    ...payload,
  },
});

describe("NF-e purpose and declared totals in the document data", () => {
  /** The row whose label is exactly `label`; its XML tag, when it has one, sits apart. */
  const row = (label: string) => {
    const term = Array.from(document.querySelectorAll("dt")).find(
      (dt) => (dt.querySelector(".fiscal-term") ?? dt.firstChild)?.textContent === label,
    );
    if (!term) throw new Error(`No field ${label}`);
    return { tag: term.querySelector(".fiscal-tag")?.textContent ?? null, term };
  };
  const value = (label: string) => row(label).term.nextElementSibling!.textContent;
  beforeEach(() => {
    state.search = { ...state.search, document: "document" };
    state.queries["documents:canProcess"] = false;
  });
  it("shows NT 2026.008 values only when the XML declares them", () => {
    state.queries["documents:detail"] = invoice({ nt2026008: { vProdLiqTot: "22.45" } });
    const item = {
      item: "1",
      code: "ITEM-69",
      description: "PRODUTO SINTETICO",
      ncm: "21069090",
      cfop: "5102",
      cest: null,
      purchaseOrder: null,
      purchaseOrderItem: null,
      unit: "UN",
      quantity: "2.0000",
      unitPrice: "12.3456789012",
      total: "24.69",
      tributaryUnit: "UN",
      tributaryQuantity: "2.0000",
      tributaryUnitPrice: "12.3456789012",
      gtin: { commercial: "SEM GTIN", tributary: "SEM GTIN" },
      nt2026008: { vUnComLiq: "11.2233445566", vProdLiq: "22.45", vICMSPrevisto: "0.00" },
      taxes: [],
    };
    state.queries["documents:items"] = { page: [item], nextCursor: null };
    render(<Documents org={org} contextKey="test" />);
    // Official descriptions of NT 2026.008 v1.00, page 6, with the tag apart from the label.
    expect(value("Valor total líquido dos produtos ou serviços (sem tributos)")).toBe("R$ 22,45");
    fireEvent.click(screen.getByRole("tab", { name: "Itens" }));
    expect(value("Valor líquido (sem tributos)")).toBe("R$ 22,45");
    // Unit value keeps every declared place, as the DANFE prints it; totals stay in cents.
    expect(value("Valor líquido unitário (sem tributos)")).toBe("R$ 11,2233445566");
    // Zero is declared, so it shows; absence hides the row.
    expect(value("Valor do ICMS previsto")).toBe("R$ 0,00");
    // The declared quantity in pt-BR, every declared digit kept.
    expect(value("Quantidade")).toBe("2,0000 UN");
    cleanup();
    state.queries["documents:detail"] = invoice({ nt2026008: { vProdLiqTot: null } });
    state.queries["documents:items"] = {
      page: [{ ...item, nt2026008: { vUnComLiq: null, vProdLiq: null, vICMSPrevisto: null } }],
      nextCursor: null,
    };
    render(<Documents org={org} contextKey="test" />);
    expect(screen.queryByText(/sem tributos/)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Itens" }));
    expect(screen.queryByText(/sem tributos|ICMS previsto/)).toBeNull();
  });
  it("says what is missing instead of showing zero or a guessed value", () => {
    state.queries["documents:detail"] = invoice({
      declaredTotals: { vNF: "150.00", vNFTot: null },
      purpose: null,
    });
    state.queries["documents:canReprocess"] = true;
    render(<Documents org={org} contextKey="test" />);
    expect(value("Valor total da NF-e com IBS/CBS/IS")).toBe("Não informado no XML");
    expect(value("Finalidade")).toMatch(/^Não extraída nesta versão\. Reprocesse/);
    cleanup();
    // Who cannot reprocess this document is not told to (#962).
    state.queries["documents:canReprocess"] = false;
    render(<Documents org={org} contextKey="test" />);
    expect(value("Finalidade")).toBe("Não extraída nesta versão.");
    expect(screen.queryByRole("button", { name: "Reprocessar XML atual" })).toBeNull();
    cleanup();
    state.queries["documents:detail"] = invoice({
      purpose: {
        code: "1",
        label: "NF-e normal",
        creditNoteType: { code: "09", label: null },
        debitNoteType: null,
        inconsistencies: ["B25.2-10"],
      },
    });
    render(<Documents org={org} contextKey="test" />);
    expect(value("Tipo de nota de crédito")).toBe("Código não previsto no schema · 09");
    expect(screen.getByText("Finalidade inconsistente")).toBeTruthy();
    expect(
      screen.getByText(
        "O XML informa tipo de nota de crédito, mas a finalidade não é Nota de crédito.",
      ),
    ).toBeTruthy();
    // The rule is a secondary reference; the platform has no balance to speak of.
    expect(screen.getByText(/Referência: regra B25\.2-10 da NT 2025\.002\./)).toBeTruthy();
    expect(screen.queryByText(/saldo/)).toBeNull();
  });
});

describe("uma página vazia do filtro de resumos que ainda tem próxima", () => {
  const summaries = { company: "company", completeness: "summary", to: "2026-10-10" };
  it("oferece continuar a busca, diz a página lida e devolve o foco à próxima", () => {
    state.search = summaries;
    state.queries["documents:list"] = { page: [], nextCursor: "mais-antigos", position: null };
    const view = render(<Documents org={org} contextKey="test" />);
    expect(screen.getByText("Nenhum documento na página 1")).toBeTruthy();
    expect(screen.queryByText("Nenhum documento encontrado")).toBeNull();
    const more = screen.getByRole("button", { name: "Continuar a busca" });
    more.focus();
    // The page is read: the button leaves with it while the next one loads.
    state.queries["documents:list"] = undefined;
    fireEvent.click(more);
    expect(state.args["documents:list"]).toEqual(
      expect.objectContaining({ completeness: "summary", cursor: "mais-antigos" }),
    );
    expect(screen.queryByRole("button", { name: "Continuar a busca" })).toBeNull();
    state.queries["documents:list"] = { page: [], nextCursor: "ainda-mais", position: null };
    view.rerender(<Documents org={org} contextKey="test" />);
    expect(screen.getByText("Nenhum documento na página 2")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Continuar a busca" }));
  });
  it("oferece limpar os filtros ao lado de continuar", () => {
    state.search = summaries;
    state.queries["documents:list"] = { page: [], nextCursor: "mais-antigos", position: null };
    render(<Documents org={org} contextKey="test" />);
    const empty = screen.getByRole("heading", {
      name: "Nenhum documento na página 1",
    }).parentElement!;
    fireEvent.click(within(empty).getByRole("button", { name: "Limpar filtros" }));
    expect(state.navigate).toHaveBeenCalled();
  });
  it("ao continuar até o fim sem resultado, o foco vai para o limpar filtros do vazio", () => {
    state.search = summaries;
    state.queries["documents:list"] = { page: [], nextCursor: "ultima", position: null };
    const view = render(<Documents org={org} contextKey="test" />);
    const more = screen.getByRole("button", { name: "Continuar a busca" });
    more.focus();
    state.queries["documents:list"] = undefined;
    fireEvent.click(more);
    state.queries["documents:list"] = { page: [], nextCursor: null, position: null };
    view.rerender(<Documents org={org} contextKey="test" />);
    const empty = screen.getByRole("heading", {
      name: "Nenhum documento encontrado",
    }).parentElement!;
    expect(document.activeElement).toBe(
      within(empty).getByRole("button", { name: "Limpar filtros" }),
    );
  });
  it("no fim dos resumos, a página vazia diz que nada foi encontrado", () => {
    state.search = summaries;
    state.queries["documents:list"] = { page: [], nextCursor: null, position: null };
    render(<Documents org={org} contextKey="test" />);
    expect(screen.getByText("Nenhum documento encontrado")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continuar a busca" })).toBeNull();
  });
  it("fora do filtro de resumos, uma página vazia com próxima tem o vazio comum", () => {
    state.search = { company: "company", status: "authorized" };
    state.queries["documents:list"] = { page: [], nextCursor: "seguinte", position: null };
    render(<Documents org={org} contextKey="test" />);
    expect(screen.getByText("Nenhum documento encontrado")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continuar a busca" })).toBeNull();
  });
});

describe("evento da NFS-e nacional (#986)", () => {
  const key = "35503082112223330001810000000000000042260800000001";
  const event = {
    kind: "service-invoice-event",
    key,
    environment: "2",
    author: { kind: "CNPJ", document: "11222333000181", name: null, stateRegistration: null },
    type: "101101",
    sequence: "1",
    occurredAt: "2026-10-09T09:00:00-03:00",
    registeredAt: "2026-10-09T09:00:02-03:00",
    description: "Cancelamento de NFS-e",
    reason: { code: "2", text: "Serviço não prestado ao tomador" },
    replacementKey: null,
  };
  const version = { ...detailFixture.version, source: "issued-xml", kind: "service-invoice-event" };
  beforeEach(() => {
    state.search = { ...state.search, document: "document" };
    state.queries["documents:canProcess"] = false;
    state.queries["documents:detail"] = {
      ...detailFixture,
      model: "nfse",
      summary: {
        ...captured,
        model: "nfse",
        key,
        kind: "service-invoice-event",
        completeness: "event-only",
        source: "issued-xml",
        fiscalStatus: "cancelled",
      },
      payload: event,
      version,
    };
  });
  it("não gasta leitura na aba Itens, que ele não tem (#1268)", () => {
    render(<Documents org={org} contextKey="test" />);
    fireEvent.click(screen.getByRole("tab", { name: "Itens" }));
    expect(screen.getByText(/não contém os itens/)).toBeTruthy();
    expect(state.args).not.toHaveProperty("documents:items");
  });
  it("mostra o evento, o motivo declarado e o registro, e o lista entre os eventos", () => {
    render(<Documents org={org} contextKey="test" />);
    expect(screen.getAllByText(/Evento da NFS-e/).length).toBeGreaterThan(0);
    expect(screen.getByText("Cancelamento de NFS-e (101101), sequência 1")).toBeTruthy();
    expect(screen.getByText("2 · Serviço não prestado ao tomador")).toBeTruthy();
    // The hour as the XML declares it.
    expect(screen.getByText("09/10/2026 09:00:00")).toBeTruthy();
    expect(screen.getByText("09/10/2026 09:00:02")).toBeTruthy();
    expect(screen.getByText("11.222.333/0001-81")).toBeTruthy();
    state.queries["documents:versions"] = {
      page: ["1", "2"].map((sequence) => ({
        version: {
          ...version,
          id: `v${sequence}`,
          code: "IMPORTED",
          publishedAt: Date.UTC(2026, 9, 9, 12),
        },
        payload: { ...event, sequence },
      })),
      nextCursor: null,
    };
    fireEvent.click(screen.getByRole("tab", { name: "Eventos" }));
    expect(
      screen.getByText("Cancelamento de NFS-e (101101), sequência 1, em 09/10/2026 09:00:00."),
    ).toBeTruthy();
    expect(screen.getAllByText(/XML lido e aceito/)).toHaveLength(2);
    // Two events processed in the same minute differ only by the event itself (#1027).
    for (const sequence of ["1", "2"])
      expect(
        screen.getByRole("button", {
          name: new RegExp(`^Consultar esta versão .*, sequência ${sequence}, `),
        }),
      ).toBeTruthy();
    expect(state.args["documents:versions"]).toMatchObject({ kind: "event" });
  });
});

describe("origem da NFS-e (#1359)", () => {
  const party = (document: string, kind = "CNPJ") => ({
    kind,
    document,
    name: "Parte Sintética",
    stateRegistration: null,
  });
  const show = (source: string, payload: Record<string, unknown> = {}, canReprocess = false) => {
    const key =
      source === "imported-xml"
        ? "nfse:3509502:11222333000181:12345:7"
        : "35503082112223330001810000000000000042260800000001";
    const version = {
      ...detailFixture.version,
      source,
      kind: "service-invoice",
      code: "IMPORTED",
      publishedAt: Date.UTC(2026, 9, 9, 12),
      originalAvailable: true,
    };
    const invoice = {
      kind: "service-invoice",
      key,
      number: "7",
      municipality: "3509502",
      municipalRegistration: null,
      verificationCode: null,
      issuedAt: "2026-10-01T23:30:00-03:00",
      competence: "2026-10-01",
      issuer: party("11222333000181"),
      recipient: party("52998224725", "CPF"),
      total: "150.00",
      serviceCode: "010701",
      description: "Suporte",
      values: [],
      ...payload,
    };
    const summary = { ...captured, model: "nfse", kind: "service-invoice", key, source };
    state.search = { ...state.search, document: "document" };
    state.queries["documents:canProcess"] = true;
    state.queries["documents:canReprocess"] = canReprocess;
    state.queries["documents:list"] = { page: [summary], nextCursor: null };
    state.queries["documents:detail"] = {
      ...detailFixture,
      model: "nfse",
      summary,
      payload: invoice,
      version,
    };
    state.queries["documents:versions"] = {
      page: [{ version, payload: invoice }],
      nextCursor: null,
    };
    render(<Documents org={org} contextKey="test" />);
  };
  it.each([
    [
      "issued-xml",
      "Emitida pela plataforma",
      /NFS-e autorizada e os eventos/,
      /o mesmo da emissão/,
    ],
    [
      "distribution-xml",
      "Recebida pela captura nacional",
      /captura do Ambiente de Dados Nacional/,
      /como a captura o recebeu/,
    ],
    [
      "imported-xml",
      "Lote ABRASF importado",
      /sem consulta ao fisco, validação de XSD/,
      /incluindo todas as NFS-e do lote/,
    ],
  ])("%s tem o próprio nome, texto e download", (source, label, help, download) => {
    show(source);
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText(help)).toBeTruthy();
    if (source !== "imported-xml") expect(screen.queryByText(/lote|sem consulta/i)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Arquivos e histórico" }));
    expect(screen.getByText(download)).toBeTruthy();
    expect(screen.queryAllByText(/do lote/)).toHaveLength(source === "imported-xml" ? 1 : 0);
  });
  it("oferece reprocessar só quando o servidor aceita, e nunca reconstruir", () => {
    show("distribution-xml", {}, true);
    expect(screen.getByRole("button", { name: "Reprocessar XML atual" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Reconstruir/ })).toBeNull();
    cleanup();
    show("imported-xml");
    expect(screen.queryByRole("button", { name: /Reprocessar|Reconstruir/ })).toBeNull();
    expect(document.querySelector(".fiscal-record-actions__divider")).toBeNull();
  });
  it("formata competência e documentos, e diz quando não há tomador", () => {
    show("imported-xml", {
      competence: "2026-09-01T00:00:00",
      issuer: party("52998224725", "CPF"),
    });
    expect(screen.getByText("01/09/2026")).toBeTruthy();
    expect(screen.getByText("Parte Sintética · 529.982.247-25")).toBeTruthy();
    expect(screen.getByText("529.982.247-25")).toBeTruthy();
    cleanup();
    show("distribution-xml", { recipient: null });
    expect(screen.getByText(/Sem CNPJ ou CPF no XML/)).toBeTruthy();
  });
  it("a cópia capturada de uma nota emitida não se diz importada", () => {
    show("issued-xml");
    const { page } = state.queries["documents:versions"] as {
      page: { version: object; payload: object }[];
    };
    state.queries["documents:versions"] = {
      page: page.map((row) => ({
        ...row,
        version: { ...row.version, source: "distribution-xml", code: "DUPLICATE" },
      })),
      nextCursor: null,
    };
    fireEvent.click(screen.getByRole("tab", { name: "Arquivos e histórico" }));
    expect(screen.getByText(/Já registrado antes/)).toBeTruthy();
    expect(screen.queryByText(/importad/i)).toBeNull();
  });
  it.each(["issued-xml", "distribution-xml", "imported-xml"])(
    "%s: a data do fisco tem o nome do DANFSe, não o da data da DPS (#1522)",
    (source) => {
      show(source, { issuedAt: captured.issuedAt });
      const named = () =>
        [...document.querySelectorAll("dt")]
          .filter((term) => /emissão/i.test(term.textContent))
          .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
      expect(named()).toEqual([
        ["Emissão da NFS-e", "02/10/2026"],
        ["Emissão da NFS-e", "02/10/2026"],
      ]);
      cleanup();
      state.search = { company: "company" };
      render(<Documents org={org} contextKey="test" />);
      expect(screen.getByRole("columnheader", { name: "Emissão do documento" })).toBeTruthy();
      expect(screen.queryByRole("columnheader", { name: "Emissão" })).toBeNull();
      cleanup();
      // The NF-e has a single issue date (`dhEmi`), and keeps the plain name.
      state.search = { company: "company", document: "document" };
      state.queries["documents:detail"] = invoice({});
      render(<Documents org={org} contextKey="test" />);
      expect(named()).toEqual([
        ["Emissão", "02/10/2026"],
        ["Data de emissão", "02/10/2026"],
      ]);
    },
  );
  it("a lista mostra a origem da nota", () => {
    show("distribution-xml");
    cleanup();
    state.search = { company: "company" };
    render(<Documents org={org} contextKey="test" />);
    expect(screen.getAllByText(/NFS-e · Recebida pela captura nacional/).length).toBeGreaterThan(0);
  });
});

describe("cancelamento confirmado sem o evento (#1056)", () => {
  const summary = { ...captured, model: "nfse", fiscalStatus: "authorized" } as const;
  const show = (cancellationUnread?: true) => {
    state.search = { ...state.search, document: "document" };
    state.queries["documents:canProcess"] = false;
    state.queries["documents:detail"] = {
      ...detailFixture,
      summary: { ...summary, ...(cancellationUnread ? { cancellationUnread } : {}) },
    };
    return render(<Documents org={org} contextKey="test" />);
  };
  it("o detalhe não mostra a nota como autorizada e diz como tratá-la", () => {
    const { unmount } = show(true);
    expect(screen.getByText("Cancelamento confirmado")).toBeTruthy();
    expect(screen.getByText(/Trate a nota como cancelada/)).toBeTruthy();
    expect(screen.queryByText("Autorizada")).toBeNull();
    unmount();
    show();
    expect(screen.getByText("Autorizada")).toBeTruthy();
    expect(screen.queryByText(/Trate a nota como cancelada/)).toBeNull();
  });
  it("a lista também", () => {
    state.queries["documents:list"] = {
      page: [{ ...summary, cancellationUnread: true }],
      nextCursor: null,
    };
    render(<Documents org={org} contextKey="test" />);
    expect(screen.getAllByText("Cancelamento confirmado").length).toBeGreaterThan(0);
  });
});

it("outra quantidade por página volta à primeira (#1360)", () => {
  state.search = { company: "company", page: 2 };
  state.queries["documents:list"] = {
    page: [captured],
    nextCursor: null,
    position: { page: 2, total: 60 },
  };
  render(<Documents org={org} contextKey="test" />);
  fireEvent.change(screen.getByLabelText("Por página"), { target: { value: "50" } });
  expect(state.search).toMatchObject({ perPage: "50", page: undefined });
});

describe("aba do detalhe no endereço (#1360)", () => {
  const current = () => screen.getByRole("tab", { selected: true }).textContent;
  beforeEach(() => {
    state.queries["documents:detail"] = detailFixture;
    state.queries["documents:canProcess"] = false;
    state.queries["documents:canReprocess"] = false;
    state.queries["documents:versions"] = {
      page: [
        { version: { ...detailFixture.version, id: "antiga" }, payload: detailFixture.payload },
      ],
      nextCursor: null,
    };
    state.search = { company: "company", document: "document" };
  });
  it("troca sem empilhar no histórico, volta aberta e some em Dados", () => {
    render(<Documents org={org} contextKey="test" />);
    expect(current()).toBe("Dados");
    fireEvent.click(screen.getByRole("tab", { name: "JSON" }));
    expect(state.search.aba).toBe("json");
    expect(state.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ replace: true, resetScroll: false }),
    );
    cleanup();
    render(<Documents org={org} contextKey="test" />);
    expect(current()).toBe("JSON");
    fireEvent.click(screen.getByRole("tab", { name: "Dados" }));
    expect(state.search.aba).toBeUndefined();
  });
  it("fica ao trocar de versão e ao voltar à atual", () => {
    state.search = { ...state.search, aba: "arquivos" };
    render(<Documents org={org} contextKey="test" />);
    fireEvent.click(screen.getByRole("button", { name: /^Consultar esta versão/ }));
    expect(state.search.version).toBe("antiga");
    expect(current()).toBe("Arquivos e histórico");
    fireEvent.click(screen.getByRole("button", { name: "Abrir versão atual" }));
    expect(state.search.version).toBeUndefined();
    expect(current()).toBe("Arquivos e histórico");
  });
  it("desconhecida abre Dados", () => {
    state.search = { ...state.search, aba: "inexistente" };
    render(<Documents org={org} contextKey="test" />);
    expect(current()).toBe("Dados");
  });
});

describe("documento que não abre (#1029)", () => {
  const open = (failure: Error) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.queries["documents:detail"] = failure;
    state.queries["documents:canProcess"] = false;
    state.queries["documents:canReprocess"] = false;
    state.search = {
      company: "company",
      document: "document",
      version: "version",
      status: "cancelled",
    };
    // The page's own boundary, as the route has it.
    render(
      <ErrorBoundary>
        <Documents org={org} contextKey="test" />
      </ErrorBoundary>,
    );
  };
  afterEach(() => void vi.restoreAllMocks());

  it("inexistente ou sem acesso, volta à lista com a empresa, o ambiente e os filtros", () => {
    open(new ConvexError({ code: "NOT_FOUND" }));
    expect(screen.getByRole("heading", { level: 1, name: "Documento indisponível" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Voltar à lista de documentos" }));
    const { search } = state.navigate.mock.lastCall![0] as { search: Record<string, unknown> };
    // Without the keys left undefined, which the address does not carry.
    expect(JSON.parse(JSON.stringify(search))).toEqual({
      company: "company",
      env: "sandbox",
      status: "cancelled",
    });
  });

  it("o aviso é do ambiente em que o documento falta: no outro, o mesmo endereço abre a nota", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.queries["documents:served"] = true;
    state.queries["documents:canProcess"] = false;
    state.queries["documents:canReprocess"] = false;
    state.queries["documents:detail"] = new ConvexError({ code: "NOT_FOUND" });
    // Without `env`, the address follows the environment chosen in the shell.
    state.search = { company: "company", document: "document" };
    const view = render(<Documents org={org} contextKey="test" />);
    expect(screen.getByRole("heading", { name: "Documento indisponível" })).toBeTruthy();
    state.environment = "production";
    state.queries["documents:detail"] = detailFixture;
    view.rerender(<Documents org={org} contextKey="test" />);
    expect(screen.queryByText("Documento indisponível")).toBeNull();
    expect(screen.getByRole("button", { name: "Exportar documento e histórico" })).toBeTruthy();
  });

  it("leva o foco perdido ao título do aviso só depois de uma ação da pessoa", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.queries["documents:canProcess"] = false;
    state.queries["documents:canReprocess"] = false;
    state.queries["documents:detail"] = new ConvexError({ code: "NOT_FOUND" });
    state.search = { company: "company", document: "document", version: "version" };
    const tree = (
      <>
        <button type="button">Fora do documento</button>
        <Documents org={org} contextKey="test" />
      </>
    );
    // An address opened directly: nobody pressed anything yet, the focus stays where it is.
    render(tree);
    expect(document.activeElement).toBe(document.body);
    cleanup();

    fireEvent.keyDown(document.body, { key: "Enter" });
    render(tree);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Documento indisponível" }),
    );

    // The focus the person holds somewhere else is not taken.
    cleanup();
    // The same button in the same place, before the document opens beside it.
    const view = render(
      <>
        <button type="button">Fora do documento</button>
        {null}
      </>,
    );
    screen.getByRole("button", { name: "Fora do documento" }).focus();
    view.rerender(tree);
    expect(document.activeElement?.textContent).toBe("Fora do documento");
  });

  it("falha transitória continua com a nova tentativa, que lê o documento de novo", () => {
    open(new Error("Connection lost"));
    expect(screen.queryByText("Documento indisponível")).toBeNull();
    // Answered on the next reading: still loading, no longer the error.
    state.queries["documents:detail"] = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(screen.getByText("Carregando o documento…")).toBeTruthy();
  });
});

describe("limite de leituras de conteúdo por minuto (#1268)", () => {
  const refused = () => new ConvexError({ code: "RATE_LIMITED" });
  const notice = () => screen.queryByText("Muitas consultas em um minuto");
  const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
  const open = (detail: unknown = detailFixture) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.search = { ...state.search, document: "document" };
    state.queries["documents:canProcess"] = false;
    state.queries["documents:detail"] = detail;
    render(<Documents org={org} contextKey="test" />);
  };

  it("a recusa fica na aba que leu, e a nova tentativa lê a mesma página", () => {
    const page = { page: [], nextCursor: "2" };
    state.queries["documents:versions"] = page;
    open();
    tab("Arquivos e histórico");
    state.queries["documents:versions"] = refused();
    fireEvent.click(screen.getByRole("button", { name: /Próxim/ }));
    expect(notice()).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Dados" })).toBeTruthy();
    state.queries["documents:versions"] = page;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(notice()).toBeNull();
    expect(state.args["documents:versions"]).toMatchObject({ cursor: "2" });

    state.queries["documents:versions"] = refused();
    tab("Eventos");
    expect(notice()).toBeTruthy();
    state.queries["documents:versions"] = page;
    tab("Arquivos e histórico");
    expect(notice()).toBeNull();
  });
  it("a recusa ao abrir o documento oferece a nova tentativa", () => {
    open(refused());
    expect(notice()).toBeTruthy();
    state.queries["documents:detail"] = detailFixture;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(screen.getByRole("tab", { name: "Itens" })).toBeTruthy();
  });
});
