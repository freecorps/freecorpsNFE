import { defineTable } from "convex/server";
import { v } from "convex/values";
import { scopeFields } from "./operationValues";
import { issuanceTaker } from "./issuanceValues";
import {
  stripeCharge,
  stripeConnectionConfig,
  stripeEventState,
  stripeMoney,
  stripeRefundAction,
  stripeRefundPolicy,
  stripeReversal,
} from "./stripeValues";

export const stripeTables = {
  /**
   * One Stripe webhook endpoint of a project, for one company and environment (ADR 0006). The
   * epochs pin the grant in force when it was created or last saved: a revoked grant or project
   * stops it, and a new grant does not bring it back until someone with access saves it again.
   */
  stripeConnections: defineTable({
    ...scopeFields,
    name: v.string(),
    active: v.boolean(),
    /**
     * Since when it waits for a person to confirm it, after its company was reactivated (#1040) or
     * its real issuance was released again (#1355).
     * It stays `active`: refunds count and what it accepted ends (in production, by
     * `productionTransportAllowed`), but no new charge is issued (`awaitsConfirmation`). Only saving the connection clears it.
     */
    awaitingConfirmationAt: v.optional(v.number()),
    /** Why it waits; absent, its company was reactivated. */
    awaitingConfirmationCause: v.optional(v.literal("release")),
    config: stripeConnectionConfig,
    paidFrom: v.optional(v.number()),
    nifGrants: v.optional(v.record(v.string(), v.string())),
    endpointRevision: v.optional(v.string()),
    /** `whsec_…` of the Stripe endpoint, encrypted (context `stripe:{id}`); empty until set. */
    secret: v.string(),
    secretSetAt: v.optional(v.number()),
    projectEpoch: v.number(),
    grantEpoch: v.number(),
    lastEventAt: v.optional(v.number()),
    lastFailureAt: v.optional(v.number()),
    lastFailureCode: v.optional(v.string()),
    /** First `invoice_payment.paid` received: the endpoint links invoices to their payments. */
    paymentLinkAt: v.optional(v.number()),
    /** First invoice recorded with no PaymentIntent before any link: the endpoint may lack it. */
    unlinkedInvoiceAt: v.optional(v.number()),
    version: v.number(),
    createdBy: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    // The project's list, by creation: the next index would order it by company.
    .index("by_projectId", ["projectId"])
    .index("by_projectId_and_companyId_and_environment", ["projectId", "companyId", "environment"])
    .index("by_companyId_and_environment", ["companyId", "environment"]),
  /**
   * One row per Stripe event received with a valid signature, deduplicated by the Stripe event id.
   * Holds what Stripe said about the customer (personal data: retention `closure`).
   */
  stripeEvents: defineTable({
    ...scopeFields,
    connectionId: v.id("stripeConnections"),
    stripeEventId: v.string(),
    nifGrant: v.optional(v.string()),
    type: v.string(),
    livemode: v.boolean(),
    state: stripeEventState,
    /** Why it was ignored or failed, or what the refund did; a code, never free text. */
    code: v.optional(v.string()),
    charge: v.optional(stripeCharge),
    /** `in_…`/`cs_…` of the charge, also on the refund rows once matched. */
    chargeId: v.optional(v.string()),
    paymentIntentId: v.optional(v.string()),
    reversal: v.optional(stripeReversal),
    /** On the link row of an `invoice_payment.paid`: what the payment paid of the invoice (#1349). */
    linkPaid: v.optional(stripeMoney),
    /**
     * On a reversal that did not settle its invoice yet (waiting for the link, or for the invoice's
     * other payments): what the connection could do when it arrived, `notify` if the cancellation
     * would have been refused then. What settles it later goes by this, not by the policy of then
     * (#1347). Absent on rows recorded before, which at most suggest the cancellation.
     */
    refundPolicy: v.optional(stripeRefundPolicy),
    /** Fields still missing for an issuance (`pending_data`). */
    missing: v.optional(v.array(v.string())),
    /** Taker completed by a person in the console; wins over what Stripe sent. */
    taker: v.optional(issuanceTaker),
    completedBy: v.optional(v.string()),
    /**
     * Person who released a charge the connection's scope could not tell apart (#745): mixed
     * products, lines left out, or a checkout with no lines. Without it, such a charge never issues.
     */
    scopeConfirmedBy: v.optional(v.string()),
    issuanceId: v.optional(v.id("issuances")),
    /**
     * New issuance after a rejected one: the idempotency key becomes `stripe:{id}:{attempt}`,
     * because a rejection spent the DPS number and the corrected request differs.
     */
    attempt: v.optional(v.number()),
    /**
     * On the charge row: what a full refund or lost dispute did to its NFS-e (`waiting`: automatic
     * cancellation of an issuance still processing). On the refund row, only `failed`.
     */
    refundAction: v.optional(stripeRefundAction),
    refundEventId: v.optional(v.id("stripeEvents")),
    receivedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_connectionId_and_stripeEventId", ["connectionId", "stripeEventId"])
    .index("by_connectionId_and_chargeId", ["connectionId", "chargeId"])
    // A payment's rows by state, and its full reversals: each partial refund adds a row without
    // bound, so no read of the payment may depend on a window of its rows (#1007).
    .index("by_connectionId_and_paymentIntentId_and_state_and_reversal_total", [
      "connectionId",
      "paymentIntentId",
      "state",
      "reversal.total",
    ])
    // The payment's NFS-e in any connection of the company and environment, whatever their number
    // (#1014): by its id, its PaymentIntent, or the invoice a checkout session created (#811).
    .index("by_companyId_and_environment_and_chargeId_and_state", [
      "companyId",
      "environment",
      "chargeId",
      "state",
    ])
    .index("by_companyId_and_environment_and_paymentIntentId_and_state", [
      "companyId",
      "environment",
      "paymentIntentId",
      "state",
    ])
    .index("by_companyId_and_environment_and_charge_invoiceId_and_state", [
      "companyId",
      "environment",
      "charge.invoiceId",
      "state",
    ])
    .index("by_connectionId_and_receivedAt", ["connectionId", "receivedAt"])
    .index("by_connectionId_and_state_and_receivedAt", ["connectionId", "state", "receivedAt"])
    .index("by_issuanceId", ["issuanceId"])
    .index("by_organizationId", ["organizationId"]),
};
