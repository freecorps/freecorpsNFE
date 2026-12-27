import { paginationOptsValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import { requirePlatformEnvironment } from "./environment";
import { mailVoice, sendAccountMail } from "./lib/accountMail";
import { closureOf } from "./lib/organizationClosure";
import { newestNoticedPrivacyPolicy, privacyPolicyNoticesDue } from "./lib/privacyPolicy";
import { currentTermsOfUse, termsOfUseAcceptance } from "./lib/termsOfUse";

/**
 * The e-mail notice of a new version of the terms of use (#594), promised by section 11: once per
 * open organization that has not accepted the version, to its active owners and admins, through the
 * account e-mail channel (`docs/operacao/email.md`). `start` runs after each publication of every profile
 * that holds organizations (hosted sandbox, NFS-e fiscal production, validation and self-host) and
 * does nothing while no version is current, while account e-mail is disabled or once the sweep of
 * the current version is done.
 *
 * The sweep visits the organizations in batches (`batch`), each one scheduling one `notify` per
 * organization. `notify` writes the organization's row before anything is sent, inside the index
 * by organization and version, so a retried batch, a second chain or a new deploy finds it and
 * sends nothing. The send itself is the account channel's, one message per recipient: no automatic
 * retry, and a timeout or a refusal is counted as unconfirmed, never sent again; the console
 * notice still holds. Outside local development only the addresses in `ACCOUNT_EMAIL_RECIPIENTS`
 * get mail, unless the installation sets it to `*`: the others are counted in the row's `withheld` and never get this version's notice,
 * not even once the allowlist is lifted, since the row is final. `status` lists those rows and,
 * with `resumePending`, is the operator's (`ORGANIZATIONS.md`).
 *
 * The same sweep, rows and channel carry the notice of a new version of the privacy policy (#753),
 * promised by its section 9: `start` also starts one sweep per version still due, for every open
 * organization: each published version that does not hold yet, or holds since the day it was
 * published, and whose notice was not waived (`privacyPolicyNoticesDue`). The policy is not
 * accepted, so no organization is left out for having accepted it. Its rows carry `subject:
 * "privacy-policy"`; the versions of the two texts never share a name, so the rows of one never
 * answer for the other.
 */

const subject = v.union(v.literal("terms-of-use"), v.literal("privacy-policy"));
type Subject = Infer<typeof subject>;

/**
 * The versions whose notice is due for a subject, newest first, with the day each takes effect:
 * the current terms of use, or every privacy policy version still due.
 */
function dueVersions(kind: Subject) {
  if (kind === "privacy-policy") return privacyPolicyNoticesDue();
  const terms = currentTermsOfUse();
  return terms ? [terms] : [];
}
/** The notice of `version`, while it is still due. */
function due(kind: Subject, version: string) {
  return dueVersions(kind).find((notice) => notice.version === version) ?? null;
}

/** Organizations visited per batch: one read each, and one scheduled `notify` per organization. */
export const NOTICE_BATCH = 100;
/** Owners or admins read per page while gathering the recipients of one notice. */
const RECIPIENT_PAGE = 100;
/** Messages handed to the provider at once, one per recipient, each with its own timeout. */
const SEND_CONCURRENCY = 10;
/** Rows counted per state, and rows with withheld recipients, by `status`. */
const STATUS_SCAN = 1000;
/**
 * Rows listed per state, and rows with withheld recipients listed, by `status`; rows resumed per
 * call of `resumePending`.
 */
export const STUCK_LIST = 100;

const startOutcome = v.union(
  v.literal("none"),
  v.literal("disabled"),
  v.literal("started"),
  v.literal("resumed"),
  v.literal("done"),
);

const started = v.object({ version: v.union(v.string(), v.null()), outcome: startOutcome });

/**
 * Starts, or resumes from its cursor, the sweep of one version due. Idempotent: a finished sweep
 * is never run again, and a resumed one fences the previous chain by its generation.
 */
async function startSweep(
  ctx: MutationCtx,
  kind: Subject,
  notice: { version: string },
): Promise<Infer<typeof started>> {
  const { local, accounts } = requirePlatformEnvironment();
  // Without a channel nothing is recorded, so enabling it and publishing again sends.
  if (!local && !accounts.enabled) return { version: notice.version, outcome: "disabled" };
  const run = await ctx.db
    .query("termsOfUseNoticeRuns")
    .withIndex("by_version", (q) => q.eq("version", notice.version))
    .unique();
  if (run?.state === "done") return { version: notice.version, outcome: "done" };
  let generation = 1;
  if (run) {
    generation = run.generation + 1;
    await ctx.db.patch("termsOfUseNoticeRuns", run._id, { generation });
  } else
    await ctx.db.insert("termsOfUseNoticeRuns", {
      version: notice.version,
      generation,
      cursor: null,
      state: "running",
      organizations: 0,
      startedAt: Date.now(),
    });
  await ctx.scheduler.runAfter(0, internal.termsOfUseNotice.batch, {
    version: notice.version,
    generation,
    ...(kind === "privacy-policy" ? { subject: kind } : {}),
  });
  return { version: notice.version, outcome: run ? "resumed" : "started" };
}

/**
 * Starts the sweeps of every version due of a subject; answers the newest one's, or `none`. An
 * older version still due keeps its own sweep: a newer one never ends it.
 */
async function startSubject(ctx: MutationCtx, kind: Subject): Promise<Infer<typeof started>> {
  const [newest, ...older] = dueVersions(kind);
  if (!newest) return { version: null, outcome: "none" };
  for (const notice of older) await startSweep(ctx, kind, notice);
  return await startSweep(ctx, kind, newest);
}

/**
 * Starts the sweeps after a publication: the terms of use's (the top-level answer, as before #753)
 * and the privacy policy's (`privacyPolicy`, the newest version due).
 */
export const start = internalMutation({
  args: {},
  returns: v.object({ ...started.fields, privacyPolicy: started }),
  handler: async (ctx) => {
    const terms = await startSubject(ctx, "terms-of-use");
    const privacyPolicy = await startSubject(ctx, "privacy-policy");
    return { ...terms, privacyPolicy };
  },
});

/** One page of organizations: schedules their `notify` and the next page, in one transaction. */
export const batch = internalMutation({
  args: { version: v.string(), generation: v.number(), subject: v.optional(subject) },
  returns: v.null(),
  handler: async (ctx, { version, generation, subject: kind = "terms-of-use" }) => {
    const run = await ctx.db
      .query("termsOfUseNoticeRuns")
      .withIndex("by_version", (q) => q.eq("version", version))
      .unique();
    if (!run || run.state === "done" || run.generation !== generation) return null;
    // The version is no longer due: a newer terms of use replaced it, or the policy version holds.
    if (!due(kind, version)) {
      await ctx.db.patch("termsOfUseNoticeRuns", run._id, {
        state: "done",
        finishedAt: Date.now(),
      });
      return null;
    }
    const page = await ctx.db
      .query("organizations")
      .paginate({ cursor: run.cursor, numItems: NOTICE_BATCH });
    for (const organization of page.page)
      await ctx.scheduler.runAfter(0, internal.termsOfUseNotice.notify, {
        organizationId: organization._id,
        version,
        ...(kind === "privacy-policy" ? { subject: kind } : {}),
      });
    await ctx.db.patch("termsOfUseNoticeRuns", run._id, {
      cursor: page.continueCursor,
      organizations: run.organizations + page.page.length,
      ...(page.isDone ? { state: "done" as const, finishedAt: Date.now() } : {}),
    });
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.termsOfUseNotice.batch, {
        version,
        generation,
        ...(kind === "privacy-policy" ? { subject: kind } : {}),
      });
    return null;
  },
});

