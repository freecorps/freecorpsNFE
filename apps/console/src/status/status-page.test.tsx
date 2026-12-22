// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { MIN_RETRY_MS, StatusPage } from "./status-page";

const NOW = Date.UTC(2026, 11, 22, 15);
const request = vi.fn<() => Promise<Response>>();
const unavailable = () => Response.json({ code: "STATUS_UNAVAILABLE" }, { status: 503 });
const healthy = () =>
  Response.json({ checkedAt: new Date(NOW).toISOString(), incidents: [], authorities: null });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  request.mockReset();
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Delivers the answers already on their way, and `ms` of the clock. */
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const button = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Tentar novamente" });
const waiting = () => screen.getByRole<HTMLButtonElement>("button", { name: "Lendo o status…" });

it("status indisponível: o botão lê de novo, mostra o andamento e anuncia o resultado (#1029)", async () => {
  request.mockResolvedValueOnce(unavailable());
  render(<StatusPage />);
  await settle();
  expect(screen.getByText("Não conseguimos ler o status agora")).toBeTruthy();

  let answer!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  fireEvent.click(button()!);
  expect(waiting().disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toBe("Lendo o status…");
  await act(async () => answer(healthy()));
  await settle();
  expect(screen.getByRole("heading", { name: "Todos os sistemas operando" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe(
    "Status atualizado: Todos os sistemas operando.",
  );
  expect(button()).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it("uma falha imediata segura o botão por um instante, e cliques seguidos viram um pedido só", async () => {
  request.mockImplementation(async () => unavailable());
  render(<StatusPage />);
  await settle();
  fireEvent.click(button()!);
  fireEvent.click(waiting());
  await settle(MIN_RETRY_MS - 1);
  fireEvent.click(waiting());
  // Back to the tab meanwhile does not ask in parallel either.
  fireEvent(document, new Event("visibilitychange"));
  expect(request).toHaveBeenCalledTimes(2);

  await settle(1);
  expect(button()!.disabled).toBe(false);
  expect(screen.getByRole("status").textContent).toBe("Não conseguimos ler o status.");
  // Nothing asks again by itself.
  await settle(600_000);
  expect(request).toHaveBeenCalledTimes(2);
});

/** The page on "unavailable", back to the tab after a minute, with that reading still pending. */
async function rereading() {
  request.mockResolvedValueOnce(unavailable());
  render(<StatusPage />);
  await settle();
  await settle(60_000);
  let answer!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  fireEvent(document, new Event("visibilitychange"));
  expect(request).toHaveBeenCalledTimes(2);
  return async (response: Response) => {
    await act(async () => answer(response));
    await settle();
  };
}

it("um clique durante a releitura automática a acompanha, sem abrir outro pedido", async () => {
  const answer = await rereading();
  fireEvent.click(button()!);
  expect(waiting().disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toBe("Lendo o status…");
  await answer(healthy());
  expect(screen.getByRole("status").textContent).toBe(
    "Status atualizado: Todos os sistemas operando.",
  );
  expect(request).toHaveBeenCalledTimes(2);
});

it("a releitura automática que não muda nada não anuncia nada nem mexe no botão", async () => {
  const answer = await rereading();
  button()!.focus();
  await answer(unavailable());
  expect(screen.getByRole("status").textContent).toBe("");
  expect(document.activeElement).toBe(button());
});

it("a releitura automática que traz o status troca o anúncio da falha e leva o foco do botão ao título", async () => {
  request.mockImplementation(async () => unavailable());
  render(<StatusPage />);
  await settle();
  fireEvent.click(button()!);
  await settle(MIN_RETRY_MS);
  expect(screen.getByRole("status").textContent).toBe("Não conseguimos ler o status.");
  button()!.focus();
  await settle(60_000);
  request.mockImplementation(async () => healthy());
  fireEvent(document, new Event("visibilitychange"));
  await settle();
  expect(screen.getByRole("status").textContent).toBe(
    "Status atualizado: Todos os sistemas operando.",
  );
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Status do serviço" }),
  );
});

it("a releitura automática não tira o foco de onde ele não estava no botão", async () => {
  const answer = await rereading();
  await answer(healthy());
  expect(button()).toBeNull();
  expect(document.activeElement).toBe(document.body);
});
