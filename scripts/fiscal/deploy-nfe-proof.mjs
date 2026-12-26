import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { assertProofTargetWritable, readProofTarget } from "../lib/hosted-proof-target.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

const root = repoRoot;
const target = readProofTarget(
  join(root, ".ci-results/nfe/hosted-target.json"),
  "dev/issue-69-xml-proof",
);
const envFile = join(root, ".ci-results/nfe/hosted.env");
const key = /^CONVEX_DEPLOY_KEY=(.+)$/m.exec(readFileSync(envFile, "utf8"))?.[1]?.trim();
assert.ok(key?.startsWith(`dev:${target.name}|`));
assert.equal(
  execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(),
  "",
  "Commit changes before recording deployed revision",
);
await assertProofTargetWritable(target);
const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const buildFile = join(root, "platform/convex/buildInfo.ts");
const original = readFileSync(buildFile);
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(CONVEX_|VITE_|FNFE_|CLERK_|BETTER_AUTH_|VALIDATION_)/.test(name),
  ),
);
console.log(`target: dev (${target.name}, isolated XML validation proof), code ${sha}`);
try {
  writeFileSync(buildFile, `export const buildSha: string | null = ${JSON.stringify(sha)};\n`);
  const result = spawnSync(
    process.execPath,
    [join(root, "node_modules/convex/bin/main.js"), "deploy", "--env-file", envFile, "--yes"],
    { cwd: join(root, "platform"), env, stdio: "inherit", windowsHide: true },
  );
  assert.equal(result.status, 0, "Isolated hosted deploy failed");
  const response = await fetch(`https://${target.name}.convex.site/health`, {
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.status, 200);
  const health = await response.json();
  // Campo a campo: o /health ganha chaves novas, e compará-lo inteiro reprovava depois de publicar.
  for (const [field, expected] of Object.entries({
    status: "ok",
    appEnv: "validation",
    productEnv: "sandbox",
    fiscalEnv: "disabled",
    issuanceFiscal: "disabled",
    captureFiscal: "disabled",
    nfseCaptureFiscal: "disabled",
    manifestFiscal: "disabled",
    sha,
  }))
    assert.equal(health[field], expected, `Unexpected ${field} after deploy`);
  writeFileSync(
    join(root, ".ci-results/nfe/hosted-deploy.json"),
    JSON.stringify({ codeSha: sha, target, health, result: "passed" }, null, 2) + "\n",
  );
} finally {
  writeFileSync(buildFile, original);
}
