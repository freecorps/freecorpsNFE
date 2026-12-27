import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { parseRequest } from "../../packages/contracts/src/external";
import { internal } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { jsonAnswer } from "./lib/externalHttp";
import { publicError } from "./lib/publicErrors";
import { platformTest } from "../../tests/helpers/platform";
import { transactionLedger } from "../../tests/helpers/transactionLedger";
import { signApiRequest } from "../auth-transport";

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const [k, v] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5200",
    CONVEX_SITE_URL: "http://127.0.0.1:3259",
    BETTER_AUTH_SECRET: "synthetic-transport-secret-offline",
    FNFE_WEBHOOK_MASTER_KEY: "ab".repeat(32),
  }))
    vi.stubEnv(k, v);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function fixture() {
  const t = platformTest();
  const secret = `fnfe_${"a".repeat(43)}`;
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(secret),
    suffix: crypto.randomUUID(),
  });
  const call = async (
    path: string,
    init: { method?: string; body?: BodyInit; headers?: Record<string, string> } = {},
    auth = true,
  ) => {
    const response = await t.fetch(path, {
      ...init,
      headers: {
        ...(auth ? { Authorization: `Bearer ${secret}` } : {}),
        "X-Environment": "sandbox",
        "Idempotency-Key": "synthetic-transport",
        "X-Request-Id": "caller-chosen",
        ...init.headers,
      },
    });
    const body = await response.json();
    // Every answer carries the server reference, in the body and in the header.
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get("X-Request-Id")).toBe(body.requestId);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    return { status: response.status, body };
  };
  return { t, scope, call };
}

it("recusa chave ausente ou malformada antes de ler o corpo", async () => {
  const f = await fixture();
  for (const headers of [{}, { Authorization: "Bearer fnfe_curta" }] as Record<string, string>[]) {
    const result = await f.call(
      "/v1/imports",
      { method: "POST", headers, body: "{não é json" },
      false,
    );
    expect(result.status).toBe(401);
    expect(result.body.error).toEqual({
      code: "INVALID_API_KEY",
      message: "Chave ausente, inválida ou expirada.",
      retryable: false,
    });
  }
});

it("limita o corpo JSON por rota e recusa UTF-8 inválido e JSON malformado", async () => {
  const f = await fixture();
  const post = (path: string, body: BodyInit) =>
    f.call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const files = (size: number) =>
    JSON.stringify({ companyId: f.scope.companyId, files: [], pad: "x".repeat(size) });
  // Above the default 16 KiB: not a valid request.
  expect((await post("/v1/imports", files(16_384))).body.error.code).toBe("INVALID_REQUEST");
  // Routes with a tighter limit answer 413, as before.
  const webhook = await post(
    "/v1/webhook-endpoints",
    JSON.stringify({ companyId: f.scope.companyId, pad: "x".repeat(8192) }),
  );
  expect([webhook.status, webhook.body.error.code]).toEqual([413, "FILE_TOO_LARGE"]);
  const reprocess = await post(
    `/v1/documents/${"d".repeat(32)}/reprocess?companyId=${f.scope.companyId}`,
    JSON.stringify({ pad: "x".repeat(1024) }),
  );
  expect([reprocess.status, reprocess.body.error.code]).toEqual([413, "FILE_TOO_LARGE"]);
  for (const body of [new Uint8Array([0x7b, 0xff, 0x7d]), "{", "[1,"]) {
    const result = await post("/v1/imports", body);
    expect([result.status, result.body.error.code]).toEqual([400, "INVALID_REQUEST"]);
  }
  // The contract refuses unknown fields before the domain runs.
  const extra = await post(
    "/v1/operations/x/pause",
    JSON.stringify({ expectedGeneration: 1, x: 1 }),
  );
  expect([extra.status, extra.body.error.code]).toEqual([400, "INVALID_REQUEST"]);
});

