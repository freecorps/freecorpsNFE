import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { activateCatalogPlan } from "./lib/planCore";
import { CREATING_TTL, PROCESSING_TTL, conferenceOf } from "./lib/billingCore";
import {
  OCT,
  NOV,
  NOV_10,
  DEC_10,
  JAN_10,
  WEBHOOK_SECRET,
  SECRET_KEY,
  YEARLY_PRICES,
  s,
  BILLING_ENVIRONMENT,
  useStripeKeys,
  type Json,
  fakeStripe,
  startInvoice,
  cycleInvoice,
  fixture,
  code,
  refusal,
  sign,
  deliver,
  processEvents,
  serverNow,
  startCard,
  beforeStripeCall,
  holdNextAnswer,
  holdNextSubscriptionList,
  type Fixture,
} from "../../tests/helpers/billing";
import { chunked } from "../../tests/helpers/http";
import { MAX_EVENT_BYTES } from "./lib/stripeValues";

/**
 * Card subscriptions through Stripe (#556): the card portal, permissions and isolation,
 * and the life cycle of a monthly subscription from Checkout to cancellation.
 * Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches Stripe, test mode or live.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

describe("portal de cartão e faturas", () => {
  it("abre para gestores usando o cliente da organização e a configuração conferida", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const admin = await person(f.t, f.organizationId, "admin");
    for (const manager of [f.owner, admin])
      expect(
        await manager.action(api.billing.portal, { organizationId: f.organizationId }),
      ).toEqual({
        url: "https://billing.stripe.com/p/session/synthetic",
      });
    for (const call of f.fake.sent("/v1/billing_portal/sessions")) {
      expect(call.params.get("customer")).toBe(customer);
      expect(call.params.get("expand[0]")).toBe("configuration");
    }
  });

  it("limita cada gestor a cinco aberturas por minuto, sem afetar outro gestor", async () => {
    const f = await fixture();
    await startCard(f);
    const admin = await person(f.t, f.organizationId, "admin");
    const open = (manager: typeof admin) =>
      code(manager.action(api.billing.portal, { organizationId: f.organizationId }));
    for (let i = 0; i < 5; i++) expect(await open(f.owner)).toBe("OK");
    expect(await open(f.owner)).toBe("RATE_LIMITED");
    // The refused call never reaches Stripe.
    expect(f.fake.sent("/v1/billing_portal/sessions")).toHaveLength(5);
    expect(await open(admin)).toBe("OK");
    // Abandoning and changing the renewal have budgets of their own, per person.
    for (let i = 0; i < 5; i++)
      expect(
        await code(
          f.owner.action(api.billing.abandonCheckout, { organizationId: f.organizationId }),
        ),
      ).toBe("OK");
    expect(
      await code(f.owner.action(api.billing.abandonCheckout, { organizationId: f.organizationId })),
    ).toBe("RATE_LIMITED");
  });

  it("limita checkout e mudança de renovação por gestor, cada um no próprio orçamento", async () => {
    const f = await fixture();
    const start = () =>
      code(
        f.owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "intermediate",
          key: "limit-checkout-key",
        }),
      );
    // The same intention answers the open session; each call still spends the budget.
    for (let i = 0; i < 5; i++) expect(await start()).toBe("OK");
    expect(await start()).toBe("RATE_LIMITED");
    expect(f.fake.sent("/v1/checkout/sessions")).toHaveLength(1);
    const g = await fixture();
    const { customer } = await startCard(g);
    const sub = g.fake.subscribe(customer, "intermediate");
    g.fake.invoice(startInvoice(customer, sub.id, g.organizationId, 14900));
    await deliver(g, { type: "invoice.paid", data: { object: { id: "in_1", customer } } });
    await processEvents(g);
    const change = (value: "cancel" | "resume") =>
      code(
        g.owner.action(api.billing.changeRenewal, {
          organizationId: g.organizationId,
          change: value,
        }),
      );
    for (let i = 0; i < 5; i++)
      expect(await change(i % 2 ? "resume" : "cancel")).not.toBe("RATE_LIMITED");
    const sent = g.fake.state.calls.length;
    expect(await change("cancel")).toBe("RATE_LIMITED");
    // The refusal comes before any call to Stripe.
    expect(g.fake.state.calls).toHaveLength(sent);
  });

  it.each([
    ["subscription_cancel", true],
    ["invoice_history", false],
  ] as const)("recusa o portal com %s = %s", async (feature, enabled) => {
    const f = await fixture();
    await startCard(f);
    const features = f.fake.state.portalConfiguration.features as Json;
    features[feature] = { enabled };
    expect(
      await code(f.owner.action(api.billing.portal, { organizationId: f.organizationId })),
    ).toBe("BILLING_UNAVAILABLE");
  });

  it("recusa configuração inativa ou de outro ambiente", async () => {
    const f = await fixture();
    await startCard(f);
    Object.assign(f.fake.state.portalConfiguration, { livemode: true });
    expect(
      await code(f.owner.action(api.billing.portal, { organizationId: f.organizationId })),
    ).toBe("BILLING_UNAVAILABLE");
  });

  it("não abre sessão para pessoas sem acesso à organização ou sem gestão", async () => {
    const f = await fixture();
    await startCard(f);
    const args = { organizationId: f.organizationId };
    const viewer = await person(f.t, f.organizationId, "viewer");
    expect(await code(viewer.action(api.billing.portal, args))).toBe("ACCESS_DENIED");
    expect(await code(f.t.action(api.billing.portal, args))).toBe("UNAUTHENTICATED");
    const other = await f.org("Outra organização");
    expect(await code(f.owner.action(api.billing.portal, { organizationId: other }))).toBe(
      "ACCESS_DENIED",
    );
    expect(f.fake.sent("/v1/billing_portal/sessions")).toHaveLength(0);
  });
});

describe("respostas inconsistentes do portal", () => {
  it("não entrega a sessão de outro cliente", async () => {
    const f = await fixture();
    await startCard(f);
    f.fake.state.portalSessionOverrides = { customer: "cus_other" };
    expect(
      await code(f.owner.action(api.billing.portal, { organizationId: f.organizationId })),
    ).toBe("BILLING_UNAVAILABLE");
  });

  it("não entrega sessão com URL insegura", async () => {
    const f = await fixture();
    await startCard(f);
    f.fake.state.portalSessionOverrides = { url: "http://billing.stripe.com/unsafe" };
    expect(
      await code(f.owner.action(api.billing.portal, { organizationId: f.organizationId })),
    ).toBe("BILLING_UNAVAILABLE");
  });
});

describe("cartão sem configuração", () => {
  it("billing:overview responde sem o cartão configurado", async () => {
    const f = await fixture();
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
    expect(await f.billing()).toMatchObject({ card: false, account: null, checkout: null });
  });

  it("billing:overview diz se o catálogo de planos está ligado, com ou sem cartão (#761)", async () => {
    const f = await fixture();
    expect(await f.billing()).toMatchObject({ card: true, catalog: true });
    await f.t.run(async (ctx) => {
      const settings = await ctx.db.query("platformPlanSettings").first();
      await ctx.db.patch("platformPlanSettings", settings!._id, { enabled: false });
    });
    expect(await f.billing()).toMatchObject({ card: true, catalog: false });
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
    expect(await f.billing()).toMatchObject({ card: false, catalog: false });
  });
});

describe("permissões e isolamento", () => {
  it("recusa papel sem gestão, sessão ausente, outra organização e cobrança desligada", async () => {
    const f = await fixture();
    const viewer = await person(f.t, f.organizationId, "viewer");
    const operator = await person(f.t, f.organizationId, "operator");
    const args = {
      organizationId: f.organizationId,
      tier: "intermediate" as const,
      key: "denied-key-1",
    };
    expect(
      await code(
        viewer.query(api.billing.overview, { asOf: Date.now(), organizationId: f.organizationId }),
      ),
    ).toBe("ACCESS_DENIED");
    expect(await code(viewer.action(api.billing.checkout, args))).toBe("ACCESS_DENIED");
    expect(await code(operator.action(api.billing.checkout, args))).toBe("ACCESS_DENIED");
    expect(
      await code(
        operator.action(api.billing.changeRenewal, {
          organizationId: f.organizationId,
          change: "cancel",
        }),
      ),
    ).toBe("ACCESS_DENIED");
    expect(
      await code(operator.action(api.billing.portal, { organizationId: f.organizationId })),
    ).toBe("ACCESS_DENIED");
    expect(await code(f.t.action(api.billing.checkout, args))).toBe("UNAUTHENTICATED");
    const other = await f.org("Outra organização");
    expect(
      await code(f.owner.action(api.billing.checkout, { ...args, organizationId: other })),
    ).toBe("ACCESS_DENIED");
    expect(
      await code(f.owner.query(api.billing.overview, { asOf: Date.now(), organizationId: other })),
    ).toBe("ACCESS_DENIED");
    expect(f.fake.state.calls).toEqual([]);
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
    expect(await code(f.owner.action(api.billing.checkout, args))).toBe("BILLING_DISABLED");
    expect(await f.billing()).toMatchObject({ card: false });
    expect(
      (await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1" } } })).status,
    ).toBe(404);
  });

  it("um evento de outro cliente ou de outro modo nunca mexe no plano", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate", NOV);
    // Invoice of this customer claiming another organization: blocked, never granted.
    f.fake.invoice({ ...startInvoice(customer, sub.id, "j57other", 14900) });
    expect(
      await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1", customer } } }),
    ).toEqual({ status: 200, code: "RECEIVED" });
    expect(
      await deliver(f, {
        type: "invoice.paid",
        livemode: true,
        data: { object: { id: "in_1", customer } },
      }),
    ).toEqual({ status: 200, code: "RECEIVED" });
    expect(
      await deliver(f, {
        type: "invoice.paid",
        data: { object: { id: "in_9", customer: "cus_stranger" } },
      }),
    ).toEqual({ status: 200, code: "RECEIVED" });
    await processEvents(f);
    expect(await f.plan()).toBeNull();
    const events = await f.t.run((ctx) => ctx.db.query("billingEvents").collect());
    expect(events.map((e) => [e.state, e.code ?? null])).toEqual([
      ["processed", null],
      ["ignored", "LIVEMODE_MISMATCH"],
      ["ignored", "UNKNOWN_CUSTOMER"],
    ]);
    expect(await f.t.run((ctx) => ctx.db.query("billingGrants").collect())).toMatchObject([
      { state: "blocked", code: "ORGANIZATION_MISMATCH" },
    ]);
    expect((await f.billing()).reviews).toMatchObject([
      { source: "grant", code: "ORGANIZATION_MISMATCH" },
    ]);
  });

  it("recusa assinatura de outro segredo, vencida ou ausente sem registrar nada", async () => {
    const f = await fixture();
    const event = { type: "invoice.paid", data: { object: { id: "in_1" } } };
    // Each signature covers the exact body sent, so only the secret or the time is wrong.
    expect(await deliver(f, event, (body) => sign(body, "whsec_outro_segredo_sint"))).toEqual({
      status: 400,
      code: "SIGNATURE_INVALID",
    });
    expect(
      await deliver(f, event, (body) => sign(body, WEBHOOK_SECRET, s(Date.now()) - 3600)),
    ).toEqual({ status: 400, code: "SIGNATURE_EXPIRED" });
    expect(await deliver(f, event, "")).toEqual({ status: 400, code: "SIGNATURE_MISSING" });
    expect(await f.t.run((ctx) => ctx.db.query("billingEvents").collect())).toEqual([]);
  });

  it("recusa corpo acima do limite sem tamanho declarado, mesmo assinado, sem registrar nada", async () => {
    const f = await fixture();
    const pulled = { bytes: 0 };
    const post = async (body: string) => {
      pulled.bytes = 0;
      const response = await f.t.fetch("/v1/billing/stripe/events", {
        method: "POST",
        headers: { "stripe-signature": sign(body) },
        body: chunked(body, pulled),
        duplex: "half",
      } as RequestInit);
      return { status: response.status, code: ((await response.json()) as { code: string }).code };
    };
    const event = { type: "invoice.paid", data: { object: { id: "in_1" } } };
    const big = JSON.stringify({
      id: "evt_big",
      livemode: false,
      ...event,
      pad: "x".repeat(4 * MAX_EVENT_BYTES),
    });
    expect(await post(big)).toEqual({ status: 413, code: "EVENT_TOO_LARGE" });
    // Reading stops at the cap; the rest of the body is never pulled.
    expect(pulled.bytes).toBeLessThan(MAX_EVENT_BYTES + 2 * 65_536);
    expect(await f.t.run((ctx) => ctx.db.query("billingEvents").collect())).toEqual([]);
    // The same path still takes a small event sent in chunks.
    const small = JSON.stringify({ id: "evt_small", livemode: false, ...event });
    expect(await post(small)).toEqual({ status: 200, code: "RECEIVED" });
  });
});

describe("ciclo da assinatura", () => {
  it("recupera resposta perdida na criação da sessão sem duplicar a sessão", async () => {
    const f = await fixture();
    const args = {
      organizationId: f.organizationId,
      tier: "intermediate" as const,
      key: "retry-monthly",
    };
    f.fake.state.loseResponseOnce = "/v1/checkout/sessions";
    expect(await code(f.owner.action(api.billing.checkout, args))).toBe("BILLING_UNAVAILABLE");
    expect(await f.t.run((ctx) => ctx.db.query("billingCheckouts").first())).toMatchObject({
      state: "creating",
    });
    const result = await f.owner.action(api.billing.checkout, args);
    expect(result.url).toContain("checkout.stripe.com");
    expect(f.fake.state.sessions.size).toBe(1);
    const calls = f.fake.sent("/v1/checkout/sessions");
    expect(new Set(calls.map((call) => call.key)).size).toBe(1);
    expect(new Set(calls.map((call) => call.params.toString())).size).toBe(1);
    expect(await f.plan()).toBeNull();
  });

  it("o Stripe simulado recusa a combinação original da #668", async () => {
    fakeStripe();
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { "stripe-version": "2025-03-31.basil" },
      body: new URLSearchParams({
        "subscription_data[proration_behavior]": "none",
        "line_items[1][price_data][unit_amount]": "14900",
      }).toString(),
    });
    expect(response.status).toBe(400);
  });

  it("com a etapa de contratação, o Stripe volta a ela com o plano mensal pago", async () => {
    const f = await fixture();
    await f.owner.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier: "intermediate",
      key: "contratar-mensal",
      back: "contratar",
    });
    const [created] = f.fake.sent("/v1/checkout/sessions");
    expect(created!.params.get("success_url")).toMatch(
      /\/app\/[^/]+\/contratar\?plano=intermediario&ciclo=mensal&cobranca=retorno$/,
    );
    expect(created!.params.get("cancel_url")).toMatch(
      /\/contratar\?plano=intermediario&ciclo=mensal&cobranca=cancelado$/,
    );
  });

  it("contrata pelo Checkout, só ativa com a fatura paga e não repete o efeito", async () => {
    const f = await fixture();
    const { url, customer } = await startCard(f);
    const [customerRequest] = f.fake.sent("/v1/customers");
    expect(customerRequest?.params.get("preferred_locales[0]")).toBe("pt-BR");
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const [created] = f.fake.sent("/v1/checkout/sessions");
    // ADR 0012, slice 2a: the recurring price alone, charged at the signing, which Stripe takes
    // as the anchor. No anchor on the 1st, one-off item, coupon or proration; the marks carry no
    // period, since the month starts when it is paid. The link lasts a day.
    expect(Object.fromEntries(created!.params)).toEqual({
      mode: "subscription",
      customer,
      client_reference_id: f.organizationId,
      locale: "pt-BR",
      "payment_method_types[0]": "card",
      success_url: expect.stringContaining("cobranca=retorno"),
      cancel_url: expect.stringContaining("cobranca=cancelado"),
      expires_at: String(s(OCT + 24 * 3600_000)),
      "line_items[0][price]": "price_int",
      "line_items[0][quantity]": "1",
      "metadata[organizationId]": f.organizationId,
      "metadata[kind]": "start",
      "metadata[tier]": "intermediate",
      "metadata[grantCents]": "14900",
      "subscription_data[metadata][organizationId]": f.organizationId,
      "subscription_data[metadata][kind]": "start",
      "subscription_data[metadata][tier]": "intermediate",
      "subscription_data[metadata][grantCents]": "14900",
    });
    expect(f.fake.state.calls.some((call) => call.path === "/v1/coupons")).toBe(false);
    // Same intention after an uncertain answer: same session, one Stripe creation.
    expect(
      await f.owner.action(api.billing.checkout, {
        organizationId: f.organizationId,
        tier: "intermediate",
        key: "start-intermediate-key",
      }),
    ).toEqual({ url });
    expect(f.fake.sent("/v1/checkout/sessions")).toHaveLength(1);
    expect(
      await code(
        f.owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "large",
          key: "second-checkout",
        }),
      ),
    ).toBe("CHECKOUT_PENDING");
    // The browser coming back proves nothing.
    await f.owner.action(api.billing.refresh, { organizationId: f.organizationId });
    expect(await f.plan()).toBeNull();
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    f.fake.state.sessions.get(
      `cs_${(await f.t.run((ctx) => ctx.db.query("billingCheckouts").first()))!._id}`,
    )!.status = "complete";
    const event = { type: "invoice.paid", data: { object: { id: "in_1", customer } } };
    const body = JSON.stringify({ id: "evt_dup", livemode: false, ...event });
    for (let i = 0; i < 2; i++)
      expect(
        (
          await f.t.fetch("/v1/billing/stripe/events", {
            method: "POST",
            headers: { "stripe-signature": sign(body) },
            body,
          })
        ).status,
      ).toBe(200);
    await processEvents(f);
    await f.owner.action(api.billing.refresh, { organizationId: f.organizationId });
    // From the signing, 10/10 at 12:00 UTC, to the same day and time next month, with that anchor.
    // The plan itself starts when the payment is read, the server's instant right after the signing.
    expect(await f.plan()).toMatchObject({
      catalogTier: "intermediate",
      startsAt: await serverNow(f),
      endsAt: NOV_10,
      periodAnchor: OCT,
      version: 1,
    });
    expect(await f.t.run((ctx) => ctx.db.query("billingEvents").collect())).toHaveLength(1);
    expect(await f.t.run((ctx) => ctx.db.query("billingGrants").collect())).toMatchObject([
      { state: "applied", invoiceId: "in_1", period: "2026-10-10T12:00:00.000Z" },
    ]);
    expect(await f.billing()).toMatchObject({
      checkout: null,
      account: {
        renewalTier: "intermediate",
        subscription: { tier: "intermediate", periodEnd: NOV_10, cancelAtPeriodEnd: false },
      },
    });
  });

  it("renova no aniversário, ignora fatura antiga atrasada, e sem carência vence até o pagamento ser recuperado", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    vi.setSystemTime(NOV_10 + 3600_000);
    f.fake.invoice(cycleInvoice(customer, sub.id, NOV_10));
    (sub.items.data[0] as Json).current_period_end = s(DEC_10);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ endsAt: DEC_10, periodAnchor: OCT, version: 2 });
    // A late, repeated event for October's invoice changes nothing.
    await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1", customer } } });
    await processEvents(f);
    expect(await f.plan()).toMatchObject({ endsAt: DEC_10, version: 2 });
    // December's charge is declined: the plan ends with the month paid, the documents stay.
    vi.setSystemTime(DEC_10 + 3600_000);
    const declined = f.fake.invoice(
      cycleInvoice(customer, sub.id, DEC_10, {
        status: "open",
        amount_paid: 0,
        hosted_invoice_url: "https://invoice.stripe.com/i/synthetic",
      }),
    );
    sub.status = "past_due";
    await deliver(f, {
      type: "invoice.payment_failed",
      data: { object: { id: declined.id, customer } },
    });
    await processEvents(f);
    expect(await f.plan()).toMatchObject({ endsAt: DEC_10 });
    // Months later the console session has expired; read the account directly.
    const account = () => f.t.run((ctx) => ctx.db.query("billingAccounts").first());
    expect(await account()).toMatchObject({
      subscription: { status: "past_due" },
      openInvoice: {
        id: declined.id,
        amountDueCents: 14900,
        url: "https://invoice.stripe.com/i/synthetic",
      },
    });
    // Recovered 4 days later: the whole month, still on the anchor's anniversaries.
    vi.setSystemTime(DEC_10 + 4 * 86400_000);
    Object.assign(declined, { status: "paid", amount_paid: 14900 });
    sub.status = "active";
    (sub.items.data[0] as Json).current_period_end = s(JAN_10);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ endsAt: JAN_10, periodAnchor: OCT, version: 3 });
    expect((await account())?.openInvoice).toBeUndefined();
  });

  it("fechada a janela de admissão, quem já tem o plano renova; plano novo e upgrade são recusados (#549)", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", endsAt: NOV_10 });
    // The window closes before the renewal on the anniversary.
    await f.t.run(async (ctx) => {
      const settings = await ctx.db.query("platformPlanSettings").first();
      await ctx.db.patch("platformPlanSettings", settings!._id, { admissionsUntil: NOV - 1 });
    });
    vi.setSystemTime(NOV_10 + 3600_000);
    f.fake.invoice(cycleInvoice(customer, sub.id, NOV_10));
    (sub.items.data[0] as Json).current_period_end = s(DEC_10);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({
      catalogTier: "intermediate",
      endsAt: DEC_10,
      version: 2,
    });
    expect(
      (await f.t.run((ctx) => ctx.db.query("billingGrants").collect())).map((g) => g.state),
    ).toEqual(["applied", "applied"]);
    // Sessions from October have expired; fresh owners act in November.
    const owner = await person(f.t, f.organizationId, "owner");
    const other = await f.org("Outra organização");
    const otherOwner = await person(f.t, other, "owner");
    // An upgrade reserves more stock: it waits for a new window.
    expect(
      await code(
        owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "large",
          key: "upgrade-after-window",
        }),
      ),
    ).toBe("PLAN_UNAVAILABLE");
    // So does the first plan of another organization.
    expect(
      await code(
        otherOwner.action(api.billing.checkout, {
          organizationId: other,
          tier: "intermediate",
          key: "start-after-window",
        }),
      ),
    ).toBe("PLAN_UNAVAILABLE");
  });

  it("upgrade cobra a diferença integral, downgrade e cancelamento valem só na renovação", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    // Mid-period: the full difference now, for the same period, which keeps its anchor and end.
    vi.setSystemTime(Date.UTC(2026, 9, 25, 9));
    const owner = await person(f.t, f.organizationId, "owner");
    await owner.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier: "large",
      key: "upgrade-large-1",
    });
    const upgrade = f.fake.sent("/v1/checkout/sessions").at(-1)!;
    expect(Object.fromEntries(upgrade.params)).toMatchObject({
      mode: "payment",
      "line_items[0][price_data][unit_amount]": "35000",
      "invoice_creation[enabled]": "true",
      "invoice_creation[invoice_data][metadata][kind]": "upgrade",
      "invoice_creation[invoice_data][metadata][period]": "2026-10-10T12:00:00.000Z",
      expires_at: String(s(Date.UTC(2026, 9, 26, 9))),
    });
    expect(
      (
        await owner.query(api.billing.overview, {
          asOf: Date.now(),
          organizationId: f.organizationId,
        })
      ).checkout,
    ).toMatchObject({
      kind: "upgrade",
      periodStartsAt: OCT,
      grantCents: 35000,
    });
    f.fake.invoice({
      customer,
      amount_paid: 35000,
      amount_due: 35000,
      billing_reason: "manual",
      metadata: {
        organizationId: f.organizationId,
        kind: "upgrade",
        tier: "large",
        period: "2026-10-10T12:00:00.000Z",
        grantCents: "35000",
      },
    });
    for (const session of f.fake.state.sessions.values()) session.status = "complete";
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({
      catalogTier: "large",
      endsAt: NOV_10,
      periodAnchor: OCT,
      version: 2,
    });
    // The subscription now renews at Grande, without proration, on the same anniversary.
    expect(Object.fromEntries(f.fake.sent("/v1/subscriptions/sub_1").at(-1)!.params)).toEqual({
      "items[0][id]": "si_1",
      "items[0][price]": "price_large",
      proration_behavior: "none",
      billing_cycle_anchor: "unchanged",
    });
    // Downgrade: next renewal at Intermediário, the period paid keeps Grande.
    expect(
      await code(
        owner.action(api.billing.changeRenewal, {
          organizationId: f.organizationId,
          change: "large",
        }),
      ),
    ).toBe("PLAN_UNAVAILABLE");
    await owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "intermediate",
    });
    expect((sub.items.data[0] as Json).price).toBe("price_int");
    expect(await f.plan()).toMatchObject({ catalogTier: "large", version: 2 });
    // Back to the plan in force undoes the scheduled downgrade (#402): no charge, the renewal
    // returns to Grande's price, without proration.
    expect(
      await code(
        owner.action(api.billing.changeRenewal, {
          organizationId: f.organizationId,
          change: "intermediate",
        }),
      ),
    ).toBe("PLAN_UNAVAILABLE");
    await owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "large",
    });
    expect((sub.items.data[0] as Json).price).toBe("price_large");
    expect(Object.fromEntries(f.fake.sent("/v1/subscriptions/sub_1").at(-1)!.params)).toEqual({
      "items[0][id]": "si_1",
      "items[0][price]": "price_large",
      proration_behavior: "none",
      billing_cycle_anchor: "unchanged",
    });
    expect(f.fake.sent("/v1/checkout/sessions")).toHaveLength(2);
    expect(await f.plan()).toMatchObject({ catalogTier: "large", version: 2 });
    expect(
      (
        await owner.query(api.billing.overview, {
          asOf: Date.now(),
          organizationId: f.organizationId,
        })
      ).account?.renewalTier,
    ).toBe("large");
    await owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "intermediate",
    });
    expect((sub.items.data[0] as Json).price).toBe("price_int");
    // Cancel: no renewal, the paid period stays.
    await owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "cancel",
    });
    expect(sub.cancel_at_period_end).toBe(true);
    expect(await f.plan()).toMatchObject({ catalogTier: "large", endsAt: NOV_10 });
    expect(
      (
        await owner.query(api.billing.overview, {
          asOf: Date.now(),
          organizationId: f.organizationId,
        })
      ).account?.subscription?.cancelAtPeriodEnd,
    ).toBe(true);
    // One paid plan at a time: a new subscription beside the card plan in force waits for its
    // end, with the date; the renewal is "Retomar renovação".
    expect(
      await refusal(
        owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "intermediate",
          key: "start-while-cancelling",
        }),
      ),
    ).toEqual({ code: "PLAN_UNAVAILABLE", availableAt: NOV_10 });
    await owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "resume",
    });
    expect(sub.cancel_at_period_end).toBe(false);
    // Renewed at Intermediário, Grande is no longer the plan in force: it is an upgrade again.
    vi.setSystemTime(NOV_10 + 3600_000);
    f.fake.invoice(cycleInvoice(customer, sub.id, NOV_10));
    (sub.items.data[0] as Json).current_period_end = s(DEC_10);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", endsAt: DEC_10 });
    const renewed = await person(f.t, f.organizationId, "owner");
    expect(
      await code(
        renewed.action(api.billing.changeRenewal, {
          organizationId: f.organizationId,
          change: "large",
        }),
      ),
    ).toBe("PLAN_UNAVAILABLE");
  });

  it("o upgrade fecha 45 minutos antes do aniversário e reabre depois da renovação", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    const upgrade = (key: string, owner = f.owner) =>
      owner.action(api.billing.checkout, { organizationId: f.organizationId, tier: "large", key });
    // Just before the margin, the session expires before the period ends.
    vi.setSystemTime(NOV_10 - 46 * 60_000);
    const late = await person(f.t, f.organizationId, "owner");
    await upgrade("upgrade-before-the-end", late);
    expect(f.fake.sent("/v1/checkout/sessions").at(-1)!.params.get("expires_at")).toBe(
      String(s(NOV_10 - 5 * 60_000)),
    );
    await late.action(api.billing.abandonCheckout, { organizationId: f.organizationId });
    // Inside the margin, nothing more reaches Stripe until the anniversary.
    vi.setSystemTime(NOV_10 - 44 * 60_000);
    expect(await refusal(upgrade("upgrade-at-the-end", late))).toEqual({
      code: "PERIOD_CLOSING",
      availableAt: NOV_10,
    });
    expect(f.fake.sent("/v1/checkout/sessions")).toHaveLength(2);
    // A difference paid after the period turned no longer matches it: a person looks.
    vi.setSystemTime(NOV_10 + 3600_000);
    f.fake.invoice(cycleInvoice(customer, sub.id, NOV_10));
    f.fake.invoice({
      customer,
      amount_paid: 35000,
      amount_due: 35000,
      billing_reason: "manual",
      metadata: {
        organizationId: f.organizationId,
        kind: "upgrade",
        tier: "large",
        period: "2026-10-10T12:00:00.000Z",
        grantCents: "35000",
      },
    });
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", endsAt: DEC_10 });
    expect(
      (await f.t.run((ctx) => ctx.db.query("billingGrants").collect())).map((grant) => [
        grant.state,
        grant.code ?? null,
        grant.period,
      ]),
    ).toEqual([
      ["applied", null, "2026-10-10T12:00:00.000Z"],
      ["applied", null, "2026-11-10T12:00:00.000Z"],
      ["blocked", "LATE_PAYMENT", "2026-10-10T12:00:00.000Z"],
    ]);
    // In the next period, once the team settles that payment (#1333), the upgrade is sold again,
    // priced on it.
    const next = await person(f.t, f.organizationId, "owner");
    expect(await code(upgrade("upgrade-still-held", next))).toBe("PAYMENT_UNDER_REVIEW");
    const late350 = (await f.t.run((ctx) => ctx.db.query("billingGrants").order("desc").first()))!;
    await f.t.mutation(internal.billing.resolveReview, {
      grantId: late350._id,
      actor: "synthetic-operator",
    });
    await upgrade("upgrade-next-period", next);
    expect(
      f.fake
        .sent("/v1/checkout/sessions")
        .at(-1)!
        .params.get("invoice_creation[invoice_data][metadata][period]"),
    ).toBe("2026-11-10T12:00:00.000Z");
  });

  it("uma linha de tier do catálogo atribuída pelo operador não segura o cartão", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      activateCatalogPlan(ctx, f.organizationId, "intermediate", OCT, NOV, 0, "op", "Atribuído"),
    );
    // No card invoice wrote the row: the upgrade by card is sold over it at once.
    expect(
      await code(
        f.owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "large",
          key: "card-over-assigned",
        }),
      ),
    ).toBe("OK");
  });

  it("reembolso e contestação só sinalizam; timeout do Stripe é retentado sem repetir efeito", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate", NOV);
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    f.fake.state.failNext = 1;
    await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1", customer } } });
    await processEvents(f);
    let [event] = await f.t.run((ctx) => ctx.db.query("billingEvents").collect());
    expect(event).toMatchObject({ state: "received", attempts: 1 });
    expect(await f.plan()).toBeNull();
    await processEvents(f);
    [event] = await f.t.run((ctx) => ctx.db.query("billingEvents").collect());
    expect(event).toMatchObject({ state: "processed" });
    expect(await f.plan()).toMatchObject({ version: 1 });
    f.fake.state.charges.set("ch_1", { id: "ch_1", customer });
    await deliver(f, {
      type: "charge.refunded",
      data: { object: { id: "ch_1", customer, amount_refunded: 14900, refunded: true } },
    });
    await deliver(f, {
      type: "charge.dispute.created",
      data: { object: { id: "dp_1", charge: "ch_1", amount: 14900 } },
    });
    await processEvents(f);
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", version: 1 });
    const { reviews } = await f.billing();
    expect(reviews.map((item) => item.code).sort()).toEqual(["DISPUTE_OPENED", "REFUND_FULL"]);
    const open = await f.t.run((ctx) => ctx.db.query("billingEvents").collect());
    await f.t.mutation(internal.billing.resolveReview, {
      eventId: open.find((e) => e.review)!._id,
      actor: "operator",
    });
    expect((await f.billing()).reviews).toHaveLength(1);
  });

  it("abandonar o Checkout expira a sessão no Stripe e libera um novo Checkout", async () => {
    const f = await fixture();
    await startCard(f);
    await f.owner.action(api.billing.abandonCheckout, { organizationId: f.organizationId });
    expect(f.fake.sent("/v1/checkout/sessions").length).toBe(1);
    expect((await f.billing()).checkout).toBeNull();
    expect(
      await code(
        f.owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "large",
          key: "card-after-abandon",
        }),
      ),
    ).toBe("OK");
  });

  it("Checkout abandonado enquanto o Stripe o cria é expirado, e a URL dele não é entregue", async () => {
    const f = await fixture();
    const admin = await person(f.t, f.organizationId, "admin");
    const held = holdNextAnswer("/v1/checkout/sessions");
    const starting = refusal(startCard(f));
    await held.reading;
    await admin.action(api.billing.abandonCheckout, { organizationId: f.organizationId });
    held.release();
    expect(await starting).toEqual({ code: "PLAN_REQUEST_UNAVAILABLE" });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const [abandoned] = [...f.fake.state.sessions.values()];
    expect(abandoned).toMatchObject({ status: "expired" });
    expect((await f.billing()).checkout).toBeNull();
    // The next Checkout is the only one that can be paid.
    await admin.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier: "intermediate",
      key: "card-after-early-abandon",
    });
    expect([...f.fake.state.sessions.values()].map((session) => session.status)).toEqual([
      "expired",
      "open",
    ]);
  });

  it("a expiração do Checkout abandonado durante a criação é repetida quando o Stripe não responde (#1203)", async () => {
    const f = await fixture();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const starting = refusal(startCard(f));
    await held.reading;
    await f.owner.action(api.billing.abandonCheckout, { organizationId: f.organizationId });
    f.fake.state.failNext = 1;
    held.release();
    expect(await starting).toEqual({ code: "PLAN_REQUEST_UNAVAILABLE" });
    vi.advanceTimersByTime(1);
    await f.t.finishInProgressScheduledFunctions();
    expect(f.fake.state.failNext).toBe(0);
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "open" }]);
    vi.advanceTimersByTime(16 * 60_000);
    await f.t.finishInProgressScheduledFunctions();
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "expired" }]);
  });

  it("duas tentativas simultâneas com a mesma chave recebem o mesmo Checkout, que segue aberto", async () => {
    const f = await fixture();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const slow = startCard(f);
    await held.reading;
    const { url } = await startCard(f);
    held.release();
    expect((await slow).url).toBe(url);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "open", url }]);
  });

  it("recusa definitiva de outra tentativa não libera a vaga da sessão já entregue (#1202)", async () => {
    const f = await fixture();
    const next = {
      organizationId: f.organizationId,
      tier: "large" as const,
      key: "card-after-refusal",
    };
    // One attempt reads a catalog that does not verify, and only learns it after the other,
    // with the same key, has handed out its session.
    const prices = f.fake.state.prices;
    f.fake.state.prices = [];
    const held = holdNextAnswer("/v1/prices");
    const refused = code(startCard(f));
    await held.reading;
    f.fake.state.prices = prices;
    const { url } = await startCard(f);
    held.release();
    expect(await refused).toBe("BILLING_UNAVAILABLE");
    expect(await code(f.owner.action(api.billing.checkout, next))).toBe("CHECKOUT_PENDING");
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "open", url }]);
    expect((await startCard(f)).url).toBe(url);
    // Abandoning reaches that session at Stripe, and only then the slot is free.
    await f.owner.action(api.billing.abandonCheckout, { organizationId: f.organizationId });
    expect(await code(f.owner.action(api.billing.checkout, next))).toBe("OK");
    expect([...f.fake.state.sessions.values()].map((session) => session.status)).toEqual([
      "expired",
      "open",
    ]);
  });

  it("recusa definitiva de outra tentativa durante a criação expira a sessão que o Stripe responde depois", async () => {
    const f = await fixture();
    const prices = f.fake.state.prices;
    const held = holdNextAnswer("/v1/checkout/sessions");
    const late = refusal(startCard(f));
    await held.reading;
    f.fake.state.prices = [];
    expect(await code(startCard(f))).toBe("BILLING_UNAVAILABLE");
    f.fake.state.prices = prices;
    const { url } = await startCard(f, "large");
    held.release();
    expect(await late).toEqual({ code: "PLAN_REQUEST_UNAVAILABLE" });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect([...f.fake.state.sessions.values()]).toMatchObject([
      { status: "expired" },
      { status: "open", url },
    ]);
  });

  it("recusa definitiva sem sessão aberta libera a vaga para outro Checkout", async () => {
    const f = await fixture();
    const prices = f.fake.state.prices;
    f.fake.state.prices = [];
    expect(await code(startCard(f))).toBe("BILLING_UNAVAILABLE");
    f.fake.state.prices = prices;
    expect(await code(startCard(f, "large"))).toBe("OK");
  });

  it("resposta do Stripe depois do limite da criação não abre uma segunda sessão pagável (#1202)", async () => {
    const f = await fixture();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const late = refusal(startCard(f));
    await held.reading;
    vi.setSystemTime((await serverNow(f)) + CREATING_TTL);
    const { url } = await startCard(f, "large");
    held.release();
    expect(await late).toEqual({ code: "PLAN_REQUEST_UNAVAILABLE" });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect([...f.fake.state.sessions.values()]).toMatchObject([
      { status: "expired" },
      { status: "open", url },
    ]);
  });

  it("resposta do Stripe depois do limite, sem outro Checkout, volta a ocupar a vaga", async () => {
    const f = await fixture();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const late = startCard(f);
    await held.reading;
    vi.setSystemTime((await serverNow(f)) + CREATING_TTL);
    held.release();
    const { url } = await late;
    expect(await code(startCard(f, "large"))).toBe("CHECKOUT_PENDING");
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "open", url }]);
  });

  it("encerrar a organização cancela a assinatura no Stripe", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate", NOV);
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    await f.t.action(internal.billing.stopForClosure, {
      organizationId: f.organizationId as Id<"organizations">,
      attempt: 0,
    });
    expect(sub.status).toBe("canceled");
    expect((await f.billing()).account?.subscription).toBeNull();
  });

  it("encerrar a organização cancela a assinatura do Checkout pago que a conta local ainda não leu", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    // Paid, but the reconciliation never ran: locally the account renews nothing.
    const sub = f.fake.subscribe(customer, "intermediate", NOV);
    expect((await f.billing()).account?.subscription).toBeNull();
    await f.t.action(internal.billing.stopForClosure, {
      organizationId: f.organizationId as Id<"organizations">,
      attempt: 0,
    });
    expect(sub.status).toBe("canceled");
    // The start Checkout, still open locally, was already paid: Stripe refuses to expire it.
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "complete" }]);
  });

  const requestClose = async (f: Fixture) => {
    const { slug } = (await f.t.run((ctx) => ctx.db.get("organizations", f.organizationId)))!;
    await f.owner.mutation(api.organizationClosure.close, {
      organizationId: f.organizationId,
      confirmation: slug,
    });
  };
  /** Runs what is scheduled for up to `wait` from now, not the purge at the end of the window. */
  const runDue = async (f: Fixture, wait = 1) => {
    vi.advanceTimersByTime(wait);
    await f.t.finishInProgressScheduledFunctions();
  };

  // While Stripe creates the Customer, the closure finds no account and schedules no stop.
  it.each(["/v1/checkout/sessions", "/v1/customers"])(
    "encerrar a organização enquanto o Stripe responde a %s expira a sessão, e a URL não é entregue (#1201)",
    async (path) => {
      const f = await fixture();
      const held = holdNextAnswer(path);
      const starting = refusal(startCard(f));
      await held.reading;
      await requestClose(f);
      await runDue(f);
      held.release();
      expect(await starting).toEqual({ code: "PLAN_REQUEST_UNAVAILABLE" });
      // The first expiry times out; the closure's retry does it.
      f.fake.state.failNext = 1;
      await runDue(f);
      expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "open" }]);
      await runDue(f, 16 * 60_000);
      expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "expired" }]);
    },
  );

  it("encerrada a organização, a tentativa atrasada com a mesma chave não entrega a URL (#1201)", async () => {
    const f = await fixture();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const late = refusal(startCard(f));
    await held.reading;
    await startCard(f);
    // The closure is recorded, and its stop has not run yet.
    await requestClose(f);
    held.release();
    expect(await late).toEqual({ code: "PLAN_REQUEST_UNAVAILABLE" });
    await runDue(f);
    expect([...f.fake.state.sessions.values()]).toMatchObject([{ status: "expired" }]);
  });

  it("encerramento sem conseguir cancelar no Stripe repete e, esgotado, fica para o operador", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate", NOV);
    const organizationId = f.organizationId as Id<"organizations">;
    const other = await f.org("Outra organização encerrada");
    await f.t.run(async (ctx) => {
      for (const id of [organizationId, other])
        await ctx.db.insert("organizationClosures", {
          organizationId: id,
          state: "closing",
          requestedAt: Date.now(),
          exportUntil: Date.now() + 1,
          purgeBy: Date.now() + 2,
          generation: 1,
        });
    });
    const scheduled = () =>
      f.t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
          (job) => job.name.includes("stopForClosure") && job.state.kind === "pending",
        ),
      );
    const failures = async () =>
      (await f.t.query(internal.billing.closureStopFailures, {})).organizations;

    f.fake.state.failNext = 1000;
    await f.t.action(internal.billing.stopForClosure, { organizationId, attempt: 0 });
    expect(await scheduled()).toHaveLength(1);
    expect(await failures()).toEqual([]);

    await f.t.action(internal.billing.stopForClosure, { organizationId, attempt: 5 });
    f.fake.state.failNext = 0;
    expect(sub.status).toBe("active");
    expect(await scheduled()).toHaveLength(1);
    expect(await failures()).toEqual([
      { organizationId, at: expect.any(Number), code: "SUBSCRIPTION_STOP_FAILED" },
    ]);

    await f.t.action(internal.billing.stopForClosure, { organizationId, attempt: 0 });
    expect(sub.status).toBe("canceled");
    expect(await failures()).toEqual([]);
  });

  /** An active monthly, not renewing when `ending`, so the annual Checkout may open beside it. */
  const monthly = async (f: Fixture, ending = false) => {
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate", NOV);
    sub.cancel_at_period_end = ending;
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    return { customer, sub };
  };
  /** While it returns true, Stripe does not expire a session: no answer (0) or this status. */
  const refuseExpiry = (status: number, refusing: () => boolean) => {
    const stripe = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (!String(input).endsWith("/expire") || !refusing()) return stripe(input, init);
      if (status === 0) throw new TypeError("synthetic timeout");
      return Response.json({ error: { type: "api_error" } }, { status });
    });
  };
  const pendingStops = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("stopForClosure") && job.state.kind === "pending",
      ),
    );

  it.each([
    ["não responde", 0],
    ["responde 429", 429],
    ["responde 503", 503],
  ])(
    "se o Stripe %s ao expirar o Checkout aberto, o encerramento cancela a assinatura na mesma tentativa e repete a expiração (#1228)",
    async (_, status) => {
      const f = await fixture();
      const { sub } = await monthly(f);
      await startCard(f, "large");
      const session = [...f.fake.state.sessions.values()].at(-1)!;
      expect(session.status).toBe("open");
      let refusing = true;
      refuseExpiry(status, () => refusing);
      const failures = async () =>
        (await f.t.query(internal.billing.closureStopFailures, {})).organizations;
      const cancellations = () => f.fake.sent(`/v1/subscriptions/${sub.id}`, "DELETE");

      await requestClose(f);
      await runDue(f);
      expect(sub.status).toBe("canceled");
      expect(session.status).toBe("open");
      expect(await pendingStops(f)).toHaveLength(1);
      expect(await failures()).toEqual([]);

      // Every retry fails too: nothing is cancelled twice, and a person is told at the end.
      for (let attempt = 1; attempt <= 5; attempt++) {
        expect(await failures()).toEqual([]);
        await runDue(f, attempt * 15 * 60_000 + 1000);
      }
      expect(await pendingStops(f)).toEqual([]);
      expect(cancellations()).toHaveLength(1);
      expect(await failures()).toEqual([
        {
          organizationId: f.organizationId,
          at: expect.any(Number),
          code: "SUBSCRIPTION_STOP_FAILED",
        },
      ]);

      refusing = false;
      await f.t.action(internal.billing.stopForClosure, {
        organizationId: f.organizationId,
        attempt: 0,
      });
      expect(session.status).toBe("expired");
      expect(cancellations()).toHaveLength(1);
      expect(await failures()).toEqual([]);
    },
  );

  it("o Checkout que o Stripe não expirou, pago depois do cancelamento, tem a assinatura nova cancelada na repetição (#1228)", async () => {
    const f = await fixture();
    f.fake.state.prices.push(...YEARLY_PRICES);
    await f.t.mutation(internal.plans.configureAnnual, {
      enabled: true,
      expectedVersion: 1,
      evidence: "synthetic-annual-on",
    });
    const { customer, sub } = await monthly(f, true);
    await f.owner.action(api.billing.checkout, {
      organizationId: f.organizationId,
      tier: "intermediate",
      cycle: "annual",
      key: "start-annual-key",
    });
    const session = [...f.fake.state.sessions.values()].at(-1)!;
    expect(session).toMatchObject({ status: "open", mode: "subscription" });
    let refusing = true;
    refuseExpiry(0, () => refusing);
    await requestClose(f);
    await runDue(f);
    expect(sub.status).toBe("canceled");

    const late = f.fake.subscribe(customer, "intermediate");
    expect(session.status).toBe("complete");
    refusing = false;
    await runDue(f, 16 * 60_000);
    expect(late.status).toBe("canceled");
    for (const { id } of [sub, late])
      expect(f.fake.sent(`/v1/subscriptions/${id}`, "DELETE")).toHaveLength(1);
    expect(await pendingStops(f)).toEqual([]);
  });
});

