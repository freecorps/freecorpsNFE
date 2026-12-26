import { describe, expect, it, vi } from "vite-plus/test";
import type { WithoutSystemFields } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  NOV_10,
  OCT,
  fixture,
  holdNextAnswer,
  refusal,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
} from "../../tests/helpers/billing";

/**
 * A pending item stays visible however many settled rows are newer than it (#1252): the reads of
 * the billing filter in the index before they stop at a limit, and the operator's lists say when
 * they stopped. Synthetic Stripe from `tests/helpers/billing.ts`.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

type Row<T extends "billingGrants" | "billingEvents" | "platformPlanTerms"> = Partial<
  WithoutSystemFields<Doc<T>>
>;
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const grant = (f: Fixture, invoiceId: string, fields: Row<"billingGrants"> = {}) =>
  f.t.run((ctx) =>
    ctx.db.insert("billingGrants", {
      organizationId: f.organizationId,
      invoiceId,
      tier: null,
      period: null,
      amountCents: 100,
      state: "blocked",
      createdAt: 1,
      ...fields,
    }),
  );
const event = (f: Fixture, stripeEventId: string, fields: Row<"billingEvents"> = {}) =>
  f.t.run((ctx) =>
    ctx.db.insert("billingEvents", {
      stripeEventId,
      type: "invoice.paid",
      livemode: false,
      objectId: "in_synthetic",
      organizationId: f.organizationId,
      state: "failed",
      error: "STRIPE_0_TRANSPORT",
      review: false,
      attempts: 8,
      createdAt: OCT,
      updatedAt: OCT,
      ...fields,
    }),
  );
const term = (f: Fixture, n: number, renewalStopFailed?: { at: number; code: string }) =>
  f.t.run((ctx) =>
    ctx.db.insert("platformPlanTerms", {
      organizationId: f.organizationId,
      tier: "intermediate",
      firstPeriod: n,
      endsAt: n + 1,
      source: "stripe",
      references: [`in_term_${n}`],
      stripeSubscriptionId: `sub_term_${n}`,
      paidCents: 149000,
      purchasedAt: n,
      segments: [],
      rescission: {
        key: `rescission-${n}`,
        actor: "synthetic-operator",
        reason: "Rescisão sintética",
        at: n,
        withdrawal: true,
        usedMonths: 0,
        usedCents: 0,
        refundCents: 149000,
        accessEndsAt: n,
        ...(renewalStopFailed ? { renewalStopFailed } : {}),
      },
      state: "rescinded",
      updatedAt: n,
    }),
  );

describe("pendências da visão geral (#1252)", () => {
  const reviews = async (f: Fixture) =>
    (await f.billing()).reviews.map((item) => [item.source, item.code]);

  it("aparecem atrás de mais de 20 registros mais novos, só na organização delas", async () => {
    const f = await fixture();
    const other = await f.org("Outra organização sintética");
    await grant(f, "in_blocked", { code: "AMOUNT_MISMATCH", createdAt: 5 });
    await grant(f, "in_below", {
      state: "applied",
      code: "RENEWAL_BELOW_UPGRADE",
      createdAt: 4,
    });
    // Settled by a person, but its subscription is still to cancel at Stripe.
    for (const [state, createdAt] of [
      ["pending", 3],
      ["failed", 2],
    ] as const)
      await grant(f, `in_stop_${state}`, {
        code: "PLAN_UNAVAILABLE",
        resolvedBy: "synthetic-operator",
        subscriptionStop: { subscriptionId: `sub_${state}`, state },
        createdAt,
      });
    await grant(f, "in_other", { organizationId: other, code: "LATE_PAYMENT", createdAt: 9 });
    for (const i of range(25)) {
      await grant(f, `in_applied_${i}`, { state: "applied" });
      await grant(f, `in_resolved_${i}`, {
        code: "AMOUNT_MISMATCH",
        resolvedBy: "synthetic-operator",
        subscriptionStop: { subscriptionId: `sub_done_${i}`, state: "done" },
      });
      await term(f, i);
    }
    // The last by `endsAt`: 25 rescinded terms with nothing left to do come first.
    await term(f, 1000, { at: 1, code: "SUBSCRIPTION_STOP_FAILED" });

    expect(await reviews(f)).toEqual([
      ["grant", "AMOUNT_MISMATCH"],
      ["grant", "RENEWAL_BELOW_UPGRADE"],
      ["grant", "SUBSCRIPTION_STOP_PENDING"],
      ["grant", "SUBSCRIPTION_STOP_FAILED"],
      ["term", "SUBSCRIPTION_STOP_FAILED"],
    ]);
  });

  it("um tipo de pendência não esconde o outro", async () => {
    const f = await fixture();
    await grant(f, "in_below", { state: "applied", code: "RENEWAL_BELOW_UPGRADE" });
    for (const i of range(25)) await grant(f, `in_blocked_${i}`, { code: "LATE_PAYMENT" });
    expect(await reviews(f)).toContainEqual(["grant", "RENEWAL_BELOW_UPGRADE"]);
  });
});

describe("eventos em falha depois de uma conferência (#1252)", () => {
  /** An organization whose conference works, before any event. */
  async function conferred() {
    const f = await fixture();
    await startCard(f);
    vi.setSystemTime(OCT + 3600_000);
    return f;
  }
  const sync = (f: Fixture) =>
    f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  /** Runs what is due now: the continuations, never a conference scheduled for later. */
  const continuations = async (f: Fixture) => {
    for (let batch = 0; batch < 5 && (await jobs(f)).length; batch++) {
      vi.advanceTimersByTime(1);
      await f.t.finishInProgressScheduledFunctions();
    }
    expect(await jobs(f)).toEqual([]);
  };
  const jobs = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) =>
          job.name.includes("settleFailedEvents") &&
          (job.state.kind === "pending" || job.state.kind === "inProgress"),
      ),
    );
  const failed = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("billingEvents").collect())
        .filter((row) => row.state === "failed")
        .map((row) => row.stripeEventId),
    );

  it("todos são quitados, em lotes, e a contestação ainda espera uma pessoa", async () => {
    const f = await conferred();
    for (const i of range(120)) await event(f, `evt_bulk_${i}`);
    await event(f, "evt_dispute", { type: "charge.dispute.created", code: "DISPUTE_OPENED" });
    await sync(f);
    await continuations(f);
    expect(await failed(f)).toEqual([]);
    expect((await f.billing()).reviews.map((item) => item.code)).toEqual(["DISPUTE_OPENED"]);
  });

  it("50 do outro modo do Stripe não seguram os do modo conferido, nem são quitados", async () => {
    const f = await conferred();
    const other = await f.org("Outra organização sintética");
    const live = range(50).map((i) => `evt_live_${i}`);
    for (const id of live) await event(f, id, { livemode: true });
    await event(f, "evt_other", { organizationId: other });
    await event(f, "evt_test");
    await sync(f);
    await continuations(f);
    expect(await failed(f)).toEqual([...live, "evt_other"]);
  });

  // Stripe is read after the prices: what failed until then is covered, even by a conference that
  // overtook the one scheduled for it, which then settles nothing.
  it.each([
    ["antes de ler as assinaturas, é quitada", "/v1/prices", []],
    [
      "depois de começar a lê-las, fica com outra conferência agendada",
      "/v1/subscriptions",
      ["evt_during"],
    ],
  ] as const)("a falha durante a conferência, %s", async (_, path, left) => {
    const f = await conferred();
    const eventId = await event(f, "evt_during", { state: "received", attempts: 7 });
    const held = holdNextAnswer(path);
    const running = sync(f);
    await held.reading;
    vi.setSystemTime(Date.now() + 1000);
    await f.t.mutation(internal.billing.finishEvent, { eventId, error: "STRIPE_0_TRANSPORT" });
    expect(await failed(f)).toEqual(["evt_during"]);
    held.release();
    await running;
    expect(await failed(f)).toEqual(left);
    if (left.length) {
      vi.advanceTimersByTime(60_000);
      await f.t.finishInProgressScheduledFunctions();
      expect(await failed(f)).toEqual([]);
    }
  });

  it("a falha posterior à conferência fica, e repetir um lote não refaz nada", async () => {
    const f = await conferred();
    for (const i of range(60)) await event(f, `evt_bulk_${i}`);
    const readAt = Date.now();
    await sync(f);
    // Between the first batch and its continuation: a new failure.
    await event(f, "evt_new", { updatedAt: readAt + 1000 });
    await continuations(f);
    expect(await failed(f)).toEqual(["evt_new"]);
    const rows = () => f.t.run((ctx) => ctx.db.query("billingEvents").collect());
    const before = await rows();
    vi.setSystemTime(readAt + 5000);
    await f.t.mutation(internal.billing.settleFailedEvents, {
      organizationId: f.organizationId,
      livemode: false,
      until: readAt,
    });
    expect(await rows()).toEqual(before);
    // The next conference settles it.
    await sync(f);
    expect(await failed(f)).toEqual([]);
  });
});

