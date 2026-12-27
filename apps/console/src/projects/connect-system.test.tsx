// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { connectPlan, environmentChoices, grantSteps, servedScopes } from "./connect-system";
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
  /** What `keys.usable` was asked for by choice, and its answer (none: still loading). */
  choices: [] as unknown[],
  older: undefined as unknown,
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
  if (name === "keys:usable" && (args as { choice?: unknown }).choice) {
    state.choices.push((args as { choice: unknown }).choice);
    return state.older;
  }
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
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  lazyRouteComponent: (await importOriginal<typeof import("@tanstack/react-router")>())
    .lazyRouteComponent,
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
// The setup has its own chunk (#1022): once downloaded, it opens with the page.
beforeAll(async () => {
  await act(async () => {
    open();
  });
  cleanup();
});
afterEach(() => {
  cleanup();
  state.environment = "sandbox";
  state.queries = {};
  state.pages = {};
  state.status = {};
  state.asked = [];
  state.choices = [];
  state.older = undefined;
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
const importScopes = ["companies:read", "documents:import", "documents:read"];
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
  state.queries["keys:usable"] = { keys: options.keys ?? [], more: false };
}
function resume(options: Setup = {}) {
  prepare(options);
  return open(admin, "p1");
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;
const target = (companyId: string) => ({ companyId, name: companyId }) as never;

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

  it("sem Produção, cita as duas capturas e a emissão real, não só a captura de NF-e (#1135)", () => {
    const production = (morePages: boolean) =>
      environmentChoices("sandbox", [["sandbox"]], morePages)[1]!.reason;
    for (const reason of [production(false), production(true)])
      expect(reason).toMatch(/uma captura \(NF-e ou NFS-e\) nem a emissão real/);
    expect(environmentChoices("sandbox", [["sandbox", "production"]])[1]!.reason).toBe("");
  });
});

