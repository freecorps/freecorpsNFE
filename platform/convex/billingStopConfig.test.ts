import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { annualCardSuite } from "../../tests/helpers/billingAnnualCard";
import {
  BILLING_ENVIRONMENT,
  SECRET_KEY,
  WEBHOOK_SECRET,
  fixture,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
} from "../../tests/helpers/billing";

/**
 * A stop asked while the billing configuration is broken or absent is not lost (#1437): it is
 * retried as when Stripe does not answer, and then flagged for a person. Synthetic Stripe from
 * `tests/helpers/billing.ts`.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const keys = {
  invalid: () => vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "synthetic-not-a-key"),
  absent: () => {
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", undefined);
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", undefined);
  },
  valid: () => {
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", SECRET_KEY);
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", WEBHOOK_SECRET);
  },
};
/** Passes `ms` and runs only what was scheduled until then. */
async function pass(f: Fixture, ms: number) {
  vi.advanceTimersByTime(ms);
  await f.t.finishInProgressScheduledFunctions();
}
/** Every retry of a stop: 15 to 75 minutes apart. */
async function exhaust(f: Fixture) {
  for (let attempt = 0; attempt <= 5; attempt++) await pass(f, attempt * 15 * MINUTE + 1000);
}
const jobs = (f: Fixture, name: string) =>
  f.t.run(
    async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name === `billing:${name}` && job.state.kind === "pending",
      ).length,
  );
const close = async (f: Fixture) => {
  const { slug } = (await f.t.run((ctx) => ctx.db.get("organizations", f.organizationId)))!;
  await f.owner.mutation(api.organizationClosure.close, {
    organizationId: f.organizationId,
    confirmation: slug,
  });
};
const cancellations = (f: Fixture, id: string) =>
  f.fake.sent(`/v1/subscriptions/${id}`, "DELETE").length;

type Stop = {
  /** Asks for the stop, already scheduled when it returns; the key is broken by `broken`. */
  ask: (
    f: Fixture,
    broken: () => void,
  ) => Promise<{
    /** What the organization's rows say of the stop. */
    mark: () => Promise<string | null>;
    /** How many times Stripe was asked to end it. */
    ended: () => number;
    /** The operator's repetition. */
    repeat: () => Promise<unknown>;
  }>;
  waiting: string | null;
  failed: string;
};
const stops: Record<string, Stop> = {
  stopForClosure: {
    waiting: null,
    failed: "SUBSCRIPTION_STOP_FAILED",
    ask: async (f, broken) => {
      const { customer } = await startCard(f);
      const sub = f.fake.subscribe(customer, "intermediate");
      f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
      await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      broken();
      await close(f);
      return {
        mark: () =>
          f.t.run(
            async (ctx) =>
              (await ctx.db.query("organizationClosures").first())?.billingStopFailed?.code ?? null,
          ),
        ended: () => cancellations(f, sub.id),
        repeat: () =>
          f.t.action(internal.billing.stopForClosure, {
            organizationId: f.organizationId,
            attempt: 0,
          }),
      };
    },
  },
  stopTermRenewal: {
    waiting: null,
    failed: "SUBSCRIPTION_STOP_FAILED",
    ask: async (f, broken) => {
      const card = annualCardSuite();
      const sub = await card.annualCard(f);
      card.annualStart(f, sub.id);
      await card.sync(f);
      const [term] = await card.terms(f);
      broken();
      await card.rescind(f, term!._id);
      return {
        mark: async () => (await card.terms(f))[0]?.rescission?.renewalStopFailed?.code ?? null,
        ended: () => cancellations(f, sub.id),
        repeat: () =>
          f.t.action(internal.billing.stopTermRenewal, {
            organizationId: f.organizationId,
            subscriptionId: sub.id,
            attempt: 0,
          }),
      };
    },
  },
  stopBlockedAnnual: {
    waiting: "pending",
    failed: "failed",
    ask: async (f, broken) => {
      const card = annualCardSuite();
      const sub = await card.annualCard(f);
      card.annualStart(f, sub.id, { fields: { amount_paid: 1 } });
      await card.sync(f);
      broken();
      const [grant] = await card.grants(f);
      return {
        mark: async () => {
          const state = (await card.grants(f))[0]?.subscriptionStop?.state;
          return !state || state === "done" ? null : state;
        },
        ended: () => cancellations(f, sub.id),
        repeat: () =>
          f.t.action(internal.billing.stopBlockedAnnual, {
            organizationId: f.organizationId,
            grantId: grant!._id,
            attempt: 0,
          }),
      };
    },
  },
  expireCheckout: {
    waiting: "pending",
    failed: "failed",
    ask: async (f, broken) => {
      await startCard(f);
      const sessionId = [...f.fake.state.sessions.keys()][0]!;
      // A payment that came to be held expires the Checkout still open (#1333).
      await f.t.run((ctx) =>
        ctx.db.insert("billingGrants", {
          organizationId: f.organizationId,
          invoiceId: "in_held",
          tier: null,
          period: null,
          amountCents: 14900,
          state: "blocked",
          code: "LATE_PAYMENT",
          createdAt: Date.now(),
        }),
      );
      await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      broken();
      return {
        mark: () =>
          f.t.run(async (ctx) => (await ctx.db.query("billingCheckouts").first())?.expiry ?? null),
        ended: () => f.fake.sent(`/v1/checkout/sessions/${sessionId}/expire`).length,
        repeat: () =>
          f.t.action(internal.billing.expireCheckout, {
            organizationId: f.organizationId,
            sessionId,
            attempt: 0,
          }),
      };
    },
  },
};
const names = Object.keys(stops);
const broken = ["invalid", "absent"] as const;
const cases = names.flatMap((name) => broken.map((how) => [name, how] as const));
const label = { invalid: "inválida", absent: "ausente" };

