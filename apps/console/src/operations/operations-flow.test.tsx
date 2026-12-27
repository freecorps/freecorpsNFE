// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Operations, referenceFrom } from "./operations";
import { actionTitle } from "./operation-labels";
import { FixedProductEnvironment } from "../lib/product-environment";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: {} as Record<string, unknown>,
  queries: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
  paginated: [] as { name: string; args: unknown }[],
  mutate: vi.fn(),
  /** The page of a paginated query, by name; `more` counts the pages the person asked for. */
  pages: {} as Record<
    string,
    (args: never, more: number) => { results: unknown[]; status: string }
  >,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => state.navigate,
  useSearch: () => state.search,
  Link: ({
    children,
    search,
    "aria-label": label,
  }: {
    children: React.ReactNode;
    search?: { ref?: string };
    "aria-label"?: string;
  }) => (
    <a
      href={search?.ref ? `?ref=${search.ref}` : "#"}
      data-search={JSON.stringify(search ?? {})}
      aria-label={label}
    >
      {children}
    </a>
  ),
}));
vi.mock("convex/react", async () => {
  const { useState } = await import("react");
  return {
    useMutation: () => state.mutate,
    useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const name = getFunctionName(fn);
      state.calls.push({ name, args });
      return args === "skip" ? undefined : state.queries[name];
    },
    usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const name = getFunctionName(fn);
      const [more, setMore] = useState(0);
      state.paginated.push({ name, args });
      return {
        results: name === "observability:audit" ? auditRows : [],
        status: "Exhausted",
        ...(args === "skip" ? {} : state.pages[name]?.(args as never, more)),
        loadMore: () => setMore(more + 1),
      };
    },
  };
});
const org = { id: "org", slug: "equipe", name: "Equipe" } as unknown as Parameters<
  typeof Operations
>[0]["org"];
const base = {
  organizationId: "org",
  target: "op1",
  operationId: "op1",
  expiresAt: 0,
  _creationTime: 0,
};
const auditRows = [
  {
    ...base,
    _id: "a1",
    actor: "membership:m1",
    action: "operation.accepted",
    companyId: "c1",
    createdAt: Date.UTC(2026, 9, 9, 12),
  },
  ...[1, 2, 3].map((i) => ({
    ...base,
    _id: `t${i}`,
    actor: "system",
    action: "operation.TRANSPORT_UNCERTAIN",
    code: "TRANSPORT_UNCERTAIN",
    companyId: "c1",
    createdAt: Date.UTC(2026, 9, 9, 12, i),
  })),
  {
    ...base,
    _id: "x1",
    actor: "user:u9",
    action: "custom.unknown_action",
    target: "alvo",
    operationId: undefined,
    createdAt: Date.UTC(2026, 9, 9, 13),
  },
  // Uma importação pela API (#648): chamadas do seu sistema e eventos do sistema.
  ...(
    [
      ["h1", "key:k1", "http.reserveImport", "req-1"],
      ["h2", "key:k1", "http.confirmImport", "req-2"],
      ["d1", "system", "document.received", "evt-1"],
      ["i1", "system", "import.completed", "evt-2"],
    ] as const
  ).map(([_id, actor, action, target], i) => ({
    ...base,
    _id,
    actor,
    action,
    target,
    operationId: undefined,
    createdAt: Date.UTC(2026, 9, 9, 14, i),
  })),
];
beforeEach(() => {
  state.search = {};
  state.calls = [];
  state.paginated = [];
  state.pages = {};
  state.queries = {
    "deployment:current": { environment: "sandbox" },
    "observability:overview": {
      archivedCompanies: [],
      monitors: [
        {
          _id: "mon1",
          companyId: "c1",
          projectId: "p1",
          ownerMembershipId: "m1",
          enabled: true,
          environment: "sandbox",
          generation: 1,
          metrics: [],
          thresholds: {},
        },
      ],
      alerts: [],
      notifications: [],
      defaults: {},
    },
    "observability:names": {
      actors: [
        { ref: "membership:m1", name: "Maria Gestora" },
        { ref: "m1", name: "Maria Gestora" },
        { ref: "key:k1", name: "ERP Sintético" },
      ],
      companies: [{ ref: "c1", name: "Padaria Sintética" }],
      projects: [{ ref: "p1", name: "ERP Sintético" }],
    },
    "observability:investigate": auditRows,
    "observability:operation": undefined,
  };
});
afterEach(() => {
  cleanup();
  state.navigate.mockReset();
  vi.useRealTimers();
});

it("lê ?ref= da URL e abre a investigação sem copiar e colar", () => {
  expect(referenceFrom({ ref: "  op1 " })).toBe("op1");
  expect(referenceFrom({ ref: 12345 })).toBe("12345");
  expect(referenceFrom({})).toBe("");
  state.search = { ref: "op1" };
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByRole("heading", { name: "Investigação da ocorrência" })).toBe(
    document.activeElement,
  );
  expect(state.calls.find((c) => c.name === "observability:investigate")?.args).toMatchObject({
    reference: "op1",
    organizationId: "org",
  });
  expect(screen.getByLabelText("Referência da solicitação, operação ou evento")).toHaveProperty(
    "value",
    "op1",
  );
});

