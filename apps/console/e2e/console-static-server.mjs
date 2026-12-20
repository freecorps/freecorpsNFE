// Servidor local do build de produção do console, para o benchmark de navegação.
//
// Faz o papel do Worker (apps/console/worker.ts): serve `dist/` com fallback de SPA e encaminha
// `/api/auth/*` ao site do Convex local, copiando só os cabeçalhos que o auth-proxy copia. O
// backend local aceita apenas a origem do seu SITE_URL (o Vite do worktree), então o encaminhamento
// troca `Origin` por ela, como o Worker faz com a origem publicada. Sem assinatura: o backend
// local não exige o proxy assinado. Os assets saem com gzip e `Cache-Control: no-store`, sem o
// cache que o `_headers` do build dá a `/assets/*` e aos estáticos de nome fixo. A CSP de produção fica de fora porque bloquearia o Convex local.
//
// Um pedido malformado não derruba o processo do benchmark: pathname que não decodifica recebe
// 400 e qualquer outra falha do pedido recebe 500, ou fecha a conexão se a resposta já começou.
// Só sai arquivo cujo caminho real, depois de seguir symlinks, continua dentro do build.
import { createServer } from "node:http";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".data": "application/octet-stream",
};
const compressible = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".xml", ".txt"]);

/**
 * Sobe o servidor em 127.0.0.1. `dist` é a pasta do build; `convexSite` o site HTTP do Convex
 * local; `authOrigin` o SITE_URL do backend. `onAuth(path)` é chamado a cada pedido de auth.
 *
 * @param {{ dist: string, convexSite: string, authOrigin: string, port?: number,
 *   onAuth?: (path: string) => void }} options
 */
export async function startConsoleServer({ dist, convexSite, authOrigin, port = 0, onAuth }) {
  const root = realpathSync(dist);
  const cache = new Map();
  function file(path) {
    const hit = cache.get(path);
    if (hit) return hit;
    const body = readFileSync(path);
    const ext = extname(path);
    const entry = {
      body,
      gzip: compressible.has(ext) ? gzipSync(body, { level: 6 }) : null,
      type: types[ext] ?? "application/octet-stream",
    };
    cache.set(path, entry);
    return entry;
  }
  function inside(path) {
    const rest = relative(root, path);
    return rest !== "" && !isAbsolute(rest) && rest.split(sep)[0] !== "..";
  }
  // `pathname` já decodificado. Devolve o caminho real do arquivo, ou null para o fallback.
  function resolveAsset(pathname) {
    const clean = normalize(pathname);
    for (const candidate of [clean, `${clean}.html`, join(clean, "index.html")]) {
      let real;
      try {
        real = realpathSync(join(root, candidate));
      } catch {
        continue; // não existe, ou o nome não é um caminho válido (por exemplo, com NUL)
      }
      // Um rebuild pode apagar o arquivo entre o realpath e o stat: vira fallback, não exceção.
      if (inside(real) && statSync(real, { throwIfNoEntry: false })?.isFile()) return real;
    }
    return null;
  }
  async function auth(request, response, url) {
    onAuth?.(url.pathname);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const headers = { Origin: authOrigin, "Content-Type": "application/json" };
    for (const name of ["better-auth-cookie", "authorization", "user-agent"])
      // Vazio também conta: o plugin cross-domain decide pela presença do cabeçalho.
      if (request.headers[name] !== undefined) headers[name] = request.headers[name];
    try {
      const upstream = await fetch(convexSite + url.pathname + url.search, {
        method: request.method,
        headers,
        body: request.method === "POST" ? Buffer.concat(chunks) : undefined,
        redirect: "manual",
      });
      const out = { "Cache-Control": "no-store" };
      for (const name of ["content-type", "set-better-auth-cookie", "retry-after", "x-retry-after"])
        if (upstream.headers.has(name)) out[name] = upstream.headers.get(name);
      response.writeHead(upstream.status, out);
      response.end(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      response.writeHead(503, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: "AUTH_UPSTREAM_UNAVAILABLE" }));
    }
  }
  function fail(response, status) {
    if (response.headersSent) response.destroy();
    else response.writeHead(status).end();
  }
  function handle(request, response) {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/auth/")) {
      if (!["GET", "POST"].includes(request.method)) {
        response.writeHead(405).end();
        return;
      }
      auth(request, response, url).catch(() => fail(response, 500));
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      fail(response, 400);
      return;
    }
    // Fallback de SPA: o que não é arquivo recebe o console.html, como no Worker.
    const path = resolveAsset(pathname) ?? join(root, "console.html");
    const entry = file(path);
    const gzip = entry.gzip && /\bgzip\b/.test(request.headers["accept-encoding"] ?? "");
    response.writeHead(200, {
      "Content-Type": entry.type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(gzip ? { "Content-Encoding": "gzip", Vary: "Accept-Encoding" } : {}),
    });
    response.end(gzip ? entry.gzip : entry.body);
  }
  const server = createServer((request, response) => {
    try {
      handle(request, response);
    } catch {
      fail(response, 500);
    }
  });
  server.keepAliveTimeout = 60_000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    port: server.address().port,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
