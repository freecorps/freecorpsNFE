import type { Infer } from "convex/values";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requirePlatformEnvironment } from "../environment";
import { originalSourceOf } from "./documentOriginalRead";
import {
  FIRST_RESEND_MS,
  MANIFEST_HOUR,
  REQUEST_SENDS,
  REQUEST_WINDOW_MS,
  UNCERTAIN_SENDS,
  UNSENT_ATTEMPTS,
  isBusy,
  isLegible,
  isRegistered,
  isSettled,
  isUncertain,
  maySent,
  outcomeOf,
} from "./manifestationValues";
import { executionAllowed } from "./operationCore";
import { deny, requireMembership, type Proven } from "./organizationAccess";
import { MANIFEST_TERMS_VERSION } from "./manifestationTerms";
import type { ProductEnvironment } from "./environmentAccess";
import { siteCapturePin, siteCompanyRefusal } from "./siteCapture";

/** `certificateAudit` action of the awareness event, apart from the capture's queries. */
export const MANIFEST_ACTION = "manifest-production";
/**
 * Most sends one row keeps. Each holds the signed event and the answer, and every decision reads
 * them all; a row that reaches it has been checked for weeks without a readable answer.
 */
export const ROW_SENDS = 200;
/** Largest answer kept. A real `retEnvEvento` of one event has some 2 KiB. */
export const MANIFEST_RESPONSE_BYTES = 32 * 1024;

/**
 * Where the awareness of a note goes: `site`, the fiscal production of the hosted site behind its
 * own switch; `local`, the synthetic answer of a developer's loopback stack, with no network; or
 * nowhere. The sandbox of the hosted site is nowhere on purpose: there is no real note behind it.
 */
export function manifestProfile(environment: ProductEnvironment): "site" | "local" | null {
  const platform = requirePlatformEnvironment();
  if (environment === "production") return platform.manifestFiscal === "enabled" ? "site" : null;
  return platform.local && platform.fiscalEnv === "disabled" ? "local" : null;
}

/** Owner or admin of the organization: only they ask for an awareness or stop one. */
export async function manifestManager(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  proven?: Proven,
) {
  const { membership } = await requireMembership(ctx, organizationId, {}, proven);
  if (membership.role !== "owner" && membership.role !== "admin") return deny("SCOPE_DENIED");
  return membership;
}

/** Every send of the row, oldest first. */
export const sendsOf = (ctx: QueryCtx, manifestationId: Id<"nfeManifestations">) =>
  ctx.db
    .query("nfeManifestationSends")
    .withIndex("by_manifestationId", (q) => q.eq("manifestationId", manifestationId))
    .take(ROW_SENDS + 1);

/** The row an operation was reserved for, by its request; `null` on any mismatch of scope. */
export async function manifestationOf(
  ctx: QueryCtx,
  op: Pick<Doc<"operations">, "request" | "organizationId" | "companyId" | "environment">,
) {
  let id: Id<"nfeManifestations"> | null = null;
  try {
    const request = JSON.parse(op.request) as { manifestationId?: unknown };
    if (typeof request.manifestationId === "string")
      id = ctx.db.normalizeId("nfeManifestations", request.manifestationId);
  } catch {
    return null;
  }
  const row = id ? await ctx.db.get("nfeManifestations", id) : null;
  return row &&
    row.organizationId === op.organizationId &&
    row.companyId === op.companyId &&
    row.environment === op.environment
    ? row
    : null;
}

/**
 * Whether the operation being reserved checks an awareness whose result is unknown now, read from
 * the row and never from the caller.
 */
export async function reservesCheck(
  ctx: QueryCtx,
  args: Pick<Doc<"operations">, "request" | "organizationId" | "companyId" | "environment">,
) {
  const row = await manifestationOf(ctx, args);
  return !!row?.checking && outcomeOf(await sendsOf(ctx, row._id)).state === "uncertain";
}

/** The send of this attempt whose answer is kept, if any. */
export async function answeredSend(
  ctx: QueryCtx,
  claim: { operationId: Id<"operations">; generation: number; fence: number },
) {
  const send = await ctx.db
    .query("nfeManifestationSends")
    .withIndex("by_operationId_and_generation_and_fence", (q) =>
      q
        .eq("operationId", claim.operationId)
        .eq("generation", claim.generation)
        .eq("fence", claim.fence),
    )
    .first();
  return send?.answeredAt !== undefined ? send : null;
}

/**
 * Why this operation may not use the company's A1 now, or `null`. Read again before every send and
 * before the vault opens: the profile, the role of who asked, the company's release and cuts, its
 * own A1 and the access the operation runs under. `CERTIFICATE_CHANGED` is the one refusal that
 * passes by itself: the next claim pins the renewed A1.
 */
