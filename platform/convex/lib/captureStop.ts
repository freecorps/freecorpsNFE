import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { captureAudit } from "./captureAttention";
import { captureService, connectionName, type CaptureService } from "./captureValues";
import { pauseOperation } from "./operationCore";
import { RELEASE_WITHDRAWN_EVENT } from "./webhookAccess";
import { emitEvent } from "./webhookOutbox";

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
 * Stops the company's production stream of `service` when its release is withdrawn: the operation
 * pauses (an IO already sent stays uncertain, for the reconciliation) and the stream pauses with
 * the code, so nothing is scheduled again. Resuming needs a new release.
 *
 * `withdrawn` names the release version that held until now (a released company losing it): the
 * stream then emits its last event, `connection.release_withdrawn`, also when it was already
 * paused (its version moves then too), keyed by that version. It is emitted here, before the release changes, and its
 * delivery keeps the permission the withdrawal takes away from the other events
 * (`endpointAllowed`), so the integration hears of it after losing production (#422).
 */
export async function stopProductionStream(
  ctx: MutationCtx,
  company: Doc<"companies">,
  service: CaptureService,
  withdrawn: number | null,
) {
  const stream = await ctx.db
    .query("captureStreams")
    .withIndex("by_companyId_and_environment_and_service", (q) =>
      q.eq("companyId", company._id).eq("environment", "production").eq("service", service),
    )
    .first();
  if (!stream || stream.organizationId !== company.organizationId) return;
  if (stream.state !== "paused") {
    await pauseStream(ctx, stream, "CAPTURE_RELEASE_WITHDRAWN");
    await captureAudit(ctx, stream, "release_withdrawn", "system", {
      code: "CAPTURE_RELEASE_WITHDRAWN",
    });
  } else if (withdrawn !== null)
    // Already paused (by the company, or since an earlier withdrawal): the event is still a new
    // fact of the stream, so its version moves and a receiver keeping the last version per
    // resource does not drop it as a repeat. The code the stream had stays.
    await ctx.db.patch("captureStreams", stream._id, { version: stream.version + 1 });
  if (withdrawn === null) return;
  const current = (await ctx.db.get("captureStreams", stream._id))!;
  await emitEvent(ctx, {
    organizationId: current.organizationId,
    companyId: current.companyId,
    projectId: current.projectId,
    environment: "production",
    type: RELEASE_WITHDRAWN_EVENT,
    resourceType: "connection",
    resourceId: current._id,
    service: connectionName(current.service),
    resourceVersion: current.version,
    logicalKey: `connection:${current._id}:release_withdrawn:${withdrawn}`,
    operationIds: current.operationId ? [current.operationId] : [],
  });
}

/**
 * Streams a company can have: one per environment (sandbox, production) and service.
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
    await captureAudit(ctx, stream, "pause", actor, { code: "COMPANY_ARCHIVED" });
    paused++;
  }
  return paused;
}
