import { describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { UNREAD_CHECKOUT_LIMIT } from "./organizationClosure";
import { SANDBOX_IDLE_DAYS, SANDBOX_NOTICE_DAYS } from "./sandboxClosure";
import { DAY } from "./lib/operationalAudit";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  SECRET_KEY,
  WEBHOOK_SECRET,
  beforeStripeCall,
  fixture,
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
    vi.advanceTimersByTime(3 * UNREAD_CHECKOUT_LIMIT);
    await delinquent(f);
    await pass(f, UNREAD_CHECKOUT_LIMIT + DAY - 60_000);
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
      await pass(f, UNREAD_CHECKOUT_LIMIT + shift);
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
    await pass(f, UNREAD_CHECKOUT_LIMIT + 2 * DAY);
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
    await pass(f, UNREAD_CHECKOUT_LIMIT + DAY / 2);
    await session(own);
    // The next check would close it: it asks again instead, and that conference reads the session.
    await pass(f, DAY);
    expect(await read(f)).toEqual({ closures: 0, delinquency: "open", checkouts: ["expired"] });
  });

  it("sessão real sob uma chave de teste, que não a lê, segura o encerramento até o limite", async () => {
    const { f } = await overdue(unpaid);
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("billingCheckouts").first())!;
      await ctx.db.patch("billingCheckouts", row._id, { sessionId: "cs_live_other" });
    });
    await delinquent(f);
    await pass(f, UNREAD_CHECKOUT_LIMIT);
    expect((await read(f)).closures).toBe(0);
    await pass(f, 2 * DAY);
    expect((await read(f)).closures).toBe(1);
  });
});

describe("Encerramento pela Freecorps com Checkout vencido sem leitura (#1269)", () => {
  const operator = (f: Fixture) =>
    f.t.mutation(internal.organizationClosure.closeByOperator, {
      organizationId: f.organizationId,
      actor: "operacao-sintetica",
      reason: "Sobra sintética do teste de carga",
    });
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
    await pass(f, UNREAD_CHECKOUT_LIMIT - DAY);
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
    vi.setSystemTime(Date.now() + 2 * UNREAD_CHECKOUT_LIMIT);
    expect(await operator(f)).toEqual(waiting);
    await conferred(f);
    vi.setSystemTime(Date.now() + 2 * UNREAD_CHECKOUT_LIMIT);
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
    const noticeId: Id<"sandboxClosureNotices"> = await f.t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.patch("organizations", f.organizationId, {
        updatedAt: now - (SANDBOX_IDLE_DAYS + SANDBOX_NOTICE_DAYS) * DAY,
      });
      return ctx.db.insert("sandboxClosureNotices", {
        organizationId: f.organizationId,
        key: "synthetic-overdue-checkout",
        state: "notice",
        version: 1,
        noticeAt: now - SANDBOX_NOTICE_DAYS * DAY,
        closeAt: now,
        updatedAt: now,
        noticeMail: { state: "skipped", recipients: 0, confirmed: 0, withheld: 0 },
      });
    });
    const close = () => f.t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 });
    expect(await close()).toEqual({ state: "notice", ...waiting });
    expect((await read(f)).closures).toBe(0);
    await conferred(f);
    expect(await close()).toMatchObject(end);
    expect((await read(f)).closures).toBe(n);
  });
});
