import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { originalId } from "./coldArchiveOrigin";

/** The hold of a request, its release and whether a release is accepted now (#919). */
export function eventDecision(
  row: Doc<"nfeCancellations"> | Doc<"nfeVoidings">,
  op: Doc<"operations"> | null,
) {
  return {
    hold: row.state === "processing" || row.release ? (row.hold ?? null) : null,
    release: row.release ?? null,
    paused: op?.state === "paused",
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
    decision: eventDecision(voiding, op),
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

/** The issuances a voiding covers, by number; only those it still holds. */
export async function coveredIssuances(ctx: QueryCtx, voiding: Doc<"nfeVoidings">) {
  const ids: Array<Id<"nfeIssuances">> = [];
  for (let number = voiding.first; number <= voiding.last; number++) {
    const row = await ctx.db
      .query("nfeIssuances")
      .withIndex("by_companyId_and_environment_and_series_and_number", (q) =>
        q
          .eq("companyId", voiding.companyId)
          .eq("environment", voiding.environment)
          .eq("series", voiding.series)
          .eq("number", number),
      )
      .unique();
    if (row && row.voidingId === voiding._id) ids.push(row._id);
  }
  return ids;
}
