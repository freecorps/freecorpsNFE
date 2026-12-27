import { denyIdempotencyKey } from "./lib/publicErrors";
import { v, type Infer } from "convex/values";
import { commitCapacity, releaseCapacity } from "./lib/capacityCore";
import { makeFunctionReference } from "convex/server";
import { vOnCompleteArgs, type WorkId } from "@convex-dev/workpool";
import { internalMutation, query, mutation } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { certificatePin } from "./lib/certificateValues";
import { certificateUsable } from "./lib/certificateAccess";
import schema from "./schema";
import { requireActivePlan, rateUsage, acquireUsageLease, recordUsage } from "./lib/usageCore";
import { releaseBatchNotes, releasePendingNote, scheduleImportCompletion } from "./lib/importCore";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { deny, requireUser } from "./lib/organizationAccess";
import { keyAccess, humanAccess, memberAccess, projectAccess } from "./lib/operationAccess";
import { isConsoleProject } from "./lib/projectAccess";
import { connectionAccess } from "./lib/stripeAccess";
import {
  taskSpec,
  scopeFields,
  canonicalRequest,
  MAX_ATTEMPTS,
  LEASE_MS,
  RECOVERY_BATCH,
  claimFields,
  outcome,
  operationSummary,
} from "./lib/operationValues";
import {
  activeClaim,
  auditOperation,
  executionAllowed,
  finishAttempt,
  pauseOperation,
  pools,
  RESPONSE_LIMIT_BYTES,
  retryOperation,
  schedule,
  summary,
  waitOperation,
} from "./lib/operationCore";
import {
  OPERATION_STALL_GRACE,
  RECOVERY_SWEEP_CONTINUE,
  RECOVERY_SWEEP_INTERVAL,
  raiseOperationAlert,
  recoverySweepRow,
} from "./lib/operationRecovery";
import { isSiteCaptureQuery, siteCapturePin } from "./lib/siteCapture";
import { isCaptureProcessing } from "./lib/captureValues";
import { DOCUMENT_PAUSED, isCapturedReprocess } from "./lib/importValues";
import { isManifestTask } from "./lib/manifestationValues";
import { admittedWhenArchived, refuseArchived, resumeRefused } from "./lib/companyArchive";
import { manifestManager, reservesCheck } from "./lib/manifestation";
// Usage keys use the operation's first ID (ADR 0009, §5, item 5): the same after a rehydration.
import { firstId } from "./lib/coldArchiveOrigin";
import { requireTermsOfUse } from "./lib/termsOfUse";
import { redactedError } from "./lib/chainGuard";
import { deploymentSwitches } from "./environment";

