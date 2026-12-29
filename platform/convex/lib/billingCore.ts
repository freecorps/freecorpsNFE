import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { PLATFORM_PLANS, isCatalogTier } from "./planCatalog";
import { activateCatalogPlan, allocateOffer, startTerm, upgradeTerm } from "./planCore";
import { denialCode } from "./organizationAccess";
import { closureOf } from "./organizationClosure";
import {
  annualTermBlocks,
  chainAnchor,
  monthlyBlockedByTerm,
  rescindedSubscription,
  subscriptionHasTerm,
  termCovering,
  termMonth,
  termTierAt,
  termUpgradeCents,
  termsInForce,
  upgradableTerm,
} from "./planTerms";
import { isTermMonthStart, isTermReference, termMonthStart } from "./annualTerms";
import { planFor } from "./usageCore";
import { planEnded } from "./usageValues";
import { periodKey, periodKeyStart, quotaPeriod } from "./quotaPeriod";
import {
  ANNUAL_CYCLE,
  ENDED_STATUSES,
  invoiceGrant,
  unpaidRenewal,
  type AnnualPrices,
  type Catalog,
  type CatalogPrices,
  type InvoiceFacts,
  type PaidTier,
} from "./billingStripe";

/** Checks for a renewal missed by the webhooks this long after each paid period ends. */
export const RENEWAL_CHECK_DELAY = 2 * 60 * 60 * 1000;
/**
 * The card annual upgrade is refused this close to the term's end (`PERIOD_CLOSING`): a session
 * paid at its 24 h expiry still leaves 48 h for the price switch before Stripe bills the renewal.
 */
export const UPGRADE_SWITCH_MARGIN = 72 * 60 * 60 * 1000;
/**
 * A grant a person must settle: a blocked payment, or an applied renewal charged below what an
 * annual upgrade bought (`RENEWAL_BELOW_UPGRADE`). Other applied or skipped grants need nobody.
 */
export const needsPerson = (grant: Pick<Doc<"billingGrants">, "state" | "code">) =>
  grant.state === "blocked" ||
  (grant.state === "applied" && grant.code === "RENEWAL_BELOW_UPGRADE");
/**
 * The payments that wait for a person (`needsPerson`) and nobody settled yet
 * (`billing:resolveReview`): Freecorps closes no organization while one exists. Every invoice is
 * read, not only the newest: a missed one would be deleted from sight with the organization.
 */
export async function heldPayments(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const held: Doc<"billingGrants">[] = [];
  for await (const grant of ctx.db
    .query("billingGrants")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId)))
    if (needsPerson(grant) && grant.resolvedBy === undefined) held.push(grant);
  return held;
}
/**
 * Whether a payment was received, bought no plan and nobody settled it yet: no card Checkout opens
 * until `billing:resolveReview`, so nobody pays twice without knowing (#1333). An applied grant
 * became a plan, and a refund or a dispute (`billingEvents`) is about a payment already decided:
 * neither holds. A blocked grant always has money, `invoiceGrant` skips the invoices of zero.
 */
export const paymentHeld = async (ctx: QueryCtx, organizationId: Id<"organizations">) =>
  (await ctx.db
    .query("billingGrants")
    .withIndex("by_organizationId_and_state_and_resolvedBy", (q) =>
      q.eq("organizationId", organizationId).eq("state", "blocked").eq("resolvedBy", undefined),
    )
    .first()) !== null;
/** The same payments across every organization (#1312): the oldest `limit` of each kind. */
export async function allHeldPayments(ctx: QueryCtx, limit: number) {
  const blocked = await ctx.db
    .query("billingGrants")
    .withIndex("by_state_and_resolvedBy", (q) =>
      q.eq("state", "blocked").eq("resolvedBy", undefined),
    )
    .take(limit);
  const below = await ctx.db
    .query("billingGrants")
    .withIndex("by_code_and_resolvedBy", (q) =>
      q.eq("code", "RENEWAL_BELOW_UPGRADE").eq("resolvedBy", undefined),
    )
    .take(limit);
  // The code belongs to applied grants; a blocked one with it is already above.
  return [...blocked, ...below.filter((grant) => grant.state !== "blocked" && needsPerson(grant))];
}
const REMINDER_INTERVAL = 24 * 60 * 60 * 1000;
/** Rows of each kind read for the reminder: a conference pays for this read while no chain runs. */
const REMINDER_SCAN = 100;
/**
 * The oldest payment, of any organization, the operator was told of and nobody settled: a blocked
 * one, or a `RENEWAL_BELOW_UPGRADE` of a closed organization, as `applyInvoice` and
 * `organizationClosure.close` report. The same renewal of an open one holds no sale and was never
 * told by e-mail.
 */
async function oldestReported(ctx: QueryCtx) {
  const blocked = await ctx.db
    .query("billingGrants")
    .withIndex("by_state_and_resolvedBy", (q) =>
      q.eq("state", "blocked").eq("resolvedBy", undefined),
    )
    .first();
  const below = await ctx.db
    .query("billingGrants")
    .withIndex("by_code_and_resolvedBy", (q) =>
      q.eq("code", "RENEWAL_BELOW_UPGRADE").eq("resolvedBy", undefined),
    )
    .take(REMINDER_SCAN);
  for (const grant of below) {
    if (blocked && blocked.createdAt <= grant.createdAt) break;
    if (needsPerson(grant) && (await closureOf(ctx, grant.organizationId))) return grant;
  }
  return blocked;
}
/**
 * When the platform first gave up stopping a subscription that Stripe may still charge and a
 * person has to stop again (`billing:closureStopFailures`, `billing:subscriptionStopFailures`).
 * Left out, because repeating them does nothing: a closure whose Customer the purge took, and a
 * blocked first year whose subscription has since bought a term. A Checkout that did not expire is
 * not here either: its session runs out within a day.
 */