describe("retomada da conferência (#398)", () => {
  const account = (f: Fixture) => f.t.run((ctx) => ctx.db.query("billingAccounts").first());
  const events = (f: Fixture) => f.t.run((ctx) => ctx.db.query("billingEvents").collect());
  const pendingSyncs = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("billing:sync") && job.state.kind === "pending",
      ),
    );

  it("tentativas esgotadas e conferência que falha são retomadas quando o Stripe volta", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    // Stripe answers nothing for hours: each attempt of the event times out.
    f.fake.state.failPaths = ["/v1/prices"];
    await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1", customer } } });
    for (let attempt = 0; attempt < 8; attempt++) await processEvents(f);
    const [event] = await events(f);
    expect(event).toMatchObject({ state: "failed", attempts: 8, error: "STRIPE_0_TRANSPORT" });
    expect(await f.plan()).toBeNull();
    // The operator sees it.
    const listed = async () => (await f.t.query(internal.billing.failedEvents, {})).events;
    expect(await listed()).toEqual([
      expect.objectContaining({
        eventId: event!._id,
        type: "invoice.paid",
        organizationId: f.organizationId,
        error: "STRIPE_0_TRANSPORT",
        attempts: 8,
      }),
    ]);
    // The organization's conference is scheduled again instead of being lost.
    const start = await serverNow(f);
    expect((await account(f))?.syncRetry).toEqual({
      code: "STRIPE_0_TRANSPORT",
      attempts: 1,
      since: start,
      nextAt: start + 60_000,
    });
    expect(await pendingSyncs(f)).toHaveLength(1);
    // The retry fails too: the wait grows. A failure while a retry waits schedules nothing more:
    // the 2 pending are the first try, which ran here by hand, and the next one.
    vi.setSystemTime(start + 60_000);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect((await account(f))?.syncRetry).toMatchObject({
      attempts: 2,
      since: start,
      nextAt: start + 5 * 60_000,
    });
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect((await account(f))?.syncRetry).toMatchObject({ attempts: 2 });
    expect(await pendingSyncs(f)).toHaveLength(2);
    // Stripe is back: the next try applies the paid invoice and settles the event.
    f.fake.state.failPaths = [];
    vi.setSystemTime(start + 5 * 60_000);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", version: 1 });
    expect((await account(f))?.syncRetry).toBeUndefined();
    expect((await events(f))[0]).toMatchObject({ state: "processed", review: false });
    expect(await listed()).toEqual([]);
  });

  it("contestação e reembolso esgotados acham a organização e, retomados, esperam uma pessoa salvo se já tratados", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    f.fake.state.charges.set("ch_1", { id: "ch_1", customer });
    f.fake.state.failPaths = ["/v1/prices"];
    // A dispute names only the charge; the charge, still readable, names the customer.
    await deliver(f, {
      type: "charge.dispute.created",
      data: { object: { id: "dp_1", charge: "ch_1", amount: 14900 } },
    });
    await deliver(f, {
      type: "charge.refunded",
      data: { object: { id: "ch_1", customer, amount_refunded: 14900, refunded: true } },
    });
    // Flagged from the first failed attempt: the deadline to answer a dispute does not wait (#399).
    await processEvents(f);
    expect((await events(f)).map((event) => [event.state, event.review])).toEqual([
      ["received", true],
      ["received", true],
    ]);
    expect((await f.billing()).reviews.map((item) => item.code).sort()).toEqual([
      "DISPUTE_OPENED",
      "REFUND_FULL",
    ]);
    for (let attempt = 1; attempt < 8; attempt++) await processEvents(f);
    const failed = await events(f);
    expect(
      failed.map((event) => [event.type, event.state, event.organizationId, event.review]),
    ).toEqual([
      ["charge.dispute.created", "failed", f.organizationId, true],
      ["charge.refunded", "failed", f.organizationId, true],
    ]);
    expect((await f.billing()).reviews.map((item) => item.code).sort()).toEqual([
      "DISPUTE_OPENED",
      "REFUND_FULL",
    ]);
    expect((await account(f))?.syncRetry).toMatchObject({ attempts: 1 });
    // The operator settles the dispute by hand: it leaves the list.
    await f.t.mutation(internal.billing.resolveReview, {
      eventId: failed[0]!._id,
      actor: "operator",
    });
    expect(
      (await f.t.query(internal.billing.failedEvents, {})).events.map((event) => event.type),
    ).toEqual(["charge.refunded"]);
    f.fake.state.failPaths = [];
    vi.setSystemTime(Date.now() + 60_000);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect((await events(f)).map((event) => [event.type, event.state, event.review])).toEqual([
      ["charge.dispute.created", "processed", false],
      ["charge.refunded", "processed", true],
    ]);
    expect((await f.billing()).reviews.map((item) => item.code)).toEqual(["REFUND_FULL"]);
  });

  it("contestação tratada enquanto a conferência falha não volta a pedir uma pessoa (#399)", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    f.fake.state.charges.set("ch_1", { id: "ch_1", customer });
    f.fake.state.failPaths = ["/v1/prices"];
    await deliver(f, {
      type: "charge.dispute.created",
      data: { object: { id: "dp_1", charge: "ch_1", amount: 14900 } },
    });
    await processEvents(f);
    const [event] = await events(f);
    expect(event).toMatchObject({
      state: "received",
      review: true,
      organizationId: f.organizationId,
    });
    await f.t.mutation(internal.billing.resolveReview, { eventId: event!._id, actor: "operator" });
    expect((await f.billing()).reviews).toEqual([]);
    // Another failed attempt, then Stripe is back: the settled dispute stays settled.
    await processEvents(f);
    expect((await events(f))[0]).toMatchObject({ state: "received", review: false });
    f.fake.state.failPaths = [];
    await processEvents(f);
    expect((await events(f))[0]).toMatchObject({ state: "processed", review: false });
    expect((await f.billing()).reviews).toEqual([]);
  });

  it("contestação cuja cobrança não se lê não é sinalizada a nenhuma organização", async () => {
    const f = await fixture();
    await startCard(f);
    f.fake.state.failPaths = ["/v1/charges/ch_9"];
    await deliver(f, {
      type: "charge.dispute.created",
      data: { object: { id: "dp_9", charge: "ch_9", amount: 14900 } },
    });
    for (let attempt = 0; attempt < 8; attempt++) await processEvents(f);
    const [event] = await events(f);
    expect(event).toMatchObject({ state: "failed", review: false });
    expect(event?.organizationId).toBeUndefined();
    expect((await f.billing()).reviews).toEqual([]);
    // The operator still sees it among the failed events.
    expect((await f.t.query(internal.billing.failedEvents, {})).events.map((e) => e.type)).toEqual([
      "charge.dispute.created",
    ]);
  });

  it("um preço que deixou de conferir não perde a renovação paga: vale assim que é corrigido", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    vi.setSystemTime(NOV_10 + 2 * 3600_000);
    f.fake.invoice(cycleInvoice(customer, sub.id, NOV_10));
    (sub.items.data[0] as Json).current_period_end = s(DEC_10);
    // Someone edits the price in the Stripe dashboard: every conference reads PRICE_MISMATCH.
    const edited = f.fake.state.prices.find((price) => price.id === "price_int")!;
    const amount = edited.unit_amount;
    edited.unit_amount = 15900;
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ endsAt: NOV_10, version: 1 });
    let retry = (await account(f))?.syncRetry;
    expect(retry).toMatchObject({ code: "STRIPE_0_PRICE_MISMATCH", attempts: 1 });
    // Days later the waits reach 6 h and stay there.
    for (let attempt = 2; attempt <= 7; attempt++) {
      vi.setSystemTime(retry!.nextAt);
      await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      retry = (await account(f))?.syncRetry;
      expect(retry).toMatchObject({ attempts: attempt });
    }
    expect(retry!.nextAt - Date.now()).toBe(6 * 3600_000);
    edited.unit_amount = amount;
    vi.setSystemTime(retry!.nextAt);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ endsAt: DEC_10, periodAnchor: OCT, version: 2 });
    expect((await account(f))?.syncRetry).toBeUndefined();
  });

  it("configuração inválida termina o evento com código e não deixa a conferência sem nova tentativa", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1", customer } } });
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "not-a-stripe-key");
    for (let attempt = 0; attempt < 8; attempt++) await processEvents(f);
    expect((await events(f))[0]).toMatchObject({
      state: "failed",
      attempts: 8,
      error: "BILLING_CONFIG_INVALID",
    });
    expect((await account(f))?.syncRetry).toMatchObject({
      code: "BILLING_CONFIG_INVALID",
      attempts: 1,
    });
    vi.setSystemTime((await account(f))!.syncRetry!.nextAt);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect((await account(f))?.syncRetry).toMatchObject({
      code: "BILLING_CONFIG_INVALID",
      attempts: 2,
    });
    // The configuration is fixed: the next conference ends the retries and settles the event.
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", SECRET_KEY);
    vi.setSystemTime(Date.now() + 4 * 60_000);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect((await account(f))?.syncRetry).toBeUndefined();
    expect((await events(f))[0]).toMatchObject({ state: "processed" });
  });

  it("a lista de faturas pagina até uma já pesada, e uma renovação paga atrás de 25 faturas é lida", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    const voided = () => f.fake.invoice({ customer, status: "void", amount_paid: 0 });
    for (let i = 0; i < 25; i++) voided();
    vi.setSystemTime(NOV_10 + 2 * 3600_000);
    // November's renewal is paid but not read, then 25 newer invoices push it off the first page.
    f.fake.invoice(cycleInvoice(customer, sub.id, NOV_10));
    (sub.items.data[0] as Json).current_period_end = s(DEC_10);
    for (let i = 0; i < 25; i++) voided();
    const reads = () => f.fake.sent("/v1/invoices", "GET").length;
    let before = reads();
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ endsAt: DEC_10, periodAnchor: OCT, version: 2 });
    // 52 invoices: the third page holds October's, already weighed.
    expect(reads() - before).toBe(3);
    // The next conference stops at the second page, which holds November's, weighed now.
    before = reads();
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(reads() - before).toBe(2);
    expect(await f.plan()).toMatchObject({ version: 2 });
  });
});

