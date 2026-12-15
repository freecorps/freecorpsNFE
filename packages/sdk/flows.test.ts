import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { FreecorpsClient, FreecorpsError, type PageItem } from "./src/index";

// Every flow runs against a fake API (fetch) on the fake clock: no network, no real wait.
const requestId = "request-test";
const origin = "https://example.invalid";
type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;
/** The address a fetch call asked for. */
const href = (input: RequestInfo | URL) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
/** A fake API: `METHOD /path` → handler; an unknown route fails the test. */
function api(routes: Record<string, Route>) {
  return vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = new URL(href(input));
    const route = routes[`${init.method ?? "GET"} ${url.pathname}`];
    if (!route) throw new Error(`rota inesperada: ${init.method ?? "GET"} ${url.pathname}`);
    return route(url, init);
  });
}
const ok = (data: unknown, extra: Record<string, unknown> = {}) =>
  Response.json({ data, requestId, ...extra });
const refusal = (status: number, code: string, retryable: boolean, headers = {}) =>
  Response.json({ error: { code, message: code, retryable }, requestId }, { status, headers });
const client = (send: typeof fetch, maxRetries = 0) =>
  new FreecorpsClient({
    baseUrl: origin,
    apiKey: "synthetic",
    environment: "sandbox",
    fetch: send,
    maxRetries,
  });
/** Drains an async iterator into an array. */
async function collect<T>(items: AsyncIterable<T>) {
  const all: T[] = [];
  for await (const item of items) all.push(item);
  return all;
}
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const header = (init: RequestInit, name: string) =>
  (init.headers as Record<string, string> | undefined)?.[name];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 14, 12));
});
afterEach(() => vi.useRealTimers());

