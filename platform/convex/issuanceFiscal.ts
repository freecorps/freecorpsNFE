import { normalizeCnpj } from "@freecorps/contracts";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { buildSha } from "./buildInfo";
import { requirePlatformEnvironment } from "./environment";
import { certificateHead } from "./lib/certificateAccess";
import { findCompany } from "./lib/companyAccess";
import { refuseArchived } from "./lib/companyArchive";
import { baseEnvironment } from "./lib/environmentAccess";
import { ownCertificate } from "./lib/fiscalCaptureRelease";
import { FREECORPS_OPERATOR, gateRequest } from "./lib/issuanceGate";
import {
  fiscalIssuanceEnabled,
  issuanceRelease,
  issuanceReleaseState,
} from "./lib/issuanceRelease";
import { ISSUANCE_TERMS_SHA256, ISSUANCE_TERMS_VERSION } from "./lib/issuanceTerms";
import { nfseProfileOf } from "./lib/nfseProfile";
import { recordAudit } from "./lib/operationalAudit";
import {
  deny,
  limitOrganizationAction,
  requireMembership,
  requireRecentLogin,
  type CustodyOption,
} from "./lib/organizationAccess";
import { closureOf } from "./lib/organizationClosure";
import { awaitsConfirmation, connectionsOn, holdConnections } from "./lib/stripeAccess";
import { integrationStateOf } from "./lib/operationAccess";
import { requireActivePlan } from "./lib/usageCore";
import { clockOf } from "./lib/clock";

/**
 * Release of the real NFS-e issuance on the site, per company (ADR 0013): the company's owner or
 * admin releases and withdraws it in the console, accepting the issuance terms; Freecorps only
 * withdraws and blocks in an emergency, or lifts the block, by workflow. The state lives in
 * `issuanceGates`, the history in `issuanceGateEvents`, and every change goes to the operational
 * audit. `lib/issuanceRelease.ts` reads the state for the gates.
 */

const MAX_PROJECTS = 200;
/**
 * Keys read on a release, over all projects, revoked and expired ones included: well within a
 * transaction's read limit, so a larger organization gets `ISSUANCE_RELEASE_KEYS_UNBOUNDED`
 * instead of a platform error. It fails closed: nothing is released.
 */
const MAX_KEYS_READ = 8000;
const scope = { organizationId: v.id("organizations"), companyId: v.id("companies") };
const manager = (m: Doc<"memberships">) => m.role === "owner" || m.role === "admin";
/** The scopes a production key loses on a release: what reaches the tax authority. */
const issuanceScopes: ReadonlySet<string> = new Set(["documents:issue", "documents:cancel"]);

async function activeOwnCertificate(ctx: QueryCtx, company: Doc<"companies">) {
  const head = await certificateHead(ctx, company._id);
  const cert = head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
  return !!cert && ownCertificate(company, cert, clockOf(ctx));
}

/**
 * Revokes every production key of the organization that reaches the company with an issuance
 * scope, so that a key created before the release never starts issuing by it: such keys are
 * created again after the release. Keys without those scopes (the capture's) keep working.
 */
async function revokeIssuanceKeys(ctx: MutationCtx, company: Doc<"companies">, now: number) {
  const projects = await ctx.db
    .query("projects")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", company.organizationId))
    .take(MAX_PROJECTS + 1);
  if (projects.length > MAX_PROJECTS) return deny("ISSUANCE_RELEASE_KEYS_UNBOUNDED");
  let revoked = 0;
  let budget = MAX_KEYS_READ;
  for (const project of projects) {
    const keys = await ctx.db
      .query("apiKeys")
      .withIndex("by_projectId", (q) => q.eq("projectId", project._id))
      .take(budget + 1);
    if (keys.length > budget) return deny("ISSUANCE_RELEASE_KEYS_UNBOUNDED");
    budget -= keys.length;
    for (const key of keys)
      if (
        key.environment === "production" &&
        key.revokedAt === null &&
        key.companyIds.includes(company._id) &&
        key.scopes.some((s) => issuanceScopes.has(s))
      ) {
        await ctx.db.patch("apiKeys", key._id, { revokedAt: now });
        revoked++;
      }
  }
  return revoked;
}

type Change = {
  kind: "console_release" | "console_withdraw" | "emergency_withdraw" | "unblock";
  production: boolean;
  blocked: boolean;
  actor: string;
  reason: string;
  revokedKeys: number;
  person:
    | { membershipId: Id<"memberships">; terms?: string; termsSha256?: string }
    | { operator: string; actor?: string; runId: string; runAttempt: number };
};

/**
 * Appends the history row and rewrites the current state in the same transaction, plus the
 * operational audit. A block of a company never released creates the state with
 * `releasedBefore: false`, which keeps production closed.
 */
