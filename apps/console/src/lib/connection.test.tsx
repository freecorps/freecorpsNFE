// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { Pending, RouteError } from "../session/session-layout";
import { ConnectionBanner } from "./connection-notice";
import { offlineAware, PageOfflineError, RECONNECT_GRACE_MS, UNREACHABLE_MS } from "./connection";

/**
 * Network and server problems on screen (#664): the browser's `online`/`offline` and the Convex
 * WebSocket, both as events. The test drives them as the browser and the client would.
 */
const connection = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let value = {
    isWebSocketConnected: true,
    connectionCount: 1,
    inflightMutations: 0,
    inflightActions: 0,
  };
  return {
    get: () => value,
    set: (next: Partial<typeof value>) => {
      value = { ...value, ...next };
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
});
const router = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()) }));
vi.mock("convex/react", async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original<typeof import("convex/react")>()),
    useConvexAuth: () => ({ isAuthenticated: false, isLoading: true }),
    useConvexConnectionState: () => useSyncExternalStore(connection.subscribe, connection.get),
  };
});
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => router,
}));

let online = true;
function setOnline(next: boolean) {
  online = next;
  act(() => void window.dispatchEvent(new Event(next ? "online" : "offline")));
}

beforeEach(() => {
  vi.useFakeTimers();
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  connection.set({
    isWebSocketConnected: true,
    connectionCount: 1,
    inflightMutations: 0,
    inflightActions: 0,
  });
  router.invalidate.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("carga inicial sem conexão (#664)", () => {
  it("troca a verificação da sessão pelo aviso de rede e volta sozinha quando ela retorna", () => {
    render(
      <>
        <Pending />
        <ConnectionBanner />
      </>,
    );
    expect(screen.getByText("Verificando sua sessão…")).toBeTruthy();

    setOnline(false);
    expect(screen.getByRole("heading", { name: "Sem conexão com a internet." })).toBeTruthy();
    // Reloading offline ends on the browser's error page: no such button.
    expect(screen.queryByRole("button", { name: "Recarregar a página" })).toBeNull();
    // One message at a time: the banner stays away while the page tells it.
    expect(screen.getAllByText(/Sem conexão com a internet/)).toHaveLength(1);

    setOnline(true);
    expect(screen.queryByText("Sem conexão com a internet.")).toBeNull();
    expect(screen.getByText("Verificando sua sessão…")).toBeTruthy();
  });

  it("diz que o servidor não responde só depois de o WebSocket ficar fechado, com a recarga", () => {
    render(<Pending />);
    act(() => connection.set({ isWebSocketConnected: false, connectionCount: 0 }));
    act(() => void vi.advanceTimersByTime(UNREACHABLE_MS - 1));
    expect(screen.getByText("Verificando sua sessão…")).toBeTruthy();

    act(() => void vi.advanceTimersByTime(1));
    expect(
      screen.getByRole("heading", { name: "Não conseguimos falar com o servidor." }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recarregar a página" })).toBeTruthy();

    act(() => connection.set({ isWebSocketConnected: true, connectionCount: 1 }));
    expect(screen.getByText("Verificando sua sessão…")).toBeTruthy();
  });

  it("uma reconexão rápida não mostra aviso nenhum", () => {
    render(<ConnectionBanner />);
    act(() => connection.set({ isWebSocketConnected: false }));
    act(() => void vi.advanceTimersByTime(UNREACHABLE_MS - 1));
    act(() => connection.set({ isWebSocketConnected: true }));
    act(() => void vi.advanceTimersByTime(UNREACHABLE_MS));
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("perda de conexão no meio do uso (#664)", () => {
  it("avisa na hora em que o navegador perde a rede e conta as escritas ainda não confirmadas", () => {
    render(<ConnectionBanner />);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");

    act(() => connection.set({ inflightMutations: 1 }));
    setOnline(false);
    expect(region.textContent).toContain("Sem conexão com a internet.");
    expect(region.textContent).toContain(
      "1 alteração aguarda a conexão para ser enviada e ainda não foi confirmada.",
    );

    // An action is not sent again on reconnect: counted apart, with no promise of sending.
    act(() => connection.set({ inflightMutations: 2, inflightActions: 1 }));
    expect(region.textContent).toContain("2 alterações aguardam a conexão");
    expect(region.textContent).toContain(
      "1 pedido ainda não teve resposta do servidor e não foi confirmado.",
    );

    setOnline(true);
    expect(region.textContent).toBe("");
  });

  it("com a rede no ar e o servidor fora, oferece recarregar a página", () => {
    render(<ConnectionBanner />);
    act(() => connection.set({ isWebSocketConnected: false }));
    act(() => void vi.advanceTimersByTime(UNREACHABLE_MS));
    expect(screen.getByRole("status").textContent).toContain(
      "Não conseguimos falar com o servidor.",
    );
    expect(screen.getByRole("button", { name: "Recarregar a página" })).toBeTruthy();
  });
});

describe("navegação sem rede (#664)", () => {
  const missing = () =>
    Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/x.js"));

  it("sem rede, a falha do código da página deixa de pedir a recarga do roteador", async () => {
    online = false;
    const failure = await offlineAware(missing)().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PageOfflineError);
    // The router reloads the document only on these messages (`isModuleNotFoundError`).
    expect((failure as Error).message.startsWith("Failed to fetch dynamically")).toBe(false);
  });

  it("logo depois do evento online, antes de o DNS responder, ainda é a rede", async () => {
    setOnline(false);
    setOnline(true);
    const failure = await offlineAware(missing)().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PageOfflineError);
  });

  it("com rede, a falha segue como veio (um deploy que trocou o chunk ainda recarrega)", async () => {
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);
    const failure = await offlineAware(missing)().catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(PageOfflineError);
  });

  it("uma falha logo depois da volta da rede não tenta de novo sozinha na montagem", () => {
    const reset = vi.fn();
    const props = {
      error: new PageOfflineError(new TypeError("Failed to fetch")),
      reset,
    } as unknown as ErrorComponentProps;
    render(<RouteError {...props} />);
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    expect(router.invalidate).not.toHaveBeenCalled();
    // A new Convex connection is the next proof that the network answers.
    act(() => connection.set({ connectionCount: 2 }));
    expect(router.invalidate).toHaveBeenCalledTimes(1);
  });

  it("mostra a página sem conexão e baixa de novo quando a rede volta", () => {
    online = false;
    const reset = vi.fn();
    const props = {
      error: new PageOfflineError(new TypeError("Failed to fetch")),
      reset,
    } as unknown as ErrorComponentProps;
    render(
      <>
        <RouteError {...props} />
        <ConnectionBanner />
      </>,
    );
    expect(
      screen.getByRole("heading", {
        name: "Esta página não carregou: sem conexão com a internet.",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(router.invalidate).not.toHaveBeenCalled();

    setOnline(true);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(router.invalidate).toHaveBeenCalledTimes(1);

    // A new Convex connection proves the network answers: one more try.
    act(() => connection.set({ connectionCount: 2 }));
    expect(router.invalidate).toHaveBeenCalledTimes(2);
  });
});
