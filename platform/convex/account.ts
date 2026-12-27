import type { AccountProfile } from "@freecorps/contracts";
import { ConvexError, v } from "convex/values";
import {
  action,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { eraseAdConversion } from "./adConversions";
import { requirePlatformEnvironment } from "./environment";
import {
  accountSenderName,
  createAccountMailProvider,
  type AccountMessage,
} from "./lib/accountMail";
import { limitAccountMail } from "./lib/authRequest";
import { archiveHoldsPurge, archiveStatus } from "./lib/coldArchiveCore";
import {
  audit,
  deny,
  limitOrganizationAction,
  normalizeEmail,
  requireRecentLogin,
  requireUser,
  sessionUser,
  withdrawMembership,
} from "./lib/organizationAccess";
import { closureOf } from "./lib/organizationClosure";
import {
  ERASURE_BATCH,
  erasedUntil,
  eraseInvitations,
  newestInvitation,
} from "./lib/organizationInvitations";
import { membershipRole } from "./lib/organizationValues";
import { sha256Hex } from "./lib/sha256";

/**
 * What the panel offers without a session, all from the account e-mail (`accountPolicy`).
 * `openRegistration`: any e-mail can sign up. Anyone reads this answer, so it never says which
 * addresses are authorized when it is false.
 * `invitationEmail`: the invitation code only reaches the person by e-mail, so without it the
 * console does not offer to send invitations (#538).
 * `emailChange`: changing the login e-mail needs a code sent to the new address, so without it
 * the console does not offer the change (#628).
 */
export const capabilities = query({
  args: {},
  returns: v.object({
    registration: v.boolean(),
    openRegistration: v.boolean(),
    emailRecovery: v.boolean(),
    invitationEmail: v.boolean(),
    emailChange: v.boolean(),
  }),
  handler: async () => {
    const { local, accounts } = requirePlatformEnvironment();
    return {
      registration: accounts.enabled,
      openRegistration: local || accounts.allowedRecipients === "any",
      emailRecovery: accounts.enabled,
      invitationEmail: accounts.enabled,
      emailChange: accounts.enabled,
    };
  },
});

// freecorps-access: sem-tenant — lê só a conta Better Auth de quem chama
export const profile = query({
  args: {},
  returns: v.object({ name: v.string(), emailVerified: v.literal(true), organization: v.null() }),
  handler: async (ctx) => {
    requirePlatformEnvironment();
    const user = await sessionUser(ctx);
    if (!user) throw new ConvexError({ code: "UNAUTHENTICATED" });
    if (!user.emailVerified) throw new ConvexError({ code: "EMAIL_UNVERIFIED" });
    return {
      name: user.name,
      emailVerified: true as const,
      organization: null,
    } satisfies AccountProfile;
  },
});

/**
 * D02: correction and deletion of the account by its holder (decision of 19/10/2026, issue #254).
 * The membership copies name and e-mail when the person joins; every change of the account
 * rewrites those copies in the same transaction, active and removed alike.
 */
export const DELETED_ACCOUNT_NAME = "Conta excluída";
const EMAIL_CHANGE_TTL = 10 * 60_000;
const EMAIL_CHANGE_ATTEMPTS = 3;

function accountName(value: string) {
  const name = value.trim();
  if (
    name.length < 2 ||
    name.length > 100 ||
    name.split("").some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    deny("INVALID_NAME");
  return name;
}
/** Eight uniform digits; bytes of 250 and above are discarded to avoid modulo bias. */
function emailChangeCode() {
  let code = "";
  while (code.length < 8)
    for (const byte of crypto.getRandomValues(new Uint8Array(16)))
      if (byte < 250 && code.length < 8) code += String(byte % 10);
  return code;
}
async function membershipsOf(ctx: MutationCtx, authUserId: string) {
  const rows: Doc<"memberships">[] = [];
  for (const state of ["active", "removed"] as const)
    for await (const membership of ctx.db
      .query("memberships")
      .withIndex("by_authUserId_and_state", (q) =>
        q.eq("authUserId", authUserId).eq("state", state),
      ))
      rows.push(membership);
  return rows;
}
async function accountByEmail(ctx: MutationCtx, email: string): Promise<{ _id: string } | null> {
  return ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email }],
  });
}
/** Removes every row of a component model that points at the account, page by page. */
async function deleteAll(
  ctx: MutationCtx,
  model: "session" | "account" | "twoFactor",
  authUserId: string,
) {
  let removed = 0;
  let cursor: string | null = null;
  for (;;) {
    const result: { count: number; isDone: boolean; continueCursor: string } =
      await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
        input: { model, where: [{ field: "userId", value: authUserId }] },
        paginationOpts: { cursor, numItems: 100 },
      });
    removed += result.count;
    if (result.isDone) return removed;
    cursor = result.continueCursor;
  }
}
/** The OTP rows Better Auth keeps per address (`<type>-otp-<email>`). */
async function deleteVerifications(ctx: MutationCtx, email: string) {
  const identifiers = ["email-verification", "forget-password", "sign-in"].map(
    (type) => `${type}-otp-${email}`,
  );
  const result: { count: number } = await ctx.runMutation(
    components.betterAuth.adapter.deleteMany,
    {
      input: {
        model: "verification",
        where: [{ field: "identifier", operator: "in", value: identifiers }],
      },
      paginationOpts: { cursor: null, numItems: 100 },
    },
  );
  return result.count;
}
async function discardEmailChange(ctx: MutationCtx, authUserId: string) {
  const pending = await ctx.db
    .query("emailChanges")
    .withIndex("by_authUserId", (q) => q.eq("authUserId", authUserId))
    .unique();
  if (pending) await ctx.db.delete("emailChanges", pending._id);
}

