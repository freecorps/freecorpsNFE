import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { requirePlatformEnvironment } from "../environment";

/**
 * General cut of the NFS-e capture on a sandbox-based deployment (ADR 0018, §2). Only
 * `FNFE_CAPTURE_NFSE_FISCAL=enabled` lets companies release it; any other value, including none,
 * closes it: no company can release, and every released one reads as withdrawn. It only closes,
 * never releases a company by itself, and neither `FNFE_CAPTURE_FISCAL` nor
 * `FNFE_ISSUANCE_FISCAL` reach it, nor it them.
 */
export const fiscalNfseCaptureEnabled = () =>
  requirePlatformEnvironment().nfseCaptureSwitch === "enabled";

/** The company's NFS-e capture release row, when it belongs to the company's organization. */
export async function nfseCaptureRelease(
  ctx: QueryCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
) {
  const release = await ctx.db
    .query("nfseCaptureReleases")
    .withIndex("by_companyId", (q) => q.eq("companyId", company._id))
    .unique();
  return release?.organizationId === company.organizationId ? release : null;
}

/**
 * NFS-e capture release of the company, with the same three states as the NF-e capture's
 * (`captureReleaseStateOf`): `none` never released; `released`; `withdrawn` by the company, by
 * the Freecorps emergency or by the general cut, which keeps the reading of what was captured
 * and stops every new query (ADR 0018, §3).
 */
export function nfseCaptureReleaseStateOf(
  release: Doc<"nfseCaptureReleases"> | null,
): "none" | "released" | "withdrawn" {
  // A block of a company never released keeps production closed, reading included.
  if (!release?.releasedBefore) return "none";
  return release.released && fiscalNfseCaptureEnabled() ? "released" : "withdrawn";
}

export async function nfseCaptureReleaseState(
  ctx: QueryCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
) {
  return nfseCaptureReleaseStateOf(await nfseCaptureRelease(ctx, company));
}

/**
 * Persisted stop of the NFS-e capture for the whole deployment, the last row of
 * `nfseCaptureFiscalHalts` (ADR 0018, §2). Its own, apart from `captureFiscalHalts`: halting one
 * capture never stops the other. It only closes; lifting it opens nothing by itself.
 */
export async function nfseCaptureFiscalHalt(ctx: QueryCtx) {
  return await ctx.db.query("nfseCaptureFiscalHalts").withIndex("by_version").order("desc").first();
}
export const nfseCaptureFiscalHalted = async (ctx: QueryCtx) =>
  (await nfseCaptureFiscalHalt(ctx))?.halted ?? false;
