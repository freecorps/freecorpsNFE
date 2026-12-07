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
 * hot files' grace, through the real steps and the real `coldTierWorker.move`. Two notes: one
 * with 63 published versions and its XML original, 64 objects in one passage, and the imported
 * note as it usually is, one version and one original. With FNFE_COLD_TIER_PASSAGE_OUT=<file>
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
] as const);
usePlatformEnvironment({
  siteUrl: "http://localhost:5196",
  convexSiteUrl: "http://127.0.0.1:3245",
  secret: "synthetic-cold-passage",
});
const bucket = useBucket();

/** The per-object bookkeeping of the passage: intents and attaches, whatever their shape. */
const BOOKKEEPING = /^coldTier:(intend|attach)/;

async function measure(f: ColdTierFixture) {
  enableColdTier(bucket);
  const ledger = transactionLedger();
  try {
    expect(await f.sweep(13)).toBe("started");
    const transactions = await ledger.finish(f.t);
    expect((await f.note()).coldState).toBe("cold");
    const app = appTransactions(transactions);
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