// freecorps-access: sem-tenant — grava só a conta e as participações de quem chama
export const rename = mutation({
  args: { name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const name = accountName(args.name);
    await limitOrganizationAction(ctx, "account-update", user._id);
    if (name === user.name) return null;
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: "user",
        where: [{ field: "_id", value: user._id }],
        update: { name, updatedAt: Date.now() },
      },
    });
    // The version stays: it guards role changes and the invitations this member issued.
    for (const membership of await membershipsOf(ctx, user._id))
      await ctx.db.patch("memberships", membership._id, { name });
    return null;
  },
});

/**
 * Stores the hashed code for the new address. An address of another account receives no code,
 * so the answer is the same in both cases; the confirmation refuses it again in its own
 * transaction.
 */
export const reserveEmailChange = internalMutation({
  args: { email: v.string(), codeHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const email = normalizeEmail(args.email);
    if (email === normalizeEmail(user.email)) deny("EMAIL_UNCHANGED");
    await limitOrganizationAction(ctx, "email-change", user._id, 3);
    const now = Date.now();
    for (const expired of await ctx.db
      .query("emailChanges")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", now))
      .take(20))
      await ctx.db.delete("emailChanges", expired._id);
    await discardEmailChange(ctx, user._id);
    if (await accountByEmail(ctx, email)) return false;
    await ctx.db.insert("emailChanges", {
      authUserId: user._id,
      email,
      codeHash: args.codeHash,
      attempts: 0,
      expiresAt: now + EMAIL_CHANGE_TTL,
    });
    return true;
  },
});

/**
 * Sends the code to the new address and a notice, without it, to the current one. The notice goes
 * out also when the new address is taken: only the holder reads it, and the caller's answer stays
 * the same. It does not spend the current address's budget, which anyone can exhaust from outside
 * to silence it; `reserveEmailChange` already limits the requests of the account.
 */
// freecorps-access: sem-tenant — troca só o e-mail da conta de quem chama
export const requestEmailChange = action({
  args: { email: v.string() },
  returns: v.object({ requestAccepted: v.literal(true) }),
  handler: async (ctx, args): Promise<{ requestAccepted: true }> => {
    const { local, installation, accounts, siteUrl } = requirePlatformEnvironment();
    const user = await requireUser(ctx);
    // Before the budget: the console repeats the call after the login.
    await requireRecentLogin(ctx);
    const email = normalizeEmail(args.email);
    // The recipient budget comes first, for every address, as in the account routes.
    if (!(await limitAccountMail(ctx, email)).ok) deny("RATE_LIMITED");
    const code = emailChangeCode();
    const send: boolean = await ctx.runMutation(internal.account.reserveEmailChange, {
      email,
      codeHash: await sha256Hex(`${email}:${code}`),
    });
    const deliver = async (message: AccountMessage) => {
      try {
        const provider = createAccountMailProvider(
          local
            ? {
                provider: "local",
                capture: (message) => ctx.runMutation(internal.mail.capture, message),
              }
            : accounts.enabled
              ? {
                  provider: "remote",
                  service: accounts.service,
                  from: accounts.from,
                  senderName: accountSenderName(installation, accounts.operator),
                  operator: accounts.operator,
                  allowedRecipients: accounts.allowedRecipients,
                  siteUrl,
                }
              : { provider: "disabled" },
        );
        await provider.send(message);
      } catch {
        // Never log the code or the provider response. The person asks for a new code.
        console.warn("ACCOUNT_EMAIL_UNAVAILABLE");
      }
    };
    await deliver({ email: user.email, otp: "", type: "email-change-notice" });
    if (send) await deliver({ email, otp: code, type: "email-change" });
    return { requestAccepted: true as const };
  },
});