/** The screen with `environment` chosen in the sidebar of the site. */
const inEnvironment = (environment: "sandbox" | "production") => (
  <FixedProductEnvironment environment={environment}>
    <Operations org={org} contextKey="ctx" />
  </FixedProductEnvironment>
);

describe("com os dois ambientes (#1508)", () => {
  const thresholds = {
    queue: 6e5,
    lease: 1,
    cursor: 6e5,
    source: 1,
    webhook: 6e5,
    certificate: 2592e6,
  };
  const monitor = (_id: string, environment: string) => ({
    _id,
    companyId: "c1",
    projectId: "p1",
    ownerMembershipId: "m1",
    enabled: true,
    notify: true,
    environment,
    generation: 1,
    metrics: [],
    thresholds,
  });
  const notification = (monitorId: string) => ({
    _id: `n-${monitorId}`,
    monitorId,
    alertId: `alert-${monitorId}`,
    transition: "open",
    createdAt: Date.UTC(2026, 9, 9, 12),
  });
  beforeEach(() => {
    state.queries["observability:overview"] = {
      archivedCompanies: [],
      monitors: [monitor("mon-s", "sandbox"), monitor("mon-p", "production")],
      alerts: [],
      notifications: ["mon-s", "mon-p", "removido"].map(notification),
      defaults: thresholds,
    };
    state.pages["projects:list"] = () => ({
      results: [{ id: "p1", name: "ERP Sintético" }],
      status: "Exhausted",
    });
    state.pages["projects:companies"] = () => ({
      results: [
        { companyId: "c1", name: "Só Sandbox", environments: ["sandbox"] },
        { companyId: "c2", name: "Só Produção", environments: ["production"] },
      ],
      status: "Exhausted",
    });
    state.mutate.mockReset();
    state.mutate.mockResolvedValue("mon");
  });
  const save = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar monitor" }));
    });
    return state.mutate.mock.lastCall?.[0] as Record<string, unknown>;
  };

  it.each([
    ["production", "Produção", "c2", "Só Produção"],
    ["sandbox", "Sandbox", "c1", "Só Sandbox"],
  ] as const)(
    "o monitor novo é do ambiente da lateral: %s",
    async (environment, name, companyId, company) => {
      render(inEnvironment(environment));
      expect(screen.getByText(`Operação · ${name}`)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Configurar monitoramento" }));
      expect(
        screen.getByText(`O monitor é salvo em ${name} e acompanha só esse ambiente.`),
      ).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Projeto"), { target: { value: "p1" } });
      const field = screen.getByLabelText("Empresa");
      expect(
        within(field)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["Selecione", company]);
      fireEvent.change(field, { target: { value: companyId } });
      const sent = await save();
      expect(sent).toMatchObject({ environment, companyId, expectedGeneration: 0 });
      expect(sent).not.toHaveProperty("monitorId");
    },
  );

  it.each([
    ["production", "Produção", "mon-p", "Sandbox"],
    ["sandbox", "Sandbox", "mon-s", "Produção"],
  ] as const)(
    "a lista e a edição ficam no ambiente da lateral: %s",
    async (environment, name, monitorId, other) => {
      render(inEnvironment(environment));
      const edit = screen.getAllByRole("button", { name: /^Editar monitor/ });
      expect(edit.map((button) => button.textContent)).toEqual([
        `Editar monitor de Padaria Sintética no projeto ERP Sintético, ${name}`,
      ]);
      expect(screen.getByText(new RegExp(`^Há também 1 monitor em ${other}`))).toBeTruthy();
      fireEvent.click(edit[0]!);
      expect(await save()).toMatchObject({ monitorId, environment, expectedGeneration: 1 });
    },
  );

  it("trocar o ambiente na lateral fecha o formulário aberto no outro", () => {
    const view = render(inEnvironment("sandbox"));
    fireEvent.click(screen.getByRole("button", { name: /^Editar monitor/ }));
    view.rerender(inEnvironment("production"));
    expect(screen.queryByRole("form", { name: "Configuração do monitor" })).toBeNull();
    view.rerender(inEnvironment("sandbox"));
    expect(screen.queryByRole("form", { name: "Configuração do monitor" })).toBeNull();
  });

  it("a resposta que chega depois fecha só o formulário que a pediu", async () => {
    const view = render(inEnvironment("sandbox"));
    const open = () => fireEvent.click(screen.getByRole("button", { name: /^Editar monitor/ }));
    const form = () => screen.queryByRole("form", { name: "Configuração do monitor" });
    let answer = (_id: string) => {};
    const send = () => {
      state.mutate.mockReturnValueOnce(new Promise<string>((resolve) => (answer = resolve)));
      fireEvent.click(screen.getByRole("button", { name: "Salvar monitor" }));
    };
    // Its own button clicked again while it is being sent: the same form, which closes.
    open();
    send();
    open();
    await act(async () => answer("mon-s"));
    expect(form()).toBeNull();
    // The form of the other environment, opened meanwhile, stays.
    open();
    send();
    view.rerender(inEnvironment("production"));
    open();
    await act(async () => answer("mon-s"));
    expect(form()).toBeTruthy();
  });

  it("as notificações, a operação e a trilha dizem de qual ambiente é cada linha", () => {
    state.search = { ref: "op1" };
    state.queries["observability:investigate"] = ["sandbox", "production", undefined].map(
      (environment, i) => ({ ...auditRows[0], _id: `e${i}`, environment }),
    );
    state.queries["observability:operation"] = {
      id: "op1",
      state: "queued",
      attempts: 0,
      nextAttemptAt: null,
      code: null,
      uncertain: false,
      generation: 1,
      resumeDenial: null,
      effectPossible: false,
      noOutcome: false,
      origin: { kind: "console", integration: null },
    };
    render(inEnvironment("production"));
    const card = screen.getByRole("heading", { name: "Notificações no painel" });
    const lines = within(card.closest("section")!)
      .getAllByRole("listitem")
      .map((line) => line.textContent);
    expect(lines[0]).toContain("Padaria Sintética, Sandbox");
    expect(lines[1]).toContain("Padaria Sintética, Produção");
    expect(lines[2]).toContain("monitor removido");
    expect(screen.getByText("Ambiente").nextElementSibling?.textContent).toBe("Sandbox");
    // The same step in the two environments is two lines, never one group.
    expect(trailLines().map(([, line]) => /Ambiente: (\S+)/.exec(line ?? "")?.[1])).toEqual([
      "Sandbox",
      "Produção",
      undefined,
    ]);
  });
});

