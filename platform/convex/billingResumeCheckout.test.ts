import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { termEndsAt } from "./lib/annualTerms";
import { CREATING_TTL, RESUME_TTL } from "./lib/billingCore";
import {
  BILLING_ENVIRONMENT,
  OCT,
  YEARLY_PRICES,
  annualStartInvoice,
  code,
  fixture,
  holdNextAnswer,
  refusal,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
  type Json,
} from "../../tests/helpers/billing";

/**
 * "Retomar renovação" and the Checkout of another subscription never both go ahead (#1249), in
 * either order. Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches Stripe.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

describe("Retomada da renovação e Checkout anual (#1249)", () => {
  /** A monthly card in force, granted, with its renewal cancelled and the annual on sale. */
  async function cancelledMonthly() {
    const f = await fixture();
    await f.t.mutation(internal.plans.configureAnnual, {
      enabled: true,
      expectedVersion: 1,
      evidence: "synthetic-annual-on",
    });
    f.fake.state.prices.push(...YEARLY_PRICES);
    const { customer } = await startCard(f);
    const monthly = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, monthly.id, f.organizationId, 14900));
    await sync(f);
    // The later steps of a test pass the hour a login lasts.
    f.owner = await person(f.t, f.organizationId, "owner", {
      sessionExpiresAt: OCT + 7 * 24 * 3600_000,
    });
    await renewal(f, "cancel");
    expect(monthly.cancel_at_period_end).toBe(true);
    return { f, customer, monthly };
  }
  const sync = (f: Fixture) =>
    f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  const renewal = (f: Fixture, change: "cancel" | "resume") =>
    f.owner.action(api.billing.changeRenewal, { organizationId: f.organizationId, change });
  const annual = (f: Fixture, key = "annual-key") =>
    f.owner.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier: "intermediate",
      key,
      cycle: "annual",
    });
  /** Paying the open annual session. */
  function pay(f: Fixture, customer: string) {
    const sub = f.fake.subscribe(customer, "intermediate", termEndsAt(Date.now()));
    (sub.items.data[0] as Json).price = YEARLY_PRICES[0];
    f.fake.invoice({
      id: "in_annual_first",
      ...annualStartInvoice(customer, sub.id, f.organizationId),
    });
    return sub;
  }
  const states = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("billingCheckouts").collect()).map((row) => row.state),
    );

  it("com o Checkout anual aberto a retomada é recusada; desistir dele a libera", async () => {
    const { f, monthly } = await cancelledMonthly();
    await annual(f);
    expect(await code(renewal(f, "resume"))).toBe("CHECKOUT_PENDING");
    expect(monthly.cancel_at_period_end).toBe(true);
    await f.owner.action(api.billing.abandonCheckout, { organizationId: f.organizationId });
    expect(await code(renewal(f, "resume"))).toBe("OK");
    expect(monthly.cancel_at_period_end).toBe(false);
    expect(await code(annual(f, "after-resume"))).toBe("SUBSCRIPTION_RENEWING");
  });

  it("em outra aba, a retomada é recusada enquanto o Stripe ainda cria o Checkout anual", async () => {
    const { f, monthly } = await cancelledMonthly();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const opening = code(annual(f));
    await held.reading;
    expect(await code(renewal(f, "resume"))).toBe("CHECKOUT_PENDING");
    held.release();
    expect(await opening).toBe("OK");
    expect(monthly.cancel_at_period_end).toBe(true);
  });

  it("em outra aba, o Checkout é recusado enquanto o Stripe ainda responde à retomada", async () => {
    const { f, monthly } = await cancelledMonthly();
    const before = f.fake.state.sessions.size;
    const held = holdNextAnswer(`/v1/subscriptions/${monthly.id}`);
    const resuming = code(renewal(f, "resume"));
    await held.reading;
    expect(await code(annual(f))).toBe("RENEWAL_RESUMING");
    held.release();
    expect(await resuming).toBe("OK");
    expect(await code(annual(f))).toBe("SUBSCRIPTION_RENEWING");
    expect(f.fake.state.sessions.size).toBe(before);
    // Cancelled again, nothing of the resumption is left to hold the annual.
    await renewal(f, "cancel");
    expect(await code(annual(f))).toBe("OK");
  });

  it("a retomada e o Checkout pedidos ao mesmo tempo nunca seguem os dois", async () => {
    const { f, monthly } = await cancelledMonthly();
    const answers = await Promise.all([code(renewal(f, "resume")), code(annual(f))]);
    expect(answers.filter((answer) => answer === "OK")).toHaveLength(1);
    expect(monthly.cancel_at_period_end).toBe(answers[0] !== "OK");
  });

  it.each([
    ["aplicou", true, "SUBSCRIPTION_RENEWING"],
    ["não aplicou", false, "OK"],
  ] as const)(
    "sem resposta a uma retomada que o Stripe %s, o Checkout espera e depois confere o Stripe",
    async (_, applied, later) => {
      const { f, monthly } = await cancelledMonthly();
      const path = `/v1/subscriptions/${monthly.id}`;
      f.fake.state.failPaths.push(path);
      expect(await code(renewal(f, "resume"))).toBe("BILLING_UNAVAILABLE");
      f.fake.state.failPaths = [];
      if (applied) monthly.cancel_at_period_end = false;
      const at = Date.now();
      expect(await refusal(annual(f))).toEqual({
        code: "RENEWAL_RESUMING",
        availableAt: expect.closeTo(at + RESUME_TTL, -2),
      });
      vi.setSystemTime(at + RESUME_TTL + 1000);
      expect(await code(annual(f))).toBe(later);
    },
  );

  it("uma conferência durante a retomada não libera o Checkout antes de ela terminar", async () => {
    const { f, monthly } = await cancelledMonthly();
    f.fake.state.failPaths.push(`/v1/subscriptions/${monthly.id}`);
    await code(renewal(f, "resume"));
    await sync(f);
    expect(await code(annual(f))).toBe("RENEWAL_RESUMING");
  });

  it("a segunda retomada não encerra a espera da primeira, que o Stripe ainda pode aplicar", async () => {
    const { f, monthly } = await cancelledMonthly();
    const path = `/v1/subscriptions/${monthly.id}`;
    f.fake.state.failPaths.push(path);
    expect(await code(renewal(f, "resume"))).toBe("BILLING_UNAVAILABLE");
    f.fake.state.failPaths = [];
    expect(await code(renewal(f, "resume"))).toBe("OK");
    await renewal(f, "cancel");
    expect(await code(annual(f))).toBe("RENEWAL_RESUMING");
    // Now the first one reaches Stripe.
    monthly.cancel_at_period_end = false;
    vi.setSystemTime(Date.now() + RESUME_TTL + 1000);
    expect(await code(annual(f))).toBe("SUBSCRIPTION_RENEWING");
  });

  it("a retomada sem resposta é conferida sozinha depois do prazo, e nada fica esperando", async () => {
    const { f, monthly } = await cancelledMonthly();
    // The fake timers run a job more than 24 days away at once: the conference of the period's end
    // must not stand in for the one under test.
    await f.t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect())
        await ctx.scheduler.cancel(job._id);
    });
    const path = `/v1/subscriptions/${monthly.id}`;
    f.fake.state.failPaths.push(path);
    expect(await code(renewal(f, "resume"))).toBe("BILLING_UNAVAILABLE");
    f.fake.state.failPaths = [];
    monthly.cancel_at_period_end = false;
    vi.advanceTimersByTime(RESUME_TTL + 1000);
    await f.t.finishInProgressScheduledFunctions();
    const account = await f.t.run((ctx) => ctx.db.query("billingAccounts").first());
    expect(account).toMatchObject({ subscription: { id: monthly.id, cancelAtPeriodEnd: false } });
    expect(account).not.toHaveProperty("resumingAt");
  });

  it("a conferência ultrapassada que concede o anual também para a renovação da mensal", async () => {
    const { f, customer, monthly } = await cancelledMonthly();
    await annual(f);
    monthly.cancel_at_period_end = false;
    const sub = pay(f, customer);
    // The newest read recorded is another conference's, which did not see the paid invoice.
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, { readAt: Date.now() + 60_000 });
    });
    await sync(f);
    expect(await f.plan()).toMatchObject({ termId: expect.any(String) });
    expect(monthly.cancel_at_period_end).toBe(true);
    expect(sub.cancel_at_period_end).toBe(false);
  });

  it("a recusa definitiva da retomada pelo Stripe libera o Checkout na hora", async () => {
    const { f, monthly } = await cancelledMonthly();
    const listed = f.fake.state.subscriptions;
    f.fake.state.subscriptions = [];
    expect(await code(renewal(f, "resume"))).toBe("BILLING_UNAVAILABLE");
    f.fake.state.subscriptions = listed;
    expect(await code(annual(f))).toBe("OK");
    expect(monthly.cancel_at_period_end).toBe(true);
  });

  it("anual pago pouco antes de vencer e sem aviso: a retomada confere o Stripe e é recusada", async () => {
    const { f, customer, monthly } = await cancelledMonthly();
    await annual(f);
    const expiresAt = (await f.billing()).checkout!.expiresAt;
    vi.setSystemTime(expiresAt - 30_000);
    const sub = pay(f, customer);
    vi.setSystemTime(expiresAt + 1000);
    expect(await code(renewal(f, "resume"))).toBe("PLAN_UNAVAILABLE");
    expect(monthly.cancel_at_period_end).toBe(true);
    expect(await f.billing()).toMatchObject({
      subscriptionTerm: true,
      account: { subscription: { id: sub.id }, syncError: null },
    });
  });

  it("anual vencido: aberto no Stripe segura a retomada; sem pagamento, ela segue", async () => {
    const { f, monthly } = await cancelledMonthly();
    await annual(f);
    vi.setSystemTime((await f.billing()).checkout!.expiresAt + 1000);
    expect(await code(renewal(f, "resume"))).toBe("CHECKOUT_UNCONFIRMED");
    expect(monthly.cancel_at_period_end).toBe(true);
    [...f.fake.state.sessions.values()].at(-1)!.status = "expired";
    expect(await code(renewal(f, "resume"))).toBe("OK");
    expect(monthly.cancel_at_period_end).toBe(false);
  });

  it("a criação que passou do limite não segura a retomada, e a resposta atrasada não abre a sessão", async () => {
    const { f, monthly } = await cancelledMonthly();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const opening = code(annual(f));
    await held.reading;
    vi.setSystemTime(Date.now() + CREATING_TTL + 1000);
    expect(await code(renewal(f, "resume"))).toBe("OK");
    held.release();
    expect(await opening).toBe("PLAN_REQUEST_UNAVAILABLE");
    expect(await states(f)).toEqual(["complete", "expired"]);
    expect(monthly.cancel_at_period_end).toBe(false);
  });

  it("o Checkout de upgrade aberto não segura a retomada: ele não cria outra assinatura", async () => {
    const { f, monthly } = await cancelledMonthly();
    await renewal(f, "resume");
    await f.owner.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier: "large",
      key: "upgrade-key",
    });
    await renewal(f, "cancel");
    expect(await code(renewal(f, "resume"))).toBe("OK");
    expect(monthly.cancel_at_period_end).toBe(false);
  });

  it("pago o anual com a mensal renovando, a conferência para a renovação da mensal, mesmo depois de uma falha", async () => {
    const { f, customer, monthly } = await cancelledMonthly();
    await annual(f);
    // Resumed outside the console, as by a person in the Stripe dashboard.
    monthly.cancel_at_period_end = false;
    const sub = pay(f, customer);
    const path = `/v1/subscriptions/${monthly.id}`;
    const stops = () =>
      f.fake.sent(path).filter((call) => call.params.get("cancel_at_period_end") === "true").length;
    const before = stops();
    f.fake.state.failPaths.push(path);
    await sync(f);
    expect(monthly.cancel_at_period_end).toBe(false);
    f.fake.state.failPaths = [];
    await sync(f);
    expect(monthly).toMatchObject({ status: "active", cancel_at_period_end: true });
    expect(sub.cancel_at_period_end).toBe(false);
    expect(await f.billing()).toMatchObject({
      subscriptionTerm: true,
      account: { subscription: { id: sub.id, cancelAtPeriodEnd: false }, syncError: null },
    });
    await sync(f);
    expect(stops() - before).toBe(2);
  });

  it("sem termo anual, duas mensais que renovam continuam sinalizadas, e nenhuma é parada", async () => {
    const { f, customer, monthly } = await cancelledMonthly();
    monthly.cancel_at_period_end = false;
    const other = f.fake.subscribe(customer, "intermediate");
    await sync(f);
    expect([monthly.cancel_at_period_end, other.cancel_at_period_end]).toEqual([false, false]);
    expect((await f.billing()).account?.syncError).toBe("SUBSCRIPTION_DUPLICATE");
  });
});
