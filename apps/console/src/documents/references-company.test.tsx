// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { References } from "./references";

const state = vi.hoisted(() => ({
  asked: [] as Array<{ organizationId: string; company: string }>,
  /** Answers by function name; `consoleCompany:context` falls back to `null`. */
  answers: {} as Record<string, unknown>,
  searches: [] as unknown[],
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(fn);
    if (name === "references:search") state.searches.push(args);
    if (name !== "consoleCompany:context") return state.answers[name];
    const { organizationId, company } = args as { organizationId: string; company: string };
    state.asked.push({ organizationId, company });
    return state.answers[name] ?? null;
  },
}));
const org = (id: string) =>
  ({
    id,
    slug: id,
    role: "owner",
    capabilities: { manageOrganization: true },
  }) as unknown as Parameters<typeof References>[0]["org"];
beforeEach(() => {
  localStorage.clear();
  state.asked = [];
  state.answers = {};
  state.searches = [];
});
afterEach(cleanup);

it("troca de organização usa a empresa lembrada da nova organização", () => {
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  localStorage.setItem("fnfe:console-company:b", "empresa-b");
  const view = render(<References org={org("a")} contextKey="k" />);
  expect(state.asked.at(-1)).toEqual({ organizationId: "a", company: "empresa-a" });
  view.rerender(<References org={org("b")} contextKey="k" />);
  expect(state.asked.at(-1)).toEqual({ organizationId: "b", company: "empresa-b" });
  expect(screen.getByLabelText("Empresa da consulta")).toBeTruthy();
});

it("a lembrada que foi arquivada não abre a consulta e é esquecida (#1040)", () => {
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "consoleCompany:context": { ...company, archived: true },
  };
  render(<References org={org("a")} contextKey="k" />);
  expect(screen.queryByLabelText(/Data de referência/)).toBeNull();
  expect(localStorage.getItem("fnfe:console-company:a")).toBeNull();
});

it("a data de referência nasce no dia de Brasília, não no de UTC", () => {
  // 22:30 de 09/12 em Brasília já é 10/12 em UTC.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 10, 1, 30));
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "consoleCompany:context": {
      id: "empresa-a",
      name: "Empresa Fictícia",
      cnpj: "11222333000181",
      kind: "declared",
      canRead: true,
    },
  };
  render(<References org={org("a")} contextKey="k" />);
  vi.useRealTimers();
  expect((screen.getByLabelText(/Data de referência/) as HTMLInputElement).value).toBe(
    "2026-12-09",
  );
});
const company = {
  id: "empresa-a",
  name: "Empresa Fictícia",
  cnpj: "11222333000181",
  kind: "declared",
  canRead: true,
  canWrite: false,
  canManage: false,
};
it("tabela ainda não publicada é um aviso, sem erro no console do navegador", () => {
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "consoleCompany:context": company,
    "references:search": { unavailable: true, dataset: "ncm", date: "2026-12-10" },
  };
  render(<References org={org("a")} contextKey="k" />);
  // The company field keeps its own live region, empty while its list is closed.
  const notice = screen.getByText(/Tabela ainda indisponível/).closest('[role="status"]');
  expect(notice).not.toBeNull();
  // The query follows the table: no retry to press, and nothing reads as a failure.
  expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(logged).not.toHaveBeenCalled();
});
