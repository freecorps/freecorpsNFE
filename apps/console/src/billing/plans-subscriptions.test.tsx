// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import type { Organization } from "../organizations/organizations";

/**
 * Uso e plano com o cache de consultas real (`convex-query.tsx`) e um cliente Convex que conta as
 * assinaturas que o servidor recebe (#567). Cada assinatura nova é uma execução da consulta no
 * servidor; com os dados parados, é a única. Enquanto o cache guarda a anterior por um minuto,
 * as duas ficam abertas ao mesmo tempo.
 */
vi.unmock("../lib/convex-query");

const HOUR = 3_600_000;
const owner = {
  id: "org-one",
  slug: "equipe",
  name: "Equipe",
  role: "owner",
} as Organization;

/** Um cliente que só responde e conta: assinaturas abertas agora, abertas no total, e o pico. */
class CountingClient {
  watchers = new Map<string, Set<() => void>>();
  opened: string[] = [];
  peak = new Map<string, number>();
  answer: (name: string, args: Record<string, unknown>) => unknown;
  constructor(answer: (name: string, args: Record<string, unknown>) => unknown) {
    this.answer = answer;
  }
  #live(name: string) {
    return [...this.watchers.keys()].filter((key) => key.startsWith(`${name}|`)).length;
  }
  watchQuery(query: FunctionReference<"query">, args: Record<string, unknown> = {}) {
    const name = getFunctionName(query);
    const key = `${name}|${JSON.stringify(args)}`;
    return {
      onUpdate: (callback: () => void) => {
        let set = this.watchers.get(key);
        if (!set) {
          set = new Set();
          this.watchers.set(key, set);
          this.opened.push(key);
          this.peak.set(name, Math.max(this.peak.get(name) ?? 0, this.#live(name)));
        }
        set.add(callback);
        return () => {
          set.delete(callback);
          if (set.size === 0) this.watchers.delete(key);
        };
      },
      localQueryResult: () => this.answer(name, args),
      journal: () => undefined,
    };
  }
  prewarmQuery() {}
  connectionState() {
    return { isWebSocketConnected: true, hasInflightRequests: false, connectionCount: 1 };
  }
  subscribeToConnectionState() {
    return () => undefined;
  }
  /** Execuções no servidor de `name`: uma por assinatura aberta, com os dados parados. */
  runs(name: string) {
    return this.opened.filter((key) => key.startsWith(`${name}|`)).length;
  }
}

const plans = { enabled: false, changesAt: null };
const billing = {
  card: true,
  account: null,
  checkout: null,
  reviews: [],
  paymentHeld: false,
  plan: null,
  planStartsAt: null,
  catalog: false,
  annualEnabled: false,
  subscriptionTerm: false,
  annualBlocked: false,
  changesAt: null,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open(client: CountingClient) {
  const { OrganizationQueryCache } = await import("../lib/convex-query");
  const { Plans } = await import("./plans");
  const { PlanBilling } = await import("./plans-billing");
  await act(async () => {
    render(
      <ConvexProvider client={client as unknown as ConvexReactClient}>
        <OrganizationQueryCache>
          <Plans org={owner} contextKey="entrada" />
          <PlanBilling org={owner} contextKey="entrada" />
        </OrganizationQueryCache>
      </ConvexProvider>,
    );
  });
}
async function wait(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

it("cinco minutos em Uso e plano mantêm uma assinatura de cada, executada uma vez", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 10, 10, 0, 30));
  const client = new CountingClient((name) =>
    name === "plans:overview" ? plans : name === "billing:overview" ? billing : undefined,
  );
  await open(client);
  // Minute by minute, so each render arms its next timer, as the browser would.
  await wait(60_000);
  await wait(60_000);
  await wait(60_000);
  await wait(60_000);
  await wait(60_000);
  const report = ["plans:overview", "billing:overview"].map((name) => ({
    name,
    runs: client.runs(name),
    peak: client.peak.get(name),
  }));
  expect(report).toEqual([
    { name: "plans:overview", runs: 1, peak: 1 },
    { name: "billing:overview", runs: 1, peak: 1 },
  ]);
  // Both ask at the hour, as the route's loader does, so the prewarmed answer is the one shown.
  for (const key of client.opened)
    expect(JSON.parse(key.split("|")[1]!).asOf).toBe(Date.UTC(2026, 11, 10, 10));
});

it("um instante já passado na hora cheia é pedido de uma vez, sem esperar", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 10, 10, 30));
  const hour = Date.UTC(2026, 11, 10, 10);
  // A Checkout that expired at 10:10, between the hour the page asks and now.
  const expired = hour + 10 * 60_000;
  const client = new CountingClient((name, args) => {
    const changesAt = (args.asOf as number) < expired ? expired : null;
    if (name === "plans:overview") return { ...plans, changesAt };
    if (name === "billing:overview") return { ...billing, changesAt };
    return undefined;
  });
  await open(client);
  await wait(0);
  expect(client.opened.filter((key) => key.includes(`"asOf":${expired}`))).toHaveLength(2);
  await wait(HOUR);
  expect(client.runs("plans:overview")).toBe(2);
  expect(client.runs("billing:overview")).toBe(2);
});

it("segue o instante que o servidor devolve, e só ele", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 10, 10, 20));
  const hour = Date.UTC(2026, 11, 10, 10);
  // A Checkout that expires at 10:45, while the page is open.
  const expires = hour + 45 * 60_000;
  const client = new CountingClient((name, args) => {
    const asOf = args.asOf as number;
    const open = asOf < expires;
    if (name === "plans:overview")
      return { ...plans, changesAt: open ? expires : null, checkout: open };
    if (name === "billing:overview") return { ...billing, changesAt: open ? expires : null };
    return undefined;
  });
  await open(client);
  await wait(24 * 60_000);
  expect(client.runs("plans:overview")).toBe(1);
  await wait(60_000 + 1);
  // At the expiry, one new subscription each, at that instant; then nothing until the next one.
  expect(client.opened.filter((key) => key.includes(`"asOf":${expires}`))).toHaveLength(2);
  await wait(2 * HOUR);
  expect(client.runs("plans:overview")).toBe(2);
  expect(client.runs("billing:overview")).toBe(2);
});
