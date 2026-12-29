import { v, type Infer, type ObjectType } from "convex/values";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  query,
  type ActionCtx,
  type MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requirePlatformEnvironment } from "./environment";
import {
  deny,
  limitOrganizationAction,
  requireManager,
  requireMembership,
} from "./lib/organizationAccess";
import { PLATFORM_PLANS, isCatalogTier, paidTier } from "./lib/planCatalog";
import {
  allocateOffer,
  annualEnabled,
  annualOn,
  markTermRenewalStop,
  planSettings,
} from "./lib/planCore";
import {
  rescindedSubscription,
  subscriptionHasTerm,
  termsEnd,
  termMonth,
  termTierAt,
  termUpgradeCents,
  termsInForce,
  upgradableTerm,
} from "./lib/planTerms";
import { assertPlanChangeable } from "./lib/coldArchiveCore";
import { closureOf } from "./lib/organizationClosure";
import { recordPlatformError } from "./lib/platformErrorReport";
import { planFor } from "./lib/usageCore";
import { nextMark, planEnded } from "./lib/usageValues";
import { periodKey, quotaPeriod } from "./lib/quotaPeriod";
import {
  billingOpenInvoice,
  billingPendingRenewal,
  billingSubscription,
  checkoutKind,
} from "./lib/billingSchema";
import {
  ANNUAL_CYCLE,
  ANNUAL_PRICE_LOOKUP_KEYS,
  ENDED_STATUSES,
  PRICE_LOOKUP_KEYS,
  StripeApiError,
  billingConfig,
  invoiceFacts,
  pricedTier,
  readAnnualPrices,
  readCatalogPrices,
  readInvoice,
  readInvoices,
  readPortalSession,
  readSubscriptions,
  chargeableRenewal,
  refusedCharge,
  stripeApi,
  subscriptionFacts,
  unpaidRenewal,
  untriedRenewal,
  type AnnualPrices,
  type BillingConfig,
  type CatalogPrices,
  type InvoiceFacts,
  type Json,
  type Params,
  list,
  obj,
  ref,
} from "./lib/billingStripe";
import {
  CREATING_TTL,
  PERIOD_CLOSING_MARGIN,
  RESUME_TTL,
  UPGRADE_SWITCH_MARGIN,
  invoiceWeighed,
  heldPayments,
  LONGEST_MONTH,
  paymentHeld,
  settledWithoutPlan,
  unexpiredLink,
  unsettledAfter,
  needsPerson,
  accountOf,
  applyInvoice,
  armReminder,
  closeStaleCreations,
  conferenceOf,
  nextReminder,
  openCheckout,
  overdueCheckouts,
  readableSession,
  PROCESSING_TTL,
  checkoutEndsAt,
  paidByCard,
  pendingGrants,
  periodStart,
  renews,
  replacedRenewals,
} from "./lib/billingCore";

/**
 * Card subscriptions of the platform plans through Stripe (#556), the only way to buy a paid
 * plan. The console only states an intention; the server prices it, Stripe charges it and
 * the plan moves only when a paid invoice is read back from the Stripe API.
 */
const scope = { organizationId: v.id("organizations") };
const config = () => billingConfig(requirePlatformEnvironment().installation);
function requireConfig() {
  const value = config();
  if (!value) return deny("BILLING_DISABLED");
  return value;
}
/** Who asks comes first: no session, no membership or no manager role is refused before anything
 * about the billing configuration is revealed. Each prepare mutation checks the role again. */
async function managerConfig(ctx: ActionCtx, organizationId: Id<"organizations">) {
  await ctx.runQuery(internal.billing.authorize, { organizationId });
  return requireConfig();
}
export const authorize = internalQuery({
  args: scope,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { membership } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    requireManager(membership);
    return null;
  },
});
/** Stripe refusals and timeouts reach the console as one code; the detail stays in the logs. */
async function stripe<T>(work: () => Promise<T>, code = "BILLING_UNAVAILABLE"): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StripeApiError) {
      console.error("billing.stripe", error.message);
      return deny(code);
    }
    throw error;
  }
}
/** The monthly prices, required, and the yearly ones, optional, in one read. */
async function catalogPrices(
  cfg: BillingConfig,
): Promise<{ monthly: CatalogPrices; annual: AnnualPrices }> {
  const body = await stripeApi(cfg, "GET", "/v1/prices", {
    ...Object.fromEntries(
      [...Object.values(PRICE_LOOKUP_KEYS), ...Object.values(ANNUAL_PRICE_LOOKUP_KEYS)].map(
        (key, index) => [`lookup_keys[${index}]`, key],
      ),
    ),
    active: true,
    limit: 10,
  });
  const prices = readCatalogPrices(body, cfg.livemode);
  // A price changed in Stripe without the catalog: nothing is sold until a person fixes it.
  if (!prices) throw new StripeApiError(0, "PRICE_MISMATCH");
  return { monthly: prices, annual: readAnnualPrices(body, cfg.livemode) };
}

const reviewItem = v.object({
  /**
   * `term`: a rescinded card term whose subscription could not be cancelled. `grant` also carries
   * the stop of the subscription of a blocked first annual invoice: `SUBSCRIPTION_STOP_PENDING`
   * until it is cancelled, `SUBSCRIPTION_STOP_FAILED` once the retries ran out. `checkout`: a
   * closed Checkout whose session could not be expired and may still be paid (#1203).
   */
  source: v.union(v.literal("event"), v.literal("grant"), v.literal("term"), v.literal("checkout")),
  code: v.string(),
  amountCents: v.union(v.number(), v.null()),
  createdAt: v.number(),
});
/**
 * The card's billing. `asOf` is the console's clock: a query never reads the clock (#45). It only
 * shapes what the page shows and enables; the mutations decide. `changesAt` is the next instant
 * the answer changes by time alone, where the console asks again (#567).
 */
