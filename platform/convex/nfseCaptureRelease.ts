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
import { findCompany } from "./lib/companyAccess";
import { refuseArchived } from "./lib/companyArchive";
import { baseEnvironment } from "./lib/environmentAccess";
import { activeOwnCertificate } from "./lib/captureCore";
import { stopProductionStream } from "./lib/captureStop";
import { FREECORPS_OPERATOR, gateRequest } from "./lib/issuanceGate";
import {
  fiscalNfseCaptureEnabled,
  nfseCaptureFiscalHalt,
  nfseCaptureRelease,
  nfseCaptureReleaseStateOf,
} from "./lib/nfseCaptureRelease";
import { NFSE_CAPTURE_TERMS_ARCHIVE, NFSE_CAPTURE_TERMS_VERSION } from "./lib/nfseCaptureTerms";
import { recordAudit } from "./lib/operationalAudit";
import {
  deny,
  limitOrganizationAction,
  requireMembership,
  requireRecentLogin,
  type CustodyOption,
} from "./lib/organizationAccess";
import { closureOf } from "./lib/organizationClosure";

/**
 * The NFS-e capture release of a company on the hosted site (ADR 0018, §§2 and 3): its own record
 * and history, its own general cut (`FNFE_CAPTURE_NFSE_FISCAL`) and its own persisted stop. It
 * shares the NF-e capture's rules for who releases and what it takes, and never reads nor writes
 * `captureReleases` or `issuanceGates`: the three fiscal releases stay independent both ways.
 *
 * Unlike the NF-e capture, releasing revokes no API key (§2): the company's NFS-e issuance
 * integration keeps working.
 */

const scope = { organizationId: v.id("organizations"), companyId: v.id("companies") };
const manager = (m: Doc<"memberships">) => m.role === "owner" || m.role === "admin";
/** Minimum hours between queries after the end of the queue: a whole number from 1 to 24. */
const validInterval = (hours: number) => Number.isSafeInteger(hours) && hours >= 1 && hours <= 24;

type Change = {
  kind: Doc<"nfseCaptureReleaseEvents">["kind"];
  released: boolean;
  blocked: boolean;
  minIntervalHours: number;
  actor: string;
  reason: string;
  person:
    | { membershipId: Id<"memberships">; terms?: string; termsSha256?: string }
    | { operator: string; actor?: string; runId: string; runAttempt: number };
};

/**
 * Appends the history row, with the state before it, and rewrites the current state in the same
 * transaction, plus the operational audit. A block of a company never released creates the state
 * with `releasedBefore: false`, which keeps production closed.
 *
 * Every change that leaves the company without the release stops its production NFS-e stream here,
 * whatever the caller, and never the NF-e one (`stopProductionStream`).
 */
async function record(
  ctx: MutationCtx,
  company: Doc<"companies">,
  current: Doc<"nfseCaptureReleases"> | null,
  change: Change,
) {
  if (!change.released)
    await stopProductionStream(
      ctx,
      company,
      "nfse-distribution",
      current?.released ? current.version : null,
    );
  const last = await ctx.db
    .query("nfseCaptureReleaseEvents")
    .withIndex("by_companyId_and_version", (q) => q.eq("companyId", company._id))
    .order("desc")
    .first();
  const version = Math.max(last?.version ?? 0, current?.version ?? 0) + 1;
  const now = Date.now();
  const eventId = await ctx.db.insert("nfseCaptureReleaseEvents", {
    organizationId: company.organizationId,
    companyId: company._id,
    version,
    kind: change.kind,
    previous: current
      ? {
          released: current.released,
          blocked: current.blocked,
          minIntervalHours: current.minIntervalHours,
        }
      : null,
    released: change.released,
    blocked: change.blocked,
    minIntervalHours: change.minIntervalHours,
    reason: change.reason,
    ...change.person,
    buildSha,
    deployment: requirePlatformEnvironment().deploymentUrl,
    createdAt: now,
  });
  const fields = {
    organizationId: company.organizationId,
    companyId: company._id,
    released: change.released,
    releasedBefore: change.released || (current?.releasedBefore ?? false),
    blocked: change.blocked,
    minIntervalHours: change.minIntervalHours,
    actor: change.actor,
    reason: change.reason,
    version,
    updatedAt: now,
    eventId,
  };
  if (current) await ctx.db.replace("nfseCaptureReleases", current._id, fields);
  else await ctx.db.insert("nfseCaptureReleases", fields);
  await recordAudit(ctx, {
    organizationId: company.organizationId,
    companyId: company._id,
    environment: "production",
    actor: change.actor,
    action: change.released
      ? "capture.nfse_released"
      : change.kind === "unblock"
        ? "capture.nfse_unblocked"
        : "capture.nfse_withdrawn",
    target: company._id,
  });
  return version;
}