/**
 * Whether the organization still gets the notice of `version`: open and, for the terms of use, not
 * accepted. The privacy policy is not accepted.
 */
async function eligible(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  version: string,
  kind: Subject,
) {
  if (!due(kind, version)) return false;
  if (!(await ctx.db.get("organizations", organizationId))) return false;
  if (await closureOf(ctx, organizationId)) return false;
  if (kind === "privacy-policy") return true;
  return (await termsOfUseAcceptance(ctx, organizationId))?.version !== version;
}

/** Records the organization's notice, once per version, and schedules its send. */
export const notify = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    version: v.string(),
    subject: v.optional(subject),
  },
  returns: v.null(),
  handler: async (ctx, { organizationId, version, subject: kind = "terms-of-use" }) => {
    const existing = await ctx.db
      .query("termsOfUseNotices")
      .withIndex("by_organizationId_and_version", (q) =>
        q.eq("organizationId", organizationId).eq("version", version),
      )
      .unique();
    if (existing || !(await eligible(ctx, organizationId, version, kind))) return null;
    const noticeId = await ctx.db.insert("termsOfUseNotices", {
      organizationId,
      version,
      ...(kind === "privacy-policy" ? { subject: kind } : {}),
      state: "pending",
      recipients: 0,
      confirmed: 0,
      withheld: 0,
      createdAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.termsOfUseNotice.deliver, { noticeId });
    return null;
  },
});

