// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";
import type { IssuanceScope } from "./municipality";
import type { Organization } from "../organizations/organizations";
import { IssuanceWork, type IssuanceSearch } from "./issuances";

/**
 * The list's filters live in the URL: a reload, a shared link and the way back from an issuance
 * keep situation and period. Every query is replaced; nothing reaches a tax authority.
 */
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  asked: [] as { name: string; args: unknown }[],
}));
type Fn = Parameters<typeof getFunctionName>[0];
const lookup = (fn: Fn, args: unknown) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(fn);
  state.asked.push({ name, args });
  return state.queries[name];
};
/** A row of the list as the server sends it: only what the table shows. */
type Row = FunctionReturnType<typeof api.issuanceConsole.list>["page"][number];
const authorized: Row = {
  id: "issuance-1" as Row["id"],
  state: "authorized",
  operationState: null,
  cancellation: null,
  series: "1",
  number: 7,
  nfseNumber: null,
  market: "domestic",
  target: "producao-restrita",
  takerName: "Tomador Fictício",
  issueDate: "2026-10-09",
  competence: "2026-10",
  transport: "simulated",
  amount: { value: "100.00", currency: "BRL" },
  code: null,
  rejections: [],
  origin: { kind: "console", integration: null },
};
const rows = vi.hoisted(() => ({
  page: [] as unknown[],
  /** The status of the list of each situation; without one, everything is loaded. */
  status: {} as Record<string, string>,
}));
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Fn, args: unknown) => lookup(fn, args),
  usePaginatedQuery: (fn: Fn, args: unknown) => {
    lookup(fn, args);
    const status = rows.status[(args as { state?: string }).state ?? ""] ?? "Exhausted";
    return { results: rows.page, status, loadMore: vi.fn(), isLoading: false };
  },
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Fn, args: unknown) => lookup(fn, args),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: () => vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ organizationSlug: "equipe" }),
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
beforeEach(() => {
  rows.page = [authorized];
  rows.status = {};
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  state.queries = {
    "deployment:current": { environment: "sandbox" },
    "issuanceConsole:context": {
      companyId: "company",
      company: { name: "Empresa", cnpj: "11444777000161", demonstration: false },
      canIssue: false,
      transport: "simulated",
      productionGate: null,
    },
  };
});
afterEach(() => {
  cleanup();
  state.asked = [];
});

const org = {
  id: "org",
  slug: "equipe",
  role: "viewer",
  capabilities: { operateDocuments: false },
} as unknown as Organization;
const scope = {
  organizationId: "org",
  companyId: "company",
  environment: "sandbox",
} as unknown as IssuanceScope;
const page = (search: IssuanceSearch, change = vi.fn()) => (
  <IssuanceWork
    org={org}
    contextKey="k"
    scope={scope}
    search={search}
    change={change}
    actions={null}
  />
);
const work = (search: IssuanceSearch, change = vi.fn()) => {
  render(page(search, change));
  return change;
};
const listArgs = () => state.asked.findLast((each) => each.name === "issuanceConsole:list")?.args;

it("lê situação e período da URL, em dias de Brasília, como num recarregamento", () => {
  work({ company: "company", state: "rejected", from: "2026-10-09", to: "2026-10-10" });
  expect(listArgs()).toMatchObject({
    state: "rejected",
    from: Date.UTC(2026, 9, 9, 3),
    to: Date.UTC(2026, 9, 11, 3) - 1,
  });
  expect((screen.getByLabelText("Situação") as HTMLSelectElement).value).toBe("rejected");
  expect((screen.getByLabelText("Pedida desde") as HTMLInputElement).value).toBe("2026-10-09");
  expect((screen.getByLabelText("Pedida até") as HTMLInputElement).value).toBe("2026-10-10");
});

it("a coluna diz que a data é a da DPS, não a da NFS-e que Documentos mostra (#1522)", () => {
  work({ company: "company" });
  expect(screen.getByRole("columnheader", { name: "Emissão da DPS" })).toBeTruthy();
  expect(screen.queryByRole("columnheader", { name: "Emissão" })).toBeNull();
  expect(screen.getByText("09/10/2026")).toBeTruthy();
});