/** Organizations told of an e-mail change per transaction; each one writes up to four rows. */
const EMAIL_AUDIT_BATCH = 100;
/**
 * One line in each organization, about its own membership: no address, and nothing of the others
 * (#1268). A membership the purge of a closed organization already removed has nowhere to record.
 */
async function auditEmailChange(ctx: MutationCtx, membershipIds: Id<"memberships">[]) {
  for (const id of membershipIds) {
    const membership = await ctx.db.get("memberships", id);
    if (!membership) continue;
    await audit(ctx, {
      organizationId: membership.organizationId,
      actorUserId: membership.authUserId,
      action: "member.email-changed",
      target: membership._id,
    });
  }
}
/** The memberships are the ones active at the change, so leaving meanwhile keeps the line. */
export const auditEmailChangeBatch = internalMutation({
  args: { membershipIds: v.array(v.id("memberships")) },
  returns: v.null(),
  handler: async (ctx, { membershipIds }) => {
    await auditEmailChange(ctx, membershipIds);
    return null;
  },
});

/**
 * Returns the outcome instead of throwing, so a wrong code still commits its attempt. A valid
 * code changes `user` and every membership, records the change in each organization the person
 * belongs to, removes the OTP rows of both addresses and ends the open sessions: the person signs
 * in again with the new address.
 */
// freecorps-access: sem-tenant — troca só o e-mail da conta de quem chama
export const confirmEmailChange = mutation({
  args: { code: v.string() },
  returns: v.union(
    v.literal("changed"),
    v.literal("invalid"),
    v.literal("expired"),
    v.literal("exhausted"),
    v.literal("unavailable"),
  ),
  handler: async (ctx, { code }) => {
    const user = await requireUser(ctx);
    await requireRecentLogin(ctx);
    const pending = await ctx.db
      .query("emailChanges")
      .withIndex("by_authUserId", (q) => q.eq("authUserId", user._id))
      .unique();
    if (!pending) return "invalid";
    if (pending.expiresAt <= Date.now()) {
      await ctx.db.delete("emailChanges", pending._id);
      return "expired";
    }
    const value = code.trim();
    if (
      !/^\d{8}$/.test(value) ||
      (await sha256Hex(`${pending.email}:${value}`)) !== pending.codeHash
    ) {
      const attempts = pending.attempts + 1;
      if (attempts >= EMAIL_CHANGE_ATTEMPTS) {
        await ctx.db.delete("emailChanges", pending._id);
        return "exhausted";
      }
      await ctx.db.patch("emailChanges", pending._id, { attempts });
      return "invalid";
    }
    await ctx.db.delete("emailChanges", pending._id);
    // Safe to reveal now: the person proved control of the new address.
    if (await accountByEmail(ctx, pending.email)) return "unavailable";
    const previous = user.email.toLowerCase();
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: "user",
        where: [{ field: "_id", value: user._id }],
        update: { email: pending.email, emailVerified: true, updatedAt: Date.now() },
      },
    });
    const active: Id<"memberships">[] = [];
    for (const membership of await membershipsOf(ctx, user._id)) {
      await ctx.db.patch("memberships", membership._id, { email: pending.email });
      if (membership.state === "active") active.push(membership._id);
    }
    // Scheduled in this transaction and run once each: the code is spent, so no line repeats.
    await auditEmailChange(ctx, active.slice(0, EMAIL_AUDIT_BATCH));
    for (let at = EMAIL_AUDIT_BATCH; at < active.length; at += EMAIL_AUDIT_BATCH)
      await ctx.scheduler.runAfter(0, internal.account.auditEmailChangeBatch, {
        membershipIds: active.slice(at, at + EMAIL_AUDIT_BATCH),
      });
    await deleteVerifications(ctx, previous);
    await deleteVerifications(ctx, pending.email);
    await deleteAll(ctx, "session", user._id);
    return "changed";
  },
});

/**
 * The deadline of a membership that only the purge of its closed organization ends (#1364): nobody
 * leaves or is removed after the closure, and the membership keeps the export open meanwhile. The
 * purge starts at `exportUntil` and has until `purgeBy`; a legal hold keeps only the fiscal
 * documents, so it does not move it, unless it stops a cold archive run midway. `waiting`: the purge
 * would wait for such a run (`organizationClosure.purge`), and no date is certain.
 */
