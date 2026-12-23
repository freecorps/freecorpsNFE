import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { ARCHIVE_REASON, companyMonitors, stopCompany } from "./companyStop";
import { companyStreams } from "./lib/captureStop";
import { companyAudit, onboardingState, requireCompany } from "./lib/companyAccess";
import { companyArchived } from "./lib/companyArchive";
import { captureRelease } from "./lib/fiscalCaptureRelease";
import { issuanceRelease } from "./lib/issuanceRelease";
import { nfseCaptureRelease } from "./lib/nfseCaptureRelease";
import { deny, limitOrganizationAction } from "./lib/organizationAccess";
import { integrationAudit } from "./lib/projectAccess";
import { awaitsConfirmation } from "./lib/stripeAccess";

/**
 * Archiving and reactivating a company (#1040), in the panel only: no API key does either. Apart
 * from `companies.ts` because archiving crosses capture, issuance and monitoring, which are above
 * the companies domain (`moduleLayers.test.ts`).
 */
const scope = { organizationId: v.id("organizations"), companyId: v.id("companies") };
const change = { ...scope, expectedVersion: v.number() };
/** `false`: the company already was in the state asked for, and nothing was written. */
const changed = v.object({ changed: v.boolean() });

const connectionsOn = async (ctx: QueryCtx, company: Doc<"companies">) => {
  const on: Doc<"stripeConnections">[] = [];
  for await (const connection of ctx.db
    .query("stripeConnections")
    .withIndex("by_companyId_and_environment", (q) => q.eq("companyId", company._id)))
    if (connection.active) on.push(connection);
  return on;
};

/** Events read back; past them the answer is `false`, and the notice then claims nothing. */
const HISTORY = 20;
/** Whether the release has been off since an archiving withdrew it; `events` newest first. */
function offByArchive(events: { released?: boolean; production?: boolean; reason: string }[]) {
  const on = (event: (typeof events)[number]) => event.released || event.production;
  const latest = events.find((event) => on(event) || event.reason === ARCHIVE_REASON);
  return !!latest && !on(latest);
}

/**
 * What the two dialogs name: on an active company, what archiving turns off; on an archived one,
 * what it turned off and reactivating does not bring back. An archived company's releases go by
 * their history, because a Freecorps block meanwhile rewrites the current reason. `streams` leaves
 * out the production NF-e and NFS-e captures, which belong to `capture` and `nfseCapture`.
 */
export const effects = query({
  args: { ...scope, contextKey: v.string() },
  returns: v.object({
    capture: v.boolean(),
    nfseCapture: v.boolean(),
    issuance: v.boolean(),
    streams: v.number(),
    monitors: v.number(),
    /** Stripe connections on: they keep receiving, and after reactivating wait for confirmation. */
    connections: v.number(),
  }),
  handler: async (ctx, { organizationId, companyId }) => {
    const { company } = await requireCompany(ctx, organizationId, companyId, true);
    const archived = companyArchived(company);
    const [capture, nfseCapture, issuance, streams, monitors, connections] = await Promise.all([
      captureRelease(ctx, company),
      nfseCaptureRelease(ctx, company),
      issuanceRelease(ctx, company),
      companyStreams(ctx, company),
      companyMonitors(ctx, company),
      connectionsOn(ctx, company),
    ]);
    const captureOn = archived
      ? offByArchive(
          await ctx.db
            .query("captureReleaseEvents")
            .withIndex("by_companyId_and_version", (q) => q.eq("companyId", company._id))
            .order("desc")
            .take(HISTORY),
        )
      : !!capture?.released;
    const nfseCaptureOn = archived
      ? offByArchive(
          await ctx.db
            .query("nfseCaptureReleaseEvents")
            .withIndex("by_companyId_and_version", (q) => q.eq("companyId", company._id))
            .order("desc")
            .take(HISTORY),
        )
      : !!nfseCapture?.released;
    const issuanceOn = archived
      ? offByArchive(
          await ctx.db
            .query("issuanceGateEvents")
            .withIndex("by_companyId_and_version", (q) => q.eq("companyId", company._id))
            .order("desc")
            .take(HISTORY),
        )
      : !!issuance?.production;
    return {
      capture: captureOn,
      nfseCapture: nfseCaptureOn,
      issuance: issuanceOn,
      streams: streams.filter((stream) =>
        archived
          ? stream.code === "COMPANY_ARCHIVED"
          : stream.state !== "paused" &&
            !(
              stream.environment === "production" &&
              ((captureOn && stream.service === "nfe-distribution") ||
                (nfseCaptureOn && stream.service === "nfse-distribution"))
            ),
      ).length,
      monitors: monitors.filter((monitor) =>
        archived ? monitor.stopped?.code === "COMPANY_ARCHIVED" : monitor.enabled,
      ).length,
      connections: connections.length,
    };
  },
});

