import { appendFileSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import * as importProcessing from "./importProcessing";
import type { Id } from "./_generated/dataModel";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import { nfeWithItems } from "../../tests/helpers/document-footprint";
import { nfeNumber } from "../../tests/helpers/nfe-numbered";
import { fixture as importFixture } from "../../tests/helpers/imports";
import { fixture as exportFixture } from "../../tests/helpers/export-fixture";
import { claim, fixture as captureFixture, persist } from "../../tests/helpers/captures";
import { distributionXml } from "../../tests/helpers/distribution";
import {
  stubBuildSha,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";
import {
  appTransactions,
  rowSurface,
  touches,
  transactionLedger,
  transactionsByFunction,
  zeroDelta,
  type LedgerTransaction,
} from "../../tests/helpers/transactionLedger";

/**
 * Conflict surface of `capacityTotals` (#67): N concurrent imports, a capture batch of N notes and
 * two concurrent exports in one organization, through the real flows. convex-test serializes
 * transactions, so this counts what each transaction reads and writes in the table
 * (`transactionLedger`), not conflicts; the deployment's insights show those. A total is split in
 * lanes (#579): `hottestLane` is the most transactions that read or wrote one lane, the bound on
 * how many of them can conflict there, and `wideReads` the transactions that read every lane of a
 * total. The lane draws follow a fixed seed, so a run is repeatable. The capture run also counts
 * transactions per batch, the measure of #163. With FNFE_CONTENTION_OUT=<file> each run appends
 * its full report as a JSON line.
 */
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("capacityContention", [
  "importAppTransactions",
  "importTransactionsTouchingTotals",
  "importTotalsWrites",
  "captureAppTransactions",
  "captureTransactionsTouchingTotals",
  "captureTotalsWrites",
  "exportTransactionsTouchingTotals",
  "exportTotalsWrites",
  "zeroDeltaWrites",
  "importHottestLane",
  "captureHottestLane",
  "exportHottestLane",
  "bigNoteAppTransactions",
  "bigNoteItemTransactions",
  "bigNoteItemBytesRead",
] as const);
stubBuildSha("a".repeat(40));
usePlatformEnvironment({
  siteUrl: "http://localhost:5191",
  convexSiteUrl: "http://127.0.0.1:3240",
  secret: "synthetic-contention-secret",
  now: Date.UTC(2026, 10, 10, 12),
});

const N = 5;
/** Capacity policy on, with room for everything this file does (as in capacityFlows.test.ts). */
const policyOn = (t: PlatformTest, organizationId: Id<"organizations">) =>
  t.run(async (ctx) => {
    await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 1,
      filesBytes: 1e12,
      databaseBytes: 1e12,
      freeMonthlyCents: 1e9,
      allocatedFilesBytes: 0,
      allocatedDatabaseBytes: 0,
      allocatedFreeMonthlyCents: 0,
      admissionsUntil: Date.now() + 86_400_000,
      evidence: "synthetic-contention",
      updatedAt: Date.now(),
    });
    await ctx.db.insert("usagePlans", {
      organizationId,
      catalogTier: "free",
      name: "Prova",
      startsAt: 0,
      endsAt: null,
      limits: PLATFORM_PLANS.free.limits,
      concurrency: 10, // Every import of the run at once, as with the policy off.
      capacity: {
        ...PLATFORM_PLANS.free.capacity,
        filesBytes: 1e12,
        databaseBytes: 1e12,
        exportsCount: 1e6,
        exportsBytes: 1e12,
      },
      version: 1,
      updatedAt: Date.now(),
    });
  });

/**
 * Runs what is due within the next 10 s, the workpools' own polling included, until the queues
 * are quiet. Long timers (operation recovery at 60 s, expiry, retention) stay pending and out of
 * the measurement.
 */
async function settle(t: PlatformTest) {
  for (let i = 0; i < 40; i++) {
    vi.advanceTimersByTime(i < 20 ? 0 : 500);
    await t.finishInProgressScheduledFunctions();
  }
}

const TOTALS = [
  "capacityTotals",
  ["organizationId", "period", "metric"],
  "by_organizationId_and_period_and_metric",
] as const;
/** What a zero-delta write of `capacityTotals` leaves unchanged. */
const VALUES = ["committed", "reserved", "allowance"] as const;
const LANE_INDEX = "by_organizationId_and_period_and_metric_and_lane";

/** Math.random from a fixed seed (mulberry32), for repeatable lane draws. */
function seedRandom(seed: number) {
  let state = seed;
  return vi.spyOn(Math, "random").mockImplementation(() => {
    state = (state + 0x6d2b79f5) | 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  });
}