async function record(
  ctx: MutationCtx,
  company: Doc<"companies">,
  current: Doc<"issuanceGates"> | null,
  change: Change,
) {
  const last = await ctx.db
    .query("issuanceGateEvents")
    .withIndex("by_companyId_and_version", (q) => q.eq("companyId", company._id))
    .order("desc")
    .first();
  const version = Math.max(last?.version ?? 0, current?.version ?? 0) + 1;
  const now = Date.now();
  const eventId = await ctx.db.insert("issuanceGateEvents", {
    organizationId: company.organizationId,
    companyId: company._id,
    version,
    kind: change.kind,
    production: change.production,
    blocked: change.blocked,
    revokedKeys: change.revokedKeys,
    reason: change.reason,
    ...change.person,
    buildSha,
    deployment: requirePlatformEnvironment().deploymentUrl,
    createdAt: now,
  });
  const fields = {
    organizationId: company.organizationId,
    companyId: company._id,
    production: change.production,
    releasedBefore: change.production || (current?.releasedBefore ?? false),
    blocked: change.blocked,
    actor: change.actor,
    reason: change.reason,
    version,
    updatedAt: now,
    eventId,
  };
  if (current) await ctx.db.replace("issuanceGates", current._id, fields);
  else if (change.production || change.blocked) await ctx.db.insert("issuanceGates", fields);
  await recordAudit(ctx, {
    organizationId: company.organizationId,
    companyId: company._id,
    environment: "production",
    actor: change.actor,
    action: change.production
      ? "issuance.fiscal_released"
      : change.kind === "unblock"
        ? "issuance.fiscal_unblocked"
        : "issuance.fiscal_withdrawn",
    target: company._id,
  });
  return version;
}

/**
 * Withdraws the company's NFS-e issuance release in the caller's transaction, after its access check, and
 * returns the new version, or `null` with nothing recorded when no release is recorded as on. It
 * reads the record, never the effective state: a release under the general cut is still withdrawn,
 * so the end of the cut does not bring it back. A Freecorps block stays.
 */
export async function withdrawIssuance(
  ctx: MutationCtx,
  company: Doc<"companies">,
  by: { membershipId: Id<"memberships">; reason: string },
) {
  const current = await issuanceRelease(ctx, company);
  if (!current?.production) return null;
  return await record(ctx, company, current, {
    kind: "console_withdraw",
    production: false,
    blocked: current.blocked ?? false,
    actor: `member:${by.membershipId}`,
    reason: by.reason,
    revokedKeys: 0,
    person: { membershipId: by.membershipId },
  });
}

/** The company of a member with access to it. */
async function memberCompany(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
  options: CustodyOption = {},
) {
  const { user, membership } = await requireMembership(ctx, args.organizationId, options);
  const access = await findCompany(ctx, membership, args.companyId);
  if (!access) return deny("NOT_FOUND");
  const company = (await ctx.db.get("companies", args.companyId))!;
  return { user, membership, company };
}

/**
 * The company's production Stripe connections that are on, for the release screen: turning the
 * issuance on leaves them waiting for a person (#1355). The projects are named only to owners and
 * admins, who confirm there; `awaiting` first, so the link opens one that waits. One whose project
 * lost the company is left out: nobody can save it, and it does not issue.
 */
async function productionConnections(ctx: QueryCtx, company: Doc<"companies">, withNames: boolean) {
  const on: Doc<"stripeConnections">[] = [];
  for (const each of await connectionsOn(ctx, company._id, "production"))
    if ((await integrationStateOf(ctx, each, "documents:issue")) !== "access_revoked")
      on.push(each);
  const awaiting = on.filter(awaitsConfirmation);
  const projects: { id: Id<"projects">; name: string }[] = [];
  if (withNames)
    for (const id of new Set((awaiting.length ? awaiting : on).map((each) => each.projectId))) {
      const project = await ctx.db.get("projects", id);
      if (project) projects.push({ id, name: project.name });
    }
  return { on: on.length, awaiting: awaiting.length, projects };
}

/**
 * The acceptance of the release that holds: the `console_release` event its state names, with
 * the terms, the time and, for owners and admins only, the member's name.
 */
async function acceptedTerms(
  ctx: QueryCtx,
  company: Doc<"companies">,
  release: Doc<"issuanceGates"> | null,
  withName: boolean,
) {
  if (!release?.production || !release.eventId) return null;
  const event = await ctx.db.get("issuanceGateEvents", release.eventId);
  if (event?.kind !== "console_release" || event.companyId !== company._id || !event.terms)
    return null;
  const person =
    withName && event.membershipId ? await ctx.db.get("memberships", event.membershipId) : null;
  return {
    version: event.terms,
    acceptedAt: event.createdAt,
    acceptedBy: person?.organizationId === company.organizationId ? person.name : null,
  };
}

