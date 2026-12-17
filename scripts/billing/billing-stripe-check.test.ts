import { describe, expect, it } from "vite-plus/test";
import {
  ANNUAL_PRICE_LOOKUP_KEYS,
  readAnnualPrices,
  readCatalogPrices,
} from "../../platform/convex/lib/billingStripe";
import {
  BILLING_EVENTS,
  CATALOG_PRICES,
  DEFAULT_ENDPOINT,
  checkPrices,
  readKey,
  report,
} from "../lib/billing-stripe-check.mjs";

const prices = (patch: (key: string) => Record<string, unknown> = () => ({})) => ({
  data: Object.entries(CATALOG_PRICES).map(([key, { interval, cents }], i) => ({
    id: `price_${i}`,
    product: `prod_${i}`,
    lookup_key: key,
    active: true,
    livemode: false,
    currency: "brl",
    type: "recurring",
    unit_amount: cents,
    recurring: { interval, interval_count: 1, usage_type: "licensed" },
    ...patch(key),
  })),
});
const configuration = (features: Record<string, unknown> = {}, rest = {}) => ({
  is_default: true,
  active: true,
  livemode: false,
  features: {
    subscription_cancel: { enabled: false },
    subscription_update: { enabled: false },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    ...features,
  },
  ...rest,
});
const hook = (rest = {}) => ({
  url: DEFAULT_ENDPOINT,
  status: "enabled",
  livemode: false,
  enabled_events: [...BILLING_EVENTS],
  ...rest,
});
/** O que a plataforma aceita: os três mensais e os três anuais. */
const platformAccepts = (body: { data: unknown[] }) =>
  readCatalogPrices(body, false) !== null &&
  Object.keys(readAnnualPrices(body, false)).length === 3;

describe("paridade com a plataforma", () => {
  it("aprova e recusa os mesmos preços que a plataforma", () => {
    expect(checkPrices(prices(), false).ok).toBe(true);
    expect(platformAccepts(prices())).toBe(true);
    const target = ANNUAL_PRICE_LOOKUP_KEYS.large;
    for (const change of [
      { active: false },
      { livemode: true },
      { type: "one_time" },
      { unit_amount: 1 },
      { recurring: { interval: "month", interval_count: 1 } },
      { recurring: { interval: "year", interval_count: 1, usage_type: "metered" } },
      { lookup_key: "outra" },
    ]) {
      const body = prices((key) => (key === target ? change : {}));
      expect(checkPrices(body, false).ok, JSON.stringify(change)).toBe(false);
      expect(platformAccepts(body), JSON.stringify(change)).toBe(false);
    }
  });
});

describe("entrada e relatório", () => {
  it("lê só chave de API do Stripe e diz o modo", () => {
    // Built at run time so no versioned line looks like a credential to the public scan.
    const key = (prefix: string, mode: string, body = "synthetic0000") =>
      [prefix, mode, body].join("_");
    expect(readKey(`${key("sk", "test")}\n`).livemode).toBe(false);
    expect(readKey(key("rk", "live")).livemode).toBe(true);
    for (const text of [key("pk", "test"), key("whsec", "synthetic"), key("sk", "test", "x")])
      expect(() => readKey(text)).toThrow("BILLING_CHECK_KEY_INVALID");
  });

  it("não traz ids da conta no relatório", () => {
    const result = report({
      livemode: false,
      endpoint: DEFAULT_ENDPOINT,
      prices: prices(),
      webhooks: { data: [hook({ id: "we_secreto" })] },
      portal: { data: [configuration({}, { id: "bpc_secreto" })] },
    });
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("test");
    expect(JSON.stringify(result)).not.toMatch(/price_|prod_|we_|bpc_/);
  });
});
