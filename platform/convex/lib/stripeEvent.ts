import { hojeBrasilia } from "@freecorps/fiscal-nfse/pure";
import type { IssuanceInput } from "./issuanceValues";
import { FOREIGN_CURRENCIES } from "./issuanceValues";
import { takerDocumentOf } from "./nfseProfileRules";
import { TAKER_COMPLEMENT_MAX, FOREIGN_DISTRICT_DEFAULT, splitStreet } from "./stripeAddress";
import {
  SIGNATURE_TOLERANCE_S,
  type StripeCharge,
  type StripeConnectionConfig,
  type StripeCustomer,
  type StripeEventType,
  type StripeReversal,
  STRIPE_EVENT_TYPES,
} from "./stripeValues";

/**
 * Pure side of the Stripe connection (ADR 0006): the `Stripe-Signature` check, the reading of
 * the event body and the issuance request built from a paid charge. No database, no network.
 */

const encoder = new TextEncoder();
function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Stripe signs `{t}.{body}` with HMAC SHA-256 and the endpoint secret. The header may carry
 * several `v1` (during a secret roll on the Stripe side); any match passes. `now` in seconds.
 */
export async function verifyStripeSignature(
  body: string,
  header: string | null,
  secret: string,
  now: number,
): Promise<"ok" | "SIGNATURE_MISSING" | "SIGNATURE_INVALID" | "SIGNATURE_EXPIRED"> {
  if (!header || header.length > 2048) return "SIGNATURE_MISSING";
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [name, value] = part.split("=", 2).map((s) => s.trim());
    if (name === "t" && value) timestamp = value;
    if (name === "v1" && value && /^[a-f0-9]{64}$/.test(value)) signatures.push(value);
  }
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signatures.length) return "SIGNATURE_MISSING";
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(
    await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`)),
  );
  if (!signatures.some((s) => sameText(s, expected))) return "SIGNATURE_INVALID";
  if (Math.abs(now - Number(timestamp)) > SIGNATURE_TOLERANCE_S) return "SIGNATURE_EXPIRED";
  return "ok";
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
const str = (value: unknown, max = 500): string | undefined => {
  if (typeof value !== "string") return undefined;
  // Control characters never reach a DPS; collapse whitespace like the issuance does.
  const text = value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, max) : undefined;
};
const int = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
/** `id` of an expandable Stripe field: the string itself or the expanded object's id. */
const ref = (value: unknown) => str(value, 255) ?? str(obj(value)?.id, 255);

export interface StripeEnvelope {
  id: string;
  type: StripeEventType;
  livemode: boolean;
  created: number;
  object: Json;
  nifKey?: string;
}
/** The event when the type is one the connection handles; `null` for any other type. */
export function readEnvelope(body: string): StripeEnvelope | null | "INVALID" {
  let event: Json | undefined;
  try {
    event = obj(JSON.parse(body));
  } catch {
    return "INVALID";
  }
  const id = str(event?.id, 255);
  const type = str(event?.type, 100);
  const object = obj(obj(event?.data)?.object);
  const created = int(event?.created);
  if (!event || !id || !id.startsWith("evt_") || !type || !object || created === undefined)
    return "INVALID";
  if (!(STRIPE_EVENT_TYPES as readonly string[]).includes(type)) return null;
  // Never trim or truncate identifiers into a match. Missing account means a direct endpoint.
  const customer = obj(object.customer)?.id ?? object.customer;
  const account = event.account;
  const nifKey =
    typeof customer === "string" &&
    /^cus_[A-Za-z0-9]{1,251}$/.test(customer) &&
    typeof event.livemode === "boolean" &&
    event.context === undefined &&
    (account === undefined ||
      (typeof account === "string" && /^acct_[A-Za-z0-9]{1,250}$/.test(account)))
      ? [customer, event.livemode ? "real" : "teste", account].filter(Boolean).join(" ")
      : undefined;
  return {
    id,
    type: type as StripeEventType,
    livemode: event.livemode === true,
    created,
    object,
    nifKey,
  };
}

/**
 * Currencies whose Stripe amounts are not in hundredths
 * (https://docs.stripe.com/currencies#minor-units). ISK, HUF and TWD stay in hundredths on the
 * API even though they are charged in whole units, and so does UGX, though Stripe lists it as
 * zero-decimal: UGX 5 arrives as 500.
 */
const ZERO_DECIMAL = new Set(
  "BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF".split(" "),
);
const THREE_DECIMAL = new Set("BHD JOD KWD OMR TND".split(" "));

/**
 * Stripe minor units to exact decimal text in the currency's own unit: 1000 JPY is "1000", not
 * "10.00" (#397). Only 2-decimal currencies are issued; the others are recorded with the right
 * value and fail with `STRIPE_CURRENCY_UNSUPPORTED`.
 */
export function minorToDecimal(minor: number, currency: string) {
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL.has(code)) return String(minor);
  const places = THREE_DECIMAL.has(code) ? 3 : 2;
  const digits = String(minor).padStart(places + 1, "0");
  return `${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

function customerOf(details: Json | undefined, address: Json | undefined, taxIds: unknown) {
  const ids = Array.isArray(taxIds)
    ? taxIds
        .map(obj)
        .map((t) => ({ type: str(t?.type, 40), value: str(t?.value, 60) }))
        .filter((t): t is { type: string; value: string } => !!t.type && !!t.value)
        .slice(0, 10)
    : [];
  const customer: StripeCustomer = { taxIds: ids };
  const set = (key: Exclude<keyof StripeCustomer, "taxIds">, value: string | undefined) => {
    if (value) customer[key] = value;
  };
  set("name", str(details?.name, 300));
  set("email", str(details?.email, 254));
  set("country", str(address?.country, 2)?.toUpperCase());
  set("state", str(address?.state, 60));
  set("city", str(address?.city, 60));
  set("postalCode", str(address?.postal_code, 20));
  set("line1", str(address?.line1, 255));
  set("line2", str(address?.line2, 255));
  return customer;
}

/** Distinct products an invoice's lines name; more than this many is read as incomplete. */
const MAX_LINE_PRODUCTS = 20;

/**
 * The `prod_…` of each line of an invoice (#745). API 2025-03-31 on names it in
 * `pricing.price_details.product`; earlier versions in `price.product` or `plan.product`. A line
 * with none (an invoice item with a bare amount) or lines the event left out (`has_more`) make the
 * list incomplete: the scope then cannot attribute the invoice.
 */
function productsOf(lines: Json | undefined) {
  const found = new Set<string>();
  let productsIncomplete = !Array.isArray(lines?.data) || lines.has_more === true;
  for (const line of Array.isArray(lines?.data) ? lines.data.map(obj) : []) {
    const product =
      ref(obj(obj(line?.pricing)?.price_details)?.product) ??
      ref(obj(line?.price)?.product) ??
      ref(obj(line?.plan)?.product);
    // `prod_…`, or the id the account chose when it created the product.
    if (product) found.add(product);
    else productsIncomplete = true;
  }
  const products = [...found];
  if (products.length > MAX_LINE_PRODUCTS) productsIncomplete = true;
  return { products: products.slice(0, MAX_LINE_PRODUCTS), productsIncomplete };
}

/**
 * Whether a charge belongs to the connection (#745). A product override cannot
 * turn a one-off purchase into a subscription.
 * With one, every line must name a product of the scope; a charge whose lines all name other
 * products belongs to another application (`OUT_OF_SCOPE`). Anything in between is never attributed
 * by a single line: lines of both (`STRIPE_SCOPE_MIXED`), or lines the event does not name or left
 * out, as on every Checkout (`STRIPE_SCOPE_UNKNOWN`), hold the charge for a person.
 */
export function scopeOf(
  config: StripeConnectionConfig,
  charge: StripeCharge,
): "in" | "SUBSCRIPTION_REQUIRED" | "OUT_OF_SCOPE" | "STRIPE_SCOPE_MIXED" | "STRIPE_SCOPE_UNKNOWN" {
  if (config.subscriptionsOnly && (charge.kind !== "invoice" || !charge.subscription))
    return "SUBSCRIPTION_REQUIRED";
  const allowed = config.products;
  if (!allowed?.length) return "in";
  const products = charge.products ?? [];
  if (!products.length) return "STRIPE_SCOPE_UNKNOWN";
  const inside = products.filter((p) => allowed.includes(p)).length;
  if (inside > 0 && inside < products.length) return "STRIPE_SCOPE_MIXED";
  if (charge.productsIncomplete) return "STRIPE_SCOPE_UNKNOWN";
  return inside ? "in" : "OUT_OF_SCOPE";
}

export type ChargeReading =
  | { kind: "charge"; charge: StripeCharge }
  | { kind: "reversal"; reversal: StripeReversal }
  | {
      kind: "link";
      invoiceId: string;
      paymentIntentId: string;
      paid?: { amount: string; currency: string };
    }
  | { kind: "ignored"; code: string };

/**
 * What a handled event means. `invoice.paid` covers subscriptions (first payment and renewals);
 * a Checkout Session counts only in `payment` mode, because a subscription checkout also
 * produces an `invoice.paid`, and only once paid (async methods pay later).
 */
export function readCharge(event: StripeEnvelope): ChargeReading {
  const o = event.object;
  if (event.type === "invoice.paid") {
    const id = str(o.id, 255);
    // The note is for what was paid (ADR 0006): the customer's credit balance applied to the
    // invoice is not part of it, and an invoice covered by credit alone is ZERO_AMOUNT (#397).
    const amount = int(o.amount_paid);
    if (!id || !id.startsWith("in_") || amount === undefined)
      return { kind: "ignored", code: "EVENT_MALFORMED" };
    if (amount <= 0) return { kind: "ignored", code: "ZERO_AMOUNT" };
    const lines = obj(o.lines)?.data;
    const { products, productsIncomplete } = productsOf(obj(o.lines));
    // API versions before 2025-03-31 carry `payment_intent`; later ones list `payments`.
    const payment = Array.isArray(obj(o.payments)?.data)
      ? obj(obj((obj(o.payments)!.data as unknown[])[0])?.payment)
      : undefined;
    const paymentIntentId = ref(o.payment_intent) ?? ref(payment?.payment_intent);
    const paidAt = int(obj(o.status_transitions)?.paid_at) ?? event.created;
    const invoicedAt =
      int(o.effective_at) ?? int(obj(o.status_transitions)?.finalized_at) ?? int(o.created);
    const reference = str(o.number, 100);
    const parent = obj(o.parent);
    const subscription =
      o.parent == null
        ? ref(o.subscription)
        : parent?.type === "subscription_details"
          ? ref(obj(parent.subscription_details)?.subscription)
          : undefined;
    const currency = (str(o.currency, 3) ?? "").toUpperCase();
    return {
      kind: "charge",
      charge: {
        kind: "invoice",
        ...(subscription && /^sub_[a-zA-Z0-9]+$/.test(subscription)
          ? { subscription: true as const }
          : {}),
        id,
        ...(reference ? { reference } : {}),
        ...(paymentIntentId ? { paymentIntentId } : {}),
        currency,
        amount: minorToDecimal(amount, currency),
        paidAt: paidAt * 1000,
        ...(invoicedAt !== undefined ? { invoicedAt: invoicedAt * 1000 } : {}),
        items: Array.isArray(lines)
          ? lines
              .map((line) => str(obj(line)?.description, 300))
              .filter((d): d is string => !!d)
              .slice(0, 20)
          : [],
        ...(products.length ? { products } : {}),
        ...(productsIncomplete ? { productsIncomplete: true as const } : {}),
        customer: customerOf(
          { name: o.customer_name, email: o.customer_email },
          obj(o.customer_address),
          o.customer_tax_ids,
        ),
      },
    };
  }
  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const id = str(o.id, 255);
    const amount = int(o.amount_total);
    if (!id || !id.startsWith("cs_") || amount === undefined)
      return { kind: "ignored", code: "EVENT_MALFORMED" };
    if (o.mode !== "payment") return { kind: "ignored", code: "CHECKOUT_NOT_PAYMENT" };
    if (o.payment_status !== "paid") return { kind: "ignored", code: "NOT_PAID" };
    if (amount <= 0) return { kind: "ignored", code: "ZERO_AMOUNT" };
    const details = obj(o.customer_details);
    const paymentIntentId = ref(o.payment_intent);
    // `invoice_creation` is set when the session is created, so it is there whatever the order
    // of the events; `invoice` may still be empty on a payment that settles later.
    const invoiceId = ref(o.invoice);
    const invoiced = !!invoiceId || obj(o.invoice_creation)?.enabled === true;
    const currency = (str(o.currency, 3) ?? "").toUpperCase();
    return {
      kind: "charge",
      charge: {
        kind: "checkout",
        id,
        ...(paymentIntentId ? { paymentIntentId } : {}),
        ...(invoiced ? { invoiced: true as const } : {}),
        ...(invoiceId?.startsWith("in_") ? { invoiceId } : {}),
        currency,
        amount: minorToDecimal(amount, currency),
        paidAt: event.created * 1000,
        items: [],
        customer: customerOf(details, obj(details?.address), details?.tax_ids),
      },
    };
  }
  if (event.type === "charge.refunded") {
    const id = str(o.id, 255);
    const amount = int(o.amount);
    const refunded = int(o.amount_refunded);
    const currency = str(o.currency, 3)?.toUpperCase();
    if (!id || amount === undefined || refunded === undefined || refunded < 0 || !currency)
      return { kind: "ignored", code: "EVENT_MALFORMED" };
    const paymentIntentId = ref(o.payment_intent);
    return {
      kind: "reversal",
      reversal: {
        kind: "refund",
        id,
        ...(paymentIntentId ? { paymentIntentId } : {}),
        // Of this payment alone: an invoice may have others (`coverageOf`).
        total: o.refunded === true || refunded >= amount,
        amount: minorToDecimal(refunded, currency),
        currency,
      },
    };
  }
  if (event.type === "invoice_payment.paid") {
    // The InvoicePayment names both sides: the refund finds the invoice's NFS-e by this link.
    const invoiceId = ref(o.invoice);
    const paymentIntentId = ref(obj(o.payment)?.payment_intent);
    if (!invoiceId?.startsWith("in_")) return { kind: "ignored", code: "EVENT_MALFORMED" };
    if (!paymentIntentId) return { kind: "ignored", code: "PAYMENT_NOT_LINKED" };
    const amount = int(o.amount_paid);
    const currency = str(o.currency, 3)?.toUpperCase();
    return {
      kind: "link",
      invoiceId,
      paymentIntentId,
      ...(amount !== undefined && amount >= 0 && currency
        ? { paid: { amount: minorToDecimal(amount, currency), currency } }
        : {}),
    };
  }
  // charge.dispute.closed
  const id = str(o.id, 255);
  const amount = int(o.amount);
  const currency = str(o.currency, 3)?.toUpperCase();
  if (!id || amount === undefined || amount < 0 || !currency)
    return { kind: "ignored", code: "EVENT_MALFORMED" };
  const paymentIntentId = ref(o.payment_intent);
  return {
    kind: "reversal",
    reversal: {
      kind: "dispute",
      id,
      ...(paymentIntentId ? { paymentIntentId } : {}),
      // Whether it covers the whole charge is known only next to the charge: `coverageOf`.
      total: o.status === "lost",
      amount: minorToDecimal(amount, currency),
      currency,
    },
  };
}

const minorOf = (decimal: string) => Number(decimal.replace(".", ""));

type Money = { amount: string; currency: string };
/** One payment of a charge: what it paid, when the link said so, and its full reversals. */
export interface ChargePayment {
  paid?: Money;
  reversals: StripeReversal[];
}

/** Whether a lost dispute takes all of `paid`. Another currency is not compared (#392). */
export function coversPayment(reversal: StripeReversal, paid: Money) {
  return (
    reversal.amount === undefined ||
    (reversal.currency === paid.currency && minorOf(reversal.amount) >= minorOf(paid.amount))
  );
}

/**
 * How much of the charge its full reversals returned (#1349). An invoice may be paid by several
 * payments, and `charge.refunded` only speaks for its own: `all` needs their amounts to add up to
 * what the invoice was paid. `part` needs every payment known and one not returned; anything else
 * is `unknown`: a link that did not come, a payment outside Stripe, another currency. The
 * `payments` list of an old `invoice.paid` may be cut, so it is never taken as complete. A
 * reversal recorded before the amount was read stands for its whole payment; without the payment's
 * amount either, for the charge only if no other payment is known.
 */
export function coverageOf(
  charge: StripeCharge,
  payments: ChargePayment[],
): "all" | "part" | "unknown" {
  let returned = 0;
  let known = 0;
  let unmeasured = false;
  for (const { paid, reversals } of payments) {
    const total = reversals.filter((r) => r.total);
    // A Checkout Session has a single payment, which its refund returns whole.
    if (charge.kind === "checkout" && total.some((r) => r.kind === "refund")) return "all";
    const limit = paid?.currency === charge.currency ? minorOf(paid.amount) : undefined;
    const amounts = total.flatMap((r) =>
      r.amount === undefined
        ? limit !== undefined
          ? [limit]
          : payments.length === 1
            ? [minorOf(charge.amount)]
            : []
        : r.currency === charge.currency
          ? [minorOf(r.amount)]
          : [],
    );
    // A refund and a lost dispute of the same payment do not add up.
    const back = Math.min(Math.max(0, ...amounts), limit ?? Infinity);
    if (total.length && !amounts.length) unmeasured = true;
    returned += back;
    known += limit ?? back;
  }
  const whole = minorOf(charge.amount);
  if (returned >= whole) return "all";
  return known >= whole && !unmeasured ? "part" : "unknown";
}

export type IssuancePlan =
  | { kind: "ignored"; code: string }
  | { kind: "failed"; code: string }
  | { kind: "pending"; market: "domestic" | "export"; missing: string[] }
  | { kind: "ready"; input: IssuanceInput };

/** The market of a charge under the connection's configuration, or why it does not apply. */
export function marketOf(config: StripeConnectionConfig, customer: StripeCustomer) {
  const country = customer.country;
  if (config.market === "domestic")
    return country && country !== "BR" ? ("OUT_OF_MARKET" as const) : ("domestic" as const);
  if (config.market === "export") {
    if (country === "BR") return "OUT_OF_MARKET" as const;
    return "export" as const;
  }
  if (!country) return "COUNTRY_MISSING" as const;
  return country === "BR" ? ("domestic" as const) : ("export" as const);
}

export function describe(template: string, charge: StripeCharge, competence: string) {
  const [year, month] = competence.split("-");
  const text = template
    .replaceAll("{itens}", charge.items.join("; ") || "Serviço")
    .replaceAll("{cobranca}", charge.reference ?? charge.id)
    .replaceAll("{periodo}", `${month}/${year}`)
    .replace(/\s+/g, " ")
    .trim();
  return (text || "Serviço").slice(0, 2000);
}

/**
 * Date of the charge's invoice in Brasília (#381): the invoice's own date, or the payment date of
 * a checkout and of an event recorded before the invoice date was read.
 */
export const invoiceDateOf = (charge: StripeCharge) =>
  hojeBrasilia(new Date(charge.invoicedAt ?? charge.paidAt));

/**
 * Issuance request for a paid charge, or what keeps it from one. `municipalityCode` is the IBGE
 * code the caller found for the customer's city and state (domestic only). `taker`, when a person
 * completed the data in the console, replaces what came from Stripe. `invoiceDate`, when the
 * profile's exchange rule takes the invoice date, goes with an export only.
 */
export function planIssuance(args: {
  config: StripeConnectionConfig;
  charge: StripeCharge;
  municipalityCode?: string;
  taker?: IssuanceInput["taker"];
  invoiceDate?: string;
}): IssuancePlan {
  const { config, charge } = args;
  const c = charge.customer;
  const market = args.taker
    ? args.taker.kind === "national"
      ? "domestic"
      : "export"
    : marketOf(config, c);
  if (market === "OUT_OF_MARKET") return { kind: "ignored", code: "OUT_OF_MARKET" };
  if (market === "COUNTRY_MISSING")
    return { kind: "pending", market: "export", missing: ["country"] };
  const activityCode =
    market === "domestic" ? config.domesticActivityCode : config.exportActivityCode;
  if (!activityCode) return { kind: "failed", code: "STRIPE_ACTIVITY_MISSING" };
  if (
    market === "domestic"
      ? charge.currency !== "BRL"
      : !(FOREIGN_CURRENCIES as readonly string[]).includes(charge.currency)
  )
    return { kind: "failed", code: "STRIPE_CURRENCY_UNSUPPORTED" };
  let taker = args.taker;
  if (!taker) {
    const missing: string[] = [];
    if (!c.name) missing.push("name");
    if (!c.line1) missing.push("street");
    if (!c.postalCode) missing.push("postalCode");
    const { street, number } = splitStreet(c.line1 ?? "", "S/N");
    if (market === "domestic") {
      const document = c.taxIds.find((t) => t.type === "br_cpf" || t.type === "br_cnpj");
      if (!document) missing.push("document");
      if (!args.municipalityCode) missing.push("municipality");
      if (missing.length) return { kind: "pending", market, missing };
      taker = {
        kind: "national",
        // Stripe keeps the tax id as typed; the issuance takes it without mask and in upper case.
        document: takerDocumentOf(document!.value),
        name: c.name!,
        ...(c.email ? { email: c.email } : {}),
        address: {
          municipalityCode: args.municipalityCode!,
          postalCode: c.postalCode!,
          street,
          number,
          district: (c.line2 ?? "Não informado").slice(0, 60),
        },
      };
    } else {
      if (!c.country) missing.push("country");
      if (!c.city) missing.push("city");
      const nif = c.taxIds.find((t) => !t.type.startsWith("br_"))?.value;
      if (!nif && config.foreignWithoutNif === "hold") missing.push("nif");
      // Line 2 abroad is the unit, suite or floor (#744): the complement (`xCpl`, up to 156),
      // never the district. An address abroad has no district field, so `xBairro` takes the
      // default the XSD accepts. Longer than `xCpl` takes, a person shortens it: never cut.
      const complement = c.line2?.replace(/\s+/g, " ").trim();
      if (complement && complement.length > TAKER_COMPLEMENT_MAX) missing.push("complement");
      if (missing.length) return { kind: "pending", market, missing };
      taker = {
        kind: "foreign",
        ...(nif ? { nif } : { nifAbsence: 2 as const }),
        name: c.name!,
        ...(c.email ? { email: c.email } : {}),
        address: {
          country: c.country!,
          city: c.city!,
          postalCode: c.postalCode!.slice(0, 11),
          state: (c.state ?? "N/A").slice(0, 60),
          street,
          number,
          ...(complement ? { complement } : {}),
          district: FOREIGN_DISTRICT_DEFAULT,
        },
      };
    }
  }
  const competence = hojeBrasilia(new Date(charge.paidAt)).slice(0, 7);
  return {
    kind: "ready",
    input: {
      activityCode,
      competence,
      ...(market === "export" && args.invoiceDate ? { invoiceDate: args.invoiceDate } : {}),
      market,
      taker,
      description: describe(config.description, charge, competence),
      amount: { currency: charge.currency, value: charge.amount },
      ...(market === "domestic" && config.issRate ? { issRate: config.issRate } : {}),
      issWithheld: false,
    },
  };
}