describe("conferências simultâneas (#401)", () => {
  /** The account with the marks of its last conference, kept apart since #600. */
  const account = (f: Fixture) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.query("billingAccounts").first();
      return row && { ...row, readAt: (await conferenceOf(ctx, row)).readAt };
    });

  it("a conferência que leu antes e grava depois não volta a assinatura ao estado antigo", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    sub.status = "incomplete";
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    const { reading, release } = holdNextSubscriptionList();
    // Checkout's events arrive together: the first conference reads the subscription incomplete…
    const older = f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    await reading;
    // …and, while its answer is on the way, the card is confirmed and a second one reads it active.
    vi.setSystemTime(OCT + 1000);
    sub.status = "active";
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect((await account(f))?.subscription).toMatchObject({ id: sub.id, status: "active" });
    // A retry left by the newer conference (its price switch failed, say) is not the older one's
    // to end: it did not do that work.
    const retry = {
      code: "STRIPE_0_TRANSPORT",
      attempts: 1,
      since: OCT + 1000,
      nextAt: OCT + 61_000,
    };
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingAccounts").first())!;
      await ctx.db.patch("billingAccounts", row._id, { syncRetry: retry });
    });
    vi.setSystemTime(OCT + 2000);
    release();
    await older;
    expect(await account(f)).toMatchObject({
      subscription: { id: sub.id, status: "active", tier: "intermediate" },
      readAt: OCT + 1000,
      syncRetry: retry,
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", version: 1 });
    // The next conference, begun later, still records what Stripe says, even a regression.
    sub.status = "past_due";
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await account(f)).toMatchObject({
      subscription: { status: "past_due" },
      readAt: OCT + 2000,
    });
  });
});