describe("paginate", () => {
  const part = (n: number) => ({ id: `part-${n}`, sequence: n, sha256: "a".repeat(64), size: n });
  const company = (n: number) => ({
    id: `company-${n}`,
    name: `Empresa ${n}`,
    cnpj: "11222333000181",
    kind: "demonstration",
    registryStatus: "not-consulted",
    fiscalAccess: "not-configured",
  });
  const delivery = (n: number) => ({
    id: `delivery-${n}`,
    eventId: `event-${n}`,
    type: "webhook.test",
    resourceVersion: 1,
    state: "delivered",
    attempts: 1,
    resends: 0,
    generation: 1,
    nextAttemptAt: null,
    code: null,
    httpStatus: 200,
    durationMs: 10,
    response: null,
    createdAt: 1,
    canRetry: false,
  });
  /** Two pages, then the end: the cursor names the next page. */
  const pages = <T>(item: (n: number) => T, shape: (items: T[], next: string | null) => Response) =>
    ((url) => {
      const cursor = url.searchParams.get("cursor");
      if (cursor === null) return shape([item(1), item(2)], "c2");
      if (cursor === "c2") return shape([item(3)], null);
      throw new Error(`cursor inesperado ${cursor}`);
    }) satisfies Route;

  it("segue data.page e data.nextCursor até o cursor null", async () => {
    const send = api({
      "GET /v1/exports/exp/parts": pages(part, (page, nextCursor) => ok({ page, nextCursor })),
    });
    const items = await collect(
      client(send).paginate("exportParts", {
        path: { exportId: "exp" },
        query: { limit: 2 },
        body: {},
      }),
    );
    expect(items.map((item) => item.id)).toEqual(["part-1", "part-2", "part-3"]);
    expect(send).toHaveBeenCalledTimes(2);
    // O limite pedido vale em toda página; o cursor muda.
    const second = new URL(href(send.mock.calls[1]![0]));
    expect(second.searchParams.get("limit")).toBe("2");
    expect(second.searchParams.get("cursor")).toBe("c2");
  });

  it("segue data como lista com nextCursor na raiz (listCompanies)", async () => {
    const send = api({
      "GET /v1/companies": pages(company, (data, nextCursor) =>
        Response.json({ data, nextCursor, requestId }),
      ),
    });
    const items = await collect(
      client(send).paginate("listCompanies", { path: {}, query: {}, body: {} }),
    );
    expect(items.map((item) => item.id)).toEqual(["company-1", "company-2", "company-3"]);
  });

  it("segue data.items e data.nextCursor (listWebhookDeliveries)", async () => {
    const send = api({
      "GET /v1/webhook-deliveries": pages(delivery, (items, nextCursor) =>
        ok({ items, nextCursor }),
      ),
    });
    const items = await collect(
      client(send).paginate("listWebhookDeliveries", {
        path: {},
        query: { endpointId: "endpoint" },
        body: {},
      }),
    );
    expect(items.map((item) => item.id)).toEqual(["delivery-1", "delivery-2", "delivery-3"]);
  });

  it("tipa o item de cada formato pelo contrato", () => {
    expectTypeOf<PageItem<"listCompanies">>().toHaveProperty("cnpj");
    expectTypeOf<PageItem<"listWebhookDeliveries">>().toHaveProperty("eventId");
    expectTypeOf<PageItem<"exportParts">>().toHaveProperty("sha256");
    // Listas sem cursor não entram: a resposta já vem inteira.
    expectTypeOf<"importHistory">().not.toMatchTypeOf<Parameters<FreecorpsClient["paginate"]>[0]>();
  });

  it("para numa página vazia com cursor null", async () => {
    const send = api({
      "GET /v1/exports/exp/parts": () => ok({ page: [], nextCursor: null }),
    });
    expect(
      await collect(
        client(send).paginate("exportParts", { path: { exportId: "exp" }, query: {}, body: {} }),
      ),
    ).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("entrega os itens já lidos e propaga o erro de uma página do meio", async () => {
    const send = api({
      "GET /v1/exports/exp/parts": (url) =>
        url.searchParams.get("cursor")
          ? refusal(400, "INVALID_CURSOR", false)
          : ok({ page: [part(1)], nextCursor: "c2" }),
    });
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const item of client(send).paginate("exportParts", {
          path: { exportId: "exp" },
          query: {},
          body: {},
        }))
          seen.push(item.id);
      })(),
    ).rejects.toMatchObject({ code: "INVALID_CURSOR", status: 400, cursor: "c2" });
    expect(seen).toEqual(["part-1"]);
  });

  it("espera o Retry-After de um 429 no meio e repete a mesma página", async () => {
    let limited = true;
    const send = api({
      "GET /v1/exports/exp/parts": (url) => {
        if (!url.searchParams.get("cursor")) return ok({ page: [part(1)], nextCursor: "c2" });
        if (limited) {
          limited = false;
          return refusal(429, "RATE_LIMITED", true, { "Retry-After": "2" });
        }
        return ok({ page: [part(2)], nextCursor: null });
      },
    });
    const pending = collect(
      client(send).paginate("exportParts", { path: { exportId: "exp" }, query: {}, body: {} }),
    );
    await vi.runAllTimersAsync();
    expect((await pending).map((item) => item.id)).toEqual(["part-1", "part-2"]);
    const cursors = send.mock.calls.map(([url]) => new URL(href(url)).searchParams.get("cursor"));
    expect(cursors).toEqual([null, "c2", "c2"]);
  });

  it("um 429 que persiste devolve o cursor da página, e a lista retoma dali", async () => {
    let limited = true;
    const send = api({
      "GET /v1/exports/exp/parts": (url) => {
        if (!url.searchParams.get("cursor")) return ok({ page: [part(1)], nextCursor: "c2" });
        if (limited) return refusal(429, "RATE_LIMITED", true, { "Retry-After": "120" });
        return ok({ page: [part(2)], nextCursor: null });
      },
    });
    const input = { path: { exportId: "exp" }, query: {}, body: {} };
    const seen: string[] = [];
    const failure = await (async () => {
      for await (const item of client(send).paginate("exportParts", input)) seen.push(item.id);
    })().catch((error: unknown) => error);
    // Retry-After acima de 60 s não é esperado pelo SDK: a recusa volta com onde parou.
    expect(failure).toMatchObject({ code: "RATE_LIMITED", retryAfterMs: 120_000, cursor: "c2" });
    limited = false;
    const cursor = (failure as FreecorpsError).cursor!;
    for await (const item of client(send).paginate("exportParts", {
      ...input,
      query: { cursor },
    }))
      seen.push(item.id);
    expect(seen).toEqual(["part-1", "part-2"]);
  });

  it("recusa um cursor repetido em vez de repetir páginas para sempre", async () => {
    const send = api({
      "GET /v1/exports/exp/parts": () => ok({ page: [part(1)], nextCursor: "same" }),
    });
    await expect(
      collect(
        client(send).paginate("exportParts", { path: { exportId: "exp" }, query: {}, body: {} }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("não chama a API até o primeiro item ser pedido", () => {
    const send = api({});
    client(send).paginate("exportParts", { path: { exportId: "exp" }, query: {}, body: {} });
    expect(send).not.toHaveBeenCalled();
  });
});

const operation = (state: string, extra: Record<string, unknown> = {}) => ({
  id: "op",
  state,
  generation: 1,
  attempts: 1,
  nextAttemptAt: null,
  code: null,
  result: null,
  uncertain: false,
  ...extra,
});
/** The fake API answers the operation states in order; the last one repeats. */
function operations(...answers: (Response | (() => Response))[]) {
  const times: number[] = [];
  const send = api({
    "GET /v1/operations/op": () => {
      times.push(Date.now());
      const next = answers.length > 1 ? answers.shift()! : answers[0]!;
      return typeof next === "function" ? next() : next.clone();
    },
  });
  return { send, times };
}

describe("waitForOperation", () => {
  it.each([
    ["succeeded", { result: '{"documents":1}' }],
    ["failed", { code: "INVALID_FILE" }],
    ["paused", { code: "ACCESS_REVOKED" }],
  ])("devolve a operação parada em %s", async (state, extra) => {
    const { send, times } = operations(
      ok(operation("queued")),
      ok(operation("running")),
      ok(operation(state, extra)),
    );
    const pending = client(send).waitForOperation("op");
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ state, ...extra });
    // Uma leitura agora, depois 1 s e 2 s: o intervalo dobra.
    expect(times.map((time) => time - times[0]!)).toEqual([0, 1_000, 3_000]);
  });

  it("não consulta mais de uma vez por segundo e sobe até 10 s", async () => {
    const { send, times } = operations(ok(operation("running")));
    const pending = client(send).waitForOperation("op", { timeoutMs: 60_000 });
    const result = expect(pending).rejects.toMatchObject({ code: "WAIT_TIMEOUT" });
    await vi.runAllTimersAsync();
    await result;
    const gaps = times.slice(1).map((time, i) => time - times[i]!);
    expect(gaps.slice(0, 5)).toEqual([1_000, 2_000, 4_000, 8_000, 10_000]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1_000);
    // Em um minuto: bem abaixo das 60 chamadas por minuto da chave.
    expect(times.length).toBeLessThanOrEqual(10);
  });

  it("espera o Retry-After de um 429 antes de consultar de novo", async () => {
    const { send, times } = operations(
      refusal(429, "RATE_LIMITED", true, { "Retry-After": "7" }),
      ok(operation("succeeded")),
    );
    const pending = client(send).waitForOperation("op");
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ state: "succeeded" });
    expect(times[1]! - times[0]!).toBe(7_000);
  });

  it("repete depois de 503 e de falha de rede, que não provam nada sobre a operação", async () => {
    let calls = 0;
    const send = api({
      "GET /v1/operations/op": () => {
        calls++;
        if (calls === 1) return refusal(503, "UNAVAILABLE", true);
        if (calls === 2) throw new TypeError("connection reset");
        return ok(operation("succeeded"));
      },
    });
    const pending = client(send).waitForOperation("op");
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ state: "succeeded" });
    expect(calls).toBe(3);
  });

  it("propaga a recusa que não se resolve esperando", async () => {
    const { send } = operations(refusal(404, "NOT_FOUND", false));
    await expect(client(send).waitForOperation("op")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("um 429 de cota do plano, sem retentativa, também para", async () => {
    const { send } = operations(refusal(429, "RATE_LIMITED", false));
    await expect(client(send).waitForOperation("op")).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("aguarda até nextAttemptAt em retry_wait, dentro do intervalo máximo", async () => {
    const { send, times } = operations(
      () => ok(operation("retry_wait", { nextAttemptAt: Date.now() + 6_000 })),
      ok(operation("succeeded")),
    );
    const pending = client(send).waitForOperation("op");
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ state: "succeeded" });
    expect(times[1]! - times[0]!).toBe(6_000);
  });

  it("falha com WAIT_TIMEOUT no prazo, depois de uma última leitura", async () => {
    const { send, times } = operations(ok(operation("running")));
    const pending = client(send).waitForOperation("op", { timeoutMs: 5_000 });
    const result = expect(pending).rejects.toMatchObject({
      code: "WAIT_TIMEOUT",
      status: 0,
      retryable: false,
    });
    await vi.runAllTimersAsync();
    await result;
    // Nenhuma leitura começa no prazo: ela não teria tempo de responder.
    expect(times.map((time) => time - times[0]!)).toEqual([0, 1_000, 3_000]);
    expect(Date.now() - times[0]!).toBe(5_000);
  });

  it("uma leitura lenta não passa do prazo: é cancelada e vira WAIT_TIMEOUT", async () => {
    const started = Date.now();
    const send = api({
      "GET /v1/operations/op": (_, init) =>
        new Promise<Response>((_, reject) =>
          init.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    });
    const pending = client(send).waitForOperation("op", { timeoutMs: 5_000 });
    const result = expect(pending).rejects.toMatchObject({ code: "WAIT_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(5_000);
    await result;
    expect(Date.now() - started).toBe(5_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("cancela a espera pelo signal, sem outra leitura", async () => {
    const controller = new AbortController();
    const { send } = operations(ok(operation("running")));
    const pending = client(send).waitForOperation("op", { signal: controller.signal });
    const result = expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await result;
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([{ intervalMs: 500 }, { timeoutMs: 0 }, { intervalMs: 2_000, maxIntervalMs: 1_000 }])(
    "recusa %o antes de consultar",
    async (options) => {
      const send = api({});
      await expect(client(send).waitForOperation("op", options)).rejects.toMatchObject({
        code: "INVALID_REQUEST",
      });
      expect(send).not.toHaveBeenCalled();
    },
  );
});

describe("downloadExport", () => {
  const bytes = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  const parts = bytes.map((content, i) => ({
    id: `part-${i + 1}`,
    sequence: i,
    sha256: sha256(content),
    size: content.byteLength,
  }));
  const job = (state: string, code: string | null = null, total = 2) => ({
    id: "exp",
    selection: { kind: "document", documentId: "doc", companyId: "company", projectId: "project" },
    environment: "sandbox",
    state,
    createdAt: 1,
    expiresAt: 2,
    parts: total,
    bytes: 5,
    code,
  });
  /** A ready export with two parts; `download` may override the download route. */
  const exportApi = (download?: Route) => {
    const tickets: string[] = [];
    const send = api({
      "GET /v1/exports/exp": () => ok(job("succeeded")),
      "GET /v1/exports/exp/parts": (url) =>
        url.searchParams.get("cursor")
          ? ok({ page: [parts[1]], nextCursor: null })
          : ok({ page: [parts[0]], nextCursor: "c2" }),
      "POST /v1/export-parts/part-1/ticket": () => {
        tickets.push("part-1");
        return ok({ token: "t".repeat(71) + "1", expiresAt: 3 });
      },
      "POST /v1/export-parts/part-2/ticket": () => {
        tickets.push("part-2");
        return ok({ token: "t".repeat(71) + "2", expiresAt: 3 });
      },
      "GET /v1/export-download":
        download ??
        ((_, init) =>
          new Response(bytes[Number(header(init, "X-Download-Token")!.at(-1)) - 1], {
            headers: { "Content-Type": "application/gzip" },
          })),
    });
    return { send, tickets };
  };

  it("baixa cada parte pronta com ticket próprio, na sequência, e confere o SHA-256", async () => {
    const { send, tickets } = exportApi();
    const files = await collect(client(send).downloadExport("exp"));
    expect(files.map(({ part, bytes }) => [part.sequence, [...bytes]])).toEqual([
      [0, [1, 2, 3]],
      [1, [4, 5]],
    ]);
    expect(tickets).toEqual(["part-1", "part-2"]);
    const download = send.mock.calls.find(([url]) => href(url).endsWith("/export-download"))!;
    // O download leva só o ticket: nem a API key nem o token vão na URL.
    expect(header(download[1]!, "Authorization")).toBeUndefined();
    expect(href(download[0])).not.toContain("t".repeat(10));
  });

  it("recusa a exportação em andamento com EXPORT_NOT_READY, sem pedir ticket", async () => {
    const send = api({ "GET /v1/exports/exp": () => ok(job("running")) });
    await expect(collect(client(send).downloadExport("exp"))).rejects.toMatchObject({
      code: "EXPORT_NOT_READY",
      retryable: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(["expired", "revoked", "failed"])(
    "recusa a exportação %s com EXPORT_UNAVAILABLE",
    async (state) => {
      const send = api({ "GET /v1/exports/exp": () => ok(job(state, "EXPORT_LIMIT_EXCEEDED")) });
      const failure = collect(client(send).downloadExport("exp"));
      await expect(failure).rejects.toBeInstanceOf(FreecorpsError);
      await expect(failure).rejects.toMatchObject({ code: "EXPORT_UNAVAILABLE", retryable: false });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("propaga a revogação no meio do download, depois das partes já entregues", async () => {
    const { send } = exportApi((_, init) =>
      header(init, "X-Download-Token")!.endsWith("2")
        ? refusal(404, "NOT_FOUND", false)
        : new Response(bytes[0]),
    );
    const delivered: number[] = [];
    await expect(
      (async () => {
        for await (const { part } of client(send).downloadExport("exp"))
          delivered.push(part.sequence);
      })(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(delivered).toEqual([0]);
  });

  it("recusa o manifesto com buraco na sequência", async () => {
    const send = api({
      "GET /v1/exports/exp": () => ok(job("succeeded")),
      "GET /v1/exports/exp/parts": () =>
        ok({ page: [parts[0], { ...parts[1]!, sequence: 2 }], nextCursor: null }),
      "POST /v1/export-parts/part-1/ticket": () =>
        ok({ token: "t".repeat(71) + "1", expiresAt: 3 }),
      "GET /v1/export-download": () => new Response(bytes[0]),
    });
    const delivered: number[] = [];
    await expect(
      (async () => {
        for await (const { part } of client(send).downloadExport("exp"))
          delivered.push(part.sequence);
      })(),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(delivered).toEqual([0]);
  });

  it("recusa o manifesto com menos partes que a exportação declara", async () => {
    const { send } = exportApi();
    const routes = send.getMockImplementation()!;
    send.mockImplementation(async (input, init) =>
      href(input).endsWith("/v1/exports/exp") ? ok(job("succeeded", null, 3)) : routes(input, init),
    );
    const delivered: number[] = [];
    await expect(
      (async () => {
        for await (const { part } of client(send).downloadExport("exp"))
          delivered.push(part.sequence);
      })(),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE", detail: "manifesto com 2 de 3 partes" });
    expect(delivered).toEqual([0, 1]);
  });

  it("não espera um Retry-After acima de 60 s", async () => {
    const { send, tickets } = exportApi(() =>
      refusal(429, "RATE_LIMITED", true, { "Retry-After": "300" }),
    );
    await expect(collect(client(send).downloadExport("exp"))).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryAfterMs: 300_000,
    });
    expect(tickets).toEqual(["part-1"]);
  });

  it("recusa bytes que não conferem com o manifesto", async () => {
    const { send } = exportApi(() => new Response(new Uint8Array([9, 9, 9])));
    await expect(collect(client(send).downloadExport("exp"))).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("espera o Retry-After do limite de tickets e pede outro ticket", async () => {
    let limited = true;
    const { send, tickets } = exportApi((_, init) => {
      if (limited) {
        limited = false;
        return refusal(429, "RATE_LIMITED", true, { "Retry-After": "3" });
      }
      return new Response(bytes[Number(header(init, "X-Download-Token")!.at(-1)) - 1]);
    });
    const pending = collect(client(send).downloadExport("exp"));
    await vi.runAllTimersAsync();
    expect((await pending).length).toBe(2);
    expect(tickets).toEqual(["part-1", "part-1", "part-2"]);
  });
});

describe("importXml", () => {
  const xml = new TextEncoder().encode("<nfeProc/>");
  const files = [{ name: "nota.xml", bytes: xml }];
  it.each([false, true])(
    "aguarda operações em pares, preserva a ordem e cancela a espera irmã em erro (falha = %s)",
    async (fail) => {
      const ids = ["a", "b", "c"];
      const rows = ids.map((id) => ({
        id,
        name: id + ".xml",
        size: xml.byteLength,
        sha256: sha256(xml),
        state: "succeeded",
        operationId: id,
        generation: 1,
        code: null,
        documentId: "doc",
        versionId: "version",
        result: null,
      }));
      const reads: string[] = [];
      let release!: (response: Response) => void;
      let second!: () => void;
      const started = new Promise<void>((resolve) => {
        second = resolve;
      });
      const send = api({
        "POST /v1/imports": () => ok({ importId: "import", fileIds: ids, reused: true }),
        "GET /v1/imports/import": () => ok({ id: "import", createdAt: 1, files: rows }),
        "GET /v1/operations/a": (_, init) => {
          reads.push("a");
          return new Promise<Response>((resolve, reject) => {
            init.signal!.addEventListener("abort", () => {
              reads.push("abort:a");
              reject(new Error("aborted"));
            });
            release = resolve;
          });
        },
        "GET /v1/operations/b": () => {
          reads.push("b");
          second();
          if (fail) return refusal(404, "NOT_FOUND", false);
          return ok(operation("succeeded", { id: "b" }));
        },
        "GET /v1/operations/c": () => {
          reads.push("c");
          return ok(operation("succeeded", { id: "c" }));
        },
      });
      const result = client(send).importXml(
        { companyId: "company", files: rows.map(({ name }) => ({ name, bytes: xml })) },
        { idempotencyKey: "pedido-42" },
      );
      await Promise.race([started, result]);
      expect(reads).toEqual(["a", "b"]);
      if (fail) {
        await expect(result).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(reads).toEqual(["a", "b", "abort:a"]);
        return;
      }
      release(ok(operation("succeeded", { id: "a" })));
      expect((await result).operations.map(({ id }) => id)).toEqual(ids);
      expect(reads).toEqual(ids);
    },
  );
  /**
   * A fake import that keeps state like the API: one reservation per key, one operation per file,
   * a repeated confirmation answering the first operation.
   */
  function importApi() {
    const state = {
      reservations: new Map<string, string>(),
      file: "reserved" as string,
      operationId: null as string | null,
      uploads: 0,
      confirmations: 0,
      operationsCreated: 0,
      /** The bytes arrive and are stored, but the answer is lost. */
      failUpload: false,
      /** The bytes never arrive: nothing changes on the server. */
      dropUpload: false,
      /** The reservation expires while the bytes are on their way. */
      expireOnUpload: false,
      /** Confirmations whose answer is lost after the operation exists. */
      loseConfirmations: 0,
      /** What the reservation declared, when another content was reserved under the key. */
      reservedSha256: sha256(xml),
      loseConfirmation: false,
      loseReservation: false,
    };
    const importFile = () => ({
      id: "file",
      name: "nota.xml",
      size: xml.byteLength,
      sha256: state.reservedSha256,
      state: state.file,
      operationId: state.operationId,
      generation: state.operationId ? 1 : 0,
      code: null,
      documentId: state.file === "succeeded" ? "doc" : null,
      versionId: state.file === "succeeded" ? "version" : null,
      result: null,
    });
    const send = api({
      "POST /v1/imports": (_, init) => {
        const key = header(init, "Idempotency-Key")!;
        const reused = state.reservations.has(key);
        state.reservations.set(key, "import");
        if (state.loseReservation) {
          state.loseReservation = false;
          throw new TypeError("connection reset");
        }
        return ok({ importId: "import", fileIds: ["file"], reused });
      },
      "GET /v1/imports/import": () => ok({ id: "import", createdAt: 1, files: [importFile()] }),
      "POST /v1/imports/import/files/file/upload": () =>
        ok({ url: `${origin}/v1/import-upload`, token: "u".repeat(72), expiresAt: 3 }),
      "POST /v1/import-upload": (_, init) => {
        expect(new Uint8Array(init.body as Uint8Array)).toEqual(xml);
        if (state.expireOnUpload) {
          state.file = "expired";
          throw new TypeError("connection reset");
        }
        if (state.dropUpload) {
          state.dropUpload = false;
          throw new TypeError("connection refused");
        }
        state.uploads++;
        state.file = "uploaded";
        if (state.failUpload) {
          state.failUpload = false;
          throw new TypeError("connection reset");
        }
        return ok({ uploaded: true });
      },
      "POST /v1/imports/import/files/file/confirm": () => {
        state.confirmations++;
        if (!state.operationId) {
          state.operationId = "op";
          state.operationsCreated++;
          state.file = "queued";
        }
        if (state.loseConfirmation || state.loseConfirmations > 0) {
          state.loseConfirmation = false;
          state.loseConfirmations--;
          throw new TypeError("connection reset");
        }
        return ok({ operationId: state.operationId, reused: state.confirmations > 1 });
      },
      "GET /v1/operations/op": () => {
        state.file = "succeeded";
        return ok(operation("succeeded"));
      },
    });
    return { send, state };
  }

  it("reserva, envia, confirma e espera a operação numa chamada", async () => {
    const { send, state } = importApi();
    const result = await client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42" },
    );
    expect(result).toMatchObject({
      importId: "import",
      reused: false,
      operations: [{ id: "op", state: "succeeded" }],
    });
    expect(result.batch.files[0]).toMatchObject({ state: "succeeded", documentId: "doc" });
    expect(state).toMatchObject({ uploads: 1, confirmations: 1, operationsCreated: 1 });
    // A reserva declara o tamanho e o SHA-256 calculados dos bytes.
    const reserve = send.mock.calls.find(([url]) => href(url).endsWith("/v1/imports"))!;
    expect(JSON.parse(reserve[1]!.body as string).files).toEqual([
      { name: "nota.xml", size: xml.byteLength, sha256: sha256(xml) },
    ]);
  });

  it("com wait false devolve depois da confirmação, sem consultar a operação", async () => {
    const { send } = importApi();
    const result = await client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42", wait: false },
    );
    expect(result.operations).toEqual([]);
    expect(result.batch.files[0]).toMatchObject({ state: "queued", operationId: "op" });
    expect(send.mock.calls.some(([url]) => href(url).includes("/v1/operations/"))).toBe(false);
  });

  it("repete a reserva perdida com a mesma chave, sem outra reserva", async () => {
    const { send, state } = importApi();
    state.loseReservation = true;
    const pending = client(send, 2).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42" },
    );
    const reserve = ([url]: Parameters<typeof fetch>) => href(url).endsWith("/v1/imports");
    // O hash dos bytes vem antes da reserva; o relógio falso avança até a segunda tentativa.
    await vi.waitFor(() => expect(send.mock.calls.filter(reserve)).toHaveLength(2));
    const result = await pending;
    const reservations = send.mock.calls.filter(reserve);
    expect(reservations.map(([, init]) => header(init!, "Idempotency-Key"))).toEqual([
      "pedido-42",
      "pedido-42",
    ]);
    expect(reservations[1]![1]!.body).toBe(reservations[0]![1]!.body);
    expect(state.reservations.size).toBe(1);
    expect(result.reused).toBe(true);
    expect(state).toMatchObject({ uploads: 1, operationsCreated: 1 });
  });

  it("depois de uma queda, a nova chamada com a mesma chave retoma sem segundo efeito", async () => {
    const { send, state } = importApi();
    // O envio chega ao servidor, mas a resposta se perde; o estado persistido decide.
    state.failUpload = true;
    state.loseConfirmation = true;
    const first = await client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42", wait: false },
    );
    expect(first.batch.files[0]).toMatchObject({ operationId: "op" });
    // A confirmação perdida foi lida no lote, sem confirmar de novo.
    expect(state).toMatchObject({ uploads: 1, confirmations: 1, operationsCreated: 1 });

    const again = await client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42" },
    );
    expect(again).toMatchObject({ importId: "import", reused: true });
    expect(again.operations).toMatchObject([{ id: "op", state: "succeeded" }]);
    expect(state).toMatchObject({ uploads: 1, confirmations: 1, operationsCreated: 1 });
  });

  it("um envio que não chegou falha e a repetição com a mesma chave envia de novo", async () => {
    const { send, state } = importApi();
    state.dropUpload = true;
    await expect(
      client(send).importXml({ companyId: "company", files }, { idempotencyKey: "pedido-42" }),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    // A releitura mostrou o arquivo ainda reservado: nada foi guardado nem confirmado.
    expect(state).toMatchObject({ file: "reserved", uploads: 0, confirmations: 0 });

    const again = await client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42" },
    );
    expect(again.reused).toBe(true);
    expect(state).toMatchObject({ uploads: 1, confirmations: 1, operationsCreated: 1 });
  });

  it("um envio falho cuja reserva venceu no caminho falha com UPLOAD_EXPIRED", async () => {
    const { send, state } = importApi();
    state.expireOnUpload = true;
    const failure = await client(send)
      .importXml({ companyId: "company", files }, { idempotencyKey: "pedido-42" })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "UPLOAD_EXPIRED" });
    expect((failure as Error).cause).toMatchObject({ code: "NETWORK_ERROR" });
    expect(state).toMatchObject({ uploads: 0, confirmations: 0 });
  });

  it("duas confirmações sem resposta: a nova leitura acha a operação e não confirma de novo", async () => {
    const { send, state } = importApi();
    // A primeira releitura ainda não vê a operação; a confirmação seguinte também se perde.
    const routes = send.getMockImplementation()!;
    let hide = true;
    send.mockImplementation(async (input, init = {}) => {
      if (href(input).endsWith("/v1/imports/import") && state.confirmations === 1 && hide) {
        hide = false;
        return ok({
          id: "import",
          createdAt: 1,
          files: [
            {
              ...(await (await routes(input, init)).json()).data.files[0],
              operationId: null,
              state: "uploaded",
            },
          ],
        });
      }
      return routes(input, init);
    });
    state.loseConfirmations = 2;
    const result = await client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42", wait: false },
    );
    expect(result.batch.files[0]).toMatchObject({ operationId: "op" });
    expect(state).toMatchObject({ confirmations: 2, operationsCreated: 1 });
  });

  it("duas confirmações sem resposta e nenhuma operação no lote: o erro volta", async () => {
    const { send, state } = importApi();
    intercept(
      send,
      "/confirm",
      () => new Response("Bad Gateway", { status: 502 }),
      () => new Response("Gateway Timeout", { status: 504 }),
    );
    await expect(
      client(send).importXml(
        { companyId: "company", files },
        { idempotencyKey: "pedido-42", wait: false },
      ),
    ).rejects.toMatchObject({ status: 504 });
    expect(state).toMatchObject({ confirmations: 0, operationsCreated: 0 });
    // Três leituras do lote: a inicial e uma depois de cada confirmação perdida.
    expect(
      send.mock.calls.filter(([url]) => href(url).endsWith("/v1/imports/import")),
    ).toHaveLength(3);
  });

  it("recusa enviar bytes a um arquivo reservado para outro conteúdo", async () => {
    const { send, state } = importApi();
    state.reservedSha256 = "b".repeat(64);
    await expect(
      client(send).importXml({ companyId: "company", files }, { idempotencyKey: "pedido-42" }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
      detail: expect.stringContaining("reserva outro conteúdo"),
    });
    expect(send.mock.calls.some(([url]) => href(url).endsWith("/upload"))).toBe(false);
  });

  /** Answers the next calls to `suffix` with `answers`, in order, before the fake API. */
  function intercept(
    send: ReturnType<typeof api>,
    suffix: string,
    ...answers: ((init: RequestInit) => Response | Promise<Response>)[]
  ) {
    const routes = send.getMockImplementation()!;
    send.mockImplementation(async (input, init = {}) => {
      if (href(input).endsWith(suffix) && answers.length) return answers.shift()!(init);
      return routes(input, init);
    });
  }
  const limited = () => refusal(429, "RATE_LIMITED", true, { "Retry-After": "2" });

  it("espera o Retry-After de um 429 no ticket e na confirmação e repete", async () => {
    const { send, state } = importApi();
    intercept(send, "/upload", limited);
    intercept(send, "/confirm", limited);
    const pending = client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42" },
    );
    const done = pending.then((result) => result);
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(state.operationsCreated).toBe(1);
    });
    expect((await done).operations).toMatchObject([{ state: "succeeded" }]);
    expect(state).toMatchObject({ uploads: 1, confirmations: 1, operationsCreated: 1 });
    const confirms = send.mock.calls.filter(([url]) => href(url).endsWith("/confirm"));
    expect(confirms).toHaveLength(2);
  });

  it("depois de um 502 na confirmação, lê o lote antes de confirmar de novo", async () => {
    const { send, state } = importApi();
    // O gateway responde 502, mas a confirmação chegou: a operação já existe.
    intercept(send, "/confirm", () => {
      state.operationId = "op";
      state.operationsCreated++;
      state.file = "queued";
      return new Response("Bad Gateway", { status: 502 });
    });
    const result = await client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42", wait: false },
    );
    expect(result.batch.files[0]).toMatchObject({ operationId: "op" });
    expect(state.operationsCreated).toBe(1);
    expect(send.mock.calls.filter(([url]) => href(url).endsWith("/confirm"))).toHaveLength(1);
  });

  it("se a releitura falha, o erro traz o do envio perdido em cause", async () => {
    const { send } = importApi();
    intercept(send, "/v1/import-upload", () => {
      throw new TypeError("connection reset");
    });
    let reads = 0;
    const routes = send.getMockImplementation()!;
    send.mockImplementation(async (input, init = {}) => {
      // A primeira leitura do lote passa; a releitura depois do envio falha.
      if (href(input).endsWith("/v1/imports/import") && ++reads === 2)
        return refusal(404, "NOT_FOUND", false);
      return routes(input, init);
    });
    const failure = await client(send)
      .importXml({ companyId: "company", files }, { idempotencyKey: "pedido-42" })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "NOT_FOUND" });
    expect((failure as Error).cause).toMatchObject({ code: "NETWORK_ERROR" });
  });

  it("o WAIT_TIMEOUT da importação diz qual importação acompanhar", async () => {
    const { send } = importApi();
    const routes = send.getMockImplementation()!;
    send.mockImplementation(async (input, init = {}) =>
      href(input).endsWith("/v1/operations/op") ? ok(operation("running")) : routes(input, init),
    );
    const pending = client(send).importXml(
      { companyId: "company", files },
      { idempotencyKey: "pedido-42", wait: { timeoutMs: 3_000 } },
    );
    let failure: unknown;
    void pending.catch((error: unknown) => (failure = error));
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(failure).toBeDefined();
    });
    expect(failure).toMatchObject({
      code: "WAIT_TIMEOUT",
      detail: expect.stringContaining("importação import"),
    });
  });

  it("recusa a reserva vencida sem pedir ticket", async () => {
    const { send, state } = importApi();
    state.file = "expired";
    await expect(
      client(send).importXml({ companyId: "company", files }, { idempotencyKey: "pedido-42" }),
    ).rejects.toMatchObject({ code: "UPLOAD_EXPIRED" });
    expect(send.mock.calls.some(([url]) => href(url).endsWith("/upload"))).toBe(false);
  });

  it("recusa opção de espera inválida antes de reservar", async () => {
    const { send } = importApi();
    await expect(
      client(send).importXml(
        { companyId: "company", files },
        { idempotencyKey: "pedido-42", wait: { intervalMs: 100 } },
      ),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(send).not.toHaveBeenCalled();
  });

  it("exige a chave de idempotência", async () => {
    const { send } = importApi();
    await expect(
      client(send).importXml({ companyId: "company", files }, { idempotencyKey: "" }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REQUIRED" });
    expect(send).not.toHaveBeenCalled();
  });
});
