import { recordAudit } from "./operationalAudit";
import { RateLimiter } from "@freecorps/convex-rate-limiter";
import { canManageRole, type MembershipRole } from "@freecorps/contracts";
import { ConvexError } from "convex/values";
import type { QueryCtx, MutationCtx, ActionCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { components } from "../_generated/api";
import type { authComponent } from "../auth";
import { requirePlatformEnvironment } from "../environment";
import { closureOf, exportWindowOpen } from "./organizationClosure";
import { clockOf } from "./clock";
import { assertOrganizationHot } from "./coldArchiveCore";
import type { PublicErrorReason } from "@freecorps/contracts/external";

/**
 * Refuses with `code`. `availableAt`, when known, is the instant the refused sale becomes
 * available (ADR 0012, one paid plan at a time): the console shows it beside the code. `field`
 * names the request field that was refused, as a dotted path the REST answer repeats
 * (`error.field`), and `reason` the check that refused it (`error.reason`, #660).
 */
export function deny(
  code = "ACCESS_DENIED",
  detail: { availableAt?: number | null; field?: string; reason?: PublicErrorReason } = {},
): never {
  throw new ConvexError({
    code,
    ...(typeof detail.availableAt === "number" ? { availableAt: detail.availableAt } : {}),
    ...(detail.field ? { field: detail.field } : {}),
    ...(detail.reason ? { reason: detail.reason } : {}),
  });
}
/** The code of a `deny` refusal, or null for any other error. */
export function denialCode(error: unknown) {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  return data && typeof data === "object" && "code" in data && typeof data.code === "string"
    ? data.code
    : null;
}
type AuthUser = NonNullable<Awaited<ReturnType<typeof authComponent.safeGetAuthUser>>>;
/**
 * The Better Auth user of the caller's session, or null. Replaces `safeGetAuthUser`, whose
 * session lookup filters `expiresAt` by the wall clock and so makes every query uncacheable
 * (#43). A query finds the session by `_id` only: the JWT that names it lasts 15 minutes and
 * is only issued for a live session, and logout, revocation and account deletion remove the
 * row. A mutation, or an action that calls this itself, still refuses a session past `expiresAt`;
 * an action that checks access through a query accepts it like the query does.
 */
export async function sessionUser(
  ctx: QueryCtx | MutationCtx | ActionCtx,
): Promise<AuthUser | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity || typeof identity.sessionId !== "string") return null;
  const now = clockOf(ctx);
  const session = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "session",
    where: [
      { field: "_id", value: identity.sessionId },
      ...(now === null ? [] : [{ field: "expiresAt", operator: "gt" as const, value: now }]),
    ],
  });
  // The session must belong to the token's subject, not only exist.
  if (!session || session.userId !== identity.subject) return null;
  const user: AuthUser | null = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "_id", value: identity.subject }],
  });
  return user ?? null;
}
/** How recent the login must be for an action that asks for the password again. */
export const RECENT_LOGIN_MS = 15 * 60_000;
/**
 * The caller logged in within `RECENT_LOGIN_MS`: the session's `createdAt` is the password
 * login, which renewals keep. The actions that leave access or trust behind when the session ends,
 * and the two that end the organization or the account for good, ask for it, so a session token
 * taken from the browser cannot do them alone; the list is in docs/plataforma/ORGANIZATIONS.md.
 * Undoing access never asks. A query cannot read the clock. It adds to the access check of the action, never replaces
 * it: the lint lists it as a utility, so a function still needs its own access helper.
 */
