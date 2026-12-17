import { describe, expect, it, vi } from "vite-plus/test";
import { usePlatformEnvironment } from "../../../tests/helpers/platform";
import {
  billingConfig,
  invoiceGrant,
  readInvoice,
  StripeApiError,
  stripeApi,
} from "./billingStripe";
import { addMonths } from "./annualTerms";
import {
  NOV,
  DEC,
  WEBHOOK_SECRET,
  BILLING_ENVIRONMENT,
  useStripeKeys,
  type Json,
  PRICES,
  startInvoice,
  cycleInvoice,
} from "../../../tests/helpers/billing";

/**
 * How the platform reads Stripe (#556): configuration, subscriptions, prices,
 * invoices and events, each read only through the selectors the server checked.
 * Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches Stripe, test mode or live.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

describe("leitura do Stripe", () => {
  it("uma recusa do Stripe guarda só um código fechado, nunca o texto da resposta", async () => {
    const config = billingConfig(false)!;
    const refuse = async (error: Json) => {
      vi.stubGlobal("fetch", async () => Response.json({ error }, { status: 402 }));
      try {
        return await stripeApi(config, "GET", "/v1/customers/cus_x").then(() => null);
      } catch (thrown) {
        return thrown instanceof StripeApiError ? [thrown.code, thrown.message] : thrown;
      } finally {
        vi.unstubAllGlobals();
      }
    };
    expect(await refuse({ code: "resource_missing", message: "No such customer" })).toEqual([
      "resource_missing",
      "STRIPE_402_resource_missing",
    ]);
    // Free text where a code goes falls back to the type, and then to ERROR.
    const text = "No such customer: 'cus_x'; a@example.com";
    expect(await refuse({ code: text, type: "invalid_request_error" })).toEqual([
      "invalid_request_error",
      "STRIPE_402_invalid_request_error",
    ]);
    // Up to 64 characters is a code; 65 is not.
    const longest = "x".repeat(64);
    expect(await refuse({ code: longest })).toEqual([longest, `STRIPE_402_${longest}`]);
    expect(await refuse({ code: "x".repeat(65), type: "invalid_request_error" })).toEqual([
      "invalid_request_error",
      "STRIPE_402_invalid_request_error",
    ]);
    expect(await refuse({ code: text, type: "x".repeat(65) })).toEqual([
      "ERROR",
      "STRIPE_402_ERROR",
    ]);
    expect(new StripeApiError(500, text).message).toBe("STRIPE_500_ERROR");
  });

  it("só aceita configuração completa e chave real fora da instalação é recusada", () => {
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "");
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", "");
    expect(billingConfig(false)).toBeNull();
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "rk_test_synthetic0000");
    expect(() => billingConfig(false)).toThrow("STRIPE_BILLING");
    vi.stubEnv("STRIPE_BILLING_WEBHOOK_SECRET", WEBHOOK_SECRET);
    expect(billingConfig(false)).toMatchObject({ livemode: false });
    vi.stubEnv("STRIPE_BILLING_SECRET_KEY", "rk_live_synthetic0000");
    expect(() => billingConfig(false)).toThrow("STRIPE_BILLING");
    expect(billingConfig(true)).toMatchObject({ livemode: true });
  });

  it("concede só o que o servidor precificou e manda o resto para revisão", () => {
    const org = "org_1";
    // Signed on 31/01 at 10:00:07 UTC: Stripe anchors the subscription there (ADR 0012).
    const JAN_31 = Date.UTC(2027, 0, 31, 10, 0, 7);
    const FEB_28 = Date.UTC(2027, 1, 28, 10, 0, 7);
    const MAR_31 = Date.UTC(2027, 2, 31, 10, 0, 7);
    const anchors: Record<string, number> = { sub_1: JAN_31 };
    const grant = (invoice: Parameters<typeof invoiceGrant>[0], to = org, at = anchors) =>
      invoiceGrant(invoice, PRICES, to, {}, [], at);
    const start = readInvoice({
      id: "in_1",
      ...startInvoice("cus_1", "sub_1", org, 14900, "intermediate", JAN_31),
      status: "paid",
      currency: "brl",
    })!;
    expect(grant(start)).toEqual({
      kind: "grant",
      tier: "intermediate",
      startsAt: JAN_31,
      endsAt: FEB_28,
      anchor: JAN_31,
    });
    expect(grant({ ...start, amountPaid: 100 })).toEqual({
      kind: "review",
      code: "AMOUNT_MISMATCH",
    });
    expect(grant(start, "org_2")).toEqual({ kind: "review", code: "ORGANIZATION_MISMATCH" });
    expect(grant({ ...start, status: "open" })).toEqual({ kind: "none", code: "NOT_PAID" });
    expect(grant({ ...start, currency: "usd" })).toEqual({
      kind: "review",
      code: "CURRENCY_MISMATCH",
    });
    // Invariant 6: a line that is not one month of the anchor goes to a person. An anchor not
    // read yet decides nothing: the invoice waits for the next reconciliation.
    expect(grant(start, org, {})).toEqual({ kind: "none", code: "ANCHOR_UNKNOWN" });
    expect(grant(start, org, { sub_1: JAN_31 - 1000 })).toEqual({
      kind: "review",
      code: "INVOICE_UNEXPECTED",
    });
    expect(grant({ ...start, lines: [] })).toEqual({ kind: "review", code: "INVOICE_UNEXPECTED" });
    // The first invoice of a Checkout before slice 2a: a one-off item and a recurring line from
    // the signing to the 1st it anchored on. It is no month of that anchor.
    const legacyStart = { ...start, lines: [{ ...start.lines[0]!, periodEnd: NOV }] };
    expect(grant(legacyStart, org, { sub_1: NOV })).toEqual({
      kind: "review",
      code: "INVOICE_UNEXPECTED",
    });
    const cycle = readInvoice({
      id: "in_2",
      ...cycleInvoice("cus_1", "sub_1", FEB_28, {}, MAR_31),
      status: "paid",
      currency: "brl",
    })!;
    // Counted from the anchor, never from the previous anniversary: 28/02 to 31/03, no drift.
    expect(grant(cycle)).toEqual({
      kind: "grant",
      tier: "intermediate",
      startsAt: FEB_28,
      endsAt: MAR_31,
      anchor: JAN_31,
    });
    const drifted = { ...cycle, lines: [{ ...cycle.lines[0]!, periodEnd: addMonths(FEB_28, 1) }] };
    expect(grant(drifted)).toEqual({ kind: "review", code: "INVOICE_UNEXPECTED" });
    const offAnniversary = {
      ...cycle,
      lines: [{ ...cycle.lines[0]!, periodStart: FEB_28 + 3600_000 }],
    };
    expect(grant(offAnniversary)).toEqual({ kind: "review", code: "INVOICE_UNEXPECTED" });
    // A subscription anchored on a 1st at 00:00 UTC, as before slice 2a: its months are civil.
    const legacy = readInvoice({
      id: "in_3",
      ...cycleInvoice("cus_1", "sub_1", NOV),
      status: "paid",
      currency: "brl",
    })!;
    expect(grant(legacy, org, { sub_1: Date.UTC(2026, 9, 1) })).toEqual({
      kind: "grant",
      tier: "intermediate",
      startsAt: NOV,
      endsAt: DEC,
      anchor: Date.UTC(2026, 9, 1),
    });
    expect(grant({ ...cycle, amountPaid: 49900 })).toEqual({
      kind: "review",
      code: "AMOUNT_MISMATCH",
    });
    expect(grant({ ...cycle, lines: [] })).toEqual({ kind: "review", code: "PRICE_UNKNOWN" });
    expect(grant({ ...cycle, billingReason: "subscription_update" })).toEqual({
      kind: "review",
      code: "INVOICE_UNEXPECTED",
    });
    // A monthly upgrade names the quota period it was priced on, by its canonical key.
    const upgrade = readInvoice({
      id: "in_4",
      customer: "cus_1",
      status: "paid",
      currency: "brl",
      amount_paid: 35000,
      billing_reason: "manual",
      metadata: {
        organizationId: org,
        kind: "upgrade",
        tier: "large",
        period: "2027-02-28T10:00:07.000Z",
        grantCents: "35000",
      },
    })!;
    expect(grant(upgrade)).toEqual({
      kind: "upgrade",
      tier: "large",
      period: "2027-02-28T10:00:07.000Z",
    });
    for (const period of ["2027-02-28T10:00:07Z", "2027-02-01T00:00:00.000Z", undefined])
      expect(grant({ ...upgrade, metadata: { ...upgrade.metadata, period } })).toEqual({
        kind: "review",
        code: "AMOUNT_MISMATCH",
      });
  });
});