describe("parada pedida com a configuração da cobrança inválida ou ausente (#1437)", () => {
  it.each(cases.map(([name, how]) => [name, label[how], how] as const))(
    "%s: com a chave %s, repete sozinha depois de corrigida, com um efeito só no Stripe",
    async (name, _, how) => {
      const f = await fixture();
      const stop = stops[name]!;
      const asked = await stop.ask(f, keys[how]);
      const before = f.fake.state.calls.length;
      await pass(f, 1000);
      expect(f.fake.state.calls).toHaveLength(before);
      expect(await jobs(f, name)).toBe(1);
      expect(await asked.mark()).toBe(stop.waiting);

      keys.valid();
      await pass(f, 15 * MINUTE + 1000);
      expect(asked.ended()).toBe(1);
      expect(await asked.mark()).toBeNull();
      expect(await jobs(f, name)).toBe(0);
      await asked.repeat();
      await pass(f, DAY);
      expect(await jobs(f, name)).toBe(0);
      // A closed session answers a second request without another effect; a subscription gets none.
      expect(asked.ended()).toBe(name === "expireCheckout" ? 2 : 1);
    },
  );

  it.each(cases.map(([name, how]) => [name, label[how], how] as const))(
    "%s: com a chave %s até o fim das repetições, fica sinalizada, e o operador a repete",
    async (name, _, how) => {
      const f = await fixture();
      const stop = stops[name]!;
      const asked = await stop.ask(f, keys[how]);
      await exhaust(f);
      expect(await asked.mark()).toBe(stop.failed);
      expect(await jobs(f, name)).toBe(0);
      expect(asked.ended()).toBe(0);

      keys.valid();
      await asked.repeat();
      expect(asked.ended()).toBe(1);
      expect(await asked.mark()).toBeNull();
    },
  );

  it.each(names)("%s: apagada a organização durante a espera, a repetição acaba", async (name) => {
    const f = await fixture();
    await stops[name]!.ask(f, keys.invalid);
    await pass(f, 1000);
    expect(await jobs(f, name)).toBe(1);
    // As the purge leaves it (`purgePlanRecords`).
    await f.t.run(async (ctx) => {
      for (const table of [
        "billingAccounts",
        "billingCheckouts",
        "billingGrants",
        "platformPlanTerms",
      ] as const)
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(table, row._id);
      await ctx.db.delete("organizations", f.organizationId);
    });
    await pass(f, 15 * MINUTE + 1000);
    expect(await jobs(f, name)).toBe(0);
  });

  it("encerrada a organização enquanto a parada do termo espera a chave, a assinatura é cancelada uma vez só", async () => {
    const f = await fixture();
    const asked = await stops.stopTermRenewal!.ask(f, keys.invalid);
    await pass(f, 1000);
    await close(f);
    await pass(f, 1000);
    expect([await jobs(f, "stopTermRenewal"), await jobs(f, "stopForClosure")]).toEqual([1, 1]);
    keys.valid();
    await pass(f, 16 * MINUTE);
    expect(asked.ended()).toBe(1);
    expect([await jobs(f, "stopTermRenewal"), await jobs(f, "stopForClosure")]).toEqual([0, 0]);
  });

  it("uma chave de teste no lugar da real também não perde a parada", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.insert("billingAccounts", {
        organizationId: f.organizationId,
        customerId: "cus_live",
        livemode: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    await close(f);
    await exhaust(f);
    expect((await f.t.query(internal.billing.closureStopFailures, {})).organizations).toHaveLength(
      1,
    );
    expect(f.fake.state.calls).toEqual([]);
  });

  it("no ambiente sem cobrança, sem conta no Stripe, nada se repete nem é sinalizado", async () => {
    const f = await fixture();
    keys.absent();
    await close(f);
    await f.t.action(internal.billing.stopForClosure, {
      organizationId: f.organizationId,
      attempt: 0,
    });
    await f.t.action(internal.billing.stopTermRenewal, {
      organizationId: f.organizationId,
      subscriptionId: "sub_unknown",
      attempt: 5,
    });
    await f.t.action(internal.billing.expireCheckout, {
      organizationId: f.organizationId,
      sessionId: "cs_unknown",
      attempt: 0,
    });
    for (const name of names) expect(await jobs(f, name)).toBe(0);
    expect((await f.t.query(internal.billing.closureStopFailures, {})).organizations).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.query("platformErrors").collect())).toEqual([]);
  });
});
