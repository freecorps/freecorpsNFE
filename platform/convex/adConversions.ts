import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requirePlatformEnvironment } from "./environment";
import { DAY } from "./lib/operationalAudit";
import {
  adClickId,
  adConversionCredentials,
  reportSignup,
  type AdConversionOutcome,
} from "./lib/adConversionGoogle";

/**
 * #425: the account created from a Google Ads click counts once, reported to Google from the
 * server (docs/plataforma/PUBLIC.md, "Conversão dos anúncios"). The click id arrives with the
 * first sign-in (`auth.ts`); the row keeps it only until Google answers.
 */

/**
 * A sign-in this long after the account was created no longer counts as its signup. The signup's
 * own sign-in follows the code within minutes; a longer window would count an older account whose
 * owner came back through an ad, whose conversion Google discards for preceding the click.
 */
export const SIGNUP_WINDOW = DAY;
/** The row, without the click id once settled, lives this long from the signup. */
export const AD_CONVERSION_RETENTION = 90 * DAY;
/**
 * Waits after each attempt before the next one. The next attempt is scheduled before Google is
 * called, so an action that dies or hangs is retried too; after the last wait the report gives up.
 */
export const RETRY_DELAYS = [60_000, 10 * 60_000, 3_600_000, 6 * 3_600_000, DAY, DAY] as const;

/** The account's row: one per account, by `record`. */
const rowOf = (ctx: QueryCtx, userId: string) =>
  ctx.db
    .query("adConversions")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();

/** Cancels a job only while it can still run: a finished one is left as it is. */
async function cancelPending(ctx: MutationCtx, jobId: Id<"_scheduled_functions">) {
  const job = await ctx.db.system.get("_scheduled_functions", jobId);
  if (job?.state.kind === "pending") await ctx.scheduler.cancel(jobId);
}

/** The purge job, at most a week ahead: a later deadline is checked again then. */
const armExpire = (ctx: MutationCtx, conversionId: Id<"adConversions">, expiresAt: number) =>
  ctx.scheduler.runAt(
    Math.max(Date.now(), Math.min(expiresAt, Date.now() + 7 * DAY)),
    internal.adConversions.expire,
    { conversionId },
  );

/** Ends the report: the click id goes, only the account's mark stays until `expiresAt`. */
async function settleAs(
  ctx: MutationCtx,
  row: Doc<"adConversions">,
  fields: { state: "sent" | "refused"; requestId?: string; reason?: string },
) {
  await cancelPending(ctx, row.jobId);
  const jobId = await armExpire(ctx, row._id, row.expiresAt);
  await ctx.db.patch("adConversions", row._id, { ...fields, gclid: undefined, jobId });
  if (fields.state === "sent") console.info(JSON.stringify({ type: "adConversion.sent" }));
  else console.warn(JSON.stringify({ type: "adConversion.refused", reason: fields.reason }));
}

/**
 * Records the account's click once, when the switch is on, the id is well formed and the account
 * was created within `SIGNUP_WINDOW`. Any later sign-in, with this or another click, changes
 * nothing: one account, one conversion.
 */
export const record = internalMutation({
  args: { userId: v.string(), gclid: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (requirePlatformEnvironment().adConversions !== "enabled") return null;
    const gclid = adClickId(args.gclid);
    if (!gclid || !args.userId || args.userId.length > 64) return null;
    if (await rowOf(ctx, args.userId)) return null;
    const user: { createdAt?: unknown } | null = await ctx.runQuery(
      components.betterAuth.adapter.findOne,
      { model: "user", where: [{ field: "_id", value: args.userId }] },
    );
    const signedUpAt = typeof user?.createdAt === "number" ? user.createdAt : null;
    if (signedUpAt === null || Date.now() - signedUpAt > SIGNUP_WINDOW) return null;
    const jobId = await ctx.scheduler.runAfter(0, internal.adConversions.claim, {
      userId: args.userId,
    });
    await ctx.db.insert("adConversions", {
      userId: args.userId,
      gclid,
      signedUpAt,
      state: "pending",
      attempts: 0,
      expiresAt: signedUpAt + AD_CONVERSION_RETENTION,
      jobId,
    });
    return null;
  },
});

/**
 * Takes the next attempt of a pending row. A scheduled mutation, which Convex always runs: it
 * schedules the attempt after this one first, then the action that calls Google, so an action that
 * dies or hangs leaves the next attempt in place. Past the last attempt, or with the switch off,
 * the report ends without Google.
 */