async function oldestStopFailed(ctx: QueryCtx) {
  const term = await ctx.db
    .query("platformPlanTerms")
    .withIndex("by_rescission_renewalStopFailed_at", (q) =>
      q.gte("rescission.renewalStopFailed.at", 0),
    )
    .first();
  const failed = term?.rescission?.renewalStopFailed ? [term.rescission.renewalStopFailed.at] : [];
  const closures = await ctx.db
    .query("organizationClosures")
    .withIndex("by_billingStopFailed_at", (q) => q.gte("billingStopFailed.at", 0))
    .take(REMINDER_SCAN);
  for (const { organizationId, billingStopFailed } of closures) {
    const account = await ctx.db
      .query("billingAccounts")
      .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
      .first();
    if (!account) continue;
    failed.push(billingStopFailed!.at);
    break;
  }
  const grants = await ctx.db
    .query("billingGrants")
    .withIndex("by_subscriptionStop_state", (q) => q.eq("subscriptionStop.state", "failed"))
    .take(REMINDER_SCAN);
  for (const { organizationId, subscriptionStop } of grants)
    if (!(await subscriptionHasTerm(ctx, organizationId, subscriptionStop!.subscriptionId)))
      // One that failed before #1523 kept no date: it has waited long enough.
      failed.push(subscriptionStop!.failedAt ?? 0);
  return failed.length ? Math.min(...failed) : null;
}
async function scheduleReminder(
  ctx: MutationCtx,
  row: Doc<"billingReminders"> | null,
  dueAt: number,
) {
  if (row) await ctx.db.patch("billingReminders", row._id, { dueAt });
  else await ctx.db.insert("billingReminders", { dueAt });
  await ctx.scheduler.runAt(dueAt, internal.billing.remindHeldPayments, { dueAt });
}
/**
 * Starts the daily reminder of the payments still held (#1432) and of the charges Stripe did not
 * let stop (#1523) unless it already runs: one chain for the whole platform, so several of a kind
 * make one e-mail. Every conference calls it, which also reaches what waited before it existed. A
 * chain an hour late has died and starts again; its old job, if it still comes, finds another
 * `dueAt` and does nothing.
 */
export async function armReminder(ctx: MutationCtx) {
  const now = Date.now();
  const row = await ctx.db.query("billingReminders").first();
  if (row && row.dueAt > now - 60 * 60 * 1000) return;
  if ((await oldestReported(ctx)) || (await oldestStopFailed(ctx)) !== null)
    await scheduleReminder(ctx, row, now + REMINDER_INTERVAL);
}
/**
 * One turn of the chain. Returns what to remind of today and its key, or null when there is nothing
 * to send: a repeated or early job, a wait of less than a day (its own alert is recent),
 * or nothing left, which ends the chain. The key lasts while the chain does, so the e-mail counts
 * the reminders of this wait.
 */
export async function nextReminder(ctx: MutationCtx, dueAt: number) {
  const now = Date.now();
  const row = await ctx.db.query("billingReminders").first();
  if (row?.dueAt !== dueAt || now < dueAt) return null;
  const [payment, stop] = [await oldestReported(ctx), await oldestStopFailed(ctx)];
  const heldFrom = payment ? payment.createdAt + REMINDER_INTERVAL : Infinity;
  const stopFrom = stop === null ? Infinity : stop + REMINDER_INTERVAL;
  const next = Math.min(heldFrom, stopFrom);
  if (next === Infinity) {
    await ctx.db.delete("billingReminders", row._id);
    return null;
  }
  // A day after a turn that reminds, never less: the channel only repeats an e-mail then.
  await scheduleReminder(ctx, row, next > now ? next : now + REMINDER_INTERVAL);
  return next > now ? null : { key: row._id, held: heldFrom <= now, stops: stopFrom <= now };
}
/** What an organization's billing still waits for, for its own screen: the newest of each kind. */
export async function pendingGrants(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const blocked = await ctx.db
    .query("billingGrants")
    .withIndex("by_organizationId_and_state_and_resolvedBy", (q) =>
      q.eq("organizationId", organizationId).eq("state", "blocked").eq("resolvedBy", undefined),
    )
    .order("desc")
    .take(5);
  const below = await ctx.db
    .query("billingGrants")
    .withIndex("by_organizationId_and_code_and_resolvedBy", (q) =>
      q
        .eq("organizationId", organizationId)
        .eq("code", "RENEWAL_BELOW_UPGRADE")
        .eq("resolvedBy", undefined),
    )
    .order("desc")
    .take(5);
  const stops: Doc<"billingGrants">[] = [];
  for (const state of ["pending", "failed"] as const)
    stops.push(
      ...(await ctx.db
        .query("billingGrants")
        .withIndex("by_organizationId_and_subscriptionStop_state", (q) =>
          q.eq("organizationId", organizationId).eq("subscriptionStop.state", state),
        )
        .order("desc")
        .take(20)),
    );
  // The code belongs to applied grants; a blocked one with it is already above.
  return { held: [...blocked, ...below.filter((grant) => grant.state === "applied")], stops };
}
/** A Checkout Session whose creation never answered is abandoned after this, never reused. */
export const CREATING_TTL = 10 * 60 * 1000;
/**
 * A resumption without an answer holds the Checkout of another subscription this long: past it the
 * request to Stripe (20 s) is over, and a conference begun after it says whether it was applied.
 * A change of plan at renewal is conferred again after the same wait (#1250).
 */
