// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { connectPlan, grantSteps, matchingKey, resumeChoice, servedScopes } from "./connect-system";
import { Projects } from "./projects";

// Relógio fixo: as fixtures são relativas a este instante, longe de virada de dia e de mês
// (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

// "Conectar meu sistema" (#512): project, grants and key in one path, resumable from the server.

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  pages: {} as Record<string, unknown[]>,
  status: {} as Record<string, string>,
  asked: [] as string[],
  loadMore: vi.fn(),
  call: vi.fn(),
  navigate: vi.fn(),
  /** The environment chosen in the shell. */
  environment: "sandbox" as "sandbox" | "production",
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
    offered: ["sandbox", "production"],
    choose: vi.fn(),
  }),
}));
type Fn = Parameters<typeof getFunctionName>[0];
const lookup = (fn: Fn, args: unknown) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(fn);
  state.asked.push(name);
  return state.queries[name];
};
// O useQuery real redesenha a tela pela assinatura; este lê os dados no render. Com o React
// Compiler (#166), um rerender com as mesmas props devolve a árvore memorizada e a tela não
// relê o mock: o rerender que troca os dados passa uma organização nova.
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Fn, args: unknown) => lookup(fn, args),
  usePaginatedQuery: (fn: Fn) => {
    state.asked.push(getFunctionName(fn));
    return {
      results: state.pages[getFunctionName(fn)] ?? [],
      status: state.status[getFunctionName(fn)] ?? "Exhausted",
      loadMore: state.loadMore,
    };
  },
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Fn, args: unknown) => lookup(fn, args),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: (fn: Fn) => (args: unknown) => state.call(getFunctionName(fn), args),
  useAction: (fn: Fn) => (args: unknown) => state.call(getFunctionName(fn), args),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: (props: { to: string; params: Record<string, string>; children: ReactNode }) => (
    <a
      href={Object.entries(props.params).reduce(
        (to, [key, value]) => to.replace(`$${key}`, value),
        props.to,
      )}
    >
      {props.children}
    </a>
  ),
  useNavigate: () => state.navigate,
}));
afterEach(() => {
  cleanup();
  state.environment = "sandbox";
  state.queries = {};
  state.pages = {};
  state.status = {};
  state.asked = [];
  state.loadMore.mockReset();
  state.call.mockReset();
  state.navigate.mockReset();
});

type Org = Parameters<typeof Projects>[0]["org"];
const admin = {
  id: "org",
  slug: "equipe",
  role: "admin",
  capabilities: { manageIntegrations: true, manageOrganization: true },
} as unknown as Org;
const allScopes = [
  "companies:read",
  "documents:read",
  "documents:import",
  "documents:issue",
  "webhooks:manage",
];
const developerScopes = ["companies:read", "documents:read", "webhooks:manage"];
const importScopes = ["companies:read", "documents:import", "documents:read"];
const readScopes = ["companies:read", "documents:read"];
const project = (overrides: Record<string, unknown> = {}) => ({
  id: "p1",
  name: "ERP Loja",
  externalReference: "erp-loja",
  state: "active",
  version: 1,
  grantableScopes: allScopes,
  accessVersion: "1",
  deploymentEnvironment: "sandbox",
  ...overrides,
});
const candidate = (
  companyId: string,
  name: string,
  options: { kind?: string; offered?: string[]; version?: number } = {},
) => ({
  companyId,
  name,
  kind: options.kind ?? "demonstration",
  offeredEnvironments: options.offered ?? ["sandbox"],
  grantVersion: options.version ?? 0,
});
const demo = candidate("c1", "Empresa Demonstração");
const declared = (offered = ["sandbox"]) =>
  candidate("c2", "Empresa Ipê", { kind: "declared", offered });