/** Internal ingress for domain mutations. Task references and the request are constructed by the server. */
export const reserve = internalMutation({
  args: {
    certificate: v.optional(certificatePin),
    ...scopeFields,
    keyHash: v.optional(v.string()),
    /** A Stripe connection (ADR 0006) asking under its project's grant, never with a key. */
    connectionId: v.optional(v.id("stripeConnections")),
    stripeNifGrant: v.optional(v.string()),
    key: v.string(),
    request: v.string(),
    // Domain ingress may pin a mutable resource for execution while retaining the caller's stable request identity.
    idempotencyRequest: v.optional(v.string()),
    task: taskSpec,
  },
  returns: v.object({ operationId: v.id("operations"), reused: v.boolean() }),
  handler: async (ctx, args) => {
    // The processing of a stored capture document exists only as a continuation of the query that
    // received it (`captureProcessing.checkpoint`); no caller reserves one.
    if ((args.keyHash && args.connectionId) || isCaptureProcessing(args.task))
      deny("INVALID_REQUEST");
    // The awareness is asked by a person in the console, never by an integration (#590).
    if (isManifestTask(args.task) && (args.keyHash || args.connectionId)) deny("INVALID_REQUEST");
    // So is the reprocessing of a captured document, whose purpose opens production (#962).
    if (isCapturedReprocess(args.task) && (args.keyHash || args.connectionId))
      deny("INVALID_REQUEST");
    const key = args.keyHash ? await keyAccess(ctx, args.keyHash, args) : null;
    const connection = args.connectionId
      ? await connectionAccess(ctx, args.connectionId, args)
      : null;
    let human:
      | {
          sourceMembershipId: import("./_generated/dataModel").Id<"memberships">;
          sourceAccessVersion: string;
        }
      | undefined;
    if (!key && !connection) {
      const { membership, accessVersion } = await memberAccess(ctx, args, true);
      human = { sourceMembershipId: membership._id, sourceAccessVersion: accessVersion };
    }
    if (!/^[\x21-\x7e]{1,128}$/.test(args.key)) denyIdempotencyKey(args.key);
    if (!/^[a-z][a-z0-9_.-]{0,79}$/.test(args.task.name)) deny("INVALID_REQUEST");
    let request: string, identity: string;
    try {
      request = canonicalRequest(args.request);
      const requestIdentity = canonicalRequest(args.idempotencyRequest ?? request);
      // Environment/company belong to request identity, while the reservation namespace is
      // deliberately stable across environments. Inside the `try`: an identity that passes the
      // 32 KiB limit alone can exceed it here, and that is the caller's request, not an
      // unavailable service (#314).
      identity = canonicalRequest(
        JSON.stringify({
          request: JSON.parse(requestIdentity) as unknown,
          environment: args.environment,
          companyId: args.companyId,
        }),
      );
    } catch {
      return deny("INVALID_REQUEST");
    }
    const requestHash = await hashApiKey(identity);
    // People act only through the console project, also when an earlier request is reused.
    if (!key && !connection) {
      const target = await ctx.db.get("projects", args.projectId);
      if (!target || target.organizationId !== args.organizationId || !isConsoleProject(target))
        return deny("NOT_FOUND");
    }
    const record = await ctx.db
      .query("idempotencyRecords")
      .withIndex("by_organizationId_and_projectId_and_name_and_key", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("projectId", args.projectId)
          .eq("name", args.task.name)
          .eq("key", args.key),
      )
      .unique();
    if (record) {
      const existing = (await ctx.db.get("operations", record.operationId))!;
      if (args.keyHash) await keyAccess(ctx, args.keyHash, existing);
      else if (args.connectionId) await connectionAccess(ctx, args.connectionId, existing);
      else await humanAccess(ctx, existing, true);
      if (record.requestHash !== requestHash) deny("IDEMPOTENCY_CONFLICT");
      return { operationId: record.operationId, reused: true };
    }
    const { project, grant } = await projectAccess(ctx, args);
    // Confirming an upload already reserved its commercial units. New commands require an active plan.
    // Checking an awareness of unknown result finishes a command already accepted (#590).
    const checking = isManifestTask(args.task) && (await reservesCheck(ctx, args));
    // Read here, the company conflicts with an archiving in the same instant: either the operation
    // was accepted before it and finishes, or it is refused (#1040).
    if (!checking && !admittedWhenArchived(args.task))
      refuseArchived((await ctx.db.get("companies", args.companyId))!);
    if (args.task.name !== "documents.import" && !checking)
      await requireActivePlan(ctx, args.organizationId);
    // Past the effect of new terms of use, an organization that has not accepted them creates no
    // new command (#586). The upload was admitted under them, and the cancellation of a note
    // already issued stays possible.
    if (args.task.name !== "documents.import" && args.task.name !== "documents.cancel" && !checking)
      await requireTermsOfUse(ctx, args.organizationId);
    await rateUsage(ctx, args.organizationId, key?._id);
    const now = Date.now();
    if (args.certificate && !(await certificateUsable(ctx, args, args.certificate, now)))
      return deny("CERTIFICATE_UNAVAILABLE");
    const operationId = await ctx.db.insert("operations", {
      ...(args.certificate ? { certificate: args.certificate } : {}),
      organizationId: args.organizationId,
      projectId: args.projectId,
      companyId: args.companyId,
      environment: args.environment,
      task: args.task,
      request,
      requestHash,
      ...(key
        ? { sourceKeyId: key._id }
        : connection
          ? { sourceStripeConnectionId: connection._id, stripeNifGrant: args.stripeNifGrant }
          : human!),
      projectEpoch: project.accessEpoch,
      grantEpoch: grant.accessEpoch,
      state: "queued",
      stage: "ready",
      generation: 1,
      fence: 0,
      attempts: 0,
      maxAttempts: MAX_ATTEMPTS,
      recoveryAttempts: 0,
      leaseUntil: 0,
      nextAttemptAt: now,
      backoffMs: 0,
      jitterMs: 0,
      uncertain: false,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("idempotencyRecords", {
      organizationId: args.organizationId,
      projectId: args.projectId,
      name: args.task.name,
      key: args.key,
      requestHash,
      operationId,
    });
    await schedule(ctx, operationId);
    await auditOperation(
      ctx,
      (await ctx.db.get("operations", operationId))!,
      "accepted",
      key
        ? `key:${key._id}`
        : connection
          ? `stripe:${connection._id}`
          : `membership:${human!.sourceMembershipId}`,
    );
    return { operationId, reused: false };
  },
});
export const dispatch = internalMutation({
  args: { operationId: v.id("operations"), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = await ctx.db.get("operations", args.operationId);
    if (
      op &&
      op.generation === args.generation &&
      !op.workId &&
      ["queued", "retry_wait", "reconciling"].includes(op.state)
    )
      await schedule(ctx, op._id);
    return null;
  },
});
export const claim = internalMutation({
  args: { operationId: v.id("operations"), generation: v.number() },
  returns: v.union(schema.doc("operations"), v.null()),
  handler: async (ctx, args) => {
    let op = await ctx.db.get("operations", args.operationId);
    if (
      !op ||
      op.generation !== args.generation ||
      !["queued", "retry_wait", "reconciling"].includes(op.state) ||
      op.nextAttemptAt > Date.now()
    )
      return null;
    // A production capture of the site queries with the company's A1 of now (#418): the attempt
    // pins it here, so a renewal between two queries goes on by itself. Without a usable A1 of
    // the company's own, the operation pauses and the stream goes to attention; a lost access
    // still reads as ACCESS_REVOKED.
    // A key recovery (#548) pins the same way; its pause never touches the stream. So does an
    // awareness in production (#590), whose pause ends the operation.
    if (isSiteCaptureQuery(op) || (isManifestTask(op.task) && op.environment === "production")) {
      const pin = await siteCapturePin(ctx, op);
      if (!pin) {
        const access = await executionAllowed(ctx, { ...op, certificate: undefined });
        await pauseOperation(ctx, op, access ? "CERTIFICATE_UNAVAILABLE" : "ACCESS_REVOKED");
        return null;
      }
      if (pin.id !== op.certificate?.id || pin.version !== op.certificate.version) {
        await ctx.db.patch("operations", op._id, { certificate: pin });
        op = { ...op, certificate: pin };
        await auditOperation(ctx, op, "certificate_current");
      }
    }
    if (!(await executionAllowed(ctx, op))) {
      await pauseOperation(ctx, op, "ACCESS_REVOKED");
      return null;
    }
    const resume = op.stage === "response" || op.stage === "checkpoint";
    if (!resume && op.attempts >= op.maxAttempts) {
      await pauseOperation(ctx, op, "ATTEMPTS_EXHAUSTED");
      return null;
    }
    const fence = op.fence + 1,
      leaseUntil = Date.now() + LEASE_MS;
    if (!(await acquireUsageLease(ctx, op.organizationId, String(op._id), leaseUntil))) {
      await ctx.db.patch("operations", op._id, {
        workId: undefined,
        nextAttemptAt: Date.now() + 1000,
      });
      await schedule(ctx, op._id);
      return null;
    }
    await recordUsage(
      ctx,
      op.organizationId,
      op.environment,
      "attempts",
      `operation:${firstId(op)}:${op.generation}:${fence}`,
      1,
      true,
    );
    await ctx.db.patch("operations", op._id, {
      state: "running",
      fence,
      leaseUntil,
      recoveryAt: leaseUntil,
      attempts: op.attempts + Number(!resume),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("operationAttempts", {
      operationId: op._id,
      generation: op.generation,
      fence,
      mode: resume ? "resume" : op.uncertain ? "reconcile" : "execute",
      startedAt: Date.now(),
    });
    await ctx.scheduler.runAt(leaseUntil, internal.operations.recoverOne, { operationId: op._id });
    return ctx.db.get("operations", op._id);
  },
});
export const beginEffect = internalMutation({
  args: claimFields,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || op.stage !== "ready") return false;
    if (!(await executionAllowed(ctx, op))) {
      await pauseOperation(ctx, op, "ACCESS_REVOKED");
      return false;
    }
    await ctx.db.patch("operations", op._id, { stage: "calling" });
    return true;
  },
});
export const recordOutcome = internalMutation({
  args: { ...claimFields, outcome },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || op.stage !== "calling") return false;
    // A success is checked as the stored answer it becomes: the A1 it needed was already used.
    const settled = args.outcome.kind === "success" ? { ...op, stage: "response" as const } : op;
    if (!(await executionAllowed(ctx, settled))) {
      await pauseOperation(ctx, op, "ACCESS_REVOKED");
      return false;
    }
    const result = args.outcome;
    if (result.kind === "success") {
      if (new TextEncoder().encode(result.response).length > RESPONSE_LIMIT_BYTES) {
        await retryOperation(ctx, op, true, "RESPONSE_TOO_LARGE");
        return false;
      }
      await ctx.db.patch("operations", op._id, {
        response: result.response,
        stage: "response",
        uncertain: false,
        code: undefined,
      });
      return true;
    }
    const code = /^[A-Z0-9_]{1,80}$/.test(result.code) ? result.code : "TASK_FAILED";
    if (result.kind === "wait") {
      if (!Number.isSafeInteger(result.notBefore) || result.notBefore < 0)
        deny("INVALID_RETRY_TIME");
      await waitOperation(ctx, op, code, result.notBefore);
    } else if (result.kind === "definitive") {
      if (op.task.workload === "capture" && op.usageCaptureKey)
        await commitCapacity(
          ctx,
          op.organizationId,
          "filesBytes",
          `capture:${op.usageCaptureKey}`,
          0,
        );
      if (op.task.workload === "issuance")
        await releaseCapacity(ctx, op.organizationId, "filesBytes", `issuance:${op._id}`);
      await finishAttempt(ctx, op, code);
      await ctx.db.patch("operations", op._id, {
        state: "failed",
        recoveryAt: undefined,
        leaseUntil: 0,
        code,
        uncertain: false,
      });
      await auditOperation(ctx, op, code);
      const file = await ctx.db
        .query("importFiles")
        .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
        .unique();
      // A processing that failed publishes no note: the notes its NFS-e batch held end, and the
      // file's provisional one too. A reprocessing names no file here, only its batch notes.
      if (op.task.workload === "import") await releaseBatchNotes(ctx, op.organizationId, op._id);
      if (file) {
        await releasePendingNote(ctx, op.organizationId, file._id);
        await scheduleImportCompletion(ctx, file.importId);
      }
    } else {
      const notBefore = result.notBefore;
      if (notBefore !== undefined && (!Number.isSafeInteger(notBefore) || notBefore < 0))
        deny("INVALID_RETRY_TIME");
      // A transient outcome is a trusted adapter's assertion that retry cannot duplicate an external effect.
      if (result.kind === "absent" && !op.uncertain) deny("INVALID_RECONCILIATION");
      // Absence is only an observation: an older remote request may still commit.
      // Reconciliation never grants permission to repeat the original effect.
      await retryOperation(
        ctx,
        op,
        result.kind === "uncertain" || op.uncertain,
        code,
        notBefore,
        result.kind === "uncertain" ? result.diagnostic : undefined,
      );
    }
    return false;
  },
});
export const checkpoint = internalMutation({
  args: claimFields,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || op.stage !== "response") return false;
    if (!(await executionAllowed(ctx, op))) {
      await pauseOperation(ctx, op, "ACCESS_REVOKED");
      return false;
    }
    // Domain writes and the checkpoint commit in the same transaction under the current fence.
    if (op.task.checkpoint)
      await ctx.runMutation(
        makeFunctionReference<"mutation", { operationId: typeof op._id; response: string }, null>(
          op.task.checkpoint,
        ),
        {
          operationId: op._id,
          response: op.response!,
        },
      );
    await ctx.db.patch("operations", op._id, { stage: "checkpoint" });
    return true;
  },
});
export const publish = internalMutation({
  args: claimFields,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const op = await activeClaim(ctx, args);
    if (!op || op.stage !== "checkpoint") return false;
    // Publication is a final effect of its own (the import's document, the capture's
    // continuation): the authority is read again here, with or without a certificate.
    if (!(await executionAllowed(ctx, op))) {
      await pauseOperation(ctx, op, "ACCESS_REVOKED");
      return false;
    }
    for (const kind of ["result", "usage"] as const) {
      const existing = await ctx.db
        .query("operationReceipts")
        .withIndex("by_operationId_and_kind", (q) => q.eq("operationId", op._id).eq("kind", kind))
        .unique();
      if (!existing)
        await ctx.db.insert("operationReceipts", {
          operationId: op._id,
          organizationId: op.organizationId,
          projectId: op.projectId,
          kind,
          createdAt: Date.now(),
        });
    }
    await ctx.db.patch("operations", op._id, {
      state: "succeeded",
      recoveryAt: undefined,
      leaseUntil: 0,
      updatedAt: Date.now(),
    });
    if (op.task.onSucceeded)
      await ctx.runMutation(
        makeFunctionReference<"mutation", { operationId: typeof op._id }, null>(
          op.task.onSucceeded,
        ),
        { operationId: op._id },
      );
    if (op.task.workload === "issuance")
      await releaseCapacity(ctx, op.organizationId, "filesBytes", `issuance:${op._id}`);
    await finishAttempt(ctx, op, "SUCCEEDED");
    await auditOperation(ctx, op, "succeeded");
    return true;
  },
});