export const RESUME_TTL = 2 * 60 * 1000;
/**
 * A complete session whose invoice was never weighed holds the slot at most this long past its
 * expiry: Stripe gives up an unpaid first invoice within 23 h (`incomplete_expired`).
 */
export const PROCESSING_TTL = 24 * 60 * 60 * 1000;

export const accountOf = (ctx: QueryCtx, organizationId: Id<"organizations">, livemode: boolean) =>
  ctx.db
    .query("billingAccounts")
    .withIndex("by_organizationId_and_livemode", (q) =>
      q.eq("organizationId", organizationId).eq("livemode", livemode),
    )
    .unique();

/**
 * The marks of the account's last conference (#600): its row in `billingConferences`, or the
 * legacy fields an account recorded before it, whichever is newer.
 */
export async function conferenceOf(ctx: QueryCtx, account: Doc<"billingAccounts">) {
  const row = await ctx.db
    .query("billingConferences")
    .withIndex("by_accountId", (q) => q.eq("accountId", account._id))
    .unique();
  const newest = (a: number | undefined, b: number | undefined) =>
    a === undefined ? b : b === undefined ? a : Math.max(a, b);
  return {
    row,
    readAt: newest(row?.readAt, account.readAt),
    syncedAt: newest(row?.syncedAt, account.syncedAt),
  };
}

/** A card subscription that Stripe will charge again at the end of the period. */
export const renews = (account: Doc<"billingAccounts"> | null) =>
  !!account?.subscription &&
  !ENDED_STATUSES.includes(account.subscription.status) &&
  !account.subscription.cancelAtPeriodEnd;

export async function openCheckout(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  now: number,
) {
  for (const state of ["open", "creating"] as const) {
    const rows = await ctx.db
      .query("billingCheckouts")
      .withIndex("by_organizationId_and_state", (q) =>
        q.eq("organizationId", organizationId).eq("state", state),
      )
      .take(10);
    const live = rows.find((row) =>
      state === "open" ? row.expiresAt > now : row.createdAt + CREATING_TTL > now,
    );
    if (live) return live;
  }
  return null;
}

/**
 * The sessions a conference in this mode can read. Stripe answers 404 for one of the other mode,
 * which must neither pass for a session that no longer exists nor hold the slot here.
 */
export const readableSession = (row: Doc<"billingCheckouts">, livemode: boolean) =>
  !!row.sessionId && !row.sessionId.startsWith(livemode ? "cs_test_" : "cs_live_");

/**
 * The Checkouts past their expiry that no conference has closed: Stripe has not said yet whether
 * they were paid, so the clock alone does not free the slot (#1231).
 */
export async function overdueCheckouts(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  /** Null: the sessions of either mode, even those this mode cannot read. */
  livemode: boolean | null,
  now: number,
) {
  const rows = await ctx.db
    .query("billingCheckouts")
    .withIndex("by_organizationId_and_state", (q) =>
      q.eq("organizationId", organizationId).eq("state", "open"),
    )
    .take(10);
  return rows.filter(
    (row) =>
      row.expiresAt <= now &&
      (livemode === null ? !!row.sessionId : readableSession(row, livemode)),
  );
}

/**
 * Until when a session closed here may still be paid beside another one (#1333), or null: its URL
 * was handed out and Stripe has not confirmed its expiry (`billing:expireCheckout`). It lasts at
 * most the session's own day. One refused while it was created has no URL and holds nothing.
 */
export async function unexpiredLink(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  now: number,
  kind?: Doc<"billingCheckouts">["kind"],
) {
  let until: number | null = null;
  for (const expiry of ["pending", "failed"] as const)
    for await (const row of ctx.db
      .query("billingCheckouts")
      .withIndex("by_expiry_and_organizationId", (q) =>
        q.eq("expiry", expiry).eq("organizationId", organizationId),
      ))
      if (row.url !== undefined && row.expiresAt > now && (!kind || row.kind === kind))
        until = Math.max(until ?? 0, row.expiresAt);
  return until;
}

/** The longest month of a card period, in ms: a monthly period starts at most this before its end. */
export const LONGEST_MONTH = 31 * 24 * 60 * 60 * 1000;
const LONGEST_YEAR = 366 * 24 * 60 * 60 * 1000;
/**
 * Whether the team settled this period's payment of the active subscription without a plan
 * (#1333): it brings none, so its owner cancels the renewal and contracts again. "Active with no
 * plan" is not enough: every healthy subscription is that between its anniversary and the payment
 * of the renewal, and cancelling then would not stop that charge. So the last payment weighed must
 * be the settled one, of this period, with no other invoice on its way.
 */
export async function settledWithoutPlan(
  ctx: QueryCtx,
  account: Doc<"billingAccounts"> | null,
  now: number,
) {
  const sub = account?.subscription;
  if (!account || sub?.status !== "active" || sub.periodEnd === null || sub.periodEnd <= now)
    return false;
  const last = await ctx.db
    .query("billingGrants")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", account.organizationId))
    .order("desc")
    .first();
  if (
    last?.state !== "blocked" ||
    last.resolvedBy === undefined ||
    last.createdAt < sub.periodEnd - (sub.annual ? LONGEST_YEAR : LONGEST_MONTH)
  )
    return false;
  return !(await conferenceOf(ctx, account)).row?.unsettledInvoices?.length;
}

