import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import {
  RouterProvider,
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  type AnyRouter,
} from "@tanstack/react-router";
import { getFunctionName, type FunctionReference } from "convex/server";
import { utils, type LocatorSelectors } from "vite-plus/test/browser";
import { OrganizationQueryCache } from "../src/lib/convex-query";
// Os estilos do console na ordem de src/main.tsx: o teste vê o layout, a visibilidade e o foco
// que a pessoa vê. As fontes apontam para /fonts/, que esta suíte não serve: o navegador
// desenha com a fonte de reserva.
import "../src/ui/fonts.css";
import "../src/ui/tokens.css";
import "../src/ui/ui.css";
import "../src/organizations/app-shell.css";
import "../src/organizations/organization-home.css";
import "../src/session/auth-layout.css";
import "../src/ui/patterns.css";
import "../src/gestao.css";
import "../src/fiscal.css";
import "../src/companies/companies.css";

/**
 * Testes de componente do console no navegador (`*.browser.test.tsx`, projeto `console-browser`):
 * `render` monta a tela sob o router de verdade, numa história em memória, e sob o provider do
 * Convex com um cliente simulado (`FakeConvex`), com o cache de consultas real por cima. Devolve
 * um `AsyncDisposable`: com `await using`, a tela desmonta ao fim do bloco mesmo quando o teste
 * falha, e nada fica na página do teste seguinte (lint `freecorps/require-disposable-render`).
 *
 * ```tsx
 * await using screen = await render(<Captures org={org} companyId={id} />);
 * await screen.getByRole("button", { name: "Iniciar captura de NF-e" }).click();
 * ```
 */

type Args = Record<string, unknown>;
type Answer = { name: string; match: Args | undefined; value: unknown };
type Call = { kind: "query" | "mutation" | "action"; name: string; args: Args };
type Handler = (args: Args) => unknown;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** O cliente Convex distingue assinaturas pelo nome e pelos argumentos serializados, em ordem. */
const subscriptionKey = (name: string, args: Args) => `${name}:${JSON.stringify(args)}`;

/**
 * O servidor Convex do teste. Uma consulta sem resposta fica carregando (`undefined`), como na
 * primeira assinatura. `answer` responde, e a tela recebe a resposta pela assinatura, como receberia
 * do servidor; uma resposta `Error` vira o erro da consulta. Mutations e actions ficam em `calls`
 * e respondem pelo `handle` da função, ou com `null`.
 *
 * Com `roundTrips`, a resposta só chega na ida e volta seguinte ao pedido (assinatura ou
 * `prewarmQuery`): `screen.roundTrip()` entrega juntas as consultas pedidas desde a anterior, como
 * o servidor responde a um lote do WebSocket. Contar as idas até a tela preencher mede uma
 * cascata de consultas sem relógio (docs/desenvolvimento/frontend.md, "Consultas antecipadas").
 */
export class FakeConvex {
  readonly #roundTrips: boolean;
  #asked = new Set<string>();
  #arrived = new Set<string>();
  #ready = new Set<string>();
  constructor({ roundTrips = false }: { roundTrips?: boolean } = {}) {
    this.#roundTrips = roundTrips;
  }
  /** Com `roundTrips`: `query` já chegou antes da tela (o deployment, a sessão) e responde na hora. */
  ready(query: FunctionReference<"query">) {
    this.#ready.add(getFunctionName(query));
  }
  /** Uma ida e volta ao servidor: chegam as consultas pedidas e ainda sem resposta. Devolve quantas. */
  deliver() {
    let delivered = 0;
    for (const key of this.#asked)
      if (!this.#arrived.has(key)) {
        this.#arrived.add(key);
        delivered += 1;
      }
    for (const listener of this.#listeners) listener();
    return delivered;
  }
  #ask(name: string, args: Args) {
    if (this.#roundTrips) this.#asked.add(subscriptionKey(name, args));
  }
  /**
   * Cada `watchQuery` do cliente, na ordem: nome da função e argumentos. O `convex/react` pede de
   * novo a cada desenho e o cache pede mais uma vez, então a mesma assinatura se repete; afirme
   * com `some`, não pela lista inteira.
   */
  readonly subscriptions: Array<{ name: string; args: Args }> = [];
  /** Cada `prewarmQuery` (pedido antecipado, sem assinatura), na ordem. */
  readonly prewarms: Array<{ name: string; args: Args }> = [];
  /** Cada chamada avulsa (`convex.query`), mutation e action, na ordem. */
  readonly calls: Call[] = [];
  #answers: Answer[] = [];
  #handlers = new Map<string, Handler>();
  #listeners = new Set<() => void>();

  /**
   * Responde `query` com `value`. Com `match`, só às assinaturas cujos argumentos têm esses
   * valores (o ambiente, por exemplo); a resposta mais recente que serve vence.
   */
  answer(query: FunctionReference<"query">, value: unknown, match?: Args) {
    const name = getFunctionName(query);
    this.#answers = [
      ...this.#answers.filter((answer) => answer.name !== name || !same(answer.match, match)),
      { name, match, value },
    ];
    for (const listener of this.#listeners) listener();
  }

  /** Responde a mutation ou action `fn` com o que `handler` devolve (ou rejeita). */
  handle(fn: FunctionReference<"mutation" | "action">, handler: Handler) {
    this.#handlers.set(getFunctionName(fn), handler);
  }

  #result(name: string, args: Args) {
    if (
      this.#roundTrips &&
      !this.#ready.has(name) &&
      !this.#arrived.has(subscriptionKey(name, args))
    )
      return undefined;
    const answer = this.#answers.findLast(
      (candidate) =>
        candidate.name === name &&
        Object.entries(candidate.match ?? {}).every(([key, value]) => same(args[key], value)),
    );
    return answer?.value;
  }

