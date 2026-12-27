// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import type { IssuanceScope } from "./municipality";
import type { Organization } from "../organizations/organizations";
import { Issuances, IssuanceWork } from "./issuances";
import { NfeIssuances } from "./nfe-issuances";
import { FixedProductEnvironment } from "../lib/product-environment";

/**
 * Emissões follows the environment chosen in the shell (ADR 0013): in Produção on the site, the
 * company's release comes first, and the list is read only once the company was released. Every
 * query is replaced; nothing reaches a tax authority.
 */
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  asked: [] as { name: string; args: unknown }[],
  search: {} as Record<string, string>,
  companies: [] as { id: string; name: string; cnpj: string; kind: string }[],
  navigate: vi.fn(),
}));
type Fn = Parameters<typeof getFunctionName>[0];
const lookup = (fn: Fn, args: unknown) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(fn);
  state.asked.push({ name, args });
  if (name === "consoleCompany:context" && state.companies.length) {
    const company = state.companies.find(({ id }) => id === (args as { company: string }).company);
    return company ? { ...company, canRead: true } : null;
  }
  return state.queries[name];
};
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Fn, args: unknown) => lookup(fn, args),
  usePaginatedQuery: (fn: Fn, args: unknown) => {
    lookup(fn, args);
    const results = getFunctionName(fn) === "companies:list" ? state.companies : [];
    return { results, status: "Exhausted", loadMore: vi.fn(), isLoading: false };
  },
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Fn, args: unknown) => lookup(fn, args),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ organizationSlug: "equipe" }),
  useNavigate: () => state.navigate,
  useSearch: () => state.search,
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.asked = [];
  state.search = {};
  state.companies = [];
  state.navigate.mockReset();
  localStorage.clear();
});

const org = {
  id: "org",
  slug: "equipe",
  role: "owner",
  capabilities: { operateDocuments: true, manage: true },
} as unknown as Organization;
const scope = {
  organizationId: "org",
  companyId: "company",
  environment: "production",
} as unknown as IssuanceScope;
const status = (state: "none" | "released" | "withdrawn" | "cut") => ({
  available: true,
  state,
  blocked: false,
  updatedAt: state === "released" ? Date.UTC(2026, 11, 6, 15) : null,
  canManage: true,
  requirements: { declared: true, certificate: true, profile: true },
  terms: "emissao-fiscal-2026-12-06",
  acceptedTerms: null,
  stripe: { on: 0, awaiting: 0, projects: [] },
});
const work = () =>
  render(
    <FixedProductEnvironment environment="production">
      <IssuanceWork
        org={org}
        contextKey="k"
        scope={scope}
        search={{}}
        change={() => {}}
        actions={null}
      />
    </FixedProductEnvironment>,
  ).container;

describe("endereço de uma emissão com o ambiente (#1353)", () => {
  const address = (chosen: "sandbox" | "production", env?: string) => {
    state.asked = [];
    state.search = { company: "company", issuance: "is1", ...(env ? { env } : {}) };
    state.queries = {
      "deployment:current": { environment: "sandbox" },
      "consoleCompany:context": {
        id: "company",
        name: "Empresa",
        cnpj: "11444777000161",
        kind: "declared",
        canRead: true,
      },
    };
    const choose = vi.fn();
    render(
      <FixedProductEnvironment environment={chosen} onChoose={choose}>
        <Issuances org={org} contextKey="k" />
      </FixedProductEnvironment>,
    );
    const asked = state.asked.filter(({ name }) => name.startsWith("issuance"));
    return { choose, asked };
  };

  it.each([
    ["sandbox", "production", "Trocar para Produção"],
    ["production", "sandbox", "Trocar para Sandbox"],
  ] as const)("com o painel em %s, o de %s oferece a troca e nada lê", (chosen, env, label) => {
    const { choose, asked } = address(chosen, env);
    expect(asked).toEqual([]);
    expect(choose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(choose).toHaveBeenCalledWith(env);
  });

  it("no mesmo ambiente, ou sem dizer qual, lê o do painel", () => {
    for (const env of ["production", undefined]) {
      expect(address("production", env).asked[0]?.args).toMatchObject({
        environment: "production",
      });
      expect(screen.queryByRole("button", { name: /^Trocar para/ })).toBeNull();
      cleanup();
    }
  });
});

describe("empresa em que Emissões abre (#1158)", () => {
  const demo = { id: "demo", name: "Demonstração", cnpj: "00000000000191", kind: "demonstration" };
  const own = { id: "a", name: "Empresa A", cnpj: "11222333000181", kind: "declared" };
  const other = { id: "b", name: "Empresa B", cnpj: "11444777000161", kind: "declared" };
  const screens = [
    ["NFS-e", Issuances, "issuanceConsole:context", "company"],
    ["NF-e", NfeIssuances, "nfeIssuanceConsole:profile", "companyId"],
  ] as const;
  const open = (Screen: typeof Issuances, companies: typeof state.companies, company?: string) => {
    localStorage.setItem("fnfe:console-company:org", "demo");
    state.companies = companies;
    state.search = company ? { company } : {};
    state.queries = {
      "deployment:current": { environment: "sandbox" },
      "issuanceConsole:context": {
        companyId: "demo",
        company: { ...demo, demonstration: true },
        canIssue: false,
        transport: "simulated",
        productionGate: null,
      },
    };
    render(
      <FixedProductEnvironment environment="sandbox">
        <Screen org={org} contextKey="k" />
      </FixedProductEnvironment>,
    );
  };
  const worked = (query: string, key: string) =>
    (state.asked.findLast(({ name }) => name === query)!.args as Record<string, string>)[key];

  it.each(screens)(
    "%s: lembrada a demonstração, abre na única declarada; com duas, fica nela",
    (_, Screen, query, key) => {
      open(Screen, [demo, own]);
      expect(worked(query, key)).toBe("a");
      cleanup();
      open(Screen, [demo, own, other]);
      expect(worked(query, key)).toBe("demo");
      expect(screen.getByText(/Escolha uma empresa declarada/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Abrir Empresa/ })).toBeNull();
    },
  );

  it.each(screens)(
    "%s: a demonstração pedida na URL abre e leva à única declarada",
    (_, Screen, query, key) => {
      open(Screen, [demo, own], "demo");
      expect(worked(query, key)).toBe("demo");
      fireEvent.click(screen.getByRole("button", { name: "Abrir Empresa A" }));
      expect(state.navigate.mock.lastCall?.[0]).toMatchObject({ search: { company: "a" } });
    },
  );
});