describe("pagamento concluído durante a conferência (#1219)", () => {
  const checkoutState = async (f: Fixture) =>
    (await f.t.run((ctx) => ctx.db.query("billingCheckouts").first()))!.state;
  const second = (f: Fixture, cycle: "monthly" | "annual") =>
    code(
      f.owner.action(api.billing.checkout, {
        organizationId: f.organizationId,
        tier: "intermediate",
        key: `second-${cycle}`,
        cycle,
      }),
    );
  const conferences: Record<string, (f: Fixture, customer: string) => Promise<unknown>> = {
    "Conferir pagamento": (f) =>
      f.owner.action(api.billing.refresh, { organizationId: f.organizationId }),
    abandono: (f) =>
      f.owner.action(api.billing.abandonCheckout, { organizationId: f.organizationId }),
    webhook: async (f, customer) => {
      await deliver(f, {
        type: "checkout.session.completed",
        data: { object: { id: "cs_1", customer } },
      });
      await processEvents(f);
    },
  };

  it.each(
    Object.keys(conferences).flatMap((name) => [
      [name, "sozinha", false] as const,
      [name, "ultrapassada por outra que leu antes do pagamento", true] as const,
    ]),
  )(
    "%s, %s: pago antes de qualquer leitura, um segundo Checkout não é aceito",
    async (name, _, overtaken) => {
      for (let n = 1; ; n++) {
        const f = await fixture();
        await f.t.mutation(internal.plans.configureAnnual, {
          enabled: true,
          expectedVersion: 1,
          evidence: "synthetic-annual-on",
        });
        f.fake.state.prices.push(...YEARLY_PRICES);
        const { customer } = await startCard(f);
        // Two pages of invoices never weighed, so the payment also lands between two pages.
        for (let i = 0; i < 25; i++)
          f.fake.invoice({ customer, status: "void", amount_paid: 0, amount_due: 0 });
        let paid = false;
        const { fired } = beforeStripeCall(n, async () => {
          if (overtaken) {
            vi.setSystemTime(Date.now() + 1000);
            await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
            vi.setSystemTime(Date.now() + 1000);
          }
          // An expired session can no longer be paid.
          if ([...f.fake.state.sessions.values()][0]!.status !== "open") return;
          const sub = f.fake.subscribe(customer, "intermediate");
          f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
          paid = true;
        });
        await conferences[name]!(f, customer);
        if (!fired()) {
          // Prices, session, subscriptions and two pages of invoices at least.
          expect(n).toBeGreaterThan(5);
          return;
        }
        if (!paid) {
          expect(await checkoutState(f)).toBe("expired");
          continue;
        }
        const moment = `pago antes da leitura ${n}`;
        for (const cycle of ["monthly", "annual"] as const)
          expect(await second(f, cycle), moment).not.toBe("OK");
        // The next conference has all of it, and the paid Checkout no longer holds the slot.
        await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
        expect(await checkoutState(f), moment).toBe("complete");
        expect(await f.plan(), moment).toMatchObject({ catalogTier: "intermediate", version: 1 });
        expect(await second(f, "monthly"), moment).toBe("PLAN_UNAVAILABLE");
        expect(await second(f, "annual"), moment).toBe("SUBSCRIPTION_RENEWING");
      }
    },
  );

  it("a assinatura fora da lista do Stripe é gravada pela fatura antes de a vaga ser liberada", async () => {
    const f = await fixture();
    await f.t.mutation(internal.plans.configureAnnual, {
      enabled: true,
      expectedVersion: 1,
      evidence: "synthetic-annual-on",
    });
    f.fake.state.prices.push(...YEARLY_PRICES);
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.state.unlisted.push(sub.id);
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await checkoutState(f)).toBe("complete");
    expect((await f.billing()).account?.subscription).toMatchObject({ tier: "intermediate" });
    expect(await second(f, "annual")).toBe("SUBSCRIPTION_RENEWING");
  });

  it.each([
    ["ainda não existe", null],
    ["ainda não foi paga", "open"],
  ])("sessão concluída cuja fatura %s mantém a vaga até a fatura paga", async (_, status) => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    const upgrade = (key: string) =>
      code(
        f.owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "large",
          key,
        }),
      );
    expect(await upgrade("upgrade-first")).toBe("OK");
    const session = [...f.fake.state.sessions.values()].at(-1)!;
    // Stripe: a complete session may still have its payment processing.
    session.status = "complete";
    const pay = () =>
      f.fake.invoice({
        customer,
        amount_paid: 35000,
        amount_due: 35000,
        billing_reason: "manual",
        metadata: {
          organizationId: f.organizationId,
          kind: "upgrade",
          tier: "large",
          period: "2026-10-10T12:00:00.000Z",
          grantCents: "35000",
        },
      });
    const invoice = status ? Object.assign(pay(), { status }) : null;
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await upgrade("upgrade-second")).toBe("CHECKOUT_PENDING");
    if (invoice) invoice.status = "paid";
    else pay();
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(await f.plan()).toMatchObject({ catalogTier: "large", version: 2 });
    expect((await f.billing()).checkout).toBeNull();
    expect(await upgrade("upgrade-second")).toBe("PLAN_UNAVAILABLE");
  });
});