export async function manifestRefusal(
  ctx: MutationCtx,
  op: Doc<"operations">,
  now = Date.now(),
): Promise<string | null> {
  if (!manifestProfile(op.environment)) return "MANIFESTATION_DISABLED";
  const member = op.sourceMembershipId
    ? await ctx.db.get("memberships", op.sourceMembershipId)
    : null;
  if (member?.state !== "active" || (member.role !== "owner" && member.role !== "admin"))
    return "ACCESS_REVOKED";
  const site = op.environment === "production";
  const pin = site ? await siteCapturePin(ctx, op, now) : null;
  if (site) {
    if (!pin) return "CERTIFICATE_UNAVAILABLE";
    const refused = await siteCompanyRefusal(ctx, op, pin.id, now);
    if (refused) return refused;
  }
  if (!(await executionAllowed(ctx, { ...op, certificate: undefined }))) return "ACCESS_REVOKED";
  if (pin && (pin.id !== op.certificate?.id || pin.version !== op.certificate.version))
    return "CERTIFICATE_CHANGED";
  return null;
}

/**
 * What the note needs for a new event, from its row: still a summary, received by the company's
 * own distribution and authorized. `pending` says its status is being rebuilt, which ends soon.
 * The deadline and the summary's own status are in the original, which only the worker reads.
 */
export async function noteForAwareness(
  ctx: QueryCtx,
  scope: Pick<
    Doc<"nfeManifestations">,
    "organizationId" | "companyId" | "environment" | "accessKey" | "documentId"
  >,
) {
  const document = await ctx.db.get("fiscalDocuments", scope.documentId);
  if (
    !document?.publishedVersionId ||
    document.organizationId !== scope.organizationId ||
    document.companyId !== scope.companyId ||
    document.environment !== scope.environment ||
    document.fiscalKey !== scope.accessKey ||
    document.model !== "55" ||
    document.direction
  )
    return { code: "NOT_FOUND" as const };
  if (document.completeness === 2) return { code: "MANIFESTATION_XML_AVAILABLE" as const };
  const version = await ctx.db.get("documentVersions", document.publishedVersionId);
  const artifact = version ? await ctx.db.get("documentArtifacts", version.artifactId) : null;
  const [stream, company] = await Promise.all([
    artifact?.captureStreamId ? ctx.db.get("captureStreams", artifact.captureStreamId) : null,
    ctx.db.get("companies", scope.companyId),
  ]);
  const source = artifact ? originalSourceOf(artifact) : null;
  // The `resNFe` does not name its recipient: what proves it is this company is the query that
  // brought it, made with the company's own CNPJ.
  if (
    document.completeness !== 1 ||
    version?.kind !== "summary" ||
    artifact?.source !== "distribution-xml" ||
    !source ||
    !company ||
    stream?.companyId !== company._id ||
    stream.environment !== scope.environment ||
    stream.identity !== company.cnpj
  )
    return { code: "MANIFESTATION_NOT_ELIGIBLE" as const };
  const status = document.fiscalSituation?.reportedStatus;
  if (status === "cancelled" || status === "denied" || status === "conflict")
    return { code: "MANIFESTATION_NOT_AUTHORIZED" as const };
  if (document.projectionState !== "ready")
    return { code: "MANIFESTATION_STATUS_PENDING" as const };
  return { code: null, source, cnpj: company.cnpj, stream };
}

/** When the service of the company asked to come back, `0` when it did not. */
export async function companyBlock(
  ctx: QueryCtx,
  scope: Pick<Doc<"nfeManifestations">, "companyId" | "environment">,
  now: number,
) {
  const block = await ctx.db
    .query("nfeManifestationSends")
    .withIndex("by_companyId_and_environment_and_blockedUntil", (q) =>
      q
        .eq("companyId", scope.companyId)
        .eq("environment", scope.environment)
        .gt("blockedUntil", now),
    )
    .order("desc")
    .first();
  return block?.blockedUntil ?? 0;
}

export type Step =
  /** An answer is kept and nobody read it: read it before anything else. */
  | { kind: "read"; sendId: Id<"nfeManifestationSends"> }
  | { kind: "wait"; code: string; until: number }
  /** `event` repeats a send of unknown fate; `null` signs a new one from the original. */
  | { kind: "send"; event: string; signer: Id<"certificates"> | undefined }
  | { kind: "send"; event: null; note: { source: OriginalSource; cnpj: string } }
  | { kind: "stop"; code: string; registered: boolean };
type OriginalSource = NonNullable<ReturnType<typeof originalSourceOf>>;

