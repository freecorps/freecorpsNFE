import { expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { checkConsoleWorker, consoleEnvironment, checkPreparedConsole } from "../lib/console.mjs";
import { repoUrl } from "../lib/repo-root.mjs";
const sha = "a".repeat(40);
it("refuses publication of absent, stale or foreign prepared assets", () => {
  expect(() => checkPreparedConsole({ sha, environment: "validation" }, sha)).not.toThrow();
  for (const receipt of [
    null,
    {},
    { sha: "b".repeat(40), environment: "validation" },
    { sha, environment: "installation" },
  ])
    expect(() => checkPreparedConsole(receipt, sha)).toThrow();
});
const config = JSON.parse(readFileSync(new URL("apps/console/wrangler.json", repoUrl), "utf8"));
it("refuses routes, backend bindings and legacy Worker names before publishing", () => {
  expect(() => checkConsoleWorker(config)).not.toThrow();
  for (const override of [
    { name: "freecorpsnfe-backoffice" },
    { routes: ["nfe.freecorps.com.br"] },
    { env: { production: {} } },
    { main: "other-worker.ts" },
    { account_id: "other" },
  ])
    expect(() => checkConsoleWorker({ ...config, ...override })).toThrow();
});
it("does not expose publication or runner credentials to the console build", () => {
  const env = consoleEnvironment(
    {
      PATH: "bin",
      CLOUDFLARE_API_TOKEN: "synthetic-secret",
      CONVEX_DEPLOY_KEY: "synthetic-secret",
      ACTIONS_RUNTIME_TOKEN: "synthetic-secret",
      CUSTOM_RUNNER_CREDENTIAL: "synthetic-secret",
    },
    sha,
  );
  expect(env.PATH).toBe("bin");
  expect(Object.values(env)).not.toContain("synthetic-secret");
});