describe("listas do operador (#1252)", () => {
  it("eventos em falha: para no limite, com os mais novos, e diz que há mais", async () => {
    const f = await fixture();
    for (const i of range(100)) await event(f, `evt_${i}`);
    expect(await f.t.query(internal.billing.failedEvents, {})).toMatchObject({ capped: false });
    await event(f, "evt_newest", { organizationId: undefined });
    const { events, capped } = await f.t.query(internal.billing.failedEvents, {});
    expect({ read: events.length, capped }).toEqual({ read: 100, capped: true });
    expect(events[0]).toMatchObject({ stripeEventId: "evt_newest", organizationId: null });
  });

  it("encerramentos e Checkouts pendentes: param no limite e dizem que há mais", async () => {
    const f = await fixture();
    const orgs: Id<"organizations">[] = [];
    const add = async (i: number) => {
      const organizationId = await f.org(`Organização sintética ${i}`);
      orgs.push(organizationId);
      await f.t.run(async (ctx) => {
        await ctx.db.insert("organizationClosures", {
          organizationId,
          state: "closing",
          requestedAt: i,
          exportUntil: i,
          purgeBy: i,
          generation: 1,
          billingStopFailed: { at: i, code: "SUBSCRIPTION_STOP_FAILED" },
        });
        await ctx.db.insert("billingCheckouts", {
          organizationId,
          key: `synthetic-${i}`,
          kind: "start",
          tier: "intermediate",
          grantCents: 14900,
          state: "expired",
          sessionId: `cs_test_${i}`,
          expiry: "failed",
          expiresAt: NOV_10,
          requestedBy: "synthetic",
          createdAt: i,
          updatedAt: i,
        });
      });
    };
    const lists = async () => {
      const stops = await f.t.query(internal.billing.closureStopFailures, {});
      const expiries = await f.t.query(internal.billing.checkoutExpiryFailures, {});
      return {
        stops: [stops.organizations.length, stops.capped],
        expiries: [expiries.checkouts.length, expiries.capped],
      };
    };
    for (const i of range(50)) await add(i);
    expect(await lists()).toEqual({ stops: [50, false], expiries: [50, false] });
    await add(50);
    expect(await lists()).toEqual({ stops: [50, true], expiries: [50, true] });
  });
});

