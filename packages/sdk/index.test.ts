import { createHash } from "node:crypto";
import { describe, it, expect, vi, afterEach, beforeEach } from "vite-plus/test";
import { FreecorpsClient, FreecorpsError, stripeIssuanceKey } from "./src/index";
import { routes, exactDecimal, parseRequest } from "../contracts/src/external";
import {
  openApi,
  compatibilityFailures,
  contractGateFailures,
  publishedBaseline,
} from "../../scripts/lib/external-contract.mjs";

const requestId = "request-test";

it("usa a chave da primeira emissão do Stripe e recusa eventos, tentativas e IDs longos", () => {
  expect(stripeIssuanceKey("in_1")).toBe("stripe:in_1");
  expect(stripeIssuanceKey("cs_test_Exemplo")).toBe("stripe:cs_test_Exemplo");
  expect(stripeIssuanceKey("in_" + "a".repeat(118))).toHaveLength(128);
  for (const id of [
    "evt_1",
    "pi_1",
    "ch_1",
    "sub_1",
    "in_",
    "in_1:1",
    "cs_1 ",
    "in_" + "a".repeat(119),
  ])
    expect(() => stripeIssuanceKey(id)).toThrow(TypeError);
});
const reserved = { data: { importId: "import", fileIds: ["file"], reused: true }, requestId };
const input = {
  path: {},
  query: {},
  body: { companyId: "company", files: [{ name: "test.xml", size: 1, sha256: "a".repeat(64) }] },
};
const client = (send: typeof fetch, options = {}) =>
  new FreecorpsClient({
    baseUrl: "https://example.invalid",
    apiKey: "synthetic",
    environment: "sandbox",
    fetch: send,
    ...options,
  });
