import { expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  DEC_10,
  NOV_10,
  cycleInvoice,
  fixture,
  s,
  startInvoice,
  useStripeKeys,
  type Fixture,
  type Json,
} from "../../tests/helpers/billing";
import { touches, transactionLedger } from "../../tests/helpers/transactionLedger";

/**
 * Reconciliations of different organizations do not share the global row of plan totals (#573).
 * convex-test serializes transactions, so the proof is the conflict surface the ledger records
 * (`transactionLedger`): a row no reconciliation writes cannot make two of them conflict.
 * Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches Stripe, test mode or live.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const ORGANIZATIONS = 3;
const sync = (f: Fixture, organizationId: Id<"organizations">) =>
  f.t.action(internal.billing.sync, { organizationId });
/** The global totals and the sum of the reservations they must equal, field by field. */
const totals = (f: Fixture) =>
  f.t.run(async (ctx) => {
    const settings = (await ctx.db.query("platformPlanSettings").unique())!;
    const rows = await ctx.db.query("platformPlanAllocations").collect();
    const sum = (field: "filesBytes" | "databaseBytes" | "freeMonthlyCents") =>
      rows.reduce((total, row) => total + row[field], 0);
    return {
      recorded: [
        settings.allocatedFilesBytes,
        settings.allocatedDatabaseBytes,
        settings.allocatedFreeMonthlyCents,
      ],
      reserved: [sum("filesBytes"), sum("databaseBytes"), sum("freeMonthlyCents")],
      updatedAt: settings.updatedAt,
    };
  });
const planOf = (f: Fixture, organizationId: Id<"organizations">) =>
  f.t.run((ctx) =>
    ctx.db
      .query("usagePlans")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique(),
  );

it("conciliações concorrentes de organizações diferentes renovam sem escrever na linha global de totais", async () => {
  const f = await fixture();
  const paying: { organizationId: Id<"organizations">; customer: string; sub: Json }[] = [];
  // Each organization signs and pays in turn: the first reservation writes the global totals.
  for (let i = 0; i < ORGANIZATIONS; i++) {
    const organizationId = i === 0 ? f.organizationId : await f.org(`Organização sintética ${i}`);
    const owner = i === 0 ? f.owner : await person(f.t, organizationId, "owner");
    await owner.action(api.billing.checkout, {
      organizationId,
      tier: "intermediate",
      key: `start-organization-${i}`,
    });
    const customer = (await f.t.run((ctx) =>
      ctx.db
        .query("billingAccounts")
        .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
        .unique(),
    ))!.customerId;
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, String(sub.id), organizationId, 14900));
    await sync(f, organizationId);
    expect(await planOf(f, organizationId)).toMatchObject({ endsAt: NOV_10, version: 1 });
    paying.push({ organizationId, customer, sub });
  }
  const admitted = await totals(f);
  expect(admitted.recorded).toEqual(admitted.reserved);
  expect(admitted.reserved[0]).toBeGreaterThan(0);

  // Every month renews on the same anniversary, so the reconciliations arrive together.
  vi.setSystemTime(NOV_10 + 3600_000);
  for (const { customer, sub } of paying) {
    f.fake.invoice(cycleInvoice(customer, String(sub.id), NOV_10));
    ((sub.items as { data: Json[] }).data[0] as Json).current_period_end = s(DEC_10);
  }
  const ledger = transactionLedger(f.t);
  try {
    await Promise.all(paying.map(({ organizationId }) => sync(f, organizationId)));
    // Replayed by Stripe or by the next conference: nothing new, nowhere.
    await Promise.all(paying.map(({ organizationId }) => sync(f, organizationId)));
    await ledger.finish(f.t);
  } finally {
    ledger.stop();
  }

  for (const { organizationId } of paying)
    expect(await planOf(f, organizationId)).toMatchObject({ endsAt: DEC_10, version: 2 });
  const grants = await f.t.run((ctx) => ctx.db.query("billingGrants").collect());
  expect(grants.filter((row) => row.state === "applied")).toHaveLength(2 * ORGANIZATIONS);
  expect(grants.filter((row) => row.state !== "applied")).toEqual([]);
  // The totals stay exact: same reservations, same row, not even `updatedAt` rewritten.
  expect(await totals(f)).toEqual(admitted);

  const committed = ledger.transactions.filter((tx) => tx.rolledBack !== true);
  const reconciles = committed.filter((tx) => tx.functions[0] === "billing:reconcile");
  expect(reconciles).toHaveLength(2 * ORGANIZATIONS);
  // Each renewal still reads the row (the catalog switch and the stock), but nobody writes it.
  expect(
    reconciles.filter((tx) => touches(tx, "platformPlanSettings")).length,
  ).toBeGreaterThanOrEqual(ORGANIZATIONS);
  expect(
    committed.flatMap((tx) =>
      tx.writes.filter((w) => !w.rolledBack && w.table === "platformPlanSettings"),
    ),
  ).toEqual([]);
  // No document one reconciliation writes is read by another organization's reconciliation.
  const organizationsOf = (tx: (typeof reconciles)[number]) =>
    new Set(tx.writes.map((w) => w.doc?.organizationId).filter((id) => typeof id === "string"));
  for (const a of reconciles)
    for (const b of reconciles) {
      const ofA = organizationsOf(a);
      if ([...organizationsOf(b)].some((id) => ofA.has(id))) continue;
      const written = new Set(a.writes.filter((w) => !w.rolledBack).map((w) => w.id));
      expect(b.reads.filter((id) => written.has(id))).toEqual([]);
    }
});
