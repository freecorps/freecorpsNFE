import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { sendNoticeMail, STUCK_LIST } from "./archiveNotice";
import {
  CHECKOUT_UNCONFIRMED,
  closeByFreecorps,
  paidPlanInForce,
  PAYMENT_UNCONFIRMED,
} from "./organizationClosure";
import { brasiliaDate } from "./termsOfUseNotice";
import { archiveNoticeMailState } from "./lib/coldArchiveSchema";
import { recovered } from "./lib/delinquencyCore";
import { DAY } from "./lib/operationalAudit";
import { closureOf } from "./lib/organizationClosure";
import { renews } from "./lib/billingCore";
import { rescindedAt, rescindedSubscription } from "./lib/planTerms";
import { planFor } from "./lib/usageCore";
import { planEnded } from "./lib/usageValues";

/**
 * ADR 0014, §2 (#497): no grace. A paid catalog plan that reaches its end without payment already
 * refuses new work at that instant (`PLAN_INACTIVE`); reading and export go on. Freecorps tells the
 * active owners and admins by e-mail on the due date and again `REMINDER_DAYS` before the end, and
 * on the 70th day closes the organization through the usual closure, with no new export window
 * and without the D01 guard: the fiscal documents leave right after the purge
 * (`fiscalGuard:early`). A plan in force or a paid term before that ends it; so does any closure.
 *
 * Only a renewal that was due and is not paid opens it: a card subscription still set to renew
 * when the plan ended. Cancelling, not renewing or rescinding ends the plan without closing the
 * organization (terms of use 1.5, section 5A), a rescission even while Stripe has not cancelled the
 * subscription (#1375). It starts by itself `DUE_MAIL_DELAY` after the plan ends
 * (`plans:refreshExpiry`), and each step runs again from the stored state: repeating or delaying a
 * step changes nothing.
 */

/** Days from the due date to the closure: 10 days unpaid plus 60 to export (ADR 0014, §2). */
export const DELINQUENCY_DAYS = 70;
/** Days before the closure of the second e-mail. */
export const REMINDER_DAYS = 10;
/**
 * The delinquency opens, and its first e-mail goes, a few hours past the due date: Stripe charges
 * a renewal about an hour after the period ends, and a renewal paid on time opens nothing.
 */
export const DUE_MAIL_DELAY = 6 * 60 * 60 * 1000;
/** A pending step is checked again at least weekly; no job sits scheduled for months. */
const RECHECK = 7 * DAY;
/**
 * The closure waiting for Stripe is checked again this soon, not the next day: less time for a
 * payment between the conference and the closure whose event does not arrive.
 */
const UNREAD_RECHECK = 30 * 60 * 1000;
/** `requestedBy` of the closures on the 70th day. */
export const DELINQUENCY_CLOSURE_REQUESTER = "freecorps:delinquency";
/**
 * The terms of use 1.5 bring this rule (section 5A). For an organization that existed before them
 * they take effect on 08/01/2027, midnight in Brasília, 30 days after publication: no closure of
 * this path happens earlier.
 */
export const DELINQUENCY_EFFECTIVE_AT = Date.parse("2027-01-08T00:00:00-03:00");

const PAID_TIERS = new Set(["essential", "intermediate", "large"]);
const mails = ["due", "reminder"] as const;
type Mail = (typeof mails)[number];
const mailField = { due: "dueMail", reminder: "reminderMail" } as const;
/** The `reason` of `organization.delinquency-closure-waiting`. */
const waitReason = {
  "card-billing": "card-billing",
  HELD_PAYMENT: "held-payment",
  CHECKOUT_UNCONFIRMED: "unread-checkout",
  PAYMENT_UNCONFIRMED: "unread-payment",
} as const;

/**
 * How the delinquency of the plan that ended at `dueAt` ended, or null while it holds: the
 * organization closed or gone, a plan in force or a paid term that covers now, or a rescission
 * that left nothing due.
 */
async function delinquencyEnd(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  dueAt: number,
  now: number,
) {
  const closure = await closureOf(ctx, organizationId);
  if (closure) return { state: "closed" as const, closureId: closure._id };
  if (!(await ctx.db.get("organizations", organizationId))) return { state: "closed" as const };
  if (await recovered(ctx, organizationId, now)) return { state: "recovered" as const };
  return (await rescindedAt(ctx, organizationId, dueAt)) ? { state: "rescinded" as const } : null;
}