it("o domínio recebe a entrada interpretada e nomeia o que não encontrou", async () => {
  const f = await fixture();
  const pause = await f.call(`/v1/operations/${"o".repeat(32)}/pause`, {
    method: "POST",
    body: JSON.stringify({ expectedGeneration: 0 }),
  });
  expect(pause.status).toBe(404);
  expect(pause.body.error).toEqual({
    code: "NOT_FOUND",
    message: "Operação não encontrada.",
    retryable: false,
  });
  // A company the key does not hold: its own, without the scope, has a `reason` of its own (#1157).
  const document = await f.call(`/v1/documents/${"d".repeat(32)}?companyId=${"c".repeat(32)}`);
  expect(document.body.error).toMatchObject({
    code: "NOT_FOUND",
    message: "Documento não encontrado.",
  });
});

it("valida o resultado estruturado contra o contrato antes de serializar", async () => {
  const route = parseRequest("GET", new URL("https://api.test/v1/operations/op1"), {})!;
  const operation = {
    id: "op1",
    state: "running",
    generation: 2,
    attempts: 1,
    nextAttemptAt: null,
    code: null,
    result: null,
    uncertain: false,
  };
  const ok = jsonAnswer(route, { data: operation }, "request-0");
  expect(ok).not.toBeInstanceOf(Response);
  if (ok instanceof Response) return;
  // The telemetry reference comes from the structured result, not from re-reading the body.
  expect(ok.operationId).toBe("op1");
  expect(ok.response.status).toBe(200);
  expect(await ok.response.json()).toEqual({ data: operation, requestId: "request-0" });
  // A malformed DTO or an undeclared status never reaches the wire.
  for (const result of [
    { data: { ...operation, extra: true } },
    { data: operation, status: 202 },
  ]) {
    const answer = jsonAnswer(route, result, "request-1");
    const response = answer instanceof Response ? answer : answer.response;
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "UNAVAILABLE", retryable: true },
      requestId: "request-1",
    });
  }
  // Outside the contract there is no JSON success to give.
  const unmatched = jsonAnswer(null, { data: {} }, "request-2");
  expect((unmatched instanceof Response ? unmatched : unmatched.response).status).toBe(503);
});

it("mapeia erros de domínio para o vocabulário público sem copiar texto livre", () => {
  expect(publicError(new ConvexError({ code: "IDEMPOTENCY_CONFLICT" })).status).toBe(409);
  expect(publicError(new ConvexError({ code: "NOT_FOUND" }), "Empresa não encontrada.")).toEqual({
    status: 404,
    error: { code: "NOT_FOUND", message: "Empresa não encontrada.", retryable: false },
  });
  expect(publicError(new ConvexError({ code: "QUOTA_EXCEEDED" })).error).toMatchObject({
    code: "RATE_LIMITED",
    retryable: false,
  });
  expect(publicError(new ConvexError({ code: "REFERENCE_VERSION_UNAVAILABLE" }))).toEqual({
    status: 404,
    error: {
      code: "NOT_FOUND",
      message: "Versão de referência não encontrada.",
      retryable: false,
    },
  });
  const field = publicError(
    new ConvexError({ code: "ISSUANCE_FIELD_INVALID", field: "taker.document" }),
  );
  expect(field.error.field).toBe("taker.document");
  expect(
    publicError(new ConvexError({ code: "ISSUANCE_FIELD_INVALID", field: "<script>" })).error,
  ).not.toHaveProperty("field");
  // Only a cause of the contract reaches the wire, with its own message (#660).
  expect(
    publicError(new ConvexError({ code: "INVALID_REQUEST", reason: "BODY_TOO_LARGE" })).error,
  ).toEqual({
    code: "INVALID_REQUEST",
    message: "O corpo JSON passa do limite da rota: 16 KiB, ou 256 KiB na emissão de NF-e.",
    retryable: false,
    reason: "BODY_TOO_LARGE",
  });
  expect(
    publicError(new ConvexError({ code: "INVALID_REQUEST", reason: "renderer" })).error,
  ).not.toHaveProperty("reason");
  for (const error of [
    new Error("segredo interno"),
    new ConvexError({ code: "ACCESS_DENIED", message: "segredo interno" }),
  ]) {
    const result = publicError(error);
    expect(result).toMatchObject({ status: 503, error: { code: "UNAVAILABLE", retryable: true } });
    expect(JSON.stringify(result)).not.toContain("segredo");
  }
});

