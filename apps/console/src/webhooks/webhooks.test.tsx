// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { EndpointDetail, EndpointForm, Rotation, urlRefused, webhookError } from "./webhooks";

const server = vi.hoisted(() => ({
  refusal: {} as Record<string, string>,
  calls: [] as unknown[],
}));
vi.mock("convex/react", () => ({
  useMutation: () => (args: unknown) => {
    server.calls.push(args);
    return server.refusal.code
      ? Promise.reject(new ConvexError(server.refusal))
      : Promise.resolve(null);
  },
}));
vi.mock("../lib/convex-query", () => ({
  useQuery: () => undefined,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => {} }),
}));
afterEach(cleanup);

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
  version: 1,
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

for (const [label, existing, id] of [
  ["cadastro", undefined, "webhook-create-url"],
  ["edição", endpoint, "webhook-edit-url"],
] as const)
  it(`mostra a recusa da URL no próprio campo e leva o foco a ele, no ${label} (#314)`, async () => {
    server.refusal = { code: "INVALID_REQUEST", field: "url" };
    const field = await submit("https://203.0.113.10/webhook", existing);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(`${id}-error`)!.textContent).toBe(urlRefused);
    expect(field.getAttribute("aria-describedby")).toContain(`${id}-error`);
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("alert")).toBeNull();
  });

for (const refusal of [
  { code: "INVALID_REQUEST" },
  { code: "INVALID_REQUEST", field: "name" },
] as Record<string, string>[])
  it(`recusa sem o campo url (${JSON.stringify(refusal)}) continua no aviso geral`, async () => {
    server.refusal = refusal;
    const field = await submit("https://receiver.example.com/webhook");
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(document.getElementById("webhook-create-url-error")).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/Confira o nome/);
    expect(document.activeElement).not.toBe(field);
  });

it.each([
  ["INVALID_REQUEST", "Escolha uma das janelas de coexistência da lista, de zero a 24 horas."],
  ["ROTATION_IN_PROGRESS", "Aguarde o fim da coexistência antes de uma nova rotação."],
  ["UNAUTHENTICATED", "Sua sessão terminou. Entre novamente para continuar."],
  ["EMAIL_UNVERIFIED", "Verifique seu e-mail antes de continuar."],
])(
  "a troca de segredo recusada com %s diz a causa da troca, não a do cadastro",
  async (code, text) => {
    server.refusal = { code };
    render(<Rotation endpoint={endpoint!} close={() => {}} />);
    await act(async () => {
      fireEvent.submit(screen.getByRole("button", { name: "Confirmar rotação" }).closest("form")!);
    });
    const alert = screen.getByRole("alert").textContent;
    expect(alert).toContain(text);
    expect(alert).not.toContain("Confira o nome");
  },
);

it("no cadastro, a sessão vencida pede para entrar de novo", async () => {
  server.refusal = { code: "UNAUTHENTICATED" };
  await submit("https://receiver.example.com/webhook");
  expect(screen.getByRole("alert").textContent).toContain("Sua sessão terminou.");
});

it("INVALID_REQUEST diz o que cada ação recusou", () => {
  const invalid = new ConvexError({ code: "INVALID_REQUEST" });
  expect(webhookError(invalid, "test")).toBe("Ative o destino antes de enviar um teste.");
  expect(webhookError(invalid, "retry")).toBe(
    "Este reenvio não foi aceito. Recarregue a página e tente novamente.",
  );
  expect(webhookError(new Error("rede"), "retry")).toContain("Confira sua conexão");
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

it("o limite de destinos diz quantos cabem e o que fazer", () => {
  expect(webhookError(new ConvexError({ code: "ENDPOINT_LIMIT" }), "save")).toBe(
    "Esta empresa atingiu o limite de destinos neste ambiente: 20 ativos e 50 cadastrados. Desative ou exclua um destino que não usa mais.",
  );
});
