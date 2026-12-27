import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { DELINQUENCY_CLOSURE_REQUESTER, DUE_MAIL_DELAY } from "./delinquency";
import { guardOf } from "./fiscalGuard";
import { DAY } from "./lib/operationalAudit";
import { requireActivePlan } from "./lib/usageCore";
import { planInForce } from "./lib/usageValues";
import { termEndsAt } from "./lib/annualTerms";
import { startTerm } from "./lib/planCore";
import { insertTerm } from "./lib/planTerms";
import { annualCardSuite } from "../../tests/helpers/billingAnnualCard";
import { fixture, startCard, startInvoice, useStripeKeys } from "../../tests/helpers/billing";
import {
  person,
  platformTest,
  signedIn,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";

/**
 * ADR 0014, §2 (#497): a paid plan that ends unpaid blocks new work at once, keeps reading and
 * export until the 70th day and is closed then, without the D01 guard. Organizations, people,
 * companies and notes are synthetic.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5198",
  convexSiteUrl: "http://127.0.0.1:3254",
  secret: "synthetic-delinquency",
  // After the terms of use 1.5 take effect: the 70 days are the only floor.
  now: Date.UTC(2027, 1, 1, 12),
});

const HOUR = 60 * 60 * 1000;

/**
 * An organization with a plan ending in an hour: `tier` paid by default, with a card
 * subscription set to renew it unless `renewal` says it was cancelled or set not to renew.
 */
async function organization(
  t: PlatformTest,
  options: {
    tier?: "essential" | "intermediate" | "large" | "free" | "custom" | null;
    endsIn?: number;
    renewal?: "renews" | "not-renewing" | "canceled";
  } = {},
) {
  const now = Date.now();
  return t.run(async (ctx) => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const organizationId = await ctx.db.insert("organizations", {
      name: `Devedora ${suffix}`,
      slug: `devedora-${suffix}`,
      ownerCount: 1,
      memberCount: 1,
      createdAt: now - 90 * DAY,
      updatedAt: now,
    });
    const tier = options.tier === undefined ? "intermediate" : options.tier;
    await ctx.db.insert("usagePlans", {
      organizationId,
      ...(tier ? { catalogTier: tier } : {}),
      name: "Plano sintético",
      startsAt: now - 30 * DAY,
      endsAt: tier === "free" ? null : now + (options.endsIn ?? HOUR),
      limits: { imports: 100, captures: 0, registry: 0, bytes: 1e8, deliveries: 0 },
      concurrency: 1,
      version: 1,
      updatedAt: now,
    });
    const renewal = options.renewal ?? "renews";
    const accountId = await ctx.db.insert("billingAccounts", {
      organizationId,
      customerId: `cus_delinquency_${suffix}`,
      livemode: false,
      subscription: {
        id: `sub_delinquency_${suffix}`,
        status: renewal === "canceled" ? "canceled" : "active",
        tier: "intermediate",
        cancelAtPeriodEnd: renewal === "not-renewing",
        periodEnd: now + (options.endsIn ?? HOUR),
      },
      createdAt: now,
      updatedAt: now,
    });
    // No Stripe here: its conference counts as always recent. The closure that waits for it is in
    // `closureCheckout.test.ts`.
    const readAt = now + 365 * DAY;
    await ctx.db.insert("billingConferences", {
      accountId,
      organizationId,
      readAt,
      syncedAt: now,
      unsettledInvoices: [],
    });
    return organizationId;
  });
}

/** What Stripe reports for the subscription: retrying (`past_due`) or cancelled after retries. */
const subscription = (
  t: PlatformTest,
  organizationId: Id<"organizations">,
  status: "past_due" | "canceled",
) =>
  t.run(async (ctx) => {
    const account = (await ctx.db
      .query("billingAccounts")
      .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
      .first())!;
    await ctx.db.patch("billingAccounts", account._id, {
      subscription: { ...account.subscription!, status },
    });
  });

/** A received NF-e of Produção held in Sandbox: real for the D01 guard (#108). */
const note = (t: PlatformTest, organizationId: Id<"organizations">) =>
  t.run(async (ctx) => {
    const at = Date.now() - 20 * DAY;
    const companyId = await ctx.db.insert("companies", {
      organizationId,
      cnpj: "11222333000181",
      name: "Empresa sintética",
      address: {
        street: "Rua sintética",
        number: "1",
        complement: "",
        district: "Centro",
        city: "Cidade",
        state: "SP",
        postalCode: "01000000",
      },
      kind: "declared",
      declaredBy: "synthetic",
      declaredAt: at,
      fieldSources: { name: "declared", address: "declared" },
      version: 1,
      createdAt: at,
      updatedAt: at,
    });
    const documentId = await ctx.db.insert("fiscalDocuments", {
      organizationId,
      companyId,
      environment: "sandbox",
      model: "55",
      tpAmb: "1",
      fiscalKey: "35261011222333000181550010000000011000000010",
      completeness: 1,
      createdAt: at,
    });
    return { companyId, documentId };
  });

/** The plan reaches its end: what the job scheduled at `endsAt` runs. Returns the due date. */
async function expire(t: PlatformTest, organizationId: Id<"organizations">, version = 1) {
  const plan = await t.run(async (ctx) =>
    ctx.db
      .query("usagePlans")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique(),
  );
  vi.setSystemTime(Math.max(Date.now(), plan!.endsAt!));
  await t.mutation(internal.plans.refreshExpiry, { organizationId, version });
  return plan!.endsAt!;
}
/** The plan ends and the renewal stays unpaid past `DUE_MAIL_DELAY`: the delinquency opens. */
async function due(t: PlatformTest, organizationId: Id<"organizations">, version = 1) {
  const dueAt = await expire(t, organizationId, version);
  await subscription(t, organizationId, "past_due");
  await pass(t, DUE_MAIL_DELAY);
  return dueAt;
}

