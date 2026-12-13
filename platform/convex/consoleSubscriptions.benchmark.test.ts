import { appendFileSync } from "node:fs";
import { cancelScheduledRuns, drainCountQueue } from "../../tests/helpers/listingCount";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { defaultThresholds } from "./lib/operationalMetrics";
import { person, platformTest, signedIn, stubBuildSha } from "../../tests/helpers/platform";
import { claim, fixture as captureFixture, persist } from "../../tests/helpers/captures";
import { distributionXml } from "../../tests/helpers/distribution";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { insertFiscal } from "./lib/capacityCore";
import {
  transactionLedger,
  type LedgerTransaction,
  type RangeRead,
} from "../../tests/helpers/transactionLedger";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";

/**
 * #571: what two live panels of the console cost while nothing visible changes.
 *
 * Operações: `observability.overview` runs again in the deployment whenever a transaction writes
 * a document, or into an index range, it read. With 20 monitors evaluated by the real scheduler
 * every minute, over metrics that keep their meaning (an operation queued for a while, its alert
 * open), this counts the evaluations that wrote into the overview's read set: each one is a
 * re-execution for whoever has the page open. The first round measures new monitors and is
 * counted apart.
 *
 * Captura: `captures.history` shows the last 10 queries; this counts the `captureAudit` rows it
 * reads in a stream with many more queries, each with a few rows of its own.
 *
 * Captura (#618): `documents.summaryCount` runs again at each summary captured; this counts the
 * rows it reads in two companies, one with few summaries and one with many, before the backfill
 * of its count (the scan) and after it (the aggregate). After it no `fiscalDocuments` row is read,
 * and the reads have a ceiling that holds for any number of summaries: the access check, the
 * backfill marker (its tree and root), and the company's tree, its root and the root's children,
 * at most 17 with the component's 16-item nodes (the root is lazy: it keeps no total, so the
 * count adds its children's).
 *
 * With FNFE_CONSOLE_SUBSCRIPTIONS_OUT=<file> each run appends its report as a JSON line.
 */
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("consoleSubscriptions", [
  "overviewSteadyReexecutionsPerMinute",
  "historyAuditRowsRead",
  "summaryCountDocumentRowsRead",
  "summaryCountRowsRead",
] as const);
const MONITORS = 20;
const ROUNDS = 10;
const QUERIES = 70;
const ROWS_PER_QUERY = 3;

stubBuildSha("a".repeat(40));
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const [k, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5203",
    CONVEX_SITE_URL: "http://127.0.0.1:3263",
    BETTER_AUTH_SECRET: "synthetic-subscriptions-secret",
    FNFE_WEBHOOK_MASTER_KEY: "ab".repeat(32),
  }))
    vi.stubEnv(k, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Json = Record<string, unknown>;
/** The fields of an index named `by_a_and_b`, in order. */
const indexFields = (index: string) => index.replace(/^by_/, "").split("_and_");
/** Whether a committed write of `tx` lands in a document or an index range `reader` read. */
function invalidates(reader: LedgerTransaction, tx: LedgerTransaction) {
  const inRange = (range: RangeRead, doc: Json | null) =>
    !!doc &&
    indexFields(range.index)
      .slice(0, range.eq.length)
      .every((field, i) => JSON.stringify(doc[field]) === JSON.stringify(range.eq[i]));
  return tx.writes.some(
    (w) =>
      !w.rolledBack &&
      (reader.reads.includes(w.id) ||
        reader.ranges.some(
          (range) =>
            range.table === w.table &&
            range.index !== "by_creation_time" &&
            (inRange(range, w.doc) || inRange(range, w.before)),
        )),
  );
}

async function operationsScope() {
  const t = platformTest();
  const keyHash = await hashApiKey(`fnfe_${"b".repeat(43)}`);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash,
    suffix: crypto.randomUUID(),
  });
  const { user, client } = await signedIn(t, { sessionExpiresAt: Date.now() + 86_400_000 });
  const ownerMembershipId = await t.run(async (ctx) => {
    const member = (await ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_state", (q) =>
        q.eq("organizationId", scope.organizationId).eq("state", "active"),
      )
      .first())!;
    await ctx.db.patch("memberships", member._id, { authUserId: user._id });
    return member._id;
  });
  return { t, client, scope, ownerMembershipId };
}