/**
 * Withdraws the company's NFS-e capture release in the caller's transaction, after its access check, and
 * returns the new version, or `null` with nothing recorded when no release is recorded as on. It
 * reads the record, never the effective state: a release under the general cut is still withdrawn,
 * so the end of the cut does not bring it back. A Freecorps block stays.
 */
export async function withdrawNfseCapture(
  ctx: MutationCtx,
  company: Doc<"companies">,
  by: { membershipId: Id<"memberships">; reason: string },
) {
  const current = await nfseCaptureRelease(ctx, company);
  if (!current?.released) return null;
  return await record(ctx, company, current, {
    kind: "console_withdraw",
    released: false,
    blocked: current.blocked,
    minIntervalHours: current.minIntervalHours,
    actor: `member:${by.membershipId}`,
    reason: by.reason,
    person: { membershipId: by.membershipId },
  });
}

/** The company of a member with access to it, and the membership. */
async function memberCompany(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
  options: CustodyOption = {},
) {
  const { membership } = await requireMembership(ctx, args.organizationId, options);
  if (!(await findCompany(ctx, membership, args.companyId))) return deny("NOT_FOUND");
  const company = (await ctx.db.get("companies", args.companyId))!;
  return { membership, company };
}

/**
 * The acceptance of the release that holds, from the `console_release` event that recorded it: the
 * version, when, and the name only for `withName` callers, as in `captureRelease.status`. The state
 * row names its event; an unblock is refused while released, so that event is the release's.
 */
async function acceptedTerms(
  ctx: QueryCtx,
  company: Doc<"companies">,
  release: Doc<"nfseCaptureReleases"> | null,
  withName: boolean,
) {
  if (!release?.released) return null;
  const event = await ctx.db.get("nfseCaptureReleaseEvents", release.eventId);
  if (event?.companyId !== company._id || event.terms === undefined) return null;
  const person =
    withName && event.membershipId ? await ctx.db.get("memberships", event.membershipId) : null;
  return {
    version: event.terms,
    acceptedAt: event.createdAt,
    acceptedBy: person?.organizationId === company.organizationId ? person.name : null,
  };
}

/**
 * What the console shows about the company's NFS-e capture: whether the deployment offers
 * it, the state, the Freecorps block, the interval, whether the person can change it, what is
 * missing, the terms to accept (`null` while no version exists) and the acceptance that holds. Any member who reads the
 * company sees it.
 */
export const status = query({
  args: scope,
  returns: v.object({
    available: v.boolean(),
    state: v.union(v.literal("none"), v.literal("released"), v.literal("withdrawn")),
    blocked: v.boolean(),
    /**
     * The record says released, whatever the general cut does to `state`: it comes back when the
     * cut ends, and `disable` still withdraws it (#1132).
     */
    releaseRecorded: v.boolean(),
    minIntervalHours: v.number(),
    updatedAt: v.union(v.number(), v.null()),
    canManage: v.boolean(),
    requirements: v.object({ declared: v.boolean(), certificate: v.boolean() }),
    terms: v.union(v.string(), v.null()),
    acceptedTerms: v.union(
      v.object({
        version: v.string(),
        acceptedAt: v.number(),
        acceptedBy: v.union(v.string(), v.null()),
      }),
      v.null(),
    ),
  }),
  handler: async (ctx, args) => {
    const { membership, company } = await memberCompany(ctx, args, { archived: "allowed" });
    const release = await nfseCaptureRelease(ctx, company);
    const state = nfseCaptureReleaseStateOf(release);
    return {
      available: baseEnvironment() === "sandbox" && fiscalNfseCaptureEnabled(),
      state,
      blocked: release?.blocked ?? false,
      releaseRecorded: release?.released ?? false,
      minIntervalHours: release?.minIntervalHours ?? 1,
      updatedAt: release?.updatedAt ?? null,
      canManage: manager(membership),
      requirements: {
        declared: company.kind === "declared",
        certificate: await activeOwnCertificate(ctx, company),
      },
      terms: NFSE_CAPTURE_TERMS_VERSION,
      acceptedTerms:
        state === "released"
          ? await acceptedTerms(ctx, company, release, manager(membership))
          : null,
    };
  },
});