afterEach(() => vi.useRealTimers());
it("rejects an overflowing timeout before any request", () => {
  const send = vi.fn();
  expect(() => client(send, { timeoutMs: 2_147_483_648 })).toThrow();
  expect(send).not.toHaveBeenCalled();
});
it("retries a safe read after HTTP 503 without a JSON envelope", async () => {
  const response = { data: { id: "import", createdAt: 1, files: [] }, requestId };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response("<html>Unavailable</html>", {
        status: 503,
        headers: { "Retry-After": "0" },
      }),
    )
    .mockResolvedValueOnce(Response.json(response));
  await expect(
    client(send).call("getImport", { path: { importId: "import" }, query: {}, body: {} }),
  ).resolves.toEqual(response);
  expect(send).toHaveBeenCalledTimes(2);
});
it("does not advertise HTTP retries for secret creation or one-use uploads", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json(
        { error: { code: "UNAVAILABLE", message: "Unavailable", retryable: true }, requestId },
        { status: 503 },
      ),
    );
  const sdk = client(send);
  await expect(
    sdk.call("createWebhookEndpoint", {
      path: {},
      query: {},
      body: {
        companyId: "company",
        name: "Endpoint",
        url: "https://example.invalid",
        events: ["document.received"],
      },
    }),
  ).rejects.toMatchObject({ code: "UNAVAILABLE", status: 503, requestId, retryable: false });
  await expect(
    sdk.upload(
      { url: "https://example.invalid/v1/import-upload", token: "synthetic" },
      new Uint8Array(),
    ),
  ).rejects.toMatchObject({ code: "UNAVAILABLE", status: 503, requestId, retryable: false });
  expect(send).toHaveBeenCalledTimes(2);
});
it("honors an explicit refusal to retry even on a transient HTTP status", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json(
        { error: { code: "UNAVAILABLE", message: "Unavailable", retryable: false }, requestId },
        { status: 503 },
      ),
    );
  await expect(
    client(send).call("getImport", { path: { importId: "import" }, query: {}, body: {} }),
  ).rejects.toMatchObject({ code: "UNAVAILABLE", retryable: false });
  expect(send).toHaveBeenCalledTimes(1);
});
it("keeps malformed success and permanent non-JSON errors non-retryable", async () => {
  for (const status of [200, 403]) {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response("not-json", { status }));
    await expect(
      client(send).call("getImport", { path: { importId: "import" }, query: {}, body: {} }),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE", status, retryable: false });
    expect(send).toHaveBeenCalledTimes(1);
  }
});
it("retries an uncertain idempotent reservation with identical key and bytes", async () => {
  const calls: RequestInit[] = [];
  const send: typeof fetch = async (_url, init) => {
    calls.push(init!);
    if (calls.length === 1) throw new Error("response lost");
    return Response.json(reserved);
  };
  expect(
    await client(send).call("reserveImport", input, { idempotencyKey: "stable-intent" }),
  ).toEqual(reserved);
  expect(calls).toHaveLength(2);
  expect(calls[1]!.body).toBe(calls[0]!.body);
  expect(calls[1]!.headers).toEqual(calls[0]!.headers);
});
it("never repeats secret creation or upload after transport failure", async () => {
  const send = vi.fn<typeof fetch>().mockRejectedValue(new Error("lost"));
  await expect(
    client(send).call("createWebhookEndpoint", {
      path: {},
      query: {},
      body: {
        companyId: "company",
        name: "Endpoint",
        url: "https://example.invalid",
        events: ["document.received"],
      },
    }),
  ).rejects.toMatchObject({ code: "NETWORK_ERROR", retryable: false });
  expect(send).toHaveBeenCalledTimes(1);
  await expect(
    client(send).upload(
      { url: "https://attacker.invalid/v1/import-upload", token: "secret" },
      new Uint8Array(),
    ),
  ).rejects.toMatchObject({ code: "UPLOAD_ORIGIN_INVALID" });
  expect(send).toHaveBeenCalledTimes(1);
});
describe("a local refusal says the field and the cause (#1147)", () => {
  const companies = { path: {}, query: {}, body: {} };
  const secret = "SEGREDO-RECUSADO";
  it.each([
    ["listCompanies", { ...companies, query: { limit: 500 } }, "ABOVE_MAXIMUM", "limit"],
    ["listCompanies", { ...companies, query: { foo: secret } }, "UNKNOWN_PARAMETER", "foo"],
    ["listCompanies", { ...companies, query: { limit: secret } }, "INVALID_TYPE", "limit"],
    ["reserveImport", { ...input, body: { files: input.body.files } }, "REQUIRED", "companyId"],
    [
      "reserveImport",
      { ...input, body: { ...input.body, senha: secret } },
      "UNKNOWN_FIELD",
      "senha",
    ],
    [
      "reserveImport",
      { ...input, body: { companyId: "c", files: [{ name: "a.xml", size: 1, sha256: secret }] } },
      "INVALID_FORMAT",
      "files.0.sha256",
    ],
    // A misspelled name also reads as a missing field: the misspelling is what to fix.
    [
      "reserveImport",
      { ...input, body: { companyID: secret, files: input.body.files } },
      "UNKNOWN_FIELD",
      "companyID",
    ],
    // Outside the parts of the request, the part itself is the field.
    ["listCompanies", { path: {}, query: {} }, "REQUIRED", "body"],
    ["listCompanies", { ...companies, idempotencyKey: secret }, "UNKNOWN_FIELD", "idempotencyKey"],
    // A name that is not a field name could be a pasted secret: it is not repeated.
    ["listCompanies", { ...companies, query: { [`${secret} `]: 1 } }, "UNKNOWN_PARAMETER", null],
  ] as const)("%s: %j → %s", async (route, request, reason, field) => {
    const send = vi.fn<typeof fetch>();
    const error = await client(send)
      .call(route, request as never, { idempotencyKey: "intencao-1" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FreecorpsError);
    const { detail, message } = error as FreecorpsError;
    expect(error).toMatchObject({ status: 0, code: "INVALID_REQUEST", reason, field });
    if (field) expect(detail).toContain(field);
    expect(message).toBe(`Freecorps: INVALID_REQUEST: ${detail}`);
    expect(message).not.toContain(secret);
    expect(send).not.toHaveBeenCalled();
  });
});
describe("a wait that does not fit in the deadline (#1147)", () => {
  const getImport = { path: { importId: "import" }, query: {}, body: {} };
  const found = { data: { id: "import", createdAt: 1, files: [] }, requestId };
  const limited = (seconds: number) =>
    Response.json(
      { error: { code: "RATE_LIMITED", message: "Aguarde", retryable: true }, requestId },
      { status: 429, headers: { "Retry-After": String(seconds) } },
    );
  /** The deadline on the fake clock: `AbortSignal.timeout` follows the real one. */
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const deadline = new AbortController();
      setTimeout(() => deadline.abort(new DOMException("Timeout", "TimeoutError")), ms);
      return deadline.signal;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("fails right away with the 429 and its retryAfterMs", async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => limited(30));
    // No timer runs: the refusal does not wait for the deadline.
    await expect(client(send).call("getImport", getImport)).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      retryAfterMs: 30_000,
      retryable: true,
      requestId,
      detail: expect.stringMatching(/^Aguarde \(a nova tentativa não foi enviada: .*30000 ms/),
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("does not repeat a 429 without Retry-After: no short wait resolves it (#1146)", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json(
          { error: { code: "RATE_LIMITED", message: "Aguarde", retryable: true }, requestId },
          { status: 429 },
        ),
      );
    const create = client(send).exports.create(
      { companyId: "company", documentId: "document" },
      { idempotencyKey: "exportacao-42" },
    );
    await expect(create).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      retryAfterMs: null,
      retryable: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("waits a Retry-After that fits, and counts what the earlier attempts spent", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(limited(20))
      .mockResolvedValueOnce(limited(10));
    const failure = expect(client(send).call("getImport", getImport)).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryAfterMs: 10_000,
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await failure;
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValueOnce(limited(29)).mockResolvedValueOnce(Response.json(found));
    const read = client(send).call("getImport", getImport);
    await vi.advanceTimersByTimeAsync(29_000);
    await expect(read).resolves.toEqual(found);
  });
  it("answers ABORTED when the caller's own deadline ends the wait", async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => limited(20));
    const failure = expect(
      client(send).call("getImport", getImport, { signal: AbortSignal.timeout(5_000) }),
    ).rejects.toMatchObject({ code: "ABORTED" });
    await vi.advanceTimersByTimeAsync(5_000);
    await failure;
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("keeps the network failure when the backoff does not fit", async () => {
    const send = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("lost"));
    await expect(
      client(send, { timeoutMs: 200 }).call("getImport", getImport),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR", retryable: true });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([
    {
      caso: "a recusa 503",
      first: async () =>
        Response.json(
          { error: { code: "UNAVAILABLE", message: "Tente de novo", retryable: true }, requestId },
          { status: 503 },
        ),
      failure: { status: 503, code: "UNAVAILABLE", retryable: true, requestId },
      detail: /^Tente de novo \(a nova tentativa não foi enviada: .*1000 ms.*\)$/,
    },
    {
      caso: "a falha de rede",
      first: async () => {
        throw new TypeError("lost");
      },
      failure: { status: 0, code: "NETWORK_ERROR", retryable: true, requestId: null },
      detail: /^a nova tentativa não foi enviada: .*1000 ms/,
    },
  ])(
    "não repete depois do prazo quando a espera volta atrasada e mantém $caso (#1277)",
    async ({ first, failure, detail }) => {
      const send = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(first)
        .mockImplementation(async () => Response.json(found));
      const outcome = client(send, { timeoutMs: 1_000 })
        .call("getImport", getImport)
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(100);
      // O laço ocupado: o relógio passa do prazo com a retentativa, dos 200 ms, ainda por vencer.
      const now = performance.now.bind(performance);
      vi.spyOn(performance, "now").mockImplementation(() => now() + 2_000);
      await vi.advanceTimersByTimeAsync(100);
      expect(await outcome).toMatchObject({ ...failure, detail: expect.stringMatching(detail) });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );
  it("still answers TIMEOUT when the deadline ends during an attempt", async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason as Error));
        }),
    );
    const failure = expect(client(send).call("getImport", getImport)).rejects.toMatchObject({
      status: 0,
      code: "TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await failure;
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("never repeats a write without a key, even when the wait fits", async () => {
    const destination = {
      companyId: "company",
      name: "Endpoint",
      url: "https://example.invalid",
      events: ["document.received" as const],
    };
    const send = vi.fn<typeof fetch>().mockImplementation(async () => limited(1));
    await expect(client(send).webhooks.createEndpoint(destination)).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryAfterMs: 1_000,
      retryable: false,
    });
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
describe("webhook creation with the optional Idempotency-Key (#1145)", () => {
  const destination = {
    path: {},
    query: {},
    body: {
      companyId: "company",
      name: "Endpoint",
      url: "https://example.invalid",
      events: ["document.received" as const],
    },
  };
  it("retries with the same key and bytes after a lost response and a 503", async () => {
    const created = {
      data: {
        endpoint: {
          id: "endpoint",
          name: "Endpoint",
          url: "https://example.invalid",
          events: ["document.received"],
          active: true,
          version: 1,
          secretVersion: 1,
          previousUntil: null,
          createdAt: 1,
        },
        secret: "synthetic",
      },
      requestId,
    };
    const send = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(
        new Response("Unavailable", { status: 503, headers: { "Retry-After": "0" } }),
      )
      .mockResolvedValueOnce(Response.json(created));
    await expect(
      client(send).call("createWebhookEndpoint", destination, { idempotencyKey: "destino-0001" }),
    ).resolves.toEqual(created);
    const sent = send.mock.calls.map(([, init]) => init!);
    expect(sent).toHaveLength(3);
    for (const init of sent) {
      expect(init.headers).toMatchObject({ "Idempotency-Key": "destino-0001" });
      expect(init.body).toBe(sent[0]!.body);
    }
  });
  it("refuses an empty or malformed key before any request", async () => {
    const send = vi.fn<typeof fetch>();
    for (const idempotencyKey of ["", "curta", "com espaço 1"])
      await expect(
        client(send).call("createWebhookEndpoint", destination, { idempotencyKey }),
      ).rejects.toMatchObject({
        code: "INVALID_REQUEST",
        reason: "IDEMPOTENCY_KEY_INVALID",
        field: "idempotencyKey",
      });
    expect(send).not.toHaveBeenCalled();
  });
});
it("does not retry permanent failures or malformed success and preserves requestId", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json(
        { error: { code: "SCOPE_DENIED", message: "Negado", retryable: false }, requestId },
        { status: 403 },
      ),
    );
  await expect(
    client(send).call("getImport", { path: { importId: "import" }, query: {}, body: {} }),
  ).rejects.toMatchObject({ status: 403, code: "SCOPE_DENIED", requestId });
  expect(send).toHaveBeenCalledTimes(1);
  send.mockResolvedValue(Response.json({ ...reserved, data: { ...reserved.data, reused: "yes" } }));
  await expect(
    client(send).call("reserveImport", input, { idempotencyKey: "stable-intent" }),
  ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
});
describe("a response from a newer contract (#659)", () => {
  const getImport = { path: { importId: "import" }, query: {}, body: {} };
  const file = {
    id: "file",
    name: "nota.xml",
    size: 1,
    sha256: "a".repeat(64),
    state: "accepted",
    operationId: null,
    generation: 1,
    code: null,
    documentId: null,
    versionId: null,
    result: null,
  };
  const batch = { data: { id: "import", createdAt: 1, files: [file] }, requestId };
  it("reads it without the fields this SDK does not know, at any depth", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        ...batch,
        data: { ...batch.data, files: [{ ...file, gtin: "789" }], payment: null },
        trace: "new",
      }),
    );
    await expect(client(send).call("getImport", getImport)).resolves.toEqual(batch);
  });
  it("still refuses a known field out of the contract and says where", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ...batch, data: { ...batch.data, files: [{ ...file, state: "lost" }] } }),
      );
    const failure = await client(send)
      .call("getImport", getImport)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FreecorpsError);
    expect(failure).toMatchObject({ code: "INVALID_RESPONSE", status: 200 });
    expect((failure as FreecorpsError).detail).toContain("data.files.0.state");
    const { name: _missing, ...incomplete } = file;
    send.mockResolvedValue(
      Response.json({ ...batch, data: { ...batch.data, files: [incomplete] } }),
    );
    await expect(client(send).call("getImport", getImport)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      detail: expect.stringContaining("data.files.0.name"),
    });
  });
  it("reads capabilities with models, capabilities and webhook events it does not know (#1144)", async () => {
    const data = {
      apiVersion: "99.0.0",
      environment: "sandbox",
      models: ["55", "future-model"],
      capabilities: ["companies.read", "future.read"],
      webhookEvents: ["document.received", "future.created"],
      limits: { importFiles: 20, importBytes: 2097152, pageSize: 50 },
    };
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data, requestId }));
    await expect(client(send).capabilities.get()).resolves.toEqual({ data, requestId });
  });
  it("reads an upload receipt with a new field and still requires uploaded: true", async () => {
    const ticket = { url: "https://example.invalid/v1/import-upload", token: "synthetic" };
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: { uploaded: true, trace: "new" }, requestId }));
    await expect(client(send).upload(ticket, new Uint8Array())).resolves.toBeUndefined();
    send.mockResolvedValue(Response.json({ data: { uploaded: false, trace: "new" }, requestId }));
    await expect(client(send).upload(ticket, new Uint8Array())).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
    send.mockResolvedValue(Response.json({ data: { trace: "new" }, requestId }));
    await expect(client(send).upload(ticket, new Uint8Array())).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});
