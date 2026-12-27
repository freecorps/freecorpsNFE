import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";
import { grantableScopes, maxKeyCompanies, maxRotationOverlapMs } from "@freecorps/contracts";
import { action, internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { generateApiKeySecret, hashApiKey } from "./lib/apiKeyCrypto";
import { refuseArchived } from "./lib/companyArchive";
import {
  environment,
  integrationScope,
  keyInput,
  keySummary,
  secretOnce,
} from "./lib/projectValues";
import {
  boundedPagination,
  deny,
  limitOrganizationAction,
  requireRecentLogin,
} from "./lib/organizationAccess";
import {
  integrationAudit,
  projectGrant,
  requireGrantableCompany,
  requireProject,
  summarizeKey,
  validateScopes,
} from "./lib/projectAccess";
import { cleanText, findCompany } from "./lib/companyAccess";
import { baseEnvironment, environmentOffered, environmentServed } from "./lib/environmentAccess";

const scope = { organizationId: v.id("organizations"), projectId: v.id("projects") };
export const list = query({
  args: { ...scope, contextKey: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(keySummary),
  handler: async (ctx, args) => {
    const { membership, project } = await requireProject(ctx, args.organizationId, args.projectId, {
      archived: "allowed",
    });
    const result = await ctx.db
      .query("apiKeys")
      .withIndex("by_projectId", (q) => q.eq("projectId", args.projectId))
      .order("desc")
      .paginate(boundedPagination(args.paginationOpts));
    const summary = keySummaries(ctx, membership, project);
    const page = [];
    for (const key of result.page) {
      const row = await summary(key);
      if (row) page.push(row);
    }
    return { ...result, page };
  },
});
/** Rows of `usable`, and the keys in force it reads to find them. */
const MAX_USABLE = 20;
const MAX_LIVE_KEYS = 500;
/**
 * The keys an integration can use now as created, newest first, for "Conectar meu sistema"
 * (#1021): in force, not rotated, with every concession as when they were made. `choice` keeps the
 * ones that reach all of it. They come from the index of the keys in force, so the revoked and
 * expired ones, which are never deleted, cost nothing; the whole history is `list`'s. Past
 * MAX_LIVE_KEYS in force, the ones that expire first are left out: at worst the person makes
 * another key. `more`: a `choice` not among these rows may still be found by asking for it.
 */
export const usable = query({
  args: {
    ...scope,
    contextKey: v.string(),
    /** The caller's clock, since a query must not read it. */
    asOf: v.number(),
    choice: v.optional(
      v.object({
        environment,
        scopes: v.array(integrationScope),
        companyIds: v.array(v.id("companies")),
      }),
    ),
  },
  returns: v.object({ keys: v.array(keySummary), more: v.boolean() }),
  handler: async (ctx, { choice, ...args }) => {
    const { membership, project } = await requireProject(ctx, args.organizationId, args.projectId, {
      archived: "allowed",
    });
    if (choice && choice.companyIds.length > maxKeyCompanies) deny("INVALID_KEY_COMPANIES");
    const live = await ctx.db
      .query("apiKeys")
      .withIndex("by_projectId_and_projectEpoch_and_revokedAt_and_expiresAt", (q) =>
        q
          .eq("projectId", project._id)
          .eq("projectEpoch", project.accessEpoch)
          .eq("revokedAt", null)
          .gt("expiresAt", args.asOf),
      )
      .order("desc")
      .take(MAX_LIVE_KEYS);
    const candidates = live
      .filter(
        (key) =>
          key.rotatedAt === null &&
          (!choice ||
            (key.environment === choice.environment &&
              choice.scopes.every((s) => key.scopes.includes(s)) &&
              choice.companyIds.every((id) => key.companyIds.includes(id)))),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    const summary = keySummaries(ctx, membership, project);
    const keys = [];
    for (const key of candidates) {
      const row = await summary(key);
      if (!row || row.concessionsChanged) continue;
      if (keys.length === MAX_USABLE) return { keys, more: true };
      keys.push(row);
    }
    return { keys, more: false };
  },
});
/**
 * Summarizes the project's keys for one member; `null` for a key of a company the member does not
 * reach. Keys of a project share its companies, so each company and its concession are read once
 * (#1021). What was read lives only in the closure of this call: never keep one across queries,
 * members or projects.
 */
function keySummaries(ctx: QueryCtx, membership: Doc<"memberships">, project: Doc<"projects">) {
  const read = new Map<Id<"companies">, Promise<Doc<"projectCompanies"> | null | undefined>>();
  /** The concession of a company the member reaches (`null`: none); `undefined`: out of reach. */
  const reachedGrant = (id: Id<"companies">) => {
    let grant = read.get(id);
    if (!grant) {
      grant = findCompany(ctx, membership, id).then((company) =>
        company ? projectGrant(ctx, project._id, id) : undefined,
      );
      read.set(id, grant);
    }
    return grant;
  };
  return async (key: Doc<"apiKeys">) => {
    const reached = await Promise.all(key.companyIds.map(reachedGrant));
    const grants = reached.filter((grant) => grant !== undefined);
    if (grants.length !== reached.length) return null;
    const currentCompanyIds = key.companyIds.filter((_, index) => {
      const grant = grants[index];
      return (
        grant?.active &&
        grant.organizationId === project.organizationId &&
        grant.accessEpoch === key.grantEpochs[index] &&
        grant.environments.includes(key.environment)
      );
    });
    return {
      ...summarizeKey(key),
      projectInvalidated: key.projectEpoch !== project.accessEpoch,
      currentCompanyIds,
      rotationAvailable: grants.some(
        (grant, index) =>
          currentCompanyIds.includes(key.companyIds[index]!) &&
          key.scopes.some(
            (s) => grant?.scopes.includes(s) && grantableScopes(membership.role).includes(s),
          ),
      ),
      concessionsChanged:
        currentCompanyIds.length !== key.companyIds.length ||
        grants.some((grant) => key.scopes.some((s) => !grant?.scopes.includes(s))),
    };
  };
}
export const create = action({
  args: keyInput,
  returns: secretOnce,
  handler: async (ctx, args): Promise<{ keyId: Id<"apiKeys">; secretOnce: string }> => {
    const secret = generateApiKeySecret();
    const keyId = await ctx.runMutation(internal.keys.store, {
      ...args,
      keyHash: await hashApiKey(secret),
      prefix: secret.slice(0, 13),
    });
    return { keyId, secretOnce: secret };
  },
});
export const store = internalMutation({
  args: {
    ...keyInput,
    keyHash: v.string(),
    prefix: v.string(),
    rotation: v.optional(v.object({ keyId: v.id("apiKeys"), overlapMs: v.number() })),
  },
  returns: v.id("apiKeys"),
  handler: async (ctx, args) => {
    const { project, membership, user } = await requireProject(
      ctx,
      args.organizationId,
      args.projectId,
    );
    if (project.state !== "active") deny("PROJECT_DISABLED");
    validateScopes(membership, args.scopes);
    await requireRecentLogin(ctx);
    const now = Date.now();
    if (
      !Number.isSafeInteger(args.expiresAt) ||
      args.expiresAt <= now ||
      args.expiresAt > 253402300799999
    )
      deny("INVALID_EXPIRATION");
    if (
      !args.companyIds.length ||
      args.companyIds.length > maxKeyCompanies ||
      new Set(args.companyIds).size !== args.companyIds.length
    )
      deny("INVALID_KEY_COMPANIES");
    await limitOrganizationAction(ctx, "key-create", user._id);
    const grantEpochs: number[] = [];
    for (const id of args.companyIds) {
      const company = await requireGrantableCompany(ctx, membership, id);
      const grant = await projectGrant(ctx, project._id, id);
      if (
        !grant?.active ||
        grant.organizationId !== args.organizationId ||
        !grant.environments.includes(args.environment) ||
        args.scopes.some((s) => !grant.scopes.includes(s)) ||
        (company.kind === "demonstration" && args.environment !== "sandbox")
      )
        deny("GRANT_DENIED");
      // Rotating keeps an integration's reads alive; a new key would start an integration (#1040).
      if (!args.rotation) refuseArchived(company);
      // A new production key on the hosted site needs one of the company's releases in force: the
      // NF-e capture, the NFS-e capture or the fiscal issuance. A rotation keeps what a withdrawn
      // release still serves.
      if (
        args.environment === "production" &&
        baseEnvironment() === "sandbox" &&
        !(await (args.rotation
          ? environmentServed(ctx, company, args.environment, "companies:read")
          : environmentOffered(ctx, company, args.environment)))
      )
        deny("ENVIRONMENT_DENIED");
      grantEpochs.push(grant.accessEpoch);
    }
    if (args.rotation) {
      const old = await ctx.db.get("apiKeys", args.rotation.keyId);
      if (
        !old ||
        old.projectId !== project._id ||
        old.organizationId !== args.organizationId ||
        old.projectEpoch !== project.accessEpoch ||
        old.revokedAt !== null ||
        old.rotatedAt !== null ||
        old.expiresAt <= now
      )
        deny("KEY_UNAVAILABLE");
      const overlap = args.rotation.overlapMs;
      if (!Number.isSafeInteger(overlap) || overlap < 0 || overlap > maxRotationOverlapMs)
        deny("INVALID_OVERLAP");
      if (
        args.environment !== old.environment ||
        args.expiresAt > old.expiresAt ||
        args.scopes.some((s) => !old.scopes.includes(s)) ||
        args.companyIds.some((id) => !old.companyIds.includes(id))
      )
        deny("ROTATION_ESCALATION");
      // Rotation cannot resurrect a grant that was revoked and subsequently granted again.
      if (
        args.companyIds.some(
          (id, i) => grantEpochs[i] !== old.grantEpochs[old.companyIds.indexOf(id)],
        )
      )
        deny("GRANT_DENIED");
      await ctx.db.patch("apiKeys", old._id, {
        rotatedAt: now,
        expiresAt: Math.min(old.expiresAt, now + overlap),
        ...(overlap === 0 ? { revokedAt: now } : {}),
      });
      await integrationAudit(ctx, project, user._id, "key.rotated", old._id, old.environment);
    }
    const keyId = await ctx.db.insert("apiKeys", {
      organizationId: args.organizationId,
      projectId: project._id,
      projectEpoch: project.accessEpoch,
      name: cleanText(args.name, 100),
      keyHash: args.keyHash,
      prefix: args.prefix,
      scopes: args.scopes,
      environment: args.environment,
      companyIds: args.companyIds,
      grantEpochs,
      expiresAt: args.expiresAt,
      revokedAt: null,
      rotatedAt: null,
      createdAt: now,
      creatorMembershipId: membership._id,
    });
    await integrationAudit(ctx, project, user._id, "key.created", keyId, args.environment);
    return keyId;
  },
});
export const rotate = action({
  args: { ...keyInput, keyId: v.id("apiKeys"), overlapMs: v.number() },
  returns: secretOnce,
  handler: async (
    ctx,
    { keyId: previousId, overlapMs, ...args },
  ): Promise<{ keyId: Id<"apiKeys">; secretOnce: string }> => {
    const secret = generateApiKeySecret();
    const keyId = await ctx.runMutation(internal.keys.store, {
      ...args,
      keyHash: await hashApiKey(secret),
      prefix: secret.slice(0, 13),
      rotation: { keyId: previousId, overlapMs },
    });
    return { keyId, secretOnce: secret };
  },
});
export const revoke = mutation({
  args: { ...scope, keyId: v.id("apiKeys") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { project, user } = await requireProject(ctx, args.organizationId, args.projectId, {
      archived: "allowed",
    });
    const key = await ctx.db.get("apiKeys", args.keyId);
    if (!key || key.projectId !== project._id || key.organizationId !== args.organizationId) deny();
    if (key.revokedAt === null) {
      await ctx.db.patch("apiKeys", key._id, { revokedAt: Date.now() });
      await integrationAudit(ctx, project, user._id, "key.revoked", key._id, key.environment);
    }
    return null;
  },
});
