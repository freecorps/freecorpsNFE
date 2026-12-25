import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { securityHeaders } from "./security-headers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const env = {
  BACKEND_SITE_URL: "https://backend.example.invalid",
  CONSOLE_ORIGIN: "https://console.example.invalid",
  API_ORIGIN: "https://api.example.invalid",
};
const validationOrigin = "https://freecorpsnfe-validation.freecorps.workers.dev";
const browser = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

// By a computed path, as in security-headers.test.ts: a static import would pull the Workers types.
type Fetch = (request: Request, env: unknown, ctx?: unknown) => Promise<Response>;
type Worker = { default: { fetch: Fetch } };
const load = async (path: string) =>
  ((await import(/* @vite-ignore */ path)) as Worker).default.fetch;
const installed = await load(["../../deploy/selfhost/worker", "ts"].join("."));
const validation = await load(["./worker", "ts"].join("."));
const ctx = { waitUntil: () => {} };

// The asset layer of a build: the panel's HTML and a few files; the rest is a miss.
const files: Record<string, string> = {
  "/": "landing",
  "/console": "painel",
  "/build.json": "{}",
  "/docs/primeira-chamada": "guia",
  "/assets/app-12345678.js": "export {};",
};
const assets = {
  fetch: async (request: Request) => {
    const file = files[new URL(request.url).pathname];
    return new Response(file ?? null, { status: file === undefined ? 404 : 200 });
  },
};
const ask = (url: string, accept = "*/*", method = "GET") =>
  new Request(url, { method, headers: { Accept: accept } });

describe("endereço da API fora do host da API (#1266)", () => {
  it.each([
    ["instalação", installed, env.CONSOLE_ORIGIN],
    ["validação", validation, validationOrigin],
  ] as const)("responde 404 em JSON em todo método e Accept: %s", async (_name, fetch, origin) => {
    for (const path of [
      "/v1",
      "/v1/",
      "/v1/documents",
      "/v1/documents/?limit=1",
      "/v1/x.json",
      "//v1/documents",
    ])
      await expectRefused(fetch, origin + path);
    for (const path of ["/health", "/health/", "/health?x=1"])
      await expectRefused(fetch, origin + path);
  });

  async function expectRefused(fetch: Fetch, url: string) {
    for (const method of ["GET", "HEAD", "POST", "OPTIONS"])
      for (const accept of ["*/*", browser, "application/json"]) {
        const label = `${method} ${url} ${accept}`;
        const response = await fetch(ask(url, accept, method), { ...env, ASSETS: assets }, ctx);
        expect(response.status, label).toBe(404);
        expect(response.headers.get("Content-Type"), label).toContain("application/json");
        expect(response.headers.get("Cache-Control"), label).toBe("no-store");
        expect(response.headers.get("Access-Control-Allow-Origin"), label).toBeNull();
        if (method === "HEAD") continue;
        expect(await response.json(), label).toMatchObject({
          error: { code: "NOT_FOUND", reason: "UNKNOWN_ROUTE", retryable: false },
          requestId: response.headers.get("X-Request-Id"),
        });
      }
  }

  it("diz o endereço certo a quem chamou o do Painel", async () => {
    const response = await installed(
      ask(`${env.CONSOLE_ORIGIN}/v1/documents`),
      { ...env, ASSETS: assets },
      ctx,
    );
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain(
      env.API_ORIGIN,
    );
  });

  it("não toca em página, arquivo, guia nem rota do Painel de nome parecido", async () => {
    for (const [path, body] of [
      ["/", "landing"],
      ["/login", "painel"],
      ["/app/v1/health", "painel"],
      ["/v10", "painel"],
      ["/healthy", "painel"],
      ["/build.json", "{}"],
      ["/docs/primeira-chamada", "guia"],
      ["/assets/app-12345678.js", "export {};"],
    ]) {
      const response = await installed(
        ask(env.CONSOLE_ORIGIN + path),
        { ...env, ASSETS: assets },
        ctx,
      );
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toBe(body);
    }
  });
});

describe("exceção do Worker (#1266)", () => {
  const secretMessage = "falha interna sintética em 203.0.113.7";
  /** The proxies read `cf` before they sign, and the console's pages come from the asset layer. */
  const broken = {
    ...env,
    AUTH_PROXY_SECRET: "a".repeat(64),
    ASSETS: {
      fetch: async () => {
        throw new Error(secretMessage);
      },
    },
  };
  async function fail(url: string, accept?: string, method?: string) {
    // The report of the exception to the backend (error-relay.test.ts) stays inside the test.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const request = ask(url, accept, method);
    request.headers.set("cf-connecting-ip", "203.0.113.7");
    request.headers.set("Origin", env.CONSOLE_ORIGIN);
    Object.defineProperty(request, "cf", {
      get() {
        throw new Error(secretMessage);
      },
    });
    const response = await installed(request, broken, ctx);
    const body = await response.text();
    const requestId = response.headers.get("X-Request-Id");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    for (const [name, value] of Object.entries(securityHeaders))
      expect(response.headers.get(name), name).toBe(value);
    expect(body).not.toMatch(/sintética|203\.0\.113|Error|\.ts\b|stack/);
    // The log finds the reference the person holds, without the message.
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(JSON.parse(line)).toMatchObject({ type: "worker_exception", requestId });
    expect(line).not.toContain("sintética");
    return { response, body, requestId };
  }

  it("no host da API, responde o corpo de erro da API, também a quem navega", async () => {
    for (const accept of ["*/*", browser]) {
      const { response, body, requestId } = await fail(`${env.API_ORIGIN}/v1/documents`, accept);
      expect(response.status).toBe(503);
      expect(JSON.parse(body)).toEqual({
        error: {
          code: "UNAVAILABLE",
          message: "A API não está disponível agora. Tente de novo em instantes.",
          retryable: true,
        },
        requestId,
      });
    }
  });

  it("na navegação, responde uma página em português que não carrega nada", async () => {
    for (const path of ["/app/exemplo?<script>", "/api/auth/callback"]) {
      const { response, body, requestId } = await fail(env.CONSOLE_ORIGIN + path, browser);
      expect(response.status, path).toBe(500);
      expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(body).toContain('<html lang="pt-BR">');
      expect(body).toContain(requestId!);
      expect(body).not.toMatch(/<script|<link|<img|src=|url\(|@import/);
      const policy = response.headers.get("Content-Security-Policy")!;
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain(`'nonce-${/<style nonce="([^"]+)">/.exec(body)![1]}'`);
    }
    const head = await fail(`${env.CONSOLE_ORIGIN}/login`, browser, "HEAD");
    expect(head.body).toBe("");
  });

  it("a dado, envio ou fetch do Painel, responde JSON curto", async () => {
    for (const [path, accept, method] of [
      ["/dados.json", "application/json", "GET"],
      ["/api/auth/get-session", "*/*", "GET"],
      ["/api/auth/sign-in/email", browser, "POST"],
    ] as const) {
      const { response, body } = await fail(env.CONSOLE_ORIGIN + path, accept, method);
      expect(response.status, path).toBe(500);
      expect(JSON.parse(body), path).toEqual({ code: "WORKER_ERROR" });
    }
  });
});
