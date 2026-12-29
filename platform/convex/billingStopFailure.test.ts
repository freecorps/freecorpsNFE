import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { annualCardSuite } from "../../tests/helpers/billingAnnualCard";
import {
  BILLING_ENVIRONMENT,
  SECRET_KEY,
  WEBHOOK_SECRET,
  fixture,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
} from "../../tests/helpers/billing";

/**
 * A stop asked while the billing configuration is broken or absent is not lost (#1437): it is
 * retried as when Stripe does not answer, and then flagged for a person. A failure that persists,
 * of a stop or of a conference, reaches the operator by e-mail. Synthetic Stripe and mail.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const keys = {
  invalid: () => vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "synthetic-not-a-key"),
  absent: () => {
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", undefined);
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", undefined);
  },
  valid: () => {
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", SECRET_KEY);
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", WEBHOOK_SECRET);
  },
};
/** Passes `ms` and runs only what was scheduled until then. */
async function pass(f: Fixture, ms: number) {
  vi.advanceTimersByTime(ms);
  await f.t.finishInProgressScheduledFunctions();
}
/** Every retry of a stop: 15 to 75 minutes apart. */
async function exhaust(f: Fixture) {
  for (let attempt = 0; attempt <= 5; attempt++) await pass(f, attempt * 15 * MINUTE + 1000);
}
const jobs = (f: Fixture, name: string) =>
  f.t.run(
    async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name === `billing:${name}` && job.state.kind === "pending",
      ).length,
  );
const close = async (f: Fixture) => {
  const { slug } = (await f.t.run((ctx) => ctx.db.get("organizations", f.organizationId)))!;
  await f.owner.mutation(api.organizationClosure.close, {
    organizationId: f.organizationId,
    confirmation: slug,
  });
};
const cancellations = (f: Fixture, id: string) =>
  f.fake.sent(`/v1/subscriptions/${id}`, "DELETE").length;

type Stop = {
  /** Asks for the stop, already scheduled when it returns; the key is broken by `broken`. */
  ask: (
    f: Fixture,
    broken: () => void,
  ) => Promise<{
    /** What the organization's rows say of the stop. */
    mark: () => Promise<string | null>;
    /** How many times Stripe was asked to end it. */
    ended: () => number;
    /** The operator's repetition. */
    repeat: () => Promise<unknown>;
  }>;
  waiting: string | null;
  failed: string;
};
const stops: Record<string, Stop> = {
  stopForClosure: {
    waiting: null,
    failed: "SUBSCRIPTION_STOP_FAILED",
    ask: async (f, broken) => {
      const { customer } = await startCard(f);
      const sub = f.fake.subscribe(customer, "intermediate");
      f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
      await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      broken();
      await close(f);
      return {
        mark: () =>
          f.t.run(
            async (ctx) =>
              (await ctx.db.query("organizationClosures").first())?.billingStopFailed?.code ?? null,
          ),
        ended: () => cancellations(f, sub.id),
        repeat: () =>
          f.t.action(internal.billing.stopForClosure, {
            organizationId: f.organizationId,
            attempt: 0,
          }),
      };
    },
  },
  stopTermRenewal: {
    waiting: null,
    failed: "SUBSCRIPTION_STOP_FAILED",
    ask: async (f, broken) => {
      const card = annualCardSuite();
      const sub = await card.annualCard(f);
      card.annualStart(f, sub.id);
      await card.sync(f);
      const [term] = await card.terms(f);
      broken();
      await card.rescind(f, term!._id);
      return {
        mark: async () => (await card.terms(f))[0]?.rescission?.renewalStopFailed?.code ?? null,
        ended: () => cancellations(f, sub.id),
        repeat: () =>
          f.t.action(internal.billing.stopTermRenewal, {
            organizationId: f.organizationId,
            subscriptionId: sub.id,
            attempt: 0,
          }),
      };
    },
  },
  stopBlockedAnnual: {
    waiting: "pending",
    failed: "failed",
    ask: async (f, broken) => {
      const card = annualCardSuite();
      const sub = await card.annualCard(f);
      card.annualStart(f, sub.id, { fields: { amount_paid: 1 } });
      await card.sync(f);
      broken();
      const [grant] = await card.grants(f);
      return {
        mark: async () => {
          const state = (await card.grants(f))[0]?.subscriptionStop?.state;
          return !state || state === "done" ? null : state;
        },
        ended: () => cancellations(f, sub.id),
        repeat: () =>
          f.t.action(internal.billing.stopBlockedAnnual, {
            organizationId: f.organizationId,
            grantId: grant!._id,
            attempt: 0,
          }),
      };
    },
  },
  expireCheckout: {
    waiting: "pending",
    failed: "failed",
    ask: async (f, broken) => {
      await startCard(f);
      const sessionId = [...f.fake.state.sessions.keys()][0]!;
      // A payment that came to be held expires the Checkout still open (#1333).
      await f.t.run((ctx) =>
        ctx.db.insert("billingGrants", {
          organizationId: f.organizationId,
          invoiceId: "in_held",
          tier: null,
          period: null,
          amountCents: 14900,
          state: "blocked",
          code: "LATE_PAYMENT",
          createdAt: Date.now(),
        }),
      );
      await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
      broken();
      return {
        mark: () =>
          f.t.run(async (ctx) => (await ctx.db.query("billingCheckouts").first())?.expiry ?? null),
        ended: () => f.fake.sent(`/v1/checkout/sessions/${sessionId}/expire`).length,
        repeat: () =>
          f.t.action(internal.billing.expireCheckout, {
            organizationId: f.organizationId,
            sessionId,
            attempt: 0,
          }),
      };
    },
  },
};
const names = Object.keys(stops);
const broken = ["invalid", "absent"] as const;
const cases = names.flatMap((name) => broken.map((how) => [name, how] as const));
const label = { invalid: "inválida", absent: "ausente" };

