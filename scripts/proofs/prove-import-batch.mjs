// Lote de 15 XMLs pela REST no Convex local, com envio e confirmação em sequência enquanto os
// workers processam (#652). Falha se uma transação esgotar as retentativas de concorrência
// otimista em importFiles ou capacityTotals, ou se a capacidade não fechar com os registros, e
// resume os demais conflitos. Rode com `bun run dev` ativo e `bun` (importa um helper .ts).
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { convexToJson, jsonToConvex } from "convex/values";
import { worktreePaths } from "../lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../lib/worktree/deployment.mjs";
import { repoRoot } from "../lib/repo-root.mjs";
import { nfeNumber } from "../../tests/helpers/nfe-numbered.ts";

const FILES = 15;
const EXHAUSTED = "on every subsequent retry";
const paths = worktreePaths(repoRoot),
  config = readLocalConfig(paths);
assert.equal(paths.app, "platform");
assert.ok(config, "Worktree sem Convex local: rode bun run worktree:setup e bun run dev.");
const urls = localUrls(config);
assert.match(urls.cloud, /^http:\/\/127\.0\.0\.1:\d+$/);
const admin = { Authorization: `Convex ${config.adminKey}` };
const hash = (value) => createHash("sha256").update(value).digest("hex");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(kind, path, args) {
  const response = await fetch(`${urls.cloud}/api/${kind}`, {
    method: "POST",
    headers: { ...admin, "Content-Type": "application/json" },
    body: JSON.stringify({ path, args: convexToJson(args), format: "convex_encoded_json" }),
    signal: AbortSignal.timeout(60_000),
  });
  const result = await response.json();
  assert.equal(result.status, "success", `${path}: ${result.errorMessage ?? response.status}`);
  return jsonToConvex(result.value);
}
const health = await (await fetch(`${urls.site}/health`)).json();
assert.equal(health.appEnv, "development");
assert.equal(health.fiscalEnv, "disabled");
console.log(`alvo: local-anonymous (${urls.cloud}); lote sintético de ${FILES} XMLs`);

// The function log stream from now on: every log line and completion error of the deployment.
const logs = [];
let streaming = true;
let streamError = null;
const stream = (async () => {
  let cursor = Date.now();
  while (streaming) {
    let response;
    try {
      response = await fetch(`${urls.cloud}/api/stream_function_logs?cursor=${cursor}`, {
        headers: admin,
        signal: AbortSignal.timeout(2_000),
      });
    } catch {
      continue; // The long poll ended without entries; ask again.
    }
    // A refused or broken stream would leave the run without logs and pass it blind.
    if (!response.ok) {
      streamError = `stream_function_logs: ${response.status}`;
      return;
    }
    const body = await response.json();
    for (const entry of body.entries ?? []) logs.push(entry);
    cursor = body.newCursor ?? cursor;
  }
})();

const secret = `fnfe_${randomBytes(32).toString("base64url")}`;
const scope = await call("mutation", "testing/operationProof:prepare", {
  keyHash: hash(secret),
  suffix: `import652-${randomUUID()}`,
});
const files = Array.from({ length: FILES }, (_, i) => nfeNumber(300 + i));
const issuer = /<emit>\s*<CNPJ>(\d{14})<\/CNPJ>/.exec(files[0].toString("utf8"))[1];
await call("mutation", "testing/importProof:issuer", { companyId: scope.companyId, cnpj: issuer });

