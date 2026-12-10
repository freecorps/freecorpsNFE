import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { capacityEvent, checkCapacity, ensureCapacityReady, reserveCapacity } from "./capacityCore";
import { CAPTURE_RESERVED_BYTES } from "./captureValues";
import { checkUsage, eventFor, recordUsage, requireCapturePlan, reserveUsage } from "./usageCore";

/**
 * Whether the plan admits one more query of the distribution under `usageKey`, and the file
 * capacity it reserves: the stream's (`captureProcessing.prepare`) and a key recovery's (#548)
 * share the rule. A query already charged under its key (an uncertain one being reconciled) was
 * admitted. Throws the usage error (`usageError`) that refuses it; reserves only file capacity.
 */
export async function admitCaptureUsage(ctx: MutationCtx, op: Doc<"operations">, usageKey: string) {
  if (!(await eventFor(ctx, op.organizationId, "captures", usageKey)))
    await requireCapturePlan(ctx, op.organizationId, op.environment);
  await checkUsage(ctx, op.organizationId, op.environment, "captures", usageKey);
  await checkUsage(
    ctx,
    op.organizationId,
    op.environment,
    "bytes",
    `capture:${usageKey}`,
    CAPTURE_RESERVED_BYTES,
  );
  if (!(await capacityEvent(ctx, op.organizationId, "filesBytes", `capture:${usageKey}`))) {
    await ensureCapacityReady(ctx, op.organizationId);
    await checkCapacity(ctx, op.organizationId, "databaseBytes", 1);
    await reserveCapacity(
      ctx,
      op.organizationId,
      "filesBytes",
      `capture:${usageKey}`,
      CAPTURE_RESERVED_BYTES,
    );
  }
}

/** Charges the admitted query: one capture and the worst-case bytes, both under `usageKey`. */
export async function chargeCaptureUsage(
  ctx: MutationCtx,
  op: Doc<"operations">,
  usageKey: string,
) {
  await recordUsage(ctx, op.organizationId, op.environment, "captures", usageKey);
  await reserveUsage(
    ctx,
    op.organizationId,
    op.environment,
    "bytes",
    `capture:${usageKey}`,
    CAPTURE_RESERVED_BYTES,
  );
}
