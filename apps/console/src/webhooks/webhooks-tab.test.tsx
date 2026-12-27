// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { FixedProductEnvironment } from "../lib/product-environment";
import { DeliveryRow, Webhooks } from "./webhooks";

/** Queries answer by name; `requested` keeps what the tab subscribed to. */
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  requested: [] as string[],
  search: {} as Record<string, unknown>,
  mutate: vi.fn(),
}));
function answer(fn: Parameters<typeof getFunctionName>[0], args?: unknown) {
  if (args === "skip") return undefined;
  const name = getFunctionName(fn);
  state.requested.push(name);
  return state.queries[name];
}
vi.mock("convex/react", () => ({
  useQuery: answer,
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
vi.mock("../lib/convex-query", () => ({
  useQuery: answer,
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0]) => {
    state.requested.push(getFunctionName(fn));
    return { results: [], status: "Exhausted", loadMore: () => {} };
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useSearch: () => state.search,
  useNavigate: () => vi.fn(),
  Link: (props: { params: { developerSection: string }; children: React.ReactNode }) => (
    <a href={`#${props.params.developerSection}`}>{props.children}</a>
  ),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.requested = [];
  state.search = {};
  state.mutate.mockReset();
});

type Props = Parameters<typeof Webhooks>[0];
const org = { id: "org", slug: "org" } as unknown as Props["org"];
function grant(fields: Partial<Props["grants"][number]>) {
  return {
    companyId: "c1",
    name: "Empresa Sintética",
    kind: "declared",
    scopes: ["webhooks:manage", "documents:read"],
    environments: ["sandbox", "production"],
    offeredEnvironments: ["sandbox", "production"],
    webhookProduction: "served",
    version: 1,
    ...fields,
  } as Props["grants"][number];
}
const endpoint = {
  id: "e1",
  name: "ERP de produção",
  url: "https://receiver.example.com/webhook",
  events: ["document.received"],
  active: true,
  state: "active",
  refusedEvents: [],
  version: 1,
  secretVersion: 1,
  previousUntil: null,
  createdAt: 0,
};
function tab(
  g: Props["grants"][number] | Props["grants"],
  { environment = "production", projectActive = true } = {},
) {
  state.queries["deployment:current"] = { environment: "sandbox" };
  state.queries["webhooks:list"] = [endpoint];
  render(
    <FixedProductEnvironment environment={environment as "sandbox" | "production"}>
      <Webhooks
        org={org}
        projectId={"p1" as Props["projectId"]}
        projectActive={projectActive}
        grants={Array.isArray(g) ? g : [g as Props["grants"][number]]}
      />
    </FixedProductEnvironment>,
  );
}

it("lista os destinos de Produção com a emissão liberada, sem a captura (#1012)", () => {
  tab(grant({ webhookProduction: "served" }));
  expect(screen.getByText("ERP de produção")).toBeTruthy();
  expect(state.requested).toContain("webhooks:list");
});

it("continua listando os destinos de Produção depois de a emissão ser retirada (#1012)", () => {
  // Retirada, a emissão não oferece mais Produção a uma concessão nova, mas o servidor serve.
  tab(grant({ webhookProduction: "served", offeredEnvironments: ["sandbox"] }));
  expect(screen.getByText("ERP de produção")).toBeTruthy();
  expect(screen.queryByText(/nunca foi ativada/)).toBeNull();
});

/** Only switching off and deleting are offered: nothing that creates, changes or delivers. */
async function onlySwitchesOff() {
  expect(screen.queryByRole("button", { name: "Novo destino" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: /teste|Editar|Rotacionar|^Ativar|Confirmar/ }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: /Excluir/ })).toBeTruthy();
  state.mutate.mockResolvedValue({});
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 5, 15, 15));
  fireEvent.click(screen.getByRole("button", { name: "Desativar destino" }));
  // Past the dialog's settle time, when a click is a decision.
  vi.setSystemTime(Date.UTC(2026, 5, 15, 15, 0, 1));
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: /Desativar/ }),
    );
  });
  vi.useRealTimers();
  expect(state.mutate).toHaveBeenCalledWith(
    "webhooks:update",
    expect.objectContaining({ endpointId: "e1", active: false }),
  );
}

