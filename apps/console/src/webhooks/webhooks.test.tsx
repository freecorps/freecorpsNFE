// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { DeliveryRow, EndpointDetail, EndpointForm, Rotation, urlRefused } from "./webhooks";

const server = vi.hoisted(() => ({
  refusal: {} as Record<string, string>,
  calls: [] as unknown[],
  attempts: undefined as unknown,
}));
vi.mock("convex/react", () => ({
  useMutation: () => (args: unknown) => {
    server.calls.push(args);
    return server.refusal.code
      ? Promise.reject(new ConvexError(server.refusal))
      : Promise.resolve(null);
  },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: (props: { children: React.ReactNode }) => <a href="#acesso">{props.children}</a>,
}));
vi.mock("../lib/convex-query", () => ({
  useQuery: () => server.attempts,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => {} }),
}));
afterEach(() => {
  cleanup();
  server.attempts = undefined;
});

type Props = Parameters<typeof EndpointForm>[0];
const scope = {
  organizationId: "org",
  projectId: "p1",
  companyId: "c1",
  environment: "sandbox",
} as unknown as Props["scope"];
const endpoint = {
  id: "e1",
  name: "ERP",
  url: "https://receiver.example.com/webhook",
  events: ["document.received"],
  active: true,
  state: "active",
  refusedEvents: [],
  version: 1,
  secretVersion: 1,
  previousUntil: null,
} as unknown as Props["endpoint"];
const flushFrames = () => act(() => new Promise((resolve) => requestAnimationFrame(resolve)));

