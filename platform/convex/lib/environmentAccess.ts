import { releasedProductionScopes, type IntegrationScope } from "@freecorps/contracts";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { requirePlatformEnvironment } from "../environment";
import { captureReleaseState, captureReleaseStateOf } from "./fiscalCaptureRelease";
import { nfseCaptureReleaseState } from "./nfseCaptureRelease";
import { issuanceReleaseState, type IssuanceReleaseState } from "./issuanceRelease";

export type ProductEnvironment = "sandbox" | "production";
/**
 * What a request does in an environment: an integration scope, a monitor of the company, the
 * processing of a document the capture already stored (`capture-processing`, only the
 * `documents.capture` continuation: it reads the stored XML, never the source nor a certificate),
 * the NFS-e connection, or delivering the webhooks of an NFS-e already stored
 * (`nfse-documents:deliver`, never managing the destinations). The NFS-e connection uses the
 * `connections:*` scopes for grants and keys, but production opens it by its own release (ADR
 * 0018, §2), so `connections:*` here is always the NF-e's: neither release opens the other capture.
 */
export type EnvironmentPurpose =
  | IntegrationScope
  | "observability"
  | "capture-processing"
  | "nfse-connections:read"
  | "nfse-connections:write"
  | "nfse-documents:deliver";

/**
 * The environment every record of this deployment may use without a company release: its
 * `PRODUCT_ENV`. The #50 target is production; the hosted site, validation and development are
 * sandbox.
 */
export function baseEnvironment(): ProductEnvironment {
  return requirePlatformEnvironment().productEnv === "production" ? "production" : "sandbox";
}

/**
 * What a sandbox deployment may serve in production for a company whose fiscal capture is
 * released (ADR 0007, §3): the capture and the documents, exports, webhooks and monitors around
 * it. Imports, registry, references, certificates and company changes never run in production
 * there; the issuance follows its own release (`issuancePurposes`).
 */
const releasedPurposes: ReadonlySet<EnvironmentPurpose> = new Set<EnvironmentPurpose>([
  ...releasedProductionScopes,
  "observability",
  "capture-processing",
]);
/**
 * What a withdrawn release keeps: reading and exporting what was already captured, and turning
 * what was already received into documents (#420). The envelopes behind the checkpoint are only
 * processed here, so cutting that would hide them for good.
 */
const withdrawnPurposes: ReadonlySet<EnvironmentPurpose> = new Set([
  "companies:read",
  "documents:read",
  "connections:read",
  "capture-processing",
]);

/**
 * The same two sets for the NFS-e capture release (ADR 0018, §§1 and 3). Unlike the NF-e's, its
 * withdrawal keeps delivering the webhooks of the documents already captured (#1134).
 */
const nfseReleasedPurposes: ReadonlySet<EnvironmentPurpose> = new Set<EnvironmentPurpose>([
  "companies:read",
  "documents:read",
  "nfse-connections:read",
  "nfse-connections:write",
  "nfse-documents:deliver",
  "webhooks:manage",
  "observability",
  "capture-processing",
]);
const nfseWithdrawnPurposes: ReadonlySet<EnvironmentPurpose> = new Set<EnvironmentPurpose>([
  "companies:read",
  "documents:read",
  "nfse-connections:read",
  "nfse-documents:deliver",
  "capture-processing",
]);

/**
 * What a sandbox deployment serves in production for a company that released its fiscal
 * issuance at least once (ADR 0013): issuing, cancelling and reading its invoices, with the
 * webhooks and monitors around them. Served while the release holds and after it is withdrawn,
 * blocked or cut, so what was sent can still be read and reconciled; whether a new invoice, a
 * cancellation or a resend may reach the tax authority is the gate's decision
 * (`issuance.requireProductionGate`, `issuanceCore.productionTransportAllowed`).
 */
const issuancePurposes: ReadonlySet<EnvironmentPurpose> = new Set<EnvironmentPurpose>([
  "companies:read",
  "documents:read",
  "documents:issue",
  "documents:cancel",
  "nfse-documents:deliver",
  "webhooks:manage",
  "observability",
]);

const NFE_SCOPES: ReadonlySet<EnvironmentPurpose> = new Set<EnvironmentPurpose>([
  "nfe:issue",
  "nfe:cancel",
]);

/**
 * Whether this deployment serves `environment` for the company and purpose. The base environment
 * is always served (a demonstration company only in sandbox). A production deployment serves
 * nothing else. A sandbox deployment serves production only for a released company and a
 * released purpose, or, after the release is withdrawn, only for reading and the processing of
 * what was already received. Every access check goes through here, never through `PRODUCT_ENV`.
 */
