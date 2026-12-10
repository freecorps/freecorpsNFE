import { appendFileSync, readFileSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { SignedXml } from "xml-crypto";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import { accessKeyDigit } from "../../packages/fiscal-core/src/accessKey";
import { corpusRoot, fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { fixture as importFixture } from "../../tests/helpers/imports";
import { fixture as exportFixture } from "../../tests/helpers/export-fixture";
import { claim, fixture as captureFixture, persist } from "../../tests/helpers/captures";
import { distributionXml } from "../../tests/helpers/distribution";
import {
  platformTest,
  stubBuildSha,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";
import { hashApiKey } from "./lib/apiKeyCrypto";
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
] as const);
stubBuildSha("a".repeat(40));
usePlatformEnvironment({
  siteUrl: "http://localhost:5191",
  convexSiteUrl: "http://127.0.0.1:3240",
  secret: "synthetic-contention-secret",
  now: Date.UTC(2026, 10, 10, 12),
});

const N = 5;
const KEY = "35260911222333000181550010000000691123456787";

/** `invoice-authorized` as note number `n` of the same issuer: new access key, signed again. */
function nfeNumber(n: number) {
  const xml = corpus("invoice-authorized").toString("utf8");
  const base = `${KEY.slice(0, 25)}${String(n).padStart(9, "0")}${KEY.slice(34, 43)}`;
  const key = base + accessKeyDigit(base);
  const nfe = xml
    .match(/<NFe [\s\S]*<\/NFe>/)![0]
    .replace(/<Signature[\s\S]*<\/Signature>/, "")
    .replaceAll(KEY, key)
    .replace("<nNF>69</nNF>", `<nNF>${n}</nNF>`)
    .replace(`<cDV>${KEY.at(-1)}</cDV>`, `<cDV>${key.at(-1)}</cDV>`);
  const ds = "http://www.w3.org/2000/09/xmldsig#",
    c14n = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
  const signer = new SignedXml({
    privateKey: readFileSync(new URL("synthetic-signing-key.pem", corpusRoot), "utf8"),
    publicCert: readFileSync(new URL("synthetic-certificate.pem", corpusRoot), "utf8"),
    signatureAlgorithm: ds + "rsa-sha1",
    canonicalizationAlgorithm: c14n,
  });
  signer.addReference({
    xpath: "//*[local-name()='infNFe']",
    transforms: [ds + "enveloped-signature", c14n],
    digestAlgorithm: ds + "sha1",
  });
  signer.computeSignature(nfe, {
    location: { reference: "//*[local-name()='NFe']", action: "append" },
  });
  const signed = signer.getSignedXml();
  const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(signed)![1]!;
  return Buffer.from(
    xml
      .replace(/<NFe [\s\S]*<\/NFe>/, signed)
      .replaceAll(KEY, key)
      .replace(/<digVal>[^<]+<\/digVal>/, `<digVal>${digest}</digVal>`),
  );
}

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
  const ledger = transactionLedger();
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
  const ledger = transactionLedger();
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
  const ledger = transactionLedger();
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

it("the ledger splits concurrent transactions and records each one's reads and writes", async () => {
  const t = platformTest();
  const { organizationId } = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${"c".repeat(43)}`),
    suffix: crypto.randomUUID(),
  });
  const ledger = transactionLedger();
  try {
    const row = (metric: "filesBytes" | "databaseBytes" | "temporaryBytes") => ({
      organizationId,
      period: "stock",
      metric,
      committed: 1,
      reserved: 0,
      updatedAt: Date.now(),
    });
    // Three transactions at once: each insert lands in its own transaction.
    await Promise.all(
      (["filesBytes", "databaseBytes", "temporaryBytes"] as const).map((metric) =>
        t.run((ctx) => ctx.db.insert("capacityTotals", row(metric))),
      ),
    );
    // One transaction reads the row by index and writes it twice; the second write moves nothing.
    await t.run(async (ctx) => {
      const total = (await ctx.db
        .query("capacityTotals")
        .withIndex("by_organizationId_and_period_and_metric", (q) =>
          q.eq("organizationId", organizationId).eq("period", "stock").eq("metric", "filesBytes"),
        )
        .unique())!;
      await ctx.db.patch("capacityTotals", total._id, { committed: 2, updatedAt: Date.now() + 1 });
      await ctx.db.patch("capacityTotals", total._id, { updatedAt: Date.now() + 2 });
    });
    // A real function is named after its module and export.
    await t.mutation(internal.capacity.inventory, { organizationId });
    // Two queries in a row commit nothing, so they share a snapshot: still two transactions.
    for (const keyHash of ["a", "b"]) await t.query(internal.usage.restAdmissionScope, { keyHash });
    await ledger.finish(t);
    await t.run((ctx) => ctx.db.insert("capacityTotals", row("filesBytes")));
    const [a, b, c, patched, inventory, first, second, ...rest] = ledger.transactions;
    expect(rest).toEqual([]);
    expect([first, second].map((tx) => tx!.functions)).toEqual([
      ["usage:restAdmissionScope"],
      ["usage:restAdmissionScope"],
    ]);
    expect([a, b, c].map((tx) => tx!.writes.map((w) => [w.op, w.doc!.metric]))).toEqual([
      [["insert", "filesBytes"]],
      [["insert", "databaseBytes"]],
      [["insert", "temporaryBytes"]],
    ]);
    expect(patched!.ranges).toEqual([
      {
        table: "capacityTotals",
        index: "by_organizationId_and_period_and_metric",
        eq: [organizationId, "stock", "filesBytes"],
      },
    ]);
    expect(patched!.writes.map((w) => [w.op, w.changed])).toEqual([
      ["patch", ["committed", "updatedAt"]],
      ["patch", ["updatedAt"]],
    ]);
    expect(inventory!.functions[0]).toBe("capacity:inventory");
    expect(
      rowSurface(ledger.transactions, TOTALS[0], [...TOTALS[1]], TOTALS[2]).rows.find((r) =>
        r.key.endsWith('"filesBytes"]'),
      ),
    ).toMatchObject({ readers: 1, writers: 2, writes: 3, zeroDeltaWrites: 1 });
    expect(ledger.transactions.map((tx) => tx.rolledBack)).toEqual(
      ledger.transactions.map(() => false),
    );
  } finally {
    ledger.stop();
  }
});

/** A synthetic `capacityTotals` row of `organizationId`. */
const totalsRow = (
  organizationId: Id<"organizations">,
  metric: "filesBytes" | "databaseBytes" | "temporaryBytes",
  committed = 1,
) => ({ organizationId, period: "stock", metric, committed, reserved: 0, updatedAt: 0 });

it("the ledger leaves the order and the results of concurrent calls unchanged", async () => {
  const count = async (recording: boolean) => {
    const t = platformTest();
    const { organizationId } = await t.mutation(internal.testing.operationProof.prepare, {
      keyHash: await hashApiKey(`fnfe_${"d".repeat(43)}`),
      suffix: crypto.randomUUID(),
    });
    const ledger = recording ? transactionLedger() : null;
    try {
      return await t.run(async (ctx) => {
        const [, rows] = await Promise.all([
          ctx.db.insert("capacityTotals", totalsRow(organizationId, "filesBytes")),
          ctx.db.query("capacityTotals").collect(),
        ]);
        return rows.length;
      });
    } finally {
      await ledger?.finish(t);
    }
  };
  const without = await count(false);
  expect(without).toBe(1);
  expect(await count(true)).toBe(without);
});

/** Proof functions of the ledger, mounted beside `testing/operationProof`. */
const inner = makeFunctionReference<"mutation">("testing/operationProof:ledgerInner");
const withLedgerProof = {
  "../../platform/convex/testing/operationProof.ts": async () => ({
    ...(await import("./testing/operationProof")),
    ledgerInner: internalMutation({
      args: { organizationId: v.id("organizations"), fail: v.boolean() },
      returns: v.null(),
      handler: async (ctx, args) => {
        await ctx.db.insert("capacityTotals", totalsRow(args.organizationId, "temporaryBytes"));
        if (args.fail) throw new Error("synthetic rollback");
        return null;
      },
    }),
    ledgerOuter: internalMutation({
      args: { organizationId: v.id("organizations") },
      returns: v.null(),
      handler: async (ctx, args) => {
        // The first database call happens inside the nested mutation.
        await ctx.runMutation(inner, { organizationId: args.organizationId, fail: false });
        try {
          await ctx.runMutation(inner, { organizationId: args.organizationId, fail: true });
        } catch {
          // Its insert is rolled back; the outer mutation carries on.
        }
        await ctx.db.insert("capacityTotals", totalsRow(args.organizationId, "filesBytes"));
        return null;
      },
    }),
  }),
};

it("the ledger names a transaction after its outermost function and marks rolled-back writes", async () => {
  const t = platformTest(withLedgerProof);
  const { organizationId } = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${"e".repeat(43)}`),
    suffix: crypto.randomUUID(),
  });
  const ledger = transactionLedger();
  try {
    await t.mutation(makeFunctionReference<"mutation">("testing/operationProof:ledgerOuter"), {
      organizationId,
    });
    // A top-level transaction that throws commits nothing; the next one shares its snapshot.
    await expect(
      t.run(async (ctx) => {
        await ctx.db.insert("capacityTotals", totalsRow(organizationId, "databaseBytes"));
        throw new Error("synthetic rollback");
      }),
    ).rejects.toThrow("synthetic rollback");
    await t.run((ctx) =>
      ctx.db.insert("capacityTotals", totalsRow(organizationId, "databaseBytes", 2)),
    );
    const [outer, thrown, last, ...rest] = await ledger.finish(t);
    expect(rest).toEqual([]);
    expect(outer).toMatchObject({
      functions: ["testing/operationProof:ledgerOuter", "testing/operationProof:ledgerInner"],
      component: "",
      rolledBack: false,
    });
    expect(outer!.writes.map((w) => [w.doc!.metric, w.rolledBack])).toEqual([
      ["temporaryBytes", false],
      ["temporaryBytes", true],
      ["filesBytes", false],
    ]);
    expect(thrown).toMatchObject({ rolledBack: true });
    expect(thrown!.writes.map((w) => w.rolledBack)).toEqual([true]);
    expect(last).toMatchObject({ rolledBack: false });
    // Summaries count only what committed.
    expect(transactionsByFunction(ledger.transactions, TOTALS[0])).toMatchObject({
      "testing/operationProof:ledgerOuter": { transactions: 1, writes: 2 },
      "(test)": { transactions: 2, writes: 1 },
    });
    expect(appTransactions(ledger.transactions)).toEqual([outer]);
  } finally {
    ledger.stop();
  }
});