async function submit(url: string, existing?: Props["endpoint"]) {
  render(
    <EndpointForm
      scope={scope}
      endpoint={existing}
      available={["document.received"]}
      close={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("Nome do destino"), { target: { value: "ERP" } });
  fireEvent.change(screen.getByLabelText("URL HTTPS"), { target: { value: url } });
  const button = screen.getByRole("button", {
    name: existing ? "Salvar destino" : "Criar destino",
  });
  await act(async () => {
    fireEvent.submit(button.closest("form")!);
  });
  await flushFrames();
  return screen.getByLabelText("URL HTTPS");
}

it("mostra a recusa da URL no próprio campo e leva o foco a ele, no cadastro (#314)", async () => {
  server.refusal = { code: "INVALID_REQUEST", field: "url" };
  const field = await submit("https://203.0.113.10/webhook");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById("webhook-create-url-error")!.textContent).toBe(urlRefused);
  expect(field.getAttribute("aria-describedby")).toContain("webhook-create-url-error");
  expect(document.activeElement).toBe(field);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("sem login recente, cadastrar e trocar o endereço pedem a senha da conta (#1045)", async () => {
  server.refusal = { code: "RECENT_LOGIN_REQUIRED" };
  for (const existing of [undefined, endpoint]) {
    await submit("https://other.example.com/webhook", existing);
    expect(screen.getByLabelText("Senha da conta")).toBeTruthy();
    cleanup();
  }
});

it("sem login recente, trocar o segredo pede a senha da conta, e fechar o pedido não repete a troca (#1149)", async () => {
  server.refusal = { code: "RECENT_LOGIN_REQUIRED" };
  server.calls = [];
  render(<Rotation endpoint={endpoint!} close={() => {}} />);
  await act(async () => {
    fireEvent.submit(screen.getByRole("button", { name: "Confirmar rotação" }).closest("form")!);
  });
  const dialog = screen.getByLabelText("Senha da conta").closest('[role="alertdialog"]')!;
  await act(async () => {
    fireEvent.click(
      Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Cancelar")!,
    );
  });
  expect(server.calls).toEqual([{ endpointId: "e1", expectedVersion: 1, overlapMs: 3600000 }]);
  expect(screen.getByRole("alert").textContent).toContain("Confirme a senha da sua conta");
  expect(screen.queryByLabelText("Segredo do webhook")).toBeNull();
});

it("recusa sem o campo url continua no aviso geral", async () => {
  server.refusal = { code: "INVALID_REQUEST" };
  const field = await submit("https://receiver.example.com/webhook");
  expect(field.getAttribute("aria-invalid")).toBeNull();
  expect(document.getElementById("webhook-create-url-error")).toBeNull();
  expect(screen.getByRole("alert").textContent).toMatch(/Confira o nome/);
  expect(document.activeElement).not.toBe(field);
});

it("a troca de segredo recusada por janela em andamento diz a causa da troca, não a do cadastro", async () => {
  server.refusal = { code: "ROTATION_IN_PROGRESS" };
  render(<Rotation endpoint={endpoint!} close={() => {}} />);
  await act(async () => {
    fireEvent.submit(screen.getByRole("button", { name: "Confirmar rotação" }).closest("form")!);
  });
  const alert = screen.getByRole("alert").textContent;
  expect(alert).toContain("Aguarde o fim da coexistência antes de uma nova rotação.");
  expect(alert).not.toContain("Confira o nome");
});

function detail(onRemoval = vi.fn()) {
  server.calls = [];
  render(
    <EndpointDetail
      org={{ id: "org", slug: "org" } as unknown as Parameters<typeof EndpointDetail>[0]["org"]}
      endpoint={endpoint!}
      scope={scope}
      available={["document.received"]}
      onRemoval={onRemoval}
    />,
  );
  return onRemoval;
}
it("evento assinado que perdeu a permissão aparece na situação, com o que fazer (#1059)", () => {
  render(
    <EndpointDetail
      org={{ id: "org", slug: "org" } as unknown as Parameters<typeof EndpointDetail>[0]["org"]}
      endpoint={{
        ...endpoint!,
        events: ["document.received", "import.completed"],
        refusedEvents: ["document.received"],
      }}
      scope={scope}
      available={["import.completed"]}
      onRemoval={vi.fn()}
    />,
  );
  expect(screen.getByText("Falta permissão")).toBeTruthy();
  expect(screen.queryByText("Ativo")).toBeNull();
  const notice = screen.getByText("Eventos sem permissão").parentElement!.textContent;
  expect(notice).toContain("não são entregues: Documento recebido. Devolva a permissão em");
  expect(notice).toContain("edite o destino e salve");
});
it("destino parado pela concessão revogada e concedida de novo não aparece como ativo e se confirma (#1008)", async () => {
  server.refusal = {};
  server.calls = [];
  render(
    <EndpointDetail
      org={{ id: "org", slug: "org" } as unknown as Parameters<typeof EndpointDetail>[0]["org"]}
      endpoint={{ ...endpoint!, state: "needs_confirmation" }}
      scope={scope}
      available={["document.received"]}
      onRemoval={vi.fn()}
    />,
  );
  expect(screen.getByText("Precisa confirmar")).toBeTruthy();
  expect(screen.queryByText("Ativo")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Enviar teste sintético" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.getByText("Confirme o destino para enviar um teste.")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar destino" }));
  });
  expect(server.calls).toEqual([
    {
      endpointId: "e1",
      expectedVersion: 1,
      active: true,
      name: "ERP",
      url: "https://receiver.example.com/webhook",
      events: ["document.received"],
    },
  ]);
  expect(screen.getByText(/^Destino confirmado\./).closest('[role="status"]')).toBeTruthy();
});
async function confirmRemoval() {
  fireEvent.click(screen.getByRole("button", { name: "Excluir destino" }));
  const dialog = screen.getByRole("alertdialog", { name: "Excluir ERP?" });
  expect(dialog.textContent).toContain("as entregas pendentes não serão enviadas");
  await act(async () => {
    fireEvent.click(
      Array.from(dialog.querySelectorAll("button")).find(
        (b) => b.textContent === "Excluir destino",
      )!,
    );
  });
  await flushFrames();
}

it("excluir pede confirmação e só avisa a lista depois de o servidor aceitar", async () => {
  server.refusal = {};
  const onRemoval = detail();
  await confirmRemoval();
  expect(server.calls).toEqual([{ endpointId: "e1", expectedVersion: 1 }]);
  expect(onRemoval.mock.calls).toEqual([
    [{ id: "e1", name: "ERP", done: false }],
    [{ id: "e1", name: "ERP", done: true }],
  ]);
});

it("a exclusão recusada fica no diálogo e a lista volta ao destino", async () => {
  server.refusal = { code: "ENDPOINT_CHANGED" };
  const onRemoval = detail();
  await confirmRemoval();
  expect(onRemoval.mock.calls.at(-1)).toEqual([null]);
  expect(screen.getByRole("alertdialog").textContent).toContain("O destino mudou.");
});

