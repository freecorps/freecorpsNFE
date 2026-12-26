import { describe, expect, it } from "vite-plus/test";
import type { WithoutSystemFields } from "convex/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  deliver,
  fixture,
  processEvents,
  startCard,
  startInvoice,
  useStripeKeys,
  type Fixture,
} from "../../tests/helpers/billing";

/**
 * The operator's read of one organization's card billing while a person exercises Stripe live
 * (#653): states, codes, amounts and dates, never a Stripe id or a payment URL. Synthetic Stripe
 * from `tests/helpers/billing.ts`.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

describe("operatorSummary.billingOrganization", () => {
  it("resume plano, conta, Checkout, fatura pesada e eventos sem ids do Stripe", async () => {
    const f = await fixture();
    const { customer, url } = await startCard(f);
    const sub = f.fake.subscribe(customer, "intermediate");
    f.fake.invoice(startInvoice(customer, sub.id, f.organizationId, 14900));
    await deliver(f, { type: "invoice.paid", data: { object: { id: "in_1", customer } } });
    await processEvents(f);

    const slug = (await f.t.run((ctx) => ctx.db.get("organizations", f.organizationId)))!.slug;
    const bySlug = await f.t.query(internal.operatorSummary.billingOrganization, { slug });
    const byId = await f.t.query(internal.operatorSummary.billingOrganization, {
      organizationId: f.organizationId,
    });
    expect(byId).toEqual(bySlug);
    expect(bySlug).toMatchObject({
      organizationId: f.organizationId,
      plan: { tier: "intermediate", annual: false },
      accounts: [
        {
          livemode: false,
          subscription: { status: "active", tier: "intermediate", cancelAtPeriodEnd: false },
          openInvoice: null,
          syncRetry: null,
        },
      ],
      checkouts: [{ kind: "start", tier: "intermediate", cycle: "monthly" }],
      grants: [{ tier: "intermediate", amountCents: 14900, state: "applied", resolved: false }],
      events: [{ type: "invoice.paid", state: "processed", review: false, attempts: 1 }],
    });
    expect(bySlug.accounts[0]!.syncedAt).toEqual(expect.any(Number));

    // The ids this database holds for the purchase, read back so none passes vacuously.
    const stored = await f.t.run(async (ctx) => ({
      sessions: (await ctx.db.query("billingCheckouts").collect()).map((row) => row.sessionId),
      events: (await ctx.db.query("billingEvents").collect()).map((row) => row.stripeEventId),
    }));
    expect(stored.sessions).toEqual([expect.stringMatching(/^cs_/)]);
    expect(stored.events).toEqual([expect.stringMatching(/^evt_/)]);
    expect(url).toMatch(/^https:\/\//);
    const text = JSON.stringify(bySlug);
    for (const id of [customer, sub.id, "in_1", url, ...stored.sessions, ...stored.events])
      expect(text).not.toContain(id!);
    expect(text).not.toContain("https://");
  });

  it("diz a mensalidade recusada, a anulada e a cobrança por vir (#1414, #1415)", async () => {
    const f = await fixture();
    await startCard(f);
    const read = async () =>
      (
        await f.t.query(internal.operatorSummary.billingOrganization, {
          organizationId: f.organizationId,
        })
      ).accounts[0];
    expect(await read()).toMatchObject({ voidedRenewalCents: null, pendingRenewal: null });
    const pendingRenewal = { amountDueCents: 14900, current: true };
    await f.t.run(async (ctx) => {
      const account = (await ctx.db.query("billingAccounts").first())!;
      await ctx.db.patch("billingAccounts", account._id, {
        openInvoice: { id: "in_9", amountDueCents: 14900, url: null, monthly: true },
        voidedRenewalCents: 5000,
        pendingRenewal: { ...pendingRenewal, id: "in_10" },
      });
    });
    expect(await read()).toMatchObject({
      openInvoice: {
        amountDueCents: 14900,
        hasUrl: false,
        monthly: true,
        annual: false,
        replaced: false,
      },
      voidedRenewalCents: 5000,
      pendingRenewal: { ...pendingRenewal, replaced: false },
    });
  });

  it("organização sem cobrança responde vazio; alvo ausente, duplo ou desconhecido falha", async () => {
    const f = await fixture();
    const other = await f.org("Outra organização sintética");
    expect(
      await f.t.query(internal.operatorSummary.billingOrganization, { organizationId: other }),
    ).toEqual({
      organizationId: other,
      plan: null,
      accounts: [],
      checkouts: [],
      grants: [],
      events: [],
    });
    await expect(f.t.query(internal.operatorSummary.billingOrganization, {})).rejects.toThrow(
      "BILLING_SUMMARY_TARGET",
    );
    await expect(
      f.t.query(internal.operatorSummary.billingOrganization, {
        organizationId: other,
        slug: "x",
      }),
    ).rejects.toThrow("BILLING_SUMMARY_TARGET");
    await expect(
      f.t.query(internal.operatorSummary.billingOrganization, { slug: "nao-existe" }),
    ).rejects.toThrow("BILLING_SUMMARY_NOT_FOUND");
  });
});

describe("operatorSummary.heldPayments", () => {
  const list = (f: Fixture) => f.t.query(internal.operatorSummary.heldPayments, {});
  const insert = (
    f: Fixture,
    invoiceId: string,
    grant: Partial<WithoutSystemFields<Doc<"billingGrants">>>,
  ) =>
    f.t.run((ctx) =>
      ctx.db.insert("billingGrants", {
        organizationId: f.organizationId,
        invoiceId,
        tier: null,
        period: null,
        amountCents: 100,
        state: "blocked",
        createdAt: 1,
        ...grant,
      }),
    );

  it("lista só o que espera uma pessoa, de todas as organizações, da mais antiga à mais nova", async () => {
    const f = await fixture();
    const other = await f.org("Outra organização sintética");
    const newer = await insert(f, "in_newer", { code: "AMOUNT_MISMATCH", createdAt: 30 });
    const older = await insert(f, "in_older", {
      organizationId: other,
      state: "applied",
      code: "RENEWAL_BELOW_UPGRADE",
      createdAt: 10,
    });
    const middle = await insert(f, "in_middle", { createdAt: 20 });
    await insert(f, "in_resolved", { resolvedBy: "synthetic-operator" });
    await insert(f, "in_applied", { state: "applied" });
    await insert(f, "in_skipped", { state: "skipped", code: "SUPERSEDED" });
    const result = await list(f);
    expect(result).toEqual({
      payments: [
        {
          grantId: older,
          organizationId: other,
          invoiceId: "in_older",
          code: "RENEWAL_BELOW_UPGRADE",
          amountCents: 100,
          createdAt: 10,
          closure: null,
        },
        expect.objectContaining({ grantId: middle, code: null }),
        expect.objectContaining({ grantId: newer, code: "AMOUNT_MISMATCH" }),
      ],
      capped: false,
    });
  });

  it("para no limite de leitura, com os mais antigos, e diz que há mais", async () => {
    const f = await fixture();
    // The oldest has the last code in alphabetical order: the cap is by date, not by code.
    const oldest = await insert(f, "in_oldest", { code: "ORGANIZATION_CLOSED", createdAt: 0 });
    for (let i = 1; i <= 100; i++)
      await insert(f, `in_${i}`, { code: "AMOUNT_MISMATCH", createdAt: i });
    const { payments, capped } = await list(f);
    expect({ read: payments.length, capped }).toEqual({ read: 100, capped: true });
    expect(payments[0]!.grantId).toBe(oldest);
  });
});