/** Calls through the public address, as in the installation: the Worker signs the client IP. */
async function throughWorker(path: string, ip = "203.0.113.7") {
  const proxySecret = "c".repeat(64);
  vi.stubEnv("APP_ENV", "validation");
  vi.stubEnv("SITE_URL", "https://freecorpsnfe-validation.freecorps.workers.dev");
  vi.stubEnv("EMAIL_MODE", "disabled");
  vi.stubEnv("AUTH_PROXY_MODE", "signed");
  vi.stubEnv("AUTH_PROXY_SECRET", proxySecret);
  return signApiRequest(
    { method: "GET", url: `https://backend.example.invalid${path}` },
    ip,
    proxySecret,
  );
}

it("uma leitura autenticada escreve só o rate limit e a telemetria, e a consulta de operação não escreve", async () => {
  const f = await fixture();
  const { operationId } = await f.t.mutation(internal.operations.reserve, {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    keyHash: await hashApiKey(`fnfe_${"a".repeat(43)}`),
    key: "polling",
    request: "{}",
    task: {
      name: "proof.import",
      workload: "import",
      scope: "documents:import",
      executor: "testing/operationTransport:execute",
      reconciler: "testing/operationTransport:reconcile",
      checkpoint: "testing/operationProof:checkpoint",
    },
  });
  const path = `/v1/operations/${operationId}`;
  const signed = await throughWorker(path);
  const ledger = transactionLedger(f.t);
  let transactions;
  try {
    const result = await f.call(path, { headers: signed });
    expect([result.status, result.body.data.id]).toEqual([200, operationId]);
    transactions = await ledger.finish(f.t);
  } finally {
    ledger.stop();
  }
  const writers = transactions
    .filter((tx) => tx.writes.some((w) => !w.rolledBack))
    .map((tx) => (tx.component === "" ? tx.functions[0] : `component:${tx.component}`));
  // One write besides the rate limit: the access record and the audit row, together.
  expect(writers).toEqual(["component:rateLimiter", "observability:recordRequest"]);
  expect(transactions.some((tx) => tx.functions[0] === "operationRest:read")).toBe(true);
  expect(transactions.some((tx) => tx.functions[0]?.startsWith("operationRest:control"))).toBe(
    false,
  );
  const [audit, access] = await f.t.run(async (ctx) => [
    await ctx.db.query("operationalAudit").collect(),
    await ctx.db.query("accessRecords").collect(),
  ]);
  expect(audit.filter((row) => row.action === "http.getOperation")).toMatchObject([
    { actor: `key:${f.scope.keyId}`, target: operationId, operationId, status: 200 },
  ]);
  expect(access).toMatchObject([{ actor: `key:${f.scope.keyId}`, ip: "203.0.113.7" }]);
});