type Row = Parameters<typeof DeliveryRow>[0];
function delivery(fields: Partial<Row["delivery"]>) {
  const d = {
    id: "d1",
    eventId: "evt_1",
    type: "webhook.test",
    resourceVersion: 1,
    state: "delivered",
    attempts: 1,
    resends: 0,
    generation: 1,
    nextAttemptAt: null,
    code: null,
    httpStatus: null,
    durationMs: 120,
    response: null,
    createdAt: 0,
    canRetry: false,
    ...fields,
  } as Row["delivery"];
  render(
    <ul>
      <DeliveryRow
        org={{ _id: "org" } as unknown as Row["org"]}
        delivery={d}
        endpointState="active"
      />
    </ul>,
  );
  return screen.getByRole("listitem");
}

it("entrega aceita com 2xx mostra o código HTTP como dado, sem aviso (#1013)", () => {
  server.attempts = [
    { number: 1, startedAt: 0, finishedAt: 1, code: "HTTP_204", httpStatus: 204, durationMs: 9 },
  ];
  const row = delivery({
    code: "HTTP_204",
    httpStatus: 204,
    response: "HTTP 204. Corpo remoto omitido.",
  });
  expect(row.querySelector(".ui-callout")).toBeNull();
  expect(row.textContent).toContain("HTTP 204");
  expect(row.textContent).not.toContain("Corpo remoto omitido");
  fireEvent.click(screen.getByRole("button", { name: /^Ver tentativas de .+, evento evt_/ }));
  expect(screen.getByRole("list", { name: "Tentativas" }).textContent).toContain(
    "Aceita (HTTP 204)",
  );
  expect(screen.getByRole("list", { name: "Tentativas" }).textContent).not.toContain("HTTP_204");
});

it("entrega em falha diz a causa em pt-BR e o que fazer, em cada código operacional (#1013)", () => {
  const causes: [Partial<Row["delivery"]>, string][] = [
    [
      { state: "failed", code: "HTTP_404", httpStatus: 404 },
      "O destino recusou a entrega com HTTP 404",
    ],
    [{ state: "retry_wait", code: "HTTP_503", httpStatus: 503 }, "nova tentativa automática"],
    [{ state: "failed", code: "HTTP_503", httpStatus: 503 }, "As tentativas automáticas acabaram"],
    [
      { state: "retry_wait", code: "HTTP_429", httpStatus: 429 },
      "O destino pediu para esperar (HTTP 429)",
    ],
    [{ state: "failed", code: "HTTP_301", httpStatus: 301 }, "redirecionamento"],
    [{ state: "retry_wait", code: "NETWORK_ERROR" }, "O destino não respondeu"],
    [{ state: "failed", code: "DESTINATION_DENIED" }, "endereço que não aceitamos"],
    [{ state: "failed", code: "SIGNING_UNAVAILABLE" }, "não foi assinada"],
    [{ state: "retry_wait", code: "DELIVERY_UNCERTAIN" }, "Não há confirmação"],
    [{ state: "retry_wait", code: "NOT_SENT" }, "o destino não recebeu esta tentativa"],
    [{ state: "failed", code: "NOT_SENT" }, "acabaram; reenvie a entrega"],
    [{ state: "failed", code: "ATTEMPTS_EXHAUSTED" }, "As tentativas automáticas acabaram"],
  ];
  for (const [fields, cause] of causes) {
    const row = delivery(fields);
    const callout = row.querySelector(".ui-callout");
    expect(callout?.textContent, fields.code!).toContain(cause);
    expect(callout?.textContent, fields.code!).not.toContain(fields.code!);
    cleanup();
  }
});

it("tentativas em falha e em andamento aparecem traduzidas", () => {
  server.attempts = [
    {
      number: 1,
      startedAt: 0,
      finishedAt: 1,
      code: "NETWORK_ERROR",
      httpStatus: null,
      durationMs: 9,
    },
    { number: 2, startedAt: 2, finishedAt: 3, code: "HTTP_500", httpStatus: 500, durationMs: 9 },
    { number: 3, startedAt: 4, finishedAt: null, code: null, httpStatus: null, durationMs: null },
  ];
  delivery({ state: "running" });
  fireEvent.click(screen.getByRole("button", { name: /^Ver tentativas de .+, evento evt_/ }));
  const list = screen.getByRole("list", { name: "Tentativas" }).textContent;
  expect(list).toContain("Sem resposta do destino");
  expect(list).toContain("Falhou (HTTP 500)");
  expect(list).toContain("Em andamento");
  expect(list).not.toContain("NETWORK_ERROR");
});
