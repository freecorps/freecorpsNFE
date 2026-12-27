import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { requireEntitySlot } from "./lib/planCore";
import { canManageRole, invitationCompanyLimit, needsCompanyGrants } from "@freecorps/contracts";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requirePlatformEnvironment } from "./environment";
import { accountSenderName, createAccountMailProvider } from "./lib/accountMail";
import { limitInvitationMail } from "./lib/authRequest";
import {
  audit,
  awaitingErasure,
  boundedPagination,
  deny,
  findMembership,
  limitOrganizationAction,
  normalizeEmail,
  requireManager,
  requireMembership,
  requireRecentLogin,
  requireRoleGrant,
  requireUser,
} from "./lib/organizationAccess";
import { closureOf } from "./lib/organizationClosure";
import { sha256Hex } from "./lib/sha256";
import { companyAudit } from "./lib/companyAccess";
import {
  invitationCompany,
  invitationCompanyAccess,
  invitationStatus,
  membershipRole,
} from "./lib/organizationValues";

const lifetime = 72 * 60 * 60_000;
const previewValue = v.object({
  organizationName: v.string(),
  role: membershipRole,
  expiresAt: v.number(),
  companyAccess: invitationCompanyAccess,
  /** The chosen companies as they stand now; a null name will not be granted. */
  companies: v.array(invitationCompany),
});
/**
 * The acceptance (#32): `granted` lists the companies the new member reaches now, `dropped` those
 * of the invitation that no longer exist in the organization and were not granted.
 */
const acceptedValue = v.object({
  organizationId: v.id("organizations"),
  slug: v.string(),
  companyAccess: invitationCompanyAccess,
  granted: v.array(v.object({ companyId: v.id("companies"), name: v.string() })),
  dropped: v.array(
    v.object({ companyId: v.id("companies"), reason: v.literal("company-unavailable") }),
  ),
});
async function issuerActive(ctx: QueryCtx, invitation: Doc<"invitations">) {
  const issuer = await ctx.db.get("memberships", invitation.issuerMembershipId);
  return (
    !!issuer &&
    issuer.organizationId === invitation.organizationId &&
    issuer.state === "active" &&
    issuer.version === invitation.issuerVersion &&
    canManageRole(issuer.role, invitation.role)
  );
}
function companyAccessOf(role: Doc<"invitations">["role"]) {
  return needsCompanyGrants(role) ? ("granted" as const) : ("all" as const);
}
/**
 * The companies of an invitation as they stand now. A company removed since, or from another
 * organization, comes back without a document and is never granted.
 */
async function intendedCompanies(ctx: QueryCtx, invitation: Doc<"invitations">) {
  return Promise.all(
    (invitation.companyIds ?? []).map(async (companyId) => {
      const company = await ctx.db.get("companies", companyId);
      return {
        companyId,
        company: company?.organizationId === invitation.organizationId ? company : null,
      };
    }),
  );
}
/**
 * The company intent of a new invitation: distinct ids, all of the organization, only for a role
 * without implicit access. The issuer is already an owner or admin (`requireRoleGrant`), who
 * manages every company of the organization, so the choice needs no further per-company check.
 */
async function companyIntent(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  role: Doc<"invitations">["role"],
  input: Id<"companies">[],
) {
  const companyIds = [...new Set(input)];
  if (companyIds.length === 0) return companyIds;
  // Owner and admin reach every company: a list would read as a limit the role does not have.
  if (!needsCompanyGrants(role) || companyIds.length > invitationCompanyLimit)
    deny("INVALID_INVITATION_COMPANIES");
  for (const companyId of companyIds) {
    const company = await ctx.db.get("companies", companyId);
    // A foreign id answers like a removed one, without revealing that it exists elsewhere.
    if (company?.organizationId !== organizationId) deny("COMPANY_UNAVAILABLE");
  }
  return companyIds;
}
/**
 * Grants the still valid companies of an accepted invitation to the new membership, on the
 * issuer's authority: the caller has just checked, in this transaction, that the issuer is still
 * the same owner or admin (`issuerActive`). An active grant at the current epoch stays as it is.
 */