/** The router of the test: the page renders again with the search it navigated to. */
function followNavigation(view: ReturnType<typeof render>) {
  const [{ search }] = state.navigate.mock.lastCall as [{ search: Record<string, unknown> }];
  state.search = search;
  view.rerender(<Operations org={org} contextKey="ctx" />);
}

it("filtra a auditoria por dias no horário de Brasília (#732)", () => {
  const view = render(<Operations org={org} contextKey="ctx" />);
  fireEvent.change(screen.getByLabelText("De, no horário de Brasília"), {
    target: { value: "2026-10-09" },
  });
  fireEvent.change(screen.getByLabelText("Até, no horário de Brasília"), {
    target: { value: "2026-10-10" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Filtrar auditoria" }));
  followNavigation(view);
  const last = state.paginated.filter((call) => call.name === "observability:audit").at(-1);
  // 09/10 às 00:00 em Brasília é 03:00 UTC; o fim é o último milissegundo de 10/10 em Brasília.
  expect(last?.args).toMatchObject({
    from: Date.UTC(2026, 9, 9, 3),
    until: Date.UTC(2026, 9, 11, 3) - 1,
  });
});

it("remover um monitor pausado pede confirmação antes de apagar (#732)", async () => {
  const overview = state.queries["observability:overview"] as {
    monitors: { enabled: boolean }[];
  };
  state.queries["observability:overview"] = {
    ...overview,
    monitors: [{ ...overview.monitors[0], enabled: false }],
  };
  state.mutate.mockReset();
  state.mutate.mockResolvedValue(null);
  render(<Operations org={org} contextKey="ctx" />);
  const monitor = "de Padaria Sintética no projeto ERP Sintético, Sandbox";
  expect(screen.getByRole("button", { name: `Editar monitor ${monitor}` })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: `Remover monitor pausado ${monitor}` }));
  // Nada sai antes da confirmação.
  expect(state.mutate).not.toHaveBeenCalled();
  const dialog = screen.getByRole("alertdialog");
  expect(
    within(dialog).getByText("Remover o monitor de Padaria Sintética no projeto ERP Sintético?"),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(/O monitor pausado sai da lista e os alertas abertos dele somem\./),
  ).toBeTruthy();
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar remoção" }));
  });
  expect(state.mutate).toHaveBeenCalledWith({
    organizationId: "org",
    monitorId: "mon1",
    expectedGeneration: 1,
  });
});

