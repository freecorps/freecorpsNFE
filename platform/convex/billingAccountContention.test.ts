import { expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  OCT,
  deliver,
  fixture,
  holdNextSubscriptionList,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
} from "../../tests/helpers/billing";
import { touches, transactionLedger } from "../../tests/helpers/transactionLedger";
import { conferenceOf } from "./lib/billingCore";

/**
 * The organization's billing account is not a meeting point of events and conferences (#600).
 * convex-test serializes transactions, so the proof is the conflict surface the ledger records
 * (`transactionLedger`): a transaction that neither reads nor writes the account cannot collide
 * on it. Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches Stripe.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const sync = (f: Fixture) =>
  f.t.action(internal.billing.sync, { organizationId: f.organizationId });
const state = (f: Fixture) =>
  f.t.run(async (ctx) => {
    const account = (await ctx.db.query("billingAccounts").unique())!;
    return {
      account,
      conference: await conferenceOf(ctx, account),
      conferences: await ctx.db.query("billingConferences").collect(),
      events: await ctx.db.query("billingEvents").collect(),
      grants: await ctx.db.query("billingGrants").collect(),
      plan: await ctx.db.query("usagePlans").unique(),
    };
  });
/** A paid start: the first conference writes the account and its first marks. */
async function paying() {
  const f = await fixture();
  const { customer } = await startCard(f);
  const sub = f.fake.subscribe(customer, "intermediate");
  f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
  await sync(f);
  return { f, customer, sub };
}