describe("plano pago no cartão (#1252)", () => {
  it("mais de 20 faturas sem efeito depois da concessão não liberam um segundo mensal", async () => {
    const f = await fixture();
    const { customer } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    for (const session of f.fake.state.sessions.values()) session.status = "complete";
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    await f.owner.action(api.billing.changeRenewal, {
      organizationId: f.organizationId,
      change: "cancel",
    });
    for (const i of range(25))
      await grant(f, `in_later_${i}`, {
        state: i % 2 ? "skipped" : "blocked",
        resolvedBy: "synthetic-operator",
      });
    const another = (key: string) =>
      refusal(
        f.owner.action(api.billing.checkout, {
          organizationId: f.organizationId,
          tier: "intermediate",
          key,
        }),
      );
    expect(await another("second-monthly")).toEqual({
      code: "PLAN_UNAVAILABLE",
      availableAt: NOV_10,
    });
    // Assigned by the operator since, the plan is no longer the one the card paid; the same
    // version paid by the card in another organization says nothing about this one.
    const other = await f.org("Outra organização sintética");
    await grant(f, "in_other", { organizationId: other, state: "applied", planVersion: 2 });
    await f.t.run(async (ctx) => {
      const plan = (await ctx.db.query("usagePlans").first())!;
      await ctx.db.patch("usagePlans", plan._id, { version: plan.version + 1 });
    });
    expect(await another("after-assignment")).toBe("OK");
  });
});
