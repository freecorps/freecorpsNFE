import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { addMonths, termEndsAt } from "./lib/annualTerms";
import {
  BILLING_ENVIRONMENT,
  NOV_10,
  OCT,
  YEARLY_PRICES,
  annualCycleInvoice,
  annualStartInvoice,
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
 * The refused renewal of a monthly that a paid annual replaced is voided at Stripe (#1414), so its
 * next attempt does not charge a month that would buy nothing. Synthetic Stripe from
 * `tests/helpers/billing.ts`; what a void answers was read at Stripe in test mode (BILLING.md).
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const DAY = 24 * 60 * 60 * 1000;
const sync = (f: Fixture) =>
  f.t.action(internal.billing.sync, { organizationId: f.organizationId });
const voids = (f: Fixture) =>
  f.fake.state.calls.flatMap((call) => /^\/v1\/invoices\/(.+)\/void$/.exec(call.path)?.[1] ?? []);
const grants = (f: Fixture) =>
  f.t.run(async (ctx) =>
    (await ctx.db.query("billingGrants").collect()).map(({ invoiceId, state, code }) => ({
      invoiceId,
      state,
      code,
    })),
  );
const pay = (invoice: Json) =>
  Object.assign(invoice, {
    status: "paid",
    amount_paid: invoice.amount_due,
    status_transitions: { paid_at: s(Date.now()) },
  });

/** A monthly whose renewal of 10/11 was refused a day ago, cancelled, and the annual on sale. */
async function refusedMonthly({ cancel = true } = {}) {
  const f = await fixture();
  await f.t.mutation(internal.plans.configureAnnual, {
    enabled: true,
    expectedVersion: 1,
    evidence: "synthetic-annual-on",
  });
  f.fake.state.prices.push(...YEARLY_PRICES);
  const { customer } = await startCard(f);
  const monthly = f.fake.subscribe(customer, "intermediate");
  const first = f.fake.invoice(startInvoice(customer, monthly.id, f.organizationId, 14900));
  await sync(f);
  vi.setSystemTime(NOV_10 + DAY);
  f.owner = await person(f.t, f.organizationId, "owner", { sessionExpiresAt: NOV_10 + 60 * DAY });
  monthly.status = "past_due";
  monthly.cancel_at_period_end = cancel;
  const refused: Json = f.fake.invoice({
    ...cycleInvoice(customer, monthly.id, NOV_10),
    status: "open",
    amount_paid: 0,
    hosted_invoice_url: "https://invoice.stripe.com/i/synthetic",
  });
  await sync(f);
  return { f, customer, monthly, first, refused };
}
const checkout = (f: Fixture) =>
  f.owner.action(api.billing.checkout, {
    organizationId: f.organizationId,
    tier: "intermediate",
    key: "annual-key",
    cycle: "annual",
  });
/** Stripe charges the first year of the annual Checkout. */
function payAnnual(f: Fixture, customer: string, fields: Json = {}) {
  const sub = f.fake.subscribe(customer, "intermediate", termEndsAt(Date.now()));
  (sub.items.data[0] as Json).price = YEARLY_PRICES[0];
  const invoice: Json = f.fake.invoice({
    id: "in_annual_first",
    ...annualStartInvoice(customer, sub.id, f.organizationId),
    ...fields,
  });
  return { sub, invoice };
}

describe("fatura mensal recusada depois de pago o anual (#1414)", () => {
  it("pago o anual, só a fatura recusada da mensal é anulada, uma vez, por mais que o aviso se repita", async () => {
    const { f, customer, monthly, first, refused } = await refusedMonthly();
    await checkout(f);
    const { sub, invoice } = payAnnual(f, customer);
    const event = () =>
      deliver(f, { type: "invoice.paid", data: { object: { id: invoice.id, customer } } });
    await event();
    await event();
    await processEvents(f);
    await sync(f);
    expect(voids(f)).toEqual([refused.id]);
    expect([first.status, refused.status, invoice.status]).toEqual(["paid", "void", "paid"]);
    expect(await f.plan()).toMatchObject({ termId: expect.any(String) });
    expect(monthly.cancel_at_period_end).toBe(true);
    expect(await f.billing()).toMatchObject({
      paymentHeld: false,
      account: { subscription: { id: sub.id }, openInvoice: null },
    });
  });

  it("a tela sabe que a fatura é da mensal, e só diz que foi anulada depois de o Stripe confirmar", async () => {
    const { f, customer, refused } = await refusedMonthly();
    expect((await f.billing()).account).toMatchObject({
      openInvoice: { id: refused.id, monthly: true },
      voidedRenewalCents: null,
    });
    payAnnual(f, customer);
    f.fake.state.failPaths = [`/v1/invoices/${String(refused.id)}/void`];
    await sync(f);
    expect(await f.billing()).toMatchObject({
      annualBlocked: true,
      account: { openInvoice: { id: refused.id, monthly: true }, voidedRenewalCents: null },
    });
    f.fake.state.failPaths = [];
    await sync(f);
    const after = { openInvoice: null, voidedRenewalCents: 14900 };
    expect((await f.billing()).account).toMatchObject(after);
    await sync(f);
    expect((await f.billing()).account).toMatchObject(after);
  });

  it("a linha gravada antes de a conta dizer que a fatura foi substituída também não oferece pagá-la", async () => {
    const { f, customer, refused } = await refusedMonthly();
    payAnnual(f, customer);
    f.fake.state.failPaths = [`/v1/invoices/${String(refused.id)}/void`];
    await sync(f);
    await f.t.run(async (ctx) => {
      const { _id, openInvoice } = (await ctx.db.query("billingAccounts").first())!;
      const { replaced: _, ...before } = openInvoice!;
      await ctx.db.patch("billingAccounts", _id, { openInvoice: before });
    });
    expect((await f.billing()).account?.openInvoice).toMatchObject({
      monthly: true,
      replaced: true,
    });
  });

  it("a anulação sem resposta não desfaz o anual e se repete sozinha até o Stripe confirmar", async () => {
    const { f, customer, refused } = await refusedMonthly();
    payAnnual(f, customer);
    f.fake.state.failPaths = [`/v1/invoices/${String(refused.id)}/void`];
    await sync(f);
    expect(refused.status).toBe("open");
    const plan = await f.plan();
    expect(plan).toMatchObject({ termId: expect.any(String) });
    f.fake.state.failPaths = [];
    vi.advanceTimersByTime(60_000);
    await f.t.finishInProgressScheduledFunctions();
    expect(refused.status).toBe("void");
    expect(await f.plan()).toEqual(plan);
    expect((await grants(f)).filter((grant) => grant.state === "applied")).toHaveLength(2);
    expect((await f.billing()).account?.openInvoice).toBeNull();
  });

  it("a resposta perdida de uma anulação que valeu não vira outra anulação", async () => {
    const { f, customer, refused } = await refusedMonthly();
    payAnnual(f, customer);
    const stripe = globalThis.fetch;
    let lost = false;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const response = await stripe(input, init);
      if (lost || !String(input).endsWith("/void")) return response;
      lost = true;
      throw new TypeError("synthetic lost response");
    });
    await sync(f);
    await sync(f);
    expect(voids(f)).toEqual([refused.id]);
    expect((await f.billing()).account).toMatchObject({
      openInvoice: null,
      voidedRenewalCents: 14900,
    });
  });

  it.each([
    ["aberto e não pago", "none"],
    ["vencido sem pagamento", "expired"],
    ["pago, mas retido para a equipe", "held"],
  ] as const)("anual %s: a fatura recusada não é anulada", async (_, annual) => {
    const { f, customer, refused } = await refusedMonthly();
    await checkout(f);
    if (annual === "expired") {
      vi.setSystemTime((await f.billing()).checkout!.expiresAt + 1000);
      [...f.fake.state.sessions.values()].at(-1)!.status = "expired";
    }
    if (annual === "held") payAnnual(f, customer, { amount_paid: 1 });
    await sync(f);
    expect((await f.billing()).paymentHeld).toBe(annual === "held");
    expect(voids(f)).toEqual([]);
    expect(refused.status).toBe("open");
  });

  it("a mensal que ainda renova para de renovar, e a fatura recusada dela também é anulada", async () => {
    const { f, customer, monthly, refused } = await refusedMonthly({ cancel: false });
    payAnnual(f, customer);
    // A void without an answer holds back neither the stop nor its reading.
    f.fake.state.failPaths = [`/v1/invoices/${String(refused.id)}/void`];
    await sync(f);
    expect((await f.billing()).account?.syncError).toBeNull();
    f.fake.state.failPaths = [];
    await sync(f);
    expect(monthly.cancel_at_period_end).toBe(true);
    expect(refused.status).toBe("void");
  });

  it("a mensal que o Stripe já encerrou por falta de pagamento também tem a fatura anulada", async () => {
    const { f, customer, monthly, refused } = await refusedMonthly();
    monthly.status = "canceled";
    payAnnual(f, customer);
    await sync(f);
    expect(refused.status).toBe("void");
  });

  const held = (invoice: Json) => ({
    invoiceId: invoice.id,
    state: "blocked",
    code: "ANNUAL_TERM_ACTIVE",
  });
  it("paga entre a leitura e a anulação, o Stripe recusa anular, e o dinheiro fica retido", async () => {
    const { f, customer, refused } = await refusedMonthly();
    payAnnual(f, customer);
    const stripe = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (String(input).endsWith("/void")) pay(refused);
      return stripe(input, init);
    });
    await sync(f);
    expect(refused.status).toBe("paid");
    expect(await grants(f)).toContainEqual(held(refused));
    expect(await f.billing()).toMatchObject({
      paymentHeld: true,
      account: { openInvoice: null, voidedRenewalCents: null },
    });
    expect(await f.plan()).toMatchObject({ termId: expect.any(String) });
  });

  it.each([
    ["um dia", DAY],
    ["no mesmo segundo", 0],
  ])(
    "paga depois do anual (%s) e lida na mesma conferência, fica retida em vez de virar um mês já substituído",
    async (_, later) => {
      const { f, customer, refused } = await refusedMonthly();
      payAnnual(f, customer);
      vi.setSystemTime(Date.now() + later);
      pay(refused);
      await sync(f);
      expect(voids(f)).toEqual([]);
      expect(await grants(f)).toContainEqual(held(refused));
      expect(await f.plan()).toMatchObject({ termId: expect.any(String) });
    },
  );

  it("paga antes do anual, a mensalidade concede o mês, e nada é anulado", async () => {
    const { f, customer, refused } = await refusedMonthly();
    pay(refused);
    vi.setSystemTime(Date.now() + 1000);
    await sync(f);
    payAnnual(f, customer);
    await sync(f);
    expect(voids(f)).toEqual([]);
    expect(await grants(f)).toContainEqual({
      invoiceId: refused.id,
      state: "applied",
      code: undefined,
    });
  });

  it("só a renovação não paga da mensal: parte paga, avulsa, da anual e de outro cliente ficam", async () => {
    const { f, customer, monthly, refused } = await refusedMonthly();
    const { sub } = payAnnual(f, customer);
    const cycle = cycleInvoice(customer, monthly.id, NOV_10);
    const open = { status: "open", amount_paid: 0 };
    const others: Json[] = [
      { ...cycle, ...open, amount_paid: 100 },
      { ...cycle, ...open, status: "uncollectible" },
      { ...cycle, ...open, billing_reason: "manual", parent: null },
      { ...cycle, ...open, lines: { data: [] } },
      { ...annualCycleInvoice(customer, sub.id, NOV_10 + DAY), ...open },
      { ...cycle, ...open, customer: "cus_other" },
    ].map((fields) => f.fake.invoice(fields));
    // The other customer's is read too, as if an earlier conference had noted its id.
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, {
        unsettledInvoices: [String(refused.id), String(others.at(-1)!.id)],
      });
    });
    const before = others.map((invoice) => invoice.status);
    await sync(f);
    expect(voids(f)).toEqual([refused.id]);
    expect(others.map((invoice) => invoice.status)).toEqual(before);
  });

  it("a conferência ultrapassada que concede o anual também anula e registra a anulação", async () => {
    const { f, customer, refused } = await refusedMonthly();
    payAnnual(f, customer);
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, { readAt: Date.now() + 1 });
    });
    // The clock passes the newer read while Stripe answers the void.
    const stripe = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (String(input).endsWith("/void")) vi.setSystemTime(Date.now() + 1000);
      return stripe(input, init);
    });
    await sync(f);
    expect(voids(f)).toEqual([refused.id]);
    expect((await f.billing()).account).toMatchObject({
      openInvoice: null,
      voidedRenewalCents: 14900,
    });
  });

  it("sem permissão para anular, as ações da pessoa continuam valendo, e a anulação espera a chave", async () => {
    const { f, customer, refused } = await refusedMonthly();
    const { sub } = payAnnual(f, customer);
    const stripe = globalThis.fetch;
    let allowed = false;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) =>
      !allowed && String(input).endsWith("/void")
        ? Response.json({ error: { type: "invalid_request_error" } }, { status: 403 })
        : stripe(input, init),
    );
    const args = { organizationId: f.organizationId };
    await f.owner.action(api.billing.refresh, args);
    await f.owner.action(api.billing.changeRenewal, { ...args, change: "cancel" });
    expect(sub.cancel_at_period_end).toBe(true);
    expect(refused.status).toBe("open");
    expect(await f.plan()).toMatchObject({ termId: expect.any(String) });
    const retry = () =>
      f.t.run(async (ctx) => (await ctx.db.query("billingAccounts").first())!.syncRetry);
    // One chain only, however many conferences met the refusal.
    expect(await retry()).toMatchObject({
      code: "STRIPE_403_invalid_request_error",
      attempts: 1,
    });
    allowed = true;
    vi.advanceTimersByTime(60_000);
    await f.t.finishInProgressScheduledFunctions();
    expect(refused.status).toBe("void");
    expect(await retry()).toBeNull();
  });

  it("anulada já na segunda leitura da conferência, a anulação também é registrada", async () => {
    const { f, customer, monthly, refused } = await refusedMonthly({ cancel: false });
    // Stripe charges the annual while the first reading sends the price of the renewal.
    await f.t.run(async (ctx) => {
      const account = (await ctx.db.query("billingAccounts").first())!;
      await ctx.db.patch("billingAccounts", account._id, { renewalTier: "essential" });
    });
    const stripe = globalThis.fetch;
    let paid = false;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const response = await stripe(input, init);
      if (!paid && init?.method === "POST" && String(input).endsWith(monthly.id)) {
        paid = true;
        payAnnual(f, customer);
      }
      return response;
    });
    await sync(f);
    expect(voids(f)).toEqual([refused.id]);
    expect((await f.billing()).account).toMatchObject({
      openInvoice: null,
      voidedRenewalCents: 14900,
    });
  });

  it("organização encerrada antes de o anual ser lido: o pagamento fica retido, e nada é anulado", async () => {
    const { f, customer, refused } = await refusedMonthly();
    payAnnual(f, customer);
    await f.t.run((ctx) =>
      ctx.db.insert("organizationClosures", {
        organizationId: f.organizationId,
        state: "closing",
        requestedAt: Date.now(),
        exportUntil: Date.now() + DAY,
        purgeBy: Date.now() + 30 * DAY,
        generation: 1,
      }),
    );
    await sync(f);
    expect(voids(f)).toEqual([]);
    expect(refused.status).toBe("open");
    expect(await grants(f)).toContainEqual({
      invoiceId: "in_annual_first",
      state: "blocked",
      code: "ORGANIZATION_CLOSED",
    });
  });

  it("sem fatura em aberto, trocar o mensal pelo anual não pede anulação nenhuma", async () => {
    const { f, customer, refused } = await refusedMonthly();
    f.fake.state.invoices.splice(f.fake.state.invoices.indexOf(refused), 1);
    payAnnual(f, customer);
    await sync(f);
    expect(voids(f)).toEqual([]);
    expect((await f.billing()).account).toMatchObject({
      openInvoice: null,
      voidedRenewalCents: null,
    });
  });
});

