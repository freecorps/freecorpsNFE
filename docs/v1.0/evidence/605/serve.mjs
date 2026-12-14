// Serve o build do console como o Worker: /assets imutável, demais rotas recebem console.html,
// /api/auth/* vai para o site Convex local, e texto sai comprimido (gzip), como a Cloudflare
// entrega (com brotli). Cópia de ../565/serve.mjs com a compressão, só para medir (#605).
//   node serve.mjs <porta> <authUrl> <dist>
import { createServer, request as httpRequest } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const [port, authUrl, distArg] = process.argv.slice(2);
const dist =
  (distArg
    ? resolve(distArg)
    : fileURLToPath(new URL("../../../../apps/console/dist", import.meta.url))) + sep;
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
};
const target = new URL(authUrl);
const compressible = /^(text\/|application\/(json|wasm)|image\/svg)/;
function send(req, res, status, headers, body) {
  if (
    compressible.test(headers["content-type"]) &&
    /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")
  ) {
    body = gzipSync(body);
    headers = { ...headers, "content-encoding": "gzip", vary: "accept-encoding" };
  }
  res.writeHead(status, { ...headers, "content-length": body.length });
  res.end(body);
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/auth/")) {
    const headers = { ...req.headers, host: target.host };
    const upstream = httpRequest(
      { host: target.hostname, port: target.port, path: req.url, method: req.method, headers },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
    return;
  }
  const file = normalize(join(dist, decodeURIComponent(url.pathname)));
  try {
    if (!file.startsWith(dist) || !(await stat(file)).isFile()) throw new Error("spa");
    const body = await readFile(file);
    send(
      req,
      res,
      200,
      {
        "content-type": types[extname(file)] ?? "application/octet-stream",
        "cache-control": url.pathname.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      },
      body,
    );
  } catch {
    const body = await readFile(join(dist, "console.html"));
    send(req, res, 200, { "content-type": types[".html"], "cache-control": "no-store" }, body);
  }
}).listen(Number(port), "127.0.0.1");
console.log(`serve: http://localhost:${port}`);