it("a página aberta por mais de um dia leva o período padrão à hora atual; o da URL fica", () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  const opened = Date.UTC(2026, 11, 13, 15, 40);
  vi.setSystemTime(opened);
  const HOUR = 3600_000;
  const auditAt = () =>
    state.paginated.filter((call) => call.name === "observability:audit").at(-1)!.args as {
      from: number;
      until: number;
    };
  const totalsAt = () =>
    state.calls.filter((call) => call.name === "observability:readTotals").at(-1)!.args as {
      until: number;
    };
  state.queries["observability:readTotals"] = { capped: false, totals: [] };
  const view = render(<Operations org={org} contextKey="ctx" />);
  const hour = Date.UTC(2026, 11, 13, 15);
  expect(auditAt()).toMatchObject({ from: hour - 7 * 24 * HOUR, until: hour + 24 * HOUR });
  // An actor typed and not filtered yet; the next hour's API reads are still loading.
  const actorField = screen.getByLabelText<HTMLInputElement>(/Ator/);
  fireEvent.change(actorField, { target: { value: "user:u9" } });
  state.queries["observability:readTotals"] = undefined;
  // Within the period, the list keeps its query (and its loaded pages); the API reads move on,
  // showing the last answer while the new one loads.
  act(() => {
    vi.advanceTimersByTime(23 * HOUR);
  });
  expect(auditAt()).toMatchObject({ until: hour + 24 * HOUR });
  expect(totalsAt().until).toBe(hour + 23 * HOUR - 1);
  expect(screen.queryByText("Carregando leituras da API…")).toBeNull();
  expect(screen.getByText("Nenhuma leitura neste período")).toBeTruthy();
  // Past the period's end, it moves to the current hour: the dates follow, the actor stays.
  act(() => {
    vi.advanceTimersByTime(HOUR);
  });
  expect(auditAt()).toMatchObject({ from: hour - 6 * 24 * HOUR, until: hour + 48 * HOUR });
  expect(actorField.value).toBe("user:u9");
  expect(screen.getByLabelText<HTMLInputElement>("De, no horário de Brasília").value).toBe(
    "2026-12-07",
  );
  view.unmount();
  state.search = { from: "2026-12-01", until: "2026-12-02" };
  render(<Operations org={org} contextKey="ctx" />);
  act(() => {
    vi.advanceTimersByTime(3 * 24 * HOUR);
  });
  expect(auditAt()).toMatchObject({
    from: Date.UTC(2026, 11, 1, 3),
    until: Date.UTC(2026, 11, 3, 3) - 1,
  });
});

it("voltar no histórico para outro período leva os quatro campos à URL, também com rascunho", () => {
  state.search = { from: "2026-12-01", until: "2026-12-02", actor: "user:u1" };
  const view = render(<Operations org={org} contextKey="ctx" />);
  const value = (label: RegExp | string) => screen.getByLabelText<HTMLInputElement>(label).value;
  // Drafts not filtered yet: another start, another actor and an action.
  fireEvent.change(screen.getByLabelText("De, no horário de Brasília"), {
    target: { value: "2026-11-20" },
  });
  fireEvent.change(screen.getByLabelText(/Ator/), { target: { value: "user:u9" } });
  fireEvent.change(screen.getByLabelText(/Ação/), { target: { value: "export.requested" } });
  // The history goes to a URL with another period and the same actor, on the same page.
  state.search = { from: "2026-12-05", until: "2026-12-06", actor: "user:u1" };
  view.rerender(<Operations org={org} contextKey="ctx" />);
  expect(value("De, no horário de Brasília")).toBe("2026-12-05");
  expect(value("Até, no horário de Brasília")).toBe("2026-12-06");
  expect(value(/Ator/)).toBe("user:u1");
  expect(value(/Ação/)).toBe("");
});

it("leituras da API: totais por chave e rota no período da auditoria, vazio, carregando e limite (#641)", () => {
  const now = Date.UTC(2026, 11, 13, 15, 40);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  state.queries["observability:readTotals"] = {
    capped: false,
    totals: [
      {
        keyId: "k1",
        projectId: "p1",
        environment: "sandbox",
        route: "listDocuments",
        count: 1200,
        durationMs: 120_000,
        maxDurationMs: 400,
        firstMinute: Date.UTC(2026, 9, 9, 12),
        lastMinute: Date.UTC(2026, 9, 9, 13),
      },
    ],
  };
  const { unmount } = render(<Operations org={org} contextKey="ctx" />);
  const card = screen.getByRole("heading", { name: "Leituras da API" }).closest("section")!;
  const table = within(card as HTMLElement).getByRole("table", {
    name: "Leituras da API por chave e rota",
  });
  expect(within(table).getByText("Consulta de documentos pelo seu sistema")).toBeTruthy();
  expect(within(table).getByText("Chave de API “ERP Sintético”")).toBeTruthy();
  expect(within(table).getByText("1.200")).toBeTruthy();
  expect(within(table).getByText("100 ms")).toBeTruthy();
  // The audit's period without its actor and action filters, up to the start of this hour: the
  // minute the API is writing stays out of the subscription.
  const audit = state.paginated.find((call) => call.name === "observability:audit")!.args as {
    from: number;
    until: number;
  };
  const hour = Date.UTC(2026, 11, 13, 15);
  expect(state.calls.find((call) => call.name === "observability:readTotals")?.args).toEqual({
    organizationId: "org",
    contextKey: "ctx",
    from: audit.from,
    until: Math.min(audit.until, hour - 1),
  });
  unmount();
  state.queries["observability:readTotals"] = { capped: true, totals: [] };
  render(<Operations org={org} contextKey="ctx" />);
  expect(
    screen.getByText(/os totais cobrem os minutos mais recentes e são um mínimo/),
  ).toBeTruthy();
  expect(screen.getByText("Nenhuma leitura neste período")).toBeTruthy();
  cleanup();
  state.queries["observability:readTotals"] = undefined;
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByText("Carregando leituras da API…")).toBeTruthy();
});

