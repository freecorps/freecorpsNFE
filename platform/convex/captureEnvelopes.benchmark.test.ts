import { appendFileSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { claim, fixture, raw } from "../../tests/helpers/captures";
import { distributionXml } from "../../tests/helpers/distribution";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";
import {
  appTransactions,
  touches,
  transactionLedger,
  transactionsByFunction,
} from "../../tests/helpers/transactionLedger";

/**
 * Transactions of the capture worker for one full answer of the source (#163): 50 envelopes,
 * from the stored raw answer to the last envelope, through the real worker. The raw answer is
 * stored before the measurement, as a resumed attempt finds it; the measurement starts at the
 * worker's `prepare`. With FNFE_CAPTURE_ENVELOPES_OUT=<file> the run appends its report as a JSON
 * line.
 */
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("captureEnvelopes", [
  "appTransactions",
  "envelopeTransactions",
  "transactionsTouchingTotals",
  "totalsWrites",
] as const);
vi.mock("./buildInfo", () => ({ buildSha: "a".repeat(40) }));
usePlatformEnvironment({
  siteUrl: "http://localhost:5192",
  convexSiteUrl: "http://127.0.0.1:3241",
  secret: "synthetic-envelopes-secret",
  now: Date.UTC(2026, 10, 10, 12),
});

const ENVELOPES = 50;

it(`the worker persists a batch of ${ENVELOPES} envelopes in few transactions`, async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.insert("capacityAccounts", {
      organizationId: f.scope.organizationId,
      ready: true,
      phase: 0,
      cursor: null,
      updatedAt: Date.now(),
    }),
  );
  await f.command("activate");
  const token = await claim(f);
  const bytes = distributionXml({
    envelopes: Array.from({ length: ENVELOPES }, (_, i) => ({
      nsu: i + 1,
      xml: corpus("summary-authorized"),
    })),
  });
  await raw(f, token, bytes);
  const ledger = transactionLedger();
  try {
    const outcome = await f.t.action(internal.captureWorker.execute, { ...token, request: "{}" });
    const transactions = await ledger.finish(f.t);
    expect(outcome).toMatchObject({ kind: "success" });
    expect(transactions.filter((tx) => tx.rolledBack !== false)).toEqual([]);
    const rows = await f.t.run(async (ctx) => ({
      envelopes: (await ctx.db.query("captureEnvelopes").collect()).length,
      entries: (await ctx.db.query("captureBatchEntries").collect()).length,
      artifacts: (await ctx.db.query("documentArtifacts").collect()).length,
    }));
    expect(rows).toEqual({ envelopes: ENVELOPES, entries: ENVELOPES, artifacts: ENVELOPES });
    const app = appTransactions(transactions);
    const byFunction = transactionsByFunction(app, "capacityTotals");
    const envelopeTransactions = Object.entries(byFunction)
      .filter(([name]) => name.startsWith("captureProcessing:envelope"))
      .reduce((n, [, entry]) => n + entry.transactions, 0);
    const result = {
      envelopes: ENVELOPES,
      appTransactions: app.length,
      envelopeTransactions,
      transactionsTouchingTotals: app.filter((tx) => touches(tx, "capacityTotals")).length,
      transactionsTouchingAccounts: app.filter((tx) => touches(tx, "capacityAccounts")).length,
      totalsWrites: Object.values(byFunction).reduce((n, entry) => n + entry.writes, 0),
      byFunction,
    };
    const out = process.env.FNFE_CAPTURE_ENVELOPES_OUT;
    if (out) appendFileSync(out, `${JSON.stringify(result)}\n`);
    expect(result.appTransactions).toBeLessThanOrEqual(LIMITS.appTransactions);
    expect(result.envelopeTransactions).toBeLessThanOrEqual(LIMITS.envelopeTransactions);
    expect(result.transactionsTouchingTotals).toBeLessThanOrEqual(
      LIMITS.transactionsTouchingTotals,
    );
    expect(result.totalsWrites).toBeLessThanOrEqual(LIMITS.totalsWrites);
  } finally {
    ledger.stop();
  }
}, 120_000);