async function recover(ctx: Parameters<typeof activeClaim>[0], op: Doc<"operations">) {
  if (op.recoveryAt === undefined || op.recoveryAt > Date.now()) return;
  if (["queued", "retry_wait", "reconciling"].includes(op.state) && op.workId) {
    const status = await pools[op.task.workload].status(ctx, op.workId as WorkId);
    if (status.state !== "finished") {
      const recoveryAt = Date.now() + LEASE_MS;
      await ctx.db.patch("operations", op._id, { recoveryAt });
      await ctx.scheduler.runAt(recoveryAt, internal.operations.recoverOne, {
        operationId: op._id,
      });
      return;
    }
  }
  await retryOperation(ctx, op, op.uncertain || op.stage === "calling", "EXECUTION_LOST");
}
export const recoverOne = internalMutation({
  args: { operationId: v.id("operations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = await ctx.db.get("operations", args.operationId);
    if (op) await recover(ctx, op);
    return null;
  },
});
/**
 * Recovers at most one batch of operations past their recovery date, as their watchdog would
 * (#667). One found more than `OPERATION_STALL_GRACE` late had its watchdog stop: it raises an
 * `operation_stalled` alert, once per generation and date, before being recovered. `recover`
 * never repeats an effect that may have left: a `calling` or uncertain attempt goes to
 * reconciliation, or pauses with `RECONCILIATION_REQUIRED` without a reconciler, and work still
 * pending in the pool is only observed. A recovered operation leaves the window, so a second
 * sweep finds nothing to do.
 *
 * Each operation is recovered in its own subtransaction (`recoverOne`): one whose recovery throws
 * (an unexpected record) is rolled back alone, moved one sweep interval ahead so it never holds
 * the head of the index, logged and alerted once per generation (`RECOVERY_FAILED`); the others
 * go on.
 */
export const recoverBatch = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const now = Date.now();
    const batch = await ctx.db
      .query("operations")
      .withIndex("by_recoveryAt", (q) => q.gt("recoveryAt", 0).lte("recoveryAt", now))
      .take(RECOVERY_BATCH);
    for (const op of batch) {
      const stalled = op.recoveryAt! < now - OPERATION_STALL_GRACE;
      if (stalled)
        console.warn(
          JSON.stringify({
            type: "operation_stalled",
            operationId: op._id,
            organizationId: op.organizationId,
            state: op.state,
            stage: op.stage,
            lateMs: now - op.recoveryAt!,
          }),
        );
      // One alert per incident: the stall once its recovery went through, or the failure, which
      // already says the operation is stuck.
      try {
        await ctx.runMutation(internal.operations.recoverOne, { operationId: op._id });
        if (stalled) await raiseOperationAlert(ctx, op, "operation_stalled", op.code);
      } catch (thrown) {
        await ctx.db.patch("operations", op._id, { recoveryAt: now + RECOVERY_SWEEP_INTERVAL });
        console.error(
          JSON.stringify({
            type: "operation_recovery_error",
            operationId: op._id,
            organizationId: op.organizationId,
            error: redactedError(thrown),
          }),
        );
        await raiseOperationAlert(ctx, op, "operation_stalled", "RECOVERY_FAILED");
      }
    }
    return batch.length;
  },
});
/**
 * The error of a failed recovery for the log: its name and the start of its message, cut before
 * any quoted or structured value a validator may echo from the record, with CNPJ-shaped digits and
 * any run of 11 or more digits (CPF, access key) masked. One bounded line.
 */