export async function requireRecentLogin(ctx: MutationCtx | ActionCtx) {
  const identity = await ctx.auth.getUserIdentity();
  const session =
    identity && typeof identity.sessionId === "string"
      ? await ctx.runQuery(components.betterAuth.adapter.findOne, {
          model: "session",
          where: [{ field: "_id", value: identity.sessionId }],
        })
      : null;
  const now = Date.now();
  if (
    !session ||
    session.userId !== identity?.subject ||
    session.expiresAt <= now ||
    session.createdAt <= now - RECENT_LOGIN_MS
  )
    return deny("RECENT_LOGIN_REQUIRED");
}
export async function requireUser(ctx: QueryCtx | MutationCtx | ActionCtx) {
  requirePlatformEnvironment();
  const user = await sessionUser(ctx);
  if (!user) return deny("UNAUTHENTICATED");
  if (!user.emailVerified) return deny("EMAIL_UNVERIFIED");
  return user;
}
export async function findMembership(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  userId: string,
) {
  return ctx.db
    .query("memberships")
    .withIndex("by_organizationId_and_authUserId", (q) =>
      q.eq("organizationId", organizationId).eq("authUserId", userId),
    )
    .unique();
}
/**
 * What a caller lets through while the organization is in cold custody. `archived: "allowed"`
 * is only for the actions ADR 0009, §2 keeps open: reads of non-fiscal data, revoking keys,
 * credentials and accesses, removing members and invitations, requesting the closure and the
 * plan change, which `allocateOffer` decides by state. Every other call refuses
 * `ORGANIZATION_ARCHIVED` from the freeze to the end of the rehydration.
 */
export type CustodyOption = { archived?: "allowed" };
type MembershipOptions = { closed?: "export"; outsider?: "NOT_FOUND" } & CustodyOption;
/**
 * What `requireMembership` proved. `hot` says the cold-custody check ran (no `archived:
 * "allowed"`); `closure` is not null only for a closed organization whose export was admitted.
 */
export type Member = {
  user: AuthUser;
  membership: Doc<"memberships">;
  organization: Doc<"organizations">;
  closure: Awaited<ReturnType<typeof closureOf>>;
  hot: boolean;
};
/**
 * What the caller already proved in the same function (#570): the user of `requireUser`, or a
 * `Member`. A `Member` of the same organization whose options cover the ones asked now is the
 * answer; anything else runs the check again, reusing only the user.
 */
export type Proven = { user: AuthUser } | Member;
function covers(proven: Proven, organizationId: Id<"organizations">, options: MembershipOptions) {
  return (
    "membership" in proven &&
    proven.organization._id === organizationId &&
    (proven.hot || options.archived === "allowed") &&
    (proven.closure === null || options.closed === "export")
  );
}
/**
 * A closed organization only admits the export of its data, while the window lasts. `proven`
 * is what the same function already checked; it saves reading the session, the user and the
 * membership again, never the check.
 */
export async function requireMembership(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  options: MembershipOptions = {},
  proven?: Proven,
): Promise<Member> {
  if (proven && covers(proven, organizationId, options)) return proven as Member;
  const user = proven?.user ?? (await requireUser(ctx));
  const membership = await findMembership(ctx, organizationId, user._id);
  // `outsider: "NOT_FOUND"`: a call that reached the organization through a record's id answers
  // as if the id did not exist, so a non-member cannot tell a foreign record from a missing one.
  if (!membership || membership.state !== "active") return deny(options.outsider);
  const organization = await ctx.db.get("organizations", organizationId);
  if (!organization) return deny();
  const hot = options.archived !== "allowed";
  if (hot) await assertOrganizationHot(ctx, organizationId);
  const closure = await closureOf(ctx, organizationId);
  if (closure && !(options.closed === "export" && exportWindowOpen(closure, clockOf(ctx))))
    return deny("ORGANIZATION_CLOSED");
  return { user, membership, organization, closure, hot };
}
/**
 * The first check of a person who reached an organization through a record's id, before any
 * other: without an active membership the answer is NOT_FOUND, the same as for an id that does
 * not exist, also without a session. Only that: custody, closure and role stay with the caller's own check, which follows,
 * so a member gets the codes it got before. An API key needs none: `keyAccess` answers NOT_FOUND.
 */
