import { v, type Infer } from "convex/values";
import { cancellationState, rejectionItem } from "./issuanceValues";

/**
 * Stripe connection (ADR 0006): a project's Stripe webhook endpoint that turns paid charges into
 * NFS-e issuances of one company and environment. The connection is the third source of an
 * operation, beside API keys and console members; its authority is the project's grant.
 */
export const STRIPE_EVENT_TYPES = [
  "invoice.paid",
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "charge.refunded",
  "charge.dispute.closed",
  // Since API 2025-03-31 `invoice.paid` no longer names the PaymentIntent; this event links them.
  "invoice_payment.paid",
] as const;
export type StripeEventType = (typeof STRIPE_EVENT_TYPES)[number];
export const MAX_CONNECTIONS = 5;
/** Stripe's own limit is 1 MB per event body; nothing a paid charge carries comes close. */
export const MAX_EVENT_BYTES = 1_000_000;
/** Seconds a `Stripe-Signature` timestamp may differ from now (Stripe's default tolerance). */
export const SIGNATURE_TOLERANCE_S = 300;
/** Products a connection may name in its scope (#745). */
export const MAX_SCOPE_PRODUCTS = 50;
export const DEFAULT_DESCRIPTION = "{itens} — cobrança {cobranca}, competência {periodo}";

/** First `max` UTF-16 units; an emoji on the edge goes whole, since half of it is invalid in XML. */
export const cutText = (text: string, max: number) =>
  text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

/**
 * Fills the template of `xDescServ`, for the issuance and for the console's preview. One pass, with
 * a function: the charge's text goes in as it is, never read as a template or a `$` pattern (#1354).
 */
export function fillDescription(
  template: string,
  values: Record<"itens" | "cobranca" | "periodo", string>,
) {
  const text = template
    .replace(/\{(itens|cobranca|periodo)\}/g, (_, name: keyof typeof values) => values[name])
    .replace(/\s+/g, " ")
    .trim();
  return cutText(text || "Serviço", 2000);
}

/** Who the software sells to. `both`: the country of the customer's address decides. */
export const stripeMarket = v.union(v.literal("domestic"), v.literal("export"), v.literal("both"));
/** Full refund or lost dispute of a charge that became an NFS-e. */
export const stripeRefundPolicy = v.union(v.literal("notify"), v.literal("cancel"));
/** Foreign customer without a tax id: hold for a person, or issue with `nifAbsence` 2. */
export const stripeForeignWithoutNif = v.union(v.literal("hold"), v.literal("not_required"));

export const stripeConnectionConfig = v.object({
  market: stripeMarket,
  /** `code` of an activity of the NFS-e profile, per market the connection sells to. */
  domesticActivityCode: v.optional(v.string()),
  exportActivityCode: v.optional(v.string()),
  /**
   * Text of `xDescServ`. Placeholders: `{itens}` (descriptions of the invoice lines),
   * `{cobranca}` (invoice number or Stripe id) and `{periodo}` (competence, MM/AAAA).
   */
  description: v.string(),
  /** ISS rate for domestic notes of a company outside the Simples; never sent on export. */
  issRate: v.optional(v.string()),
  invoices: v.boolean(),
  checkouts: v.boolean(),
  subscriptionsOnly: v.optional(v.literal(true)),
  foreignWithoutNif: stripeForeignWithoutNif,
  nifExceptions: v.optional(v.array(v.string())),
  refundPolicy: stripeRefundPolicy,
  /**
   * Scope of a Stripe account shared by more than one application (#745): the `prod_…` ids whose
   * charges belong to this connection. Absent, every paid charge does, as before the scope existed.
   */
  products: v.optional(v.array(v.string())),
});
export type StripeConnectionConfig = Infer<typeof stripeConnectionConfig>;

export const stripeEventState = v.union(
  v.literal("queued"),
  v.literal("issued"),
  v.literal("pending_data"),
  v.literal("ignored"),
  v.literal("failed"),
  v.literal("refund"),
);
type EventState = Infer<typeof stripeEventState>;
const transitions: Record<EventState | "initial", readonly EventState[]> = {
  initial: ["queued", "ignored", "failed", "refund"],
  queued: ["issued", "pending_data", "ignored", "failed"],
  pending_data: ["queued", "ignored"],
  failed: ["queued", "ignored"],
  issued: ["queued"], // `releaseOf` confere a rejeição da NFS-e antes de reenfileirar.
  ignored: [],
  refund: [],
};

export function nextStripeState(from: EventState | "initial", to: EventState) {
  if (!transitions[from].includes(to))
    throw new Error(`Transição inválida do evento Stripe: ${from} → ${to}`);
  return to;
}

/** What happened to an issued charge after a full refund or lost dispute. */
export const stripeRefundAction = v.union(
  v.literal("suggested"),
  v.literal("waiting"),
  v.literal("requested"),
  v.literal("failed"),
);

/**
 * The NFS-e's last cancellation, as an event row shows it. `sent`: it may have reached the tax
 * authority, the only proof either way. `operation`, only while in progress: `uncertain` as the
 * operation keeps it, which may be on with nothing sent; `byIntegration` when the connection asked,
 * which people cannot resume in the console (`requireConsoleRecord`).
 */
