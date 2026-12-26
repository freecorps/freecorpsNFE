import { describe, expect, it, vi } from "vite-plus/test";
import type { WithoutSystemFields } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { addMonths } from "./lib/annualTerms";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  DEC_10,
  NOV_10,
  OCT,
  YEARLY_PRICES,
  annualStartInvoice,
  code,
  cycleInvoice,
  deliver,
  fixture,
  holdNextAnswer,
  processEvents,
  refusal,
  s,
  serverNow,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
} from "../../tests/helpers/billing";

/**
 * A payment received that bought no plan and waits for a person holds every new card Checkout
 * (#1333), so nobody pays twice without knowing; nothing else under review does. Synthetic Stripe
 * from `tests/helpers/billing.ts`.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

type Grant = Partial<WithoutSystemFields<Doc<"billingGrants">>>;
const grant = (f: Fixture, fields: Grant = {}) =>
  f.t.run((ctx) =>
    ctx.db.insert("billingGrants", {
      organizationId: f.organizationId,
      invoiceId: `in_held_${crypto.randomUUID()}`,
      tier: null,
      period: null,
      amountCents: 14900,
      state: "blocked",
      code: "AMOUNT_MISMATCH",
      createdAt: 1,
      ...fields,
    }),
  );
const resolve = (f: Fixture, grantId: Id<"billingGrants">) =>
  f.t.mutation(internal.billing.resolveReview, { grantId, actor: "synthetic-operator" });
const buy = (
  f: Fixture,
  {
    key = "another-contract",
    cycle,
    tier = "intermediate",
  }: {
    key?: string;
    cycle?: "monthly" | "annual";
    tier?: "essential" | "intermediate" | "large";
  } = {},
) =>
  code(
    f.owner.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier,
      key,
      ...(cycle ? { cycle } : {}),
    }),
  );
const sessions = (f: Fixture) => f.fake.sent("/v1/checkout/sessions");
const held = async (f: Fixture) => (await f.billing()).paymentHeld;
async function annualOnSale(f: Fixture) {
  f.fake.state.prices.push(...YEARLY_PRICES);
  await f.t.mutation(internal.plans.configureAnnual, {
    enabled: true,
    expectedVersion: 1,
    evidence: "synthetic-annual-on",
  });
}
/** Runs what is due now, never the 30 days of the alert's retention, which overflow a fake timer. */
async function due(f: Fixture) {
  vi.advanceTimersByTime(1);
  await f.t.finishInProgressScheduledFunctions();
}
/** A first month paid by card, whose invoice says something else than the Checkout priced. */
async function paidButHeld(f: Fixture) {
  const { customer } = await startCard(f);
  const sub = f.fake.subscribe(customer, "intermediate");
  f.fake.invoice({
    ...startInvoice(customer, sub.id, f.organizationId, 14900),
    amount_paid: 14800,
  });
  await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1", customer } } });
  await processEvents(f);
  return { customer, sub };
}