async function arm(ctx: MutationCtx, row: Doc<"delinquencies">, at: number) {
  const now = Date.now();
  const generation = row.generation + 1;
  const scheduledId = await ctx.scheduler.runAt(
    Math.min(Math.max(now, at), now + RECHECK),
    internal.delinquency.check,
    { delinquencyId: row._id, generation },
  );
  await ctx.db.patch("delinquencies", row._id, { generation, scheduledId, updatedAt: now });
}

async function end(
  ctx: MutationCtx,
  row: Doc<"delinquencies">,
  how: { state: "recovered" | "rescinded" | "closed"; closureId?: Id<"organizationClosures"> },
) {
  const now = Date.now();
  await ctx.db.patch("delinquencies", row._id, {
    state: how.state,
    endedAt: now,
    generation: row.generation + 1,
    updatedAt: now,
    ...(how.closureId ? { closureId: how.closureId } : {}),
  });
  console.info(
    JSON.stringify({
      type: `organization.delinquency-${how.state}`,
      organizationId: row.organizationId,
      delinquencyId: row._id,
      dueAt: row.dueAt,
      endedAt: now,
    }),
  );
}

/**
 * Opens the delinquency of a paid catalog plan whose renewal is not paid; scheduled by
 * `plans:refreshExpiry` for `DUE_MAIL_DELAY` after the plan ends, with the version that ended.
 * Idempotent by the organization and the due date. An older one still open ends `recovered`: a
 * later plan was paid past it. Assigned, custom and Sandbox plans never open one, nor a plan whose
 * term was rescinded or whose subscription was cancelled or set not to renew. The subscription of
 * a rescinded term, which Stripe may still have active, renews no plan.
 */
export const open = internalMutation({
  args: { organizationId: v.id("organizations"), version: v.number() },
  returns: v.null(),
  handler: async (ctx, { organizationId, version }) => {
    const now = Date.now();
    const plan = await planFor(ctx, organizationId);
    if (plan?.version !== version) return null;
    if (!plan.catalogTier || !PAID_TIERS.has(plan.catalogTier) || !planEnded(plan, now))
      return null;
    if (await delinquencyEnd(ctx, organizationId, plan.endsAt!, now)) return null;
    const accounts = await ctx.db
      .query("billingAccounts")
      .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", organizationId))
      .take(2);
    for (const account of accounts)
      if (
        renews(account) &&
        !(await rescindedSubscription(ctx, organizationId, account.subscription!.id))
      ) {
        await openFor(ctx, organizationId, plan.endsAt!, now);
        break;
      }
    return null;
  },
});

async function openFor(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  dueAt: number,
  now: number,
) {
  const same = await ctx.db
    .query("delinquencies")
    .withIndex("by_organizationId_and_dueAt", (q) =>
      q.eq("organizationId", organizationId).eq("dueAt", dueAt),
    )
    .first();
  if (same) return;
  const earlier = await ctx.db
    .query("delinquencies")
    .withIndex("by_organizationId_and_state", (q) =>
      q.eq("organizationId", organizationId).eq("state", "open"),
    )
    .take(10);
  for (const row of earlier) await end(ctx, row, { state: "recovered" });
  // Each e-mail is claimed once by its send; with the channel off it ends `skipped` there.
  const mail = { state: "pending" as const, recipients: 0, confirmed: 0, withheld: 0 };
  const id = await ctx.db.insert("delinquencies", {
    organizationId,
    dueAt,
    closeAt: Math.max(dueAt + DELINQUENCY_DAYS * DAY, DELINQUENCY_EFFECTIVE_AT),
    state: "open",
    dueMail: mail,
    reminderMail: mail,
    generation: 0,
    updatedAt: now,
  });
  await arm(ctx, (await ctx.db.get("delinquencies", id))!, dueAt + DUE_MAIL_DELAY);
  console.info(
    JSON.stringify({
      type: "organization.delinquency-opened",
      organizationId,
      delinquencyId: id,
      dueAt,
    }),
  );
}