/**
 * Moves the clock `ms` ahead (and up to 4 ms past it) a day at a time and runs what became due. Fake timers clamp delays
 * above 2^31 ms, so the jobs are never scheduled further than a week ahead. Each round moves one
 * more millisecond: a job scheduled "now" by a transaction that read the clock a millisecond past
 * the fake one (commits at a frozen instant never go back) is due then.
 */
async function pass(t: PlatformTest, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    vi.advanceTimersByTime(Math.min(DAY, end - Date.now()));
    for (let i = 0; i < 4; i++) {
      await t.finishInProgressScheduledFunctions();
      vi.advanceTimersByTime(1);
    }
  }
  // The last millisecond may have started a job: left running, it would outlive the test.
  await t.finishInProgressScheduledFunctions();
}

/** Runs the closure purge and the early removal that follows it. */
async function purge(t: PlatformTest) {
  for (let i = 0; i < 40; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
}

const rows = (t: PlatformTest, organizationId: Id<"organizations">) =>
  t.run((ctx) =>
    ctx.db
      .query("delinquencies")
      .withIndex("by_organizationId_and_dueAt", (q) => q.eq("organizationId", organizationId))
      .collect(),
  );
/** An open row, with its next check a week away and the first e-mail already sent. */
async function openRow(t: PlatformTest, organizationId: Id<"organizations">, dueAt: number) {
  const mail = { state: "pending" as const, recipients: 0, confirmed: 0, withheld: 0 };
  return t.run(async (ctx) => {
    const delinquencyId = await ctx.db.insert("delinquencies", {
      organizationId,
      dueAt,
      closeAt: dueAt + 70 * DAY,
      state: "open",
      dueMail: { ...mail, state: "sent" },
      reminderMail: mail,
      generation: 1,
      updatedAt: Date.now(),
    });
    await ctx.scheduler.runAt(Date.now() + 7 * DAY, internal.delinquency.check, {
      delinquencyId,
      generation: 1,
    });
    return delinquencyId;
  });
}
const closure = (t: PlatformTest, organizationId: Id<"organizations">) =>
  t.run((ctx) =>
    ctx.db
      .query("organizationClosures")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique(),
  );
const mailbox = (t: PlatformTest) =>
  t.run(async (ctx) =>
    (await ctx.db.query("developmentMail").collect())
      .filter((mail) => mail.type === "delinquency-notice")
      .map(({ email, otp }) => ({ email, mail: otp.split(":")[1] }))
      .sort((a, b) => `${a.mail}${a.email}`.localeCompare(`${b.mail}${b.email}`)),
  );
const email = (t: PlatformTest, membershipId: Id<"memberships">) =>
  t.run(async (ctx) => (await ctx.db.get("memberships", membershipId))!.email.toLowerCase());

describe("Inadimplência de plano pago", () => {
  it("bloqueia no vencimento, mantém leitura e exportação até o dia 69 e encerra no dia 70 sem guarda", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const owner = await person(t, organizationId, "owner");
    const admin = await person(t, organizationId, "admin");
    await person(t, organizationId, "viewer");
    const { companyId } = await note(t, organizationId);
    await t.run((ctx) => requireActivePlan(ctx, organizationId));

    const dueAt = await expire(t, organizationId);
    // New work stops at the due date, as before this rule.
    await expect(t.run((ctx) => requireActivePlan(ctx, organizationId))).rejects.toThrow(
      "PLAN_INACTIVE",
    );
    await subscription(t, organizationId, "past_due");

    // A few hours later the renewal is still unpaid: it opens, with one e-mail to each owner
    // and admin.
    await pass(t, DUE_MAIL_DELAY - HOUR);
    expect(await rows(t, organizationId)).toEqual([]);
    expect(await mailbox(t)).toEqual([]);
    await pass(t, HOUR);
    const [opened] = await rows(t, organizationId);
    expect(opened).toMatchObject({ state: "open", dueAt, closeAt: dueAt + 70 * DAY });
    const recipients = [await email(t, owner.membershipId), await email(t, admin.membershipId)];
    expect(await mailbox(t)).toEqual(
      recipients
        .map((address) => ({ email: address, mail: "due" }))
        .sort((a, b) => a.email.localeCompare(b.email)),
    );

    // Smart Retries end within 3 weeks and Stripe cancels the subscription.
    await pass(t, 21 * DAY);
    await subscription(t, organizationId, "canceled");

    // Day 69: still open for reading and export, the reminder already sent.
    await pass(t, dueAt + 69 * DAY - Date.now());
    expect(await closure(t, organizationId)).toBeNull();
    // A fresh session: the first one expired with the 69 days.
    const reader = await person(t, organizationId, "owner");
    // The fiscal reads of the company still pass the access gate.
    await expect(
      reader.query(api.documents.summaryCount, {
        organizationId,
        companyId,
        environment: "sandbox",
      }),
    ).resolves.toMatchObject({ more: false });
    const exported = await reader.mutation(api.exports.create, {
      organizationId,
      environment: "sandbox",
      selection: { kind: "organization" },
      key: "synthetic-delinquency-export",
    });
    expect(exported.state).toBe("running");
    expect((await mailbox(t)).filter((m) => m.mail === "reminder")).toHaveLength(2);

    // A Production total, a `commercial` record of Freecorps itself (ADR 0014, §4).
    const totalId = await t.run((ctx) =>
      ctx.db.insert("usageTotals", {
        organizationId,
        environment: "production",
        period: "2026-01",
        metric: "imports",
        committed: 1,
        reserved: 0,
        updatedAt: Date.now(),
        startedAt: Date.now(),
      }),
    );

    // Day 70: Freecorps closes it, purging at once, with no new window and no D01 guard.
    await pass(t, dueAt + 70 * DAY - Date.now());
    await purge(t);
    const closed = await closure(t, organizationId);
    expect(closed).toMatchObject({
      state: "purged",
      requestedBy: DELINQUENCY_CLOSURE_REQUESTER,
      withoutGuard: true,
    });
    // On day 70, as its check runs: the clock per transaction may read a millisecond past it.
    expect(closed!.requestedAt).toBeGreaterThanOrEqual(dueAt + 70 * DAY);
    expect(closed!.requestedAt).toBeLessThanOrEqual(dueAt + 70 * DAY + 1);
    expect(closed!.exportUntil).toBe(closed!.requestedAt);
    await expect(
      reader.query(api.exports.list, {
        organizationId,
        paginationOpts: { numItems: 10, cursor: null },
      }),
    ).rejects.toThrow("ACCESS_DENIED");
    const left = await t.run(async (ctx) => ({
      documents: await ctx.db
        .query("fiscalDocuments")
        .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
          q.eq("organizationId", organizationId),
        )
        .collect(),
      plans: await ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .collect(),
      delinquencies: await ctx.db.query("delinquencies").collect(),
    }));
    // The fiscal documents went before the guard; the `commercial` class, Freecorps' own records,
    // stays to the nominal deadline of the guard.
    expect(left.documents).toEqual([]);
    expect(left.plans).toHaveLength(1);
    expect(left.delinquencies).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get("usageTotals", totalId))).not.toBeNull();
    // At the nominal deadline of the guard it goes too.
    vi.setSystemTime(guardOf(closed!));
    const armed = (await closure(t, organizationId))!;
    await t.mutation(internal.fiscalGuard.expire, {
      closureId: armed._id,
      generation: armed.generation,
    });
    expect(await t.run((ctx) => ctx.db.get("usageTotals", totalId))).toBeNull();
  });

  it("pagamento recuperado antes do dia 70 reabre o uso e não encerra", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    await person(t, organizationId, "owner");
    const dueAt = await due(t, organizationId);
    await pass(t, 15 * DAY);

    // The renewal paid by Smart Retries rewrites the plan from the same anniversary.
    await t.run(async (ctx) => {
      const plan = (await ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .unique())!;
      await ctx.db.patch("usagePlans", plan._id, { endsAt: dueAt + 30 * DAY, version: 2 });
    });
    await t.run((ctx) => requireActivePlan(ctx, organizationId));
    await subscription(t, organizationId, "canceled");
    await pass(t, 60 * DAY);
    expect((await rows(t, organizationId))[0]).toMatchObject({ state: "recovered" });
    expect(await closure(t, organizationId)).toBeNull();
    // The reminder never went out.
    expect((await mailbox(t)).map((m) => m.mail)).toEqual(["due"]);
  });

  it("o agendamento é idempotente: vencimento repetido, passo antigo e envio repetido", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    await person(t, organizationId, "owner");
    await expire(t, organizationId);
    await t.mutation(internal.plans.refreshExpiry, { organizationId, version: 1 });
    await subscription(t, organizationId, "past_due");
    await pass(t, DUE_MAIL_DELAY);
    await t.mutation(internal.delinquency.open, { organizationId, version: 1 });
    expect(await rows(t, organizationId)).toHaveLength(1);
    const [row] = await rows(t, organizationId);
    // A step of an older generation changes nothing; a repeated one sends nothing again.
    await t.mutation(internal.delinquency.check, { delinquencyId: row!._id, generation: 0 });
    await t.mutation(internal.delinquency.check, {
      delinquencyId: row!._id,
      generation: row!.generation,
    });
    await t.action(internal.delinquency.deliver, { delinquencyId: row!._id, mail: "due" });
    await pass(t, HOUR);
    expect(await mailbox(t)).toHaveLength(1);
    expect((await rows(t, organizationId))[0]!.dueMail).toMatchObject({
      state: "sent",
      recipients: 1,
      confirmed: 1,
    });
    // Only the job of the current generation acts; the stale ones end without effect.
    const { generation } = (await rows(t, organizationId))[0]!;
    expect(
      await t.run((ctx) =>
        ctx.db.system
          .query("_scheduled_functions")
          .collect()
          .then((jobs) =>
            jobs.filter(
              (job) =>
                job.name.includes("check") &&
                job.state.kind === "pending" &&
                (job.args[0] as { generation: number }).generation === generation,
            ),
          ),
      ),
    ).toHaveLength(1);
  });

  it("Sandbox, personalizado, plano sem tier, termo pago ou organização encerrada não abrem inadimplência", async () => {
    const t = platformTest();
    for (const tier of ["free", "custom", null] as const) {
      const organizationId = await organization(t, { tier });
      if (tier !== "free") await due(t, organizationId);
      else {
        await subscription(t, organizationId, "past_due");
        await t.mutation(internal.delinquency.open, { organizationId, version: 1 });
      }
      expect(await rows(t, organizationId)).toEqual([]);
    }
    // Cancelling, or not renewing, ends the plan without closing the organization (5A).
    for (const renewal of ["not-renewing", "canceled"] as const) {
      const organizationId = await organization(t, { renewal });
      await expire(t, organizationId);
      await pass(t, DUE_MAIL_DELAY + 80 * DAY);
      expect(await rows(t, organizationId)).toEqual([]);
      expect(await closure(t, organizationId)).toBeNull();
    }
    const termed = await organization(t);
    await t.run((ctx) =>
      insertTerm(ctx, {
        organizationId: termed,
        tier: "intermediate",
        firstPeriod: Date.now() + HOUR,
        endsAt: termEndsAt(Date.now() + HOUR),
        source: "stripe",
        references: ["synthetic-delinquency-term"],
        paidCents: 149000,
        purchasedAt: Date.now(),
        segments: [],
        state: "scheduled",
      }),
    );
    await due(t, termed);
    expect(await rows(t, termed)).toEqual([]);

    const closed = await organization(t);
    const owner = await person(t, closed, "owner");
    const slug = await t.run(async (ctx) => (await ctx.db.get("organizations", closed))!.slug);
    await owner.mutation(api.organizationClosure.close, {
      organizationId: closed,
      confirmation: slug,
    });
    await due(t, closed);
    expect(await rows(t, closed)).toEqual([]);
  });

  it.each(["LATE_PAYMENT"])(
    "pagamento retido para uma pessoa (%s) adia o encerramento até ser resolvido",
    async (code) => {
      const t = platformTest();
      const organizationId = await organization(t);
      const dueAt = await due(t, organizationId);
      await subscription(t, organizationId, "canceled");
      // Paid on day 45, after the month it bought: kept for a person (`LATE_PAYMENT`).
      await pass(t, dueAt + 45 * DAY - Date.now());
      const grantId = await t.run((ctx) =>
        ctx.db.insert("billingGrants", {
          organizationId,
          invoiceId: "in_synthetic_late",
          tier: "intermediate",
          period: null,
          amountCents: 14900,
          state: "blocked",
          code,
          createdAt: Date.now(),
        }),
      );
      await pass(t, dueAt + 72 * DAY - Date.now());
      expect(await closure(t, organizationId)).toBeNull();
      await t.run((ctx) =>
        ctx.db.patch("billingGrants", grantId, { resolvedBy: "synthetic-operator" }),
      );
      await pass(t, DAY);
      expect(await closure(t, organizationId)).toMatchObject({
        requestedBy: DELINQUENCY_CLOSURE_REQUESTER,
      });
    },
  );

  it("assinatura que o Stripe ainda cobra adia o encerramento por um dia", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const dueAt = await due(t, organizationId);
    // Still `past_due` on day 70: Stripe may still charge it.
    await pass(t, dueAt + 70 * DAY + HOUR - Date.now());
    expect(await closure(t, organizationId)).toBeNull();
    expect((await rows(t, organizationId))[0]!.state).toBe("open");
    await subscription(t, organizationId, "canceled");
    await pass(t, DAY);
    expect(await closure(t, organizationId)).toMatchObject({
      requestedBy: DELINQUENCY_CLOSURE_REQUESTER,
    });
  });
});