type Cycle = "monthly" | "annual";
const cycleName = { monthly: "mensal", annual: "anual" };
const OCT_2027 = Date.UTC(2027, 9, 10, 12);
/** A card subscription of `cycle` whose renewal was refused a day ago, cancelled since. */
async function refusedRenewal(cycle: Cycle, { cancel = true } = {}) {
  vi.setSystemTime(OCT);
  if (cycle === "monthly") return { ...(await refusedMonthly({ cancel })), cents: 14900 };
  const f = await fixture();
  await f.t.mutation(internal.plans.configureAnnual, {
    enabled: true,
    expectedVersion: 1,
    evidence: "synthetic-annual-on",
  });
  f.fake.state.prices.push(...YEARLY_PRICES);
  const { customer } = await startCard(f);
  const old = f.fake.subscribe(customer, "intermediate", OCT_2027);
  (old.items.data[0] as Json).price = YEARLY_PRICES[0];
  f.fake.invoice({
    id: "in_annual_signing",
    ...annualStartInvoice(customer, old.id, f.organizationId),
  });
  await sync(f);
  vi.setSystemTime(OCT_2027 + DAY);
  f.owner = await person(f.t, f.organizationId, "owner", { sessionExpiresAt: OCT_2027 + 60 * DAY });
  old.status = "past_due";
  old.cancel_at_period_end = cancel;
  const refused: Json = f.fake.invoice({
    id: "in_annual_refused",
    ...annualCycleInvoice(customer, old.id, OCT_2027),
    status: "open",
    amount_paid: 0,
    status_transitions: {},
    hosted_invoice_url: "https://invoice.stripe.com/i/synthetic",
  });
  await sync(f);
  return { f, customer, monthly: old, refused, cents: 149000 };
}
/** The Checkout of a new subscription of `cycle`, and Stripe charging its first period. */
async function subscribeAgain(f: Fixture, customer: string, cycle: Cycle, fields: Json = {}) {
  await f.owner.action(api.billing.checkout, {
    organizationId: f.organizationId,
    tier: "intermediate",
    key: "again-key",
    ...(cycle === "annual" ? { cycle } : {}),
  });
  if (cycle === "annual") return payAnnual(f, customer, fields);
  const sub = f.fake.subscribe(customer, "intermediate");
  const invoice: Json = f.fake.invoice({
    ...startInvoice(customer, sub.id, f.organizationId, 14900),
    id: "in_again",
    status_transitions: { paid_at: s(Date.now()) },
    ...fields,
  });
  return { sub, invoice };
}
const switches = (
  [
    ["monthly", "monthly"],
    ["annual", "annual"],
    ["annual", "monthly"],
  ] as const
).map(([from, to]) => [cycleName[from], cycleName[to], from, to] as const);