describe("pagamento recebido e sem solução segura a contratação (#1333)", () => {
  it("pago no Checkout e bloqueado, não há outro até a equipe concluir, e então há na hora", async () => {
    const f = await fixture();
    const { sub } = await paidButHeld(f);
    expect(await f.plan()).toBeNull();
    // The team ends the subscription and gives the money back at Stripe.
    sub.status = "canceled";
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await held(f)).toBe(true);
    expect(await buy(f)).toBe("PAYMENT_UNDER_REVIEW");
    expect(sessions(f)).toHaveLength(1);

    const row = (await f.t.run((ctx) => ctx.db.query("billingGrants").first()))!;
    await resolve(f, row._id);
    expect(await held(f)).toBe(false);
    expect(await buy(f)).toBe("OK");
    expect(sessions(f)).toHaveLength(2);
  });

  // The rule does not look at the code: one of each origin of a blocked invoice (`invoiceGrant`,
  // `applyInvoice` and the admission) and one without it.
  it.each(["AMOUNT_MISMATCH", "LATE_PAYMENT", "ANNUAL_TERM_ACTIVE", "QUOTA_EXCEEDED", undefined])(
    "por %s, no mensal e no anual",
    async (reason) => {
      const f = await fixture();
      await annualOnSale(f);
      const id = await grant(f, { code: reason });
      for (const cycle of ["monthly", "annual"] as const)
        expect(await buy(f, { cycle, key: `held-${cycle}` })).toBe("PAYMENT_UNDER_REVIEW");
      expect(sessions(f)).toHaveLength(0);
      // Another one still held keeps the wait; the last one settled ends it.
      const second = await grant(f);
      await resolve(f, id);
      expect(await buy(f, { cycle: "annual", key: "still-held" })).toBe("PAYMENT_UNDER_REVIEW");
      await resolve(f, second);
      expect(await buy(f, { cycle: "annual", key: "released" })).toBe("OK");
    },
  );

  it("a mudança para um plano maior também espera, e a renovação em vigor segue como estava", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    const id = await grant(f, { code: "DUPLICATE_PAYMENT" });
    expect(await buy(f, { tier: "large" })).toBe("PAYMENT_UNDER_REVIEW");
    expect(
      await code(
        f.owner.action(api.billing.changeRenewal, {
          organizationId: f.organizationId,
          change: "cancel",
        }),
      ),
    ).toBe("OK");
    await f.owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "resume",
    });
    await resolve(f, id);
    expect(await buy(f, { tier: "large" })).toBe("OK");
  });
});

