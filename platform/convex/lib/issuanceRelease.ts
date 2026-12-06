import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { requirePlatformEnvironment } from "../environment";

/**
 * Fiscal issuance on the hosted site (ADR 0013). `FNFE_ISSUANCE_FISCAL=enabled` lets companies
 * release it; any other value, including none, is the general cut: no company can release, and
 * every released one reads as cut, cancellation and reconciliation included. It fails closed and
 * never releases a company by itself. Read through the validated profile (#130).
 */
export const fiscalIssuanceEnabled = () =>
  requirePlatformEnvironment().issuanceFiscal === "enabled";

/** The company's release row, when it belongs to the company's organization. */
export async function issuanceRelease(
  ctx: QueryCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
) {
  const release = await ctx.db
    .query("issuanceGates")
    .withIndex("by_companyId", (q) => q.eq("companyId", company._id))
    .unique();
  return release?.organizationId === company.organizationId ? release : null;
}

/**
 * Fiscal issuance release of the company:
 *
 * - `none`: never released, or cut before anything was released; production does not exist for
 *   its issuance.
 * - `released`: new invoices in production, besides everything `withdrawn` keeps.
 * - `withdrawn`: released before and withdrawn by the company. Its invoices stay readable, and it
 *   may still cancel an authorized invoice and see an uncertain submission reconciled (a
 *   consultation, never a resend), so nothing it sent is left without an outcome.
 * - `cut`: released before, then blocked by Freecorps or cut for the whole deployment: only the
 *   reading of what was issued remains.
 */
export type IssuanceReleaseState = "none" | "released" | "withdrawn" | "cut";
export async function issuanceReleaseState(
  ctx: QueryCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
): Promise<IssuanceReleaseState> {
  const release = await issuanceRelease(ctx, company);
  if (!release?.releasedBefore) return "none";
  if (release.blocked || !fiscalIssuanceEnabled()) return "cut";
  return release.production ? "released" : "withdrawn";
}