/** The hosted installation, whose operator has an address, with the mail provider simulated. */
function mailbox() {
  for (const [name, value] of Object.entries({
    APP_ENV: "installation",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    WEBHOOK_MODE: "https",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: "e".repeat(64),
    SITE_URL: "https://console.operator.invalid",
    CONVEX_SITE_URL: "https://api.operator.invalid",
    API_URL: "https://rest.operator.invalid",
    EMAIL_MODE: "mail",
    MAIL_API_URL: "https://mail.development.invalid",
    MAIL_API_KEY: "synthetic-email-token-0123456789",
    ACCOUNT_EMAIL_FROM: "nao-responda@operator.invalid",
    ACCOUNT_EMAIL_RECIPIENTS: "pessoa@operator.invalid",
    FNFE_CAPTURE_ALERT_EMAIL: "operacao@operator.invalid",
  }))
    vi.stubEnv(name, value);
  const stripe = globalThis.fetch;
  const box = {
    /** What the provider was handed, as text. */
    sent: [] as string[],
    refuseNext: 0,
    /** What Stripe refuses for lack of permission. */
    denied: (_method: string, _path: string): boolean => false,
    subjects: () => box.sent.map((body) => (JSON.parse(body) as { subject: string }).subject),
  };
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.host === "mail.development.invalid") {
      if (box.refuseNext > 0) {
        box.refuseNext--;
        return Response.json({ message: "synthetic refusal" }, { status: 422 });
      }
      box.sent.push(init.body as string);
      return Response.json({ id: `email-${box.sent.length}` });
    }
    if (box.denied(init.method ?? "GET", url.pathname))
      return Response.json({ error: { type: "invalid_request_error" } }, { status: 403 });
    return stripe(input, init);
  });
  return box;
}
const noPermission = (method: string, path: string) =>
  method === "DELETE" || path.endsWith("/expire") || path.endsWith("/void");
const hours = async (f: Fixture, count: number) => {
  for (let i = 0; i < count; i++) await pass(f, 60 * MINUTE);
};
const stopAlert = (name: string) =>
  `[Freecorps NF-e] Erro inesperado no backend: BillingStopFailed em billing:${name}`;
const conferenceAlert =
  "[Freecorps NF-e] Erro inesperado no backend: BillingConferenceFailed em billing:sync";

