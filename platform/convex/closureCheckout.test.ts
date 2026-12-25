import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { UNREAD_PAYMENT_LIMIT } from "./organizationClosure";
import { SANDBOX_IDLE_DAYS, SANDBOX_NOTICE_DAYS } from "./sandboxClosure";
import { DAY } from "./lib/operationalAudit";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { annualCardSuite } from "../../tests/helpers/billingAnnualCard";
import {
  BILLING_ENVIRONMENT,
  SECRET_KEY,
  WEBHOOK_SECRET,
  beforeStripeCall,
  cycleInvoice,
  deliver,
  fixture,
  NOV_10,
  s,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
  type Json,
} from "../../tests/helpers/billing";

/**
 * Freecorps never closes an organization over a Checkout past its expiry that nobody read at
 * Stripe (#1269): it may have been paid. Synthetic Stripe from `tests/helpers/billing.ts`.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

type Act = (f: Fixture, customer: string, session: Json) => void;
const pay: Act = (f, customer) => {
  const { id } = f.fake.subscribe(customer, "intermediate");
  f.fake.invoice(startInvoice(customer, id, f.organizationId, 14900));
};
const unpaid: Act = (_f, _customer, session) => (session.status = "expired");

/** A Checkout opened, then `act` 30 s before it expires with no event, and the clock past it. */
async function overdue(act: Act) {
  const f = await fixture();
  const { customer } = await startCard(f);
  const session = [...f.fake.state.sessions.values()][0]!;
  const expiresAt = Number(session.expires_at) * 1000;
  vi.setSystemTime(expiresAt - 30_000);
  act(f, customer, session);
  vi.setSystemTime(expiresAt + 1000);
  return { f, customer, path: `/v1/checkout/sessions/${String(session.id)}` };
}
/** An open delinquency whose 70 days end now, with its check scheduled. */
const delinquent = (f: Fixture) =>
  f.t.run(async (ctx) => {
    const now = Date.now();
    const mail = { state: "skipped" as const, recipients: 0, confirmed: 0, withheld: 0 };
    const delinquencyId = await ctx.db.insert("delinquencies", {
      organizationId: f.organizationId,
      dueAt: now - 70 * DAY,
      closeAt: now,
      state: "open",
      dueMail: mail,
      reminderMail: mail,
      generation: 1,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.delinquency.check, { delinquencyId, generation: 1 });
  });
/** An idle closure notice whose term ends now, of an organization quiet since before it. */
const dueNotice = (f: Fixture, kind?: "free_idle"): Promise<Id<"sandboxClosureNotices">> =>
  f.t.run(async (ctx) => {
    const now = Date.now();
    const { organizationId } = f;
    const idleSince = now - (SANDBOX_IDLE_DAYS + SANDBOX_NOTICE_DAYS) * DAY;
    await ctx.db.patch("organizations", organizationId, { updatedAt: idleSince });
    // `free_idle` is for an organization with Production.
    if (kind)
      await ctx.db.insert("usageTotals", {
        organizationId,
        environment: "production",
        period: "2026-01",
        metric: "imports",
        committed: 1,
        reserved: 0,
        updatedAt: idleSince,
        startedAt: idleSince,
      });
    return ctx.db.insert("sandboxClosureNotices", {
      organizationId,
      key: "synthetic-due-notice",
      ...(kind ? { kind } : {}),
      state: "notice",
      version: 1,
      noticeAt: now - SANDBOX_NOTICE_DAYS * DAY,
      closeAt: now,
      updatedAt: now,
      noticeMail: { state: "skipped", recipients: 0, confirmed: 0, withheld: 0 },
    });
  });
const closeAsOperator = (f: Fixture) =>
  f.t.mutation(internal.organizationClosure.closeByOperator, {
    organizationId: f.organizationId,
    actor: "operacao-sintetica",
    reason: "Sobra sintética do teste de carga",
  });
/** Passes `ms` an hour at a time and runs what became due, including what that schedules now. */
async function pass(f: Fixture, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    vi.advanceTimersByTime(Math.min(60 * 60_000, end - Date.now()));
    for (let i = 0; i < 4; i++) {
      await f.t.finishInProgressScheduledFunctions();
      vi.advanceTimersByTime(1);
    }
  }
}
const read = (f: Fixture) =>
  f.t.run(async (ctx) => ({
    closures: (await ctx.db.query("organizationClosures").collect()).length,
    delinquency: (await ctx.db.query("delinquencies").first())?.state,
    checkouts: (await ctx.db.query("billingCheckouts").collect()).map((row) => row.state),
  }));

