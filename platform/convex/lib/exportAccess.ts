import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { deny, requireInsider, requireMembership, requireManager } from "./organizationAccess";
import { findCompany } from "./companyAccess";
import { READ_ROLES, authenticateKey, keyAccess, projectAccess } from "./operationAccess";
import { ISSUE_SCOPE } from "./issuanceValues";
import { assertOrganizationHot } from "./coldArchiveCore";
import { readTask } from "./documentCore";
import { canManageProject } from "./projectAccess";
import { deploymentSwitches, requirePlatformEnvironment } from "../environment";
import { environmentServed, organizationEnvironmentServed } from "./environmentAccess";
import { closureOf, exportWindowOpen } from "./organizationClosure";
import { clockOf } from "./clock";

/**
 * Re-check the accepting actor, including epochs, even in workers and bearer tickets. The
 * worker's queries pass their caller's `now`; any other query never reads the clock (`clockOf`).
 */
export async function exportAllowed(
  ctx: QueryCtx,
  job: Doc<"documentExports">,
  now: number | null = clockOf(ctx),
) {
  requirePlatformEnvironment();
  // The destination job of an assisted export has no actor: no ticket is ever issued for it,
  // and it only runs where the organization does not exist (ADR 0009, §7).
  if (job.assisted) return assertAssistedDestination(ctx, job.organizationId);
  if (job.selection.kind === "nfse-competence") return nfseExportAllowed(ctx, job);
  // An organization export outside the base environment needs a company served there, and
  // reads only those companies (`exportSource`); a document export follows its company
  // (`projectAccess` checks it again below).
  if (job.selection.kind === "organization") {
    if (
      !(await organizationEnvironmentServed(
        ctx,
        job.organizationId,
        job.environment,
        readTask.scope,
      ))
    )
      return deny("ENVIRONMENT_DENIED");
  } else {
    const company = await ctx.db.get("companies", job.selection.companyId);
    if (company && !(await environmentServed(ctx, company, job.environment, readTask.scope)))
      return deny("ENVIRONMENT_DENIED");
  }
  const closure = await closureOf(ctx, job.organizationId);
  if (closure && !exportWindowOpen(closure, now)) return deny("NOT_FOUND");
  let member: Doc<"memberships"> | null = null;
  if (job.membershipId) {
    member = await ctx.db.get("memberships", job.membershipId);
    if (
      !member ||
      member.state !== "active" ||
      member.organizationId !== job.organizationId ||
      member.version !== job.membershipVersion
    )
      return deny("NOT_FOUND");
  }
  if (job.selection.kind === "organization") {
    if (!member) return deny("NOT_FOUND");
    requireManager(member);
  } else {
    const scope = {
      ...job.selection,
      organizationId: job.organizationId,
      environment: job.environment,
      task: readTask,
    };
    const { project, grant } = await projectAccess(
      ctx,
      scope,
      undefined,
      job.keyId ? job.grantEpoch : undefined,
    );
    if (project.accessEpoch !== job.projectEpoch || grant.accessEpoch !== job.grantEpoch)
      return deny("NOT_FOUND");
    if (member) {
      const access = await findCompany(ctx, member, scope.companyId);
      if (
        !access ||
        access.accessVersion !== job.accessVersion ||
        (member.role === "developer" && !canManageProject(member, project))
      )
        return deny("NOT_FOUND");
    } else {
      const key = job.keyId ? await ctx.db.get("apiKeys", job.keyId) : null;
      if (!key) return deny("NOT_FOUND");
      await keyAccess(ctx, key.keyHash, scope);
    }
  }
}
/**
 * The NFS-e of a competence (#746) are read as the console reads the company's issuances
 * (`issuanceConsole`): the requesting member, still active with the same version, with the
 * same access to the company and a reading role, in an environment the deployment serves for
 * the company's issuance. There is no project nor key: API keys never own this export.
 */