/**
 * Claims a pending notice for its single send and returns what the message needs. A closure or an
 * acceptance in between ends it as `skipped`. Only one claim of a row succeeds, so a resumed
 * `deliver` racing the original one never sends twice.
 */
export const claim = internalMutation({
  args: { noticeId: v.id("termsOfUseNotices") },
  returns: v.union(
    v.null(),
    v.object({
      organizationId: v.id("organizations"),
      organization: v.string(),
      version: v.string(),
      subject,
    }),
  ),
  handler: async (ctx, { noticeId }) => {
    const notice = await ctx.db.get("termsOfUseNotices", noticeId);
    if (notice?.state !== "pending") return null;
    const kind: Subject = notice.subject ?? "terms-of-use";
    const organization = await ctx.db.get("organizations", notice.organizationId);
    if (!organization || !(await eligible(ctx, notice.organizationId, notice.version, kind))) {
      await ctx.db.patch("termsOfUseNotices", noticeId, {
        state: "skipped",
        finishedAt: Date.now(),
      });
      return null;
    }
    await ctx.db.patch("termsOfUseNotices", noticeId, { state: "sending", claimedAt: Date.now() });
    return {
      organizationId: notice.organizationId,
      organization: organization.name,
      version: notice.version,
      subject: kind,
    };
  },
});

/**
 * One page of the organization's active members with one role, read by the index on the role:
 * every owner and admin is found however many other members the organization has.
 */
