// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { groupAuditRows, Operations, referenceFrom } from "./operations";
import { actionLabel, actorLabel, codeLabel } from "./operation-labels";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: {} as Record<string, unknown>,
  queries: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
  paginated: [] as { name: string; args: unknown }[],
  mutate: vi.fn(),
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
vi.mock("convex/react", () => ({
  useMutation: () => state.mutate,
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(fn);
    state.calls.push({ name, args });
    return args === "skip" ? undefined : state.queries[name];
  },
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    state.paginated.push({ name: getFunctionName(fn), args });
    return {
      results: getFunctionName(fn) === "observability:audit" ? auditRows : [],
      status: "Exhausted",
      loadMore: vi.fn(),
    };
  },
}));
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
  state.queries = {
    "observability:overview": {
      monitors: [
        {
          _id: "mon1",
          companyId: "c1",
          projectId: "p1",
          ownerMembershipId: "m1",
          enabled: true,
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
});

it("traduz ações e códigos com fallback para o código bruto", () => {
  expect(actionLabel("operation.TRANSPORT_UNCERTAIN")).toBe(
    "Resultado do envio incerto; será reconciliado",
  );
  expect(actionLabel("operation.accepted")).toBe("Operação aceita");
  expect(actionLabel("export.requested")).toBe("Exportação solicitada");
  // The fiscal capture's interval changes without turning it off (#432).
  expect(actionLabel("capture.fiscal_interval_changed")).toBe(
    "Intervalo mínimo da captura fiscal alterado",
  );
  expect(actionLabel("capture.interval_postponed")).toBe(
    "Próxima consulta adiada pelo novo intervalo",
  );
  expect(actionLabel("http.confirmImport")).toBe("Importação confirmada pelo seu sistema");
  expect(actionLabel("document.received")).toBe("Documento recebido");
  // Código ainda sem tradução: título da família, e o código aparece ao lado como motivo.
  expect(actionLabel("operation.ALGO_NOVO")).toBe("Operação mudou de estado");
  expect(actionLabel("capture.CODIGO_NOVO")).toBe("Captura precisa de atenção");
  expect(actionLabel("custom.unknown_action")).toBe("Ação sem título no painel");
  expect(actionLabel("http.rotaNova")).toBe("Ação sem título no painel");
  expect(codeLabel("CODIGO_DESCONHECIDO")).toBe("CODIGO_DESCONHECIDO");
  expect(actorLabel("key:k1", "ERP")).toBe("Chave de API “ERP”");
  expect(actorLabel("key:k1", undefined)).toBe("Chave de API");
  expect(actorLabel("membership:m1", undefined)).toBe("Membro da organização");
  expect(actorLabel("system", undefined)).toBe("Sistema (automático)");
  expect(actorLabel("k17ce357pckst4k1tt6bbppcfs8fzn1r", undefined)).toBe("Membro da organização");
  expect(actorLabel("controlled-proof", undefined)).toBe("controlled-proof");
});

it("agrupa repetições da mesma operação, mesmo intercaladas com outras", () => {
  const groups = groupAuditRows(auditRows as never);
  expect(groups.map((g) => [g.first._id, g.count])).toEqual([
    ["a1", 1],
    ["t1", 3],
    ["x1", 1],
    ["h1", 1],
    ["h2", 1],
    ["d1", 1],
    ["i1", 1],
  ]);
  const row = (id: string, action: string, operationId: string) => ({
    ...base,
    _id: id,
    actor: "system",
    action,
    operationId,
    target: operationId,
    createdAt: 0,
  });
  const interleaved = groupAuditRows([
    row("u1", "operation.TRANSPORT_UNCERTAIN", "op1"),
    row("e1", "export.requested", "exp"),
    row("u2", "operation.TRANSPORT_UNCERTAIN", "op1"),
    row("r1", "operation.retry_requested", "op1"),
    row("u3", "operation.TRANSPORT_UNCERTAIN", "op1"),
  ] as never);
  // Outra operação no meio não separa; uma etapa diferente da mesma operação separa.
  expect(interleaved.map((g) => [g.first._id, g.count])).toEqual([
    ["u1", 2],
    ["e1", 1],
    ["r1", 1],
    ["u3", 1],
  ]);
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

it("busca e limpeza atualizam o parâmetro ref da rota", () => {
  render(<Operations org={org} contextKey="ctx" />);
  fireEvent.change(screen.getByLabelText("Referência da solicitação, operação ou evento"), {
    target: { value: " req-123 " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Investigar" }));
  expect(state.navigate).toHaveBeenLastCalledWith({
    to: "/app/$organizationSlug/operations",
    params: { organizationSlug: "equipe" },
    search: { ref: "req-123" },
  });
  cleanup();
  state.search = { ref: "req-123" };
  render(<Operations org={org} contextKey="ctx" />);
  fireEvent.click(screen.getByRole("button", { name: "Limpar investigação" }));
  expect(state.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ search: {} }));
});

it("mostra nomes, ações legíveis, eventos agrupados e referência clicável", () => {
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByRole("heading", { name: "Padaria Sintética" })).toBeTruthy();
  expect(screen.getByText("Monitor ativo")).toBeTruthy();
  expect(screen.getByText(/Projeto: ERP Sintético/)).toBeTruthy();
  expect(screen.getByText(/Responsável: Maria Gestora/)).toBeTruthy();
  const audit = screen.getByRole("region", { name: "Auditoria" });
  expect(within(audit).getByText("Operação aceita", { selector: "strong" })).toBeTruthy();
  expect(within(audit).getByText(/Por Maria Gestora · Empresa: Padaria Sintética/)).toBeTruthy();
  expect(
    within(audit).getAllByText("Resultado do envio incerto; será reconciliado", {
      selector: "strong",
    }),
  ).toHaveLength(1);
  expect(within(audit).getByText(/^3 vezes, de /)).toBeTruthy();
  // Ação desconhecida ganha o rótulo genérico com o código ao lado; ator fora da resolução usa
  // rótulo genérico.
  const untitled = within(audit).getByText("Ação sem título no painel", {
    selector: "strong",
    exact: false,
  });
  expect(within(untitled).getByText("custom.unknown_action", { selector: "code" })).toBeTruthy();
  expect(within(audit).getByText(/Por Membro da organização/)).toBeTruthy();
  // A importação pela API lê de cima a baixo em português; o código fica nos detalhes (#648).
  const titles = within(audit)
    .getAllByRole("listitem")
    .map((item) => item.querySelector("strong")?.firstChild?.textContent);
  expect(titles).toEqual([
    "Operação aceita",
    "Resultado do envio incerto; será reconciliado",
    "Ação sem título no painel",
    "Importação reservada pelo seu sistema",
    "Importação confirmada pelo seu sistema",
    "Documento recebido",
    "Importação concluída",
  ]);
  expect(within(audit).getAllByText(/Por Chave de API “ERP Sintético”/)).toHaveLength(2);
  for (const code of ["http.confirmImport", "document.received", "import.completed"])
    expect(within(audit).getByText(code, { selector: "code" })).toBeTruthy();
  const links = within(audit).getAllByRole("link", { name: /^Investigar esta referência: / });
  expect(links.map((l) => l.getAttribute("href"))).toEqual([
    "?ref=op1",
    "?ref=op1",
    "?ref=alvo",
    "?ref=req-1",
    "?ref=req-2",
    "?ref=evt-1",
    "?ref=evt-2",
  ]);
  // Numa lista de links ou botões do leitor de tela, cada um diz a que linha pertence (#658).
  const toggles = within(audit).getAllByRole("button", { name: /^Detalhes técnicos: / });
  expect(toggles).toHaveLength(titles.length);
  for (const named of [links, toggles]) {
    const accessible = named.map((element) => element.getAttribute("aria-label"));
    expect(new Set(accessible).size).toBe(accessible.length);
  }
  expect(toggles[0]!.getAttribute("aria-label")).toMatch(/^Detalhes técnicos: Operação aceita, /);
  // Código bruto continua disponível para o suporte.
  expect(
    within(audit).getAllByText("operation.TRANSPORT_UNCERTAIN", { selector: "code" }).length,
  ).toBeGreaterThan(0);
  const names = state.calls.find((c) => c.name === "observability:names" && c.args !== "skip");
  expect(names?.args).toMatchObject({ organizationId: "org" });
});

it("diz no painel por que um monitor parou sozinho (#422)", () => {
  const monitor = (state.queries["observability:overview"] as { monitors: object[] }).monitors[0];
  state.queries["observability:overview"] = {
    ...(state.queries["observability:overview"] as object),
    monitors: [
      {
        ...monitor,
        enabled: false,
        stopped: { code: "CAPTURE_RELEASE_WITHDRAWN", at: Date.UTC(2026, 9, 20, 12) },
      },
      { ...monitor, _id: "mon2", enabled: false },
      {
        ...monitor,
        _id: "mon3",
        enabled: false,
        stopped: { code: "ACCESS_REVOKED", at: Date.UTC(2026, 9, 20, 12) },
      },
    ],
  };
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByText("Monitor parado: captura fiscal retirada")).toBeTruthy();
  expect(screen.getByText(/Os documentos já capturados continuam disponíveis/)).toBeTruthy();
  expect(screen.getByText("Monitor parado: acesso revogado")).toBeTruthy();
  // A monitor a manager paused has no notice: only the stops the server made say why.
  expect(screen.getAllByText(/^Monitor parado:/)).toHaveLength(2);
});

it("explica que a operação de uma integração é controlada pela API dela", async () => {
  state.search = { ref: "op1" };
  state.queries["observability:operation"] = {
    state: "queued",
    attempts: 0,
    nextAttemptAt: null,
    generation: 1,
    uncertain: false,
  };
  state.mutate.mockRejectedValueOnce(
    new ConvexError({ code: "INTEGRATION_RECORD", integration: "ERP Sintético" }),
  );
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByRole("heading", { name: "Operação: Na fila" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Pausar operação" }));
  });
  expect(screen.getByRole("alert").textContent).toMatch(/Criado pelo projeto ERP Sintético/);
  state.queries["observability:operation"] = undefined;
});

it.each([
  ["ACCESS_REVOKED", /O acesso que originou esta operação mudou.*Faça um novo pedido/],
  [
    "RECOVERY_BUDGET_EXHAUSTED",
    /já usou as 12 retomadas.*Fale com o suporte informando a referência/,
  ],
  ["RECONCILIATION_REQUIRED", /resultado externo é incerto.*Não faça um novo pedido/],
  ["ATTEMPTS_EXHAUSTED", /esgotou as tentativas.*Corrija a causa da última falha/],
  ["OPERATION_CONFLICT", /mudou de estado enquanto a página estava aberta/],
  ["UNAUTHENTICATED", /Sua sessão terminou. Entre novamente/],
  ["OUTRO_CODIGO", /O servidor recusou a ação. Recarregue a página/],
])("retomar recusado com %s diz a causa e o que resta fazer", async (code, message) => {
  state.search = { ref: "op1" };
  state.queries["observability:operation"] = {
    state: "paused",
    attempts: 3,
    nextAttemptAt: null,
    generation: 1,
    uncertain: false,
  };
  state.mutate.mockRejectedValueOnce(new ConvexError({ code }));
  render(<Operations org={org} contextKey="ctx" />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retomar operação" }));
  });
  const alert = screen.getByRole("alert").textContent ?? "";
  expect(alert).toMatch(message);
  expect(alert).not.toContain("Confira os dados e a ação permitida");
  state.queries["observability:operation"] = undefined;
});

it("nomeia as métricas do monitor sem jargão e explica o alerta (#732)", () => {
  const overview = state.queries["observability:overview"] as {
    monitors: { metrics: unknown[] }[];
  };
  state.queries["observability:overview"] = {
    ...overview,
    monitors: [
      {
        ...overview.monitors[0],
        metrics: [
          { kind: "lease", value: 2, capped: false, target: "op1" },
          { kind: "cursor", value: 5 * 60_000, capped: false, target: "s1" },
        ],
      },
    ],
    alerts: [{ _id: "al1", monitorId: "mon1", kind: "source", openedAt: 0, target: "op1" }],
  };
  render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByText("Execuções interrompidas")).toBeTruthy();
  expect(screen.getByText("Tempo desde a última captura")).toBeTruthy();
  expect(
    screen.getByText(
      /Com a fonte indisponível, espere o intervalo entre tentativas que ela pede\./,
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/Leases|cursor|backoff/)).toBeNull();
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

it("os filtros da auditoria ficam na URL: recarregar mantém período, ator e ação", () => {
  state.search = { ref: "op1" };
  render(<Operations org={org} contextKey="ctx" />);
  fireEvent.change(screen.getByLabelText("Ação"), { target: { value: "export.requested" } });
  fireEvent.change(screen.getByLabelText("De, no horário de Brasília"), {
    target: { value: "2026-10-09" },
  });
  fireEvent.change(screen.getByLabelText("Até, no horário de Brasília"), {
    target: { value: "2026-10-10" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Filtrar auditoria" }));
  // The investigation stays, and empty filters stay out of the address.
  expect(state.navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      search: { ref: "op1", action: "export.requested", from: "2026-10-09", until: "2026-10-10" },
      resetScroll: false,
    }),
  );
  // A reload: a new page with only the address.
  cleanup();
  state.paginated = [];
  state.search = { action: "export.requested", from: "2026-10-09", until: "2026-10-10" };
  render(<Operations org={org} contextKey="ctx" />);
  expect(state.paginated.find((call) => call.name === "observability:audit")?.args).toMatchObject({
    action: "export.requested",
    actor: undefined,
    from: Date.UTC(2026, 9, 9, 3),
    until: Date.UTC(2026, 9, 11, 3) - 1,
  });
  expect((screen.getByLabelText("Ação") as HTMLInputElement).value).toBe("export.requested");
  expect((screen.getByLabelText("De, no horário de Brasília") as HTMLInputElement).value).toBe(
    "2026-10-09",
  );
  // Investigating keeps the audit's filters in the address.
  fireEvent.change(screen.getByLabelText("Referência da solicitação, operação ou evento"), {
    target: { value: "req-9" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Investigar" }));
  expect(state.navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      search: { action: "export.requested", from: "2026-10-09", until: "2026-10-10", ref: "req-9" },
    }),
  );
});

it("investigar a referência de uma linha mantém os filtros da auditoria na URL", () => {
  state.search = { action: "export.requested", from: "2026-10-09", until: "2026-10-10" };
  render(<Operations org={org} contextKey="ctx" />);
  const audit = screen.getByRole("region", { name: "Auditoria" });
  const [link] = within(audit).getAllByRole("link", { name: /^Investigar esta referência: / });
  expect(JSON.parse(link!.getAttribute("data-search")!)).toEqual({
    ...state.search,
    ref: expect.any(String),
  });
});

it("voltar no histórico mostra nos campos os filtros da URL, sem remontar o formulário", () => {
  state.search = { action: "export.requested", from: "2026-10-09", until: "2026-10-10" };
  const view = render(<Operations org={org} contextKey="ctx" />);
  const button = screen.getByRole("button", { name: "Filtrar auditoria" });
  button.focus();
  state.search = { from: "2026-09-01", until: "2026-09-02" };
  view.rerender(<Operations org={org} contextKey="ctx" />);
  expect((screen.getByLabelText("Ação") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("De, no horário de Brasília") as HTMLInputElement).value).toBe(
    "2026-09-01",
  );
  expect(document.activeElement).toBe(button);
});

it("um período da URL que a auditoria recusa volta ao padrão, sem ator inválido", () => {
  state.search = { actor: "com espaço", from: "2026-10-10", until: "2026-10-09" };
  render(<Operations org={org} contextKey="ctx" />);
  const args = state.paginated.find((call) => call.name === "observability:audit")?.args as {
    actor?: string;
    from: number;
    until: number;
  };
  expect(args.actor).toBeUndefined();
  // The default: the last 7 days by the hour.
  expect(args.until - args.from).toBe(8 * 24 * 3_600_000);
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
  fireEvent.click(screen.getByRole("button", { name: "Remover monitor pausado" }));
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

it("a recusa da remoção do monitor fica no diálogo, sem fechá-lo (#732)", async () => {
  const overview = state.queries["observability:overview"] as {
    monitors: { enabled: boolean }[];
  };
  state.queries["observability:overview"] = {
    ...overview,
    monitors: [{ ...overview.monitors[0], enabled: false }],
  };
  state.mutate.mockReset();
  state.mutate.mockRejectedValue(new ConvexError({ code: "OPERATION_CONFLICT" }));
  render(<Operations org={org} contextKey="ctx" />);
  fireEvent.click(screen.getByRole("button", { name: "Remover monitor pausado" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }));
  });
  const dialog = screen.getByRole("alertdialog");
  expect(
    within(dialog).getByText(
      "O monitor mudou enquanto a página estava aberta. Confira o estado atual e tente novamente.",
    ),
  ).toBeTruthy();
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
  vi.useRealTimers();
});

it("leituras da API: período que começa nesta hora diz que ela ainda não foi somada (#641)", () => {
  // 00:10 em Brasília: filtrar o dia de hoje começa o período na hora atual.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 13, 3, 10));
  state.queries["observability:readTotals"] = { capped: false, totals: [] };
  const view = render(<Operations org={org} contextKey="ctx" />);
  expect(screen.getByText("Nenhuma leitura neste período")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("De, no horário de Brasília"), {
    target: { value: "2026-12-13" },
  });
  fireEvent.change(screen.getByLabelText("Até, no horário de Brasília"), {
    target: { value: "2026-12-13" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Filtrar auditoria" }));
  followNavigation(view);
  expect(screen.getByText("Leituras desta hora ainda não somadas")).toBeTruthy();
  vi.useRealTimers();
});
