import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { deny, requireMembership, type CustodyOption, type Proven } from "./organizationAccess";
import { findCompany } from "./companyAccess";
import { canManageProject, isConsoleProject, projectGrant } from "./projectAccess";
import { requirePlatformEnvironment } from "../environment";
import { environmentServed, type EnvironmentPurpose } from "./environmentAccess";
import { isCaptureProcessing, nfseCaptureTask } from "./captureValues";
import { isCapturedReprocess, isRefusalReprocess } from "./importValues";
import { closureOf } from "./organizationClosure";
import { clockOf } from "./clock";
import { assertOrganizationHot } from "./coldArchiveCore";
import {
  CANCEL_SCOPE,
  ISSUE_SCOPE,
  cancelEventTask,
  cancelTask,
  issueTask,
} from "./issuanceValues";
import {
  NFE_CANCEL_SCOPE,
  NFE_ISSUE_SCOPE,
  nfeCancelTask,
  nfeIssueTask,
  nfeVoidTask,
} from "./nfeIssuanceValues";

type Task = Doc<"operations">["task"];
type TaskScope = {
  task: Pick<Task, "scope"> & Partial<Omit<Task, "scope">>;
  certificate?: Doc<"operations">["certificate"];
};
type Scope = Pick<Doc<"operations">, "organizationId" | "projectId" | "companyId" | "environment"> &
  TaskScope;
export type CompanyScope = Pick<Doc<"operations">, "organizationId" | "companyId" | "environment"> &
  TaskScope;
/**
 * Scope an operation is checked against, by keys, members and every worker attempt. Issuance
 * tasks take it from the task name, never from the stored scope: the console recorded
 * `documents:import` on `documents.issue` and `documents.cancel` before the issuance scopes
 * existed (#206). An unknown issuance task fails closed.
 */
export function requiredScope(task: Scope["task"]): Task["scope"] {
  if (task.workload !== "issuance") return task.scope;
  if (task.name === issueTask.name) return ISSUE_SCOPE;
  if (task.name === cancelTask.name || task.name === cancelEventTask.name) return CANCEL_SCOPE;
  if (task.name === nfeIssueTask.name) return NFE_ISSUE_SCOPE;
  if (task.name === nfeCancelTask.name || task.name === nfeVoidTask.name) return NFE_CANCEL_SCOPE;
  return deny("NOT_FOUND");
}
/**
 * What the environment is checked for. The processing of a document the capture already stored
 * (`captureProcessingTask`, without a certificate) is `capture-processing`, which a withdrawn or
 * cut release still serves (#420): it reads the stored XML and never queries the source nor opens
 * the vault. The same task carrying a certificate is not that processing and keeps its scope.
 * The NFS-e connection is told by its task (`nfseCaptureTask`): production opens it by its own
 * release. Every other task uses its scope.
 */
export function environmentPurpose(op: TaskScope): EnvironmentPurpose {
  const scope = requiredScope(op.task);
  if (op.task.name === nfseCaptureTask.name)
    return scope === "connections:read" ? "nfse-connections:read" : "nfse-connections:write";
  // The reprocessing of technical refusals (#499) and of a captured document (#962) are the same
  // kind of work: stored originals only, so they follow what was received after a withdrawal.
  return (isCaptureProcessing(op.task) ||
    isRefusalReprocess(op.task) ||
    isCapturedReprocess(op.task)) &&
    !op.certificate
    ? "capture-processing"
    : scope;
}
/**
 * What the environment is checked for when a call only switches off something that already exists
 * or repeats a request already accepted (#1040). A withdrawn capture release takes
 * `webhooks:manage` and `observability` away from Produção, but still serves this reading. Only
 * the environment is asked for less: the grant, the key and the project are checked for the
 * task's own scope, and a company never released is still not served.
 */
export const SWITCH_OFF = "companies:read" satisfies EnvironmentPurpose;
/**
 * What any actor needs before its own rule: a company of the organization, an environment the
 * deployment serves for that company and task (`environmentServed`; demonstration only in
 * sandbox), a known task and an open organization.
 */
