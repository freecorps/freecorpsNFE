import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { captureAudit } from "./captureAttention";
import { captureService } from "./captureValues";
import { pauseOperation } from "./operationCore";

/**
 * Pauses a stream and the operation it runs, with `code`: an IO already sent stays uncertain, for
 * the reconciliation, and nothing is scheduled again until a person resumes. The caller writes the
 * audit.
 */
export async function pauseStream(ctx: MutationCtx, stream: Doc<"captureStreams">, code: string) {
  const op = stream.operationId ? await ctx.db.get("operations", stream.operationId) : null;
  if (op && !["succeeded", "failed", "paused"].includes(op.state))
    await pauseOperation(ctx, op, code);
  await ctx.db.patch("captureStreams", stream._id, {
    state: "paused",
    version: stream.version + 1,
    code,
  });
}

/**
 * Streams a company can have: one per environment (sandbox, production) and service (NF-e, CT-e).
 * `startCapture` creates or receives a stream only when the CNPJ has none in that pair, and a
 * company never changes its CNPJ.
 */
const COMPANY_STREAMS = 2 * captureService.members.length;

/** Every stream of the company, in any environment, service or project. */
export async function companyStreams(
  ctx: QueryCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
) {
  const streams = await ctx.db
    .query("captureStreams")
    .withIndex("by_companyId_and_environment_and_service", (q) => q.eq("companyId", company._id))
    .take(COMPANY_STREAMS + 1);
  // Archiving with a capture left running would be worse than not archiving.
  if (streams.length > COMPANY_STREAMS)
    throw new Error("companyStreams: more streams than environments and services");
  return streams.filter((stream) => stream.organizationId === company.organizationId);
}

/**
 * Pauses every capture of a company being archived (#1040), whatever environment, service or
 * project it belongs to, and returns how many it paused. One already paused stays exactly as it
 * is, with its code and any transfer code not yet expired. No webhook leaves: the last event of a
 * production capture belongs to the withdrawal of its release, which comes first (`stopCompany`).
 */
export async function stopCompanyCaptures(
  ctx: MutationCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
  actor: string,
) {
  let paused = 0;
  for (const stream of await companyStreams(ctx, company)) {
    if (stream.state === "paused") continue;
    await pauseStream(ctx, stream, "COMPANY_ARCHIVED");
    await captureAudit(ctx, (await ctx.db.get("captureStreams", stream._id))!, "pause", actor);
    paused++;
  }
  return paused;
}
