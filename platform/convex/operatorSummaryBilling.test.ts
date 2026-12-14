import { describe, expect, it } from "vite-plus/test";
import { internal } from "./_generated/api";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  BILLING_ENVIRONMENT,
  deliver,
  fixture,
  processEvents,
  startCard,
  startInvoice,
  useStripeKeys,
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
    const { customer } = await startCard(f);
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

    const text = JSON.stringify(bySlug);
    for (const id of [customer, sub.id, "in_1", "evt_", "cs_", "https://"])
      expect(text).not.toContain(id);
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