describe("o que não segura a contratação (#1333)", () => {
  it.each([
    ["charge.refunded", "REFUND_FULL"],
    ["charge.refunded", "REFUND_PARTIAL"],
    ["charge.dispute.created", "DISPUTE_OPENED"],
    ["charge.dispute.closed", "DISPUTE_LOST"],
  ])("%s com %s, em análise ou já resolvido", async (type, review) => {
    const f = await fixture();
    const eventId = await f.t.run((ctx) =>
      ctx.db.insert("billingEvents", {
        stripeEventId: `evt_${review}`,
        type,
        livemode: false,
        objectId: "ch_synthetic",
        organizationId: f.organizationId,
        amountCents: 14900,
        state: "processed",
        code: review,
        review: true,
        attempts: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    expect(await f.billing()).toMatchObject({ paymentHeld: false, reviews: [{ code: review }] });
    expect(await buy(f)).toBe("OK");
    await f.t.mutation(internal.billing.resolveReview, { eventId, actor: "synthetic-operator" });
    expect(await buy(f)).toBe("OK");
  });

  it("renovação concedida abaixo do upgrade, parada pendente de um pagamento resolvido e outra organização", async () => {
    const f = await fixture();
    const other = await f.org("Outra organização sintética");
    await grant(f, { state: "applied", code: "RENEWAL_BELOW_UPGRADE" });
    await grant(f, {
      resolvedBy: "synthetic-operator",
      subscriptionStop: { subscriptionId: "sub_stop", state: "failed" },
    });
    await grant(f, { organizationId: other });
    expect(await held(f)).toBe(false);
    expect(await buy(f)).toBe("OK");
  });

  it("uma fatura recusada, que não é pagamento recebido", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice({
      ...startInvoice(customer, sub.id, f.organizationId, 14900),
      status: "open",
      amount_paid: 0,
    });
    sub.status = "incomplete_expired";
    for (const session of f.fake.state.sessions.values()) session.status = "expired";
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.billing()).toMatchObject({
      paymentHeld: false,
      account: { openInvoice: { amountDueCents: 14900 } },
    });
    expect(await buy(f)).toBe("OK");
  });
});

describe("a análise que chega durante a contratação (#1333)", () => {
  it("enquanto o Stripe cria o Checkout, a URL não é entregue e a sessão expira", async () => {
    const f = await fixture();
    const answer = holdNextAnswer("/v1/checkout/sessions");
    const buying = buy(f);
    await answer.reading;
    const id = await grant(f);
    answer.release();
    expect(await buying).toBe("PAYMENT_UNDER_REVIEW");
    await due(f);
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "expired" }]);
    expect((await f.billing()).checkout).toBeNull();
    await resolve(f, id);
    expect(await buy(f, { key: "after-review" })).toBe("OK");
  });

  it("com um Checkout já aberto, ele expira no Stripe e a mesma chave não devolve a URL", async () => {
    const f = await fixture();
    // An earlier monthly, ended, whose old invoice is paid late by its link.
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    const late = f.fake.invoice({
      ...startInvoice(customer, sub.id, f.organizationId, 14900),
      status: "open",
      amount_paid: 0,
    });
    sub.status = "canceled";
    for (const session of f.fake.state.sessions.values()) session.status = "expired";
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await buy(f)).toBe("OK");
    Object.assign(late, { status: "paid", amount_paid: 14800 });
    await deliver(f, { type: "invoice.paid", data: { object: { id: late.id, customer } } });
    await processEvents(f);
    expect(await f.billing()).toMatchObject({ paymentHeld: true, checkout: null });
    expect(await buy(f)).toBe("PAYMENT_UNDER_REVIEW");
    await due(f);
    expect([...f.fake.state.sessions.values()].map((session) => session.status)).toEqual([
      "expired",
      "expired",
    ]);
  });

  it("resolvida antes de o Stripe confirmar que o link aberto expirou, a venda espera por ele", async () => {
    const f = await fixture();
    await startCard(f);
    const [open] = [...f.fake.state.sessions.values()];
    const id = await grant(f);
    const expiry = `/v1/checkout/sessions/${open!.id as string}/expire`;
    f.fake.state.failPaths.push(expiry);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    await f.t.finishInProgressScheduledFunctions();
    await resolve(f, id);
    // Refused with the end of the link, the latest the wait lasts.
    expect(
      await refusal(
        f.owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "intermediate",
          key: "waits-for-link",
        }),
      ),
    ).toMatchObject({
      code: "CHECKOUT_UNCONFIRMED",
      availableAt: (open!.expires_at as number) * 1000,
    });
    f.fake.state.failPaths = [];
    await f.t.action(internal.billing.expireCheckout, {
      organizationId: f.organizationId,
      sessionId: open!.id as string,
      attempt: 0,
    });
    expect(open).toMatchObject({ status: "expired" });
    expect(await buy(f)).toBe("OK");
  });

  it("um Checkout pago cuja fatura ainda não foi lida continua com a vaga, sem ser dado por expirado", async () => {
    const f = await fixture();
    await startCard(f);
    for (const session of f.fake.state.sessions.values()) session.status = "complete";
    await grant(f);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.t.run((ctx) => ctx.db.query("billingCheckouts").first())).toMatchObject({
      state: "open",
    });
  });
});

it("quem não gere a cobrança é recusado antes de saber da análise (#1333)", async () => {
  const f = await fixture();
  await grant(f);
  const args = {
    organizationId: f.organizationId,
    tier: "intermediate" as const,
    key: "no-role-key",
  };
  for (const role of ["viewer", "operator", "developer"] as const) {
    const member = await person(f.t, f.organizationId, role);
    expect(await code(member.action(api.billing.checkout, args))).toBe("ACCESS_DENIED");
    expect(
      await code(
        member.query(api.billing.overview, { organizationId: f.organizationId, asOf: NOV_10 }),
      ),
    ).toBe("ACCESS_DENIED");
  }
  const admin = await person(f.t, f.organizationId, "admin");
  expect(await code(admin.action(api.billing.checkout, args))).toBe("PAYMENT_UNDER_REVIEW");
});

