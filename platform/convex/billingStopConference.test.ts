import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { annualCardSuite } from "../../tests/helpers/billingAnnualCard";
import {
  BILLING_ENVIRONMENT,
  fixture,
  holdNextSubscriptionList,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
  type Json,
} from "../../tests/helpers/billing";

/**
 * The conference a stop makes at its end is repeated when it fails (#1342): it may have overtaken
 * a scheduled one, which then left it the price switch and ended. Synthetic Stripe from
 * `tests/helpers/billing.ts`: nothing here reaches Stripe, test mode or live.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const HOUR = 3600_000;
const ANNUAL = "sub_annual_blocked";
const SESSION = "cs_to_expire";

const jobs = (f: Fixture, name: string) =>
  f.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name === `billing:${name}` && job.state.kind === "pending",
    ),
  );
/** Passes `ms` and runs only what was scheduled until then. */
async function pass(f: Fixture, ms: number) {
  vi.advanceTimersByTime(ms);
  await f.t.finishInProgressScheduledFunctions();
}
const account = (f: Fixture) => f.t.run((ctx) => ctx.db.query("billingAccounts").first());

/**
 * Grande by monthly card, paid, whose next renewal was asked to be the Intermediário and Stripe
 * does not know it yet; an event that ran out of attempts; and what each stop finds to stop.
 */
async function pending() {
  const f = await fixture();
  const { customer } = await startCard(f, "large");
  const sub = f.fake.subscribe(customer, "large");
  f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 49900, "large"));
  await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  f.fake.state.sessions.set(SESSION, { id: SESSION, status: "open" });
  const grantId = await f.t.run(async (ctx) => {
    // Only what a test schedules may finish the switch.
    for (const job of await ctx.db.system.query("_scheduled_functions").collect())
      await ctx.scheduler.cancel(job._id);
    const row = (await ctx.db.query("billingAccounts").first())!;
    await ctx.db.patch("billingAccounts", row._id, { renewalTier: "intermediate" });
    await ctx.db.insert("billingEvents", {
      stripeEventId: "evt_failed",
      type: "invoice.paid",
      livemode: false,
      objectId: "in_1",
      organizationId: f.organizationId,
      state: "failed",
      error: "STRIPE_0_TRANSPORT",
      review: false,
      attempts: 8,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    return ctx.db.insert("billingGrants", {
      organizationId: f.organizationId,
      invoiceId: "in_annual_blocked",
      tier: null,
      period: null,
      amountCents: 149000,
      state: "blocked",
      code: "PLAN_UNAVAILABLE",
      subscriptionStop: { subscriptionId: ANNUAL, state: "pending" },
      createdAt: Date.now(),
    });
  });
  return { f, sub, customer, grantId, organizationId: f.organizationId };
}
type Pending = Awaited<ReturnType<typeof pending>>;

/** The annual subscription a stop cancels, read by its id; the monthly stays the current one. */
const annual = ({ f, customer }: Pending) => {
  f.fake.state.subscriptions.push({ id: ANNUAL, customer, status: "active", created: 0 });
  f.fake.state.unlisted.push(ANNUAL);
};
/** Runs the stop `name`, and says what Stripe was asked to end by it. */
const stops: Record<
  string,
  {
    prepare: (p: Pending) => void;
    run: (p: Pending) => Promise<unknown>;
    ended: (p: Pending) => number;
  }
> = {
  stopForClosure: {
    // Everything live is cancelled first, so only a subscription that appears after that listing
    // leaves the conference something to write: one made at Stripe's dashboard, at a price outside
    // the catalog.
    prepare: ({ f, sub, customer }) => {
      const stripe = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
        const response = await stripe(input, init);
        if (init?.method === "DELETE" && String(input).endsWith(`/${sub.id}`)) {
          const late = f.fake.subscribe(customer, "large");
          (late.items.data[0] as Json).price = "price_dashboard";
        }
        return response;
      });
    },
    run: ({ f, organizationId }) =>
      f.t.action(internal.billing.stopForClosure, { organizationId, attempt: 0 }),
    ended: ({ f, sub }) => f.fake.sent(`/v1/subscriptions/${sub.id}`, "DELETE").length,
  },
  stopBlockedAnnual: {
    prepare: annual,
    run: ({ f, organizationId, grantId }) =>
      f.t.action(internal.billing.stopBlockedAnnual, { organizationId, grantId, attempt: 0 }),
    ended: ({ f }) => f.fake.sent(`/v1/subscriptions/${ANNUAL}`, "DELETE").length,
  },
  // On its last attempt: no other try of the stop itself comes to repeat the conference.
  stopTermRenewal: {
    prepare: annual,
    run: ({ f, organizationId }) =>
      f.t.action(internal.billing.stopTermRenewal, {
        organizationId,
        subscriptionId: ANNUAL,
        attempt: 5,
      }),
    ended: ({ f }) => f.fake.sent(`/v1/subscriptions/${ANNUAL}`, "DELETE").length,
  },
  expireCheckout: {
    prepare: () => {},
    run: ({ f, organizationId }) =>
      f.t.action(internal.billing.expireCheckout, { organizationId, sessionId: SESSION }),
    ended: ({ f }) => f.fake.sent(`/v1/checkout/sessions/${SESSION}/expire`).length,
  },
};
const switchesOf = (f: Fixture) =>
  f.fake.state.calls.filter(
    (call) => call.method === "POST" && call.params.get("items[0][price]") !== null,
  );