it("outro filtro da auditoria, já em cache, não herda o pedido nem o aviso do anterior (#1027)", () => {
  const status: Record<string, string> = { "a.um": "CanLoadMore", "a.dois": "CanLoadMore" };
  state.pages["observability:audit"] = ({ action }: { action: string }) => ({
    results: auditRows,
    status: status[action]!,
  });
  const page = (action: string) => {
    state.search = { action, from: "2026-10-01", until: "2026-10-09" };
    return <Operations org={org} contextKey="ctx" />;
  };
  const said = () => screen.queryByText(/^Lista de registros da auditoria agora com/);
  const ask = () =>
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais registros da auditoria" }));
  const view = render(page("a.um"));
  ask();
  status["a.um"] = "LoadingMore";
  view.rerender(page("a.um"));
  view.rerender(page("a.dois"));
  expect(said()).toBeNull();
  ask();
  status["a.dois"] = "Exhausted";
  view.rerender(page("a.dois"));
  expect(said()).not.toBeNull();
  status["a.um"] = "CanLoadMore";
  view.rerender(page("a.um"));
  expect(said()).toBeNull();
});

it("no monitor, o aviso conta só o que o seletor oferece, e outro projeto recomeça (#1027)", () => {
  const company = (id: string, environment: string) => ({
    companyId: id,
    name: `Empresa ${id}`,
    environments: [environment],
  });
  const member = (id: string, role: string) => ({ id, name: `Pessoa ${id}`, role });
  const companies = [company("c1", "sandbox"), company("c2", "production")];
  const moreCompanies = [company("c3", "sandbox"), company("c4", "production")];
  const members = [member("m1", "owner"), member("m2", "viewer")];
  const moreMembers = [member("m3", "admin"), member("m4", "developer")];
  state.pages["projects:list"] = () => ({
    results: ["p1", "p2"].map((id) => ({ id, name: `Projeto ${id}` })),
    status: "Exhausted",
  });
  state.pages["projects:companies"] = (_args, more) => ({
    results: more ? [...companies, ...moreCompanies] : companies,
    status: "CanLoadMore",
  });
  state.pages["organizations:members"] = (_args, more) => ({
    results: more ? [...members, ...moreMembers] : members,
    status: "CanLoadMore",
  });
  render(<Operations org={org} contextKey="ctx" />);
  fireEvent.click(screen.getByRole("button", { name: "Configurar monitoramento" }));
  const project = screen.getByLabelText("Projeto");
  fireEvent.change(project, { target: { value: "p1" } });
  fireEvent.click(screen.getByRole("button", { name: "Carregar mais empresas" }));
  fireEvent.click(screen.getByRole("button", { name: "Carregar mais responsáveis" }));
  expect(screen.getByText("Lista de empresas agora com 2 itens.")).toBeTruthy();
  expect(screen.getByText("Lista de responsáveis agora com 2 itens.")).toBeTruthy();
  expect(within(screen.getByLabelText("Empresa")).getAllByRole("option")).toHaveLength(3);
  // The companies of another project, already in cache, are another list; the people are the same.
  fireEvent.change(project, { target: { value: "p2" } });
  expect(screen.queryByText(/^Lista de empresas agora com/)).toBeNull();
  expect(screen.getByText("Lista de responsáveis agora com 2 itens.")).toBeTruthy();
});

it("monitor parado pela retirada não atribui a parada a uma só captura (#1197)", () => {
  const overview = state.queries["observability:overview"] as { monitors: object[] };
  state.queries["observability:overview"] = {
    ...overview,
    monitors: [
      {
        ...overview.monitors[0],
        enabled: false,
        environment: "production",
        stopped: { at: Date.UTC(2026, 9, 9, 12), code: "CAPTURE_RELEASE_WITHDRAWN" },
      },
    ],
  };
  render(inEnvironment("production"));
  expect(screen.getByText("Monitor parado: captura desativada")).toBeTruthy();
  expect(screen.getByText(/sem captura ativada em Produção, de NF-e ou de NFS-e/)).toBeTruthy();
  expect(screen.getByText(/uma das duas ou a emissão real ativada/)).toBeTruthy();
});