describe("sessão vencida que o Stripe ainda não disse se foi paga (#1231)", () => {
  type Tier = "intermediate" | "large";
  const attempt = (
    f: Fixture,
    key: string,
    cycle: "monthly" | "annual" = "monthly",
    tier: Tier = "intermediate",
  ) =>
    code(
      f.owner.action(api.billing.checkout, { organizationId: f.organizationId, tier, key, cycle }),
    );
  const states = async (f: Fixture) =>
    (await f.t.run((ctx) => ctx.db.query("billingCheckouts").collect())).map((row) => row.state);
  /** A Checkout opened, then `act` 30 s before it expires, and the clock past the expiry. */
  async function overdue(act?: (f: Fixture, customer: string, session: Json) => void) {
    const f = await fixture();
    await f.t.mutation(internal.plans.configureAnnual, {
      enabled: true,
      expectedVersion: 1,
      evidence: "synthetic-annual-on",
    });
    f.fake.state.prices.push(...YEARLY_PRICES);
    const { customer } = await startCard(f);
    const session = [...f.fake.state.sessions.values()][0]!;
    const expiresAt = Number(session.expires_at) * 1000;
    vi.setSystemTime(expiresAt - 30_000);
    act?.(f, customer, session);
    vi.setSystemTime(expiresAt + 1000);
    // The first login ended within the hour.
    f.owner = await person(f.t, f.organizationId, "admin", {
      sessionExpiresAt: expiresAt + 7 * 24 * 3600_000,
    });
    return { f, customer, session, expiresAt };
  }
  const pay = (f: Fixture, customer: string) =>
    f.fake.invoice(
      startInvoice(
        customer,
        f.fake.subscribe(customer, "intermediate").id,
        f.organizationId,
        14900,
      ),
    );

  it.each([
    ["mensal", "monthly", "intermediate"],
    ["mensal maior", "monthly", "large"],
    ["anual", "annual", "intermediate"],
  ] as const)(
    "paga pouco antes de vencer e sem aviso, um segundo Checkout %s não é aceito",
    async (_, cycle, tier) => {
      const { f } = await overdue(pay);
      expect(await attempt(f, "second-key", cycle, tier)).toBe("PLAN_UNAVAILABLE");
      expect(f.fake.state.sessions.size).toBe(1);
      // The attempt itself read the payment: the plan is in force, without any event.
      expect(await states(f)).toEqual(["complete"]);
      expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", version: 1 });
    },
  );

  it("vencida sem pagamento, a mesma tentativa fecha a sessão e abre outra", async () => {
    const { f } = await overdue((_f, _customer, session) => (session.status = "expired"));
    expect(await attempt(f, "second-key")).toBe("OK");
    expect(await states(f)).toEqual(["expired", "open"]);
  });

  it("sem resposta do Stripe a tentativa é recusada, e repetida depois é aceita", async () => {
    const { f, session } = await overdue((_f, _customer, found) => (found.status = "expired"));
    const path = `/v1/checkout/sessions/${String(session.id)}`;
    f.fake.state.failPaths.push(path);
    expect(await attempt(f, "second-key")).toBe("BILLING_UNAVAILABLE");
    expect(await states(f)).toEqual(["open"]);
    // Each attempt spends one of the five of the minute, although it prepares twice.
    f.fake.state.failPaths = [];
    expect(await attempt(f, "second-key")).toBe("OK");
    for (let i = 0; i < 3; i++) expect(await attempt(f, "second-key")).toBe("OK");
    expect(await attempt(f, "second-key")).toBe("RATE_LIMITED");
  });

  it("duas tentativas simultâneas depois do vencimento abrem uma só sessão", async () => {
    const { f } = await overdue((_f, _customer, session) => (session.status = "expired"));
    const answers = await Promise.all([attempt(f, "second-key"), attempt(f, "third-key")]);
    expect(answers.toSorted()).toEqual(["CHECKOUT_PENDING", "OK"]);
    expect(f.fake.state.sessions.size).toBe(2);
  });

  it("ainda aberta no Stripe, a sessão vencida segura a vaga", async () => {
    const { f, session } = await overdue();
    expect(await attempt(f, "second-key")).toBe("CHECKOUT_UNCONFIRMED");
    session.status = "expired";
    expect(await attempt(f, "second-key")).toBe("OK");
  });

  it("com o pagamento em processamento, a vaga espera a fatura mesmo depois do vencimento", async () => {
    let invoice!: Json;
    const { f } = await overdue((g, customer) => {
      invoice = Object.assign(pay(g, customer), { status: "open" });
    });
    expect(await attempt(f, "second-key")).toBe("CHECKOUT_UNCONFIRMED");
    invoice.status = "paid";
    expect(await attempt(f, "second-key")).toBe("PLAN_UNAVAILABLE");
    expect(await states(f)).toEqual(["complete"]);
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate" });
  });

  it("a fatura anulada libera a vaga da sessão concluída", async () => {
    let invoice!: Json;
    const { f } = await overdue((g, customer) => {
      invoice = Object.assign(pay(g, customer), { status: "open" });
    });
    expect(await attempt(f, "second-key")).toBe("CHECKOUT_UNCONFIRMED");
    invoice.status = "void";
    f.fake.state.subscriptions[0]!.status = "incomplete_expired";
    // The person reads the outcome first; the next attempt is a new purchase.
    expect(await attempt(f, "second-key")).toBe("PLAN_UNAVAILABLE");
    expect(await states(f)).toEqual(["complete"]);
    expect(await attempt(f, "second-key")).toBe("OK");
  });

  it("concluída e sem fatura nunca paga, a sessão deixa de segurar a vaga um dia depois de vencer", async () => {
    const { f, expiresAt } = await overdue((_f, _customer, session) => {
      session.status = "complete";
    });
    vi.setSystemTime(expiresAt + PROCESSING_TTL - 1000);
    expect(await attempt(f, "second-key")).toBe("CHECKOUT_UNCONFIRMED");
    vi.setSystemTime(expiresAt + PROCESSING_TTL);
    expect(await attempt(f, "second-key")).toBe("PLAN_UNAVAILABLE");
    expect(await attempt(f, "second-key")).toBe("OK");
  });

  it("a sessão que o Stripe não conhece mais não segura a vaga depois de vencer", async () => {
    const { f } = await overdue((g) => g.fake.state.sessions.clear());
    expect(await attempt(f, "second-key")).toBe("OK");
    expect(await states(f)).toEqual(["expired", "open"]);
  });

  it.each([
    ["com", false],
    ["sem", true],
  ])(
    "a sessão do outro modo do Stripe, %s cliente neste, não segura a vaga nem é dada por perdida",
    async (_, away) => {
      const { f } = await overdue();
      await f.t.run(async (ctx) => {
        const row = (await ctx.db.query("billingCheckouts").first())!;
        await ctx.db.patch("billingCheckouts", row._id, { sessionId: "cs_live_other" });
        const account = (await ctx.db.query("billingAccounts").first())!;
        if (away) await ctx.db.patch("billingAccounts", account._id, { livemode: true });
      });
      await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      expect(await attempt(f, "second-key")).toBe("OK");
      expect(await states(f)).toEqual(["open", "open"]);
    },
  );

  it("com várias vencidas, o pagamento de qualquer uma é mostrado antes de aceitar outra compra", async () => {
    const { f } = await overdue(pay);
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.query("billingCheckouts").first())!;
      await ctx.db.delete("billingCheckouts", _id);
      // Older than the paid one, as rows written before the slot waited for Stripe.
      for (let i = 0; i < 6; i++)
        await ctx.db.insert("billingCheckouts", {
          ...row,
          key: `old-key-${i}`,
          sessionId: `cs_old${i}`,
        });
      await ctx.db.insert("billingCheckouts", row);
    });
    expect(await attempt(f, "second-key", "monthly", "large")).toBe("PLAN_UNAVAILABLE");
    expect(await states(f)).toEqual([...Array(6).fill("expired"), "complete"]);
  });
});