it.each([
  ["capture_withdrawn", /a captura de NF-e dela não está liberada/, "sem webhooks em Produção"],
  [
    "nfse_capture_withdrawn",
    /ainda recebem os das NFS-e já capturadas/,
    "captura de NFS-e não liberada",
  ],
] as const)(
  "%s: lista os destinos só para desativar e excluir (#1012, #1040, #1134)",
  async (webhookProduction, notice, option) => {
    state.search = { endpoint: "e1" };
    tab(grant({ webhookProduction, offeredEnvironments: ["sandbox"] }));
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.queryByText(/nunca/)).toBeNull();
    await onlySwitchesOff();
    // The deliveries stay refused by the server, so they are not asked for.
    expect(state.requested).not.toContain("webhooks:deliveries");
    expect(screen.queryByText("Editar o acesso em Empresas e acesso")).toBeNull();
    expect(screen.getByRole("option").textContent).toContain(option);
  },
);

it("diz que nada foi liberado para a empresa sem captura nem emissão (#1012)", () => {
  tab(grant({ webhookProduction: "never_released", offeredEnvironments: ["sandbox"] }));
  expect(screen.getByText(/nenhuma captura \(NF-e ou NFS-e\) nem a emissão real/)).toBeTruthy();
  expect(state.requested).not.toContain("webhooks:list");
});

describe("empresa arquivada (#1040)", () => {
  const archived = grant({ companyId: "c2" as never, name: "Padaria Encerrada", archived: true });

  it("lista os destinos só para desativar e excluir, com as entregas para leitura", async () => {
    state.search = { company: "c2", endpoint: "e1" };
    tab(archived, { environment: "sandbox" });
    expect(screen.getByText(/está arquivada: os destinos dela só podem/)).toBeTruthy();
    expect(screen.queryByText("Editar o acesso em Empresas e acesso")).toBeNull();
    await onlySwitchesOff();
    expect(state.requested).toContain("webhooks:deliveries");
    expect(screen.queryByText(/Envie um teste/)).toBeNull();
  });

  it("nunca é a empresa que a aba abre sozinha", () => {
    tab([archived, grant({})], { environment: "sandbox" });
    expect(screen.getByLabelText<HTMLSelectElement>("Empresa do destino").value).toBe("c1");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Empresa Sintética",
      "Padaria Encerrada · arquivada",
    ]);
    cleanup();
    state.requested = [];
    tab(archived, { environment: "sandbox" });
    expect(state.requested).not.toContain("webhooks:list");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/As empresas deste projeto estão arquivadas/)).toBeTruthy();
  });

  it("sem o escopo de webhooks, não manda editar um acesso que o servidor não deixa editar", () => {
    state.search = { company: "c2" };
    tab({ ...archived, scopes: ["documents:read"] } as typeof archived, { environment: "sandbox" });
    expect(screen.getByText(/não tem o escopo Webhooks/)).toBeTruthy();
    expect(screen.queryByText("Editar o acesso em Empresas e acesso")).toBeNull();
    expect(state.requested).not.toContain("webhooks:list");
  });

  it("nunca liberada em Produção, continua sem lista", () => {
    state.search = { company: "c2" };
    tab({ ...archived, webhookProduction: "never_released" } as typeof archived);
    expect(state.requested).not.toContain("webhooks:list");
  });
});

it("em Sandbox ignora a disponibilidade de Produção e lista os destinos", () => {
  tab(grant({ webhookProduction: "never_released" }), { environment: "sandbox" });
  expect(screen.getByText("ERP de produção")).toBeTruthy();
});

