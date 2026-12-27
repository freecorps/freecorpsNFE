import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CAPTURE_TERMS_VERSION } from "./lib/fiscalCaptureRelease";
import { settle } from "../../tests/helpers/closure";
import { fixture } from "../../tests/helpers/imports";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import { person } from "../../tests/helpers/platform";
import {
  transactionLedger,
  type DocWrite,
  type LedgerTransaction,
  type RangeRead,
} from "../../tests/helpers/transactionLedger";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";

/**
 * How often the Início's queries run again while a batch is imported (#569), and how many times
 * each one reads a company's capture release.
 *
 * A subscription runs again when a committed transaction writes a document it read or into an
 * index range it read. The ledger records both sides in convex-test: each query's read set (ids
 * and ranges by their equality prefix) and each import transaction's writes. A write counts
 * against the read set of the query's last run, refreshed after every step of the import (reserve,
 * upload, confirm, processing). The range's lower and upper bounds are not recorded, so a write
 * on the equality prefix counts even outside them: the count is an upper bound, measured the same
 * way before and after. The deployment may coalesce close transactions into one run.
 *
 * Measured in #569, before → after: `summary` 42 → 10 runs (only the documents it counts),
 * `alerts` 41 → 41; the release read 3 → 1 times. In #1015, `alerts` 41 → 6: the batch and each
 * file's confirmation, never the steps of its operation. The ceilings in `budget.json` are
 * those runs plus 10%, and one release read. Since #1271 the jobs of the last file run before the
 * count ends, one more run of each query: `summary` 11, `alerts` 7. In #1356, `alerts` 7 → 2: it
 * looks for the refused files and the stopped operations, and never reads a batch that goes well.
 */
const NOW = Date.UTC(2026, 9, 15, 15);
const MONTH_START = Date.UTC(2026, 9, 1, 3);
const FILES = 5;
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("consoleHomeInvalidation", [
  "summaryRunsPerImport",
  "alertsRunsPerImport",
  "captureReleaseReadsPerCompany",
] as const);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5201",
    CONVEX_SITE_URL: "http://127.0.0.1:3261",
    BETTER_AUTH_SECRET: "synthetic-home-secret",
    // Only the capture on: the release below is real, the rest of the deployment is the sandbox.
    FNFE_CAPTURE_FISCAL: "enabled",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const QUERIES = { "consoleHome:summary": "summary", "consoleHome:alerts": "alerts" } as const;
type Query = (typeof QUERIES)[keyof typeof QUERIES];
const queryOf = (tx: LedgerTransaction): Query | null =>
  tx.functions.map((name) => QUERIES[name as keyof typeof QUERIES]).find(Boolean) ?? null;

/** The fields of each index, by `table.index`, to place a written document in a range. */
const indexFields = new Map<string, string[]>();
for (const [table, definition] of Object.entries(schema.tables))
  for (const index of (
    definition as unknown as { " indexes": () => { indexDescriptor: string; fields: string[] }[] }
  )[" indexes"]())
    indexFields.set(`${table}.${index.indexDescriptor}`, index.fields);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type ReadSet = { ids: Set<string>; ranges: RangeRead[] };
/** Whether the write lands on something the query read: the document itself or its range. */
function lands(set: ReadSet, write: DocWrite) {
  if (set.ids.has(write.id)) return true;
  return set.ranges.some((range) => {
    if (range.table !== write.table) return false;
    // A scan, a system index or a page: every write to the table.
    const fields = indexFields.get(`${range.table}.${range.index}`);
    if (!fields || !range.eq.length) return true;
    const within = (doc: Record<string, unknown> | null) =>
      !!doc && range.eq.every((value, n) => same(doc[fields[n]!], value));
    return within(write.doc) || within(write.before);
  });
}

/**
 * Replays the ledger: each query's latest read set, and the import transactions that land on it,
 * by the tables they wrote.
 */
function runsDuringImport(transactions: LedgerTransaction[]) {
  const sets: Partial<Record<Query, ReadSet>> = {};
  const runs: Record<Query, { runs: number; byTable: Record<string, number> }> = {
    summary: { runs: 0, byTable: {} },
    alerts: { runs: 0, byTable: {} },
  };
  let importTransactions = 0;
  for (const tx of transactions) {
    const query = queryOf(tx);
    if (query) {
      sets[query] = { ids: new Set(tx.reads), ranges: tx.ranges };
      continue;
    }
    const writes = tx.writes.filter((write) => !write.rolledBack);
    if (!writes.length || tx.rolledBack) continue;
    importTransactions++;
    for (const name of Object.keys(runs) as Query[]) {
      const set = sets[name];
      const hits = set ? writes.filter((write) => lands(set, write)) : [];
      if (!hits.length) continue;
      runs[name].runs++;
      for (const table of new Set(hits.map((write) => write.table)))
        runs[name].byTable[table] = (runs[name].byTable[table] ?? 0) + 1;
    }
  }
  return { importTransactions, ...runs };
}

const homeArgs = (organizationId: Id<"organizations">) => ({
  organizationId,
  monthStart: MONTH_START,
  asOf: NOW,
  contextKey: "benchmark-569",
});