async function purgeDeadline(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const closure = await closureOf(ctx, organizationId);
  if (!closure) return null;
  return {
    exportUntil: closure.exportUntil,
    purgeBy: closure.purgeBy,
    waiting: archiveHoldsPurge(await archiveStatus(ctx, organizationId)),
  };
}
const blocker = v.object({
  organizationId: v.id("organizations"),
  name: v.string(),
  slug: v.string(),
  role: membershipRole,
  /** The only owner: transfer ownership or close the organization first. */
  onlyOwner: v.boolean(),
  /** Already closed: nothing to do but wait for the purge. */
  closure: v.union(
    v.null(),
    v.object({ exportUntil: v.number(), purgeBy: v.number(), waiting: v.boolean() }),
  ),
});
/** What still prevents the deletion: each organization the account is an active member of. */
// freecorps-access: sem-tenant — lê só as participações ativas de quem chama
export const deletion = query({
  args: {},
  returns: v.object({ blockers: v.array(blocker), more: v.boolean() }),
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const active = await ctx.db
      .query("memberships")
      .withIndex("by_authUserId_and_state", (q) =>
        q.eq("authUserId", user._id).eq("state", "active"),
      )
      .take(21);
    const blockers = [];
    for (const membership of active.slice(0, 20)) {
      const organization = await ctx.db.get("organizations", membership.organizationId);
      if (!organization) continue;
      blockers.push({
        organizationId: organization._id,
        name: organization.name,
        slug: organization.slug,
        role: membership.role,
        onlyOwner: membership.role === "owner" && organization.ownerCount === 1,
        closure: await purgeDeadline(ctx, organization._id),
      });
    }
    return { blockers, more: active.length > 20 };
  },
});

/**
 * Anonymizes the memberships, revokes the invitations still open to the address and deletes the
 * account rows. Shared by the deletion and its reapplication after a restore (D05).
 */
async function eraseAccount(ctx: MutationCtx, authUserId: string, emails: string[]) {
  // Anyone can invite an address, so its invitations have no bound: one batch goes here, and what
  // is left goes out of use in this same transaction and is rewritten by `eraseInvitationsBatch`.
  let invitations = 0,
    closedInvitations = 0,
    invitationsPending = false;
  for (const email of emails) {
    const until = await newestInvitation(ctx, email);
    if (until === null) continue;
    const limit = ERASURE_BATCH - invitations - closedInvitations;
    const erasure = { authUserId, email, after: await erasedUntil(ctx, email), until };
    const erased = await eraseInvitations(ctx, erasure, limit);
    invitations += erased.revoked;
    closedInvitations += erased.closed;
    if (erased.revoked + erased.closed < limit) continue;
    invitationsPending = true;
    await armAccountErasure(ctx, await ctx.db.insert("accountErasures", erasure));
  }
  // Role, dates, state and `authUserId` stay: they are the organization's history.
  const memberships = await membershipsOf(ctx, authUserId);
  for (const membership of memberships)
    await ctx.db.patch("memberships", membership._id, { name: DELETED_ACCOUNT_NAME, email: "" });
  await discardEmailChange(ctx, authUserId);
  await eraseAdConversion(ctx, authUserId);
  const access = await ctx.db
    .query("validationAccess")
    .withIndex("by_authUserId", (q) => q.eq("authUserId", authUserId))
    .unique();
  if (access) await ctx.db.delete("validationAccess", access._id);
  for (const email of emails) await deleteVerifications(ctx, email);
  await deleteAll(ctx, "session", authUserId);
  await deleteAll(ctx, "account", authUserId);
  await deleteAll(ctx, "twoFactor", authUserId);
  await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
    input: { model: "user", where: [{ field: "_id", value: authUserId }] },
  });
  return {
    memberships: memberships.length,
    invitations,
    closedInvitations,
    invitationsPending,
  };
}
export async function armAccountErasure(ctx: MutationCtx, erasureId: Id<"accountErasures">) {
  const jobId = await ctx.scheduler.runAfter(0, internal.account.eraseInvitationsBatch, {
    erasureId,
  });
  await ctx.db.patch("accountErasures", erasureId, { jobId });
}
/**
 * One batch of the invitations a deleted account left. The next one is scheduled in the same
 * transaction, so an interruption loses at most the batch it was on; running it again, also after
 * the end, changes nothing else. `retentionRecovery` schedules it again when the job is lost.
 */