describe("Cloudflare Workers fetch (#472)", () => {
  // workerd refuses fetch called with another `this` and only accepts "follow" or "manual".
  const workerdFetch = (respond: (url: URL) => Response) =>
    vi.fn(function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== undefined && this !== globalThis)
        throw new TypeError("Illegal invocation: function called with incorrect `this` reference.");
      if (init?.redirect !== "follow" && init?.redirect !== "manual")
        throw new TypeError('Invalid redirect value, must be one of "follow" or "manual"');
      return Promise.resolve(respond(new URL(input as URL)));
    }) as unknown as ReturnType<typeof vi.fn<typeof fetch>>;
  const getImport = { path: { importId: "import" }, query: {}, body: {} };
  const found = { data: { id: "import", createdAt: 1, files: [] }, requestId };

  it("calls the given and the default fetch without the client as `this`", async () => {
    const send = workerdFetch(() => Response.json(found));
    await expect(client(send).call("getImport", getImport)).resolves.toEqual(found);
    vi.stubGlobal("fetch", send);
    try {
      const sdk = new FreecorpsClient({
        baseUrl: "https://example.invalid",
        apiKey: "synthetic",
        environment: "sandbox",
      });
      await expect(sdk.call("getImport", getImport)).resolves.toEqual(found);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([302, 308])("refuses HTTP %s without requesting the destination", async (status) => {
    const send = workerdFetch((url) =>
      url.hostname === "example.invalid"
        ? new Response(null, { status, headers: { Location: "https://elsewhere.invalid/" } })
        : Response.json(found),
    );
    await expect(
      client(send, { maxRetries: 0 }).call("getImport", getImport),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR", retryable: true });
    await expect(
      client(send).call(
        "createWebhookEndpoint",
        {
          path: {},
          query: {},
          body: {
            companyId: "company",
            name: "Endpoint",
            url: "https://example.invalid",
            events: ["document.received"],
          },
        },
        {},
      ),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR", retryable: false });
    await expect(
      client(send).downloadOriginal({ artifactId: "artifact", companyId: "company" }),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR", retryable: true });
    const hosts = send.mock.calls.map(([input]) => new URL(input as URL).hostname);
    expect(hosts).toEqual(["example.invalid", "example.invalid", "example.invalid"]);
    for (const [, init] of send.mock.calls) expect(init?.redirect).toBe("manual");
  });

  it("refuses a browser opaque redirect", async () => {
    const opaque = new Response(null, { status: 200 });
    Object.defineProperty(opaque, "type", { value: "opaqueredirect" });
    const send = vi.fn<typeof fetch>().mockResolvedValue(opaque);
    await expect(
      client(send, { maxRetries: 0 }).call("getImport", getImport),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  });
});
it("normalizes binary transfer failures without repeating the transfer", async () => {
  const send = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("lost"));
  const sdk = client(send);
  const ticket = { url: "https://example.invalid/v1/import-upload", token: "synthetic" };
  await expect(sdk.upload(ticket, new Uint8Array())).rejects.toMatchObject({
    code: "NETWORK_ERROR",
    retryable: false,
  });
  await expect(
    sdk.downloadOriginal({ artifactId: "artifact", companyId: "company" }),
  ).rejects.toMatchObject({ code: "NETWORK_ERROR", retryable: true });
  expect(send).toHaveBeenCalledTimes(2);
  await expect(
    client(send, { maxRetries: 0 }).call("getImport", {
      path: { importId: "import" },
      query: {},
      body: {},
    }),
  ).rejects.toMatchObject({ code: "NETWORK_ERROR", retryable: true });
  send.mockResolvedValue(new Response("not-json", { headers: { "X-Request-Id": requestId } }));
  await expect(sdk.upload(ticket, new Uint8Array())).rejects.toMatchObject({
    code: "INVALID_RESPONSE",
    requestId,
  });
  const controller = new AbortController();
  const canceled = client(async () => {
    controller.abort();
    return new Response(
      new ReadableStream({
        start(stream) {
          stream.error(new DOMException("Aborted", "AbortError"));
        },
      }),
    );
  });
  await expect(
    canceled.call(
      "getImport",
      { path: { importId: "import" }, query: {}, body: {} },
      { signal: controller.signal },
    ),
  ).rejects.toMatchObject({ code: "ABORTED" });
});
it("honors cancellation during Retry-After instead of starting another attempt", async () => {
  const controller = new AbortController();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json(
        { error: { code: "RATE_LIMITED", message: "Aguarde", retryable: true }, requestId },
        { status: 429, headers: { "Retry-After": "20" } },
      ),
    );
  const pending = client(send).call(
    "getImport",
    { path: { importId: "import" }, query: {}, body: {} },
    { signal: controller.signal },
  );
  // Aborta durante a espera do Retry-After, assim que a primeira tentativa respondeu.
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
  expect(send).toHaveBeenCalledTimes(1);
});
it("rejects undocumented success statuses for binary transfers", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ data: { uploaded: true }, requestId }, { status: 201 }));
  await expect(
    client(send).upload(
      { url: "https://example.invalid/v1/import-upload", token: "synthetic" },
      new Uint8Array(),
    ),
  ).rejects.toMatchObject({ code: "INVALID_RESPONSE", status: 201 });
  send.mockResolvedValue(new Response(null, { status: 204 }));
  await expect(
    client(send).downloadOriginal({ artifactId: "artifact", companyId: "company" }),
  ).rejects.toMatchObject({ code: "INVALID_RESPONSE", status: 204 });
  expect(send).toHaveBeenCalledTimes(2);
});
it("rejects binary floats in exact decimals and duplicate query parameters", () => {
  expect(exactDecimal.parse("9007199254740993.1234567890")).toBe("9007199254740993.1234567890");
  expect(exactDecimal.safeParse(24.69).success).toBe(false);
  expect(() =>
    parseRequest("GET", new URL("https://example.invalid/v1/companies?limit=1&limit=2"), {}),
  ).toThrow();
});
it("detects response/request/error/optional drift against the versioned OpenAPI baseline", () => {
  const before = openApi(),
    after = structuredClone(before);
  expect(compatibilityFailures(before, after)).toEqual([]);
  const downgraded = structuredClone(before);
  downgraded.info.version = "0.9.0";
  expect(compatibilityFailures(before, downgraded)).toEqual(["root info.version: major downgrade"]);
  const upgraded = structuredClone(before);
  upgraded.info.version = `${Number(before.info.version.split(".")[0]) + 1}.0.0`;
  expect(compatibilityFailures(before, upgraded)).toEqual([]);
  delete after.paths["/v1/imports"];
  expect(compatibilityFailures(before, after)).toContain("POST /v1/imports");
  const changed = structuredClone(before);
  (
    changed.components.schemas.Error as { properties: { requestId: { type: string } } }
  ).properties.requestId.type = "number";
  expect(compatibilityFailures(before, changed)).toContain("schema Error");
  const auth = structuredClone(before);
  auth.security = [];
  expect(compatibilityFailures(before, auth)).toContain("root security");
  const optional = structuredClone(before);
  (
    optional.components.schemas.listCompaniesRequest as {
      properties: { query: { required: string[] } };
    }
  ).properties.query.required = ["cursor"];
  expect(compatibilityFailures(before, optional)).toContain("schema listCompaniesRequest");
  expect(openApi()).toEqual(before);
});
describe("annotations inside the published major (decision of 14/12/2026, #661)", () => {
  type Json = Record<string, any>;
  const operation = (document: Json, path = "/v1/companies") => document.paths[path].get as Json;
  /** The contract as the 9.0.0 was published: errors only in `default`, as the edits add them. */
  const published = () => {
    const document = structuredClone(openApi()) as Json;
    for (const methods of Object.values(document.paths) as Json[])
      for (const op of Object.values(methods) as Json[])
        for (const status of Object.keys(op.responses))
          if (/^[45]\d\d$/.test(status)) delete op.responses[status];
    return document as ReturnType<typeof openApi>;
  };
  const changed = (edit: (document: Json) => void) => {
    const document = structuredClone(published()) as Json;
    edit(document);
    return compatibilityFailures(published(), document as ReturnType<typeof openApi>);
  };
  it("accepts text, examples, servers, tags, error statuses repeating default and new headers", () => {
    expect(
      changed((document) => {
        document.servers = [{ url: "https://api.nfe.freecorps.com.br" }];
        document.tags = [{ name: "Empresas", description: "Empresas do projeto" }];
        const companies = operation(document);
        companies.summary = "Outro resumo";
        companies.description = "Outra descrição";
        companies.tags = ["Empresas"];
        for (const parameter of companies.parameters) parameter.description = "Texto novo";
        companies.responses.default.headers["X-Request-Id"].description = "Outro texto";
        companies.responses["200"].content["application/json"].example = { data: [] };
        for (const status of ["401", "403", "404", "409", "503"])
          companies.responses[status] = {
            ...structuredClone(companies.responses.default),
            description: `Erro ${status}`,
          };
        companies.responses["429"] = structuredClone(companies.responses.default);
        companies.responses["429"].headers["Retry-After"] = {
          schema: { type: "integer" },
          description: "Segundos até a próxima tentativa.",
        };
        document.components.schemas.Error.description = "Erro com requestId";
        document.components.securitySchemes.apiKey.description = "API key do projeto";
        document.components.schemas.listMunicipalitiesResponse.properties.data.properties.page.items.properties.description.description =
          "Nome do município";
      }),
    ).toEqual([]);
  });
  it("once published, refuses removing or changing a declared error status, accepts adding one", () => {
    // The published contract already declares error statuses: they are part of what it promises.
    const declared = (edit: (document: Json) => void) => {
      const document = structuredClone(openApi()) as Json;
      edit(document);
      return compatibilityFailures(openApi(), document as ReturnType<typeof openApi>);
    };
    const getExport = (document: Json) => operation(document, "/v1/exports/{exportId}");
    expect(declared((document) => delete getExport(document).responses["404"])).toEqual([
      "GET /v1/exports/{exportId}",
    ]);
    expect(
      declared((document) => {
        getExport(document).responses["404"].content["application/json"].schema = {
          type: "object",
        };
      }),
    ).toEqual(["GET /v1/exports/{exportId}"]);
    expect(
      declared((document) => delete getExport(document).responses["429"].headers["Retry-After"]),
    ).toEqual(["GET /v1/exports/{exportId}"]);
    expect(
      declared((document) => {
        const responses = getExport(document).responses;
        responses["413"] = { ...structuredClone(responses.default), description: "Novo" };
      }),
    ).toEqual([]);
  });
  it("refuses structural changes, including those that look like annotations", () => {
    // A property named `description` is a field of the response, not an annotation.
    expect(
      changed((document) => {
        delete document.components.schemas.listMunicipalitiesResponse.properties.data.properties
          .page.items.properties.description;
      }),
    ).toContain("schema listMunicipalitiesResponse");
    // Enum, const and default values are data even when they are objects with a `description`.
    for (const keyword of ["enum", "const", "default"]) {
      const withValue = (description: string) => {
        const document = structuredClone(openApi()) as Json;
        operation(document).parameters[0].schema[keyword] =
          keyword === "enum" ? [{ description }] : { description };
        return document as ReturnType<typeof openApi>;
      };
      expect(compatibilityFailures(withValue("a"), withValue("b"))).toContain("GET /v1/companies");
    }
    // An error status must repeat what default declared.
    expect(
      changed((document) => {
        const companies = operation(document);
        companies.responses["409"] = structuredClone(companies.responses["200"]);
      }),
    ).toContain("GET /v1/companies");
    // A success status is not an error status, even with the Error schema.
    expect(
      changed((document) => {
        const companies = operation(document);
        companies.responses["204"] = structuredClone(companies.responses.default);
      }),
    ).toContain("GET /v1/companies");
    // A new error status keeps every header of default, and a new header is only a schema.
    expect(
      changed((document) => {
        const companies = operation(document);
        companies.responses["429"] = structuredClone(companies.responses.default);
        delete companies.responses["429"].headers["X-Request-Id"];
      }),
    ).toContain("GET /v1/companies");
    expect(
      changed((document) => {
        const companies = operation(document);
        companies.responses["429"] = structuredClone(companies.responses.default);
        companies.responses["429"].headers["Retry-After"] = {
          required: true,
          schema: { type: "integer" },
        };
      }),
    ).toContain("GET /v1/companies");
    // Servers of an operation change where the client calls; only the root ones are free.
    expect(
      changed((document) => {
        operation(document).servers = [{ url: "https://example.invalid" }];
      }),
    ).toContain("GET /v1/companies");
    expect(
      changed((document) => {
        delete operation(document).responses;
      }),
    ).toContain("GET /v1/companies");
    // A declared header keeps its schema and stays declared.
    expect(
      changed((document) => {
        operation(document).responses.default.headers["X-Request-Id"].schema = { type: "integer" };
      }),
    ).toContain("GET /v1/companies");
    expect(
      changed((document) => {
        delete operation(document).responses["200"].headers["Cache-Control"];
      }),
    ).toContain("GET /v1/companies");
    // A new parameter, even optional, and a removed response still require a major.
    expect(
      changed((document) => {
        operation(document).parameters.push({ name: "q", in: "query", schema: { type: "string" } });
      }),
    ).toContain("GET /v1/companies");
    expect(
      changed((document) => {
        delete operation(document).responses.default;
      }),
    ).toContain("GET /v1/companies");
    expect(
      changed((document) => {
        document.components.securitySchemes.apiKey.scheme = "basic";
      }),
    ).toContain("securityScheme apiKey");
  });
});
describe("contract gate against the last published contract (decision of 26/10/2026)", () => {
  const withVersion = (version: string) => {
    const document = structuredClone(openApi());
    document.info.version = version;
    return document;
  };
  const breaking = (version: string) => {
    const document = withVersion(version);
    (
      document.components.schemas.Error as { properties: { requestId: { type: string } } }
    ).properties.requestId.type = "number";
    return document;
  };
  it("accepts a change inside a major that was never published", () => {
    expect(
      contractGateFailures({
        base: withVersion("8.0.0"),
        published: null,
        next: breaking("8.0.0"),
      }),
    ).toEqual([]);
    // A major above the published one is not released yet either.
    expect(
      contractGateFailures({
        base: withVersion("8.0.0"),
        published: withVersion("7.0.0"),
        next: breaking("8.0.0"),
      }),
    ).toEqual([]);
  });
  it("refuses a change inside the published major, with or without a minor bump", () => {
    for (const version of ["8.0.0", "8.1.0"])
      expect(
        contractGateFailures({
          base: withVersion("8.0.0"),
          published: withVersion("8.0.0"),
          next: breaking(version),
        }),
      ).toContain("schema Error");
    expect(
      contractGateFailures({
        base: withVersion("8.0.0"),
        published: withVersion("8.0.0"),
        next: withVersion("8.0.0"),
      }),
    ).toEqual([]);
    expect(
      contractGateFailures({
        base: withVersion("8.0.0"),
        published: withVersion("8.0.0"),
        next: breaking("9.0.0"),
      }),
    ).toEqual([]);
  });
  it("refuses lowering the major against the base and against the published contract", () => {
    expect(
      contractGateFailures({
        base: withVersion("8.0.0"),
        published: null,
        next: withVersion("7.0.0"),
      }),
    ).toEqual(["root info.version: major downgrade"]);
    expect(
      contractGateFailures({
        base: null,
        published: withVersion("8.0.0"),
        next: withVersion("7.0.0"),
      }),
    ).toEqual(["root info.version: major downgrade from published 8.0.0"]);
  });
  it("reads the published baseline only when its commit, hash and version match the record", () => {
    const text = JSON.stringify(withVersion("8.0.0"));
    const sha = (value: string) => createHash("sha256").update(value).digest("hex");
    const record = {
      published: { version: "8.0.0", commit: "a".repeat(40), openapiSha256: sha(text) },
    };
    expect(publishedBaseline(record, () => text, sha)?.info.version).toBe("8.0.0");
    expect(() => publishedBaseline(record, () => text + " ", sha)).toThrow("SHA-256");
    expect(() =>
      publishedBaseline({ published: { ...record.published, version: "7.0.0" } }, () => text, sha),
    ).toThrow("versão");
    expect(publishedBaseline({ published: null }, () => text, sha)).toBeNull();
    const withSnapshot = {
      published: {
        ...record.published,
        snapshot: "packages/contracts/published/openapi-8.0.0.json",
      },
    };
    const readAtCommit = () => {
      throw new Error("commit fora do histórico");
    };
    expect(publishedBaseline(withSnapshot, readAtCommit, sha, () => text)?.info.version).toBe(
      "8.0.0",
    );
    expect(() => publishedBaseline(withSnapshot, readAtCommit, sha)).toThrow("snapshot");
    expect(() =>
      publishedBaseline(
        { published: { ...withSnapshot.published, snapshot: "../segredo.json" } },
        readAtCommit,
        sha,
        () => text,
      ),
    ).toThrow("snapshot inválido");
  });
});
it("keeps XML filename validation identical in Zod and the generated JSON Schema", () => {
  const schema = openApi().components.schemas.reserveImportRequest as {
    properties: {
      body: { properties: { files: { items: { properties: { name: { pattern: string } } } } } };
    };
  };
  const pattern = new RegExp(schema.properties.body.properties.files.items.properties.name.pattern);
  for (const [name, valid] of [
    ["nota.XML", true],
    ["nota.xml", true],
    ["../nota.xml", false],
    ["nota\n.xml", false],
    ["nota.json", false],
  ] as const) {
    const value = structuredClone(input);
    value.body.files[0]!.name = name;
    expect(routes.reserveImport.input.safeParse(value).success).toBe(valid);
    expect(pattern.test(name)).toBe(valid);
  }
});

