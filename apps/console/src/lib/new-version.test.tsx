// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CHECK_EVERY_MS, MIN_GAP_MS, watchPublishedVersion } from "./new-version";

const running = "a".repeat(40);
const published = "b".repeat(40);

/** The bundle this tab runs is `running` (`VITE_APP_SHA`). */
vi.mock("./environment", async (original) => ({
  ...(await original<typeof import("./environment")>()),
  version: "a".repeat(40),
}));
const connection = vi.hoisted(() => ({ isWebSocketConnected: true }));
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  useConvexConnectionState: () => ({
    ...connection,
    connectionCount: 1,
    inflightMutations: 0,
    inflightActions: 0,
  }),
}));

let visibility: DocumentVisibilityState = "visible";
/** The site: each read of `/build.json` answers the next body, or fails without one. */
function fakeSite(...answers: unknown[]) {
  const asked: string[] = [];
  const request = vi.fn(async (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : input.toString());
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return Response.json(next);
  }) as unknown as typeof fetch;
  return { request, asked };
}
function show(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}
/** Lets the read and its JSON settle. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("aviso de versão nova", () => {
  it("não lê ao carregar nem antes do intervalo mínimo; ao voltar à aba, lê e avisa uma vez", async () => {
    const site = fakeSite({ environment: "installation", sha: published });
    const onNewer = vi.fn();
    watchPublishedVersion(running, onNewer, { request: site.request, now: () => Date.now() });
    show("hidden");
    show("visible");
    expect(site.asked).toEqual([]);
    vi.advanceTimersByTime(MIN_GAP_MS);
    show("hidden");
    show("visible");
    await settle();
    expect(site.asked).toEqual(["/build.json"]);
    expect(onNewer).toHaveBeenCalledTimes(1);
    // Depois do aviso, a aba não lê mais.
    vi.advanceTimersByTime(CHECK_EVERY_MS * 2);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(site.asked).toHaveLength(1);
    expect(onNewer).toHaveBeenCalledTimes(1);
  });

  it("aba escondida não lê; visível, lê a cada intervalo até a revisão mudar", async () => {
    const site = fakeSite(
      { sha: running },
      new TypeError("fetch failed"),
      { sha: "não" },
      {
        sha: published,
      },
    );
    const onNewer = vi.fn();
    watchPublishedVersion(running, onNewer, { request: site.request, now: () => Date.now() });
    visibility = "hidden";
    vi.advanceTimersByTime(CHECK_EVERY_MS * 2);
    await settle();
    expect(site.asked).toEqual([]);
    visibility = "visible";
    for (let read = 1; read <= 3; read += 1) {
      vi.advanceTimersByTime(CHECK_EVERY_MS);
      await settle();
      // Mesma revisão, falha de rede e resposta sem SHA não são versão nova.
      expect(site.asked).toHaveLength(read);
      expect(onNewer).not.toHaveBeenCalled();
    }
    vi.advanceTimersByTime(CHECK_EVERY_MS);
    await settle();
    expect(onNewer).toHaveBeenCalledTimes(1);
  });

  it("build sem revisão publicada (local ou com alteração) nunca lê", async () => {
    const site = fakeSite({ sha: published });
    for (const local of ["local", ""]) {
      watchPublishedVersion(local, vi.fn(), { request: site.request });
      vi.advanceTimersByTime(CHECK_EVERY_MS * 2);
      window.dispatchEvent(new Event("focus"));
    }
    await settle();
    expect(site.asked).toEqual([]);
  });

  it("a faixa sugere recarregar, cede à conexão e some ao ser fechada", async () => {
    const site = fakeSite({ sha: published });
    vi.stubGlobal("fetch", site.request);
    const { ConnectionBanner } = await import("./connection-notice");
    const { rerender } = render(<ConnectionBanner />);
    expect(screen.getByRole("status").textContent).toBe("");
    vi.advanceTimersByTime(CHECK_EVERY_MS);
    await settle();
    expect(screen.getByText("Uma versão nova do console foi publicada.")).toBeTruthy();
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    fireEvent.click(screen.getByRole("button", { name: "Recarregar a página" }));
    expect(reload).toHaveBeenCalledTimes(1);

    // Um problema de conexão ocupa o lugar: uma mensagem de cada vez.
    connection.isWebSocketConnected = false;
    rerender(<ConnectionBanner />);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Não conseguimos falar com o servidor.")).toBeTruthy();
    expect(screen.queryByText("Uma versão nova do console foi publicada.")).toBeNull();
    connection.isWebSocketConnected = true;
    rerender(<ConnectionBanner />);
    expect(screen.getByText("Uma versão nova do console foi publicada.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Fechar o aviso de versão nova" }));
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