export async function companyScopeAccess(
  ctx: QueryCtx,
  op: CompanyScope,
  purpose: EnvironmentPurpose = environmentPurpose(op),
) {
  requirePlatformEnvironment();
  await assertOrganizationHot(ctx, op.organizationId);
  const company = await companyServed(
    ctx,
    await ctx.db.get("companies", op.companyId),
    op,
    purpose,
  );
  // Closing an organization stops every operation at once, before its projects are disabled.
  if (await closureOf(ctx, op.organizationId)) deny("NOT_FOUND");
  return company;
}
/** The company is the scope's, and the deployment serves its environment for the task. */
async function companyServed(
  ctx: QueryCtx,
  company: Doc<"companies"> | null,
  op: CompanyScope,
  purpose: EnvironmentPurpose = environmentPurpose(op),
): Promise<Doc<"companies">> {
  if (
    !company ||
    company._id !== op.companyId ||
    company.organizationId !== op.organizationId ||
    !(await environmentServed(ctx, company, op.environment, purpose))
  )
    return deny("NOT_FOUND");
  return company;
}
/**
 * Project and grant an operation runs under. The console project has no grant: what it records
 * was authorized by a member (`memberAccess`), revalidated by the callers through the membership
 * and its company access version, so its grant epoch is always 0.
 *
 * `heldEpoch` is the grant epoch a key holds for this company. Only against it does a grant in
 * force without the scope say so (`SCOPE_NOT_GRANTED`, #1157): any other caller, and a key whose
 * grant is gone, hear the `NOT_FOUND` of a company that does not exist.
 */
export async function projectAccess(
  ctx: QueryCtx,
  op: Scope,
  purpose: EnvironmentPurpose = environmentPurpose(op),
  heldEpoch?: number,
): Promise<{ project: Doc<"projects">; grant: Pick<Doc<"projectCompanies">, "accessEpoch"> }> {
  await companyScopeAccess(ctx, op, purpose);
  const project = await ctx.db.get("projects", op.projectId);
  if (!project || project.organizationId !== op.organizationId || project.state !== "active")
    return deny("NOT_FOUND");
  if (isConsoleProject(project)) return { project, grant: { accessEpoch: 0 } };
  const grant = await projectGrant(ctx, op.projectId, op.companyId);
  if (
    !grant?.active ||
    grant.organizationId !== op.organizationId ||
    !grant.environments.includes(op.environment)
  )
    return deny("NOT_FOUND");
  if (!grant.scopes.includes(requiredScope(op.task)))
    return deny(
      "NOT_FOUND",
      grant.accessEpoch === heldEpoch ? { reason: "SCOPE_NOT_GRANTED" } : {},
    );
  return { project, grant };
}
export const integrationState = v.union(
  v.literal("active"),
  v.literal("disabled"),
  v.literal("access_revoked"),
  v.literal("needs_confirmation"),
);
/**
 * What a saved integration (webhook endpoint, Stripe connection) does now, by the rule that runs
 * it (#1008). It acts only under the project and grant epochs it was saved with: revoking and
 * granting again, or disabling and enabling the project, leaves it `active` in storage but off
 * until someone saves it again (ADR 0006). The listing shows this, not the stored flag.
 */
export async function integrationStateOf(
  ctx: QueryCtx,
  row: Pick<
    Doc<"webhookEndpoints">,
    "active" | "organizationId" | "projectId" | "companyId" | "environment"
  > & { projectEpoch: number; grantEpoch: number },
  scope: Task["scope"],
  purpose?: EnvironmentPurpose,
): Promise<Infer<typeof integrationState>> {
  if (!row.active) return "disabled";
  try {
    const { project, grant } = await projectAccess(ctx, { ...row, task: { scope } }, purpose);
    return project.accessEpoch === row.projectEpoch && grant.accessEpoch === row.grantEpoch
      ? "active"
      : "needs_confirmation";
  } catch (error) {
    if (error instanceof ConvexError) return "access_revoked";
    throw error;
  }
}
/**
 * Which scopes of `tasks` a saved integration no longer has (#1059). Narrowing an active grant
 * keeps its epoch, so the integration stays `active` and only the work under the scope it lost is
 * refused, by the same rule asked here (`projectAccess`). Only for one that `integrationStateOf`
 * calls `active`: the other states already say that nothing runs.
 */
export async function lostScopes(
  ctx: QueryCtx,
  row: Omit<Scope, "task">,
  tasks: Iterable<TaskScope["task"]>,
): Promise<Set<Task["scope"]>> {
  const lost = new Set<Task["scope"]>();
  for (const task of tasks)
    try {
      await projectAccess(ctx, { ...row, task });
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      lost.add(task.scope);
    }
  return lost;
}
/**
 * The single key rule. `archived: "allowed"` only for what a key keeps in cold custody (ADR 0009,
 * §2): admission, the non-fiscal reads and switching off or rotating a webhook endpoint. Fiscal
 * routes keep the refusal here and again in `companyScopeAccess`, before any idempotency record.
 *
 * The expiry is compared with the clock only in a mutation (`clockOf`): every REST query runs
 * after admission (`observedAction`), which already compared `expiresAt` with the action's clock.
 */
