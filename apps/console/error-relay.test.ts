import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { relayClientError, reportWorkerError } from "./error-relay";
import { verifyAuthRequest } from "../../platform/auth-transport";

// Relógio fixo para a assinatura (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-12-11T15:00:00Z"));
afterAll(() => vi.useRealTimers());
afterEach(() => vi.unstubAllGlobals());

const consoleOrigin = "https://console.example.invalid";
const target = { site: "https://backend.example.invalid", consoleOrigin, secret: "c".repeat(64) };
const report = {
  source: "console",
  kind: "TypeError",
  where: "/_authenticated/app/$organizationSlug/documents",
  message: "Falha em 11.222.333/0001-81 para pessoa@cliente.invalid",
  frame: "assets/documents-abc.js:1:2345",
};

function incoming(
  body: unknown = report,
  headers: Record<string, string> = {},
  method = "POST",
  url = `${consoleOrigin}/api/errors`,
) {
  const request = new Request(url, {
    method,
    headers: {
      Origin: consoleOrigin,
      "cf-connecting-ip": "203.0.113.7",
      cookie: "better-auth.session=sintetica",
      ...headers,
    },
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  Object.defineProperty(request, "cf", { value: {} });
  return request;
}

/** Roda o relé e espera o envio que ele deixou para depois da resposta. */
async function relay(request: Request) {
  const later: Promise<unknown>[] = [];
  const response = await relayClientError(request, target, (promise) => later.push(promise));
  await Promise.all(later);
  return { response, later };
}

describe("relé de erros do Worker (#665)", () => {
  it("responde 204 e entrega ao backend só o relato saneado, assinado, sem cookie", async () => {
    const fetch = vi.fn(async (request: Request) => {
      expect(request.url).toBe("https://backend.example.invalid/errors");
      expect(request.headers.get("cookie")).toBeNull();
      const bytes = new Uint8Array(await request.arrayBuffer());
      expect(await verifyAuthRequest(request, bytes, target.secret)).toBe("203.0.113.7");
      const sent = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      // A mensagem não é uma frase do motor: não sai.
      expect(sent).toEqual({
        source: "console",
        kind: "TypeError",
        where: report.where,
        frame: report.frame,
      });
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetch);
    const { response } = await relay(incoming());
    expect(response.status).toBe(204);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recusa outra origem, outro método, corpo grande, JSON inválido e a origem worker", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const cases: [Request, number][] = [
      [incoming(report, { Origin: "https://other.example.invalid" }), 403],
      [incoming(report, { "sec-fetch-site": "cross-site" }), 403],
      [incoming(report, {}, "POST", "https://other.example.invalid/api/errors"), 403],
      [incoming(report, {}, "GET"), 405],
      [incoming({ ...report, message: "x".repeat(5_000) }), 413],
      [incoming("{não é json"), 400],
      [incoming({ ...report, source: "worker" }), 400],
    ];
    for (const [request, status] of cases)
      expect((await relay(request)).response.status, request.url).toBe(status);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sem segredo do proxy, responde e não entrega", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const later: Promise<unknown>[] = [];
    const response = await relayClientError(incoming(), { ...target, secret: undefined }, (p) =>
      later.push(p),
    );
    await Promise.all(later);
    expect(response.status).toBe(204);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a falha da entrega não muda a resposta", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect((await relay(incoming())).response.status).toBe(204);
  });

  it("relata a exceção do próprio Worker com a parte que falhou, sem o endereço", async () => {
    const fetch = vi.fn(async (request: Request) => {
      const bytes = new Uint8Array(await request.arrayBuffer());
      expect(await verifyAuthRequest(request, bytes, target.secret)).toBe("203.0.113.7");
      expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({
        source: "worker",
        kind: "TypeError",
        where: "worker:auth",
        message: "Cannot read properties of null (reading 'headers')",
      });
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetch);
    const later: Promise<unknown>[] = [];
    reportWorkerError(
      new TypeError("Cannot read properties of null (reading 'headers')"),
      "auth",
      incoming(),
      target,
      (promise) => later.push(promise),
    );
    await Promise.all(later);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