it("a mudança do plano anual vê a espera, só quem gere a cobrança (#1333)", async () => {
  const f = await fixture();
  const other = await f.org("Outra organização sintética");
  await grant(f, { organizationId: other });
  const seen = async (role: "owner" | "admin" | "viewer") =>
    (await person(f.t, f.organizationId, role)).query(api.plans.overview, {
      organizationId: f.organizationId,
      contextKey: "synthetic",
      asOf: Date.now(),
    });
  expect(await seen("owner")).toMatchObject({ paymentHeld: false });
  await grant(f);
  expect(await seen("owner")).toMatchObject({ paymentHeld: true });
  expect(await seen("admin")).toMatchObject({ paymentHeld: true });
  expect(await code(seen("viewer"))).toBe("ACCESS_DENIED");
  expect(
    await code(
      f.owner.action(api.billing.checkout, {
        organizationId: f.organizationId,
        tier: "large",
        key: "annual-upgrade-held",
        cycle: "annual",
        start: "upgrade",
      }),
    ),
  ).toBe("PAYMENT_UNDER_REVIEW");
});

it("resolvida com a mensal ainda renovando, cancelar a renovação abre a contratação (#1333)", async () => {
  const f = await fixture();
  await paidButHeld(f);
  const row = (await f.t.run((ctx) => ctx.db.query("billingGrants").first()))!;
  await resolve(f, row._id);
  expect(await buy(f)).toBe("PLAN_UNAVAILABLE");
  const billing = async () =>
    f.owner.query(api.billing.overview, {
      organizationId: f.organizationId,
      asOf: await serverNow(f),
    });
  expect(await billing()).toMatchObject({ plan: null, settledWithoutPlan: true });
  await f.owner.action(api.billing.changeRenewal, {
    organizationId: f.organizationId,
    change: "cancel",
  });
  expect(await buy(f, { key: "after-cancelling" })).toBe("OK");
});

it("o primeiro ano retido cuja assinatura o Stripe não cancelou também tem saída (#1333)", async () => {
  const f = await fixture();
  await annualOnSale(f);
  expect(await buy(f, { cycle: "annual", key: "first-year" })).toBe("OK");
  const sub = f.fake.subscribe("cus_1", "intermediate", addMonths(await serverNow(f), 12));
  Object.assign((sub.items as { data: { price: unknown }[] }).data[0]!, {
    price: YEARLY_PRICES[0],
  });
  f.fake.invoice(annualStartInvoice("cus_1", sub.id, f.organizationId, { amount: 100 }));
  f.fake.state.failPaths.push(`/v1/subscriptions/${sub.id}`);
  await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  await f.t.finishInProgressScheduledFunctions();
  const seen = async () =>
    f.owner.query(api.billing.overview, {
      organizationId: f.organizationId,
      asOf: await serverNow(f),
    });
  const subscription = { annual: true, status: "active" };
  expect(await seen()).toMatchObject({
    paymentHeld: true,
    settledWithoutPlan: false,
    account: { subscription },
  });
  const row = (await f.t.run((ctx) => ctx.db.query("billingGrants").first()))!;
  await resolve(f, row._id);
  expect(await seen()).toMatchObject({ paymentHeld: false, settledWithoutPlan: true });
  expect(await buy(f, { cycle: "annual", key: "renews-yet" })).toBe("SUBSCRIPTION_RENEWING");
  f.fake.state.failPaths = [];
  await f.owner.action(api.billing.changeRenewal, {
    organizationId: f.organizationId,
    change: "cancel",
  });
  expect(await seen()).toMatchObject({
    settledWithoutPlan: true,
    account: { subscription: { cancelAtPeriodEnd: true } },
  });
  expect(await buy(f, { cycle: "annual", key: "after-cancelling" })).toBe("OK");
});

it("entre o aniversário e o pagamento da renovação, a mensal não passa por sobra de uma análise (#1333)", async () => {
  const f = await fixture();
  // Renews into a month of 30 days, so the settled payment is less than 31 days before its end.
  vi.setSystemTime(OCT);
  const { customer } = await startCard(f);
  const sub = f.fake.subscribe(customer, "intermediate");
  f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
  await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  // A duplicate settled hours before the anniversary.
  vi.setSystemTime(NOV_10 - 12 * 60 * 60 * 1000);
  await grant(f, { createdAt: Date.now(), resolvedBy: "synthetic-operator" });
  vi.setSystemTime(NOV_10 + 60_000);
  const seen = () =>
    f.owner.query(api.billing.overview, { organizationId: f.organizationId, asOf: Date.now() });
  // Not read yet, and then with the new period and the invoice Stripe still drafts.
  expect(await seen()).toMatchObject({ plan: null, settledWithoutPlan: false });
  for (const item of (sub.items as { data: { current_period_end: number }[] }).data)
    item.current_period_end = s(DEC_10);
  f.fake.invoice({
    ...cycleInvoice(customer, sub.id, NOV_10),
    status: "draft",
    amount_paid: 0,
  });
  await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  expect(await seen()).toMatchObject({
    plan: null,
    settledWithoutPlan: false,
    account: { subscription: { periodEnd: DEC_10, status: "active" } },
  });
});

