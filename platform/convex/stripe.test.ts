import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleReversals } from "./lib/stripeReversal";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { encryptCertificate } from "./lib/certificateCrypto";
import { syntheticCertificate } from "../../tests/helpers/certificates";
import {
  coverageOf,
  coversPayment,
  minorToDecimal,
  planIssuance,
  readCharge,
  readEnvelope,
  scopeOf,
  verifyStripeSignature,
  type StripeEnvelope,
} from "./lib/stripeEvent";
import { processEvent, stepLimits } from "./stripe";
import { normalizeIssuanceInput } from "./lib/issuanceCore";
import { canonicalEntries } from "./lib/referenceDataset";
import { sha256Hex } from "./lib/sha256";
import {
  MAX_EVENT_BYTES,
  nextStripeState,
  type StripeCharge,
  type StripeConnectionConfig,
} from "./lib/stripeValues";
import {
  companyCommand,
  loginAgain,
  membership,
  platformTest,
  type PlatformTest,
  person,
  signedIn,
} from "../../tests/helpers/platform";
import { chunked } from "../../tests/helpers/http";
import { PRODREST, xmlOf } from "../../tests/helpers/issuance";
// Same source module the platform resolves under test, so the XSD catalog is registered once.
import { buildDps, validateDpsXml } from "../../packages/fiscal-nfse/src/index";
import { dpsInputOf, type FrozenSnapshot } from "./lib/issuanceDps";

/**
 * Stripe connection (ADR 0006). Every customer, id and secret is synthetic; the issuances run on
 * the simulated transport, so nothing here reaches a tax authority or Stripe.
 */

const NOW = Date.UTC(2026, 9, 8, 15); // 08/10/2026 12:00 in Brasília
const SECRET = `whsec_${"a1".repeat(16)}`;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5199",
    CONVEX_SITE_URL: "http://127.0.0.1:3257",
    BETTER_AUTH_SECRET: "synthetic-stripe",
    FNFE_WEBHOOK_MASTER_KEY: "ab".repeat(32),
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const config = (overrides: Partial<StripeConnectionConfig> = {}): StripeConnectionConfig => ({
  market: "both",
  domesticActivityCode: "licenca",
  exportActivityCode: "licenca",
  description: "{itens} — cobrança {cobranca}, competência {periodo}",
  issRate: "2.5",
  invoices: true,
  checkouts: true,
  foreignWithoutNif: "not_required",
  refundPolicy: "notify",
  ...overrides,
});

const address = {
  line1: "548 Market St",
  line2: "Suite 100",
  city: "Toronto",
  state: "ON",
  postal_code: "M5V 2T6",
  country: "CA",
};
function invoicePaid(overrides: Record<string, unknown> = {}, id = "evt_invoice_1") {
  return {
    id,
    type: "invoice.paid",
    livemode: false,
    created: Math.floor(NOW / 1000),
    data: {
      object: {
        id: "in_1",
        object: "invoice",
        number: "GROC-0001",
        amount_paid: 30000,
        currency: "cad",
        customer_name: "Example Grocery Inc.",
        customer_email: "billing@grocery.example",
        customer_address: address,
        customer_tax_ids: [{ type: "ca_bn", value: "123456789" }],
        status_transitions: { paid_at: Math.floor(NOW / 1000) },
        lines: { data: [{ description: "Loja Exemplo Business (monthly)" }] },
        payment_intent: "pi_1",
        ...overrides,
      },
    },
  };
}
function checkout(
  overrides: Record<string, unknown> = {},
  id = "evt_checkout_1",
  type = "checkout.session.completed",
) {
  return {
    id,
    type,
    livemode: false,
    created: Math.floor(NOW / 1000),
    data: {
      object: {
        id: "cs_1",
        object: "checkout.session",
        mode: "payment",
        payment_status: "paid",
        amount_total: 5000,
        currency: "usd",
        payment_intent: "pi_2",
        customer_details: {
          name: "Example Grocery Inc.",
          email: "billing@grocery.example",
          address,
          tax_ids: [],
        },
        ...overrides,
      },
    },
  };
}
/** A one-off Checkout with `invoice_creation`: the same payment as `invoicePaid()` (`pi_1`). */
const invoicedCheckout = (overrides: Record<string, unknown> = {}, id?: string, type?: string) =>
  checkout(
    {
      payment_intent: "pi_1",
      amount_total: 30000,
      currency: "cad",
      invoice: "in_1",
      invoice_creation: { enabled: true, invoice_data: {} },
      ...overrides,
    },
    id,
    type,
  );
/** `invoice.paid` from API 2025-03-31 on: no `payment_intent`, and webhooks leave out `payments`. */
const basilInvoicePaid = () => invoicePaid({ payment_intent: undefined });
/** `invoice_payment.paid`: on recent APIs, the only event that ties `in_1` to `pi_1`. */
const invoicePaymentPaid = (id = "evt_link_1") => ({
  id,
  type: "invoice_payment.paid",
  livemode: false,
  created: Math.floor(NOW / 1000),
  data: {
    object: {
      id: "inpay_1",
      object: "invoice_payment",
      invoice: "in_1",
      status: "paid",
      payment: { type: "payment_intent", payment_intent: "pi_1" },
    },
  },
});
const refund = (total = true, id = "evt_refund_1") => ({
  id,
  type: "charge.refunded",
  livemode: false,
  created: Math.floor(NOW / 1000),
  data: {
    object: {
      id: "ch_1",
      object: "charge",
      amount: 30000,
      amount_refunded: total ? 30000 : 1000,
      currency: "cad",
      refunded: total,
      payment_intent: "pi_1",
    },
  },
});

/** A closed dispute of `ch_1` (300.00 CAD); `amount` in minor units. */
const dispute = (amount = 30000, id = "evt_dispute_1", object: object = {}) => ({
  id,
  type: "charge.dispute.closed",
  livemode: false,
  created: Math.floor(NOW / 1000),
  data: {
    object: {
      id: "dp_1",
      object: "dispute",
      status: "lost",
      amount,
      currency: "cad",
      charge: "ch_1",
      payment_intent: "pi_1",
      ...object,
    },
  },
});

function sign(body: string, secret = SECRET, at = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", secret).update(`${at}.${body}`).digest("hex");
  return `t=${at},v1=${v1}`;
}
const envelope = (event: object) => readEnvelope(JSON.stringify(event)) as StripeEnvelope;

describe("leitura do evento do Stripe", () => {
  it("confere a assinatura, inclusive com mais de um v1, e recusa a vencida", async () => {
    const body = JSON.stringify(invoicePaid());
    const now = Math.floor(NOW / 1000);
    expect(await verifyStripeSignature(body, sign(body), SECRET, now)).toBe("ok");
    const other = createHmac("sha256", "whsec_outro").update(`${now}.${body}`).digest("hex");
    expect(await verifyStripeSignature(body, `${sign(body)},v1=${other}`, SECRET, now)).toBe("ok");
    expect(await verifyStripeSignature(`${body} `, sign(body), SECRET, now)).toBe(
      "SIGNATURE_INVALID",
    );
    expect(await verifyStripeSignature(body, sign(body, "whsec_outro"), SECRET, now)).toBe(
      "SIGNATURE_INVALID",
    );
    expect(await verifyStripeSignature(body, sign(body, SECRET, now - 301), SECRET, now)).toBe(
      "SIGNATURE_EXPIRED",
    );
    expect(await verifyStripeSignature(body, null, SECRET, now)).toBe("SIGNATURE_MISSING");
    expect(await verifyStripeSignature(body, "t=1", SECRET, now)).toBe("SIGNATURE_MISSING");
  });

  it("lê fatura paga nas duas formas de API e converte centavos sem ponto flutuante", () => {
    const old = readCharge(envelope(invoicePaid()));
    expect(old).toMatchObject({
      kind: "charge",
      charge: {
        kind: "invoice",
        id: "in_1",
        amount: "300.00",
        currency: "CAD",
        paymentIntentId: "pi_1",
      },
    });
    const basil = readCharge(
      envelope(
        invoicePaid({
          payment_intent: undefined,
          payments: { data: [{ payment: { type: "payment_intent", payment_intent: "pi_9" } }] },
        }),
      ),
    );
    expect(basil).toMatchObject({ charge: { paymentIntentId: "pi_9" } });
    expect([1, 99, 100, 123456].map((m) => minorToDecimal(m, "BRL"))).toEqual([
      "0.01",
      "0.99",
      "1.00",
      "1234.56",
    ]);
  });

  it("grava o valor na unidade da moeda, sem dividir por 100 toda moeda (#397)", () => {
    expect(minorToDecimal(1000, "JPY")).toBe("1000");
    expect(minorToDecimal(1000, "jpy")).toBe("1000");
    expect(minorToDecimal(1500, "KWD")).toBe("1.500");
    expect(minorToDecimal(5, "BHD")).toBe("0.005");
    // ISK, HUF, TWD and UGX stay in hundredths on the Stripe API.
    expect(minorToDecimal(100000, "ISK")).toBe("1000.00");
    expect(minorToDecimal(500, "UGX")).toBe("5.00");
    expect(readCharge(envelope(checkout({ currency: "jpy", amount_total: 1000 })))).toMatchObject({
      charge: { currency: "JPY", amount: "1000" },
    });
    expect(
      readCharge(envelope(invoicePaid({ currency: "kwd", amount_paid: 12345 }))),
    ).toMatchObject({ charge: { currency: "KWD", amount: "12.345" } });
  });

  it("emite fatura pelo que foi pago: o saldo de crédito aplicado fica fora da nota (#397)", () => {
    // 300.00 CAD, 100.00 covered by the customer's credit balance.
    expect(
      readCharge(
        envelope(invoicePaid({ total: 30000, starting_balance: -10000, amount_paid: 20000 })),
      ),
    ).toMatchObject({ charge: { amount: "200.00" } });
    // Covered by credit alone: nothing was paid, no note.
    expect(
      readCharge(envelope(invoicePaid({ total: 30000, starting_balance: -30000, amount_paid: 0 }))),
    ).toEqual({ kind: "ignored", code: "ZERO_AMOUNT" });
  });

  it("ignora o que não é cobrança paga", () => {
    expect(readCharge(envelope(invoicePaid({ amount_paid: 0 })))).toEqual({
      kind: "ignored",
      code: "ZERO_AMOUNT",
    });
    expect(readCharge(envelope(checkout({ mode: "subscription" })))).toMatchObject({
      code: "CHECKOUT_NOT_PAYMENT",
    });
    expect(readCharge(envelope(checkout({ payment_status: "unpaid" })))).toMatchObject({
      code: "NOT_PAID",
    });
    expect(readEnvelope(JSON.stringify({ ...invoicePaid(), type: "customer.created" }))).toBeNull();
    expect(readEnvelope("{")).toBe("INVALID");
    expect(readCharge(envelope(refund(false)))).toMatchObject({ reversal: { total: false } });
  });

  it("disputa perdida de parte da cobrança não a cobre inteira (#392)", () => {
    const charge = (readCharge(envelope(invoicePaid())) as { charge: StripeCharge }).charge;
    const lost = (amount: number, object: object = {}) => {
      const reading = readCharge(envelope(dispute(amount, "evt_dispute_1", object)));
      if (reading.kind !== "reversal") throw new Error(reading.kind);
      return reading.reversal;
    };
    expect(lost(10000)).toEqual({
      kind: "dispute",
      id: "dp_1",
      paymentIntentId: "pi_1",
      total: true,
      amount: "100.00",
      currency: "CAD",
    });
    expect(coversPayment(lost(10000), charge)).toBe(false);
    expect(coversPayment(lost(29999), charge)).toBe(false);
    expect(coversPayment(lost(30000), charge)).toBe(true);
    expect(coversPayment(lost(30000, { currency: "usd" }), charge)).toBe(false);
    expect(coverageOf(charge, [{ reversals: [lost(30000, { status: "won" })] }])).toBe("unknown");
    // Recorded before the amount was read: it keeps what it said.
    expect(coversPayment({ kind: "dispute", id: "dp_1", total: true }, charge)).toBe(true);
    expect(readCharge(envelope(dispute(30000, "evt_x", { amount: undefined })))).toEqual({
      kind: "ignored",
      code: "EVENT_MALFORMED",
    });
  });

  it("só diz que a fatura voltou inteira quando os pagamentos dela somam o valor pago (#1349)", () => {
    const { charge } = readCharge(envelope(basilInvoicePaid())) as { charge: StripeCharge };
    const cad = (amount: string) => ({ amount, currency: "CAD" });
    const back = (amount?: string, currency = "CAD") => ({
      kind: "refund" as const,
      id: "ch_1",
      total: true,
      ...(amount ? { amount, currency } : {}),
    });
    const known = { paid: cad("200.00"), reversals: [] };
    for (const [payments, coverage] of [
      [[{ reversals: [back("300.00")] }], "all"],
      [[{ paid: cad("100.00"), reversals: [back("100.00")] }, known], "part"],
      [[{ paid: cad("100.00"), reversals: [back("100.00")] }], "unknown"],
      // One cent short is not the whole invoice.
      [[{ reversals: [back("299.99")] }], "unknown"],
      // A payment shared with another invoice returns only what it paid of this one.
      [[{ paid: cad("100.00"), reversals: [back("300.00")] }, known], "part"],
      // The refund and the lost dispute of one payment count once.
      [
        [
          { paid: cad("100.00"), reversals: [back("100.00"), { ...back("100.00"), id: "dp_1" }] },
          known,
        ],
        "part",
      ],
      [[{ paid: cad("300.00"), reversals: [back("300.00", "USD")] }], "unknown"],
      [[{ paid: { amount: "300.00", currency: "USD" }, reversals: [] }], "unknown"],
      // Recorded before the amount was read.
      [[{ reversals: [back()] }], "all"],
      [[{ reversals: [] }, { reversals: [back()] }], "unknown"],
      [[{ paid: cad("100.00"), reversals: [back()] }, known], "part"],
    ] as const)
      expect(coverageOf(charge, payments as never), JSON.stringify(payments)).toBe(coverage);
  });

  it("marca o checkout que também gera fatura, mesmo antes de a sessão nomeá-la", () => {
    expect(readCharge(envelope(invoicedCheckout()))).toMatchObject({
      charge: { kind: "checkout", invoiced: true, paymentIntentId: "pi_1", invoiceId: "in_1" },
    });
    expect(
      readCharge(envelope(invoicedCheckout({ invoice: { id: "in_1", object: "invoice" } }))),
    ).toMatchObject({ charge: { invoiceId: "in_1" } });
    const unnamed = readCharge(envelope(invoicedCheckout({ invoice: null })));
    expect(unnamed).toMatchObject({ charge: { invoiced: true } });
    expect(unnamed.kind === "charge" && "invoiceId" in unnamed.charge).toBe(false);
    expect(
      readCharge(envelope(checkout({ invoice: "in_1", invoice_creation: null }))),
    ).toMatchObject({ charge: { invoiced: true } });
    for (const plain of [checkout(), checkout({ invoice_creation: { enabled: false } })]) {
      const reading = readCharge(envelope(plain));
      expect(reading.kind === "charge" && "invoiced" in reading.charge).toBe(false);
    }
  });

  it("lê o produto de cada linha da fatura nas formas de API e diz quando a lista não é completa (#745)", () => {
    const products = (lines: object) =>
      (readCharge(envelope(invoicePaid({ lines }))) as { charge: StripeCharge }).charge;
    // API 2025-03-31 on, earlier `price.product` (id or expanded) and `plan.product`, repeated.
    expect(
      products({
        data: [
          { pricing: { type: "price_details", price_details: { product: "prod_A" } } },
          { price: { id: "price_1", product: "prod_B" } },
          { price: { product: { id: "prod_C", object: "product" } } },
          { plan: { product: "prod_A" } },
        ],
      }),
    ).toMatchObject({ products: ["prod_A", "prod_B", "prod_C"] });
    expect(products({ data: [{ price: { product: "prod_A" } }] }).productsIncomplete).toBe(
      undefined,
    );
    // A line with no product, or lines the event left out.
    expect(
      products({ data: [{ price: { product: "prod_A" } }, { description: "Ajuste" }] }),
    ).toMatchObject({ products: ["prod_A"], productsIncomplete: true });
    expect(products({ data: [{ price: { product: "prod_A" } }], has_more: true })).toMatchObject({
      productsIncomplete: true,
    });
    // A checkout event carries no lines.
    const session = (readCharge(envelope(checkout())) as { charge: StripeCharge }).charge;
    expect(session.products).toBe(undefined);
  });

  it("decide o escopo pelos produtos de todas as linhas, nunca por uma só (#745)", () => {
    const {
      products: _,
      productsIncomplete: __,
      ...base
    } = (readCharge(envelope(invoicePaid())) as { charge: StripeCharge }).charge;
    const charge = (products?: string[], productsIncomplete?: true) =>
      ({
        ...base,
        ...(products ? { products } : {}),
        ...(productsIncomplete ? { productsIncomplete } : {}),
      }) as StripeCharge;
    const scoped = config({ products: ["prod_A", "prod_A2"] });
    expect(scopeOf(config(), charge())).toBe("in");
    expect(scopeOf(config({ products: [] }), charge(["prod_B"]))).toBe("in");
    expect(scopeOf(scoped, charge(["prod_A", "prod_A2"]))).toBe("in");
    expect(scopeOf(scoped, charge(["prod_B"]))).toBe("OUT_OF_SCOPE");
    expect(scopeOf(scoped, charge(["prod_A", "prod_B"]))).toBe("STRIPE_SCOPE_MIXED");
    expect(scopeOf(scoped, charge(["prod_A", "prod_B"], true))).toBe("STRIPE_SCOPE_MIXED");
    expect(scopeOf(scoped, charge(["prod_A"], true))).toBe("STRIPE_SCOPE_UNKNOWN");
    expect(scopeOf(scoped, charge(["prod_B"], true))).toBe("STRIPE_SCOPE_UNKNOWN");
    expect(scopeOf(scoped, charge())).toBe("STRIPE_SCOPE_UNKNOWN");
  });

  const descriptionOf = (description: string, overrides: Record<string, unknown>) => {
    const reading = readCharge(envelope(invoicePaid(overrides)));
    if (reading.kind !== "charge") throw new Error(reading.kind);
    const plan = planIssuance({ config: config({ description }), charge: reading.charge });
    if (plan.kind !== "ready") throw new Error(plan.kind);
    return plan.input.description;
  };

  it.each(["$&", "$$", "$1", "$`", "$'", "$<nome>", "{periodo}", "{cobranca}", "{itens}"])(
    "o texto %s da cobrança entra literal na descrição (#1354)",
    (raw) => {
      expect(
        descriptionOf("Serviço: {itens} | {cobranca} | {periodo} | {itens} {outro}", {
          number: `N ${raw}`,
          lines: { data: [{ description: `Plano ${raw} mensal` }, { description: raw }] },
        }),
      ).toBe(
        `Serviço: Plano ${raw} mensal; ${raw} | N ${raw} | 10/2026 | Plano ${raw} mensal; ${raw} {outro}`,
      );
    },
  );

  it("corta a descrição depois de preencher o modelo, sem partir um emoji (#1354)", () => {
    const lines = (description: string) => ({ lines: { data: [{ description }] } });
    expect(descriptionOf(`${"a".repeat(1990)} {itens}`, lines("Plano mensal"))).toBe(
      `${"a".repeat(1990)} Plano men`,
    );
    expect(descriptionOf(`${"a".repeat(1999)}{itens}`, lines("😀"))).toBe("a".repeat(1999));
    expect(descriptionOf("{itens}", lines(`${"b".repeat(299)}😀`))).toBe("b".repeat(299));
    expect(descriptionOf("{itens}", lines(`${"b".repeat(298)}😀`))).toBe(`${"b".repeat(298)}😀`);
    expect(descriptionOf("{itens}", lines(" \n\u0000 "))).toBe("Serviço");
    const foreign = readCharge(
      envelope(
        invoicePaid({
          customer_address: {
            ...address,
            state: `${"c".repeat(59)}😀`,
            postal_code: `${"1".repeat(10)}😀`,
          },
        }),
      ),
    );
    if (foreign.kind !== "charge") throw new Error(foreign.kind);
    expect(planIssuance({ config: config(), charge: foreign.charge })).toMatchObject({
      input: { taker: { address: { state: "c".repeat(59), postalCode: "1".repeat(10) } } },
    });
    const { charge } = foreign;
    expect(
      planIssuance({
        config: config(),
        municipalityCode: "3550308",
        charge: {
          ...charge,
          currency: "BRL",
          customer: {
            ...charge.customer,
            country: "BR",
            line2: `${"d".repeat(59)}😀`,
            taxIds: [{ type: "br_cnpj", value: "11444777000161" }],
          },
        },
      }),
    ).toMatchObject({ input: { taker: { address: { district: "d".repeat(59) } } } });
  });

  it("monta o pedido pelo mercado e diz o que falta", () => {
    const charge = (readCharge(envelope(invoicePaid())) as { charge: StripeCharge }).charge;
    const ready = planIssuance({ config: config(), charge });
    expect(ready).toMatchObject({
      kind: "ready",
      input: {
        market: "export",
        competence: "2026-10",
        amount: { currency: "CAD", value: "300.00" },
        description: "Loja Exemplo Business (monthly) — cobrança GROC-0001, competência 10/2026",
        taker: {
          kind: "foreign",
          nif: "123456789",
          address: {
            country: "CA",
            street: "Market St",
            number: "548",
            complement: "Suite 100",
            district: "N/A",
          },
        },
      },
    });
    expect(ready.kind === "ready" && "issRate" in ready.input).toBe(false);
    expect(planIssuance({ config: config({ market: "domestic" }), charge })).toEqual({
      kind: "ignored",
      code: "OUT_OF_MARKET",
    });
    const noNif = { ...charge, customer: { ...charge.customer, taxIds: [] } };
    expect(planIssuance({ config: config({ foreignWithoutNif: "hold" }), charge: noNif })).toEqual({
      kind: "pending",
      market: "export",
      missing: ["nif"],
    });
    expect(planIssuance({ config: config(), charge: noNif })).toMatchObject({
      input: { taker: { nifAbsence: 2 } },
    });
    const brazilian = {
      ...charge,
      currency: "BRL",
      customer: { ...charge.customer, country: "BR", taxIds: [] },
    };
    expect(planIssuance({ config: config(), charge: brazilian })).toEqual({
      kind: "pending",
      market: "domestic",
      missing: ["document", "municipality"],
    });
    expect(planIssuance({ config: config(), charge: { ...charge, currency: "JPY" } })).toEqual({
      kind: "failed",
      code: "STRIPE_CURRENCY_UNSUPPORTED",
    });
  });

  it("leva a linha 2 do endereço no exterior ao complemento, com bairro N/A (#744)", () => {
    const foreignAddress = (line2: string | undefined) => {
      const { line2: _omit, ...rest } = address;
      return { ...rest, line1: "123 Example Rd", ...(line2 === undefined ? {} : { line2 }) };
    };
    const takerOf = (event: object) => {
      const reading = readCharge(envelope(event));
      if (reading.kind !== "charge") throw new Error(reading.kind);
      return planIssuance({ config: config(), charge: reading.charge });
    };
    for (const [key, make] of [
      ["fatura", (a: object) => invoicePaid({ customer_address: a })],
      [
        "checkout",
        (a: object) =>
          checkout({
            customer_details: { name: "Example Grocery Inc.", address: a, tax_ids: [] },
          }),
      ],
    ] as const) {
      const withUnit = takerOf(make(foreignAddress("  Unit   42 ")));
      expect(withUnit.kind === "ready" && withUnit.input.taker.address, key).toEqual({
        country: "CA",
        city: "Toronto",
        postalCode: "M5V 2T6",
        state: "ON",
        street: "Example Rd",
        number: "123",
        complement: "Unit 42",
        district: "N/A",
      });
      // The request is valid as is: the unit goes to `xCpl`, the default to `xBairro`.
      if (withUnit.kind === "ready") normalizeIssuanceInput(withUnit.input);
      const withoutUnit = takerOf(make(foreignAddress(undefined)));
      expect(withoutUnit.kind === "ready" && withoutUnit.input.taker.address, key).toMatchObject({
        district: "N/A",
      });
      expect(
        withoutUnit.kind === "ready" && "complement" in withoutUnit.input.taker.address,
        key,
      ).toBe(false);
      // Longer than `xCpl` takes: held for a person to shorten, never cut.
      expect(takerOf(make(foreignAddress(`Unit 42, ${"b".repeat(150)}`))), key).toEqual({
        kind: "pending",
        market: "export",
        missing: ["complement"],
      });
    }
  });

  it("normaliza o CPF ou CNPJ do Stripe como o console, e o inválido segue recusado", () => {
    const base = (readCharge(envelope(invoicePaid())) as { charge: StripeCharge }).charge;
    const plan = (type: string, value: string) =>
      planIssuance({
        config: config(),
        municipalityCode: "3550308",
        charge: {
          ...base,
          currency: "BRL",
          customer: {
            ...base.customer,
            country: "BR",
            postalCode: "01310-100",
            taxIds: [{ type, value }],
          },
        },
      });
    const document = (type: string, value: string) => {
      const ready = plan(type, value);
      if (ready.kind !== "ready") throw new Error(ready.kind);
      return ready.input.taker.kind === "national" ? ready.input.taker.document : null;
    };
    expect(document("br_cnpj", "12.abc.345/01de-35")).toBe("12ABC34501DE35");
    expect(document("br_cnpj", "12abc34501de35")).toBe("12ABC34501DE35");
    expect(document("br_cnpj", "11.222.333/0001-81")).toBe("11222333000181");
    expect(document("br_cpf", "529.982.247-25")).toBe("52998224725");
    // The national taker keeps line 2 as the district (#744 changes only the foreign one).
    const national = plan("br_cpf", "529.982.247-25");
    expect(national.kind === "ready" && national.input.taker.address).toMatchObject({
      district: "Suite 100",
    });
    expect(national.kind === "ready" && "complement" in national.input.taker.address).toBe(false);
    for (const value of ["12.abc.345/01de-35", "11.222.333/0001-81", "529.982.247-25"]) {
      const ready = plan(value.length > 14 ? "br_cnpj" : "br_cpf", value);
      if (ready.kind !== "ready") throw new Error(ready.kind);
      expect(() => normalizeIssuanceInput(ready.input)).not.toThrow();
    }
    const invalid = plan("br_cnpj", "12.abc.345/01de-36");
    if (invalid.kind !== "ready") throw new Error(invalid.kind);
    expect(() => normalizeIssuanceInput(invalid.input)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ code: "ISSUANCE_TAKER_DOCUMENT_INVALID" }),
      }),
    );
    // The public request stays strict: the canonical form is upper case, as the docs say.
    expect(() =>
      normalizeIssuanceInput({
        ...invalid.input,
        taker: { ...invalid.input.taker, document: "12.abc.345/01de-35" },
      } as typeof invalid.input),
    ).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ code: "ISSUANCE_TAKER_DOCUMENT_INVALID" }),
      }),
    );
  });
});