async function applyCompanyIntent(
  ctx: MutationCtx,
  invitation: Doc<"invitations">,
  membership: Doc<"memberships">,
  issuerUserId: string,
): Promise<Pick<Infer<typeof acceptedValue>, "granted" | "dropped">> {
  if (!needsCompanyGrants(invitation.role)) return { granted: [], dropped: [] };
  const granted: Infer<typeof acceptedValue>["granted"] = [];
  const dropped: Infer<typeof acceptedValue>["dropped"] = [];
  const epoch = membership.companyAccessEpoch ?? 0;
  for (const { companyId, company } of await intendedCompanies(ctx, invitation)) {
    if (!company) {
      dropped.push({ companyId, reason: "company-unavailable" });
      continue;
    }
    granted.push({ companyId, name: company.name });
    const grant = await ctx.db
      .query("companyGrants")
      .withIndex("by_companyId_and_membershipId", (q) =>
        q.eq("companyId", companyId).eq("membershipId", membership._id),
      )
      .unique();
    if (grant?.active && grant.membershipEpoch === epoch) continue;
    const data = {
      organizationId: invitation.organizationId,
      companyId,
      membershipId: membership._id,
      membershipEpoch: epoch,
      active: true,
      version: (grant?.version ?? 0) + 1,
      updatedAt: Date.now(),
    };
    if (grant) await ctx.db.patch("companyGrants", grant._id, data);
    else await ctx.db.insert("companyGrants", data);
    await companyAudit(ctx, company, issuerUserId, "company.granted", membership._id);
  }
  return { granted, dropped };
}
async function eligible(ctx: QueryCtx, tokenHash: string, asOf: number) {
  const user = await requireUser(ctx);
  const invitation = await ctx.db
    .query("invitations")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  if (
    !invitation ||
    invitation.status !== "pending" ||
    invitation.expiresAt <= asOf ||
    invitation.email !== normalizeEmail(user.email) ||
    !(await issuerActive(ctx, invitation)) ||
    (await awaitingErasure(ctx, invitation))
  )
    return deny("INVITATION_UNAVAILABLE");
  const organization = await ctx.db.get("organizations", invitation.organizationId);
  if (!organization) return deny("INVITATION_UNAVAILABLE");
  // The closure revokes open invitations in a later batch; until then the record itself refuses.
  if (await closureOf(ctx, organization._id)) return deny("INVITATION_UNAVAILABLE");
  return { user, invitation, organization };
}

export const reserve = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    email: v.string(),
    role: membershipRole,
    companyIds: v.array(v.id("companies")),
    tokenHash: v.string(),
  },
  returns: v.id("invitations"),
  handler: async (
    ctx,
    { organizationId, email: inputEmail, role, companyIds: input, tokenHash },
  ) => {
    const { membership, user } = await requireMembership(ctx, organizationId);
    requireRoleGrant(membership, role);
    if (role === "owner" || role === "admin") await requireRecentLogin(ctx);
    const companyIds = await companyIntent(ctx, organizationId, role, input);
    const email = normalizeEmail(inputEmail);
    if (email === normalizeEmail(user.email)) deny("SELF_INVITATION");
    await limitOrganizationAction(ctx, "invite", user._id);
    await limitOrganizationAction(ctx, "invite-recipient", await sha256Hex(email), 3);
    for (const status of ["pending", "sending"] as const) {
      const existing = await ctx.db
        .query("invitations")
        .withIndex("by_organizationId_and_email_and_status", (q) =>
          q.eq("organizationId", organizationId).eq("email", email).eq("status", status),
        )
        .order("desc")
        .take(2);
      for (const invitation of existing) {
        if (await awaitingErasure(ctx, invitation)) continue;
        // A crashed sender can be replaced explicitly after the bounded delivery window.
        const expiresAt =
          status === "sending"
            ? Math.min(invitation.expiresAt, invitation.createdAt + 60_000)
            : invitation.expiresAt;
        if (expiresAt > Date.now() && (await issuerActive(ctx, invitation)))
          deny("INVITATION_PENDING");
        await ctx.db.patch("invitations", invitation._id, {
          status: "revoked",
          updatedAt: Date.now(),
        });
        await audit(ctx, {
          organizationId,
          actorUserId: user._id,
          action: "invitation.revoked",
          target: invitation._id,
        });
      }
    }
    // Tells the manager early, without holding the slot: `consume` decides again. After the loop, so
    // an invitation still pending answers first.
    await requireEntitySlot(ctx, organizationId, "members");
    // Last, so an invitation this organization still has pending answers first. The code goes alone:
    // when the day was spent, and by whom, belongs to other organizations.
    if (!(await limitInvitationMail(ctx, email)).ok) deny("INVITATION_DAILY_LIMIT");
    const now = Date.now();
    const id = await ctx.db.insert("invitations", {
      organizationId,
      email,
      role,
      tokenHash,
      status: "sending",
      expiresAt: now + lifetime,
      issuerMembershipId: membership._id,
      issuerVersion: membership.version,
      ...(companyIds.length ? { companyIds } : {}),
      createdAt: now,
      updatedAt: now,
    });
    await audit(ctx, {
      organizationId,
      actorUserId: user._id,
      action: "invitation.created",
      target: id,
      afterRole: role,
    });
    return id;
  },
});
export const finishDelivery = internalMutation({
  args: { invitationId: v.id("invitations"), delivered: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, { invitationId, delivered }) => {
    const invitation = await ctx.db.get("invitations", invitationId);
    if (!invitation || invitation.status !== "sending") return false;
    if (await awaitingErasure(ctx, invitation)) return false;
    const issuer = await ctx.db.get("memberships", invitation.issuerMembershipId);
    if (!issuer) return false;
    const active = await issuerActive(ctx, invitation);
    const status = active ? (delivered ? "pending" : "delivery-failed") : "revoked";
    await ctx.db.patch("invitations", invitationId, { status, updatedAt: Date.now() });
    await audit(ctx, {
      organizationId: invitation.organizationId,
      actorUserId: issuer.authUserId,
      action:
        status === "pending"
          ? "invitation.sent"
          : status === "revoked"
            ? "invitation.revoked"
            : "invitation.delivery-failed",
      target: invitationId,
    });
    return status === "pending";
  },
});