/**
 * How recent the conference a closure by Freecorps trusts must be. Longer than what the
 * delinquency waits to check again (`UNREAD_RECHECK`), and time for the operator to repeat.
 */
export const CLOSURE_CONFERENCE_TTL = 2 * 60 * 60 * 1000;
/**
 * The Customers whose invoices Stripe was not asked about recently: no conference began within
 * `CLOSURE_CONFERENCE_TTL`, or an event arrived after the last one and its own did not succeed
 * yet (#1311). What the account says is not enough: `openInvoice` is as old as the last read, and
 * the event of a payment may be late or lost.
 */
export async function unreadAccounts(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  /** Null: the accounts of either mode, even the one this mode cannot read. */
  livemode: boolean | null,
  now: number,
) {
  const accounts = await ctx.db
    .query("billingAccounts")
    .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
    .take(2);
  const unread: Doc<"billingAccounts">[] = [];
  for (const account of accounts) {
    if (livemode !== null && account.livemode !== livemode) continue;
    const { row, readAt } = await conferenceOf(ctx, account);
    if (
      readAt === undefined ||
      // One recorded before #1318 may have stopped above an old invoice already paid.
      !row?.unsettledInvoices ||
      readAt < now - CLOSURE_CONFERENCE_TTL ||
      (await eventSince(ctx, account.customerId, readAt))
    )
      unread.push(account);
  }
  return unread;
}
/** By the customer: an event only gets its organization once it is processed (`recordEvent`). */
async function eventSince(ctx: QueryCtx, customerId: string, since: number) {
  for await (const event of ctx.db
    .query("billingEvents")
    .withIndex("by_customerId_and_createdAt", (q) =>
      q.eq("customerId", customerId).gte("createdAt", since),
    ))
    if (event.state === "received" || event.state === "failed") return true;
  return false;
}

/**
 * Closes the creations past `CREATING_TTL`, which no longer hold the slot but which Stripe may
 * still answer: `saveCheckout` then expires that session instead of opening it (#1202). Whoever
 * goes ahead without the slot being held calls it.
 */
export async function closeStaleCreations(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  now: number,
) {
  for await (const row of ctx.db
    .query("billingCheckouts")
    .withIndex("by_organizationId_and_state", (q) =>
      q.eq("organizationId", organizationId).eq("state", "creating"),
    ))
    if (row.createdAt + CREATING_TTL <= now)
      await ctx.db.patch("billingCheckouts", row._id, { state: "expired", updatedAt: now });
}

/** When `openCheckout` stops returning `row`: its expiry, or the end of its creation. */
export const checkoutEndsAt = (row: Doc<"billingCheckouts">) =>
  row.state === "open" ? row.expiresAt : row.createdAt + CREATING_TTL;

/** A card subscription that will renew, or an open Checkout, in either Stripe mode. */
export async function cardBilling(ctx: QueryCtx, organizationId: Id<"organizations">, now: number) {
  const accounts = await ctx.db
    .query("billingAccounts")
    .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
    .take(2);
  return accounts.some(renews) || !!(await openCheckout(ctx, organizationId, now));
}

/**
 * Whether a card invoice granted this plan row. The row records no payment method, so this relies
 * on `applyInvoice`: every card grant that writes the row records, in `billingGrants`, the version
 * it wrote (`planVersion`), and any later write (an operator's assignment)
 * raises the row's version past it.
 */
export async function paidByCard(ctx: QueryCtx, plan: Doc<"usagePlans">) {
  const grant = await ctx.db
    .query("billingGrants")
    .withIndex("by_organizationId_and_state_and_planVersion", (q) =>
      q
        .eq("organizationId", plan.organizationId)
        .eq("state", "applied")
        .eq("planVersion", plan.version),
    )
    .first();
  return grant !== null;
}

/**
 * The start of the period a stored key names: `AAAA-MM`, or the exact ISO instant of an
 * anniversary period (`periodKeyStart`, ADR 0012). The server only writes canonical keys, so any
 * other spelling, or a missing key, is a bug and throws.
 */
export function periodStart(period: string | undefined) {
  const start = period === undefined ? null : periodKeyStart(period);
  if (start === null) throw new Error("Invalid period key");
  return start;
}

/**
 * A card monthly upgrade is refused this close to the end of the period it would raise
 * (`PERIOD_CLOSING`), so the difference is paid within that period and the switch of price never
 * straddles the renewal.
 */
export const PERIOD_CLOSING_MARGIN = 45 * 60 * 1000;

/** Whether a conference already weighed this invoice, whatever it decided. */
export const invoiceWeighed = async (ctx: QueryCtx, invoiceId: string) =>
  !!(await ctx.db
    .query("billingGrants")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .first());

/**
 * The invoices of `billingConferences.unsettledInvoices` after one more read (#1318). One leaves only
 * by what never changes back: weighed, void or deleted at Stripe. So conferences that overlap may
 * record in any order without losing one; an older read may bring back one settled since, which the
 * next conference drops again.
 */
export async function unsettledAfter(
  ctx: QueryCtx,
  stored: readonly string[],
  read: readonly InvoiceFacts[],
  deleted: readonly string[],
) {
  const settled = new Set(deleted);
  const ids = new Set<string>();
  for (const invoice of read)
    if (
      invoice.status === "void" ||
      (invoice.status === "paid" && (await invoiceWeighed(ctx, invoice.id)))
    )
      settled.add(invoice.id);
    else ids.add(invoice.id);
  for (const id of stored) if (!settled.has(id)) ids.add(id);
  return [...ids];
}