it("projeto desativado explica o estado e aponta a reativação, sem pedir a lista (#1009)", () => {
  tab(grant({}), { projectActive: false });
  expect(screen.getByText("Projeto desativado")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Reativar em Empresas e acesso" }).getAttribute("href"),
  ).toBe("#projects");
  expect(state.requested).not.toContain("webhooks:list");
  expect(screen.queryByText("ERP de produção")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

type Row = Parameters<typeof DeliveryRow>[0];
function row(fields: Partial<Row["delivery"]>, endpointState: Row["endpointState"]) {
  const d = {
    id: "d1",
    eventId: "evt_1",
    type: "webhook.test",
    resourceVersion: 1,
    state: "failed",
    attempts: 16,
    resends: 0,
    generation: 1,
    nextAttemptAt: null,
    code: "ATTEMPTS_EXHAUSTED",
    httpStatus: null,
    durationMs: null,
    response: null,
    createdAt: 0,
    canRetry: false,
    ...fields,
  } as Row["delivery"];
  render(
    <ul>
      <DeliveryRow org={org} delivery={d} endpointState={endpointState} />
    </ul>,
  );
}

it("entrega de destino desativado não oferece reenvio e diz por quê (#1010)", () => {
  row({ canRetry: false }, "disabled");
  expect(screen.queryByRole("button", { name: /^Reenviar entrega/ })).toBeNull();
  expect(screen.getByText("Ative o destino para reenviar esta entrega.")).toBeTruthy();
});

it("entrega de destino que precisa de confirmação pede a confirmação (#1010)", () => {
  row({ canRetry: false }, "needs_confirmation");
  expect(screen.queryByRole("button", { name: /^Reenviar entrega/ })).toBeNull();
  expect(screen.getByText("Confirme o destino para reenviar esta entrega.")).toBeTruthy();
});

it("entrega com os reenvios gastos diz o limite, mesmo com o destino desativado (#1010)", () => {
  row({ canRetry: false, resends: 3 }, "disabled");
  expect(screen.queryByRole("button", { name: /^Reenviar entrega/ })).toBeNull();
  expect(screen.getByText("Os 3 reenvios desta entrega já foram usados.")).toBeTruthy();
});

it("entrega que o servidor reenvia mostra o botão, sem motivo de bloqueio", () => {
  row({ canRetry: true }, "active");
  expect(
    screen.getByRole("button", { name: /^Reenviar entrega de Teste sintético, .+, evento evt_1$/ }),
  ).toBeTruthy();
  expect(screen.queryByText(/Ative o destino|reenvios desta entrega/)).toBeNull();
});

it("a empresa do endereço fora das concessões carregadas não é dada como indisponível (#1517)", () => {
  state.search = { company: "c99" };
  state.queries["deployment:current"] = { environment: "sandbox" };
  const page = (complete: boolean) => (
    <Webhooks
      org={org}
      projectId={"p1" as Props["projectId"]}
      projectActive
      grants={[grant({}) as Props["grants"][number]]}
      complete={complete}
    />
  );
  const view = render(page(false));
  expect(screen.getByText(/não está entre as já carregadas/)).toBeTruthy();
  expect(screen.queryByText(/Empresa indisponível/)).toBeNull();
  view.rerender(page(true));
  expect(screen.getByText(/Empresa indisponível neste projeto/)).toBeTruthy();
});

it("com mais concessões por carregar, não diz que todas as empresas estão arquivadas (#1517)", () => {
  state.search = {};
  state.queries["deployment:current"] = { environment: "sandbox" };
  render(
    <Webhooks
      org={org}
      projectId={"p1" as Props["projectId"]}
      projectActive
      grants={[grant({ archived: true }) as Props["grants"][number]]}
      complete={false}
    />,
  );
  expect(screen.getByText(/carregue mais empresas concedidas/)).toBeTruthy();
  expect(screen.queryByText(/As empresas deste projeto estão arquivadas/)).toBeNull();
});