/**
 * Rescinding ends the plan without closing the organization (terms of use 1.5, section 5A), even
 * while Stripe has not cancelled the subscription yet (#1375).
 */
describe("Plano cujo termo foi rescindido (#1375)", () => {
  /**
   * An annual term rescinded by the support, bought by the subscription of the account, which
   * Stripe did not cancel. It ended the plan, in an hour, unless it is the `renewal` of the plan:
   * then the plan is the one of the year before, and the access it gave ended two days later.
   */
  async function rescinded(t: PlatformTest, { renewal = false } = {}) {
    const organizationId = await organization(t);
    const now = Date.now();
    await t.run(async (ctx) => {
      const account = (await ctx.db
        .query("billingAccounts")
        .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
        .first())!;
      const plan = (await ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .unique())!;
      const firstPeriod = renewal ? plan.endsAt! : now - 30 * DAY;
      const termId = await insertTerm(ctx, {
        organizationId,
        tier: "intermediate",
        firstPeriod,
        endsAt: termEndsAt(firstPeriod),
        source: "stripe",
        references: ["in_synthetic_rescinded"],
        stripeSubscriptionId: account.subscription!.id,
        paidCents: 149000,
        purchasedAt: now - 30 * DAY,
        segments: [],
        state: "rescinded",
        rescission: {
          key: "synthetic-rescission",
          actor: "operador-sintetico",
          reason: "Cliente pediu ao suporte por escrito",
          at: now,
          withdrawal: false,
          usedMonths: 1,
          usedCents: 14900,
          refundCents: 134100,
          accessEndsAt: plan.endsAt! + (renewal ? 2 * DAY : 0),
        },
      });
      if (!renewal) await ctx.db.patch("usagePlans", plan._id, { termId });
    });
    return organizationId;
  }
  /** Another plan is contracted: a monthly renewed by a subscription of its own. */
  async function contract(t: PlatformTest, organizationId: Id<"organizations">, endsAt: number) {
    await t.run(async (ctx) => {
      const plan = (await ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .unique())!;
      const { _id, _creationTime, termId: _, ...fields } = plan;
      await ctx.db.replace("usagePlans", _id, {
        ...fields,
        startsAt: Date.now(),
        endsAt,
        version: plan.version + 1,
      });
      const account = (await ctx.db
        .query("billingAccounts")
        .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
        .first())!;
      await ctx.db.patch("billingAccounts", account._id, {
        subscription: { ...account.subscription!, id: "sub_synthetic_new", status: "active" },
      });
    });
  }

  describe("com o Stripe sintético", () => {
    useStripeKeys();
    const MINUTE = 60_000;

    it("desistiu em 7 dias e o Stripe falhou em todas as repetições: nada abre, a equipe é avisada e a organização fica", async () => {
      vi.setSystemTime(Date.UTC(2026, 9, 10, 12));
      const f = await fixture();
      const card = annualCardSuite();
      const sub = await card.annualCard(f);
      card.annualStart(f, sub.id);
      await card.sync(f);
      const [term] = await card.terms(f);
      vi.setSystemTime(Date.now() + 3 * DAY);
      f.fake.state.failPaths = [`/v1/subscriptions/${sub.id}`];
      await card.rescind(f, term!._id);
      const dueAt = (await f.plan())!.endsAt!;
      for (let i = 0; i < 8 * 12; i++) {
        vi.advanceTimersByTime(5 * MINUTE);
        await f.t.finishInProgressScheduledFunctions();
      }
      expect(Date.now()).toBeGreaterThan(dueAt + DUE_MAIL_DELAY);
      // The retries ran out: Stripe may still charge, flagged and told to the operator.
      expect(sub.status).toBe("active");
      expect((await card.terms(f))[0]!.rescission!.renewalStopFailed).toBeDefined();
      expect(
        await f.t.run(async (ctx) =>
          (await ctx.db.query("platformErrors").collect()).map((row) => [row.kind, row.where]),
        ),
      ).toContainEqual(["BillingStopFailed", "billing:stopTermRenewal"]);
      expect(await rows(f.t, f.organizationId)).toEqual([]);
      expect(await mailbox(f.t)).toEqual([]);
      await pass(f.t, 80 * DAY);
      expect(await rows(f.t, f.organizationId)).toEqual([]);
      expect(await closure(f.t, f.organizationId)).toBeNull();
    });
  });

  it("a que já estava aberta sai da tela na hora e termina sozinha na próxima verificação, sem e-mail nem encerramento", async () => {
    const t = platformTest();
    const organizationId = await rescinded(t);
    const owner = await person(t, organizationId, "owner");
    const dueAt = await expire(t, organizationId);
    const delinquencyId = await openRow(t, organizationId, dueAt);
    const slug = await t.run(
      async (ctx) => (await ctx.db.get("organizations", organizationId))!.slug,
    );
    expect(
      (await owner.query(api.organizations.context, { slug, contextKey: "k" }))?.delinquency,
    ).toBeNull();
    // An e-mail already on its way when the correction arrived is not sent.
    await t.action(internal.delinquency.deliver, { delinquencyId, mail: "reminder" });
    expect((await rows(t, organizationId))[0]!.reminderMail.state).toBe("skipped");
    // Cancelled at Stripe later or not, the end does not depend on it.
    await subscription(t, organizationId, "canceled");
    await pass(t, 7 * DAY + HOUR);
    expect(await rows(t, organizationId)).toMatchObject([{ state: "rescinded", dueAt }]);
    await pass(t, 75 * DAY);
    expect(await mailbox(t)).toEqual([]);
    expect(await closure(t, organizationId)).toBeNull();
  });

  it("a assinatura nova ainda sem pagamento não deixa devendo o plano rescindido", async () => {
    const t = platformTest();
    const organizationId = await rescinded(t);
    await expire(t, organizationId);
    await t.run(async (ctx) => {
      const account = (await ctx.db
        .query("billingAccounts")
        .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
        .first())!;
      await ctx.db.patch("billingAccounts", account._id, {
        subscription: {
          ...account.subscription!,
          id: "sub_synthetic_unpaid",
          status: "incomplete",
        },
      });
    });
    await pass(t, DUE_MAIL_DELAY);
    expect(await rows(t, organizationId)).toEqual([]);
  });

  it("a renovação paga e rescindida não deixa devendo o ano que ela seguia", async () => {
    const t = platformTest();
    const organizationId = await rescinded(t, { renewal: true });
    const dueAt = await expire(t, organizationId);
    await openRow(t, organizationId, dueAt);
    await pass(t, 7 * DAY + HOUR);
    expect(await rows(t, organizationId)).toMatchObject([{ state: "rescinded" }]);
  });

  it("outro plano contratado depois da rescisão e não pago abre a inadimplência, e ela encerra", async () => {
    const t = platformTest();
    const organizationId = await rescinded(t);
    await expire(t, organizationId);
    await pass(t, DUE_MAIL_DELAY);
    expect(await rows(t, organizationId)).toEqual([]);
    await contract(t, organizationId, Date.now() + 30 * DAY);
    await person(t, organizationId, "owner");
    const dueAt = await due(t, organizationId, 2);
    expect(await rows(t, organizationId)).toMatchObject([{ state: "open", dueAt }]);
    expect((await mailbox(t)).map((m) => m.mail)).toEqual(["due"]);
    await subscription(t, organizationId, "canceled");
    await pass(t, dueAt + 70 * DAY + HOUR - Date.now());
    expect(await closure(t, organizationId)).toMatchObject({
      requestedBy: DELINQUENCY_CLOSURE_REQUESTER,
    });
  });

  it("a assinatura do termo rescindido, ainda ativa, não deixa devendo outro plano que só acabou", async () => {
    const t = platformTest();
    const organizationId = await rescinded(t);
    await t.run(async (ctx) => {
      const plan = (await ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .unique())!;
      const { _id, _creationTime, termId: _, ...fields } = plan;
      await ctx.db.replace("usagePlans", _id, {
        ...fields,
        endsAt: plan.endsAt! + DAY,
        version: 2,
      });
    });
    await due(t, organizationId, 2);
    expect(await rows(t, organizationId)).toEqual([]);
  });
});