/**
 * The invoices of `read` that renew a subscription another one, paid since, replaced: unpaid, they
 * are voided at Stripe, since their money would buy nothing (#1414, #1437). Only what was granted
 * replaces: an annual, by its term in force, or a monthly, by the paid month that covers `now` and
 * began no earlier than the period refused. The replaced subscription must not renew, since of two
 * that do a person chooses (`SUBSCRIPTION_DUPLICATE`), save a monthly beside an annual, which the
 * conference stops by itself (#1249).
 */
export async function replacedRenewals(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  now: number,
  read: readonly InvoiceFacts[],
  catalog: Catalog,
  renewing: readonly string[],
) {
  const renewals = read.flatMap((invoice) => {
    const cycle = unpaidRenewal(invoice, catalog);
    return cycle ? [{ invoice, cycle, from: invoice.lines[0]!.periodStart }] : [];
  });
  const replaced = new Set<string>();
  if (!renewals.length) return replaced;
  const terms = (await termsInForce(ctx, organizationId, now)).flatMap((term) =>
    term.stripeSubscriptionId
      ? [{ subscriptionId: term.stripeSubscriptionId, from: term.firstPeriod }]
      : [],
  );
  const plan = await planFor(ctx, organizationId);
  const months: typeof terms = [];
  if (plan && !plan.termId && !planEnded(plan, now))
    for (const { id, status, subscriptionId, lines } of read) {
      const line = lines.find((item) => item.periodStart <= now && now < item.periodEnd);
      if (status !== "paid" || !subscriptionId || !line) continue;
      const grant = await ctx.db
        .query("billingGrants")
        .withIndex("by_invoiceId", (q) => q.eq("invoiceId", id))
        .first();
      if (grant?.organizationId === organizationId && grant.state === "applied")
        months.push({ subscriptionId, from: line.periodStart });
    }
  for (const { invoice, cycle, from } of renewals) {
    const other = (paid: (typeof terms)[number]) =>
      paid.subscriptionId !== invoice.subscriptionId && paid.from >= from;
    if (
      (cycle === "monthly" && terms.length) ||
      (!renewing.includes(invoice.subscriptionId!) && [...terms, ...months].some(other))
    )
      replaced.add(invoice.id);
  }
  return replaced;
}

/** Records how one invoice was weighed, once (`billingGrants`). */
type GrantRecord = (
  state: Doc<"billingGrants">["state"],
  code?: string,
  planVersion?: number,
  termId?: Id<"platformPlanTerms">,
) => Promise<unknown>;

/**
 * Weighs one paid invoice exactly once (`billingGrants.invoiceId`), whatever the order or the
 * number of times Stripe or the reconciliation shows it. It never shortens a plan already in
 * force, never sells the same month twice and never drops a payment silently: what cannot be
 * applied stays `blocked` for a person. `anchors` holds the `billing_cycle_anchor` of each
 * subscription of the customer (`readSubscriptions`), which a monthly invoice is weighed against
 * (ADR 0012, invariant 6).
 */
