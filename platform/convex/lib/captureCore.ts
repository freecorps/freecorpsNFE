import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { keyAccess, memberAccess, READ_ROLES } from "./operationAccess";
import { deny } from "./organizationAccess";
import { activeClaim, executionAllowed, type Claim } from "./operationCore";
import { isStreamQuery, streamTaskOf, type CaptureService } from "./captureValues";
import { certificateHead } from "./certificateAccess";
import { clockOf } from "./clock";
import { shownPauseCode } from "./usageCore";
import { requirePlatformEnvironment } from "../environment";
import {
  CAPTURE_FISCAL_HALTED,
  CAPTURE_TERMS_PENDING,
  captureFiscalHalted,
  captureReleaseState,
  captureTermsDeadline,
  ownCertificate,
} from "./fiscalCaptureRelease";
import {
  fiscalNfseCaptureEnabled,
  nfseCaptureFiscalHalted,
  nfseCaptureReleaseState,
} from "./nfseCaptureRelease";

/** The source confirms that the probed next NSU does not exist. A known
 * missing range or a regressed/incomplete boundary must never be discarded.
 *
 * The 589 of a `consNSU` of checkpoint + 1 is itself the proof: NT 2014.002 refuses an NSU above
 * the actor's largest, so that largest is at most the checkpoint. In production the source
 * answers that 589 with `ultNSU` and `maxNSU` zeroed, so zero means "not told", like the
 * checkpoint itself; any other bound (above it, or a nonzero one below it) is an inconsistent
 * answer and stays with support. */
export function rejectedProbeReachedEnd(
  stream: Doc<"captureStreams">,
  batch: Doc<"captureBatches">,
) {
  const unboundedOrEnd = (nsu: string | undefined) =>
    nsu !== undefined && (BigInt(nsu) === 0n || nsu === stream.checkpoint);
  return (
    batch.streamId === stream._id &&
    batch.status === "589" &&
    batch.mode === "consNSU" &&
    batch.requestNsu !== undefined &&
    BigInt(batch.requestNsu) === BigInt(stream.checkpoint) + 1n &&
    unboundedOrEnd(batch.lastNsu) &&
    unboundedOrEnd(batch.maxNsu) &&
    (!stream.sourceCursor || stream.sourceCursor <= stream.checkpoint)
  );
}

/** The newest batch of the stream's current operation, or null before the source answered. */
export async function currentBatch(ctx: QueryCtx, stream: Doc<"captureStreams">) {
  const operationId = stream.operationId;
  if (!operationId) return null;
  const batch = await ctx.db
    .query("captureBatches")
    .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
    .order("desc")
    .first();
  return batch?.streamId === stream._id ? batch : null;
}

/**
 * The stream stopped on the harmless 589 (#274): its committed batch is the probe that found
 * nothing after the checkpoint (`rejectedProbeReachedEnd`). The console and the alert e-mail then
 * say no document was lost and the resume is enough; any other 589 still goes to support.
 */
export function sourceEnd(stream: Doc<"captureStreams">, batch: Doc<"captureBatches"> | null) {
  return (
    stream.code === "SOURCE_589" && !!batch?.committed && rejectedProbeReachedEnd(stream, batch)
  );
}

type StreamScope = Pick<Doc<"captureStreams">, "organizationId" | "companyId" | "environment"> & {
  projectId?: Id<"projects">;
};
/** Keys act on their project's stream; people, on the company's stream (`memberAccess`). */
export async function captureAccess(
  ctx: QueryCtx,
  scope: StreamScope,
  write: boolean,
  keyHash?: string,
  service: CaptureService = "nfe-distribution",
) {
  const task = {
    ...streamTaskOf(service),
    scope: write ? ("connections:write" as const) : ("connections:read" as const),
  };
  if (keyHash) {
    if (!scope.projectId) return deny("NOT_FOUND");
    const key = await keyAccess(ctx, keyHash, { ...scope, projectId: scope.projectId, task });
    return `key:${key._id}`;
  }
  const { user } = await memberAccess(ctx, { ...scope, task }, write);
  return user._id;
}
export { captureAttention, captureAudit } from "./captureAttention";
export async function captureClaim(ctx: MutationCtx, claim: Claim) {
  const op = await activeClaim(ctx, claim);
  if (!op || !isStreamQuery(op.task) || !(await executionAllowed(ctx, op))) return null;
  const request = JSON.parse(op.request) as { streamId: Id<"captureStreams">; version: number };
  const stream = await ctx.db.get("captureStreams", request.streamId);
  if (
    !stream ||
    stream.operationId !== op._id ||
    stream.version !== request.version ||
    stream.state !== "active" ||
    stream.organizationId !== op.organizationId ||
    stream.companyId !== op.companyId ||
    stream.projectId !== op.projectId ||
    stream.environment !== op.environment ||
    streamTaskOf(stream.service).name !== op.task.name ||
    !captureServiceOpen(stream)
  )
    return null;
  return { op, stream };
}
/**
 * The CT-e has no production release yet (#542, #690): a CT-e stream runs only in the sandbox.
 * `startCapture` never creates one elsewhere, and every query of a stream goes through
 * `captureClaim`, so a CT-e stream outside the sandbox (restored, or a future release withdrawn)
 * claims nothing: no usage, no window, no certificate.
 */