it("Operações não reexecuta entre avaliações com métricas estáveis (#571)", async () => {
  const { t, client, scope, ownerMembershipId } = await operationsScope();
  const now = Date.now();
  const monitorIds: Id<"operationalMonitors">[] = await t.run(async (ctx) => {
    // One operation queued ten minutes ago: the queue metric ages every minute, its alert stays
    // open, and nothing else changes.
    await ctx.db.insert("operations", {
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      companyId: scope.companyId,
      environment: "sandbox",
      task: { name: "synthetic", workload: "import", scope: "documents:import", executor: "x" },
      request: "{}",
      requestHash: "hash",
      projectEpoch: 0,
      grantEpoch: 0,
      state: "queued",
      stage: "ready",
      generation: 1,
      fence: 0,
      attempts: 0,
      maxAttempts: 6,
      leaseUntil: 0,
      nextAttemptAt: now - 600_000,
      backoffMs: 0,
      jitterMs: 0,
      uncertain: false,
      createdAt: now - 600_000,
      updatedAt: now,
    });
    const ids = [];
    // The same scope twenty times: `evaluate` reads the scope, not the uniqueness `configure`
    // keeps, so the twenty cost what twenty companies would.
    for (let i = 0; i < MONITORS; i++) {
      const monitorId = await ctx.db.insert("operationalMonitors", {
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        companyId: scope.companyId,
        environment: "sandbox",
        ownerMembershipId,
        enabled: true,
        notify: false,
        thresholds: defaultThresholds,
        generation: 1,
        metrics: [],
        createdAt: now,
      });
      await ctx.scheduler.runAfter(0, internal.observability.evaluate, {
        monitorId,
        generation: 1,
      });
      ids.push(monitorId);
    }
    return ids;
  });
  expect(monitorIds).toHaveLength(MONITORS);
  const overviewArgs = { organizationId: scope.organizationId, contextKey: "rerun" };
  const ledger = transactionLedger();
  const evaluations: LedgerTransaction[][] = [];
  let reader: LedgerTransaction | undefined;
  try {
    for (let round = 0; round <= ROUNDS; round++) {
      // A little past the minute: the next evaluation is due 60 s after the previous one ran.
      vi.advanceTimersByTime(round === 0 ? 1 : 61_000);
      const before = (await ledger.flush()).length;
      await t.finishInProgressScheduledFunctions();
      evaluations.push(
        (await ledger.flush())
          .slice(before)
          .filter((tx) => tx.functions[0] === "observability:evaluate"),
      );
      if (round === 0) {
        const start = (await ledger.flush()).length;
        await client.query(api.observability.overview, overviewArgs);
        reader = (await ledger.flush()).slice(start).find((tx) => tx.functions.length);
      }
    }
    await ledger.finish(t);
  } finally {
    ledger.stop();
  }
  expect(reader).toBeDefined();
  const overview = await client.query(api.observability.overview, overviewArgs);
  expect(overview.alerts).toHaveLength(MONITORS);
  expect(overview.monitors.every((m) => m.metrics.length === 6)).toBe(true);
  const perRound = evaluations.map((round) => ({
    evaluations: round.length,
    reexecutions: round.filter((tx) => invalidates(reader!, tx)).length,
  }));
  expect(perRound.every((r) => r.evaluations === MONITORS)).toBe(true);
  const steady = perRound.slice(1);
  const result = {
    monitors: MONITORS,
    rounds: ROUNDS,
    firstRoundReexecutions: perRound[0]!.reexecutions,
    overviewSteadyReexecutionsPerMinute: Math.max(...steady.map((r) => r.reexecutions)),
    steadyReexecutions: steady.reduce((n, r) => n + r.reexecutions, 0),
  };
  const out = process.env.FNFE_CONSOLE_SUBSCRIPTIONS_OUT;
  if (out) appendFileSync(out, `${JSON.stringify({ overview: result })}\n`);
  expect(result.overviewSteadyReexecutionsPerMinute).toBeLessThanOrEqual(
    LIMITS.overviewSteadyReexecutionsPerMinute,
  );
}, 120_000);

it("Captura lê só as linhas das consultas que mostra (#571)", async () => {
  const f = await captureFixture();
  await f.command("activate");
  const scope = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  // Seventy queries, each started, refused before leaving and followed by a postponement.
  await f.t.run(async (ctx) => {
    const stream = (await ctx.db.query("captureStreams").first())!;
    const base = Date.now();
    for (let q = 0; q < QUERIES; q++)
      for (const [i, action] of ["query_started", "query_refused", "interval_postponed"].entries())
        await ctx.db.insert("captureAudit", {
          streamId: stream._id,
          organizationId: stream.organizationId,
          action,
          actor: "system",
          checkpoint: stream.checkpoint,
          createdAt: base + q * 10 + i,
        });
  });
  const viewer = await person(f.t, f.scope.organizationId, "viewer", {
    companyId: f.scope.companyId,
  });
  const ledger = transactionLedger();
  let history;
  let transactions: LedgerTransaction[];
  try {
    history = await viewer.query(api.captures.history, scope);
    transactions = await ledger.finish(f.t);
  } finally {
    ledger.stop();
  }
  expect(history).toHaveLength(10);
  expect(history.every((entry) => entry.outcome === "not-sent")).toBe(true);
  const read = transactions.find((tx) => tx.functions[0] === "captures:history")!;
  const auditIds = new Set(
    await f.t.run(async (ctx) => (await ctx.db.query("captureAudit").collect()).map((r) => r._id)),
  );
  const result = {
    queries: QUERIES,
    rowsPerQuery: ROWS_PER_QUERY,
    shown: history.length,
    historyAuditRowsRead: read.reads.filter((id) => auditIds.has(id as Id<"captureAudit">)).length,
  };
  const out = process.env.FNFE_CONSOLE_SUBSCRIPTIONS_OUT;
  if (out) appendFileSync(out, `${JSON.stringify({ history: result })}\n`);
  expect(result.historyAuditRowsRead).toBeLessThanOrEqual(LIMITS.historyAuditRowsRead);
}, 120_000);

