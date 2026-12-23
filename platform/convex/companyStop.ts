import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { withdrawCapture } from "./captureRelease";
import { withdrawIssuance } from "./issuanceFiscal";
import { withdrawNfseCapture } from "./nfseCaptureRelease";
import { stopCompanyCaptures } from "./lib/captureStop";
import { stopMonitor } from "./lib/monitorChain";

/** Why each release was withdrawn; `companyArchive.effects` tells by it what archiving turned off. */
export const ARCHIVE_REASON = "Empresa arquivada no painel";

/** The company's monitors. An organization has at most 20 (`observability.configure`). */
export async function companyMonitors(ctx: QueryCtx, company: Doc<"companies">) {
  const monitors = await ctx.db
    .query("operationalMonitors")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", company.organizationId))
    .take(20);
  return monitors.filter((monitor) => monitor.companyId === company._id);
}

/**
 * What archiving a company turns off (#1040), in the caller's transaction and after its access
 * check: the three fiscal releases, every capture still running and the monitors. A monitor would
 * stop by itself at its next evaluation, but not if the company came back within that minute. The
 * releases go by what is recorded, not by what holds now: under a general cut they read as
 * withdrawn, and leaving them recorded would turn the archived company on when the cut ends.
 * Repeating changes nothing.
 *
 * The releases come first, so the production capture stops by its own withdrawal and its
 * integration still gets `connection.release_withdrawn`.
 */
export async function stopCompany(
  ctx: MutationCtx,
  company: Doc<"companies">,
  membershipId: Id<"memberships">,
) {
  const by = { membershipId, reason: ARCHIVE_REASON };
  /** The version each withdrawal recorded; null where nothing was released. */
  const capture = await withdrawCapture(ctx, company, by);
  const nfseCapture = await withdrawNfseCapture(ctx, company, by);
  const issuance = await withdrawIssuance(ctx, company, by);
  const streams = await stopCompanyCaptures(ctx, company, `member:${membershipId}`);
  const monitors = (await companyMonitors(ctx, company)).filter((monitor) => monitor.enabled);
  for (const monitor of monitors)
    await stopMonitor(ctx, monitor, "COMPANY_ARCHIVED", `member:${membershipId}`);
  return { capture, nfseCapture, issuance, streams, monitors: monitors.length };
}