describe("Conectar meu sistema no console", () => {
  it("depois de criar, leva o foco ao passo seguinte e avisa uma vez que reabriu o projeto", async () => {
    state.call.mockResolvedValue({ projectId: "p1", reused: true });
    open();
    fireEvent.change(screen.getByLabelText("Nome do projeto"), {
      target: { value: "ERP Loja" },
    });
    fireEvent.click(button("Criar projeto e continuar"));
    await waitFor(() => expect(state.navigate).toHaveBeenCalled());
    cleanup();
    resume();
    expect(screen.getByText(/Ele foi reaberto, sem criar outro/)).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("2. Empresas e permissões"),
    );
    cleanup();
    resume();
    expect(screen.queryByText(/Ele foi reaberto/)).toBeNull();
    // A plain visit does not move the focus.
    expect(document.activeElement).toBe(document.body);
  });
  it("anuncia, sem roubar o foco, um passo que muda por fora", async () => {
    const view = resume({ grants: [grant("c1", importScopes)] });
    const field = screen.getByLabelText("Nome da chave");
    field.focus();
    state.queries["keys:usable"] = { keys: [key()], more: false };
    view.rerender(<Projects org={{ ...admin }} contextKey="k" section="connect" projectId="p1" />);
    await waitFor(() =>
      expect(screen.getByText("Etapa 4 de 4 agora: Primeira chamada.")).toBeTruthy(),
    );
    expect(document.activeElement?.textContent).not.toBe("4. Primeira chamada");
  });

  it("pede ao servidor a chave antiga que já cobre a escolha, sem carregar o histórico (#1021)", async () => {
    // The newest keys reach only another scope, and the server has more.
    prepare({ grants: [grant("c1", importScopes)] });
    const narrow = key({ id: "k2", scopes: ["webhooks:manage"], companyIds: ["c9"], createdAt: 9 });
    state.queries["keys:usable"] = { keys: [narrow], more: true };
    const view = open(admin, "p1");
    expect(screen.getByText("Conferindo as chaves do projeto…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gerar chave" })).toBeNull();
    expect(state.choices[0]).toEqual({
      environment: "sandbox",
      scopes: importScopes,
      companyIds: ["c1"],
    });
    state.older = { keys: [key({ name: "Chave antiga" })], more: false };
    view.rerender(<Projects org={{ ...admin }} contextKey="k" section="connect" projectId="p1" />);
    await waitFor(() => expect(screen.getByText(/A chave Chave antiga já tem/)).toBeTruthy());
    expect(state.asked).not.toContain("keys:list");
    // No older key either: the person makes one.
    state.older = { keys: [], more: false };
    view.rerender(<Projects org={{ ...admin }} contextKey="k" section="connect" projectId="p1" />);
    await waitFor(() => expect(button("Gerar chave")).toBeTruthy());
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
    state.queries["keys:usable"] = { keys: [key()], more: false };
    view.rerender(<Projects org={{ ...admin }} contextKey="k" section="connect" projectId="p1" />);
    fireEvent.click(button("Já guardei o segredo"));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("4. Primeira chamada"));
  });

  const captureGuide = "/docs/captura-nfe";
  const issuanceGuide = "/docs/emitir-nfse#producao";
  // NF-e and NFS-e captures share the same scopes and the same guide, so one key stands for both.
  it.each([
    ["só emissão", ["documents:issue"], [issuanceGuide], /a chave pede a emissão de NFS-e/],
    [
      "emissão e consulta",
      ["companies:read", "documents:read", "documents:issue"],
      [issuanceGuide],
      /a chave pede a emissão de NFS-e.*também lê os documentos/,
    ],
    [
      "emissão e cancelamento",
      ["documents:issue", "documents:cancel"],
      [issuanceGuide],
      /a chave pede a emissão e o cancelamento de NFS-e/,
    ],
    [
      "só cancelamento",
      ["documents:cancel"],
      ["/docs/emitir-nfse#cancelar"],
      /a chave pede o cancelamento de NFS-e com validade fiscal\. Siga/,
    ],
    [
      "só captura (NF-e ou NFS-e)",
      ["documents:read", "connections:read", "connections:write"],
      [captureGuide],
      /a chave lê os documentos capturados/,
    ],
    ["só consulta", ["documents:read"], [captureGuide], /a chave lê os documentos capturados/],
    [
      "emissão e captura",
      ["documents:read", "documents:issue", "connections:read", "connections:write"],
      [issuanceGuide, captureGuide],
      /a chave pede a emissão de NFS-e.*a captura tem guia próprio/,
    ],
  ])(
    "em Produção, a chave de %s leva ao guia do que ela faz (#1206)",
    (_, scopes, guides, text) => {
      state.environment = "production";
      const production = { environments: ["production"], offered: ["sandbox", "production"] };
      resume({
        project: {
          grantableScopes: [
            ...allScopes,
            "documents:cancel",
            "connections:read",
            "connections:write",
          ],
        },
        grants: [grant("c2", scopes, production)],
        keys: [key({ environment: "production", scopes, companyIds: ["c2"] })],
        candidates: [],
      });
      const links = screen.getAllByRole("link", { name: /^Ler o guia/ });
      expect(links.map((link) => link.getAttribute("href"))).toEqual(guides);
      expect(links[0]!.closest(".ui-card")!.textContent).toMatch(text);
    },
  );

  const nfseGuide = "/docs/emitir-nfse";
  const nfeGuide = "/docs/emitir-nfe";
  it.each([
    [
      "só emissão de NFS-e",
      ["documents:issue"],
      [nfseGuide],
      /a chave pede a emissão de NFS-e simulada, sem validade fiscal\. Só empresa declarada emite, depois de preencher o perfil de emissão\./,
    ],
    [
      "emissão e cancelamento de NFS-e, com consulta",
      ["documents:read", "documents:issue", "documents:cancel"],
      [nfseGuide],
      /a emissão e o cancelamento de NFS-e simulada.*também lê os documentos/,
    ],
    [
      "só cancelamento de NFS-e",
      ["documents:cancel"],
      ["/docs/emitir-nfse#cancelar"],
      /a chave pede o cancelamento de NFS-e simulada, sem validade fiscal\. Siga/,
    ],
    [
      "só emissão de NF-e",
      ["nfe:issue"],
      [nfeGuide],
      /a chave pede a emissão de NF-e, sem validade fiscal\. Só empresa declarada emite, depois de preencher o perfil NF-e\. Siga o guia da emissão\./,
    ],
    [
      "só cancelamento de NF-e",
      ["nfe:cancel"],
      ["/docs/emitir-nfe#cancelar"],
      /a chave pede o cancelamento e a inutilização de NF-e, sem validade fiscal\. Siga/,
    ],
    [
      "emissão de NFS-e e de NF-e",
      ["documents:issue", "nfe:issue", "nfe:cancel"],
      [nfseGuide, nfeGuide],
      /a emissão de NFS-e simulada e a emissão, o cancelamento e a inutilização de NF-e.*Siga o guia de cada nota\.Ler o guia da NFS-eLer o guia da NF-e/,
    ],
    [
      "cancelamento de NFS-e e emissão de NF-e",
      ["documents:cancel", "nfe:issue"],
      ["/docs/emitir-nfse#cancelar", nfeGuide],
      /o cancelamento de NFS-e simulada e a emissão de NF-e.*depois de preencher o perfil NF-e\./,
    ],
    [
      "só consulta",
      ["documents:read"],
      ["/docs/primeira-chamada"],
      /A primeira importação precisa de documents:import/,
    ],
    [
      "importação sem consulta, com emissão",
      ["documents:import", "documents:issue"],
      ["/docs/primeira-chamada"],
      /A primeira importação precisa de documents:read/,
    ],
    [
      "importação e emissão",
      ["documents:import", "documents:read", "documents:issue"],
      ["/docs/importar-xml"],
      /Importe um XML da sua empresa/,
    ],
  ])("no Sandbox, a chave de %s leva ao que ela faz (#1226)", (_, scopes, hrefs, text) => {
    resume({
      project: { grantableScopes: [...allScopes, "documents:cancel", "nfe:issue", "nfe:cancel"] },
      grants: [grant("c2", scopes)],
      keys: [key({ scopes, companyIds: ["c2"] })],
      candidates: [],
    });
    const links = screen.getAllByRole("link", { name: /^Ler / });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(hrefs);
    expect(links[0]!.closest(".ui-card")!.textContent).toMatch(text);
  });

  it("na instalação de Produção, que não emite, a chave de emissão não recebe o guia da emissão", () => {
    const scopes = ["documents:issue"];
    resume({
      project: { deploymentEnvironment: "production" },
      grants: [grant("c2", scopes, { environments: ["production"], offered: ["production"] })],
      keys: [key({ environment: "production", scopes, companyIds: ["c2"] })],
      candidates: [],
    });
    const links = screen.getAllByRole("link", { name: /^Ler o guia/ });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/docs/importar-xml"]);
  });
});

it("conectar sistema não oferece a empresa arquivada, já concedida ou não (#1040)", () => {
  resume({
    candidates: [demo],
    grants: [
      grant("c1", importScopes),
      { ...grant("c2", importScopes), name: "Padaria Encerrada", archived: true },
    ],
  });
  expect(screen.getAllByText(/Empresa Demonstração/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/Padaria Encerrada/)).toBeNull();
});