it("recusa da rota e limite de chamadas guardam o registro de acesso; só a recusa da rota audita", async () => {
  // The key's budget refills one call a second: on the real clock, calls slowed by load never
  // reach the refusal (#1234).
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(Date.UTC(2026, 11, 13, 12, 0, 10));
  const f = await fixture();
  const records = () =>
    f.t.run(async (ctx) => ({
      access: await ctx.db.query("accessRecords").collect(),
      audit: (await ctx.db.query("operationalAudit").collect()).filter((row) =>
        row.action.startsWith("http."),
      ),
    }));
  const missing = `/v1/operations/${"o".repeat(32)}`;
  const refused = await f.call(missing, { headers: await throughWorker(missing, "203.0.113.8") });
  expect([refused.status, refused.body.error.code]).toEqual([404, "NOT_FOUND"]);
  let seen = await records();
  expect(seen.access).toMatchObject([{ actor: `key:${f.scope.keyId}`, ip: "203.0.113.8" }]);
  expect(seen.audit).toMatchObject([
    { action: "http.getOperation", actor: `key:${f.scope.keyId}`, status: 404 },
  ]);
  // Spend the key's budget of 60 calls a minute from another address.
  const other = await throughWorker(missing, "203.0.113.9");
  let limited = false;
  for (let call = 0; call < 61 && !limited; call++)
    limited = (await f.call(missing, { headers: other })).status === 429;
  expect(limited).toBe(true);
  // A refused call from a new address still leaves its access record.
  const late = await f.call(missing, { headers: await throughWorker(missing, "203.0.113.10") });
  expect([late.status, late.body.error.code]).toEqual([429, "RATE_LIMITED"]);
  seen = await records();
  expect(seen.access.map((row) => row.ip).sort()).toEqual([
    "203.0.113.10",
    "203.0.113.8",
    "203.0.113.9",
  ]);
  // The refusals are never audited as requests: only the sampled diagnostic.
  expect(seen.audit.filter((row) => row.status === 429).map((row) => row.action)).toEqual([
    "http.rateLimited",
  ]);
  // A key revoked while its call ran: the access stays recorded, the request is not audited.
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: 1 }));
  await f.t.mutation(internal.observability.recordRequest, {
    keyId: f.scope.keyId,
    organizationId: f.scope.organizationId,
    ip: "203.0.113.11",
    requestId: crypto.randomUUID(),
    route: "getOperation",
    status: 401,
    durationMs: 1,
    read: true,
  });
  const after = await records();
  expect(after.access.map((row) => row.ip)).toContain("203.0.113.11");
  expect(after.audit).toHaveLength(seen.audit.length);
});

const totalsOf = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.t.run(async (ctx) => ({
    totals: await ctx.db.query("restReadTotals").collect(),
    audit: (await ctx.db.query("operationalAudit").collect()).filter((row) =>
      row.action.startsWith("http."),
    ),
    access: await ctx.db.query("accessRecords").collect(),
  }));

it("leitura de sucesso sem referência só soma por chave, rota e minuto; o registro de acesso continua (#641)", async () => {
  const f = await fixture();
  const path = "/v1/capabilities";
  for (let call = 0; call < 3; call++) {
    const result = await f.call(path, { headers: await throughWorker(path) });
    expect(result.status).toBe(200);
  }
  const seen = await totalsOf(f);
  // No row of its own: the reads are only summed.
  expect(seen.audit).toEqual([]);
  expect(seen.totals.reduce((sum, row) => sum + row.count, 0)).toBe(3);
  for (const row of seen.totals) {
    expect(row).toMatchObject({
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      environment: "sandbox",
      keyId: f.scope.keyId,
      route: "getCapabilities",
    });
    expect(row.minute % 60_000).toBe(0);
    expect(row.maxDurationMs).toBeLessThanOrEqual(row.durationMs);
    expect(row.expiresAt).toBe(row.minute + 30 * 86_400_000);
  }
  // Marco Civil: the access record of the key and the signed address, as before.
  expect(seen.access).toMatchObject([{ actor: `key:${f.scope.keyId}`, ip: "203.0.113.7" }]);
});