describe("renovação recusada depois de paga outra assinatura (#1437)", () => {
  it.each(switches)(
    "do %s para o %s: a recusada é anulada uma vez, e a tela sabe disso só depois do Stripe",
    async (_, __, from, to) => {
      const { f, customer, refused, cents } = await refusedRenewal(from);
      const flag = from === "annual" ? { annual: true } : { monthly: true };
      expect((await f.billing()).account?.openInvoice).toEqual({
        id: refused.id,
        amountDueCents: cents,
        url: refused.hosted_invoice_url,
        ...flag,
      });
      const { sub, invoice } = await subscribeAgain(f, customer, to);
      f.fake.state.failPaths = [`/v1/invoices/${String(refused.id)}/void`];
      await sync(f);
      expect((await f.billing()).account).toMatchObject({
        subscription: { id: sub.id },
        openInvoice: { id: refused.id, ...flag, replaced: true },
        voidedRenewalCents: null,
      });
      f.fake.state.failPaths = [];
      f.fake.state.calls.length = 0;
      await sync(f);
      await sync(f);
      expect(voids(f)).toEqual([refused.id]);
      expect([refused.status, invoice.status]).toEqual(["void", "paid"]);
      expect(await f.billing()).toMatchObject({
        paymentHeld: false,
        account: { openInvoice: null, voidedRenewalCents: cents },
      });
      expect(await f.plan()).toMatchObject({ catalogTier: "intermediate" });
    },
  );

  it.each(switches)(
    "do %s para o %s: paga depois da nova, o dinheiro fica retido em vez de sumir, ou compra o ano",
    async (_, __, from, to) => {
      const { f, customer, refused } = await refusedRenewal(from);
      await subscribeAgain(f, customer, to);
      vi.setSystemTime(Date.now() + 1000);
      pay(refused);
      await sync(f);
      expect(voids(f)).toEqual([]);
      // A year paid beside a month in force replaces it, as any annual does.
      const buys = from === "annual" && to === "monthly";
      expect(await grants(f)).toContainEqual({
        invoiceId: refused.id,
        ...(buys
          ? { state: "applied", code: undefined }
          : {
              state: "blocked",
              code: to === "annual" ? "ANNUAL_TERM_ACTIVE" : "DUPLICATE_PAYMENT",
            }),
      });
      expect((await f.billing()).paymentHeld).toBe(!buys);
    },
  );

  it.each(switches)(
    "do %s para o %s: nova não paga ou retida, ou a anterior ainda renovando, não anula nada",
    async (_, __, from, to) => {
      for (const kept of ["unpaid", "held", "renewing"] as const) {
        const { f, customer, monthly, refused } = await refusedRenewal(from);
        await subscribeAgain(
          f,
          customer,
          to,
          kept === "unpaid"
            ? { status: "open", amount_paid: 0, attempted: false, status_transitions: {} }
            : kept === "held"
              ? { amount_paid: 1 }
              : {},
        );
        // Resumed at Stripe's own panel: both renew, and a person chooses.
        if (kept === "renewing") monthly.cancel_at_period_end = false;
        await sync(f);
        expect([kept, voids(f), refused.status]).toEqual([kept, [], "open"]);
        const { account, paymentHeld } = await f.billing();
        expect(account?.openInvoice ?? {}).not.toHaveProperty("replaced");
        expect(paymentHeld).toBe(kept === "held");
      }
    },
  );

  it("a recusada da própria assinatura nova fica, e o aviso da anterior sai com o mês que a substituiu", async () => {
    const { f, customer, refused } = await refusedRenewal("monthly");
    const { sub } = await subscribeAgain(f, customer, "monthly");
    await sync(f);
    expect(voids(f)).toEqual([refused.id]);
    // The new one is refused in its turn: its own paid month says nothing against it.
    const next = addMonths(NOV_10 + DAY, 1);
    vi.setSystemTime(next + DAY);
    f.owner = await person(f.t, f.organizationId, "owner", { sessionExpiresAt: next + 60 * DAY });
    Object.assign(sub, { status: "past_due", cancel_at_period_end: true });
    const second: Json = f.fake.invoice({
      ...cycleInvoice(customer, sub.id, next),
      status: "open",
      amount_paid: 0,
    });
    await sync(f);
    expect(voids(f)).toEqual([refused.id]);
    expect((await f.billing()).account).toMatchObject({
      openInvoice: { id: second.id, monthly: true },
      // The notice of the first left with the month that replaced it.
      voidedRenewalCents: null,
    });
  });

  it("a mensalidade recusada de outra organização não é anulada", async () => {
    const one = await refusedRenewal("monthly");
    const { f } = one;
    const theirs: Json = f.fake.invoice({
      ...cycleInvoice("cus_other", one.monthly.id, NOV_10),
      status: "open",
      amount_paid: 0,
    });
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, {
        unsettledInvoices: [String(one.refused.id), String(theirs.id)],
      });
    });
    await subscribeAgain(f, one.customer, "monthly");
    await sync(f);
    expect(voids(f)).toEqual([one.refused.id]);
    expect(theirs.status).toBe("open");
  });
});