/**
 * Only an explicit UI action reserves and sends. No cron or automatic retry sends mail. Sending
 * again creates a new invitation with the companies of this call; nothing carries over (#32).
 */
export const send = action({
  args: {
    organizationId: v.id("organizations"),
    email: v.string(),
    role: membershipRole,
    /** Companies to grant on acceptance, only for roles without implicit access (#32). */
    companyIds: v.optional(v.array(v.id("companies"))),
  },
  returns: v.object({ invitationId: v.id("invitations"), delivered: v.boolean() }),
  handler: async (ctx, args): Promise<{ invitationId: Id<"invitations">; delivered: boolean }> => {
    const { local, installation, accounts, siteUrl } = requirePlatformEnvironment();
    const email = normalizeEmail(args.email);
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const invitationId = await ctx.runMutation(internal.invitations.reserve, {
      organizationId: args.organizationId,
      role: args.role,
      companyIds: args.companyIds ?? [],
      email,
      tokenHash: await sha256Hex(token),
    });
    let delivered = false;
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
      await provider.send({ email, otp: token, type: "organization-invitation" });
      delivered = true;
    } catch {
      /* Never log the token or the provider response. The manager receives a safe retry state. */
    }
    delivered = await ctx.runMutation(internal.invitations.finishDelivery, {
      invitationId,
      delivered,
    });
    return { invitationId, delivered };
  },
});