export const overview = query({
  args: { ...scope, asOf: v.number() },
  returns: v.object({
    card: v.boolean(),
    account: v.union(
      v.null(),
      v.object({
        renewalTier: v.union(paidTier, v.null()),
        subscription: v.union(billingSubscription, v.null()),
        openInvoice: v.union(billingOpenInvoice, v.null()),
        /** The renewal the subscription in force replaced, void at Stripe (#1414, #1437). */
        voidedRenewalCents: v.union(v.number(), v.null()),
        pendingRenewal: v.union(billingPendingRenewal, v.null()),
        syncedAt: v.union(v.number(), v.null()),
        syncError: v.union(v.string(), v.null()),
      }),
    ),
    checkout: v.union(
      v.null(),
      v.object({
        /** Names this Checkout to `abandonCheckout`. */
        id: v.id("billingCheckouts"),
        kind: checkoutKind,
        tier: paidTier,
        /** Both cycles charge `grantCents` when the customer pays (ADR 0012). */
        cycle: v.union(v.literal("monthly"), v.literal("annual")),
        /**
         * The canonical key of the period an upgrade raises (ADR 0012), for consoles published
         * before it; absent on a start, which begins when it is paid. Read `periodStartsAt`.
         */
        period: v.optional(v.string()),
        /**
         * When the period an upgrade raises starts: the monthly plan's quota period or the term
         * month. Null for a start, monthly or annual, which runs from the payment to the same day
         * and time a month or a year later.
         */
        periodStartsAt: v.union(v.number(), v.null()),
        grantCents: v.number(),
        url: v.union(v.string(), v.null()),
        expiresAt: v.number(),
      }),
    ),
    reviews: v.array(reviewItem),
    /** A payment received and not settled yet: `prepareCheckout` refuses another one (#1333). */
    paymentHeld: v.boolean(),
    /** The active subscription brings no plan: the team settled its payment without one (#1333). */
    settledWithoutPlan: v.boolean(),
    /**
     * Plan in force, so the card actions follow the same rules. `annual`: the plan row a term
     * granted, the access a rescinded term left included.
     */
    plan: v.union(
      v.null(),
      v.object({
        tier: v.string(),
        endsAt: v.union(v.number(), v.null()),
        annual: v.optional(v.literal(true)),
      }),
    ),
    /**
     * When the organization's plan starts, if after `asOf`: a payment granted in the minute the
     * console asked about. The console asks again at that instant (#528).
     */
    planStartsAt: v.union(v.number(), v.null()),
    /**
     * The plan catalog is on (`plans:overview`'s `enabled`). Off, the Checkout is refused with
     * `PLANS_DISABLED`, and the catalog's own notice is the one that tells it (#761).
     */
    catalog: v.boolean(),
    /** The annual switch (`annualEnabled`): the annual Checkout is on sale. */
    annualEnabled: v.boolean(),
    /**
     * The subscription in the account bought a term in force or scheduled. An annual one without
     * it has not been granted a term: its first charge is still being read, or it was blocked for
     * a person.
     */
    subscriptionTerm: v.boolean(),
    /**
     * A term in force or scheduled refuses the annual Checkout until the last one ends
     * (`termsEnd`, ADR 0012, one paid plan at a time): its own subscription renews a card term.
     */
    annualBlocked: v.boolean(),
    /**
     * The first instant after `asOf` at which this answer changes with no write: the plan's start
     * or end, the end of a term in force, the expiry of the open Checkout (#567).
     */
    changesAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    const { membership } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    requireManager(membership);
    let cfg: BillingConfig | null = null;
    try {
      cfg = config();
    } catch {
      // Misconfigured card billing reads as unavailable.
    }
    const now = args.asOf;
    const current = await planFor(ctx, args.organizationId);
    const plan =
      current && current.startsAt <= now && !planEnded(current, now)
        ? {
            tier: current.catalogTier ?? "custom",
            endsAt: current.endsAt,
            ...(current.termId ? { annual: true as const } : {}),
          }
        : null;
    const planStartsAt = current && current.startsAt > now ? current.startsAt : null;
    const settings = await planSettings(ctx);
    const catalog = settings?.enabled === true;
    const annualOnSale = annualOn(settings);
    // `termsEnd`: one paid plan at a time (ADR 0012), until the last term in force ends.
    const holding = await termsInForce(ctx, args.organizationId, now);
    const annualBlocked = holding.length > 0;
    const marks = [current?.startsAt, current?.endsAt, ...holding.map((term) => term.endsAt)];
    if (!cfg)
      return {
        card: false,
        account: null,
        checkout: null,
        reviews: [],
        paymentHeld: false,
        settledWithoutPlan: false,
        plan,
        planStartsAt,
        catalog,
        annualEnabled: annualOnSale,
        subscriptionTerm: false,
        annualBlocked,
        changesAt: nextMark(now, marks),
      };
    const account = await accountOf(ctx, args.organizationId, cfg.livemode);
    const subscriptionId = account?.subscription?.id;
    const subscriptionTerm =
      subscriptionId !== undefined &&
      holding.some((term) => term.stripeSubscriptionId === subscriptionId);
    const checkout = await openCheckout(ctx, args.organizationId, now);
    const events = await ctx.db
      .query("billingEvents")
      .withIndex("by_organizationId_and_review", (q) =>
        q.eq("organizationId", args.organizationId).eq("review", true),
      )
      .order("desc")
      .take(5);
    const awaiting = await paymentHeld(ctx, args.organizationId);
    // Every pending item is found by an index: a limit over all the rows would hide an old one
    // behind settled ones (#1252).
    const { held, stops } = await pendingGrants(ctx, args.organizationId);
    const unstopped = await ctx.db
      .query("platformPlanTerms")
      .withIndex("by_organizationId_and_rescission_renewalStopFailed_at", (q) =>
        q.eq("organizationId", args.organizationId).gte("rescission.renewalStopFailed.at", 0),
      )
      .order("desc")
      .take(20);
    const unexpired = await ctx.db
      .query("billingCheckouts")
      .withIndex("by_expiry_and_organizationId", (q) =>
        q.eq("expiry", "failed").eq("organizationId", args.organizationId),
      )
      .order("desc")
      .take(5);
    return {
      card: true,
      account: account
        ? {
            renewalTier: account.renewalTier ?? null,
            subscription: account.subscription ?? null,
            // A row no conference rewrote since `replaced` was added says it by the annual alone.
            openInvoice: account.openInvoice
              ? {
                  ...account.openInvoice,
                  ...(account.openInvoice.monthly && annualBlocked
                    ? { replaced: true as const }
                    : {}),
                }
              : null,
            voidedRenewalCents:
              account.voidedRenewalUntil === undefined
                ? annualBlocked
                  ? (account.voidedRenewalCents ?? null)
                  : null
                : account.voidedRenewalUntil > now
                  ? (account.voidedRenewalCents ?? null)
                  : null,
            pendingRenewal: account.pendingRenewal ?? null,
            syncedAt: (await conferenceOf(ctx, account)).syncedAt ?? null,
            syncError: account.syncError ?? null,
          }
        : null,
      checkout: checkout
        ? {
            id: checkout._id,
            kind: checkout.kind,
            tier: checkout.tier,
            cycle: checkout.cycle ?? ("monthly" as const),
            ...(checkout.period !== undefined ? { period: checkout.period } : {}),
            periodStartsAt: checkout.period === undefined ? null : periodStart(checkout.period),
            grantCents: checkout.grantCents,
            url: checkout.state === "open" ? (checkout.url ?? null) : null,
            expiresAt: checkout.expiresAt,
          }
        : null,
      reviews: [
        ...events.map((event) => ({
          source: "event" as const,
          code: event.code ?? event.type,
          amountCents: event.amountCents ?? null,
          createdAt: event.createdAt,
        })),
        ...held.map((grant) => ({
          source: "grant" as const,
          code: grant.code ?? "BLOCKED",
          amountCents: grant.amountCents,
          createdAt: grant.createdAt,
        })),
        // The subscription of a blocked first annual charge, until it is cancelled at Stripe.
        ...stops.map((grant) => ({
          source: "grant" as const,
          code:
            grant.subscriptionStop?.state === "failed"
              ? "SUBSCRIPTION_STOP_FAILED"
              : "SUBSCRIPTION_STOP_PENDING",
          amountCents: null,
          createdAt: grant.createdAt,
        })),
        // A term and its scheduled renewal, rescinded together, share one subscription to stop.
        ...unstopped.flatMap((term, index) => {
          const failed = term.rescission?.renewalStopFailed;
          const repeated = unstopped
            .slice(0, index)
            .some((prior) => prior.stripeSubscriptionId === term.stripeSubscriptionId);
          return failed && !repeated
            ? [
                {
                  source: "term" as const,
                  code: "SUBSCRIPTION_STOP_FAILED",
                  amountCents: null,
                  createdAt: failed.at,
                },
              ]
            : [];
        }),
        ...unexpired.map((row) => ({
          source: "checkout" as const,
          code: "CHECKOUT_EXPIRY_FAILED",
          amountCents: null,
          createdAt: row.updatedAt,
        })),
      ].sort((a, b) => b.createdAt - a.createdAt),
      paymentHeld: awaiting,
      settledWithoutPlan:
        !awaiting &&
        (!plan || plan.tier === "free") &&
        planStartsAt === null &&
        (await settledWithoutPlan(ctx, account, now)),
      plan,
      planStartsAt,
      catalog,
      annualEnabled: annualOnSale,
      subscriptionTerm,
      annualBlocked,
      changesAt: nextMark(now, [...marks, checkout && checkoutEndsAt(checkout)]),
    };
  },
});

/**
 * Prices the intention (ADR 0012, slice 2a): the whole month, charged
 * at the signing, or the full difference on an upgrade. The monthly subscription has no anchor of
 * its own: Stripe anchors it at the signing (`billing_cycle_anchor`), and it renews on each
 * anniversary of that instant, which the quota periods of the plan follow. One paid plan at a
 * time: with a paid plan in force, the card monthly only sells an upgrade of the card plan that
 * renews; anything else waits for the end of that plan, refused with the date (`availableAt`).
 *
 * `cycle: "annual"` prices a 12-month term at `annualCents` (ADR 0010, decision 9), charged and
 * started at the signing (ADR 0012, slice 2b): Stripe anchors the yearly subscription there and
 * renews it on each anniversary, and the term's chain keeps that anchor. Over a monthly in force
 * of the same tier or below, it is sold now and replaces that monthly without
 * discount; over a pricier one, or while any term holds, it waits for its end, with the date. A
 * card that still renews is refused, never cancelled here: an abandoned Checkout must leave the
 * monthly subscription as it was.
 *
 * `start: "upgrade"` (annual only) raises the card term in force to `tier` from the start of the
 * current term month to its end: a one-off payment of the difference over the term months left,
 * as the monthly upgrade; once paid, the annual subscription moves to the yearly price of `tier`
 * at renewal, keeping its anchor.
 *
 * A Checkout that expired without Stripe saying whether it was paid keeps the slot (#1231): the
 * answer is then `{ overdue }`, and the caller confers with Stripe and asks again with `conferred`.
 * So does a resumption of the renewal that Stripe never answered (#1249), with no Checkout to name.
 *
 * A payment received that waits for a person refuses every Checkout, upgrades included, until it is
 * settled (#1333), even the one the same key already opened.
 */
export const prepareCheckout = internalMutation({
  args: {
    ...scope,
    tier: paidTier,
    key: v.string(),
    livemode: v.boolean(),
    cycle: v.optional(v.union(v.literal("monthly"), v.literal("annual"))),
    start: v.optional(v.literal("upgrade")),
    /** The overdue Checkouts a first call answered, once Stripe was read. */
    conferred: v.optional(v.array(v.id("billingCheckouts"))),
  },
  returns: v.union(
    v.object({ overdue: v.array(v.id("billingCheckouts")) }),
    v.object({
      checkoutId: v.id("billingCheckouts"),
      kind: checkoutKind,
      annual: v.boolean(),
      customerId: v.union(v.string(), v.null()),
      organizationName: v.string(),
      slug: v.string(),
      /**
       * The canonical key of the period an upgrade raises; a start, monthly or annual, has none:
       * Stripe anchors its subscription at the signing.
       */
      period: v.optional(v.string()),
      grantCents: v.number(),
      expiresAt: v.number(),
      url: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const { user, membership, organization } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    requireManager(membership);
    // Each one calls Stripe; the same budget as `refresh`, per person. The second call of an
    // attempt that conferred overdue Checkouts is not another attempt.
    if (!args.conferred) await limitOrganizationAction(ctx, "billing-checkout", user._id, 5);
    await assertPlanChangeable(ctx, args.organizationId);
    const annual = args.cycle === "annual";
    const upgrade = args.start === "upgrade";
    if (!/^[a-zA-Z0-9_-]{8,100}$/.test(args.key) || (upgrade && !annual)) deny("INVALID_REQUEST");
    if (await paymentHeld(ctx, args.organizationId)) deny("PAYMENT_UNDER_REVIEW");
    // A card that renews monthly would charge months of the term: refused while any term holds,
    // in force or scheduled, until the last one ends (one paid plan at a time, ADR 0012). The card
    // has no deferred start, so a monthly never waits inside the term for its end.
    if (!annual) {
      const busyUntil = await termsEnd(ctx, args.organizationId, Date.now());
      if (busyUntil !== null) deny("ANNUAL_TERM_ACTIVE", { availableAt: busyUntil });
    }
    // The admission window is checked by `allocateOffer` below: an organization that already
    // holds the reservation may return to the card after it closes (#549).
    const now = Date.now();
    const account = await accountOf(ctx, args.organizationId, args.livemode);
    const answer = (row: Doc<"billingCheckouts">) => ({
      checkoutId: row._id,
      kind: row.kind,
      annual: row.cycle === "annual",
      customerId: account?.customerId ?? null,
      organizationName: organization.name,
      slug: organization.slug,
      ...(row.period !== undefined ? { period: row.period } : {}),
      grantCents: row.grantCents,
      expiresAt: row.expiresAt,
      url: row.url ?? null,
    });
    const prior = await ctx.db
      .query("billingCheckouts")
      .withIndex("by_organizationId_and_key", (q) =>
        q.eq("organizationId", args.organizationId).eq("key", args.key),
      )
      .unique();
    if (prior) {
      if (
        prior.tier !== args.tier ||
        (prior.cycle === "annual") !== annual ||
        (prior.cycle === "annual" && prior.kind === "upgrade") !== upgrade
      )
        deny("OPERATION_CONFLICT");
      if (prior.state === "open" && prior.expiresAt > now + 60_000) return answer(prior);
      // Same intention after a timeout: the same idempotency key returns the same session.
      if (prior.state === "creating" && prior.createdAt + CREATING_TTL > now) return answer(prior);
      deny("PLAN_REQUEST_UNAVAILABLE");
    }
    if (annual && !(await annualEnabled(ctx))) deny("ANNUAL_DISABLED");
    // One paid plan at a time (ADR 0012): the card annual is not sold while any term is in force
    // or scheduled, its last month included; it has no deferred start, and a card term renews by
    // its own subscription, at Stripe.
    if (annual && !upgrade) {
      const busyUntil = await termsEnd(ctx, args.organizationId, now);
      if (busyUntil !== null) deny("ANNUAL_TERM_ACTIVE", { availableAt: busyUntil });
    }
    if (await openCheckout(ctx, args.organizationId, now)) deny("CHECKOUT_PENDING");
    const link = await unexpiredLink(ctx, args.organizationId, now);
    if (link !== null) deny("CHECKOUT_UNCONFIRMED", { availableAt: link });
    // The clock does not say whether an expired session was paid: only Stripe does (#1231).
    const overdue = await overdueCheckouts(ctx, args.organizationId, args.livemode, now);
    if (overdue.length) return { overdue: overdue.map((row) => row._id) };
    // A resumption was sent to Stripe and its answer was not read yet: the subscription may renew
    // again although `renews` does not say so, and a new one beside it would charge twice (#1249).
    // Past the wait, Stripe says whether it was applied: the conference drops `resumingAt`.
    if (!upgrade && account?.resumingAt !== undefined && !renews(account)) {
      const availableAt = account.resumingAt + RESUME_TTL;
      if (now < availableAt) deny("RENEWAL_RESUMING", { availableAt });
      return { overdue: [] };
    }
    // One was completed, almost always paid, and the person decided this purchase without knowing:
    // they see what it brought first, and may then ask again.
    for (const id of args.conferred ?? []) {
      const read = await ctx.db.get("billingCheckouts", id);
      if (read?.organizationId === args.organizationId && read.state === "complete")
        deny("PLAN_UNAVAILABLE");
    }
    const plan = await planFor(ctx, args.organizationId);
    if (plan?.catalogTier === "custom") deny("PLAN_UNAVAILABLE");
    // The access a rescinded term left runs to the end of its term month, already paid: a new
    // start, monthly or annual, waits for it (ADR 0012), as the invoice would replace it.
    if (!upgrade && plan?.termId && plan.startsAt <= now && !planEnded(plan, now))
      deny("PLAN_UNAVAILABLE", { availableAt: plan.endsAt });
    const day = 24 * 60 * 60_000;
    // A start, monthly or annual, is charged when paid: its session lasts a day.
    let expiresAt = now + day;
    let period: string | undefined;
    const current =
      plan &&
      plan.startsAt <= now &&
      !planEnded(plan, now) &&
      plan.catalogTier &&
      isCatalogTier(plan.catalogTier)
        ? PLATFORM_PLANS[plan.catalogTier]
        : null;
    const offer = PLATFORM_PLANS[args.tier];
    let kind: "start" | "upgrade";
    let grantCents: number;
    if (upgrade) {
      // The card term in force, bought by the annual subscription that will renew it.
      const term = await upgradableTerm(ctx, args.organizationId, now);
      const sub = account?.subscription;
      if (
        !sub?.annual ||
        sub.id !== term.stripeSubscriptionId ||
        ENDED_STATUSES.includes(sub.status)
      )
        deny("SUBSCRIPTION_REQUIRED");
      // Close to the anchor the price switch might not reach Stripe before it bills the renewal
      // at the old tier. Paid at the latest when the session expires (24 h), the switch still has
      // two days; from the anniversary the new term is upgraded in its first month instead.
      if (term.endsAt - now < UPGRADE_SWITCH_MARGIN) deny("PERIOD_CLOSING");
      // Priced on the term month under way, counted from the chain's anchor (ADR 0012), which
      // counts whole: the payment must land within it, so it closes shortly before it turns and
      // the session expires before it does.
      const month = termMonth(term, now);
      if (month.endsAt - now < PERIOD_CLOSING_MARGIN)
        deny("PERIOD_CLOSING", { availableAt: month.endsAt });
      // Already at this tier or above: a downgrade only happens at renewal.
      const price = termUpgradeCents(term, args.tier, month.startsAt);
      if (price === null) return deny("PLAN_UNAVAILABLE");
      kind = "upgrade";
      grantCents = price;
      period = periodKey(month.startsAt);
      expiresAt = Math.min(now + day, month.endsAt - 5 * 60_000);
    } else if (annual) {
      // A card that still renews would bill beside the term: "Não renovar" comes first.
      if (renews(account)) deny("SUBSCRIPTION_RENEWING");
      // Charged and started now, the term replaces a monthly of the same tier or below without
      // discount; a pricier one would make it a downgrade outside the renewal, so it waits for
      // that monthly to end (one paid plan at a time, ADR 0012).
      if (current && current.monthlyCents > offer.monthlyCents && plan!.endsAt !== null)
        deny("PLAN_UNAVAILABLE", { availableAt: plan!.endsAt });
      kind = "start";
      grantCents = offer.annualCents;
    } else if (renews(account)) {
      // Already renewing by card: only an upgrade is paid here; a downgrade is `changeRenewal`
      // and the same tier renews by itself. An annual subscription is upgraded with
      // `cycle: "annual"` and `start: "upgrade"`.
      if (account!.subscription!.annual || !current || current.monthlyCents >= offer.monthlyCents)
        deny("PLAN_UNAVAILABLE");
      // The full difference buys the rest of the plan's quota period, with the same anchor and
      // end; the plan in force must be exactly that period.
      const span = quotaPeriod(plan, now);
      if (plan!.endsAt !== span.endsAt) deny("PLAN_UNAVAILABLE");
      // So the payment and the switch of price never straddle the renewal, the upgrade closes
      // shortly before it, and the session expires before the period ends.
      if (span.endsAt - now < PERIOD_CLOSING_MARGIN)
        deny("PERIOD_CLOSING", { availableAt: span.endsAt });
      kind = "upgrade";
      grantCents = offer.monthlyCents - current.monthlyCents;
      period = span.key;
      expiresAt = Math.min(now + day, span.endsAt - 5 * 60_000);
    } else {
      // A card plan in force whose renewal was cancelled: a new subscription would start a second
      // paid plan beside it. It renews by "Retomar renovação"; anything else waits for its end.
      if (
        current &&
        plan!.endsAt !== null &&
        current.monthlyCents > 0 &&
        (await paidByCard(ctx, plan!))
      )
        deny("PLAN_UNAVAILABLE", { availableAt: plan!.endsAt });
      // The first month in full, charged at the signing (#556): no credit, no proration.
      kind = "start";
      grantCents = offer.monthlyCents;
    }
    await allocateOffer(ctx, args.organizationId, args.tier, offer, { checkOnly: true });
    await closeStaleCreations(ctx, args.organizationId, now);
    const id = await ctx.db.insert("billingCheckouts", {
      organizationId: args.organizationId,
      key: args.key,
      kind,
      tier: args.tier,
      ...(period !== undefined ? { period } : {}),
      grantCents,
      ...(annual ? { cycle: "annual" as const } : {}),
      state: "creating",
      expiresAt,
      requestedBy: user._id,
      createdAt: now,
      updatedAt: now,
    });
    return answer((await ctx.db.get("billingCheckouts", id))!);
  },
});

/** The first customer wins; a racing creation reuses it (same idempotency key at Stripe). */
export const saveCustomer = internalMutation({
  args: { ...scope, customerId: v.string(), livemode: v.boolean() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const prior = await accountOf(ctx, args.organizationId, args.livemode);
    if (prior) return prior.customerId;
    await ctx.db.insert("billingAccounts", {
      ...args,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    return args.customerId;
  },
});
/**
 * Records the session Stripe created and answers null when it may still be paid, or the refusal's
 * code. The Checkout may have closed while Stripe answered (abandoned, its term rescinded, refused
 * in another attempt, or its slot taken past `CREATING_TTL`), when it had no session to expire yet:
 * the session then expires at Stripe, and its address must not be handed out (#1186). So does one
 * overtaken by a payment held for a person (#1333). An organization closed meanwhile hands out no
 * address either; a Checkout until then only being created goes to `stopForClosure` (#1201).
 */
export const saveCheckout = internalMutation({
  args: {
    checkoutId: v.id("billingCheckouts"),
    sessionId: v.string(),
    url: v.string(),
    expiresAt: v.number(),
  },
  returns: v.union(
    v.null(),
    v.literal("PLAN_REQUEST_UNAVAILABLE"),
    v.literal("PAYMENT_UNDER_REVIEW"),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get("billingCheckouts", args.checkoutId);
    if (!row) return "PLAN_REQUEST_UNAVAILABLE";
    const closed = !!(await closureOf(ctx, row.organizationId));
    const held = await paymentHeld(ctx, row.organizationId);
    const refusal = held ? "PAYMENT_UNDER_REVIEW" : "PLAN_REQUEST_UNAVAILABLE";
    // A concurrent attempt with the same key recorded this same session first; a closure since
    // then found it open and expires it.
    if (row.state === "open") return closed || held ? refusal : null;
    const stopped = held && row.state === "creating";
    if (row.state !== "creating" || stopped) {
      // Kept, so the closure and a person can still find the session if Stripe does not answer
      // the expiry. A `complete` row was paid: nothing to expire.
      await ctx.db.patch("billingCheckouts", row._id, {
        sessionId: args.sessionId,
        expiresAt: args.expiresAt,
        ...(stopped ? { state: "expired" as const } : {}),
        ...(stopped || row.state === "expired" ? { expiry: "pending" as const } : {}),
        updatedAt: Date.now(),
      });
      await ctx.scheduler.runAfter(0, internal.billing.expireCheckout, {
        organizationId: row.organizationId,
        sessionId: args.sessionId,
        attempt: 0,
      });
      return refusal;
    }
    await ctx.db.patch("billingCheckouts", row._id, {
      state: "open",
      sessionId: args.sessionId,
      url: args.url,
      expiresAt: args.expiresAt,
      updatedAt: Date.now(),
    });
    // The stop the closure scheduled may have run before this session had an id, or not exist, if
    // the Customer came later. The row is `open` so this one finds the session and retries.
    if (closed)
      await ctx.scheduler.runAfter(0, internal.billing.stopForClosure, {
        organizationId: row.organizationId,
        attempt: 0,
      });
    return closed ? refusal : null;
  },
});
/**
 * Frees the slot of a refused attempt. An `open` row stays: another attempt with the same key
 * already handed out its session, which can still be paid (#1202).
 */
export const dropCheckout = internalMutation({
  args: { checkoutId: v.id("billingCheckouts") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get("billingCheckouts", args.checkoutId);
    if (row?.state === "creating")
      await ctx.db.patch("billingCheckouts", row._id, { state: "expired", updatedAt: Date.now() });
    return null;
  },
});

/**
 * An instant as the console writes it (`formatBrasiliaInstant`), with the zone the Stripe page has
 * nowhere else: "10/11/2026 às 09:00 (horário de Brasília)". Brasília has no daylight saving since
 * 2019, so the fixed UTC−3 is exact for every period a checkout can name.
 */
function brasiliaText(at: number) {
  const date = new Date(at - 3 * 3_600_000);
  const two = (value: number) => String(value).padStart(2, "0");
  const seconds = date.getUTCSeconds() ? `:${two(date.getUTCSeconds())}` : "";
  return `${two(date.getUTCDate())}/${two(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} às ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}${seconds} (horário de Brasília)`;
}

/** The plan as the console's contracting step names it in its address (`entryPlans`). */
const entryNames = {
  essential: "essencial",
  intermediate: "intermediario",
  large: "grande",
} as const;

const metadata = (prefix: string, fields: Record<string, string | number>): Params =>
  Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [`${prefix}[${name}]`, String(value)]),
  );

/**
 * Opens a Stripe Checkout and returns its address. Paying there grants nothing by itself. The
 * annual one (`cycle: "annual"`) needs the verified yearly price of the tier.
 */
export const checkout = action({
  args: {
    ...scope,
    tier: paidTier,
    key: v.string(),
    cycle: v.optional(v.union(v.literal("monthly"), v.literal("annual"))),
    start: v.optional(v.literal("upgrade")),
    // The page Stripe returns to: Uso e plano, or the contracting step that follows the
    // organization created with a plan chosen in the signup. A closed value: the server builds the
    // address, never the caller.
    back: v.optional(v.literal("contratar")),
  },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const cfg = await managerConfig(ctx, args.organizationId);
    const { back: _back, ...intention } = args;
    const wanted = { ...intention, livemode: cfg.livemode };
    let prepared = await ctx.runMutation(internal.billing.prepareCheckout, wanted);
    if ("overdue" in prepared) {
      // Unread, it still holds the slot: the attempt fails and the next one reads it again.
      await stripe(() => syncAsked(ctx, args.organizationId, cfg));
      prepared = await ctx.runMutation(internal.billing.prepareCheckout, {
        ...wanted,
        conferred: prepared.overdue,
      });
      // Read, and Stripe still says it is open or its payment is processing.
      if ("overdue" in prepared) return deny("CHECKOUT_UNCONFIRMED");
    }
    if (prepared.url) return { url: prepared.url };
    try {
      const { monthly: prices, annual: annualPrices } = await catalogPrices(cfg);
      const yearly = annualPrices[args.tier];
      // Without its yearly price the annual is not sold, nor the upgrade that renews at it; the
      // monthly is unaffected. Without the Essencial's monthly price, only the Essencial (#708).
      const monthlyPrice = prices[args.tier];
      if (prepared.annual ? !yearly : !monthlyPrice) throw new StripeApiError(0, "PRICE_MISMATCH");
      let customerId = prepared.customerId;
      if (!customerId) {
        const customer = await stripeApi(
          cfg,
          "POST",
          "/v1/customers",
          {
            name: prepared.organizationName,
            "preferred_locales[0]": "pt-BR",
            ...metadata("metadata", { organizationId: args.organizationId }),
          },
          `fnfe-customer:${args.organizationId}:${cfg.livemode ? "live" : "test"}`,
        );
        if (typeof customer.id !== "string") throw new StripeApiError(0, "MALFORMED");
        customerId = await ctx.runMutation(internal.billing.saveCustomer, {
          organizationId: args.organizationId,
          customerId: customer.id,
          livemode: cfg.livemode,
        });
      }
      const { siteUrl } = requirePlatformEnvironment();
      const page = `${siteUrl}/app/${encodeURIComponent(prepared.slug)}`;
      const back =
        args.back === "contratar"
          ? `${page}/contratar?plano=${entryNames[args.tier]}&ciclo=${prepared.annual ? "anual" : "mensal"}&cobranca=`
          : `${page}/usage?cobranca=`;
      const offer = PLATFORM_PLANS[args.tier];
      const marks = {
        organizationId: args.organizationId,
        kind: prepared.kind,
        tier: args.tier,
        // A start has none: its period is the one Stripe bills from the signing.
        ...(prepared.period !== undefined ? { period: prepared.period } : {}),
        grantCents: prepared.grantCents,
        // Read back by `invoiceGrant`: the first invoice of this subscription buys a term.
        ...(prepared.annual ? { cycle: ANNUAL_CYCLE } : {}),
      };
      const oneOff = (index: number, name: string): Params => ({
        [`line_items[${index}][price_data][currency]`]: "brl",
        [`line_items[${index}][price_data][unit_amount]`]: prepared.grantCents,
        [`line_items[${index}][price_data][product_data][name]`]: name,
        [`line_items[${index}][quantity]`]: 1,
      });
      const common: Params = {
        customer: customerId,
        client_reference_id: args.organizationId,
        locale: "pt-BR",
        "payment_method_types[0]": "card",
        success_url: `${back}retorno`,
        cancel_url: `${back}cancelado`,
        expires_at: Math.floor(prepared.expiresAt / 1000),
        ...metadata("metadata", marks),
      };
      const params: Params =
        prepared.kind === "upgrade"
          ? {
              ...common,
              mode: "payment",
              ...oneOff(
                0,
                prepared.annual
                  ? `Mudança para ${offer.name} anual, do mês do plano anual iniciado em ${brasiliaText(periodStart(prepared.period))} ao fim do plano anual`
                  : `Mudança para ${offer.name}, diferença do mês do plano iniciado em ${brasiliaText(periodStart(prepared.period))}`,
              ),
              "invoice_creation[enabled]": true,
              ...metadata("invoice_creation[invoice_data][metadata]", marks),
            }
          : {
              ...common,
              mode: "subscription",
              "line_items[0][price]": (prepared.annual ? yearly! : monthlyPrice!).priceId,
              "line_items[0][quantity]": 1,
              // Neither cycle has an anchor, one-off item, trial, coupon or proration (ADR 0012,
              // slices 2a and 2b): Stripe charges the whole month or year at the signing, anchors
              // the subscription there and renews it on each anniversary.
              ...metadata("subscription_data[metadata]", marks),
            };
      const session = await stripeApi(
        cfg,
        "POST",
        "/v1/checkout/sessions",
        params,
        `fnfe-checkout:${prepared.checkoutId}`,
      );
      const url = typeof session.url === "string" ? session.url : null;
      if (typeof session.id !== "string" || !url?.startsWith("https://"))
        throw new StripeApiError(0, "MALFORMED");
      const refused: string | null = await ctx.runMutation(internal.billing.saveCheckout, {
        checkoutId: prepared.checkoutId,
        sessionId: session.id,
        url,
        expiresAt:
          typeof session.expires_at === "number" ? session.expires_at * 1000 : prepared.expiresAt,
      });
      if (refused) return deny(refused);
      return { url };
    } catch (error) {
      // A definitive refusal frees the slot; a timeout keeps it for a retry with the same key.
      if (!(error instanceof StripeApiError)) throw error;
      if (error.definitive)
        await ctx.runMutation(internal.billing.dropCheckout, { checkoutId: prepared.checkoutId });
      console.error("billing.stripe", error.message);
      return deny("BILLING_UNAVAILABLE");
    }
  },
});

/**
 * A downgrade, a cancellation or its undoing. Each takes effect at the next renewal only.
 *
 * Resuming is refused while a Checkout that starts another subscription may still be paid (#1249).
 * As in `prepareCheckout`, one that expired without Stripe saying whether it was paid answers
 * `{ overdue }`, and the caller confers with Stripe and asks again with `conferred`.
 */
export const prepareRenewal = internalMutation({
  args: {
    ...scope,
    change: v.union(paidTier, v.literal("cancel"), v.literal("resume")),
    livemode: v.boolean(),
    conferred: v.optional(v.array(v.id("billingCheckouts"))),
  },
  returns: v.union(
    v.object({ overdue: v.array(v.id("billingCheckouts")) }),
    v.object({ subscriptionId: v.string(), resumingAt: v.optional(v.number()) }),
  ),
  handler: async (ctx, args) => {
    const { user, membership } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    requireManager(membership);
    // Each one calls Stripe; the same budget as `refresh`, per person. The second call of an
    // attempt that conferred overdue Checkouts is not another attempt.
    if (!args.conferred) await limitOrganizationAction(ctx, "billing-renewal", user._id, 5);
    await assertPlanChangeable(ctx, args.organizationId);
    const account = await accountOf(ctx, args.organizationId, args.livemode);
    const subscription = account?.subscription;
    if (
      !account ||
      !subscription ||
      ["canceled", "incomplete_expired"].includes(subscription.status)
    )
      deny("SUBSCRIPTION_REQUIRED");
    if (args.change === "cancel" || args.change === "resume") {
      // Resuming a monthly subscription renews it into the months of a term in force. Resuming
      // the annual subscription whose invoices bought every term in force renews them. Any other
      // term in force would block that charge.
      if (
        args.change === "resume" &&
        (await termsInForce(ctx, args.organizationId, Date.now())).some(
          (term) => !(subscription.annual && term.stripeSubscriptionId === subscription.id),
        )
      )
        deny("ANNUAL_TERM_ACTIVE");
      // A subscription whose term was rescinded is being cancelled (`stopTermRenewal`): resuming
      // it would charge the year the client gave up.
      if (
        args.change === "resume" &&
        (await rescindedSubscription(ctx, args.organizationId, subscription.id))
      )
        deny("ANNUAL_TERM_RESCINDED");
      // A monthly never pays a term's plan: when the organization's plan is a term's, even one
      // rescinded or ended, still in force during the monthly's current period, an annual
      // replaced this monthly at once (ADR 0012, one paid plan at a time). Resuming it would
      // charge a month after a plan it did not buy, and out of the withdrawal window inside the
      // term's access already paid (#555). A term that ended before that period, as one before a
      // monthly whose first grant is still held, replaced nothing. The period starts at most 31
      // days before its end; a shorter month only errs toward the refusal.
      if (args.change === "resume" && !subscription.annual && subscription.periodEnd !== null) {
        const plan = await planFor(ctx, args.organizationId);
        if (
          plan?.termId !== undefined &&
          (plan.endsAt === null || plan.endsAt > subscription.periodEnd - LONGEST_MONTH)
        )
          deny("SUBSCRIPTION_REPLACED");
      }
      if (args.change === "cancel") return { subscriptionId: subscription.id };
      // Paid, a Checkout that starts another subscription would leave the two charging. An upgrade
      // starts none: it may stay open.
      const now = Date.now();
      if ((await openCheckout(ctx, args.organizationId, now))?.kind === "start")
        deny("CHECKOUT_PENDING");
      const link = await unexpiredLink(ctx, args.organizationId, now, "start");
      if (link !== null) deny("CHECKOUT_UNCONFIRMED", { availableAt: link });
      const overdue = (await overdueCheckouts(ctx, args.organizationId, args.livemode, now)).filter(
        (row) => row.kind === "start",
      );
      if (overdue.length) return { overdue: overdue.map((row) => row._id) };
      // One was paid, and the person asked without knowing: they see what it brought first.
      for (const id of args.conferred ?? []) {
        const read = await ctx.db.get("billingCheckouts", id);
        if (read?.organizationId === args.organizationId && read.state === "complete")
          deny("PLAN_UNAVAILABLE");
      }
      await closeStaleCreations(ctx, args.organizationId, now);
      // From here to the answer of Stripe, `prepareCheckout` refuses to start another one. Without
      // an answer, the conference after the wait says what Stripe did.
      await ctx.db.patch("billingAccounts", account._id, { resumingAt: now, updatedAt: now });
      await ctx.scheduler.runAfter(RESUME_TTL, internal.billing.sync, {
        organizationId: args.organizationId,
      });
      // The answer to this one says nothing of an earlier one still unanswered, which Stripe may
      // yet apply: only that conference ends the wait of both.
      return {
        subscriptionId: subscription.id,
        ...(account.resumingAt === undefined ? { resumingAt: now } : {}),
      };
    }
    if (subscription.cancelAtPeriodEnd) deny("SUBSCRIPTION_CANCELLING");
    // The annual downgrade at renewal is not sold yet; the reconciliation never moves its price.
    if (subscription.annual) deny("PLAN_UNAVAILABLE");
    const renewal = account.renewalTier ?? subscription.tier;
    // The monthly plan in force, already paid, bounds the renewal: back up to its tier undoes a
    // downgrade scheduled for the renewal (#402). Above it is an upgrade, paid by the difference
    // (`checkout`); the same tier as the renewal changes nothing, unless Stripe has not shown its
    // price yet (#1250): asking again then sends the switch already decided.
    const now = Date.now();
    const plan = await planFor(ctx, args.organizationId);
    const paid =
      plan &&
      !plan.termId &&
      plan.startsAt <= now &&
      !planEnded(plan, now) &&
      plan.catalogTier &&
      isCatalogTier(plan.catalogTier)
        ? PLATFORM_PLANS[plan.catalogTier].monthlyCents
        : 0;
    const cents = PLATFORM_PLANS[args.change].monthlyCents;
    if (
      !renewal ||
      (args.change === renewal
        ? subscription.tier === renewal
        : cents >= PLATFORM_PLANS[renewal].monthlyCents && cents > paid)
    )
      deny("PLAN_UNAVAILABLE");
    // The lower plan must hold what the organization already keeps; nothing is deleted to fit.
    await allocateOffer(ctx, args.organizationId, args.change, PLATFORM_PLANS[args.change], {
      checkOnly: true,
    });
    await ctx.db.patch("billingAccounts", account._id, {
      renewalTier: args.change,
      updatedAt: Date.now(),
    });
    // The switch may not reach Stripe, or its answer may be lost, and then no event asks for
    // another conference (#1250): this one, repeated until it succeeds, reads and finishes it.
    await ctx.scheduler.runAfter(RESUME_TTL, internal.billing.sync, {
      organizationId: args.organizationId,
    });
    return { subscriptionId: subscription.id };
  },
});
export const changeRenewal = action({
  args: { ...scope, change: v.union(paidTier, v.literal("cancel"), v.literal("resume")) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const cfg = await managerConfig(ctx, args.organizationId);
    const wanted = { ...args, livemode: cfg.livemode };
    let prepared = await ctx.runMutation(internal.billing.prepareRenewal, wanted);
    if ("overdue" in prepared) {
      await stripe(() => syncAsked(ctx, args.organizationId, cfg));
      prepared = await ctx.runMutation(internal.billing.prepareRenewal, {
        ...wanted,
        conferred: prepared.overdue,
      });
      // Read, and Stripe still says it is open or its payment is processing.
      if ("overdue" in prepared) return deny("CHECKOUT_UNCONFIRMED");
    }
    const { subscriptionId, resumingAt } = prepared;
    // Only once the answer is known: without one, `resumingAt` holds the Checkout.
    const settle = async () => {
      if (resumingAt !== undefined)
        await ctx.runMutation(internal.billing.resumeSettled, {
          organizationId: args.organizationId,
          livemode: cfg.livemode,
          resumingAt,
        });
    };
    await stripe(async () => {
      if (args.change === "cancel" || args.change === "resume")
        try {
          await stripeApi(cfg, "POST", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
            cancel_at_period_end: args.change === "cancel",
          });
        } catch (error) {
          if (error instanceof StripeApiError && error.definitive) await settle();
          throw error;
        }
      // The price itself follows `renewalTier` in the reconciliation.
      await syncAsked(ctx, args.organizationId, cfg);
      await settle();
    });
    return null;
  },
});
/** Ends the wait of one resumption: refused by Stripe, or applied and read back. */
export const resumeSettled = internalMutation({
  args: { ...scope, livemode: v.boolean(), resumingAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const account = await accountOf(ctx, args.organizationId, args.livemode);
    // A later one, from another tab, took the wait over: a conference ends it.
    if (account?.resumingAt === args.resumingAt)
      await ctx.db.patch("billingAccounts", account._id, { resumingAt: undefined });
    return null;
  },
});

export const portalTarget = internalMutation({
  args: { ...scope, livemode: v.boolean() },
  returns: v.object({ customerId: v.string(), slug: v.string() }),
  handler: async (ctx, args) => {
    const { user, membership, organization } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    requireManager(membership);
    // Each one calls Stripe; the same budget as `refresh`, per person.
    await limitOrganizationAction(ctx, "billing-portal", user._id, 5);
    const account = await accountOf(ctx, args.organizationId, args.livemode);
    if (!account) return deny("SUBSCRIPTION_REQUIRED");
    return { customerId: account.customerId, slug: organization.slug };
  },
});
/** Card and invoices only. Never expose a portal that can bypass the console's renewal guards. */
export const portal = action({
  args: scope,
  returns: v.object({ url: v.string() }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const cfg = await managerConfig(ctx, args.organizationId);
    const target = await ctx.runMutation(internal.billing.portalTarget, {
      ...args,
      livemode: cfg.livemode,
    });
    const { siteUrl } = requirePlatformEnvironment();
    return stripe(async () => {
      const session = await stripeApi(cfg, "POST", "/v1/billing_portal/sessions", {
        customer: target.customerId,
        locale: "pt-BR",
        return_url: `${siteUrl}/app/${encodeURIComponent(target.slug)}/usage`,
        "expand[0]": "configuration",
      });
      return { url: readPortalSession(session, target.customerId, cfg.livemode) };
    });
  },
});

export const prepareRefresh = internalMutation({
  args: scope,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { membership, user } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    requireManager(membership);
    await limitOrganizationAction(ctx, "billing-refresh", user._id, 5);
    return null;
  },
});
/** "Conferir pagamento": reads Stripe again. Used on return from Checkout and after a missed event. */
export const refresh = action({
  args: scope,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const cfg = await managerConfig(ctx, args.organizationId);
    await ctx.runMutation(internal.billing.prepareRefresh, args);
    await stripe(() => syncAsked(ctx, args.organizationId, cfg));
    return null;
  },
});