/**
 * The step of an open delinquency: ends it when it no longer holds; otherwise sends each e-mail
 * once its time came and, from `closeAt`, closes the organization. A card subscription Stripe may
 * still charge, a Checkout still open or a payment a person has not settled yet postpones the
 * closure by a day; an expired Checkout or the invoices, while Stripe has not answered for them,
 * by `UNREAD_RECHECK`, up to `UNREAD_PAYMENT_LIMIT`: Freecorps never closes on its own a plan
 * still being paid for, or one it holds money for.
 */
export const check = internalMutation({
  args: { delinquencyId: v.id("delinquencies"), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get("delinquencies", args.delinquencyId);
    if (!row || row.state !== "open" || row.generation !== args.generation) return null;
    const now = Date.now();
    const ended = await delinquencyEnd(ctx, row.organizationId, row.dueAt, now);
    if (ended) {
      await end(ctx, row, ended);
      return null;
    }
    const remindAt = row.closeAt - REMINDER_DAYS * DAY;
    const due: Record<Mail, number> = { due: row.dueAt + DUE_MAIL_DELAY, reminder: remindAt };
    for (const mail of mails)
      if (now >= due[mail] && row[mailField[mail]].state === "pending")
        await ctx.scheduler.runAfter(0, internal.delinquency.deliver, {
          delinquencyId: row._id,
          mail,
        });
    if (now < row.closeAt) {
      const next = [due.due, remindAt, row.closeAt].find((at) => at > now)!;
      await arm(ctx, row, next);
      return null;
    }
    // The 70 days were the export window: the closure purges now, without the D01 guard.
    const closure = (await paidPlanInForce(ctx, row.organizationId))
      ? { waiting: "card-billing" as const }
      : await closeByFreecorps(ctx, {
          organizationId: row.organizationId,
          requestedBy: DELINQUENCY_CLOSURE_REQUESTER,
          exportWindowRan: true,
        });
    if ("waiting" in closure) {
      console.warn(
        JSON.stringify({
          type: "organization.delinquency-closure-waiting",
          organizationId: row.organizationId,
          delinquencyId: row._id,
          reason: waitReason[closure.waiting],
          // The ids `billing:resolveReview` takes.
          ...("payments" in closure
            ? {
                grantIds: closure.payments.map((payment) => payment.grantId),
                resolution: closure.resolution,
              }
            : {}),
        }),
      );
      const unread =
        closure.waiting === CHECKOUT_UNCONFIRMED || closure.waiting === PAYMENT_UNCONFIRMED;
      await arm(ctx, row, now + (unread ? UNREAD_RECHECK : DAY));
      return null;
    }
    await end(ctx, row, { state: "closed", closureId: closure.closureId });
    return null;
  },
});

const mailArg = v.union(v.literal("due"), v.literal("reminder"));

/**
 * Claims one e-mail's single send and returns what the message needs. A delinquency that already
 * ended, or an organization gone or closed, ends that e-mail as `skipped`.
 */
export const claim = internalMutation({
  args: { delinquencyId: v.id("delinquencies"), mail: mailArg },
  returns: v.union(
    v.null(),
    v.object({
      organizationId: v.id("organizations"),
      organization: v.string(),
      slug: v.string(),
      dueAt: v.number(),
      closeAt: v.number(),
    }),
  ),
  handler: async (ctx, { delinquencyId, mail }) => {
    const row = await ctx.db.get("delinquencies", delinquencyId);
    const field = mailField[mail];
    if (row?.[field].state !== "pending") return null;
    const organization = await ctx.db.get("organizations", row.organizationId);
    if (
      row.state !== "open" ||
      !organization ||
      (await closureOf(ctx, row.organizationId)) ||
      (await delinquencyEnd(ctx, row.organizationId, row.dueAt, Date.now()))
    ) {
      await ctx.db.patch("delinquencies", row._id, {
        [field]: { ...row[field], state: "skipped", finishedAt: Date.now() },
      });
      return null;
    }
    await ctx.db.patch("delinquencies", row._id, {
      [field]: { ...row[field], state: "sending", claimedAt: Date.now() },
    });
    return {
      organizationId: row.organizationId,
      organization: organization.name,
      slug: organization.slug,
      dueAt: row.dueAt,
      closeAt: row.closeAt,
    };
  },
});