/**
 * One run of the recovery sweep (#667, `lib/operationRecovery.ts`). The batch runs as a
 * subtransaction with its own limits: a failure rolls back only it, the run still schedules the
 * next one and logs `operation_recovery_error`, so the chain never stops in silence. It stops by
 * itself once no operation has a recovery date and no chain it inspects needs it (`pending`).
 */
export const sweep = internalMutation({
  args: { generation: v.number() },
  returns: v.null(),
  handler: async (ctx, { generation }) => {
    const row = await recoverySweepRow(ctx);
    if (!row || row.generation !== generation) return null;
    const next = generation + 1;
    let recovered: number | null = null;
    let error = "";
    try {
      recovered = await ctx.runMutation(
        internal.operations.recoverBatch,
        {},
        {
          transactionLimits: SWEEP_LIMITS,
        },
      );
    } catch (thrown) {
      error = redactedError(thrown);
    }
    // The other self-rescheduling chains (#679): one whose run is gone is armed again. Its own
    // subtransaction, so a failure here never undoes the recovery above.
    try {
      await ctx.runMutation(
        internal.chainInspection.inspect,
        {},
        { transactionLimits: INSPECTION_LIMITS },
      );
    } catch (thrown) {
      console.error(
        JSON.stringify({
          type: "chain_inspection_error",
          generation,
          error: redactedError(thrown),
        }),
      );
    }
    // The purges of closed organizations past their deadline (#1365), apart from the chains above.
    let overdue = true;
    try {
      overdue = await ctx.runMutation(
        internal.chainInspection.closures,
        {},
        { transactionLimits: OVERDUE_LIMITS },
      );
    } catch (thrown) {
      console.error(
        JSON.stringify({
          type: "chain_inspection_error",
          chain: "closure_purge",
          generation,
          error: redactedError(thrown),
        }),
      );
    }
    // A monitor chain keeps the sweep too (#679): its inspection is the only way back for a
    // monitor whose next evaluation is gone, and a monitor has no request that would re-arm it.
    // So does the cold tier's sweep with its gate on (#1261), for the same reason.
    const pending =
      recovered === null ||
      recovered === RECOVERY_BATCH ||
      overdue ||
      (await ctx.db
        .query("operations")
        .withIndex("by_recoveryAt", (q) => q.gt("recoveryAt", 0))
        .first()) !== null ||
      (await ctx.db.query("operationalMonitorRuns").first()) !== null ||
      (deploymentSwitches().coldTier && (await ctx.db.query("coldTierSweeps").first()) !== null);
    const failingSince = recovered === null ? (row.failingSince ?? generation) : undefined;
    const scheduledId = pending
      ? await ctx.scheduler.runAfter(
          recovered === RECOVERY_BATCH ? RECOVERY_SWEEP_CONTINUE : RECOVERY_SWEEP_INTERVAL,
          internal.operations.sweep,
          { generation: next },
        )
      : undefined;
    await ctx.db.patch("operationRecovery", row._id, {
      generation: next,
      scheduledId,
      sweptAt: Date.now(),
      failingSince,
    });
    if (failingSince !== undefined)
      console.error(
        JSON.stringify({ type: "operation_recovery_error", generation, failingSince, error }),
      );
    return null;
  },
});
/** What one batch may consume: twenty recoveries with their audit, schedules and alerts. */
const SWEEP_LIMITS = { documentsRead: 4000, documentsWritten: 1000, functionsScheduled: 200 };
/** What one inspection of the other chains may consume: two pages of 50 and their re-arms. */
const INSPECTION_LIMITS = { documentsRead: 1000, documentsWritten: 300, functionsScheduled: 110 };
/** Ten purges, each reported with the ceilings of `platformErrors` read. */
const OVERDUE_LIMITS = { documentsRead: 1000, documentsWritten: 100, functionsScheduled: 40 };
export const onComplete = internalMutation({
  args: vOnCompleteArgs(v.object({ operationId: v.id("operations"), generation: v.number() })),
  returns: v.null(),
  handler: async (ctx, { context, workId }) => {
    const op = await ctx.db.get("operations", context.operationId);
    if (
      !op ||
      op.generation !== context.generation ||
      op.workId !== workId ||
      op.recoveryAt === undefined
    )
      return null;
    // Success is committed by publish; a callback cannot manufacture a successful operation.
    await recover(ctx, op);
    return null;
  },
});
export const get = query({
  args: { operationId: v.id("operations") },
  returns: operationSummary,
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const op = await ctx.db.get("operations", args.operationId);
    if (!op) return deny("NOT_FOUND");
    await humanAccess(ctx, op, false, { user });
    return summary(op);
  },
});
export const controlKind = v.union(v.literal("pause"), v.literal("retry"));
export async function controlOperation(
  ctx: Parameters<typeof activeClaim>[0],
  op: Doc<"operations">,
  action: Infer<typeof controlKind>,
  expectedGeneration: number,
  actor: string,
) {
  if (op.generation !== expectedGeneration) deny("OPERATION_CONFLICT");
  if (["succeeded", "failed"].includes(op.state)) deny("OPERATION_CONFLICT");
  if (action === "pause") {
    // An event stopped for a document comes back by itself; a person's pause keeps it (#1358).
    if (op.state !== "paused" || op.code === DOCUMENT_PAUSED)
      await pauseOperation(ctx, op, "PAUSED_BY_USER", actor);
    return;
  }
  if (op.state !== "paused") deny("OPERATION_CONFLICT");
  if (!(await executionAllowed(ctx, op))) deny("ACCESS_REVOKED");
  if (resumeRefused(op, (await ctx.db.get("companies", op.companyId))!)) deny("COMPANY_ARCHIVED");
  if ((op.recoveryAttempts ?? 0) >= 12) deny("RECOVERY_BUDGET_EXHAUSTED");
  if (op.uncertain && !op.task.reconciler) deny("RECONCILIATION_REQUIRED");
  // A manual retry neither resets the budget nor bypasses a persisted fiscal window.
  const exhausted = op.attempts >= op.maxAttempts && !["response", "checkpoint"].includes(op.stage);
  if (exhausted && !op.uncertain) deny("ATTEMPTS_EXHAUSTED");
  await auditOperation(ctx, op, "retry_requested", actor);
  if (exhausted) {
    // An uncertain effect with a reconciler is never abandoned: each manual resumption grants
    // exactly one reconciliation past the limit, keeping the attempt history and the recovery
    // budget. The reconciler consults before anything else; it never runs the executor.
    const granted = { ...op, maxAttempts: op.attempts + 1 };
    await ctx.db.patch("operations", op._id, { maxAttempts: granted.maxAttempts });
    await retryOperation(ctx, granted, true, "MANUAL_RECONCILE");
    return;
  }
  await retryOperation(ctx, op, op.uncertain, "MANUAL_RETRY");
}
export const control = mutation({
  args: { operationId: v.id("operations"), action: controlKind, expectedGeneration: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const op = await ctx.db.get("operations", args.operationId);
    if (!op) return deny("NOT_FOUND");
    await humanAccess(ctx, op, true, { user });
    if (isManifestTask(op.task)) {
      // Never paused, so there is nothing to retry: a person asks again from the note.
      if (args.action !== "pause") deny("OPERATION_CONFLICT");
      await manifestManager(ctx, op.organizationId, { user });
    }
    await controlOperation(ctx, op, args.action, args.expectedGeneration, user._id);
    return null;
  },
});