/** The plans on sale, with the stock an activation reserves. */
const sale = (t: PlatformTest) =>
  t.mutation(internal.plans.configure, {
    enabled: true,
    expectedVersion: 0,
    filesBytes: 10 * 2 ** 30,
    databaseBytes: 2 ** 30,
    freeMonthlyCents: 10000,
    admissionsUntil: Date.UTC(2028, 11, 31),
    evidence: "synthetic-local-proof",
  });
/** The paid annual, recorded as its paid invoice records it, starting `startsIn` from now. */
async function contractAnnual(t: PlatformTest, organizationId: Id<"organizations">, startsIn = 0) {
  await sale(t);
  return t.run(async (ctx) => {
    const plan = await ctx.db
      .query("usagePlans")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique();
    const firstPeriod = Math.floor(Date.now() / 1000) * 1000 + startsIn;
    return startTerm(
      ctx,
      {
        organizationId,
        tier: "intermediate",
        firstPeriod,
        endsAt: termEndsAt(firstPeriod),
        source: "stripe",
        references: ["in_synthetic_contracted"],
        paidCents: 149_000,
        purchasedAt: Date.now(),
        segments: [],
      },
      { expectedVersion: plan!.version, actor: "synthetic", reason: "Anual sintético pago" },
    );
  });
}
const rescindAnnual = (t: PlatformTest, termId: Id<"platformPlanTerms">) =>
  t.mutation(internal.plans.rescindTerm, {
    termId,
    key: "synthetic-withdrawal",
    actor: "operador-sintetico",
    reason: "Cliente pediu ao suporte por escrito",
  });

