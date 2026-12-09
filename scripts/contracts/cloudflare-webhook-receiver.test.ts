import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { signWebhook, type WebhookEnvelope } from "../../packages/contracts/src/webhooks.ts";
import worker, { createReceiver } from "../../examples/cloudflare-webhook-receiver/worker.mjs";

// The reference receiver of the issuance.* webhooks (#388) runs on D1. These tests run it over
// node:sqlite behind the part of the D1 binding it uses, where `batch` is one transaction as in D1.
const migration = readFileSync(
  "examples/cloudflare-webhook-receiver/migrations/0001_receiver.sql",
  "utf8",
);
const timestamp = 1_800_000_000_000;
const secrets = [{ version: 1, secret: "synthetic-secret-388" }];
type Row = Record<string, unknown>;
// A synthetic issuance in the shape the SDK validates (packages/sdk/index.test.ts).
const issuanceView = {
  id: "issuance-388",
  companyId: "company-388",
  projectId: "project-388",
  environment: "production",
  operationId: "operation-388",
  operationState: "succeeded",
  state: "authorized",
  transport: "simulated",
  target: "sefin-nacional",
  series: "1",
  number: 1,
  dpsId: "DPS355030821122233300018100001000000000000001",
  issueDate: "2026-10-08",
  competence: "2026-10",
  market: "domestic",
  amount: { currency: "BRL", value: "1000.00" },
  serviceBrl: "1000.00",
  exchange: null,
  accessKey: null,
  nfseNumber: null,
  code: null,
  rejections: [],
  artifacts: [],
  cancellation: null,
  version: 2,
  createdAt: 1,
  updatedAt: 1,
};