describe("monitor de empresa arquivada (#1040)", () => {
  const company = (companyId: string, name: string, archived?: true) => ({
    companyId,
    name,
    environments: ["sandbox"],
    ...(archived ? { archived } : {}),
  });
  beforeEach(() => {
    state.pages["projects:list"] = () => ({
      results: [{ id: "p1", name: "ERP Sintético" }],
      status: "Exhausted",
    });
    state.pages["projects:companies"] = () => ({
      results: [company("c1", "Padaria Sintética", true), company("c2", "Oficina Sintética")],
      status: "Exhausted",
    });
  });

  it("parado pelo arquivamento, tem texto próprio e não religa enquanto a empresa está arquivada", () => {
    const overview = state.queries["observability:overview"] as { monitors: object[] };
    state.queries["observability:overview"] = {
      ...overview,
      monitors: [
        {
          ...overview.monitors[0],
          enabled: false,
          stopped: { at: Date.UTC(2026, 9, 9, 12), code: "COMPANY_ARCHIVED" },
        },
      ],
      archivedCompanies: ["c1"],
    };
    // The company is past the page of the project's companies the form loaded.
    state.pages["projects:companies"] = () => ({
      results: [company("c2", "Oficina Sintética")],
      status: "CanLoadMore",
    });
    render(<Operations org={org} contextKey="ctx" />);
    expect(screen.getByText("Monitor parado: empresa arquivada")).toBeTruthy();
    expect(screen.queryByText(/acesso revogado|captura desativada/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Editar monitor/ }));
    const enabled = screen.getByLabelText<HTMLInputElement>(/Monitor ativo/);
    expect([enabled.checked, enabled.disabled]).toEqual([false, true]);
    expect(
      screen.getByText("O monitor de uma empresa arquivada não pode ser ativado."),
    ).toBeTruthy();
  });

  it("o monitor novo não oferece a arquivada", () => {
    render(<Operations org={org} contextKey="ctx" />);
    fireEvent.click(screen.getByRole("button", { name: "Configurar monitoramento" }));
    fireEvent.change(screen.getByLabelText("Projeto"), { target: { value: "p1" } });
    const options = within(screen.getByLabelText("Empresa")).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toContain("Oficina Sintética");
    expect(options.map((option) => option.textContent).join()).not.toContain("Padaria");
  });
});

describe("a operação pausada só oferece o que o servidor aceita (#1040, #1517)", () => {
  const show = (fields: Record<string, unknown>) => {
    state.search = { ref: "op1" };
    state.queries["observability:operation"] = {
      id: "op1",
      state: "paused",
      attempts: 1,
      nextAttemptAt: null,
      code: null,
      uncertain: false,
      generation: 2,
      resumeDenial: null,
      effectPossible: false,
      noOutcome: false,
      origin: { kind: "console", integration: null },
      ...fields,
    };
    render(<Operations org={org} contextKey="ctx" />);
    return screen.getByRole("heading", { name: /^Operação: / }).closest("section")!;
  };
  const control = () => screen.queryByRole("button", { name: /^(Retomar|Pausar) operação$/ });

  it("a falha sem desfecho do fisco diz as duas coisas e não manda pedir de novo (#1518)", () => {
    const card = show({ state: "failed", noOutcome: true });
    expect(screen.getByRole("heading", { name: "Operação: Falhou · sem desfecho" })).toBeTruthy();
    expect(card.textContent).toContain("Procure o suporte antes de fazer um novo pedido");
    cleanup();
    expect(show({ state: "failed", noOutcome: false }).textContent).not.toMatch(/desfecho|fisco/);
  });

  it("sem recusa, oferece retomar", () => {
    show({ uncertain: true });
    expect(control()?.textContent).toBe("Retomar operação");
    expect(screen.getByText(/Retomar inicia a reconciliação/)).toBeTruthy();
  });

  it.each([
    ["COMPANY_ARCHIVED", false, /Reative a empresa para retomar/],
    ["ATTEMPTS_EXHAUSTED", false, /esgotou as tentativas.*faça um novo pedido/],
    ["RECOVERY_BUDGET_EXHAUSTED", true, /12 retomadas/],
    ["RECONCILIATION_REQUIRED", true, /Não faça um novo pedido/],
    ["ACCESS_REVOKED", false, /Faça um novo pedido com o acesso atual/],
    // The effect may have happened: another request could repeat it.
    ["ACCESS_REVOKED", true, /Não faça um novo pedido/],
    ["ATTEMPTS_EXHAUSTED", true, /esgotou as tentativas.*Não faça um novo pedido/],
    ["CODIGO_NOVO", false, /O servidor recusou a ação/],
  ])("%s (efeito possível: %s): diz o motivo no lugar do botão", (resumeDenial, possible, text) => {
    // A stored answer is certain (`uncertain: false`), and its effect may have happened.
    const card = show({ resumeDenial, effectPossible: possible });
    expect(control()).toBeNull();
    expect(card.textContent).toMatch(text);
    expect(card.textContent).not.toMatch(/Retomar inicia/);
    if (possible) expect(card.textContent).not.toMatch(/Faça um novo pedido/);
  });

  it("o acesso perdido depois da resposta recusa o clique com o mesmo cuidado", async () => {
    state.mutate.mockReset();
    state.mutate.mockRejectedValueOnce(new ConvexError({ code: "ACCESS_REVOKED" }));
    show({ effectPossible: true });
    await act(async () => fireEvent.click(control()!));
    expect(screen.getByRole("alert").textContent).toMatch(/Não faça um novo pedido/);
  });

  it("a de uma integração não oferece pausar nem retomar, e diz de quem é", () => {
    for (const operation of ["paused", "queued"]) {
      const card = show({
        state: operation,
        origin: { kind: "integration", integration: "ERP Sintético" },
      });
      expect(control()).toBeNull();
      expect(card.textContent).toMatch(/Criado pelo projeto ERP Sintético; gerencie pelo sistema/);
      cleanup();
    }
  });
});

