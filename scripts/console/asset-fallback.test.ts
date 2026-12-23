import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { adLandingRoutes } from "../../apps/console/ad-click-links.ts";
import { isPageRequest, serveAsset } from "../../apps/console/asset-fallback.ts";
import { checkConsoleWorker } from "../lib/console.mjs";
import { releaseWorker } from "../lib/platform-release.mjs";
import { repoUrl } from "../lib/repo-root.mjs";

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

describe("configuração dos assets publicados", () => {
  const root = "/repo";
  const target = {
    worker: "w",
    accountId: "0".repeat(32),
    frontend: "https://nfe.example",
    api: "https://api.nfe.example",
    site: "https://site.example",
  };
  it("publica a instalação só nos domínios do operador, sem subdomínio workers.dev", () => {
    const example = JSON.parse(
      readFileSync(new URL("deploy/selfhost/wrangler.example.json", repoUrl), "utf8"),
    );
    // A copy of the example is what an operator publishes; a workers.dev host would answer
    // outside the origins the proxy checks and the backend trusts.
    for (const config of [releaseWorker(target, root), example]) {
      expect(config.workers_dev).toBe(false);
      expect(config.preview_urls).toBe(false);
    }
  });

  it("deixa o fallback ao Worker em todos os Workers do console", () => {
    const validation = JSON.parse(
      readFileSync(new URL("apps/console/wrangler.json", repoUrl), "utf8"),
    );
    const example = JSON.parse(
      readFileSync(new URL("deploy/selfhost/wrangler.example.json", repoUrl), "utf8"),
    );
    for (const config of [releaseWorker(target, root), validation, example]) {
      expect(config.assets.not_found_handling).toBe("none");
      // #425: the landing and the guides pass through the Worker, which carries an ad click;
      // `/docs/*` sends `/docs/404` there too.
      expect(config.assets.run_worker_first).toEqual(expect.arrayContaining(adLandingRoutes));
      // Wrangler refuses a rule that another `/*` rule already covers.
      const rules: string[] = config.assets.run_worker_first;
      for (const rule of rules)
        for (const wide of rules.filter((other) => other !== rule && other.endsWith("/*")))
          expect(rule.startsWith(wide.slice(0, -1)) && !rule.startsWith("!")).toBe(false);
    }
    expect(() =>
      checkConsoleWorker({
        ...validation,
        assets: { ...validation.assets, not_found_handling: "single-page-application" },
      }),
    ).toThrow();
  });

  it("guarda por um ano só os nomes com hash do console e da documentação", () => {
    const rules = readFileSync(new URL("apps/console/public/_headers", repoUrl), "utf8")
      .split(/\n(?=\S)/)
      .filter((block) => !block.startsWith("#"));
    const cache = (path: string) =>
      rules
        .filter((block) => block.startsWith(`${path}\n`))
        .map((block) => block.split("\n").filter((line) => line.includes("Cache-Control")));
    expect(cache("/*")).toEqual([["  Cache-Control: no-store"]]);
    for (const path of ["/assets/*", "/docs/assets/*"])
      expect(cache(path)).toEqual([
        ["  ! Cache-Control", "  Cache-Control: public, max-age=31536000, immutable"],
      ]);
    expect(
      rules.filter((block) => block.includes("immutable")).map((b) => b.split("\n")[0]),
    ).toEqual(["/assets/*", "/docs/assets/*"]);
  });

  it("revalida os estáticos de nome fixo e mantém no-store no resto", () => {
    const rules = readFileSync(new URL("apps/console/public/_headers", repoUrl), "utf8")
      .split(/\n(?=\S)/)
      .filter((block) => !block.startsWith("#"));
    // landing.css, the fonts and the poster are cited by their hashed copies under /assets/
    // (#574); the fixed addresses stay for theme.js, the licenses and the share preview.
    // The search index (#1023) too: with the ETag, opening the search again costs a 304.
    const fixed = ["/theme.js", "/docs/search.json", "/fonts/*", "/landing/*"];
    // Browsers ask for these by name; the home-screen icons and the manifest (#633) too.
    const favicons = [
      "/favicon.ico",
      "/favicon.png",
      "/apple-touch-icon.png",
      "/manifest.webmanifest",
      "/icons/*",
    ];
    for (const path of [...fixed, ...favicons])
      expect(rules.filter((block) => block.startsWith(`${path}\n`))).toEqual([
        `${path}\n  ! Cache-Control\n  Cache-Control: no-cache\n`,
      ]);
    // Só esses e os nomes com hash desligam o no-store de /*: HTML, docs.data,
    // robots.txt e os exemplos para baixar continuam sem cópia.
    expect(
      rules.filter((block) => block.includes("! Cache-Control")).map((b) => b.split("\n")[0]),
    ).toEqual(["/assets/*", "/docs/assets/*", ...fixed, ...favicons]);
  });
});