it("filtrar e limpar escrevem na URL, sem levar a página ao topo", () => {
  const change = work({ company: "company" });
  fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "cancelled" } });
  fireEvent.change(screen.getByLabelText("Pedida desde"), { target: { value: "2026-10-01" } });
  fireEvent.click(screen.getByRole("button", { name: "Filtrar" }));
  expect(change).toHaveBeenLastCalledWith(
    { company: "company", env: "sandbox", state: "cancelled", from: "2026-10-01" },
    { resetScroll: false },
  );
  cleanup();
  const cleared = work({ company: "company", state: "cancelled" });
  fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
  expect(cleared).toHaveBeenLastCalledWith(
    { company: "company", env: "sandbox" },
    { resetScroll: false },
  );
});

it("voltar de uma emissão leva os filtros de volta à lista", () => {
  const search = { company: "company", state: "authorized", issuance: "issuance-1" } as const;
  const change = work(search);
  fireEvent.click(screen.getByRole("button", { name: "Voltar à lista de emissões" }));
  expect(change).toHaveBeenLastCalledWith(
    { company: "company", env: "sandbox", state: "authorized" },
    { resetScroll: false },
  );
});

it("a tabela mostra o primeiro código do fisco na emissão rejeitada", () => {
  rows.page = [
    authorized,
    {
      ...authorized,
      id: "issuance-2" as Row["id"],
      number: 8,
      state: "rejected",
      code: "ADN_REJECTED",
      rejections: [{ code: "E0312", message: "Rejeição sintética" }],
    },
    {
      ...authorized,
      id: "issuance-3" as Row["id"],
      number: 9,
      state: "rejected",
      code: "DPS_SCHEMA_INVALID",
      rejections: [],
    },
  ] satisfies Row[];
  work({ company: "company" });
  const table = screen.getByRole("table", { name: "Emissões" });
  expect(within(table).getByText("E0312")).toBeTruthy();
  // Without a code from the tax authority, the platform's own code, by its label.
  expect(within(table).getByText("DPS fora do XSD oficial, não enviada")).toBeTruthy();
});

it("carregar mais anuncia o total, e outro filtro já em cache não herda o aviso (#1027)", () => {
  rows.status = { "": "CanLoadMore", rejected: "CanLoadMore" };
  const said = () => screen.queryByText(/^Lista de emissões agora com/)?.textContent;
  const ask = () => fireEvent.click(screen.getByRole("button", { name: "Carregar mais emissões" }));
  const all = { company: "company" };
  const rejected = { company: "company", state: "rejected" } as const;
  const view = render(page(all));
  ask();
  rows.status[""] = "LoadingMore";
  view.rerender(page(all));
  view.rerender(page(rejected));
  expect(said()).toBeUndefined();
  ask();
  rows.page = [authorized, { ...authorized, id: "issuance-2", number: 8 }];
  rows.status.rejected = "Exhausted";
  view.rerender(page(rejected));
  expect(said()).toBe("Lista de emissões agora com 2 itens. Não há mais itens.");
  rows.status[""] = "CanLoadMore";
  view.rerender(page(all));
  expect(said()).toBeUndefined();
});

it("empresa arquivada lista e abre o que emitiu, sem oferecer nota nova (#1040)", () => {
  const operator = { ...org, role: "owner", capabilities: { operateDocuments: true } };
  const work = (archived: boolean, search: IssuanceSearch = {}) =>
    render(
      <IssuanceWork
        org={operator as unknown as Organization}
        contextKey="k"
        scope={scope}
        search={search}
        change={vi.fn()}
        actions={document.body.appendChild(document.createElement("span"))}
        archived={archived}
      />,
    );
  state.queries["issuanceConsole:context"] = {
    ...(state.queries["issuanceConsole:context"] as object),
    canIssue: true,
  };
  state.queries["nfseProfiles:get"] = { version: 1, activities: [] };
  work(false);
  expect(screen.getByRole("button", { name: "Nova emissão" })).toBeTruthy();
  cleanup();
  work(true);
  expect(screen.queryByRole("button", { name: "Nova emissão" })).toBeNull();
  expect(screen.getByText("Tomador Fictício")).toBeTruthy();
  cleanup();
  // The direct address of the form says why instead of opening it.
  work(true, { view: "new" });
  expect(screen.getByText("Uma empresa arquivada não emite notas novas.")).toBeTruthy();
  expect(screen.queryByText(/Seu papel não permite/)).toBeNull();
});