describe("os atalhos do alerta (#1517)", () => {
  it.each(["sandbox", "production"] as const)(
    "levam a empresa e o ambiente do monitor: %s",
    (environment) => {
      const overview = state.queries["observability:overview"] as {
        monitors: Record<string, unknown>[];
      };
      state.queries["observability:overview"] = {
        ...overview,
        monitors: [{ ...overview.monitors[0], environment }],
        alerts: [{ _id: "al1", monitorId: "mon1", kind: "queue", target: "op1", openedAt: 0 }],
      };
      render(inEnvironment(environment));
      const link = screen.getByRole("link", { name: /^Abrir projeto e webhooks/ });
      expect(JSON.parse(link.dataset["search"]!)).toEqual({ company: "c1", env: environment });
    },
  );
});

/** The trail of one operation; before #1335 the server wrote in `code` the one before the step. */
function operationTrail(rows: Array<{ action: string; code?: string; status?: number }>) {
  state.search = { ref: "op1" };
  state.queries["observability:investigate"] = rows.map((row, i) => ({
    ...base,
    ...row,
    _id: `n${i}`,
    actor: "system",
    createdAt: Date.UTC(2026, 9, 9, 12, i),
  }));
}
it("o envio de NF-e sem resposta aparece com texto, na operação e na auditoria (#1256)", () => {
  const code = "NFE_SUBMIT_TIMEOUT";
  operationTrail([{ action: `operation.${code}` }]);
  state.queries["observability:operation"] = {
    id: "op1",
    state: "reconciling",
    attempts: 1,
    nextAttemptAt: null,
    code,
    uncertain: true,
    generation: 1,
    resumeDenial: null,
    effectPossible: false,
    noOutcome: false,
    origin: { kind: "console", integration: null },
  };
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getAllByText(/isso não prova rejeição\. Aguarde/)).toHaveLength(2);
  // The raw code stays only as a technical reference, never in place of the text.
  const raw = screen.getAllByText(new RegExp(code)).filter((el) => el.tagName !== "CODE");
  expect(raw).toEqual([]);
});

it("a auditoria não atribui a um passo o código do passo anterior da NF-e (#1256)", () => {
  operationTrail([
    { action: "operation.NFE_AUTHORITY_REJECTED", code: "NFE_SUBMIT_TIMEOUT" },
    { action: "operation.PAUSED_BY_USER", code: "NFE_AUTHORITY_UNAVAILABLE" },
    { action: "nfe_voiding.released", code: "NFE_VOIDING_CONFLICT" },
    { action: "nfe_issuance.rejected", code: "NFE_ISSUE_GTIN_INVALID" },
  ]);
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByText(/O autorizador recusou o pedido/)).toBeTruthy();
  expect(screen.getByText(/O GTIN de um item é inválido/)).toBeTruthy();
  expect(screen.queryByText(/não prova rejeição|tenta de novo sozinha|retida/)).toBeNull();
});

/** What each line of the trail says beside its title, and the code in its technical details. */
const trailLines = () =>
  [...document.querySelector(".ops-audit")!.children].map((line) => [
    line.querySelector(".gestao-row__title")!.textContent,
    line.querySelector(".ops-audit__line .gestao-meta")!.textContent,
    line.querySelectorAll(".ops-audit__details p code")[2]?.textContent,
  ]);