describe("Encerramento por inadimplência com Checkout vencido sem leitura (#1269)", () => {
  it("pago pouco antes de vencer e sem aviso, espera a conferência e não encerra", async () => {
    const { f } = await overdue(pay);
    await delinquent(f);
    await pass(f, 2 * DAY);
    expect(await read(f)).toEqual({
      closures: 0,
      delinquency: "recovered",
      checkouts: ["complete"],
    });
    expect(await f.plan()).toMatchObject({ catalogTier: "intermediate" });
    expect(f.fake.state.subscriptions[0]!.status).toBe("active");
  });

  it("vencido sem pagamento, a conferência o fecha e a verificação seguinte encerra", async () => {
    const { f } = await overdue(unpaid);
    await delinquent(f);
    await pass(f, 60_000);
    expect(await read(f)).toEqual({ closures: 0, delinquency: "open", checkouts: ["expired"] });
    await pass(f, DAY);
    expect((await read(f)).closures).toBe(1);
  });

  it("com o Stripe fora do ar, continua esperando; quando ele volta, o pagamento é lido", async () => {
    const { f, path } = await overdue(pay);
    f.fake.state.failPaths = [path];
    await delinquent(f);
    await pass(f, 5 * DAY);
    expect(await read(f)).toEqual({ closures: 0, delinquency: "open", checkouts: ["open"] });
    f.fake.state.failPaths = [];
    await pass(f, 2 * DAY);
    expect(await read(f)).toMatchObject({ closures: 0, delinquency: "recovered" });
  });

  it("sem resposta nenhuma do Stripe, a espera acaba no limite, contado da primeira", async () => {
    const { f, path } = await overdue(unpaid);
    f.fake.state.failPaths = [path];
    // The session is long past its expiry when the 70 days end: the wait still starts then.
    vi.advanceTimersByTime(3 * UNREAD_PAYMENT_LIMIT);
    await delinquent(f);
    await pass(f, UNREAD_PAYMENT_LIMIT + DAY - 60_000);
    expect((await read(f)).closures).toBe(0);
    await pass(f, DAY);
    expect((await read(f)).closures).toBe(1);
  });

  it("verificação que roda no meio da conferência ainda espera o resultado dela", async () => {
    const { f } = await overdue(pay);
    await delinquent(f);
    const check = beforeStripeCall(2, async () => {
      const row = (await f.t.run((ctx) => ctx.db.query("delinquencies").first()))!;
      await f.t.mutation(internal.delinquency.check, {
        delinquencyId: row._id,
        generation: row.generation,
      });
    });
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect(check.fired()).toBe(true);
    await pass(f, 2 * DAY);
    expect(await read(f)).toMatchObject({ closures: 0, delinquency: "recovered" });
  });

  it.each([
    ["antes", -DAY / 2],
    ["depois", DAY / 2],
  ])(
    "cobrança desligada e religada pouco %s do limite: o Stripe é lido antes de encerrar",
    async (_, shift) => {
      const { f } = await overdue(pay);
      vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
      vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
      await delinquent(f);
      await pass(f, UNREAD_PAYMENT_LIMIT + shift);
      expect(await read(f)).toEqual({ closures: 0, delinquency: "open", checkouts: ["open"] });
      vi.stubEnv("STRIPE_BILLING_SECRET_KEY", SECRET_KEY);
      vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", WEBHOOK_SECRET);
      await pass(f, 2 * DAY);
      expect(await read(f)).toMatchObject({ closures: 0, delinquency: "recovered" });
    },
  );

  it("com a cobrança desligada de vez, a espera também acaba", async () => {
    const { f } = await overdue(unpaid);
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
    await delinquent(f);
    await pass(f, UNREAD_PAYMENT_LIMIT + 2 * DAY);
    expect((await read(f)).closures).toBe(1);
  });

  it("com a cobrança mal configurada, espera e lê o pagamento quando ela é corrigida", async () => {
    const { f } = await overdue(pay);
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "invalid");
    await delinquent(f);
    await pass(f, 2 * DAY);
    expect(await read(f)).toEqual({ closures: 0, delinquency: "open", checkouts: ["open"] });
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", SECRET_KEY);
    await pass(f, 2 * DAY);
    expect(await read(f)).toMatchObject({ closures: 0, delinquency: "recovered" });
  });

  it("chave que só passa a ler a sessão depois do limite: o Stripe é lido antes de encerrar", async () => {
    const { f } = await overdue(unpaid);
    const session = (sessionId: string) =>
      f.t.run(async (ctx) => {
        const row = (await ctx.db.query("billingCheckouts").first())!;
        await ctx.db.patch("billingCheckouts", row._id, { sessionId });
        return row.sessionId!;
      });
    // The mode of the session stands in for the one of the key, never live in a local profile.
    const own = await session("cs_live_other");
    await delinquent(f);
    await pass(f, UNREAD_PAYMENT_LIMIT + DAY / 2);
    await session(own);
    // Within an hour a check would close it: it asks again instead, and that conference reads the
    // session.
    await pass(f, 60 * 60_000);
    expect(await read(f)).toEqual({ closures: 0, delinquency: "open", checkouts: ["expired"] });
  });

  it("sessão real sob uma chave de teste, que não a lê, segura o encerramento até o limite", async () => {
    const { f } = await overdue(unpaid);
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingCheckouts").first())!;
      await ctx.db.patch("billingCheckouts", row._id, { sessionId: "cs_live_other" });
    });
    await delinquent(f);
    await pass(f, UNREAD_PAYMENT_LIMIT);
    expect((await read(f)).closures).toBe(0);
    await pass(f, 2 * DAY);
    expect((await read(f)).closures).toBe(1);
  });
});