it("counts a zero insert as a zero-delta write, never an unseen patch, and stop is safe to repeat", async () => {
  const t = platformTest();
  const { organizationId } = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${"f".repeat(43)}`),
    suffix: crypto.randomUUID(),
  });
  // Written before the ledger starts: no recorded version names its row.
  const hidden = await t.run((ctx) =>
    ctx.db.insert("capacityTotals", totalsRow(organizationId, "temporaryBytes")),
  );
  const ledger = transactionLedger();
  try {
    const zero = await t.run((ctx) =>
      ctx.db.insert("capacityTotals", totalsRow(organizationId, "filesBytes", 0)),
    );
    await t.run((ctx) =>
      ctx.db.insert("capacityTotals", totalsRow(organizationId, "databaseBytes")),
    );
    // Patches without a read first: the version before them is unknown.
    await t.run((ctx) => ctx.db.patch("capacityTotals", zero, { committed: 0 }));
    await t.run((ctx) => ctx.db.patch("capacityTotals", hidden, { committed: 1 }));
    const transactions = await ledger.finish(t);
    ledger.stop();
    expect(transactions.flatMap((tx) => tx.writes.map((w) => [w.op, w.unseen]))).toEqual([
      ["insert", false],
      ["insert", false],
      ["patch", true],
      ["patch", true],
    ]);
    const surface = rowSurface(transactions, TOTALS[0], [...TOTALS[1]], TOTALS[2], VALUES);
    // The unseen patch of the zero row takes its key from the insert, and is no zero-delta write.
    expect(surface.rows.map((r) => [JSON.parse(r.key)[2], r.writes, r.zeroDeltaWrites])).toEqual([
      ["filesBytes", 2, 1],
      ["databaseBytes", 1, 0],
    ]);
    expect(surface.unknownKeyWrites).toBe(1);
    // Stopped: nothing more is recorded.
    await t.run((ctx) =>
      ctx.db.insert("capacityTotals", totalsRow(organizationId, "temporaryBytes")),
    );
    expect(transactions).toHaveLength(4);
  } finally {
    ledger.stop();
  }
});

it("a nested mutation that throws as the first database work keeps one committed transaction", async () => {
  const t = platformTest(withLedgerProof);
  const { organizationId } = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${"9".repeat(43)}`),
    suffix: crypto.randomUUID(),
  });
  const ledger = transactionLedger();
  try {
    await t.run(async (ctx) => {
      try {
        await ctx.runMutation(inner, { organizationId, fail: true });
      } catch {
        // Its insert is rolled back; the transaction carries on.
      }
      await ctx.db.insert("capacityTotals", totalsRow(organizationId, "filesBytes"));
    });
    const transactions = await ledger.finish(t);
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      functions: ["(test)", "testing/operationProof:ledgerInner"],
      rolledBack: false,
    });
    expect(transactions[0]!.writes.map((w) => [w.doc!.metric, w.rolledBack])).toEqual([
      ["temporaryBytes", true],
      ["filesBytes", false],
    ]);
  } finally {
    ledger.stop();
  }
});

it("a scheduled mutation that throws fails the commit check, though the ledger sees no rollback", async () => {
  const t = platformTest(withLedgerProof);
  const { organizationId } = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${"8".repeat(43)}`),
    suffix: crypto.randomUUID(),
  });
  const failed = await failedJobs(t);
  const ledger = transactionLedger();
  try {
    await t.run(async (ctx) => {
      await ctx.scheduler.runAfter(0, inner, { organizationId, fail: true });
    });
    await settle(t);
    const transactions = await ledger.finish(t);
    expect(transactions.filter((tx) => tx.rolledBack !== false)).toEqual([]);
    expect(await failedJobs(t)).toEqual([
      expect.stringMatching(/^app testing\/operationProof:ledgerInner /),
    ]);
    await expect(expectCommitted(t, transactions, failed)).rejects.toThrow();
  } finally {
    ledger.stop();
  }
});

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