export async function authenticateKey(ctx: QueryCtx, keyHash: string, options: CustodyOption = {}) {
  requirePlatformEnvironment();
  const key = await ctx.db
    .query("apiKeys")
    .withIndex("by_keyHash", (q) => q.eq("keyHash", keyHash))
    .unique();
  return keyInForce(ctx, key, options);
}
/**
 * The rule of `authenticateKey` for a key already resolved: the REST telemetry receives the key
 * the admission found by its hash (#568) and checks it again here, so a key revoked, an
 * organization archived or closing while the call ran still leaves no audit row.
 */
export async function keyInForce(
  ctx: QueryCtx,
  key: Doc<"apiKeys"> | null,
  options: CustodyOption = {},
) {
  requirePlatformEnvironment();
  const now = clockOf(ctx);
  if (!key || key.revokedAt !== null || (now !== null && key.expiresAt <= now))
    deny("INVALID_API_KEY");
  const project = await ctx.db.get("projects", key.projectId);
  if (
    !project ||
    project.organizationId !== key.organizationId ||
    project.state !== "active" ||
    project.accessEpoch !== key.projectEpoch ||
    // No key is ever issued to the console project; refuse one all the same.
    isConsoleProject(project)
  )
    deny("INVALID_API_KEY");
  // Same answer as a revoked key; the revocation job follows the closure.
  if (await closureOf(ctx, key.organizationId)) deny("INVALID_API_KEY");
  if (options.archived !== "allowed") await assertOrganizationHot(ctx, key.organizationId);
  return key;
}
export async function keyAccess(
  ctx: QueryCtx,
  keyHash: string,
  op: Scope,
  purpose: EnvironmentPurpose = environmentPurpose(op),
) {
  const key = await authenticateKey(ctx, keyHash);
  if (key.organizationId !== op.organizationId || key.projectId !== op.projectId) deny("NOT_FOUND");
  const index = key.companyIds.indexOf(op.companyId);
  if (index < 0) deny("NOT_FOUND");
  const heldEpoch = key.grantEpochs[index];
  const { project, grant } = await projectAccess(ctx, op, purpose, heldEpoch);
  if (key.projectEpoch !== project.accessEpoch) deny("INVALID_API_KEY");
  if (heldEpoch !== grant.accessEpoch) deny("NOT_FOUND");
  const denial =
    key.environment !== op.environment
      ? "ENVIRONMENT_DENIED"
      : key.scopes.includes(requiredScope(op.task))
        ? null
        : "SCOPE_DENIED";
  if (denial) {
    // A refused key hears what the task itself answers, the unserved environment included.
    await projectAccess(ctx, op);
    deny(denial);
  }
  return key;
}
/**
 * The calls a key's scope may answer. `connections:*` serves both captures, and production opens
 * each by its own release (ADR 0018), told by the task (`environmentPurpose`).
 */
const tasksOfScope = (scope: Task["scope"]): TaskScope["task"][] =>
  scope === "connections:read" || scope === "connections:write"
    ? [{ scope }, { scope, name: nfseCaptureTask.name }]
    : [{ scope }];
/**
 * Whether a key answers some call now, by the rule of `keyAccess` (#1011): in force
 * (`keyInForce`) and, for at least one of its companies and one of its scopes, under the grant
 * epoch it was issued with. A query has no clock (`clockOf`), so the caller's `asOf` stands for
 * the admission's. Revoking a grant and granting it again bumps its epoch: the old key stays off.
 *
 * `grants` are the project's active grants when the caller already read them: a company whose
 * grant cannot match (epoch, environment, scopes) is skipped in memory, and `projectAccess`, a
 * handful of reads, runs only for the ones that can, so a key of many revoked companies stays cheap.
 */
export async function keyReachesCompany(
  ctx: QueryCtx,
  key: Doc<"apiKeys">,
  asOf: number,
  grants?: ReadonlyMap<Doc<"companies">["_id"], Doc<"projectCompanies">>,
) {
  // A refusal of the rule is an answer here; anything else is a fault and propagates.
  const refused = (error: unknown): null => {
    if (error instanceof ConvexError) return null;
    throw error;
  };
  if (key.expiresAt <= asOf) return false;
  if (!(await keyInForce(ctx, key).then(Boolean, refused))) return false;
  for (const [index, companyId] of key.companyIds.entries()) {
    const grant = grants
      ? grants.get(companyId)
      : await projectGrant(ctx, key.projectId, companyId);
    if (
      !grant?.active ||
      grant.accessEpoch !== key.grantEpochs[index] ||
      !grant.environments.includes(key.environment)
    )
      continue;
    for (const task of key.scopes.filter((s) => grant.scopes.includes(s)).flatMap(tasksOfScope)) {
      const access = await projectAccess(ctx, { ...key, companyId, task }).then(
        (found) => found.grant,
        refused,
      );
      if (access?.accessEpoch === key.grantEpochs[index]) return true;
    }
  }
  return false;
}
/** Roles that read the company's fiscal work in the console, and those that also change it. */
export const READ_ROLES: readonly string[] = ["owner", "admin", "operator", "viewer"];
export const WRITE_ROLES: readonly string[] = ["owner", "admin", "operator"];
/**
 * A person in the console works on the company, with no project or grant: active membership,
 * access to the company (`findCompany`: managers see all, the others by `companyGrants`) and
 * the role. Reading takes owner, admin, operator or viewer; writing, owner, admin or operator.
 * A developer reaches fiscal data only through the integrations it manages (`humanAccess`).
 * Without access to the company the answer is NOT_FOUND; with a role that cannot act,
 * SCOPE_DENIED. `proven` is what the same function already checked (`requireMembership`).
 */