export async function requireInsider(ctx: QueryCtx, organizationId: Id<"organizations">) {
  requirePlatformEnvironment();
  // No session is outside too: `requireUser` would answer UNAUTHENTICATED for an id that exists.
  const user = await sessionUser(ctx);
  const membership = user ? await findMembership(ctx, organizationId, user._id) : null;
  if (!membership || membership.state !== "active") deny("NOT_FOUND");
}
export function requireManager(membership: Doc<"memberships">) {
  if (membership.role !== "owner" && membership.role !== "admin") deny();
}
/** Decisions only the owner takes, such as accepting a fiscal loss in a capture (#442). */
export function requireOwner(membership: Doc<"memberships">) {
  if (membership.role !== "owner") deny();
}
export function requireRoleGrant(membership: Doc<"memberships">, role: MembershipRole) {
  if (!canManageRole(membership.role, role)) deny();
}
export function normalizeEmail(value: string) {
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) deny("INVALID_EMAIL");
  return email;
}
export function organizationName(value: string) {
  const name = value.trim();
  if (
    name.length < 2 ||
    name.length > 80 ||
    name.split("").some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    deny("INVALID_NAME");
  return name;
}
export async function audit(
  ctx: MutationCtx,
  entry: Omit<Doc<"organizationAudit">, "_id" | "_creationTime" | "createdAt">,
) {
  await recordAudit(ctx, {
    organizationId: entry.organizationId,
    actor: entry.actorUserId,
    action: entry.action,
    target: entry.target,
  });
  await ctx.db.insert("organizationAudit", { ...entry, createdAt: Date.now() });
}
/**
 * Whether the invitation is one a deleted account left to a pending erasure (#1267). It is already
 * revoked, by that account: whoever writes invitations leaves it to the erasure, which records it.
 */
export async function awaitingErasure(ctx: QueryCtx, invitation: Doc<"invitations">) {
  if (!invitation.email) return false;
  const erasure = await ctx.db
    .query("accountErasures")
    .withIndex("by_email_and_until", (q) =>
      q.eq("email", invitation.email).gte("until", invitation._creationTime),
    )
    .first();
  return erasure !== null;
}
/**
 * Removes an active member: the membership stays as history, its company grants lapse with the
 * epoch, and pending invitations to the same address in that organization are revoked. The
 * caller checks permission and the last owner.
 */
export async function withdrawMembership(
  ctx: MutationCtx,
  organization: Doc<"organizations">,
  target: Doc<"memberships">,
  actorUserId: string,
) {
  const now = Date.now();
  await ctx.db.patch("memberships", target._id, {
    state: "removed",
    companyAccessEpoch: (target.companyAccessEpoch ?? 0) + 1,
    version: target.version + 1,
    updatedAt: now,
  });
  // Withdrawal of membership also withdraws earlier invitations to the same account.
  // The indexed range participates in OCC with invitation reservation/consumption.
  for (const status of ["pending", "sending"] as const) {
    const invitations = await ctx.db
      .query("invitations")
      .withIndex("by_organizationId_and_email_and_status", (q) =>
        q.eq("organizationId", organization._id).eq("email", target.email).eq("status", status),
      )
      .order("desc")
      .take(2);
    for (const invitation of invitations) {
      if (await awaitingErasure(ctx, invitation)) continue;
      await ctx.db.patch("invitations", invitation._id, { status: "revoked", updatedAt: now });
      await audit(ctx, {
        organizationId: organization._id,
        actorUserId,
        action: "invitation.revoked",
        target: invitation._id,
      });
    }
  }
  await ctx.db.patch("organizations", organization._id, {
    ownerCount: organization.ownerCount - Number(target.role === "owner"),
    memberCount: organization.memberCount - 1,
    updatedAt: now,
  });
  await audit(ctx, {
    organizationId: organization._id,
    actorUserId,
    action: "member.removed",
    target: target._id,
    beforeRole: target.role,
  });
}
const limiter = new RateLimiter(components.rateLimiter);
export async function limitOrganizationAction(
  ctx: MutationCtx | ActionCtx,
  operation: string,
  key: string,
  rate = 10,
) {
  const result = await limiter.limit(ctx, `organization-${operation}`, {
    key,
    config: { kind: "fixed window", rate, capacity: rate, period: 60_000, start: 0 },
  });
  if (!result.ok) deny("RATE_LIMITED");
}
export function boundedPagination<T extends { numItems: number }>(options: T): T {
  return { ...options, numItems: Math.min(50, Math.max(1, options.numItems)) };
}