const grant = (
  companyId: string,
  scopes: string[],
  options: { version?: number; environments?: string[]; offered?: string[]; kind?: string } = {},
) => ({
  companyId,
  name: companyId === "c1" ? "Empresa Demonstração" : `Empresa ${companyId}`,
  kind: options.kind ?? (companyId === "c1" ? "demonstration" : "declared"),
  scopes,
  environments: options.environments ?? ["sandbox"],
  offeredEnvironments: options.offered ?? ["sandbox"],
  version: options.version ?? 2,
});
const key = (overrides: Record<string, unknown> = {}) => ({
  id: "k1",
  name: "ERP Loja · Sandbox",
  prefix: "fnfe_sbx_ab",
  scopes: importScopes,
  environment: "sandbox",
  companyIds: ["c1"],
  expiresAt: Date.now() + 86400_000,
  revokedAt: null,
  rotatedAt: null,
  projectInvalidated: false,
  concessionsChanged: false,
  rotationAvailable: true,
  currentCompanyIds: ["c1"],
  createdAt: 1,
  ...overrides,
});
type KeyArg = Parameters<typeof matchingKey>[0][number];
const keys = (...items: Record<string, unknown>[]) => items.map((k) => key(k) as unknown as KeyArg);
function open(org = admin, projectId?: string) {
  return render(<Projects org={org} contextKey="k" section="connect" projectId={projectId} />);
}
type Setup = {
  grants?: unknown[];
  keys?: unknown[];
  candidates?: unknown[];
  project?: Record<string, unknown>;
};
function prepare(options: Setup = {}) {
  state.queries["projects:get"] = project(options.project);
  state.pages["projects:grantCandidates"] = options.candidates ?? [demo];
  state.pages["projects:companies"] = options.grants ?? [];
  state.pages["keys:list"] = options.keys ?? [];
}
function resume(options: Setup = {}) {
  prepare(options);
  return open(admin, "p1");
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;
const target = (companyId: string) => ({ companyId, name: companyId }) as never;
const saved = (scopes: string[], version = 2) =>
  [{ companyId: "c1", scopes, environments: ["sandbox"], version }] as never[];

describe("regras do percurso", () => {
  it("não toca a concessão que já cobre e só acrescenta o que falta às outras", () => {
    const grants = [
      { companyId: "c1", scopes: ["documents:read"], environments: ["sandbox"], version: 4 },
      { companyId: "c2", scopes: ["webhooks:manage"], environments: ["production"], version: 7 },
    ] as never[];
    const [covered, change, fresh] = grantSteps(
      [target("c1"), target("c2"), target("c3")],
      grants,
      ["documents:read"],
      "sandbox",
      () => 3,
    );
    expect(covered!.kind).toBe("covered");
    expect(change).toEqual({
      kind: "change",
      target: target("c2"),
      scopes: ["webhooks:manage", "documents:read"],
      environments: ["production", "sandbox"],
      added: { scopes: ["documents:read"], environments: ["sandbox"] },
      expectedVersion: 7,
    });
    // A removed grant keeps its version on the server; the new save must name it.
    expect(fresh).toMatchObject({ kind: "new", expectedVersion: 3, environments: ["sandbox"] });
  });

  it("retoma com as permissões salvas, sem preset inventado nem escopo que o papel não concede", () => {
    const base = { keys: [], deployment: "sandbox" as const, now: Date.now() };
    const custom = resumeChoice({
      ...base,
      grants: [grant("c1", ["documents:read", "documents:issue"])] as never[],
      grantable: allScopes as never[],
    });
    expect(custom).toMatchObject({
      presetId: "custom",
      scopes: ["documents:read", "documents:issue"],
      targets: [{ companyId: "c1" }],
    });
    const developer = resumeChoice({
      ...base,
      grants: [grant("c1", importScopes)] as never[],
      grantable: developerScopes as never[],
    });
    expect(developer).toMatchObject({ presetId: "read", scopes: readScopes });
    // Saved companies with no scope in common: nothing is preselected.
    const disjoint = resumeChoice({
      ...base,
      grants: [grant("c1", ["documents:read"]), grant("c2", ["webhooks:manage"])] as never[],
      grantable: allScopes as never[],
    });
    expect(disjoint).toMatchObject({ presetId: "custom", scopes: [] });
    expect(disjoint.targets).toHaveLength(2);
    expect(resumeChoice({ ...base, grants: [], grantable: developerScopes as never[] })).toEqual({
      environment: "sandbox",
      presetId: "read",
      scopes: readScopes,
      targets: [],
    });
  });

  const plan = (overrides: Partial<Parameters<typeof connectPlan>[0]> = {}) => {
    const scopes = (overrides.scopes ?? ["documents:read"]) as never[];
    const environment = overrides.environment ?? "sandbox";
    return connectPlan({
      projectActive: true,
      targets: [target("c1")],
      scopes,
      environment,
      grantable: allScopes as never[],
      served: allScopes as never[],
      steps: grantSteps([target("c1")], [], scopes, environment, () => 0),
      offers: { c1: ["sandbox"] },
      versions: { c1: 0 },
      confirmed: false,
      key: undefined,
      keysPending: false,
      secretShown: false,
      activeGrants: 0,
      companiesSettled: true,
      ...overrides,
    });
  };
  const steps = (
    grants: never[],
    scopes = ["documents:read"],
    env: "sandbox" | "production" = "sandbox",
  ) => grantSteps([target("c1")], grants, scopes as never[], env, () => 0);

  it("espera a disponibilidade da empresa e a confirmação antes de conceder", () => {
    expect(plan({ offers: {} }).blocker).toMatch(/Você não tem mais acesso a c1/);
    expect(plan({ offers: {}, companiesSettled: false }).blocker).toMatch(
      /Carregue mais empresas abaixo para conferir c1/,
    );
    expect(plan({ versions: {} }).blocker).toMatch(/Conferindo/);
    expect(plan().blocker).toBe("");
    expect(
      plan({ environment: "production", steps: steps([], ["documents:read"], "production") })
        .blocker,
    ).toMatch(/Produção não está disponível para c1/);
    const change = steps(saved(["companies:read"]));
    expect(plan({ steps: change }).blocker).toMatch(/Confirme/);
    expect(plan({ steps: change, confirmed: true }).blocker).toBe("");
    const done = { steps: steps(saved(["documents:read"])) };
    expect(plan(done).current).toBe(2);
    expect(plan({ ...done, key: keys({})[0] }).current).toBe(3);
    expect(plan({ ...done, key: keys({})[0], secretShown: true }).current).toBe(2);
    expect(plan({ ...done, keysPending: true }).keyChecking).toBe(true);
  });

  it("recusa permissões que o ambiente não atende", () => {
    const result = plan({
      environment: "production",
      scopes: ["documents:import"] as never[],
      served: servedScopes("sandbox", "production", allScopes as never[]),
      offers: { c1: ["sandbox", "production"] },
      steps: steps([], ["documents:import"], "production"),
    });
    expect(result.blocker).toMatch(/Produção não atende documents:import/);
    expect(result.confirmable).toBe(false);
  });

  it("bloqueia a chave quando a Produção salva deixou de ser oferecida", () => {
    const covered = grantSteps(
      [target("c1")],
      [
        { companyId: "c1", scopes: ["documents:read"], environments: ["production"], version: 2 },
      ] as never[],
      ["documents:read"] as never[],
      "production",
      () => 0,
    );
    const result = plan({ environment: "production", steps: covered, offers: { c1: ["sandbox"] } });
    expect(result.accessDone).toBe(true);
    expect(result.keyBlocker).toMatch(/Produção não está disponível para c1/);
  });
});

describe("Conectar meu sistema no console", () => {
  it("não mostra projeto de outra organização ou sem acesso", () => {
    state.queries["projects:get"] = null;
    open(admin, "p-de-outra");
    expect(screen.getByText("Projeto indisponível")).toBeTruthy();
  });

  it("limita o desenvolvedor a presets de leitura", () => {
    resume({ project: { grantableScopes: developerScopes } });
    expect(screen.queryByRole("radio", { name: /Importar/ })).toBeNull();
    expect(radio(/Só consultar documentos/).checked).toBe(true);
    expect(screen.getByText(/Seu papel concede só leitura e webhooks/)).toBeTruthy();
  });

  it("concede uma empresa nova com a versão salva e mostra as permissões exatas", async () => {
    resume({ candidates: [candidate("c1", "Empresa Demonstração", { version: 3 })] });
    expect(button("Conceder acesso").disabled).toBe(true);
    expect(screen.getByText("Escolha pelo menos uma empresa.")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Empresa Demonstração" }));
    const exact = screen.getByRole("list", { name: "Permissões que serão concedidas" });
    expect(exact.textContent).toContain("Importar XML documents:import");
    expect(button("Conceder acesso").disabled).toBe(false);
    fireEvent.click(button("Conceder acesso"));
    await waitFor(() =>
      expect(state.call).toHaveBeenCalledWith("projects:grantCompany", {
        organizationId: "org",
        projectId: "p1",
        companyId: "c1",
        scopes: importScopes,
        environments: ["sandbox"],
        expectedVersion: 3,
      }),
    );
  });

  it("retoma uma Produção retirada e bloqueia a chave antes do clique", () => {
    state.environment = "production";
    resume({
      candidates: [declared(["sandbox"])],
      grants: [grant("c2", readScopes, { environments: ["production"], offered: ["sandbox"] })],
    });
    expect(button("Gerar chave").disabled).toBe(true);
    expect(screen.getByText(/Produção não está disponível para Empresa c2/)).toBeTruthy();
  });

  it("trava as escolhas enquanto a chave é gerada", async () => {
    let finish: (value: unknown) => void = () => {};
    state.call.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    resume({ grants: [grant("c1", importScopes)] });
    fireEvent.click(button("Gerar chave"));
    await waitFor(() => expect(radio(/Só consultar documentos/).matches(":disabled")).toBe(true));
    await act(async () => finish({ keyId: "k1", secretOnce: "fnfe_sbx_segredo-sintetico" }));
  });

  it("gera a chave uma vez, leva o foco ao segredo e trava as escolhas até guardá-lo", async () => {
    const stored = vi.spyOn(Storage.prototype, "setItem");
    state.call.mockResolvedValue({ keyId: "k1", secretOnce: "fnfe_sbx_segredo-sintetico" });
    const view = resume({ grants: [grant("c1", importScopes)] });
    expect(screen.getByText("As empresas escolhidas já têm esse acesso.")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Permissões exatas da chave" })).toBeTruthy();
    fireEvent.click(button("Gerar chave"));
    const secret = (await screen.findByLabelText("Segredo da chave")) as HTMLInputElement;
    expect(secret.value).toBe("fnfe_sbx_segredo-sintetico");
    await waitFor(() => expect(document.activeElement).toBe(secret));
    // The fieldset disables its controls.
    expect(radio(/Só consultar documentos/).matches(":disabled")).toBe(true);
    expect(state.call).toHaveBeenCalledWith(
      "keys:create",
      expect.objectContaining({ scopes: importScopes, environment: "sandbox", companyIds: ["c1"] }),
    );
    // The session client may write its own keys while the test runs; the secret goes nowhere.
    expect(JSON.stringify(stored.mock.calls)).not.toContain("segredo");
    expect(window.location.href).not.toContain("segredo");
    stored.mockRestore();
    // Once saved, the person's own action leads to the next step's heading.
    state.pages["keys:list"] = [key()];
    view.rerender(<Projects org={{ ...admin }} contextKey="k" section="connect" projectId="p1" />);
    fireEvent.click(button("Já guardei o segredo"));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("4. Primeira chamada"));
  });

  it("não aproveita uma chave só de leitura para a importação", () => {
    resume({ grants: [grant("c1", importScopes)], keys: [key({ scopes: readScopes })] });
    // Resuming shows the key as it is: read-only, with what the import still needs.
    expect(radio(/Só consultar documentos/).checked).toBe(true);
    expect(screen.getByText(/precisa de documents:import/)).toBeTruthy();
    fireEvent.click(radio(/^Importar XML e consultar/));
    expect(button("Gerar chave")).toBeTruthy();
    expect(screen.queryByText("Abrir a primeira importação")).toBeNull();
  });

  it("trata a chave revogada como ausente e oferece gerar outra", () => {
    resume({ grants: [grant("c1", importScopes)], keys: [key({ revokedAt: 1 })] });
    expect(screen.queryByText("Revogada")).toBeNull();
    expect(screen.getByText("Chaves de API")).toBeTruthy();
    expect(button("Gerar chave")).toBeTruthy();
    expect(screen.queryByText("Abrir a primeira importação")).toBeNull();
  });

  it("mantém o segredo na tela se uma lista recomeça a carregar", async () => {
    state.call.mockResolvedValue({ keyId: "k1", secretOnce: "fnfe_sbx_segredo-sintetico" });
    const view = resume({ grants: [grant("c1", importScopes)] });
    fireEvent.click(button("Gerar chave"));
    await screen.findByLabelText("Segredo da chave");
    state.status["keys:list"] = "LoadingFirstPage";
    state.status["projects:companies"] = "LoadingFirstPage";
    state.pages["keys:list"] = [];
    state.pages["projects:companies"] = [];
    view.rerender(<Projects org={{ ...admin }} contextKey="k" section="connect" projectId="p1" />);
    expect((screen.getByLabelText("Segredo da chave") as HTMLInputElement).value).toBe(
      "fnfe_sbx_segredo-sintetico",
    );
    expect(screen.queryByText("Conferindo o que já foi configurado…")).toBeNull();
  });
});
