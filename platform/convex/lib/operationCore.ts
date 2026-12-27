import { recordAudit } from "./operationalAudit";
import { armRetention } from "./operationalRetention";
import { Workpool, type WorkId } from "@convex-dev/workpool";
import { ConvexError, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { components, internal } from "../_generated/api";
import {
  backoff,
  ISSUANCE_BACKOFF_BASE_MS,
  LEASE_MS,
  type claimFields,
  type responseDiagnostic,
} from "./operationValues";
import { companyScopeAccess, projectAccess } from "./operationAccess";
import {
  CANCEL_SCOPE,
  ISSUE_SCOPE,
  cancelEventTask,
  issueTask,
  nfseCancelDocumentTask,
  nfseDocumentTask,
} from "./issuanceValues";
import { NFE_CANCEL_SCOPE, NFE_ISSUE_SCOPE } from "./nfeIssuanceValues";
import { findCompany } from "./companyAccess";
import { certificateUsable } from "./certificateAccess";
import { clockOf } from "./clock";
import { resumeRefused } from "./companyArchive";
import { releaseUsageLease } from "./usageCore";
import { isConsoleProject } from "./projectAccess";
import { isSiteCapture, releaseSourceAllowed, releaseSourceFor } from "./siteCapture";
import { operationAttention } from "./captureAttention";
import { originalId } from "./coldArchiveOrigin";
import { isCaptureKey, isCaptureProcessing, isNfseCapture } from "./captureValues";
import { isManifestTask } from "./manifestationValues";
import type { OperationSource } from "./operationSources";
import { armRecoverySweep, raiseOperationAlert, STOPPED_PAUSES } from "./operationRecovery";

export const poolLimits = { import: 4, capture: 2, webhook: 4, issuance: 2 } as const;
export const pools = {
  import: new Workpool(components.importPool, {
    maxParallelism: poolLimits.import,
    retryActionsByDefault: false,
  }),
  capture: new Workpool(components.capturePool, {
    maxParallelism: poolLimits.capture,
    retryActionsByDefault: false,
  }),
  webhook: new Workpool(components.webhookPool, {
    maxParallelism: poolLimits.webhook,
    retryActionsByDefault: false,
  }),
  issuance: new Workpool(components.issuancePool, {
    maxParallelism: poolLimits.issuance,
    retryActionsByDefault: false,
  }),
};

/**
 * Domain continuations inherit the original actor and epochs; never manufacture system access.
 * One source changes, by name: a production capture of the site started by a person continues
 * under the company's release, pinned by its version (`releaseSourceFor`, ADR 0007, §4, #418).
 * The parent still needs its own access here, so the chain always starts at a person's command
 * and is cut by withdrawing the release.
 */
export async function continueOperation(
  ctx: MutationCtx,
  parent: Doc<"operations">,
  task: Doc<"operations">["task"],
  request: string,
  nextAttemptAt = Date.now(),
  useCertificate = true,
) {
  if (!(await executionAllowed(ctx, parent))) throw new ConvexError({ code: "ACCESS_REVOKED" });
  const source = (await releaseSourceFor(ctx, parent)) ?? {
    sourceKeyId: parent.sourceKeyId,
    sourceMembershipId: parent.sourceMembershipId,
    sourceStripeConnectionId: parent.sourceStripeConnectionId,
    sourceCaptureReleaseId: parent.sourceCaptureReleaseId,
    sourceNfseCaptureReleaseId: parent.sourceNfseCaptureReleaseId,
    sourceIssuanceId: parent.sourceIssuanceId,
    sourceAccessVersion: parent.sourceAccessVersion,
  };
  return insertContinuation(ctx, parent, source, task, request, nextAttemptAt, useCertificate);
}
/**
 * Publication of what an issuance already obtained, under the issuance itself (#985): the access
 * of who asked for it may have been revoked since, and the tax authority has the note anyway.
 * Only the publication tasks run under this source (`issuanceSourceAllowed`), never a transport.
 */
export async function continueFromIssuance(
  ctx: MutationCtx,
  parent: Doc<"operations">,
  issuanceId: Id<"issuances">,
  task: Doc<"operations">["task"],
  request: string,
  nextAttemptAt: number,
) {
  return insertContinuation(
    ctx,
    parent,
    { sourceIssuanceId: issuanceId },
    task,
    request,
    nextAttemptAt,
    false,
  );
}
async function insertContinuation(
  ctx: MutationCtx,
  parent: Doc<"operations">,
  source: Partial<
    Pick<
      Doc<"operations">,
      | "sourceKeyId"
      | "sourceMembershipId"
      | "sourceStripeConnectionId"
      | "sourceCaptureReleaseId"
      | "sourceNfseCaptureReleaseId"
      | "sourceIssuanceId"
      | "sourceAccessVersion"
    >
  >,
  task: Doc<"operations">["task"],
  request: string,
  nextAttemptAt: number,
  useCertificate: boolean,
) {
  const id = await ctx.db.insert("operations", {
    organizationId: parent.organizationId,
    projectId: parent.projectId,
    companyId: parent.companyId,
    environment: parent.environment,
    ...source,
    projectEpoch: parent.projectEpoch,
    grantEpoch: parent.grantEpoch,
    ...(useCertificate && parent.certificate ? { certificate: parent.certificate } : {}),
    task,
    request,
    requestHash: parent.requestHash,
    state: "queued",
    stage: "ready",
    generation: 1,
    fence: 0,
    attempts: 0,
    maxAttempts: 6,
    recoveryAttempts: 0,
    leaseUntil: 0,
    nextAttemptAt,
    backoffMs: 0,
    jitterMs: 0,
    uncertain: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  await schedule(ctx, id);
  await auditOperation(ctx, (await ctx.db.get("operations", id))!, "continued");
  return id;
}
export type Claim = { [K in keyof typeof claimFields]: Infer<(typeof claimFields)[K]> };
const ownCode = (step: string) => (/^[A-Z0-9_]+$/.test(step) ? step : undefined);
/**
 * One step of the operation in the audit. Its `code` is the step's own, which names the step, never
 * `op.code`: callers hold the operation as it was before the step, and the reason of the step
 * before is on that step's line (#1335). A step without a code (`accepted`, `retry_requested`)
 * records none, unless the caller has one, as the end of an awareness does.
 */
export async function auditOperation(
  ctx: MutationCtx,
  op: Doc<"operations">,
  action: string,
  actor = "system",
  code = ownCode(action),
) {
  await recordAudit(ctx, {
    organizationId: op.organizationId,
    projectId: op.projectId,
    companyId: op.companyId,
    environment: op.environment,
    actor,
    action: `operation.${action}`,
    target: op._id,
    operationId: op._id,
    code,
  });
  await ctx.db.insert("operationAudit", {
    operationId: op._id,
    generation: op.generation,
    action,
    actor,
    createdAt: Date.now(),
  });
}
export async function activeClaim(ctx: MutationCtx, args: Claim) {
  const op = await ctx.db.get("operations", args.operationId);
  return op &&
    op.generation === args.generation &&
    op.fence === args.fence &&
    op.state === "running" &&
    op.leaseUntil > Date.now()
    ? op
    : null;
}
/** The source already answered and the answer is stored: what is left only writes it here. */
export const answerStored = (op: Pick<Doc<"operations">, "stage">) =>
  op.stage === "response" || op.stage === "checkpoint";
const FISCAL_WRITES: readonly string[] = [
  ISSUE_SCOPE,
  CANCEL_SCOPE,
  NFE_ISSUE_SCOPE,
  NFE_CANCEL_SCOPE,
];
/**
 * Whether what was asked for may already have happened, so that asking again could repeat it. The
 * publication of an authorized note or of its cancellation (`import` under an issuance scope), and
 * the later read of a cancellation event, only exist after the tax authority's answer. An NFS-e
 * answered 5xx, 429 or 401 waits without `uncertain`, but it was sent, and another request would
 * take another DPS number. A repeated cancellation has the same event Id, so it is left out.
 */
export async function effectPossible(ctx: QueryCtx, op: Doc<"operations">) {
  if (
    op.uncertain ||
    answerStored(op) ||
    op.task.name === cancelEventTask.name ||
    (op.task.workload === "import" && FISCAL_WRITES.includes(op.task.scope))
  )
    return true;
  if (op.task.name !== issueTask.name) return false;
  const issuance = await ctx.db
    .query("issuances")
    .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
    .unique();
  return issuance !== null && issuance.submissions > 0;
}
/**
 * Whether the operation failed with its issuance, cancellation or voiding still in processing: the
 * tax authority's outcome was never recorded, and the console says both (#1518).
 */
export async function fiscalOutcomeMissing(ctx: QueryCtx, op: Doc<"operations">) {
  if (op.state !== "failed" || !FISCAL_WRITES.includes(op.task.scope)) return false;
  for (const table of [
    "issuances",
    "issuanceCancellations",
    "nfeIssuances",
    "nfeCancellations",
    "nfeVoidings",
  ] as const) {
    const request = await ctx.db
      .query(table)
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    if (request) return request.state === "processing";
  }
  return false;
}
/**
 * An operation whose source is an issuance publishes only that issuance's XML: no project, grant,
 * key or person is read, but the organization must still be open and hot, and the deployment must
 * serve the environment for the company (`companyScopeAccess`).
 */
async function issuanceSourceAllowed(
  ctx: QueryCtx,
  op: Doc<"operations">,
  issuanceId: Id<"issuances">,
) {
  if (![nfseDocumentTask.name, nfseCancelDocumentTask.name].some((name) => name === op.task.name))
    return false;
  await companyScopeAccess(ctx, op);
  const issuance = await ctx.db.get("issuances", issuanceId);
  return (
    !!issuance &&
    issuance.organizationId === op.organizationId &&
    issuance.companyId === op.companyId &&
    issuance.environment === op.environment &&
    (issuance.state === "authorized" || issuance.state === "cancelled")
  );
}
/** The operation has no attempt left to call its executor; a stored answer needs none. */
export const attemptsExhausted = (op: Doc<"operations">) =>
  op.attempts >= op.maxAttempts && !answerStored(op);
function spentCode(op: Doc<"operations">) {
  if ((op.recoveryAttempts ?? 0) >= 12) return "RECOVERY_BUDGET_EXHAUSTED";
  if (op.uncertain) return op.task.reconciler ? null : "RECONCILIATION_REQUIRED";
  return attemptsExhausted(op) ? "ATTEMPTS_EXHAUSTED" : null;
}
/** What keeps a paused operation from ever resuming, besides access (`resumeDenial`). */
export const resumptionSpent = (op: Doc<"operations">) => spentCode(op) !== null;
/**
 * Why resuming a paused operation is refused, or null when it passes: the rule `controlOperation`
 * applies, and the panel asks before offering to resume, on the import screen (#1519) and on
 * Operação e suporte (`observability.operation`, #1517).
 */
export async function resumeDenial(ctx: QueryCtx, op: Doc<"operations">) {
  if (op.state !== "paused") return "OPERATION_CONFLICT";
  if (!(await executionAllowed(ctx, op))) return "ACCESS_REVOKED";
  if (resumeRefused(op, (await ctx.db.get("companies", op.companyId))!)) return "COMPANY_ARCHIVED";
  return spentCode(op);
}
/**
 * A query has no clock (`clockOf`): there the A1's validity counts once `certificates.expire`
 * persisted its end, and a key past `expiresAt` still reads as allowed until it is revoked.
 */
export async function executionAllowed(ctx: QueryCtx, op: Doc<"operations">) {
  const now = clockOf(ctx);
  // An issuance whose answer is stored sends nothing more, so its A1 may have expired or been
  // replaced meanwhile: the tax authority already has the note, which must get its document (#1066).
  const usesCertificate = !(op.task.workload === "issuance" && answerStored(op));
  if (usesCertificate && op.certificate && !(await certificateUsable(ctx, op, op.certificate, now)))
    return false;
  try {
    if (op.sourceIssuanceId) return await issuanceSourceAllowed(ctx, op, op.sourceIssuanceId);
    const { project, grant } = await projectAccess(ctx, op);
    // A re-grant does not resurrect an accepted operation from a revoked epoch.
    if (project.accessEpoch !== op.projectEpoch || grant.accessEpoch !== op.grantEpoch)
      return false;
    // Only continuations of a console capture carry the release as their source.
    if (op.sourceCaptureReleaseId || op.sourceNfseCaptureReleaseId)
      return isConsoleProject(project) && (await releaseSourceAllowed(ctx, op));
    if (op.sourceMembershipId) {
      const membership = await ctx.db.get("memberships", op.sourceMembershipId);
      if (
        !membership ||
        membership.organizationId !== op.organizationId ||
        !["owner", "admin", "operator"].includes(membership.role)
      )
        return false;
      const access = await findCompany(ctx, membership, op.companyId);
      return !!access && access.accessVersion === op.sourceAccessVersion;
    }
    if (op.sourceStripeConnectionId) {
      const connection = await ctx.db.get("stripeConnections", op.sourceStripeConnectionId);
      return (
        !!connection &&
        (!op.stripeNifGrant ||
          Object.values(connection.nifGrants ?? {}).includes(op.stripeNifGrant)) &&
        connection.active &&
        connection.projectId === op.projectId &&
        connection.companyId === op.companyId &&
        connection.environment === op.environment &&
        connection.projectEpoch === op.projectEpoch &&
        connection.grantEpoch === op.grantEpoch
      );
    }
    if (!op.sourceKeyId) return false;
    const key = await ctx.db.get("apiKeys", op.sourceKeyId);
    return !!key && key.revokedAt === null && (now === null || key.expiresAt > now);
  } catch (error) {
    const data: unknown = error instanceof ConvexError ? error.data : null;
    if (data && typeof data === "object" && "code" in data && data.code === "NOT_FOUND")
      return false;
    throw error;
  }
}
export async function schedule(ctx: MutationCtx, id: Id<"operations">) {
  const op = (await ctx.db.get("operations", id))!;
  const recoveryAt = op.nextAttemptAt + LEASE_MS;
  // Workpool buckets runAt into time segments. The scheduler opens the exact
  // domain window before enqueueing, so an early bucket cannot consume a job.
  if (op.nextAttemptAt > Date.now()) {
    await ctx.db.patch("operations", id, { workId: undefined, recoveryAt });
    await ctx.scheduler.runAt(op.nextAttemptAt, internal.operations.dispatch, {
      operationId: id,
      generation: op.generation,
    });
  } else {
    const workId: WorkId = await pools[op.task.workload].enqueueAction(
      ctx,
      internal.operationWorker.run,
      { operationId: id, generation: op.generation },
      {
        retry: false,
        onComplete: internal.operations.onComplete,
        context: { operationId: id, generation: op.generation },
      },
    );
    await ctx.db.patch("operations", id, { workId, recoveryAt });
  }
  await ctx.scheduler.runAt(recoveryAt, internal.operations.recoverOne, { operationId: id });
  // The backstop of this watchdog (#667): the deployment's sweep, armed while none is scheduled.
  await armRecoverySweep(ctx);
}
type Diagnostic = Infer<typeof responseDiagnostic>;
/** Bounded copy: media type, at most 20 key names of 64 characters and 10 codes of 8. */
function boundedDiagnostic(diagnostic: Diagnostic): Diagnostic {
  return {
    httpStatus: diagnostic.httpStatus,
    contentType: diagnostic.contentType?.slice(0, 128) ?? null,
    body: diagnostic.body.slice(0, 16),
    keys: diagnostic.keys.slice(0, 20).map((key) => key.slice(0, 64)),
    ...(diagnostic.codes ? { codes: diagnostic.codes.slice(0, 10).map((c) => c.slice(0, 8)) } : {}),
    ...(diagnostic.xmlError ? { xmlError: diagnostic.xmlError } : {}),
  };
}
export async function finishAttempt(
  ctx: MutationCtx,
  op: Doc<"operations">,
  code: string,
  diagnostic?: Diagnostic,
) {
  // Pauses asked by a person or a withdrawn release are decisions, not source failures.
  if (
    (await closeAttempt(ctx, op, code, diagnostic)) &&
    !["SUCCEEDED", "ACCESS_REVOKED", ...DECIDED_PAUSES].includes(code)
  )
    await recordSourceFailure(ctx, op, code);
}
/** The attempt row of the claim `op` carries (generation + fence). */
function claimAttempt(ctx: MutationCtx, op: Doc<"operations">) {
  return ctx.db
    .query("operationAttempts")
    .withIndex("by_operationId_and_generation_and_fence", (q) =>
      q.eq("operationId", op._id).eq("generation", op.generation).eq("fence", op.fence),
    )
    .unique();
}
/**
 * A request of the running attempt may have reached the source: the vault closed a use of the
 * certificate for it (`certificateUse.complete`), whether the request answered or failed. From
 * here the attempt only records its outcome or is recovered as uncertain; `abandonBeforeEffect`
 * refuses it.
 */
export async function markEffectSent(ctx: MutationCtx, op: Doc<"operations">) {
  if (op.state !== "running") throw new Error(`markEffectSent: operation is ${op.state}`);
  const attempt = await claimAttempt(ctx, op);
  if (attempt && attempt.effectAt === undefined)
    await ctx.db.patch("operationAttempts", attempt._id, { effectAt: Date.now() });
}
/** Closes the open attempt row with `code`; true when this call closed it. */
async function closeAttempt(
  ctx: MutationCtx,
  op: Doc<"operations">,
  code: string,
  diagnostic?: Diagnostic,
) {
  await releaseUsageLease(ctx, op.organizationId, String(op._id));
  const attempt = await claimAttempt(ctx, op);
  if (attempt && attempt.finishedAt === undefined) {
    await ctx.db.patch("operationAttempts", attempt._id, {
      finishedAt: Date.now(),
      code,
      ...(diagnostic ? { diagnostic: boundedDiagnostic(diagnostic) } : {}),
    });
    return true;
  }
  return false;
}
/** Shortest wait, so an adapter that keeps answering "wait" never spins the worker. */
const MIN_WAIT_MS = 1000;
/**
 * The attempt sent nothing and must wait until `notBefore` (#421): the source window
 * (`SOURCE_COOLDOWN`) or a gate before the source, like the hourly ceiling of the site. The
 * attempt row keeps the code for the history, but a wait is not a failure: no
 * `operationalFailures` row, no recovery spent, and the attempt the claim counted is given back,
 * so no wait, however long or repeated, exhausts the operation. Uncertainty is kept as it was.
 * The NFS-e capture also waits here after the ADN answered that it cannot serve now (429, 5xx):
 * its query only reads, and `nfseCaptureProcessing.postponed` recorded the failure.
 *
 * `notBefore` null: no instant ends the wait, only another operation does (#1358). The operation
 * stops in `paused` under the same terms, and the domain calls this again with an instant to put
 * it back in the queue.
 */
export async function waitOperation(
  ctx: MutationCtx,
  op: Doc<"operations">,
  code: string,
  notBefore: number | null,
) {
  await closeAttempt(ctx, op, code);
  await ctx.db.patch("operations", op._id, {
    state: notBefore === null ? "paused" : op.uncertain ? "reconciling" : "retry_wait",
    generation: op.generation + 1,
    stage: "ready",
    leaseUntil: 0,
    // A running attempt here began an effect (`recordOutcome` needs `calling`), and the claim
    // counted it; an operation leaving its stop already had it back.
    attempts: Math.max(0, op.attempts - Number(op.state === "running")),
    ...(notBefore === null
      ? { recoveryAt: undefined }
      : { nextAttemptAt: Math.max(notBefore, Date.now() + MIN_WAIT_MS) }),
    code,
    updatedAt: Date.now(),
  });
  await auditOperation(ctx, op, code);
  if (notBefore !== null) await schedule(ctx, op._id);
}
/**
 * A failure of the external source for the monitors (`source` metric), kept 7 days. Also used
 * when the operation itself succeeded but the source refused, like the 656 of the distribution.
 */
export async function recordSourceFailure(ctx: MutationCtx, op: Doc<"operations">, code: string) {
  // A stream query reads its stream's service (#542); a key recovery is always NF-e.
  const stream =
    op.task.name === "connections.sync"
      ? await ctx.db.get(
          "captureStreams",
          (JSON.parse(op.request) as { streamId: Id<"captureStreams"> }).streamId,
        )
      : null;
  const source: OperationSource =
    stream?.service === "cte-distribution"
      ? "cte-distribution"
      : op.task.name === "connections.sync" || isCaptureKey(op.task)
        ? "nfe-distribution"
        : isNfseCapture(op.task)
          ? "nfse-distribution"
          : op.task.name === "registry.lookup"
            ? "opencnpj"
            : op.task.workload === "issuance"
              ? "nfse-issuance"
              : op.task.workload === "import"
                ? "xml-processing"
                : "other";
  await ctx.db.insert("operationalFailures", {
    organizationId: op.organizationId,
    projectId: op.projectId,
    companyId: op.companyId,
    environment: op.environment,
    operationId: op._id,
    source,
    code: /^[A-Z0-9_]{1,80}$/.test(code) ? code : "TASK_FAILED",
    createdAt: Date.now(),
    expiresAt: Date.now() + 7 * 86_400_000,
  });
  await armRetention(ctx, op.organizationId, Date.now() + 7 * 86_400_000);
}
/** Pauses decided by a person, the release or the archiving of the company: the stream says paused, never attention. */
const DECIDED_PAUSES = ["PAUSED_BY_USER", "CAPTURE_RELEASE_WITHDRAWN", "COMPANY_ARCHIVED"];
export async function pauseOperation(
  ctx: MutationCtx,
  op: Doc<"operations">,
  code: string,
  actor = "system",
  /** The Freecorps cut as read with `code`, when that was another transaction (`captureAttention`). */
  cut?: boolean,
) {
  // An awareness never stays paused nor uncertain (#590): what its sends left unknown lives on the
  // row, and a person asks again with a new operation.
  if (isManifestTask(op.task)) return endManifestOperation(ctx, op, "failed", code, actor);
  await finishAttempt(ctx, op, code);
  await ctx.db.patch("operations", op._id, {
    state: "paused",
    generation: op.generation + 1,
    leaseUntil: 0,
    recoveryAt: undefined,
    uncertain: op.uncertain || op.stage === "calling",
    code,
    updatedAt: Date.now(),
  });
  if (op.workId) await pools[op.task.workload].cancel(ctx, op.workId as WorkId);
  await auditOperation(ctx, op, code, actor);
  // Any other pause of a production capture on the site stops the queries, so the stream goes
  // to attention with the code and `connection.attention_required`, once (#418).
  if (isSiteCapture(op) && !DECIDED_PAUSES.includes(code))
    await operationAttention(ctx, op, code, cut);
  // A pause where the protocol gave up waits for a person: Freecorps is told once per pause
  // (#667). The site's capture already alerts through the stream's attention.
  else if ((STOPPED_PAUSES as readonly string[]).includes(code))
    await raiseOperationAlert(ctx, op, "operation_paused", code);
}
/**
 * Ends an awareness operation (`manifestTask`, #590) in any live state, also while its attempt runs:
 * the attempt and its usage lease close, the generation moves, so nothing that attempt still
 * records finds its claim, and no recovery date nor uncertainty is left behind. It ends the
 * operation, never the fate of a send, which stays on `nfeManifestationSends` whatever `code` says.
 * An operation already ended is left as it is.
 */
export async function endManifestOperation(
  ctx: MutationCtx,
  op: Doc<"operations">,
  state: "succeeded" | "failed",
  code: string,
  actor = "system",
) {
  if (!isManifestTask(op.task)) throw new Error(`endManifestOperation: ${op.task.name}`);
  if (op.state === "succeeded" || op.state === "failed") return;
  await closeAttempt(ctx, op, code);
  await ctx.db.patch("operations", op._id, {
    state,
    generation: op.generation + 1,
    leaseUntil: 0,
    recoveryAt: undefined,
    uncertain: false,
    code,
    updatedAt: Date.now(),
  });
  if (op.workId) await pools[op.task.workload].cancel(ctx, op.workId as WorkId);
  await auditOperation(ctx, op, state === "succeeded" ? "succeeded" : code, actor, code);
}
/**
 * Ends a paused operation by a person's decision about its domain (the release of a held NF-e
 * event, #919): `failed` with the decision's code, the generation moved so nothing scheduled
 * finds its claim, and no uncertainty left, since the decision closed it. The attempts and their
 * codes stay as they were; the caller writes the domain's side in the same transaction.
 */
export async function endPausedOperation(
  ctx: MutationCtx,
  op: Doc<"operations">,
  code: string,
  actor: string,
) {
  if (op.state !== "paused") throw new Error(`endPausedOperation: operation is ${op.state}`);
  await ctx.db.patch("operations", op._id, {
    state: "failed",
    generation: op.generation + 1,
    leaseUntil: 0,
    recoveryAt: undefined,
    uncertain: false,
    code,
    updatedAt: Date.now(),
  });
  await auditOperation(ctx, op, code, actor);
}
/**
 * Pause of an attempt that the caller proves sent nothing: a gate, the usage limit, the vault or
 * a lost access refused it after `beginEffect` and before the request. The stage goes back to
 * `ready` first, since `pauseOperation` reads `calling` as an effect that may have left; the
 * operation keeps the uncertainty it already had, or `uncertain` when an earlier send of the same
 * operation may have reached the source. Only a running attempt before its response may rewind:
 * `response` and `checkpoint` hold a result that a rewind would lose. Nor one whose certificate
 * use was completed (`markEffectSent`): its request may have left, whatever the caller believes.
 */
export async function abandonBeforeEffect(
  ctx: MutationCtx,
  op: Doc<"operations">,
  code: string,
  options: { actor?: string; cut?: boolean; uncertain?: boolean } = {},
) {
  if (op.state !== "running" || (op.stage !== "ready" && op.stage !== "calling"))
    throw new Error(`abandonBeforeEffect: ${op.state}/${op.stage} is past the effect`);
  if ((await claimAttempt(ctx, op))?.effectAt !== undefined)
    throw new Error("abandonBeforeEffect: a request of this attempt may have left");
  if (op.stage !== "ready") await ctx.db.patch("operations", op._id, { stage: "ready" });
  await pauseOperation(
    ctx,
    { ...op, stage: "ready", uncertain: op.uncertain || !!options.uncertain },
    code,
    options.actor,
    options.cut,
  );
}
/** Fields a domain keeps on its operation; the protocol's own (state, stage, fences) stay out. */
type OperationDomainFields = Pick<
  Doc<"operations">,
  "usageCaptureKey" | "captureReservation" | "refusalSweep"
>;
/**
 * Writes the domain's progress on a running attempt, in the transaction that holds its claim.
 * `undefined` removes a field. Returns the operation as written, for the protocol calls that follow.
 */
export async function patchOperationDomain(
  ctx: MutationCtx,
  op: Doc<"operations">,
  fields: { [K in keyof OperationDomainFields]?: OperationDomainFields[K] | undefined },
): Promise<Doc<"operations">> {
  if (op.state !== "running") throw new Error(`patchOperationDomain: operation is ${op.state}`);
  await ctx.db.patch("operations", op._id, fields);
  return { ...op, ...fields };
}
/** The response limit of `recordOutcome`, also for a result the domain rewrites. */
export const RESPONSE_LIMIT_BYTES = 32_768;
/**
 * Rewrites the operation's result with the domain's DTO: in the checkpoint (`stage: "response"`,
 * still under the fence of `operations.checkpoint`) or once succeeded, as `onSucceeded` does in the
 * transaction that wrote `succeeded`. Nowhere else: an attempt that has not answered has no result
 * to rewrite.
 */
export async function setResult(ctx: MutationCtx, op: Doc<"operations">, response: string) {
  const inCheckpoint = op.state === "running" && op.stage === "response";
  if (!inCheckpoint && op.state !== "succeeded")
    throw new Error(`setResult: ${op.state}/${op.stage} has no result to write`);
  if (new TextEncoder().encode(response).length > RESPONSE_LIMIT_BYTES)
    throw new Error("setResult: response over the limit");
  await ctx.db.patch("operations", op._id, { response });
}
export async function retryOperation(
  ctx: MutationCtx,
  op: Doc<"operations">,
  uncertain: boolean,
  code: string,
  notBefore = 0,
  diagnostic?: Diagnostic,
) {
  await finishAttempt(ctx, op, code, diagnostic);
  const resume = op.stage === "response" || op.stage === "checkpoint";
  if ((op.recoveryAttempts ?? 0) >= 12) {
    await pauseOperation(ctx, op, "RECOVERY_BUDGET_EXHAUSTED");
    return;
  }
  if (!resume && (op.attempts >= op.maxAttempts || (uncertain && !op.task.reconciler))) {
    await pauseOperation(ctx, op, uncertain ? "RECONCILIATION_REQUIRED" : "ATTEMPTS_EXHAUSTED");
    return;
  }
  const delay = backoff(
    op.attempts,
    op.task.workload === "issuance" ? ISSUANCE_BACKOFF_BASE_MS : undefined,
  );
  await ctx.db.patch("operations", op._id, {
    state: uncertain ? "reconciling" : "retry_wait",
    generation: op.generation + 1,
    recoveryAttempts: (op.recoveryAttempts ?? 0) + 1,
    stage: resume ? op.stage : "ready",
    uncertain,
    leaseUntil: 0,
    ...delay,
    nextAttemptAt: Math.max(
      op.nextAttemptAt,
      notBefore,
      Date.now() + delay.backoffMs + delay.jitterMs,
    ),
    code,
    updatedAt: Date.now(),
  });
  await auditOperation(ctx, op, code);
  await schedule(ctx, op._id);
  // A captured document leaves its pause: the events that stopped for it wait for it again (#1358).
  if (op.state === "paused" && isCaptureProcessing(op.task))
    await ctx.scheduler.runAfter(0, internal.importProcessing.resumeEvents, {
      operationId: op._id,
      cursor: null,
    });
}
export function summary(op: Doc<"operations">) {
  return {
    id: String(op._id),
    ...originalId(op),
    state: op.state,
    generation: op.generation,
    attempts: op.attempts,
    nextAttemptAt: ["queued", "retry_wait", "reconciling"].includes(op.state)
      ? op.nextAttemptAt
      : null,
    code: op.code ?? null,
    result: op.state === "succeeded" ? (op.response ?? null) : null,
    uncertain: op.uncertain,
  };
}
