// D05: purge after restoring into an empty deployment. Synthetic data and local worktrees only.
// Two decisions come back from the register: a D01 closure, whose guard keeps the fiscal class,
// and a closure without guard (ADR 0014, §4), which loses it at once and keeps `commercial`.
// Usage: `bun scripts/backup/prove-closure-restore.mjs prepare`, then
// `bun scripts/backup/prove-closure-restore.mjs restore <absolute path of the fresh platform worktree>`.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { convexToJson, jsonToConvex } from "convex/values";
import { worktreePaths } from "../lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../lib/worktree/deployment.mjs";
import { processNfe } from "../../packages/fiscal-nfe/dist/index.js";
import { repoRoot } from "../lib/repo-root.mjs";

const root = repoRoot;
const output = join(root, ".ci-results/d05");
mkdirSync(output, { recursive: true });
const DAY = 86_400_000;
const sha = (value) => createHash("sha256").update(value).digest("hex");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Classes removed by the purge and classes it must keep, as decided on 07/10 (RETENTION.md).
const EXCLUDED = [
  "organizations",
  "memberships",
  "invitations",
  "termsOfUseNotices",
  "organizationAudit",
  "onboarding",
  "companies",
  "companyGrants",
  "companyAudit",
  "registryApplications",
  "projects",
  "projectCompanies",
  "apiKeys",
  "integrationAudit",
  "certificates",
  "certificateHeads",
  "webhookEndpoints",
  "outboxEvents",
  "documentExports",
  "documentDownloads",
  "operationalAudit",
  "restReadTotals",
  "operationalMonitors",
  "operationalMonitorRuns",
  "operationalAlerts",
  "operationalNotifications",
  "operationalFailures",
  "usageLeases",
];
const CHILDREN = ["exportParts", "exportTickets", "webhookDeliveries", "webhookAttempts"];
const CONSERVED = [
  "fiscalDocuments",
  "documentArtifacts",
  "imports",
  "operations",
  "certificateAudit",
  "usageEvents",
  "usageTotals",
];
// Rows changed by the retention jobs themselves; compared through their expected effect.
const RETENTION = ["operationalAudit", "apiUsageEvents", "apiUsageTotals", "operationalRetention"];