async function api(path, method = "GET", body) {
  const response = await fetch(`${urls.site}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "X-Environment": "sandbox",
      "Idempotency-Key": randomUUID(),
      "Content-Type": "application/json",
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const result = await response.json();
  assert.ok(response.ok, `${method} ${path}: ${result.error?.code ?? response.status}`);
  return result.data;
}
const batch = await api("/v1/imports", "POST", {
  companyId: scope.companyId,
  files: files.map((bytes, i) => ({
    name: `nota-${i}.xml`,
    size: bytes.length,
    sha256: hash(bytes),
  })),
});
const started = performance.now();
// The client sends and confirms one file after the other; the workers process the confirmed ones.
for (const [i, bytes] of files.entries()) {
  const path = `/v1/imports/${batch.importId}/files/${batch.fileIds[i]}`;
  const ticket = await api(`${path}/upload`, "POST");
  const upload = await fetch(`${urls.site}/v1/import-upload`, {
    method: "POST",
    headers: { "X-Upload-Token": ticket.token },
    body: bytes,
  });
  assert.equal(upload.status, 200, `upload ${i}`);
  await api(`${path}/confirm`, "POST");
}
let state;
for (let n = 0; n < 240; n++) {
  state = await call("query", "testing/importProof:batch", { importId: batch.importId });
  if (state.completed) break;
  await delay(500);
}
assert.ok(state.completed, "O lote não terminou em 2 minutos.");
const summary = await api(`/v1/imports/${batch.importId}`);
assert.deepEqual(
  summary.files.map((file) => file.code),
  files.map(() => "IMPORTED"),
);
// The content writer and the projection may still run after the batch completes.
await delay(5_000);
state = await call("query", "testing/importProof:batch", { importId: batch.importId });
streaming = false;
await stream;
// Only the conflict's place is reported: the log lines carry the synthetic ids of the run.
const place = (entry) => {
  const occ = entry.occInfo;
  const table = occ.componentPath ? `${occ.componentPath}/${occ.tableName}` : occ.tableName;
  return `${table}: ${entry.identifier} <- ${occ.writeSource}`;
};
const tally = (entries) => {
  const out = {};
  for (const entry of entries) out[place(entry)] = (out[place(entry)] ?? 0) + 1;
  return out;
};
assert.equal(streamError, null, streamError ?? "");
// The run saw the batch: a completion of each file's batch check reached the stream.
assert.ok(
  logs.filter((entry) => entry.kind === "Completion" && entry.identifier === "imports:complete")
    .length >= FILES,
  "O stream de logs não trouxe as conferências do lote.",
);
const occ = logs.filter((entry) => entry.kind === "Completion" && entry.occInfo);
const exhausted = occ.filter((entry) => entry.error?.includes(EXHAUSTED));
// The two places of #652. An exhausted transaction names only the table of its last attempt, so
// this catches what ends on them, not every exhaustion they caused. The publications of one
// company still meet on the listing count tree (#670): the others are reported, not asserted.
const own = (entry) => ["importFiles", "capacityTotals"].includes(entry.occInfo.tableName);
const conflicts = tally(exhausted.filter(own));
const elsewhere = tally(exhausted.filter((entry) => !own(entry)));
// Conflicts the backend retried and the transaction then survived: measured, not a failure.
const retried = tally(occ.filter((entry) => !entry.error?.includes(EXHAUSTED)));
console.log(
  JSON.stringify({
    files: FILES,
    seconds: Math.round((performance.now() - started) / 100) / 10,
    logEntries: logs.length,
    exhausted: conflicts,
    exhaustedElsewhere: elsewhere,
    retried,
    capacity: { filesBytes: state.filesBytes, databaseBytes: state.databaseBytes },
  }),
);
assert.equal(state.filesBytes.total, state.filesBytes.ledger, "filesBytes fora do ledger");
assert.equal(state.databaseBytes.total, state.databaseBytes.ledger, "databaseBytes fora do ledger");
assert.deepEqual(
  conflicts,
  {},
  "Transações esgotaram as retentativas em importFiles ou capacityTotals.",
);
if (Object.keys(elsewhere).length)
  console.log("aviso: retentativas esgotadas em outras tabelas, acompanhadas na #670");
console.log(
  "ok: nada esgotou em importFiles nem em capacityTotals, e a capacidade fecha com os registros",
);
