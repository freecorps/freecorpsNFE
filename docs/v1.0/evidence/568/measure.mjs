// Latência das leituras REST com API key no Convex local do worktree (#568).
//   node docs/v1.0/evidence/568/measure.mjs <rótulo> [amostras]
// Exige o dev do worktree rodando. Cada rota usa uma chave sintética nova (organização própria),
// para que o limite de 60 chamadas por minuto da chave não entre na conta; as chamadas são
// sequenciais, sem carga concorrente. Grava `<rótulo>.json` ao lado deste arquivo.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { worktreePaths } from "../../../../scripts/lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../../../../scripts/lib/worktree/deployment.mjs";

const label = process.argv[2] ?? "antes";
const samples = Number(process.argv[3] ?? 40);
assert.ok(samples > 0 && samples <= 55, "Até 55 amostras: o limite da chave é 60 por minuto");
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

// Transporte sintético da operação: responde 200 a tudo, só para a operação existir.
const server = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ synthetic: true }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const transportUrl = `http://127.0.0.1:${server.address().port}/effect`;

const keys = [];
async function proofKey() {
  const secret = `fnfe_${randomBytes(32).toString("base64url")}`;
  const keyHash = createHash("sha256").update(secret).digest("hex");
  const scope = await call("mutation", "testing/operationProof:prepare", {
    keyHash,
    suffix: randomUUID(),
  });
  keys.push(scope.keyId);
  return { secret, keyHash, ...scope };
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

async function measure(name, path, secret, expected) {
  const times = [];
  // Uma chamada de aquecimento fora da conta.
  for (let i = 0; i <= samples; i++) {
    const started = performance.now();
    const res = await fetch(`${urls.site}${path}`, {
      headers: { Authorization: `Bearer ${secret}`, "X-Environment": "sandbox" },
    });
    await res.arrayBuffer();
    const elapsed = performance.now() - started;
    assert.equal(res.status, expected, `${name}: status ${res.status}`);
    if (i > 0) times.push(elapsed);
  }
  const round = (n) => Math.round(n * 10) / 10;
  return {
    route: name,
    status: expected,
    samples: times.length,
    medianMs: round(median(times)),
    p90Ms: round(quantile(times, 0.9)),
    minMs: round(Math.min(...times)),
    maxMs: round(Math.max(...times)),
  };
}

const results = [];
try {
  const health = await (await fetch(`${urls.site}/health`)).json();
  assert.equal(health.appEnv, "development");

  // GET /v1/operations/{id}: a rota de polling.
  const op = await proofKey();
  const { keyId: _k, secret: _s, keyHash, ...selectors } = op;
  const reserved = await call("mutation", "operations:reserve", {
    ...selectors,
    keyHash,
    environment: "sandbox",
    key: randomUUID(),
    request: JSON.stringify({ url: transportUrl, crashAfterEffect: false }),
    task: {
      name: "proof.import",
      workload: "import",
      scope: "documents:import",
      executor: "testing/operationTransport:execute",
      reconciler: "testing/operationTransport:reconcile",
      checkpoint: "testing/operationProof:checkpoint",
    },
  });
  results.push(
    await measure("getOperation", `/v1/operations/${reserved.operationId}`, op.secret, 200),
  );

  // GET /v1/capabilities: leitura simples autorizada, sem empresa.
  const company = await proofKey();
  results.push(await measure("getCapabilities", "/v1/capabilities", company.secret, 200));

  // GET /v1/documents sem o escopo `documents:read`: recusa (404) que percorre a cadeia inteira.
  const refused = await proofKey();
  results.push(
    await measure(
      "listDocuments (404)",
      `/v1/documents?companyId=${refused.companyId}`,
      refused.secret,
      404,
    ),
  );
} finally {
  for (const keyId of keys)
    await call("mutation", "testing/operationProof:retire", { keyId }).catch(() => {});
  server.close();
}

const out = fileURLToPath(new URL(`./${label}.json`, import.meta.url));
writeFileSync(
  out,
  `${JSON.stringify({ label, measuredAt: new Date().toISOString(), results }, null, 2)}\n`,
);
console.table(results);
