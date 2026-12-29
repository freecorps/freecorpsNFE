import { defineTable } from "convex/server";
import { v } from "convex/values";
import { paidTier } from "./planCatalog";

/** What the last reconciliation read from the Stripe subscription, never what the browser said. */
export const billingSubscription = v.object({
  id: v.string(),
  status: v.string(),
  /** Tier of the recurring price, monthly or yearly; `null` when it is not a verified price. */
  tier: v.union(paidTier, v.null()),
  cancelAtPeriodEnd: v.boolean(),
  /** End of the period already invoiced, in ms: the next renewal when it renews. */
  periodEnd: v.union(v.number(), v.null()),
  /** At an annual price, verified or not: its price never moves to a monthly one. */
  annual: v.optional(v.literal(true)),
});
export const billingOpenInvoice = v.object({
  id: v.string(),
  amountDueCents: v.number(),
  url: v.union(v.string(), v.null()),
  /**
   * The refused renewal of a monthly or of an annual (`unpaidRenewal`): voided once the
   * subscription that replaces theirs is paid (#1414, #1437).
   */
  monthly: v.optional(v.literal(true)),
  annual: v.optional(v.literal(true)),
  /** It was, and Stripe has not confirmed the void yet: paying it would buy nothing. */
  replaced: v.optional(v.literal(true)),
});
/**
 * The renewal of the period that began, which Stripe has not tried to charge yet and will, even with
 * the renewal cancelled since (#1415). `current`: of the subscription in the account.
 */
export const billingPendingRenewal = v.object({
  /** Absent on a row no conference rewrote since it was added. */
  id: v.optional(v.string()),
  amountDueCents: v.number(),
  current: v.boolean(),
  /** As in `billingOpenInvoice`: it is being cancelled before the charge. */
  replaced: v.optional(v.literal(true)),
});
/**
 * A closure by Freecorps waiting for Stripe to say whether something was paid
 * (`awaitUnreadPayment`): since when, which starts the limit, and the last conference, asked past
 * it. `readable`: the key of then could read this row at Stripe.
 */
export const closureWait = v.object({
  since: v.number(),
  last: v.optional(v.object({ at: v.number(), readable: v.boolean() })),
});
export const checkoutKind = v.union(v.literal("start"), v.literal("upgrade"));
/**
 * Legacy, read by nothing since slice 2b of ADR 0012: the admission an annual start anchored on
 * the next 1st recorded when its session completed. `reserved`: the stock of the tier was held
 * from then. `refused`: the denial `code`, with `stop` following the cancellation of the
 * subscription and `resolvedBy` the person who settled it. The annual is now charged at the
 * signing and reserves when its first invoice is granted, as the monthly.
 */
const annualAdmission = v.union(
  v.object({ state: v.literal("reserved"), at: v.number() }),
  v.object({
    state: v.literal("refused"),
    code: v.string(),
    at: v.number(),
    stop: v.union(v.literal("pending"), v.literal("done"), v.literal("failed")),
    resolvedBy: v.optional(v.string()),
  }),
);
export const grantState = v.union(v.literal("applied"), v.literal("skipped"), v.literal("blocked"));
export const billingEventState = v.union(
  v.literal("received"),
  v.literal("processed"),
  v.literal("ignored"),
  v.literal("failed"),
);

