import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { securityHeaders } from "./security-headers";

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
});
