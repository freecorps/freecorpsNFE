import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  releaseTarget,
  hostedBuildEnvironment,
  releaseEnvironment,
  bootstrapPreconditions,
  releasePreconditions,
  releaseAuthorization,
  releaseWorker,
  bootstrapRevision,
  legacyEnvironmentNames,
} from "../lib/platform-release.mjs";
import { publishRevision } from "../lib/validation-deploy.mjs";
import { backendRequest } from "../lib/validation.mjs";
import { accountPolicy } from "../../platform/account-policy.mjs";
import { operatorAuthorization, verifyOperatorRevision } from "../lib/platform-operator.mjs";
import { projectRepository } from "../lib/repository.mjs";
import { smokePlatform } from "../lib/platform-smoke.mjs";
import { subprocessEnvironment } from "../lib/subprocess-environment.mjs";
import { unchangedPublication } from "../lib/platform-unchanged.mjs";
import { startTermsOfUseNotice } from "../lib/terms-notice.mjs";
import { repoRoot } from "../lib/repo-root.mjs";
import { runPublicationSubprocess } from "../lib/publication-subprocess.mjs";

const root = repoRoot;
const planBytes = readFileSync(join(root, "deploy/platform-release.json"));
const plan = JSON.parse(planBytes),
  target = releaseTarget(plan);
const planHash = createHash("sha256").update(planBytes).digest("hex");
const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const operation = process.env.RELEASE_OPERATION;
assert.ok(["bootstrap", "release"].includes(operation), "Explicit release operation required");
(operation === "bootstrap" ? bootstrapPreconditions : releasePreconditions)(plan, root);
const operator = process.argv.length === 3 && process.argv[2] === "--operator";
assert.ok(process.argv.length === 2 || operator, "Unknown publication argument");
(operator ? operatorAuthorization : releaseAuthorization)(process.env, sha, target, planHash);
const operatorProof = operator ? verifyOperatorRevision(sha) : null;
assert.equal(
  execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(),
  "",
);
const output = join(root, ".ci-results/platform-release");
mkdirSync(output, { recursive: true });
const baseEnv = subprocessEnvironment(process.env);
const backendEnv = { ...baseEnv, CONVEX_DEPLOY_KEY: process.env.CONVEX_DEPLOY_KEY };
const frontendEnv = {
  ...baseEnv,
  CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
  CLOUDFLARE_ACCOUNT_ID: target.accountId,
};
const context = { target: { url: target.cloud }, key: backendEnv.CONVEX_DEPLOY_KEY };
const query = async (path) =>
  (await backendRequest(context, "/api/query", { path, args: {}, format: "json" })).value;
// Every credential this job holds, masked in the provider output that a failure prints.
const secrets = Object.entries(process.env)
  .filter(([name]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name))
  .map(([, value]) => value);
// A failure prints the redacted tail of the provider output to the job log; the receipt keeps
// only the closed `failure` record (scripts/lib/publication-subprocess.mjs).
const run = (script, args, env = baseEnv, cwd = root) =>
  runPublicationSubprocess(root, script, args, { env, cwd, secrets });
const workerConfig = join(output, "wrangler.json"),
  hostedConfig = join(output, "hosted.json");
writeFileSync(workerConfig, JSON.stringify(releaseWorker(target, root)));
writeFileSync(
  hostedConfig,
  JSON.stringify({
    cloud: target.cloud,
    site: target.site,
    frontend: target.frontend,
    api: target.api,
  }),
);
const buildFile = join(root, "platform/convex/buildInfo.ts"),
  originalBuild = readFileSync(buildFile);
const record = (receipt) =>
  writeFileSync(
    join(output, "receipt.json"),
    JSON.stringify(
      {
        ...receipt,
        planHash,
        operation,
        operatorProof,
        target: { deployment: target.deployment, worker: target.worker },
        scope: "hosted-sandbox-after-legacy-reset",
      },
      null,
      2,
    ) + "\n",
  );
console.log(
  `target: prod (${target.deployment}), Worker ${target.worker}, SHA ${sha}; sandbox product, fiscal disabled`,
);
const published = await (operation === "bootstrap" ? bootstrapRevision : publishRevision)(
  sha,
  {
    preflight: async () => {
      const actual = Object.fromEntries(
        (await query("_system/cli/queryEnvironmentVariables")).map(({ name, value }) => [
          name,
          value,
        ]),
      );
      releaseEnvironment(actual, target, operation);
      accountPolicy(actual);
      assert.deepEqual(
        legacyEnvironmentNames(Object.keys(actual)),
        [],
        "Legacy or maintenance credentials remain",
      );
      assert.ok(actual.BETTER_AUTH_SECRET?.length >= 32);
      assert.deepEqual(await query("_system/frontend/listCronJobs"), []);
    },
    // Only the automatic release of a push to main skips a revision that changes nothing
    // published; an operator, a dispatch and the bootstrap always publish.
    unchanged:
      operation === "release" && !operator && process.env.GITHUB_EVENT_NAME === "push"
        ? async () => {
            const result = await unchangedPublication(sha, target, {
              run: (args) =>
                execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }),
            });
            console.log(
              result.skip
                ? `unchanged: production serves ${result.published}; the ${result.files} files changed since then are not published`
                : `publishing: ${result.reason}`,
            );
            return result;
          }
        : undefined,
    build: async () => {
      run("scripts/build/build-fiscal-packages.mjs", []);
      run(
        "scripts/selfhost.mjs",
        ["build-hosted", hostedConfig],
        hostedBuildEnvironment(baseEnv, target),
      );
      run("node_modules/wrangler/bin/wrangler.js", [
        "deploy",
        "--config",
        workerConfig,
        "--dry-run",
      ]);
    },
    eligible: async () => {
      if (operator) {
        verifyOperatorRevision(sha);
        return true;
      }
      const response = await fetch(
        `https://api.github.com/repos/${projectRepository()}/git/ref/heads/main`,
        {
          headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        },
      );
      assert.ok(response.ok);
      return (await response.json()).object?.sha === sha;
    },
    probe: () => query("validation:readProbe"),
    initializeProbe: () =>
      backendRequest(context, "/api/mutation", {
        path: "validation:createProbe",
        args: { nonce: randomUUID() },
        format: "json",
      }),
    backend: async () => {
      try {
        writeFileSync(
          buildFile,
          `export const buildSha: string | null = ${JSON.stringify(sha)};\n`,
        );
        run(
          "node_modules/convex/bin/main.js",
          ["deploy", "--yes", "--typecheck", "disable", "--codegen", "disable"],
          backendEnv,
          join(root, "platform"),
        );
      } finally {
        writeFileSync(buildFile, originalBuild);
      }
    },
    frontend: async () =>
      run(
        "node_modules/wrangler/bin/wrangler.js",
        ["deploy", "--config", workerConfig],
        frontendEnv,
      ),
    smoke: (revision = sha) => smokePlatform(revision, target, query),
  },
  record,
);
// The e-mail notice of a new version of the terms of use (#594), once the revision serves: after a
// release, an unchanged revision or a bootstrap. A failed call is recorded, never a failed deploy.
if (published.state !== "obsolete")
  record({
    ...published,
    termsOfUseNotice: await startTermsOfUseNotice(
      async (path) =>
        (await backendRequest(context, "/api/mutation", { path, args: {}, format: "json" })).value,
    ),
  });
