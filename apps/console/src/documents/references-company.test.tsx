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
const rtcManifest = (dataset: string) => ({
  dataset,
  version: "2026-12-10-abcdef0123456789",
  source: "Portal da NF-e / IT 2025.002",
  sourceUrl: "https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=x",
  sourceVersion: "IT 2025.002 v1.71",
  retrievedAt: "2026-12-10T12:00:00.000Z",
  asOf: "2026-12-10",
  coverage: "snapshot",
  sourceSha256: "0".repeat(64),
  contentSha256: "1".repeat(64),
  count: 1,
  termsUrl: "https://www.nfe.fazenda.gov.br/portal/",
  redistribution: "review-required",
  terms: "Consulta.",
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
const row = (code: string, details: Record<string, unknown>) => ({
  code,
  description: `Código inventado ${code}`,
  state: null,
  validFrom: "2026-01-01",
  validTo: null,
  status: "valid",
  details,
});
it("CST leva às suas classificações, e o cClassTrib mostra CST, reduções e artigo da LC", () => {
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "consoleCompany:context": company,
    "references:search": {
      manifest: rtcManifest("cst-ibs-cbs"),
      date: "2026-12-10",
      nextCursor: null,
      page: [
        row("900", {
          kind: "cst-ibs-cbs",
          ind_gIBSCBS: 1,
          ind_gIBSCBSMono: 0,
          ind_gRed: 1,
          ind_gDif: 0,
          ind_gTransfCred: 0,
          ind_gCredPresIBSZFM: 0,
          ind_gAjusteCompet: 0,
          ind_RedutorBC: 0,
        }),
      ],
    },
  };
  render(<References org={org("a")} contextKey="k" />);
  fireEvent.change(screen.getByLabelText("Tabela"), { target: { value: "cst-ibs-cbs" } });
  expect(screen.getByText("Situação tributária do IBS e da CBS (CST)")).toBeTruthy();
  expect(screen.getByText("ind_gIBSCBS=1, ind_gRed=1")).toBeTruthy();
  expect(screen.getByText(/Código exato usa 3 dígitos/)).toBeTruthy();
  const flags = Object.fromEntries(
    [
      "ind_gTribRegular",
      "ind_gCredPresOper",
      "ind_gMonoPadrao",
      "ind_gMonoReten",
      "ind_gMonoRet",
      "ind_gpBioDiferenca",
      "ind_gEstornoCred",
      "indNFeABI",
      "indNFCe",
      "indCTe",
      "indCTeOS",
      "indBPe",
      "indBPeTA",
      "indBPeTM",
      "indNF3e",
      "indNFSe",
      "indNFSeVia",
      "indNFCom",
      "indNFAg",
      "indNFGas",
      "indDERE",
      "indDIR",
      "indDUIMP",
    ].map((name) => [name, 0]),
  );
  state.answers["references:search"] = {
    manifest: { ...rtcManifest("cclasstrib"), parent: { dataset: "cst-ibs-cbs", version: "v" } },
    date: "2026-12-10",
    nextCursor: null,
    page: [
      row("900001", {
        kind: "cclasstrib",
        cst: "900",
        note: "Descrição inventada.",
        legalBasis: "Art. 999",
        link: "https://example.invalid/lei#art999",
        rateType: "Padrão",
        pRedIBS: "60",
        pRedCBS: "33.5",
        ...flags,
        indNFe: 1,
        tpRBSN: 1,
        tpDoacao: 0,
        annex: null,
        updatedOn: "2026-10-01",
      }),
    ],
  };
  fireEvent.click(screen.getByRole("button", { name: "Ver classificações (cClassTrib)" }));
  expect(state.searches.at(-1)).toMatchObject({ dataset: "cclasstrib", q: "900" });
  expect((screen.getByLabelText("Código ou descrição") as HTMLInputElement).value).toBe("900");
  expect(screen.getByText("60,00%")).toBeTruthy();
  expect(screen.getByText("33,50%")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Art. 999" }).getAttribute("href")).toBe(
    "https://example.invalid/lei#art999",
  );
  expect(screen.getByText("indNFe=1")).toBeTruthy();
  expect(screen.getByText("Descrição da classificação")).toBeTruthy();
});
it("cCredPres mostra a alíquota em % ou a regra como a IT escreveu, por tributo", () => {
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "consoleCompany:context": company,
    "references:search": {
      manifest: rtcManifest("ccredpres"),
      date: "2026-12-10",
      nextCursor: null,
      page: [
        row("70", {
          kind: "ccredpres",
          apropriaViaNF: 1,
          apropriaViaEvento: 0,
          indDeduzCredPres: null,
          ind_gCBSCredPres: 1,
          ind_gIBSCredPres: 1,
          aliquotaCBS: "Alíquota fixa",
          pAliqCredPresCBS: "7",
          pAliqCredPresCBSText: null,
          aliquotaIBS: "Alíquota fixa",
          pAliqCredPresIBS: null,
          pAliqCredPresIBSText: "I - 7,5% (inventado);\nII - 13,5%.",
          pRedTransicaoIBS: null,
          cClassTribNota: "Com incidência de CBS",
          dIniVigCBS: "2027-01-01",
          dFimVigCBS: null,
          dIniVigIBS: "2029-01-01",
          dFimVigIBS: null,
          indDecPag: 0,
          indNFe: 1,
          indNFCe: 0,
          indCTe: 0,
          indNFSe: 0,
        }),
      ],
    },
  };
  render(<References org={org("a")} contextKey="k" />);
  fireEvent.change(screen.getByLabelText("Tabela"), { target: { value: "ccredpres" } });
  expect(screen.getByText("CBS: Alíquota fixa: 7,00%")).toBeTruthy();
  expect(screen.getByText("IBS: Alíquota fixa")).toBeTruthy();
  expect(screen.getByText("Alíquotas e reduções por extenso")).toBeTruthy();
  expect(screen.getByText(/II - 13,5%/)).toBeTruthy();
  expect(
    screen.getByText("apropriaViaNF=1, ind_gCBSCredPres=1, ind_gIBSCredPres=1, indNFe=1"),
  ).toBeTruthy();
});
it("tabela ainda não publicada é um aviso, sem erro no console do navegador", () => {
  localStorage.setItem("fnfe:console-company:a", "empresa-a");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  state.answers = {
    "deployment:current": { environment: "sandbox" },
    "consoleCompany:context": company,
    "references:search": { unavailable: true, dataset: "ncm", date: "2026-12-10" },
  };
  render(<References org={org("a")} contextKey="k" />);
  const notice = screen.getByRole("status");
  expect(notice.textContent).toContain("Tabela ainda indisponível");
  // The query follows the table: no retry to press, and nothing reads as a failure.
  expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(logged).not.toHaveBeenCalled();
});