const MINUTE = 60_000;
/**
 * The single decision of an awareness operation, taken again in `prepare` and in the mutation that
 * marks each send. It reads every send of the row, also those of operations before this one, so an
 * event of unknown fate is never followed by a different one.
 */
export async function decide(
  ctx: MutationCtx,
  op: Doc<"operations">,
  now = Date.now(),
): Promise<Step> {
  const stop = (code: string, registered = false): Step => ({ kind: "stop", code, registered });
  const row = await manifestationOf(ctx, op);
  if (!row) return stop("MANIFESTATION_NOT_FOUND");
  if (row.operationId !== op._id) return stop("MANIFESTATION_SUPERSEDED");
  const sends = await sendsOf(ctx, row._id);
  const unread = sends.findLast((s) => s.answeredAt !== undefined && s.readAt === undefined);
  if (unread) return { kind: "read", sendId: unread._id };
  const outcome = outcomeOf(sends);
  if (isSettled(outcome) && "code" in outcome)
    return stop(outcome.code ?? "MANIFESTATION_SETTLED", isRegistered(outcome));
  const uncertain = outcome.state === "uncertain";
  if (row.checking && !uncertain) return stop("MANIFESTATION_CHECKED");

  const refused = await manifestRefusal(ctx, op, now);
  if (refused === "CERTIFICATE_CHANGED") return { kind: "wait", code: refused, until: now };
  if (refused) return stop(refused);

  const expiresAt = row.requestedAt + REQUEST_WINDOW_MS;
  const mine = sends.filter((s) => s.request === row.request);
  const sent = mine.filter(maySent);
  const last = sends.at(-1);
  const answer = sent.at(-1);
  // A refusal that does not ask to come back ends the request, also while an earlier send keeps
  // the result uncertain: repeating it is for a person to decide.
  if (answer && isLegible(answer) && (answer.status || !isBusy(answer.batchStatus)))
    return stop(answer.status ?? answer.batchStatus ?? "MANIFESTATION_RESPONSE_INVALID");
  if (
    now >= expiresAt ||
    sends.length >= ROW_SENDS ||
    sent.length >= (uncertain ? UNCERTAIN_SENDS : REQUEST_SENDS) ||
    mine.length - sent.length >= UNSENT_ATTEMPTS
  )
    return stop("MANIFESTATION_ATTEMPTS_EXHAUSTED");

  let until = Math.max(last?.deadline ?? 0, await companyBlock(ctx, row, now));
  if (last && mine.includes(last)) {
    if (!maySent(last)) until = Math.max(until, last.startedAt + FIRST_RESEND_MS);
    else if (isUncertain(last))
      until = Math.max(
        until,
        last.startedAt + (sent.length === 1 ? FIRST_RESEND_MS : MANIFEST_HOUR),
      );
  }
  if (until > now) {
    const code = answer && "code" in outcome && outcome.code ? outcome.code : "SOURCE_COOLDOWN";
    return until >= expiresAt
      ? stop("MANIFESTATION_ATTEMPTS_EXHAUSTED")
      : { kind: "wait", code, until };
  }
  if (uncertain) {
    const open = sends.find(isUncertain)!;
    return { kind: "send", event: open.event, signer: open.signerCertificateId };
  }
  // A new event goes under the terms in force, which its own request had to find accepted;
  // repeating one stays under those it was sent with.
  if (row.terms !== MANIFEST_TERMS_VERSION) return stop("MANIFESTATION_TERMS_REQUIRED");
  const note = await noteForAwareness(ctx, row);
  if (note.code === "MANIFESTATION_STATUS_PENDING")
    return { kind: "wait", code: note.code, until: now + MINUTE };
  if (note.code !== null) return stop(note.code);
  return { kind: "send", event: null, note: { source: note.source, cnpj: note.cnpj } };
}

export const outcomeValue = v.union(
  v.object({
    state: v.literal("registered"),
    code: v.string(),
    protocol: v.union(v.string(), v.null()),
    registeredAt: v.union(v.string(), v.null()),
  }),
  v.object({ state: v.literal("already-registered"), code: v.string() }),
  v.object({ state: v.literal("uncertain"), code: v.union(v.string(), v.null()) }),
  v.object({ state: v.literal("rejected"), code: v.string() }),
  v.object({ state: v.literal("not-processed"), code: v.string() }),
  v.object({ state: v.literal("not-sent") }),
);
export type OutcomeValue = Infer<typeof outcomeValue>;

/** The current terms accepted for the company, by anyone who could accept them. */
export const acceptedManifestTerms = (ctx: QueryCtx, companyId: Id<"companies">, version: string) =>
  ctx.db
    .query("nfeManifestationTerms")
    .withIndex("by_companyId_and_version", (q) =>
      q.eq("companyId", companyId).eq("version", version),
    )
    .first();
