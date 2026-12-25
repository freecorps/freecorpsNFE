import { describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  NOV_10,
  cycleInvoice,
  deliver,
  fixture,
  processEvents,
  s,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
  type Json,
} from "../../tests/helpers/billing";

/**
 * An old invoice still takes a payment by its link after 20 or more newer ones were weighed
 * (#1318), where the listing of a conference no longer reaches it. Synthetic Stripe from
 * `tests/helpers/billing.ts`.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const DAY = 24 * 60 * 60 * 1000;
const sync = (f: Fixture) =>
  f.t.action(internal.billing.sync, { organizationId: f.organizationId });
/** `count` newer invoices, which a conference weighs at once: nothing was charged. */
const newer = (f: Fixture, customer: string, count = 25) => {
  for (let i = 0; i < count; i++) f.fake.invoice({ customer, amount_paid: 0 });
};
const pay = (invoice: Json) =>
  Object.assign(invoice, {
    status: "paid",
    amount_paid: 14900,
    status_transitions: { paid_at: s(Date.now()) },
  });
const charged = (f: Fixture) =>
  f.t.run(async (ctx) =>
    (await ctx.db.query("billingGrants").collect())
      .filter((grant) => grant.amountCents > 0)
      .map(({ invoiceId, state, code }) => ({ invoiceId, state, code })),
  );
const late = (invoice: Json) => ({
  invoiceId: invoice.id,
  state: "blocked",
  code: "LATE_PAYMENT",
});
/** What one conference asks Stripe of invoices: pages listed and invoices read by their id. */
async function reads(f: Fixture) {
  const from = f.fake.state.calls.length;
  await sync(f);
  const paths = f.fake.state.calls.slice(from).map((call) => call.path);
  return {
    pages: paths.filter((path) => path === "/v1/invoices").length,
    byId: paths.flatMap((path) => /^\/v1\/invoices\/(.+)$/.exec(path)?.[1] ?? []),
  };
}

/** `count` renewals left open of a cancelled subscription, read open and then buried. */
async function buried(count = 1) {
  const f = await fixture();
  const { customer } = await startCard(f);
  const { id } = f.fake.subscribe(customer, "intermediate");
  f.fake.invoice(startInvoice(customer, id, f.organizationId, 14900));
  await sync(f);
  vi.setSystemTime(NOV_10 + DAY);
  const old: Json[] = Array.from({ length: count }, () =>
    f.fake.invoice({ ...cycleInvoice(customer, id, NOV_10), status: "open", amount_paid: 0 }),
  );
  f.fake.state.subscriptions[0]!.status = "canceled";
  await sync(f);
  newer(f, customer);
  await sync(f);
  vi.setSystemTime(NOV_10 + 70 * DAY);
  const event = (invoice: Json, type = "invoice.paid") =>
    deliver(f, { type, data: { object: { id: invoice.id, customer } } });
  return { f, customer, old, event };
}

describe("fatura antiga paga atrás de 20 mais novas já pesadas (#1318)", () => {
  it("o aviso repetido e fora de ordem a pesa uma única vez", async () => {
    const { f, old, event } = await buried();
    pay(old[0]!);
    await event(old[0]!);
    await event(old[0]!, "invoice.payment_failed");
    await event(old[0]!);
    await processEvents(f);
    expect((await charged(f)).slice(1)).toEqual([late(old[0]!)]);
  });

  it("sem aviso, a conferência pesa todas as antigas pagas e deixa de lê-las", async () => {
    const { f, old } = await buried(3);
    pay(old[0]!);
    pay(old[2]!);
    await sync(f);
    expect((await charged(f)).slice(1)).toEqual([late(old[0]!), late(old[2]!)]);
    expect(await reads(f)).toEqual({ pages: 1, byId: [old[1]!.id] });
    // Still open, but not what the notice on the screen is about.
    const account = await f.t.run((ctx) => ctx.db.query("billingAccounts").first());
    expect(account).not.toHaveProperty("openInvoice");
    pay(old[1]!);
    await sync(f);
    expect(await reads(f)).toEqual({ pages: 1, byId: [] });
    expect((await charged(f)).slice(1)).toEqual([0, 2, 1].map((i) => late(old[i]!)));
  });

  it("anulada ou apagada no Stripe, a antiga sai da leitura sem virar cobrança", async () => {
    const { f, old } = await buried(2);
    old[0]!.status = "void";
    f.fake.state.invoices.splice(f.fake.state.invoices.indexOf(old[1]!), 1);
    await sync(f);
    expect(await reads(f)).toEqual({ pages: 1, byId: [] });
    expect(await charged(f)).toHaveLength(1);
  });

  it("conta conferida antes desse registro lê as faturas todas uma vez, e só uma", async () => {
    const { f, old } = await buried();
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, { unsettledInvoices: undefined });
    });
    pay(old[0]!);
    expect(await reads(f)).toEqual({ pages: 2, byId: [] });
    expect((await charged(f)).slice(1)).toEqual([late(old[0]!)]);
    expect(await reads(f)).toEqual({ pages: 1, byId: [] });
  });

  it("a fatura de outro cliente não é pesada nesta organização, nem pelo aviso nem pelo id anotado", async () => {
    const { f, event } = await buried();
    const other: Json = f.fake.invoice({ customer: "cus_other", amount_paid: 14900 });
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, { unsettledInvoices: [String(other.id)] });
    });
    await event(other);
    await processEvents(f);
    expect(await charged(f)).toHaveLength(1);
  });

  it("a em aberto vista só pela conferência ultrapassada continua sendo lida", async () => {
    const { f, customer, old } = await buried();
    // The older conference began, and its list of invoices only reaches Stripe after the newer one
    // was recorded and other invoices were created: it alone lists the open one, and weighs what
    // is above it.
    const stripe = globalThis.fetch;
    let open: Json = {};
    let late = false;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (!late && new URL(String(input)).pathname === "/v1/invoices") {
        late = true;
        vi.setSystemTime(Date.now() + 1000);
        await sync(f);
        open = f.fake.invoice({ customer, status: "open", amount_paid: 0, amount_due: 1 });
        newer(f, customer);
      }
      return stripe(input, init);
    });
    await sync(f);
    expect(new Set((await reads(f)).byId)).toEqual(new Set([old[0]!.id, open.id]));
  });

  it("Stripe sem responder pela antiga não a esquece: a conferência se repete", async () => {
    const { f, old } = await buried();
    pay(old[0]!);
    f.fake.state.failPaths = [`/v1/invoices/${String(old[0]!.id)}`];
    await sync(f);
    expect(await charged(f)).toHaveLength(1);
    f.fake.state.failPaths = [];
    vi.advanceTimersByTime(60_000);
    await f.t.finishInProgressScheduledFunctions();
    expect((await charged(f)).slice(1)).toEqual([late(old[0]!)]);
  });
});
