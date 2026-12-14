// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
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
const row = {
  id: "issuance-1",
  state: "authorized",
  operationState: "succeeded",
  cancellation: null,
  series: "1",
  number: "7",
  nfseNumber: null,
  market: "domestic",
  target: "producao-restrita",
  takerName: "Tomador Fictício",
  issueDate: "2026-10-09",
  competence: "2026-10",
  transport: "simulated",
  amount: { value: "100.00", currency: "BRL" },
  rejections: [],
  origin: { kind: "console" },
  createdAt: Date.UTC(2026, 9, 9, 15),
};
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Fn, args: unknown) => lookup(fn, args),
  usePaginatedQuery: (fn: Fn, args: unknown) => {
    lookup(fn, args);
    return { results: [row], status: "Exhausted", loadMore: vi.fn(), isLoading: false };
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
const work = (search: IssuanceSearch, change = vi.fn()) => {
  render(
    <IssuanceWork
      org={org}
      contextKey="k"
      scope={scope}
      search={search}
      change={change}
      actions={null}
    />,
  );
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

it("situação desconhecida ou data que não é um dia na URL não filtram", () => {
  work({ company: "company", state: "toString", from: "09/10/2026", to: "abc" });
  expect(listArgs()).not.toHaveProperty("state");
  expect(listArgs()).not.toHaveProperty("from");
  expect(listArgs()).not.toHaveProperty("to");
  expect(screen.queryByText(/Confira o período/)).toBeNull();
});

it("filtrar e limpar escrevem na URL, sem levar a página ao topo", () => {
  const change = work({ company: "company" });
  fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "cancelled" } });
  fireEvent.change(screen.getByLabelText("Pedida desde"), { target: { value: "2026-10-01" } });
  fireEvent.click(screen.getByRole("button", { name: "Filtrar" }));
  expect(change).toHaveBeenLastCalledWith(
    { company: "company", state: "cancelled", from: "2026-10-01" },
    { resetScroll: false },
  );
  cleanup();
  const cleared = work({ company: "company", state: "cancelled" });
  fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
  expect(cleared).toHaveBeenLastCalledWith({ company: "company" }, { resetScroll: false });
});

it("abrir uma emissão leva os filtros na URL, para a volta à lista", () => {
  const search = { company: "company", state: "authorized", from: "2026-10-01" } as const;
  const change = work(search);
  fireEvent.click(screen.getByRole("button", { name: "DPS série 1 nº 7" }));
  expect(change).toHaveBeenLastCalledWith({ ...search, issuance: "issuance-1" });
});

it("voltar de uma emissão leva os filtros de volta à lista", () => {
  const search = { company: "company", state: "authorized", issuance: "issuance-1" } as const;
  const change = work(search);
  fireEvent.click(screen.getByRole("button", { name: "Voltar à lista de emissões" }));
  expect(change).toHaveBeenLastCalledWith(
    { company: "company", state: "authorized" },
    { resetScroll: false },
  );
});