export async function applyInvoice(
  ctx: MutationCtx,
  account: Doc<"billingAccounts">,
  invoice: InvoiceFacts,
  prices: CatalogPrices,
  annual: AnnualPrices = {},
  annualSubscriptions: readonly string[] = [],
  anchors: Readonly<Record<string, number>> = {},
) {
  if (invoice.customerId !== account.customerId) return;
  if (await invoiceWeighed(ctx, invoice.id)) return;
  const organizationId = account.organizationId;
  const decision = invoiceGrant(
    invoice,
    prices,
    organizationId,
    annual,
    annualSubscriptions,
    anchors,
  );
  // An unpaid invoice may still be paid, and the anchor of a subscription not read yet will be:
  // either is weighed again on the next reconciliation.
  if (
    decision.kind === "none" &&
    (decision.code === "NOT_PAID" || decision.code === "ANCHOR_UNKNOWN")
  )
    return;
  const now = Date.now();
  const bought = decision.kind !== "none" && decision.kind !== "review";
  // The first invoice of an annual subscription (slice 2b): charged at the signing. Blocked, it
  // bought no term, and the subscription would charge the next year at its anniversary.
  const firstAnnual =
    invoice.billingReason === "subscription_create" &&
    invoice.subscriptionId !== null &&
    (invoice.subscriptionMetadata.cycle === ANNUAL_CYCLE ||
      annualSubscriptions.includes(invoice.subscriptionId));
  const record: GrantRecord = async (state, code, planVersion, termId) => {
    // Stopped at once, unless the subscription renews a term it bought (a repeated charge of a
    // year already granted): the refund stays a person's decision.
    const stop =
      state === "blocked" &&
      firstAnnual &&
      !(await subscriptionHasTerm(ctx, organizationId, invoice.subscriptionId!));
    const grantId = await ctx.db.insert("billingGrants", {
      organizationId,
      invoiceId: invoice.id,
      tier: bought ? decision.tier : null,
      // The canonical key of the period bought (ADR 0012): `AAAA-MM` or the exact ISO instant.
      period: !bought
        ? null
        : decision.kind === "grant" || decision.kind === "annual"
          ? periodKey(decision.startsAt)
          : decision.period,
      amountCents: invoice.amountPaid,
      state,
      ...(code ? { code } : {}),
      ...(planVersion !== undefined ? { planVersion } : {}),
      ...(termId ? { termId } : {}),
      ...(stop
        ? {
            subscriptionStop: {
              subscriptionId: invoice.subscriptionId!,
              state: "pending" as const,
            },
          }
        : {}),
      createdAt: now,
    });
    if (stop)
      await ctx.scheduler.runAfter(0, internal.billing.stopBlockedAnnual, {
        organizationId,
        grantId,
        attempt: 0,
      });
    // The operator is told: nobody opens the billing of a closed organization (#1312), and in an
    // open one this payment holds every Checkout until a person settles it (#1333).
    if (
      state === "blocked" ||
      (needsPerson({ state, code }) && (await closureOf(ctx, organizationId)))
    )
      await ctx.scheduler.runAfter(0, internal.billing.reportHeldAfterClosure, {
        organizationId,
        attempt: 0,
      });
    return grantId;
  };
  if (decision.kind === "none") return void (await record("skipped", decision.code));
  if (decision.kind === "review") return void (await record("blocked", decision.code));
  if (decision.kind === "annual")
    return applyAnnualInvoice(ctx, account, invoice, decision, now, record);
  if (decision.kind === "annualUpgrade")
    return applyAnnualUpgrade(
      ctx,
      account,
      invoice,
      decision.tier,
      decision.period,
      now,
      record,
      annualSubscriptions,
    );
  // A monthly invoice (ADR 0012, slice 2a). A first month or a renewal buys its line's period, a
  // month of the subscription's anchor; an upgrade buys the rest of the quota period in force,
  // the one it was priced on, with the anchor of that plan. A plan row granted before slice 2a
  // has no anchor and runs by the civil UTC month: its upgrade anchors on the 1st that month
  // starts, which keeps the same `AAAA-MM` periods (invariant 4).
  const plan = await planFor(ctx, organizationId);
  const active = !!plan && plan.startsAt <= now && !planEnded(plan, now);
  let end: number | null;
  let anchor: number;
  if (decision.kind === "upgrade") {
    // A plan a term granted is never raised by a monthly upgrade (one paid plan at a time).
    if (active && plan.termId) return void (await record("blocked", "ANNUAL_TERM_ACTIVE"));
    const current = active && plan.endsAt !== null ? quotaPeriod(plan, now) : null;
    const same = current?.key === decision.period && current.endsAt === plan!.endsAt;
    end = same ? current.endsAt : null;
    anchor = plan?.periodAnchor ?? current?.startsAt ?? now;
  } else {
    end = decision.endsAt;
    anchor = decision.anchor;
  }
  // The activation below runs from now to the end of the period paid for; an annual term
  // overlapping it would be shortened, so the money was paid but cannot be granted: a person
  // looks at it, never `SUPERSEDED`, instead of `activateCatalogPlan` failing the sync. A month
  // that ends before a term scheduled for later is still granted.
  if (end !== null && (await monthlyBlockedByTerm(ctx, organizationId, now, end)))
    return void (await record("blocked", "ANNUAL_TERM_ACTIVE"));
  // Paid after the period it bought, or an upgrade paid after its period turned: no quota is
  // sold for the past, and the difference was priced on a period no longer in force.
  if (end === null || end <= now) return void (await record("blocked", "LATE_PAYMENT"));
  const closure = await ctx.db
    .query("organizationClosures")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (closure) return void (await record("blocked", "ORGANIZATION_CLOSED"));
  if (plan?.catalogTier === "custom") return void (await record("blocked", "PLAN_CUSTOM"));
  // A plan a term granted, the access left by a rescinded term included, ends with the term
  // month: a monthly would replace it (one paid plan at a time, ADR 0012), so a person looks.
  if (active && plan.termId) return void (await record("blocked", "ANNUAL_TERM_ACTIVE"));
  // Two months of the card overlap, as a refused renewal paid after the month that replaced it:
  // the money bought nothing, so a person looks (#1437). A plan the team assigned was not paid here.
  if (active && plan.endsAt !== null && plan.endsAt > end)
    return void ((await paidByCard(ctx, plan))
      ? await record("blocked", "DUPLICATE_PAYMENT")
      : await record("skipped", "SUPERSEDED"));
  if (
    active &&
    plan.endsAt === end &&
    plan.catalogTier &&
    isCatalogTier(plan.catalogTier) &&
    PLATFORM_PLANS[plan.catalogTier].monthlyCents >= PLATFORM_PLANS[decision.tier].monthlyCents
  )
    return void (await record("blocked", "DUPLICATE_PAYMENT"));
  try {
    // Checks every admission rule before any write, so a refusal leaves nothing behind.
    await allocateOffer(ctx, organizationId, decision.tier, PLATFORM_PLANS[decision.tier], {
      checkOnly: true,
    });
  } catch (error) {
    const code = denialCode(error);
    if (!code) throw error;
    return void (await record("blocked", code));
  }
  // A renewal charged below the tier the month it follows reached, while the account still renews
  // at that tier: the price switch of a paid upgrade did not reach Stripe before it drafted the
  // renewal. The money taken is that tier's, so it is granted, but flagged for a person, as the
  // annual one. `renewalTier` stays: the switch, once it lands, bills the next month right.
  const below =
    decision.kind === "grant" &&
    invoice.billingReason === "subscription_cycle" &&
    !!plan &&
    !plan.termId &&
    plan.endsAt === decision.startsAt &&
    plan.catalogTier === account.renewalTier &&
    !!account.renewalTier &&
    PLATFORM_PLANS[account.renewalTier].monthlyCents > PLATFORM_PLANS[decision.tier].monthlyCents;
  // Every catalog row the card writes carries its anchor, up to `startsAt`, and ends on one of
  // its anniversaries (ADR 0012, invariant 4): `activateCatalogPlan` refuses anything else.
  await activateCatalogPlan(
    ctx,
    organizationId,
    decision.tier,
    now,
    end,
    plan?.version ?? 0,
    `stripe:${invoice.id}`,
    "Pagamento por cartão confirmado (Stripe)",
    undefined,
    anchor,
  );
  await record("applied", below ? "RENEWAL_BELOW_UPGRADE" : undefined, (plan?.version ?? 0) + 1);
  // An upgrade paid by card also raises what the subscription renews at.
  if (decision.kind === "upgrade")
    await ctx.db.patch("billingAccounts", account._id, {
      renewalTier: decision.tier,
      updatedAt: now,
    });
  await ctx.scheduler.runAt(end + RENEWAL_CHECK_DELAY, internal.billing.sync, { organizationId });
}