export const eraseInvitationsBatch = internalMutation({
  args: { erasureId: v.id("accountErasures") },
  returns: v.null(),
  handler: async (ctx, { erasureId }) => {
    const erasure = await ctx.db.get("accountErasures", erasureId);
    if (!erasure) return null;
    const { revoked, closed } = await eraseInvitations(ctx, erasure, ERASURE_BATCH);
    if (revoked + closed === ERASURE_BATCH) {
      await armAccountErasure(ctx, erasureId);
      return null;
    }
    await ctx.db.delete("accountErasures", erasureId);
    console.info(
      JSON.stringify({ type: "account.invitations-erased", authUserId: erasure.authUserId }),
    );
    return null;
  },
});
/** Copy this line to the restricted register outside the database: a restore reapplies it. */
function logDeletion(
  authUserId: string,
  counts: Awaited<ReturnType<typeof eraseAccount>>,
  requestedBy: "holder" | "restore",
) {
  console.info(
    JSON.stringify({
      type: "account.deleted",
      authUserId,
      requestedBy,
      deletedAt: Date.now(),
      ...counts,
    }),
  );
}

/**
 * Only the holder, with a verified e-mail and a recent login, typing the address to confirm. Refused while any
 * membership is active; the check reads the same index the invitation acceptance writes, so a
 * concurrent acceptance conflicts with this transaction instead of slipping past it.
 *
 * With only closed organizations left it answers `ACCOUNT_AWAITS_PURGE`, with the last deadline in
 * `availableAt`; without it, some purge is waiting or late and there is no date to give.
 */
// freecorps-access: sem-tenant — apaga só a conta de quem chama
export const remove = mutation({
  args: { confirmation: v.string() },
  returns: v.null(),
  handler: async (ctx, { confirmation }) => {
    const user = await requireUser(ctx);
    const email = user.email.toLowerCase();
    if (confirmation.trim().toLowerCase() !== email) deny("CONFIRMATION_MISMATCH");
    let purgeBy = 0;
    for await (const membership of ctx.db
      .query("memberships")
      .withIndex("by_authUserId_and_state", (q) =>
        q.eq("authUserId", user._id).eq("state", "active"),
      )) {
      const closure = await purgeDeadline(ctx, membership.organizationId);
      if (!closure) deny("ACCOUNT_HAS_MEMBERSHIPS");
      const uncertain = closure.waiting || closure.purgeBy <= Date.now();
      purgeBy = Math.max(purgeBy, uncertain ? Infinity : closure.purgeBy);
    }
    if (purgeBy)
      deny("ACCOUNT_AWAITS_PURGE", { availableAt: Number.isFinite(purgeBy) ? purgeBy : null });
    // The address is on the screen: typing it does not tell the holder from a taken session (#1149).
    await requireRecentLogin(ctx);
    logDeletion(user._id, await eraseAccount(ctx, user._id, [email]), "holder");
    return null;
  },
});

/**
 * D05: reapplies an account deletion kept in the restricted register, before access reopens.
 * Memberships the snapshot brings back active are removed again, as they were before the
 * original deletion; a sole owner of an organization that is not closed blocks the
 * reapplication, which then changes nothing. Running it again after it applied changes nothing.
 */
export const reapplyDeletion = internalMutation({
  args: { authUserId: v.string() },
  returns: v.object({
    state: v.union(v.literal("applied"), v.literal("unchanged"), v.literal("blocked")),
    blockedOrganizations: v.array(v.id("organizations")),
  }),
  handler: async (ctx, { authUserId }) => {
    const user: { email: string } | null = await ctx.runQuery(
      components.betterAuth.adapter.findOne,
      { model: "user", where: [{ field: "_id", value: authUserId }] },
    );
    const memberships = await membershipsOf(ctx, authUserId);
    const emails = new Set<string>();
    if (user) emails.add(user.email.toLowerCase());
    for (const membership of memberships) if (membership.email) emails.add(membership.email);
    const active = memberships.filter((membership) => membership.state === "active");
    const blockedOrganizations = [];
    for (const membership of active) {
      const organization = await ctx.db.get("organizations", membership.organizationId);
      if (
        organization &&
        membership.role === "owner" &&
        organization.ownerCount === 1 &&
        !(await closureOf(ctx, organization._id))
      )
        blockedOrganizations.push(organization._id);
    }
    if (blockedOrganizations.length) return { state: "blocked" as const, blockedOrganizations };
    if (!user && !emails.size) return { state: "unchanged" as const, blockedOrganizations };
    for (const membership of active) {
      const organization = await ctx.db.get("organizations", membership.organizationId);
      if (organization) await withdrawMembership(ctx, organization, membership, "restore");
    }
    const counts = await eraseAccount(ctx, authUserId, [...emails]);
    logDeletion(authUserId, counts, "restore");
    return { state: "applied" as const, blockedOrganizations };
  },
});