describe("Encerramento pela Freecorps com Checkout vencido sem leitura (#1269)", () => {
  const operator = closeAsOperator;
  const waiting = { waiting: "CHECKOUT_UNCONFIRMED" };
  const conferred = (f: Fixture) => pass(f, 60_000);

  it("closeByOperator espera a conferência e recusa quando a sessão foi paga", async () => {
    const paid = (await overdue(pay)).f;
    expect(await operator(paid)).toEqual(waiting);
    await conferred(paid);
    await expect(operator(paid)).rejects.toThrow("PAID_PLAN");
    expect((await read(paid)).closures).toBe(0);
  });

  it("closeByOperator encerra na repetição quando a sessão não foi paga", async () => {
    const { f } = await overdue(unpaid);
    expect(await operator(f)).toEqual(waiting);
    expect((await read(f)).closures).toBe(0);
    await conferred(f);
    expect(await operator(f)).toMatchObject({ exportUntil: expect.any(Number) });
  });

  it("closeByOperator deixa de esperar no limite, mesmo sem resposta do Stripe", async () => {
    const { f, path } = await overdue(unpaid);
    f.fake.state.failPaths = [path];
    expect(await operator(f)).toEqual(waiting);
    await pass(f, UNREAD_PAYMENT_LIMIT - DAY);
    expect(await operator(f)).toEqual(waiting);
    // Past the limit, one last conference, with a day to answer.
    await pass(f, DAY);
    expect(await operator(f)).toEqual(waiting);
    await pass(f, DAY - 60_000);
    expect(await operator(f)).toEqual(waiting);
    await pass(f, 60_000);
    expect(await operator(f)).toMatchObject({ exportUntil: expect.any(Number) });
  });

  it("repetido só uma vez por semana, closeByOperator também chega ao limite", async () => {
    const { f, path } = await overdue(unpaid);
    f.fake.state.failPaths = [path];
    for (let week = 0; week < 3; week++) {
      expect(await operator(f)).toEqual(waiting);
      await pass(f, 7 * DAY);
    }
    expect(await operator(f)).toMatchObject({ exportUntil: expect.any(Number) });
  });

  it("repetido muito depois do limite, closeByOperator ainda confere antes de encerrar", async () => {
    const { f } = await overdue(pay);
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
    expect(await operator(f)).toEqual(waiting);
    await conferred(f);
    vi.setSystemTime(Date.now() + 2 * UNREAD_PAYMENT_LIMIT);
    expect(await operator(f)).toEqual(waiting);
    await conferred(f);
    vi.setSystemTime(Date.now() + 2 * UNREAD_PAYMENT_LIMIT);
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", SECRET_KEY);
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", WEBHOOK_SECRET);
    expect(await operator(f)).toEqual(waiting);
    await conferred(f);
    expect((await read(f)).checkouts).toEqual(["complete"]);
    expect((await read(f)).closures).toBe(0);
  });

  it.each([
    ["pago, cancela o aviso", pay, { state: "cancelled", cancelled: "paid_plan" }, 0],
    ["sem pagamento, encerra", unpaid, { state: "closed" }, 1],
  ] as const)("organização só com Sandbox: %s, depois da conferência", async (_, act, end, n) => {
    vi.stubEnv("FNFE_COLD_ARCHIVE", "enabled");
    const { f } = await overdue(act);
    const noticeId = await dueNotice(f);
    const close = () => f.t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 });
    expect(await close()).toEqual({ state: "notice", ...waiting });
    expect((await read(f)).closures).toBe(0);
    await conferred(f);
    expect(await close()).toMatchObject(end);
    expect((await read(f)).closures).toBe(n);
  });
});