/** The first steps never follow an archived company: the person chooses another. */
async function clearOnboarding(ctx: MutationCtx, company: Doc<"companies">) {
  const onboarding = await onboardingState(ctx, company.organizationId);
  if (onboarding?.companyId !== company._id) return;
  await ctx.db.patch("onboarding", onboarding._id, {
    companyId: undefined,
    version: onboarding.version + 1,
    updatedAt: Date.now(),
  });
}

/**
 * Archives a company: what was accepted ends, nothing new enters (`lib/companyArchive.ts`) and
 * what would run by itself stops, in one transaction. `reserve` reads the company, so a request
 * racing with this one is either accepted before or refused.
 *
 * Asking again answers `changed: false` whatever the version, so a lost answer can be repeated. A
 * late repetition that finds the company reactivated has an old version and is refused.
 */
export const archive = mutation({
  args: change,
  returns: changed,
  handler: async (ctx, { organizationId, companyId, expectedVersion }) => {
    const { user, membership, company } = await requireCompany(
      ctx,
      organizationId,
      companyId,
      true,
    );
    // The first steps reuse the demonstration.
    if (company.kind === "demonstration") deny("DEMONSTRATION_READ_ONLY");
    if (companyArchived(company)) return { changed: false };
    if (company.version !== expectedVersion) deny("COMPANY_CHANGED");
    await limitOrganizationAction(ctx, "company-archive", user._id);
    await stopCompany(ctx, company, membership._id);
    await clearOnboarding(ctx, company);
    const now = Date.now();
    await ctx.db.patch("companies", company._id, {
      archivedAt: now,
      archivedBy: user._id,
      version: company.version + 1,
      updatedAt: now,
    });
    await companyAudit(ctx, company, user._id, "company.archived");
    return { changed: true };
  },
});

/**
 * Takes a company back to work with nothing issuing or querying by itself, until a person turns
 * each one on. The plan is not consulted: an archived company never left its slot.
 *
 * The Stripe connections wait for confirmation instead of going off (`awaitsConfirmation`): off,
 * they would drop payments and refunds and lose the authority that lets accepted work end. One
 * already waiting keeps waiting, whatever the number of cycles.
 */
export const reactivate = mutation({
  args: change,
  returns: changed,
  handler: async (ctx, { organizationId, companyId, expectedVersion }) => {
    const { user, company } = await requireCompany(ctx, organizationId, companyId, true);
    if (!companyArchived(company)) return { changed: false };
    if (company.version !== expectedVersion) deny("COMPANY_CHANGED");
    await limitOrganizationAction(ctx, "company-archive", user._id);
    const now = Date.now();
    for (const connection of await connectionsOn(ctx, company)) {
      if (awaitsConfirmation(connection)) continue;
      await ctx.db.patch("stripeConnections", connection._id, {
        awaitingConfirmationAt: now,
        version: connection.version + 1,
        updatedAt: now,
      });
      const project = await ctx.db.get("projects", connection.projectId);
      if (project)
        await integrationAudit(ctx, project, user._id, "stripe.connection_held", connection._id);
    }
    await ctx.db.patch("companies", company._id, {
      archivedAt: undefined,
      archivedBy: undefined,
      version: company.version + 1,
      updatedAt: now,
    });
    await companyAudit(ctx, company, user._id, "company.reactivated");
    return { changed: true };
  },
});
