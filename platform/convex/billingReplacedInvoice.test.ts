import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { termEndsAt } from "./lib/annualTerms";
import {
  BILLING_ENVIRONMENT,
  NOV_10,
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

  it("só a fatura recusada da mensal: rascunho, sem tentativa, avulsa, da anual e de outro cliente ficam", async () => {
    const { f, customer, monthly, refused } = await refusedMonthly();
    const { sub } = payAnnual(f, customer);
    const cycle = cycleInvoice(customer, monthly.id, NOV_10);
    const open = { status: "open", amount_paid: 0 };
    const others: Json[] = [
      { ...cycle, ...open, status: "draft", attempted: false },
      { ...cycle, ...open, attempted: false },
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