/**
 * The Checkout the person gives up, by the id the page showed: an event, the clock or another
 * click may have closed it meanwhile, and another may be open. Without an id, from a console
 * published before it, the one that holds the slot. Null when it has no session: nobody was handed
 * a link.
 */
export const prepareAbandon = internalMutation({
  args: { ...scope, checkoutId: v.optional(v.id("billingCheckouts")) },
  returns: v.union(
    v.null(),
    v.object({ checkoutId: v.id("billingCheckouts"), sessionId: v.string() }),
  ),
  handler: async (ctx, args) => {
    const { user, membership } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    requireManager(membership);
    // Each one calls Stripe; the same budget as `refresh`, per person.
    await limitOrganizationAction(ctx, "billing-abandon", user._id, 5);
    const row = args.checkoutId
      ? await ctx.db.get("billingCheckouts", args.checkoutId)
      : await openCheckout(ctx, args.organizationId, Date.now());
    if (args.checkoutId && row?.organizationId !== args.organizationId) return deny("NOT_FOUND");
    if (row?.state === "creating")
      await ctx.db.patch("billingCheckouts", row._id, { state: "expired", updatedAt: Date.now() });
    return row?.sessionId ? { checkoutId: row._id, sessionId: row.sessionId } : null;
  },
});
/**
 * Expires a session at Stripe, and says whether this call did it. One already complete or expired
 * answers 400: nothing to expire, and only reading the session says which.
 */
