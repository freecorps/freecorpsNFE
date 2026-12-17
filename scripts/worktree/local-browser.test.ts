import { afterEach, describe, expect, it } from "vite-plus/test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { acquireLocalBrowserLock, probeLocalBrowser } from "../lib/local-browser.mjs";
import { localBrowserIdentity } from "../lib/local-browser-identity.mjs";
import { subprocessEnvironment } from "../lib/subprocess-environment.mjs";

const temporary: string[] = [];
function directory() {
  const path = mkdtempSync(join(tmpdir(), "fnfe-browser-preflight-"));
  temporary.push(path);
  return path;
}
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("preflight das jornadas locais", () => {
  it("confere backend autenticado e frontend correto sem escrever dados", async () => {
    const frontendRoot = directory();
    const calls: { path: string; body: string }[] = [];
    const cloud = "http://127.0.0.1:3210";
    await probeLocalBrowser(
      {
        site: "http://localhost:5174",
        cloud,
        backendSite: "http://127.0.0.1:3211",
        deploymentName: "anonymous-test",
        adminKey: "local-test-secret",
        frontendRoot,
      },
      async (url: string, options: RequestInit) => {
        const path = new URL(url).pathname;
        calls.push({ path, body: typeof options.body === "string" ? options.body : "" });
        if (path === "/instance_name") return new Response("anonymous-test");
        if (path === "/api/query") {
          expect(new Headers(options.headers).get("authorization")).toBe(
            "Convex local-test-secret",
          );
          return new Response(JSON.stringify({ status: "success" }));
        }
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            application: "freecorps-console",
            rootId: localBrowserIdentity(frontendRoot),
            convexUrl: cloud,
            authUrl: "http://127.0.0.1:3211",
            apiUrl: "http://127.0.0.1:3211",
          }),
        );
      },
    );
    expect(calls.map(({ path }) => path)).toEqual([
      "/instance_name",
      "/api/query",
      "/__freecorps_worktree",
    ]);
    expect(JSON.parse(calls[1]?.body ?? "{}").path).toBe("_system/frontend/listCronJobs");
  });

  it("recusa alvo remoto antes de qualquer requisição", async () => {
    let requests = 0;
    await expect(
      probeLocalBrowser(
        {
          site: "https://nfe.freecorps.com.br",
          cloud: "http://127.0.0.1:3210",
          backendSite: "http://127.0.0.1:3211",
          deploymentName: "anonymous-test",
          adminKey: "secret",
          frontendRoot: directory(),
        },
        async () => {
          requests++;
          return new Response();
        },
      ),
    ).rejects.toThrow(/loopback/);
    expect(requests).toBe(0);
  });
});

it("duas jornadas em processos distintos não adquirem o mesmo backend", () => {
  const path = directory();
  const release = acquireLocalBrowserLock(path, "owner");
  const module = pathToFileURL(resolve("scripts/lib/local-browser.mjs")).href;
  try {
    const child = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        `import { acquireLocalBrowserLock } from ${JSON.stringify(module)}; acquireLocalBrowserLock(${JSON.stringify(path)}, "competitor");`,
      ],
      { encoding: "utf8", env: subprocessEnvironment(process.env), timeout: 10_000 },
    );
    expect(child.status).not.toBe(0);
    expect(child.stderr).toContain("Já existe uma jornada");
    expect(JSON.parse(readFileSync(join(path, "browser.lock"), "utf8")).runId).toBe("owner");
  } finally {
    release();
  }
  acquireLocalBrowserLock(path, "next")();
});

it("erro anterior ao navegador deixa recibo por tentativa sem segredos", () => {
  const root = directory();
  const module = pathToFileURL(resolve("scripts/lib/local-browser.mjs")).href;
  for (let attempt = 0; attempt < 2; attempt++) {
    const child = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        `import { beginLocalBrowser } from ${JSON.stringify(module)}; await beginLocalBrowser(${JSON.stringify(root)}, "fixture");`,
      ],
      {
        encoding: "utf8",
        env: { ...subprocessEnvironment(process.env), PRIVATE_SENTINEL: "do-not-record" },
        timeout: 10_000,
      },
    );
    expect(child.status).not.toBe(0);
  }
  const runs = join(root, ".browser-results/runs");
  expect(readdirSync(runs)).toHaveLength(2);
  for (const run of readdirSync(runs)) {
    const raw = readFileSync(join(runs, run, "preflight.json"), "utf8");
    expect(raw).not.toContain("do-not-record");
    expect(JSON.parse(raw)).toMatchObject({ result: "failed", phase: "preflight" });
  }
});
