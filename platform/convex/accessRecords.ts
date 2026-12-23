import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { clientIp, ipBucket } from "../auth-transport";
import { DAY } from "./lib/operationalAudit";

const HOUR = 3_600_000;
/** The hour a record covers; the caller reads the clock, since a query must not (#580). */
export const accessHour = (at: number) => Math.floor(at / HOUR) * HOUR;
// Six consecutive months never exceed 184 days.
export const ACCESS_RETENTION = 184 * DAY;

/** One sweep deadline for the whole table, at most a week ahead. No job while nothing is retained. */
export async function arm(ctx: MutationCtx, expiresAt: number) {
  const nextAt = Math.min(expiresAt, Date.now() + 7 * DAY);
  const current = await ctx.db.query("accessRetention").first();
  if (current && current.nextAt <= nextAt) return;
  if (current) await ctx.scheduler.cancel(current.scheduledId);
  const scheduledId = await ctx.scheduler.runAt(nextAt, internal.accessRecords.sweep, {});
  if (current) await ctx.db.patch("accessRetention", current._id, { nextAt, scheduledId });
  else await ctx.db.insert("accessRetention", { nextAt, scheduledId });
}

/**
 * Whether the console access of this user, IP and hour is already recorded (#580). The auth
 * routes read it before `record`, so a session that already counted this hour runs no mutation;
 * the query stays cached while the row does not change. Same validation as `record`: an input it
 * would refuse reads as recorded, so nothing is written either.
 */
export const recorded = internalQuery({
  args: { userId: v.string(), ip: v.string(), hour: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const ip = clientIp(args.ip);
    if (!ip || !args.userId || args.userId.length > 64) return true;
    const existing = await ctx.db
      .query("accessRecords")
      .withIndex("by_userId_and_ip_and_hour", (q) =>
        q.eq("userId", args.userId).eq("ip", ip).eq("hour", args.hour),
      )
      .first();
    return existing !== null;
  },
});

/** Bounds of an IPv6 /64 in the text order of the index; null for an IPv4, matched whole. */
function rangeOf(ip: string) {
  if (!ip.includes(":")) return null;
  const groups = ipBucket(ip)
    .slice(0, -"::/64".length)
    .split(":")
    .map((group) => group.replace(/^0+(?=.)/, ""));
  // A stored address compresses the zeros that end its /64 together with those that follow.
  while (groups.length > 1 && groups.at(-1) === "0") groups.pop();
  const prefix = groups.join(":");
  return { from: `${prefix}:`, to: `${prefix};` };
}
/**
 * Whether the account of `email` already got in from the address's range (an IPv6 /64), within
 * the retention of the records. The sign-in asks it only once the account-wide ceiling is spent
 * (#1048). An address it cannot match reads as unknown: the ceiling holds.
 */
export const knownRange = internalQuery({
  args: { email: v.string(), ip: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const ip = clientIp(args.ip);
    const user: { _id: string } | null = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: args.email }],
    });
    if (!ip || !user) return false;
    const range = rangeOf(ip);
    const rows = await ctx.db
      .query("accessRecords")
      .withIndex("by_userId_and_ip_and_hour", (q) => {
        const own = q.eq("userId", user._id);
        return range ? own.gte("ip", range.from).lt("ip", range.to) : own.eq("ip", ip);
      })
      .take(100);
    return rows.some((row) => ipBucket(row.ip) === ipBucket(ip));
  },
});

/**
 * The holder who reset the password with the code of the mailbox: an access of the account, which
 * also makes the range known, so a spent ceiling does not keep them out after recovering (#1048).
 */
export const recordRecovery = internalMutation({
  args: { email: v.string(), ip: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user: { _id: string } | null = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: args.email }],
    });
    if (user) await recordUserAccess(ctx, user._id, args.ip);
    return null;
  },
});

export const record = internalMutation({
  args: { userId: v.string(), ip: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await recordUserAccess(ctx, args.userId, args.ip);
    return null;
  },
});

async function recordUserAccess(ctx: MutationCtx, userId: string, address: string) {
  const ip = clientIp(address);
  if (!ip || !userId || userId.length > 64) return;
  const hour = accessHour(Date.now());
  const existing = await ctx.db
    .query("accessRecords")
    .withIndex("by_userId_and_ip_and_hour", (q) =>
      q.eq("userId", userId).eq("ip", ip).eq("hour", hour),
    )
    .first();
  if (!existing) await insert(ctx, { userId, ip, hour });
}

export const recordActor = internalMutation({
  args: { actor: v.string(), ip: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await recordActorAccess(ctx, args.actor, args.ip);
    return null;
  },
});

/**
 * One row per key or member, client address and hour, for every admitted call: the REST telemetry
 * of an API key (`observability.recordRequest`) writes it in its own transaction, so a call pays
 * one write after the route instead of two, whether the call gets an audit row or only adds to
 * the read totals (#641).
 */
export async function recordActorAccess(ctx: MutationCtx, actor: string, address: string) {
  const ip = clientIp(address);
  if (!ip || !/^(key|member):[A-Za-z0-9]{1,64}$/.test(actor)) return;
  const hour = accessHour(Date.now());
  const existing = await ctx.db
    .query("accessRecords")
    .withIndex("by_actor_and_ip_and_hour", (q) =>
      q.eq("actor", actor).eq("ip", ip).eq("hour", hour),
    )
    .first();
  if (!existing) await insert(ctx, { actor, ip, hour });
}

async function insert(
  ctx: MutationCtx,
  row: { userId?: string; actor?: string; ip: string; hour: number },
) {
  const at = Date.now();
  const expiresAt = at + ACCESS_RETENTION;
  await ctx.db.insert("accessRecords", { ...row, at, expiresAt });
  await arm(ctx, expiresAt);
}

export const sweep = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db
      .query("accessRecords")
      .withIndex("by_expiresAt", (q) => q.lte("expiresAt", now))
      .take(100);
    for (const row of rows) await ctx.db.delete("accessRecords", row._id);
    const job = await ctx.db.query("accessRetention").first();
    if (job) await ctx.db.delete("accessRetention", job._id);
    const next = await ctx.db.query("accessRecords").withIndex("by_expiresAt").first();
    if (next) await arm(ctx, Math.max(now + 1000, next.expiresAt));
    return rows.length;
  },
});
