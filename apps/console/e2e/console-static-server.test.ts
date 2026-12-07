// e2e/ fica fora do tsconfig do console; lido sozinho, este arquivo precisa dos tipos do Node.
/// <reference types="node" />
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { startConsoleServer } from "./console-static-server.mjs";

let root: string;
let server: { port: number; close(): Promise<void> };

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "console-static-server-"));
  const dist = join(root, "dist");
  const outside = join(root, "fora");
  mkdirSync(dist);
  mkdirSync(outside);
  writeFileSync(join(dist, "index.html"), "<p>landing</p>");
  writeFileSync(join(dist, "console.html"), "<p>spa</p>");
  writeFileSync(join(dist, "app.js"), "export const app = 1;");
  writeFileSync(join(outside, "segredo.txt"), "fora do build");
  // Junção no Windows, que não pede privilégio; symlink de diretório nos demais sistemas.
  symlinkSync(outside, join(dist, "atalho"), "junction");
  server = await startConsoleServer({
    dist,
    convexSite: "http://127.0.0.1:9",
    authOrigin: "http://127.0.0.1:5173",
    onAuth(path) {
      if (path === "/api/auth/quebra") throw new Error("falha sintética do pedido de auth");
    },
  });
});

afterAll(async () => {
  await server?.close();
  rmSync(root, { recursive: true, force: true });
});

// Pedido cru: fetch normalizaria o caminho antes de enviar.
function get(path: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: server.port, path, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

it("serve o arquivo do build e devolve o console.html ao que não é arquivo", async () => {
  expect(await get("/app.js")).toEqual({ status: 200, body: "export const app = 1;" });
  expect(await get("/empresas/123")).toEqual({ status: 200, body: "<p>spa</p>" });
});

it("responde 400 a pathname que não decodifica e continua servindo", async () => {
  expect((await get("/%E0%A4%A")).status).toBe(400);
  expect((await get("/%")).status).toBe(400);
  expect(await get("/app.js")).toEqual({ status: 200, body: "export const app = 1;" });
});

it("responde 503 ao pedido de auth quando o Convex local não responde", async () => {
  // A suíte proíbe HTTP real; o fetch recusado faz o papel do Convex fora do ar.
  const upstream = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
  vi.stubGlobal("fetch", upstream);
  expect(await get("/api/auth/get-session")).toEqual({
    status: 503,
    body: JSON.stringify({ code: "AUTH_UPSTREAM_UNAVAILABLE" }),
  });
  expect(upstream).toHaveBeenCalledWith(
    "http://127.0.0.1:9/api/auth/get-session",
    expect.objectContaining({ method: "GET" }),
  );
});

it("responde 500 a falha inesperada do pedido e continua servindo", async () => {
  // O parser HTTP do Node aceita este alvo, mas `new URL` o recusa.
  expect((await get("http://[")).status).toBe(500);
  // A falha do encaminhamento de auth chega como rejeição da função assíncrona.
  expect((await get("/api/auth/quebra")).status).toBe(500);
  expect(await get("/app.js")).toEqual({ status: 200, body: "export const app = 1;" });
});

it("não serve arquivo de fora do build por symlink nem por caminho codificado", async () => {
  expect(await get("/atalho/segredo.txt")).toEqual({ status: 200, body: "<p>spa</p>" });
  expect(await get("/%2e%2e/fora/segredo.txt")).toEqual({ status: 200, body: "<p>spa</p>" });
  expect(await get("/..%2ffora%2fsegredo.txt")).toEqual({ status: 200, body: "<p>spa</p>" });
});