describe("Emissões em Produção no site", () => {
  it("antes da liberação, só a liberação: nenhuma leitura da lista de Produção", () => {
    state.queries = {
      "deployment:current": { environment: "sandbox" },
      "issuanceConsole:context": {
        companyId: "company",
        company: { name: "Empresa", cnpj: "11444777000161", demonstration: false },
        canIssue: false,
        transport: "producao",
        productionGate: { open: false, since: null },
      },
      "issuanceFiscal:status": status("none"),
    };
    const view = work();
    expect(screen.getByRole("button", { name: "Ativar emissão real" })).toBeTruthy();
    expect(view.textContent).not.toContain("As DPS desta empresa vão à Sefin Nacional");
    const names = state.asked.map((each) => each.name);
    expect(names).not.toContain("issuanceConsole:list");
    expect(state.asked.find((each) => each.name === "issuanceConsole:context")?.args).toMatchObject(
      { environment: "production" },
    );
  });

  it("liberada, a liberação, a nota de Produção e a lista do ambiente", () => {
    state.queries = {
      "deployment:current": { environment: "sandbox" },
      "issuanceConsole:context": {
        companyId: "company",
        company: { name: "Empresa", cnpj: "11444777000161", demonstration: false },
        canIssue: true,
        transport: "producao",
        productionGate: { open: true, since: Date.UTC(2026, 11, 6, 15) },
      },
      "issuanceFiscal:status": status("released"),
      "nfseProfiles:get": { opSimpNac: 1, activities: [], version: 1 },
    };
    const view = work();
    expect(view.textContent).toContain("Emissão real ativa");
    expect(view.textContent).toContain("As DPS desta empresa vão à Sefin Nacional");
    expect(state.asked.find((each) => each.name === "issuanceConsole:list")?.args).toMatchObject({
      environment: "production",
    });
  });

  it("fora do ar, a lista fica, sem a nota de Produção nem Nova emissão", () => {
    for (const release of ["withdrawn", "cut"] as const) {
      state.asked = [];
      state.queries = {
        "deployment:current": { environment: "sandbox" },
        "issuanceConsole:context": {
          companyId: "company",
          company: { name: "Empresa", cnpj: "11444777000161", demonstration: false },
          canIssue: false,
          transport: "producao",
          productionGate: null,
        },
        "issuanceFiscal:status": status(release),
      };
      const view = work();
      expect(view.textContent, release).not.toContain("As DPS desta empresa vão à Sefin Nacional");
      expect(screen.queryByRole("button", { name: "Nova emissão" }), release).toBeNull();
      expect(state.asked.map((each) => each.name)).toContain("issuanceConsole:list");
      cleanup();
    }
  });

  it("no Sandbox, nada da liberação nem da nota de Produção", () => {
    state.queries = {
      "deployment:current": { environment: "sandbox" },
      "issuanceConsole:context": {
        companyId: "company",
        company: { name: "Empresa", cnpj: "11444777000161", demonstration: false },
        canIssue: true,
        transport: "simulated",
        productionGate: null,
      },
      "nfseProfiles:get": { opSimpNac: 1, activities: [], version: 1 },
    };
    render(
      <IssuanceWork
        org={org}
        contextKey="k"
        scope={{ ...scope, environment: "sandbox" }}
        search={{}}
        change={() => {}}
        actions={null}
      />,
    );
    expect(state.asked.map((each) => each.name)).not.toContain("issuanceFiscal:status");
    expect(document.body.textContent).toContain("Ambiente simulado");
  });
});
