// Leituras REST simultâneas da mesma chave no Convex local do worktree (#641).
//   node docs/v1.0/evidence/641/measure.mjs <rótulo> [rodadas] [simultâneas]
// Exige o dev do worktree rodando. Cada rodada cria uma chave sintética nova (organização
// própria), dispara `simultâneas` chamadas `GET /v1/capabilities` ao mesmo tempo, abaixo do
// limite de 60 por minuto da chave, e confere quantas linhas e quanto total a chave deixou.
// Grava `<rótulo>.json` ao lado deste arquivo; não imprime chave nem segredo.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { worktreePaths } from "../../../../scripts/lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../../../../scripts/lib/worktree/deployment.mjs";

const label = process.argv[2] ?? "depois";
const rounds = Number(process.argv[3] ?? 5);
const parallel = Number(process.argv[4] ?? 50);
assert.ok(parallel > 0 && parallel <= 55, "Até 55 chamadas: o limite da chave é 60 por minuto");
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const config = readLocalConfig(worktreePaths(root));
assert.ok(config, "Inicie o dev deste worktree antes");
const urls = localUrls(config);

async function call(type, path, args) {
  const res = await fetch(`${urls.cloud}/api/${type}`, {
    method: "POST",
    headers: { Authorization: `Convex ${config.adminKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ path, args, format: "json" }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  assert.equal(body.status, "success", `${path}: ${body.errorMessage}`);
  return body.value;
}

/** Linhas de uma tabela do deployment local do worktree (dados sintéticos desta medição). */
function table(name) {
  const out = execFileSync(
    "bunx",
    ["convex", "data", name, "--limit", "10000", "--format", "jsonLines"],
    { cwd: `${root}platform`, encoding: "utf8", shell: process.platform === "win32" },
  );
  return out
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const round = (n) => Math.round(n * 10) / 10;

const keys = [];
const results = [];
try {
  const health = await (await fetch(`${urls.site}/health`)).json();
  assert.equal(health.appEnv, "development");
  for (let r = 0; r < rounds; r++) {
    const secret = `fnfe_${randomBytes(32).toString("base64url")}`;
    const scope = await call("mutation", "testing/operationProof:prepare", {
      keyHash: createHash("sha256").update(secret).digest("hex"),
      suffix: randomUUID(),
    });
    keys.push(scope.keyId);
    const started = performance.now();
    const times = await Promise.all(
      Array.from({ length: parallel }, async () => {
        const t0 = performance.now();
        const res = await fetch(`${urls.site}/v1/capabilities`, {
          headers: { Authorization: `Bearer ${secret}`, "X-Environment": "sandbox" },
        });
        await res.arrayBuffer();
        assert.equal(res.status, 200, `status ${res.status}`);
        return performance.now() - t0;
      }),
    );
    const wallMs = performance.now() - started;
    const totals = table("restReadTotals").filter((row) => row.keyId === scope.keyId);
    const rows = table("operationalAudit").filter((row) => row.actor === `key:${scope.keyId}`);
    results.push({
      round: r + 1,
      calls: parallel,
      wallMs: round(wallMs),
      medianMs: round(median(times)),
      p90Ms: round(quantile(times, 0.9)),
      maxMs: round(Math.max(...times)),
      auditRows: rows.length,
      totalDocuments: totals.length,
      summed: totals.reduce((sum, row) => sum + row.count, 0),
    });
  }
} finally {
  for (const keyId of keys)
    await call("mutation", "testing/operationProof:retire", { keyId }).catch(() => {});
}

const out = fileURLToPath(new URL(`./${label}.json`, import.meta.url));
writeFileSync(
  out,
  `${JSON.stringify({ label, measuredAt: new Date().toISOString(), results }, null, 2)}\n`,
);
console.table(results);