describe("falha que persiste chega à equipe", () => {
  it.each(names)(
    "%s: sem permissão no Stripe, avisa uma vez só no fim das repetições, sem dizer de quem é",
    async (name) => {
      const f = await fixture();
      const box = mailbox();
      box.denied = noPermission;
      const asked = await stops[name]!.ask(f, () => {});
      await hours(f, 3);
      expect(box.subjects()).not.toContain(stopAlert(name));
      await hours(f, 20);
      const mine = box.sent.filter((body) => body.includes("BillingStopFailed"));
      expect(mine.map((body) => (JSON.parse(body) as { subject: string }).subject)).toEqual([
        stopAlert(name),
      ]);
      const ids = await f.t.run(async (ctx) => [
        f.organizationId,
        (await ctx.db.query("billingAccounts").first())!.customerId,
        (await ctx.db.get("organizations", f.organizationId))!.slug,
        ...f.fake.state.subscriptions.map((sub) => String(sub.id)),
        ...f.fake.state.sessions.keys(),
        ...(await ctx.db.query("billingGrants").collect()).map((grant) => grant._id),
      ]);
      for (const id of [...ids, "sintética", "149"]) expect(mine[0]).not.toContain(id);

      // The operator grants the permission, repeats it, and nothing else is told.
      box.denied = () => false;
      await asked.repeat();
      expect(await asked.mark()).toBeNull();
      await hours(f, 48);
      expect(box.subjects().filter((subject) => subject.includes("BillingStop"))).toHaveLength(1);
    },
  );

  it.each(names.filter((name) => name !== "expireCheckout"))(
    "%s: sem solução, lembra uma vez por dia até a parada ser repetida (#1523)",
    async (name) => {
      const f = await fixture();
      const box = mailbox();
      box.denied = noPermission;
      const asked = await stops[name]!.ask(f, () => {});
      const reminders = () => box.sent.filter((body) => body.includes("BillingStopReminder"));
      await exhaust(f);
      expect(await asked.mark()).not.toBeNull();
      await hours(f, 22);
      expect(reminders()).toHaveLength(0);
      // The clock of `hours` runs each daily job up to an hour late.
      await hours(f, 3 * 25);
      expect(reminders()).toHaveLength(3);
      expect(reminders().at(-1)).not.toContain(f.organizationId);
      // An operator's repetition that fails again does not start a second chain.
      await asked.repeat();
      await hours(f, 6);
      expect(await jobs(f, "remindHeldPayments")).toBe(1);
      const told = reminders().length;
      box.denied = () => false;
      await asked.repeat();
      expect(await asked.mark()).toBeNull();
      await hours(f, 72);
      expect(reminders()).toHaveLength(told);
      // The blocked first year is also a held payment, whose own reminder goes on.
      expect(await jobs(f, "remindHeldPayments")).toBe(name === "stopBlockedAnnual" ? 1 : 0);
    },
  );

  it("o e-mail recusado sai na repetição do aviso, e a parada resolvida antes dela não avisa mais", async () => {
    for (const settled of [false, true]) {
      vi.unstubAllGlobals();
      const f = await fixture();
      const box = mailbox();
      box.denied = noPermission;
      const asked = await stops.stopForClosure!.ask(f, () => {});
      box.refuseNext = 1;
      await exhaust(f);
      expect(await asked.mark()).toBe("SUBSCRIPTION_STOP_FAILED");
      expect(box.subjects()).toEqual([]);
      if (settled) {
        box.denied = () => false;
        await asked.repeat();
      }
      await hours(f, 20);
      expect(box.subjects()).toEqual(settled ? [] : [stopAlert("stopForClosure")]);
      // The daily reminder of this round would write to the mailbox of the next one.
      vi.clearAllTimers();
    }
  });

  it("a conferência que falha por horas avisa uma vez por causa, por mais que se repita, e a que se recupera não avisa", async () => {
    const f = await fixture();
    const box = mailbox();
    await startCard(f);
    const other = await f.org("Outra organização sintética");
    await f.t.run((ctx) =>
      ctx.db.insert("billingAccounts", {
        organizationId: other,
        customerId: "cus_other",
        livemode: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const sync = (organizationId = f.organizationId) =>
      f.t.action(internal.billing.sync, { organizationId });
    const failures = async () =>
      (await f.t.query(internal.billing.conferenceFailures, {})).conferences;
    // Down for less than an hour: the retries end it.
    f.fake.state.failPaths = ["/v1/invoices"];
    await sync();
    await pass(f, 50 * MINUTE);
    f.fake.state.failPaths = [];
    await hours(f, 8);
    expect(await failures()).toEqual([]);
    expect(box.sent).toEqual([]);

    box.denied = (_, path) => path === "/v1/invoices";
    await sync();
    await sync(other);
    await hours(f, 5);
    expect(box.sent).toEqual([]);
    await hours(f, 72);
    expect(box.subjects()).toEqual([conferenceAlert]);
    expect((await failures()).map((row) => row.organizationId)).toEqual([f.organizationId, other]);
    expect((await failures())[0]).toMatchObject({ code: "STRIPE_403_invalid_request_error" });
    for (const id of [f.organizationId, other, "cus_"]) expect(box.sent[0]).not.toContain(id);

    box.denied = () => false;
    await hours(f, 30);
    expect(await failures()).toEqual([]);
    expect(box.sent).toHaveLength(1);
  });

  it("a conferência pendente sobrevive à falta das duas variáveis, e sem pendência nada se repete", async () => {
    const f = await fixture();
    await startCard(f);
    const retry = () =>
      f.t.run(
        async (ctx) => (await ctx.db.query("billingAccounts").first())!.syncRetry?.code ?? null,
      );
    keys.absent();
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    expect([await retry(), await jobs(f, "sync")]).toEqual([null, 0]);
    keys.valid();
    f.fake.state.failPaths = ["/v1/invoices"];
    await f.t.action(internal.billing.sync, { organizationId: f.organizationId });
    f.fake.state.failPaths = [];
    keys.absent();
    await pass(f, 2 * MINUTE);
    expect([await retry(), await jobs(f, "sync")]).toEqual(["STRIPE_0_BILLING_DISABLED", 1]);
    keys.valid();
    await hours(f, 1);
    expect([await retry(), await jobs(f, "sync")]).toEqual([null, 0]);
  });

  it("as assinaturas que não foi possível parar aparecem para o operador, que o aviso não nomeia", async () => {
    for (const name of ["stopTermRenewal", "stopBlockedAnnual"]) {
      vi.unstubAllGlobals();
      const f = await fixture();
      const asked = await stops[name]!.ask(f, keys.invalid);
      const list = () => f.t.query(internal.billing.subscriptionStopFailures, {});
      expect(await list()).toEqual({ terms: [], grants: [], capped: false });
      await exhaust(f);
      const { terms, grants, capped } = await list();
      expect(capped).toBe(false);
      // Each row carries what the operator's repetition takes.
      if (name === "stopTermRenewal") {
        expect([terms.length, grants.length]).toEqual([1, 0]);
        keys.valid();
        const { organizationId, subscriptionId } = terms[0]!;
        await f.t.action(internal.billing.stopTermRenewal, {
          organizationId,
          subscriptionId,
          attempt: 0,
        });
      } else {
        expect([terms.length, grants.length]).toEqual([0, 1]);
        keys.valid();
        const { organizationId, grantId } = grants[0]!;
        await f.t.action(internal.billing.stopBlockedAnnual, {
          organizationId,
          grantId,
          attempt: 0,
        });
      }
      expect(asked.ended()).toBe(1);
      expect(await list()).toEqual({ terms: [], grants: [], capped: false });
    }
  });
});

describe("parada pedida com a configuração da cobrança inválida ou ausente (#1437)", () => {
  it.each(cases.map(([name, how]) => [name, label[how], how] as const))(
    "%s: com a chave %s, repete sozinha depois de corrigida, com um efeito só no Stripe",
    async (name, _, how) => {
      const f = await fixture();
      const stop = stops[name]!;
      const asked = await stop.ask(f, keys[how]);
      const before = f.fake.state.calls.length;
      await pass(f, 1000);
      expect(f.fake.state.calls).toHaveLength(before);
      expect(await jobs(f, name)).toBe(1);
      expect(await asked.mark()).toBe(stop.waiting);

      keys.valid();
      await pass(f, 15 * MINUTE + 1000);
      expect(asked.ended()).toBe(1);
      expect(await asked.mark()).toBeNull();
      expect(await jobs(f, name)).toBe(0);
      await asked.repeat();
      await pass(f, DAY);
      expect(await jobs(f, name)).toBe(0);
      // A closed session answers a second request without another effect; a subscription gets none.
      expect(asked.ended()).toBe(name === "expireCheckout" ? 2 : 1);
    },
  );

  it.each(cases.map(([name, how]) => [name, label[how], how] as const))(
    "%s: com a chave %s até o fim das repetições, fica sinalizada, e o operador a repete",
    async (name, _, how) => {
      const f = await fixture();
      const stop = stops[name]!;
      const asked = await stop.ask(f, keys[how]);
      await exhaust(f);
      expect(await asked.mark()).toBe(stop.failed);
      expect(await jobs(f, name)).toBe(0);
      expect(asked.ended()).toBe(0);

      keys.valid();
      await asked.repeat();
      expect(asked.ended()).toBe(1);
      expect(await asked.mark()).toBeNull();
    },
  );

  it.each(names)("%s: apagada a organização durante a espera, a repetição acaba", async (name) => {
    const f = await fixture();
    await stops[name]!.ask(f, keys.invalid);
    await pass(f, 1000);
    expect(await jobs(f, name)).toBe(1);
    // As the purge leaves it (`purgePlanRecords`).
    await f.t.run(async (ctx) => {
      for (const table of [
        "billingAccounts",
        "billingCheckouts",
        "billingGrants",
        "platformPlanTerms",
      ] as const)
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(table, row._id);
      await ctx.db.delete("organizations", f.organizationId);
    });
    await pass(f, 15 * MINUTE + 1000);
    expect(await jobs(f, name)).toBe(0);
  });

  it("encerrada a organização enquanto a parada do termo espera a chave, a assinatura é cancelada uma vez só", async () => {
    const f = await fixture();
    const asked = await stops.stopTermRenewal!.ask(f, keys.invalid);
    await pass(f, 1000);
    await close(f);
    await pass(f, 1000);
    expect([await jobs(f, "stopTermRenewal"), await jobs(f, "stopForClosure")]).toEqual([1, 1]);
    keys.valid();
    await pass(f, 16 * MINUTE);
    expect(asked.ended()).toBe(1);
    expect([await jobs(f, "stopTermRenewal"), await jobs(f, "stopForClosure")]).toEqual([0, 0]);
  });

  it("uma chave de teste no lugar da real também não perde a parada", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.insert("billingAccounts", {
        organizationId: f.organizationId,
        customerId: "cus_live",
        livemode: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    await close(f);
    await exhaust(f);
    expect((await f.t.query(internal.billing.closureStopFailures, {})).organizations).toHaveLength(
      1,
    );
    expect(f.fake.state.calls).toEqual([]);
  });

  it("no ambiente sem cobrança, sem conta no Stripe, nada se repete nem é sinalizado", async () => {
    const f = await fixture();
    keys.absent();
    await close(f);
    await f.t.action(internal.billing.stopForClosure, {
      organizationId: f.organizationId,
      attempt: 0,
    });
    await f.t.action(internal.billing.stopTermRenewal, {
      organizationId: f.organizationId,
      subscriptionId: "sub_unknown",
      attempt: 5,
    });
    await f.t.action(internal.billing.expireCheckout, {
      organizationId: f.organizationId,
      sessionId: "cs_unknown",
      attempt: 0,
    });
    for (const name of names) expect(await jobs(f, name)).toBe(0);
    expect((await f.t.query(internal.billing.closureStopFailures, {})).organizations).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.query("platformErrors").collect())).toEqual([]);
  });
});