/** The company declared, with its fiscal capture in `release` (ADR 0007). */
async function withRelease(
  f: Awaited<ReturnType<typeof fixture>>,
  release: "none" | "released" | "withdrawn",
) {
  await f.t.run(async (ctx) => {
    await ctx.db.patch("companies", f.scope.companyId, { kind: "declared" });
    if (release === "none") return;
    const row = {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      released: release === "released",
      blocked: false,
      minIntervalHours: 1,
      reason: "Liberação sintética",
    };
    const eventId = await ctx.db.insert("captureReleaseEvents", {
      ...row,
      version: 1,
      kind: "console_release",
      terms: CAPTURE_TERMS_VERSION,
      revokedKeys: 0,
      buildSha: null,
      deployment: "",
      createdAt: NOW,
    });
    await ctx.db.insert("captureReleases", {
      ...row,
      releasedBefore: true,
      actor: "member:synthetic",
      version: 1,
      updatedAt: NOW,
      eventId,
    });
  });
}

it("counts the runs of the Início's queries during an import of five files", async () => {
  const f = await fixture();
  await withRelease(f, "released");
  const owner = await person(f.t, f.scope.organizationId, "owner");
  // First the jobs each step scheduled (projection, end of the batch): their writes count too.
  const look = async () => {
    await settle(f);
    await owner.query(api.consoleHome.summary, homeArgs(f.scope.organizationId));
    await owner.query(api.consoleHome.alerts, homeArgs(f.scope.organizationId));
  };
  // The same note in five files that differ only after the root: one document imported, four
  // with a caveat (`ARTIFACT_CONFLICT`), each file through every step of the pipeline.
  const xml = xmlFixture("invoice-authorized");
  const files = Array.from({ length: FILES }, (_, n) =>
    Buffer.concat([Buffer.from(xml), Buffer.from("\n".repeat(n))]),
  );
  const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const ledger = transactionLedger(f.t);
  try {
    await look();
    const reserved = await f.request("/v1/imports", "POST", {
      companyId: f.scope.companyId,
      files: files.map((bytes, n) => ({
        name: `nota-${n}.xml`,
        size: bytes.length,
        sha256: sha256(bytes),
      })),
    });
    expect(reserved.status).toBe(200);
    const batch = (await reserved.json()).data as {
      importId: Id<"imports">;
      fileIds: Id<"importFiles">[];
    };
    await look();
    for (const [n, fileId] of batch.fileIds.entries()) {
      const path = `/v1/imports/${batch.importId}/files/${fileId}`;
      const ticket = (await (await f.request(`${path}/upload`, "POST", {}, `up-${n}`)).json())
        .data as { token: string };
      await look();
      const uploaded = await f.t.fetch("/v1/import-upload", {
        method: "POST",
        headers: { "X-Upload-Token": ticket.token },
        body: new Uint8Array(files[n]!),
      });
      expect(uploaded.status).toBe(200);
      await look();
      const confirmed = await f.request(`${path}/confirm`, "POST", {}, `confirm-${n}`);
      expect(confirmed.status).toBe(200);
      const { operationId } = (await confirmed.json()).data as { operationId: Id<"operations"> };
      await look();
      await f.t.action(internal.operationWorker.run, { operationId, generation: 1 });
      await look();
    }
    const outcome = runsDuringImport(await ledger.finish(f.t));
    const imported = (await (await f.request(`/v1/imports/${batch.importId}`, "GET")).json()).data
      .files as { code: string }[];
    expect(imported.map((file) => file.code)).toEqual([
      "IMPORTED",
      ...Array<string>(FILES - 1).fill("ARTIFACT_CONFLICT"),
    ]);
    if (process.env.HOME_BENCHMARK) {
      mkdirSync(".ci-results/569", { recursive: true });
      writeFileSync(
        ".ci-results/569/invalidation.json",
        JSON.stringify({ codes: imported.map((file) => file.code), ...outcome }, null, 2) + "\n",
      );
    }
    expect(outcome.summary.runs).toBeLessThanOrEqual(LIMITS.summaryRunsPerImport);
    expect(outcome.alerts.runs).toBeLessThanOrEqual(LIMITS.alertsRunsPerImport);
  } finally {
    ledger.stop();
  }
});

// One company, so the reads per query are the reads per company.
it("reads a company's capture release once per query, whatever its state", async () => {
  const reads: Record<string, Record<Query, number>> = {};
  for (const release of ["none", "released", "withdrawn"] as const) {
    const f = await fixture();
    await withRelease(f, release);
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const ledger = transactionLedger(f.t);
    try {
      await owner.query(api.consoleHome.summary, homeArgs(f.scope.organizationId));
      await owner.query(api.consoleHome.alerts, homeArgs(f.scope.organizationId));
      const counted = { summary: 0, alerts: 0 };
      for (const tx of await ledger.finish(f.t)) {
        const query = queryOf(tx);
        if (query)
          counted[query] += tx.ranges.filter((range) => range.table === "captureReleases").length;
      }
      reads[release] = counted;
    } finally {
      ledger.stop();
    }
  }
  if (process.env.HOME_BENCHMARK) {
    mkdirSync(".ci-results/569", { recursive: true });
    writeFileSync(".ci-results/569/capture-release.json", JSON.stringify(reads, null, 2) + "\n");
  }
  for (const counted of Object.values(reads))
    for (const value of Object.values(counted))
      expect(value).toBeLessThanOrEqual(LIMITS.captureReleaseReadsPerCompany);
});