async function nfseExportAllowed(ctx: QueryCtx, job: Doc<"documentExports">) {
  if (job.selection.kind !== "nfse-competence" || !job.membershipId) return deny("NOT_FOUND");
  // Archived, the issuances left the hot tables; closed, only an organization export remains.
  await assertOrganizationHot(ctx, job.organizationId);
  if (await closureOf(ctx, job.organizationId)) return deny("NOT_FOUND");
  const company = await ctx.db.get("companies", job.selection.companyId);
  if (!company || company.organizationId !== job.organizationId) return deny("NOT_FOUND");
  if (!(await environmentServed(ctx, company, job.environment, ISSUE_SCOPE)))
    return deny("ENVIRONMENT_DENIED");
  const member = await ctx.db.get("memberships", job.membershipId);
  if (
    !member ||
    member.state !== "active" ||
    member.organizationId !== job.organizationId ||
    member.version !== job.membershipVersion ||
    !READ_ROLES.includes(member.role)
  )
    return deny("NOT_FOUND");
  const access = await findCompany(ctx, member, company._id);
  if (!access || access.accessVersion !== job.accessVersion) return deny("NOT_FOUND");
}
/**
 * Refuses the isolated generation of an assisted export (ADR 0009, §7) anywhere but in a
 * disposable restore destination: there the package brought only the `fiscal` class, so the
 * organization's row is absent, and crons, issuance and the fiscal capture are off, as
 * `coldArchive:restoreSafety` requires. In the origin the organization exists, so a job like this
 * never reads nor serves anything there.
 */
export async function assertAssistedDestination(
  ctx: QueryCtx,
  organizationId: Doc<"documentExports">["organizationId"],
) {
  const { cronsOff, fiscalDisabled, captureFiscal } = deploymentSwitches();
  if (
    !cronsOff ||
    !fiscalDisabled ||
    captureFiscal ||
    (await ctx.db.get("organizations", organizationId))
  )
    return deny("ASSISTED_EXPORT_NOT_ISOLATED");
}
export async function exportActor(ctx: QueryCtx, job: Doc<"documentExports">, keyHash?: string) {
  if (keyHash) {
    const key = await authenticateKey(ctx, keyHash);
    if (key._id !== job.keyId) return deny("NOT_FOUND");
  } else {
    // The caller loaded the job by its id: without a session or a membership, the answer is the
    // one of an id that does not exist.
    await requireInsider(ctx, job.organizationId);
    // An assisted export is the one export an archived organization's owner downloads (ADR 0009,
    // §2 and §7); every other one keeps the archive refusal.
    const { membership } = await requireMembership(ctx, job.organizationId, {
      closed: "export",
      ...(job.assistedRequestId ? { archived: "allowed" as const } : {}),
    });
    if (membership._id !== job.membershipId) return deny("NOT_FOUND");
  }
  await exportAllowed(ctx, job);
}
/**
 * The state at `now`: the deadline ends only an export running or ready. A failure or a
 * revocation is already final and stays readable until the record is deleted (#1263).
 */
export function exportStateAt(
  job: Pick<Doc<"documentExports">, "state" | "expiresAt">,
  now: number,
) {
  return job.expiresAt <= now && (job.state === "running" || job.state === "succeeded")
    ? ("expired" as const)
    : job.state;
}
/** `now` is `null` in a query (`clockOf`): `exports.expire` persists `expired` at `expiresAt`. */
export function summarizeExport(job: Doc<"documentExports">, now: number | null) {
  return {
    id: job._id,
    selection: job.selection,
    environment: job.environment,
    state: now === null ? job.state : exportStateAt(job, now),
    createdAt: job.createdAt,
    expiresAt: job.expiresAt,
    parts: job.sequence,
    bytes: job.bytes,
    code: job.code ?? null,
  };
}
export function summarizePart(part: Doc<"exportParts">) {
  return { id: part._id, sequence: part.sequence, sha256: part.sha256, size: part.size };
}