export const captureServiceOpen = (
  stream: Pick<Doc<"captureStreams">, "service" | "environment">,
) => stream.service !== "cte-distribution" || stream.environment === "sandbox";
/** The stream's company deadline to accept new terms (#428), or `null` with current terms. */
async function termsDeadlineFor(ctx: QueryCtx, stream: Doc<"captureStreams">) {
  const company = await ctx.db.get("companies", stream.companyId);
  return company?.organizationId === stream.organizationId
    ? await captureTermsDeadline(ctx, company)
    : null;
}
/**
 * The stream's situation as the console shows it: in attention also while it stays active with
 * its operation stopped, and `halted` during the Freecorps general stop of the site (#424), when
 * an active production stream waits without asking the customer to act. `termsPending`: an active
 * production stream waiting for the company to accept new terms (#428). One rule for the panel
 * (`captureView`) and the badges of the companies (#433, `fiscalCaptureOf`, `nfseCaptureOf`).
 *
 * `termsPending` needs the clock, so only a mutation answers it (`clockOf`). A query answers
 * `termsDeadline` instead, the deadline of an active production stream whose company has not
 * accepted the current terms, and the console compares it with its own clock (#45).
 */
export async function streamSituation(ctx: QueryCtx, stream: Doc<"captureStreams">) {
  const op = stream.operationId ? await ctx.db.get("operations", stream.operationId) : null;
  const state =
    stream.state === "active" && op && ["paused", "failed"].includes(op.state)
      ? ("attention" as const)
      : stream.state;
  const { installation } = requirePlatformEnvironment();
  const nfse = stream.service === "nfse-distribution";
  const halted =
    state === "active" &&
    stream.environment === "production" &&
    installation &&
    (await (nfse ? nfseCaptureFiscalHalted : captureFiscalHalted)(ctx));
  // The NFS-e capture has its own terms, without a re-acceptance deadline yet (ADR 0018, §6).
  const termsDeadline =
    !nfse && !halted && state === "active" && stream.environment === "production" && installation
      ? await termsDeadlineFor(ctx, stream)
      : null;
  const now = clockOf(ctx);
  const termsPending = termsDeadline !== null && now !== null && now >= termsDeadline;
  return { op, state, halted, termsPending, termsDeadline };
}
/**
 * The stream as the panel and the REST connection show it. In a query the certificate's expiry
 * is its persisted state (`certificates.expire`) and pending terms stay in `termsDeadline` of the
 * situation, which the caller may pass when it also needs it.
 */
export async function captureView(
  ctx: QueryCtx,
  stream: Doc<"captureStreams">,
  situation?: Awaited<ReturnType<typeof streamSituation>>,
) {
  const head = await certificateHead(ctx, stream.companyId);
  const cert = head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
  const { op, state, halted, termsPending } = situation ?? (await streamSituation(ctx, stream));
  const now = clockOf(ctx);
  return {
    id: stream._id,
    organizationId: stream.organizationId,
    companyId: stream.companyId,
    projectId: stream.projectId,
    environment: stream.environment,
    state,
    version: stream.version,
    checkpoint: stream.checkpoint,
    sourceCursor: stream.sourceCursor ?? null,
    sourceMaxNsu: stream.sourceMaxNsu ?? null,
    nextAllowedAt: stream.nextAllowedAt,
    lastAttemptAt: stream.lastAttemptAt ?? null,
    lastSuccessAt: stream.lastSuccessAt ?? null,
    code: termsPending
      ? CAPTURE_TERMS_PENDING
      : halted
        ? CAPTURE_FISCAL_HALTED
        : await shownPauseCode(ctx, stream, stream.code ?? op?.code ?? null),
    received: stream.received,
    operationId: op?._id ?? null,
    operationState: op?.state ?? null,
    certificateState:
      cert?.metadata && now !== null && cert.metadata.notAfter <= now
        ? "expired"
        : (cert?.state ?? "missing"),
    certificateExpiresAt: cert?.metadata?.notAfter ?? null,
  };
}
/**
 * Without a project (the console), the company's stream of `service`; with one, only that
 * project's. NF-e unless the caller names another service (#542, ADR 0018).
 */
