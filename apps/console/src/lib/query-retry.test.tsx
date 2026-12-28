// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { makeFunctionReference } from "convex/server";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { OrganizationQueryCache, useQuery } from "./convex-query";
import { ErrorBoundary } from "./route-errors";

/**
 * "Tentar novamente" over the real query cache and the real Convex client, which keeps the last
 * answer of a query until the server confirms that nobody watches it: only the WebSocket is fake.
 */
vi.unmock("./convex-query");

type Modification = { type: "Add" | "Remove"; queryId: number };
/** The server's end of the WebSocket. It runs a query when it is asked, as `failing` says then. */
class Server {
  static last: Server;
  static failing = true;
  /** Every query the client asked to run. */
  static asked = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  readyState = 1;
  #version = { querySet: 0, identity: 0, ts: "AAAAAAAAAAA=" };
  #inbox: Array<{ newVersion: number; modifications: Modification[] }> = [];
  #open = new Set<number>();
  constructor() {
    Server.last = this;
  }
  send(data: string) {
    const message = JSON.parse(data) as {
      type: string;
      newVersion: number;
      modifications: Modification[];
    };
    if (message.type !== "ModifyQuerySet") return;
    this.#inbox.push(message);
    Server.asked += message.modifications.filter(({ type }) => type === "Add").length;
  }
  close() {
    this.onclose?.();
  }
  #transition(querySet: number, modifications: unknown[]) {
    const endVersion = { ...this.#version, querySet };
    const data = { type: "Transition", startVersion: this.#version, endVersion, modifications };
    this.#version = endVersion;
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  #run(queryId: number) {
    return Server.failing
      ? { type: "QueryFailed", queryId, errorMessage: "falhou", logLines: [], journal: null }
      : { type: "QueryUpdated", queryId, value: "conteúdo", logLines: [], journal: null };
  }
  /** Answers what was asked so far. */
  respond() {
    for (const { newVersion, modifications } of this.#inbox.splice(0))
      this.#transition(
        newVersion,
        modifications.map(({ type, queryId }) => {
          if (type === "Add") this.#open.add(queryId);
          else this.#open.delete(queryId);
          return type === "Add" ? this.#run(queryId) : { type: "QueryRemoved", queryId };
        }),
      );
  }
  /** The data changed: every open query runs again. */
  rerun() {
    this.#transition(
      this.#version.querySet,
      [...this.#open].map((queryId) => this.#run(queryId)),
    );
  }
}
const respond = () => act(async () => Server.last.respond());

const read = makeFunctionReference<"query", { id: string }, string>("test:read");
function Content() {
  return <p>{useQuery(read, { id: "a" }) ?? "carregando"}</p>;
}
let setOpen: (open: boolean) => void;
function Screen() {
  const [open, show] = useState(true);
  setOpen = show;
  return (
    <main id="main">
      <h1>Página</h1>
      <h2>Parte</h2>
      {open ? (
        <ErrorBoundary>
          <Content />
        </ErrorBoundary>
      ) : null}
    </main>
  );
}
async function open() {
  const client = new ConvexReactClient("https://exemplo.invalid", {
    webSocketConstructor: Server as unknown as typeof WebSocket,
    logger: false,
  });
  render(
    <ConvexProvider client={client}>
      <OrganizationQueryCache>
        <Screen />
      </OrganizationQueryCache>
    </ConvexProvider>,
  );
  await act(async () => Server.last.onopen?.());
  await respond();
}
const retry = () => screen.getByRole("button", { name: "Tentar novamente" });
async function press() {
  await act(async () => {
    retry().focus();
    fireEvent.click(retry());
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  Server.failing = true;
  Server.asked = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("tentar novamente pergunta de novo ao servidor, uma vez por clique", async () => {
  await open();
  expect(Server.asked).toBe(1);
  await respond();

  // Still failing: one question, and the same notice again.
  await press();
  expect(screen.getByText("carregando")).toBeTruthy();
  await respond();
  expect(Server.asked).toBe(2);
  await respond();

  // The cause is gone.
  Server.failing = false;
  await press();
  await respond();
  expect(screen.getByText("conteúdo")).toBeTruthy();
  expect(Server.asked).toBe(3);
});

it("cliques seguidos, antes de o servidor confirmar, não somam perguntas", async () => {
  await open();
  for (let click = 0; click < 5; click++) await press();
  expect(Server.asked).toBe(1);
  await respond();
  Server.failing = false;
  await press();
  await respond();
  expect(screen.getByText("conteúdo")).toBeTruthy();
  expect(Server.asked).toBe(2);
});

it("a consulta que falha guardada, fora da tela, também não volta com a falha", async () => {
  Server.failing = false;
  await open();
  expect(screen.getByText("conteúdo")).toBeTruthy();
  act(() => setOpen(false));
  // The cache keeps it live, its only timer the expiration of the idle entry.
  Server.failing = true;
  await act(async () => Server.last.rerun());
  await respond();
  Server.failing = false;
  act(() => setOpen(true));
  expect(screen.getByText("carregando")).toBeTruthy();
  await respond();
  expect(screen.getByText("conteúdo")).toBeTruthy();
  expect(Server.asked).toBe(2);
});

it("o foco do botão que some fica no título da parte, e não na página", async () => {
  await open();
  await respond();
  await press();
  const heading = screen.getByRole("heading", { name: "Parte" });
  expect(document.activeElement).toBe(heading);
  await respond();
  expect(retry()).toBeTruthy();
  expect(document.activeElement).toBe(heading);
});

it("quando a página inteira sai com o botão, o foco espera o título dela", async () => {
  let failing = true;
  let setReady: (ready: boolean) => void = () => {};
  function Page() {
    const [ready, show] = useState(false);
    setReady = show;
    if (failing) throw new Error("falhou");
    return ready ? <h1>Documentos</h1> : <p>carregando</p>;
  }
  render(
    <main id="main">
      <ErrorBoundary>
        <Page />
      </ErrorBoundary>
    </main>,
  );
  failing = false;
  await press();
  expect(document.activeElement).toBe(document.body);
  await act(async () => setReady(true));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Documentos" }));
});