it("eventos e conferências simultâneos sem mudança não escrevem na conta, sem duplicar efeito", async () => {
  const { f, customer, sub } = await paying();
  const before = await state(f);
  expect(before.plan).toMatchObject({ catalogTier: "intermediate", version: 1 });
  expect(before.conferences).toHaveLength(1);

  vi.setSystemTime(OCT + 60_000);
  const paid = { type: "invoice.paid", data: { object: { id: "in_1", customer } } };
  const ledger = transactionLedger(f.t);
  try {
    // Stripe delivers the end of a Checkout together, and repeats one of the events.
    const answers = await Promise.all([
      deliver(f, paid),
      deliver(f, { ...paid, id: "evt_replayed" }),
      deliver(f, { ...paid, id: "evt_replayed" }),
      deliver(f, {
        type: "checkout.session.completed",
        data: { object: { id: "cs_synthetic", customer } },
      }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
    const received = (await state(f)).events.filter((event) => event.state === "received");
    // Each processing reconciles while the others, and a scheduled conference, do the same.
    await Promise.all([
      ...received.map((event) => f.t.action(internal.billing.processEvent, { eventId: event._id })),
      sync(f),
    ]);
    await ledger.finish(f.t);
  } finally {
    ledger.stop();
  }

  const committed = ledger.transactions.filter((tx) => tx.rolledBack !== true);
  const named = (name: string) => committed.filter((tx) => tx.functions[0] === name);
  // Recording an event inserts it, nothing else: no read of the account, by id or by index.
  expect(named("billing:recordEvent")).toHaveLength(4);
  for (const tx of named("billing:recordEvent")) expect(touches(tx, "billingAccounts")).toBe(false);
  // Ending it uses the organization the processing found.
  expect(named("billing:finishEvent")).toHaveLength(3);
  for (const tx of named("billing:finishEvent")) expect(touches(tx, "billingAccounts")).toBe(false);
  // Every conference read the same Stripe: it leaves its marks and does not rewrite the account.
  const reconciles = named("billing:reconcile");
  expect(reconciles).toHaveLength(4);
  for (const tx of reconciles) {
    const writes = tx.writes.filter((w) => !w.rolledBack);
    expect(writes.filter((w) => w.table === "billingAccounts")).toEqual([]);
    expect(writes.filter((w) => w.table === "billingConferences")).toHaveLength(1);
  }

  const after = await state(f);
  expect(after.account).toEqual(before.account);
  expect(after.conferences).toHaveLength(1);
  // "Última conferência com o Stripe" still moves with each conference.
  expect(after.conference.syncedAt).toBeGreaterThanOrEqual(OCT + 60_000);
  expect(after.conference.readAt).toBeGreaterThanOrEqual(OCT + 60_000);
  const overview = await f.billing();
  expect(overview.account?.syncedAt).toBe(after.conference.syncedAt);
  // One event per Stripe id, each processed for the organization; the paid invoice weighed once.
  expect(after.events).toHaveLength(3);
  expect(after.events.filter((event) => event.stripeEventId === "evt_replayed")).toHaveLength(1);
  for (const event of after.events)
    expect(event).toMatchObject({ state: "processed", organizationId: f.organizationId });
  expect(after.grants).toEqual(before.grants);
  expect(after.plan).toEqual(before.plan);
  expect(f.fake.sent(`/v1/subscriptions/${sub.id}`, "POST")).toEqual([]);
});

it("a conferência que muda o estado regrava a conta, e a leitura antiga que termina depois de uma sem mudança continua descartada", async () => {
  const { f, sub } = await paying();
  const first = await state(f);

  // Stripe changes: the conference rewrites the account and moves its marks.
  vi.setSystemTime(OCT + 1000);
  sub.status = "past_due";
  await sync(f);
  const changed = await state(f);
  expect(changed.account.subscription).toMatchObject({ status: "past_due" });
  expect(changed.account.updatedAt).toBeGreaterThan(first.account.updatedAt);
  expect(changed.conference.readAt).toBe(OCT + 1000);

  // A conference reads `active` and lingers; meanwhile Stripe goes `unpaid` and back, and a
  // second conference, begun later, reads `active` too...
  vi.setSystemTime(OCT + 2000);
  sub.status = "unpaid";
  const { reading, release } = holdNextSubscriptionList();
  const older = sync(f);
  await reading;
  vi.setSystemTime(OCT + 3000);
  sub.status = "past_due";
  await sync(f);
  const confirmed = await state(f);
  // ...which changed nothing: the account stays, only the marks move.
  expect(confirmed.account).toEqual(changed.account);
  expect(confirmed.conference.readAt).toBe(OCT + 3000);
  // The older read lands after it and is stale: `unpaid` does not come back.
  release();
  await older;
  const settled = await state(f);
  expect(settled.account).toEqual(changed.account);
  expect(settled.conference.readAt).toBe(OCT + 3000);
  expect(settled.conference.syncedAt).toBe(confirmed.conference.syncedAt);
});

it("conta gravada antes da tabela de marcas usa as marcas antigas como piso", async () => {
  const { f, sub } = await paying();
  // An account as conferences left it before #600: the marks on the row, no row of marks.
  await f.t.run(async (ctx) => {
    for (const row of await ctx.db.query("billingConferences").collect())
      await ctx.db.delete("billingConferences", row._id);
    const account = (await ctx.db.query("billingAccounts").unique())!;
    await ctx.db.patch("billingAccounts", account._id, {
      readAt: OCT + 5000,
      syncedAt: OCT + 5000,
    });
  });
  const legacy = await state(f);
  expect((await f.billing()).account?.syncedAt).toBe(OCT + 5000);
  // A read begun before the legacy mark is stale: it neither rewrites the account nor marks.
  vi.setSystemTime(OCT + 4000);
  sub.status = "past_due";
  await sync(f);
  expect(await state(f)).toEqual(legacy);
  // A later one that confirms the state marks apart and leaves the account, legacy marks and all.
  vi.setSystemTime(OCT + 6000);
  sub.status = "active";
  await sync(f);
  const marked = await state(f);
  expect(marked.account).toEqual(legacy.account);
  expect(marked.conference).toMatchObject({ readAt: OCT + 6000 });
  expect((await f.billing()).account?.syncedAt).toBe(marked.conference.syncedAt);
  expect(marked.conference.syncedAt).toBeGreaterThan(OCT + 5000);
});

it("reembolso processado sem configuração de cobrança continua da organização e em análise", async () => {
  const { f, customer } = await paying();
  f.fake.state.charges.set("ch_1", { id: "ch_1", customer });
  await deliver(f, {
    type: "charge.refunded",
    data: { object: { id: "ch_1", customer, amount_refunded: 14900, refunded: true } },
  });
  // The configuration breaks after the event was recorded: every attempt ends BILLING_DISABLED.
  vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
  vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
  const [event] = (await state(f)).events.filter((row) => row.type === "charge.refunded");
  await f.t.action(internal.billing.processEvent, { eventId: event!._id });
  expect((await state(f)).events.find((row) => row._id === event!._id)).toMatchObject({
    state: "received",
    error: "BILLING_DISABLED",
    organizationId: f.organizationId,
    review: true,
  });
});