/** What was asked of one invoice, in order. */
const asked = (f: Fixture, invoice: Json) =>
  f.fake.state.calls.flatMap((call) => {
    const [, id, step] = /^\/v1\/invoices\/([^/]+)\/(.+)$/.exec(call.path) ?? [];
    return id === invoice.id ? [[step, call.params.get("auto_advance")]] : [];
  });
const cancelled = [
  ["finalize", "false"],
  ["void", null],
];
/** Five minutes past the anniversary of the monthly, cancelled, its renewal still a draft. */
async function draftedMonthly() {
  const { refused: draft, ...rest } = await refusedMonthly();
  vi.setSystemTime(NOV_10 + 5 * 60_000);
  rest.monthly.status = "active";
  Object.assign(draft, { status: "draft", attempted: false });
  await rest.f.t.run(async (ctx) => {
    const row = (await ctx.db.query("billingConferences").first())!;
    await ctx.db.patch("billingConferences", row._id, { readAt: 0 });
  });
  await sync(rest.f);
  return { ...rest, draft };
}

describe("mensalidade ainda em rascunho quando a nova assinatura é paga (#1415)", () => {
  it.each(["annual", "monthly"] as const)(
    "pago o %s, ela é cancelada antes da cobrança, uma vez, e a conta só o diz depois do Stripe",
    async (to) => {
      const { f, customer, draft } = await draftedMonthly();
      expect((await f.billing()).account).toMatchObject({
        pendingRenewal: { id: draft.id, current: true },
        voidedRenewalCents: null,
      });
      await subscribeAgain(f, customer, to);
      await sync(f);
      await sync(f);
      expect(asked(f, draft)).toEqual(cancelled);
      expect(draft).toMatchObject({ status: "void", attempted: false, amount_paid: 0 });
      expect(await f.billing()).toMatchObject({
        paymentHeld: false,
        account: { openInvoice: null, pendingRenewal: null, voidedRenewalCents: 14900 },
      });
    },
  );

  it.each([
    ["finalizar", "/finalize"],
    ["anular", "/void"],
  ])("sem resposta ao %s, nada é cobrado, e a conferência seguinte termina", async (_, path) => {
    for (const ended of [false, true]) {
      const { f, customer, monthly, draft } = await draftedMonthly();
      await subscribeAgain(f, customer, "annual");
      f.fake.state.failPaths = [`/v1/invoices/${String(draft.id)}${path}`];
      await sync(f);
      expect(draft).toMatchObject({
        status: path === "/void" ? "open" : "draft",
        attempted: false,
      });
      expect((await f.billing()).account).toMatchObject({
        pendingRenewal: { current: false, replaced: true },
        voidedRenewalCents: null,
      });
      expect(
        await f.t.run(async (ctx) => (await ctx.db.query("billingAccounts").first())!.syncRetry),
      ).toMatchObject({ attempts: 1 });
      f.fake.state.failPaths = [];
      // Ended meanwhile, Stripe never charges the draft; one already open can still be paid.
      if (ended) monthly.status = "canceled";
      vi.advanceTimersByTime(60_000);
      await f.t.finishInProgressScheduledFunctions();
      expect(draft.status).toBe(ended && path === "/finalize" ? "draft" : "void");
      vi.setSystemTime(OCT);
    }
  });

  it("a resposta perdida do pedido de finalizar não impede a anulação", async () => {
    const { f, customer, draft } = await draftedMonthly();
    await subscribeAgain(f, customer, "annual");
    const stripe = globalThis.fetch;
    let lost = false;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const response = await stripe(input, init);
      if (lost || !String(input).endsWith("/finalize")) return response;
      lost = true;
      throw new TypeError("synthetic lost response");
    });
    await sync(f);
    await sync(f);
    expect(asked(f, draft)).toEqual(cancelled);
    expect(draft.status).toBe("void");
  });

  it.each([
    ["finalizada e cobrada pelo Stripe antes do pedido", "/finalize"],
    ["paga entre finalizar e anular", "/void"],
  ])("%s, o dinheiro fica retido, sem reembolso", async (_, path) => {
    const { f, customer, draft } = await draftedMonthly();
    await subscribeAgain(f, customer, "annual");
    const stripe = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (String(input).endsWith(path)) pay(Object.assign(draft, { attempted: true }));
      return stripe(input, init);
    });
    await sync(f);
    expect(draft.status).toBe("paid");
    expect(await grants(f)).toContainEqual({
      invoiceId: draft.id,
      state: "blocked",
      code: "ANNUAL_TERM_ACTIVE",
    });
    expect(await f.billing()).toMatchObject({
      paymentHeld: true,
      account: { pendingRenewal: null, voidedRenewalCents: null },
    });
    expect(f.fake.state.calls.some((call) => call.path.includes("refund"))).toBe(false);
  });

  it("finalizada pelo Stripe e ainda não tentada, é só anulada", async () => {
    const { f, customer, draft } = await draftedMonthly();
    draft.status = "open";
    await subscribeAgain(f, customer, "annual");
    await sync(f);
    expect(asked(f, draft)).toEqual([["void", null]]);
  });

  it("anual não pago ou retido não cancela nada", async () => {
    for (const fields of [
      { status: "open", amount_paid: 0, attempted: false, status_transitions: {} },
      { amount_paid: 1 },
    ]) {
      vi.setSystemTime(OCT);
      const { f, customer, draft } = await draftedMonthly();
      await subscribeAgain(f, customer, "annual", fields);
      await sync(f);
      expect(asked(f, draft)).toEqual([]);
      expect(draft.status).toBe("draft");
      expect((await f.billing()).account?.pendingRenewal).not.toHaveProperty("replaced");
    }
  });

  it("rascunho avulso, da assinatura nova, da encerrada e de outro cliente ficam", async () => {
    const { f, customer, monthly, draft } = await draftedMonthly();
    const { sub } = await subscribeAgain(f, customer, "annual");
    const unpaid = { status: "draft", attempted: false, amount_paid: 0 };
    const cycle = cycleInvoice(customer, monthly.id, NOV_10);
    const others = [
      { ...cycle, ...unpaid, billing_reason: "manual", parent: null },
      { ...cycle, ...unpaid, amount_due: 0 },
      { ...annualCycleInvoice(customer, sub.id, NOV_10), ...unpaid },
      { ...cycleInvoice("cus_other", monthly.id, NOV_10), ...unpaid },
    ].map((fields) => f.fake.invoice(fields));
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, {
        unsettledInvoices: [draft, others.at(-1)!].map((invoice) => String((invoice as Json).id)),
      });
    });
    await sync(f);
    expect(asked(f, draft)).toEqual(cancelled);
    for (const other of others) expect(asked(f, other)).toEqual([]);

    vi.setSystemTime(OCT);
    const gone = await draftedMonthly();
    gone.monthly.status = "canceled";
    await subscribeAgain(gone.f, gone.customer, "annual");
    await sync(gone.f);
    expect(asked(gone.f, gone.draft)).toEqual([]);
  });
});