const issuanceView = {
  id: "issuance",
  companyId: "company",
  projectId: "project",
  environment: "sandbox",
  operationId: "operation",
  operationState: "queued",
  state: "processing",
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
  version: 1,
  createdAt: 1,
  updatedAt: 1,
};
const issuanceInput = {
  path: {},
  query: {},
  body: {
    companyId: "company",
    activityCode: "licenca",
    competence: "2026-10",
    issuerEmail: "fiscal@prestador.example",
    market: "domestic" as const,
    taker: {
      kind: "national" as const,
      document: "11444777000161",
      name: "Tomador Sintético Ltda",
      address: {
        municipalityCode: "3550308",
        postalCode: "01001000",
        street: "Praça da Sé",
        number: "100",
        district: "Sé",
      },
    },
    description: "Licença de uso de software",
    amount: { currency: "BRL", value: "1000" },
    issRate: "2.5",
    issWithheld: false,
  },
};
it("issues with a required idempotency key, retries the same bytes and expects 202", async () => {
  const accepted = { data: { reused: false, issuance: issuanceView }, requestId };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response("Bad Gateway", { status: 502, headers: { "Retry-After": "0" } }),
    )
    .mockResolvedValueOnce(Response.json(accepted, { status: 202 }));
  const sdk = client(send);
  await expect(sdk.call("createIssuance", issuanceInput)).rejects.toMatchObject({
    status: 0,
    code: "INVALID_REQUEST",
    reason: "IDEMPOTENCY_KEY_REQUIRED",
    field: "idempotencyKey",
    retryable: false,
  });
  await expect(
    sdk.call("createIssuance", issuanceInput, { idempotencyKey: "nota com espaço" }),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST", reason: "IDEMPOTENCY_KEY_INVALID" });
  expect(send).not.toHaveBeenCalled();
  await expect(
    sdk.call("createIssuance", issuanceInput, { idempotencyKey: "nota-1" }),
  ).resolves.toEqual(accepted);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![1]!.body).toBe(send.mock.calls[0]![1]!.body);
  expect((send.mock.calls[0]![0] as URL).href).toBe("https://example.invalid/v1/issuances");
  // Money is decimal text: a number never reaches the wire.
  const float = structuredClone(issuanceInput);
  (float.body.amount as { value: unknown }).value = 1000;
  await expect(
    sdk.call("createIssuance", float, { idempotencyKey: "nota-2" }),
  ).rejects.toMatchObject({
    code: "INVALID_REQUEST",
    reason: "INVALID_TYPE",
    field: "amount.value",
  });
  // A 200 is not the documented acceptance.
  send.mockResolvedValueOnce(Response.json(accepted));
  await expect(
    sdk.call("createIssuance", issuanceInput, { idempotencyKey: "nota-3" }),
  ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
});
it("reads the document of an issued NFS-e when the API sends it (#1042)", async () => {
  const published = { ...issuanceView, state: "authorized", documentId: "document" };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: published, requestId }))
    .mockResolvedValueOnce(Response.json({ data: issuanceView, requestId }));
  const read = () => client(send).issuances.get("issuance", { companyId: "company" });
  expect((await read()).data.documentId).toBe("document");
  expect((await read()).data).not.toHaveProperty("documentId");
});
it("exposes the rejected field of an issuance error and does not retry it", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        error: {
          code: "ISSUANCE_TAKER_DOCUMENT_INVALID",
          message: "CPF ou CNPJ do tomador inválido.",
          retryable: false,
          field: "taker.document",
        },
        requestId,
      },
      { status: 400 },
    ),
  );
  await expect(
    client(send).call("createIssuance", issuanceInput, { idempotencyKey: "nota" }),
  ).rejects.toMatchObject({
    status: 400,
    code: "ISSUANCE_TAKER_DOCUMENT_INVALID",
    field: "taker.document",
    requestId,
  });
  expect(send).toHaveBeenCalledTimes(1);
});
it("sends the invoice date of an export and reads its frozen exchange rule (#381)", async () => {
  const exportInput = {
    ...issuanceInput,
    body: {
      ...issuanceInput.body,
      market: "export" as const,
      invoiceDate: "2026-09-30",
      taker: {
        kind: "foreign" as const,
        nifAbsence: 2,
        name: "Example Corp",
        address: {
          country: "US",
          city: "San Francisco",
          postalCode: "94105",
          state: "CA",
          street: "Market St",
          number: "548",
          district: "N/A",
        },
      },
      amount: { currency: "USD", value: "1000.00" },
      issRate: undefined,
    },
  };
  const exported = {
    ...issuanceView,
    market: "export",
    amount: { currency: "USD", value: "1000.00" },
    serviceBrl: null,
    exchangeRule: { quote: "purchase", rounding: "truncate", reference: "invoice" },
    invoiceDate: "2026-09-30",
  };
  const accepted = { data: { reused: false, issuance: exported }, requestId };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(accepted, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json(
        {
          error: {
            code: "ISSUANCE_INVOICE_DATE_REQUIRED",
            message: "Informe a data da fatura.",
            retryable: false,
            field: "invoiceDate",
          },
          requestId,
        },
        { status: 400 },
      ),
    );
  const sdk = client(send);
  await expect(
    sdk.call("createIssuance", exportInput, { idempotencyKey: "exportacao-1" }),
  ).resolves.toEqual(accepted);
  expect(JSON.parse(send.mock.calls[0]![1]!.body as string)).toMatchObject({
    invoiceDate: "2026-09-30",
  });
  const { invoiceDate: _date, ...withoutDate } = exportInput.body;
  await expect(
    sdk.call(
      "createIssuance",
      { ...exportInput, body: withoutDate },
      { idempotencyKey: "exportacao-2" },
    ),
  ).rejects.toMatchObject({
    status: 400,
    code: "ISSUANCE_INVOICE_DATE_REQUIRED",
    field: "invoiceDate",
  });
  expect(send).toHaveBeenCalledTimes(2);
});
it("carries the cause and the server's message of a refusal (#660)", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        error: {
          code: "INVALID_REQUEST",
          message: "Valor fora do formato: files.0.sha256.",
          retryable: false,
          reason: "INVALID_FORMAT",
          field: "files.0.sha256",
        },
        requestId,
      },
      { status: 400 },
    ),
  );
  const error = await client(send)
    .call("listCompanies", { path: {}, query: {}, body: {} })
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(FreecorpsError);
  expect(error).toMatchObject({
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_FORMAT",
    field: "files.0.sha256",
    detail: "Valor fora do formato: files.0.sha256.",
    message: "Freecorps: INVALID_REQUEST: Valor fora do formato: files.0.sha256.",
    requestId,
  });
  // A cause this version does not know yet reads as absent, not as an invalid response.
  send.mockResolvedValueOnce(
    Response.json(
      {
        error: {
          code: "INVALID_REQUEST",
          message: "Causa nova.",
          retryable: false,
          reason: "SOME_FUTURE_CAUSE",
        },
        requestId,
      },
      { status: 400 },
    ),
  );
  await expect(
    client(send).call("listCompanies", { path: {}, query: {}, body: {} }),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST", reason: null, detail: "Causa nova." });
  // A refusal without a body keeps the bare code in the message.
  expect(new FreecorpsError(0, "NETWORK_ERROR", null)).toMatchObject({
    message: "Freecorps: NETWORK_ERROR",
    reason: null,
    detail: null,
  });
});
it("exposes SOURCE_COOLDOWN with nextAllowedAt and does not resume in a loop (#494)", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        error: {
          code: "SOURCE_COOLDOWN",
          message: "A Receita só aceita a próxima consulta depois de um intervalo.",
          retryable: true,
          nextAllowedAt: 1_800_000_000_000,
        },
        requestId,
      },
      { status: 409 },
    ),
  );
  await expect(
    client(send).call("controlCapture", {
      path: {},
      query: {},
      body: { companyId: "company", action: "resume", expectedVersion: 3 },
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: "SOURCE_COOLDOWN",
    nextAllowedAt: 1_800_000_000_000,
    requestId,
    // The API says retryable, but the SDK only retries 429/502/503/504: waiting is the caller's.
    retryable: false,
  });
  expect(send).toHaveBeenCalledTimes(1);
});
it("reads, lists, cancels and downloads issuance XML through the typed client", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: issuanceView, requestId }))
    .mockResolvedValueOnce(
      Response.json({ data: { page: [issuanceView], nextCursor: null }, requestId }),
    )
    .mockResolvedValueOnce(
      Response.json({ data: { reused: true, issuance: issuanceView }, requestId }, { status: 202 }),
    )
    .mockResolvedValueOnce(
      new Response("<NFSe/>", { headers: { "Content-Type": "application/octet-stream" } }),
    );
  const sdk = client(send);
  await sdk.call("getIssuance", {
    path: { issuanceId: "issuance" },
    query: { companyId: "company" },
    body: {},
  });
  await sdk.call("listIssuances", {
    path: {},
    query: { companyId: "company", state: "authorized", limit: 10 },
    body: {},
  });
  await sdk.call(
    "cancelIssuance",
    {
      path: { issuanceId: "issuance" },
      query: {},
      body: { companyId: "company", reasonCode: "2", reason: "Serviço não prestado ao tomador" },
    },
    { idempotencyKey: "cancela-1" },
  );
  const xml = await sdk.downloadIssuanceArtifact({
    issuanceId: "issuance",
    artifactId: "artifact",
    companyId: "company",
  });
  expect(new TextDecoder().decode(xml)).toBe("<NFSe/>");
  expect(
    send.mock.calls.map(([url, init]) => `${init!.method ?? "GET"} ${(url as URL).href}`),
  ).toEqual([
    "GET https://example.invalid/v1/issuances/issuance?companyId=company",
    "GET https://example.invalid/v1/issuances?companyId=company&limit=10&state=authorized",
    "POST https://example.invalid/v1/issuances/issuance/cancellation",
    "GET https://example.invalid/v1/issuances/issuance/artifacts/artifact?companyId=company",
  ]);
  await expect(
    sdk.downloadIssuanceArtifact({ issuanceId: "", artifactId: "a", companyId: "c" }),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST", reason: "REQUIRED", field: "issuanceId" });
});
/** The four binary reads of the client, each with the types its route documents. */
const downloads = [
  {
    name: "downloadOriginal",
    path: "/v1/document-artifacts/{artifactId}/original",
    read: (sdk: FreecorpsClient, id = "id") =>
      sdk.downloadOriginal({ artifactId: id, companyId: "company" }),
  },
  {
    name: "downloadDanfe",
    path: "/v1/documents/{documentId}/danfe",
    read: (sdk: FreecorpsClient, id = "id") =>
      sdk.downloadDanfe({ documentId: id, companyId: "company" }),
  },
  {
    name: "downloadIssuanceArtifact",
    path: "/v1/issuances/{issuanceId}/artifacts/{artifactId}",
    read: (sdk: FreecorpsClient, id = "id") =>
      sdk.downloadIssuanceArtifact({ issuanceId: "issuance", artifactId: id, companyId: "c" }),
  },
  {
    name: "downloadNfeIssuanceArtifact",
    path: "/v1/nfe-issuances/{issuanceId}/artifacts/{artifactId}",
    read: (sdk: FreecorpsClient, id = "id") =>
      sdk.downloadNfeIssuanceArtifact({ issuanceId: "issuance", artifactId: id, companyId: "c" }),
  },
] as const;
describe.each(downloads)("$name (#1259)", ({ path, read }) => {
  const file = new TextEncoder().encode("arquivo");
  const typed = (type: string | null) =>
    vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () => new Response(file, { headers: type ? { "Content-Type": type } : {} }),
      );

  it("recusa o 200 de um tipo que a rota não documenta", async () => {
    for (const type of ["text/html; charset=utf-8", "application/json", "text/plain"]) {
      const send = typed(type);
      await expect(read(client(send))).rejects.toMatchObject({
        code: "INVALID_RESPONSE",
        status: 200,
        retryable: false,
        detail: expect.stringContaining(type.split(";")[0]!),
      });
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("aceita o tipo documentado, o genérico e a resposta sem tipo", async () => {
    const paths = openApi().paths as unknown as Record<
      string,
      { get: { responses: { 200: { content: object } } } }
    >;
    const documented = Object.keys(paths[path]!.get.responses[200].content);
    expect(documented).toHaveLength(1);
    for (const type of [
      ...documented,
      `${documented[0]!.toUpperCase()} ; charset=binary`,
      "application/octet-stream",
      null,
    ])
      expect(await read(client(typed(type)))).toEqual(file);
  });

  it("classifica pelo status o erro sem corpo JSON, sem repetir", async () => {
    for (const [status, retryable] of [
      [429, true],
      [502, true],
      [503, true],
      [504, true],
      [403, false],
      [500, false],
    ] as const)
      for (const body of ["<html>Bad Gateway</html>", null]) {
        const send = vi.fn<typeof fetch>().mockImplementation(
          async () =>
            new Response(body, {
              status,
              headers: { "Retry-After": "7", "X-Request-Id": requestId },
            }),
        );
        await expect(read(client(send))).rejects.toMatchObject({
          code: "INVALID_RESPONSE",
          status,
          retryable,
          retryAfterMs: 7_000,
          requestId,
        });
        expect(send).toHaveBeenCalledTimes(1);
      }
  });

  it("mantém o que a API diz no corpo do erro", async () => {
    for (const retryable of [true, false]) {
      const send = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json(
            { error: { code: "UNAVAILABLE", message: "Indisponível", retryable }, requestId },
            { status: 503 },
          ),
        );
      await expect(read(client(send))).rejects.toMatchObject({ code: "UNAVAILABLE", retryable });
    }
  });

  it("recusa antes da rede o id formado só por pontos", async () => {
    const send = typed("application/octet-stream");
    for (const id of [".", "..", "..."])
      await expect(read(client(send), id)).rejects.toMatchObject({
        code: "INVALID_REQUEST",
        status: 0,
        reason: "INVALID_FORMAT",
        field: /\{(\w+)\}(?!.*\{)/.exec(path)![1],
      });
    expect(send).not.toHaveBeenCalled();
  });
});
it("solta a conexão do download recusado pelo tipo (#1259)", async () => {
  const cancel = vi.fn();
  const sdk = client(
    async () =>
      new Response(new ReadableStream({ cancel }), { headers: { "Content-Type": "text/html" } }),
  );
  await expect(sdk.downloadOriginal({ artifactId: "a", companyId: "c" })).rejects.toMatchObject({
    code: "INVALID_RESPONSE",
  });
  expect(cancel).toHaveBeenCalledTimes(1);
});
it("cancelar durante a leitura do erro de um download continua ABORTED (#1259)", async () => {
  const controller = new AbortController();
  const sdk = client(async () => {
    controller.abort();
    return new Response(
      new ReadableStream({
        start: (stream) => stream.error(new DOMException("Aborted", "AbortError")),
      }),
      { status: 502 },
    );
  });
  await expect(
    sdk.downloadOriginal({ artifactId: "a", companyId: "c" }, controller.signal),
  ).rejects.toMatchObject({ code: "ABORTED", status: 502, retryable: false });
});
it("nenhuma rota troca de caminho por um id de pontos (#1259)", async () => {
  const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
  const sdk = client(send);
  for (const id of [".", "..", "..."]) {
    await expect(
      sdk.call("documentItems", {
        path: { documentId: id },
        query: { companyId: "company", versionId: "version" },
        body: {},
      }),
    ).rejects.toMatchObject({
      code: "INVALID_REQUEST",
      status: 0,
      reason: "INVALID_FORMAT",
      field: "documentId",
    });
    await expect(sdk.webhooks.deleteEndpoint(id, { expectedVersion: 1 })).rejects.toMatchObject({
      reason: "INVALID_FORMAT",
      field: "endpointId",
    });
  }
  expect(send).not.toHaveBeenCalled();
  // Um ponto dentro do id não muda a rota.
  await expect(
    sdk.call("getImport", { path: { importId: "a..b" }, query: {}, body: {} }),
  ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  expect((send.mock.calls[0]![0] as URL).pathname).toBe("/v1/imports/a..b");
});
