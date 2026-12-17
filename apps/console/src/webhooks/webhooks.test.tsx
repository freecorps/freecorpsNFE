// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { EndpointDetail, EndpointForm, Rotation, urlRefused } from "./webhooks";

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

it("mostra a recusa da URL no próprio campo e leva o foco a ele, no cadastro (#314)", async () => {
  server.refusal = { code: "INVALID_REQUEST", field: "url" };
  const field = await submit("https://203.0.113.10/webhook");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById("webhook-create-url-error")!.textContent).toBe(urlRefused);
  expect(field.getAttribute("aria-describedby")).toContain("webhook-create-url-error");
  expect(document.activeElement).toBe(field);
  expect(screen.queryByRole("alert")).toBeNull();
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
