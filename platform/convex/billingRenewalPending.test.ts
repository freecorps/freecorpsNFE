import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { termEndsAt } from "./lib/annualTerms";
import {
  BILLING_ENVIRONMENT,
  DEC_10,
  NOV_10,
  YEARLY_PRICES,
  annualStartInvoice,
  cycleInvoice,
  fixture,
  s,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
  type Json,
} from "../../tests/helpers/billing";

/**
 * At the anniversary Stripe opens the new period and holds its invoice as a draft for about an hour
 * before charging it, cancelled renewal or not (#1415). Synthetic Stripe from
 * `tests/helpers/billing.ts`; the charge after the cancellation was read at Stripe in test mode.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const sync = (f: Fixture) =>
  f.t.action(internal.billing.sync, { organizationId: f.organizationId });
const pending = async (f: Fixture) => (await f.billing()).account?.pendingRenewal;

/** A monthly five minutes past its anniversary, the renewal still a draft. */
async function anniversary() {
  const f = await fixture();
  const { customer } = await startCard(f);
  const monthly = f.fake.subscribe(customer, "intermediate");
  f.fake.invoice(startInvoice(customer, monthly.id, f.organizationId, 14900));
  await sync(f);
  expect(await pending(f)).toBeNull();
  vi.setSystemTime(NOV_10 + 5 * 60_000);
  f.owner = await person(f.t, f.organizationId, "owner", { sessionExpiresAt: DEC_10 });
  monthly.items.data[0]!.current_period_end = s(DEC_10);
  const draft: Json = f.fake.invoice({
    ...cycleInvoice(customer, monthly.id, NOV_10),
    status: "draft",
    attempted: false,
    amount_paid: 0,
  });
  return { f, customer, monthly, draft };
}

describe("mensalidade do novo período ainda por cobrar (#1415)", () => {
  it.each([
    ["em rascunho", "draft"],
    ["finalizada e ainda não tentada", "open"],
  ])("cancelada a renovação com a fatura %s, a conta diz que ela ainda vem", async (_, status) => {
    const { f, monthly, draft } = await anniversary();
    draft.status = status;
    await f.owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "cancel",
    });
    expect(monthly.cancel_at_period_end).toBe(true);
    expect(await f.billing()).toMatchObject({
      plan: null,
      account: {
        openInvoice: null,
        pendingRenewal: { amountDueCents: 14900, current: true },
        subscription: { cancelAtPeriodEnd: true },
      },
    });
  });

  it.each([
    ["paga", { status: "paid", amount_paid: 14900 }, null],
    ["recusada", { status: "open" }, { amountDueCents: 14900, monthly: true }],
  ])("%s, ela deixa de estar por vir", async (_, result, openInvoice) => {
    const { f, draft } = await anniversary();
    await sync(f);
    expect(await pending(f)).toEqual({ id: draft.id, amountDueCents: 14900, current: true });
    Object.assign(draft, { attempted: true, ...result });
    await sync(f);
    const { account } = await f.billing();
    expect(account?.pendingRenewal).toBeNull();
    if (openInvoice) expect(account?.openInvoice).toMatchObject(openInvoice);
    else expect(account?.openInvoice).toBeNull();
  });

  it("pago o anual antes dela, e sem o Stripe cancelá-la ainda, continua dita, como de outra assinatura", async () => {
    const { f, customer, draft } = await anniversary();
    f.fake.state.failPaths = [`/v1/invoices/${String(draft.id)}/finalize`];
    await f.owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "cancel",
    });
    await f.t.mutation(internal.plans.configureAnnual, {
      enabled: true,
      expectedVersion: 1,
      evidence: "synthetic-annual-on",
    });
    f.fake.state.prices.push(...YEARLY_PRICES);
    await f.owner.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier: "intermediate",
      key: "annual-key",
      cycle: "annual",
    });
    const sub = f.fake.subscribe(customer, "intermediate", termEndsAt(Date.now()));
    (sub.items.data[0] as Json).price = YEARLY_PRICES[0];
    f.fake.invoice({
      id: "in_annual_first",
      ...annualStartInvoice(customer, sub.id, f.organizationId),
    });
    await sync(f);
    expect(await f.billing()).toMatchObject({
      annualBlocked: true,
      account: {
        subscription: { id: sub.id },
        pendingRenewal: { amountDueCents: 14900, current: false, replaced: true },
      },
    });
  });

  it("encerrada a assinatura na hora, o rascunho que ficou não é cobrança por vir", async () => {
    const { f, monthly } = await anniversary();
    await sync(f);
    expect(await pending(f)).toMatchObject({ current: true });
    monthly.status = "canceled";
    await sync(f);
    expect(await pending(f)).toBeNull();
  });

  it("rascunho avulso ou sem valor não é cobrança por vir", async () => {
    const { f, customer, monthly, draft } = await anniversary();
    draft.billing_reason = "manual";
    f.fake.invoice({
      ...cycleInvoice(customer, monthly.id, NOV_10),
      status: "draft",
      attempted: false,
      amount_paid: 0,
      amount_due: 0,
    });
    await sync(f);
    expect(await pending(f)).toBeNull();
  });
});
