import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type ActionCtx } from "./_generated/server";
import { requirePlatformEnvironment } from "./environment";
import { accountSenderName, sendAccountMail } from "./lib/accountMail";
import { archiveStatus, FISCAL_READ_WINDOW } from "./lib/coldArchiveCore";
import { archiveNoticeMailState, archiveState } from "./lib/coldArchiveSchema";
import { requireMembership } from "./lib/organizationAccess";

/**
 * What is left of the console's side of the cold custody of open organizations (ADR 0009, §1),
 * which ADR 0014, §3 replaced: no open organization gets a notice or a run any more
 * (`coldArchive:notice` refuses it). `status` still tells the members of an open organization in
 * custody, a state no hosted organization ever reached, since `FNFE_COLD_ARCHIVE` was never on.
 * The console's reads of fiscal data still count as activity (`markFiscalRead`), now against the
 * 12 months of the Free idle notice, and `sendNoticeMail` sends the idle closure notices
 * (`sandboxClosure.ts`).
 */

/** Owners or admins read per page while gathering the recipients of one notice. */
const RECIPIENT_PAGE = 100;
/** Messages handed to the provider at once, one per recipient, each with its own timeout. */
const SEND_CONCURRENCY = 10;
/** Notices listed per state by `sandboxClosure:mailStatus`, and resumed per `resumePending`. */
export const STUCK_LIST = 100;

const openReason = v.union(v.literal("free_inactive"), v.literal("paid_expired"));

/**
 * The custody of an open organization, for any active member: `null` outside it, from `frozen` to
 * `restoring`. A run still in its notice is `null` too: none is created any more (ADR 0014, §3).
 */
export const status = query({
  args: { organizationId: v.id("organizations") },
  returns: v.union(
    v.null(),
    v.object({
      runId: v.id("coldArchiveRuns"),
      state: archiveState,
      reason: openReason,
      /** When the archive was proven and the hot copy started to go; only once `archived`. */
      archivedAt: v.union(v.number(), v.null()),
    }),
  ),
  handler: async (ctx, { organizationId }) => {
    await requireMembership(ctx, organizationId, { archived: "allowed" });
    const run = await archiveStatus(ctx, organizationId);
    if (!run || run.state === "hot" || run.state === "notice" || run.reason === "closed")
      return null;
    return {
      runId: run._id,
      state: run.state,
      reason: run.reason,
      archivedAt: run.state === "archived" ? (run.verifiedAt ?? run.updatedAt) : null,
    };
  },
});

/**
 * A read of fiscal data in the console (the list or the detail of a document or of an issuance)
 * counts as activity of an open organization (ADR 0009, §1; #641), for the idle notices of
 * `sandboxClosure.ts`. The console's queries cannot
 * write, so the console calls this once the read arrives. Any active member counts, whatever the
 * role. The mark is `organizations.updatedAt`, the one "Manter ativa" moves and `lastActivity`
 * reads, written at most once per organization per `FISCAL_READ_WINDOW`: a recent mark makes the
 * call a read, so simultaneous readers do not contend on the organization. During an idle notice
 * the mark does not end it, but the closure, which evaluates eligibility again, cancels it. In
 * custody the fiscal reads are refused, and so is this.
 */
export const markFiscalRead = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { organization } = await requireMembership(ctx, args.organizationId);
    const now = Date.now();
    if (organization.updatedAt + FISCAL_READ_WINDOW > now) return null;
    await ctx.db.patch("organizations", organization._id, { updatedAt: now });
    return null;
  },
});

/**
 * The single send of a notice about one organization, as the notice of the terms of use: one
 * message per active owner or admin, through the account e-mail channel, never logging an
 * address or the provider's response. `skipped` when the channel is off or nobody may receive it,
 * `sent` when the provider accepted every message, `partial` when only some, `unconfirmed` when
 * none. The caller claimed the notice before and records the outcome after; nothing is retried.
 */
export async function sendNoticeMail(
  ctx: ActionCtx,
  notice: {
    organizationId: Id<"organizations">;
    type: "archive-notice" | "sandbox-closure-notice" | "delinquency-notice";
    /** Identifies the notice in the development mailbox. */
    otp: string;
    message: (siteUrl: string) => { subject: string; text: string };
  },
): Promise<{
  state: Infer<typeof archiveNoticeMailState>;
  recipients: number;
  confirmed: number;
  withheld: number;
}> {
  const { local, installation, accounts, siteUrl } = requirePlatformEnvironment();
  // Account e-mail turned off since the notice: nothing goes out; the console notice stands.
  if (!local && !accounts.enabled)
    return { state: "skipped", recipients: 0, confirmed: 0, withheld: 0 };
  const found = new Set<string>();
  for (const role of ["owner", "admin"] as const) {
    let cursor: string | null = null;
    for (;;) {
      const page: { emails: string[]; isDone: boolean; continueCursor: string } =
        await ctx.runQuery(internal.termsOfUseNotice.recipients, {
          organizationId: notice.organizationId,
          role,
          paginationOpts: { cursor, numItems: RECIPIENT_PAGE },
        });
      for (const email of page.emails) found.add(email);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
  }
  // Outside development, the channel only reaches its authorized recipients, unless the
  // installation lifted the allowlist (`ACCOUNT_EMAIL_RECIPIENTS=*`).
  const allowed =
    local || accounts.allowedRecipients === "any" ? null : new Set(accounts.recipients);
  const to = [...found].filter((email) => !allowed || allowed.has(email));
  const withheld = found.size - to.length;
  if (to.length === 0) return { state: "skipped", recipients: 0, confirmed: 0, withheld };
  const message = notice.message(siteUrl);
  let confirmed = 0;
  for (let index = 0; index < to.length; index += SEND_CONCURRENCY) {
    const sends = await Promise.allSettled(
      to.slice(index, index + SEND_CONCURRENCY).map((email) =>
        local
          ? ctx.runMutation(internal.mail.capture, { email, otp: notice.otp, type: notice.type })
          : sendAccountMail(accounts, {
              name: accountSenderName(installation),
              to: [email],
              ...message,
            }),
      ),
    );
    confirmed += sends.filter((send) => send.status === "fulfilled").length;
  }
  const state = confirmed === to.length ? "sent" : confirmed === 0 ? "unconfirmed" : "partial";
  return { state, recipients: to.length, confirmed, withheld };
}