/**
 * Per lane row of `capacityTotals`: the transactions that read it (a range fixed on its lane, or
 * one over every lane of its total) or wrote it. Two transactions can conflict on the table only
 * where they meet on a row.
 */
function laneSurface(transactions: LedgerTransaction[]) {
  const totalOf = (doc: Record<string, unknown>) =>
    JSON.stringify([doc.organizationId, doc.period, doc.metric]);
  const ids = new Map<string, string>();
  for (const tx of transactions)
    for (const w of tx.writes)
      if (w.table === TOTALS[0] && w.doc && w.doc.metric !== undefined)
        ids.set(w.id, `${totalOf(w.doc)}#${Number(w.doc.lane ?? 0)}`);
  const lanes = new Map<string, Set<number>>();
  const wide = new Map<string, Set<number>>();
  const add = (map: Map<string, Set<number>>, key: string, seq: number) =>
    (map.get(key) ?? map.set(key, new Set()).get(key)!).add(seq);
  let wideReads = 0;
  for (const tx of transactions) {
    for (const r of tx.ranges) {
      if (r.table !== TOTALS[0]) continue;
      const total = JSON.stringify(r.eq.slice(0, 3));
      if (r.index === LANE_INDEX && r.eq.length === 4)
        add(lanes, `${total}#${Number(r.eq[3] ?? 0)}`, tx.seq);
      else if (r.index === TOTALS[2] && r.eq.length === 3) {
        wideReads++;
        add(wide, total, tx.seq);
      }
    }
    for (const w of tx.writes)
      if (w.table === TOTALS[0] && !w.rolledBack && ids.has(w.id))
        add(lanes, ids.get(w.id)!, tx.seq);
  }
  // A wide read meets every lane of its total, written or not.
  const totals = new Set(
    [...lanes.keys()].map((key) => key.split("#")[0]!).concat([...wide.keys()]),
  );
  const touching = [...totals].flatMap((total) =>
    Array.from(
      { length: 8 },
      (_, lane) =>
        new Set([...(lanes.get(`${total}#${lane}`) ?? []), ...(wide.get(total) ?? [])]).size,
    ),
  );
  return {
    hottestLane: Math.max(0, ...touching),
    wideReads,
    laneRows: new Set(ids.values()).size,
  };
}

/** The databases convex-test holds: the app's and those of the components `register` mounts. */
const DATABASES = [
  "",
  "betterAuth",
  "rateLimiter",
  "importPool",
  "capturePool",
  "webhookPool",
  "exportPool",
  "issuancePool",
  "contentPool",
];
type ScheduledJob = { _id: string; name: string; state: { kind: string } };
type InComponent = {
  runInComponent: <T>(
    path: string,
    fn: (ctx: {
      db: { system: { query: (table: "_scheduled_functions") => { collect(): Promise<T> } } };
    }) => Promise<T>,
  ) => Promise<T>;
};

