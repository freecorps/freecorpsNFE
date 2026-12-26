import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { originalId } from "./coldArchiveOrigin";
import { findMembership } from "./organizationAccess";

/**
 * Whether the hold is what the operation last answered (#919): its latest closed attempt ended
 * with the hold's code. A pause in the middle of a resend closes that attempt as
 * `PAUSED_BY_USER`, and an attempt after the hold may have ended otherwise (a timeout, an
 * unreadable answer); in both the hold no longer describes what may have reached the authority.
 */
export async function holdIsCurrent(
  ctx: QueryCtx,
  row: Doc<"nfeCancellations"> | Doc<"nfeVoidings">,
) {
  if (!row.hold) return false;
  const last = await ctx.db
    .query("operationAttempts")
    .withIndex("by_operationId_and_generation_and_fence", (q) =>
      q.eq("operationId", row.operationId),
    )
    .order("desc")
    .first();
  return last?.finishedAt !== undefined && last.code === row.hold.code;
}

/** Waiting for a person's decision: held by the worker, neither registered nor released (#919). */
export const isHeld = (row: Doc<"nfeCancellations"> | Doc<"nfeVoidings">) =>
  row.state === "processing" && !row.protocol && row.hold !== undefined;

/** The hold of a request, its release and whether a release is accepted now (#919). */
export async function eventDecision(
  ctx: QueryCtx,
  row: Doc<"nfeCancellations"> | Doc<"nfeVoidings">,
  op: Doc<"operations"> | null,
) {
  const release = row.release
    ? {
        evidence: row.release.evidence,
        heldCode: row.release.heldCode,
        at: row.release.at,
        decidedBy: row.release.actor.startsWith("user:")
          ? ((await findMembership(ctx, row.organizationId, row.release.actor.slice(5)))?.name ??
            null)
          : null,
      }
    : null;
  const held = isHeld(row);
  return {
    hold: held || row.release ? (row.hold ?? null) : null,
    release,
    paused: op?.state === "paused",
    current: held && (await holdIsCurrent(ctx, row)),
  };
}

/** A voiding request as the console shows it (#595), with its preserved XML. */
export async function nfeVoidingView(ctx: QueryCtx, voiding: Doc<"nfeVoidings">) {
  const op = await ctx.db.get("operations", voiding.operationId);
  const artifacts = await ctx.db
    .query("nfeIssuanceArtifacts")
    .withIndex("by_voidingId", (q) => q.eq("voidingId", voiding._id))
    .take(10);
  return {
    id: voiding._id,
    ...originalId(voiding),
    operationId: voiding.operationId,
    operationState: op?.state ?? "failed",
    series: voiding.series,
    first: voiding.first,
    last: voiding.last,
    state: voiding.state,
    justification: voiding.justification,
    protocol: voiding.protocol ?? null,
    duplicate: voiding.duplicate ?? false,
    code: voiding.code ?? null,
    rejections: voiding.rejections ?? [],
    decision: await eventDecision(ctx, voiding, op),
    artifacts: artifacts
      .filter((row) => row.organizationId === voiding.organizationId)
      .flatMap((row) =>
        row.kind === "void-request" || row.kind === "void-proc"
          ? [
              {
                id: row._id as string,
                kind: row.kind,
                sha256: row.sha256,
                size: row.size,
                createdAt: row.createdAt,
              },
            ]
          : [],
      ),
    createdAt: voiding.createdAt,
    updatedAt: voiding.updatedAt,
  };
}

/**
 * The issuances a voiding covers, by number; only those it still holds. Each row carries its
 * snapshot (up to 256 KiB): use the row yielded instead of reading it again, and stop as soon as
 * the answer is known.
 */
export async function* eachCovered(ctx: QueryCtx, voiding: Doc<"nfeVoidings">) {
  const rows = ctx.db
    .query("nfeIssuances")
    .withIndex("by_companyId_and_environment_and_series_and_number", (q) =>
      q
        .eq("companyId", voiding.companyId)
        .eq("environment", voiding.environment)
        .eq("series", voiding.series)
        .gte("number", voiding.first)
        .lte("number", voiding.last),
    );
  for await (const row of rows) if (row.voidingId === voiding._id) yield row;
}

/** Every issuance of `eachCovered`. */
export async function coveredIssuances(ctx: QueryCtx, voiding: Doc<"nfeVoidings">) {
  const covered: Array<Doc<"nfeIssuances">> = [];
  for await (const row of eachCovered(ctx, voiding)) covered.push(row);
  return covered;
}