/** Ends a claimed send with its outcome; a late or repeated call changes nothing. */
export const finish = internalMutation({
  args: {
    delinquencyId: v.id("delinquencies"),
    mail: mailArg,
    state: archiveNoticeMailState,
    recipients: v.number(),
    confirmed: v.number(),
    withheld: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { delinquencyId, mail, ...result }) => {
    const row = await ctx.db.get("delinquencies", delinquencyId);
    const field = mailField[mail];
    if (row?.[field].state !== "sending") return null;
    await ctx.db.patch("delinquencies", delinquencyId, {
      [field]: { ...row[field], ...result, finishedAt: Date.now() },
    });
    return null;
  },
});

/** The one send of an e-mail, by the channel and rules of the archive notice. Never resent. */
export const deliver = internalAction({
  args: { delinquencyId: v.id("delinquencies"), mail: mailArg },
  returns: v.null(),
  handler: async (ctx, { delinquencyId, mail }) => {
    const claimed = await ctx.runMutation(internal.delinquency.claim, { delinquencyId, mail });
    if (!claimed) return null;
    const outcome = await sendNoticeMail(ctx, {
      organizationId: claimed.organizationId,
      type: "delinquency-notice",
      otp: `${delinquencyId}:${mail}`,
      message: (siteUrl) => delinquencyMail({ ...claimed, mail, siteUrl }),
    });
    if (outcome.state !== "sent" && outcome.state !== "skipped")
      console.warn(
        JSON.stringify({
          type: "delinquency_notice_delivery",
          delinquencyId,
          mail,
          state: outcome.state,
          recipients: outcome.recipients,
          confirmed: outcome.confirmed,
        }),
      );
    await ctx.runMutation(internal.delinquency.finish, { delinquencyId, mail, ...outcome });
    return null;
  },
});

/** The operator's list of open delinquencies whose `closeAt` passed before `before`. */
export const overdue = internalQuery({
  args: { before: v.number() },
  returns: v.array(
    v.object({
      delinquencyId: v.id("delinquencies"),
      organizationId: v.id("organizations"),
      dueAt: v.number(),
      closeAt: v.number(),
    }),
  ),
  handler: async (ctx, { before }) =>
    (
      await ctx.db
        .query("delinquencies")
        .withIndex("by_state_and_closeAt", (q) => q.eq("state", "open").lt("closeAt", before))
        .take(STUCK_LIST)
    ).map((row) => ({
      delinquencyId: row._id,
      organizationId: row.organizationId,
      dueAt: row.dueAt,
      closeAt: row.closeAt,
    })),
});

/**
 * The two e-mails: which organization, that new work stopped at the due date, until when reading
 * and export go on, that the fiscal documents are deleted on that day and that keeping them is the
 * customer's legal duty, and the way back. Plain text; the name only says which organization.
 */
export function delinquencyMail(notice: {
  mail: Mail;
  organization: string;
  slug: string;
  dueAt: number;
  closeAt: number;
  siteUrl: string;
}) {
  const due = brasiliaDate(notice.dueAt);
  const close = brasiliaDate(notice.closeAt);
  const link = `${new URL(notice.siteUrl).origin}/app/${encodeURIComponent(notice.slug)}`;
  const subject =
    notice.mail === "due"
      ? `O plano da organização ${notice.organization} venceu sem pagamento`
      : `A organização ${notice.organization} será encerrada em ${close}`;
  return {
    subject,
    text: [
      `O plano da organização ${notice.organization} na Freecorps Fiscal venceu em ${due} sem pagamento. Desde então, a organização não recebe importações, capturas nem operações novas.`,
      "",
      `A leitura e a exportação dos documentos continuam até ${close}. Nessa data, se o pagamento não for feito, a Freecorps encerra a organização e apaga os documentos fiscais e os cadastros dela. A guarda dos XML pelo prazo da lei é obrigação do emitente e do destinatário das notas: exporte os documentos antes dessa data.`,
      "",
      notice.mail === "due"
        ? `Para voltar a usar, pague a fatura em aberto enquanto a Stripe ainda tenta a cobrança, até 3 semanas depois do vencimento, ou contrate um plano em Cobrança, no painel: ${link}`
        : `Para voltar a usar, contrate um plano em Cobrança, no painel: ${link}`,
      "",
      "Você recebe este e-mail por ser proprietário ou administrador da organização.",
    ].join("\n"),
  };
}