export const claim = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const row = await rowOf(ctx, userId);
    if (!row || row.state !== "pending" || !row.gclid) return null;
    // An invalid profile would make this job fail and leave the row pending with its click id,
    // with no job left to end it: it ends here instead.
    let switchState: "enabled" | "disabled" | "invalid";
    try {
      switchState = requirePlatformEnvironment().adConversions;
    } catch {
      switchState = "invalid";
    }
    if (switchState !== "enabled") {
      const reason = switchState === "invalid" ? "ENVIRONMENT_INVALID" : "AD_CONVERSIONS_DISABLED";
      await settleAs(ctx, row, { state: "refused", reason });
      return null;
    }
    const attempt = row.attempts;
    const delay = RETRY_DELAYS[attempt];
    if (delay === undefined) {
      await settleAs(ctx, row, { state: "refused", reason: "RETRIES_EXHAUSTED" });
      return null;
    }
    await cancelPending(ctx, row.jobId);
    const jobId = await ctx.scheduler.runAfter(delay, internal.adConversions.claim, { userId });
    await ctx.db.patch("adConversions", row._id, { attempts: attempt + 1, jobId });
    // Only the account and the attempt go in the job's arguments: the click id stays in the row.
    await ctx.scheduler.runAfter(0, internal.adConversions.report, { userId, attempt });
    return null;
  },
});

/** The event of the attempt the action carries, while it is still the latest; null otherwise. */
export const attemptOf = internalQuery({
  args: { userId: v.string(), attempt: v.number() },
  returns: v.union(v.object({ gclid: v.string(), signedUpAt: v.number() }), v.null()),
  handler: async (ctx, { userId, attempt }) => {
    const row = await rowOf(ctx, userId);
    if (!row || row.state !== "pending" || row.attempts !== attempt + 1 || !row.gclid) return null;
    return { gclid: row.gclid, signedUpAt: row.signedUpAt };
  },
});

export const report = internalAction({
  args: { userId: v.string(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { userId, attempt }) => {
    const event = await ctx.runQuery(internal.adConversions.attemptOf, { userId, attempt });
    if (!event) return null;
    // oxlint-disable-next-line freecorps/no-process-env -- credenciais do Google, lidas na chamada e fora do perfil
    const credentials = adConversionCredentials(process.env);
    const outcome: AdConversionOutcome = credentials
      ? await reportSignup({ userId, ...event }, credentials)
      : { kind: "refused", reason: "GOOGLE_ADS_NOT_CONFIGURED" };
    await ctx.runMutation(internal.adConversions.settle, { userId, attempt, outcome });
    return null;
  },
});

/**
 * Applies one answer. Google's acceptance ends a pending report whenever it arrives; a refusal or
 * a transient failure counts only for the latest attempt, whose successor is already scheduled.
 */
export const settle = internalMutation({
  args: {
    userId: v.string(),
    attempt: v.number(),
    outcome: v.union(
      v.object({ kind: v.literal("sent"), requestId: v.string() }),
      v.object({ kind: v.literal("retry"), reason: v.string() }),
      v.object({ kind: v.literal("refused"), reason: v.string() }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { userId, attempt, outcome }) => {
    const row = await rowOf(ctx, userId);
    if (!row || row.state !== "pending") return null;
    if (outcome.kind === "sent") {
      // Google may accept without a readable id: the row then keeps none.
      await settleAs(ctx, row, {
        state: "sent",
        ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
      });
      return null;
    }
    if (row.attempts !== attempt + 1) return null;
    if (outcome.kind === "refused")
      await settleAs(ctx, row, { state: "refused", reason: outcome.reason });
    else await ctx.db.patch("adConversions", row._id, { reason: outcome.reason });
    return null;
  },
});

/** Removes the row at the end of its retention. */
export const expire = internalMutation({
  args: { conversionId: v.id("adConversions") },
  returns: v.null(),
  handler: async (ctx, { conversionId }) => {
    const row = await ctx.db.get("adConversions", conversionId);
    if (!row || row.state === "pending") return null;
    if (row.expiresAt <= Date.now()) await ctx.db.delete("adConversions", conversionId);
    else
      await ctx.db.patch("adConversions", conversionId, {
        jobId: await armExpire(ctx, conversionId, row.expiresAt),
      });
    return null;
  },
});

/**
 * The account's deletion takes its row too (`account.ts`). An attempt already calling Google when
 * the account goes still reaches it: a window of seconds, the length of one call.
 */
export async function eraseAdConversion(ctx: MutationCtx, userId: string) {
  const row = await rowOf(ctx, userId);
  if (!row) return;
  await cancelPending(ctx, row.jobId);
  await ctx.db.delete("adConversions", row._id);
}

/**
 * D05: a restore brings the rows back without their jobs (`retentionRecovery.ts`). A settled row
 * waits for its purge again. A pending one ends without reporting: the recovery runs before the
 * account deletions are reapplied, and a deleted account's click must not reach Google.
 */
export async function rearmAdConversion(ctx: MutationCtx, row: Doc<"adConversions">) {
  if (row.state === "pending")
    await settleAs(ctx, row, { state: "refused", reason: "RESTORE_INTERRUPTED" });
  else
    await ctx.db.patch("adConversions", row._id, {
      jobId: await armExpire(ctx, row._id, row.expiresAt),
    });
}