const by = "Por Sistema (automático)";
const uncertain = "Resultado do envio incerto; será reconciliado";
it("a linha antiga da auditoria não mostra o motivo do passo anterior, em nenhuma operação (#1335)", () => {
  operationTrail([
    { action: "operation.TRANSPORT_UNCERTAIN" },
    { action: "operation.PAUSED_BY_USER", code: "TRANSPORT_UNCERTAIN" },
    { action: "operation.retry_requested", code: "PAUSED_BY_USER" },
    { action: "operation.CODIGO_NOVO", code: "MANUAL_RETRY" },
    { action: "operation.succeeded", code: "EXECUTION_LOST" },
  ]);
  render(<Operations org={org} contextKey="ctx" />);
  expect(trailLines()).toEqual([
    [uncertain, by, "TRANSPORT_UNCERTAIN"],
    ["Pausada por uma pessoa", by, "PAUSED_BY_USER"],
    ["Retomada solicitada", by, undefined],
    [
      "Operação mudou de estado",
      `${by} · Motivo ainda sem descrição no painel (código CODIGO_NOVO)`,
      "CODIGO_NOVO",
    ],
    ["Operação concluída", by, undefined],
  ]);
});

it("a linha antiga e a nova do mesmo passo se agrupam, e a conclusão da Ciência guarda o cStat (#1335)", () => {
  operationTrail([
    { action: "operation.TRANSPORT_UNCERTAIN", code: "EXECUTION_LOST" },
    { action: "operation.TRANSPORT_UNCERTAIN", code: "TRANSPORT_UNCERTAIN" },
    { action: "operation.succeeded", code: "135" },
  ]);
  render(<Operations org={org} contextKey="ctx" />);
  expect(trailLines()).toEqual([
    [uncertain, by, "TRANSPORT_UNCERTAIN"],
    ["Operação concluída", `${by} · O fisco respondeu com o código 135`, "135"],
  ]);
  expect(screen.getByText(/^2 vezes/)).toBeTruthy();
});

it("o código que o worker devolveu aparece com texto na auditoria, com o número da família (#1436)", () => {
  operationTrail([
    { action: "operation.BATCH_UNAVAILABLE", code: "BATCH_UNAVAILABLE" },
    { action: "capture.SOURCE_472", code: "SOURCE_472" },
    { action: "operation.596", code: "596" },
    { action: "webhook.attempt", code: "HTTP_500", status: 500 },
    { action: "webhook.attempt", code: "NETWORK_ERROR" },
  ]);
  render(<Operations org={org} contextKey="ctx" />);
  expect(trailLines()).toEqual([
    [
      "Operação mudou de estado",
      `${by} · Uma resposta da fonte guardada pela captura não pôde ser lida de novo`,
      "BATCH_UNAVAILABLE",
    ],
    ["Captura precisa de atenção", `${by} · A fonte recusou a consulta (código 472)`, "SOURCE_472"],
    ["Operação mudou de estado", `${by} · O fisco respondeu com o código 596`, "596"],
    [actionTitle("webhook.attempt"), `${by} · Falhou (HTTP 500)`, "HTTP_500"],
    [actionTitle("webhook.attempt"), `${by} · Sem resposta do destino`, "NETWORK_ERROR"],
  ]);
});

it("a Situação da operação mostra o texto do código, e o desconhecido continua visível (#1436)", () => {
  const situation = (code: string) => {
    state.queries["observability:operation"] = {
      id: "op1",
      state: "failed",
      attempts: 1,
      nextAttemptAt: null,
      code,
      uncertain: false,
      generation: 1,
      resumeDenial: null,
      effectPossible: false,
      noOutcome: false,
      origin: { kind: "console", integration: null },
    };
    const { unmount } = render(<Operations org={org} contextKey="ctx" />);
    const text = screen.getByText("Situação").nextElementSibling!.textContent;
    unmount();
    return text;
  };
  operationTrail([{ action: "operation.accepted" }]);
  expect(situation("REGISTRY_RESTRICTED")).toBe(
    "A consulta cadastral deste CNPJ está bloqueada (código REGISTRY_RESTRICTED)",
  );
  expect(situation("CODIGO_NOVO")).toBe(
    "Motivo ainda sem descrição no painel (código CODIGO_NOVO)",
  );
});

it("a linha antiga da captura não mostra o motivo que ela tinha antes do passo (#1449)", () => {
  operationTrail([
    { action: "capture.pause", code: "SOURCE_CONSUMPTION_BLOCKED" },
    { action: "capture.pause", code: "PAUSED_BY_USER" },
    { action: "capture.resume", code: "PAUSED_BY_USER" },
    { action: "capture.release_withdrawn", code: "NO_DOCUMENTS" },
    { action: "capture.query_started", code: "RECONCILING_GAP" },
    { action: "capture.checkpoint_committed", code: "NO_DOCUMENTS" },
  ]);
  render(<Operations org={org} contextKey="ctx" />);
  expect(trailLines()).toEqual([
    ["Captura pausada", by, undefined],
    ["Captura pausada", `${by} · Pausada por uma pessoa`, "PAUSED_BY_USER"],
    ["Captura retomada", by, undefined],
    ["Captura desativada", by, undefined],
    ["Consulta da captura iniciada", by, undefined],
    [
      "Captura avançou o ponto de leitura",
      `${by} · Nenhum documento novo na última consulta`,
      "NO_DOCUMENTS",
    ],
  ]);
});