/**
 * A paid annual invoice becomes one term (ADR 0010, decision 9) for the year of the
 * subscription's anchor its yearly line bills (ADR 0012, invariant 6): the first invoice,
 * charged at the signing since slice 2b, from the anchor itself; a renewal from
 * the anniversary 12(n − 1), which is the previous term's `endsAt`, so the renewal leaves no gap.
 * The term records the anchor as the one of its chain when it does not start on it, so its
 * months, its end and the quota periods of its plan count from it. The annual switch is not
 * checked: it stops new sales, and this money was taken. Admission still is, and every refusal is
 * `blocked`; granted, the term reserves the admission as the monthly does (`startTerm`). A
 * monthly plan of the same tier or below in force is replaced at once, without discount (one paid
 * plan at a time, ADR 0012).
 *
 * A renewal below the tier the term it follows reached (an annual upgrade whose price switch did
 * not reach Stripe before the anchor) is granted at the tier it charged, since that is the money
 * taken, but recorded with `RENEWAL_BELOW_UPGRADE` for a person, who charges the difference or
 * refunds; the account then renews at that tier, as Stripe does.
 */
async function applyAnnualInvoice(
  ctx: MutationCtx,
  account: Doc<"billingAccounts">,
  invoice: InvoiceFacts,
  year: { tier: PaidTier; startsAt: number; endsAt: number; anchor: number },
  now: number,
  record: GrantRecord,
) {
  const organizationId = account.organizationId;
  const { tier, startsAt: firstPeriod, endsAt, anchor } = year;
  const paidAt = invoice.paidAt ?? now;
  // The whole term only if paid within its first term month.
  if (paidAt >= termMonthStart(firstPeriod, 1, anchor) || now >= endsAt)
    return void (await record("blocked", "LATE_PAYMENT"));
  // Stripe charges a year when it starts: one starting after the anchor's month in force (a
  // renewal paid more than a month early) is no sale; the term keeps the invoice id.
  const latest = now < anchor ? anchor : quotaPeriod({ periodAnchor: anchor }, now).endsAt;
  if (firstPeriod > latest || !isTermReference(invoice.id))
    return void (await record("blocked", "INVOICE_UNEXPECTED"));
  const closure = await ctx.db
    .query("organizationClosures")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (closure) return void (await record("blocked", "ORGANIZATION_CLOSED"));
  const plan = await planFor(ctx, organizationId);
  if (plan?.catalogTier === "custom") return void (await record("blocked", "PLAN_CUSTOM"));
  if (await annualTermBlocks(ctx, organizationId, firstPeriod, endsAt, now))
    return void (await record("blocked", "ANNUAL_TERM_ACTIVE"));
  // The subscription of a rescinded term should have been cancelled (`stopTermRenewal`); a year
  // it still charged is not a new term, the money waits for a refund.
  if (
    invoice.subscriptionId &&
    (await rescindedSubscription(ctx, organizationId, invoice.subscriptionId))
  )
    return void (await record("blocked", "ANNUAL_TERM_RESCINDED"));
  // Starting now replaces the monthly in force without discount, never with a lower tier: the
  // Checkout refuses that sale until the monthly ends (`PLAN_UNAVAILABLE`, with the date).
  if (
    firstPeriod <= now &&
    plan &&
    plan.startsAt <= now &&
    !planEnded(plan, now) &&
    plan.catalogTier &&
    isCatalogTier(plan.catalogTier) &&
    PLATFORM_PLANS[plan.catalogTier].monthlyCents > PLATFORM_PLANS[tier].monthlyCents
  )
    return void (await record("blocked", "PLAN_UNAVAILABLE"));
  try {
    await allocateOffer(ctx, organizationId, tier, PLATFORM_PLANS[tier], { checkOnly: true });
  } catch (error) {
    const code = denialCode(error);
    if (!code) throw error;
    return void (await record("blocked", code));
  }
  const version = plan?.version ?? 0;
  const termId = await startTerm(
    ctx,
    {
      organizationId,
      tier,
      firstPeriod,
      // The chain's anchor is the subscription's (ADR 0012, section 1); a first term is its own.
      ...(anchor !== firstPeriod ? { anchor } : {}),
      endsAt,
      source: "stripe",
      references: [invoice.id],
      ...(invoice.subscriptionId ? { stripeSubscriptionId: invoice.subscriptionId } : {}),
      paidCents: invoice.amountPaid,
      purchasedAt: paidAt,
      segments: [],
    },
    {
      expectedVersion: version,
      actor: `stripe:${invoice.id}`,
      reason: "Pagamento anual por cartão confirmado (Stripe)",
    },
  );
  const below = await renewalBelowUpgrade(ctx, organizationId, invoice, firstPeriod, tier);
  await record(
    "applied",
    below ? "RENEWAL_BELOW_UPGRADE" : undefined,
    firstPeriod <= now ? version + 1 : undefined,
    termId,
  );
  if (below)
    await ctx.db.patch("billingAccounts", account._id, { renewalTier: tier, updatedAt: now });
  await ctx.scheduler.runAt(endsAt + RENEWAL_CHECK_DELAY, internal.billing.sync, {
    organizationId,
  });
}