/** Card subscriptions through Stripe (#556). */
export const billingTables = {
  /** One Stripe customer per organization; the customer id is the only link Stripe sends back. */
  billingAccounts: defineTable({
    organizationId: v.id("organizations"),
    customerId: v.string(),
    livemode: v.boolean(),
    /**
     * Tier the next renewal must charge, decided by the server (start, upgrade or downgrade). It
     * is what Stripe will charge only once `subscription.tier` shows the same (#1250).
     */
    renewalTier: v.optional(paidTier),
    subscription: v.optional(billingSubscription),
    openInvoice: v.optional(billingOpenInvoice),
    /**
     * What the renewal charged, once Stripe said it is void beside the subscription that replaced
     * its own (#1414). Only for the screen: it goes when no annual is in force or, replaced by a
     * monthly, at the end of the month that did (`voidedRenewalUntil`).
     */
    voidedRenewalCents: v.optional(v.number()),
    voidedRenewalUntil: v.optional(v.number()),
    pendingRenewal: v.optional(billingPendingRenewal),
    /**
     * Legacy, written before #600: the marks of the last conference now live in
     * `billingConferences`, so a conference that changes nothing leaves this row alone. Still read
     * as a floor until the next change rewrites the row without them.
     */
    syncedAt: v.optional(v.number()),
    readAt: v.optional(v.number()),
    syncError: v.optional(v.string()),
    /**
     * A conference with Stripe that failed and is tried again (`billing:retrySync`): the last
     * code, how many failed in a row, since when and when the next one runs. A successful
     * conference drops it.
     */
    syncRetry: v.optional(
      v.object({ code: v.string(), attempts: v.number(), since: v.number(), nextAt: v.number() }),
    ),
    /**
     * When "Retomar renovação" was last sent to Stripe, until the answer was read (#1249): the
     * subscription may renew again before `subscription` says so, so no Checkout of another one
     * opens meanwhile. Unanswered, a conference begun after `RESUME_TTL` drops it.
     */
    resumingAt: v.optional(v.number()),
    /** Set while the invoices are unread (#1311); the next conference recorded drops it. */
    closureWait: v.optional(closureWait),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organizationId_and_livemode", ["organizationId", "livemode"])
    .index("by_customerId", ["customerId"])
    // The conferences that keep failing, of any organization (`billing:conferenceFailures`).
    .index("by_syncRetry_since", ["syncRetry.since"]),
  /**
   * The marks of the last conference of one account (#600), apart from it: every conference
   * writes here, and `billingAccounts` is written only when what Stripe says changed, so the
   * mutations that read the account (events, Checkout, retries) do not collide with a conference
   * that confirmed the same state. Conferences of the same account still serialize here.
   */
  billingConferences: defineTable({
    accountId: v.id("billingAccounts"),
    organizationId: v.id("organizations"),
    /**
     * When the last conference began reading the subscriptions and invoices, after the Checkout
     * sessions (#1219); an older read that ends later is stale (#401).
     */
    readAt: v.number(),
    /** When the last conference was recorded: "Última conferência com o Stripe". */
    syncedAt: v.number(),
    /**
     * The invoices a conference read and could not settle yet (#1318): still payable,
     * or paid and not weighed. The next ones read each by its id, however many newer ones Stripe
     * lists before it. Absent until a conference has read the whole history once.
     */
    unsettledInvoices: v.optional(v.array(v.string())),
  })
    .index("by_accountId", ["accountId"])
    .index("by_organizationId", ["organizationId"]),
  /** A server-priced Checkout Session. Its return URL proves nothing; the paid invoice does. */
  billingCheckouts: defineTable({
    organizationId: v.id("organizations"),
    key: v.string(),
    kind: checkoutKind,
    tier: paidTier,
    /**
     * The canonical key (ADR 0012) of the period an upgrade raises: the monthly plan's quota
     * period or the term month. A start has none, monthly since slice 2a and annual since slice
     * 2b: it begins when it is paid. Rows before them hold the civil month, `AAAA-MM`.
     */
    period: v.optional(v.string()),
    grantCents: v.number(),
    /** An annual Checkout (ADR 0010, decision 9): a term start or its upgrade. */
    cycle: v.optional(v.literal("annual")),
    state: v.union(
      v.literal("creating"),
      v.literal("open"),
      v.literal("complete"),
      v.literal("expired"),
    ),
    sessionId: v.optional(v.string()),
    url: v.optional(v.string()),
    /**
     * An `expired` row whose session Stripe has not confirmed closed, so it may still be paid:
     * `pending` while `billing:expireCheckout` retries, `failed` once it gave up (#1203). Absent
     * once Stripe answered or the session ran out by itself (`expiresAt`).
     */
    expiry: v.optional(v.union(v.literal("pending"), v.literal("failed"))),
    /** Set while the session is past its expiry and unread (#1269). */
    closureWait: v.optional(closureWait),
    /**
     * Legacy, written before slice 2b of ADR 0012: the subscription a completed annual start
     * anchored on the next 1st created, and its admission (`annualAdmission`).
     */
    subscriptionId: v.optional(v.string()),
    admission: v.optional(annualAdmission),
    expiresAt: v.number(),
    requestedBy: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organizationId_and_key", ["organizationId", "key"])
    .index("by_organizationId_and_state", ["organizationId", "state"])
    .index("by_expiry_and_organizationId", ["expiry", "organizationId"])
    .index("by_sessionId", ["sessionId"]),
  /** Each paid invoice is weighed once: applied to the plan, skipped (covered) or blocked. */
  billingGrants: defineTable({
    organizationId: v.id("organizations"),
    invoiceId: v.string(),
    tier: v.union(paidTier, v.null()),
    /**
     * The canonical key (ADR 0012) of the period bought: the start of a card month, which is an
     * anniversary of its subscription's anchor since slice 2a, the period an upgrade raised, or a
     * term's start, an anniversary of that anchor since slice 2b. Null when the invoice bought
     * nothing.
     */
    period: v.union(v.string(), v.null()),
    amountCents: v.number(),
    state: grantState,
    code: v.optional(v.string()),
    planVersion: v.optional(v.number()),
    /** The annual term an applied annual invoice created or raised; `period` is then its start. */
    termId: v.optional(v.id("platformPlanTerms")),
    /** Operator who settled a blocked grant (refund, manual plan), outside the platform. */
    resolvedBy: v.optional(v.string()),
    /**
     * A blocked first invoice of an annual subscription (slice 2b of ADR 0012): the year was
     * charged but bought no term, so the subscription is cancelled before it charges again
     * (`billing:stopBlockedAnnual`). `failed` once the retries ran out, for a person.
     */
    subscriptionStop: v.optional(
      v.object({
        subscriptionId: v.string(),
        state: v.union(v.literal("pending"), v.literal("done"), v.literal("failed")),
        /** When the retries last ran out; absent in the ones from before #1523. */
        failedAt: v.optional(v.number()),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_invoiceId", ["invoiceId"])
    // The payments nobody settled, of any organization (`operatorSummary:heldPayments`, #1312).
    // `needsPerson` has two kinds, each oldest first in its own index.
    .index("by_state_and_resolvedBy", ["state", "resolvedBy"])
    .index("by_code_and_resolvedBy", ["code", "resolvedBy"])
    // The same two kinds in one organization, and its subscriptions still to stop (`billing:overview`).
    .index("by_organizationId_and_state_and_resolvedBy", ["organizationId", "state", "resolvedBy"])
    .index("by_organizationId_and_code_and_resolvedBy", ["organizationId", "code", "resolvedBy"])
    .index("by_organizationId_and_subscriptionStop_state", [
      "organizationId",
      "subscriptionStop.state",
    ])
    // The ones of any organization that could not be stopped (`billing:subscriptionStopFailures`).
    .index("by_subscriptionStop_state", ["subscriptionStop.state"])
    // The grant that wrote the plan row in force (`paidByCard`).
    .index("by_organizationId_and_state_and_planVersion", [
      "organizationId",
      "state",
      "planVersion",
    ])
    .index("by_organizationId", ["organizationId"]),
  /**
   * The running chain of the daily reminder of held payments and of charges Stripe did not let
   * stop (`billing:remindHeldPayments`, #1432, #1523): at most one row, gone when nothing waits. Only the job carrying `dueAt` acts.
   */
  billingReminders: defineTable({ dueAt: v.number() }),
  /** Authenticated Stripe events, deduplicated by id. `review` waits for a person (refund, dispute). */
  billingEvents: defineTable({
    stripeEventId: v.string(),
    type: v.string(),
    livemode: v.boolean(),
    objectId: v.string(),
    customerId: v.optional(v.string()),
    chargeId: v.optional(v.string()),
    amountCents: v.optional(v.number()),
    organizationId: v.optional(v.id("organizations")),
    state: billingEventState,
    code: v.optional(v.string()),
    /** Why the last processing failed; `failed` keeps it once the attempts ran out. */
    error: v.optional(v.string()),
    review: v.boolean(),
    resolvedBy: v.optional(v.string()),
    attempts: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_stripeEventId", ["stripeEventId"])
    .index("by_customerId_and_createdAt", ["customerId", "createdAt"])
    .index("by_organizationId_and_review", ["organizationId", "review"])
    .index("by_organizationId_and_state", ["organizationId", "state"])
    // The failed ones a conference settles (`billing:syncSucceeded`): its mode, up to its read.
    .index("by_organizationId_and_livemode_and_state_and_updatedAt", [
      "organizationId",
      "livemode",
      "state",
      "updatedAt",
    ])
    .index("by_state", ["state"]),
};