/**
 * What the console shows about the company's fiscal issuance: whether the site offers it, the
 * state, the Freecorps block, what is missing to release it and whether the person can change
 * it. Any member who reads the company sees it; only owners and admins change it.
 */
export const status = query({
  args: scope,
  returns: v.object({
    available: v.boolean(),
    state: v.union(
      v.literal("none"),
      v.literal("released"),
      v.literal("withdrawn"),
      v.literal("cut"),
    ),
    blocked: v.boolean(),
    /**
     * The record says released, whatever the general cut does to `state`: it comes back when the
     * cut ends, and `disable` still withdraws it (#1132).
     */
    releaseRecorded: v.boolean(),
    updatedAt: v.union(v.number(), v.null()),
    canManage: v.boolean(),
    requirements: v.object({
      declared: v.boolean(),
      certificate: v.boolean(),
      profile: v.boolean(),
    }),
    terms: v.string(),
    acceptedTerms: v.union(
      v.object({
        version: v.string(),
        acceptedAt: v.number(),
        acceptedBy: v.union(v.string(), v.null()),
      }),
      v.null(),
    ),
    /** Production Stripe connections that are on, and how many of them wait for a person (#1355). */
    stripe: v.object({
      on: v.number(),
      awaiting: v.number(),
      projects: v.array(v.object({ id: v.id("projects"), name: v.string() })),
    }),
  }),
  handler: async (ctx, args) => {
    const { membership, company } = await memberCompany(ctx, args, { archived: "allowed" });
    const release = await issuanceRelease(ctx, company);
    const state = await issuanceReleaseState(ctx, company);
    return {
      available: baseEnvironment() === "sandbox" && fiscalIssuanceEnabled(),
      state,
      blocked: release?.blocked ?? false,
      releaseRecorded: release?.production ?? false,
      updatedAt: release?.updatedAt ?? null,
      canManage: manager(membership),
      requirements: {
        declared: company.kind === "declared",
        certificate: await activeOwnCertificate(ctx, company),
        profile: !!(await nfseProfileOf(ctx, company._id)),
      },
      terms: ISSUANCE_TERMS_VERSION,
      acceptedTerms:
        state === "released"
          ? await acceptedTerms(ctx, company, release, manager(membership))
          : null,
      stripe: await productionConnections(ctx, company, manager(membership)),
    };
  },
});

/**
 * The company's owner or admin releases its real NFS-e issuance in the console (ADR 0013).
 * Requires the site's switch (`FNFE_ISSUANCE_FISCAL=enabled`), a declared company of an open
 * organization with an active plan, its own active A1, its NFS-e profile, the current terms and
 * no Freecorps block. Records the terms version and the SHA-256 of their archived text, revokes
 * the company's production keys that carry an issuance scope and leaves its production Stripe
 * connections waiting for confirmation (#1355): nothing set up before issues by this release.
 */
export const enable = mutation({
  args: { ...scope, terms: v.string() },
  returns: v.object({ version: v.number(), revokedKeys: v.number() }),
  handler: async (ctx, args) => {
    const { user, membership, company } = await memberCompany(ctx, args);
    if (!manager(membership)) return deny("SCOPE_DENIED");
    await requireRecentLogin(ctx);
    refuseArchived(company);
    await limitOrganizationAction(ctx, "issuance-release", args.organizationId);
    if (baseEnvironment() !== "sandbox" || !fiscalIssuanceEnabled())
      return deny("ISSUANCE_RELEASE_UNAVAILABLE");
    if (company.kind !== "declared") return deny("ISSUANCE_DEMONSTRATION_DENIED");
    if (args.terms !== ISSUANCE_TERMS_VERSION) return deny("ISSUANCE_RELEASE_TERMS_REQUIRED");
    if (await closureOf(ctx, args.organizationId)) return deny("ORGANIZATION_CLOSED");
    const current = await issuanceRelease(ctx, company);
    if (current?.blocked) return deny("ISSUANCE_RELEASE_BLOCKED");
    if (current?.production) return deny("ISSUANCE_RELEASE_ALREADY_RELEASED");
    if (!(await activeOwnCertificate(ctx, company)))
      return deny("ISSUANCE_RELEASE_CERTIFICATE_REQUIRED");
    if (!(await nfseProfileOf(ctx, company._id))) return deny("NFSE_PROFILE_REQUIRED");
    await requireActivePlan(ctx, args.organizationId);
    const revokedKeys = await revokeIssuanceKeys(ctx, company, Date.now());
    const connections = await connectionsOn(ctx, company._id, "production");
    await holdConnections(ctx, connections, user._id, "release");
    const version = await record(ctx, company, current, {
      kind: "console_release",
      production: true,
      blocked: false,
      actor: `member:${membership._id}`,
      reason: "Liberada no console pela empresa",
      revokedKeys,
      // The server names the text accepted: the version the console showed, and its hash.
      person: {
        membershipId: membership._id,
        terms: ISSUANCE_TERMS_VERSION,
        termsSha256: ISSUANCE_TERMS_SHA256,
      },
    });
    return { version, revokedKeys };
  },
});

