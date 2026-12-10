// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

it("CFOP mostra título, indicadores da IT e nota explicativa com a versão da fonte", () => {
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "consoleCompany:context": {
      id: "empresa-a",
      name: "Empresa Fictícia",
      cnpj: "11222333000181",
      kind: "declared",
      canRead: true,
      canWrite: false,
      canManage: false,
    },
    "references:search": {
      manifest: {
        dataset: "cfop",
        version: "2026-09-24-abcdef0123456789",
        source: "Portal da NF-e / IT 2023.002",
        sourceUrl: "https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=x",
        sourceVersion: "IT 2023.002 v2.10",
        retrievedAt: "2026-09-24T12:00:00.000Z",
        asOf: "2026-09-24",
        coverage: "intervals",
        sourceSha256: "0".repeat(64),
        contentSha256: "1".repeat(64),
        count: 1,
        termsUrl: "https://www.nfe.fazenda.gov.br/portal/",
        redistribution: "review-required",
        terms: "Consulta.",
      },
      date: "2026-09-24",
      nextCursor: null,
      page: [
        {
          code: "9902",
          description: "Operação inventada para o teste.",
          state: null,
          validFrom: "2006-01-01",
          validTo: null,
          status: "valid",
          details: {
            kind: "cfop",
            note: "Nota inventada.",
            indNFe: 1,
            indComunica: 0,
            indTransp: 0,
            indDevol: 0,
            indRetor: 0,
            indAnula: 0,
            indRemes: 0,
            indComb: 2,
            indExcIBSCBS: 1,
          },
        },
      ],
    },
  };
  render(<References org={org("a")} contextKey="k" />);
  fireEvent.change(screen.getByLabelText("Tabela"), { target: { value: "cfop" } });
  expect(state.searches.at(-1)).toMatchObject({ dataset: "cfop", companyId: "empresa-a" });
  expect(screen.getByText("Código Fiscal de Operações e Prestações")).toBeTruthy();
  expect(screen.getByText("Operação inventada para o teste.")).toBeTruthy();
  expect(screen.getByText("indNFe=1, indComb=2, indExcIBSCBS=1")).toBeTruthy();
  expect(screen.getByText("Nota explicativa")).toBeTruthy();
  expect(screen.getByText("IT 2023.002 v2.10")).toBeTruthy();
  expect(screen.getByText(/Código exato usa 4 dígitos/)).toBeTruthy();
});