export const recipients = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    role: v.union(v.literal("owner"), v.literal("admin")),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    emails: v.array(v.string()),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, { organizationId, role, paginationOpts }) => {
    const page = await ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_state_and_role", (q) =>
        q.eq("organizationId", organizationId).eq("state", "active").eq("role", role),
      )
      .paginate(paginationOpts);
    return {
      emails: page.page.map((member) => member.email.trim().toLowerCase()),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

const outcome = v.union(
  v.literal("sent"),
  v.literal("partial"),
  v.literal("unconfirmed"),
  v.literal("skipped"),
);

/** Ends a claimed send with its outcome; a late or repeated call changes nothing. */
export const finish = internalMutation({
  args: {
    noticeId: v.id("termsOfUseNotices"),
    state: outcome,
    recipients: v.number(),
    confirmed: v.number(),
    withheld: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { noticeId, ...result }) => {
    const notice = await ctx.db.get("termsOfUseNotices", noticeId);
    if (notice?.state !== "sending") return null;
    await ctx.db.patch("termsOfUseNotices", noticeId, { ...result, finishedAt: Date.now() });
    return null;
  },
});

/**
 * The one send of a notice: one message per active owner or admin, so no address sees the others
 * and a bounce stays with its own recipient. `sent` when the provider accepted every message,
 * `partial` when only some, `unconfirmed` when none; none is sent again.
 */
export const deliver = internalAction({
  args: { noticeId: v.id("termsOfUseNotices") },
  returns: v.null(),
  handler: async (ctx, { noticeId }) => {
    const claimed = await ctx.runMutation(internal.termsOfUseNotice.claim, { noticeId });
    if (!claimed) return null;
    const { local, accounts, siteUrl } = requirePlatformEnvironment();
    const notice = due(claimed.subject, claimed.version);
    const end = (state: Infer<typeof outcome>, recipients = 0, confirmed = 0, withheld = 0) =>
      ctx.runMutation(internal.termsOfUseNotice.finish, {
        noticeId,
        state,
        recipients,
        confirmed,
        withheld,
      });
    // The version is no longer due, or account e-mail was turned off since `notify`.
    if (!notice || (!local && !accounts.enabled)) {
      await end("skipped");
      return null;
    }
    const found = new Set<string>();
    for (const role of ["owner", "admin"] as const) {
      let cursor: string | null = null;
      for (;;) {
        const page: { emails: string[]; isDone: boolean; continueCursor: string } =
          await ctx.runQuery(internal.termsOfUseNotice.recipients, {
            organizationId: claimed.organizationId,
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
    if (to.length === 0) {
      await end("skipped", 0, 0, withheld);
      return null;
    }
    const message =
      claimed.subject === "privacy-policy"
        ? privacyPolicyNoticeMail({
            organization: claimed.organization,
            version: claimed.version,
            since: notice.since,
            effectiveAt: notice.effectiveAt,
            siteUrl,
          })
        : termsOfUseNoticeMail({
            organization: claimed.organization,
            version: claimed.version,
            effectiveAt: notice.effectiveAt,
            siteUrl,
          });
    let confirmed = 0;
    for (let index = 0; index < to.length; index += SEND_CONCURRENCY) {
      const sends = await Promise.allSettled(
        to.slice(index, index + SEND_CONCURRENCY).map((email) =>
          local
            ? ctx.runMutation(internal.mail.capture, {
                email,
                otp: claimed.version,
                type: claimed.subject,
              })
            : sendAccountMail(accounts, {
                // The text still names Freecorps: the documents it announces are its own.
                name: mailVoice(accounts.operator).name,
                to: [email],
                ...message,
              }),
        ),
      );
      // Never log addresses or the provider response; the row keeps the counts.
      confirmed += sends.filter((send) => send.status === "fulfilled").length;
    }
    const state = confirmed === to.length ? "sent" : confirmed === 0 ? "unconfirmed" : "partial";
    if (state !== "sent")
      console.warn(
        JSON.stringify({
          type: "terms_of_use_notice_delivery",
          noticeId,
          state,
          recipients: to.length,
          confirmed,
        }),
      );
    await end(state, to.length, confirmed, withheld);
    return null;
  },
});

const STATES = ["pending", "sending", "sent", "partial", "unconfirmed", "skipped"] as const;
const noticeState = v.union(
  v.literal("pending"),
  v.literal("sending"),
  v.literal("sent"),
  v.literal("partial"),
  v.literal("unconfirmed"),
  v.literal("skipped"),
);

/**
 * The operator's view of a version's notices (runbook in `ORGANIZATIONS.md`): the sweep, the rows
 * per state, counted up to `STATUS_SCAN` each (`capped` beyond it), the oldest `pending` and
 * `sending` rows created before `before`, an instant the operator passes, and the rows whose send
 * left owners or admins out of `ACCOUNT_EMAIL_RECIPIENTS` (`withheld`): counted the same way and
 * listed up to `STUCK_LIST`, whatever their state. Those recipients are never sent this version.
 */
export const status = internalQuery({
  args: { version: v.optional(v.string()), before: v.number(), subject: v.optional(subject) },
  returns: v.object({
    version: v.union(v.string(), v.null()),
    sweep: v.union(
      v.null(),
      v.object({
        state: v.union(v.literal("running"), v.literal("done")),
        organizations: v.number(),
        startedAt: v.number(),
        finishedAt: v.optional(v.number()),
      }),
    ),
    counts: v.array(v.object({ state: noticeState, count: v.number(), capped: v.boolean() })),
    stuck: v.array(
      v.object({
        noticeId: v.id("termsOfUseNotices"),
        organizationId: v.id("organizations"),
        state: v.union(v.literal("pending"), v.literal("sending")),
        createdAt: v.number(),
        claimedAt: v.optional(v.number()),
      }),
    ),
    withheld: v.object({
      count: v.number(),
      capped: v.boolean(),
      rows: v.array(
        v.object({
          noticeId: v.id("termsOfUseNotices"),
          organizationId: v.id("organizations"),
          state: noticeState,
          recipients: v.number(),
          withheld: v.number(),
        }),
      ),
    }),
  }),
  handler: async (ctx, args) => {
    // Without a version, the newest of the subject; a query never reads the clock (#45).
    const version =
      args.version ??
      (args.subject === "privacy-policy"
        ? newestNoticedPrivacyPolicy()
        : (currentTermsOfUse()?.version ?? null));
    if (version === null)
      return {
        version,
        sweep: null,
        counts: [],
        stuck: [],
        withheld: { count: 0, capped: false, rows: [] },
      };
    const run = await ctx.db
      .query("termsOfUseNoticeRuns")
      .withIndex("by_version", (q) => q.eq("version", version))
      .unique();
    const counts = [];
    for (const state of STATES) {
      const rows = await ctx.db
        .query("termsOfUseNotices")
        .withIndex("by_version_and_state_and_createdAt", (q) =>
          q.eq("version", version).eq("state", state),
        )
        .take(STATUS_SCAN + 1);
      counts.push({
        state,
        count: Math.min(rows.length, STATUS_SCAN),
        capped: rows.length > STATUS_SCAN,
      });
    }
    const stuck = [];
    for (const state of ["pending", "sending"] as const)
      for (const row of await ctx.db
        .query("termsOfUseNotices")
        .withIndex("by_version_and_state_and_createdAt", (q) =>
          q.eq("version", version).eq("state", state).lt("createdAt", args.before),
        )
        .take(STUCK_LIST))
        stuck.push({
          noticeId: row._id,
          organizationId: row.organizationId,
          state,
          createdAt: row.createdAt,
          ...(row.claimedAt === undefined ? {} : { claimedAt: row.claimedAt }),
        });
    // Only `finish` sets `withheld`, so these rows are final and nothing sends them again. The
    // organizations with the most recipients left out come first.
    const withheld = await ctx.db
      .query("termsOfUseNotices")
      .withIndex("by_version_and_withheld", (q) => q.eq("version", version).gt("withheld", 0))
      .order("desc")
      .take(STATUS_SCAN + 1);
    return {
      version,
      sweep: run && {
        state: run.state,
        organizations: run.organizations,
        startedAt: run.startedAt,
        ...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
      },
      counts,
      stuck,
      withheld: {
        count: Math.min(withheld.length, STATUS_SCAN),
        capped: withheld.length > STATUS_SCAN,
        rows: withheld.slice(0, STUCK_LIST).map((row) => ({
          noticeId: row._id,
          organizationId: row.organizationId,
          state: row.state,
          recipients: row.recipients,
          withheld: row.withheld,
        })),
      },
    };
  },
});

/**
 * Schedules again the send of the `pending` rows created more than
 * `olderThanMinutes` ago: their `deliver` never claimed them (it failed before the claim, or the
 * claim threw). Safe to repeat and to race the original `deliver`, since only one claim succeeds.
 * The terms of use resume their current version; the privacy policy, every version still due
 * (`version` names the newest). Up to `STUCK_LIST` rows per call, across versions; the operator
 * calls again while `resumed` is not zero. `sending` rows are never resumed: their messages may
 * have gone out.
 */
export const resumePending = internalMutation({
  args: { olderThanMinutes: v.optional(v.number()), subject: v.optional(subject) },
  returns: v.object({ version: v.union(v.string(), v.null()), resumed: v.number() }),
  handler: async (ctx, { olderThanMinutes = 60, subject: kind = "terms-of-use" }) => {
    // Every version still due of the subject, newest first; `version` names the newest.
    const versions = dueVersions(kind).map((notice) => notice.version);
    let resumed = 0;
    for (const version of versions) {
      if (resumed >= STUCK_LIST) break;
      const rows = await ctx.db
        .query("termsOfUseNotices")
        .withIndex("by_version_and_state_and_createdAt", (q) =>
          q
            .eq("version", version)
            .eq("state", "pending")
            .lt("createdAt", Date.now() - olderThanMinutes * 60_000),
        )
        .take(STUCK_LIST - resumed);
      for (const row of rows)
        await ctx.scheduler.runAfter(0, internal.termsOfUseNotice.deliver, { noticeId: row._id });
      resumed += rows.length;
    }
    return { version: versions[0] ?? null, resumed };
  },
});

/** `dd/mm/aaaa` of an instant in Brasília, UTC−3 all year since 2019. */
export function brasiliaDate(at: number) {
  const day = new Date(at - 3 * 3_600_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(day.getUTCDate())}/${pad(day.getUTCMonth() + 1)}/${day.getUTCFullYear()}`;
}

/**
 * The notice: the version, the day it takes effect and the link to its text in the console. Plain
 * text, with the organization's name only to say which one it concerns.
 */
export function termsOfUseNoticeMail(notice: {
  organization: string;
  version: string;
  effectiveAt: number;
  siteUrl: string;
}) {
  const date = brasiliaDate(notice.effectiveAt);
  const link = `${new URL(notice.siteUrl).origin}/termos/uso/${encodeURIComponent(notice.version)}`;
  return {
    subject: `Nova versão dos termos de uso da Freecorps Fiscal, vigente em ${date}`,
    text: [
      `Os termos de uso da Freecorps Fiscal têm uma versão nova, ${notice.version}, que passa a valer para a organização ${notice.organization} em ${date}.`,
      "",
      `Leia a versão nova: ${link}`,
      "",
      "Um proprietário da organização aceita a versão no console, no aviso que aparece ao entrar. Sem o aceite, a partir dessa data a organização mantém a leitura, a exportação e os pedidos de titulares, mas não cria operações novas. Quem não concordar pode cancelar o plano ou encerrar a organização antes da vigência, sem multa.",
      "",
      "Você recebe este e-mail por ser proprietário ou administrador da organização.",
    ].join("\n"),
  };
}

/**
 * The notice of a new version of the privacy policy (#753): the day it was published, the day it
 * takes effect and the link to the text of that version, `/privacidade/<versão>`, which also says
 * which version holds on each day. Nobody accepts it. A version that holds since the day it was
 * published (a change required by law or security) says so.
 */
export function privacyPolicyNoticeMail(notice: {
  organization: string;
  version: string;
  since: number;
  effectiveAt: number;
  siteUrl: string;
}) {
  const date = brasiliaDate(notice.effectiveAt);
  const published = brasiliaDate(notice.since);
  const immediate = notice.effectiveAt <= notice.since;
  const link = `${new URL(notice.siteUrl).origin}/privacidade/${encodeURIComponent(notice.version)}`;
  return {
    subject: immediate
      ? `Nova versão da política de privacidade da Freecorps Fiscal, vigente desde ${date}`
      : `Nova versão da política de privacidade da Freecorps Fiscal, vigente em ${date}`,
    text: [
      immediate
        ? `A política de privacidade da Freecorps Fiscal tem uma versão nova, publicada em ${published} e vigente desde então, por exigência legal ou de segurança.`
        : `A política de privacidade da Freecorps Fiscal tem uma versão nova, publicada em ${published}, que passa a valer em ${date}. A página da versão diz qual versão vale até lá.`,
      "",
      `Leia a versão nova: ${link}`,
      "",
      "A política vale para todos que usam o serviço e não pede aceite. A página mostra também as outras versões.",
      "",
      `Você recebe este e-mail por ser proprietário ou administrador da organização ${notice.organization}.`,
    ].join("\n"),
  };
}