/**
 * The company's owner or admin releases its NFS-e capture in the console (ADR 0018, §2). Requires
 * the deployment's cut open, a declared company of an open organization, its own active A1 with
 * the full CNPJ, the current terms and the minimum interval (1 to 24 hours), and no Freecorps
 * block, and a password login of the last minutes, as for the issuance (ADR 0013): releasing
 * opens production reading with the company's A1. Records the version of the terms and the
 * SHA-256 of their archived text. While no terms
 * version exists, it is refused with `NFSE_CAPTURE_TERMS_UNAVAILABLE`.
 */
export const enable = mutation({
  args: { ...scope, minIntervalHours: v.number(), terms: v.string() },
  returns: v.object({ version: v.number() }),
  handler: async (ctx, args) => {
    const { membership, company } = await memberCompany(ctx, args);
    if (!manager(membership)) return deny("SCOPE_DENIED");
    await requireRecentLogin(ctx);
    refuseArchived(company);
    await limitOrganizationAction(ctx, "nfse-capture-release", args.organizationId);
    if (baseEnvironment() !== "sandbox" || !fiscalNfseCaptureEnabled())
      return deny("NFSE_CAPTURE_RELEASE_UNAVAILABLE");
    if (company.kind !== "declared") return deny("NFSE_CAPTURE_RELEASE_DEMONSTRATION_DENIED");
    const terms = NFSE_CAPTURE_TERMS_VERSION;
    if (terms === null) return deny("NFSE_CAPTURE_TERMS_UNAVAILABLE");
    if (args.terms !== terms) return deny("NFSE_CAPTURE_RELEASE_TERMS_REQUIRED");
    if (!validInterval(args.minIntervalHours)) return deny("NFSE_CAPTURE_RELEASE_INTERVAL_INVALID");
    if (await closureOf(ctx, args.organizationId)) return deny("ORGANIZATION_CLOSED");
    const current = await nfseCaptureRelease(ctx, company);
    if (current?.blocked) return deny("NFSE_CAPTURE_RELEASE_BLOCKED");
    if (current?.released) return deny("NFSE_CAPTURE_RELEASE_ALREADY_RELEASED");
    if (!(await activeOwnCertificate(ctx, company)))
      return deny("NFSE_CAPTURE_RELEASE_CERTIFICATE_REQUIRED");
    const version = await record(ctx, company, current, {
      kind: "console_release",
      released: true,
      blocked: false,
      minIntervalHours: args.minIntervalHours,
      actor: `member:${membership._id}`,
      reason: "Captura NFS-e liberada no console pela empresa",
      // The server names the text accepted: the version the console showed, and its hash.
      person: {
        membershipId: membership._id,
        terms,
        termsSha256: NFSE_CAPTURE_TERMS_ARCHIVE[terms]!.sha256,
      },
    });
    return { version };
  },
});

/**
 * The company's owner or admin withdraws its NFS-e capture, at any time, also with the cut
 * closed or the organization closing: the reading of what was captured stays (ADR 0018, §3).
 */
