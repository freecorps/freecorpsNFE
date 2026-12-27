import { randomBytes, createHash } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import schema from "./schema";
import { internal, api } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { emitEvent } from "./lib/webhookOutbox";
import { defaultThresholds, operationalMetrics } from "./lib/operationalMetrics";
import { pools } from "./lib/operationCore";
import {
  verifyWebhook,
  webhookEvents,
  webhookEventScope,
} from "../../packages/contracts/src/webhooks";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import { processNfe } from "../../packages/fiscal-nfe/src/index";
import type { Id } from "./_generated/dataModel";
import { modules } from "../../tests/helpers/convex-modules";
import { cursorAnswers, EXPECTED_CURSOR_ANSWERS } from "../../tests/helpers/pageCursors";
import {
  archiveCompany,
  companyCommand,
  loginAgain,
  membership,
  person,
  platformTest,
  signedIn,
} from "../../tests/helpers/platform";
const post = vi.hoisted(() => vi.fn());
vi.mock("./lib/webhookNetwork", () => ({
  postWebhook: post,
  WebhookNetworkError: class extends Error {
    code = "NETWORK_ERROR";
  },
}));
// Runs between the worker's claim and its check before sending, the window of #1262.
const beforeSend = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("./lib/webhookSecrets", async (original) => {
  const secrets = await original<typeof import("./lib/webhookSecrets")>();
  return {
    ...secrets,
    decryptSecret: async (...args: Parameters<typeof secrets.decryptSecret>) => {
      await beforeSend();
      return secrets.decryptSecret(...args);
    },
  };
});
beforeEach(() => {
  vi.useFakeTimers();
  for (const [name, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "https",
    SITE_URL: "http://localhost:5193",
    CONVEX_SITE_URL: "http://127.0.0.1:3245",
    BETTER_AUTH_SECRET: "synthetic-secret",
    FNFE_WEBHOOK_MASTER_KEY: "ab".repeat(32),
  }))
    vi.stubEnv(name, value);
  beforeSend.mockReset();
  post.mockReset();
  post.mockResolvedValue({ status: 204 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
function testDatabase() {
  return convexTest(schema, modules);
}
async function fixture(database?: ReturnType<typeof testDatabase>) {
  const t = database ?? platformTest();
  const secret = `fnfe_${randomBytes(32).toString("base64url")}`,
    keyHash = await hashApiKey(secret);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash,
    suffix: crypto.randomUUID(),
  });
  await t.run(async (ctx) => {
    const key = (await ctx.db.get("apiKeys", scope.keyId))!;
    await ctx.db.patch("apiKeys", key._id, {
      scopes: [
        ...key.scopes,
        "documents:read",
        "connections:read",
        "documents:issue",
        "documents:cancel",
        "nfe:issue",
        "nfe:cancel",
      ],
    });
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", scope.projectId).eq("companyId", scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, {
      scopes: [
        ...grant.scopes,
        "documents:read",
        "connections:read",
        "documents:issue",
        "documents:cancel",
        "nfe:issue",
        "nfe:cancel",
      ],
    });
  });
  async function rest(
    path: string,
    method = "GET",
    body?: unknown,
    idempotencyKey = "test-key-73",
    environment = "sandbox",
  ) {
    return t.fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Environment": environment,
        "Idempotency-Key": idempotencyKey,
      },
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  }
  async function create() {
    const response = await rest("/v1/webhook-endpoints", "POST", {
      companyId: scope.companyId,
      name: "Destino sintético",
      url: "https://receiver.example.com/webhook",
      events: [...webhookEvents],
    });
    expect(response.status).toBe(200);
    return (await response.json()).data as {
      endpoint: { id: Id<"webhookEndpoints">; version: number };
      secret: string;
    };
  }
  async function event(endpointId: Id<"webhookEndpoints">, key: string = crypto.randomUUID()) {
    const response = await rest(`/v1/webhook-endpoints/${endpointId}/test`, "POST", {}, key);
    expect(response.status).toBe(200);
    const { data } = await response.json();
    const deliveries = await t.run((ctx) =>
      ctx.db
        .query("webhookDeliveries")
        .withIndex("by_endpointId", (q) => q.eq("endpointId", endpointId))
        .collect(),
    );
    const delivery = await t.run(async (ctx) => {
      for (const d of deliveries)
        if ((await ctx.db.get("outboxEvents", d.eventId))!.eventId === data.eventId) return d;
      throw new Error("Missing delivery");
    });
    return delivery;
  }
  async function inspect(id: Id<"webhookDeliveries">) {
    return (await t.run((ctx) => ctx.db.get("webhookDeliveries", id)))!;
  }
  async function run(id: Id<"webhookDeliveries">) {
    const d = await inspect(id);
    return t.action(internal.webhookWorker.run, { deliveryId: id, generation: d.generation });
  }
  return { t, scope, keyHash, secret, rest, create, event, inspect, run };
}
it("names the url field when the destination is refused, through REST and the console", async () => {
  const f = await fixture(),
    e = await f.create(),
    owner = await person(f.t, f.scope.organizationId, "owner");
  const input = { name: "Destino sintético", events: ["document.received" as const] };
  const refused = [
    "http://receiver.example.com/webhook",
    "https://203.0.113.10/webhook",
    "https://[2001:db8::1]/webhook",
    "https://localhost/webhook",
    "https://receiver.internal/webhook",
    "https://user:pass@receiver.example.com/webhook",
    "https://receiver.example.com:8443/webhook",
    "https://receiver.example.com/webhook?token=1",
    "https://receiver.example.com/webhook#fragment",
    `https://receiver.example.com/${"a".repeat(2048)}`,
    "não é URL",
  ];
  for (const url of refused) {
    for (const response of [
      await f.rest("/v1/webhook-endpoints", "POST", {
        ...input,
        companyId: f.scope.companyId,
        url,
      }),
      await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}`, "PATCH", {
        ...input,
        url,
        expectedVersion: e.endpoint.version,
        active: true,
      }),
    ]) {
      expect(response.status, url).toBe(400);
      expect((await response.json()).error, url).toMatchObject({
        code: "INVALID_REQUEST",
        retryable: false,
        field: "url",
      });
    }
    const consoleRefusal = await owner
      .mutation(api.webhooks.create, {
        organizationId: f.scope.organizationId,
        projectId: f.scope.projectId,
        companyId: f.scope.companyId,
        environment: "sandbox",
        ...input,
        url,
      })
      .then(
        () => null,
        (error: unknown) => (error instanceof ConvexError ? error.data : error),
      );
    expect(consoleRefusal, url).toEqual({ code: "INVALID_REQUEST", field: "url" });
  }
  // Name and events are not the URL: the refusal names no field.
  const unnamed = await f.rest("/v1/webhook-endpoints", "POST", {
    ...input,
    name: " ",
    companyId: f.scope.companyId,
    url: "https://receiver.example.com/webhook",
  });
  expect(unnamed.status).toBe(400);
  expect((await unnamed.json()).error).toEqual({
    code: "INVALID_REQUEST",
    message: expect.any(String),
    retryable: false,
  });
  // A url that is not text is refused by the contract before the domain, which names the field
  // and the cause (#660).
  const untyped = await f.rest("/v1/webhook-endpoints", "POST", {
    ...input,
    companyId: f.scope.companyId,
    url: 123,
  });
  expect(untyped.status).toBe(400);
  expect((await untyped.json()).error).toMatchObject({
    code: "INVALID_REQUEST",
    reason: "INVALID_TYPE",
    field: "url",
  });
  // Nothing was created or changed by the refusals.
  const stored = await f.t.run((ctx) => ctx.db.query("webhookEndpoints").collect());
  expect(stored.map((s) => [s.url, s.version])).toEqual([
    ["https://receiver.example.com/webhook", e.endpoint.version],
  ]);
});
it("pauses unadmitted deliveries at quota without discarding the outbox or sending HTTP", async () => {
  const f = await fixture();
  const e = await f.create(),
    d = await f.event(e.endpoint.id);
  await f.t.mutation(internal.usage.assignPlan, {
    organizationId: f.scope.organizationId,
    name: "Quota",
    startsAt: Date.now() - 1,
    endsAt: Date.now() + 100000,
    limits: { imports: null, bytes: null, captures: null, registry: null, deliveries: 0 },
    concurrency: 2,
    actor: "test",
    reason: "quota",
    expectedVersion: 0,
  });
  await f.run(d._id);
  expect(post).not.toHaveBeenCalled();
  expect(await f.inspect(d._id)).toMatchObject({
    state: "paused",
    code: "QUOTA_EXCEEDED",
    attempts: 0,
  });
  expect(await f.t.run((ctx) => ctx.db.get("outboxEvents", d.eventId))).not.toBeNull();
});
it("persists encrypted secrets once, deduplicates the synthetic event and signs the stored bytes", async () => {
  const f = await fixture(),
    endpoint = await f.create();
  const d = await f.event(endpoint.endpoint.id, "same-test-key");
  expect((await f.event(endpoint.endpoint.id, "same-test-key"))._id).toBe(d._id);
  const rows = await f.t.run((ctx) => ctx.db.query("webhookEndpoints").collect());
  expect(JSON.stringify(rows)).not.toContain(endpoint.secret);
  const list = await f.rest(`/v1/webhook-endpoints?companyId=${f.scope.companyId}`);
  expect(await list.text()).not.toContain(endpoint.secret);
  await Promise.all([f.run(d._id), f.run(d._id)]);
  expect(post).toHaveBeenCalledTimes(1);
  const [, body, headers] = post.mock.calls[0]!;
  expect(
    await verifyWebhook({
      body: new TextEncoder().encode(body),
      headers,
      secrets: [{ version: 1, secret: endpoint.secret }],
      now: Date.now(),
    }),
  ).toMatchObject({ ok: true, event: { synthetic: true } });
  expect(await f.inspect(d._id)).toMatchObject({
    state: "delivered",
    attempts: 1,
    httpStatus: 204,
  });
});
it("a entrega aceita antes de arquivar a empresa sai uma vez, e reativar não a repete (#1040)", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  // The commands refuse the demonstration, which the proof seed is.
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { kind: "declared" }));
  await companyCommand(f.t, f.scope.companyId, "archive");
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({ state: "delivered", attempts: 1 });
  await companyCommand(f.t, f.scope.companyId, "reactivate");
  await f.run(d._id);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await f.t.run((ctx) => ctx.db.query("webhookDeliveries").collect())).toHaveLength(1);
});
it.each([400, 302])("does not automatically repeat HTTP %s", async (status) => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  post.mockResolvedValue({ status });
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({
    state: "failed",
    attempts: 1,
    code: `HTTP_${status}`,
  });
});
it("persists Retry-After, survives lost responses, fences old attempts and exhausts retries", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  post.mockResolvedValueOnce({ status: 429, retryAt: Date.now() + 120_000 });
  await f.run(d._id);
  let current = await f.inspect(d._id);
  expect(current.nextAttemptAt).toBe(Date.now() + 120_000);
  await f.run(d._id);
  expect(post).toHaveBeenCalledTimes(1);
  vi.setSystemTime(current.nextAttemptAt);
  const claimed = await f.t.mutation(internal.webhookDelivery.claim, {
    deliveryId: d._id,
    generation: current.generation,
  });
  expect(claimed).not.toBeNull();
  // The lease is judged by the worker's clock, which it passes in (#45).
  const canSend = (now: number) =>
    f.t.query(internal.webhookDelivery.canSend, {
      deliveryId: d._id,
      generation: current.generation,
      endpointVersion: claimed!.endpoint.version,
      now,
    });
  expect(await canSend(Date.now())).toBe(true);
  expect(await canSend(Date.now() + 60_001)).toBe(false);
  vi.setSystemTime(Date.now() + 60_001);
  await f.t.mutation(internal.webhookDelivery.recover, {
    deliveryId: d._id,
    generation: current.generation,
  });
  expect(
    await f.t.mutation(internal.webhookDelivery.outcome, {
      deliveryId: d._id,
      generation: current.generation,
      status: 200,
      durationMs: 1,
      code: "HTTP_RESPONSE",
    }),
  ).toBe(false);
  post.mockResolvedValue({ status: 503 });
  for (let i = 0; i < 14; i++) {
    current = await f.inspect(d._id);
    vi.setSystemTime(current.nextAttemptAt);
    await f.run(d._id);
  }
  expect(await f.inspect(d._id)).toMatchObject({ state: "failed", attempts: 16 });
  const attempts = await f.t.run((ctx) =>
    ctx.db
      .query("webhookAttempts")
      .withIndex("by_deliveryId", (q) => q.eq("deliveryId", d._id))
      .collect(),
  );
  expect(attempts).toHaveLength(16);
});
it("fails a delivery after six lost answers, well before its sixteen attempts", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  post.mockResolvedValue({ status: 503 });
  await f.run(d._id);
  // The scheduled attempt never runs (a stuck queue): each sweep counts one DELIVERY_UNCERTAIN.
  const sweep = async () => {
    const current = await f.inspect(d._id);
    vi.setSystemTime(current.nextAttemptAt + 120_001);
    await f.t.mutation(internal.webhookDelivery.recover, {
      deliveryId: d._id,
      generation: current.generation,
    });
    return f.inspect(d._id);
  };
  for (let i = 1; i <= 6; i++)
    expect(await sweep()).toMatchObject({
      state: "retry_wait",
      recoveries: i,
      code: "DELIVERY_UNCERTAIN",
    });
  expect(await sweep()).toMatchObject({
    state: "failed",
    recoveries: 6,
    cycleAttempts: 1,
    code: "DELIVERY_UNCERTAIN",
  });
});
it("tries a receiver that does not answer for about a day before failing the delivery", async () => {
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    const f = await fixture(),
      e = await f.create(),
      d = await f.event(e.endpoint.id);
    post.mockResolvedValue({ status: 503 });
    const cycle = async () => {
      const start = Date.now();
      const waits: number[] = [];
      for (let i = 0; i < 16; i++) {
        const current = await f.inspect(d._id);
        if (i) {
          waits.push(current.nextAttemptAt - Date.now());
          vi.setSystemTime(current.nextAttemptAt);
        }
        await f.run(d._id);
      }
      return { waits, elapsed: Date.now() - start };
    };
    const { waits, elapsed } = await cycle();
    expect(await f.inspect(d._id)).toMatchObject({ state: "failed", attempts: 16 });
    // 5 s doubling up to the 6 h ceiling: without jitter, the last attempt comes 84,155 s later.
    // The test clock moves a millisecond per call, so each wait is checked to the second.
    const backoff = [...Array(15).keys()].map((k) => Math.min(21_600_000, 5_000 * 2 ** k));
    expect(waits.map((w, k) => Math.floor((w - backoff[k]!) / 1_000))).toEqual(Array(15).fill(0));
    expect(backoff.slice(-3)).toEqual([20_480_000, 21_600_000, 21_600_000]);
    expect(Math.floor(elapsed / 60_000)).toBe(Math.floor(84_155_000 / 60_000));
    // Each of the three manual resends runs a new cycle; the console lists every attempt.
    for (let resend = 1; resend <= 3; resend++) {
      const owner = await person(f.t, f.scope.organizationId, "owner");
      await owner.mutation(api.webhooks.retry, {
        deliveryId: d._id,
        expectedGeneration: (await f.inspect(d._id)).generation,
        key: `resend-key-${resend}`,
      });
      await cycle();
    }
    expect(await f.inspect(d._id)).toMatchObject({ state: "failed", attempts: 64, resends: 3 });
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const listed = await owner.query(api.webhooks.attempts, { deliveryId: d._id });
    expect(listed.map((a) => a.number)).toEqual([...Array(64).keys()].map((k) => k + 1));
  } finally {
    random.mockRestore();
  }
});
it("retries a failed attempt with the same event bytes and identity, verifiable by the receiver", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  post.mockResolvedValueOnce({ status: 503 });
  await f.run(d._id);
  vi.setSystemTime((await f.inspect(d._id)).nextAttemptAt);
  await f.run(d._id);
  expect(post).toHaveBeenCalledTimes(2);
  const [, firstBody, firstHeaders] = post.mock.calls[0]!;
  const [, retryBody, retryHeaders] = post.mock.calls[1]!;
  // O receptor deduplica pelo evento: a retentativa não pode virar outro efeito.
  expect(retryBody).toBe(firstBody);
  expect(firstHeaders["x-fnfe-event-id"]).toBeTruthy();
  expect(retryHeaders["x-fnfe-event-id"]).toBe(firstHeaders["x-fnfe-event-id"]);
  for (const [body, headers] of [
    [firstBody, firstHeaders],
    [retryBody, retryHeaders],
  ] as const)
    expect(
      await verifyWebhook({
        body: new TextEncoder().encode(body),
        headers,
        secrets: [{ version: 1, secret: e.secret }],
        now: Date.now(),
      }),
    ).toMatchObject({ ok: true });
  expect(await f.inspect(d._id)).toMatchObject({ state: "delivered", attempts: 2 });
});
it("reenvia durante a espera uma só vez e invalida o agendamento anterior", async () => {
  const f = await fixture();
  const { endpoint } = await f.create();
  const d = await f.event(endpoint.id);
  post.mockResolvedValueOnce({ status: 503, retryAt: Date.now() + 600_000 });
  await f.run(d._id);
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const {
    page: [waiting],
  } = await owner.query(api.webhooks.deliveries, {
    endpointId: endpoint.id,
    paginationOpts: { numItems: 5, cursor: null },
  });
  expect(waiting).toMatchObject({ state: "retry_wait", canRetry: true });
  const old = { deliveryId: d._id, generation: waiting!.generation };
  const body = { expectedGeneration: old.generation };
  const path = `/v1/webhook-deliveries/${d._id}/retry`;
  const key = "retry-during-wait";
  const sdk = new FreecorpsClient({
    baseUrl: "http://localhost",
    apiKey: f.secret,
    environment: "sandbox",
    maxRetries: 0,
    fetch: (input, init) =>
      f.t.fetch(new URL(input instanceof Request ? input.url : input).pathname, init),
  });
  await sdk.webhooks.retryDelivery(d._id, body, { idempotencyKey: key });
  await owner.mutation(api.webhooks.retry, { deliveryId: d._id, ...body, key });
  const queued = await f.inspect(d._id);
  expect(queued).toMatchObject({
    state: "queued",
    generation: old.generation + 1,
    resends: 1,
    cycleAttempts: 0,
    eventId: d.eventId,
  });
  expect(queued.nextAttemptAt).toBeLessThan(Date.now() + 1000);
  vi.setSystemTime(waiting!.nextAttemptAt! + 120_001);
  await f.t.mutation(internal.webhookDelivery.dispatch, old);
  await f.t.mutation(internal.webhookDelivery.recover, old);
  await f.t.action(internal.webhookWorker.run, old);
  expect((await f.inspect(d._id)).workId).toBeUndefined();
  expect(post).toHaveBeenCalledTimes(1);
  await f.run(d._id);
  expect(post).toHaveBeenCalledTimes(2);
  expect(await f.inspect(d._id)).toMatchObject({ state: "delivered", resends: 1 });
  expect((await f.rest(path, "POST", body, "another-key")).status).toBe(409);
});
it("recusa reenvio se a tentativa automática já começou", async () => {
  const f = await fixture();
  const { endpoint } = await f.create();
  const d = await f.event(endpoint.id);
  post.mockResolvedValueOnce({ status: 503 });
  await f.run(d._id);
  const waiting = await f.inspect(d._id);
  vi.setSystemTime(waiting.nextAttemptAt);
  await f.t.mutation(internal.webhookDelivery.claim, {
    deliveryId: d._id,
    generation: waiting.generation,
  });
  const response = await f.rest(`/v1/webhook-deliveries/${d._id}/retry`, "POST", {
    expectedGeneration: waiting.generation,
  });
  expect(response.status).toBe(409);
  expect(await f.inspect(d._id)).toMatchObject({ state: "running", resends: 0 });
});
it("manual resend preserves event and delivery and is audited and idempotent", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  await f.run(d._id);
  for (let n = 0; n < 3; n++) {
    const current = await f.inspect(d._id);
    const path = `/v1/webhook-deliveries/${d._id}/retry`;
    expect(
      (await f.rest(path, "POST", { expectedGeneration: current.generation }, `retry-key-${n}`))
        .status,
    ).toBe(200);
    const queued = await f.inspect(d._id);
    expect(queued.httpStatus).toBeUndefined();
    expect(queued.durationMs).toBeUndefined();
    expect(queued.response).toBeUndefined();
    expect(
      (await f.rest(path, "POST", { expectedGeneration: current.generation }, `retry-key-${n}`))
        .status,
    ).toBe(200);
    await f.run(d._id);
  }
  const current = await f.inspect(d._id);
  expect(current).toMatchObject({ eventId: d.eventId, attempts: 4, resends: 3 });
  const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
  expect(usage.filter((event) => event.metric === "deliveries")).toHaveLength(1);
  expect(usage.filter((event) => event.metric === "attempts")).toHaveLength(4);
  expect(
    (
      await f.rest(
        `/v1/webhook-deliveries/${d._id}/retry`,
        "POST",
        { expectedGeneration: current.generation },
        "retry-key-last",
      )
    ).status,
  ).toBe(409);
  const audit = await f.t.run((ctx) =>
    ctx.db
      .query("integrationAudit")
      .withIndex("by_projectId", (q) => q.eq("projectId", f.scope.projectId))
      .collect(),
  );
  expect(audit.filter((a) => a.action === "webhook.retried")).toHaveLength(3);
});
it("rotates with coexistence, removes expired ciphertext and rejects competing rotation", async () => {
  const f = await fixture(),
    e = await f.create();
  const requestedAt = Date.now();
  const response = await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}/rotate-secret`, "POST", {
    expectedVersion: 1,
    overlapMs: 60_000,
  });
  expect(response.status).toBe(200);
  const newer = (await response.json()).data;
  expect(
    (
      await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}/rotate-secret`, "POST", {
        expectedVersion: 2,
        overlapMs: 60_000,
      })
    ).status,
  ).toBe(409);
  const d = await f.event(e.endpoint.id);
  await f.run(d._id);
  const [, body, headers] = post.mock.calls[0]!;
  for (const secret of [
    { version: 1, secret: e.secret },
    { version: 2, secret: newer.secret },
  ])
    expect(
      await verifyWebhook({
        body: new TextEncoder().encode(body),
        headers,
        secrets: [secret],
        now: Date.now(),
      }),
    ).toMatchObject({ ok: true });
  // The coexistence ends where the server put it, 60 s after the rotation's transaction.
  const rotated = (await f.t.run((ctx) => ctx.db.get("webhookEndpoints", e.endpoint.id)))!;
  // The transaction runs at most 1 ms past the frozen clock that sent the request.
  expect(rotated.previousUntil! - requestedAt).toBeGreaterThanOrEqual(60_000);
  expect(rotated.previousUntil! - requestedAt).toBeLessThanOrEqual(60_001);
  vi.setSystemTime(rotated.previousUntil!);
  await f.t.mutation(internal.webhookDelivery.expireSecret, {
    endpointId: e.endpoint.id,
    version: 2,
  });
  const stored = await f.t.run((ctx) => ctx.db.get("webhookEndpoints", e.endpoint.id));
  expect(stored?.previousSecret).toBeUndefined();
});
it("denies another organization, revoked keys, wrong environment, missing scope and grants", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id),
    other = await fixture(f.t);
  expect((await other.rest(`/v1/webhook-endpoints/${e.endpoint.id}`)).status).toBe(404);
  expect(
    (
      await f.rest(
        `/v1/webhook-endpoints/${e.endpoint.id}`,
        "GET",
        undefined,
        "test-key-73",
        "production",
      )
    ).status,
  ).toBe(403);
  expect((await other.rest(`/v1/webhook-deliveries?endpointId=${e.endpoint.id}`)).status).toBe(404);
  expect(
    (await other.rest(`/v1/webhook-deliveries/${d._id}/retry`, "POST", { expectedGeneration: 1 }))
      .status,
  ).toBe(404);
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["documents:read"] }));
  expect((await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}`)).status).toBe(403);
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
  expect((await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}`)).status).toBe(401);
  await f.t.run((ctx) => ctx.db.patch("projects", f.scope.projectId, { accessEpoch: 1 }));
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({
    state: "paused",
    code: "ACCESS_REVOKED",
    attempts: 0,
  });
  expect(post).not.toHaveBeenCalled();
});
it("refuses a company removed from the key and pauses queued delivery after grant revocation", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { companyIds: [] }));
  expect((await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}`)).status).toBe(404);
  await f.t.run(async (ctx) => {
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, { accessEpoch: grant.accessEpoch + 1 });
  });
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({
    state: "paused",
    code: "ACCESS_REVOKED",
    attempts: 0,
  });
  expect(post).not.toHaveBeenCalled();
});
it("cursor adulterado na lista de entregas responde 400, e falha interna continua 503 (#1411)", async () => {
  const f = await fixture(),
    e = await f.create();
  for (const key of ["a", "b"]) await f.event(e.endpoint.id, `cursor-de-entregas-${key}`);
  const path = `/v1/webhook-deliveries?endpointId=${e.endpoint.id}&limit=1`;
  expect(
    await cursorAnswers(
      f.t,
      (cursor) =>
        f.rest(`${path}${cursor !== null ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
      // This list hands out the Convex cursor itself, without a binding.
      (_next, native) => native,
    ),
  ).toEqual(EXPECTED_CURSOR_ANSWERS);
});
it("não oferece nem aceita reenvio para destino desativado ou excluído, e reativar devolve o reenvio (#1010)", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id),
    owner = await person(f.t, f.scope.organizationId, "owner");
  post.mockResolvedValueOnce({ status: 500 });
  await f.run(d._id);
  vi.setSystemTime((await f.inspect(d._id)).nextAttemptAt);
  const offered = async () => {
    const listed = await owner.query(api.webhooks.deliveries, {
      endpointId: e.endpoint.id,
      paginationOpts: { numItems: 10, cursor: null },
    });
    const response = await f.rest(`/v1/webhook-deliveries?endpointId=${e.endpoint.id}`);
    expect(response.status).toBe(200);
    const rest = (await response.json()).data.items as { canRetry: boolean }[];
    return [listed.page[0]!.canRetry, rest[0]!.canRetry];
  };
  const edit = async (active: boolean) => {
    const current = (await f.t.run((ctx) => ctx.db.get("webhookEndpoints", e.endpoint.id)))!;
    await owner.mutation(api.webhooks.update, {
      endpointId: e.endpoint.id,
      expectedVersion: current.version,
      name: current.name,
      url: current.url,
      events: current.events,
      active,
    });
  };
  const resend = async (key: string) =>
    f.rest(
      `/v1/webhook-deliveries/${d._id}/retry`,
      "POST",
      { expectedGeneration: (await f.inspect(d._id)).generation },
      key,
    );
  const retried = () =>
    f.t.run(async (ctx) =>
      (
        await ctx.db
          .query("integrationAudit")
          .withIndex("by_projectId", (q) => q.eq("projectId", f.scope.projectId))
          .collect()
      ).filter((a) => a.action === "webhook.retried"),
    );
  expect(await f.inspect(d._id)).toMatchObject({ state: "retry_wait" });
  expect(await offered()).toEqual([true, true]);
  await edit(false);
  expect(await offered()).toEqual([false, false]);
  const before = await f.inspect(d._id);
  expect((await resend("resend-while-off")).status).toBe(409);
  await expect(
    owner.mutation(api.webhooks.retry, {
      deliveryId: d._id,
      expectedGeneration: before.generation,
      key: "resend-while-off-console",
    }),
  ).rejects.toThrow("OPERATION_CONFLICT");
  expect(await f.inspect(d._id)).toMatchObject({
    generation: before.generation,
    resends: before.resends,
  });
  expect(await retried()).toHaveLength(0);
  // Back on, the same delivery is offered and resent once, whatever the repetitions.
  await edit(true);
  expect(await offered()).toEqual([true, true]);
  expect((await resend("resend-after-on")).status).toBe(200);
  expect((await resend("resend-after-on")).status).toBe(200);
  expect(await f.inspect(d._id)).toMatchObject({ resends: 1 });
  expect(await retried()).toHaveLength(1);
  // Deleted: the history stays readable, without a resend.
  await f.run(d._id);
  const current = (await f.t.run((ctx) => ctx.db.get("webhookEndpoints", e.endpoint.id)))!;
  await owner.mutation(api.webhooks.remove, {
    endpointId: e.endpoint.id,
    expectedVersion: current.version,
  });
  expect(await offered()).toEqual([false, false]);
  expect((await resend("resend-after-delete")).status).toBe(409);
  expect(await f.inspect(d._id)).toMatchObject({ resends: 1 });
});
it("destino que precisa de confirmação não oferece nem aceita reenvio até ser confirmado (#1010)", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id),
    owner = await person(f.t, f.scope.organizationId, "owner");
  await f.run(d._id);
  // Disabling and enabling the project leaves the destination on but under an old epoch: a resend
  // would spend one of the three and only pause (`endpointAllowed`). The key dies with the epoch,
  // so this is the console's path.
  for (const state of ["disabled", "active"] as const) {
    const project = (await f.t.run((ctx) => ctx.db.get("projects", f.scope.projectId)))!;
    await owner.mutation(api.projects.update, {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      name: project.name,
      state,
      expectedVersion: project.version,
    });
  }
  const offered = async () =>
    (
      await owner.query(api.webhooks.deliveries, {
        endpointId: e.endpoint.id,
        paginationOpts: { numItems: 10, cursor: null },
      })
    ).page[0]!.canRetry;
  const resend = async () =>
    owner.mutation(api.webhooks.retry, {
      deliveryId: d._id,
      expectedGeneration: (await f.inspect(d._id)).generation,
      key: crypto.randomUUID(),
    });
  expect(await offered()).toBe(false);
  await expect(resend()).rejects.toThrow("OPERATION_CONFLICT");
  expect(await f.inspect(d._id)).toMatchObject({ state: "delivered", resends: 0 });
  const endpoint = (
    await owner.query(api.webhooks.list, {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      companyId: f.scope.companyId,
      environment: "sandbox",
    })
  )[0]!;
  expect(endpoint.state).toBe("needs_confirmation");
  await owner.mutation(api.webhooks.update, {
    endpointId: e.endpoint.id,
    expectedVersion: endpoint.version,
    name: endpoint.name,
    url: endpoint.url,
    events: endpoint.events,
    active: true,
  });
  expect(await offered()).toBe(true);
  await resend();
  expect(await f.inspect(d._id)).toMatchObject({ state: "queued", resends: 1 });
});
it("lista o destino parado depois de revogar e conceder de novo, e confirmar o retoma sem duplicar o reenvio (#1008)", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id),
    owner = await person(f.t, f.scope.organizationId, "owner");
  const where = {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  const listed = async () => (await owner.query(api.webhooks.list, where))[0]!;
  expect(await listed()).toMatchObject({ active: true, state: "active" });
  const grant = () =>
    f.t.run(
      async (ctx) =>
        (await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_companyId", (q) =>
            q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
          )
          .unique())!,
    );
  const before = await grant();
  await owner.mutation(api.projects.revokeCompany, {
    organizationId: where.organizationId,
    projectId: where.projectId,
    companyId: where.companyId,
    expectedVersion: before.version,
  });
  await owner.mutation(api.projects.grantCompany, {
    organizationId: where.organizationId,
    projectId: where.projectId,
    companyId: where.companyId,
    scopes: before.scopes,
    environments: before.environments,
    expectedVersion: before.version + 1,
  });
  // The stored switch stays on; the listing says what the server does with it.
  const stale = await listed();
  expect(stale).toMatchObject({ active: true, state: "needs_confirmation" });
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({ state: "paused", code: "ACCESS_REVOKED" });
  expect(post).not.toHaveBeenCalled();
  const confirm = (version: number) =>
    owner.mutation(api.webhooks.update, {
      endpointId: e.endpoint.id,
      expectedVersion: version,
      name: stale.name,
      url: stale.url,
      events: stale.events,
      active: true,
    });
  await confirm(stale.version);
  expect(await listed()).toMatchObject({ active: true, state: "active" });
  // Resending the paused delivery twice with the same key is one delivery.
  const paused = await f.inspect(d._id);
  for (let i = 0; i < 2; i++)
    await owner.mutation(api.webhooks.retry, {
      deliveryId: d._id,
      expectedGeneration: paused.generation,
      key: "resend-after-confirm",
    });
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({ state: "delivered", resends: 1 });
  expect(post).toHaveBeenCalledTimes(1);
  // Disabling and enabling the project stops it the same way.
  for (const state of ["disabled", "active"] as const) {
    const project = (await f.t.run((ctx) => ctx.db.get("projects", where.projectId)))!;
    await owner.mutation(api.projects.update, {
      organizationId: where.organizationId,
      projectId: where.projectId,
      name: project.name,
      state,
      expectedVersion: project.version,
    });
  }
  const again = await listed();
  expect(again).toMatchObject({ active: true, state: "needs_confirmation" });
  await confirm(again.version);
  expect(await listed()).toMatchObject({ state: "active" });
  // A destination switched off is shown off, whatever the epochs.
  await owner.mutation(api.webhooks.update, {
    endpointId: e.endpoint.id,
    expectedVersion: (await listed()).version,
    name: stale.name,
    url: stale.url,
    events: stale.events,
    active: false,
  });
  expect(await listed()).toMatchObject({ active: false, state: "disabled" });
});
it("clears an earlier HTTP response when a subsequent attempt fails before receiving headers", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  post.mockResolvedValueOnce({ status: 503 });
  await f.run(d._id);
  const failed = await f.inspect(d._id);
  expect(failed.httpStatus).toBe(503);
  vi.setSystemTime(failed.nextAttemptAt);
  post.mockRejectedValueOnce(new Error("synthetic connection failure"));
  await f.run(d._id);
  const current = await f.inspect(d._id);
  expect(current).toMatchObject({ state: "retry_wait", code: "NETWORK_ERROR" });
  expect(current.httpStatus).toBeUndefined();
  expect(current.response).toBeUndefined();
});
it("keeps the disabled transport paused without pretending a successful test", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  vi.stubEnv("WEBHOOK_MODE", "disabled");
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({
    state: "paused",
    code: "DELIVERY_DISABLED",
    attempts: 0,
  });
  expect(post).not.toHaveBeenCalled();
});
it("the listing names the subscribed events whose scope the grant lost (#1059)", async () => {
  const f = await fixture();
  await f.create();
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const where = {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
  };
  const grant = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("projectCompanies").collect()).find(
        (g) => g.projectId === where.projectId,
      )!,
    );
  const listed = async () =>
    (await owner.query(api.webhooks.list, { ...where, environment: "sandbox" }))[0]!;
  const before = await grant();
  expect(await listed()).toMatchObject({ state: "active", refusedEvents: [] });
  const narrow = async (scopes: typeof before.scopes) =>
    owner.mutation(api.projects.grantCompany, {
      ...where,
      scopes,
      environments: before.environments,
      expectedVersion: (await grant()).version,
    });
  await narrow(before.scopes.filter((scope) => scope !== "documents:read"));
  // The epoch is the same, so the destination stays on and only these events are refused.
  expect((await grant()).accessEpoch).toBe(before.accessEpoch);
  const partial = await listed();
  expect(partial.state).toBe("active");
  expect(partial.refusedEvents).toContain("document.received");
  expect(partial.refusedEvents.map((event) => webhookEventScope(event))).toEqual(
    partial.refusedEvents.map(() => "documents:read"),
  );
  expect(partial.refusedEvents.length).toBeLessThan(partial.events.length);
  await narrow(before.scopes);
  expect(await listed()).toMatchObject({ state: "active", refusedEvents: [] });
});
it("allows disabling after event access is revoked but rejects reactivation with forbidden subscriptions", async () => {
  const f = await fixture(),
    e = await f.create();
  await f.t.run(async (ctx) => {
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, { scopes: ["webhooks:manage"] });
  });
  const patch = {
    name: "Destino sintético",
    url: "https://receiver.example.com/webhook",
    events: [...webhookEvents],
    expectedVersion: 1,
    active: false,
  };
  expect((await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}`, "PATCH", patch)).status).toBe(200);
  expect(
    (
      await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}`, "PATCH", {
        ...patch,
        expectedVersion: 2,
        active: true,
      })
    ).status,
  ).toBe(404);
});
it("authorizes humans at the backend and refuses viewers, unassigned developers and removed members", async () => {
  const f = await fixture(),
    e = await f.create();
  const owner = await person(f.t, f.scope.organizationId, "owner"),
    viewer = await person(f.t, f.scope.organizationId, "viewer"),
    developer = await person(f.t, f.scope.organizationId, "developer");
  const args = {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  expect(await owner.query(api.webhooks.list, args)).toHaveLength(1);
  // Without a session, an endpoint's id answers as one that does not exist.
  for (const [client, listing, byId] of [
    [f.t, "UNAUTHENTICATED", "NOT_FOUND"],
    [viewer, "ACCESS_DENIED", "ACCESS_DENIED"],
    [developer, "ACCESS_DENIED", "ACCESS_DENIED"],
  ] as const) {
    await expect(client.query(api.webhooks.list, args)).rejects.toThrow(listing);
    await expect(
      client.mutation(api.webhooks.test, { endpointId: e.endpoint.id, key: "denied-synthetic" }),
    ).rejects.toThrow(byId);
    await expect(
      client.mutation(api.webhooks.remove, { endpointId: e.endpoint.id, expectedVersion: 1 }),
    ).rejects.toThrow(byId);
  }
  expect(await owner.query(api.webhooks.list, args)).toHaveLength(1);
  await f.t.run((ctx) => ctx.db.patch("memberships", owner.membershipId, { state: "removed" }));
  await expect(owner.query(api.webhooks.list, args)).rejects.toThrow("ACCESS_DENIED");
});
it("refuses unauthorized event changes on an inactive edit through the direct human mutation", async () => {
  const f = await fixture(),
    e = await f.create(),
    owner = await person(f.t, f.scope.organizationId, "owner");
  const input = {
    endpointId: e.endpoint.id,
    expectedVersion: 1,
    active: true,
    name: "Destino sintético",
    url: "https://receiver.example.com/webhook",
    events: ["document.received" as const],
  };
  await owner.mutation(api.webhooks.update, input);
  await f.t.run(async (ctx) => {
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, {
      scopes: ["webhooks:manage", "documents:read"],
    });
  });
  await expect(
    owner.mutation(api.webhooks.update, {
      ...input,
      expectedVersion: 2,
      active: false,
      events: ["document.received", "import.completed"],
    }),
  ).rejects.toThrow("NOT_FOUND");
  const stored = await f.t.run((ctx) => ctx.db.get("webhookEndpoints", e.endpoint.id));
  expect(stored).toMatchObject({ active: true, version: 2, events: ["document.received"] });
  await expect(
    owner.mutation(api.webhooks.update, { ...input, expectedVersion: 2, active: false }),
  ).resolves.toMatchObject({ active: false });
});
it("fans document events to granted projects but isolates import events and delivery management", async () => {
  const f = await fixture(),
    other = await fixture(f.t),
    e = await f.create();
  await f.t.run(async (ctx) => {
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", other.scope.projectId).eq("companyId", other.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projects", other.scope.projectId, {
      organizationId: f.scope.organizationId,
    });
    await ctx.db.patch("apiKeys", other.scope.keyId, {
      organizationId: f.scope.organizationId,
      companyIds: [f.scope.companyId],
    });
    await ctx.db.patch("projectCompanies", grant._id, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
    });
  });
  other.scope.organizationId = f.scope.organizationId;
  other.scope.companyId = f.scope.companyId;
  // Same company, same body and same Idempotency-Key as `e`, in another project: its own destination.
  const e2 = await other.create();
  expect(e2.endpoint.id).not.toBe(e.endpoint.id);
  expect((await other.rest(`/v1/webhook-endpoints/${e.endpoint.id}`)).status).toBe(404);
  expect(
    (
      await other.rest(`/v1/webhook-endpoints/${e.endpoint.id}/delete`, "POST", {
        expectedVersion: 1,
      })
    ).status,
  ).toBe(404);
  await f.t.run(async (ctx) => {
    const base = {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox" as const,
      resourceId: "synthetic",
      resourceVersion: 1,
    };
    await emitEvent(ctx, {
      ...base,
      logicalKey: "shared-document",
      type: "document.received",
      resourceType: "document",
    });
    await emitEvent(ctx, {
      ...base,
      projectId: f.scope.projectId,
      logicalKey: "private-import",
      type: "import.completed",
      resourceType: "import",
    });
  });
  const first = await f.t.run((ctx) =>
    ctx.db
      .query("webhookDeliveries")
      .withIndex("by_endpointId", (q) => q.eq("endpointId", e.endpoint.id))
      .collect(),
  );
  const second = await f.t.run((ctx) =>
    ctx.db
      .query("webhookDeliveries")
      .withIndex("by_endpointId", (q) => q.eq("endpointId", e2.endpoint.id))
      .collect(),
  );
  expect(first).toHaveLength(2);
  expect(second).toHaveLength(1);
  const shared = await f.t.run((ctx) => ctx.db.get("outboxEvents", second[0]!.eventId));
  expect(shared?.type).toBe("document.received");
});
it("rolls back public changes, outbox and scheduled deliveries together", async () => {
  const f = await fixture();
  await f.create();
  await expect(
    f.t.run(async (ctx) => {
      await ctx.db.patch("companies", f.scope.companyId, { name: "rollback" });
      await emitEvent(ctx, {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        environment: "sandbox",
        logicalKey: "rollback-test",
        type: "document.updated",
        resourceType: "document",
        resourceId: "synthetic-document",
        resourceVersion: 1,
      });
      throw new Error("injected rollback");
    }),
  ).rejects.toThrow("injected rollback");
  expect(await f.t.run((ctx) => ctx.db.query("outboxEvents").collect())).toEqual([]);
  expect(await f.t.run((ctx) => ctx.db.query("webhookDeliveries").collect())).toEqual([]);
});
it("publishes document and import events from real XML processing without duplicate logical events", async () => {
  const f = await fixture();
  await f.create();
  const bytes = xmlFixture("invoice-authorized"),
    model = processNfe(bytes).normalized!.document;
  if (model.kind !== "invoice") throw new Error("Expected invoice");
  await f.t.run((ctx) =>
    ctx.db.patch("companies", f.scope.companyId, { cnpj: model.issuer.document }),
  );
  async function imported(key: string) {
    const reservation = await f.rest(
      "/v1/imports",
      "POST",
      {
        companyId: f.scope.companyId,
        files: [
          {
            name: "synthetic.xml",
            size: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          },
        ],
      },
      key,
    );
    expect(reservation.status).toBe(200);
    const batch = (await reservation.json()).data;
    const ticket = await f.rest(
      `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}/upload`,
      "POST",
    );
    const token = (await ticket.json()).data.token;
    expect(
      (
        await f.t.fetch("/v1/import-upload", {
          method: "POST",
          headers: { "X-Upload-Token": token },
          body: new Uint8Array(bytes),
        })
      ).status,
    ).toBe(200);
    const confirmation = await f.rest(
      `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}/confirm`,
      "POST",
    );
    const operation = (await confirmation.json()).data;
    await f.t.action(internal.operationWorker.run, {
      operationId: operation.operationId,
      generation: 1,
    });
    await f.t.mutation(internal.importProcessing.published, { operationId: operation.operationId });
    // The batch ends in its own transaction, which the publication schedules (#652); like the
    // publication above, the test runs it by hand.
    await f.t.mutation(internal.imports.complete, { importId: batch.importId });
    return batch;
  }
  await imported("first-import");
  let events = await f.t.run((ctx) => ctx.db.query("outboxEvents").collect());
  expect(events.filter((e) => e.type === "document.received")).toHaveLength(1);
  expect(events.filter((e) => e.type === "import.completed")).toHaveLength(1);
  await imported("duplicate-import");
  events = await f.t.run((ctx) => ctx.db.query("outboxEvents").collect());
  expect(events.filter((e) => e.type === "document.received")).toHaveLength(1);
  expect(events.filter((e) => e.type === "document.updated")).toHaveLength(0);
  expect(events.filter((e) => e.type === "import.completed")).toHaveLength(2);
});

it("preserva domínio e entrega quando a correlação opcional aponta para outro escopo", async () => {
  const f = await fixture(),
    other = await fixture(f.t),
    endpoint = await f.create();
  const reserved = await f.t.mutation(internal.operations.reserve, {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    keyHash: f.keyHash,
    key: "correlation-proof",
    request: "{}",
    task: {
      name: "proof.import",
      workload: "import",
      scope: "documents:import",
      executor: "testing/operationTransport:execute",
    },
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const operation = (await f.t.run((ctx) => ctx.db.get("operations", reserved.operationId)))!;
  const { _id, _creationTime: _time, ...fields } = operation;
  const variants = [
    { organizationId: other.scope.organizationId },
    { companyId: other.scope.companyId },
    { projectId: other.scope.projectId },
    { environment: "production" as const },
  ];
  for (const [i, variant] of variants.entries()) {
    const id = await f.t.run(async (ctx) => {
      const wrong = await ctx.db.insert("operations", { ...fields, ...variant });
      await ctx.db.patch("companies", f.scope.companyId, { name: `Committed-${i}` });
      return emitEvent(ctx, {
        organizationId: f.scope.organizationId,
        projectId: f.scope.projectId,
        companyId: f.scope.companyId,
        environment: "sandbox",
        logicalKey: `bad-correlation-${i}`,
        type: "import.completed",
        resourceType: "import",
        resourceId: "synthetic",
        resourceVersion: 1,
        operationIds: [wrong],
      });
    });
    const event = (await f.t.run((ctx) => ctx.db.get("outboxEvents", id)))!;
    const rows = await f.t.run((ctx) =>
      ctx.db
        .query("operationalAudit")
        .withIndex("by_organizationId_and_eventId", (q) =>
          q.eq("organizationId", f.scope.organizationId).eq("eventId", event.eventId),
        )
        .collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code: "CORRELATION_INCOMPLETE", projectId: f.scope.projectId });
    expect(rows[0]!.operationId).toBeUndefined();
    expect((await f.t.run((ctx) => ctx.db.get("companies", f.scope.companyId)))!.name).toBe(
      `Committed-${i}`,
    );
  }
  expect(
    await f.t.run((ctx) =>
      ctx.db
        .query("webhookDeliveries")
        .withIndex("by_endpointId", (q) => q.eq("endpointId", endpoint.endpoint.id))
        .collect(),
    ),
  ).toHaveLength(4);
  expect(warn).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(endpoint.secret);
  warn.mockRestore();
});
it("entrega a outra organização enquanto um destino sem resposta acumula eventos (#810)", async () => {
  const slow = await fixture();
  const other = await fixture(slow.t);
  const { endpoint } = await slow.create();
  const healthy = await other.event((await other.create()).endpoint.id);
  const backlog = [];
  for (let i = 0; i < 5; i++) backlog.push(await slow.event(endpoint.id));
  const args = (d: typeof healthy) => ({ deliveryId: d._id, generation: d.generation });
  const dispatch = (d: typeof healthy) =>
    slow.t.mutation(internal.webhookDelivery.dispatch, args(d));
  for (const d of backlog) await dispatch(d);
  const first = backlog[0]!;
  const second = backlog[1]!;
  const next = backlog[2]!;
  const job = (await slow.inspect(first._id)).workId;
  expect(job).toBeTruthy();
  expect((await slow.inspect(second._id)).workId).toBeTruthy();
  for (const d of backlog.slice(2)) expect((await slow.inspect(d._id)).workId).toBeUndefined();
  await dispatch(first);
  expect((await slow.inspect(first._id)).workId).toBe(job);

  // Mantém os dois POSTs em aberto até a outra organização receber seu evento.
  let bothStarted!: () => void;
  let finish!: (value: { status: number }) => void;
  const started = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  const response = new Promise<{ status: number }>((resolve) => {
    finish = resolve;
  });
  post
    .mockImplementationOnce(() => response)
    .mockImplementationOnce(() => {
      bothStarted();
      return response;
    });
  const pending = Promise.all([slow.run(first._id), slow.run(second._id)]);
  try {
    await started;
    vi.setSystemTime(Date.now() + 14_000);
    await dispatch(healthy);
    expect((await other.inspect(healthy._id)).workId).toBeTruthy();
    await other.run(healthy._id);
    expect(await other.inspect(healthy._id)).toMatchObject({ state: "delivered", attempts: 1 });
    expect(await slow.inspect(next._id)).toMatchObject({
      state: "queued",
      attempts: 0,
      generation: next.generation,
    });
    expect((await slow.inspect(next._id)).recoveries ?? 0).toBe(0);
  } finally {
    finish({ status: 503 });
    await pending;
  }
  expect((await slow.inspect(next._id)).workId).toBeTruthy();
  expect((await slow.inspect(backlog[3]!._id)).workId).toBeTruthy();
  expect((await slow.inspect(backlog[4]!._id)).workId).toBeUndefined();
  await slow.run(next._id);
  expect((await slow.inspect(backlog[4]!._id)).workId).toBeTruthy();
});
it("o reenvio cancela o trabalho pendente e volta a disputar a vaga do destino (#810)", async () => {
  const f = await fixture();
  const { endpoint } = await f.create();
  const d = await f.event(endpoint.id);
  post.mockResolvedValueOnce({ status: 503 });
  await f.run(d._id);
  const retry = await f.inspect(d._id);
  const old = { deliveryId: d._id, generation: retry.generation };
  await f.t.mutation(internal.webhookDelivery.dispatch, old);
  expect((await f.inspect(d._id)).workId).toBeUndefined();
  vi.setSystemTime(retry.nextAttemptAt);
  const first = await f.event(endpoint.id);
  const running = { deliveryId: first._id, generation: first.generation };
  await f.t.mutation(internal.webhookDelivery.dispatch, running);
  await f.t.mutation(internal.webhookDelivery.claim, running);
  await f.t.mutation(internal.webhookDelivery.dispatch, old);
  const job = (await f.inspect(d._id)).workId;
  expect(job).toBeTruthy();

  // Um trabalho anterior à publicação chega ao claim sem reserva, com as duas vagas ocupadas.
  const legacy = await f.event(endpoint.id);
  await f.run(legacy._id);
  expect(await f.inspect(legacy._id)).toMatchObject({ attempts: 0, poolState: "waiting" });
  const cancel = vi.spyOn(pools.webhook, "cancel");
  try {
    const response = await f.rest(
      `/v1/webhook-deliveries/${d._id}/retry`,
      "POST",
      {
        expectedGeneration: retry.generation,
      },
      "retry-pending-job",
    );
    expect(response.status).toBe(200);
    expect(cancel).toHaveBeenCalledWith(expect.anything(), job);
  } finally {
    cancel.mockRestore();
  }
  expect((await f.inspect(legacy._id)).workId).toBeTruthy();
  await f.t.action(internal.webhookWorker.run, old);
  await f.t.mutation(internal.webhookDelivery.dispatch, { ...old, generation: old.generation + 1 });
  expect(await f.inspect(d._id)).toMatchObject({ poolState: "waiting", cycleAttempts: 0 });
  expect(post).toHaveBeenCalledTimes(1);
  await f.run(legacy._id);
  expect((await f.inspect(d._id)).workId).toBeTruthy();
  await f.run(d._id);
  expect(await f.inspect(d._id)).toMatchObject({ state: "delivered", cycleAttempts: 1 });
});
it("recupera uma vaga vencida sem cobrar a espera nem repetir o despacho (#810)", async () => {
  const f = await fixture();
  const { endpoint } = await f.create();
  const deliveries = [];
  for (let i = 0; i < 4; i++) {
    const d = await f.event(endpoint.id);
    const args = { deliveryId: d._id, generation: d.generation };
    deliveries.push(args);
    await f.t.mutation(internal.webhookDelivery.dispatch, args);
  }
  const running = deliveries[0]!;
  const waiting = deliveries[2]!;
  await f.t.mutation(internal.webhookDelivery.claim, running);
  vi.setSystemTime(Date.now() + 120_001);
  await f.t.mutation(internal.webhookDelivery.recover, waiting);
  expect(await f.inspect(waiting.deliveryId)).toMatchObject({
    state: "queued",
    attempts: 0,
    generation: waiting.generation,
  });
  await f.t.mutation(internal.webhookDelivery.recover, running);
  expect(await f.inspect(running.deliveryId)).toMatchObject({ state: "retry_wait", recoveries: 1 });
  const promoted = await f.inspect(waiting.deliveryId);
  expect(promoted.workId).toBeTruthy();
  await f.t.mutation(internal.webhookDelivery.recover, running);
  expect((await f.inspect(waiting.deliveryId)).workId).toBe(promoted.workId);
  expect((await f.inspect(deliveries[3]!.deliveryId)).workId).toBeUndefined();
});
it("does not count a delivery waiting in the pool as a lost answer, only a job that ended without it (#802)", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  const sweep = async () => {
    const current = await f.inspect(d._id);
    vi.setSystemTime(Math.max(Date.now() + 120_001, current.nextAttemptAt + 120_001));
    await f.t.mutation(internal.webhookDelivery.recover, {
      deliveryId: d._id,
      generation: current.generation,
    });
    return f.inspect(d._id);
  };
  await f.t.mutation(internal.webhookDelivery.dispatch, {
    deliveryId: d._id,
    generation: (await f.inspect(d._id)).generation,
  });
  const dispatched = await f.inspect(d._id);
  expect(dispatched.workId).toBeTruthy();
  // The pool has not run the job yet (other receivers hold every slot): it is still pending.
  // Each sweep leaves the next check scheduled: the delivery is never left without a watchdog.
  const pendingChecks = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) =>
          job.name.includes("webhookDelivery:recover") &&
          job.state.kind === "pending" &&
          job.scheduledTime > Date.now() &&
          (job.args[0] as { deliveryId: string }).deliveryId === d._id,
      ),
    );
  for (let i = 0; i < 8; i++) {
    const swept = await sweep();
    expect(swept).toMatchObject({ state: "queued", generation: dispatched.generation });
    expect(swept.recoveries ?? 0).toBe(0);
    expect(await pendingChecks()).toHaveLength(1);
  }
  // A job that ended without claiming the delivery (the action failed before its claim) is
  // lost: that one counts, and the attempt is scheduled again.
  const status = vi.spyOn(pools.webhook, "status").mockResolvedValue({ state: "finished" });
  try {
    expect(await sweep()).toMatchObject({
      state: "retry_wait",
      recoveries: 1,
      code: "DELIVERY_UNCERTAIN",
      generation: dispatched.generation + 1,
    });
  } finally {
    status.mockRestore();
  }
});
describe("a entrega reservada que não chega a sair (#1262)", () => {
  async function interrupted() {
    const f = await fixture();
    const { endpoint } = await f.create();
    const deliveries = [];
    // Two hold the destination's places; the third waits for one.
    for (let i = 0; i < 3; i++) {
      const d = await f.event(endpoint.id);
      await f.t.mutation(internal.webhookDelivery.dispatch, {
        deliveryId: d._id,
        generation: d.generation,
      });
      deliveries.push(d._id);
    }
    const [id, , waiting] = deliveries as [
      Id<"webhookDeliveries">,
      Id<"webhookDeliveries">,
      Id<"webhookDeliveries">,
    ];
    expect((await f.inspect(waiting)).poolState).toBe("waiting");
    const edit = async (active: boolean) => {
      const response = await f.rest(`/v1/webhook-endpoints/${endpoint.id}`, "PATCH", {
        name: "Destino renomeado",
        url: "https://receiver.example.com/webhook",
        events: [...webhookEvents],
        active,
        expectedVersion: endpoint.version,
      });
      expect(response.status).toBe(200);
    };
    const attempts = () =>
      f.t.run((ctx) =>
        ctx.db
          .query("webhookAttempts")
          .withIndex("by_deliveryId", (q) => q.eq("deliveryId", id))
          .collect(),
      );
    const leases = () =>
      f.t.run(async (ctx) =>
        (await ctx.db.query("usageLeases").collect()).filter((lease) => lease.key === id),
      );
    return { ...f, id, waiting, edit, attempts, leases };
  }
  it("destino editado: diz que não saiu, libera a vaga, não gasta tentativa e sai uma vez em seguida", async () => {
    const f = await interrupted();
    const { generation, nextAttemptAt } = await f.inspect(f.id);
    beforeSend.mockImplementationOnce(() => f.edit(true));
    await f.run(f.id);
    expect(post).not.toHaveBeenCalled();
    const stopped = await f.inspect(f.id);
    expect(stopped).toMatchObject({
      state: "retry_wait",
      code: "NOT_SENT",
      generation: generation + 1,
      nextAttemptAt,
      attempts: 1,
      cycleAttempts: 0,
      leaseUntil: 0,
    });
    expect(stopped.recoveries ?? 0).toBe(0);
    expect(await f.attempts()).toMatchObject([
      { number: 1, code: "NOT_SENT", finishedAt: expect.any(Number) },
    ]);
    expect(await f.leases()).toEqual([]);
    expect((await f.inspect(f.waiting)).poolState).toBe("active");

    // Neither the old lease's recovery nor a repeated report changes the new generation.
    const old = { deliveryId: f.id, generation };
    vi.setSystemTime(Date.now() + 60_001);
    await f.t.mutation(internal.webhookDelivery.recover, old);
    await f.t.mutation(internal.webhookDelivery.notSent, { ...old, endpointVersion: 1 });
    expect(await f.inspect(f.id)).toEqual(stopped);

    await f.run(f.waiting);
    await f.run(f.id);
    expect(await f.inspect(f.id)).toMatchObject({
      state: "delivered",
      attempts: 2,
      cycleAttempts: 1,
    });
    expect(post.mock.calls.filter((call) => call[2]["x-fnfe-delivery-id"] === f.id)).toHaveLength(
      1,
    );
  });
  it("destino desligado: pausa na hora, sem resultado incerto nem outra tentativa", async () => {
    const f = await interrupted();
    beforeSend.mockImplementationOnce(() => f.edit(false));
    await f.run(f.id);
    expect(await f.inspect(f.id)).toMatchObject({
      state: "paused",
      code: "ACCESS_REVOKED",
      attempts: 1,
      cycleAttempts: 0,
      leaseUntil: 0,
    });
    expect(await f.attempts()).toMatchObject([
      { code: "NOT_SENT", finishedAt: expect.any(Number) },
    ]);
    expect(await f.leases()).toEqual([]);
    expect((await f.inspect(f.waiting)).poolState).toBe("active");
    expect(post).not.toHaveBeenCalled();
  });
  it("reserva vencida antes do envio: não é incerteza, mas gasta a tentativa, para ter fim", async () => {
    const f = await interrupted();
    beforeSend.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 60_001);
    });
    await f.run(f.id);
    const stopped = await f.inspect(f.id);
    expect(stopped).toMatchObject({ state: "retry_wait", code: "NOT_SENT", cycleAttempts: 1 });
    expect(stopped.recoveries ?? 0).toBe(0);
    expect(stopped.nextAttemptAt).toBeGreaterThan(Date.now());
    expect(post).not.toHaveBeenCalled();
  });
  it("recuperação que chegou antes prevalece: o aviso do worker não muda a geração seguinte", async () => {
    const f = await interrupted();
    const { generation } = await f.inspect(f.id);
    beforeSend.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 60_001);
      await f.t.mutation(internal.webhookDelivery.recover, { deliveryId: f.id, generation });
    });
    await f.run(f.id);
    expect(await f.inspect(f.id)).toMatchObject({
      state: "retry_wait",
      code: "DELIVERY_UNCERTAIN",
      generation: generation + 1,
      recoveries: 1,
      cycleAttempts: 1,
    });
    expect(await f.attempts()).toMatchObject([{ code: "DELIVERY_UNCERTAIN" }]);
    expect(post).not.toHaveBeenCalled();
  });
  it("falha durante a requisição continua falha de rede e gasta a tentativa, nunca NOT_SENT", async () => {
    const f = await interrupted();
    post.mockRejectedValueOnce(new Error("timeout"));
    await f.run(f.id);
    expect(await f.inspect(f.id)).toMatchObject({
      state: "retry_wait",
      code: "NETWORK_ERROR",
      cycleAttempts: 1,
    });
  });
});
it("answers a person of another organization as if the endpoint or delivery did not exist", async () => {
  const f = await fixture();
  const { endpoint } = await f.create();
  const delivery = await f.event(endpoint.id);
  // Ids that exist nowhere: the same kind of document, deleted.
  const gone = await f.t.run(async (ctx) => {
    const e = (await ctx.db.get("webhookEndpoints", endpoint.id))!;
    const d = (await ctx.db.get("webhookDeliveries", delivery._id))!;
    const { _id: _e, _creationTime: _ec, ...endpointFields } = e;
    const { _id: _d, _creationTime: _dc, ...deliveryFields } = d;
    const endpointId = await ctx.db.insert("webhookEndpoints", endpointFields);
    const deliveryId = await ctx.db.insert("webhookDeliveries", deliveryFields);
    await ctx.db.delete("webhookEndpoints", endpointId);
    await ctx.db.delete("webhookDeliveries", deliveryId);
    return { endpointId, deliveryId };
  });
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${randomBytes(32).toString("base64url")}`),
    suffix: crypto.randomUUID(),
  });
  const outsider = await person(f.t, other.organizationId, "owner");
  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => "OK",
      (error: unknown) =>
        error instanceof ConvexError ? (error.data as { code: string }).code : "ERROR",
    );
  type Client = Pick<typeof outsider, "query" | "mutation">;
  const calls = (
    client: Client,
    endpointId: Id<"webhookEndpoints">,
    deliveryId: Id<"webhookDeliveries">,
  ) => [
    client.query(api.webhooks.deliveries, {
      endpointId,
      paginationOpts: { numItems: 5, cursor: null },
    }),
    client.query(api.webhooks.attempts, { deliveryId }),
    client.mutation(api.webhooks.update, {
      endpointId,
      expectedVersion: endpoint.version,
      name: "Destino sintético",
      url: "https://receiver.example.com/webhook",
      events: [...webhookEvents],
      active: false,
    }),
    client.mutation(api.webhooks.rotate, {
      endpointId,
      expectedVersion: endpoint.version,
      overlapMs: 0,
    }),
    client.mutation(api.webhooks.test, { endpointId, key: "outsider-key-1" }),
    client.mutation(api.webhooks.remove, { endpointId, expectedVersion: endpoint.version }),
    client.mutation(api.webhooks.retry, {
      deliveryId,
      expectedGeneration: 0,
      key: "outsider-key-1",
    }),
  ];
  const foreign = await Promise.all(calls(outsider, endpoint.id, delivery._id).map(code));
  const missing = await Promise.all(calls(outsider, gone.endpointId, gone.deliveryId).map(code));
  expect(foreign).toEqual(missing);
  expect(new Set(foreign)).toEqual(new Set(["NOT_FOUND"]));
  // Without a session either: no UNAUTHENTICATED that only an existing id would get.
  const anonymous = await Promise.all(calls(f.t, endpoint.id, delivery._id).map(code));
  expect(new Set(anonymous)).toEqual(new Set(["NOT_FOUND"]));
});
it("recovers a delivery dispatched before the pool job was recorded as before (#802)", async () => {
  const f = await fixture(),
    e = await f.create(),
    d = await f.event(e.endpoint.id);
  const current = await f.inspect(d._id);
  expect(current.workId).toBeUndefined();
  vi.setSystemTime(current.nextAttemptAt + 120_001);
  await f.t.mutation(internal.webhookDelivery.recover, {
    deliveryId: d._id,
    generation: current.generation,
  });
  expect(await f.inspect(d._id)).toMatchObject({
    state: "retry_wait",
    recoveries: 1,
    code: "DELIVERY_UNCERTAIN",
    generation: current.generation + 1,
  });
});