/**
 * The company's owner or admin withdraws its real issuance: no new invoice in production; the
 * invoices already issued stay readable and cancellable, and an uncertain submission is still
 * reconciled.
 */
export const disable = mutation({
  args: scope,
  returns: v.object({ version: v.number() }),
  handler: async (ctx, args) => {
    const { membership, company } = await memberCompany(ctx, args, { archived: "allowed" });
    if (!manager(membership)) return deny("SCOPE_DENIED");
    await limitOrganizationAction(ctx, "issuance-release", args.organizationId);
    const version = await withdrawIssuance(ctx, company, {
      membershipId: membership._id,
      reason: "Retirada no console pela empresa",
    });
    if (version === null) return deny("ISSUANCE_RELEASE_NOT_RELEASED");
    return { version };
  },
});

/**
 * The company a Freecorps workflow names: by its Convex id, with the organization as an optional
 * cross-check, or by its CNPJ. A CNPJ declared in more than one organization is refused until the
 * organization is given.
 */
export async function freecorpsTarget(
  ctx: QueryCtx,
  target: { organizationId?: Id<"organizations">; companyId?: Id<"companies">; cnpj?: string },
) {
  if ((target.companyId === undefined) === (target.cnpj === undefined))
    return deny("ISSUANCE_RELEASE_TARGET_INVALID");
  if (target.companyId !== undefined) {
    const company = await ctx.db.get("companies", target.companyId);
    if (
      !company ||
      (target.organizationId !== undefined && company.organizationId !== target.organizationId)
    )
      return deny("NOT_FOUND");
    return company;
  }
  const cnpj = normalizeCnpj(target.cnpj!);
  if (!cnpj) return deny("ISSUANCE_RELEASE_CNPJ_INVALID");
  const matches = await (target.organizationId !== undefined
    ? ctx.db
        .query("companies")
        .withIndex("by_organizationId_and_cnpj", (q) =>
          q.eq("organizationId", target.organizationId!).eq("cnpj", cnpj),
        )
        .take(2)
    : ctx.db
        .query("companies")
        .withIndex("by_cnpj", (q) => q.eq("cnpj", cnpj))
        .take(2));
  if (matches.length === 0) return deny("NOT_FOUND");
  if (matches.length > 1) return deny("ISSUANCE_RELEASE_COMPANY_AMBIGUOUS");
  return matches[0]!;
}

/**
 * Freecorps emergency switch, only from the workflow, without approval, by an authorized person:
 * `emergency_withdraw` withdraws the issuance and blocks the company, which stops new invoices,
 * cancellations and resends until `unblock`; `unblock` lifts the block without releasing
 * anything, and is refused for a company that is not blocked. The general cut is the variable
 * `FNFE_ISSUANCE_FISCAL`. Nothing inside Convex proves that the call came from the workflow; the
 * control is operational (ISSUANCE.md).
 */
export const set = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    companyId: v.optional(v.id("companies")),
    cnpj: v.optional(v.string()),
    kind: v.union(v.literal("emergency_withdraw"), v.literal("unblock")),
    operator: v.string(),
    actor: v.optional(v.string()),
    reason: v.string(),
    runId: v.string(),
    runAttempt: v.number(),
  },
  returns: v.object({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    production: v.boolean(),
    blocked: v.boolean(),
    version: v.number(),
  }),
  handler: async (ctx, { organizationId, companyId, cnpj, kind, ...change }) => {
    if (baseEnvironment() !== "sandbox") return deny("ISSUANCE_RELEASE_DEPLOYMENT_DENIED");
    const request = gateRequest({ ...change, kind: "emergency_disable" });
    const company = await freecorpsTarget(ctx, { organizationId, companyId, cnpj });
    const current = await issuanceRelease(ctx, company);
    if (kind === "unblock" && !current?.blocked) return deny("ISSUANCE_RELEASE_NOT_BLOCKED");
    const blocked = kind === "emergency_withdraw";
    const version = await record(ctx, company, current, {
      kind,
      production: false,
      blocked,
      actor: FREECORPS_OPERATOR,
      reason: request.reason,
      revokedKeys: 0,
      person: {
        operator: request.operator,
        ...(request.actor ? { actor: request.actor } : {}),
        runId: request.runId,
        runAttempt: request.runAttempt,
      },
    });
    return {
      organizationId: company.organizationId,
      companyId: company._id,
      production: false,
      blocked,
      version,
    };
  },
});