export async function scopedStream(
  ctx: QueryCtx,
  scope: StreamScope,
  service: CaptureService = "nfe-distribution",
) {
  const stream = await ctx.db
    .query("captureStreams")
    .withIndex("by_companyId_and_environment_and_service", (q) =>
      q
        .eq("companyId", scope.companyId)
        .eq("environment", scope.environment)
        .eq("service", service),
    )
    .unique();
  if (
    stream &&
    (stream.organizationId !== scope.organizationId ||
      (scope.projectId !== undefined && stream.projectId !== scope.projectId))
  )
    return null;
  return stream;
}

/**
 * The badge of one of the company's production captures in the list of companies and on its page
 * (#433): the NF-e's (`fiscalCaptureOf`) and the NFS-e's (`nfseCaptureOf`, #1133) are apart, as
 * their releases are. `null` when there is none to show (never released, withdrawn by the company
 * or by the Freecorps, or a role that does not read captures), `not-started` while released and
 * never started, otherwise the situation of the panel. The caller already proved the member
 * reaches the company; each badge makes a fixed number of point reads (release, stream, its operation
 * and, on the site, the general stop and the NF-e's terms), measured in
 * `companiesList.benchmark.test.ts`.
 */
export const captureBadge = v.union(
  v.null(),
  v.literal("not-started"),
  v.literal("active"),
  v.literal("paused"),
  v.literal("attention"),
  v.literal("halted"),
  /** Waiting for the company to accept new terms (#428); only the NF-e's. */
  v.literal("terms"),
);
/**
 * The badge and, for an `active` one, the deadline after which it reads `terms` (#428): the
 * companies are queries, so the console compares the deadline with its own clock (#45).
 */
export async function fiscalCaptureOf(
  ctx: QueryCtx,
  membership: Pick<Doc<"memberships">, "role">,
  company: Doc<"companies">,
): Promise<{
  fiscalCapture: Infer<typeof captureBadge>;
  fiscalCaptureTermsDeadline: number | null;
}> {
  const none = { fiscalCaptureTermsDeadline: null };
  if (!READ_ROLES.includes(membership.role)) return { fiscalCapture: null, ...none };
  if ((await captureReleaseState(ctx, company)) !== "released")
    return { fiscalCapture: null, ...none };
  const stream = await scopedStream(ctx, {
    organizationId: company.organizationId,
    companyId: company._id,
    environment: "production",
  });
  if (!stream) return { fiscalCapture: "not-started", ...none };
  const { state, halted, termsPending, termsDeadline } = await streamSituation(ctx, stream);
  return {
    fiscalCapture: halted ? "halted" : termsPending ? "terms" : state,
    fiscalCaptureTermsDeadline: termsDeadline,
  };
}
/** The badge of the NFS-e capture (#1133), by its own release and general stop (ADR 0018, §2). */
export async function nfseCaptureOf(
  ctx: QueryCtx,
  membership: Pick<Doc<"memberships">, "role">,
  company: Doc<"companies">,
): Promise<{ nfseCapture: Infer<typeof captureBadge> }> {
  // With the general cut closed every release reads as withdrawn: no company costs a read.
  if (
    !READ_ROLES.includes(membership.role) ||
    !fiscalNfseCaptureEnabled() ||
    (await nfseCaptureReleaseState(ctx, company)) !== "released"
  )
    return { nfseCapture: null };
  const stream = await scopedStream(
    ctx,
    {
      organizationId: company.organizationId,
      companyId: company._id,
      environment: "production",
    },
    "nfse-distribution",
  );
  if (!stream) return { nfseCapture: "not-started" };
  const { state, halted } = await streamSituation(ctx, stream);
  return { nfseCapture: halted ? "halted" : state };
}

/**
 * The active certificate of the company, if it is the company's own A1: what releasing a site
 * capture asks, NF-e (ADR 0007) and NFS-e (ADR 0018) alike.
 */
export async function activeOwnCertificate(ctx: QueryCtx, company: Doc<"companies">) {
  const head = await certificateHead(ctx, company._id);
  const cert = head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
  return !!cert && ownCertificate(company, cert, clockOf(ctx));
}