export const disable = mutation({
  args: scope,
  returns: v.object({ version: v.number() }),
  handler: async (ctx, args) => {
    const { membership, company } = await memberCompany(ctx, args, { archived: "allowed" });
    if (!manager(membership)) return deny("SCOPE_DENIED");
    await limitOrganizationAction(ctx, "nfse-capture-release", args.organizationId);
    const version = await withdrawNfseCapture(ctx, company, {
      membershipId: membership._id,
      reason: "Captura NFS-e retirada no console pela empresa",
    });
    if (version === null) return deny("NFSE_CAPTURE_RELEASE_NOT_RELEASED");
    return { version };
  },
});

const runFields = {
  operator: v.string(),
  actor: v.optional(v.string()),
  reason: v.string(),
  runId: v.string(),
  runAttempt: v.number(),
};

/**
 * Freecorps operator switch of one company's NFS-e capture, only from the capture workflow
 * (`scripts/lib/capture-release.mjs`), without approval, by a person in `authorizedActors`:
 * `emergency_withdraw` withdraws it and blocks the company from releasing it again;
 * `unblock` lifts the block without releasing anything, and is refused for a company that is not
 * blocked. The company comes by its Convex id, the organization as an optional cross-check.
 * Nothing inside Convex proves that the call came from the workflow; the control is operational.
 */
export const set = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    companyId: v.id("companies"),
    kind: v.union(v.literal("emergency_withdraw"), v.literal("unblock")),
    ...runFields,
  },
  returns: v.object({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    released: v.boolean(),
    blocked: v.boolean(),
    version: v.number(),
  }),
  handler: async (ctx, { organizationId, companyId, kind, ...change }) => {
    if (baseEnvironment() !== "sandbox") return deny("NFSE_CAPTURE_RELEASE_DEPLOYMENT_DENIED");
    const request = gateRequest({ ...change, kind: "emergency_disable" });
    const company = await ctx.db.get("companies", companyId);
    if (!company || (organizationId !== undefined && company.organizationId !== organizationId))
      return deny("NOT_FOUND");
    const current = await nfseCaptureRelease(ctx, company);
    if (kind === "unblock" && !current?.blocked) return deny("NFSE_CAPTURE_RELEASE_NOT_BLOCKED");
    const blocked = kind === "emergency_withdraw";
    // The block always comes with the release withdrawn; the unblock keeps what is recorded.
    const released = blocked ? false : current!.released;
    const version = await record(ctx, company, current, {
      kind,
      released,
      blocked,
      minIntervalHours: current?.minIntervalHours ?? 1,
      actor: FREECORPS_OPERATOR,
      reason: request.reason,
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
      released,
      blocked,
      version,
    };
  },
});

/**
 * Persisted general stop of the NFS-e capture, only from the capture workflow: `halt` stops every
 * company's NFS-e queries, `resume` lifts it and opens nothing by itself. Halting again records
 * again, so an emergency never fails on the state; resuming what is not halted is refused. The
 * NF-e capture's stop (`captureRelease.setHalt`) is another row in another table.
 */
export const setHalt = internalMutation({
  args: { kind: v.union(v.literal("halt"), v.literal("resume")), ...runFields },
  returns: v.object({ halted: v.boolean(), version: v.number() }),
  handler: async (ctx, { kind, ...change }) => {
    if (baseEnvironment() !== "sandbox") return deny("NFSE_CAPTURE_RELEASE_DEPLOYMENT_DENIED");
    const request = gateRequest({ ...change, kind: "emergency_disable" });
    const current = await nfseCaptureFiscalHalt(ctx);
    if (kind === "resume" && !current?.halted) return deny("NFSE_CAPTURE_FISCAL_NOT_HALTED");
    const halted = kind === "halt";
    const version = (current?.version ?? 0) + 1;
    await ctx.db.insert("nfseCaptureFiscalHalts", {
      version,
      kind,
      halted,
      operator: request.operator,
      ...(request.actor ? { actor: request.actor } : {}),
      reason: request.reason,
      runId: request.runId,
      runAttempt: request.runAttempt,
      buildSha,
      deployment: requirePlatformEnvironment().deploymentUrl,
      createdAt: Date.now(),
    });
    return { halted, version };
  },
});
