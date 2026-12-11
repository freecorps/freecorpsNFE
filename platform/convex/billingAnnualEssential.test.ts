import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { annualCardSuite } from "../../tests/helpers/billingAnnualCard";
import {
  OCT,
  s,
  BILLING_ENVIRONMENT,
  useStripeKeys,
  fixture,
  type Fixture,
  code,
} from "../../tests/helpers/billing";

/**
 * The Essencial annual at R$ 500 and its upgrades to the Intermediário and the Grande, one or
 * more per term (#720). Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches
 * Stripe, test mode or live.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

describe("Essencial anual por cartão (#720)", () => {
  const {
    YEAR,
    CUSTOMER,
    invoiceId,
    annualCard,
    annualStart,
    annualRenewal,
    sync,
    terms,
    grants,
    runUntil,
    DAY,
    rescind,
    undoUpgrade,
    switches,
  } = annualCardSuite();
  const END = YEAR;
  /** Mid-February: the 5th term month of a term of 10/10 at 12:00, 8 months left. */
  const FEB = Date.UTC(2027, 1, 15, 12);
  const FEB_10 = Date.UTC(2027, 1, 10, 12);
  const MAR_10 = Date.UTC(2027, 2, 10, 12);
  /** Mid-April: the 7th term month, 6 months left. */
  const APR = Date.UTC(2027, 3, 15, 12);
  const APR_10 = Date.UTC(2027, 3, 10, 12);
  const MAY_10 = Date.UTC(2027, 4, 10, 12);
  type Tier = "intermediate" | "large";

  /** An Essencial annual bought by card on 10/10/2026 at 12:00, active, sale switch on. */
  async function essentialTerm() {
    const f = await fixture();
    await f.t.mutation(internal.plans.configureAnnual, {
      enabled: true,
      expectedVersion: 1,
      evidence: "synthetic-annual-on",
    });
    const sub = await annualCard(f, { tier: "essential" });
    const first = annualStart(f, sub.id, { tier: "essential" });
    await sync(f);
    return { f, sub, first, term: (await terms(f))[0]! };
  }
  const owner = (f: Fixture) => person(f.t, f.organizationId, "owner");
  const upgradeCheckout = async (f: Fixture, tier: Tier, key: string) =>
    (await owner(f)).action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier,
      key,
      cycle: "annual",
      start: "upgrade",
    });
  const sessionAmount = (f: Fixture) =>
    Object.fromEntries(f.fake.sent("/v1/checkout/sessions").at(-1)!.params)[
      "line_items[0][price_data][unit_amount]"
    ];
  /** The invoice Stripe creates after the one-off payment, with the markers of the session. */
  function upgradePaid(f: Fixture, tier: Tier, amount: number, period: number) {
    for (const session of f.fake.state.sessions.values()) session.status = "complete";
    const paidAt = Date.now();
    return f.fake.invoice({
      id: invoiceId(),
      customer: CUSTOMER,
      amount_paid: amount,
      amount_due: amount,
      billing_reason: "manual",
      status_transitions: { paid_at: s(paidAt) },
      metadata: {
        organizationId: f.organizationId,
        kind: "upgrade",
        cycle: "annual",
        tier,
        period: new Date(period).toISOString(),
        grantCents: String(amount),
      },
      lines: {
        data: [
          {
            amount,
            period: { start: s(paidAt), end: s(paidAt) },
            pricing: { type: "price_details", price_details: { price: "price_1OneOff" } },
          },
        ],
      },
    });
  }
  /** Buys the upgrade to `tier` now, through the Checkout, at the price the server charges. */
  async function upgrade(f: Fixture, tier: Tier, amount: number, period: number, key: string) {
    expect(await code(upgradeCheckout(f, tier, key))).toBe("OK");
    expect(sessionAmount(f)).toBe(String(amount));
    const invoice = upgradePaid(f, tier, amount, period);
    await sync(f);
    return invoice;
  }
  const offers = async (f: Fixture) =>
    (
      await (
        await owner(f)
      ).query(api.plans.overview, {
        asOf: Date.now(),
        organizationId: f.organizationId,
        contextKey: "essential-annual",
      })
    ).terms[0]!.upgrades.map((item) => [item.tier, item.amountCents, item.months]);
  const yearly = (price: string) => ({
    "items[0][id]": "si_1",
    "items[0][price]": price,
    proration_behavior: "none",
    billing_cycle_anchor: "unchanged",
  });
  const account = (f: Fixture) => f.t.run((ctx) => ctx.db.query("billingAccounts").first());

  it("a fatura de R$ 500 vira o termo do Essencial e o termo oferece o Intermediário e o Grande pela diferença", async () => {
    const { f, sub, first, term } = await essentialTerm();
    expect(term).toMatchObject({
      tier: "essential",
      paidCents: 50000,
      references: [first.id],
      stripeSubscriptionId: sub.id,
      firstPeriod: OCT,
      endsAt: END,
      state: "active",
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "essential", termId: term._id });
    // The first month: each upgrade covers all 12 months.
    expect(await offers(f)).toEqual([
      ["intermediate", 99000, 12],
      ["large", 449000, 12],
    ]);
    // 8 months left: (R$ 1.490 − R$ 500) × 8/12 and (R$ 4.990 − R$ 500) × 8/12, floored.
    vi.setSystemTime(FEB);
    expect(await offers(f)).toEqual([
      ["intermediate", 66000, 8],
      ["large", 299333, 8],
    ]);
  });

  it("sobe para o Intermediário e, num mês seguinte, para o Grande; cada mudança troca o preço da renovação, que vem no Grande na mesma data", async () => {
    const { f, sub, first, term } = await essentialTerm();
    vi.setSystemTime(FEB);
    const toIntermediate = await upgrade(f, "intermediate", 66000, FEB_10, "essential-to-int");
    expect((await terms(f))[0]).toMatchObject({
      tier: "essential",
      segments: [{ tier: "intermediate", fromPeriod: FEB_10 }],
      paidCents: 50000 + 66000,
      upgrades: [{ fromTier: "essential", tier: "intermediate", fromPeriod: FEB_10 }],
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", endsAt: END });
    expect(switches(f, sub.id)).toEqual([yearly("price_int_year")]);
    // Only the Grande is left, priced from the Intermediário.
    expect(await offers(f)).toEqual([["large", 233333, 8]]);

    vi.setSystemTime(APR);
    const toLarge = await upgrade(f, "large", 175000, APR_10, "int-to-large");
    expect((await terms(f))[0]).toMatchObject({
      _id: term._id,
      tier: "essential",
      endsAt: END,
      segments: [
        { tier: "intermediate", fromPeriod: FEB_10 },
        { tier: "large", fromPeriod: APR_10 },
      ],
      references: [first.id, toIntermediate.id, toLarge.id],
      paidCents: 50000 + 66000 + 175000,
      purchasedAt: OCT,
      upgrades: [
        { fromTier: "essential", tier: "intermediate", fromPeriod: FEB_10, paidCents: 66000 },
        { fromTier: "intermediate", tier: "large", fromPeriod: APR_10, paidCents: 175000 },
      ],
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "large", endsAt: END });
    expect(await offers(f)).toEqual([]);
    expect(switches(f, sub.id)).toEqual([yearly("price_int_year"), yearly("price_large_year")]);
    expect((await grants(f)).map((row) => row.state)).toEqual(["applied", "applied", "applied"]);

    // The renewal at the anchor is a Grande term, from the same date.
    vi.setSystemTime(END + 3600_000);
    const renewal = f.fake.invoice(
      annualRenewal(sub.id, END, { amount: 499000, price: "price_large_year" }),
    );
    await sync(f);
    expect((await terms(f)).find((row) => row.references[0] === renewal.id)).toMatchObject({
      tier: "large",
      firstPeriod: END,
      anchor: OCT,
      state: "active",
    });
  });

  it("duas mudanças no mesmo mês somam o preço do Grande direto, e desfeitas em 7 dias voltam uma a uma até o Essencial", async () => {
    const { f, sub, term } = await essentialTerm();
    vi.setSystemTime(FEB);
    const toIntermediate = await upgrade(f, "intermediate", 66000, FEB_10, "essential-to-int");
    vi.setSystemTime(FEB + DAY);
    // R$ 660 + R$ 2.333,33 = R$ 2.993,33, the Essencial to Grande over the same 8 months.
    const toLarge = await upgrade(f, "large", 233333, FEB_10, "int-to-large");
    expect((await terms(f))[0]).toMatchObject({
      tier: "essential",
      segments: [{ tier: "large", fromPeriod: FEB_10 }],
      paidCents: 50000 + 299333,
      upgrades: [
        { fromTier: "essential", tier: "intermediate", fromPeriod: FEB_10 },
        { fromTier: "intermediate", tier: "large", fromPeriod: FEB_10 },
      ],
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "large" });

    // "Desfazer upgrade" takes back the last one, then the one before, each in its own 7 days.
    vi.setSystemTime(FEB + 3 * DAY);
    expect(await undoUpgrade(f, term._id, "undo-large")).toEqual({
      reference: toLarge.id,
      refundCents: 233333,
      tier: "intermediate",
    });
    expect((await terms(f))[0]).toMatchObject({
      segments: [{ tier: "intermediate", fromPeriod: FEB_10 }],
      paidCents: 50000 + 66000,
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate" });
    expect(await undoUpgrade(f, term._id, "undo-int")).toEqual({
      reference: toIntermediate.id,
      refundCents: 66000,
      tier: "essential",
    });
    expect((await terms(f))[0]).toMatchObject({
      tier: "essential",
      segments: [],
      upgrades: [],
      paidCents: 50000,
      undoneUpgrades: [
        { reference: toLarge.id, refundCents: 233333, via: "undo" },
        { reference: toIntermediate.id, refundCents: 66000, via: "undo" },
      ],
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "essential", endsAt: END });
    expect(await account(f)).toMatchObject({ renewalTier: "essential" });
    // Both withdrawn before the reconciliation ran: it still moves the subscription from the
    // Grande straight down to the Essencial yearly price, once.
    await runUntil(f, Date.now());
    await sync(f);
    expect(switches(f, sub.id)).toEqual([
      yearly("price_int_year"),
      yearly("price_large_year"),
      yearly("price_essential_year"),
    ]);
    // The renewal is an Essencial again, and nothing is flagged for a person.
    vi.setSystemTime(END + 3600_000);
    const renewal = f.fake.invoice(
      annualRenewal(sub.id, END, { amount: 50000, price: "price_essential_year" }),
    );
    await sync(f);
    expect((await terms(f)).find((row) => row.references[0] === renewal.id)).toMatchObject({
      tier: "essential",
      state: "active",
    });
    expect((await grants(f)).find((row) => row.invoiceId === renewal.id)).toMatchObject({
      state: "applied",
    });
  });

  it("o mesmo upgrade não é vendido duas vezes, nem um abaixo do plano do mês", async () => {
    const { f } = await essentialTerm();
    vi.setSystemTime(FEB);
    await upgrade(f, "large", 299333, FEB_10, "essential-to-large");
    expect(await offers(f)).toEqual([]);
    for (const tier of ["intermediate", "large"] as const)
      expect(await code(upgradeCheckout(f, tier, `again-${tier}`))).toBe("PLAN_UNAVAILABLE");
    // A second payment for an upgrade already applied waits for a person.
    upgradePaid(f, "intermediate", 66000, FEB_10);
    await sync(f);
    expect((await grants(f)).at(-1)).toMatchObject({
      state: "blocked",
      code: "DUPLICATE_PAYMENT",
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "large" });
  });

  it("a rescisão devolve inteiro o upgrade ainda nos 7 dias e cobra os meses usados pelo plano de cada um", async () => {
    const { f, term } = await essentialTerm();
    vi.setSystemTime(FEB);
    await upgrade(f, "intermediate", 66000, FEB_10, "essential-to-int");
    vi.setSystemTime(APR);
    const toLarge = await upgrade(f, "large", 175000, APR_10, "int-to-large");
    vi.setSystemTime(APR + 2 * DAY);
    // 7 months used: 4 of Essencial (R$ 50) and 3 of Intermediário (R$ 149) = R$ 647, from
    // R$ 500 + R$ 660 paid. The Grande, paid 2 days ago, goes back whole on its own.
    expect(await rescind(f, term._id)).toEqual([
      {
        termId: term._id,
        withdrawal: false,
        usedMonths: 7,
        refundCents: 50000 + 66000 - (4 * 5000 + 3 * 14900),
        accessEndsAt: MAY_10,
      },
    ]);
    expect((await terms(f))[0]).toMatchObject({
      state: "rescinded",
      segments: [{ tier: "intermediate", fromPeriod: FEB_10 }],
      paidCents: 116000,
      undoneUpgrades: [{ reference: toLarge.id, refundCents: 175000, via: "rescission" }],
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", endsAt: MAY_10 });
  });

  it("na rescisão, todos os upgrades ainda nos 7 dias voltam inteiros, do último ao primeiro", async () => {
    const { f, term } = await essentialTerm();
    vi.setSystemTime(FEB);
    const toIntermediate = await upgrade(f, "intermediate", 66000, FEB_10, "essential-to-int");
    vi.setSystemTime(FEB + DAY);
    const toLarge = await upgrade(f, "large", 233333, FEB_10, "int-to-large");
    vi.setSystemTime(FEB + 3 * DAY);
    // 5 months used, all of Essencial: R$ 500 − 5 × R$ 50.
    expect(await rescind(f, term._id)).toEqual([
      {
        termId: term._id,
        withdrawal: false,
        usedMonths: 5,
        refundCents: 25000,
        accessEndsAt: MAR_10,
      },
    ]);
    expect((await terms(f))[0]).toMatchObject({
      tier: "essential",
      segments: [],
      upgrades: [],
      paidCents: 50000,
      undoneUpgrades: [
        { reference: toLarge.id, refundCents: 233333, via: "rescission" },
        { reference: toIntermediate.id, refundCents: 66000, via: "rescission" },
      ],
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "essential", endsAt: MAR_10 });
    // Each withdrawn upgrade is refunded on its own reference.
    expect(
      await f.t.mutation(internal.plans.recordTermRefund, {
        termId: term._id,
        upgradeReference: toIntermediate.id,
        amountCents: 66000,
        reference: "re_essential_int_refund",
        actor: "operador-sintetico",
      }),
    ).toEqual({ refundCents: 66000, refundedCents: 66000 });
  });
});