type T = PlatformTest;

/** Organization, integration project with a grant, company with an NFS-e profile, owner. */
async function fixture(options: { cancelScope?: boolean } = {}) {
  // Each scenario starts at the payment instant, even after another drained its timers.
  vi.setSystemTime(NOW);
  const t = platformTest();
  const apiKey = `fnfe_${crypto.randomUUID().replaceAll("-", "").padEnd(43, "b")}`;
  const keyHash = await hashApiKey(apiKey);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash,
    suffix: crypto.randomUUID(),
  });
  await t.run(async (ctx) => {
    await ctx.db.patch("companies", scope.companyId, { cnpj: "11222333000181", kind: "declared" });
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", scope.projectId).eq("companyId", scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, {
      scopes: [
        ...grant.scopes,
        "documents:issue",
        ...(options.cancelScope === false ? [] : (["documents:cancel"] as const)),
      ],
    });
    await ctx.db.insert("nfseProfiles", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      municipalityCode: "3547809",
      issuerEmail: "fiscal@prestador.example",
      opSimpNac: 1,
      regEspTrib: 0,
      dpsSeries: "1",
      activities: [
        {
          code: "licenca",
          label: "Licenciamento de software",
          cnae: "6203100",
          lc116Item: "01.05",
          cTribNac: "010501",
          nbs: "111032200",
        },
      ],
      version: 1,
      updatedBy: "synthetic",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  // A day of session: each delivery runs the pending timers, and the publication of every
  // authorized NFS-e in `documents/1` (#980) adds some, so a long test passes the helper's hour.
  const owner = await person(t, scope.organizationId, "owner", {
    sessionExpiresAt: Date.now() + 24 * 3600_000,
  });
  const where = {
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    companyId: scope.companyId,
    environment: "sandbox" as const,
  };
  return { t, scope, owner, where, apiKey };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** After the work that moved the clock. */
const later = () => Date.now() + 365 * 24 * 3600_000;
/** A developer of the fixture's project: the only one that sees it is its creator. */
async function developerOf(f: Fixture) {
  const { organizationId, companyId, projectId } = f.where;
  const member = await person(f.t, organizationId, "developer", {
    companyId,
    sessionExpiresAt: later(),
  });
  await f.t.run((ctx) =>
    ctx.db.patch("projects", projectId, {
      creatorMembershipId: member.membershipId,
      creatorEpoch: 0,
    }),
  );
  return member;
}

async function connect(
  f: Fixture,
  overrides: Partial<StripeConnectionConfig> = {},
  startDay?: string,
) {
  const connection = await f.owner.mutation(api.stripe.createConnection, {
    ...f.where,
    startDay,
    name: "Loja Exemplo",
    config: config(overrides),
  });
  await setSecret(f, connection.id);
  return connection.id;
}
const revisionOf = async (f: Fixture, id: Id<"stripeConnections">) =>
  (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!.endpointRevision;
/** Saves the secret over the one in force, as the form does. */
const setSecret = async (f: Fixture, connectionId: Id<"stripeConnections">, secret = SECRET) =>
  f.owner.mutation(api.stripe.setSigningSecret, {
    connectionId,
    expectedRevision: (await revisionOf(f, connectionId)) ?? null,
    secret,
  });
async function deliver(
  f: Fixture,
  connectionId: Id<"stripeConnections">,
  event: object,
  signature?: string,
) {
  const body = JSON.stringify(event);
  const response = await f.t.fetch(`/v1/stripe/connections/${connectionId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signature ?? sign(body) },
    body,
  });
  // `record` schedules the issuance or cancellation; run that step alone, leaving whatever it
  // schedules (the fiscal worker) to the test.
  vi.runOnlyPendingTimers();
  await f.t.finishInProgressScheduledFunctions();
  return { status: response.status, body: (await response.json()) as { code: string } };
}
const events = (f: Fixture) => f.t.run((ctx) => ctx.db.query("stripeEvents").collect());
const connections = async (f: Fixture) =>
  (
    await f.owner.query(api.stripe.listConnections, {
      organizationId: f.where.organizationId,
      projectId: f.where.projectId,
      paginationOpts: { numItems: 50, cursor: null },
    })
  ).page;
/** More connections like `connectionId`, past what any plan allows, written straight to the table. */
const crowd = (
  f: Fixture,
  connectionId: Id<"stripeConnections">,
  count: number,
  companyId = f.where.companyId,
) =>
  f.t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get("stripeConnections", connectionId))!;
    for (let i = 0; i < count; i++)
      await ctx.db.insert("stripeConnections", { ...row, companyId, name: `Loja ${i}` });
  });
const issuances = (f: Fixture) => f.t.run((ctx) => ctx.db.query("issuances").collect());
function code(promise: Promise<unknown>) {
  return promise.then(
    () => "OK",
    (error: { data?: { code?: string } }) => error.data?.code ?? "ERROR",
  );
}
/** The company's release of the real issuance, written straight to the table (ADR 0013). */
const releaseGate = (f: Fixture, production: boolean, blocked = false) =>
  f.t.run(async (ctx) => {
    const row = await ctx.db
      .query("issuanceGates")
      .withIndex("by_companyId", (q) => q.eq("companyId", f.scope.companyId))
      .unique();
    const fields = {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      production,
      releasedBefore: true,
      blocked,
      actor: "member:synthetic",
      reason: "Linha sintética de liberação",
      version: (row?.version ?? 0) + 1,
      updatedAt: Date.now(),
    };
    if (row) await ctx.db.replace("issuanceGates", row._id, fields);
    else await ctx.db.insert("issuanceGates", fields);
  });
/** The site with the real issuance; `fiscal` is FNFE_ISSUANCE_FISCAL (ADR 0013). */
const production = (fiscal: string) => {
  for (const [name, value] of Object.entries({
    APP_ENV: "installation",
    PRODUCT_ENV: "sandbox",
    EMAIL_MODE: "disabled",
    WEBHOOK_MODE: "https",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: "c".repeat(64),
    SITE_URL: "https://console.producao.invalid",
    CONVEX_SITE_URL: "https://brave-otter-123.convex.site",
    CONVEX_CLOUD_URL: "https://brave-otter-123.convex.cloud",
    API_URL: "https://api.producao.invalid",
    FNFE_ISSUANCE_FISCAL: fiscal,
  }))
    vi.stubEnv(name, value);
};
async function drive(t: T, operationId: Id<"operations">, steps = 3) {
  for (let i = 0; i < steps; i++) {
    const op = (await t.run((ctx) => ctx.db.get("operations", operationId)))!;
    if (!["queued", "retry_wait", "reconciling"].includes(op.state)) break;
    vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
    await t.action(internal.operationWorker.run, { operationId, generation: op.generation });
  }
}

describe("orçamento da etapa do evento", () => {
  it("deixa à etapa o que resta na transação menos a reserva do failEvent, nunca negativo", async () => {
    const metric = (remaining: number) => ({ used: 0, remaining });
    const meta = {
      getTransactionMetrics: async () => ({
        bytesRead: metric(16 * 1024 * 1024),
        bytesWritten: metric(1024),
        databaseQueries: metric(4096),
        documentsRead: metric(32_000),
        documentsWritten: metric(16_000),
        functionsScheduled: metric(1000),
        scheduledFunctionArgsBytes: metric(0),
        filesWritten: metric(0),
        fileWriteBytes: metric(0),
        filesRead: metric(0),
        fileReadBytes: metric(0),
      }),
    };
    expect(await stepLimits({ meta } as unknown as Parameters<typeof stepLimits>[0])).toEqual({
      bytesRead: 15 * 1024 * 1024,
      bytesWritten: 0,
      databaseQueries: 3996,
      documentsRead: 31_800,
      documentsWritten: 15_980,
      functionsScheduled: 990,
    });
  });
});

describe("conexão Stripe", () => {
  it("só owner ou admin configura, e só com perfil, atividade e concessão de emissão", async () => {
    const f = await fixture();
    const developer = await person(f.t, f.scope.organizationId, "developer");
    expect(
      await code(
        developer.mutation(api.stripe.createConnection, {
          ...f.where,
          name: "x",
          config: config(),
        }),
      ),
    ).not.toBe("OK");
    expect(
      await code(
        f.owner.mutation(api.stripe.createConnection, {
          ...f.where,
          name: "x",
          config: config({ exportActivityCode: "inexistente" }),
        }),
      ),
    ).toBe("STRIPE_EXPORT_ACTIVITY_INVALID");
    expect(
      await code(
        f.owner.mutation(api.stripe.createConnection, {
          ...f.where,
          name: "x",
          config: config({ market: "export", issRate: "2" }),
        }),
      ),
    ).toBe("STRIPE_ISS_RATE_INVALID");
    expect(
      await code(
        f.owner.mutation(api.stripe.createConnection, {
          ...f.where,
          name: "x",
          config: config({ issRate: "2.1234" }),
        }),
      ),
    ).toBe("STRIPE_ISS_RATE_INVALID");
    const id = await connect(f);
    const [listed] = await connections(f);
    expect(listed).toMatchObject({ id, secretSet: true, active: true });
    expect(JSON.stringify(listed)).not.toContain(SECRET);
    const stored = await f.t.run((ctx) => ctx.db.get("stripeConnections", id));
    expect(stored!.secret).not.toContain("whsec_");
  });

  it("responde a quem é de outra organização como se a conexão ou o evento não existissem", async () => {
    const f = await fixture();
    const connectionId = await connect(f);
    await deliver(f, connectionId, invoicePaid());
    const [event] = await events(f);
    // Ids que não existem em lugar nenhum: o mesmo tipo de documento, apagado.
    const gone = await f.t.run(async (ctx) => {
      const {
        _id: _c,
        _creationTime: _cc,
        ...c
      } = (await ctx.db.get("stripeConnections", connectionId))!;
      const { _id: _e, _creationTime: _ec, ...e } = event!;
      const ids = {
        connectionId: await ctx.db.insert("stripeConnections", c),
        eventId: await ctx.db.insert("stripeEvents", e),
      };
      await ctx.db.delete("stripeConnections", ids.connectionId);
      await ctx.db.delete("stripeEvents", ids.eventId);
      return ids;
    });
    const other = await f.t.mutation(internal.testing.operationProof.prepare, {
      keyHash: await hashApiKey(`fnfe_${crypto.randomUUID().replaceAll("-", "").padEnd(43, "c")}`),
      suffix: crypto.randomUUID(),
    });
    const outsider = await person(f.t, other.organizationId, "owner");
    const calls = (
      client: Pick<typeof outsider, "query" | "mutation">,
      ids: { connectionId: Id<"stripeConnections">; eventId: Id<"stripeEvents"> },
    ) => [
      client.mutation(api.stripe.updateConnection, {
        connectionId: ids.connectionId,
        expectedVersion: 1,
        name: "Loja Exemplo",
        config: config(),
        active: false,
      }),
      client.mutation(api.stripe.setSigningSecret, {
        connectionId: ids.connectionId,
        expectedRevision: null,
        secret: SECRET,
      }),
      client.query(api.stripe.listEvents, {
        connectionId: ids.connectionId,
        paginationOpts: { numItems: 5, cursor: null },
      }),
      client.mutation(api.stripe.retryEvent, { eventId: ids.eventId }),
      client.mutation(api.stripe.completeEvent, {
        eventId: ids.eventId,
        taker: {
          kind: "foreign",
          nifAbsence: 2,
          name: "Cliente Exemplo Inc.",
          address: {
            country: "CA",
            city: "Toronto",
            postalCode: "M5V 2T6",
            state: "ON",
            street: "Example Street",
            number: "100",
            district: "N/A",
          },
        },
      }),
    ];
    const foreign = await Promise.all(
      calls(outsider, { connectionId, eventId: event!._id }).map(code),
    );
    expect(foreign).toEqual(await Promise.all(calls(outsider, gone).map(code)));
    expect(new Set(foreign)).toEqual(new Set(["NOT_FOUND"]));
    // Without a session either: no UNAUTHENTICATED that only an existing id would get.
    const anonymous = await Promise.all(
      calls(f.t, { connectionId, eventId: event!._id }).map(code),
    );
    expect(new Set(anonymous)).toEqual(new Set(["NOT_FOUND"]));
  });

  it("exige documents:cancel para cancelar sozinha no reembolso", async () => {
    const f = await fixture({ cancelScope: false });
    expect(
      await code(
        f.owner.mutation(api.stripe.createConnection, {
          ...f.where,
          name: "x",
          config: config({ refundPolicy: "cancel" }),
        }),
      ),
    ).toBe("STRIPE_CANCEL_SCOPE_REQUIRED");
  });

  it("recusa assinatura inválida e registra a falha para o guia", async () => {
    const f = await fixture();
    const id = await connect(f);
    const result = await deliver(f, id, invoicePaid(), sign("{}"));
    expect(result).toEqual({ status: 400, body: { code: "SIGNATURE_INVALID" } });
    expect(await events(f)).toHaveLength(0);
    const connection = await f.t.run((ctx) => ctx.db.get("stripeConnections", id));
    expect(connection!.lastFailureCode).toBe("SIGNATURE_INVALID");
    const bare = await f.owner.mutation(api.stripe.createConnection, {
      ...f.where,
      name: "Sem segredo",
      config: config(),
    });
    expect((await deliver(f, bare.id, invoicePaid())).status).toBe(404);
    const noted = await f.t.run((ctx) => ctx.db.get("stripeConnections", bare.id));
    expect(noted!.lastFailureCode).toBe("SECRET_MISSING");
    const unknown = await f.t.fetch("/v1/stripe/connections/abc/events", {
      method: "POST",
      body: "{}",
    });
    expect(unknown.status).toBe(404);
  });

  it("recusa corpo acima do limite sem tamanho declarado, mesmo assinado, sem pôr o guia em erro", async () => {
    const f = await fixture();
    const id = await connect(f);
    const pulled = { bytes: 0 };
    const post = async (event: object) => {
      const body = JSON.stringify(event);
      pulled.bytes = 0;
      const response = await f.t.fetch(`/v1/stripe/connections/${id}/events`, {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": sign(body) },
        body: chunked(body, pulled),
        duplex: "half",
      } as RequestInit);
      return { status: response.status, body: (await response.json()) as { code: string } };
    };
    expect(
      await post({ ...invoicePaid({}, "evt_big"), pad: "x".repeat(4 * MAX_EVENT_BYTES) }),
    ).toEqual({
      status: 413,
      body: { code: "EVENT_TOO_LARGE" },
    });
    // Reading stops at the cap; the rest of the body is never pulled.
    expect(pulled.bytes).toBeLessThan(MAX_EVENT_BYTES + 2 * 65_536);
    expect(await events(f)).toEqual([]);
    const [listed] = await connections(f);
    expect(listed).toMatchObject({ lastFailureAt: null, lastFailureCode: null });
    // The same path still takes a small event sent in chunks.
    expect((await post(invoicePaid({}, "evt_small"))).status).toBe(200);
    expect(await events(f)).toHaveLength(1);
  });

  it("chamada sem assinatura é recusada sem pôr o guia em erro (#395)", async () => {
    const f = await fixture();
    const id = await connect(f);
    expect((await deliver(f, id, invoicePaid())).status).toBe(200);
    // Third-party noise at the connection's URL: no header, and a header without a signature.
    for (const header of ["", "t=1"])
      expect(await deliver(f, id, invoicePaid({}, "evt_noise"), header)).toEqual({
        status: 400,
        body: { code: "SIGNATURE_MISSING" },
      });
    const [listed] = await connections(f);
    expect(listed).toMatchObject({ lastFailureAt: null, lastFailureCode: null });
    expect(listed!.lastEventAt).not.toBeNull();
    expect(await events(f)).toHaveLength(1);
  });

  it("a primeira entrega com o novo segredo atualiza o guia dentro do minuto", async () => {
    const eventId = "evt_novo";
    const f = await fixture();
    const id = await connect(f);
    const listed = async () => (await connections(f))[0]!;
    const original = invoicePaid({ amount_paid: 0 }, "evt_original");
    vi.setSystemTime(NOW + 1_000);
    expect((await deliver(f, id, original)).status).toBe(200);
    expect((await listed()).lastEventAt).toBe(NOW + 1_000);
    const secret = `whsec_${"b2".repeat(16)}`;
    vi.setSystemTime(NOW + 10_000);
    await setSecret(f, id, secret);
    const waiting = await listed();
    vi.setSystemTime(NOW + 20_000);
    const event = invoicePaid({ amount_paid: 0 }, eventId);
    expect((await deliver(f, id, event, sign(JSON.stringify(event), secret))).status).toBe(200);
    expect((await listed()).lastEventAt).toBe(NOW + 20_000);
    expect(waiting.lastEventAt).toBeNull();
    expect(await events(f)).toHaveLength(2);
  });

  it("salvar o segredo pede login recente e, sem ele, o anterior continua valendo", async () => {
    const f = await fixture();
    const id = await connect(f);
    const expectedRevision = (await revisionOf(f, id)) ?? null;
    const { user, client } = await signedIn(f.t);
    await membership(f.t, f.scope.organizationId, user, "owner");
    const secret = `whsec_${"c3".repeat(16)}`;
    vi.setSystemTime(NOW + 16 * 60_000);
    const before = await f.t.run((ctx) => ctx.db.get("stripeConnections", id));
    await expect(
      client.mutation(api.stripe.setSigningSecret, { connectionId: id, expectedRevision, secret }),
    ).rejects.toThrow("RECENT_LOGIN_REQUIRED");
    expect(await f.t.run((ctx) => ctx.db.get("stripeConnections", id))).toEqual(before);
    const again = await loginAgain(f.t, user._id);
    await again.mutation(api.stripe.setSigningSecret, {
      connectionId: id,
      expectedRevision,
      secret,
    });
    expect((await connections(f))[0]!.secretSetAt).toBeGreaterThan(before!.secretSetAt!);
  });

  it("uma entrega e uma falha em andamento com o segredo anterior não alteram o guia", async () => {
    const f = await fixture();
    const id = await connect(f);
    const endpointRevision = await f.t.run(
      async (ctx) => (await ctx.db.get("stripeConnections", id))!.endpointRevision,
    );
    expect(endpointRevision).toBeDefined();
    await setSecret(f, id);
    await f.t.mutation(internal.stripe.noteFailure, {
      connectionId: id,
      endpointRevision,
      code: "SIGNATURE_INVALID",
    });
    await f.t.mutation(internal.stripe.record, {
      connectionId: id,
      endpointRevision,
      stripeEventId: "evt_old",
      type: "invoice.paid",
      livemode: false,
      reading: { kind: "ignored", code: "ZERO_AMOUNT" },
    });
    const [listed] = await connections(f);
    expect(listed).toMatchObject({ lastEventAt: null, lastFailureAt: null, lastFailureCode: null });
    expect(await events(f)).toHaveLength(1);
  });

  it("cobrança e estorno assinados com o segredo anterior não emitem nem cancelam depois da troca (#1046)", async () => {
    const f = await fixture();
    const id = await connect(f, { refundPolicy: "cancel" });
    const previous = await revisionOf(f, id);
    // Issued before the swap; its refund and a new charge were verified before it, recorded after.
    await deliver(f, id, invoicePaid());
    const [note] = await issuances(f);
    await drive(f.t, note!.operationId);
    expect((await issuances(f))[0]!.state).toBe("authorized");
    const operations = async () =>
      (await f.t.run((ctx) => ctx.db.query("operations").collect())).length;
    const before = await operations();
    await setSecret(f, id, `whsec_${"b2".repeat(16)}`);
    const late = async (event: object) => {
      const envelope = readEnvelope(JSON.stringify(event));
      if (!envelope || envelope === "INVALID") throw new Error("envelope");
      await f.t.mutation(internal.stripe.record, {
        connectionId: id,
        endpointRevision: previous,
        stripeEventId: envelope.id,
        type: envelope.type,
        livemode: envelope.livemode,
        reading: readCharge(envelope),
      });
    };
    const row = async (eventId: string) =>
      (await events(f)).find((e) => e.stripeEventId === eventId)!;
    await late(refund());
    await late(invoicePaid({ id: "in_2", payment_intent: "pi_2" }, "evt_late"));
    await late(dispute(30000, "evt_unknown", { id: "dp_9", payment_intent: "pi_9" }));
    vi.runOnlyPendingTimers();
    await f.t.finishInProgressScheduledFunctions();
    expect(await row("evt_refund_1")).toMatchObject({ state: "refund", code: "CANCEL_SUGGESTED" });
    // Not `NO_ISSUANCE`, which a later link would settle under the connection's policy.
    expect(await row("evt_unknown")).toMatchObject({
      state: "refund",
      code: "STRIPE_SECRET_CHANGED",
    });
    const held = await row("evt_late");
    expect(held).toMatchObject({ state: "failed", code: "STRIPE_SECRET_CHANGED" });
    expect((await issuances(f)).map((n) => n.state)).toEqual(["authorized"]);
    expect(await operations()).toBe(before);
    // A person who checked the payment releases it.
    await f.owner.mutation(api.stripe.retryEvent, { eventId: held._id });
    vi.runOnlyPendingTimers();
    await f.t.finishInProgressScheduledFunctions();
    expect((await row("evt_late")).state).toBe("issued");
    expect(await issuances(f)).toHaveLength(2);
  });

  it("duas trocas a partir do mesmo segredo: a segunda é recusada e a primeira vale (#1046)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const [seen] = await connections(f);
    const first = `whsec_${"b2".repeat(16)}`;
    const save = (secret: string) =>
      code(
        f.owner.mutation(api.stripe.setSigningSecret, {
          connectionId: id,
          expectedRevision: seen!.secretRevision,
          secret,
        }),
      );
    expect(await Promise.all([save(first), save(`whsec_${"c3".repeat(16)}`)])).toEqual([
      "OK",
      "STRIPE_CONNECTION_CHANGED",
    ]);
    const event = invoicePaid();
    expect((await deliver(f, id, event, sign(JSON.stringify(event), first))).status).toBe(200);
    // The settings draft is another version: changing the secret does not discard it.
    expect((await connections(f))[0]!.version).toBe(seen!.version);
  });

  it("grava o último evento no máximo uma vez por minuto, mas logo depois de uma falha (#396)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const lastEventAt = async () =>
      (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!.lastEventAt;
    // The connection was made at `NOW`: the events start a second later. Only the receipt counts
    // here, so the issuance it schedules stays pending: running it would move the clock past the
    // next event, and the clock only moves forward.
    const START = NOW + 1_000;
    const receive = async (event: object, signature?: string) => {
      const body = JSON.stringify(event);
      return (
        await f.t.fetch(`/v1/stripe/connections/${id}/events`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": signature ?? sign(body),
          },
          body,
        })
      ).status;
    };
    const at = async (offset: number, eventId: string) => {
      vi.setSystemTime(START + offset);
      expect(await receive(invoicePaid({}, eventId))).toBe(200);
    };
    await at(0, "evt_a");
    expect(await lastEventAt()).toBe(START);
    // A burst inside the minute leaves the connection untouched.
    await at(30_000, "evt_b");
    expect(await lastEventAt()).toBe(START);
    // A failure newer than the saved event is overtaken by the next event at once.
    vi.setSystemTime(START + 40_000);
    expect(await receive(invoicePaid({}, "evt_bad"), sign("{}"))).toBe(400);
    await at(45_000, "evt_c");
    expect(await lastEventAt()).toBe(START + 45_000);
    await at(90_000, "evt_d");
    expect(await lastEventAt()).toBe(START + 45_000);
    await at(105_000, "evt_e");
    expect(await lastEventAt()).toBe(START + 105_000);
    expect(await events(f)).toHaveLength(5);
  });

  it("recusa assinatura de outra conexão, vencida ou ausente sem gravar evento nem emitir (#134)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const other = await f.owner.mutation(api.stripe.createConnection, {
      ...f.where,
      name: "Outra loja",
      config: config(),
    });
    const OTHER = `whsec_${"b2".repeat(16)}`;
    await setSecret(f, other.id, OTHER);
    const body = JSON.stringify(invoicePaid());
    // Each connection proves events with its own secret only, in both directions.
    expect(await deliver(f, id, invoicePaid(), sign(body, OTHER))).toEqual({
      status: 400,
      body: { code: "SIGNATURE_INVALID" },
    });
    expect(await deliver(f, other.id, invoicePaid(), sign(body))).toEqual({
      status: 400,
      body: { code: "SIGNATURE_INVALID" },
    });
    expect(
      await deliver(f, id, invoicePaid(), sign(body, SECRET, Math.floor(Date.now() / 1000) - 3600)),
    ).toEqual({ status: 400, body: { code: "SIGNATURE_EXPIRED" } });
    expect(await deliver(f, id, invoicePaid(), "")).toEqual({
      status: 400,
      body: { code: "SIGNATURE_MISSING" },
    });
    expect(await events(f)).toHaveLength(0);
    expect(await issuances(f)).toHaveLength(0);
    // Control: the same body signed with the connection's own secret is recorded.
    expect(await deliver(f, id, invoicePaid())).toEqual({
      status: 200,
      body: { code: "RECEIVED" },
    });
  });

  it("dispensa só o cliente assinado na conta e modo confirmados, inclusive no rateio e replay", async () => {
    const f = await fixture();
    const policy = { foreignWithoutNif: "hold" as const, products: ["prod_A", "prod_B"] };
    const id = await connect(f, { ...policy, nifExceptions: ["cus_A teste acct_A"] });
    const other = await connect(f, policy);
    const charge = (n: number, customer: unknown, products = ["prod_A"]) => ({
      ...invoicePaid(
        {
          id: `in_${n}`,
          payment_intent: `pi_${n}`,
          customer,
          customer_tax_ids: [],
          lines: { data: products.map((product) => ({ price: { product } })) },
        },
        `evt_${n}`,
      ),
      account: "acct_A",
    });
    const renewal = charge(1, "cus_A");
    await deliver(f, id, renewal);
    await deliver(f, id, renewal);
    await deliver(f, id, { ...renewal, id: "evt_again" });
    await deliver(f, id, charge(2, { id: "cus_A" }, ["prod_A", "prod_B"]));
    await deliver(f, id, charge(3, "cus_B"));
    await deliver(f, id, charge(4, undefined));
    await deliver(f, id, { ...charge(5, "cus_A"), account: "acct_B" });
    await deliver(f, id, { ...charge(6, "cus_A"), livemode: true });
    await deliver(f, other, charge(7, "cus_A"));
    const rows = await events(f);
    expect(rows.filter((r) => r.state === "pending_data").map((r) => r.chargeId)).toEqual([
      "in_3",
      "in_4",
      "in_5",
      "in_6",
      "in_7",
    ]);
    const notes = await issuances(f);
    expect(notes).toHaveLength(2);
    for (const note of notes)
      expect(JSON.parse(note.snapshot)).toMatchObject({ taker: { nifAbsence: 2 } });
  });

  it("revogar e reincluir não autoriza a fila antiga nem o histórico e preserva o NIF informado", async () => {
    const f = await fixture();
    const hold = { foreignWithoutNif: "hold" as const };
    const id = await connect(f, hold);
    const change = (expectedVersion: number, nifExceptions: string[]) =>
      f.owner.mutation(api.stripe.updateConnection, {
        connectionId: id,
        expectedVersion,
        name: "Loja",
        active: true,
        config: config({ ...hold, nifExceptions }),
      });
    const customer = "cus_A";
    await deliver(f, id, invoicePaid({ customer, customer_tax_ids: [] }));
    const [held] = await events(f);
    await change(1, ["cus_A teste"]);
    await f.owner.mutation(api.stripe.retryEvent, { eventId: held!._id });
    await deliver(f, id, invoicePaid({ id: "in_2", payment_intent: "pi_2", customer }, "evt_2"));
    await deliver(
      f,
      id,
      invoicePaid({ id: "in_3", payment_intent: "pi_3", customer, customer_tax_ids: [] }, "evt_3"),
    );
    expect((await events(f))[0]).toMatchObject({ state: "pending_data", missing: ["nif"] });
    await change(2, []);
    await change(3, ["cus_A teste"]);
    const notes = await issuances(f);
    expect(notes).toHaveLength(2);
    for (const note of notes) await drive(f.t, note.operationId);
    const [withNif, revoked] = await issuances(f);
    expect(withNif!.state).toBe("authorized");
    expect(revoked!.submissions).toBe(0);
    const audit = (await f.t.run((ctx) => ctx.db.query("integrationAudit").collect())).filter(
      (row) => row.action.startsWith("stripe.nif_exception"),
    );
    expect(audit.map((row) => row.action)).toEqual([
      "stripe.nif_exception_added",
      "stripe.nif_exception_removed",
      "stripe.nif_exception_added",
    ]);
    expect(audit[0]!.target).toBe(audit[1]!.target);
    expect(audit[2]!.target).not.toBe(audit[0]!.target);
    expect(JSON.stringify(audit)).not.toContain(customer);
    const rotated = await setSecret(f, id);
    expect(rotated.config.nifExceptions).toBeUndefined();
  });

  it("trocar o segredo revoga e audita cada confirmação individualmente", async () => {
    const f = await fixture();
    const id = await connect(f, {
      foreignWithoutNif: "hold",
      nifExceptions: ["cus_A0 teste", "cus_A1 teste"],
    });
    await setSecret(f, id);
    const rows = await f.t.run((ctx) => ctx.db.query("integrationAudit").collect());
    const targets = (action: string) =>
      new Set(rows.filter((row) => row.action === action).map((row) => row.target));
    const added = targets("stripe.nif_exception_added");
    expect(added.size).toBe(2);
    expect(targets("stripe.nif_exception_removed")).toEqual(added);
  });

  it.each([
    ["API", "in_1", false, "fatura"],
    ["Stripe", "cs_1", false, "sessão"],
    ["API", "in_1", true, "fatura"],
    ["Stripe", "cs_1", false, "só Checkout"],
  ] as const)(
    "a primeira emissão por %s reserva uma única DPS para %s (divergência %s, %s)",
    async (first: "API" | "Stripe", chargeId: string, conflict: boolean, scenario: string) => {
      const f = await fixture();
      const settings = config({ invoices: scenario !== "só Checkout" });
      const id = await connect(f, settings);
      const event =
        scenario === "só Checkout"
          ? invoicedCheckout()
          : scenario === "sessão"
            ? checkout()
            : invoicePaid();
      const paired = scenario === "só Checkout" ? invoicePaid() : null;
      const reading = readCharge(envelope(event));
      if (reading.kind !== "charge") throw new Error(reading.kind);
      const plan = planIssuance({ config: settings, charge: reading.charge });
      if (plan.kind !== "ready") throw new Error(plan.kind);
      const post = () =>
        f.t.fetch("/v1/issuances", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${f.apiKey}`,
            "X-Environment": "sandbox",
            "Content-Type": "application/json",
            "Idempotency-Key": `stripe:${chargeId}`,
          },
          body: JSON.stringify({
            companyId: f.scope.companyId,
            ...plan.input,
            ...(conflict ? { description: "Outro serviço" } : {}),
          }),
        });
      if (first === "Stripe") {
        if (paired) await deliver(f, id, paired);
        await deliver(f, id, event);
        // Knowing the key cannot grant access to the issuance reserved by Stripe.
        expect((await post()).status).toBe(403);
      }
      await f.t.run(async (ctx) => {
        const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
        await ctx.db.patch("apiKeys", key._id, { scopes: [...key.scopes, "documents:issue"] });
      });
      const response = await post();
      expect(response.status).toBe(conflict && first === "Stripe" ? 409 : 202);
      if (first === "API") {
        await deliver(f, id, event);
        if (paired) await deliver(f, id, paired);
      }
      await deliver(f, id, event);
      const rows = await issuances(f);
      expect(rows.map((row) => row.number)).toEqual([1]);
      if (conflict && first === "Stripe")
        expect(await response.json()).toMatchObject({ error: { code: "IDEMPOTENCY_CONFLICT" } });
      else
        expect(await response.json()).toMatchObject({
          data: { reused: first === "Stripe", issuance: { id: rows[0]!._id } },
        });
      const received = await events(f);
      if (paired)
        expect(received.filter((e) => e.state === "ignored")).toMatchObject([
          { code: "TRIGGER_DISABLED" },
        ]);
      expect(received.filter((e) => e.state !== "ignored")).toMatchObject([
        conflict && first === "API"
          ? { state: "failed", code: "IDEMPOTENCY_CONFLICT" }
          : { state: "issued", issuanceId: rows[0]!._id },
      ]);
    },
  );

  it("emite a NFS-e de exportação da fatura paga pelo projeto, uma vez só", async () => {
    const f = await fixture();
    const id = await connect(f);
    expect(await deliver(f, id, invoicePaid())).toEqual({
      status: 200,
      body: { code: "RECEIVED" },
    });
    // Stripe resends the same event, and a second event about the same invoice arrives.
    await deliver(f, id, invoicePaid());
    await deliver(f, id, invoicePaid({}, "evt_invoice_again"));
    const rows = await events(f);
    expect(rows.map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_invoice_1", "issued", null],
      ["evt_invoice_again", "ignored", "DUPLICATE_CHARGE"],
    ]);
    const [issuance] = await issuances(f);
    expect(issuance).toMatchObject({
      projectId: f.where.projectId,
      transport: "simulated",
      number: 1,
    });
    expect(rows[1]!.issuanceId).toBe(issuance!._id);
    const op = await f.t.run((ctx) => ctx.db.get("operations", issuance!.operationId));
    expect(op!.sourceStripeConnectionId).toBe(id);
    await drive(f.t, issuance!.operationId);
    const done = await f.t.run((ctx) => ctx.db.get("issuances", issuance!._id));
    expect(done!.state).toBe("authorized");
    const snapshot = JSON.parse(done!.snapshot) as Record<string, unknown>;
    expect(snapshot).toMatchObject({ market: "export", taker: { nif: "123456789" } });
    // Line 2 of the address abroad is the complement, and the district takes the default (#744).
    const [dps] = await xmlOf(f.t, issuance!._id, "dps");
    expect(dps).toContain(
      "<xLgr>Market St</xLgr><nro>548</nro><xCpl>Suite 100</xCpl><xBairro>N/A</xBairro>",
    );
  });

  it("envia a data da fatura do Stripe só quando a regra de câmbio do perfil a usa (#381)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const snapshotOf = async () => {
      const rows = await issuances(f);
      return JSON.parse(rows[rows.length - 1]!.snapshot) as Record<string, unknown>;
    };
    // Profile on the issue date (the default): the request goes without the invoice date.
    await deliver(f, id, invoicePaid());
    expect(await snapshotOf()).not.toHaveProperty("invoiceDate");
    const profile = (await f.t.run((ctx) => ctx.db.query("nfseProfiles").first()))!;
    await f.t.run((ctx) =>
      ctx.db.patch("nfseProfiles", profile._id, {
        exchangeRule: { quote: "sale", rounding: "half-up", reference: "invoice" },
      }),
    );
    // The invoice's own date (`effective_at`, 30/09/2026 in Brasília), not the payment's.
    const effectiveAt = Math.floor(Date.UTC(2026, 9, 1, 2) / 1000);
    await deliver(
      f,
      id,
      invoicePaid(
        { id: "in_2", payment_intent: "pi_4", effective_at: effectiveAt },
        "evt_invoice_2",
      ),
    );
    expect(await snapshotOf()).toMatchObject({
      invoiceDate: "2026-09-30",
      exchangeRule: { reference: "invoice" },
    });
    // Without `effective_at`, the finalization date; a checkout has no invoice: the payment date.
    const finalizedAt = Math.floor(Date.UTC(2026, 9, 6, 15) / 1000);
    await deliver(
      f,
      id,
      invoicePaid(
        {
          id: "in_3",
          payment_intent: "pi_3",
          status_transitions: { paid_at: Math.floor(NOW / 1000), finalized_at: finalizedAt },
        },
        "evt_invoice_3",
      ),
    );
    expect(await snapshotOf()).toMatchObject({ invoiceDate: "2026-10-06" });
    await deliver(f, id, checkout());
    expect(await snapshotOf()).toMatchObject({ invoiceDate: "2026-10-08" });
    expect((await events(f)).map((e) => e.state)).toEqual(["issued", "issued", "issued", "issued"]);
  });

  it("segura sem gastar número quando falta dado, e libera com o tomador completo", async () => {
    const f = await fixture();
    const id = await connect(f);
    await deliver(
      f,
      id,
      checkout({ customer_details: { name: "Sem Endereço", address: { country: "CA" } } }),
    );
    const [held] = await events(f);
    expect(held).toMatchObject({
      state: "pending_data",
      missing: ["street", "postalCode", "city"],
    });
    expect(await issuances(f)).toHaveLength(0);
    expect(await f.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toHaveLength(0);
    // A bad taker is refused when submitted, with the issuance's own code.
    expect(
      await code(
        f.owner.mutation(api.stripe.completeEvent, {
          eventId: held!._id,
          taker: {
            kind: "foreign",
            nifAbsence: 2,
            name: "Sem Endereço Inc.",
            address: {
              country: "BR",
              city: "x",
              postalCode: "1",
              state: "x",
              street: "x",
              number: "1",
              district: "x",
            },
          },
        }),
      ),
    ).toBe("ISSUANCE_FIELD_INVALID");
    expect((await events(f))[0]!.state).toBe("pending_data");
    const operator = await person(f.t, f.scope.organizationId, "operator");
    // An operator without access to the company cannot release it.
    expect(await code(operator.mutation(api.stripe.retryEvent, { eventId: held!._id }))).toBe(
      "NOT_FOUND",
    );
    await f.owner.mutation(api.stripe.completeEvent, {
      eventId: held!._id,
      taker: {
        kind: "foreign",
        nifAbsence: 2,
        name: "Sem Endereço Inc.",
        address: {
          country: "CA",
          city: "Toronto",
          postalCode: "M5V 2T6",
          state: "ON",
          street: "King St W",
          number: "100",
          complement: "Floor 3",
          district: "N/A",
        },
      },
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const [released] = await events(f);
    expect(released!.state).toBe("issued");
    const [issuance] = await issuances(f);
    expect(issuance!.projectId).toBe(f.where.projectId);
    // The complement a person typed is frozen with the taker and reaches the DPS (#744).
    const snapshot = JSON.parse(issuance!.snapshot) as FrozenSnapshot;
    expect(snapshot.taker.address).toMatchObject({ complement: "Floor 3", district: "N/A" });
    const dps = buildDps(dpsInputOf(snapshot, issuance!.exchange!.brlAmount)).xml;
    expect(dps).toContain("<nro>100</nro><xCpl>Floor 3</xCpl><xBairro>N/A</xBairro>");
    expect(validateDpsXml(dps, PRODREST)).toEqual({ valid: true });
  });

  it("emite sozinha para o tomador nacional com CNPJ alfanumérico em minúsculas", async () => {
    const f = await fixture();
    // A one-row municipalities table, so the city and state of the customer resolve to an IBGE code.
    const entries = [
      {
        code: "3550308",
        description: "São Paulo",
        state: "SP",
        validFrom: "2025-01-01",
        validTo: null,
      },
    ];
    const hash = await sha256Hex(canonicalEntries(entries));
    const storageId = await f.t.run((ctx) =>
      ctx.storage.store(
        new Blob(
          [
            JSON.stringify({
              manifest: {
                dataset: "municipalities",
                version: "synthetic-stripe",
                source: "Corpus sintético Freecorps",
                sourceUrl: "https://example.invalid/references",
                sourceVersion: "synthetic-stripe",
                retrievedAt: "2026-09-22T00:00:00Z",
                asOf: "2026-09-22",
                coverage: "intervals",
                sourceSha256: hash,
                contentSha256: hash,
                count: entries.length,
                termsUrl: "https://example.invalid/synthetic-terms",
                redistribution: "synthetic",
                terms: "Dados inventados para testes, sem correspondência fiscal.",
              },
              entries,
            }),
          ],
          { type: "application/json" },
        ),
      ),
    );
    const versionId = await f.t.action(internal.referenceLoad.stage, { storageId });
    await f.t.mutation(internal.referenceImport.publish, {
      versionId,
      expectedGeneration: 0,
      reason: "Prova sintética",
    });
    const id = await connect(f);
    const brazilian = (document: string, eventId: string, invoiceId: string) =>
      invoicePaid(
        {
          id: invoiceId,
          payment_intent: `pi_${invoiceId}`,
          currency: "brl",
          customer_name: "Cliente Sintético Ltda",
          customer_address: {
            line1: "Avenida Paulista, 1000",
            line2: "Bela Vista",
            city: "São Paulo",
            state: "SP",
            postal_code: "01310-100",
            country: "BR",
          },
          customer_tax_ids: [{ type: "br_cnpj", value: document }],
        },
        eventId,
      );
    await deliver(f, id, brazilian("12.abc.345/01de-35", "evt_br_lower", "in_br_1"));
    await deliver(f, id, brazilian("12.abc.345/01de-36", "evt_br_bad", "in_br_2"));
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const rows = await events(f);
    expect(rows.map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_br_lower", "issued", null],
      ["evt_br_bad", "failed", "ISSUANCE_TAKER_DOCUMENT_INVALID"],
    ]);
    const [issuance] = await issuances(f);
    expect(JSON.parse(issuance!.snapshot)).toMatchObject({
      market: "domestic",
      taker: { documentType: "CNPJ", document: "12ABC34501DE35" },
    });
  });

  it("checkout com fatura vira uma nota só, em qualquer ordem e sem payment intent na fatura (#390)", async () => {
    const later = invoicedCheckout({ invoice: null });
    const orders = [
      ["checkout primeiro", [invoicedCheckout(), invoicePaid()]],
      ["fatura primeiro", [invoicePaid(), invoicedCheckout()]],
      ["checkout, ligação, fatura", [later, invoicePaymentPaid(), basilInvoicePaid()]],
      ["fatura, ligação, checkout", [basilInvoicePaid(), invoicePaymentPaid(), later]],
      ["ligação, checkout, fatura", [invoicePaymentPaid(), later, basilInvoicePaid()]],
      ["fatura sem ligação, checkout", [basilInvoicePaid(), later]],
    ] as const;
    for (const [label, sequence] of orders) {
      const f = await fixture();
      const id = await connect(f);
      for (const event of sequence) await deliver(f, id, event);
      // Paid later by an async method: the session arrives a second time.
      await deliver(
        f,
        id,
        invoicedCheckout({}, "evt_checkout_async", "checkout.session.async_payment_succeeded"),
      );
      const rows = (await events(f)).filter((e) => e.code !== "PAYMENT_LINKED");
      expect(
        rows
          .map((e) => [e.chargeId, e.state, e.code ?? null])
          .sort((a, b) => String(a).localeCompare(String(b))),
        label,
      ).toEqual([
        ["cs_1", "ignored", "CHECKOUT_INVOICED"],
        ["cs_1", "ignored", "CHECKOUT_INVOICED"],
        ["in_1", "issued", null],
      ]);
      expect(await issuances(f), label).toHaveLength(1);
    }
  });

  it("com as faturas desligadas, o checkout com fatura emite e a fatura não (#390)", async () => {
    const f = await fixture();
    const id = await connect(f, { invoices: false });
    await deliver(f, id, basilInvoicePaid());
    await deliver(f, id, invoicedCheckout());
    expect((await events(f)).map((e) => [e.chargeId, e.state, e.code ?? null])).toEqual([
      ["in_1", "ignored", "TRIGGER_DISABLED"],
      ["cs_1", "issued", null],
    ]);
    expect(await issuances(f)).toHaveLength(1);
  });

  it("o mesmo payment intent em outra cobrança não gera segunda nota (#390)", async () => {
    // A session that does not say it creates the invoice, and an invoice that names the payment.
    for (const [first, second] of [
      [checkout({ payment_intent: "pi_1" }), invoicePaid()],
      [invoicePaid(), checkout({ payment_intent: "pi_1" })],
    ]) {
      const f = await fixture();
      const id = await connect(f);
      await deliver(f, id, first!);
      await deliver(f, id, second!);
      const rows = await events(f);
      expect(rows.map((e) => [e.state, e.code ?? null])).toEqual([
        ["issued", null],
        ["ignored", "DUPLICATE_CHARGE"],
      ]);
      const [issuance] = await issuances(f);
      expect(rows[1]!.issuanceId).toBe(issuance!._id);
      // Another payment still issues.
      await deliver(f, id, checkout({ id: "cs_2", payment_intent: "pi_2" }, "evt_other"));
      expect(await issuances(f)).toHaveLength(2);
    }
  });

  it("o reembolso de um checkout com fatura acha a nota da fatura (#390)", async () => {
    const f = await fixture();
    const id = await connect(f);
    await deliver(f, id, basilInvoicePaid());
    await deliver(f, id, invoicedCheckout());
    await deliver(f, id, invoicePaymentPaid());
    await deliver(f, id, refund(true));
    const rows = await events(f);
    expect(
      rows.map((e) => [e.stripeEventId, e.state, e.code ?? null, e.refundAction ?? null]),
    ).toEqual([
      ["evt_invoice_1", "issued", null, "suggested"],
      ["evt_checkout_1", "ignored", "CHECKOUT_INVOICED", null],
      ["evt_link_1", "ignored", "PAYMENT_LINKED", null],
      ["evt_refund_1", "refund", "CANCEL_SUGGESTED", null],
    ]);
    expect(rows[3]!.issuanceId).toBe(rows[0]!.issuanceId);
  });

  it("duas aplicações na mesma conta Stripe: cada conexão emite só as cobranças dos seus produtos (#745)", async () => {
    const f = await fixture();
    // Application A sells a plan (prod_A) with a setup fee (prod_A2); application B sells prod_B.
    const a = await connect(f, { products: ["prod_A", "prod_A2"] });
    const b = await connect(f, { products: ["prod_B"] });
    const line = (product: string, description = product) => ({
      description,
      pricing: { type: "price_details", price_details: { price: `price_${product}`, product } },
    });
    const invoice = (id: string, pi: string, lines: object[], event: string) =>
      invoicePaid({ id, payment_intent: pi, lines: { data: lines, has_more: false } }, event);
    // Every event reaches both endpoints, as Stripe does with two endpoints of one account.
    const both = async (event: object) => {
      await deliver(f, a, event);
      await deliver(f, b, event);
    };
    // First subscription invoice of A, with the setup fee; then a renewal with a proration line.
    await both(invoice("in_a1", "pi_a1", [line("prod_A"), line("prod_A2")], "evt_a1"));
    await both(
      invoice("in_a2", "pi_a2", [line("prod_A"), line("prod_A", "Ajuste proporcional")], "evt_a2"),
    );
    // B's invoice.
    await both(invoice("in_b1", "pi_b1", [line("prod_B")], "evt_b1"));
    // A mixed invoice: never attributed whole to one application.
    await both(invoice("in_m1", "pi_m1", [line("prod_A"), line("prod_B")], "evt_m1"));
    // A one-off Checkout carries no lines.
    await both(checkout({ id: "cs_9", payment_intent: "pi_9" }, "evt_cs9"));
    // Stripe resends one event: no second effect.
    await both(invoice("in_a1", "pi_a1", [line("prod_A"), line("prod_A2")], "evt_a1"));
    const rows = async (connectionId: Id<"stripeConnections">) =>
      (await events(f))
        .filter((e) => e.connectionId === connectionId)
        .map((e) => [e.stripeEventId, e.state, e.code ?? null]);
    expect(await rows(a)).toEqual([
      ["evt_a1", "issued", null],
      ["evt_a2", "issued", null],
      ["evt_b1", "ignored", "OUT_OF_SCOPE"],
      ["evt_m1", "failed", "STRIPE_SCOPE_MIXED"],
      ["evt_cs9", "failed", "STRIPE_SCOPE_UNKNOWN"],
    ]);
    expect(await rows(b)).toEqual([
      ["evt_a1", "ignored", "OUT_OF_SCOPE"],
      ["evt_a2", "ignored", "OUT_OF_SCOPE"],
      ["evt_b1", "issued", null],
      ["evt_m1", "failed", "STRIPE_SCOPE_MIXED"],
      ["evt_cs9", "failed", "STRIPE_SCOPE_UNKNOWN"],
    ]);
    expect(await issuances(f)).toHaveLength(3);
    // A refund of B's charge finds no note in A; the one of A's charge reaches A's note only.
    const refundOf = (charge: string, pi: string, event: string) => {
      const r = refund(true, event);
      return { ...r, data: { object: { ...r.data.object, id: charge, payment_intent: pi } } };
    };
    await both(refundOf("ch_b1", "pi_b1", "evt_rb1"));
    await both(refundOf("ch_a1", "pi_a1", "evt_ra1"));
    const reversals = async (connectionId: Id<"stripeConnections">) =>
      (await rows(connectionId)).filter(([event]) => String(event).startsWith("evt_r"));
    expect(await reversals(a)).toEqual([
      ["evt_rb1", "refund", "NO_ISSUANCE"],
      ["evt_ra1", "refund", "CANCEL_SUGGESTED"],
    ]);
    expect(await reversals(b)).toEqual([
      ["evt_rb1", "refund", "CANCEL_SUGGESTED"],
      ["evt_ra1", "refund", "NO_ISSUANCE"],
    ]);
    // A full refund of the checkout held by the scope stops it in both connections.
    await both(refundOf("ch_9", "pi_9", "evt_r9"));
    for (const connectionId of [a, b])
      expect((await rows(connectionId)).filter(([e]) => e === "evt_cs9" || e === "evt_r9")).toEqual(
        [
          ["evt_cs9", "ignored", "CHARGE_REVERSED"],
          ["evt_r9", "refund", "ISSUANCE_STOPPED"],
        ],
      );
    // A person who knows the mixed invoice is A's releases it in A; it issues once. Released in B
    // too, it stays the same payment: no second NFS-e.
    const held = async (connectionId: Id<"stripeConnections">) =>
      (await events(f)).find(
        (e) => e.connectionId === connectionId && e.stripeEventId === "evt_m1",
      )!;
    const step = async () => {
      vi.runOnlyPendingTimers();
      await f.t.finishInProgressScheduledFunctions();
    };
    const inA = await held(a);
    await f.owner.mutation(api.stripe.retryEvent, { eventId: inA._id });
    await step();
    expect(await held(a)).toMatchObject({ state: "issued", scopeConfirmedBy: expect.any(String) });
    await f.owner.mutation(api.stripe.retryEvent, { eventId: (await held(b))._id });
    await step();
    expect(await held(b)).toMatchObject({ state: "ignored", code: "DUPLICATE_CHARGE" });
    expect(await issuances(f)).toHaveLength(4);
  });

  /** A second integration project of the organization, granted the company to issue. */
  async function otherProject(f: Fixture) {
    const { projectId } = await f.owner.mutation(api.projects.create, {
      organizationId: f.scope.organizationId,
      name: "Outra aplicação",
      externalReference: "outra-aplicacao",
    });
    await f.owner.mutation(api.projects.grantCompany, {
      organizationId: f.scope.organizationId,
      projectId,
      companyId: f.scope.companyId,
      scopes: ["documents:issue", "documents:cancel"],
      environments: ["sandbox"],
      expectedVersion: 0,
    });
    return projectId;
  }

  it("só assinaturas exige vínculo na fatura atual ou legada e mantém uma nota na reentrega", async () => {
    const f = await fixture();
    expect(await code(connect(f, { subscriptionsOnly: true }))).toBe("STRIPE_TRIGGER_REQUIRED");
    expect(await code(connect(f, { subscriptionsOnly: true, invoices: false }))).toBe(
      "STRIPE_TRIGGER_REQUIRED",
    );
    const id = await connect(f, { subscriptionsOnly: true, checkouts: false });
    const paid = (i: number, extra: object) =>
      invoicePaid({ id: `in_${i}`, payment_intent: `pi_${i}`, ...extra }, `evt_${i}`);
    const first = paid(1, {
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_A" } },
    });
    await deliver(f, id, first);
    await deliver(f, id, first);
    await deliver(f, id, paid(2, { subscription: { id: "sub_A" } }));
    await deliver(f, id, paid(3, { billing_reason: "subscription_cycle" }));
    await deliver(
      f,
      id,
      paid(4, { parent: { subscription_details: { subscription: "cus_wrong" } } }),
    );
    await deliver(f, id, invoicedCheckout());
    expect(await events(f)).toMatchObject([
      { state: "issued" },
      { state: "issued" },
      { state: "ignored", code: "SUBSCRIPTION_REQUIRED" },
      { state: "ignored", code: "SUBSCRIPTION_REQUIRED" },
      { state: "ignored", code: "TRIGGER_DISABLED" },
    ]);
    expect(await issuances(f)).toHaveLength(2);
  });

  it("corta pelo pagamento à meia-noite de Brasília, sem perder estornos ou duplicar reentregas", async () => {
    const f = await fixture();
    expect(await code(connect(f, {}, "2026-02-29"))).toBe("STRIPE_INVALID_START");
    const id = await connect(f, {}, "2026-10-08");
    const start = Date.UTC(2026, 9, 8, 3) / 1000;
    const old = invoicePaid(
      { status_transitions: { paid_at: start - 1 }, id: "in_old" },
      "evt_old",
    );
    await deliver(f, id, old);
    await deliver(f, id, old);
    await deliver(f, id, { ...checkout(), created: start - 1 });
    await deliver(f, id, invoicePaid({ status_transitions: { paid_at: start } }));
    await deliver(f, id, refund());
    expect(await events(f)).toMatchObject([
      { state: "ignored", code: "BEFORE_START" },
      { state: "ignored", code: "BEFORE_START" },
      { state: "issued" },
      { state: "refund", code: "CANCEL_SUGGESTED" },
    ]);
    expect(await issuances(f)).toHaveLength(1);
  });

  it("mantém o corte original ao editar, desativar e reativar a conexão", async () => {
    const f = await fixture();
    const id = await connect(f, {}, "2026-10-08");
    const start = Date.UTC(2026, 9, 8, 3);
    const [created] = await connections(f);
    expect(created).toMatchObject({ id, paidFrom: start });
    let version = created!.version;
    for (const active of [true, false, true]) {
      const saved = await f.owner.mutation(api.stripe.updateConnection, {
        connectionId: id,
        expectedVersion: version,
        name: "Loja atualizada",
        config: config(),
        active,
      });
      expect(saved).toMatchObject({ active, paidFrom: start });
      version = saved.version;
    }
    await deliver(f, id, { ...checkout(), created: start / 1000 - 1 });
    await deliver(f, id, invoicePaid({ status_transitions: { paid_at: start / 1000 } }));
    expect(await events(f)).toMatchObject([
      { state: "ignored", code: "BEFORE_START" },
      { state: "issued" },
    ]);
    expect(await issuances(f)).toHaveLength(1);
  });

  it("começa no segundo de criação e mantém as conexões sem corte", async () => {
    const f = await fixture();
    vi.setSystemTime(NOW + 500);
    const id = await connect(f);
    const old = { ...checkout(), created: NOW / 1000 - 1 };
    await deliver(f, id, old);
    await deliver(f, id, invoicePaid());
    const legacy = await connect(f);
    await f.t.run((ctx) => ctx.db.patch("stripeConnections", legacy, { paidFrom: undefined }));
    await deliver(f, legacy, old);
    expect(await events(f)).toMatchObject([
      { state: "ignored", code: "BEFORE_START" },
      { state: "issued" },
      { state: "issued" },
    ]);
  });

  it("recusa emissão direta e reabertura de estados finais do evento", () => {
    expect(() => nextStripeState("initial", "issued")).toThrow(/Transição inválida/);
    for (const state of ["ignored", "refund"] as const)
      expect(() => nextStripeState(state, "queued")).toThrow(/Transição inválida/);
  });

  // Cada par ordenado abre uma sequência e encerra outra. As inversas também
  // estão na tabela. Cada ordem é entregue de novo nos dois modos de vínculo.
  const orders = [
    ["fatura", "checkout", "reembolso", "disputa"],
    ["fatura", "reembolso", "disputa", "checkout"],
    ["fatura", "disputa", "checkout", "reembolso"],
    ["checkout", "fatura", "disputa", "reembolso"],
    ["checkout", "reembolso", "fatura", "disputa"],
    ["checkout", "disputa", "reembolso", "fatura"],
    ["reembolso", "fatura", "checkout", "disputa"],
    ["reembolso", "checkout", "disputa", "fatura"],
    ["reembolso", "disputa", "fatura", "checkout"],
    ["disputa", "fatura", "reembolso", "checkout"],
    ["disputa", "checkout", "fatura", "reembolso"],
    ["disputa", "reembolso", "checkout", "fatura"],
  ] as const;

  for (const split of [false, true]) {
    const payment = {
      fatura: split ? basilInvoicePaid() : invoicePaid(),
      checkout: split
        ? invoicedCheckout()
        : checkout({ payment_intent: "pi_1", amount_total: 30000, currency: "cad" }),
      reembolso: refund(),
      disputa: dispute(),
    };
    it.each(orders.map((order) => ({ order, label: order.join(" → ") })))(
      `propriedades Stripe por ${split ? "fatura vinculada" : "PaymentIntent"}: $label`,
      async ({ order }) => {
        const f = await fixture();
        const a = await connect(f, { invoices: !split });
        const b = await connect(
          { ...f, where: { ...f.where, projectId: await otherProject(f) } },
          { checkouts: !split },
        );
        const play = async () => {
          for (const name of order)
            for (const id of [a, b]) expect((await deliver(f, id, payment[name])).status).toBe(200);
          await f.t.finishAllScheduledFunctions(vi.runAllTimers);
          const rows = await events(f);
          expect(rows).toHaveLength(2 * order.length);
          expect(rows.map((row) => row.state)).not.toContain("queued");
          const notes = await issuances(f);
          expect(notes.length).toBeLessThanOrEqual(1);
          if (order[0] === "fatura" || order[0] === "checkout") expect(notes).toHaveLength(1);
          return { rows, notes };
        };
        const first = await play();
        expect(await play()).toEqual(first);
      },
    );
  }

  it.each(["no mesmo projeto", "em outro projeto"])(
    "duas conexões sem escopo de produto na mesma conta Stripe emitem uma nota por pagamento, %s",
    async (where) => {
      const f = await fixture();
      // Two endpoints of one Stripe account, neither with products: every charge is `in` for both.
      const a = await connect(f);
      const b =
        where === "no mesmo projeto"
          ? await connect(f, { description: "Assinatura do software" })
          : await connect(
              { ...f, where: { ...f.where, projectId: await otherProject(f) } },
              {
                description: "Assinatura do software",
              },
            );
      const both = async (event: object) => {
        await deliver(f, a, event);
        await deliver(f, b, event);
      };
      await both(invoicePaid({ id: "in_d1", payment_intent: "pi_d1" }, "evt_d1"));
      await both(checkout({ id: "cs_d2", payment_intent: "pi_d2" }, "evt_d2"));
      // The same payment under another id: B's own checkout row is ignored, so only the other
      // connection's PaymentIntent tells it apart.
      await both(invoicePaid({ id: "in_d2", payment_intent: "pi_d2" }, "evt_d3"));
      const rows = async (connectionId: Id<"stripeConnections">) =>
        (await events(f))
          .filter((e) => e.connectionId === connectionId)
          .map((e) => [e.stripeEventId, e.state, e.code ?? null]);
      expect(await rows(a)).toEqual([
        ["evt_d1", "issued", null],
        ["evt_d2", "issued", null],
        ["evt_d3", "ignored", "DUPLICATE_CHARGE"],
      ]);
      expect(await rows(b)).toEqual([
        ["evt_d1", "ignored", "DUPLICATE_CHARGE"],
        ["evt_d2", "ignored", "DUPLICATE_CHARGE"],
        ["evt_d3", "ignored", "DUPLICATE_CHARGE"],
      ]);
      expect(await issuances(f)).toHaveLength(2);
      // The refund reaches the note in the connection that issued it, and only there.
      const r = refund(true, "evt_rd1");
      await both({
        ...r,
        data: { object: { ...r.data.object, id: "ch_d1", payment_intent: "pi_d1" } },
      });
      expect((await rows(a)).find(([e]) => e === "evt_rd1")).toEqual([
        "evt_rd1",
        "refund",
        "CANCEL_SUGGESTED",
      ]);
      expect((await rows(b)).find(([e]) => e === "evt_rd1")).toEqual([
        "evt_rd1",
        "refund",
        "NO_ISSUANCE",
      ]);
    },
  );

  it.each([
    ["pelo mesmo id", invoicePaid({ payment_intent: undefined }), invoicePaid({}, "evt_b")],
    ["pelo PaymentIntent", checkout({ payment_intent: "pi_1" }), invoicePaid()],
    ["da fatura do Checkout", invoicedCheckout(), invoicePaid({ payment_intent: undefined })],
    ["do Checkout da fatura", invoicePaid({ payment_intent: undefined }), invoicedCheckout()],
  ])(
    "acha a nota de outro projeto %s com mais de 100 conexões na empresa (#1014)",
    async (_, issued, repeated) => {
      const f = await fixture();
      // `b` only takes checkouts when it must issue by one: with invoices on, the invoice would.
      const b = await connect(f, { invoices: repeated.type === "invoice.paid" });
      await crowd(f, b, 110);
      const a = await connect(
        { ...f, where: { ...f.where, projectId: await otherProject(f) } },
        { invoices: issued.type === "invoice.paid" },
      );
      await deliver(f, a, issued);
      await deliver(f, b, repeated);
      expect((await events(f)).map((e) => [e.connectionId, e.state, e.code ?? null])).toEqual([
        [a, "issued", null],
        [b, "ignored", "DUPLICATE_CHARGE"],
      ]);
      expect(await issuances(f)).toHaveLength(1);
    },
  );

  it("passa por mais de 20 notas rejeitadas do pagamento até achar a que vale (#1014)", async () => {
    const f = await fixture();
    const b = await connect(f);
    const a = await connect({ ...f, where: { ...f.where, projectId: await otherProject(f) } });
    await deliver(f, a, invoicePaid());
    const standing = (await events(f))[0]!;
    await f.t.run(async (ctx) => {
      const {
        _id: _,
        _creationTime: __,
        ...note
      } = (await ctx.db.get("issuances", standing.issuanceId!))!;
      const rejected = await ctx.db.insert("issuances", { ...note, state: "rejected" });
      const { _id, _creationTime, ...row } = standing;
      // The rejected ones come first in the index; the standing note is the last.
      await ctx.db.delete("stripeEvents", _id);
      for (let i = 0; i < 25; i++)
        await ctx.db.insert("stripeEvents", {
          ...row,
          stripeEventId: `evt_rejected_${i}`,
          issuanceId: rejected,
        });
      await ctx.db.insert("stripeEvents", row);
    });
    await deliver(f, b, invoicePaid());
    expect((await events(f)).at(-1)).toMatchObject({
      connectionId: b,
      state: "ignored",
      code: "DUPLICATE_CHARGE",
    });
  });

  it("a nota da mesma cobrança em outra empresa ou outro ambiente não impede a emissão (#1014)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const other = await f.t.mutation(internal.testing.operationProof.prepare, {
      keyHash: await hashApiKey(`fnfe_${crypto.randomUUID().replaceAll("-", "").padEnd(43, "d")}`),
      suffix: crypto.randomUUID(),
    });
    const elsewhere = await connect({
      ...f,
      where: { ...f.where, projectId: await otherProject(f) },
    });
    await deliver(f, elsewhere, invoicePaid());
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.query("stripeEvents").first())!;
      await ctx.db.patch("stripeEvents", _id, { environment: "production" });
      await ctx.db.patch("stripeConnections", elsewhere, { environment: "production" });
      await ctx.db.insert("stripeEvents", {
        ...row,
        organizationId: other.organizationId,
        projectId: other.projectId,
        companyId: other.companyId,
      });
    });
    await deliver(f, id, invoicePaid());
    expect((await events(f)).at(-1)).toMatchObject({ connectionId: id, state: "issued" });
  });

  it("a lista pagina além de 100 conexões, da mais nova à mais antiga, só com as empresas do membro (#1014)", async () => {
    const f = await fixture();
    const { organizationId, projectId, companyId } = f.where;
    const first = await connect(f);
    const hidden = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...company } = (await ctx.db.get("companies", companyId))!;
      return ctx.db.insert("companies", { ...company, cnpj: "11444777000161" });
    });
    await crowd(f, first, 60);
    await crowd(f, first, 60, hidden);
    const pages = async (client: Pick<Fixture["owner"], "query">) => {
      const sizes: number[] = [];
      const rows = [];
      for (let cursor: string | null = null, done = false; !done;) {
        const page: Awaited<ReturnType<typeof ask>> = await ask(client, cursor);
        sizes.push(page.page.length);
        rows.push(...page.page);
        cursor = page.continueCursor;
        done = page.isDone;
      }
      return { sizes, rows };
    };
    const ask = (client: Pick<Fixture["owner"], "query">, cursor: string | null) =>
      client.query(api.stripe.listConnections, {
        organizationId,
        projectId,
        paginationOpts: { numItems: 50, cursor },
      });
    const all = await pages(f.owner);
    expect(all.rows).toHaveLength(121);
    expect(new Set(all.rows.map((c) => c.id)).size).toBe(121);
    expect(all.rows.at(-1)!.id).toBe(first);
    // Whoever reaches one company sees only its connections: the first page has none of them.
    const developer = await person(f.t, organizationId, "developer", { companyId });
    await f.t.run((ctx) =>
      ctx.db.patch("projects", projectId, {
        creatorMembershipId: developer.membershipId,
        creatorEpoch: 0,
      }),
    );
    const own = await pages(developer);
    expect(own.sizes[0]).toBe(0);
    expect(own.rows).toHaveLength(61);
    expect(own.rows.every((c) => c.companyId === companyId)).toBe(true);
    const { organizationId: otherOrganization } = await f.t.mutation(
      internal.testing.operationProof.prepare,
      { keyHash: "e".repeat(64), suffix: crypto.randomUUID() },
    );
    const outsider = await person(f.t, otherOrganization, "owner");
    expect(await code(ask(outsider, null))).toBe("ACCESS_DENIED");
  });

  it("só libera nova tentativa na mesma conexão depois da rejeição da NFS-e", async () => {
    const f = await fixture();
    const id = await connect(f);
    await deliver(
      f,
      id,
      invoicePaid({ lines: { data: [{ description: "Teste [simular:rejeicao]" }] } }),
    );
    const eventId = (await events(f))[0]!._id;
    const first = (await issuances(f))[0]!;
    const retry = () => f.owner.mutation(api.stripe.retryEvent, { eventId });
    expect(await code(retry())).toBe("STRIPE_EVENT_NOT_RELEASABLE");
    await drive(f.t, first.operationId);
    expect(await issuances(f)).toMatchObject([{ state: "rejected" }]);
    await retry();
    expect(await events(f)).toMatchObject([{ state: "queued", attempt: 1 }]);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const notes = await issuances(f);
    expect(notes).toHaveLength(2);
    expect(await events(f)).toMatchObject([{ state: "issued", issuanceId: notes[1]!._id }]);
  });

  it("a NFS-e rejeitada em uma conexão não impede a de outro projeto de emitir o pagamento", async () => {
    const f = await fixture();
    const a = await connect(f);
    // In the same project the idempotency key of the charge is the same: B would only replay A.
    const b = await connect({ ...f, where: { ...f.where, projectId: await otherProject(f) } });
    const rejecting = invoicePaid(
      {
        id: "in_r1",
        payment_intent: "pi_r1",
        lines: { data: [{ description: "Teste [simular:rejeicao]" }] },
      },
      "evt_r1",
    );
    await deliver(f, a, rejecting);
    for (const issuance of await issuances(f)) await drive(f.t, issuance.operationId);
    expect((await issuances(f)).map((i) => i.state)).toEqual(["rejected"]);
    // The same payment reaches B only now: A's note was rejected, so B issues.
    await deliver(f, b, rejecting);
    const [inA, inB] = (await events(f)).map((e) => [e.connectionId, e.state, e.code ?? null]);
    expect(inA).toEqual([a, "issued", null]);
    expect(inB).toEqual([b, "issued", null]);
    expect(await issuances(f)).toHaveLength(2);
  });

  it.each(["checkout antes", "fatura antes"])(
    "conexão só de checkouts e conexão só de faturas emitem uma nota pelo Checkout com fatura, %s (#811)",
    async (order) => {
      const f = await fixture();
      const a = await connect(f, { invoices: false });
      const b = await connect(
        { ...f, where: { ...f.where, projectId: await otherProject(f) } },
        { checkouts: false },
      );
      const both = async (event: object) => {
        await deliver(f, a, event);
        await deliver(f, b, event);
      };
      // The invoice names no PaymentIntent yet: only the session's `invoice` ties `in_1` to `cs_1`.
      const session = invoicedCheckout({}, "evt_cs");
      const invoice = invoicePaid({ payment_intent: undefined }, "evt_in");
      for (const event of order === "checkout antes" ? [session, invoice] : [invoice, session])
        await both(event);
      await both(invoicePaymentPaid("evt_link"));
      const row = async (connectionId: Id<"stripeConnections">, stripeEventId: string) => {
        const e = (await events(f)).find(
          (e) => e.connectionId === connectionId && e.stripeEventId === stripeEventId,
        )!;
        return [e.state, e.code ?? null];
      };
      // The first to arrive issues; the other connection's own trigger finds it issued.
      const checkoutFirst = order === "checkout antes";
      expect(await row(a, "evt_cs")).toEqual(
        checkoutFirst ? ["issued", null] : ["ignored", "DUPLICATE_CHARGE"],
      );
      expect(await row(b, "evt_in")).toEqual(
        checkoutFirst ? ["ignored", "DUPLICATE_CHARGE"] : ["issued", null],
      );
      expect(await row(a, "evt_in")).toEqual(["ignored", "TRIGGER_DISABLED"]);
      expect(await row(b, "evt_cs")).toEqual(["ignored", "TRIGGER_DISABLED"]);
      expect(await issuances(f)).toHaveLength(1);
      // The refund reaches the note only in the connection that issued it.
      await both(refund(true, "evt_refund"));
      expect(await row(a, "evt_refund")).toEqual([
        "refund",
        checkoutFirst ? "CANCEL_SUGGESTED" : "NO_ISSUANCE",
      ]);
      expect(await row(b, "evt_refund")).toEqual([
        "refund",
        checkoutFirst ? "NO_ISSUANCE" : "CANCEL_SUGGESTED",
      ]);
    },
  );

  it("o escopo vale de novo ao liberar, e a lista vazia mantém a emissão de toda cobrança (#745)", async () => {
    const f = await fixture();
    // Only the scheduled Stripe step: the fiscal worker would move the clock past the session.
    const step = async () => {
      vi.runOnlyPendingTimers();
      await f.t.finishInProgressScheduledFunctions();
    };
    // An existing connection, with no scope: a charge with no product still issues.
    const id = await connect(f);
    await deliver(f, id, invoicePaid());
    expect((await events(f))[0]).toMatchObject({ state: "issued" });
    // Held for missing data before the scope existed.
    await deliver(
      f,
      id,
      checkout(
        {
          id: "cs_5",
          payment_intent: "pi_5",
          customer_details: { name: "Sem Endereço", address: { country: "CA" } },
        },
        "evt_cs5",
      ),
    );
    const connection = (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!;
    const saved = await f.owner.mutation(api.stripe.updateConnection, {
      connectionId: id,
      expectedVersion: connection.version,
      name: connection.name,
      config: config({ products: [" prod_A ", "prod_A", ""] }),
      active: true,
    });
    expect(saved.config.products).toEqual(["prod_A"]);
    // The id the account chose for a product is a product id too.
    const custom = await f.owner.mutation(api.stripe.updateConnection, {
      connectionId: id,
      expectedVersion: saved.version,
      name: connection.name,
      config: config({ products: ["prod_A", "plano-ouro"] }),
      active: true,
    });
    expect(custom.config.products).toEqual(["prod_A", "plano-ouro"]);
    // Completing the taker is not vouching for the scope: the checkout names no product.
    const held = (await events(f))[1]!;
    await f.owner.mutation(api.stripe.completeEvent, {
      eventId: held._id,
      taker: {
        kind: "foreign",
        nifAbsence: 2,
        name: "Sem Endereço Inc.",
        address: {
          country: "CA",
          city: "Toronto",
          postalCode: "M5V 2T6",
          state: "ON",
          street: "King St W",
          number: "100",
          district: "N/A",
        },
      },
    });
    await step();
    expect(await f.t.run((ctx) => ctx.db.get("stripeEvents", held._id))).toMatchObject({
      state: "failed",
      code: "STRIPE_SCOPE_UNKNOWN",
    });
    expect(await issuances(f)).toHaveLength(1);
    // A charge of another product, recorded and then re-checked, is never issued, even released.
    await deliver(
      f,
      id,
      invoicePaid(
        { id: "in_7", payment_intent: "pi_7", lines: { data: [{ price: { product: "prod_B" } }] } },
        "evt_b7",
      ),
    );
    const foreign = (await events(f))[2]!;
    expect(foreign).toMatchObject({ state: "ignored", code: "OUT_OF_SCOPE" });
    expect(await code(f.owner.mutation(api.stripe.retryEvent, { eventId: foreign._id }))).toBe(
      "STRIPE_EVENT_NOT_RELEASABLE",
    );
    // Completing the taker again is still not vouching for it.
    await f.owner.mutation(api.stripe.completeEvent, {
      eventId: held._id,
      taker: (await f.t.run((ctx) => ctx.db.get("stripeEvents", held._id)))!.taker!,
    });
    await step();
    const again = (await f.t.run((ctx) => ctx.db.get("stripeEvents", held._id)))!;
    expect(again).toMatchObject({ state: "failed", code: "STRIPE_SCOPE_UNKNOWN" });
    expect(again.scopeConfirmedBy).toBe(undefined);
    // Retrying the held checkout is the person vouching for it.
    await f.owner.mutation(api.stripe.retryEvent, { eventId: held._id });
    await step();
    expect(await f.t.run((ctx) => ctx.db.get("stripeEvents", held._id))).toMatchObject({
      state: "issued",
    });
    // A charge whose every line is of the scope issues by itself.
    await deliver(
      f,
      id,
      invoicePaid(
        { id: "in_8", payment_intent: "pi_8", lines: { data: [{ price: { product: "prod_A" } }] } },
        "evt_a8",
      ),
    );
    expect((await events(f))[3]).toMatchObject({ state: "issued" });
    for (const products of [
      ["prod_A B"],
      ["prod_A,prod_B"],
      Array.from({ length: 51 }, (_, i) => `prod_${i}`),
      Array.from({ length: 51 }, () => "prod_A"),
    ])
      expect(
        await code(
          f.owner.mutation(api.stripe.createConnection, {
            ...f.where,
            name: "x",
            config: config({ products }),
          }),
        ),
      ).toBe("STRIPE_PRODUCTS_INVALID");
  });

  it("a fatura gravada antes de o escopo estreitar não sai depois dele (#745)", async () => {
    const f = await fixture();
    const id = await connect(f, { products: ["prod_A"] });
    const envelope = readEnvelope(
      JSON.stringify(
        invoicePaid({ lines: { data: [{ price: { product: "prod_A" } }] } }, "evt_q1"),
      ),
    ) as StripeEnvelope;
    await f.t.mutation(internal.stripe.record, {
      connectionId: id,
      endpointRevision: await revisionOf(f, id),
      stripeEventId: envelope.id,
      type: envelope.type,
      livemode: envelope.livemode,
      reading: readCharge(envelope),
    });
    const connection = (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!;
    await f.owner.mutation(api.stripe.updateConnection, {
      connectionId: id,
      expectedVersion: connection.version,
      name: connection.name,
      config: config({ products: ["prod_Z"] }),
      active: true,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await events(f))[0]).toMatchObject({ state: "ignored", code: "OUT_OF_SCOPE" });
    expect(await issuances(f)).toHaveLength(0);
  });

  it("o texto da cobrança chega literal à DPS, e o evento repetido não muda a nota (#1354)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const item = `Plano $& {periodo} ${"b".repeat(280)}`;
    const event = invoicePaid({
      number: "N-$'",
      lines: { data: [{ description: `${item}😀` }] },
    });
    await deliver(f, id, event);
    const [issuance] = await issuances(f);
    await drive(f.t, issuance!.operationId);
    const dps = await xmlOf(f.t, issuance!._id, "dps");
    expect(dps[0]).toContain(
      `<xDescServ>${item.replace("&", () => "&amp;")} — cobrança N-$', competência 10/2026</xDescServ>`,
    );
    await f.owner.mutation(api.stripe.updateConnection, {
      connectionId: id,
      expectedVersion: 1,
      name: "Loja",
      active: true,
      config: config({ description: "Outro texto {itens}" }),
    });
    await deliver(f, id, event);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await issuances(f);
    expect(after.map((row) => [row._id, row.snapshot])).toEqual([
      [issuance!._id, issuance!.snapshot],
    ]);
    expect(await xmlOf(f.t, issuance!._id, "dps")).toEqual(dps);
  });

  it("o registro já agenda a emissão numa mutation: resposta perdida e reenvio não deixam o evento parado", async () => {
    const f = await fixture();
    const id = await connect(f);
    const envelope = readEnvelope(JSON.stringify(invoicePaid()));
    if (!envelope || envelope === "INVALID") throw new Error("envelope");
    // The HTTP call dies right after the write: only `record` ran.
    await f.t.mutation(internal.stripe.record, {
      connectionId: id,
      endpointRevision: await revisionOf(f, id),
      stripeEventId: envelope.id,
      type: envelope.type,
      livemode: envelope.livemode,
      reading: readCharge(envelope),
    });
    expect((await events(f))[0]!.state).toBe("queued");
    // What `record` scheduled is a mutation, which Convex retries after its own internal errors.
    // A scheduled action runs at most once and, lost, left the charge here (not simulable here).
    const scheduled = await f.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.map((s) => s.name)).toContain("stripe:processEvent");
    expect((processEvent as { isMutation?: boolean }).isMutation).toBe(true);
    // Stripe resends; the event is known, and the scheduled step still issues once.
    expect(await deliver(f, id, invoicePaid())).toEqual({
      status: 200,
      body: { code: "RECEIVED" },
    });
    expect((await events(f)).map((e) => e.state)).toEqual(["issued"]);
    expect(await issuances(f)).toHaveLength(1);
  });

  it("reembolso antes da emissão impede a nota da cobrança retida ou a caminho", async () => {
    const f = await fixture();
    const id = await connect(f);
    // Held for missing data, then fully refunded.
    await deliver(
      f,
      id,
      checkout({
        payment_intent: "pi_1",
        customer_details: { name: "Sem Endereço", address: { country: "CA" } },
      }),
    );
    expect((await events(f))[0]!.state).toBe("pending_data");
    await deliver(f, id, refund(true));
    let rows = await events(f);
    expect(rows.map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_checkout_1", "ignored", "CHARGE_REVERSED"],
      ["evt_refund_1", "refund", "ISSUANCE_STOPPED"],
    ]);
    expect(await code(f.owner.mutation(api.stripe.retryEvent, { eventId: rows[0]!._id }))).toBe(
      "STRIPE_CHARGE_REVERSED",
    );
    // Refused by the issuance (currency), then fully refunded: retrying it would issue.
    await deliver(
      f,
      id,
      checkout({ id: "cs_3", payment_intent: "pi_3", currency: "jpy" }, "evt_jpy"),
    );
    expect((await events(f))[2]).toMatchObject({
      state: "failed",
      code: "STRIPE_CURRENCY_UNSUPPORTED",
      // 5000 JPY, not 50.00: the yen has no minor unit (#397).
      charge: { currency: "JPY", amount: "5000" },
    });
    const third = refund(true, "evt_refund_3");
    await deliver(f, id, {
      ...third,
      data: { object: { ...third.data.object, id: "ch_3", payment_intent: "pi_3" } },
    });
    rows = await events(f);
    expect(rows.slice(2).map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_jpy", "ignored", "CHARGE_REVERSED"],
      ["evt_refund_3", "refund", "ISSUANCE_STOPPED"],
    ]);
    // Recorded and refunded before the scheduled issuance runs: it stops too.
    const write = async (event: object) => {
      const envelope = readEnvelope(JSON.stringify(event));
      if (!envelope || envelope === "INVALID") throw new Error("envelope");
      await f.t.mutation(internal.stripe.record, {
        connectionId: id,
        endpointRevision: await revisionOf(f, id),
        stripeEventId: envelope.id,
        type: envelope.type,
        livemode: envelope.livemode,
        reading: readCharge(envelope),
      });
    };
    await write(invoicePaid({ id: "in_2", payment_intent: "pi_2" }, "evt_invoice_2"));
    await write(dispute(30000, "evt_dispute_2", { id: "dp_2", payment_intent: "pi_2" }));
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    rows = await events(f);
    expect(rows.slice(4).map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_invoice_2", "ignored", "CHARGE_REVERSED"],
      ["evt_dispute_2", "refund", "ISSUANCE_STOPPED"],
    ]);
    expect(await issuances(f)).toHaveLength(0);
  });

  it("fatura sem payment_intent (API recente) acha a nota pelo invoice_payment.paid, em qualquer ordem", async () => {
    const f = await fixture();
    const id = await connect(f);
    // Shape seen on API 2026-10-28.endive: no `payment_intent` nor `payments` on the invoice.
    const paid = (invoice: string, eventId: string) =>
      invoicePaid({ id: invoice, payment_intent: undefined }, eventId);
    const link = (invoice: string, pi: string, eventId: string) => ({
      id: eventId,
      type: "invoice_payment.paid",
      livemode: false,
      created: Math.floor(NOW / 1000),
      data: {
        object: {
          id: `inpay_${invoice}`,
          object: "invoice_payment",
          invoice,
          status: "paid",
          payment: { type: "payment_intent", payment_intent: pi },
        },
      },
    });
    const reversal = (pi: string, eventId: string) => {
      const event = refund(true, eventId);
      return { ...event, data: { object: { ...event.data.object, payment_intent: pi } } };
    };
    // Invoice first, link after.
    await deliver(f, id, paid("in_a", "evt_paid_a"));
    await deliver(f, id, link("in_a", "pi_a", "evt_link_a"));
    await deliver(f, id, reversal("pi_a", "evt_refund_a"));
    // Link first, invoice after.
    await deliver(f, id, link("in_b", "pi_b", "evt_link_b"));
    await deliver(f, id, paid("in_b", "evt_paid_b"));
    await deliver(f, id, reversal("pi_b", "evt_refund_b"));
    const rows = await events(f);
    expect(
      rows.map((e) => [e.stripeEventId, e.state, e.code ?? null, e.refundAction ?? null]),
    ).toEqual([
      ["evt_paid_a", "issued", null, "suggested"],
      ["evt_link_a", "ignored", "PAYMENT_LINKED", null],
      ["evt_refund_a", "refund", "CANCEL_SUGGESTED", null],
      ["evt_link_b", "ignored", "PAYMENT_LINKED", null],
      ["evt_paid_b", "issued", null, "suggested"],
      ["evt_refund_b", "refund", "CANCEL_SUGGESTED", null],
    ]);
    expect(rows[0]!.charge!.paymentIntentId).toBe("pi_a");
    expect(rows[4]!.charge!.paymentIntentId).toBe("pi_b");
    const [view] = await connections(f);
    expect(view!.paymentLinkMissing).toBe(false);
  });

  it("endpoint sem invoice_payment.paid: o console avisa, e o reembolso anterior à ligação cancela quando ela chega", async () => {
    const f = await fixture();
    const id = await connect(f, { refundPolicy: "cancel" });
    const listed = async () => (await connections(f))[0]!;
    // An endpoint created before #389: invoices come without the PaymentIntent and no link.
    await deliver(f, id, invoicePaid({ payment_intent: undefined }));
    expect((await listed()).paymentLinkMissing).toBe(true);
    const [issuance] = await issuances(f);
    await drive(f.t, issuance!.operationId);
    await deliver(f, id, refund(true));
    expect((await events(f))[1]).toMatchObject({ state: "refund", code: "NO_ISSUANCE" });
    // The owner selects the event and resends it from the Stripe dashboard.
    await deliver(f, id, {
      id: "evt_link_late",
      type: "invoice_payment.paid",
      livemode: false,
      created: Math.floor(NOW / 1000),
      data: {
        object: {
          id: "inpay_1",
          object: "invoice_payment",
          invoice: "in_1",
          status: "paid",
          payment: { type: "payment_intent", payment_intent: "pi_1" },
        },
      },
    });
    expect((await listed()).paymentLinkMissing).toBe(false);
    const rows = await events(f);
    expect(
      rows.map((e) => [e.stripeEventId, e.state, e.code ?? null, e.refundAction ?? null]),
    ).toEqual([
      ["evt_invoice_1", "issued", null, "requested"],
      ["evt_refund_1", "refund", "CANCEL_REQUESTED", null],
      ["evt_link_late", "ignored", "PAYMENT_LINKED", null],
    ]);
    const [cancellation] = await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect());
    expect(cancellation).toMatchObject({ issuanceId: issuance!._id, reasonCode: "9" });
  });

  it("disputa perdida de parte da cobrança fica registrada e não cancela nem retém a nota (#392)", async () => {
    const f = await fixture();
    const id = await connect(f, { refundPolicy: "cancel" });
    await deliver(f, id, invoicePaid());
    const [issuance] = await issuances(f);
    await drive(f.t, issuance!.operationId);
    await deliver(f, id, dispute(10000));
    let rows = await events(f);
    expect(
      rows.map((e) => [e.stripeEventId, e.state, e.code ?? null, e.refundAction ?? null]),
    ).toEqual([
      ["evt_invoice_1", "issued", null, null],
      ["evt_dispute_1", "refund", "DISPUTE_PARTIAL", null],
    ]);
    expect(rows[1]).toMatchObject({ issuanceId: issuance!._id });
    expect(await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect())).toHaveLength(0);
    // A charge still held stays held, not stopped: it can still be completed and issue.
    await deliver(
      f,
      id,
      checkout({
        id: "cs_2",
        payment_intent: "pi_2",
        customer_details: { name: "Sem Endereço", address: { country: "CA" } },
      }),
    );
    await deliver(
      f,
      id,
      dispute(1000, "evt_dispute_2", { id: "dp_2", payment_intent: "pi_2", currency: "usd" }),
    );
    rows = await events(f);
    expect(rows.slice(2).map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_checkout_1", "pending_data", null],
      ["evt_dispute_2", "refund", "DISPUTE_PARTIAL"],
    ]);
    // Recorded and disputed in part before the scheduled issuance runs: it still issues.
    const record = async (event: object) => {
      const envelope = readEnvelope(JSON.stringify(event));
      if (!envelope || envelope === "INVALID") throw new Error("envelope");
      await f.t.mutation(internal.stripe.record, {
        connectionId: id,
        endpointRevision: await revisionOf(f, id),
        stripeEventId: envelope.id,
        type: envelope.type,
        livemode: envelope.livemode,
        reading: readCharge(envelope),
      });
    };
    await record(invoicePaid({ id: "in_5", payment_intent: "pi_5" }, "evt_invoice_5"));
    await record(dispute(10000, "evt_dispute_5", { id: "dp_5", payment_intent: "pi_5" }));
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    rows = await events(f);
    expect(rows.slice(4).map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_invoice_5", "issued", null],
      ["evt_dispute_5", "refund", "DISPUTE_PARTIAL"],
    ]);
    expect(await issuances(f)).toHaveLength(2);
    // Before the link to the invoice, a partial dispute and then a full refund: when the link
    // arrives, the dispute stays on record and the refund settles the charge.
    await deliver(f, id, invoicePaid({ id: "in_3", payment_intent: undefined }, "evt_invoice_3"));
    await deliver(f, id, dispute(10000, "evt_dispute_3", { id: "dp_3", payment_intent: "pi_3" }));
    const full = refund(true, "evt_refund_3");
    await deliver(f, id, {
      ...full,
      data: { object: { ...full.data.object, id: "ch_3", payment_intent: "pi_3" } },
    });
    expect((await events(f)).slice(7).map((e) => e.code)).toEqual(["NO_ISSUANCE", "NO_ISSUANCE"]);
    await deliver(f, id, {
      id: "evt_link_3",
      type: "invoice_payment.paid",
      livemode: false,
      created: Math.floor(NOW / 1000),
      data: {
        object: {
          id: "inpay_3",
          object: "invoice_payment",
          invoice: "in_3",
          status: "paid",
          payment: { type: "payment_intent", payment_intent: "pi_3" },
        },
      },
    });
    rows = await events(f);
    expect(
      rows.slice(6).map((e) => [e.stripeEventId, e.state, e.code ?? null, e.refundAction ?? null]),
    ).toEqual([
      ["evt_invoice_3", "issued", null, "requested"],
      ["evt_dispute_3", "refund", "DISPUTE_PARTIAL", null],
      ["evt_refund_3", "refund", "CANCEL_REQUESTED", null],
      ["evt_link_3", "ignored", "PAYMENT_LINKED", null],
    ]);
    const cancelled = await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect());
    expect(cancelled.map((c) => c.issuanceId)).toEqual([rows[6]!.issuanceId]);
    // The whole charge lost in dispute still cancels.
    await deliver(f, id, dispute(30000, "evt_dispute_4", { id: "dp_4" }));
    expect((await events(f)).find((e) => e.stripeEventId === "evt_dispute_4")!.code).toBe(
      "CANCEL_REQUESTED",
    );
  });

  it("reembolso antes da autorização espera a nota e pede o cancelamento quando ela é autorizada (#391)", async () => {
    const f = await fixture();
    const id = await connect(f, { refundPolicy: "cancel" });
    await deliver(f, id, invoicePaid());
    const [issuance] = await issuances(f);
    expect(issuance!.state).toBe("processing");
    await deliver(f, id, refund(true));
    const summary = async () =>
      (await events(f)).map((e) => [
        e.stripeEventId,
        e.state,
        e.code ?? null,
        e.refundAction ?? null,
      ]);
    expect(await summary()).toEqual([
      ["evt_invoice_1", "issued", null, "waiting"],
      ["evt_refund_1", "refund", "CANCEL_WAITING", null],
    ]);
    const cancellations = () => f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect());
    expect(await cancellations()).toHaveLength(0);
    // The tax authority answers: the authorization schedules the waiting cancellation.
    await drive(f.t, issuance!.operationId);
    vi.runOnlyPendingTimers();
    await f.t.finishInProgressScheduledFunctions();
    expect(await summary()).toEqual([
      ["evt_invoice_1", "issued", null, "requested"],
      ["evt_refund_1", "refund", "CANCEL_REQUESTED", null],
    ]);
    const [cancellation] = await cancellations();
    expect(cancellation).toMatchObject({
      issuanceId: issuance!._id,
      reasonCode: "9",
      reason: "Cobrança reembolsada no Stripe (ch_1).",
    });
  });

  it("nota rejeitada não tem cancelamento: nem esperando, nem sugerido, nem falho (#391)", async () => {
    const rejecting = (id: string, pi: string, eventId: string) =>
      invoicePaid(
        {
          id,
          payment_intent: pi,
          lines: { data: [{ description: "Teste [simular:rejeicao]" }] },
        },
        eventId,
      );
    const reversal = (pi: string, eventId: string) => {
      const event = refund(true, eventId);
      return { ...event, data: { object: { ...event.data.object, payment_intent: pi } } };
    };
    for (const refundPolicy of ["cancel", "notify"] as const) {
      const f = await fixture();
      const id = await connect(f, { refundPolicy });
      // Refunded while processing, then rejected.
      await deliver(f, id, rejecting("in_1", "pi_1", "evt_invoice_1"));
      await deliver(f, id, reversal("pi_1", "evt_refund_1"));
      // Rejected first, refunded after.
      await deliver(f, id, rejecting("in_2", "pi_2", "evt_invoice_2"));
      for (const issuance of await issuances(f)) await drive(f.t, issuance.operationId);
      await deliver(f, id, reversal("pi_2", "evt_refund_2"));
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await issuances(f)).map((i) => i.state)).toEqual(["rejected", "rejected"]);
      const rows = await events(f);
      expect(
        rows.map((e) => [e.stripeEventId, e.state, e.code ?? null, e.refundAction ?? null]),
      ).toEqual([
        ["evt_invoice_1", "issued", null, null],
        ["evt_refund_1", "refund", "ISSUANCE_REJECTED", null],
        ["evt_invoice_2", "issued", null, null],
        ["evt_refund_2", "refund", "ISSUANCE_REJECTED", null],
      ]);
      expect(await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect())).toHaveLength(
        0,
      );
      // The console offers no new issuance of a refunded charge.
      const listed = await f.owner.query(api.stripe.listEvents, {
        connectionId: id,
        paginationOpts: { numItems: 10, cursor: null },
      });
      expect(
        listed.page
          .filter((e) => e.reversed)
          .map((e) => e.stripeEventId)
          .sort(),
      ).toEqual(["evt_invoice_1", "evt_invoice_2"]);
      // The scheduled work moved the clock past the owner's session: a fresh one releases.
      const owner = await person(f.t, f.scope.organizationId, "owner");
      expect(await code(owner.mutation(api.stripe.retryEvent, { eventId: rows[0]!._id }))).toBe(
        "STRIPE_CHARGE_REVERSED",
      );
    }
  });

  it("estorno total depois de mais de 20 eventos do pagamento ainda impede reemissão, cobrança tardia e ligação tardia (#1007)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const write = (event: object) => deliver(f, id, event);
    // 20 partial refunds, then the one that completes the amount: the full refund is the 21st
    // reversal of the payment, past any window of its oldest rows.
    const refunds = async (pi: string) => {
      for (let n = 0; n <= 20; n++) {
        const event = refund(n === 20, `evt_${pi}_refund_${n}`);
        await write({ ...event, data: { object: { ...event.data.object, payment_intent: pi } } });
      }
    };
    const row = async (stripeEventId: string) =>
      (await events(f)).find((e) => e.stripeEventId === stripeEventId)!;

    // Rejected by the tax authority, then fully refunded: no new issuance.
    await write(
      invoicePaid({
        payment_intent: "pi_1",
        lines: { data: [{ description: "Teste [simular:rejeicao]" }] },
      }),
    );
    await drive(f.t, (await issuances(f))[0]!.operationId);
    await refunds("pi_1");
    expect((await issuances(f)).map((i) => i.state)).toEqual(["rejected"]);
    expect(await row("evt_pi_1_refund_20")).toMatchObject({ code: "ISSUANCE_REJECTED" });
    // The deliveries moved the clock past the owner's session: a fresh one releases.
    const owner = await person(f.t, f.scope.organizationId, "owner");
    expect(
      await code(
        owner.mutation(api.stripe.retryEvent, { eventId: (await row("evt_invoice_1"))._id }),
      ),
    ).toBe("STRIPE_CHARGE_REVERSED");

    // Fully refunded before the charge arrives: the charge never issues.
    await refunds("pi_2");
    expect(await row("evt_pi_2_refund_20")).toMatchObject({ code: "NO_ISSUANCE" });
    await write(checkout({ payment_intent: "pi_2" }));
    expect(await row("evt_checkout_1")).toMatchObject({
      state: "ignored",
      code: "CHARGE_REVERSED",
    });

    // An invoice issued without its PaymentIntent, refunded, then linked: the refund settles.
    await write(invoicePaid({ id: "in_3", payment_intent: undefined }, "evt_invoice_3"));
    await drive(f.t, (await issuances(f))[1]!.operationId);
    await refunds("pi_3");
    await write({
      ...invoicePaymentPaid("evt_link_3"),
      data: {
        object: {
          ...invoicePaymentPaid().data.object,
          invoice: "in_3",
          payment: { type: "payment_intent", payment_intent: "pi_3" },
        },
      },
    });
    expect(await row("evt_pi_3_refund_20")).toMatchObject({ code: "CANCEL_SUGGESTED" });
    expect(await row("evt_invoice_3")).toMatchObject({ refundAction: "suggested" });
    expect(await issuances(f)).toHaveLength(2);
  });

  it("cancelamento recusado marca a falha nas duas linhas", async () => {
    const f = await fixture();
    const id = await connect(f, { refundPolicy: "cancel" });
    await deliver(f, id, invoicePaid());
    const [issuance] = await issuances(f);
    await drive(f.t, issuance!.operationId);
    // The cancel scope is withdrawn after the connection was saved.
    await f.t.run(async (ctx) => {
      const grant = (await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.where.projectId).eq("companyId", f.where.companyId),
        )
        .unique())!;
      await ctx.db.patch("projectCompanies", grant._id, {
        scopes: grant.scopes.filter((s) => s !== "documents:cancel"),
      });
    });
    await deliver(f, id, refund(true));
    const rows = await events(f);
    expect(rows.map((e) => [e.stripeEventId, e.refundAction ?? null])).toEqual([
      ["evt_invoice_1", "failed"],
      ["evt_refund_1", "failed"],
    ]);
    expect(rows[1]!.code).not.toBe("CANCEL_QUEUED");
    expect(await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect())).toHaveLength(0);
  });

  describe("desfecho do cancelamento na linha do evento (#1351)", () => {
    /** `marker` goes in the reason, where the simulator reads it. */
    const requested = async (marker = "") => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      await deliver(f, id, invoicePaid());
      const [issuance] = await issuances(f);
      await drive(f.t, issuance!.operationId);
      await deliver(f, id, refund(true));
      const cancellation = await f.t.run(async (ctx) => {
        const row = (await ctx.db.query("issuanceCancellations").first())!;
        await ctx.db.patch("issuanceCancellations", row._id, { reason: `${row.reason}${marker}` });
        return row;
      });
      return { f, id, issuance: issuance!, operationId: cancellation.operationId };
    };
    /** What each row of the list says of the cancellation, the refund's first. */
    const listed = async (f: Fixture, id: Id<"stripeConnections">) => {
      // The work moves the clock past the first owner's session.
      const owner = await person(f.t, f.scope.organizationId, "owner");
      const { page } = await owner.query(api.stripe.listEvents, {
        connectionId: id,
        paginationOpts: { numItems: 10, cursor: null },
      });
      return page.map((e) => [e.stripeEventId, e.cancellation]);
    };
    const both = (outcome: object | null) => [
      ["evt_refund_1", outcome],
      ["evt_invoice_1", outcome],
    ];
    const processing = (
      operationState: string,
      { byIntegration = true, uncertain = false } = {},
    ) => ({
      state: "processing",
      sent: uncertain,
      operation: { id: expect.any(String), state: operationState, uncertain, byIntegration },
      code: null,
      rejections: [],
    });
    const final = (state: string, fields: object = {}) => ({
      state,
      sent: true,
      operation: null,
      code: null,
      rejections: [],
      ...fields,
    });
    const setCancelScope = (f: Fixture, granted: boolean) =>
      f.t.run(async (ctx) => {
        const grant = (await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_companyId", (q) =>
            q.eq("projectId", f.where.projectId).eq("companyId", f.where.companyId),
          )
          .unique())!;
        const others = grant.scopes.filter((s) => s !== "documents:cancel");
        await ctx.db.patch("projectCompanies", grant._id, {
          scopes: granted ? [...others, "documents:cancel"] : others,
        });
      });

    it("pedido e confirmado", async () => {
      const { f, id, operationId } = await requested();
      expect(await listed(f, id)).toEqual(both(processing("queued")));
      await drive(f.t, operationId);
      expect(await listed(f, id)).toEqual(both(final("registered")));
    });

    it("rejeitado pelo fisco traz o motivo; o novo pedido feito pela DPS vale nas duas linhas", async () => {
      const { f, id, issuance, operationId } = await requested("[simular:rejeicao]");
      await drive(f.t, operationId);
      expect(await listed(f, id)).toEqual(
        both(
          final("rejected", {
            code: "ADN_REJECTED",
            rejections: [
              { code: "SIM200", message: expect.stringContaining("Cancelamento rejeitado") },
            ],
          }),
        ),
      );
      // The project's developer reads that it was rejected, not the message (#1353).
      const { page } = await (
        await developerOf(f)
      ).query(api.stripe.listEvents, {
        connectionId: id,
        paginationOpts: { numItems: 5, cursor: null },
      });
      expect(page[0]!.cancellation).toMatchObject({ code: "ADN_REJECTED", rejections: [] });
      const member = await person(f.t, f.scope.organizationId, "owner");
      await member.mutation(api.issuanceConsole.cancel, {
        organizationId: f.where.organizationId,
        companyId: f.where.companyId,
        environment: "sandbox",
        issuanceId: issuance._id,
        idempotencyKey: "cancelamento-manual-1351",
        reasonCode: "2",
        reason: "Serviço não prestado ao cliente.",
      });
      expect(await listed(f, id)).toEqual(both(processing("queued", { byIntegration: false })));
    });

    it("encerrado sem transporte não é rejeição do fisco", async () => {
      const { f, id, operationId } = await requested();
      vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "producao-restrita");
      vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", f.where.companyId);
      await drive(f.t, operationId);
      expect(await listed(f, id)).toEqual(
        both(final("rejected", { sent: false, code: "ISSUANCE_TRANSPORT_DISABLED" })),
      );
    });

    it("sem resposta do fisco segue em andamento até reconciliar", async () => {
      const { f, id, operationId } = await requested("[simular:timeout]");
      await drive(f.t, operationId, 1);
      expect(await listed(f, id)).toEqual(both(processing("reconciling", { uncertain: true })));
      await drive(f.t, operationId);
      expect(await listed(f, id)).toEqual(both(final("registered")));
    });

    it("parado antes de sair não é incerto: nada foi ao fisco", async () => {
      const { f, id, operationId } = await requested();
      await setCancelScope(f, false);
      await drive(f.t, operationId);
      expect(await listed(f, id)).toEqual(both(processing("paused")));
    });

    it("reembolso e disputa na fila juntos fazem um pedido só", async () => {
      const { f, operationId } = await requested();
      const rows = await events(f);
      // The dispute was queued before the refund's request went out.
      await f.t.run((ctx) =>
        ctx.db.insert("stripeEvents", {
          ...(Object.fromEntries(
            Object.entries(rows[1]!).filter(([key]) => !key.startsWith("_")),
          ) as Omit<(typeof rows)[number], "_id" | "_creationTime">),
          stripeEventId: "evt_dispute_1",
          code: "CANCEL_QUEUED",
          reversal: { ...rows[1]!.reversal!, kind: "dispute", id: "dp_1" },
        }),
      );
      await setCancelScope(f, false);
      const queued = (await events(f))[2]!._id;
      await f.t.mutation(internal.stripe.processEvent, { eventId: queued, step: "cancel" });
      expect((await events(f)).map((e) => [e.code ?? null, e.refundAction ?? null])).toEqual([
        [null, "requested"],
        ["CANCEL_REQUESTED", null],
        ["CANCEL_REQUESTED", null],
      ]);
      const cancellations = await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect());
      expect(cancellations.map((c) => c.operationId)).toEqual([operationId]);
    });

    it("a sugestão e o pedido recusado mostram o cancelamento que a pessoa fez depois", async () => {
      for (const refundPolicy of ["notify", "cancel"] as const) {
        const f = await fixture();
        const id = await connect(f, { refundPolicy });
        await deliver(f, id, invoicePaid());
        const [issuance] = await issuances(f);
        await drive(f.t, issuance!.operationId);
        await setCancelScope(f, false);
        await deliver(f, id, refund(true));
        expect((await events(f))[0]!.refundAction).toBe(
          refundPolicy === "notify" ? "suggested" : "failed",
        );
        expect(await listed(f, id)).toEqual(both(null));
        await setCancelScope(f, true);
        const member = await person(f.t, f.scope.organizationId, "owner");
        await member.mutation(api.issuanceConsole.cancel, {
          organizationId: f.where.organizationId,
          companyId: f.where.companyId,
          environment: "sandbox",
          issuanceId: issuance!._id,
          idempotencyKey: `cancelamento-manual-${refundPolicy}`,
          reasonCode: "2",
          reason: "Serviço não prestado ao cliente.",
        });
        expect(await listed(f, id)).toEqual(both(processing("queued", { byIntegration: false })));
      }
    });

    it.each([
      ["sem a permissão de cancelar", (f: Fixture) => setCancelScope(f, false)],
      [
        "com a política de só avisar",
        (f: Fixture, id: Id<"stripeConnections">) =>
          f.t.run(async (ctx) => {
            const { config: current } = (await ctx.db.get("stripeConnections", id))!;
            await ctx.db.patch("stripeConnections", id, {
              config: { ...current, refundPolicy: "notify" },
            });
          }),
      ],
    ] as const)(
      "a disputa que chega com o cancelamento já pedido não pede outro: %s",
      async (_, change) => {
        const { f, id } = await requested();
        await change(f, id);
        await deliver(f, id, dispute());
        expect(
          (await events(f)).map((e) => [e.stripeEventId, e.code ?? null, e.refundAction ?? null]),
        ).toEqual([
          ["evt_invoice_1", null, "requested"],
          ["evt_refund_1", "CANCEL_REQUESTED", null],
          ["evt_dispute_1", "CANCEL_REQUESTED", null],
        ]);
        expect(
          await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect()),
        ).toHaveLength(1);
      },
    );
  });

  describe("fatura paga por mais de um pagamento (#1349)", () => {
    // Shapes and amounts of a real test-mode invoice on API 2026-11-18.endive.
    const link = (n: 1 | 2, object: object = {}) => ({
      ...invoicePaymentPaid(`evt_link_${n}`),
      data: {
        object: {
          ...invoicePaymentPaid().data.object,
          id: `inpay_${n}`,
          amount_paid: n * 10000,
          amount_requested: n * 10000,
          currency: "cad",
          is_default: false,
          payment: { type: "payment_intent", payment_intent: `pi_${n}` },
          ...object,
        },
      },
    });
    const refundOf = (n: 1 | 2, object: object = {}) => {
      const event = refund(true, `evt_refund_${n}`);
      return {
        ...event,
        data: {
          object: {
            ...event.data.object,
            id: `ch_${n}`,
            amount: n * 10000,
            amount_refunded: n * 10000,
            payment_intent: `pi_${n}`,
            ...object,
          },
        },
      };
    };
    const lost = (n: 1 | 2) =>
      dispute(n * 10000, `evt_dispute_${n}`, { id: `dp_${n}`, payment_intent: `pi_${n}` });
    const authorized = async (invoice: object = basilInvoicePaid(), policy = "cancel" as const) => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: policy });
      await deliver(f, id, invoice);
      await drive(f.t, (await issuances(f))[0]!.operationId);
      return { f, id };
    };
    const outcome = async (f: Fixture) => {
      const rows = await events(f);
      return {
        charge: rows.find((e) => e.charge)!.refundAction ?? null,
        reversals: Object.fromEntries(
          rows.filter((e) => e.reversal).map((e) => [e.stripeEventId.slice(4), e.code]),
        ),
        cancellations: (await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect()))
          .length,
      };
    };

    it.each([
      ["ligações antes", () => [link(1), link(2), refundOf(1), refundOf(2)], "refund_2"],
      ["na ordem inversa", () => [link(1), link(2), refundOf(2), refundOf(1)], "refund_1"],
      // The order Stripe delivered: both refunds seconds before the links.
      [
        "reembolsos antes das ligações",
        () => [refundOf(1), refundOf(2), link(1), link(2)],
        "refund_2",
      ],
      ["um de cada vez", () => [link(1), refundOf(1), refundOf(2), link(2)], "refund_2"],
      ["ligações trocadas", () => [refundOf(1), link(2), refundOf(2), link(1)], "refund_1"],
      ["reembolso e disputa", () => [link(1), link(2), refundOf(1), lost(2)], "dispute_2"],
    ] as const)(
      "os dois devolvidos cancelam a nota uma vez, só no último: %s",
      async (_, sent, last) => {
        const { f, id } = await authorized();
        const all = sent();
        for (const event of all.slice(0, -1)) {
          await deliver(f, id, event);
          expect((await outcome(f)).cancellations).toBe(0);
        }
        await deliver(f, id, all.at(-1)!);
        const settled = await outcome(f);
        const other = Object.keys(settled.reversals).find((k) => k !== last)!;
        expect(settled).toEqual({
          charge: "requested",
          reversals: { [last]: "CANCEL_REQUESTED", [other]: "PARTIAL_REFUND" },
          cancellations: 1,
        });
        for (const event of all) await deliver(f, id, event);
        expect(await outcome(f)).toEqual(settled);
      },
    );

    it.each([
      ["ligações antes", () => [link(1), link(2), refundOf(1)]],
      ["reembolso antes", () => [refundOf(1), link(1), link(2)]],
      ["ligação do outro pagamento por último", () => [link(1), refundOf(1), link(2)]],
    ] as const)("um só reembolsado não cancela nem sugere: %s", async (_, sent) => {
      const { f, id } = await authorized();
      for (const event of sent()) await deliver(f, id, event);
      expect(await outcome(f)).toEqual({
        charge: null,
        reversals: { refund_1: "PARTIAL_REFUND" },
        cancellations: 0,
      });
      // Nor does the partial refund of the other one complete the invoice.
      await deliver(f, id, refundOf(2, { amount_refunded: 19999, refunded: false }));
      expect(await outcome(f)).toMatchObject({ charge: null, cancellations: 0 });
    });

    const payments = (hasMore: boolean) => ({
      object: "list",
      has_more: hasMore,
      data: [{ amount_paid: 10000, payment: { type: "payment_intent", payment_intent: "pi_1" } }],
    });
    it.each([
      ["lista ausente, com uma ligação só", {}, () => [link(1), refundOf(1)]],
      ["lista truncada", { payments: payments(true) }, () => [refundOf(1)]],
      ["lista sem o outro pagamento", { payments: payments(false) }, () => [refundOf(1)]],
      ["ligação sem valor", {}, () => [link(1, { amount_paid: null }), refundOf(1)]],
      [
        "reembolso em outra moeda",
        {},
        () => [
          link(1, { amount_paid: 30000 }),
          refundOf(1, { amount: 30000, amount_refunded: 30000, currency: "usd" }),
        ],
      ],
    ] as const)("sem saber se voltou tudo, só sugere: %s", async (_, invoice, sent) => {
      const { f, id } = await authorized(invoicePaid({ payment_intent: undefined, ...invoice }));
      for (const event of sent()) await deliver(f, id, event);
      expect(await outcome(f)).toEqual({
        charge: "suggested",
        reversals: { refund_1: "CANCEL_UNCONFIRMED" },
        cancellations: 0,
      });
    });

    it("um pagamento só, com o valor na ligação, continua cancelando", async () => {
      const { f, id } = await authorized();
      await deliver(f, id, link(1, { amount_paid: 30000 }));
      await deliver(f, id, refundOf(1, { amount: 30000, amount_refunded: 30000 }));
      expect(await outcome(f)).toEqual({
        charge: "requested",
        reversals: { refund_1: "CANCEL_REQUESTED" },
        cancellations: 1,
      });
    });

    it("só cancela sozinha se todos os reembolsos chegaram com a política de cancelar (#1347)", async () => {
      const { f, id } = await authorized();
      const policy = (refundPolicy: "cancel" | "notify") =>
        f.t.run(async (ctx) => {
          const { config: current } = (await ctx.db.get("stripeConnections", id))!;
          await ctx.db.patch("stripeConnections", id, { config: { ...current, refundPolicy } });
        });
      for (const event of [link(1), link(2)]) await deliver(f, id, event);
      await policy("notify");
      await deliver(f, id, refundOf(1));
      await policy("cancel");
      await deliver(f, id, refundOf(2));
      expect(await outcome(f)).toEqual({
        charge: "suggested",
        reversals: { refund_1: "PARTIAL_REFUND", refund_2: "CANCEL_SUGGESTED" },
        cancellations: 0,
      });
    });

    it("a cobrança retida só para de sair com os dois devolvidos; na dúvida, sai com a sugestão", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      const incomplete = invoicePaid({
        payment_intent: undefined,
        customer_address: { country: "CA" },
      });
      await deliver(f, id, incomplete);
      await deliver(f, id, link(1));
      await deliver(f, id, refundOf(1));
      let rows = await events(f);
      expect(rows[0]).toMatchObject({ state: "pending_data" });
      expect(rows[2]).toMatchObject({ code: "NO_ISSUANCE" });
      // Paid outside Stripe, the rest never gets a link: a person may still issue it.
      await f.t.run((ctx) =>
        ctx.db.patch("stripeEvents", rows[0]!._id, {
          charge: { ...rows[0]!.charge!, customer: { ...rows[0]!.charge!.customer, ...taker } },
          state: "queued",
        }),
      );
      await f.t.mutation(internal.stripe.processEvent, { eventId: rows[0]!._id, step: "issue" });
      expect((await events(f))[0]).toMatchObject({ state: "issued" });
      expect(await outcome(f)).toEqual({
        charge: "suggested",
        reversals: { refund_1: "CANCEL_UNCONFIRMED" },
        cancellations: 0,
      });

      const g = await fixture();
      const other = await connect(g, { refundPolicy: "cancel" });
      for (const event of [incomplete, link(1), link(2), refundOf(1)])
        await deliver(g, other, event);
      rows = await events(g);
      expect(rows[0]).toMatchObject({ state: "pending_data" });
      expect(rows[3]).toMatchObject({ code: "PARTIAL_REFUND" });
      await deliver(g, other, refundOf(2));
      rows = await events(g);
      expect(rows[0]).toMatchObject({ state: "ignored", code: "CHARGE_REVERSED" });
      expect(rows[4]).toMatchObject({ code: "ISSUANCE_STOPPED" });
      expect(await issuances(g)).toHaveLength(0);
    });
    const taker = { city: "Toronto", line1: "548 Market St", postalCode: "M5V 2T6", state: "ON" };

    it("os dois devolvidos antes da fatura impedem a nota", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      for (const event of [link(1), link(2), refundOf(1), refundOf(2), basilInvoicePaid()])
        await deliver(f, id, event);
      expect((await events(f)).at(-1)).toMatchObject({ state: "ignored", code: "CHARGE_REVERSED" });
      expect(await issuances(f)).toHaveLength(0);
    });

    it("a nota rejeitada pelo fisco retira a sugestão feita na dúvida", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      for (const event of [basilInvoicePaid(), link(1), refundOf(1)]) await deliver(f, id, event);
      expect(await outcome(f)).toMatchObject({ charge: "suggested" });
      const [issuance] = await issuances(f);
      await f.t.run((ctx) => settleReversals(ctx, issuance!._id, "rejected"));
      expect(await outcome(f)).toMatchObject({
        charge: null,
        reversals: { refund_1: "ISSUANCE_REJECTED" },
      });
    });

    it("a nota rejeitada de cobrança devolvida em parte pode ser reemitida, e o último reembolso cancela", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      await deliver(f, id, basilInvoicePaid());
      await deliver(f, id, link(1));
      const first = (await issuances(f))[0]!;
      await f.t.run((ctx) => ctx.db.patch("issuances", first._id, { state: "rejected" }));
      await deliver(f, id, refundOf(1));
      expect(await outcome(f)).toMatchObject({ reversals: { refund_1: "ISSUANCE_REJECTED" } });
      const owner = await person(f.t, f.scope.organizationId, "owner");
      const listed = await owner.query(api.stripe.listEvents, {
        connectionId: id,
        state: "issued",
        paginationOpts: { numItems: 5, cursor: null },
      });
      // The panel offers the same new attempt the server accepts.
      expect(listed.page[0]).toMatchObject({ reversed: false });
      await owner.mutation(api.stripe.retryEvent, { eventId: (await events(f))[0]!._id });
      vi.runOnlyPendingTimers();
      await f.t.finishInProgressScheduledFunctions();
      expect(await outcome(f)).toMatchObject({
        charge: "suggested",
        reversals: { refund_1: "CANCEL_UNCONFIRMED" },
      });
      await drive(f.t, (await issuances(f))[1]!.operationId);
      await deliver(f, id, link(2));
      await deliver(f, id, refundOf(2));
      expect(await outcome(f)).toEqual({
        charge: "requested",
        reversals: { refund_1: "PARTIAL_REFUND", refund_2: "CANCEL_REQUESTED" },
        cancellations: 1,
      });
    });

    it("disputa perdida antes da ligação conta quando o outro pagamento volta", async () => {
      const { f, id } = await authorized(
        invoicePaid({ payment_intent: undefined, payments: payments(true) }),
      );
      for (const event of [lost(1), link(1), link(2)]) await deliver(f, id, event);
      expect(await outcome(f)).toMatchObject({ charge: null, cancellations: 0 });
      await deliver(f, id, refundOf(2));
      expect(await outcome(f)).toEqual({
        charge: "requested",
        reversals: { dispute_1: "DISPUTE_PARTIAL", refund_2: "CANCEL_REQUESTED" },
        cancellations: 1,
      });
    });

    it("disputa perdida antes da ligação vira sugestão quando ela mostra que levou o pagamento inteiro", async () => {
      const { f, id } = await authorized(
        invoicePaid({ payment_intent: undefined, payments: payments(true) }),
      );
      await deliver(f, id, lost(1));
      await deliver(f, id, link(1));
      expect(await outcome(f)).toEqual({
        charge: "suggested",
        reversals: { dispute_1: "CANCEL_UNCONFIRMED" },
        cancellations: 0,
      });
    });

    it("uma ligação depois do cancelamento pedido não pede outro", async () => {
      const { f, id } = await authorized();
      for (const event of [refundOf(1), lost(1), refundOf(2), link(1), link(2)])
        await deliver(f, id, event);
      const settled = await outcome(f);
      expect(settled).toMatchObject({ charge: "requested", cancellations: 1 });
      for (const n of [1, 2] as const)
        await deliver(f, id, { ...link(n), id: `evt_link_again_${n}` });
      expect(await outcome(f)).toEqual(settled);
    });

    it("reembolso e ligação gravados sem valor não valem pela fatura inteira", async () => {
      const { f, id } = await authorized(invoicePaid());
      await deliver(f, id, refundOf(2));
      await deliver(f, id, link(2, { amount_paid: null }));
      const row = (await events(f)).find((e) => e.stripeEventId === "evt_refund_2")!;
      await f.t.run(async (ctx) => {
        const { amount: _, currency: __, ...old } = row.reversal!;
        await ctx.db.patch("stripeEvents", row._id, { reversal: old, code: "NO_ISSUANCE" });
      });
      await deliver(f, id, link(1));
      expect(await outcome(f)).toEqual({
        charge: "suggested",
        reversals: { refund_2: "CANCEL_UNCONFIRMED" },
        cancellations: 0,
      });
    });

    it("muitos pagamentos devolvidos à espera da última ligação cabem numa transação", async () => {
      const { f, id } = await authorized();
      const [charge] = await events(f);
      const count = 45;
      const { _id, _creationTime, charge: __, issuanceId: ___, ...base } = charge!;
      await f.t.run(async (ctx) => {
        for (let n = 1; n < count; n++) {
          const keys = { ...base, chargeId: "in_1", paymentIntentId: `pi_n${n}` };
          await ctx.db.insert("stripeEvents", {
            ...keys,
            stripeEventId: `evt_link_n${n}`,
            state: "ignored",
            code: "PAYMENT_LINKED",
            linkPaid: { amount: "5.00", currency: "CAD" },
          });
          await ctx.db.insert("stripeEvents", {
            ...keys,
            chargeId: undefined,
            stripeEventId: `evt_refund_n${n}`,
            state: "refund",
            code: "NO_ISSUANCE",
            refundPolicy: "cancel",
            reversal: {
              kind: "refund",
              id: `ch_n${n}`,
              paymentIntentId: `pi_n${n}`,
              total: true,
              amount: "5.00",
              currency: "CAD",
            },
          });
        }
      });
      // 44 × 5.00 returned; the last payment, of 80.00, was not.
      await deliver(f, id, link(1, { amount_paid: 8000 }));
      const { reversals, ...rest } = await outcome(f);
      expect(rest).toEqual({ charge: null, cancellations: 0 });
      expect(new Set(Object.values(reversals))).toEqual(new Set(["PARTIAL_REFUND"]));
    });
  });

  describe("conexão desligada (#1087)", () => {
    const turn = async (
      f: Fixture,
      id: Id<"stripeConnections">,
      active: boolean,
      overrides: Partial<StripeConnectionConfig> = {},
    ) => {
      const connection = (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!;
      // The deliveries move the clock past the first owner's session.
      const owner = await person(f.t, f.scope.organizationId, "owner");
      await owner.mutation(api.stripe.updateConnection, {
        connectionId: id,
        expectedVersion: connection.version,
        name: connection.name,
        config: { ...connection.config, ...overrides },
        active,
      });
      return owner;
    };
    const row = async (f: Fixture, stripeEventId: string) =>
      (await events(f)).find((e) => e.stripeEventId === stripeEventId)!;

    it.each([
      ["reembolso", () => [refund()]],
      ["disputa perdida", () => [dispute()]],
      ["ligação da fatura e reembolso", () => [invoicePaymentPaid(), refund()]],
      ["reembolso e ligação da fatura", () => [refund(), invoicePaymentPaid()]],
    ] as const)("%s com a conexão desligada: a cobrança retida nunca emite", async (what, sent) => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      // Held with the customer's address missing; the linked cases name no PaymentIntent yet.
      const linked = what.includes("ligação");
      await deliver(
        f,
        id,
        invoicePaid({
          customer_address: { country: "CA" },
          ...(linked ? { payment_intent: undefined } : {}),
        }),
      );
      expect(await row(f, "evt_invoice_1")).toMatchObject({ state: "pending_data" });
      await turn(f, id, false);
      for (const event of sent()) await deliver(f, id, event);
      const held = await row(f, "evt_invoice_1");
      expect(held).toMatchObject({ state: "ignored", code: "CHARGE_REVERSED" });
      const owner = await turn(f, id, true);
      expect(await code(owner.mutation(api.stripe.retryEvent, { eventId: held._id }))).toBe(
        "STRIPE_CHARGE_REVERSED",
      );
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await issuances(f)).toHaveLength(0);
    });

    it("desligada, o reembolso só sugere cancelar a nota autorizada, e religar não cancela sozinho", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      await deliver(f, id, invoicePaid());
      await drive(f.t, (await issuances(f))[0]!.operationId);
      await turn(f, id, false);
      await deliver(f, id, refund());
      expect(await row(f, "evt_refund_1")).toMatchObject({
        state: "refund",
        code: "CANCEL_SUGGESTED",
      });
      expect(await row(f, "evt_invoice_1")).toMatchObject({ refundAction: "suggested" });
      await turn(f, id, true);
      expect((await deliver(f, id, refund())).status).toBe(200);
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await issuances(f)).toMatchObject([{ state: "authorized" }]);
      expect(await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect())).toEqual([]);
    });

    const on = { active: true, policy: "cancel" } as const;
    const off = { active: false, policy: "cancel" } as const;
    const notifying = { active: true, policy: "notify" } as const;
    it.each([
      ["desligada na chegada e religada depois", [off, on], "CANCEL_SUGGESTED"],
      ["ligada na chegada, desligada e religada", [on, off, on], "CANCEL_REQUESTED"],
      ["ligada na chegada e desligada depois", [on, off], "CANCEL_SUGGESTED"],
      ["política trocada para cancelar", [notifying, on], "CANCEL_SUGGESTED"],
      ["política trocada para sugerir", [on, notifying], "CANCEL_REQUESTED"],
      ["registro anterior ao campo", [on], "CANCEL_SUGGESTED"],
    ] as const)(
      "reembolso antes da ligação da fatura vale pela política da chegada: %s (#1347)",
      async (what, [arrival, ...later], outcome) => {
        const f = await fixture();
        const id = await connect(f, { refundPolicy: "cancel" });
        const set = (s: typeof on | typeof off | typeof notifying) =>
          turn(f, id, s.active, { refundPolicy: s.policy });
        await deliver(f, id, basilInvoicePaid());
        await drive(f.t, (await issuances(f))[0]!.operationId);
        await set(arrival);
        await deliver(f, id, refund());
        const waiting = await row(f, "evt_refund_1");
        expect(waiting).toMatchObject({ state: "refund", code: "NO_ISSUANCE" });
        if (what === "registro anterior ao campo")
          await f.t.run((ctx) =>
            ctx.db.patch("stripeEvents", waiting._id, { refundPolicy: undefined }),
          );
        for (const change of later) await set(change);
        await deliver(f, id, refund());
        await deliver(f, id, invoicePaymentPaid());
        const outcomes = async () => ({
          refund: (await row(f, "evt_refund_1")).code,
          charge: (await row(f, "evt_invoice_1")).refundAction,
          cancellations: (await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect()))
            .length,
        });
        const cancels = outcome === "CANCEL_REQUESTED";
        const expected = {
          refund: outcome,
          charge: cancels ? "requested" : "suggested",
          cancellations: cancels ? 1 : 0,
        };
        expect(await outcomes()).toEqual(expected);
        // Redelivered, or the link sent again as another event, once the connection cancels alone.
        await set(on);
        for (const event of [refund(), invoicePaymentPaid(), invoicePaymentPaid("evt_link_2")])
          await deliver(f, id, event);
        expect(await outcomes()).toEqual(expected);
      },
    );

    it.each(["concessão revogada", "documents:cancel retirado"])(
      "%s na chegada do reembolso: devolver o acesso não cancela sozinho quando a ligação vem (#1347)",
      async (what) => {
        const f = await fixture();
        const id = await connect(f, { refundPolicy: "cancel" });
        await deliver(f, id, basilInvoicePaid());
        await drive(f.t, (await issuances(f))[0]!.operationId);
        const revoked = what === "concessão revogada";
        const grant = (active: boolean) =>
          f.t.run(async (ctx) => {
            for (const g of await ctx.db.query("projectCompanies").collect())
              await ctx.db.patch(
                "projectCompanies",
                g._id,
                revoked
                  ? { active, accessEpoch: g.accessEpoch + 1 }
                  : {
                      scopes: [
                        ...g.scopes.filter((scope) => scope !== "documents:cancel"),
                        ...(active ? (["documents:cancel"] as const) : []),
                      ],
                    },
              );
          });
        await grant(false);
        await deliver(f, id, refund());
        expect(await row(f, "evt_refund_1")).toMatchObject({ code: "NO_ISSUANCE" });
        await grant(true);
        await turn(f, id, true);
        await deliver(f, id, invoicePaymentPaid());
        expect(await row(f, "evt_refund_1")).toMatchObject({ code: "CANCEL_SUGGESTED" });
        expect(await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect())).toEqual([]);
      },
    );

    it.each([
      ["bloqueada pela Freecorps", "enabled", true, true, "notify"],
      ["cortada pela chave geral", "", true, false, "notify"],
      ["retirada pela empresa, que ainda cancela", "enabled", false, false, "cancel"],
    ] as const)(
      "reembolso antes da ligação com a produção %s (#1347)",
      async (_, fiscal, released, blocked, policy) => {
        const f = await fixture();
        const id = await connect(f, { refundPolicy: "cancel" });
        await deliver(f, id, basilInvoicePaid());
        await drive(f.t, (await issuances(f))[0]!.operationId);
        await f.t.run(async (ctx) => {
          await ctx.db.patch("stripeConnections", id, { environment: "production" });
          for (const grant of await ctx.db.query("projectCompanies").collect())
            await ctx.db.patch("projectCompanies", grant._id, {
              environments: ["sandbox", "production"],
            });
        });
        production(fiscal);
        await releaseGate(f, released, blocked);
        await deliver(f, id, { ...refund(), livemode: true });
        expect(await row(f, "evt_refund_1")).toMatchObject({
          code: "NO_ISSUANCE",
          refundPolicy: policy,
        });
        production("enabled");
        await releaseGate(f, true);
        await deliver(f, id, { ...invoicePaymentPaid(), livemode: true });
        const { code: settled } = await row(f, "evt_refund_1");
        // The note is a sandbox one, so asking to cancel it in production is refused later.
        if (policy === "notify") expect(settled).toBe("CANCEL_SUGGESTED");
        else expect(settled).not.toBe("CANCEL_SUGGESTED");
      },
    );

    it("pagamento novo continua ignorado, e o reembolso parcial não impede a retida", async () => {
      const f = await fixture();
      const id = await connect(f);
      await deliver(f, id, checkout({ currency: "jpy", payment_intent: "pi_1" }));
      await turn(f, id, false);
      await deliver(f, id, invoicePaid({ payment_intent: "pi_9" }));
      expect(await row(f, "evt_invoice_1")).toMatchObject({
        state: "ignored",
        code: "CONNECTION_DISABLED",
      });
      await deliver(f, id, refund(false));
      expect(await row(f, "evt_refund_1")).toMatchObject({ code: "PARTIAL_REFUND" });
      expect(await row(f, "evt_checkout_1")).toMatchObject({ state: "failed" });
      await turn(f, id, true);
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await issuances(f)).toHaveLength(0);
    });
  });

  describe("empresa arquivada (#1040)", () => {
    const archive = (f: Fixture) => companyCommand(f.t, f.scope.companyId, "archive");
    const reactivate = (f: Fixture) => companyCommand(f.t, f.scope.companyId, "reactivate");
    /** Turns a connection on again, as a person saves it in the panel. */
    const turnOn = async (f: Fixture, id: Id<"stripeConnections">, client = f.owner) => {
      const connection = (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!;
      await client.mutation(api.stripe.updateConnection, {
        connectionId: id,
        expectedVersion: connection.version,
        name: connection.name,
        config: connection.config,
        active: true,
      });
    };
    const taker = {
      kind: "foreign" as const,
      nifAbsence: 2 as const,
      name: "Sem Endereço Inc.",
      address: {
        country: "CA",
        city: "Toronto",
        postalCode: "M5V 2T6",
        state: "ON",
        street: "King St W",
        number: "100",
        district: "N/A",
      },
    };
    const incomplete = () =>
      checkout({ customer_details: { name: "Sem Endereço", address: { country: "CA" } } });

    it("cada pagamento recebido: repetido, fora das regras, elegível, incompleto e reembolsado", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      await deliver(f, id, invoicePaid());
      const [issued] = await issuances(f);
      await drive(f.t, issued!.operationId);
      expect(await issuances(f)).toMatchObject([{ state: "authorized" }]);
      await archive(f);

      const row = async (stripeEventId: string) =>
        (await events(f)).find((e) => e.stripeEventId === stripeEventId)!;
      // Repeated: the same row, nothing new.
      const [first] = await events(f);
      expect((await deliver(f, id, invoicePaid())).status).toBe(200);
      expect(await events(f)).toEqual([first]);
      // Outside the connection's rules: today's code, not the archiving.
      await deliver(
        f,
        id,
        invoicePaid({ id: "in_old", payment_intent: "pi_old", amount_paid: 0 }, "evt_nothing_paid"),
      );
      const outside = await row("evt_nothing_paid");
      expect(outside.state).toBe("ignored");
      expect(outside.code).not.toBe("COMPANY_ARCHIVED");
      // Eligible: recorded and refused, with no number spent.
      const eligible = invoicePaid({ id: "in_9", payment_intent: "pi_9" }, "evt_eligible");
      expect((await deliver(f, id, eligible)).status).toBe(200);
      const refused = await row("evt_eligible");
      expect(refused).toMatchObject({ state: "failed", code: "COMPANY_ARCHIVED" });
      expect(refused.issuanceId).toBeUndefined();
      // Incomplete: says what is missing.
      await deliver(f, id, incomplete());
      expect(await row("evt_checkout_1")).toMatchObject({ state: "pending_data" });
      // Refunded before the invoice: never issues.
      const refundOf = (paymentIntent: string, eventId: string) => {
        const event = refund(true, eventId);
        return {
          ...event,
          data: {
            object: { ...event.data.object, id: `ch_${eventId}`, payment_intent: paymentIntent },
          },
        };
      };
      await deliver(f, id, refundOf("pi_9", "evt_refund_9"));
      expect(await row("evt_eligible")).toMatchObject({
        state: "ignored",
        code: "CHARGE_REVERSED",
      });
      expect(await issuances(f)).toHaveLength(1);
      // Refunded with the invoice authorized: the cancellation goes out as before.
      await deliver(f, id, refund());
      expect(await row("evt_refund_1")).toMatchObject({ code: "CANCEL_REQUESTED" });
      const cancellation = await f.t.run(async (ctx) =>
        (await ctx.db.query("operations").collect()).filter(
          (op) => op.task.name === "documents.cancel",
        ),
      );
      expect(cancellation).toHaveLength(1);
      await drive(f.t, cancellation[0]!._id);
      expect(await issuances(f)).toMatchObject([{ state: "cancelled" }]);
      // Active again, nothing goes out by itself, and the refunded one still never issues.
      await reactivate(f);
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await issuances(f)).toHaveLength(1);
      // While a job is in progress, the wait above keeps firing the recovery sweep, 5 minutes of the
      // clock at a time: on a slow machine it passes the first owner's session (#1313).
      const owner = await person(f.t, f.scope.organizationId, "owner");
      const retry = () => code(owner.mutation(api.stripe.retryEvent, { eventId: refused._id }));
      expect(await retry()).toBe("STRIPE_CONNECTION_UNCONFIRMED");
      await turnOn(f, id, owner);
      expect(await retry()).toBe("STRIPE_CHARGE_REVERSED");
    });

    const paidFor = (n: number) =>
      invoicePaid({ id: `in_${n}`, payment_intent: `pi_${n}` }, `evt_${n}`);
    const refundFor = (n: number) => {
      const event = refund(true, `evt_refund_${n}`);
      return {
        ...event,
        data: { object: { ...event.data.object, id: `ch_${n}`, payment_intent: `pi_${n}` } },
      };
    };
    const rowOf = async (f: Fixture, stripeEventId: string) =>
      (await events(f)).find((e) => e.stripeEventId === stripeEventId)!;
    const connectionOf = (f: Fixture, id: Id<"stripeConnections">) =>
      f.t.run(async (ctx) => (await ctx.db.get("stripeConnections", id))!);
    const cancellations = (f: Fixture) =>
      f.t.run(async (ctx) =>
        (await ctx.db.query("operations").collect()).filter(
          (op) => op.task.name === "documents.cancel",
        ),
      );

    it("reativada, a cobrança nova espera a confirmação e sai depois dela, sem se perder", async () => {
      const f = await fixture();
      const id = await connect(f);
      await archive(f);
      await deliver(f, id, paidFor(8));
      expect(await rowOf(f, "evt_8")).toMatchObject({ state: "failed", code: "COMPANY_ARCHIVED" });
      await reactivate(f);
      await deliver(f, id, paidFor(9));
      expect(await rowOf(f, "evt_9")).toMatchObject({
        state: "failed",
        code: "STRIPE_CONNECTION_UNCONFIRMED",
      });
      await deliver(f, id, incomplete());
      expect(await rowOf(f, "evt_checkout_1")).toMatchObject({ state: "pending_data" });
      const owner = await person(f.t, f.scope.organizationId, "owner");
      const release = async () => [
        await code(
          owner.mutation(api.stripe.retryEvent, { eventId: (await rowOf(f, "evt_8"))._id }),
        ),
        await code(
          owner.mutation(api.stripe.retryEvent, { eventId: (await rowOf(f, "evt_9"))._id }),
        ),
        await code(
          owner.mutation(api.stripe.completeEvent, {
            eventId: (await rowOf(f, "evt_checkout_1"))._id,
            taker,
          }),
        ),
      ];
      const before = await events(f);
      expect(await release()).toEqual(Array(3).fill("STRIPE_CONNECTION_UNCONFIRMED"));
      expect(await events(f)).toEqual(before);
      expect(await issuances(f)).toHaveLength(0);
      await turnOn(f, id, owner);
      expect(await release()).toEqual(["OK", "OK", "OK"]);
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await events(f)).map((e) => e.state)).toEqual(["issued", "issued", "issued"]);
    });

    it.each(["queued", "uncertain"] as const)(
      "emissão aceita antes (%s) termina depois de arquivar e reativar, sem confirmação",
      async (stage) => {
        const f = await fixture();
        const id = await connect(f);
        await deliver(f, id, invoicePaid());
        const { operationId } = (await issuances(f))[0]!;
        const op = () => f.t.run(async (ctx) => (await ctx.db.get("operations", operationId))!);
        if (stage === "uncertain") {
          const { generation, fence } = (await f.t.mutation(internal.operations.claim, {
            operationId,
            generation: (await op()).generation,
          }))!;
          const claim = { operationId, generation, fence };
          await f.t.mutation(internal.operations.beginEffect, claim);
          await archive(f);
          await reactivate(f);
          // The answer was lost: the request may have reached the tax authority.
          await f.t.mutation(internal.operations.recordOutcome, {
            ...claim,
            outcome: { kind: "uncertain", code: "TRANSPORT_TIMEOUT" },
          });
          expect(await op()).toMatchObject({ uncertain: true });
        } else {
          await archive(f);
          await reactivate(f);
        }
        await drive(f.t, operationId, 5);
        expect(await op()).toMatchObject({ state: "succeeded" });
        expect(await issuances(f)).toMatchObject([{ state: "authorized" }]);
      },
    );

    it("cancelamento por reembolso em curso termina depois de arquivar e reativar", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      await deliver(f, id, invoicePaid());
      await drive(f.t, (await issuances(f))[0]!.operationId);
      await deliver(f, id, refund());
      await archive(f);
      await reactivate(f);
      await drive(f.t, (await cancellations(f))[0]!._id, 5);
      expect(await issuances(f)).toMatchObject([{ state: "cancelled" }]);
    });

    it("reembolso enquanto espera a confirmação: a cobrança retida nunca emite", async () => {
      const f = await fixture();
      const id = await connect(f, { refundPolicy: "cancel" });
      await archive(f);
      await deliver(f, id, paidFor(8));
      await reactivate(f);
      await deliver(f, id, paidFor(9));
      await deliver(f, id, refundFor(8));
      await deliver(f, id, refundFor(9));
      const owner = await person(f.t, f.scope.organizationId, "owner");
      await turnOn(f, id, owner);
      for (const n of [8, 9]) {
        const row = await rowOf(f, `evt_${n}`);
        expect(row).toMatchObject({ state: "ignored", code: "CHARGE_REVERSED" });
        expect(await code(owner.mutation(api.stripe.retryEvent, { eventId: row._id }))).toBe(
          "STRIPE_CHARGE_REVERSED",
        );
      }
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await issuances(f)).toHaveLength(0);
    });

    it.each([
      ["cancel", "CANCEL_REQUESTED", "requested", 1],
      ["notify", "CANCEL_SUGGESTED", "suggested", 0],
    ] as const)(
      "reembolso de nota autorizada enquanto espera a confirmação segue a política %s",
      async (refundPolicy, reversal, refundAction, asked) => {
        const f = await fixture();
        const id = await connect(f, { refundPolicy });
        await deliver(f, id, invoicePaid());
        await drive(f.t, (await issuances(f))[0]!.operationId);
        await archive(f);
        await reactivate(f);
        await deliver(f, id, refund());
        expect(await rowOf(f, "evt_refund_1")).toMatchObject({ state: "refund", code: reversal });
        expect(await rowOf(f, "evt_invoice_1")).toMatchObject({ refundAction });
        const operations = await cancellations(f);
        expect(operations).toHaveLength(asked);
        for (const op of operations) await drive(f.t, op._id);
        expect(await issuances(f)).toMatchObject([{ state: asked ? "cancelled" : "authorized" }]);
      },
    );

    it("só Proprietário e Administrador confirmam, e só com a empresa ativa", async () => {
      const f = await fixture();
      const id = await connect(f);
      const organizationId = f.scope.organizationId;
      await archive(f);
      await reactivate(f);
      const held = await connectionOf(f, id);
      const state = async () => (await connections(f)).map((c) => [c.state, c.reactivated]);
      expect(await state()).toEqual([["needs_confirmation", true]]);
      for (const role of ["developer", "operator", "viewer"] as const)
        expect(
          await code(
            turnOn(
              f,
              id,
              await person(f.t, organizationId, role, { companyId: f.scope.companyId }),
            ),
          ),
        ).not.toBe("OK");
      expect(await connectionOf(f, id)).toEqual(held);
      // Archived again, saving it is only an edit: it neither confirms nor turns it off.
      await archive(f);
      await turnOn(f, id);
      expect(await connectionOf(f, id)).toMatchObject({
        active: true,
        awaitingConfirmationAt: held.awaitingConfirmationAt,
      });
      await reactivate(f);
      expect(await state()).toEqual([["needs_confirmation", true]]);
      await turnOn(f, id, await person(f.t, organizationId, "admin"));
      expect(await state()).toEqual([["active", false]]);
      await deliver(f, id, paidFor(9));
      expect(await rowOf(f, "evt_9")).toMatchObject({ state: "issued" });
      // Turned off by hand, it works as always.
      await archive(f);
      await reactivate(f);
      const { version, name, config: kept } = await connectionOf(f, id);
      await f.owner.mutation(api.stripe.updateConnection, {
        connectionId: id,
        expectedVersion: version,
        name,
        config: kept,
        active: false,
      });
      expect(await state()).toEqual([["disabled", false]]);
      await deliver(f, id, paidFor(10));
      expect(await rowOf(f, "evt_10")).toMatchObject({
        state: "ignored",
        code: "CONNECTION_DISABLED",
      });
    });

    it("repetir a reativação ou o ciclo inteiro mantém a espera, sem gravar outra vez", async () => {
      const f = await fixture();
      const id = await connect(f);
      await archive(f);
      await reactivate(f);
      const held = await connectionOf(f, id);
      expect(held).toMatchObject({ active: true, awaitingConfirmationAt: expect.any(Number) });
      expect(await reactivate(f)).toEqual({ changed: false });
      vi.setSystemTime(Date.now() + 1000);
      await archive(f);
      await reactivate(f);
      expect(await connectionOf(f, id)).toEqual(held);
      const audit = await f.t.run((ctx) => ctx.db.query("operationalAudit").collect());
      expect(audit.filter((a) => a.action === "stripe.connection_held")).toHaveLength(1);
      await deliver(f, id, paidFor(9));
      expect(await issuances(f)).toHaveLength(0);
    });

    it("o primeiro segredo começaria a receber pagamentos e é recusado; trocar um existente vale", async () => {
      const f = await fixture();
      const { id } = await f.owner.mutation(api.stripe.createConnection, {
        ...f.where,
        name: "Loja Exemplo",
        config: config(),
      });
      const save = (secret: string) => code(setSecret(f, id, secret));
      await archive(f);
      expect(await save(SECRET)).toBe("COMPANY_ARCHIVED");
      await reactivate(f);
      expect(await save(SECRET)).toBe("OK");
      await archive(f);
      expect(await save(`${SECRET}2`)).toBe("OK");
    });

    it("completar e tentar de novo recusam antes de gravar, e valem depois de reativar e confirmar", async () => {
      const f = await fixture();
      const id = await connect(f);
      await deliver(
        f,
        id,
        invoicePaid({ lines: { data: [{ description: "Teste [simular:rejeicao]" }] } }),
      );
      await drive(f.t, (await issuances(f))[0]!.operationId);
      expect(await issuances(f)).toMatchObject([{ state: "rejected" }]);
      await deliver(f, id, incomplete());
      const [rejected, held] = await events(f);
      const organizationId = f.scope.organizationId;
      // The rejection above took days of the clock: the first owner's session is over.
      const owner = await person(f.t, organizationId, "owner");
      const admin = await person(f.t, organizationId, "admin");
      const operator = await person(f.t, organizationId, "operator", {
        companyId: f.scope.companyId,
      });
      const foreign = await f.t.mutation(internal.testing.operationProof.prepare, {
        keyHash: "other-organization",
        suffix: "other-organization",
      });
      const denied = [
        await person(f.t, organizationId, "operator"),
        await person(f.t, organizationId, "viewer", { companyId: f.scope.companyId }),
        await person(f.t, foreign.organizationId, "owner"),
      ];
      type Person = typeof f.owner;
      const retry = (client: Person) =>
        code(client.mutation(api.stripe.retryEvent, { eventId: rejected!._id }));
      const complete = (client: Person) =>
        code(client.mutation(api.stripe.completeEvent, { eventId: held!._id, taker }));
      const answers = async () => {
        const codes = [];
        for (const client of denied) codes.push(await retry(client), await complete(client));
        return codes;
      };
      const active = await answers();
      expect(active).not.toContain("OK");
      await archive(f);
      expect(await answers()).toEqual(active);
      const before = await events(f);
      for (const client of [owner, admin, operator]) {
        expect(await retry(client)).toBe("COMPANY_ARCHIVED");
        expect(await complete(client)).toBe("COMPANY_ARCHIVED");
      }
      // The rejected attempt keeps its number and its invoice.
      expect(await events(f)).toEqual(before);
      expect(before[0]!.issuanceId).toBeDefined();
      expect(before[0]!.attempt).toBeUndefined();
      await reactivate(f);
      expect(await answers()).toEqual(active);
      expect(await retry(operator)).toBe("STRIPE_CONNECTION_UNCONFIRMED");
      expect(await events(f)).toEqual(before);
      await turnOn(f, id, admin);
      expect(await retry(operator)).toBe("OK");
      expect(await complete(operator)).toBe("OK");
      expect((await events(f)).map((e) => e.state)).toEqual(["queued", "queued"]);
    });
  });

  describe("corrigir o tomador depois da rejeição (#1352)", () => {
    const corrected = {
      kind: "foreign" as const,
      nif: "987654321",
      name: "Tomador Corrigido Inc.",
      address: {
        country: "CA",
        city: "Ottawa",
        postalCode: "K1A 0B1",
        state: "ON",
        street: "Example Street",
        number: "42",
        district: "N/A",
      },
    };
    const step = async (f: Fixture) => {
      vi.runOnlyPendingTimers();
      await f.t.finishInProgressScheduledFunctions();
    };
    const configure = async (
      f: Fixture,
      client: Fixture["owner"],
      id: Id<"stripeConnections">,
      active: boolean,
      overrides: Partial<StripeConnectionConfig> = {},
    ) => {
      const c = (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!;
      await client.mutation(api.stripe.updateConnection, {
        connectionId: id,
        expectedVersion: c.version,
        name: c.name,
        config: { ...c.config, ...overrides },
        active,
      });
    };
    /** An invoice the simulator rejected, and the people of the organization. */
    async function rejected(overrides: Partial<StripeConnectionConfig> = {}) {
      const f = await fixture();
      const id = await connect(f, overrides);
      const lines = { data: [{ description: "Teste [simular:rejeicao]" }] };
      await deliver(f, id, invoicePaid({ lines }));
      const first = (await issuances(f))[0]!;
      await drive(f.t, first.operationId);
      expect(await issuances(f)).toMatchObject([{ state: "rejected" }]);
      // Each delivery and rejection takes days of the clock: the sessions last past them.
      const organizationId = f.scope.organizationId;
      const session = { sessionExpiresAt: Date.now() + 365 * 24 * 3600_000 };
      const owner = await person(f.t, organizationId, "owner", session);
      const operator = await person(f.t, organizationId, "operator", {
        ...session,
        companyId: f.scope.companyId,
      });
      const eventId = (await events(f))[0]!._id;
      const complete = (client: Pick<Fixture["owner"], "mutation">, taker = corrected) =>
        code(client.mutation(api.stripe.completeEvent, { eventId, taker }));
      const retry = (client: Pick<Fixture["owner"], "mutation">) =>
        code(client.mutation(api.stripe.retryEvent, { eventId }));
      const listed = async () => {
        const page = await owner.query(api.stripe.listEvents, {
          connectionId: id,
          paginationOpts: { numItems: 5, cursor: null },
        });
        return page.page.find((e) => e.id === eventId)!;
      };
      return { f, id, first, owner, operator, eventId, complete, retry, listed };
    }

    it("emite com os dados corrigidos, guarda a rejeitada no histórico, e o reembolso acha a que valeu", async () => {
      const { f, id, first, owner, operator, eventId, complete, listed } = await rejected();
      // The form starts from what the rejected NFS-e was sent with.
      expect(await listed()).toMatchObject({
        taker: { kind: "foreign", nif: "123456789", address: { number: "548", city: "Toronto" } },
        issuance: { id: first._id },
        previous: [],
      });
      await configure(f, owner, id, true, { description: "Licença de uso" });
      expect(await complete(operator)).toBe("OK");
      expect(await events(f)).toMatchObject([{ state: "queued", attempt: 1, taker: corrected }]);
      expect(await listed()).toMatchObject({ issuance: null, previous: [{ id: first._id }] });
      await step(f);
      const second = (await issuances(f))[1]!;
      expect((JSON.parse(second.snapshot) as FrozenSnapshot).taker).toEqual(corrected);
      expect(second.number).toBe(first.number + 1);
      await drive(f.t, second.operationId);
      expect((await issuances(f)).map((i) => i.state)).toEqual(["rejected", "authorized"]);
      expect(await listed()).toMatchObject({
        issuance: { id: second._id, state: "authorized" },
        previous: [{ id: first._id, series: first.series, number: first.number }],
      });
      expect(await complete(operator)).toBe("STRIPE_EVENT_NOT_RELEASABLE");
      await deliver(f, id, refund());
      const [charge, reversal] = await events(f);
      expect(charge).toMatchObject({ _id: eventId, refundAction: "suggested" });
      expect(reversal).toMatchObject({ code: "CANCEL_SUGGESTED", issuanceId: second._id });
      const written = await f.t.run(async (ctx) => [
        await ctx.db.query("operationalAudit").collect(),
        await ctx.db.query("issuanceEvents").collect(),
      ]);
      expect(written.flat().length).toBeGreaterThan(0);
      expect(JSON.stringify(written)).not.toMatch(/Tomador Corrigido|987654321|Example Street/);
    });

    it("a mensagem do fisco vai a quem lê a emissão; ao Desenvolvedor do projeto, só o código (#1353)", async () => {
      const { f, id, first, retry } = await rejected();
      const { organizationId, companyId } = f.where;
      const seen = async (role: "admin" | "operator" | "viewer" | "developer") => {
        const member =
          role === "developer"
            ? await developerOf(f)
            : await person(f.t, organizationId, role, { companyId, sessionExpiresAt: later() });
        const { page } = await member.query(api.stripe.listEvents, {
          connectionId: id,
          paginationOpts: { numItems: 5, cursor: null },
        });
        const detail = await code(
          member.query(api.issuanceConsole.detail, {
            organizationId,
            companyId,
            environment: "sandbox",
            issuanceId: first._id,
          }),
        );
        return { issuance: page[0]!.issuance, detail, member };
      };
      for (const role of ["admin", "operator", "viewer"] as const)
        expect(await seen(role)).toMatchObject({
          issuance: {
            code: "ADN_REJECTED",
            rejections: [{ code: "SIM100", message: expect.stringContaining("Rejeição simulada") }],
          },
          detail: "OK",
        });
      const developer = await seen("developer");
      expect(developer).toMatchObject({
        issuance: { code: "ADN_REJECTED", rejections: null },
        detail: "SCOPE_DENIED",
      });
      expect(await retry(developer.member)).toBe("SCOPE_DENIED");
    });

    it.each(["em processamento", "incerta", "autorizada", "em cancelamento", "cancelada"])(
      "com a emissão anterior %s, corrigir e tentar de novo são recusados sem mexer no evento",
      async (situation) => {
        const { f, first, operator, complete, retry } = await rejected();
        await f.t.run(async (ctx) => {
          const states = {
            autorizada: "authorized",
            "em cancelamento": "authorized",
            cancelada: "cancelled",
          } as const;
          const state = states[situation as keyof typeof states] ?? "processing";
          const { _id, _creationTime, ...row } = first;
          const cancellationId =
            situation === "em cancelamento"
              ? await ctx.db.insert("issuanceCancellations", {
                  organizationId: row.organizationId,
                  projectId: row.projectId,
                  companyId: row.companyId,
                  environment: row.environment,
                  issuanceId: _id,
                  operationId: row.operationId,
                  sequence: 1,
                  reasonCode: "9",
                  reason: "Cancelamento sintético",
                  requestedAt: "2026-10-08T12:00:00-03:00",
                  state: "processing",
                  submissions: 1,
                  createdAt: NOW,
                  updatedAt: NOW,
                })
              : undefined;
          await ctx.db.patch("issuances", _id, { state, cancellationId });
          if (situation === "incerta")
            await ctx.db.patch("operations", row.operationId, {
              state: "reconciling",
              uncertain: true,
            });
        });
        const before = await events(f);
        expect(await complete(operator)).toBe("STRIPE_EVENT_NOT_RELEASABLE");
        expect(await retry(operator)).toBe("STRIPE_EVENT_NOT_RELEASABLE");
        expect(await events(f)).toEqual(before);
        expect(await issuances(f)).toHaveLength(1);
      },
    );

    it("clique duplo e duas pessoas ao mesmo tempo fazem um pedido só, com os dados do primeiro", async () => {
      const { f, operator, owner, complete, retry } = await rejected();
      const other = { ...corrected, name: "Outro Tomador Inc." };
      const answers = await Promise.all([
        complete(operator),
        complete(operator),
        complete(owner, other),
        retry(owner),
      ]);
      expect(answers.toSorted()).toEqual(["OK", ...Array(3).fill("STRIPE_EVENT_NOT_RELEASABLE")]);
      await step(f);
      expect(await complete(owner, other)).toBe("STRIPE_EVENT_NOT_RELEASABLE");
      expect(await events(f)).toMatchObject([{ state: "issued", attempt: 1, taker: corrected }]);
      expect(await issuances(f)).toHaveLength(2);
    });

    it("a cobrança que outra conexão emitiu depois da rejeição não ganha segunda nota", async () => {
      const { f, first, owner, operator, complete, listed } = await rejected();
      const other = { ...f, owner };
      const b = await connect({
        ...other,
        where: { ...f.where, projectId: await otherProject(other) },
      });
      await deliver(f, b, invoicePaid());
      expect(await issuances(f)).toHaveLength(2);
      expect(await complete(operator)).toBe("OK");
      await step(f);
      expect(await issuances(f)).toHaveLength(2);
      expect(await listed()).toMatchObject({
        state: "ignored",
        code: "DUPLICATE_CHARGE",
        previous: [{ id: first._id }],
      });
    });

    it("a tentativa gasta por outro pedido só é pulada depois que a nota dele é rejeitada", async () => {
      const { f, id, first, operator, eventId, complete, retry, listed } = await rejected();
      // The integrator's system reissued with the next key of the charge and its own data.
      const { config: settings } = (await f.t.run((ctx) => ctx.db.get("stripeConnections", id)))!;
      const { charge } = (await events(f))[0]!;
      const plan = planIssuance({ config: settings, charge: charge! });
      if (plan.kind !== "ready") throw new Error(plan.kind);
      await f.t.run(async (ctx) => {
        const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
        await ctx.db.patch("apiKeys", key._id, {
          scopes: [...key.scopes, "documents:issue"],
          expiresAt: Date.now() + 365 * 24 * 3600_000,
        });
      });
      const response = await f.t.fetch("/v1/issuances", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${f.apiKey}`,
          "X-Environment": "sandbox",
          "Content-Type": "application/json",
          "Idempotency-Key": `stripe:${charge!.id}:1`,
        },
        body: JSON.stringify({
          companyId: f.scope.companyId,
          ...plan.input,
          description: "Outro [simular:rejeicao]",
        }),
      });
      expect(response.status).toBe(202);
      const second = (await issuances(f))[1]!;
      // It may still become a note: neither correcting nor retrying issues past it.
      for (const release of [complete, retry]) {
        expect(await release(operator)).toBe("OK");
        await step(f);
        expect(await listed()).toMatchObject({ state: "failed", code: "IDEMPOTENCY_CONFLICT" });
      }
      expect(await issuances(f)).toHaveLength(2);
      await drive(f.t, second.operationId);
      expect(await retry(operator)).toBe("OK");
      await step(f);
      const third = (await issuances(f))[2]!;
      expect(await events(f)).toMatchObject([
        { _id: eventId, state: "issued", attempt: 2, issuanceId: third._id },
      ]);
      expect((JSON.parse(third.snapshot) as FrozenSnapshot).taker).toEqual(corrected);
      expect(await listed()).toMatchObject({ previous: [{ id: second._id }, { id: first._id }] });
    });

    it.each(["issued", "pending_data"] as const)(
      "a correção em %s passa direto da tentativa que outra conexão do projeto teve rejeitada",
      async (state) => {
        const { f, first, owner, operator, eventId, complete, listed } = await rejected();
        const b = await connect({ ...f, owner });
        const lines = { data: [{ description: "Teste [simular:rejeicao]" }] };
        await deliver(f, b, invoicePaid({ lines }));
        const other = (await events(f)).find((e) => e.connectionId === b)!;
        expect(other).toMatchObject({ state: "issued", issuanceId: first._id });
        const taker = { ...corrected, name: "Outro Tomador Inc." };
        await operator.mutation(api.stripe.completeEvent, { eventId: other._id, taker });
        await step(f);
        const second = (await issuances(f))[1]!;
        await drive(f.t, second.operationId);
        if (state === "pending_data")
          await f.t.run((ctx) =>
            ctx.db.patch("stripeEvents", eventId, { state, issuanceId: undefined }),
          );
        expect(await complete(operator)).toBe("OK");
        await step(f);
        const third = (await issuances(f))[2]!;
        expect(await listed()).toMatchObject({
          state: "issued",
          issuance: { id: third._id },
          previous: [{ id: second._id }, { id: first._id }],
        });
      },
    );

    it.each([
      ["desligada", "STRIPE_CONNECTION_DISABLED"],
      ["com a concessão revogada", "STRIPE_CONNECTION_REVOKED"],
      ["com a concessão refeita", "STRIPE_CONNECTION_UNCONFIRMED"],
      ["em Produção sem a emissão liberada", "ISSUANCE_PRODUCTION_DISABLED"],
    ])("conexão %s: recusa antes de mexer na rejeitada e na retida", async (what, refusal) => {
      const { f, id, operator, owner, complete, retry } = await rejected();
      const noAddress = { name: "Sem Endereço", address: { country: "CA" } };
      await deliver(f, id, checkout({ customer_details: noAddress }));
      const grant = (await f.t.run(async (ctx) =>
        (await ctx.db.query("projectCompanies").collect()).find(
          (g) => g.projectId === f.where.projectId && g.companyId === f.where.companyId,
        ),
      ))!;
      if (what === "desligada") await configure(f, owner, id, false);
      else if (what.startsWith("em Produção")) {
        await releaseGate(f, false);
        await f.t.run(async (ctx) => {
          await ctx.db.patch("stripeConnections", id, { environment: "production" });
          for (const e of await ctx.db.query("stripeEvents").collect())
            await ctx.db.patch("stripeEvents", e._id, { environment: "production" });
          await ctx.db.patch("projectCompanies", grant._id, {
            environments: ["sandbox", "production"],
          });
        });
        production("enabled");
      } else
        await f.t.run((ctx) =>
          ctx.db.patch(
            "projectCompanies",
            grant._id,
            what.endsWith("refeita") ? { accessEpoch: grant.accessEpoch + 1 } : { active: false },
          ),
        );
      const before = await events(f);
      const held = before[1]!;
      expect(held).toMatchObject({ state: "pending_data" });
      const eventId = held._id;
      const taker = corrected;
      expect([
        await complete(operator),
        await retry(operator),
        await code(operator.mutation(api.stripe.completeEvent, { eventId, taker })),
        await code(operator.mutation(api.stripe.retryEvent, { eventId })),
      ]).toEqual(Array(4).fill(refusal));
      expect(await events(f)).toEqual(before);
      if (what !== "desligada") return;
      await configure(f, owner, id, true);
      expect(await complete(operator)).toBe("OK");
    });

    it("operador e administrador corrigem; desenvolvedor, leitor e outra organização não", async () => {
      const { f, operator, complete } = await rejected();
      const organizationId = f.scope.organizationId;
      const access = { companyId: f.scope.companyId };
      const foreign = await f.t.mutation(internal.testing.operationProof.prepare, {
        keyHash: "outra-organizacao",
        suffix: "outra-organizacao",
      });
      const before = await events(f);
      expect([
        await complete(await person(f.t, organizationId, "developer", access)),
        await complete(await person(f.t, organizationId, "viewer", access)),
        await complete(await person(f.t, organizationId, "operator")),
        await complete(await person(f.t, foreign.organizationId, "owner")),
        await complete(f.t),
      ]).toEqual(["SCOPE_DENIED", "SCOPE_DENIED", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND"]);
      // A bad correction is refused with its field only, never the value typed.
      const typed = { ...corrected, address: { ...corrected.address, country: "Canadá" } };
      const refusal = operator.mutation(api.stripe.completeEvent, {
        eventId: before[0]!._id,
        taker: typed,
      });
      await expect(refusal).rejects.toMatchObject({
        data: { code: "ISSUANCE_FIELD_INVALID", field: "taker.address.country" },
      });
      await expect(refusal).rejects.not.toThrow(/Canadá|Tomador Corrigido/);
      expect(await events(f)).toEqual(before);
      expect(await complete(await person(f.t, organizationId, "admin"))).toBe("OK");
    });
  });

  it("para de emitir quando a concessão é revogada, e conceder de novo não reativa", async () => {
    const f = await fixture();
    const id = await connect(f);
    await f.t.run(async (ctx) => {
      const grant = (await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.where.projectId).eq("companyId", f.where.companyId),
        )
        .unique())!;
      await ctx.db.patch("projectCompanies", grant._id, { accessEpoch: grant.accessEpoch + 1 });
    });
    expect((await deliver(f, id, invoicePaid())).status).toBe(200);
    const [row] = await events(f);
    expect(row).toMatchObject({ state: "failed", code: "NOT_FOUND" });
    expect(await issuances(f)).toHaveLength(0);
  });

  it("a lista avisa quando a política cancela e a concessão perdeu documents:cancel (#1059)", async () => {
    const f = await fixture();
    await connect(f, { refundPolicy: "cancel" });
    const listed = async () => (await connections(f))[0]!;
    expect(await listed()).toMatchObject({ state: "active", cancelRefused: false });
    await f.t.run(async (ctx) => {
      for (const grant of await ctx.db.query("projectCompanies").collect())
        await ctx.db.patch("projectCompanies", grant._id, {
          scopes: grant.scopes.filter((scope) => scope !== "documents:cancel"),
        });
    });
    expect(await listed()).toMatchObject({ state: "active", cancelRefused: true });
  });

  it("a lista mostra a conexão parada depois de revogar e conceder de novo, e salvar a retoma (#1008)", async () => {
    const f = await fixture();
    const id = await connect(f);
    const listed = async () => (await connections(f))[0]!;
    expect(await listed()).toMatchObject({ active: true, state: "active" });
    const before = (await f.t.run((ctx) =>
      ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.where.projectId).eq("companyId", f.where.companyId),
        )
        .unique(),
    ))!;
    const target = {
      organizationId: f.where.organizationId,
      projectId: f.where.projectId,
      companyId: f.where.companyId,
    };
    await f.owner.mutation(api.projects.revokeCompany, {
      ...target,
      expectedVersion: before.version,
    });
    expect(await listed()).toMatchObject({ active: true, state: "access_revoked" });
    await f.owner.mutation(api.projects.grantCompany, {
      ...target,
      scopes: before.scopes,
      environments: before.environments,
      expectedVersion: before.version + 1,
    });
    const stale = await listed();
    expect(stale).toMatchObject({ active: true, state: "needs_confirmation" });
    // The server still refuses it, as the listing says.
    await deliver(f, id, invoicePaid());
    expect(await issuances(f)).toHaveLength(0);
    await f.owner.mutation(api.stripe.updateConnection, {
      connectionId: id,
      expectedVersion: stale.version,
      name: stale.name,
      config: stale.config,
      active: true,
    });
    expect(await listed()).toMatchObject({ active: true, state: "active" });
    await f.owner.mutation(api.stripe.updateConnection, {
      connectionId: id,
      expectedVersion: stale.version + 1,
      name: stale.name,
      config: stale.config,
      active: false,
    });
    expect(await listed()).toMatchObject({ active: false, state: "disabled" });
  });

  it("em produção no site, emite pela Sefin só com a emissão liberada e a chave geral ligada", async () => {
    const f = await fixture();
    const id = await connect(f);
    const keyring = { active: "k1", keys: { k1: "ab".repeat(32) } };
    vi.stubEnv("FNFE_PLATFORM_CERT_KEYS", JSON.stringify(keyring));
    const material = syntheticCertificate({ cnpj: "11222333000181" });
    await f.t.run(async (ctx) => {
      await ctx.db.patch("stripeConnections", id, { environment: "production" });
      const grant = (await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
        )
        .unique())!;
      await ctx.db.patch("projectCompanies", grant._id, {
        environments: ["sandbox", "production"],
      });
      // An active synthetic A1 of the company, sealed in the vault envelope like an upload.
      const membership = (await ctx.db.query("memberships").first())!;
      const now = Date.now();
      const certificateId = await ctx.db.insert("certificates", {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        version: 1,
        state: "active",
        uploaderId: "synthetic",
        membershipId: membership._id,
        membershipVersion: 1,
        metadata: {
          fingerprint: "c".repeat(64),
          subject: "Synthetic certificate, no fiscal validity",
          cnpj: "11222333000181",
          notBefore: now - 86400_000,
          notAfter: now + 86400_000,
        },
        envelopeRevision: 1,
        createdAt: now,
        updatedAt: now,
      });
      const envelope = encryptCertificate(
        keyring,
        {
          organizationId: f.scope.organizationId,
          companyId: f.scope.companyId,
          id: certificateId,
          version: 1,
        },
        material.pfx,
        material.password,
      );
      await ctx.db.patch("certificates", certificateId, { envelope });
      await ctx.db.insert("certificateHeads", {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        nextVersion: 2,
        latestId: certificateId,
        activeId: certificateId,
      });
    });
    const gate = (released: boolean) => releaseGate(f, released);
    // One invoice per event, so that none is a duplicate of a refused one.
    const live = (event: string) => ({
      ...invoicePaid({ id: `in_${event}`, payment_intent: `pi_${event}` }, event),
      livemode: true,
    });

    production("");
    await gate(true);
    await deliver(f, id, live("evt_chave_geral_desligada"));
    production("enabled");
    await gate(false);
    await deliver(f, id, live("evt_liberacao_retirada"));
    expect((await events(f)).map((e) => [e.stripeEventId, e.state, e.code ?? null])).toEqual([
      ["evt_chave_geral_desligada", "failed", "ISSUANCE_PRODUCTION_DISABLED"],
      ["evt_liberacao_retirada", "failed", "ISSUANCE_PRODUCTION_DISABLED"],
    ]);
    expect(await issuances(f)).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toEqual([]);

    // Released: a simulator marker or a Campinas route still never leaves.
    await gate(true);
    const marked = live("evt_marcador");
    marked.data.object.lines = { data: [{ description: "Loja Exemplo [simular:timeout]" }] };
    await deliver(f, id, marked);
    const profile = (await f.t.run((ctx) => ctx.db.query("nfseProfiles").first()))!;
    await f.t.run((ctx) =>
      ctx.db.patch("nfseProfiles", profile._id, {
        municipalityCode: "3509502",
        municipalRegistration: "1234567",
        campinasDpsSeries: "10001",
        activities: profile.activities.map((activity) => ({
          ...activity,
          cTribMun: "001",
          ibsCbs: { cIndOp: "100501", cst: "000", cClassTrib: "000001" },
        })),
      }),
    );
    await deliver(f, id, live("evt_campinas"));
    await f.t.run((ctx) =>
      ctx.db.patch("nfseProfiles", profile._id, { municipalityCode: "3547809" }),
    );
    expect(
      (await events(f)).slice(2).map((e) => [e.stripeEventId, e.state, e.code ?? null]),
    ).toEqual([
      ["evt_marcador", "failed", "ISSUANCE_FIELD_INVALID"],
      ["evt_campinas", "failed", "NFSE_ROUTE_UNSUPPORTED"],
    ]);
    expect(await f.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toEqual([]);

    await deliver(f, id, live("evt_liberado"));
    const [issuance] = await issuances(f);
    expect(issuance).toMatchObject({ transport: "producao", target: "sefin-nacional" });
    const op = await f.t.run((ctx) => ctx.db.get("operations", issuance!.operationId));
    expect(op).toMatchObject({ environment: "production", sourceStripeConnectionId: id });
  });

  it("conexão nova em produção no site só com a emissão liberada agora", async () => {
    const f = await fixture();
    const release = (production: boolean) =>
      f.t.run(async (ctx) => {
        const grant = (await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_companyId", (q) =>
            q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
          )
          .unique())!;
        await ctx.db.patch("projectCompanies", grant._id, {
          environments: ["sandbox", "production"],
        });
        const row = await ctx.db
          .query("issuanceGates")
          .withIndex("by_companyId", (q) => q.eq("companyId", f.scope.companyId))
          .unique();
        const fields = {
          organizationId: f.scope.organizationId,
          companyId: f.scope.companyId,
          production,
          releasedBefore: true,
          blocked: false,
          actor: "member:synthetic",
          reason: "Linha sintética de liberação",
          version: (row?.version ?? 0) + 1,
          updatedAt: Date.now(),
        };
        if (row) await ctx.db.replace("issuanceGates", row._id, fields);
        else await ctx.db.insert("issuanceGates", fields);
      });
    for (const [name, value] of Object.entries({
      APP_ENV: "installation",
      PRODUCT_ENV: "sandbox",
      EMAIL_MODE: "disabled",
      WEBHOOK_MODE: "https",
      AUTH_PROXY_MODE: "signed",
      AUTH_PROXY_SECRET: "c".repeat(64),
      SITE_URL: "https://console.operator.invalid",
      CONVEX_SITE_URL: "https://api.operator.invalid",
      API_URL: "https://rest.operator.invalid",
      FNFE_ISSUANCE_FISCAL: "enabled",
    }))
      vi.stubEnv(name, value);
    const create = () =>
      f.owner.mutation(api.stripe.createConnection, {
        ...f.where,
        environment: "production",
        name: "Loja em produção",
        config: config(),
      });
    // Withdrawn: a connection made now would start issuing at the next release.
    await release(false);
    await expect(create()).rejects.toMatchObject({
      data: { code: "ISSUANCE_PRODUCTION_DISABLED" },
    });
    await release(true);
    const created = await create();
    expect(created.environment).toBe("production");
    const testException = {
      connectionId: created.id,
      expectedVersion: 1,
      name: "Loja",
      active: true,
      config: config({ foreignWithoutNif: "hold", nifExceptions: ["cus_A teste"] }),
    };
    expect(await code(f.owner.mutation(api.stripe.updateConnection, testException))).toBe(
      "STRIPE_NIF_EXCEPTIONS_INVALID",
    );
    const viewer = await person(f.t, f.scope.organizationId, "viewer");
    expect(await code(viewer.mutation(api.stripe.updateConnection, testException))).toBe(
      "ACCESS_DENIED",
    );

    // Reactivating is turning on again: the same refusal as creating (#394).
    const save = (version: number, active: boolean, who = f.owner) =>
      who.mutation(api.stripe.updateConnection, {
        connectionId: created.id,
        expectedVersion: version,
        name: "Loja em produção",
        config: config(),
        active,
      });
    await release(false);
    // On, it stays on: an edit while withdrawn is not a reactivation.
    expect((await save(1, true)).active).toBe(true);
    expect((await save(2, false)).active).toBe(false);
    // Whoever cannot manage the connection does not learn the release state.
    const developer = await person(f.t, f.scope.organizationId, "developer");
    expect(await code(save(3, true, developer))).toBe("ACCESS_DENIED");
    // A stale draft is a conflict, not a release refusal.
    expect(await code(save(2, true))).toBe("STRIPE_CONNECTION_CHANGED");
    await expect(save(3, true)).rejects.toMatchObject({
      data: { code: "ISSUANCE_PRODUCTION_DISABLED" },
    });
    expect(await f.t.run((ctx) => ctx.db.get("stripeConnections", created.id))).toMatchObject({
      active: false,
      version: 3,
    });
    await release(true);
    expect((await save(3, true)).active).toBe(true);

    // Stopped by a new grant epoch, saving turns it on again: the same refusal.
    const grantEpoch = () =>
      f.t.run(async (ctx) => {
        const grant = (await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_companyId", (q) =>
            q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
          )
          .unique())!;
        await ctx.db.patch("projectCompanies", grant._id, {
          accessEpoch: grant.accessEpoch + 1,
        });
      });
    await release(false);
    await grantEpoch();
    await expect(save(4, true)).rejects.toMatchObject({
      data: { code: "ISSUANCE_PRODUCTION_DISABLED" },
    });
    await release(true);
    expect((await save(4, true)).active).toBe(true);
  });

  it("o ambiente pedido não vale sem concessão nele nem sem papel de gestão (#1516)", async () => {
    const f = await fixture();
    const create = (who: Pick<typeof f.owner, "mutation">, environment: "sandbox" | "production") =>
      code(
        who.mutation(api.stripe.createConnection, {
          ...f.where,
          environment,
          name: "Loja",
          config: config(),
        }),
      );
    const grantOnly = (...environments: Array<"sandbox" | "production">) =>
      f.t.run(async (ctx) => {
        const grant = (await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_companyId", (q) =>
            q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
          )
          .unique())!;
        await ctx.db.patch("projectCompanies", grant._id, { environments });
      });
    const admin = await person(f.t, f.scope.organizationId, "admin");
    const others = await Promise.all(
      (["developer", "operator", "viewer"] as const).map((role) =>
        person(f.t, f.scope.organizationId, role, { companyId: f.scope.companyId }),
      ),
    );
    // Released, so only the project's grant and the role are left to refuse.
    production("enabled");
    await releaseGate(f, true);
    await grantOnly("production");
    expect(await create(f.owner, "sandbox")).toBe("NOT_FOUND");
    await grantOnly("sandbox");
    expect(await create(f.owner, "production")).toBe("NOT_FOUND");
    await grantOnly("sandbox", "production");
    for (const who of others) expect(await create(who, "production")).toBe("ACCESS_DENIED");
    expect(await connections(f)).toEqual([]);
    expect(await create(admin, "production")).toBe("OK");
  });

  it("em produção, só aceita evento livemode", async () => {
    const f = await fixture();
    const id = await connect(f);
    await f.t.run((ctx) => ctx.db.patch("stripeConnections", id, { environment: "production" }));
    await deliver(f, id, invoicePaid());
    expect((await events(f)).map((e) => e.code)).toEqual(["LIVEMODE_MISMATCH"]);
  });
});
