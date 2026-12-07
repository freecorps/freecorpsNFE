import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { afterEach, expect, it } from "vite-plus/test";
import { subprocessEnvironment } from "../lib/subprocess-environment.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const validReceipt = { sha: "a".repeat(40), environment: "validation", publicSiteOrigin: null };

// Runs the real console.mjs with git, the child processes and dist/build.json faked.
function runConsole(
  command: string,
  extraEnv: Record<string, string> = {},
  receipt: object = validReceipt,
) {
  const root = mkdtempSync(join(tmpdir(), "fnfe-console-execution-"));
  roots.push(root);
  const log = join(root, "calls.json"),
    preload = join(root, "preload.mjs");
  writeFileSync(
    preload,
    `
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const calls = [], read = fs.readFileSync, write = fs.writeFileSync;
cp.execFileSync = (_file, args) => args[0] === "rev-parse" ? "a".repeat(40) : "";
cp.spawnSync = (_file, args, options) => {
  calls.push({ args, env: options.env });
  write(${JSON.stringify(log)}, JSON.stringify(calls));
  return { status: 0 };
};
fs.readFileSync = (file, ...args) => String(file).replaceAll("\\\\", "/").endsWith("/dist/build.json")
  ? ${JSON.stringify(JSON.stringify(receipt))} : read(file, ...args);
fs.writeFileSync = (file, ...args) => String(file).replaceAll("\\\\", "/").endsWith("/dist/build.json") ? undefined : write(file, ...args);
syncBuiltinESMExports();
`,
  );
  const result = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(preload).href, resolve("scripts/console/console.mjs"), command],
    {
      cwd: resolve("."),
      env: {
        ...subprocessEnvironment(process.env),
        GITHUB_ACTIONS: "true",
        GITHUB_REF: "refs/heads/main",
        GITHUB_REPOSITORY: "freecorps/freecorpsNFE",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        CLOUDFLARE_API_TOKEN: "synthetic-cloudflare",
        CLOUDFLARE_ACCOUNT_ID: "ceccd1846b474bb179054a3c2c4a6185",
        CONVEX_DEPLOY_KEY: "synthetic-convex",
        ACTIONS_RUNTIME_TOKEN: "synthetic-runner",
        UNLISTED_SECRET: "synthetic-custom",
        ...extraEnv,
      },
      encoding: "utf8",
    },
  );
  const calls: Array<{ args: string[]; env: Record<string, string> }> = existsSync(log)
    ? JSON.parse(readFileSync(log, "utf8"))
    : [];
  return { result, calls };
}

it.each(["deploy", "publish", "package"])(
  "isolates credentials in the actual console %s command",
  (command) => {
    const { result, calls } = runConsole(command);
    expect(result.status, result.stderr).toBe(0);
    expect(calls.filter((call) => call.args[0]!.endsWith("typecheck.mjs"))).toHaveLength(
      // Console, console Worker and docs (apps/docs).
      command === "publish" ? 0 : 3,
    );
    const publications = calls.filter((call) => call.args[0]!.includes("wrangler"));
    expect(publications).toHaveLength(1);
    expect(publications[0]!.args.includes("--dry-run")).toBe(command === "package");
    for (const call of calls) {
      const publishes = call.args[0]!.includes("wrangler") && command !== "package";
      expect(call.env.CLOUDFLARE_API_TOKEN).toBe(publishes ? "synthetic-cloudflare" : undefined);
      expect(call.env.CONVEX_DEPLOY_KEY).toBeUndefined();
      expect(call.env.ACTIONS_RUNTIME_TOKEN).toBeUndefined();
      expect(call.env.UNLISTED_SECRET).toBeUndefined();
    }
  },
);

it("refuses to build an indexable site for a deploy to the validation Worker (#288)", () => {
  const { result, calls } = runConsole("deploy", { PUBLIC_SITE_ORIGIN: "https://fiscal.example" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("não recebe site indexável (origem https://fiscal.example)");
  expect(calls).toEqual([]);
});

it("packages an indexable site without publishing it", () => {
  const { result, calls } = runConsole("package", { PUBLIC_SITE_ORIGIN: "https://fiscal.example" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("public site origin: https://fiscal.example");
  const build = calls.find((call) => call.args.includes("build"))!;
  expect(build.env.PUBLIC_SITE_ORIGIN).toBe("https://fiscal.example");
  const wrangler = calls.find((call) => call.args[0]!.includes("wrangler"))!;
  expect(wrangler.args).toContain("--dry-run");
});

it.each([
  [
    "an indexable artifact",
    { ...validReceipt, publicSiteOrigin: "https://fiscal.example" },
    "não recebe site indexável",
  ],
  [
    "an artifact without the origin record",
    { sha: "a".repeat(40), environment: "validation" },
    "não registra a origem pública",
  ],
])("refuses to publish %s to the validation Worker (#288)", (_name, receipt, message) => {
  const { result, calls } = runConsole("publish", {}, receipt);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(message);
  expect(calls.filter((call) => call.args[0]!.includes("wrangler"))).toEqual([]);
});