/** Scheduled functions that ended failed, in every database convex-test holds. */
async function failedJobs(t: PlatformTest) {
  // What `t.run` runs on; convex-test leaves it out of its types.
  const { runInComponent } = t as unknown as InComponent;
  const failed: string[] = [];
  for (const path of DATABASES) {
    const jobs = await runInComponent<ScheduledJob[]>(path, (ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    for (const job of jobs)
      if (job.state.kind === "failed") failed.push(`${path || "app"} ${job.name} ${job._id}`);
  }
  return failed;
}

/**
 * The measured flows throw nothing: every transaction committed, and no scheduled function failed
 * after `before` (`failedJobs`). A scheduled function that throws is marked failed apart, without
 * a database call, so the ledger alone does not see its rollback.
 */
async function expectCommitted(
  t: PlatformTest,
  transactions: LedgerTransaction[],
  before: string[],
) {
  expect(transactions.filter((tx) => tx.rolledBack !== false).map((tx) => tx.functions)).toEqual(
    [],
  );
  expect((await failedJobs(t)).filter((job) => !before.includes(job))).toEqual([]);
}

/** What one run did to `capacityTotals`, per logical operation and per row. */
function report(transactions: LedgerTransaction[], operations: number) {
  const surface = rowSurface(transactions, TOTALS[0], [...TOTALS[1]], TOTALS[2], VALUES);
  const writes = surface.rows.reduce((n, r) => n + r.writes, 0);
  const zero = surface.rows.reduce((n, r) => n + r.zeroDeltaWrites, 0);
  const touching = transactions.filter((tx) => touches(tx, TOTALS[0]));
  return {
    operations,
    transactions: transactions.length,
    /** Without the components' own transactions (workpool loop, rate limiter). */
    appTransactions: appTransactions(transactions).length,
    transactionsTouchingTotals: touching.length,
    totalsRangeReads: surface.rangeReads,
    totalsWrites: writes,
    zeroDeltaWrites: zero,
    repeatedWritesInOneTransaction: surface.repeatedWrites,
    unknownKeyWrites: surface.unknownKeyWrites,
    perOperation: {
      transactions: +(transactions.length / operations).toFixed(2),
      totalsRangeReads: +(surface.rangeReads / operations).toFixed(2),
      totalsWrites: +(writes / operations).toFixed(2),
      zeroDeltaWrites: +(zero / operations).toFixed(2),
    },
    rows: surface.rows.map((r) => ({ ...r, key: JSON.parse(r.key).slice(1).join("/") })),
    ...laneSurface(transactions),
    capacityAccounts: rowSurface(
      transactions,
      "capacityAccounts",
      ["organizationId"],
      "by_organizationId",
    ).rows.map(({ key: _key, ...r }) => r),
    byFunction: transactionsByFunction(transactions, TOTALS[0]),
    writesByFunctionAndMetric: writesByFunctionAndMetric(transactions),
  };
}

/** Per outermost function and metric: writes, zero-delta writes, most writes in one transaction. */
function writesByFunctionAndMetric(transactions: LedgerTransaction[]) {
  const out: Record<string, { writes: number; zeroDelta: number; maxInOneTransaction: number }> =
    {};
  for (const tx of transactions) {
    const inTx = new Map<string, number>();
    for (const w of tx.writes) {
      if (w.table !== TOTALS[0] || !w.doc || w.rolledBack) continue;
      const key = `${tx.functions[0]} ${String(w.doc.metric)}`;
      const entry = (out[key] ??= { writes: 0, zeroDelta: 0, maxInOneTransaction: 0 });
      entry.writes++;
      if (zeroDelta(w, VALUES)) entry.zeroDelta++;
      inTx.set(key, (inTx.get(key) ?? 0) + 1);
    }
    for (const [key, n] of inTx)
      out[key]!.maxInOneTransaction = Math.max(out[key]!.maxInOneTransaction, n);
  }
  return out;
}

/** committed + reserved of each `capacityTotals` row, by period/metric. */
const totals = (t: PlatformTest) =>
  t.run(async (ctx) =>
    (await ctx.db.query("capacityTotals").collect()).reduce<Record<string, number>>((sums, row) => {
      // Every lane of a total adds to it.
      const key = `${row.period}/${row.metric}`;
      sums[key] = (sums[key] ?? 0) + row.committed + row.reserved;
      return sums;
    }, {}),
  );

async function concurrentImports(policy: boolean) {
  const files = Array.from({ length: N }, (_, i) => nfeNumber(100 + i));
  const f = await importFixture(files[0]!);
  if (policy) await policyOn(f.t, f.scope.organizationId);
  const random = seedRandom(579);
  const before = await totals(f.t);
  const failed = await failedJobs(f.t);
  const ledger = transactionLedger(f.t);
  try {
    const batches = await Promise.all(files.map((bytes, i) => f.reserve(bytes, `import-${i}`)));
    const uploads = await Promise.all(batches.map((b, i) => f.upload(b, files[i])));
    expect(uploads.map((r) => r.status)).toEqual(files.map(() => 200));
    const ops = await Promise.all(batches.map((b) => f.confirm(b)));
    await Promise.all(
      ops.map((op) =>
        f.t.action(internal.operationWorker.run, { operationId: op.operationId, generation: 1 }),
      ),
    );
    await settle(f.t);
    await ledger.finish(f.t);
    await expectCommitted(f.t, ledger.transactions, failed);
    // The ledger saw every change: its deltas add up to what the table holds now.
    const after = await totals(f.t);
    const seen: Record<string, number> = {};
    for (const tx of ledger.transactions)
      for (const w of tx.writes)
        if (w.table === TOTALS[0] && w.doc) {
          const key = `${String(w.doc.period)}/${String(w.doc.metric)}`;
          // A delete's `doc` is the row before it: what leaves the total.
          const after = w.op === "delete" ? 0 : Number(w.doc.committed) + Number(w.doc.reserved);
          const prior =
            w.op === "delete"
              ? Number(w.doc.committed) + Number(w.doc.reserved)
              : Number(w.before?.committed ?? 0) + Number(w.before?.reserved ?? 0);
          seen[key] = (seen[key] ?? 0) + after - prior;
        }
    for (const key of new Set([...Object.keys(after), ...Object.keys(seen)]))
      expect(seen[key] ?? 0, key).toBe((after[key] ?? 0) - (before[key] ?? 0));
    const results = await Promise.all(batches.map((b) => f.result(b)));
    expect(results.map((r) => r.files[0]!.code)).toEqual(files.map(() => "IMPORTED"));
    return report(ledger.transactions, N);
  } finally {
    ledger.stop();
    random.mockRestore();
  }
}

async function concurrentExports(policy: boolean) {
  const f = await exportFixture();
  if (policy) await policyOn(f.t, f.scope.organizationId);
  await settle(f.t);
  const failed = await failedJobs(f.t);
  const random = seedRandom(579);
  const ledger = transactionLedger(f.t);
  try {
    const jobs = await Promise.all(
      // `exports.create` admits at most 2 running exports per organization.
      Array.from({ length: 2 }, (_, i) => f.create(`export-${i}`)),
    );
    const done = await Promise.all(jobs.map((job) => f.finish(job.id)));
    await settle(f.t);
    await ledger.finish(f.t);
    await expectCommitted(f.t, ledger.transactions, failed);
    expect(done.map((job) => job.state)).toEqual(jobs.map(() => "succeeded"));
    return report(ledger.transactions, jobs.length);
  } finally {
    ledger.stop();
    random.mockRestore();
  }
}

/**
 * One capture batch of N notes of the same issuer: envelopes persisted one transaction each, then
 * each envelope's processing operation run at once, as the capture pool would.
 */
async function concurrentCapture(policy: boolean, account: "ready" | "notReady" | "none") {
  const f = await captureFixture();
  if (policy) await policyOn(f.t, f.scope.organizationId);
  // "ready": a plan claimed before the first source proved the account ready (`planCore`).
  // "notReady": an organization with earlier stock, waiting for `capacity:inventory`.
  // "none": the capture is the first source; its activation opens the account (#309).
  if (account !== "none")
    await f.t.run((ctx) =>
      ctx.db.insert("capacityAccounts", {
        organizationId: f.scope.organizationId,
        ready: account === "ready",
        phase: 0,
        cursor: null,
        updatedAt: Date.now(),
      }),
    );
  await f.command("activate");
  const token = await claim(f);
  const bytes = distributionXml({
    envelopes: Array.from({ length: N }, (_, i) => ({
      nsu: i + 1,
      xml: nfeNumber(200 + i),
      schema: "procNFe_v4.00.xsd",
    })),
  });
  const failed = await failedJobs(f.t);
  const random = seedRandom(579);
  const ledger = transactionLedger(f.t);
  try {
    await persist(f, token, bytes);
    await f.t.mutation(internal.operations.checkpoint, token);
    await f.t.mutation(internal.operations.publish, token);
    const envelopes = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
    await Promise.all(
      envelopes.map((e) =>
        f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 }),
      ),
    );
    await settle(f.t);
    await ledger.finish(f.t);
    await expectCommitted(f.t, ledger.transactions, failed);
    expect(
      await f.t.run(async (ctx) => (await ctx.db.query("fiscalDocuments").collect()).length),
    ).toBe(N);
    return report(ledger.transactions, N);
  } finally {
    ledger.stop();
    random.mockRestore();
  }
}