describe("o que desistir de um Checkout fez (#1232)", () => {
  /** Gives up the Checkout on the page: the first one, unless said otherwise. */
  const abandon = async (f: Fixture, checkoutId?: Id<"billingCheckouts">) =>
    f.owner.action(api.billing.abandonCheckout, {
      organizationId: f.organizationId,
      checkoutId: checkoutId ?? (await row(f))._id,
    });
  const session = (f: Fixture) => [...f.fake.state.sessions.values()][0]!;
  const row = async (f: Fixture) =>
    (await f.t.run((ctx) => ctx.db.query("billingCheckouts").first()))!;
  const pay = (f: Fixture, customer: string, status = "paid") => {
    const sub = f.fake.subscribe(customer, "intermediate");
    return f.fake.invoice({
      ...startInvoice(customer, sub.id, f.organizationId, 14900),
      status,
    });
  };

  it("aberta e não paga, a sessão expira, e repetir a desistência responde o mesmo", async () => {
    const f = await fixture();
    await startCard(f);
    expect(await Promise.all([abandon(f), abandon(f)])).toEqual([
      { outcome: "expired" },
      { outcome: "expired" },
    ]);
    // A click that arrives after the other one closed the row.
    expect(await abandon(f)).toEqual({ outcome: "expired" });
    expect(session(f).status).toBe("expired");
    expect(await row(f)).toMatchObject({ state: "expired" });
  });

  it("paga sem o painel saber, diz que foi paga, e a conferência concede o plano", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    pay(f, customer);
    expect(await abandon(f)).toEqual({ outcome: "paid" });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate", version: 1 });
  });

  it("paga e já conferida pelo webhook antes do pedido, diz que foi paga", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    pay(f, customer);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect((await f.billing()).checkout).toBeNull();
    expect(await abandon(f)).toEqual({ outcome: "paid" });
    expect(await f.plan()).toMatchObject({ version: 1 });
  });

  it("paga em qualquer momento da desistência, nunca diz que expirou nem repete o plano", async () => {
    for (let n = 1; ; n++) {
      const f = await fixture();
      const { customer } = await startCard(f);
      let paid = false;
      const { fired } = beforeStripeCall(n, async () => {
        if (session(f).status !== "open") return;
        pay(f, customer);
        paid = true;
        // The webhook's conference ends while the action runs.
        await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      });
      const answer = await abandon(f);
      if (!fired()) return expect(n).toBeGreaterThan(4);
      expect(answer, `chamada ${n}`).toEqual({ outcome: paid ? "paid" : "expired" });
      if (paid) expect(await f.plan()).toMatchObject({ version: 1 });
    }
  });

  it("com a fatura em processamento, diz isso até ela ser paga", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const invoice = pay(f, customer, "open");
    expect(await abandon(f)).toEqual({ outcome: "processing" });
    expect((await f.billing()).checkout).not.toBeNull();
    Object.assign(invoice, { status: "paid" });
    expect(await abandon(f)).toEqual({ outcome: "paid" });
  });

  it("com a fatura anulada, não diz que foi paga nem que expirou", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const invoice = pay(f, customer, "void");
    expect(await abandon(f)).toEqual({ outcome: "closed" });
    // The invoice decides also when the row had already been closed here, as a rescission does.
    await f.t.run(async (ctx) =>
      ctx.db.patch("billingCheckouts", (await ctx.db.query("billingCheckouts").first())!._id, {
        state: "expired",
      }),
    );
    expect(await abandon(f)).toEqual({ outcome: "closed" });
    Object.assign(invoice, { status: "open" });
    expect(await abandon(f)).toEqual({ outcome: "processing" });
  });

  it.each([
    ["sem pagamento", false, "expired"],
    ["paga pouco antes", true, "paid"],
  ] as const)("já vencida, %s, o Stripe é quem diz o que houve", async (_, paid, outcome) => {
    const f = await fixture();
    const { customer } = await startCard(f);
    if (paid) pay(f, customer);
    else session(f).status = "expired";
    const expiresAt = Number(session(f).expires_at) * 1000;
    vi.setSystemTime(expiresAt + 1000);
    f.owner = await person(f.t, f.organizationId, "admin", {
      sessionExpiresAt: expiresAt + 24 * 3600_000,
    });
    expect(await abandon(f)).toEqual({ outcome });
    expect(await row(f)).toMatchObject({ state: paid ? "complete" : "expired" });
  });

  it("desistir antes de o Stripe criar a sessão diz que o link não abriu", async () => {
    const f = await fixture();
    const held = holdNextAnswer("/v1/checkout/sessions");
    const starting = refusal(startCard(f));
    await held.reading;
    expect(await abandon(f)).toEqual({ outcome: "unopened" });
    expect(await abandon(f)).toEqual({ outcome: "unopened" });
    held.release();
    expect(await starting).toEqual({ code: "PLAN_REQUEST_UNAVAILABLE" });
  });

  it("sem resposta do Stripe em qualquer chamada, só diz o que ele confirmou", async () => {
    for (const paid of [false, true]) {
      const answers = new Set<string>();
      for (let n = 1; ; n++) {
        const f = await fixture();
        const { customer } = await startCard(f);
        if (paid) pay(f, customer);
        const { fired } = beforeStripeCall(n, () => {
          f.fake.state.failNext = 1;
        });
        const answer = await abandon(f).then(
          (result) => result.outcome,
          (error: { data: { code: string } }) => error.data.code,
        );
        if (!fired()) {
          expect(n).toBeGreaterThan(4);
          break;
        }
        answers.add(answer);
        // An expiry Stripe confirmed frees the slot, whatever the conference did.
        if (answer === "expired") expect((await f.billing()).checkout).toBeNull();
        // Asked again, the answer is the real one.
        expect(await abandon(f), `chamada ${n}`).toEqual({ outcome: paid ? "paid" : "expired" });
      }
      expect([...answers]).toEqual(
        paid
          ? ["CHECKOUT_ABANDON_UNCONFIRMED", "paid"]
          : ["CHECKOUT_ABANDON_UNCONFIRMED", "expired"],
      );
    }
  });

  it("pago o Checkout da tela, desistir dele não responde por outro nem o expira", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    pay(f, customer);
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    const shown = (await row(f))._id;
    // Meanwhile, in another tab, an upgrade opened.
    expect(await code(startCard(f, "large"))).toBe("OK");
    expect(await abandon(f, shown)).toEqual({ outcome: "paid" });
    expect((await f.billing()).checkout).toMatchObject({ tier: "large", kind: "upgrade" });
    expect([...f.fake.state.sessions.values()].at(-1)).toMatchObject({ status: "open" });
  });

  it("o Checkout de outra organização não é alcançado pelo id", async () => {
    const f = await fixture();
    await startCard(f);
    const shown = (await row(f))._id;
    const other = await f.org("Outra organização sintética");
    const stranger = await person(f.t, other, "owner");
    const sent = f.fake.state.calls.length;
    expect(
      await code(
        stranger.action(api.billing.abandonCheckout, { organizationId: other, checkoutId: shown }),
      ),
    ).toBe("NOT_FOUND");
    expect(f.fake.state.calls).toHaveLength(sent);
    expect(await row(f)).toMatchObject({ state: "open" });
  });

  it("recusada pelo Stripe e ainda aberta, a desistência fica sem confirmação", async () => {
    const f = await fixture();
    await startCard(f);
    const stripe = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) =>
      String(input).endsWith("/expire")
        ? Promise.resolve(
            Response.json({ error: { type: "invalid_request_error" } }, { status: 400 }),
          )
        : stripe(input, init),
    );
    expect(await code(abandon(f))).toBe("CHECKOUT_ABANDON_UNCONFIRMED");
    expect((await f.billing()).checkout).not.toBeNull();
  });
});
