import { appendFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";
import {
  coldTierSetup,
  enableColdTier,
  useBucket,
  type ColdTierFixture,
} from "../../tests/helpers/coldTier";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  appTransactions,
  touches,
  transactionLedger,
  transactionsByFunction,
} from "../../tests/helpers/transactionLedger";

/**
 * Transactions of one sweep of the cold tier (ADR 0010, C1; #163), from `coldTier.start` to the
 * hot files' grace, through the real steps and the real `coldTierWorker.move`. Three notes: one
 * with 63 published versions and its XML original, 64 objects in one passage; the imported note
 * as it usually is, one version and one original; and one with 64 versions, each with its own
 * original, 128 objects, which bounds the index ranges and documents read by the heaviest slice
 * transaction. Convex allows 4,096 index ranges (queries) per transaction, with separate limits on
 * documents and bytes read; this counts ranges and documents, not bytes. With
 * FNFE_COLD_TIER_PASSAGE_OUT=<file>
 * each run appends its report as a JSON line.
 */
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("coldTierPassage", [
  "appTransactions",
  "bookkeepingTransactions",
  "dropHotTransactions",
  "transactionsTouchingTotals",
  "totalsWrites",
  "noteBookkeepingTransactions",
  "sliceRanges",
  "sliceReads",
] as const);
usePlatformEnvironment({
  siteUrl: "http://localhost:5196",
  convexSiteUrl: "http://127.0.0.1:3245",
  secret: "synthetic-cold-passage",
});
const bucket = useBucket();

/** The per-object bookkeeping of the passage: intents and attaches, whatever their shape. */
const BOOKKEEPING = /^coldTier:(intend|attach)/;

/** A transaction of the passage's per-slice bookkeeping. */
const isSlice = (tx: { functions: string[] }) =>
  /^coldTier:(intendMany|attachMany|dropHotMany)$/.test(tx.functions[0] ?? "");

async function measure(f: ColdTierFixture) {
  enableColdTier(bucket);
  const ledger = transactionLedger(f.t);
  try {
    expect(await f.sweep(13)).toBe("started");
    const transactions = await ledger.finish(f.t);
    expect((await f.note()).coldState).toBe("cold");
    // Not the recovery sweep that watches the chain (#1261), nor the telemetry retention it arms
    // again after the jump of the clock: both run by the clock, whatever the passage has to move.
    const app = appTransactions(transactions).filter(
      (tx) => !/^(operations|telemetryRetention):sweep$/.test(tx.functions[0] ?? ""),
    );
    const byFunction = transactionsByFunction(app, "capacityTotals");
    const count = (pattern: RegExp) =>
      Object.entries(byFunction)
        .filter(([name]) => pattern.test(name))
        .reduce((n, [, entry]) => n + entry.transactions, 0);
    return {
      objects: bucket.objects.size,
      appTransactions: app.length,
      bookkeepingTransactions: count(BOOKKEEPING),
      dropHotTransactions: count(/^coldTier:dropHot/),
      transactionsTouchingTotals: app.filter((tx) => touches(tx, "capacityTotals")).length,
      totalsWrites: Object.values(byFunction).reduce((n, entry) => n + entry.writes, 0),
      // The heaviest slice transaction (intents, attaches, hot-file drops): index ranges opened
      // and documents read (not bytes). Convex allows 4,096 index ranges per transaction and
      // limits documents and bytes read separately.
      sliceRanges: Math.max(0, ...app.filter(isSlice).map((tx) => tx.ranges.length)),
      sliceReads: Math.max(0, ...app.filter(isSlice).map((tx) => tx.reads.length)),
      slicePeaks: Object.fromEntries(
        ["intendMany", "attachMany", "dropHotMany"].map((name) => {
          const txs = app.filter((tx) => tx.functions[0] === `coldTier:${name}`);
          return [
            name,
            {
              ranges: Math.max(0, ...txs.map((tx) => tx.ranges.length)),
              reads: Math.max(0, ...txs.map((tx) => tx.reads.length)),
            },
          ];
        }),
      ),
      byFunction,
    };
  } finally {
    ledger.stop();
  }
}
const report = (name: string, result: object) => {
  const out = process.env.FNFE_COLD_TIER_PASSAGE_OUT;
  if (out) appendFileSync(out, `${JSON.stringify({ name, ...result })}\n`);
};

it("one sweep moves a note of 64 objects in few transactions", async () => {
  const f = await coldTierSetup();
  const published = (await f.versions()).filter((v) => v.publishedAt !== undefined).length;
  await f.addVersions(63 - published);
  const result = await measure(f);
  report("note-64-objects", result);
  // 63 version blobs and 1 original.
  expect(result.objects).toBe(64);
  expect((await f.versions()).every((v) => v.contentObjectKey !== undefined)).toBe(true);
  expect(result.appTransactions).toBeLessThanOrEqual(LIMITS.appTransactions);
  expect(result.bookkeepingTransactions).toBeLessThanOrEqual(LIMITS.bookkeepingTransactions);
  expect(result.dropHotTransactions).toBeLessThanOrEqual(LIMITS.dropHotTransactions);
  expect(result.transactionsTouchingTotals).toBeLessThanOrEqual(LIMITS.transactionsTouchingTotals);
  expect(result.totalsWrites).toBeLessThanOrEqual(LIMITS.totalsWrites);
}, 120_000);

it("one sweep moves a usual note, one version and its original, in few transactions", async () => {
  const f = await coldTierSetup();
  const result = await measure(f);
  report("note-2-objects", result);
  expect(result.objects).toBe(2);
  expect(result.bookkeepingTransactions).toBeLessThanOrEqual(LIMITS.noteBookkeepingTransactions);
}, 120_000);

it("one sweep moves a note of 64 versions on 64 originals within the reads of a transaction", async () => {
  const f = await coldTierSetup();
  const published = (await f.versions()).filter((v) => v.publishedAt !== undefined).length;
  await f.addVersions(64 - published, { ownOriginals: true });
  const result = await measure(f);
  report("note-64-versions-64-originals", result);
  expect(result.objects).toBe(128);
  expect(result.sliceRanges).toBeLessThanOrEqual(LIMITS.sliceRanges);
  expect(result.sliceReads).toBeLessThanOrEqual(LIMITS.sliceReads);
}, 120_000);