/** With FNFE_CONTENTION_OUT=<file>, appends each run's report to it as a JSON line. */
const record = (result: object) => {
  const out = process.env.FNFE_CONTENTION_OUT;
  if (out) appendFileSync(out, `${JSON.stringify(result)}\n`);
};

/** The ceilings every run of a flow keeps, with the policy on or off. */
function withinLimits(
  result: ReturnType<typeof report>,
  touching: number,
  writes: number,
  transactions?: number,
) {
  expect(result.zeroDeltaWrites).toBeLessThanOrEqual(LIMITS.zeroDeltaWrites);
  expect(result.transactionsTouchingTotals).toBeLessThanOrEqual(touching);
  expect(result.totalsWrites).toBeLessThanOrEqual(writes);
  if (transactions !== undefined) expect(result.appTransactions).toBeLessThanOrEqual(transactions);
}

it(`${N} concurrent imports in one organization, capacity policy off and on`, async () => {
  const off = await concurrentImports(false);
  const on = await concurrentImports(true);
  record({ flow: "import", policy: false, ...off });
  record({ flow: "import", policy: true, ...on });
  withinLimits(
    off,
    LIMITS.importTransactionsTouchingTotals,
    LIMITS.importTotalsWrites,
    LIMITS.importAppTransactions,
  );
  withinLimits(on, LIMITS.importTransactionsTouchingTotals, LIMITS.importTotalsWrites);
  // The policy adds reads and the allowances it sets aside, never units: with it on, a lane
  // may also be written to receive its share of the limit.
  expect(on.totalsWrites).toBeGreaterThanOrEqual(off.totalsWrites);
  for (const result of [off, on])
    expect(result.hottestLane).toBeLessThanOrEqual(LIMITS.importHottestLane);
}, 120_000);