  async #call(kind: Call["kind"], fn: FunctionReference<"mutation" | "action">, args: Args = {}) {
    const name = getFunctionName(fn);
    this.calls.push({ kind, name, args });
    const handler = this.#handlers.get(name);
    return handler ? await handler(args) : null;
  }

  // O que `convex/react` e o cache de `convex-helpers` usam do `ConvexReactClient`.
  watchQuery(query: FunctionReference<"query">, args: Args = {}) {
    const name = getFunctionName(query);
    this.subscriptions.push({ name, args });
    this.#ask(name, args);
    return {
      onUpdate: (callback: () => void) => {
        const listener = () => callback();
        this.#listeners.add(listener);
        return () => void this.#listeners.delete(listener);
      },
      localQueryResult: () => {
        const value = this.#result(name, args);
        if (value instanceof Error) throw value;
        return value;
      },
      journal: () => undefined,
    };
  }
  /**
   * Os `usePaginatedQuery` do console (`convex/react` e o cache) chegam a `watchQuery` com
   * `paginationOpts`, e `answer` dá a mesma página a todo cursor: responda uma página só, com
   * `isDone: true`. Só o caminho `useQueries` com `paginationOptions` chega aqui.
   */
  watchPaginatedQuery(query: FunctionReference<"query">): never {
    throw new Error(`FakeConvex não responde watchPaginatedQuery (${getFunctionName(query)})`);
  }
  async query(query: FunctionReference<"query">, args: Args = {}) {
    const name = getFunctionName(query);
    this.calls.push({ kind: "query", name, args });
    const value = this.#result(name, args);
    if (value instanceof Error) throw value;
    return value;
  }
  mutation(fn: FunctionReference<"mutation">, args?: Args) {
    return this.#call("mutation", fn, args);
  }
  action(fn: FunctionReference<"action">, args?: Args) {
    return this.#call("action", fn, args);
  }
  /** O `prewarmQuery` do cliente: pede a consulta sem assinar, na mesma ida das assinaturas. */
  prewarmQuery({ query, args = {} }: { query: FunctionReference<"query">; args?: Args }) {
    this.prewarms.push({ name: getFunctionName(query), args });
    this.#ask(getFunctionName(query), args);
  }
  #connection = { isWebSocketConnected: true, hasInflightRequests: false, connectionCount: 1 };
  #connectionListeners = new Set<() => void>();
  /** Derruba ou refaz o WebSocket: cada reconexão tem um `connectionCount` maior. */
  connection(state: { isWebSocketConnected: boolean; connectionCount: number }) {
    this.#connection = { ...this.#connection, ...state };
    for (const listener of this.#connectionListeners) listener();
  }
  connectionState() {
    return this.#connection;
  }
  subscribeToConnectionState(listener: () => void) {
    this.#connectionListeners.add(listener);
    return () => void this.#connectionListeners.delete(listener);
  }
}

export interface Rendered extends LocatorSelectors, AsyncDisposable {
  /** O elemento em que a tela foi montada; os seletores procuram só dentro dele. */
  readonly container: HTMLElement;
  readonly convex: FakeConvex;
  /** O router da tela: `router.state.location` diz para onde ela navegou. */
  readonly router: AnyRouter;
  /**
   * Com `FakeConvex({ roundTrips: true })`: uma ida e volta ao servidor, com o desenho e os efeitos
   * que as respostas disparam. Devolve quantas consultas chegaram.
   */
  roundTrip(): Promise<number>;
}

/**
 * A montagem e a desmontagem passam por `act`, que entrega o primeiro desenho e os efeitos antes
 * de devolver. Fora delas, o teste espera o que a tela mostra (`expect.element`, `expect.poll`):
 * no navegador, cliques e respostas do servidor chegam como chegariam à pessoa.
 */
async function acting(work: () => void) {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = scope.IS_REACT_ACT_ENVIRONMENT;
  scope.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => work());
  } finally {
    scope.IS_REACT_ACT_ENVIRONMENT = previous;
  }
}

export async function render(
  ui: ReactNode,
  {
    convex = new FakeConvex(),
    path = "/",
    browserHistory = false,
  }: {
    /** O servidor simulado; crie antes para responder já no primeiro desenho. */
    convex?: FakeConvex;
    /** O endereço inicial, com a consulta (`/app/equipe?tarefa=importar`). */
    path?: string;
    /**
     * A história do navegador no lugar da em memória, para o que só ela faz: o Voltar passar pelo
     * bloqueio do router e o aviso ao fechar a aba. O endereço da página volta ao desmontar.
     */
    browserHistory?: boolean;
  } = {},
): Promise<Rendered> {
  const address = window.location.href;
  if (browserHistory) window.history.replaceState(null, "", path);
  const history = browserHistory
    ? createBrowserHistory()
    : createMemoryHistory({ initialEntries: [path] });
  // Toda rota cai na raiz, que desenha a tela; nenhuma página de "não encontrado".
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui, notFoundComponent: () => null }),
    history,
  });
  await router.load();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await acting(() =>
    root.render(
      <ConvexProvider client={convex as unknown as ConvexReactClient}>
        <OrganizationQueryCache>
          <RouterProvider router={router as never} />
        </OrganizationQueryCache>
      </ConvexProvider>,
    ),
  );
  return {
    ...utils.getElementLocatorSelectors(container),
    container,
    convex,
    router,
    async roundTrip() {
      let delivered = 0;
      await acting(() => {
        delivered = convex.deliver();
      });
      return delivered;
    },
    async [Symbol.asyncDispose]() {
      await acting(() => root.unmount());
      container.remove();
      if (!browserHistory) return;
      history.destroy();
      window.history.replaceState(null, "", address);
    },
  };
}