export const stripeCancellation = v.object({
  state: cancellationState,
  sent: v.boolean(),
  operation: v.union(
    v.object({
      id: v.id("operations"),
      state: v.string(),
      uncertain: v.boolean(),
      byIntegration: v.boolean(),
    }),
    v.null(),
  ),
  code: v.union(v.string(), v.null()),
  rejections: v.array(rejectionItem),
});
export type StripeCancellation = Infer<typeof stripeCancellation>;

export const stripeTaxId = v.object({ type: v.string(), value: v.string() });
/** Customer as Stripe saw it at payment time. Every field is optional on the Stripe side. */
export const stripeCustomer = v.object({
  name: v.optional(v.string()),
  email: v.optional(v.string()),
  country: v.optional(v.string()),
  state: v.optional(v.string()),
  city: v.optional(v.string()),
  postalCode: v.optional(v.string()),
  line1: v.optional(v.string()),
  line2: v.optional(v.string()),
  taxIds: v.array(stripeTaxId),
});
export type StripeCustomer = Infer<typeof stripeCustomer>;
/** A paid charge, normalized from `invoice.paid` or a paid Checkout Session. */
export const stripeCharge = v.object({
  kind: v.union(v.literal("invoice"), v.literal("checkout")),
  subscription: v.optional(v.literal(true)),
  /** `in_…` or `cs_…`: the idempotency of the issuance. */
  id: v.string(),
  /** Invoice number shown to the customer, when Stripe gave one. */
  reference: v.optional(v.string()),
  paymentIntentId: v.optional(v.string()),
  /**
   * Checkout only: the session also creates an invoice (`invoice_creation`), so the same payment
   * arrives again as `invoice.paid`.
   */
  invoiced: v.optional(v.literal(true)),
  /**
   * Checkout only: the `in_…` the session created, when the event names it. Another connection
   * that issues invoices finds this payment by it, even before the invoice names its PaymentIntent.
   */
  invoiceId: v.optional(v.string()),
  /** ISO 4217, upper case. */
  currency: v.string(),
  /** Exact decimal text in the currency's unit, from Stripe's minor units (#397). */
  amount: v.string(),
  paidAt: v.number(),
  /**
   * Invoice only: the invoice's date, as its PDF prints it (`effective_at`, else `finalized_at`,
   * else `created`), in ms. The export whose exchange rule takes the invoice date converts by it
   * (#381); a checkout, and an event recorded before, take the payment date.
   */
  invoicedAt: v.optional(v.number()),
  items: v.array(v.string()),
  /**
   * Invoice only: the distinct `prod_…` of its lines, checked against the connection's scope
   * (#745). `productsIncomplete` when a line names no product or the event left lines out
   * (`has_more`): the scope cannot tell the charge apart. Absent on checkouts, whose event carries
   * no lines, and on events recorded before.
   */
  products: v.optional(v.array(v.string())),
  productsIncomplete: v.optional(v.literal(true)),
  customer: stripeCustomer,
});
export type StripeCharge = Infer<typeof stripeCharge>;
/** Exact decimal text in the currency's unit and its ISO 4217 code in upper case. */
export const stripeMoney = v.object({ amount: v.string(), currency: v.string() });
/** Full refund or lost dispute, keyed by the payment intent of the charge. */
export const stripeReversal = v.object({
  kind: v.union(v.literal("refund"), v.literal("dispute")),
  /** `ch_…` or `dp_…`. */
  id: v.string(),
  paymentIntentId: v.optional(v.string()),
  /**
   * False on a partial refund, a dispute not lost or a lost dispute of part of the charge:
   * recorded, never cancelled.
   */
  total: v.boolean(),
  /**
   * What was refunded or disputed, exact decimal text in the currency's unit, and its ISO 4217 code
   * in upper case. It settles the charge only when, with the other payments of the invoice, it
   * covers the whole amount (#392, #1349). Absent on reversals recorded before.
   */
  amount: v.optional(v.string()),
  currency: v.optional(v.string()),
});
export type StripeReversal = Infer<typeof stripeReversal>;

export const connectionView = v.object({
  id: v.id("stripeConnections"),
  projectId: v.id("projects"),
  companyId: v.id("companies"),
  environment: v.union(v.literal("sandbox"), v.literal("production")),
  name: v.string(),
  active: v.boolean(),
  config: stripeConnectionConfig,
  paidFrom: v.optional(v.number()),
  secretSet: v.boolean(),
  secretSetAt: v.union(v.number(), v.null()),
  /** Changes with every secret: replacing it names the one the person saw. */
  secretRevision: v.union(v.string(), v.null()),
  lastEventAt: v.union(v.number(), v.null()),
  lastFailureAt: v.union(v.number(), v.null()),
  lastFailureCode: v.union(v.string(), v.null()),
  paymentLinkMissing: v.boolean(),
  version: v.number(),
  createdAt: v.number(),
});