it("one note of 990 items: the transactions that write them and what each reads (#1017)", async () => {
  const bytes = nfeWithItems(990).full;
  const f = await importFixture(bytes);
  const batch = await f.reserve(bytes, "big");
  expect((await f.upload(batch, bytes)).status).toBe(200);
  const op = await f.confirm(batch);
  const failed = await failedJobs(f.t);
  const reads: number[] = [];
  const items = importProcessing.items as unknown as {
    _handler: (ctx: MutationCtx, args: unknown) => Promise<boolean>;
  };
  const real = items._handler;
  const spy = vi.spyOn(items, "_handler").mockImplementation(async (ctx, args) => {
    const saved = await real(ctx, args);
    reads.push((await ctx.meta.getTransactionMetrics()).bytesRead.used);
    return saved;
  });
  const ledger = transactionLedger(f.t);
  try {
    await f.t.action(internal.operationWorker.run, { operationId: op.operationId, generation: 1 });
    await settle(f.t);
    await ledger.finish(f.t);
    await expectCommitted(f.t, ledger.transactions, failed);
    const result = {
      appTransactions: appTransactions(ledger.transactions).length,
      itemTransactions: reads.length,
      itemBytesRead: Math.max(...reads),
    };
    record({ flow: "bigNote", ...result });
    expect((await f.result(batch)).files[0]).toMatchObject({ code: "IMPORTED" });
    expect(result.appTransactions).toBeLessThanOrEqual(LIMITS.bigNoteAppTransactions);
    expect(result.itemTransactions).toBeLessThanOrEqual(LIMITS.bigNoteItemTransactions);
    expect(result.itemBytesRead).toBeLessThanOrEqual(LIMITS.bigNoteItemBytesRead);
  } finally {
    ledger.stop();
    spy.mockRestore();
  }
}, 120_000);

it("2 concurrent exports in one organization, capacity policy off and on", async () => {
  const off = await concurrentExports(false);
  const on = await concurrentExports(true);
  record({ flow: "export", policy: false, ...off });
  record({ flow: "export", policy: true, ...on });
  for (const result of [off, on]) {
    withinLimits(result, LIMITS.exportTransactionsTouchingTotals, LIMITS.exportTotalsWrites);
    expect(result.hottestLane).toBeLessThanOrEqual(LIMITS.exportHottestLane);
  }
}, 120_000);

it(`a capture batch of ${N} notes in one organization, capacity policy off and on`, async () => {
  const off = await concurrentCapture(false, "ready");
  const on = await concurrentCapture(true, "ready");
  // An account not ready (earlier stock, no recount yet) has every stock write also bump its
  // revision, for a running recount to restart on.
  const notReady = await concurrentCapture(false, "notReady");
  // A capture activated before any reservation opens a ready account (#309): it only reads it.
  const first = await concurrentCapture(false, "none");
  const firstOn = await concurrentCapture(true, "none");
  record({ flow: "capture", policy: false, account: "ready", ...off });
  record({ flow: "capture", policy: true, account: "ready", ...on });
  record({ flow: "capture", policy: false, account: "notReady", ...notReady });
  record({ flow: "capture", policy: false, account: "none", ...first });
  record({ flow: "capture", policy: true, account: "none", ...firstOn });
  const accountWrites = (result: typeof off) =>
    result.capacityAccounts.reduce((n, row) => n + row.writes, 0);
  // The measure responds: a not-ready account is written by the same flow.
  expect(accountWrites(notReady)).toBeGreaterThan(0);
  for (const result of [off, on, first, firstOn]) expect(accountWrites(result)).toBe(0);
  withinLimits(
    off,
    LIMITS.captureTransactionsTouchingTotals,
    LIMITS.captureTotalsWrites,
    LIMITS.captureAppTransactions,
  );
  withinLimits(on, LIMITS.captureTransactionsTouchingTotals, LIMITS.captureTotalsWrites);
  expect(on.totalsWrites).toBeGreaterThanOrEqual(off.totalsWrites);
  for (const result of [notReady, first]) expect(result.totalsWrites).toBe(off.totalsWrites);
  expect(firstOn.totalsWrites).toBe(on.totalsWrites);
  for (const result of [off, on, notReady, first, firstOn])
    expect(result.hottestLane).toBeLessThanOrEqual(LIMITS.captureHottestLane);
}, 120_000);