it("o link que o Stripe ainda não expirou também segura a retomada da mensal (#1333)", async () => {
  const f = await fixture();
  await annualOnSale(f);
  const { customer } = await startCard(f);
  const sub = f.fake.subscribe(customer, "intermediate");
  f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
  for (const session of f.fake.state.sessions.values()) session.status = "complete";
  await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  const renewal = (change: "cancel" | "resume") =>
    code(f.owner.action(api.billing.changeRenewal, { organizationId: f.organizationId, change }));
  expect(await renewal("cancel")).toBe("OK");
  expect(await buy(f, { cycle: "annual" })).toBe("OK");
  const open = [...f.fake.state.sessions.values()].at(-1)!;
  const expiry = `/v1/checkout/sessions/${open.id as string}/expire`;
  f.fake.state.failPaths.push(expiry);
  await grant(f);
  await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  await f.t.finishInProgressScheduledFunctions();
  expect(await renewal("resume")).toBe("CHECKOUT_UNCONFIRMED");
  f.fake.state.failPaths = [];
  await f.t.action(internal.billing.expireCheckout, {
    organizationId: f.organizationId,
    sessionId: open.id as string,
    attempt: 0,
  });
  expect(await renewal("resume")).toBe("OK");
});

it("a equipe é avisada do pagamento que segura a contratação, sem dizer de quem (#1333)", async () => {
  const f = await fixture();
  await paidButHeld(f);
  await due(f);
  const alerts = await f.t.run((ctx) => ctx.db.query("platformErrors").collect());
  expect(alerts).toMatchObject([{ kind: "HeldPayment", channel: "server", count: 1 }]);
  expect(JSON.stringify(alerts)).not.toContain(f.organizationId);
});

it("o reembolso não encerra a espera e põe para lembrar o pagamento retido desde antes do lembrete (#1432)", async () => {
  const f = await fixture();
  const { customer } = await startCard(f);
  const held = await grant(f);
  const chain = () =>
    f.t.run(async (ctx) => ({
      rows: await ctx.db.query("billingReminders").collect(),
      jobs: (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.endsWith(":remindHeldPayments") && job.state.kind === "pending",
      ),
    }));
  expect(await chain()).toEqual({ rows: [], jobs: [] });
  const refund = {
    id: "evt_refund",
    type: "charge.refunded",
    data: { object: { id: "ch_1", customer, amount: 14900, amount_refunded: 14900 } },
  };
  for (let i = 0; i < 2; i++) {
    await deliver(f, refund);
    await processEvents(f);
  }
  await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  const { rows, jobs } = await chain();
  expect(rows).toHaveLength(1);
  expect(jobs).toHaveLength(1);
  const reminders = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("platformErrors").collect()).filter(
        (row) => row.kind === "HeldPaymentReminder",
      ),
    );
  vi.setSystemTime(rows[0]!.dueAt);
  await f.t.mutation(internal.billing.remindHeldPayments, { dueAt: rows[0]!.dueAt });
  expect(await reminders()).toMatchObject([{ channel: "server", count: 1 }]);
  await resolve(f, held);
  const { dueAt } = (await chain()).rows[0]!;
  vi.setSystemTime(dueAt);
  await f.t.mutation(internal.billing.remindHeldPayments, { dueAt });
  expect(await reminders()).toMatchObject([{ count: 1 }]);
  expect((await chain()).rows).toEqual([]);
});