async function expireSession(cfg: BillingConfig, sessionId: string) {
  try {
    const session = await stripeApi(
      cfg,
      "POST",
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
    );
    return session.status === "expired";
  } catch (error) {
    if (!(error instanceof StripeApiError && error.status === 400)) throw error;
    return false;
  }
}
/** Closes the row of a session Stripe said is expired, whatever the conference does. */
export const abandonedExpired = internalMutation({
  args: { checkoutId: v.id("billingCheckouts") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get("billingCheckouts", args.checkoutId);
    if (row?.state === "open" || row?.expiry)
      await ctx.db.patch("billingCheckouts", row._id, {
        state: "expired",
        expiry: undefined,
        updatedAt: Date.now(),
      });
    return null;
  },
});
const abandonOutcome = v.union(
  v.literal("expired"),
  v.literal("unopened"),
  v.literal("paid"),
  v.literal("processing"),
  v.literal("closed"),
);
/**
 * Expires the Checkout at Stripe, so nobody can still pay it, and says what happened, which is all
 * the console may tell (#1232): `expired`, by this call or before it, is the only answer that
 * proves nothing was charged. `unopened`: no session had been handed out. `paid` and `processing`:
 * complete at Stripe, paid or not yet. `closed`: complete, and its invoice was voided. Anything
 * else is not confirmed, and refused with `CHECKOUT_ABANDON_UNCONFIRMED`.
 */