function target(directory) {
  const paths = worktreePaths(directory),
    config = readLocalConfig(paths);
  assert.equal(paths.app, "platform");
  assert.ok(config);
  const urls = localUrls(config);
  assert.match(urls.cloud, /^http:\/\/127\.0\.0\.1:\d+$/);
  return { paths, config, urls };
}
const source = target(root);
async function call(target, kind, path, args) {
  const response = await fetch(`${target.urls.cloud}/api/${kind}`, {
    method: "POST",
    headers: {
      Authorization: `Convex ${target.config.adminKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ path, args: convexToJson(args), format: "convex_encoded_json" }),
    signal: AbortSignal.timeout(60_000),
  });
  const result = await response.json();
  assert.equal(result.status, "success", `${path}: ${result.errorMessage ?? response.status}`);
  return jsonToConvex(result.value);
}
async function safe(target) {
  const health = await (await fetch(`${target.urls.site}/health`)).json();
  assert.equal(health.appEnv, "development");
  assert.equal(health.fiscalEnv, "disabled");
  assert.deepEqual(await call(target, "query", "_system/frontend/listCronJobs", {}), []);
}
function cli(target, args, name) {
  console.log(`target: local-anonymous ${target.urls.cloud}; ${name}`);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("CONVEX_") && !key.startsWith("VITE_"),
    ),
  );
  const run = spawnSync(
    process.execPath,
    [
      target.paths.convexCli,
      ...args,
      "--url",
      target.urls.cloud,
      "--admin-key",
      target.config.adminKey,
    ],
    {
      cwd: target.paths.backendRoot,
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 180_000,
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  if (run.status !== 0)
    throw new Error(
      `${name} failed: ${String(run.stderr).replaceAll(target.config.adminKey, "[redacted]")}`,
    );
  return { exitCode: run.status, logSha256: sha(`${run.stdout}\n${run.stderr}`) };
}
async function api(secret, path, method = "GET", body) {
  const response = await fetch(`${source.urls.site}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "X-Environment": "sandbox",
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    signal: AbortSignal.timeout(60_000),
  });
  const result = await response.json();
  assert.ok(response.ok, `${path}: ${result.error?.code ?? response.status}`);
  return result.data;
}
async function importXml(scope, secret, name) {
  const bytes = readFileSync(join(root, `tests/fixtures/nfe/4.00/${name}.xml`));
  const batch = await api(secret, "/v1/imports", "POST", {
    companyId: scope.companyId,
    files: [{ name: `${name}.xml`, size: bytes.length, sha256: sha(bytes) }],
  });
  const path = `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}`;
  const upload = await api(secret, `${path}/upload`, "POST");
  const response = await fetch(`${source.urls.site}/v1/import-upload`, {
    method: "POST",
    headers: { "X-Upload-Token": upload.token },
    body: bytes,
  });
  assert.equal(response.status, 200);
  await api(secret, `${path}/confirm`, "POST");
  for (let i = 0; i < 120; i++) {
    const file = (await api(secret, `/v1/imports/${batch.importId}`)).files[0];
    if (file.state === "succeeded" || file.documentId) return file.documentId;
    await delay(500);
  }
  throw new Error("Synthetic import did not complete");
}
async function organization(suffix, cnpj) {
  const secret = `fnfe_${randomBytes(32).toString("base64url")}`;
  const scope =
    /** @type {{organizationId: string, companyId: string, projectId: string, keyId: string}} */ (
      await call(source, "mutation", "testing/operationProof:prepare", {
        keyHash: sha(secret),
        suffix,
      })
    );
  await call(source, "mutation", "testing/closureProof:configure", { ...scope, cnpj });
  return { scope, secret };
}
/** @returns {Promise<any>} Rows by table, table totals and stored files. */
async function inventory(target, ids) {
  return jsonToConvex(
    JSON.parse(
      await call(target, "query", "testing/closureProof:inventory", { organizationIds: ids }),
    ),
  );
}
async function decisions(target) {
  const page = await call(target, "query", "organizationClosure:decisions", {
    paginationOpts: { numItems: 100, cursor: null },
  });
  assert.equal(page.isDone, true);
  return page.page;
}
async function missingJobs(target) {
  let missing = 0,
    next = { phase: 0, cursor: null };
  const phases = {};
  while (next) {
    const page = await call(target, "query", "retentionRecovery:inspect", next);
    phases[page.phase] = (phases[page.phase] ?? 0) + page.missing;
    missing += page.missing;
    next = page.next;
  }
  return { missing, phases };
}
async function until(name, check, attempts = 120) {
  for (let i = 0; i < attempts; i++) {
    const value = await check();
    if (value) return value;
    await delay(500);
  }
  throw new Error(`Timed out: ${name}`);
}
const rowsOf = (inv, table, organizationId) =>
  (inv.rows[table] ?? []).filter(
    (row) => row.organizationId === organizationId || row._id === organizationId,
  );
// Child rows carry no organizationId; only the two closed organizations have any in this dataset.
const childrenOf = (inv, table) => inv.rows[table] ?? [];
const stable = (rows) => sha(JSON.stringify(convexToJson(rows)));
// Fiscal descendants without organizationId, as `testing/closureProof:inventory` collects them.
const FISCAL_CHILDREN = [
  ["documentVersions", "fiscalDocuments", "documentId"],
  ["documentItems", "documentVersions", "versionId"],
  ["documentFiscalEvidence", "fiscalDocuments", "documentId"],
  ["documentListings", "fiscalDocuments", "documentId"],
  ["importFiles", "imports", "importId"],
  ["operationAttempts", "operations", "operationId"],
  ["operationAudit", "operations", "operationId"],
  ["operationProofDocuments", "operations", "operationId"],
];
const keysOf = (rowsByTable) =>
  Object.entries(rowsByTable).flatMap(([table, rows]) => rows.map((row) => `${table}:${row._id}`));
const storageOf = (rowsByTable) =>
  Object.values(rowsByTable)
    .flat()
    .flatMap((row) => [row.storageId, row.contentStorageId])
    .filter(Boolean);

const mode = process.argv[2];
const receipt = {
  codeSha: git(root, "rev-parse", "HEAD"),
  dirty: git(root, "status", "--porcelain") !== "",
  runnerSha256: sha(readFileSync(fileURLToPath(import.meta.url))),
  recordedAt: new Date().toISOString(),
  source: source.urls,
  syntheticOnly: true,
  result: "running",
};
try {
  assert.equal(receipt.dirty, false, "D05 proof requires a clean checkout before any writes");
  await safe(source);
  if (mode === "prepare") {
    const invoice = readFileSync(join(root, "tests/fixtures/nfe/4.00/invoice-authorized.xml"));
    const cnpj = processNfe(invoice).normalized.document.issuer.document;
    const closed = await organization(`closure05-${randomUUID()}`, cnpj);
    const kept = await organization(`closure05-${randomUUID()}`, cnpj);
    const unguarded = await organization(`closure05-${randomUUID()}`, cnpj);
    const documents = [
      await importXml(closed.scope, closed.secret, "invoice-authorized"),
      await importXml(closed.scope, closed.secret, "event-110111"),
      await importXml(kept.scope, kept.secret, "invoice-authorized"),
      await importXml(unguarded.scope, unguarded.secret, "invoice-authorized"),
      await importXml(unguarded.scope, unguarded.secret, "event-110111"),
    ];
    // An export of the organization to close; its files are an excluded class.
    const job = await api(closed.secret, "/v1/exports", "POST", {
      companyId: closed.scope.companyId,
      documentId: documents[0],
    });
    await until("export", async () => {
      const state = (await api(closed.secret, `/v1/exports/${job.id}`)).state;
      assert.ok(["running", "succeeded"].includes(state), state);
      return state === "succeeded";
    });
    // Deadlines that pass between the snapshot and the restore.
    const shortUntil = Date.now() + 90_000;
    await call(source, "mutation", "testing/closureProof:seed", {
      ...closed.scope,
      shortUntil,
      excluded: true,
    });
    await call(source, "mutation", "testing/closureProof:seed", {
      ...kept.scope,
      shortUntil,
      excluded: false,
    });
    // Same rows as the D01 closure, Production copy included: without guard, Production keeps nothing.
    await call(source, "mutation", "testing/closureProof:seed", {
      ...unguarded.scope,
      shortUntil,
      excluded: true,
    });
    const ids = [
      closed.scope.organizationId,
      kept.scope.organizationId,
      unguarded.scope.organizationId,
    ];
    // Imports finish their projection in the background; wait until the rows settle.
    let before = await inventory(source, ids);
    for (let i = 0; ; i++) {
      await delay(2000);
      const next = await inventory(source, ids);
      if (stable(next) === stable(before)) break;
      assert.ok(i < 60, "Synthetic dataset did not settle");
      before = next;
    }
    const snapshotDirectory = mkdtempSync(join(tmpdir(), "fnfe-d05-snapshot-")),
      custodyDirectory = mkdtempSync(join(tmpdir(), "fnfe-d05-register-"));
    const snapshot = join(snapshotDirectory, "snapshot.zip");
    const snapshotStarted = Date.now();
    const exported = cli(
      source,
      ["export", "--include-file-storage", "--path", snapshot],
      "export synthetic snapshot with storage",
    );
    // Nothing changed while the snapshot was written, so `before` describes it exactly.
    assert.equal(
      stable(await inventory(source, ids)),
      stable(before),
      "Data changed during export",
    );
    // The closure is decided after the snapshot, with its window already over.
    await call(source, "mutation", "testing/closureProof:closeNow", {
      organizationId: closed.scope.organizationId,
      requestedAt: Date.now() - 31 * DAY,
    });
    // The closure of ADR 0014, §4: its window already ran, so the purge starts at once.
    await call(source, "mutation", "testing/closureProof:closeNow", {
      organizationId: unguarded.scope.organizationId,
      requestedAt: Date.now(),
      withoutGuard: true,
    });
    const purgedOf = (organizationId) =>
      until("source purge", async () =>
        (await decisions(source)).find(
          (d) => d.organizationId === organizationId && d.state === "purged",
        ),
      );
    const purged = await purgedOf(closed.scope.organizationId);
    const purgedUnguarded = await purgedOf(unguarded.scope.organizationId);
    assert.equal(purged.withoutGuard, false);
    assert.equal(purgedUnguarded.withoutGuard, true);
    // The off-database register: ids and dates only.
    const register = join(custodyDirectory, "decisions.json");
    writeFileSync(register, JSON.stringify([purged, purgedUnguarded]), { mode: 0o600 });
    const state = {
      codeSha: receipt.codeSha,
      snapshot,
      snapshotDirectory,
      snapshotSha256: sha(readFileSync(snapshot)),
      register,
      custodyDirectory,
      registerSha256: sha(readFileSync(register)),
      closed: closed.scope,
      kept: kept.scope,
      unguarded: unguarded.scope,
      before: JSON.stringify(convexToJson(before)),
      shortUntil,
      snapshotStarted,
    };
    writeFileSync(join(output, "private.json"), JSON.stringify(state), { mode: 0o600 });
    Object.assign(receipt, {
      snapshotStarted,
      snapshotSha256: state.snapshotSha256,
      registerSha256: state.registerSha256,
      exported,
      sourcePurge: {
        removed: purged.removed,
        onTime: purged.purgedAt <= purged.purgeBy,
        withoutGuard: {
          removed: purgedUnguarded.removed,
          onTime: purgedUnguarded.purgedAt <= purgedUnguarded.purgeBy,
        },
      },
      dataset: {
        excludedRows: EXCLUDED.reduce(
          (n, t) =>
            n +
            rowsOf(before, t, closed.scope.organizationId).length +
            rowsOf(before, t, unguarded.scope.organizationId).length,
          0,
        ),
        documents: before.rows.fiscalDocuments.length,
        files: before.storage.length,
      },
      result: "passed",
    });
  } else if (mode === "restore") {
    const state = JSON.parse(readFileSync(join(output, "private.json"), "utf8"));
    assert.equal(state.codeSha, receipt.codeSha, "Restore requires the snapshot code revision");
    assert.equal(sha(readFileSync(state.snapshot)), state.snapshotSha256, "Snapshot differs");
    assert.equal(sha(readFileSync(state.register)), state.registerSha256, "Register differs");
    const destination = target(resolve(process.argv[3]));
    assert.equal(git(destination.paths.root, "rev-parse", "HEAD"), receipt.codeSha);
    assert.equal(git(destination.paths.root, "status", "--porcelain"), "");
    assert.notEqual(destination.paths.root, source.paths.root);
    assert.notEqual(destination.urls.cloud, source.urls.cloud);
    await safe(destination);
    await call(destination, "query", "testing/restoreProof:assertEmpty", {});
    const before = jsonToConvex(JSON.parse(state.before));
    const C = state.closed.organizationId,
      K = state.kept.organizationId,
      U = state.unguarded.organizationId,
      ids = [C, K, U];
    const classes = await call(destination, "query", "testing/closureProof:classes", {});
    /** The fiscal rows of an organization in an inventory, with their descendants. */
    const fiscalRowsOf = (inv, org) => {
      const owned = {};
      for (const table of Object.keys(inv.rows))
        if (classes[table] === "fiscal") owned[table] = rowsOf(inv, table, org);
      for (const [table, parent, field] of FISCAL_CHILDREN) {
        const parents = new Set((owned[parent] ?? []).map((row) => row._id));
        owned[table] = (inv.rows[table] ?? []).filter((row) => parents.has(row[field]));
      }
      return owned;
    };
    const presentIn = async (keys) =>
      new Set(
        keys.length
          ? await call(destination, "query", "testing/closureProof:present", { keys })
          : [],
      );
    const started = Date.now();
    const imported = cli(
      destination,
      ["import", state.snapshot, "--replace", "--yes"],
      "restore into disposable local deployment",
    );
    const restored = await inventory(destination, ids);
    assert.equal(stable(restored), stable(before), "Restored rows or files differ from snapshot");
    // The decisions made after the snapshot are absent from the restored data.
    assert.ok(
      !(await decisions(destination)).some((d) => d.organizationId === C || d.organizationId === U),
    );
    await until("short deadlines", async () => Date.now() > state.shortUntil + 1000, 400);
    const lost = await missingJobs(destination);
    assert.ok(lost.missing >= 3, `Expected lost jobs, found ${JSON.stringify(lost)}`);

    await call(destination, "mutation", "retentionRecovery:recover", { phase: 0, cursor: null });
    await until("recovered schedules", async () => (await missingJobs(destination)).missing === 0);
    const reapplied = [];
    for (const decision of JSON.parse(readFileSync(state.register, "utf8")))
      reapplied.push(
        await call(destination, "mutation", "organizationClosure:reapply", {
          organizationId: decision.organizationId,
          requestedAt: decision.requestedAt,
          exportUntil: decision.exportUntil,
          ...(decision.withoutGuard ? { withoutGuard: true } : {}),
        }),
      );
    assert.deepEqual(reapplied, ["closing", "closing"]);
    const purgedIn = (organizationId) =>
      until("destination purge", async () =>
        (await decisions(destination)).find(
          (d) => d.organizationId === organizationId && d.state === "purged",
        ),
      );
    const purge = await purgedIn(C);
    const unguardedPurge = await purgedIn(U);
    assert.equal(unguardedPurge.withoutGuard, true);
    assert.equal(unguardedPurge.exportUntil, unguardedPurge.requestedAt);
    // The fiscal class of the closure without guard leaves right after its purge.
    const fiscalOf = (inv, org) =>
      Object.keys(inv.rows)
        .filter((table) => classes[table] === "fiscal")
        .reduce((n, table) => n + rowsOf(inv, table, org).length, 0);
    const after = await until("expired retention rows", async () => {
      const inv = await inventory(destination, ids);
      const expired =
        (inv.rows.operationalAudit ?? []).some((row) => row.action === "proof.expired") ||
        (inv.rows.apiUsageEvents ?? []).some((row) => row.createdAt < started - 30 * DAY) ||
        // One expired access record per seeded organization, and every one in `ids` is seeded.
        inv.totals.accessRecords !== before.totals.accessRecords - ids.length ||
        fiscalOf(inv, U) > 0;
      return expired ? null : inv;
    });

    // Eligible classes of both closed organizations are gone, in tables and files.
    const remaining = Object.fromEntries(
      EXCLUDED.map((table) => [
        table,
        rowsOf(after, table, C).length + rowsOf(after, table, U).length,
      ]),
    );
    for (const table of CHILDREN) {
      if (table !== "exportTickets")
        assert.ok(childrenOf(before, table).length > 0, `The dataset needs ${table}`);
      remaining[table] = childrenOf(after, table).length;
    }
    assert.ok(
      Object.values(remaining).every((n) => n === 0),
      JSON.stringify(remaining),
    );
    const files = new Set(after.storage.map((file) => file.id));
    const exportFiles = childrenOf(before, "exportParts").map((part) => part.storageId);
    assert.ok(exportFiles.length > 0, "The dataset needs export files");
    for (const part of exportFiles) assert.ok(!files.has(part), "Export file survived the purge");
    // Conserved classes keep their exact rows and files.
    for (const table of CONSERVED)
      assert.equal(stable(rowsOf(after, table, C)), stable(rowsOf(before, table, C)), table);
    for (const artifact of rowsOf(before, "documentArtifacts", C))
      assert.ok(files.has(artifact.storageId), "Conserved original missing");
    // Without guard, the fiscal class goes, Production included, and `commercial` keeps its rows.
    const unguardedTables = Object.keys(before.rows).filter(
      (table) => rowsOf(before, table, U).length > 0,
    );
    // The capacity inventory follows the stored files: a removed original takes its row and stock.
    // Same for the bytes counted per database row (`capacityRecords`, keyed `<table>:<id>`).
    const FOLLOW_FILES = ["capacityFiles", "capacityRecords", "capacityTotals"];
    const commercialTables = unguardedTables.filter(
      (table) =>
        classes[table] === "commercial" &&
        !RETENTION.includes(table) &&
        !FOLLOW_FILES.includes(table),
    );
    const unguardedFiscal = fiscalRowsOf(before, U);
    const fiscalTables = Object.keys(unguardedFiscal).filter(
      (table) => unguardedFiscal[table].length > 0,
    );
    for (const table of [
      "fiscalDocuments",
      "documentArtifacts",
      "documentVersions",
      "documentFiscalEvidence",
      "documentListings",
      "imports",
      "importFiles",
      "operations",
      "operationAttempts",
      "operationAudit",
      "certificateAudit",
    ])
      assert.ok(fiscalTables.includes(table), `The dataset needs ${table} without guard`);
    assert.ok(
      rowsOf(before, "fiscalDocuments", U).some((row) => row.environment === "production"),
      "The dataset needs a Production document without guard",
    );
    assert.ok(commercialTables.includes("usageEvents"), "The dataset needs usage without guard");
    // Asked by id: a child whose parent is gone would not show in the inventory.
    const leftover = await presentIn(keysOf(unguardedFiscal));
    assert.equal(
      leftover.size,
      0,
      `Fiscal rows survived: ${JSON.stringify([...leftover].slice(0, 5))}`,
    );
    // The D01 guard keeps every fiscal row of its closure, descendants included.
    const conservedKeys = keysOf(fiscalRowsOf(before, C));
    assert.equal((await presentIn(conservedKeys)).size, conservedKeys.length, "D01 fiscal rows");
    for (const id of storageOf(fiscalRowsOf(before, C)))
      assert.ok(files.has(id), "Conserved fiscal file missing");
    for (const table of commercialTables)
      assert.equal(stable(rowsOf(after, table, U)), stable(rowsOf(before, table, U)), table);
    // A file also held by another organization stays; any other leaves with the row.
    const othersHold = new Set([
      ...storageOf(fiscalRowsOf(before, C)),
      ...storageOf(fiscalRowsOf(before, K)),
    ]);
    const unguardedFiles = storageOf(unguardedFiscal).filter((id) => !othersHold.has(id));
    assert.ok(unguardedFiles.length > 0, "The dataset needs files only the unguarded holds");
    for (const id of unguardedFiles) assert.ok(!files.has(id), "Unguarded fiscal file survived");
    const trackedBefore = rowsOf(before, "capacityFiles", U);
    const released = trackedBefore.filter((row) => !files.has(row.storageId));
    assert.ok(released.length > 0, "The dataset needs tracked originals without guard");
    assert.equal(
      stable(rowsOf(after, "capacityFiles", U)),
      stable(trackedBefore.filter((row) => files.has(row.storageId))),
      "capacityFiles",
    );
    const recordsBefore = rowsOf(before, "capacityRecords", U);
    const alive = await presentIn(recordsBefore.map((row) => row.key));
    const releasedRecords = recordsBefore.filter((row) => !alive.has(row.key));
    assert.ok(
      releasedRecords.some((row) => classes[row.key.split(":")[0]] === "fiscal"),
      "The dataset needs counted fiscal rows without guard",
    );
    assert.equal(
      stable(rowsOf(after, "capacityRecords", U)),
      stable(recordsBefore.filter((row) => alive.has(row.key))),
      "capacityRecords",
    );
    // A total is the sum of its lanes (#579): rows of one period and metric, in any lane.
    const lanesOf = (inv, period, metric) =>
      rowsOf(inv, "capacityTotals", U).filter(
        (row) => row.period === period && row.metric === metric,
      );
    const committedOf = (rows) => rows.reduce((n, row) => n + row.committed, 0);
    const totalKeys = new Set(
      rowsOf(before, "capacityTotals", U).map((row) => JSON.stringify([row.period, row.metric])),
    );
    for (const key of totalKeys) {
      const [period, metric] = JSON.parse(key);
      const was = lanesOf(before, period, metric);
      const now = lanesOf(after, period, metric);
      assert.ok(now.length, `capacityTotals ${period} ${metric}`);
      if (period !== "stock") assert.equal(stable(now), stable(was), "capacityTotals");
      else if (metric === "filesBytes" || metric === "temporaryBytes") {
        const kind = metric === "filesBytes" ? "original" : "temporary";
        const freed = released
          .filter((file) => (file.kind ?? "original") === kind)
          .reduce((n, file) => n + file.size, 0);
        assert.equal(committedOf(now), committedOf(was) - freed, `capacityTotals ${metric}`);
      } else if (metric === "databaseBytes") {
        const freed = releasedRecords.reduce((n, record) => n + record.size, 0);
        assert.equal(committedOf(now), committedOf(was) - freed, "capacityTotals databaseBytes");
      } else assert.equal(stable(now), stable(was), `capacityTotals ${metric}`);
    }
    const totals = (inv, org) =>
      rowsOf(inv, "apiUsageTotals", org).reduce((n, row) => n + row.count, 0) +
      rowsOf(inv, "apiUsageEvents", org).length;
    // REST receipts were compacted without losing a count, for every organization.
    for (const org of ids) {
      assert.equal(totals(after, org), totals(before, org));
      assert.equal(rowsOf(after, "apiUsageEvents", org).length, 1);
    }
    // The other organization is untouched beyond its own expired rows.
    for (const table of Object.keys(before.rows))
      if (!RETENTION.includes(table))
        assert.equal(stable(rowsOf(after, table, K)), stable(rowsOf(before, table, K)), table);
    assert.deepEqual(
      rowsOf(after, "operationalAudit", K).map((row) => row.action),
      rowsOf(before, "operationalAudit", K)
        .map((row) => row.action)
        .filter((action) => action !== "proof.expired"),
    );

    // Repeating the recovery and the decision changes nothing.
    await call(destination, "mutation", "retentionRecovery:recover", { phase: 0, cursor: null });
    const again = await call(destination, "mutation", "organizationClosure:reapply", {
      organizationId: C,
      requestedAt: purge.requestedAt,
    });
    assert.equal(again, "purged");
    const againUnguarded = await call(destination, "mutation", "organizationClosure:reapply", {
      organizationId: U,
      requestedAt: unguardedPurge.requestedAt,
      withoutGuard: true,
    });
    assert.equal(againUnguarded, "purged");
    await delay(5000);
    const repeated = await inventory(destination, ids);
    assert.equal(
      stable({ ...repeated, rows: { ...repeated.rows, operationalRetention: [] } }),
      stable({ ...after, rows: { ...after.rows, operationalRetention: [] } }),
    );
    assert.equal((await missingJobs(destination)).missing, 0);
    const completed = Date.now();
    await safe(destination);
    Object.assign(receipt, {
      destination: destination.urls,
      imported,
      emptyTargetConfirmed: { applicationTables: true, storage: true, authentication: true },
      snapshotSha256: state.snapshotSha256,
      restoredSha256: stable(restored),
      lostSchedules: lost,
      recoveredSchedules: { missing: 0 },
      purge: {
        reapplied,
        removed: purge.removed,
        requestedAt: purge.requestedAt,
        exportUntil: purge.exportUntil,
        purgedAt: purge.purgedAt,
        onTimeAfterRecovery: purge.purgedAt <= completed,
        excludedRemaining: remaining,
        exportFilesRemoved: exportFiles.length,
        conservedTables: CONSERVED,
      },
      purgeWithoutGuard: {
        removed: unguardedPurge.removed,
        requestedAt: unguardedPurge.requestedAt,
        exportUntil: unguardedPurge.exportUntil,
        purgedAt: unguardedPurge.purgedAt,
        fiscalRemoved: fiscalTables,
        fiscalFilesRemoved: unguardedFiles.length,
        commercialKept: commercialTables,
        capacityFilesReleased: released.length,
        capacityRecordsReleased: releasedRecords.length,
      },
      retention: {
        expiredTelemetryRemoved: true,
        restReceiptsCompacted: true,
        expiredAccessRecordsRemoved: ids.length,
      },
      repeatedProcessingUnchanged: true,
      finalSha256: stable(after),
      durationMs: completed - started,
      result: "passed",
    });
    // Separate, known temporary directories; no recursive deletion.
    unlinkSync(state.snapshot);
    rmdirSync(state.snapshotDirectory);
    unlinkSync(state.register);
    rmdirSync(state.custodyDirectory);
    receipt.restrictedTemporaryCopiesRemoved = true;
  } else throw new Error("Use prepare or restore <fresh-platform-worktree>");
} catch (error) {
  receipt.result = "failed";
  receipt.error = error.message;
  process.exitCode = 1;
}
writeFileSync(join(output, `${mode}.json`), JSON.stringify(receipt, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ mode, result: receipt.result, error: receipt.error }));
