import { v } from "convex/values";
import { query } from "./_generated/server";
import { baseEnvironment } from "./lib/environmentAccess";
import { fiscalCaptureEnabled } from "./lib/fiscalCaptureRelease";
import { fiscalIssuanceEnabled } from "./lib/issuanceRelease";
import { fiscalNfseCaptureEnabled } from "./lib/nfseCaptureRelease";
import { denialCode, requireMembership, requireUser } from "./lib/organizationAccess";
import { environment } from "./lib/projectValues";

/**
 * The environment this deployment serves, for the console: `environment` is its `PRODUCT_ENV`.
 * The real NFS-e issuance lives on the site, released per company and read per chosen
 * environment (ADR 0013), so no deployment is marked as the fiscal one. Every function checks
 * the environment again. Public and without a session, like `/health`.
 */
export const current = query({
  args: {},
  returns: v.object({
    environment: v.union(v.literal("sandbox"), v.literal("production")),
  }),
  handler: async () => {
    return { environment: baseEnvironment() };
  },
});

/**
 * The environments the console's selector offers for the organization (ADR 0007, §1 and §2, and
 * ADR 0013): the deployment's own always; Produção beside the Sandbox once a company of the
 * organization had its fiscal capture, its fiscal issuance or its NFS-e capture (ADR 0018)
 * released, even if withdrawn later,
 * since its documents and notes stay for reading. Before that, only to an owner or admin while the
 * deployment offers one of the three: each release is made inside
 * Produção, never from the Sandbox. Only a view: every function checks
 * the environment against the company again.
 *
 * `null` for a signed-in person who is not an active member, as `organizations.context` answers:
 * the console's shell asks this beside the organization's context, and a member removed with the
 * page open must see "Organização indisponível.", not a failed shell (#4).
 *
 * A closed organization still answers while its export lasts: the export page sends the
 * environment chosen in this selector, and Produção data must stay exportable (#524).
 */
export const environments = query({
  args: { organizationId: v.id("organizations") },
  returns: v.union(v.null(), v.array(environment)),
  handler: async (ctx, args) => {
    // One read of the membership (#570): `outsider: "NOT_FOUND"` is the refusal of a person who
    // is not an active member, and only that one becomes `null`.
    const user = await requireUser(ctx);
    let membership;
    try {
      ({ membership } = await requireMembership(
        ctx,
        args.organizationId,
        { archived: "allowed", closed: "export", outsider: "NOT_FOUND" },
        { user },
      ));
    } catch (error) {
      if (denialCode(error) === "NOT_FOUND") return null;
      throw error;
    }
    const base = baseEnvironment();
    if (base === "production") return [base];
    // Only rows released at least once are in the range: the first one found opens Produção,
    // however many companies the organization has.
    const released = await ctx.db
      .query("captureReleases")
      .withIndex("by_organizationId_and_releasedBefore", (q) =>
        q.eq("organizationId", args.organizationId).eq("releasedBefore", true),
      )
      .first();
    const issued = released
      ? null
      : await ctx.db
          .query("issuanceGates")
          .withIndex("by_organizationId_and_releasedBefore", (q) =>
            q.eq("organizationId", args.organizationId).eq("releasedBefore", true),
          )
          .first();
    const captured =
      released || issued
        ? null
        : await ctx.db
            .query("nfseCaptureReleases")
            .withIndex("by_organizationId_and_releasedBefore", (q) =>
              q.eq("organizationId", args.organizationId).eq("releasedBefore", true),
            )
            .first();
    const offered = fiscalCaptureEnabled() || fiscalIssuanceEnabled() || fiscalNfseCaptureEnabled();
    const manager = membership.role === "owner" || membership.role === "admin";
    return released || issued || captured || (manager && offered)
      ? ["sandbox" as const, "production" as const]
      : ["sandbox" as const];
  },
});