/**
 * Until `up`, Stripe fails at one point of the conference that comes after it recorded its read:
 * the price switch, or the second read, which confirms a switch already made.
 */
function outage(f: Fixture, point: "troca" | "releitura") {
  const stripe = globalThis.fetch;
  let down = true;
  let switched = false;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const isSwitch =
      init?.method === "POST" &&
      typeof init.body === "string" &&
      init.body.includes(encodeURIComponent("items[0][price]"));
    const lists = new URL(String(input)).pathname === "/v1/subscriptions";
    if (down && (point === "troca" ? isSwitch : switched && lists))
      throw new TypeError("synthetic timeout");
    const response = await stripe(input, init);
    if (isSwitch) switched = true;
    return response;
  });
  return { up: () => (down = false), sent: () => switchesOf(f).length };
}
const event = async (f: Fixture) =>
  (await f.t.run((ctx) => ctx.db.query("billingEvents").first()))!.state;

describe("conferência final que falha depois de parar algo no Stripe (#1342)", () => {
  const points = ["troca", "releitura"] as const;
  it.each(Object.keys(stops).flatMap((name) => points.map((point) => [name, point] as const)))(
    "%s: falha na %s depois de ultrapassar a agendada, e a repetição termina o trabalho uma vez só",
    async (name, point) => {
      const p = await pending();
      const { f, organizationId } = p;
      const stop = stops[name]!;
      stop.prepare(p);
      // The scheduled conference is under way: it read the subscriptions and waits for Stripe.
      await f.t.mutation(internal.billing.retrySync, {
        organizationId,
        livemode: false,
        code: "STRIPE_0_TRANSPORT",
      });
      const held = holdNextSubscriptionList();
      vi.advanceTimersByTime(61_000);
      await held.reading;
      vi.advanceTimersByTime(1000);
      const stripe = outage(f, point);
      await stop.run(p);
      // Overtaken: it ends without the switch and without an error of its own.
      held.release();
      await f.t.finishInProgressScheduledFunctions();
      expect(await event(f)).toBe("failed");
      expect(await account(f)).toMatchObject({ syncRetry: { attempts: 2 } });
      expect(await jobs(f, "sync")).toHaveLength(1);

      // It fails once more: the wait grows, and there is still one chain.
      await pass(f, 4 * 60_000 + 1000);
      expect(await account(f)).toMatchObject({ syncRetry: { attempts: 3 } });
      expect(await jobs(f, "sync")).toHaveLength(1);

      stripe.up();
      await pass(f, 16 * 60_000 + 1000);
      expect(await event(f)).toBe("processed");
      const done = await account(f);
      expect(done).toMatchObject({ subscription: { tier: "intermediate" } });
      expect(done?.syncRetry).toBeUndefined();
      const applied = f.fake.state.subscriptions.filter((row) => row.status === "active");
      expect(applied.map((row) => (row.items as { data: Json[] }).data[0]!.price)).toEqual([
        "price_int",
      ]);
      // Stripe took the switch once; read back, it is not sent again.
      expect(stripe.sent()).toBe(1);
      expect(stop.ended(p)).toBe(1);
      expect(f.fake.sent("/v1/subscriptions")).toEqual([]);
      expect(f.fake.sent("/v1/checkout/sessions")).toHaveLength(1);

      // The chain ended: a day later nothing else asked Stripe.
      const calls = f.fake.state.calls.length;
      await pass(f, 24 * HOUR);
      expect(f.fake.state.calls).toHaveLength(calls);
      expect(await f.t.run((ctx) => ctx.db.query("billingGrants").collect())).toHaveLength(2);
    },
  );

  it.each(Object.keys(stops))(
    "%s: com uma repetição ainda por rodar, a falha não agenda outra",
    async (name) => {
      const p = await pending();
      const { f, organizationId } = p;
      stops[name]!.prepare(p);
      await f.t.mutation(internal.billing.retrySync, {
        organizationId,
        livemode: false,
        code: "STRIPE_0_TRANSPORT",
      });
      const before = (await account(f))!.syncRetry;
      const stripe = outage(f, "troca");
      await stops[name]!.run(p);
      expect((await account(f))!.syncRetry).toEqual(before);
      expect(await jobs(f, "sync")).toHaveLength(1);
      stripe.up();
      await pass(f, 61_000);
      expect(await account(f)).toMatchObject({ subscription: { tier: "intermediate" } });
      expect((await account(f))!.syncRetry).toBeUndefined();
      expect(stops[name]!.ended(p)).toBe(1);
    },
  );

  it("encerrada a organização, a conferência sem resposta se repete sem cancelar de novo", async () => {
    const p = await pending();
    const { f, sub, organizationId } = p;
    const { slug } = (await f.t.run((ctx) => ctx.db.get("organizations", organizationId)))!;
    await f.owner.mutation(api.organizationClosure.close, { organizationId, confirmation: slug });
    // Only the conference reads the invoices: the cancellation itself is done.
    f.fake.state.failPaths = ["/v1/invoices"];
    await pass(f, 1000);
    expect(sub.status).toBe("canceled");
    expect(await account(f)).toMatchObject({ syncRetry: { attempts: 1 } });
    expect(await jobs(f, "stopForClosure")).toEqual([]);
    f.fake.state.failPaths = [];
    await pass(f, 61_000);
    const done = await account(f);
    expect(done?.subscription).toBeUndefined();
    expect(done?.syncRetry).toBeUndefined();
    expect(await event(f)).toBe("processed");
    expect(stops.stopForClosure!.ended(p)).toBe(1);
    expect(switchesOf(f)).toEqual([]);
    expect(await jobs(f, "sync")).toEqual([]);
  });

  it("apagada a organização durante a espera, a repetição termina sem falar com o Stripe", async () => {
    const p = await pending();
    const { f, organizationId } = p;
    outage(f, "troca");
    await stops.expireCheckout!.run(p);
    expect(await jobs(f, "sync")).toHaveLength(1);
    // As the purge leaves it (`purgePlanRecords`).
    await f.t.run(async (ctx) => {
      for (const row of await ctx.db.query("billingAccounts").collect())
        await ctx.db.delete("billingAccounts", row._id);
      await ctx.db.delete("organizations", organizationId);
    });
    const calls = f.fake.state.calls.length;
    await pass(f, 24 * HOUR);
    expect(f.fake.state.calls).toHaveLength(calls);
    expect(await jobs(f, "sync")).toEqual([]);
  });

  it("cancelada a assinatura do termo rescindido, só a conferência falha: nada é sinalizado nem cancelado de novo", async () => {
    const f = await fixture();
    const card = annualCardSuite();
    const sub = await card.annualCard(f);
    card.annualStart(f, sub.id);
    await card.sync(f);
    const [term] = await card.terms(f);
    f.fake.state.failPaths = ["/v1/invoices"];
    await card.rescind(f, term!._id);
    await pass(f, 1000);
    // Longer than all the tries of a cancellation (15 min to 75 min each), with Stripe still down.
    for (let hour = 0; hour < 5; hour++) await pass(f, HOUR);
    expect(sub.status).toBe("canceled");
    expect(f.fake.sent(`/v1/subscriptions/${sub.id}`, "DELETE")).toHaveLength(1);
    expect((await card.terms(f))[0]!.rescission!.renewalStopFailed).toBeUndefined();
    expect(await jobs(f, "stopTermRenewal")).toEqual([]);
    f.fake.state.failPaths = [];
    await pass(f, 6 * HOUR);
    const done = await account(f);
    expect(done?.subscription).toBeUndefined();
    expect(done?.syncRetry).toBeUndefined();
  });
});
