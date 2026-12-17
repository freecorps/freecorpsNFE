import { describe, expect, it } from "vite-plus/test";
import { isPageRequest, serveAsset } from "../../apps/console/asset-fallback.ts";

// The asset layer with `not_found_handling: "none"`: a listed file or 404 with
// no body. Each answer carries the header of the address asked, as `_headers`.
const files: Record<string, string> = {
  "/": "<title>landing</title>",
  "/console": "<title>painel</title>",
  "/docs/404": "<h1>Página não encontrada</h1>",
  "/assets/app-12345678.js": "export {};",
};
const asked: string[] = [];
const assets = {
  async fetch(input: Request): Promise<Response> {
    const { pathname } = new URL(input.url);
    asked.push(`${input.method} ${pathname}${input.headers.has("If-None-Match") ? " (cond)" : ""}`);
    if (!(pathname in files))
      return new Response(null, {
        status: 404,
        headers: { "Cache-Control": "public, max-age=31536000, immutable" },
      });
    return new Response(input.method === "HEAD" ? null : files[pathname], {
      headers: { "Content-Type": "text/html", "X-Asked": pathname, "Cache-Control": "no-store" },
    });
  },
};

const html = "text/html,application/xhtml+xml,*/*;q=0.8";
const get = (path: string, accept = html, method = "GET") =>
  serveAsset(
    new Request(`https://nfe.example${path}`, {
      method,
      headers: { Accept: accept, "If-None-Match": '"x"' },
    }),
    assets,
  );

describe("fallback dos arquivos estáticos", () => {
  it("deixa a landing e os guias em cache revalidado, e o painel e os dados sem cópia", async () => {
    // The asset layer answers 304 when the ETag matches, with the rules of `/*` (no-store).
    const pages = new Set([
      "/",
      "/docs/",
      "/docs/contrato",
      "/console",
      "/docs.data",
      "/docs/contrato.data",
    ]);
    const layer = {
      async fetch(input: Request) {
        const { pathname } = new URL(input.url);
        if (!pages.has(pathname)) return new Response(null, { status: 404 });
        const fresh = input.headers.get("If-None-Match") === '"v1"';
        return new Response(fresh || input.method === "HEAD" ? null : pathname, {
          status: fresh ? 304 : 200,
          headers: { ETag: '"v1"', "Cache-Control": "no-store", "X-Asked": pathname },
        });
      },
    };
    const ask = (path: string, headers: Record<string, string> = {}) =>
      serveAsset(
        new Request(`https://nfe.example${path}`, { headers: { Accept: html, ...headers } }),
        layer,
      );
    for (const path of ["/", "/docs/", "/docs/contrato"]) {
      const first = await ask(path);
      expect(first.status, path).toBe(200);
      expect(first.headers.get("Cache-Control"), path).toBe("no-cache");
      expect(first.headers.get("ETag"), path).toBe('"v1"');
      expect(await first.text(), path).toBe(path);
      // The repeat visit: a 304 that keeps the copy revalidated.
      const again = await ask(path, { "If-None-Match": '"v1"' });
      expect(again.status, path).toBe(304);
      expect(again.headers.get("Cache-Control"), path).toBe("no-cache");
    }
    // The panel's HTML, also the answer to its deep links, and the guides' data keep no-store.
    for (const path of ["/console", "/login", "/docs.data", "/docs/contrato.data"]) {
      const response = await ask(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("Cache-Control"), path).toBe("no-store");
    }
    // A missing guide is the 404 page, never kept.
    const missing = await ask("/docs/inexistente");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Cache-Control")).not.toBe("no-cache");
  });

  it("entrega o arquivo existente como a camada de assets o serviu", async () => {
    const response = await get("/assets/app-12345678.js", "*/*");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("export {};");
  });

  it.each(["/assets/nao-existe.js", "/docs/assets/nao-existe.js", "/favicon.ico", "/algo.png"])(
    "responde 404 curto e sem cache a %s, mesmo pedindo HTML",
    async (path) => {
      for (const accept of ["*/*", html]) {
        const response = await get(path, accept);
        expect(response.status).toBe(404);
        expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(await response.text()).not.toContain("<");
      }
    },
  );

  it.each(["/login", "/app/acme/companies/x", "/console/privacidade", "/qualquer.html"])(
    "mantém o acesso direto e a recarga de %s no console.html, sem a landing, com noindex",
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("X-Asked")).toBe("/console");
      expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow, noarchive");
      expect(await response.text()).toContain("painel");
    },
  );

  // /docs/404 is a file: run_worker_first (`/docs/*`) sends it here, and it answers 404 too.
  it.each(["/docs/pagina-inexistente", "/docs/api/inexistente", "/docs/velha.html", "/docs/404"])(
    "abre a página de não encontrado da documentação em %s, com status 404",
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(response.headers.get("X-Asked")).toBe("/docs/404");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.text()).toContain("Página não encontrada");
    },
  );

  it("não serve página a dados, métodos de escrita ou HEAD sem corpo", async () => {
    expect((await get("/login", "application/json")).status).toBe(404);
    expect((await get("/docs/pagina.data", "*/*")).status).toBe(404);
    expect((await get("/login", html, "POST")).status).toBe(404);
    const head = await get("/docs/pagina-inexistente", html, "HEAD");
    expect(head.status).toBe(404);
    expect(await head.text()).toBe("");
    expect(asked).toContain("HEAD /docs/404");
    // A 304 could not become a page: the fallback asks without the condition.
    expect(asked).not.toContain("GET /console (cond)");
    expect(asked).not.toContain("GET /docs/404 (cond)");
  });

  it("reconhece navegação pelo Accept e pela extensão do último segmento", () => {
    const page = (path: string, accept = html) =>
      isPageRequest(new Request(`https://nfe.example${path}`, { headers: { Accept: accept } }));
    expect(page("/app/acme")).toBe(true);
    expect(page("/docs/")).toBe(true);
    expect(page("/v1.0/guia")).toBe(true);
    expect(page("/assets/x.js")).toBe(false);
    expect(page("/assets/x.js", "*/*")).toBe(false);
    // The publication smoke reads /login and /console with fetch's */*.
    expect(page("/login", "*/*")).toBe(true);
    expect(page("/login", "text/*;q=0.5")).toBe(true);
    expect(page("/login", "application/json")).toBe(false);
    expect(page("/login", "image/avif,image/webp")).toBe(false);
    expect(page("/login", "text/html;q=0, application/json")).toBe(false);
    expect(isPageRequest(new Request("https://nfe.example/login"))).toBe(true);
  });
});