describe("Encerramento pela Freecorps com pagamento retido para uma pessoa (#1291)", () => {
  const { annualCard, annualStart, sync } = annualCardSuite();
  /** A year paid with the wrong amount: the money is held, and its subscription is cancelled. */
  async function held() {
    vi.stubEnv("FNFE_COLD_ARCHIVE", "enabled");
    const f = await fixture();
    const sub = await annualCard(f);
    annualStart(f, sub.id, { amount: 148000 });
    await sync(f);
    await pass(f, 60_000);
    const grant = (await f.t.run((ctx) => ctx.db.query("billingGrants").first()))!;
    expect(grant).toMatchObject({ state: "blocked", subscriptionStop: { state: "done" } });
    return { f, grantId: grant._id };
  }
  /** 20 newer invoices that need nobody, enough to push the held one out of a short list. */
  const newerInvoices = (f: Fixture) =>
    f.t.run(async (ctx) => {
      for (let i = 0; i < 20; i++)
        await ctx.db.insert("billingGrants", {
          organizationId: f.organizationId,
          invoiceId: `in_newer_${i}`,
          tier: null,
          period: null,
          amountCents: 0,
          state: "skipped",
          createdAt: Date.now(),
        });
    });
  const byNotice = async (f: Fixture, kind?: "free_idle") => {
    const noticeId = await dueNotice(f, kind);
    return () => f.t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 });
  };

  it.each([
    ["closeByOperator", async (f: Fixture) => () => closeAsOperator(f)],
    ["aviso de Sandbox", (f: Fixture) => byNotice(f)],
    ["aviso de Gratuito parado", (f: Fixture) => byNotice(f, "free_idle")],
  ])("%s não encerra e diz o que resolver; resolvido, a repetição encerra", async (_, prepare) => {
    const { f, grantId } = await held();
    await newerInvoices(f);
    const close = await prepare(f);
    for (let i = 0; i < 2; i++)
      expect(await close()).toMatchObject({
        waiting: "HELD_PAYMENT",
        payments: [{ grantId, code: "AMOUNT_MISMATCH", amountCents: 148000 }],
        resolution: expect.stringContaining("billing:resolveReview"),
      });
    expect((await read(f)).closures).toBe(0);
    await f.t.mutation(internal.billing.resolveReview, { grantId, actor: "synthetic-operator" });
    expect(await close()).not.toHaveProperty("waiting");
    expect((await read(f)).closures).toBe(1);
  });

  it("inadimplência também espera o pagamento retido antes do vencimento", async () => {
    const { f, grantId } = await held();
    vi.setSystemTime(Date.now() + 71 * DAY);
    await delinquent(f);
    await pass(f, 2 * DAY);
    expect(await read(f)).toMatchObject({ closures: 0, delinquency: "open" });
    await f.t.mutation(internal.billing.resolveReview, { grantId, actor: "synthetic-operator" });
    await pass(f, DAY);
    expect((await read(f)).closures).toBe(1);
  });

  it("Checkout vencido que a conferência mostra pago e bloqueado passa a esperar uma pessoa", async () => {
    const { f } = await overdue((f, customer) => {
      const { id } = f.fake.subscribe(customer, "intermediate");
      // Less than the Checkout priced (`AMOUNT_MISMATCH`).
      const invoice = startInvoice(customer, id, f.organizationId, 14900);
      f.fake.invoice({ ...invoice, amount_paid: 14800 });
      // Cancelled at Stripe afterwards: no plan is being paid for.
      f.fake.state.subscriptions[0]!.status = "canceled";
    });
    expect(await closeAsOperator(f)).toEqual({ waiting: "CHECKOUT_UNCONFIRMED" });
    await pass(f, 60_000);
    expect(await closeAsOperator(f)).toMatchObject({ waiting: "HELD_PAYMENT" });
    expect((await read(f)).closures).toBe(0);
  });

  const closeAsOwner = async (f: Fixture) => {
    const { slug } = (await f.t.run((ctx) => ctx.db.get("organizations", f.organizationId)))!;
    await f.owner.mutation(api.organizationClosure.close, {
      organizationId: f.organizationId,
      confirmation: slug,
    });
  };
  /** The payments of closed organizations the operator was told of (#1312). */
  const alerts = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("platformErrors").collect()).filter(
        (row) => row.kind === "ClosedOrganizationHeldPayment",
      ),
    );
  const listed = (f: Fixture) => f.t.query(internal.operatorSummary.heldPayments, {});

  it("o pedido do owner não espera, avisa o operador, e a cobrança fica na lista depois do expurgo", async () => {
    const { f, grantId } = await held();
    await closeAsOwner(f);
    expect((await read(f)).closures).toBe(1);
    await pass(f, 60_000);
    const [alert, ...others] = await alerts(f);
    expect(others).toEqual([]);
    expect(alert).toMatchObject({ channel: "server", count: 1 });
    // Kept outside the organization's purge: nothing in it says whose payment it is.
    expect(JSON.stringify(alert)).not.toContain(f.organizationId);
    expect(JSON.stringify(alert)).not.toContain(grantId);
    await pass(f, 40 * DAY);
    expect(await f.t.run((ctx) => ctx.db.query("organizations").first())).toBeNull();
    expect(await listed(f)).toMatchObject({
      payments: [{ grantId, organizationId: f.organizationId, closure: { state: "purged" } }],
      capped: false,
    });
    await f.t.mutation(internal.billing.resolveReview, { grantId, actor: "synthetic-operator" });
    expect(await listed(f)).toEqual({ payments: [], capped: false });
  });

  it("sem pagamento retido, ou com ele resolvido, o pedido do owner não avisa ninguém", async () => {
    const { f, grantId } = await held();
    await f.t.mutation(internal.billing.resolveReview, { grantId, actor: "synthetic-operator" });
    await closeAsOwner(f);
    await pass(f, 60_000);
    expect(await alerts(f)).toEqual([]);
  });

  it.each([
    ["encerramento", 60_000, "closing"],
    ["expurgo", 40 * DAY, "purged"],
  ])("pagamento que só fica retido depois do %s também avisa", async (_, wait, state) => {
    const { f, grantId } = await held();
    await closeAsOwner(f);
    await pass(f, wait);
    // The alert of the closure itself leaves 30 days later.
    const before = (await alerts(f)).length;
    const { customerId } = (await f.t.run((ctx) => ctx.db.query("billingAccounts").first()))!;
    const { id } = f.fake.subscribe(customerId, "intermediate");
    f.fake.invoice(startInvoice(customerId, id, f.organizationId, 14900));
    for (let i = 0; i < 2; i++) {
      await sync(f);
      await pass(f, 2 * 60_000);
    }
    // Weighed once: the second conference tells nothing new.
    expect(await alerts(f)).toHaveLength(before + 1);
    const { payments } = await listed(f);
    expect(payments).toHaveLength(2);
    expect(payments[0]).toMatchObject({ grantId });
    expect(payments[1]).toMatchObject({
      code: "ORGANIZATION_CLOSED",
      amountCents: 14900,
      closure: { state },
    });
  });
});