export async function memberAccess(
  ctx: QueryCtx,
  scope: CompanyScope,
  write: boolean,
  proven?: Proven,
) {
  // `requireMembership` already refused an archived or closed organization, and `findCompany`
  // read the company: only the environment the deployment serves is left to check.
  const member = await requireMembership(ctx, scope.organizationId, {}, proven);
  const { membership, user } = member;
  const access = await findCompany(ctx, membership, scope.companyId);
  if (!access) return deny("NOT_FOUND");
  requirePlatformEnvironment();
  await companyServed(ctx, access.company, scope);
  if (!(write ? WRITE_ROLES : READ_ROLES).includes(membership.role)) deny("SCOPE_DENIED");
  return {
    user,
    membership,
    company: access.company,
    accessVersion: access.accessVersion,
    member,
  };
}
/**
 * People read every record of the company, but change only what the console created: a record
 * of an integration project is managed by that integration. The answer names the integration
 * so the console can say where to go. (Cancelling an NFS-e is the one exception, in
 * `requestCancellation`, and notifies only the owning project.)
 */
export async function requireConsoleRecord(
  ctx: QueryCtx,
  record: Pick<Doc<"operations">, "organizationId" | "projectId">,
) {
  const project = await ctx.db.get("projects", record.projectId);
  if (project && project.organizationId === record.organizationId && isConsoleProject(project))
    return;
  throw new ConvexError({ code: "INTEGRATION_RECORD", integration: project?.name ?? null });
}
/**
 * Where a record came from, for the console to say it before any action: "console" or the
 * integration (project) that created it. Read only after the caller checked access to the
 * record; the name is of a project of the same organization. The server still refuses writes on
 * integration records (`requireConsoleRecord`).
 */
export const recordOrigin = v.object({
  kind: v.union(v.literal("console"), v.literal("integration")),
  integration: v.union(v.string(), v.null()),
});
export type RecordOrigin = Infer<typeof recordOrigin>;
/** Compartilhe só dentro da leitura desta página, inclusive enquanto a primeira busca aguarda. */
export function originsForPage(ctx: QueryCtx) {
  const origins = new Map<string, Promise<RecordOrigin>>();
  return (row: Pick<Doc<"operations">, "organizationId" | "projectId">) => {
    const key = row.organizationId + ":" + row.projectId;
    const existing = origins.get(key);
    if (existing) return existing;
    const origin = originOf(ctx, row);
    origins.set(key, origin);
    return origin;
  };
}

export async function originOf(
  ctx: QueryCtx,
  record: Pick<Doc<"operations">, "organizationId" | "projectId">,
): Promise<RecordOrigin> {
  const project = await ctx.db.get("projects", record.projectId);
  const own = project && project.organizationId === record.organizationId ? project : null;
  if (own && isConsoleProject(own)) return { kind: "console", integration: null };
  return { kind: "integration", integration: own?.name ?? null };
}
/**
 * A person acting on a record that already has a project (an operation, an import, an
 * issuance): the console rule, whatever project created it, for reading; writing only on
 * records of the console project. A developer keeps what it had before the console stopped
 * asking for a project: records of a project it manages, under that project's grant, and
 * writes only on `webhooks:manage` work. `proven` is what the same function already checked.
 */
export async function humanAccess(ctx: QueryCtx, op: Scope, write: boolean, proven?: Proven) {
  const member = await requireMembership(ctx, op.organizationId, { outsider: "NOT_FOUND" }, proven);
  const { membership, user } = member;
  if (membership.role !== "developer") {
    const access = await memberAccess(ctx, op, write, member);
    if (write) await requireConsoleRecord(ctx, op);
    return access.user;
  }
  const { project } = await projectAccess(ctx, op);
  if (!(await findCompany(ctx, membership, op.companyId))) deny("NOT_FOUND");
  if (!canManageProject(membership, project)) deny("NOT_FOUND");
  if (write && requiredScope(op.task) !== "webhooks:manage") deny("SCOPE_DENIED");
  return user;
}
