// Latência das leituras de detalhe REST no Convex local do worktree (#640).
//   bun docs/v1.0/evidence/640/measure.mjs <rótulo> [amostras]
// Exige o dev do worktree rodando; `bun` porque importa um helper .ts. Cada rota usa uma
// organização sintética própria (`closure05-`, que concede `documents:read`), com uma NF-e
// importada pela REST, para que o limite de 60 chamadas por minuto da chave não entre na conta.
// As chamadas são sequenciais, sem carga concorrente. Grava `<rótulo>.json` ao lado deste arquivo.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { worktreePaths } from "../../../../scripts/lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../../../../scripts/lib/worktree/deployment.mjs";
import { nfeNumber } from "../../../../tests/helpers/nfe-numbered.ts";

const label = process.argv[2] ?? "antes";
const samples = Number(process.argv[3] ?? 40);
assert.ok(samples > 0 && samples <= 50, "Até 50 amostras: o limite da chave é 60 por minuto");
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const config = readLocalConfig(worktreePaths(root));
assert.ok(config, "Inicie o dev deste worktree antes");
const urls = localUrls(config);
assert.match(urls.cloud, /^http:\/\/127\.0\.0\.1:\d+$/);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

const keys = [];
/** An organization with one NF-e imported through REST, its content already in the blob (B8). */
async function imported(n) {
  const secret = `fnfe_${randomBytes(32).toString("base64url")}`;
  const scope = await call("mutation", "testing/operationProof:prepare", {
    keyHash: hash(secret),
    suffix: `closure05-${randomUUID()}`,
  });
  keys.push(scope.keyId);
  const xml = nfeNumber(n);
  const cnpj = /<emit>\s*<CNPJ>(\d{14})<\/CNPJ>/.exec(xml.toString("utf8"))[1];
  await call("mutation", "testing/closureProof:configure", { ...scope, cnpj });
  const api = async (path, method = "GET", body) => {
    const res = await fetch(`${urls.site}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Environment": "sandbox",
        "Idempotency-Key": randomUUID(),
        "Content-Type": "application/json",
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    const result = await res.json();
    assert.ok(res.ok, `${method} ${path}: ${result.error?.code ?? res.status}`);
    return result.data;
  };
  const batch = await api("/v1/imports", "POST", {
    companyId: scope.companyId,
    files: [{ name: "nota.xml", size: xml.length, sha256: hash(xml) }],
  });
  const file = `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}`;
  const ticket = await api(`${file}/upload`, "POST");
  const upload = await fetch(`${urls.site}/v1/import-upload`, {
    method: "POST",
    headers: { "X-Upload-Token": ticket.token },
    body: xml,
  });
  assert.equal(upload.status, 200, "upload");
  await api(`${file}/confirm`, "POST");
  // Until the version is published with its content only in the blob (B4 written, B8 cleared).
  let state;
  for (let i = 0; i < 120; i++) {
    state = JSON.parse(
      await call("query", "testing/importProof:inspect", { fileId: batch.fileIds[0] }),
    );
    const version = state?.versions?.find((row) => row.publishedAt !== undefined);
    if (
      version?.contentStorageId &&
      version.result === undefined &&
      state.document?.publishedVersionId
    )
      return { secret, scope, importId: batch.importId, documentId: state.document._id };
    await delay(500);
  }
  throw new Error("A versão não chegou ao blob em 60 s");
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
async function measure(name, content, path, secret) {
  const times = [];
  // Uma chamada de aquecimento fora da conta.
  for (let i = 0; i <= samples; i++) {
    const started = performance.now();
    const res = await fetch(`${urls.site}${path}`, {
      headers: { Authorization: `Bearer ${secret}`, "X-Environment": "sandbox" },
    });
    await res.arrayBuffer();
    const elapsed = performance.now() - started;
    assert.equal(res.status, 200, `${name}: status ${res.status}`);
    if (i > 0) times.push(elapsed);
  }
  const round = (n) => Math.round(n * 10) / 10;
  return {
    route: name,
    content,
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
  const base = 700 + Math.floor(Math.random() * 100_000);

  // Eventos de uma NF-e sem eventos: página vazia, nenhum conteúdo a ler (inline).
  const events = await imported(base);
  results.push(
    await measure(
      "documentEvents",
      "inline",
      `/v1/documents/${events.documentId}/events?companyId=${events.scope.companyId}`,
      events.secret,
    ),
  );
  // Detalhe: o conteúdo da versão publicada está no blob.
  const detail = await imported(base + 1);
  results.push(
    await measure(
      "getDocument",
      "blob",
      `/v1/documents/${detail.documentId}?companyId=${detail.scope.companyId}`,
      detail.secret,
    ),
  );
  // Resumo do lote: o `result` do arquivo vem do blob da versão.
  const summary = await imported(base + 2);
  results.push(
    await measure("getImport", "blob", `/v1/imports/${summary.importId}`, summary.secret),
  );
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