/**
 * Whether the term the subscription of `invoice` renews, ending at `firstPeriod`, had reached in
 * its last month a tier above `tier`: the renewal was charged below what an upgrade bought.
 */
async function renewalBelowUpgrade(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  invoice: InvoiceFacts,
  firstPeriod: number,
  tier: PaidTier,
) {
  if (!invoice.subscriptionId) return false;
  for (const state of ["active", "expired"] as const) {
    const previous = await ctx.db
      .query("platformPlanTerms")
      .withIndex("by_organizationId_and_state_and_endsAt", (q) =>
        q.eq("organizationId", organizationId).eq("state", state).eq("endsAt", firstPeriod),
      )
      .take(10);
    if (
      previous.some(
        (term) =>
          term.stripeSubscriptionId === invoice.subscriptionId &&
          PLATFORM_PLANS[termTierAt(term, firstPeriod - 1)].annualCents >
            PLATFORM_PLANS[tier].annualCents,
      )
    )
      return true;
  }
  return false;
}

/**
 * A paid annual upgrade (ADR 0010, decision 9), a one-off payment from the upgrade Checkout,
 * raises the card term in force to `tier` from `period`, the start of the term month it was sold
 * in (counted from the chain's anchor, ADR 0012), until the term ends (`upgradeTerm`). It must be
 * paid within that term month (`LATE_PAYMENT` otherwise), and the amount must be the difference the server prices on that term for that month. Every check
 * runs before any write, so a refusal is `blocked` for a person with the money already taken.
 * Applied, the account renews at `tier`: the reconciliation then moves the annual subscription to
 * that tier's yearly price, without proration and keeping the anchor, so the renewal date stays
 * and the next year is the larger tier.
 */
async function applyAnnualUpgrade(
  ctx: MutationCtx,
  account: Doc<"billingAccounts">,
  invoice: InvoiceFacts,
  tier: PaidTier,
  period: string,
  now: number,
  record: GrantRecord,
  annualSubscriptions: readonly string[],
) {
  const organizationId = account.organizationId;
  const fromPeriod = periodStart(period);
  const paidAt = invoice.paidAt ?? now;
  // The price depends on the term month: paid after it, the difference no longer matches. The
  // month is the one of the `active` or `scheduled` term covering `period`, even one whose
  // `endsAt` has passed since (terms are not marked `expired`); a rescinded term is not looked
  // at, and its upgrade is refused below (`ANNUAL_TERM_REQUIRED`).
  const priced = await termCovering(ctx, organizationId, fromPeriod);
  if (
    priced &&
    isTermMonthStart(priced.firstPeriod, fromPeriod, chainAnchor(priced)) &&
    paidAt >= termMonth(priced, fromPeriod).endsAt
  )
    return void (await record("blocked", "LATE_PAYMENT"));
  if (!isTermReference(invoice.id)) return void (await record("blocked", "INVOICE_UNEXPECTED"));
  const closure = await ctx.db
    .query("organizationClosures")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (closure) return void (await record("blocked", "ORGANIZATION_CLOSED"));
  const plan = await planFor(ctx, organizationId);
  if (plan?.catalogTier === "custom") return void (await record("blocked", "PLAN_CUSTOM"));
  let term: Doc<"platformPlanTerms">;
  try {
    term = await upgradableTerm(ctx, organizationId, now);
  } catch (error) {
    const code = denialCode(error);
    if (!code) throw error;
    return void (await record("blocked", code));
  }
  // The term of the month paid for.
  if (term.firstPeriod > fromPeriod) return void (await record("blocked", "ANNUAL_TERM_REQUIRED"));
  // A segment starts at the start of a term month, as the Checkout priced it.
  if (!isTermMonthStart(term.firstPeriod, fromPeriod, chainAnchor(term)))
    return void (await record("blocked", "INVOICE_UNEXPECTED"));
  // Its subscription must be one this customer has, in this mode, as the Checkout required:
  // otherwise no price switch could follow.
  if (!term.stripeSubscriptionId || !annualSubscriptions.includes(term.stripeSubscriptionId))
    return void (await record("blocked", "SUBSCRIPTION_REQUIRED"));
  const price = termUpgradeCents(term, tier, fromPeriod);
  // Already raised, by this payment's twin or otherwise: the money waits for a person.
  if (price === null) return void (await record("blocked", "DUPLICATE_PAYMENT"));
  if (price !== invoice.amountPaid) return void (await record("blocked", "AMOUNT_MISMATCH"));
  try {
    await allocateOffer(ctx, organizationId, tier, PLATFORM_PLANS[tier], { checkOnly: true });
  } catch (error) {
    const code = denialCode(error);
    if (!code) throw error;
    return void (await record("blocked", code));
  }
  const version = plan?.version ?? 0;
  await upgradeTerm(
    ctx,
    term,
    { tier, fromPeriod, reference: invoice.id, paidCents: invoice.amountPaid, paidAt },
    {
      expectedVersion: version,
      actor: `stripe:${invoice.id}`,
      reason: "Upgrade anual por cartão confirmado (Stripe)",
    },
  );
  await record("applied", undefined, version + 1, term._id);
  await ctx.db.patch("billingAccounts", account._id, { renewalTier: tier, updatedAt: now });
}