export const list = query({
  args: {
    organizationId: v.id("organizations"),
    paginationOpts: paginationOptsValidator,
    contextKey: v.string(),
  },
  returns: paginationResultValidator(
    v.object({
      id: v.id("invitations"),
      email: v.string(),
      role: membershipRole,
      status: invitationStatus,
      expiresAt: v.number(),
      companyAccess: invitationCompanyAccess,
      companies: v.array(invitationCompany),
    }),
  ),
  handler: async (ctx, { organizationId, paginationOpts }) => {
    const { membership } = await requireMembership(ctx, organizationId, { archived: "allowed" });
    requireManager(membership);
    const result = await ctx.db
      .query("invitations")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .order("desc")
      .paginate(boundedPagination(paginationOpts));
    const page = await Promise.all(
      result.page.map(async (i) => {
        // The address of a deleted account is already gone for the organization.
        const erased = await awaitingErasure(ctx, i);
        const open = i.status === "pending" || i.status === "sending";
        return {
          id: i._id,
          email: erased ? "" : i.email,
          role: i.role,
          status:
            open && (erased || !(await issuerActive(ctx, i))) ? ("revoked" as const) : i.status,
          expiresAt: i.expiresAt,
          companyAccess: companyAccessOf(i.role),
          companies: (await intendedCompanies(ctx, i)).map(({ companyId, company }) => ({
            companyId,
            name: company?.name ?? null,
          })),
        };
      }),
    );
    return { ...result, page };
  },
});
export const revoke = mutation({
  args: { organizationId: v.id("organizations"), invitationId: v.id("invitations") },
  returns: v.null(),
  handler: async (ctx, { organizationId, invitationId }) => {
    const { user, membership } = await requireMembership(ctx, organizationId, {
      archived: "allowed",
    });
    const invitation = await ctx.db.get("invitations", invitationId);
    if (!invitation || invitation.organizationId !== organizationId) return deny();
    requireRoleGrant(membership, invitation.role);
    if (
      (invitation.status !== "pending" && invitation.status !== "sending") ||
      (await awaitingErasure(ctx, invitation))
    )
      deny("INVITATION_UNAVAILABLE");
    await ctx.db.patch("invitations", invitationId, { status: "revoked", updatedAt: Date.now() });
    await audit(ctx, {
      organizationId,
      actorUserId: user._id,
      action: "invitation.revoked",
      target: invitationId,
    });
    return null;
  },
});
export const inspect = internalQuery({
  args: { tokenHash: v.string(), asOf: v.number() },
  returns: previewValue,
  handler: async (ctx, { tokenHash, asOf }) => {
    const { invitation, organization } = await eligible(ctx, tokenHash, asOf);
    return {
      organizationName: organization.name,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
      companyAccess: companyAccessOf(invitation.role),
      companies: needsCompanyGrants(invitation.role)
        ? (await intendedCompanies(ctx, invitation)).map(({ companyId, company }) => ({
            companyId,
            name: company?.name ?? null,
          }))
        : [],
    };
  },
});
export const consume = internalMutation({
  args: { tokenHash: v.string() },
  returns: acceptedValue,
  handler: async (ctx, { tokenHash }) => {
    const { user, invitation, organization } = await eligible(ctx, tokenHash, Date.now());
    const previous = await findMembership(ctx, organization._id, user._id);
    // Invitations never overwrite an active membership or elevate its role.
    if (previous?.state === "active") deny("ALREADY_MEMBER");
    await requireEntitySlot(ctx, organization._id, "members");
    const now = Date.now();
    const data = {
      organizationId: organization._id,
      authUserId: user._id,
      name: user.name,
      email: normalizeEmail(user.email),
      role: invitation.role,
      state: "active" as const,
      version: (previous?.version ?? 0) + 1,
      joinedAt: now,
      updatedAt: now,
    };
    const membershipId = previous ? previous._id : await ctx.db.insert("memberships", data);
    if (previous) await ctx.db.patch("memberships", previous._id, data);
    const membership = (await ctx.db.get("memberships", membershipId))!;
    // `eligible` proved the issuer unchanged in this transaction; the grants carry its authority.
    const issuer = (await ctx.db.get("memberships", invitation.issuerMembershipId))!;
    await ctx.db.patch("organizations", organization._id, {
      ownerCount: organization.ownerCount + Number(invitation.role === "owner"),
      memberCount: organization.memberCount + 1,
      updatedAt: now,
    });
    await ctx.db.patch("invitations", invitation._id, { status: "accepted", updatedAt: now });
    await audit(ctx, {
      organizationId: organization._id,
      actorUserId: user._id,
      action: "member.joined",
      target: membershipId,
      afterRole: invitation.role,
    });
    return {
      organizationId: organization._id,
      slug: organization.slug,
      companyAccess: companyAccessOf(invitation.role),
      ...(await applyCompanyIntent(ctx, invitation, membership, issuer.authUserId)),
    };
  },
});
async function tokenHash(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return deny("INVITATION_UNAVAILABLE");
  return sha256Hex(token);
}
// freecorps-access: sem-tenant — o convite só abre para o e-mail de quem chama, conferido por eligible
export const preview = action({
  args: { token: v.string() },
  returns: previewValue,
  handler: async (ctx, { token }): Promise<Infer<typeof previewValue>> => {
    const user = await requireUser(ctx);
    await limitOrganizationAction(ctx, "accept", user._id, 20);
    // Only the action supplies this snapshot time; consumption always checks its own server clock.
    return ctx.runQuery(internal.invitations.inspect, {
      tokenHash: await tokenHash(token),
      asOf: Date.now(),
    });
  },
});
// freecorps-access: sem-tenant — o convite só vale para o e-mail de quem chama, conferido por eligible
export const accept = action({
  args: { token: v.string() },
  returns: acceptedValue,
  handler: async (ctx, { token }): Promise<Infer<typeof acceptedValue>> => {
    const user = await requireUser(ctx);
    await limitOrganizationAction(ctx, "accept", user._id, 20);
    return ctx.runMutation(internal.invitations.consume, { tokenHash: await tokenHash(token) });
  },
});