export const abandonCheckout = action({
  args: { ...scope, checkoutId: v.optional(v.id("billingCheckouts")) },
  returns: v.object({ outcome: abandonOutcome }),
  handler: async (ctx, args): Promise<{ outcome: Infer<typeof abandonOutcome> }> => {
    const cfg = await managerConfig(ctx, args.organizationId);
    const target = await ctx.runMutation(internal.billing.prepareAbandon, args);
    if (!target) return { outcome: "unopened" };
    const { checkoutId, sessionId } = target;
    return await stripe(async () => {
      const close = async () => {
        await ctx.runMutation(internal.billing.abandonedExpired, { checkoutId });
        return { outcome: "expired" as const };
      };
      const closed = (await expireSession(cfg, sessionId)) ? await close() : null;
      // Failed, it repeats by itself, and what Stripe says of the session is still worth telling.
      await syncStopped(ctx, args.organizationId, cfg, "abandonCheckout");
      if (closed) return closed;
      // Read after the conference, so a payment that landed during it is seen here.
      const session = await stripeApi(
        cfg,
        "GET",
        `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
        { "expand[0]": "invoice" },
      );
      if (session.status === "expired") return await close();
      // Refused, and still open: it may be paid.
      if (session.status !== "complete") return deny("CHECKOUT_ABANDON_UNCONFIRMED");
      // The invoice says it, not the row, which may have been closed here with the payment under way.
      const invoice = obj(session.invoice)?.status;
      if (session.payment_status === "paid" || invoice === "paid") return { outcome: "paid" };
      return {
        outcome: invoice === "void" || invoice === "uncollectible" ? "closed" : "processing",
      };
    }, "CHECKOUT_ABANDON_UNCONFIRMED");
  },
});

export const syncTarget = internalQuery({
  args: { ...scope, livemode: v.boolean() },
  returns: v.union(
    v.null(),
    v.object({
      customerId: v.string(),
      sessions: v.array(v.string()),
      /** Null: no conference has read the whole history of invoices yet (#1318). */
      unsettledInvoices: v.union(v.array(v.string()), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const account = await accountOf(ctx, args.organizationId, args.livemode);
    if (!account) return null;
    const open = await ctx.db
      .query("billingCheckouts")
      .withIndex("by_organizationId_and_state", (q) =>
        q.eq("organizationId", args.organizationId).eq("state", "open"),
      )
      .take(10);
    return {
      customerId: account.customerId,
      sessions: open.flatMap((row) =>
        row.sessionId && readableSession(row, args.livemode) ? [row.sessionId] : [],
      ),
      unsettledInvoices: (await conferenceOf(ctx, account)).row?.unsettledInvoices ?? null,
    };
  },
});

/** Same JSON value, whatever the order of the keys: a stored document against one rebuilt. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

const priceValue = v.object({ priceId: v.string(), productId: v.string() });
const pricesValue = v.object({
  essential: v.optional(priceValue),
  intermediate: priceValue,
  large: priceValue,
});
/** `Catalog`: the verified prices and the annual subscriptions of the customer. */
const catalogValue = {
  prices: pricesValue,
  annualPrices: pricesValue.partial(),
  annualSubscriptions: v.array(v.string()),
};
/**
 * Applies what Stripe says now. The facts are read fresh from the API, so the order in which
 * the webhooks arrived does not matter, and each invoice is weighed once. Conferences of the
 * same organization run in parallel (the events at the end of a Checkout arrive together): one
 * that began reading before the one already recorded (`readAt`) still weighs its paid invoices and
 * closes its sessions, which only move forward, but leaves the subscription, the open invoice and
 * the price of the renewal to the newer read (#401).
 */
export const reconcile = internalMutation({
  args: {
    ...scope,
    livemode: v.boolean(),
    customerId: v.string(),
    /** When this conference began reading the subscriptions and invoices, after the sessions. */
    readAt: v.number(),
    subscription: v.union(subscriptionFacts, v.null()),
    duplicates: v.boolean(),
    invoices: v.array(invoiceFacts),
    /**
     * The unsettled ones read by id, older than those (#1318). Weighed alike, but left out of
     * `openInvoice`, whose notice is about the plan of now.
     */
    olderInvoices: v.array(invoiceFacts),
    /** Unsettled invoices Stripe no longer has: a draft somebody deleted. */
    deletedInvoices: v.array(v.string()),
    ...catalogValue,
    /** The subscriptions of the customer that have not ended. */
    liveSubscriptions: v.array(v.string()),
    /** Of those, the ones that renew. */
    renewingSubscriptions: v.array(v.string()),
    /** The `billing_cycle_anchor` of each subscription of the customer, in ms (invariant 6). */
    anchors: v.array(v.object({ subscriptionId: v.string(), anchor: v.number() })),
    sessions: v.array(
      v.object({
        sessionId: v.string(),
        /** Stripe's own, or `missing` when it does not know the session (404). */
        status: v.string(),
        /** The invoice the session created, once Stripe names it. */
        invoiceId: v.union(v.string(), v.null()),
      }),
    ),
  },
  returns: v.union(
    v.null(),
    /** An older read than the one recorded: it changed nothing a newer conference decides. */
    v.literal("stale"),
    /** The price of `renewalTier` is missing at Stripe: the switch waits for it. */
    v.literal("unpriced"),
    v.object({
      subscriptionId: v.string(),
      itemId: v.string(),
      priceId: v.string(),
      key: v.string(),
      /** An annual subscription keeps its anchor: the renewal date does not move. */
      annual: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const first = await accountOf(ctx, args.organizationId, args.livemode);
    if (!first || first.customerId !== args.customerId) return null;
    const anchors = Object.fromEntries(
      args.anchors.map((item) => [item.subscriptionId, item.anchor]),
    );
    const read = [...args.invoices, ...args.olderInvoices];
    // In the order they were paid, as when each notice is read on time: a refused month charged
    // after the annual that replaced it is older, but its money must be held, not turned into a
    // month the annual then discards (#1414). In the same second, a renewal goes last, for the same
    // reason, and the oldest of two first, so it never lands before the month it follows. The
    // unpaid ones buy nothing yet.
    const order = (invoice: InvoiceFacts) =>
      invoice.paidAt === null
        ? 0
        : invoice.paidAt + (invoice.billingReason === "subscription_cycle" ? 1 : 0);
    for (const invoice of [...read].reverse().sort((a, b) => order(a) - order(b)))
      await applyInvoice(
        ctx,
        first,
        invoice,
        args.prices,
        args.annualPrices,
        args.annualSubscriptions,
        anchors,
      );
    for (const session of args.sessions) {
      if (!["complete", "expired", "missing"].includes(session.status)) continue;
      const row = await ctx.db
        .query("billingCheckouts")
        .withIndex("by_sessionId", (q) => q.eq("sessionId", session.sessionId))
        .unique();
      if (row?.organizationId !== args.organizationId || row.state !== "open") continue;
      // One Stripe does not know can no longer be paid once it expired; before that, it waits.
      if (session.status === "missing" && row.expiresAt > Date.now()) continue;
      // Stripe may call a session complete while its payment is still processing. The slot stays
      // taken until the paid invoice of the session was weighed, by this conference or another, or
      // was voided (#1219), past the expiry too (#1231), but not forever (`PROCESSING_TTL`).
      if (
        session.status === "complete" &&
        row.expiresAt + PROCESSING_TTL > Date.now() &&
        !(session.invoiceId && (await invoiceWeighed(ctx, session.invoiceId))) &&
        !read.some((invoice) => invoice.id === session.invoiceId && invoice.status === "void")
      )
        continue;
      // A finished session frees the slot for the next one. It grants nothing: every start,
      // monthly or annual, is charged at the signing, and its paid invoice is what grants.
      await ctx.db.patch("billingCheckouts", row._id, {
        state: session.status === "complete" ? "complete" : "expired",
        updatedAt: Date.now(),
      });
    }
    // A Checkout opened before a payment came to be held for a person could still be paid beside it
    // (#1333). One this read found complete stays: its own invoice is still to be weighed.
    if (await paymentHeld(ctx, args.organizationId)) {
      const open = await ctx.db
        .query("billingCheckouts")
        .withIndex("by_organizationId_and_state", (q) =>
          q.eq("organizationId", args.organizationId).eq("state", "open"),
        )
        .take(10);
      for (const row of open) {
        const { sessionId } = row;
        if (
          !sessionId ||
          !readableSession(row, args.livemode) ||
          args.sessions.some((item) => item.sessionId === sessionId && item.status === "complete")
        )
          continue;
        await ctx.db.patch("billingCheckouts", row._id, {
          state: "expired",
          expiry: "pending",
          updatedAt: Date.now(),
        });
        await ctx.scheduler.runAfter(0, internal.billing.expireCheckout, {
          organizationId: args.organizationId,
          sessionId,
          attempt: 0,
        });
      }
    }
    await armReminder(ctx);
    const account = (await ctx.db.get("billingAccounts", first._id))!;
    const last = await conferenceOf(ctx, account);
    const known = last.row?.unsettledInvoices;
    const unsettledInvoices = await unsettledAfter(ctx, known ?? [], read, args.deletedInvoices);
    if (last.readAt !== undefined && args.readAt < last.readAt) {
      // It may be the only one that listed an open invoice: the newer read stops at the first page
      // with one weighed, which this one may just have weighed.
      if (last.row && unsettledInvoices.some((id) => !known?.includes(id)))
        await ctx.db.patch("billingConferences", last.row._id, { unsettledInvoices });
      return "stale";
    }
    const sub = args.subscription;
    const priced = sub ? pricedTier(args.prices, args.annualPrices, sub.priceId) : null;
    const tier = priced?.tier ?? null;
    const annual = !!sub && (sub.annual || priced?.cycle === "annual");
    // A new subscription renews at the price its Checkout chose.
    const renewalTier =
      sub && sub.id !== account.subscription?.id
        ? (tier ?? account.renewalTier)
        : account.renewalTier;
    const open = args.invoices.find((invoice) => refusedCharge(invoice) && invoice.amountDue > 0);
    const untried = args.invoices.find((invoice) =>
      untriedRenewal(invoice, args.liveSubscriptions),
    );
    const now = Date.now();
    const replaced = await replacedRenewals(
      ctx,
      args.organizationId,
      now,
      read,
      args,
      args.renewingSubscriptions,
    );
    const openCycle = open && unpaidRenewal(open, args);
    // Told as void only once Stripe says so, whoever voided it (#1414).
    const voided = read.find(
      (invoice) =>
        invoice.status === "void" &&
        [account.openInvoice?.id, account.pendingRenewal?.id].includes(invoice.id) &&
        replaced.has(invoice.id),
    );
    const inTerm = (await termsInForce(ctx, args.organizationId, now)).length > 0;
    const plan = await planFor(ctx, args.organizationId);
    const told = voided
      ? { cents: voided.amountDue, until: inTerm ? undefined : (plan?.endsAt ?? undefined) }
      : { cents: account.voidedRenewalCents, until: account.voidedRenewalUntil };
    const telling = told.cents !== undefined && (told.until ? told.until > now : inTerm);
    // Every conference leaves its marks; only one that changed what Stripe says rewrites the
    // account, so the mutations reading it do not collide with a conference that confirmed it (#600).
    if (last.row)
      await ctx.db.patch("billingConferences", last.row._id, {
        readAt: args.readAt,
        syncedAt: now,
        unsettledInvoices,
      });
    else
      await ctx.db.insert("billingConferences", {
        accountId: account._id,
        organizationId: account.organizationId,
        readAt: args.readAt,
        syncedAt: now,
        unsettledInvoices,
      });
    const reconciled: Omit<Doc<"billingAccounts">, "_id" | "_creationTime"> = {
      organizationId: account.organizationId,
      customerId: account.customerId,
      livemode: account.livemode,
      ...(renewalTier ? { renewalTier } : {}),
      ...(sub
        ? {
            subscription: {
              id: sub.id,
              status: sub.status,
              tier,
              cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
              periodEnd: sub.periodEnd,
              ...(annual ? { annual: true as const } : {}),
            },
          }
        : {}),
      ...(open
        ? {
            openInvoice: {
              id: open.id,
              amountDueCents: open.amountDue,
              url: open.hostedUrl,
              ...(openCycle ? { [openCycle]: true as const } : {}),
              ...(replaced.has(open.id) ? { replaced: true as const } : {}),
            },
          }
        : {}),
      ...(telling
        ? {
            voidedRenewalCents: told.cents,
            ...(told.until ? { voidedRenewalUntil: told.until } : {}),
          }
        : {}),
      ...(untried
        ? {
            pendingRenewal: {
              id: untried.id,
              amountDueCents: untried.amountDue,
              current: untried.subscriptionId === sub?.id,
              ...(replaced.has(untried.id) ? { replaced: true as const } : {}),
            },
          }
        : {}),
      ...(args.duplicates ? { syncError: "SUBSCRIPTION_DUPLICATE" } : {}),
      // Dropped only when the whole conference succeeds (`syncSucceeded`): a price switch that
      // fails after this still counts as the next failure in a row.
      ...(account.syncRetry ? { syncRetry: account.syncRetry } : {}),
      // A read that began before the resumption was over may not show it yet (#1249).
      ...(account.resumingAt !== undefined && args.readAt < account.resumingAt + RESUME_TTL
        ? { resumingAt: account.resumingAt }
        : {}),
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
    // The legacy marks (`syncedAt`, `readAt`) leave the account at its next rewrite. So does
    // `closureWait`: Stripe answered, and a closure that waits again later has the whole limit.
    const { _id, _creationTime, syncedAt: _s, readAt: _r, ...stored } = account;
    if (!sameValue(stored, reconciled))
      await ctx.db.replace("billingAccounts", account._id, { ...reconciled, updatedAt: now });
    // The price switch is keyed by the previous conference, as when every conference rewrote the
    // account: each conference sends its own key.
    const previous = Math.max(account.updatedAt, last.syncedAt ?? 0);
    // A monthly subscription, even at a price that no longer verifies, moves to the verified
    // price of `renewalTier`. An annual one never moves to a monthly price, verified or not
    // (`annual` reads the yearly lookup key or interval): it would reset the anchor and charge at
    // once. Its renewal invoice stays `PRICE_UNKNOWN` until the yearly price verifies again.
    if (
      !sub ||
      !sub.itemId ||
      !renewalTier ||
      tier === renewalTier ||
      sub.cancelAtPeriodEnd ||
      ["canceled", "incomplete_expired"].includes(sub.status)
    )
      return null;
    if (annual) {
      // After an annual upgrade: up, from a verified yearly price to the verified yearly price
      // of the tier that a term bought by this subscription already reached, so its renewal is
      // the larger tier (ADR 0010, decision 9). Down only after that upgrade was withdrawn within
      // 7 days (`plans:undoTermUpgrade`): back to the yearly price of the tier the term returned
      // to, even across several upgrades withdrawn before this conference (#720). Never to a
      // monthly price.
      const yearly = args.annualPrices[renewalTier];
      if (priced?.cycle !== "annual" || !yearly) return null;
      const up = PLATFORM_PLANS[renewalTier].annualCents > PLATFORM_PLANS[priced.tier].annualCents;
      if (
        !(await termsInForce(ctx, args.organizationId, now)).some(
          (term) =>
            term.stripeSubscriptionId === sub.id &&
            termTierAt(term, now) === renewalTier &&
            (up || undoneDownTo(term, priced.tier, renewalTier)),
        )
      )
        return null;
      return {
        subscriptionId: sub.id,
        itemId: sub.itemId,
        priceId: yearly.priceId,
        key: `fnfe-renewal:${sub.id}:${yearly.priceId}:${previous}`,
        annual: true,
      };
    }
    // A renewal to the Essencial waits while its price is missing (#708); the subscription keeps
    // its price until a later conference, which the failure of this one schedules, finds it.
    // One whose own price no longer verifies has no other plan to leave: nothing waits.
    const priceId = args.prices[renewalTier]?.priceId;
    if (!priceId) return tier ? "unpriced" : null;
    return {
      subscriptionId: sub.id,
      itemId: sub.itemId,
      priceId,
      key: `fnfe-renewal:${sub.id}:${priceId}:${previous}`,
      annual: false,
    };
  },
});

/**
 * Whether the upgrades withdrawn from `term` lead from `from` down to `to`: each withdrawn upgrade
 * goes from the tier it bought back to the one it left, so two withdrawn in a row, Grande to
 * Intermediário and then to Essencial, take the renewal from Grande to Essencial.
 */
function undoneDownTo(
  term: Pick<Doc<"platformPlanTerms">, "undoneUpgrades">,
  from: typeof paidTier.type,
  to: typeof paidTier.type,
) {
  let tier = from;
  // Each step goes to a cheaper tier, so there are at most as many as tiers.
  for (let step = 0; step < 3 && tier !== to; step++) {
    const undone = term.undoneUpgrades?.findLast((row) => row.tier === tier);
    if (!undone) return false;
    tier = undone.fromTier;
  }
  return tier === to;
}

const INVOICE_PAGE = 20;
const MAX_INVOICE_PAGES = 10;
/**
 * The customer's invoices, newest first, page after page until a page holds one already weighed
 * (`billingGrants`) or Stripe has no more: a paid invoice that was not applied while 20 newer ones
 * arrived is still read. Then the older ones a conference left unsettled, each by its id (#1318):
 * their payment may come long after, with the notice lost. Until a conference recorded those
 * (`unsettled` null), the pages go to the end. Bounded at 200 invoices; past that, the newest ones
 * are weighed.
 */
async function listInvoices(
  ctx: Pick<ActionCtx, "runQuery">,
  cfg: BillingConfig,
  customerId: string,
  unsettled: readonly string[] | null,
) {
  const invoices: InvoiceFacts[] = [];
  const older: InvoiceFacts[] = [];
  const deleted: string[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_INVOICE_PAGES; page++) {
    const body = await stripeApi(cfg, "GET", "/v1/invoices", {
      customer: customerId,
      limit: INVOICE_PAGE,
      starting_after: after,
    });
    const facts = readInvoices(body);
    invoices.push(...facts);
    const ids = Array.isArray(body.data)
      ? body.data.flatMap((item: unknown) => {
          const id = obj(item)?.id;
          return typeof id === "string" ? [id] : [];
        })
      : [];
    after = ids.at(-1);
    if (body.has_more !== true || !after) break;
    if (
      unsettled &&
      (await ctx.runQuery(internal.billing.weighedAny, { invoiceIds: facts.map((f) => f.id) }))
    )
      break;
  }
  const listed = new Set(invoices.map((invoice) => invoice.id));
  for (const id of unsettled ?? []) {
    if (listed.has(id)) continue;
    try {
      const invoice = readInvoice(
        await stripeApi(cfg, "GET", `/v1/invoices/${encodeURIComponent(id)}`),
      );
      if (invoice) older.push(invoice);
    } catch (error) {
      if (!(error instanceof StripeApiError && error.status === 404)) throw error;
      deleted.push(id);
    }
  }
  return { invoices, older, deleted };
}
export const weighedAny = internalQuery({
  args: { invoiceIds: v.array(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    for (const invoiceId of args.invoiceIds) if (await invoiceWeighed(ctx, invoiceId)) return true;
    return false;
  },
});

/**
 * One whole conference; once it succeeds, the retries and the failed events it covers end. One
 * overtaken by a newer read did not do the whole work (the price switch is the newer one's), so it
 * leaves the retries as they are; so does one that could not void a replaced invoice. A failure is thrown and nothing here repeats it: only the callers
 * that schedule their own repetition (`sync`, `processEvent`) call this one, the others `syncAsked`.
 */
async function syncOrganization(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  organizationId: Id<"organizations">,
  cfg: BillingConfig,
) {
  const readAt = await syncOnce(ctx, organizationId, cfg);
  if (typeof readAt !== "number") return;
  await ctx.runMutation(internal.billing.syncSucceeded, {
    organizationId,
    livemode: cfg.livemode,
    readAt,
  });
}
/**
 * A conference nothing else repeats: the one a person asked for, or the one after a stop. Failed,
 * it is repeated by itself: it may have overtaken a scheduled one, which then left it the price
 * switch and ended (#1250, #1342).
 */
async function syncAsked(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  organizationId: Id<"organizations">,
  cfg: BillingConfig,
) {
  try {
    await syncOrganization(ctx, organizationId, cfg);
  } catch (error) {
    await ctx.runMutation(internal.billing.retrySync, {
      organizationId,
      livemode: cfg.livemode,
      code: failureCode(error),
    });
    throw error;
  }
}
/**
 * The conference after a stop already done at Stripe (`action`): its failure repeats only the
 * conference (`syncAsked`), never the stop.
 */
async function syncStopped(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  organizationId: Id<"organizations">,
  cfg: BillingConfig,
  action: string,
) {
  try {
    await syncAsked(ctx, organizationId, cfg);
  } catch (error) {
    if (!(error instanceof StripeApiError)) throw error;
    console.error(`billing.${action}.sync`, error.message);
  }
}
/**
 * Voids an unpaid renewal another subscription replaced (`replacedRenewals`), so Stripe never
 * charges it (#1414). It voids no draft, so one is finalized first without `auto_advance`: open, it
 * is not charged by itself, whatever happens to the void (#1415). Without an idempotency key: Stripe
 * voids only an open invoice, so a repeat does nothing, and a key would replay a refusal after its
 * cause is gone. Refused because it was paid or voided meanwhile, it is settled: the caller reads it
 * again, and money received waits for a person.
 */
async function voidInvoice(cfg: BillingConfig, { id, status }: InvoiceFacts) {
  const path = `/v1/invoices/${encodeURIComponent(id)}`;
  /** One step out of `from`: refused because the invoice already left it is no failure. */
  const step = async (from: string, action: string, params?: Params) => {
    try {
      await stripeApi(cfg, "POST", `${path}/${action}`, params);
    } catch (error) {
      if (!(error instanceof StripeApiError && error.definitive)) throw error;
      if ((await stripeApi(cfg, "GET", path)).status === from) throw error;
    }
  };
  if (status === "draft") await step("draft", "finalize", { auto_advance: false });
  await step("open", "void");
}
/**
 * Answers when the last read of the subscriptions and invoices began, or why the work is not whole:
 * overtaken (`stale`), or Stripe did not void a replaced invoice (`unvoided`), already scheduled to
 * be tried again.
 */
async function syncOnce(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  organizationId: Id<"organizations">,
  cfg: BillingConfig,
): Promise<number | "stale" | "unvoided"> {
  let readAt = Date.now();
  let rounds = 2;
  let left: "unvoided" | null = null;
  for (let round = 0; round < rounds; round++) {
    const target = await ctx.runQuery(internal.billing.syncTarget, {
      organizationId,
      livemode: cfg.livemode,
    });
    if (!target) return readAt;
    const { monthly: prices, annual: annualPrices } = await catalogPrices(cfg);
    // The sessions come first: one read complete here ended before the reads below, which then
    // bring the subscription it created. `readAt` comes after them, so a conference that recorded
    // a newer read also began it after that payment (#1219).
    const sessions = await Promise.all(
      target.sessions.map(async (sessionId) => {
        let session: Json;
        try {
          session = await stripeApi(
            cfg,
            "GET",
            `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
          );
        } catch (error) {
          if (error instanceof StripeApiError && error.status === 404)
            return { sessionId, status: "missing", invoiceId: null };
          throw error;
        }
        return {
          sessionId,
          status: typeof session.status === "string" ? session.status : "",
          invoiceId: ref(session.invoice) ?? null,
        };
      }),
    );
    readAt = Date.now();
    const [subscriptions, { invoices, older, deleted }] = await Promise.all([
      stripeApi(cfg, "GET", "/v1/subscriptions", {
        customer: target.customerId,
        status: "all",
        limit: 10,
      }),
      listInvoices(ctx, cfg, target.customerId, target.unsettledInvoices),
    ]);
    const listed = readSubscriptions(subscriptions, target.customerId).anchors;
    const ours = (invoice: InvoiceFacts) => invoice.customerId === target.customerId;
    const facts = invoices.filter(ours);
    const olderFacts = older.filter(ours);
    // The list holds at most 10 subscriptions, and one created while it was read (a Checkout
    // completing) may be missing: an invoice's own subscription is then read by its id, so its
    // anchor is known and the account records it as if listed (#1219). One that failed to load, or
    // came without an anchor, leaves the invoice for the next reconciliation; one Stripe says is
    // gone (404), or another customer's, never will anchor it, so it gets the anchor -1, which no
    // line matches: the paid invoice goes to review (`INVOICE_UNEXPECTED`) instead of waiting
    // forever.
    const missing = new Set(
      [...facts, ...olderFacts].flatMap((invoice) =>
        invoice.subscriptionId &&
        !listed.some((item) => item.subscriptionId === invoice.subscriptionId)
          ? [invoice.subscriptionId]
          : [],
      ),
    );
    const found: Json[] = [];
    const gone: typeof listed = [];
    for (const subscriptionId of missing) {
      let body: Json;
      try {
        body = await stripeApi(
          cfg,
          "GET",
          `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
        );
      } catch (error) {
        if (error instanceof StripeApiError && error.status === 404) {
          gone.push({ subscriptionId, anchor: -1 });
          continue;
        }
        throw error;
      }
      // Another customer's subscription never anchors this one's invoice.
      const customer = typeof body.customer === "string" ? body.customer : null;
      if (customer !== null && customer !== target.customerId)
        gone.push({ subscriptionId, anchor: -1 });
      else found.push(body);
    }
    // One listed without its anchor was read again by id: the newer read replaces it.
    const { current, duplicates, live, annualIds, anchors } = readSubscriptions(
      {
        data: [
          ...found,
          ...list(subscriptions).filter((item) => !found.some((body) => body.id === item.id)),
        ],
      },
      target.customerId,
    );
    const renewingSubscriptions = live.filter((sub) => !sub.cancelAtPeriodEnd).map((sub) => sub.id);
    const catalog = { prices, annualPrices, annualSubscriptions: annualIds };
    const change = await ctx.runMutation(internal.billing.reconcile, {
      organizationId,
      livemode: cfg.livemode,
      customerId: target.customerId,
      readAt,
      subscription: current,
      duplicates,
      invoices: facts,
      olderInvoices: olderFacts,
      deletedInvoices: deleted,
      ...catalog,
      liveSubscriptions: live.map((sub) => sub.id),
      renewingSubscriptions,
      anchors: [...anchors, ...gone],
      sessions,
    });
    // A monthly that renews beside an annual term in force: the annual replaced it when it was paid
    // (ADR 0012), and each month it charged would be blocked with the money taken (#1249). It stops
    // renewing, as "Cancelar renovação" does, and its paid month is left alone. Checked after the
    // annual was paid, never on an open Checkout, which may be abandoned, and by an overtaken
    // conference too: it may be the one that granted the term.
    const monthlies = live.filter(
      (sub) =>
        !sub.annual &&
        pricedTier(prices, annualPrices, sub.priceId)?.cycle !== "annual" &&
        !sub.cancelAtPeriodEnd &&
        sub.status !== "incomplete",
    );
    // A renewal not paid yet that another subscription replaced, refused or still to be charged, is
    // voided for the same reason (#1414, #1415, #1437), and only once that one was granted: not
    // paid, expired or held for a person, it brings nothing.
    const unpaid = [...facts, ...olderFacts].filter(
      (invoice) =>
        chargeableRenewal(
          invoice,
          live.map((sub) => sub.id),
        ) && unpaidRenewal(invoice, catalog),
    );
    const { annualPaid, invoices: voidable } =
      monthlies.length + unpaid.length > 0
        ? await ctx.runQuery(internal.billing.replacedByPaid, {
            organizationId,
            asOf: Date.now(),
            read: [...facts, ...olderFacts],
            ...catalog,
            renewingSubscriptions,
          })
        : { annualPaid: false, invoices: [] };
    const replaced = annualPaid ? monthlies : [];
    for (const sub of replaced)
      await stripeApi(cfg, "POST", `/v1/subscriptions/${encodeURIComponent(sub.id)}`, {
        cancel_at_period_end: true,
      });
    // One Stripe did not void holds back nothing else, nor what a person asked for: the annual was
    // already granted, and the conference is repeated until the void is done (`retrySync`).
    let settled = 0;
    let unvoided: StripeApiError | undefined;
    for (const invoice of unpaid.filter(({ id }) => voidable.includes(id)))
      try {
        await voidInvoice(cfg, invoice);
        settled++;
      } catch (error) {
        if (!(error instanceof StripeApiError)) throw error;
        unvoided = error;
      }
    // Read once more to record what was voided, in the second round too: no event may ask for it.
    if (settled) rounds = Math.min(3, round + 2);
    left = unvoided ? "unvoided" : null;
    if (unvoided) {
      console.error("billing.voidInvoice", unvoided.message);
      await ctx.runMutation(internal.billing.retrySync, {
        organizationId,
        livemode: cfg.livemode,
        code: unvoided.message,
      });
    }
    // Overtaken, it is still the only one that knows of the void.
    if (change === "stale") {
      if (settled && round + 1 < rounds) continue;
      return change;
    }
    if (change === "unpriced") throw new StripeApiError(0, "PRICE_MISMATCH");
    if (!change && !replaced.length && !settled) return left ?? readAt;
    // Without proration: the period already paid keeps its plan, the next one bills the new
    // price. Both cycles say so explicitly: same interval, same anchor, so the renewal stays on
    // the anniversary of the signing (ADR 0012).
    if (change)
      await stripeApi(
        cfg,
        "POST",
        `/v1/subscriptions/${encodeURIComponent(change.subscriptionId)}`,
        {
          "items[0][id]": change.itemId,
          "items[0][price]": change.priceId,
          proration_behavior: "none",
          billing_cycle_anchor: "unchanged",
        },
        change.key,
      );
  }
  return left ?? readAt;
}
/**
 * What the payments granted so far replaced: the monthlies that renew, when a term bought by a card
 * subscription is in force or scheduled at `asOf`, and the invoices of `replacedRenewals`.
 */
export const replacedByPaid = internalQuery({
  args: {
    ...scope,
    asOf: v.number(),
    read: v.array(invoiceFacts),
    ...catalogValue,
    renewingSubscriptions: v.array(v.string()),
  },
  returns: v.object({ annualPaid: v.boolean(), invoices: v.array(v.string()) }),
  handler: async (ctx, args) => ({
    annualPaid: (await termsInForce(ctx, args.organizationId, args.asOf)).some(
      (term) => term.stripeSubscriptionId !== undefined,
    ),
    invoices: [
      ...(await replacedRenewals(
        ctx,
        args.organizationId,
        args.asOf,
        args.read,
        args,
        args.renewingSubscriptions,
      )),
    ],
  }),
});

/** Wait before the n-th retry: 1 min, 4 min, 16 min… up to 6 h. */
const retryDelay = (attempts: number) => Math.min(60_000 * 4 ** (attempts - 1), 6 * 60 * 60_000);
/** The code a failed conference leaves: Stripe's answer, a broken configuration or the rest. */
function failureCode(error: unknown) {
  if (error instanceof StripeApiError) return error.message;
  if (error instanceof Error && error.message.startsWith("Invalid platform configuration"))
    return "BILLING_CONFIG_INVALID";
  return "SYNC_FAILED";
}

/** The mode of the account whose conference is failing (`syncRetry`), or null. */
export const syncPending = internalQuery({
  args: scope,
  returns: v.union(v.boolean(), v.null()),
  handler: async (ctx, args) =>
    (
      await ctx.db
        .query("billingAccounts")
        .withIndex("by_organizationId_and_livemode", (q) =>
          q.eq("organizationId", args.organizationId),
        )
        .take(2)
    ).find((account) => account.syncRetry)?.livemode ?? null,
});
/**
 * Scheduled after each paid period, by the retries and by the events; quietly does nothing
 * without billing. A failure schedules the next try (`retrySync`) instead of being lost.
 */
export const sync = internalAction({
  args: scope,
  returns: v.null(),
  handler: async (ctx, args) => {
    let livemode: boolean | undefined;
    try {
      const cfg = config();
      if (!cfg) {
        // Billing off asks nothing of Stripe, but a conference already failing is not dropped by the
        // keys missing for a while, as when they are being replaced.
        const pending = await ctx.runQuery(internal.billing.syncPending, args);
        if (pending === null) return null;
        livemode = pending;
        throw new StripeApiError(0, "BILLING_DISABLED");
      }
      livemode = cfg.livemode;
      await syncOrganization(ctx, args.organizationId, cfg);
    } catch (error) {
      const code = failureCode(error);
      console.error("billing.sync", code);
      await ctx.runMutation(internal.billing.retrySync, {
        organizationId: args.organizationId,
        ...(livemode === undefined ? {} : { livemode }),
        code,
      });
    }
    return null;
  },
});

/**
 * A conference that failed (Stripe down, a price that no longer verifies, a broken
 * configuration) runs again for the organization with a growing wait, capped at 6 h, until one
 * succeeds: `reconcile` then drops `syncRetry`. A paid renewal is not left for a person to find.
 * One chain per organization: a failure while the next try is already scheduled changes nothing.
 * Without the livemode (configuration unreadable), the organization's first account carries it.
 */
async function scheduleSyncRetry(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  livemode: boolean | undefined,
  code: string,
) {
  const account =
    livemode === undefined
      ? await ctx.db
          .query("billingAccounts")
          .withIndex("by_organizationId_and_livemode", (q) =>
            q.eq("organizationId", organizationId),
          )
          .first()
      : await accountOf(ctx, organizationId, livemode);
  if (!account) return;
  const now = Date.now();
  const retry = account.syncRetry;
  if (retry && retry.nextAt > now) return;
  const attempts = (retry?.attempts ?? 0) + 1;
  const delay = retryDelay(attempts);
  await ctx.db.patch("billingAccounts", account._id, {
    syncRetry: { code, attempts, since: retry?.since ?? now, nextAt: now + delay },
  });
  await ctx.scheduler.runAfter(delay, internal.billing.sync, { organizationId });
  // Every try from here on is recorded, and the channel e-mails once while they go on. One alert
  // per cause, not per organization: a broken key fails them all (`conferenceFailures`).
  if (attempts > STOP_ATTEMPTS)
    await recordPlatformError(
      ctx,
      { source: "convex", kind: "BillingConferenceFailed", where: "billing:sync" },
      "server",
      code,
    );
}
export const retrySync = internalMutation({
  args: { ...scope, livemode: v.optional(v.boolean()), code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await scheduleSyncRetry(ctx, args.organizationId, args.livemode, args.code);
    return null;
  },
});

/** A refund or a dispute of a known customer waits for a person (decision of 28/10/2026). */
const REVIEW_TYPES = ["charge.refunded", "charge.dispute.created", "charge.dispute.closed"];
/** Failed events settled per transaction. */
const SETTLE_BATCH = 50;
const settlement = { ...scope, livemode: v.boolean(), until: v.number() };
/**
 * Settles the organization's `failed` events of one mode as processed, because they were for
 * reading Stripe again. A refund or dispute is still flagged for review, unless the operator
 * already settled it. Only those that failed up to `until`, when the conference began reading: for
 * a later failure `finishEvent` has another one scheduled, and if that one is overtaken (`stale`),
 * the one that overtook it read after the failure too. A settled event leaves the range read, so
 * each batch goes on from the last without a cursor, and a repeated one finds nothing (#1252).
 */
async function settleFailed(ctx: MutationCtx, args: ObjectType<typeof settlement>) {
  const failed = await ctx.db
    .query("billingEvents")
    .withIndex("by_organizationId_and_livemode_and_state_and_updatedAt", (q) =>
      q
        .eq("organizationId", args.organizationId)
        .eq("livemode", args.livemode)
        .eq("state", "failed")
        .lte("updatedAt", args.until),
    )
    .take(SETTLE_BATCH);
  for (const event of failed)
    await ctx.db.patch("billingEvents", event._id, {
      state: "processed",
      review: !event.resolvedBy && REVIEW_TYPES.includes(event.type),
      updatedAt: Date.now(),
    });
  if (failed.length === SETTLE_BATCH)
    await ctx.scheduler.runAfter(0, internal.billing.settleFailedEvents, args);
}
/** The next batch of `settleFailed`; it leaves the retries alone, which may be newer by then. */
export const settleFailedEvents = internalMutation({
  args: settlement,
  returns: v.null(),
  handler: async (ctx, args) => {
    await settleFailed(ctx, args);
    return null;
  },
});
/** A whole conference succeeded: the retries stop, and the failed events it covers are settled. */
export const syncSucceeded = internalMutation({
  args: { ...scope, livemode: v.boolean(), readAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Every account of the organization: a retry recorded without the mode (configuration
    // unreadable) may sit on the other one.
    const accounts = await ctx.db
      .query("billingAccounts")
      .withIndex("by_organizationId_and_livemode", (q) =>
        q.eq("organizationId", args.organizationId),
      )
      .take(4);
    for (const account of accounts)
      if (account.syncRetry)
        await ctx.db.patch("billingAccounts", account._id, { syncRetry: undefined });
    const { readAt: until, ...rest } = args;
    await settleFailed(ctx, { ...rest, until });
    return null;
  },
});

const MAX_EVENT_ATTEMPTS = 8;
async function organizationOf(ctx: MutationCtx, customerId: string | undefined) {
  if (!customerId) return undefined;
  const account = await ctx.db
    .query("billingAccounts")
    .withIndex("by_customerId", (q) => q.eq("customerId", customerId))
    .first();
  return account?.organizationId;
}
/**
 * Records an authenticated event once. Its processing reads Stripe again, so order is moot. It
 * does not read the customer's account: a conference rewriting the account at the same moment
 * does not collide with it (#600); `processEvent` finds the organization. An event of the other
 * mode, which nothing processes, is the exception: it reads the account to keep its organization.
 */
export const recordEvent = internalMutation({
  args: {
    stripeEventId: v.string(),
    type: v.string(),
    livemode: v.boolean(),
    objectId: v.string(),
    customerId: v.optional(v.string()),
    chargeId: v.optional(v.string()),
    amountCents: v.optional(v.number()),
    review: v.optional(v.string()),
    modeMatches: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (
      await ctx.db
        .query("billingEvents")
        .withIndex("by_stripeEventId", (q) => q.eq("stripeEventId", args.stripeEventId))
        .first()
    )
      return false;
    const { review, modeMatches, ...fields } = args;
    const now = Date.now();
    const ignored = !modeMatches ? "LIVEMODE_MISMATCH" : null;
    const organizationId = ignored ? await organizationOf(ctx, args.customerId) : undefined;
    const id = await ctx.db.insert("billingEvents", {
      ...fields,
      ...(organizationId ? { organizationId } : {}),
      state: ignored ? "ignored" : "received",
      ...(ignored ? { code: ignored } : review ? { code: review } : {}),
      review: false,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    });
    if (!ignored) await ctx.scheduler.runAfter(0, internal.billing.processEvent, { eventId: id });
    return true;
  },
});
export const eventTarget = internalQuery({
  args: { eventId: v.id("billingEvents") },
  returns: v.union(
    v.null(),
    v.object({
      organizationId: v.union(v.id("organizations"), v.null()),
      chargeId: v.union(v.string(), v.null()),
      customerId: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const event = await ctx.db.get("billingEvents", args.eventId);
    if (!event || event.state !== "received") return null;
    return {
      organizationId: event.organizationId ?? null,
      chargeId: event.chargeId ?? null,
      customerId: event.customerId ?? null,
    };
  },
});
/**
 * Ends one event. A refund or a dispute of a known customer waits for a person from its first
 * attempt, even if the conference keeps failing (#399); it never moves the plan by itself
 * (decision of 28/10/2026). An unknown customer is not ours to act upon.
 */
export const finishEvent = internalMutation({
  args: {
    eventId: v.id("billingEvents"),
    customerId: v.optional(v.string()),
    /** The organization `processEvent` found, so this mutation need not read the account. */
    organizationId: v.optional(v.id("organizations")),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get("billingEvents", args.eventId);
    if (!event || event.state !== "received") return null;
    const now = Date.now();
    // The organization the processing found; without it (configuration unreadable), the customer
    // recorded, or the one a dispute's charge named, finds it.
    const organizationId =
      event.organizationId ??
      args.organizationId ??
      (await organizationOf(ctx, args.customerId ?? event.customerId));
    // Flagged whether or not the conference succeeds: a person must answer a dispute in time.
    const review = !!organizationId && !event.resolvedBy && REVIEW_TYPES.includes(event.type);
    const found = {
      ...(organizationId ? { organizationId } : {}),
      ...(args.customerId && !event.customerId ? { customerId: args.customerId } : {}),
    };
    if (args.error) {
      const attempts = event.attempts + 1;
      if (attempts >= MAX_EVENT_ATTEMPTS) {
        await ctx.db.patch("billingEvents", event._id, {
          ...found,
          state: "failed",
          error: args.error,
          review,
          attempts,
          updatedAt: now,
        });
        // The organization's conference keeps being retried; its success settles this event.
        if (organizationId)
          await scheduleSyncRetry(ctx, organizationId, event.livemode, args.error);
        return null;
      }
      await ctx.db.patch("billingEvents", event._id, {
        ...found,
        attempts,
        error: args.error,
        review,
        updatedAt: now,
      });
      await ctx.scheduler.runAfter(retryDelay(attempts), internal.billing.processEvent, {
        eventId: event._id,
      });
      return null;
    }
    await ctx.db.patch("billingEvents", event._id, {
      ...found,
      state: organizationId ? "processed" : "ignored",
      ...(organizationId ? {} : { code: "UNKNOWN_CUSTOMER" }),
      review,
      attempts: event.attempts + 1,
      updatedAt: now,
    });
    return null;
  },
});
export const processEvent = internalAction({
  args: { eventId: v.id("billingEvents") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const target = await ctx.runQuery(internal.billing.eventTarget, args);
    if (!target) return null;
    let customerId = target.customerId ?? undefined;
    let organizationId: Id<"organizations"> | undefined = target.organizationId ?? undefined;
    try {
      // Inside the try: a broken configuration ends the event with its code, after the retries.
      const cfg = config();
      if (!cfg) {
        await ctx.runMutation(internal.billing.finishEvent, { ...args, error: "BILLING_DISABLED" });
        return null;
      }
      // A dispute names only the charge; the charge names the customer.
      if (!customerId && target.chargeId) {
        const charge = await stripeApi(
          cfg,
          "GET",
          `/v1/charges/${encodeURIComponent(target.chargeId)}`,
        );
        if (typeof charge.customer === "string") customerId = charge.customer;
      }
      if (!organizationId && customerId)
        organizationId =
          (await ctx.runQuery(internal.billing.organizationOfCustomer, { customerId })) ??
          undefined;
      if (organizationId) await syncOrganization(ctx, organizationId, cfg);
      await ctx.runMutation(internal.billing.finishEvent, { ...args, customerId, organizationId });
    } catch (error) {
      const code = failureCode(error);
      console.error("billing.event", code);
      await ctx.runMutation(internal.billing.finishEvent, {
        ...args,
        customerId,
        organizationId,
        error: code,
      });
    }
    return null;
  },
});
export const organizationOfCustomer = internalQuery({
  args: { customerId: v.string() },
  returns: v.union(v.null(), v.id("organizations")),
  handler: async (ctx, args) =>
    (
      await ctx.db
        .query("billingAccounts")
        .withIndex("by_customerId", (q) => q.eq("customerId", args.customerId))
        .first()
    )?.organizationId ?? null,
});

/** The operator settles a refund, dispute or blocked payment outside the platform, then marks it. */
export const resolveReview = internalMutation({
  args: {
    eventId: v.optional(v.id("billingEvents")),
    grantId: v.optional(v.id("billingGrants")),
    actor: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    requirePlatformEnvironment();
    if (
      !args.actor.trim() ||
      args.actor.length > 120 ||
      [args.eventId, args.grantId].filter(Boolean).length !== 1
    )
      deny("INVALID_REQUEST");
    if (args.eventId) {
      const event = await ctx.db.get("billingEvents", args.eventId);
      if (!event) deny("NOT_FOUND");
      // A `failed` event settled by a person is done: it leaves `failedEvents`.
      await ctx.db.patch("billingEvents", event._id, {
        ...(event.state === "failed" ? { state: "processed" as const } : {}),
        review: false,
        resolvedBy: args.actor,
        updatedAt: Date.now(),
      });
    } else {
      const grant = await ctx.db.get("billingGrants", args.grantId!);
      if (!grant || !needsPerson(grant)) deny("NOT_FOUND");
      await ctx.db.patch("billingGrants", grant._id, { resolvedBy: args.actor });
    }
    return null;
  },
});

/**
 * Times one alert is recorded, within 12 hours: the channel e-mails again only when the same alert
 * is recorded again, so one that failed or met a ceiling goes then.
 */
const REPORTS = 4;
/** Wait before an alert is recorded for the n-th time after the first. */
const reportDelay = (attempt: number) => attempt * 2 * 60 * 60 * 1000;
/**
 * Tells the operator that a payment waits for a person: the owner closed the organization with one
 * (`organizationClosure.close`, #1312), or one was blocked, after the closure or in an organization
 * still open, which cannot contract by card until it is settled (`applyInvoice`, #1333). The name
 * is of the first case; jobs already scheduled call it. The alert names nobody;
 * `operatorSummary:heldPayments` lists the payments, also after the purge. A different set of
 * payments is another alert, recorded again (`REPORTS`) while one of its payments is still held
 * (`grantIds`, the ones first told). Past these 12 hours the daily reminder goes on
 * (`remindHeldPayments`).
 */
export const reportHeldAfterClosure = internalMutation({
  args: {
    ...scope,
    attempt: v.number(),
    grantIds: v.optional(v.array(v.id("billingGrants"))),
  },
  returns: v.null(),
  handler: async (ctx, { organizationId, attempt, grantIds: told }) => {
    const held = (await heldPayments(ctx, organizationId)).map((grant) => grant._id);
    const grantIds = told ?? held;
    if (!grantIds.some((id) => held.includes(id))) return null;
    await armReminder(ctx);
    console.warn(JSON.stringify({ type: "organization.held-payment", organizationId, grantIds }));
    await recordPlatformError(
      ctx,
      {
        source: "convex",
        kind: (await closureOf(ctx, organizationId))
          ? "ClosedOrganizationHeldPayment"
          : "HeldPayment",
        where: "billing:reportHeldAfterClosure",
      },
      "server",
      grantIds.join(),
    );
    if (attempt + 1 < REPORTS)
      await ctx.scheduler.runAfter(
        reportDelay(attempt + 1),
        internal.billing.reportHeldAfterClosure,
        { organizationId, attempt: attempt + 1, grantIds },
      );
    return null;
  },
});

const flaggedStop = v.union(
  v.object({ stop: v.literal("stopForClosure"), organizationId: v.id("organizations") }),
  v.object({
    stop: v.literal("stopTermRenewal"),
    organizationId: v.id("organizations"),
    subscriptionId: v.string(),
  }),
  v.object({ stop: v.literal("stopBlockedAnnual"), grantId: v.id("billingGrants") }),
  v.object({ stop: v.literal("expireCheckout"), sessionId: v.string() }),
);
/** Whether the stop still waits for a person: its flag goes once a repetition does it. */
async function stillFlagged(ctx: MutationCtx, flagged: Infer<typeof flaggedStop>) {
  switch (flagged.stop) {
    case "stopForClosure":
      return !!(await closureOf(ctx, flagged.organizationId))?.billingStopFailed;
    case "stopTermRenewal":
      return !!(
        await ctx.db
          .query("platformPlanTerms")
          .withIndex("by_organizationId_and_rescission_renewalStopFailed_at", (q) =>
            q
              .eq("organizationId", flagged.organizationId)
              .gte("rescission.renewalStopFailed.at", 0),
          )
          .take(20)
      ).some((term) => term.stripeSubscriptionId === flagged.subscriptionId);
    case "stopBlockedAnnual":
      return (
        (await ctx.db.get("billingGrants", flagged.grantId))?.subscriptionStop?.state === "failed"
      );
    case "expireCheckout":
      return (
        (
          await ctx.db
            .query("billingCheckouts")
            .withIndex("by_sessionId", (q) => q.eq("sessionId", flagged.sessionId))
            .unique()
        )?.expiry === "failed"
      );
  }
}
/**
 * Tells the operator that the retries of a stop ran out and Stripe may still charge. The alert says
 * which stop, never whose: the lists of the operator do (`closureStopFailures`,
 * `subscriptionStopFailures`, `checkoutExpiryFailures`). Each one stopped is an alert of its own.
 * Past these 12 hours the daily reminder goes on (`remindHeldPayments`).
 */
export const reportStopFailed = internalMutation({
  args: { flagged: flaggedStop, attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { flagged, attempt }) => {
    if (!(await stillFlagged(ctx, flagged))) return null;
    await armReminder(ctx);
    const { stop, ...subject } = flagged;
    await recordPlatformError(
      ctx,
      { source: "convex", kind: "BillingStopFailed", where: `billing:${stop}` },
      "server",
      Object.values(subject).join(),
    );
    if (attempt + 1 < REPORTS)
      await ctx.scheduler.runAfter(reportDelay(attempt + 1), internal.billing.reportStopFailed, {
        flagged,
        attempt: attempt + 1,
      });
    return null;
  },
});
const reportStop = (ctx: MutationCtx, flagged: Infer<typeof flaggedStop>) =>
  ctx.scheduler.runAfter(0, internal.billing.reportStopFailed, { flagged, attempt: 0 });

/**
 * Reminds the operator once a day while a payment (#1432) or a charge Stripe did not let stop
 * (#1523), of any organization, waits for a person: one e-mail of each kind. Like the first alert,
 * it names nobody. One that could not be sent waits for the next day's. The name is of the first
 * kind; jobs already scheduled call it.
 */
export const remindHeldPayments = internalMutation({
  args: { dueAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { dueAt }) => {
    const reminder = await nextReminder(ctx, dueAt);
    for (const [due, kind] of [
      [reminder?.held, "HeldPaymentReminder"],
      [reminder?.stops, "BillingStopReminder"],
    ] as const)
      if (reminder && due)
        await recordPlatformError(
          ctx,
          { source: "convex", kind, where: "billing:remindHeldPayments" },
          "server",
          reminder.key,
        );
    return null;
  },
});

/**
 * How many rows each operator list below returns; `capped` says there are more, which show up as
 * these are settled.
 */
const OPERATOR_CAP = { events: 100, closures: 50, checkouts: 50, conferences: 50, stops: 50 };
/**
 * For the operator: the organizations whose conference with Stripe keeps failing, the ones failing
 * for longest first. Each is repeated by itself until it succeeds (`retrySync`), and leaves then.
 */
export const conferenceFailures = internalQuery({
  args: {},
  returns: v.object({
    conferences: v.array(
      v.object({
        organizationId: v.id("organizations"),
        code: v.string(),
        attempts: v.number(),
        since: v.number(),
        nextAt: v.number(),
      }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    const accounts = await ctx.db
      .query("billingAccounts")
      .withIndex("by_syncRetry_since", (q) => q.gte("syncRetry.since", 0))
      .take(OPERATOR_CAP.conferences + 1);
    return {
      conferences: accounts
        .slice(0, OPERATOR_CAP.conferences)
        .flatMap(({ organizationId, syncRetry }) =>
          syncRetry ? [{ organizationId, ...syncRetry }] : [],
        ),
      capped: accounts.length > OPERATOR_CAP.conferences,
    };
  },
});
/**
 * For the operator: the events whose attempts ran out, newest first. One of a known organization
 * is settled by its next successful conference (`retrySync`); one without an organization (its
 * customer could not be read) waits for a person, who marks it with `resolveReview`. A refund or
 * dispute of a known organization also stays among its reviews until a person settles it (#399).
 */
export const failedEvents = internalQuery({
  args: {},
  returns: v.object({
    events: v.array(
      v.object({
        eventId: v.id("billingEvents"),
        stripeEventId: v.string(),
        type: v.string(),
        organizationId: v.union(v.id("organizations"), v.null()),
        error: v.union(v.string(), v.null()),
        attempts: v.number(),
        updatedAt: v.number(),
      }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    requirePlatformEnvironment();
    const rows = await ctx.db
      .query("billingEvents")
      .withIndex("by_state", (q) => q.eq("state", "failed"))
      .order("desc")
      .take(OPERATOR_CAP.events + 1);
    return {
      events: rows.slice(0, OPERATOR_CAP.events).map((event) => ({
        eventId: event._id,
        stripeEventId: event.stripeEventId,
        type: event.type,
        organizationId: event.organizationId ?? null,
        // Events failed before `error` existed kept the code there.
        error: event.error ?? event.code ?? null,
        attempts: event.attempts,
        updatedAt: event.updatedAt,
      })),
      capped: rows.length > OPERATOR_CAP.events,
    };
  },
});

/** Retries before a stop is flagged for a person, and before a failing conference is told. */
const STOP_ATTEMPTS = 5;
/** Closed Checkouts of the organization whose session may still be paid (`expiry`). */
export const unexpiredCheckouts = internalQuery({
  args: scope,
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const rows = [];
    for (const expiry of ["pending", "failed"] as const)
      rows.push(
        ...(await ctx.db
          .query("billingCheckouts")
          .withIndex("by_expiry_and_organizationId", (q) =>
            q.eq("expiry", expiry).eq("organizationId", args.organizationId),
          )
          .order("desc")
          .take(20)),
      );
    return rows.flatMap((row) => (row.sessionId ? [row.sessionId] : []));
  },
});
/** The Stripe modes in which the organization has a Customer. */
export const accountModes = internalQuery({
  args: scope,
  returns: v.array(v.boolean()),
  handler: async (ctx, args) =>
    (
      await ctx.db
        .query("billingAccounts")
        .withIndex("by_organizationId_and_livemode", (q) =>
          q.eq("organizationId", args.organizationId),
        )
        .take(2)
    ).map((account) => account.livemode),
});
/**
 * The configuration a stop asks Stripe with, or null when the organization has no Customer: billing
 * was never on for it, or its rows were purged. With a Customer, a configuration that is broken,
 * absent or of test mode over a live Customer fails the stop as a Stripe failure does: it is
 * retried and then flagged, never dropped (#1437).
 */
async function stopConfig(
  ctx: Pick<ActionCtx, "runQuery">,
  organizationId: Id<"organizations">,
): Promise<BillingConfig | null> {
  const modes = await ctx.runQuery(internal.billing.accountModes, { organizationId });
  if (!modes.length) return null;
  let cfg: BillingConfig | null;
  try {
    cfg = config();
  } catch (error) {
    throw new StripeApiError(0, failureCode(error));
  }
  if (!cfg) throw new StripeApiError(0, "BILLING_DISABLED");
  if (!cfg.livemode && modes.includes(true)) throw new StripeApiError(0, "BILLING_MODE_MISMATCH");
  return cfg;
}
/**
 * A closed organization is not charged again. Its open Checkout expires, as one closed before whose
 * expiry Stripe has not confirmed (#1203), and every subscription Stripe still has live for the
 * Customer ends at once, without an automatic refund of the month already paid (refunds are a
 * person's decision). Stripe is read whatever the account says locally, which may not have seen
 * the subscription yet (#400). A Stripe failure is retried with a growing wait; after the last
 * attempt the closure is flagged (`billingStopFailed`, listed by `billing:closureStopFailures`),
 * and the operator runs this again with `attempt: 0`, which clears the flag once Stripe has no
 * live subscription left and no session still to expire.
 */
export const stopForClosure = internalAction({
  args: { ...scope, attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    let cfg: BillingConfig | null;
    try {
      cfg = await stopConfig(ctx, args.organizationId);
      if (!cfg) return null;
      const target = await ctx.runQuery(internal.billing.syncTarget, {
        organizationId: args.organizationId,
        livemode: cfg.livemode,
      });
      if (!target) return null;
      const unexpired: string[] = await ctx.runQuery(internal.billing.unexpiredCheckouts, {
        organizationId: args.organizationId,
      });
      // A Checkout paid after this would start a new subscription: it expires first, and one
      // completed meanwhile left its subscription for the listing below. One Stripe does not
      // expire must not hold back the cancellation (#1228): its error waits, and the retry then
      // also cancels what a payment meanwhile started.
      let refused: StripeApiError | undefined;
      for (const sessionId of [...target.sessions, ...unexpired])
        try {
          await expireSession(cfg, sessionId);
          await ctx.runMutation(internal.billing.checkoutExpired, { sessionId });
        } catch (error) {
          if (!(error instanceof StripeApiError)) throw error;
          refused = error;
        }
      // Without `status`, Stripe lists the subscriptions not yet canceled; each page is cancelled
      // before the next listing, which then starts past them.
      for (let more = true; more;) {
        const body = await stripeApi(cfg, "GET", "/v1/subscriptions", {
          customer: target.customerId,
          limit: 100,
        });
        const live = readSubscriptions(body, target.customerId).live;
        for (const subscription of live)
          await stripeApi(
            cfg,
            "DELETE",
            `/v1/subscriptions/${encodeURIComponent(subscription.id)}`,
          );
        more = body.has_more === true && live.length > 0;
      }
      if (refused) throw refused;
    } catch (error) {
      if (!(error instanceof StripeApiError)) throw error;
      console.error("billing.stopForClosure", error.message);
      if (args.attempt >= STOP_ATTEMPTS)
        await ctx.runMutation(internal.billing.markClosureStop, {
          organizationId: args.organizationId,
          code: "SUBSCRIPTION_STOP_FAILED",
        });
      else await ctx.runMutation(internal.billing.retryClosure, args);
      return null;
    }
    await ctx.runMutation(internal.billing.markClosureStop, {
      organizationId: args.organizationId,
      code: null,
    });
    await syncStopped(ctx, args.organizationId, cfg, "stopForClosure");
    return null;
  },
});
export const markClosureStop = internalMutation({
  args: { ...scope, code: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const closure = await closureOf(ctx, args.organizationId);
    if (!closure || (args.code === null && !closure.billingStopFailed)) return null;
    await ctx.db.patch("organizationClosures", closure._id, {
      billingStopFailed: args.code === null ? undefined : { at: Date.now(), code: args.code },
    });
    if (args.code !== null)
      await reportStop(ctx, { stop: "stopForClosure", organizationId: args.organizationId });
    return null;
  },
});
/**
 * Closed organizations whose card subscription `stopForClosure` could not cancel, or whose Checkout
 * it could not expire, oldest first: Stripe may still charge them. The flag goes only when the
 * operator runs `stopForClosure` again with `attempt: 0` and it finds nothing live, also after a cancellation made at Stripe.
 */
export const closureStopFailures = internalQuery({
  args: {},
  returns: v.object({
    organizations: v.array(
      v.object({ organizationId: v.id("organizations"), at: v.number(), code: v.string() }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    const closures = await ctx.db
      .query("organizationClosures")
      .withIndex("by_billingStopFailed_at", (q) => q.gte("billingStopFailed.at", 0))
      .take(OPERATOR_CAP.closures + 1);
    return {
      organizations: closures
        .slice(0, OPERATOR_CAP.closures)
        .flatMap((closure) =>
          closure.billingStopFailed
            ? [{ organizationId: closure.organizationId, ...closure.billingStopFailed }]
            : [],
        ),
      capped: closures.length > OPERATOR_CAP.closures,
    };
  },
});
/**
 * Cancels the subscription `subscriptionId` at once, without proration or refund, when Stripe
 * still has it live for `customerId`. One already ended, unknown to Stripe or of another Customer
 * is left alone, so a repeat does nothing new.
 */
async function cancelSubscription(cfg: BillingConfig, customerId: string, subscriptionId: string) {
  const path = `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`;
  let subscription: Record<string, unknown> | null = null;
  try {
    subscription = await stripeApi(cfg, "GET", path);
  } catch (error) {
    // Unknown to Stripe: nothing left to charge.
    if (!(error instanceof StripeApiError && error.status === 404)) throw error;
  }
  const customer = subscription?.customer;
  const status = subscription?.status;
  if (
    subscription &&
    (customer === customerId ||
      (typeof customer === "object" &&
        customer !== null &&
        (customer as { id?: unknown }).id === customerId)) &&
    typeof status === "string" &&
    !ENDED_STATUSES.includes(status)
  )
    await stripeApi(cfg, "DELETE", path);
}
/**
 * A rescinded card term is not renewed (`plans:rescindTerm`): the annual subscription that bought
 * it is cancelled at once, without proration or refund, as on closure. The refund is a person's
 * statement apart (`plans:recordTermRefund`). Only that subscription goes, read by its id; one
 * already ended, or of another Customer, is left alone, so a repeat does nothing new. A Stripe
 * failure is retried with a growing wait; after the last attempt the rescinded term is flagged
 * (`renewalStopFailed`, `SUBSCRIPTION_STOP_FAILED` in `billing:overview`), and the operator runs
 * this again with `attempt: 0`, which clears the flag once the subscription is cancelled.
 */
export const stopTermRenewal = internalAction({
  args: { ...scope, subscriptionId: v.string(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    let cfg: BillingConfig | null;
    try {
      cfg = await stopConfig(ctx, args.organizationId);
      if (!cfg) return null;
      const target = await ctx.runQuery(internal.billing.syncTarget, {
        organizationId: args.organizationId,
        livemode: cfg.livemode,
      });
      if (!target) return null;
      await cancelSubscription(cfg, target.customerId, args.subscriptionId);
      await ctx.runMutation(internal.billing.markRenewalStop, {
        organizationId: args.organizationId,
        subscriptionId: args.subscriptionId,
        code: null,
      });
    } catch (error) {
      if (!(error instanceof StripeApiError)) throw error;
      console.error("billing.stopTermRenewal", error.message);
      if (args.attempt >= STOP_ATTEMPTS)
        await ctx.runMutation(internal.billing.markRenewalStop, {
          organizationId: args.organizationId,
          subscriptionId: args.subscriptionId,
          code: "SUBSCRIPTION_STOP_FAILED",
        });
      else await ctx.runMutation(internal.billing.retryTermRenewalStop, args);
      return null;
    }
    await syncStopped(ctx, args.organizationId, cfg, "stopTermRenewal");
    return null;
  },
});
export const retryTermRenewalStop = internalMutation({
  args: { ...scope, subscriptionId: v.string(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.scheduler.runAfter(
      15 * 60_000 * (args.attempt + 1),
      internal.billing.stopTermRenewal,
      { ...args, attempt: args.attempt + 1 },
    );
    return null;
  },
});
export const markRenewalStop = internalMutation({
  args: { ...scope, subscriptionId: v.string(), code: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { organizationId, subscriptionId, code } = args;
    await markTermRenewalStop(ctx, organizationId, subscriptionId, code);
    if (code !== null)
      await reportStop(ctx, { stop: "stopTermRenewal", organizationId, subscriptionId });
    return null;
  },
});
/**
 * For the operator: the annual subscriptions that could not be cancelled, of rescinded terms
 * (`stopTermRenewal`) and of blocked first charges (`stopBlockedAnnual`), with what each one takes
 * to be run again with `attempt: 0`.
 */
export const subscriptionStopFailures = internalQuery({
  args: {},
  returns: v.object({
    terms: v.array(v.object({ organizationId: v.id("organizations"), subscriptionId: v.string() })),
    grants: v.array(
      v.object({ organizationId: v.id("organizations"), grantId: v.id("billingGrants") }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    const terms = await ctx.db
      .query("platformPlanTerms")
      .withIndex("by_rescission_renewalStopFailed_at", (q) =>
        q.gte("rescission.renewalStopFailed.at", 0),
      )
      .take(OPERATOR_CAP.stops + 1);
    const grants = await ctx.db
      .query("billingGrants")
      .withIndex("by_subscriptionStop_state", (q) => q.eq("subscriptionStop.state", "failed"))
      .take(OPERATOR_CAP.stops + 1);
    return {
      terms: terms
        .slice(0, OPERATOR_CAP.stops)
        .flatMap(({ organizationId, stripeSubscriptionId: subscriptionId }) =>
          subscriptionId ? [{ organizationId, subscriptionId }] : [],
        ),
      grants: grants
        .slice(0, OPERATOR_CAP.stops)
        .map(({ organizationId, _id: grantId }) => ({ organizationId, grantId })),
      capped: Math.max(terms.length, grants.length) > OPERATOR_CAP.stops,
    };
  },
});

/**
 * The subscription a blocked first annual invoice should stop (`applyInvoice`), or null when
 * there is nothing left to do: the stop is done, or the subscription has since bought a term it
 * now renews, which is never cancelled from here.
 */
export const blockedAnnualTarget = internalQuery({
  args: { ...scope, grantId: v.id("billingGrants"), livemode: v.boolean() },
  returns: v.union(v.null(), v.object({ customerId: v.string(), subscriptionId: v.string() })),
  handler: async (ctx, args) => {
    const grant = await ctx.db.get("billingGrants", args.grantId);
    const stop = grant?.subscriptionStop;
    if (grant?.organizationId !== args.organizationId || !stop || stop.state === "done")
      return null;
    if (await subscriptionHasTerm(ctx, args.organizationId, stop.subscriptionId)) return null;
    const account = await accountOf(ctx, args.organizationId, args.livemode);
    return account ? { customerId: account.customerId, subscriptionId: stop.subscriptionId } : null;
  },
});
export const markAnnualStop = internalMutation({
  args: {
    grantId: v.id("billingGrants"),
    state: v.union(v.literal("done"), v.literal("failed")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const grant = await ctx.db.get("billingGrants", args.grantId);
    // A stop done is final: a later failure never reopens it.
    if (!grant?.subscriptionStop || grant.subscriptionStop.state === "done") return null;
    await ctx.db.patch("billingGrants", grant._id, {
      subscriptionStop: {
        subscriptionId: grant.subscriptionStop.subscriptionId,
        state: args.state,
        ...(args.state === "failed" ? { failedAt: Date.now() } : {}),
      },
    });
    if (args.state === "failed")
      await reportStop(ctx, { stop: "stopBlockedAnnual", grantId: grant._id });
    return null;
  },
});
/**
 * A blocked first annual invoice (slice 2b of ADR 0012) charged a year that bought no term: its
 * subscription is cancelled at once, without proration or refund, so it does not charge again at
 * the anniversary. The refund stays a person's decision (`billing:resolveReview`). One already
 * ended, unknown to Stripe or of another Customer is left alone, so a repeat does nothing new. A
 * Stripe failure is retried with a growing wait; after the last attempt the stop is `failed` and
 * shows in `billing:overview` until the operator runs this again with `attempt: 0`.
 */
export const stopBlockedAnnual = internalAction({
  args: { ...scope, grantId: v.id("billingGrants"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    let cfg: BillingConfig | null;
    try {
      cfg = await stopConfig(ctx, args.organizationId);
      if (!cfg) return null;
      const target = await ctx.runQuery(internal.billing.blockedAnnualTarget, {
        organizationId: args.organizationId,
        grantId: args.grantId,
        livemode: cfg.livemode,
      });
      if (!target) return null;
      await cancelSubscription(cfg, target.customerId, target.subscriptionId);
    } catch (error) {
      if (!(error instanceof StripeApiError)) throw error;
      console.error("billing.stopBlockedAnnual", error.message);
      if (args.attempt >= STOP_ATTEMPTS)
        await ctx.runMutation(internal.billing.markAnnualStop, {
          grantId: args.grantId,
          state: "failed",
        });
      else await ctx.runMutation(internal.billing.retryBlockedAnnualStop, args);
      return null;
    }
    await ctx.runMutation(internal.billing.markAnnualStop, {
      grantId: args.grantId,
      state: "done",
    });
    await syncStopped(ctx, args.organizationId, cfg, "stopBlockedAnnual");
    return null;
  },
});
export const retryBlockedAnnualStop = internalMutation({
  args: { ...scope, grantId: v.id("billingGrants"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.scheduler.runAfter(
      15 * 60_000 * (args.attempt + 1),
      internal.billing.stopBlockedAnnual,
      { ...args, attempt: args.attempt + 1 },
    );
    return null;
  },
});

/**
 * Legacy no-ops: the annual Checkout anchored on the next 1st, removed in slice 2b of ADR 0012,
 * scheduled these. A job still queued in a deployment where that Checkout ran (the sandbox or
 * the validation) lands here, logs and does nothing; the annual is now charged at the signing.
 */
const legacyAnnual = (name: string) => {
  console.warn("billing.legacyAnnual", name);
  return null;
};
export const recheckAnnualAdmission = internalMutation({
  args: { checkoutId: v.id("billingCheckouts") },
  returns: v.null(),
  handler: async () => legacyAnnual("recheckAnnualAdmission"),
});
const legacyStop = { ...scope, checkoutId: v.id("billingCheckouts"), attempt: v.number() };
export const stopRefusedAnnual = internalAction({
  args: legacyStop,
  returns: v.null(),
  handler: async () => legacyAnnual("stopRefusedAnnual"),
});
export const retryAnnualStop = internalMutation({
  args: legacyStop,
  returns: v.null(),
  handler: async () => legacyAnnual("retryAnnualStop"),
});

/**
 * Expires at Stripe the upgrade Checkout a rescission closed (`plans:rescindTerm`), the one closed
 * while Stripe created it (`saveCheckout`), or the one open when a payment came to be held
 * (`reconcile`, #1333), as `abandonCheckout` does, so nobody pays it afterwards. A session already
 * complete or expired is read back by the reconciliation, so a repeat does nothing new. Of a
 * rescinded term, a payment that still got through raises nothing,
 * because the term is no longer in force, and waits as a blocked invoice for a person. A Stripe
 * failure is retried with a growing wait; after the last attempt the Checkout is flagged
 * (`expiry: "failed"`, `CHECKOUT_EXPIRY_FAILED` in `billing:overview`, listed by
 * `billing:checkoutExpiryFailures`), and the operator runs this again with `attempt: 0`, which
 * clears the flag once Stripe answers (#1203). It also goes when the session runs out by itself.
 * `attempt` is absent in the jobs scheduled before the retries existed.
 */
export const expireCheckout = internalAction({
  args: { ...scope, sessionId: v.string(), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    let cfg: BillingConfig | null;
    try {
      cfg = await stopConfig(ctx, args.organizationId);
      if (!cfg) return null;
      await expireSession(cfg, args.sessionId);
    } catch (error) {
      if (!(error instanceof StripeApiError)) throw error;
      console.error("billing.expireCheckout", error.message);
      await ctx.runMutation(internal.billing.checkoutNotExpired, {
        organizationId: args.organizationId,
        sessionId: args.sessionId,
        attempt: args.attempt ?? 0,
      });
      return null;
    }
    await ctx.runMutation(internal.billing.checkoutExpired, { sessionId: args.sessionId });
    await syncStopped(ctx, args.organizationId, cfg, "expireCheckout");
    return null;
  },
});
/** The session can no longer be paid: Stripe answered so, or it ran out by itself (`expiresAt`). */
export const checkoutExpired = internalMutation({
  args: { sessionId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("billingCheckouts")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", args.sessionId))
      .unique();
    if (row?.expiry)
      await ctx.db.patch("billingCheckouts", row._id, { expiry: undefined, updatedAt: Date.now() });
    return null;
  },
});
/**
 * Stripe did not answer the expiry: schedules the next try, or flags the Checkout after the last.
 * A retry finds an expiry already confirmed, by the closure or by the operator, and stops. The
 * first attempt marks a row that has no `expiry` yet: one closed before the retries existed.
 */
export const checkoutNotExpired = internalMutation({
  args: { ...scope, sessionId: v.string(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("billingCheckouts")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", args.sessionId))
      .unique();
    if (row?.state !== "expired" || (!row.expiry && args.attempt > 0)) return null;
    const now = Date.now();
    if (row.expiresAt <= now) {
      await ctx.db.patch("billingCheckouts", row._id, { expiry: undefined, updatedAt: now });
      return null;
    }
    if (args.attempt >= STOP_ATTEMPTS) {
      await ctx.db.patch("billingCheckouts", row._id, { expiry: "failed", updatedAt: now });
      await reportStop(ctx, { stop: "expireCheckout", sessionId: args.sessionId });
      await ctx.scheduler.runAt(row.expiresAt, internal.billing.checkoutExpired, {
        sessionId: args.sessionId,
      });
      return null;
    }
    if (!row.expiry)
      await ctx.db.patch("billingCheckouts", row._id, { expiry: "pending", updatedAt: now });
    await ctx.scheduler.runAfter(
      15 * 60_000 * (args.attempt + 1),
      internal.billing.expireCheckout,
      { ...args, attempt: args.attempt + 1 },
    );
    return null;
  },
});
/**
 * Closed Checkouts whose session `expireCheckout` could not expire: until `expiresAt` it may still
 * be paid, and the flag goes then, or when the operator runs `expireCheckout` again with
 * `attempt: 0` and Stripe answers.
 */
export const checkoutExpiryFailures = internalQuery({
  args: {},
  returns: v.object({
    checkouts: v.array(
      v.object({
        organizationId: v.id("organizations"),
        sessionId: v.string(),
        expiresAt: v.number(),
      }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("billingCheckouts")
      .withIndex("by_expiry_and_organizationId", (q) => q.eq("expiry", "failed"))
      .take(OPERATOR_CAP.checkouts + 1);
    return {
      // `checkoutNotExpired` finds the row by its session, so a flagged one always has it.
      checkouts: rows.slice(0, OPERATOR_CAP.checkouts).flatMap((row) =>
        row.sessionId
          ? [
              {
                organizationId: row.organizationId,
                sessionId: row.sessionId,
                expiresAt: row.expiresAt,
              },
            ]
          : [],
      ),
      capped: rows.length > OPERATOR_CAP.checkouts,
    };
  },
});
export const retryClosure = internalMutation({
  args: { ...scope, attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.scheduler.runAfter(
      15 * 60_000 * (args.attempt + 1),
      internal.billing.stopForClosure,
      {
        organizationId: args.organizationId,
        attempt: args.attempt + 1,
      },
    );
    return null;
  },
});