describe("Contratar encerra a inadimplência (#1375)", () => {
  // The check runs weekly from the opening: day 6 is before the second one, day 8 after it.
  it.each([
    ["antes da verificação", 6],
    ["depois dela", 8],
  ])(
    "contratar o anual encerra a inadimplência na hora, e desistir %s dá o mesmo resultado",
    async (_, day) => {
      const t = platformTest();
      const organizationId = await organization(t);
      await person(t, organizationId, "owner");
      const dueAt = await due(t, organizationId);
      await subscription(t, organizationId, "canceled");
      await pass(t, 5 * DAY);
      const termId = await contractAnnual(t, organizationId);
      const [settled] = await rows(t, organizationId);
      expect(settled).toMatchObject({ state: "recovered", dueAt });
      await pass(t, dueAt + DUE_MAIL_DELAY + day * DAY - Date.now());
      await rescindAnnual(t, termId);
      await pass(t, 80 * DAY);
      // Nothing touched the row since the contract.
      expect(await rows(t, organizationId)).toEqual([settled]);
      expect(await closure(t, organizationId)).toBeNull();
      expect((await mailbox(t)).map((m) => m.mail)).toEqual(["due"]);
    },
  );

  it("o anual pago que começa depois também encerra, e a ativação dele não muda mais nada", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    await due(t, organizationId);
    const termId = await contractAnnual(t, organizationId, DAY);
    const [settled] = await rows(t, organizationId);
    expect(settled!.state).toBe("recovered");
    await pass(t, DAY + HOUR);
    expect((await t.run((ctx) => ctx.db.get("platformPlanTerms", termId)))!.state).toBe("active");
    await t.mutation(internal.plans.activateScheduledTerm, { termId });
    expect(await rows(t, organizationId)).toEqual([settled]);
  });

  it("a ativação à mão de um anual agendado, recusada antes, encerra a que ficou aberta", async () => {
    const t = platformTest();
    await sale(t);
    const organizationId = await organization(t);
    const firstPeriod = Date.now() + 2 * HOUR;
    const termId = await t.run((ctx) =>
      insertTerm(ctx, {
        organizationId,
        tier: "intermediate",
        firstPeriod,
        endsAt: termEndsAt(firstPeriod),
        source: "stripe",
        references: ["in_synthetic_blocked"],
        paidCents: 149_000,
        purchasedAt: Date.now(),
        segments: [],
        state: "scheduled",
        blockedCode: "CAPACITY_INVENTORY_REQUIRED",
      }),
    );
    const dueAt = await expire(t, organizationId);
    await openRow(t, organizationId, dueAt);
    vi.setSystemTime(firstPeriod);
    await t.mutation(internal.plans.activateScheduledTerm, { termId });
    expect(await rows(t, organizationId)).toMatchObject([{ state: "recovered", dueAt }]);
  });

  it("a que já estava aberta quando a regra entrou termina sozinha, com o anual contratado e já desistido", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const owner = await person(t, organizationId, "owner");
    const dueAt = await expire(t, organizationId);
    await subscription(t, organizationId, "canceled");
    vi.setSystemTime(dueAt + 2 * DAY);
    await rescindAnnual(t, await contractAnnual(t, organizationId));
    // The row as the version before left it: open, past the contract and the withdrawal.
    await openRow(t, organizationId, dueAt);
    const slug = await t.run(
      async (ctx) => (await ctx.db.get("organizations", organizationId))!.slug,
    );
    expect(
      (await owner.query(api.organizations.context, { slug, contextKey: "k" }))?.delinquency,
    ).toBeNull();
    await pass(t, 80 * DAY);
    expect(await rows(t, organizationId)).toMatchObject([{ state: "rescinded", dueAt }]);
    expect(await closure(t, organizationId)).toBeNull();
    expect(await mailbox(t)).toEqual([]);
  });

  it("o anual agendado que ativa com a organização já encerrada não conta como recuperação", async () => {
    const t = platformTest();
    await sale(t);
    const organizationId = await organization(t);
    const dueAt = await expire(t, organizationId);
    await subscription(t, organizationId, "canceled");
    await openRow(t, organizationId, dueAt);
    const owner = await person(t, organizationId, "owner");
    const slug = await t.run(
      async (ctx) => (await ctx.db.get("organizations", organizationId))!.slug,
    );
    await owner.mutation(api.organizationClosure.close, { organizationId, confirmation: slug });
    const firstPeriod = Date.now();
    const termId = await t.run((ctx) =>
      insertTerm(ctx, {
        organizationId,
        tier: "intermediate",
        firstPeriod,
        endsAt: termEndsAt(firstPeriod),
        source: "stripe",
        references: ["in_synthetic_closed"],
        paidCents: 149_000,
        purchasedAt: Date.now(),
        segments: [],
        state: "scheduled",
      }),
    );
    await t.mutation(internal.plans.activateScheduledTerm, { termId });
    const [row] = await rows(t, organizationId);
    expect(row!.state).toBe("open");
    await t.mutation(internal.delinquency.check, {
      delinquencyId: row!._id,
      generation: row!.generation,
    });
    expect((await rows(t, organizationId))[0]!.state).toBe("closed");
  });

  it("o e-mail já agendado não sai depois de contratar", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    await person(t, organizationId, "owner");
    await due(t, organizationId);
    const [row] = await rows(t, organizationId);
    await contractAnnual(t, organizationId);
    await t.action(internal.delinquency.deliver, { delinquencyId: row!._id, mail: "reminder" });
    expect((await rows(t, organizationId))[0]!.reminderMail.state).toBe("skipped");
    expect((await mailbox(t)).map((m) => m.mail)).toEqual(["due"]);
  });

  it("um vencimento posterior sem pagamento abre outra, com prazo e avisos do começo", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const owner = await person(t, organizationId, "owner");
    const first = await due(t, organizationId);
    await contractAnnual(t, organizationId);
    const plan = await t.run((ctx) =>
      ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .unique(),
    );
    expect(await rows(t, organizationId)).toMatchObject([{ state: "recovered", dueAt: first }]);
    const dueAt = await due(t, organizationId, plan!.version);
    expect(dueAt).toBe(plan!.endsAt);
    expect(await rows(t, organizationId)).toMatchObject([
      { state: "recovered", dueAt: first },
      {
        state: "open",
        dueAt,
        closeAt: dueAt + 70 * DAY,
        dueMail: { state: "sent" },
        reminderMail: { state: "pending" },
      },
    ]);
    // The new one told the owner by itself: the local mailbox holds its e-mail.
    const [, opened] = await rows(t, organizationId);
    expect(
      await t.run(async (ctx) =>
        (await ctx.db.query("developmentMail").collect()).map(({ email: to, otp }) => [to, otp]),
      ),
    ).toContainEqual([await email(t, owner.membershipId), `${opened!._id}:due`]);
  });

  describe("pelo Stripe sintético", () => {
    useStripeKeys();
    /** An open delinquency, and the annual card whose Checkout is still open or not paid. */
    async function card() {
      vi.setSystemTime(Date.UTC(2026, 9, 10, 12));
      const f = await fixture();
      const suite = annualCardSuite();
      const sub = await suite.annualCard(f);
      await openRow(f.t, f.organizationId, Date.now() - 5 * DAY);
      return { f, suite, sub, state: () => rows(f.t, f.organizationId) };
    }

    it("a fatura pendente não encerra; paga, encerra uma vez, e o evento repetido não faz mais nada", async () => {
      const { f, suite, sub, state } = await card();
      const invoice = suite.annualStart(f, sub.id, { fields: { status: "open", amount_paid: 0 } });
      await suite.sync(f);
      expect(await suite.terms(f)).toEqual([]);
      expect(await state()).toMatchObject([{ state: "open" }]);
      Object.assign(invoice, { status: "paid", amount_paid: 149_000 });
      await suite.sync(f);
      const [settled] = await state();
      expect(settled!.state).toBe("recovered");
      vi.setSystemTime(Date.now() + HOUR);
      await suite.paid(f, String(invoice.id));
      await suite.sync(f);
      expect(await suite.terms(f)).toHaveLength(1);
      expect(await state()).toEqual([settled]);
    });

    it("o mensal pago encerra pela mesma regra", async () => {
      vi.setSystemTime(Date.UTC(2026, 9, 10, 12));
      const f = await fixture();
      const { customer } = await startCard(f);
      await openRow(f.t, f.organizationId, Date.now() - 5 * DAY);
      const sync = () => f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      await sync();
      expect((await rows(f.t, f.organizationId))[0]!.state).toBe("open");
      const sub = f.fake.subscribe(customer, "intermediate");
      f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
      await sync();
      expect((await rows(f.t, f.organizationId))[0]!.state).toBe("recovered");
    });

    it("paga depois do encerramento, a fatura fica retida e a organização segue encerrada", async () => {
      const { f, suite, sub, state } = await card();
      const [row] = await state();
      const { slug } = (await f.t.run((ctx) => ctx.db.get("organizations", f.organizationId)))!;
      await f.owner.mutation(api.organizationClosure.close, {
        organizationId: f.organizationId,
        confirmation: slug,
      });
      suite.annualStart(f, sub.id);
      await suite.sync(f);
      expect(await suite.terms(f)).toEqual([]);
      expect(await suite.grants(f)).toMatchObject([
        { state: "blocked", code: "ORGANIZATION_CLOSED" },
      ]);
      expect((await state())[0]!.state).toBe("open");
      await f.t.mutation(internal.delinquency.check, {
        delinquencyId: row!._id,
        generation: row!.generation,
      });
      expect((await state())[0]!.state).toBe("closed");
      expect(await closure(f.t, f.organizationId)).not.toBeNull();
    });
  });
});

