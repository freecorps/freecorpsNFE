import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { securityHeaders } from "./security-headers";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
afterEach(() => vi.unstubAllGlobals());

const secret = "a".repeat(64);
const installation = {
  BACKEND_SITE_URL: "https://backend.example.invalid",
  CONSOLE_ORIGIN: "https://console.example.invalid",
  API_ORIGIN: "https://api.example.invalid",
  AUTH_PROXY_SECRET: secret,
};
// The asset layer: nothing listed, so every address is a miss for the Worker's fallback.
const assets = { fetch: async () => new Response(null, { status: 404 }) };

function edge(url: string, headers: Record<string, string> = {}) {
  const request = new Request(url, { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } });
  Object.defineProperty(request, "cf", { value: {} });
  return request;
}
function expectProtected(response: Response) {
  for (const [name, value] of Object.entries(securityHeaders))
    expect(response.headers.get(name), name).toBe(value);
}
// By a computed path: a static import would pull the Workers runtime types of the entry points
// into the platform's type program, where they clash with the DOM ones.
type Worker = { default: { fetch: (request: Request, env: unknown) => Promise<Response> } };
const load = (path: string) => import(/* @vite-ignore */ path) as Promise<Worker>;
const { fetch: validation } = (await load(["./worker", "ts"].join("."))).default;
const { fetch: installed } = (await load(["../../deploy/selfhost/worker", "ts"].join("."))).default;

describe("cabeçalhos de segurança nas respostas do Worker", () => {
  it("protege a recusa do proxy de autenticação e o 404 do fallback na validação", async () => {
    const refused = await validation(
      edge("https://freecorpsnfe-validation.freecorps.workers.dev/api/auth/get-session", {
        Origin: "https://outro.example.invalid",
      }),
      { ASSETS: assets },
    );
    expect(refused.status).toBe(403);
    expectProtected(refused);
    const missing = await validation(
      edge("https://freecorpsnfe-validation.freecorps.workers.dev/nao-existe.js"),
      { ASSETS: assets },
    );
    expect(missing.status).toBe(404);
    expectProtected(missing);
  });

  it("protege a recusa por configuração da API e da autenticação na instalação", async () => {
    const env = { ...installation, AUTH_PROXY_SECRET: undefined, ASSETS: assets };
    const api = await installed(edge(`${installation.API_ORIGIN}/v1/documents`), env);
    expect(api.status).toBe(503);
    expectProtected(api);
    const auth = await installed(edge(`${installation.CONSOLE_ORIGIN}/api/auth/get-session`), env);
    expect(auth.status).toBe(503);
    expectProtected(auth);
  });

  it("leva a landing e os guias do host da API para o site, sem tocar nas rotas da API", async () => {
    const env = { ...installation, ASSETS: assets };
    for (const path of ["/", "/docs", "/docs/conceitos?gclid=abc"]) {
      const moved = await installed(edge(`${installation.API_ORIGIN}${path}`), env);
      expect(moved.status, path).toBe(301);
      expect(moved.headers.get("Location"), path).toBe(`${installation.CONSOLE_ORIGIN}${path}`);
      expectProtected(moved);
    }
    // Not a read of a page: the API's own 404, as before.
    const posted = await installed(
      new Request(`${installation.API_ORIGIN}/`, { method: "POST" }),
      env,
    );
    expect(posted.status).toBe(404);
    const route = await installed(edge(`${installation.API_ORIGIN}/nao-existe`), env);
    expect(route.status).toBe(404);
    expect(route.headers.get("Location")).toBeNull();
  });

  it("substitui o que o backend manda ao repassar a API, sem mudar status nem corpo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { code: "NOT_FOUND" },
          {
            status: 404,
            headers: { "Strict-Transport-Security": "max-age=0", "X-Request": "kept" },
          },
        ),
      ),
    );
    const response = await installed(edge(`${installation.API_ORIGIN}/v1/documents/x`), {
      ...installation,
      ASSETS: assets,
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "NOT_FOUND" });
    expect(response.headers.get("X-Request")).toBe("kept");
    expectProtected(response);
  });

  it("mantém o cookie da sessão ao repassar a autenticação", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ session: null }, { headers: { "set-better-auth-cookie": "synthetic" } }),
      ),
    );
    const origin = "https://freecorpsnfe-validation.freecorps.workers.dev";
    const response = await validation(edge(`${origin}/api/auth/get-session`, { Origin: origin }), {
      ASSETS: assets,
      AUTH_PROXY_SECRET: secret,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("set-better-auth-cookie")).toBe("synthetic");
    expect(await response.json()).toEqual({ session: null });
    expectProtected(response);
  });

  it("usa nos arquivos estáticos os mesmos valores do Worker", () => {
    const rules = read("./public/_headers")
      .split(/\n(?=\S)/)
      .find((block) => block.startsWith("/*\n"));
    expect(rules).toBeDefined();
    for (const [name, value] of Object.entries(securityHeaders))
      expect(rules!).toContain(`\n  ${name}: ${value}\n`);
  });
});

describe("security.txt", () => {
  const fields = read("./public/.well-known/security.txt")
    .trim()
    .split("\n")
    .map((line) => line.split(/: (.*)/s) as [string, string]);

  it("aponta os canais privados do SECURITY.md e tem validade explícita", () => {
    const policy = read("../../SECURITY.md");
    const contacts = fields.filter(([name]) => name === "Contact").map(([, value]) => value);
    const mail = /`([^`]+@[^`]+)`/.exec(policy)?.[1];
    expect(contacts).toEqual([
      `mailto:${mail}`,
      "https://github.com/freecorps/freecorpsNFE/security/advisories/new",
    ]);
    const expires = fields.filter(([name]) => name === "Expires").map(([, value]) => value);
    expect(expires).toHaveLength(1);
    expect(new Date(expires[0]!).toISOString()).toBe(expires[0]);
    // Every line is a field of RFC 9116; an unknown or misspelt one is ignored by readers.
    for (const [name] of fields)
      expect(["Contact", "Expires", "Policy", "Preferred-Languages"]).toContain(name);
  });
});