function d1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const statement = (sql: string, args: unknown[] = []) => ({
    bind: (...values: unknown[]) => statement(sql, values),
    first: async () => (sqlite.prepare(sql).get(...(args as never[])) as Row | undefined) ?? null,
    run: async () => sqlite.prepare(sql).run(...(args as never[])),
    execute: () => sqlite.prepare(sql).run(...(args as never[])),
  });
  return {
    prepare: (sql: string) => statement(sql),
    async batch(statements: ReturnType<typeof statement>[]) {
      sqlite.exec("BEGIN");
      try {
        for (const s of statements) s.execute();
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    rows: (sql: string) => sqlite.prepare(sql).all() as Row[],
  };
}

function event(overrides: Omit<Partial<WebhookEnvelope>, "version"> & { version?: number } = {}) {
  const { version = 2, ...rest } = overrides;
  return {
    eventId: "event-authorized",
    type: "issuance.authorized",
    version: "1",
    occurredAt: timestamp,
    environment: "production",
    companyId: "company-388",
    resource: { type: "issuance", id: "issuance-388", version },
    synthetic: false,
    ...rest,
  } as WebhookEnvelope;
}

async function signed(envelope: WebhookEnvelope, deliveryId = "delivery-1", at = timestamp) {
  const body = new TextEncoder().encode(JSON.stringify(envelope));
  const headers = await signWebhook(
    body,
    {
      "x-fnfe-event-id": envelope.eventId,
      "x-fnfe-delivery-id": deliveryId,
      "x-fnfe-resource-version": String(envelope.resource.version),
      "x-fnfe-webhook-version": "1",
    },
    secrets,
    at,
  );
  return { body, headers };
}

function setup(api: { state: string; version: number } = { state: "authorized", version: 2 }) {
  const db = d1();
  const get = vi.fn(async (id: string, params: { companyId: string }) => ({
    data: { id, companyId: params.companyId, ...api },
  }));
  const receiver = createReceiver({
    db,
    secrets: () => secrets,
    client: { issuances: { get } },
    environment: "production",
    now: () => timestamp,
  });
  const state = () => ({
    events: db.rows(
      "SELECT id,delivery_id,resource_version,secret_version FROM events ORDER BY id",
    ),
    deliveries: db
      .rows("SELECT delivery_id,event_id,code FROM deliveries ORDER BY rowid")
      .map((row) => row.code),
    issuances: db.rows("SELECT id,company_id,state,version,effects FROM issuances ORDER BY id"),
  });
  return { receiver, get, api, state };
}

describe("receptor Cloudflare de referência dos webhooks de emissão", () => {
  it("aplica issuance.authorized lendo a nota pela API e registra evento, entrega e assinatura", async () => {
    const { receiver, get, state } = setup();
    const { body, headers } = await signed(event());
    expect(await receiver.receive(body, headers)).toEqual({ status: 204, code: "APPLIED" });
    expect(get).toHaveBeenCalledExactlyOnceWith("issuance-388", { companyId: "company-388" });
    expect(state()).toEqual({
      events: [
        {
          id: "event-authorized",
          delivery_id: "delivery-1",
          resource_version: 2,
          secret_version: 1,
        },
      ],
      deliveries: ["APPLIED"],
      issuances: [
        {
          id: "issuance-388",
          company_id: "company-388",
          state: "authorized",
          version: 2,
          effects: 1,
        },
      ],
    });
  });

  it("reenvio da mesma entrega responde 2xx sem repetir o efeito nem ler a API de novo", async () => {
    const { receiver, get, state } = setup();
    const first = await signed(event());
    await receiver.receive(first.body, first.headers);
    // The retry carries the same eventId and deliveryId, signed again later.
    const retry = await signed(event(), "delivery-1", timestamp + 60_000);
    expect(await receiver.receive(retry.body, retry.headers)).toEqual({
      status: 204,
      code: "DUPLICATE",
    });
    expect(get).toHaveBeenCalledOnce();
    expect(state().deliveries).toEqual(["APPLIED", "DUPLICATE"]);
    expect(state().issuances[0]).toMatchObject({ effects: 1 });
  });

  it("entregas simultâneas do mesmo evento produzem um único efeito", async () => {
    const { receiver, state } = setup();
    const a = await signed(event(), "delivery-1");
    const b = await signed(event(), "delivery-1");
    const results = await Promise.all([
      receiver.receive(a.body, a.headers),
      receiver.receive(b.body, b.headers),
    ]);
    expect(results.map((r) => r.code).sort()).toEqual(["APPLIED", "DUPLICATE"]);
    expect(state().events).toHaveLength(1);
    expect(state().issuances[0]).toMatchObject({ effects: 1 });
  });

  it("evento mais antigo que chega depois não regride o estado", async () => {
    const { receiver, get, api, state } = setup({ state: "cancelled", version: 3 });
    const cancelled = await signed(
      event({ eventId: "event-cancelled", type: "issuance.cancelled", version: 3 }),
      "delivery-2",
    );
    await receiver.receive(cancelled.body, cancelled.headers);
    api.state = "authorized";
    const late = await signed(event());
    expect(await receiver.receive(late.body, late.headers)).toEqual({
      status: 204,
      code: "STALE_VERSION",
    });
    expect(get).toHaveBeenCalledOnce();
    expect(state().issuances).toEqual([
      expect.objectContaining({ state: "cancelled", version: 3, effects: 1 }),
    ]);
    expect(state().events).toHaveLength(2);
  });

  it("API atrás do evento responde 503 sem gravar, e a retentativa aplica", async () => {
    const { receiver, api, state } = setup({ state: "processing", version: 1 });
    const { body, headers } = await signed(event());
    expect(await receiver.receive(body, headers)).toEqual({
      status: 503,
      code: "ISSUANCE_BEHIND",
    });
    expect(state()).toEqual({ events: [], deliveries: [], issuances: [] });
    Object.assign(api, { state: "authorized", version: 2 });
    expect((await receiver.receive(body, headers)).code).toBe("APPLIED");
  });

  it("assinatura inválida, segredo errado ou ambiente trocado são recusados sem gravar", async () => {
    const { receiver, get, state } = setup();
    const { body, headers } = await signed(event());
    const tampered = new TextEncoder().encode(
      new TextDecoder().decode(body).replace("authorized", "cancelled"),
    );
    expect(await receiver.receive(tampered, headers)).toEqual({
      status: 400,
      code: "SIGNATURE_INVALID",
    });
    const foreign = await signWebhook(
      body,
      { ...headers },
      [{ version: 1, secret: "another-secret" }],
      timestamp,
    );
    expect((await receiver.receive(body, foreign)).code).toBe("SIGNATURE_INVALID");
    const sandbox = await signed(event({ environment: "sandbox" }));
    expect(await receiver.receive(sandbox.body, sandbox.headers)).toEqual({
      status: 400,
      code: "ENVIRONMENT_MISMATCH",
    });
    expect(get).not.toHaveBeenCalled();
    expect(state()).toEqual({ events: [], deliveries: [], issuances: [] });
  });

  it("teste sintético responde 2xx e fica no histórico sem ler a API", async () => {
    const { receiver, get, state } = setup();
    const { body, headers } = await signed(
      event({
        eventId: "event-test",
        type: "webhook.test",
        synthetic: true,
        resource: { type: "endpoint", id: "endpoint-388", version: 1 },
      }),
    );
    expect(await receiver.receive(body, headers)).toEqual({ status: 204, code: "TEST" });
    expect(get).not.toHaveBeenCalled();
    expect(state().deliveries).toEqual(["TEST"]);
    expect(state().issuances).toEqual([]);
  });
});

describe("Worker do receptor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(timestamp);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const env = (db: ReturnType<typeof d1>) => ({
    DB: db,
    FREECORPS_ENVIRONMENT: "production",
    FREECORPS_BASE_URL: "https://api.example.invalid",
    FREECORPS_API_KEY: "synthetic-api-key",
    FREECORPS_WEBHOOK_SECRETS: JSON.stringify(secrets),
  });

  // workerd refuses fetch called with another `this` and any redirect mode but "follow" or
  // "manual"; the worker passes no adapter, so the SDK itself must call fetch as the edge accepts.
  const edgeFetch = (respond: (request: Request) => Response, requests: Request[] = []) =>
    vi.fn(function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      if (init?.redirect !== undefined && init.redirect !== "follow" && init.redirect !== "manual")
        throw new TypeError('Invalid redirect value, must be one of "follow" or "manual"');
      const request = new Request(input, init);
      requests.push(request);
      return Promise.resolve(respond(request));
    });

  it("verifica os bytes originais e lê a nota com a chave e o ambiente do projeto", async () => {
    const db = d1();
    const requests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      edgeFetch(() => Response.json({ data: issuanceView, requestId: "request-388" }), requests),
    );
    const { body, headers } = await signed(event());
    const response = await worker.fetch(
      new Request("https://receiver.example.invalid/webhook", {
        method: "POST",
        body,
        headers: Object.entries(headers),
      }),
      env(db),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("x-receiver-code")).toBe("APPLIED");
    expect(requests).toHaveLength(1);
    const [read] = requests;
    expect(read!.url).toBe(
      "https://api.example.invalid/v1/issuances/issuance-388?companyId=company-388",
    );
    expect(read!.headers.get("authorization")).toBe("Bearer synthetic-api-key");
    expect(read!.headers.get("x-environment")).toBe("production");
    expect(read!.redirect).toBe("manual");
    expect(db.rows("SELECT state,effects FROM issuances")).toEqual([
      { state: "authorized", effects: 1 },
    ]);
  });

  it("só aceita POST /webhook e recusa corpo acima do limite", async () => {
    const db = d1();
    const get = await worker.fetch(
      new Request("https://receiver.example.invalid/webhook"),
      env(db),
    );
    expect(get.status).toBe(404);
    const other = await worker.fetch(
      new Request("https://receiver.example.invalid/", { method: "POST", body: "{}" }),
      env(db),
    );
    expect(other.status).toBe(404);
    const large = await worker.fetch(
      new Request("https://receiver.example.invalid/webhook", {
        method: "POST",
        body: "x".repeat(65_537),
      }),
      env(db),
    );
    expect(large.status).toBe(413);
  });

  for (const [name, respond] of [
    ["erro da API", () => Response.json({ error: { code: "INTERNAL" } }, { status: 400 })],
    // A redirect would carry the API key elsewhere: refused, as the SDK does off the edge.
    [
      "redirecionamento",
      () => new Response(null, { status: 302, headers: { location: "https://other.invalid/" } }),
    ],
  ] as const)
    it(`${name} vira 503 sem gravar e sem ecoar o erro`, async () => {
      const db = d1();
      const requests: Request[] = [];
      vi.stubGlobal("fetch", edgeFetch(respond, requests));
      const { body, headers } = await signed(event());
      const response = await worker.fetch(
        new Request("https://receiver.example.invalid/webhook", {
          method: "POST",
          body,
          headers: Object.entries(headers),
        }),
        env(db),
      );
      expect(response.status).toBe(503);
      expect(await response.text()).toBe("");
      expect(
        requests.every((request) => request.url.startsWith("https://api.example.invalid/")),
      ).toBe(true);
      expect(db.rows("SELECT id FROM events")).toEqual([]);
    });
});
