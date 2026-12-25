import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { RESUME_TTL } from "./lib/billingCore";
import {
  BILLING_ENVIRONMENT,
  OCT,
  code,
  fixture,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
  type Json,
} from "../../tests/helpers/billing";

/**
 * A change of plan at renewal is only the server's intention until Stripe shows the new price
 * (#1250). Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches Stripe.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

describe("Troca de plano na renovação que o Stripe não confirmou (#1250)", () => {
  /** Grande by monthly card, in force and paid. */
  async function large() {
    const f = await fixture();
    const { customer } = await startCard(f, "large");
    const sub = f.fake.subscribe(customer, "large");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 49900, "large"));
    await sync(f);
    // The later steps of a test pass the hour a login lasts.
    f.owner = await person(f.t, f.organizationId, "owner", {
      sessionExpiresAt: OCT + 7 * 24 * 3600_000,
    });
    // The fake timers run a job more than 24 days away at once: the conference of the period's end
    // must not stand in for the ones under test.
    await f.t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect())
        await ctx.scheduler.cancel(job._id);
    });
    const path = `/v1/subscriptions/${sub.id}`;
    return {
      f,
      path,
      price: () => (sub.items.data[0] as Json).price,
      switches: () => f.fake.sent(path).length,
    };
  }
  const sync = (f: Fixture) =>
    f.t.action(internal.billing.sync, { organizationId: f.organizationId });
  const renewAs = (f: Fixture, change: "essential" | "intermediate" | "large") =>
    code(f.owner.action(api.billing.changeRenewal, { organizationId: f.organizationId, change }));
  const account = async (f: Fixture) => (await f.billing()).account;
  /** Passes `ms` and runs only what was scheduled until then. */
  async function pass(f: Fixture, ms: number) {
    vi.advanceTimersByTime(ms);
    await f.t.finishInProgressScheduledFunctions();
  }

  it("tentar de novo é aceito até o Stripe confirmar, e recusado depois", async () => {
    const { f, path, price } = await large();
    f.fake.state.failPaths = [path];
    expect(await renewAs(f, "intermediate")).toBe("BILLING_UNAVAILABLE");
    expect(price()).toBe("price_large");
    // Asked and not confirmed: the page tells one from the other by these two.
    expect(await account(f)).toMatchObject({
      renewalTier: "intermediate",
      subscription: { tier: "large" },
    });
    f.fake.state.failPaths = [];
    expect(await renewAs(f, "intermediate")).toBe("OK");
    expect(price()).toBe("price_int");
    expect(await account(f)).toMatchObject({
      renewalTier: "intermediate",
      subscription: { tier: "intermediate" },
    });
    expect(await renewAs(f, "intermediate")).toBe("PLAN_UNAVAILABLE");
  });

  it("sem ninguém tentar de novo, a conferência se repete sozinha até o Stripe confirmar", async () => {
    const { f, path, price, switches } = await large();
    f.fake.state.failPaths = [path];
    expect(await renewAs(f, "intermediate")).toBe("BILLING_UNAVAILABLE");
    await pass(f, RESUME_TTL + 1000);
    expect(switches()).toBe(2);
    expect(price()).toBe("price_large");
    f.fake.state.failPaths = [];
    await pass(f, 61_000);
    expect(price()).toBe("price_int");
    expect((await account(f))?.subscription?.tier).toBe("intermediate");
    // Confirmed, nothing asks Stripe again.
    const calls = f.fake.state.calls.length;
    await pass(f, 24 * 3600_000);
    expect(f.fake.state.calls).toHaveLength(calls);
  });

  it("a troca que o Stripe aplicou sem responder é lida, e não pedida outra vez", async () => {
    const { f, path, price, switches } = await large();
    const stripe = globalThis.fetch;
    let lost = false;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const response = await stripe(input, init);
      if (lost || init?.method !== "POST" || new URL(String(input)).pathname !== path)
        return response;
      lost = true;
      throw new TypeError("synthetic lost response");
    });
    expect(await renewAs(f, "intermediate")).toBe("BILLING_UNAVAILABLE");
    expect(price()).toBe("price_int");
    expect(await renewAs(f, "intermediate")).toBe("OK");
    expect(switches()).toBe(1);
    expect((await account(f))?.subscription?.tier).toBe("intermediate");
  });

  it("voltar ao plano pago antes da confirmação desfaz a troca, e nada a refaz depois", async () => {
    const { f, path, price, switches } = await large();
    f.fake.state.failPaths = [path];
    expect(await renewAs(f, "intermediate")).toBe("BILLING_UNAVAILABLE");
    f.fake.state.failPaths = [];
    expect(await renewAs(f, "large")).toBe("OK");
    await pass(f, RESUME_TTL + 1000);
    expect(switches()).toBe(1);
    expect(price()).toBe("price_large");
    expect((await account(f))?.renewalTier).toBe("large");
  });

  it.each(["o pedido repetido", "a próxima conferência"])(
    "uma troca gravada antes da correção, sem nada agendado, se resolve com %s",
    async (way) => {
      const { f, price } = await large();
      await f.t.run(async (ctx) => {
        const row = (await ctx.db.query("billingAccounts").first())!;
        await ctx.db.patch("billingAccounts", row._id, { renewalTier: "essential" });
      });
      if (way === "o pedido repetido") expect(await renewAs(f, "essential")).toBe("OK");
      else await sync(f);
      expect(price()).toBe("price_essential");
      expect((await account(f))?.subscription?.tier).toBe("essential");
    },
  );
});