describe("O prazo no contexto da organização (#1041)", () => {
  const reader = (slug: string) => async (client: Awaited<ReturnType<typeof signedIn>>["client"]) =>
    (await client.query(api.organizations.context, { slug, contextKey: "k" }))?.delinquency;
  const slugOf = (t: PlatformTest, organizationId: Id<"organizations">) =>
    t.run(async (ctx) => (await ctx.db.get("organizations", organizationId))!.slug);
  it("owner e admin leem as datas gravadas; os outros papéis, só a quem recorrer; quem é de fora, nada", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const read = reader(await slugOf(t, organizationId));
    const before = await person(t, organizationId, "owner");
    expect(await read(before)).toBeNull();
    const dueAt = await due(t, organizationId);

    const dates = { canAct: true, dueAt, closeAt: dueAt + 70 * DAY, covered: [] };
    for (const role of ["owner", "admin"] as const)
      expect(await read(await person(t, organizationId, role))).toEqual(dates);
    for (const role of ["developer", "operator", "viewer"] as const)
      expect(await read(await person(t, organizationId, role))).toEqual({
        canAct: false,
        covered: [],
      });

    // Another organization's owner and a login without membership read no context at all; the
    // other organization, up to date, has no deadline of its own.
    const other = await organization(t, { endsIn: 300 * DAY });
    const outsider = await person(t, other, "owner");
    const query = { slug: await slugOf(t, organizationId), contextKey: "k" };
    expect(await outsider.query(api.organizations.context, query)).toBeNull();
    expect(await reader(await slugOf(t, other))(outsider)).toBeNull();
    const { client: stranger } = await signedIn(t);
    expect(await stranger.query(api.organizations.context, query)).toBeNull();
  });

  /** What the console shows at `at`, with the vigencies the server sent. */
  const visible = (standing: Awaited<ReturnType<ReturnType<typeof reader>>>, at: number) =>
    !!standing && !standing.covered.some((term) => planInForce(term, at));

  // Until the owner's decision of 27/12/2026 (#1375), a plan undone the same day left the closure
  // due, and whether it did depended on when the weekly check ran.
  it("o plano contratado tira o prazo na hora, e desfeito no mesmo dia não o traz de volta", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const read = reader(await slugOf(t, organizationId));
    const dueAt = await due(t, organizationId);
    const owner = await person(t, organizationId, "owner");
    expect(visible(await read(owner), Date.now())).toBe(true);
    const termId = await contractAnnual(t, organizationId);
    expect(await read(owner)).toBeNull();
    await rescindAnnual(t, termId);
    expect(await read(owner)).toBeNull();
    expect(await rows(t, organizationId)).toMatchObject([{ state: "recovered", dueAt }]);
  });

  it("um plano atribuído esconde o prazo só durante a vigência, sem gravação ao começar nem ao acabar", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const read = reader(await slugOf(t, organizationId));
    await due(t, organizationId);
    const [startsAt, endsAt] = [Date.now() + HOUR, Date.now() + 3 * HOUR];
    await t.mutation(internal.usage.assignPlan, {
      organizationId,
      name: "Plano temporário sintético",
      startsAt,
      endsAt,
      limits: { imports: 100, captures: 0, registry: 0, bytes: 1e8, deliveries: 0 },
      concurrency: 1,
      actor: "test",
      reason: "plano temporário sintético",
      expectedVersion: 1,
    });
    const standing = await read(await person(t, organizationId, "owner"));
    expect([startsAt - 1, startsAt, endsAt - 1, endsAt].map((at) => visible(standing, at))).toEqual(
      [true, false, false, true],
    );
    // The other roles hide it at the same instants, still without the due and close dates.
    expect(await read(await person(t, organizationId, "viewer"))).toEqual({
      canAct: false,
      covered: [{ startsAt, endsAt }],
    });
  });

  it("um termo anual pago esconde o prazo até o fim dele, mesmo antes de começar", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    await due(t, organizationId);
    const firstPeriod = Date.now() + DAY;
    const endsAt = termEndsAt(firstPeriod);
    await t.run((ctx) =>
      insertTerm(ctx, {
        organizationId,
        tier: "intermediate",
        firstPeriod,
        endsAt,
        segments: [],
        state: "scheduled",
        source: "stripe",
        references: ["synthetic-delinquency-notice-term"],
        paidCents: 149_000,
        purchasedAt: Date.now(),
      }),
    );
    const standing = await reader(await slugOf(t, organizationId))(
      await person(t, organizationId, "owner"),
    );
    expect([Date.now(), endsAt - 1, endsAt].map((at) => visible(standing, at))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("com o encerramento adiado, o prazo vencido segue como gravado; encerrada, sai", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const read = reader(await slugOf(t, organizationId));
    const dueAt = await due(t, organizationId);
    // The card subscription still being charged postpones the closure a day at a time.
    await pass(t, dueAt + 72 * DAY - Date.now());
    expect(await closure(t, organizationId)).toBeNull();
    const owner = await person(t, organizationId, "owner");
    expect(await read(owner)).toEqual({
      canAct: true,
      dueAt,
      closeAt: dueAt + 70 * DAY,
      covered: [],
    });

    await subscription(t, organizationId, "canceled");
    vi.advanceTimersByTime(DAY + 1);
    await t.finishInProgressScheduledFunctions();
    expect(await closure(t, organizationId)).not.toBeNull();
    const context = await owner.query(api.organizations.context, {
      slug: await slugOf(t, organizationId),
      contextKey: "k",
    });
    expect(context?.delinquency ?? null).toBeNull();
  });
});