it("o resumo da Captura lê linhas com teto, com poucos ou muitos resumos (#618)", async () => {
  const SMALL = 10;
  const LARGE = 400;
  const f = await captureFixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }] }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    if (e.operationId)
      await f.t.action(internal.operationWorker.run, { operationId: e.operationId, generation: 1 });
  const other = await captureFixture(f.t);
  const companies = [
    { f, size: SMALL },
    { f: other, size: LARGE },
  ];
  // Summaries from before the count (written outside the writers), as on a deployment at the
  // rollout: SMALL in the first company (counting the captured one), LARGE in the second.
  await f.t.run(async (ctx) => {
    const doc = (await ctx.db.query("fiscalDocuments").first())!;
    const { _id, _creationTime, ...fields } = doc;
    void [_id, _creationTime];
    for (let n = 1; n < SMALL; n++) await ctx.db.insert("fiscalDocuments", fields);
    for (let n = 0; n < LARGE; n++)
      await ctx.db.insert("fiscalDocuments", {
        ...fields,
        organizationId: other.scope.organizationId,
        companyId: other.scope.companyId,
      });
  });
  const documentIds = new Set(
    await f.t.run(async (ctx) =>
      (await ctx.db.query("fiscalDocuments").collect()).map((doc) => String(doc._id)),
    ),
  );
  const measure = async (c: (typeof companies)[number]) => {
    const scope = {
      organizationId: c.f.scope.organizationId,
      companyId: c.f.scope.companyId,
      environment: "sandbox" as const,
    };
    const viewer = await person(f.t, scope.organizationId, "viewer", {
      companyId: scope.companyId,
    });
    const ledger = transactionLedger();
    let answer, transactions: LedgerTransaction[];
    try {
      answer = await viewer.query(api.documents.summaryCount, scope);
      transactions = await ledger.finish(f.t);
    } finally {
      ledger.stop();
    }
    const read = transactions.find((tx) => tx.functions[0] === "documents:summaryCount")!;
    return {
      summaries: c.size,
      answer,
      reads: read.reads.length,
      documentRowsRead: read.reads.filter((id) => documentIds.has(id)).length,
    };
  };
  const before = [await measure(companies[0]!), await measure(companies[1]!)];
  let cursor: string | null = null;
  do cursor = (await f.t.mutation(internal.summaryCountBackfill.run, { cursor })).cursor;
  while (cursor);
  // The count shows what its queue applied (`lib/countQueue.ts`, #670).
  await cancelScheduledRuns(f.t, "summaryCountBackfill");
  await drainCountQueue(f.t);
  const after = [await measure(companies[0]!), await measure(companies[1]!)];
  // One more summary through the writers: the count follows it without a new backfill.
  await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...fields } = (await ctx.db.query("fiscalDocuments").first())!;
    void [_id, _creationTime];
    await insertFiscal(ctx, "fiscalDocuments", fields, false);
  });
  await drainCountQueue(f.t);
  expect((await measure(companies[0]!)).answer).toEqual({ count: SMALL + 1, more: false });
  for (const i of companies.keys()) expect(after[i]!.answer).toEqual(before[i]!.answer);
  expect(after[0]!.answer).toEqual({ count: SMALL, more: false });
  expect(after[1]!.answer).toEqual({ count: 100, more: true });
  const result = {
    before,
    after,
    summaryCountDocumentRowsRead: Math.max(...after.map((m) => m.documentRowsRead)),
    summaryCountRowsRead: Math.max(...after.map((m) => m.reads)),
  };
  const out = process.env.FNFE_CONSOLE_SUBSCRIPTIONS_OUT;
  if (out) appendFileSync(out, `${JSON.stringify({ summaryCount: result })}\n`);
  expect(result.summaryCountDocumentRowsRead).toBeLessThanOrEqual(
    LIMITS.summaryCountDocumentRowsRead,
  );
  expect(result.summaryCountRowsRead).toBeLessThanOrEqual(LIMITS.summaryCountRowsRead);
}, 120_000);
