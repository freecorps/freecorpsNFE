// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { FixedProductEnvironment } from "../lib/product-environment";
import { DeliveryRow, Webhooks } from "./webhooks";

/** Queries answer by name; `requested` keeps what the tab subscribed to. */
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  requested: [] as string[],
}));
function answer(fn: Parameters<typeof getFunctionName>[0], args?: unknown) {
  if (args === "skip") return undefined;
  const name = getFunctionName(fn);
  state.requested.push(name);
  return state.queries[name];
}
vi.mock("convex/react", () => ({ useQuery: answer, useMutation: () => vi.fn() }));
vi.mock("../lib/convex-query", () => ({
  useQuery: answer,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => {} }),
}));
vi.mock("@tanstack/react-router", () => ({
  useSearch: () => ({}),
  useNavigate: () => vi.fn(),
  Link: (props: { params: { developerSection: string }; children: React.ReactNode }) => (
    <a href={`#${props.params.developerSection}`}>{props.children}</a>
  ),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.requested = [];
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
  version: 1,
  secretVersion: 1,
  previousUntil: null,
  createdAt: 0,
};
function tab(
  g: Props["grants"][number],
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
        grants={[g]}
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

it("diz que a captura foi retirada, sem abrir a lista nem apontar para o acesso do projeto (#1012)", () => {
  tab(grant({ webhookProduction: "capture_withdrawn", offeredEnvironments: ["sandbox"] }));
  expect(screen.getByText(/a captura fiscal dela não está liberada/)).toBeTruthy();
  expect(screen.queryByText(/nunca/)).toBeNull();
  expect(screen.queryByText("ERP de produção")).toBeNull();
  expect(state.requested).not.toContain("webhooks:list");
  expect(screen.queryByText("Editar o acesso em Empresas e acesso")).toBeNull();
  expect(screen.getByRole("option").textContent).toContain("sem webhooks em Produção");
});

it("diz que nada foi liberado para a empresa sem captura nem emissão (#1012)", () => {
  tab(grant({ webhookProduction: "never_released", offeredEnvironments: ["sandbox"] }));
  expect(
    screen.getByText(/nem a captura fiscal nem a emissão de NFS-e foram liberadas/),
  ).toBeTruthy();
  expect(state.requested).not.toContain("webhooks:list");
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
