import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { StripeCancellation, StripeConnectionConfig } from "./stripeValues";

/**
 * What a full refund or lost dispute does to the NFS-e of its charge (ADR 0006), by the fiscal
 * state of the issuance now. An issuance still `processing` cannot be cancelled yet: the reversal
 * waits and `settleReversals` moves it when the tax authority answers.
 */
export type ReversalCode =
  | "CANCEL_SUGGESTED"
  /** Suggested without knowing whether the whole invoice was returned (#1349). */
  | "CANCEL_UNCONFIRMED"
  | "CANCEL_QUEUED"
  | "CANCEL_WAITING"
  | "CANCEL_REQUESTED"
  | "ISSUANCE_REJECTED"
  | "ALREADY_CANCELLED";

export function reversalCode(
  policy: StripeConnectionConfig["refundPolicy"],
  state: Doc<"issuances">["state"] | undefined,
  /** A cancellation of the NFS-e is in progress: another reversal joins it, and asks nothing. */
  cancelling: boolean,
): ReversalCode {
  if (state === "rejected") return "ISSUANCE_REJECTED";
  if (state === "cancelled") return "ALREADY_CANCELLED";
  if (cancelling) return "CANCEL_REQUESTED";
  if (policy === "notify") return "CANCEL_SUGGESTED";
  return state === "processing" ? "CANCEL_WAITING" : "CANCEL_QUEUED";
}

/** The mark the charge row carries for each outcome; none when there is nothing to cancel. */
export function refundActionOf(code: ReversalCode): Doc<"stripeEvents">["refundAction"] {
  if (code === "CANCEL_SUGGESTED" || code === "CANCEL_UNCONFIRMED") return "suggested";
  if (code === "CANCEL_WAITING") return "waiting";
  if (code === "CANCEL_REQUESTED") return "requested";
  return undefined;
}

const lastCancellation = async (ctx: QueryCtx, issuance: Doc<"issuances"> | null) =>
  issuance?.cancellationId
    ? await ctx.db.get("issuanceCancellations", issuance.cancellationId)
    : null;
export const cancellationInProgress = async (ctx: QueryCtx, issuance: Doc<"issuances"> | null) =>
  (await lastCancellation(ctx, issuance))?.state === "processing";

/**
 * How the cancellation a reversal asked for or suggested stands now (#1351). The rows keep only
 * what the reversal did; the outcome is read from the NFS-e's last cancellation, whoever asked for
 * it, so it never goes stale. At most two reads per row. A rejection answers only the rows that
 * asked: a suggestion, or a request refused before it, still stands.
 */
export async function cancellationOutcome(
  ctx: QueryCtx,
  event: Doc<"stripeEvents">,
  issuance: Doc<"issuances"> | null,
  /**
   * The tax authority's messages go only to who reads the issuance (#1353). An empty list, not
   * `null`: an open tab of before reads its length.
   */
  readsIssuances: boolean,
): Promise<StripeCancellation | null> {
  const asked = event.code === "CANCEL_REQUESTED" || event.refundAction === "requested";
  const suggested =
    event.refundAction !== undefined ||
    event.code === "CANCEL_SUGGESTED" ||
    event.code === "CANCEL_UNCONFIRMED";
  if (!asked && !suggested) return null;
  const last = await lastCancellation(ctx, issuance);
  if (!last || (last.state === "rejected" && !asked)) return null;
  const op = last.state === "processing" ? await ctx.db.get("operations", last.operationId) : null;
  return {
    state: last.state,
    sent: last.submissions > 0,
    operation: op
      ? {
          id: op._id,
          state: op.state,
          uncertain: op.uncertain,
          byIntegration: op.projectId === event.projectId,
        }
      : null,
    code: last.code ?? null,
    rejections: readsIssuances ? (last.rejections ?? []) : [],
  };
}

/**
 * Rows of one charge read at once: an invoice has one link and up to two reversals per payment
 * (#1349). Past it a link is missed, and the coverage stays in doubt.
 */
export const MAX_CHARGE_ROWS = 100;

/**
 * Called when an issuance leaves `processing`. A reversal that was waiting for the NFS-e asks for
 * the cancellation once it is authorized; after a rejection there is no NFS-e, so neither the
 * waiting cancellation nor a suggestion stands. Most issuances have no Stripe row: one indexed read.
 */
export async function settleReversals(
  ctx: MutationCtx,
  issuanceId: Id<"issuances">,
  state: "authorized" | "rejected",
) {
  const rows = await ctx.db
    .query("stripeEvents")
    .withIndex("by_issuanceId", (q) => q.eq("issuanceId", issuanceId))
    .take(MAX_CHARGE_ROWS);
  const now = Date.now();
  for (const row of rows) {
    if (row.state !== "refund") continue;
    if (state === "authorized" && row.code === "CANCEL_WAITING") {
      await ctx.db.patch("stripeEvents", row._id, { code: "CANCEL_QUEUED", updatedAt: now });
      await ctx.scheduler.runAfter(0, internal.stripe.processEvent, {
        eventId: row._id,
        step: "cancel",
      });
    } else if (
      state === "rejected" &&
      (row.code === "CANCEL_WAITING" ||
        row.code === "CANCEL_SUGGESTED" ||
        row.code === "CANCEL_UNCONFIRMED")
    ) {
      await ctx.db.patch("stripeEvents", row._id, { code: "ISSUANCE_REJECTED", updatedAt: now });
      for (const charged of rows)
        if (charged.state === "issued" && charged.refundEventId === row._id)
          await ctx.db.patch("stripeEvents", charged._id, {
            refundAction: undefined,
            // In doubt, the charge may still be issued again.
            ...(row.code === "CANCEL_UNCONFIRMED" ? { refundEventId: undefined } : {}),
            updatedAt: now,
          });
    }
  }
}