export async function environmentServed(
  ctx: QueryCtx,
  company: Doc<"companies">,
  environment: ProductEnvironment,
  purpose: EnvironmentPurpose,
  /**
   * The company's capture release, when the caller already read it with `captureRelease` in the
   * same query and needs it again; omitted, it is read here. Only from a query, or with no write
   * to the release between the read and this check: a stale row would answer for the old state.
   */
  captureReleaseRow?: Doc<"captureReleases"> | null,
  /** The same for the state of the company's issuance release (`issuanceReleaseState`). */
  issuanceState?: IssuanceReleaseState,
): Promise<boolean> {
  if (company.kind === "demonstration" && environment !== "sandbox") return false;
  // The NF-e issuance has no production in any deployment yet (ADR 0016, §7): its own gate comes
  // with its own ADR, never from the base environment or the NFS-e and capture releases.
  if (NFE_SCOPES.has(purpose) && environment !== "sandbox") return false;
  const base = baseEnvironment();
  if (environment === base) return true;
  if (base === "production") return false;
  if (
    issuancePurposes.has(purpose) &&
    (issuanceState ?? (await issuanceReleaseState(ctx, company))) !== "none"
  )
    return true;
  if (releasedPurposes.has(purpose)) {
    // A row of another company is never taken for this one's: it is read again.
    const release =
      captureReleaseRow === null ||
      (captureReleaseRow?.companyId === company._id &&
        captureReleaseRow.organizationId === company.organizationId)
        ? captureReleaseStateOf(captureReleaseRow)
        : await captureReleaseState(ctx, company);
    if (release === "released" || (release === "withdrawn" && withdrawnPurposes.has(purpose)))
      return true;
  }
  // Last, so a company served by the NF-e capture costs no other read.
  if (!nfseReleasedPurposes.has(purpose)) return false;
  const nfse = await nfseCaptureReleaseState(ctx, company);
  return nfse === "released" || (nfse === "withdrawn" && nfseWithdrawnPurposes.has(purpose));
}

/**
 * Whether a new project grant or API key may name `environment` for the company. On the hosted
 * sandbox, production only while the company's fiscal capture (ADR 0007), fiscal issuance
 * (ADR 0013) or NFS-e capture (ADR 0018) is released: the grant or key then reaches what each release serves, never imports.
 * Other deployments keep their own rule.
 */
export async function environmentOffered(
  ctx: QueryCtx,
  company: Doc<"companies">,
  environment: ProductEnvironment,
): Promise<boolean> {
  if (environment !== "production" || baseEnvironment() !== "sandbox") return true;
  if (company.kind === "demonstration") return false;
  if ((await issuanceReleaseState(ctx, company)) === "released") return true;
  if ((await nfseCaptureReleaseState(ctx, company)) === "released") return true;
  return (await captureReleaseState(ctx, company)) === "released";
}

/** Whether some release may open production for `purpose`, before any company is read. */
const opensByRelease = (purpose: EnvironmentPurpose) =>
  releasedPurposes.has(purpose) ||
  nfseReleasedPurposes.has(purpose) ||
  issuancePurposes.has(purpose);

/**
 * Whether the deployment serves `environment` to some company of the organization, for an
 * organization-wide read such as its export. Each company is checked again with
 * `environmentServed` before any of its records is read.
 */
export async function organizationEnvironmentServed(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  environment: ProductEnvironment,
  purpose: EnvironmentPurpose,
): Promise<boolean> {
  const base = baseEnvironment();
  if (environment === base) return true;
  if (base === "production") return false;
  if (!opensByRelease(purpose)) return false;
  const releases = [
    ...(await ctx.db
      .query("captureReleases")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .take(100)),
    ...(await ctx.db
      .query("issuanceGates")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .take(100)),
    ...(await ctx.db
      .query("nfseCaptureReleases")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .take(100)),
  ];
  for (const release of releases) {
    const company = await ctx.db.get("companies", release.companyId);
    if (
      company?.organizationId === organizationId &&
      (await environmentServed(ctx, company, environment, purpose))
    )
      return true;
  }
  return false;
}

/**
 * Whether a key's environment is served for at least one of its companies, for entry checks that
 * run before a company is chosen. Each company is checked again with `environmentServed`.
 */
export async function keyEnvironmentServed(
  ctx: QueryCtx,
  key: Doc<"apiKeys">,
  purpose: EnvironmentPurpose,
): Promise<boolean> {
  // As in `environmentServed`: no deployment has a production NF-e issuance.
  if (NFE_SCOPES.has(purpose) && key.environment !== "sandbox") return false;
  const base = baseEnvironment();
  if (key.environment === base) return true;
  if (base === "production") return false;
  if (!opensByRelease(purpose)) return false;
  for (const id of key.companyIds) {
    const company = await ctx.db.get("companies", id);
    if (
      company?.organizationId === key.organizationId &&
      (await environmentServed(ctx, company, key.environment, purpose))
    )
      return true;
  }
  return false;
}