it("erro, resposta com operationId ou eventId e escrita sem referência geram linha; leitura de sucesso não (#641)", async () => {
  const f = await fixture();
  const base = {
    keyId: f.scope.keyId,
    organizationId: f.scope.organizationId,
    ip: "203.0.113.20",
    durationMs: 5,
  };
  const record = (fields: {
    route: string;
    status: number;
    read: boolean;
    operationId?: string;
    eventId?: string;
  }) =>
    f.t.mutation(internal.observability.recordRequest, {
      ...base,
      requestId: crypto.randomUUID(),
      ...fields,
    });
  await record({ route: "getDocument", status: 404, read: true });
  await record({ route: "getOperation", status: 200, read: true, operationId: "fora-do-escopo" });
  await record({ route: "listWebhookDeliveries", status: 200, read: true, eventId: "evt_x" });
  await record({ route: "createWebhookEndpoint", status: 201, read: false });
  await record({ route: "listDocuments", status: 200, read: true });
  const seen = await totalsOf(f);
  expect(seen.audit).toHaveLength(4);
  expect(seen.audit.map((row) => [row.action, row.status])).toEqual(
    expect.arrayContaining([
      ["http.createWebhookEndpoint", 201],
      ["http.getDocument", 404],
      ["http.getOperation", 200],
      ["http.listWebhookDeliveries", 200],
    ]),
  );
  // A reference outside the key's scope still gives the row, without linking it.
  expect(seen.audit.find((row) => row.action === "http.getOperation")?.operationId).toBeUndefined();
  expect(seen.totals.map((row) => [row.route, row.count])).toEqual([["listDocuments", 1]]);
  expect(seen.access).toMatchObject([{ actor: `key:${f.scope.keyId}`, ip: "203.0.113.20" }]);
  // A key revoked during the call: access recorded, nothing summed.
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: 1 }));
  await record({ route: "listDocuments", status: 200, read: true });
  expect((await totalsOf(f)).totals.map((row) => row.count)).toEqual([1]);
});

it("leituras concorrentes da mesma chave somam sem perder nenhuma, em até oito documentos por minuto (#641)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 13, 12, 0, 10));
  const f = await fixture();
  try {
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        f.t.mutation(internal.observability.recordRequest, {
          keyId: f.scope.keyId,
          organizationId: f.scope.organizationId,
          requestId: crypto.randomUUID(),
          route: "getCapabilities",
          status: 200,
          durationMs: i,
          read: true,
        }),
      ),
    );
  } finally {
    vi.useRealTimers();
  }
  const { totals } = await totalsOf(f);
  expect(totals.reduce((sum, row) => sum + row.count, 0)).toBe(40);
  expect(totals.reduce((sum, row) => sum + row.durationMs, 0)).toBe((39 * 40) / 2);
  expect(Math.max(...totals.map((row) => row.maxDurationMs))).toBe(39);
  expect(new Set(totals.map((row) => row.minute))).toEqual(new Set([Date.UTC(2026, 11, 13, 12)]));
  // One document per lane at most.
  expect(totals.length).toBeLessThanOrEqual(8);
  expect(new Set(totals.map((row) => row.lane)).size).toBe(totals.length);
});

it("conflito persistente no total não apaga o registro de acesso (#641)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 13, 12, 0, 10));
  try {
    const f = await fixture();
    const minute = Date.UTC(2026, 11, 13, 12);
    // Two documents in every lane: the total's `.unique()` throws, as a conflict that exhausts its
    // retries would, and the whole `recordRequest` transaction is rolled back.
    await f.t.run(async (ctx) => {
      for (let lane = 0; lane < 8; lane++)
        for (let copy = 0; copy < 2; copy++)
          await ctx.db.insert("restReadTotals", {
            organizationId: f.scope.organizationId,
            projectId: f.scope.projectId,
            environment: "sandbox",
            keyId: f.scope.keyId,
            route: "getCapabilities",
            minute,
            lane,
            count: 1,
            durationMs: 1,
            maxDurationMs: 1,
            expiresAt: minute + 30 * 86_400_000,
          });
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const path = "/v1/capabilities";
    const result = await f.call(path, { headers: await throughWorker(path, "203.0.113.30") });
    expect(result.status).toBe(200);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)).type)).toEqual([
      "telemetry_unavailable",
    ]);
    const seen = await totalsOf(f);
    expect(seen.totals.reduce((sum, row) => sum + row.count, 0)).toBe(16);
    expect(seen.access).toMatchObject([{ actor: `key:${f.scope.keyId}`, ip: "203.0.113.30" }]);
  } finally {
    vi.useRealTimers();
  }
});