describe("Encerramento pela Freecorps com fatura que a conferência não leu (#1311)", () => {
  const INVOICES = "/v1/invoices";
  const sync = (f: Fixture) =>
    f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  /**
   * A renewal left unpaid, whose subscription Stripe cancelled: its open invoice can still be paid
   * by its link (checked in Stripe's test mode). The last conference read it open, long ago.
   */
  async function openInvoice() {
    vi.stubEnv("FNFE_COLD_ARCHIVE", "enabled");
    const f = await fixture();
    const { customer } = await startCard(f);
    const { id } = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, id, f.organizationId, 14900));
    await sync(f);
    // Runs what the end of the plan scheduled: its write would count as activity later.
    vi.advanceTimersByTime(NOV_10 + DAY - Date.now());
    await f.t.finishInProgressScheduledFunctions();
    const invoice: Json = f.fake.invoice({
      ...cycleInvoice(customer, id, NOV_10),
      status: "open",
      amount_paid: 0,
    });
    f.fake.state.subscriptions[0]!.status = "canceled";
    await sync(f);
    const account = await f.t.run((ctx) => ctx.db.query("billingAccounts").first());
    expect(account).toMatchObject({ openInvoice: { id: invoice.id } });
    vi.setSystemTime(NOV_10 + 70 * DAY);
    const payByLink = () =>
      Object.assign(invoice, {
        status: "paid",
        amount_paid: 14900,
        status_transitions: { paid_at: s(Date.now()) },
      });
    const event = () =>
      deliver(f, { type: "invoice.paid", data: { object: { id: invoice.id, customer } } });
    return { f, payByLink, event };
  }
  const waiting = { waiting: "PAYMENT_UNCONFIRMED" };
  const minutes = (f: Fixture) => pass(f, 60_000);

  it.each(["closeByOperator", "aviso de Sandbox"])(
    "%s: fatura paga pelo link sem aviso adia, e a conferência a deixa para uma pessoa",
    async (path) => {
      const { f, payByLink } = await openInvoice();
      const noticeId = await dueNotice(f);
      const close = () =>
        path === "closeByOperator"
          ? closeAsOperator(f)
          : f.t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 });
      payByLink();
      expect(await close()).toMatchObject(waiting);
      await minutes(f);
      expect(await close()).toMatchObject({
        waiting: "HELD_PAYMENT",
        payments: [{ code: "LATE_PAYMENT", amountCents: 14900 }],
      });
      expect((await read(f)).closures).toBe(0);
    },
  );

  it("fatura antiga paga atrás de 20 mais novas já pesadas também não deixa encerrar (#1318)", async () => {
    const { f, payByLink } = await openInvoice();
    const { customerId } = (await f.t.run((ctx) => ctx.db.query("billingAccounts").first()))!;
    for (let i = 0; i < 25; i++) f.fake.invoice({ customer: customerId, amount_paid: 0 });
    await sync(f);
    payByLink();
    vi.advanceTimersByTime(3 * 60 * 60_000);
    expect(await closeAsOperator(f)).toEqual(waiting);
    await minutes(f);
    expect(await closeAsOperator(f)).toMatchObject({
      waiting: "HELD_PAYMENT",
      payments: [{ code: "LATE_PAYMENT", amountCents: 14900 }],
    });
    expect((await read(f)).closures).toBe(0);
  });

  it("conferência recente de antes de as faturas pendentes serem anotadas não basta (#1318)", async () => {
    const { f } = await openInvoice();
    await sync(f);
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingConferences").first())!;
      await ctx.db.patch("billingConferences", row._id, { unsettledInvoices: undefined });
    });
    expect(await closeAsOperator(f)).toEqual(waiting);
    await minutes(f);
    expect(await closeAsOperator(f)).toMatchObject({ exportUntil: expect.any(Number) });
  });

  it("inadimplência: fatura paga pelo link sem aviso não encerra", async () => {
    const { f, payByLink } = await openInvoice();
    payByLink();
    await delinquent(f);
    await pass(f, 3 * DAY);
    expect(await read(f)).toMatchObject({ closures: 0, delinquency: "open" });
  });

  it("fatura que nunca é paga não adia: a conferência a lê em aberto e o encerramento segue", async () => {
    const { f } = await openInvoice();
    await delinquent(f);
    await minutes(f);
    expect((await read(f)).closures).toBe(0);
    await pass(f, 2 * 60 * 60_000);
    expect((await read(f)).closures).toBe(1);
  });

  it("paga depois da leitura, com o Stripe fora do ar, espera do evento recebido até a conferência", async () => {
    const { f, payByLink, event } = await openInvoice();
    expect(await closeAsOperator(f)).toEqual(waiting);
    await minutes(f);
    // Read just now, still open. It is paid before the operator repeats.
    payByLink();
    f.fake.state.failPaths = [INVOICES];
    await event();
    expect(await closeAsOperator(f)).toEqual(waiting);
    await minutes(f);
    const state = () =>
      f.t.run(async (ctx) => (await ctx.db.query("billingEvents").collect()).map((e) => e.state));
    expect(await state()).toEqual(["received"]);
    expect(await closeAsOperator(f)).toEqual(waiting);
    await pass(f, 2 * DAY);
    expect(await state()).toEqual(["failed"]);
    expect(await closeAsOperator(f)).toEqual(waiting);
    f.fake.state.failPaths = [];
    await pass(f, DAY / 2);
    expect(await closeAsOperator(f)).toMatchObject({ waiting: "HELD_PAYMENT" });
    expect((await read(f)).closures).toBe(0);
  });

  it.each(["received", "failed"] as const)(
    "evento %s chegado depois da leitura recente adia; o anterior a ela, não",
    async (state) => {
      const { f } = await openInvoice();
      await sync(f);
      const eventId = await f.t.run(async (ctx) => {
        const now = Date.now() + 1000;
        const { customerId } = (await ctx.db.query("billingAccounts").first())!;
        return ctx.db.insert("billingEvents", {
          stripeEventId: "evt_after_read",
          type: "invoice.paid",
          livemode: false,
          objectId: "in_synthetic",
          customerId,
          state,
          review: false,
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        });
      });
      expect(await closeAsOperator(f)).toEqual(waiting);
      await f.t.run((ctx) =>
        ctx.db.patch("billingEvents", eventId, { createdAt: Date.now() - DAY }),
      );
      expect(await closeAsOperator(f)).toMatchObject({ exportUntil: expect.any(Number) });
    },
  );

  it("conta real sob uma chave de teste, que não a lê, espera até o limite", async () => {
    const { f } = await openInvoice();
    await f.t.run(async (ctx) => {
      const account = (await ctx.db.query("billingAccounts").first())!;
      await ctx.db.patch("billingAccounts", account._id, { livemode: true });
    });
    await delinquent(f);
    await pass(f, UNREAD_PAYMENT_LIMIT);
    expect((await read(f)).closures).toBe(0);
    await pass(f, 2 * DAY);
    expect((await read(f)).closures).toBe(1);
  });

  it("sem resposta do Stripe, a inadimplência espera até o limite e então encerra", async () => {
    const { f } = await openInvoice();
    f.fake.state.failPaths = [INVOICES];
    await delinquent(f);
    await pass(f, UNREAD_PAYMENT_LIMIT + DAY - 60_000);
    expect(await read(f)).toMatchObject({ closures: 0, delinquency: "open" });
    await pass(f, 2 * 60 * 60_000);
    expect((await read(f)).closures).toBe(1);
  });

  it("uma resposta do Stripe encerra a espera, e a queda seguinte conta outro prazo", async () => {
    const { f } = await openInvoice();
    f.fake.state.failPaths = [INVOICES];
    expect(await closeAsOperator(f)).toEqual(waiting);
    await pass(f, UNREAD_PAYMENT_LIMIT - DAY);
    f.fake.state.failPaths = [];
    await pass(f, DAY / 2);
    f.fake.state.failPaths = [INVOICES];
    await pass(f, 3 * DAY);
    for (let day = 0; day < 3; day++) {
      expect(await closeAsOperator(f)).toEqual(waiting);
      await pass(f, DAY);
    }
    f.fake.state.failPaths = [];
    expect(await closeAsOperator(f)).toEqual(waiting);
    await minutes(f);
    expect(await closeAsOperator(f)).toMatchObject({ exportUntil: expect.any(Number) });
  });
});
