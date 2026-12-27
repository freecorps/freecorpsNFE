import { recordAudit } from "./operationalAudit";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
export function certificateHead(ctx: QueryCtx, companyId: Id<"companies">) {
  return ctx.db
    .query("certificateHeads")
    .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
    .unique();
}
export async function certificateUsable(
  ctx: QueryCtx,
  scope: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
  pin: { id: Id<"certificates">; version: number },
  /** `null` in a query (`clockOf`): `certificates.expire` persists the end of the validity. */
  now: number | null,
) {
  const [head, cert] = await Promise.all([
    certificateHead(ctx, scope.companyId),
    ctx.db.get("certificates", pin.id),
  ]);
  return (
    !!cert &&
    head?.activeId === cert._id &&
    cert.organizationId === scope.organizationId &&
    cert.companyId === scope.companyId &&
    cert.version === pin.version &&
    cert.state === "active" &&
    !!cert.envelope &&
    !!cert.metadata &&
    (now === null || (cert.metadata.notBefore <= now && cert.metadata.notAfter > now))
  );
}
export async function certificateAudit(
  ctx: MutationCtx,
  cert: Doc<"certificates">,
  action: string,
  result: string,
  actor = "system",
  operationId?: Id<"operations">,
  protocol?: string,
) {
  await recordAudit(ctx, {
    organizationId: cert.organizationId,
    companyId: cert.companyId,
    actor,
    action: `certificate.${action}`,
    target: cert._id,
    operationId,
    code: result,
  });
  await ctx.db.insert("certificateAudit", {
    organizationId: cert.organizationId,
    companyId: cert.companyId,
    certificateId: cert._id,
    version: cert.version,
    actor,
    action,
    result,
    createdAt: Date.now(),
    ...(cert.envelope ? { keyVersion: cert.envelope.keyVersion } : {}),
    ...(operationId ? { operationId } : {}),
    ...(protocol ? { protocol } : {}),
  });
}
/**
 * Ends the use of `cert` for good: its encrypted envelope leaves with the state, and the row and
 * its audit stay. Repeating it writes nothing.
 */
export async function revokeCertificate(
  ctx: MutationCtx,
  cert: Doc<"certificates">,
  actor?: string,
) {
  if (cert.state === "revoked") return;
  const head = await certificateHead(ctx, cert.companyId);
  if (head?.activeId === cert._id)
    await ctx.db.patch("certificateHeads", head._id, { activeId: undefined });
  await ctx.db.patch("certificates", cert._id, {
    state: "revoked",
    envelope: undefined,
    updatedAt: Date.now(),
  });
  await certificateAudit(ctx, cert, "revocation", "revoked", actor);
}
export function certificateSummary(cert: Doc<"certificates">) {
  return {
    id: cert._id,
    version: cert.version,
    state: cert.state,
    metadata: cert.metadata ?? null,
    code: cert.code ?? null,
    createdAt: cert.createdAt,
  };
}