type Rest = Awaited<ReturnType<typeof fixture>>["rest"];
async function errorCode(response: Response) {
  return `${response.status} ${((await response.json()) as { error: { code: string } }).error.code}`;
}
const body = {
  name: "Destino sintético",
  url: "https://receiver.example.com/webhook",
  events: ["document.received", "document.updated"],
};
/** Creates through REST with its own key, so each call is a distinct destination. */
async function created(rest: Rest, companyId: string, key: string = crypto.randomUUID()) {
  const response = await rest("/v1/webhook-endpoints", "POST", { companyId, ...body }, key);
  expect(response.status).toBe(200);
  return (await response.json()).data as {
    endpoint: { id: Id<"webhookEndpoints">; version: number; active: boolean };
    secret: string;
  };
}
/** Copies of a destination written straight to the table: the REST creation is rate limited. */
async function copies(
  f: Awaited<ReturnType<typeof fixture>>,
  from: Id<"webhookEndpoints">,
  count: number,
  active: boolean,
) {
  return f.t.run(async (ctx) => {
    const {
      _id,
      _creationTime,
      idempotencyKey: _key,
      requestHash: _hash,
      ...fields
    } = (await ctx.db.get("webhookEndpoints", from))!;
    const ids: Id<"webhookEndpoints">[] = [];
    for (let n = 0; n < count; n++)
      ids.push(await ctx.db.insert("webhookEndpoints", { ...fields, active }));
    return ids;
  });
}
it("excluir tira o destino da lista e da leitura, preserva o histórico e repetir devolve o mesmo destino", async () => {
  const f = await fixture(),
    e = await f.create(),
    path = `/v1/webhook-endpoints/${e.endpoint.id}`;
  const d = await f.event(e.endpoint.id);
  await f.run(d._id);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await errorCode(await f.rest(`${path}/delete`, "POST", { expectedVersion: 7 }))).toBe(
    "409 ENDPOINT_CHANGED",
  );
  expect(await errorCode(await f.rest(`${path}/delete`, "POST", {}))).toBe("400 INVALID_REQUEST");
  const first = await f.rest(`${path}/delete`, "POST", { expectedVersion: 1 });
  expect(first.status).toBe(200);
  const deleted = (await first.json()).data;
  expect(deleted).toMatchObject({ id: e.endpoint.id, active: false, version: 2 });
  // Repeating, even with the version read before, answers the deleted destination again.
  const again = await f.rest(`${path}/delete`, "POST", { expectedVersion: 1 });
  expect(again.status).toBe(200);
  expect((await again.json()).data).toEqual(deleted);
  const owner = await person(f.t, f.scope.organizationId, "owner");
  expect(
    await owner.mutation(api.webhooks.remove, { endpointId: e.endpoint.id, expectedVersion: 2 }),
  ).toEqual(deleted);
  const list = await f.rest(`/v1/webhook-endpoints?companyId=${f.scope.companyId}`);
  expect((await list.json()).data).toEqual([]);
  expect(await errorCode(await f.rest(path))).toBe("404 NOT_FOUND");
  expect(
    await errorCode(await f.rest(path, "PATCH", { ...body, active: true, expectedVersion: 2 })),
  ).toBe("404 NOT_FOUND");
  expect(
    await errorCode(
      await f.rest(`${path}/rotate-secret`, "POST", { expectedVersion: 2, overlapMs: 0 }),
    ),
  ).toBe("404 NOT_FOUND");
  expect(await errorCode(await f.rest(`${path}/test`, "POST", {}, "after-delete-1"))).toBe(
    "404 NOT_FOUND",
  );
  // The delivery history stays readable; resending it is refused.
  const history = await f.rest(`/v1/webhook-deliveries?endpointId=${e.endpoint.id}`);
  expect((await history.json()).data.items).toMatchObject([{ id: d._id, state: "delivered" }]);
  expect(
    await errorCode(
      await f.rest(
        `/v1/webhook-deliveries/${d._id}/retry`,
        "POST",
        { expectedGeneration: (await f.inspect(d._id)).generation },
        "after-delete-2",
      ),
    ),
  ).toBe("409 OPERATION_CONFLICT");
  const stored = (await f.t.run((ctx) => ctx.db.get("webhookEndpoints", e.endpoint.id)))!;
  expect(stored).toMatchObject({ active: false, secret: "", version: 2 });
  expect(stored.deletedAt).toBeTypeOf("number");
  const audit = await f.t.run((ctx) =>
    ctx.db
      .query("integrationAudit")
      .withIndex("by_projectId", (q) => q.eq("projectId", f.scope.projectId))
      .collect(),
  );
  expect(audit.filter((a) => a.action === "webhook.deleted")).toMatchObject([
    { target: e.endpoint.id },
  ]);
});
it("nenhuma entrega pendente sai depois da exclusão, nem a que já estava em andamento", async () => {
  const f = await fixture(),
    e = await f.create(),
    queued = await f.event(e.endpoint.id),
    running = await f.event(e.endpoint.id);
  const claim = await f.t.mutation(internal.webhookDelivery.claim, {
    deliveryId: running._id,
    generation: running.generation,
  });
  expect(claim).not.toBeNull();
  expect(
    (
      await f.rest(`/v1/webhook-endpoints/${e.endpoint.id}/delete`, "POST", {
        expectedVersion: 1,
      })
    ).status,
  ).toBe(200);
  // The worker checks right before the request: the version changed and the destination is off.
  expect(
    await f.t.query(internal.webhookDelivery.canSend, {
      deliveryId: running._id,
      generation: running.generation,
      endpointVersion: claim!.endpoint.version,
      now: Date.now(),
    }),
  ).toBe(false);
  await f.run(queued._id);
  expect(await f.inspect(queued._id)).toMatchObject({
    state: "paused",
    code: "ACCESS_REVOKED",
    attempts: 0,
  });
  // A new event of the company creates no delivery for the deleted destination.
  await f.t.run((ctx) =>
    emitEvent(ctx, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      logicalKey: "document:synthetic:after-delete",
      type: "document.received",
      resourceType: "document",
      resourceId: "synthetic-document",
      resourceVersion: 1,
    }),
  );
  const deliveries = await f.t.run((ctx) =>
    ctx.db
      .query("webhookDeliveries")
      .withIndex("by_endpointId", (q) => q.eq("endpointId", e.endpoint.id))
      .collect(),
  );
  expect(deliveries).toHaveLength(2);
  expect(post).not.toHaveBeenCalled();
});
it("exclusão nega outra organização, ambiente errado, chave sem escopo e chave sem a empresa", async () => {
  const f = await fixture(),
    e = await f.create(),
    other = await fixture(f.t),
    path = `/v1/webhook-endpoints/${e.endpoint.id}/delete`;
  expect(await errorCode(await other.rest(path, "POST", { expectedVersion: 1 }))).toBe(
    "404 NOT_FOUND",
  );
  expect(
    await errorCode(
      await f.rest(path, "POST", { expectedVersion: 1 }, "test-key-73", "production"),
    ),
  ).toBe("403 ENVIRONMENT_DENIED");
  const key = (await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId)))!;
  await f.t.run((ctx) => ctx.db.patch("apiKeys", key._id, { scopes: ["documents:read"] }));
  expect(await errorCode(await f.rest(path, "POST", { expectedVersion: 1 }))).toBe(
    "403 SCOPE_DENIED",
  );
  await f.t.run((ctx) => ctx.db.patch("apiKeys", key._id, { scopes: key.scopes, companyIds: [] }));
  expect(await errorCode(await f.rest(path, "POST", { expectedVersion: 1 }))).toBe("404 NOT_FOUND");
  const stored = (await f.t.run((ctx) => ctx.db.get("webhookEndpoints", e.endpoint.id)))!;
  expect(stored).toMatchObject({ active: true, version: 1 });
  expect(stored.deletedAt).toBeUndefined();
});
it("o limite de 20 conta só destinos ativos, na criação e na reativação; excluídos não contam", async () => {
  const f = await fixture(),
    first = await created(f.rest, f.scope.companyId);
  // Five inactive destinations come first in the index: the fan-out must still reach the active.
  const inactive = await copies(f, first.endpoint.id, 5, false);
  await copies(f, first.endpoint.id, 18, true);
  const twentieth = await created(f.rest, f.scope.companyId);
  expect(twentieth.endpoint.active).toBe(true);
  const refused = await f.rest(
    "/v1/webhook-endpoints",
    "POST",
    { companyId: f.scope.companyId, ...body },
    "limit-key-0001",
  );
  expect(await errorCode(refused)).toBe("409 ENDPOINT_LIMIT");
  const reactivate = (id: Id<"webhookEndpoints">) =>
    f.rest(`/v1/webhook-endpoints/${id}`, "PATCH", { ...body, active: true, expectedVersion: 1 });
  expect(await errorCode(await reactivate(inactive[0]!))).toBe("409 ENDPOINT_LIMIT");
  await f.t.run((ctx) =>
    emitEvent(ctx, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      logicalKey: "document:synthetic:limit",
      type: "document.received",
      resourceType: "document",
      resourceId: "synthetic-document",
      resourceVersion: 1,
    }),
  );
  const fanned = await f.t.run((ctx) => ctx.db.query("webhookDeliveries").collect());
  expect(fanned).toHaveLength(20);
  // Deleting an active destination frees its place; the listing shows the 24 kept.
  expect(
    (
      await f.rest(`/v1/webhook-endpoints/${twentieth.endpoint.id}/delete`, "POST", {
        expectedVersion: 1,
      })
    ).status,
  ).toBe(200);
  expect((await reactivate(inactive[0]!)).status).toBe(200);
  const list = await f.rest(`/v1/webhook-endpoints?companyId=${f.scope.companyId}`);
  expect((await list.json()).data).toHaveLength(24);
});
it("criação com Idempotency-Key devolve o mesmo destino e segredo, recusa outro pedido e não colide entre projetos", async () => {
  const f = await fixture(),
    other = await fixture(f.t),
    key = "create-key-0001";
  const first = await created(f.rest, f.scope.companyId, key);
  const again = await created(f.rest, f.scope.companyId, key);
  expect(again).toEqual(first);
  // The same request in another order of events is the same request.
  const reordered = await f.rest(
    "/v1/webhook-endpoints",
    "POST",
    { companyId: f.scope.companyId, ...body, events: ["document.updated", "document.received"] },
    key,
  );
  expect((await reordered.json()).data).toEqual(first);
  expect(
    await errorCode(
      await f.rest(
        "/v1/webhook-endpoints",
        "POST",
        { companyId: f.scope.companyId, ...body, name: "Outro destino" },
        key,
      ),
    ),
  ).toBe("409 IDEMPOTENCY_CONFLICT");
  // Another project with the same key creates its own destination.
  const foreign = await created(other.rest, other.scope.companyId, key);
  expect(foreign.endpoint.id).not.toBe(first.endpoint.id);
  expect(foreign.secret).not.toBe(first.secret);
  const ours = await f.t.run((ctx) =>
    ctx.db
      .query("webhookEndpoints")
      .withIndex("by_projectId_and_idempotencyKey", (q) => q.eq("projectId", f.scope.projectId))
      .collect(),
  );
  expect(ours).toHaveLength(1);
  // Without a key, every creation is a new destination.
  const a = await created(f.rest, f.scope.companyId, "");
  const b = await created(f.rest, f.scope.companyId, "");
  expect(a.endpoint.id).not.toBe(b.endpoint.id);
  // The repetition rechecks the current access before answering.
  const scopes = (await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId)))!.scopes;
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["documents:read"] }));
  expect(
    await errorCode(
      await f.rest("/v1/webhook-endpoints", "POST", { companyId: f.scope.companyId, ...body }, key),
    ),
  ).toBe("403 SCOPE_DENIED");
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes }));
  // After a rotation the creation's secret is gone: the repetition does not reveal the new one.
  expect(
    (
      await f.rest(`/v1/webhook-endpoints/${first.endpoint.id}/rotate-secret`, "POST", {
        expectedVersion: 1,
        overlapMs: 0,
      })
    ).status,
  ).toBe(200);
  expect(
    await errorCode(
      await f.rest("/v1/webhook-endpoints", "POST", { companyId: f.scope.companyId, ...body }, key),
    ),
  ).toBe("409 ENDPOINT_CHANGED");
});
it("SDK: resposta perdida do cadastro com chave é repetida sem outro destino; sem chave, não se repete (#1145)", async () => {
  const f = await fixture();
  const rows = () => f.t.run((ctx) => ctx.db.query("webhookEndpoints").collect());
  let requests = 0;
  // The server accepts the first request of each call; the gateway loses its answer.
  const sdk = () => {
    let lost = false;
    return new FreecorpsClient({
      baseUrl: "http://localhost",
      apiKey: f.secret,
      environment: "sandbox",
      fetch: async (input, init) => {
        requests++;
        const response = await f.t.fetch(new URL(input as URL).pathname, init);
        if (lost) return response;
        lost = true;
        expect(response.status).toBe(200);
        return new Response("Bad Gateway", { status: 502, headers: { "Retry-After": "0" } });
      },
    });
  };
  const input = {
    companyId: f.scope.companyId,
    ...body,
    events: ["document.received" as const],
  };
  const creating = sdk().webhooks.createEndpoint(input, { idempotencyKey: "sdk-key-0001" });
  // The clock stays fixed (`interval: 0` advances 0 ms): only the zero-delay timer of the retry runs.
  await vi.waitFor(() => expect(requests).toBe(2), { interval: 0, timeout: 5_000 });
  const { data } = await creating;
  expect(requests).toBe(2);
  expect((await rows()).map((row) => row._id)).toEqual([data.endpoint.id]);
  await expect(sdk().webhooks.createEndpoint(input)).rejects.toMatchObject({
    status: 502,
    retryable: false,
  });
  expect(requests).toBe(3);
  expect(await rows()).toHaveLength(2);
});
it("REST: a empresa arquivada responde à criação repetida, recusa destino novo e religar, e deixa editar e desligar (#1040)", async () => {
  const f = await fixture(),
    other = await fixture(f.t),
    key = "archived-key-01";
  const first = await created(f.rest, f.scope.companyId, key);
  const [off] = await copies(f, first.endpoint.id, 1, false);
  const [stale] = await copies(f, first.endpoint.id, 1, true);
  await f.t.run((ctx) => ctx.db.patch("webhookEndpoints", stale!, { grantEpoch: 7 }));
  const edit = (id: Id<"webhookEndpoints">, expectedVersion: number, active: boolean, by = f) =>
    by.rest(`/v1/webhook-endpoints/${id}`, "PATCH", { ...body, active, expectedVersion });
  const create = (idempotencyKey: string, by = f, name = body.name) =>
    by.rest(
      "/v1/webhook-endpoints",
      "POST",
      { companyId: f.scope.companyId, ...body, name },
      idempotencyKey,
    );
  await archiveCompany(f.t, f.scope.companyId);
  const rows = () => f.t.run((ctx) => ctx.db.query("webhookEndpoints").collect());
  const before = await rows();
  // Another organization's key learns nothing; without the scope, the scope is what is missing.
  expect(await errorCode(await create("foreign-key-01", other))).toBe("404 NOT_FOUND");
  expect(await errorCode(await edit(off!, 1, true, other))).toBe("404 NOT_FOUND");
  const { scopes } = (await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId)))!;
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["documents:read"] }));
  expect(await errorCode(await create("archived-key-02"))).toBe("403 SCOPE_DENIED");
  expect(await errorCode(await edit(off!, 1, true))).toBe("403 SCOPE_DENIED");
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes }));

  expect(await created(f.rest, f.scope.companyId, key)).toEqual(first);
  expect(await errorCode(await create(key, f, "Outro destino"))).toBe("409 IDEMPOTENCY_CONFLICT");
  expect(await errorCode(await create("archived-key-02"))).toBe("409 COMPANY_ARCHIVED");
  expect(await errorCode(await edit(off!, 1, true))).toBe("409 COMPANY_ARCHIVED");
  // Saved under an old grant: `active` in storage, but saving is what would make it deliver.
  expect(await errorCode(await edit(stale!, 1, true))).toBe("409 COMPANY_ARCHIVED");
  // Another event would start deliveries this destination never made.
  const another = await f.rest(`/v1/webhook-endpoints/${first.endpoint.id}`, "PATCH", {
    ...body,
    events: [...body.events, "import.completed"],
    active: true,
    expectedVersion: 1,
  });
  expect(await errorCode(another)).toBe("409 COMPANY_ARCHIVED");
  expect(await rows()).toEqual(before);
  expect((await edit(first.endpoint.id, 1, true)).status).toBe(200);
  expect((await edit(first.endpoint.id, 2, false)).status).toBe(200);
  expect(await errorCode(await edit(first.endpoint.id, 3, true))).toBe("409 COMPANY_ARCHIVED");
  expect((await edit(stale!, 1, false)).status).toBe(200);
});
it("a métrica de webhook do monitor vê o destino ativo mesmo atrás de muitos desativados", async () => {
  const f = await fixture(),
    old = await created(f.rest, f.scope.companyId);
  await copies(f, old.endpoint.id, 25, false);
  await f.t.run((ctx) => ctx.db.patch("webhookEndpoints", old.endpoint.id, { active: false }));
  const recent = await created(f.rest, f.scope.companyId);
  const stuck = await f.event(recent.endpoint.id);
  const metrics = await f.t.run((ctx) =>
    operationalMetrics(
      ctx,
      {
        organizationId: f.scope.organizationId,
        projectId: f.scope.projectId,
        companyId: f.scope.companyId,
        environment: "sandbox",
        thresholds: defaultThresholds,
      } as Parameters<typeof operationalMetrics>[1],
      Date.now() + 60_000,
    ),
  );
  expect(metrics.find((m) => m.kind === "webhook")).toMatchObject({
    target: stuck._id,
    value: 60_000,
    capped: false,
  });
});
it("cadastrar destino ou trocar o endereço pelo Painel pede login recente; por chave de API, não", async () => {
  const f = await fixture();
  const { user, client } = await signedIn(f.t, { sessionExpiresAt: Date.now() + 3600_000 });
  await membership(f.t, f.scope.organizationId, user, "owner");
  const input = {
    name: "Destino sintético",
    url: "https://receiver.example.com/webhook",
    events: ["document.received" as const],
  };
  const where = {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  vi.setSystemTime(Date.now() + 16 * 60_000);
  await expect(client.mutation(api.webhooks.create, { ...where, ...input })).rejects.toThrow(
    "RECENT_LOGIN_REQUIRED",
  );
  expect(await client.query(api.webhooks.list, where)).toEqual([]);
  const { endpoint } = await f.create();
  const edit = { ...input, endpointId: endpoint.id, active: true };
  const moved = "https://other.example.com/webhook";
  await expect(
    client.mutation(api.webhooks.update, { ...edit, url: moved, expectedVersion: 1 }),
  ).rejects.toThrow("RECENT_LOGIN_REQUIRED");
  // The same address, or turning the destination off, needs nothing more.
  await client.mutation(api.webhooks.update, { ...edit, name: "Outro nome", expectedVersion: 1 });
  await client.mutation(api.webhooks.update, {
    ...edit,
    name: "Outro nome",
    active: false,
    expectedVersion: 2,
  });
  const patched = await f.rest(`/v1/webhook-endpoints/${endpoint.id}`, "PATCH", {
    ...input,
    url: "https://third.example.com/webhook",
    active: true,
    expectedVersion: 3,
  });
  expect(patched.status).toBe(200);
  const again = await loginAgain(f.t, user._id);
  await again.mutation(api.webhooks.create, { ...where, ...input });
  expect(
    await again.mutation(api.webhooks.update, { ...edit, url: moved, expectedVersion: 4 }),
  ).toMatchObject({ url: moved });
});
it("rotacionar o segredo pelo Painel pede login recente e, recusado, não troca nada; por chave de API, não pede (#1149)", async () => {
  const f = await fixture();
  const { user, client } = await signedIn(f.t, { sessionExpiresAt: Date.now() + 3600_000 });
  await membership(f.t, f.scope.organizationId, user, "owner");
  const { endpoint } = await f.create();
  const row = () => f.t.run((ctx) => ctx.db.get("webhookEndpoints", endpoint.id));
  const trail = () => f.t.run((ctx) => ctx.db.query("organizationAudit").collect());
  const rotation = { endpointId: endpoint.id, expectedVersion: 1, overlapMs: 0 };
  vi.setSystemTime(Date.now() + 16 * 60_000);
  const before = { row: await row(), trail: await trail() };
  await expect(client.mutation(api.webhooks.rotate, rotation)).rejects.toThrow(
    "RECENT_LOGIN_REQUIRED",
  );
  expect({ row: await row(), trail: await trail() }).toEqual(before);
  const byKey = await f.rest(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`, "POST", {
    expectedVersion: 1,
    overlapMs: 0,
  });
  expect(byKey.status).toBe(200);
  const again = await loginAgain(f.t, user._id);
  const rotated = await again.mutation(api.webhooks.rotate, { ...rotation, expectedVersion: 2 });
  expect(rotated.endpoint).toMatchObject({ secretVersion: 3, version: 3 });
  // Without the role, a recent login adds nothing.
  const viewer = await signedIn(f.t);
  await membership(f.t, f.scope.organizationId, viewer.user, "viewer");
  await expect(
    viewer.client.mutation(api.webhooks.rotate, { ...rotation, expectedVersion: 3 }),
  ).rejects.toThrow("ACCESS_DENIED");
});
