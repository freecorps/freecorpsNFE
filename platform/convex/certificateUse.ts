import { v, type Infer, type VString } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { buildSha } from "./buildInfo";
import schema from "./schema";
import { companyArchived } from "./lib/companyArchive";
import { claimFields } from "./lib/operationValues";
import {
  activeClaim,
  answerStored,
  executionAllowed,
  markEffectSent,
  type Claim,
} from "./lib/operationCore";
import { certificateAudit, certificateHead, certificateUsable } from "./lib/certificateAccess";
import { requirePlatformEnvironment } from "./environment";
import { baseEnvironment } from "./lib/environmentAccess";
import { issuanceReleaseState } from "./lib/issuanceRelease";
import { fiscalProofAllowed } from "./lib/fiscalProof";
import {
  attemptUsageKey,
  deferralAudit,
  isCaptureKey,
  isNfseCapture,
  isStreamQuery,
} from "./lib/captureValues";
import {
  requireActivePlan,
  requireCapturePlan,
  usageError,
  type UsageError,
} from "./lib/usageCore";
import { cancelEventTask, cancelTask, issueTask, sefinApiOf } from "./lib/issuanceValues";
import { issuanceCertificateAllowed, restrictedTransportAllowed } from "./lib/issuanceCore";
import { FREECORPS_OPERATOR, operatorAndReason } from "./lib/issuanceGate";
import { nfeCertificateAllowed } from "./lib/nfeIssuanceCore";
import { nfeCancelTask, nfeIssueTask, nfeVoidTask } from "./lib/nfeIssuanceValues";
import { MANIFEST_ACTION, answeredSend, manifestRefusal } from "./lib/manifestation";
import { isManifestTask } from "./lib/manifestationValues";
import { cutByVariable } from "./lib/captureAttention";
import {
  NFSE_SITE_CAPTURE_ACTION,
  SITE_CAPTURE_ACTION,
  isSiteCaptureQuery,
  siteCaptureDecision,
  siteCapturePin,
  type SiteCaptureDecision,
} from "./lib/siteCapture";

/**
 * Each purpose is audited under its own action. The capture proof counts its budget over
 * `transport`; the NFS-e issuance in the restricted production (`nfse-transport`), in the fiscal
 * production (`nfse-production`) and the operator probe (`nfse-probe`) never spend it, and the
 * capture policy never authorizes them.
 */
const NFSE_TRANSPORT = "nfse-transport";
const NFSE_PRODUCTION = "nfse-production";
const NFSE_PROBE = "nfse-probe";
const NFSE_PROBE_PRODUCTION = "nfse-probe-production";
const nfseAction = (op: Doc<"operations">) =>
  op.environment === "production" ? NFSE_PRODUCTION : NFSE_TRANSPORT;

/** The site capture counts its ceiling over its own action; the #50 budget stays on `transport`. */
const captureAction = (op: Doc<"operations">) =>
  isSiteCaptureQuery(op)
    ? isNfseCapture(op.task)
      ? NFSE_SITE_CAPTURE_ACTION
      : SITE_CAPTURE_ACTION
    : "transport";
/** A query of the distribution: the stream's or a key recovery's (#548). */
const isCaptureQuery = (op: Doc<"operations">) => isStreamQuery(op.task) || isCaptureKey(op.task);

const isNfseTask = (op: Doc<"operations">) =>
  [issueTask, cancelTask, cancelEventTask].some(
    (task) =>
      op.task.name === task.name &&
      op.task.executor === task.executor &&
      op.task.reconciler === task.reconciler,
  );
/**
 * The NF-e 55 issuance (#594) and its cancellation and voiding (#595) in the SEFAZ homologation,
 * audited apart from the NFS-e.
 */
const NFE_TRANSPORT = "nfe-transport";
const isNfeTask = (op: Doc<"operations">) =>
  [nfeIssueTask, nfeCancelTask, nfeVoidTask].some(
    (task) =>
      op.task.name === task.name &&
      op.task.executor === task.executor &&
      op.task.reconciler === task.reconciler,
  );
const actorOf = (op: Doc<"operations">) =>
  op.sourceKeyId
    ? `key:${op.sourceKeyId}`
    : op.sourceStripeConnectionId
      ? `stripe:${op.sourceStripeConnectionId}`
      : (op.sourceCaptureReleaseId ?? op.sourceNfseCaptureReleaseId)
        ? `release:${op.sourceCaptureReleaseId ?? op.sourceNfseCaptureReleaseId}`
        : `membership:${op.sourceMembershipId}`;

/**
 * Why the vault refused a transport: the code the operation pauses with or, with `defer`, waits
 * with until `defer.until`, audited on the stream as `defer.audit`. `cut` is whether a capture
 * refusal was the Freecorps cut by variable (`cutByVariable`), read with the reading that
 * decided the code: `refusedBeforeSend` runs in another transaction, when the variables may be
 * back (#601).
 */
type RefusalCode =
  | "OPERATION_CHANGED"
  | "CERTIFICATE_UNAVAILABLE"
  | "ACCESS_REVOKED"
  | "CERTIFICATE_CHANGED"
  | "SOURCE_COOLDOWN"
  | "FISCAL_PROOF_DENIED"
  | Exclude<SiteCaptureDecision, { allowed: true } | { deferUntil: number }>["code"]
  | NonNullable<Awaited<ReturnType<typeof manifestRefusal>>>
  | UsageError;
const refusal = v.object({
  // Only the type is narrower, for the panel to know every code it may show (#1436).
  refused: v.string() as VString<RefusalCode>,
  defer: v.optional(v.object({ until: v.number(), audit: deferralAudit })),
  cut: v.optional(v.boolean()),
});
type Refusal = Infer<typeof refusal>;

/**
 * The vault's decision for one attempt, audited once as `authorized` or `denied`. A refusal says
 * why, so the caller of a transport can tell a pause from a deferral (#421).
 */
async function authorizeUse(
  ctx: MutationCtx,
  args: Claim,
): Promise<{ certificate: Doc<"certificates"> } | Refusal> {
  const op = await activeClaim(ctx, args);
  // With the answer stored nothing leaves any more, so the vault has nothing to open (#1066).
  if (!op || answerStored(op)) return { refused: "OPERATION_CHANGED" };
  const cert = op.certificate ? await ctx.db.get("certificates", op.certificate.id) : null;
  if (!cert) return { refused: "CERTIFICATE_UNAVAILABLE" };
  if (isNfeTask(op)) {
    // Its own policy (ADR 0016, §7): the SEFAZ homologation of a listed company, never the
    // capture's nor the NFS-e's; without this branch the capture fallback would open the A1.
    const allowed = (await executionAllowed(ctx, op)) && (await nfeCertificateAllowed(ctx, op));
    await certificateAudit(
      ctx,
      cert,
      NFE_TRANSPORT,
      allowed ? "authorized" : "denied",
      actorOf(op),
      op._id,
    );
    return allowed ? { certificate: cert } : { refused: "ACCESS_REVOKED" };
  }
  if (isNfseTask(op)) {
    // Independent of FISCAL_ENV, which belongs to the capture: the hosted installation keeps
    // it `disabled` and the NFS-e policy has its own variables (`restrictedTransportAllowed`).
    const allowed =
      (await executionAllowed(ctx, op)) && (await issuanceCertificateAllowed(ctx, op));
    await certificateAudit(
      ctx,
      cert,
      nfseAction(op),
      allowed ? "authorized" : "denied",
      actorOf(op),
      op._id,
    );
    return allowed ? { certificate: cert } : { refused: "ACCESS_REVOKED" };
  }
  if (isManifestTask(op.task)) {
    // The awareness event (#590) has its own policy and action: the capture's hourly ceiling
    // neither counts it nor authorizes it.
    const refused = (await manifestRefusal(ctx, op)) ?? null;
    await certificateAudit(
      ctx,
      cert,
      MANIFEST_ACTION,
      refused ? "denied" : "authorized",
      actorOf(op),
      op._id,
    );
    return refused ? { refused } : { certificate: cert };
  }
  // The local profile already demands the loopback backend (`requirePlatformEnvironment`).
  const platform = requirePlatformEnvironment();
  const localSynthetic = platform.local && platform.fiscalEnv === "disabled";
  // Recheck capture even after real transport is disabled: an in-flight action
  // must not acquire the certificate using its earlier environment snapshot.
  // Fiscal production is reachable only through the #50 proof policy.
  // The hosted site's production capture has its own policy (ADR 0007, phase 4).
  const needsProof = platform.fiscalEnv !== "disabled" || isCaptureQuery(op);
  let refused: Refusal | null = null;
  if (!(await executionAllowed(ctx, op))) {
    // Told apart as the claim does: the access fell, or the pinned A1 is no longer usable. On
    // the site, an A1 renewed since the claim is not a stop: the next claim pins it (#418).
    if (!(await executionAllowed(ctx, { ...op, certificate: undefined })))
      refused = { refused: "ACCESS_REVOKED" };
    else if (isSiteCaptureQuery(op) && (await siteCapturePin(ctx, op)))
      refused = {
        refused: "CERTIFICATE_CHANGED",
        defer: { until: Date.now(), audit: "query_deferred" },
      };
    else refused = { refused: "CERTIFICATE_UNAVAILABLE" };
  } else if (needsProof && !localSynthetic) {
    if (isSiteCaptureQuery(op)) {
      // The hourly ceiling and the general stop postpone, as in `prepare`; the wait is the
      // source window's (`SOURCE_COOLDOWN`).
      const decision = await siteCaptureDecision(ctx, op, cert._id);
      if (!decision.allowed)
        refused =
          "deferUntil" in decision
            ? {
                refused: "SOURCE_COOLDOWN",
                defer: { until: decision.deferUntil, audit: decision.audit },
              }
            : { refused: decision.code };
    } else if (!(await fiscalProofAllowed(ctx, platform, op, cert)))
      refused = { refused: "FISCAL_PROOF_DENIED" };
  }
  // A new production query whose plan was withdrawn or ended after `prepare` does not leave
  // (#429): it pauses before the request, as any refusal here, and `refusedBeforeSend` gives
  // back what it charged. One reconciling an uncertain query was admitted under that query's key.
  if (!refused && isCaptureQuery(op) && op.usageCaptureKey === attemptUsageKey(op))
    refused = await capturePlanRefusal(ctx, op);
  const service = isNfseCapture(op.task) ? "nfse-distribution" : "nfe-distribution";
  if (refused)
    refused = {
      ...refused,
      cut: cutByVariable({ environment: op.environment, service }, refused.refused),
    };
  await certificateAudit(
    ctx,
    cert,
    captureAction(op),
    refused ? "denied" : "authorized",
    actorOf(op),
    op._id,
  );
  return refused ?? { certificate: cert };
}

async function capturePlanRefusal(ctx: MutationCtx, op: Doc<"operations">) {
  try {
    await requireCapturePlan(ctx, op.organizationId, op.environment);
    if (op.environment === "production") await requireActivePlan(ctx, op.organizationId);
    return null;
  } catch (error) {
    const code = usageError(error);
    if (!code) throw error;
    return { refused: code };
  }
}

/** The certificate of the claimed attempt, or null when the vault refuses it. */
export const authorize = internalMutation({
  args: claimFields,
  returns: v.union(schema.doc("certificates"), v.null()),
  handler: async (ctx, args) => {
    const decision = await authorizeUse(ctx, args);
    return "certificate" in decision ? decision.certificate : null;
  },
});

/**
 * `authorize` for a transport (`transportWithCertificate`): the same decision and audit and, on
 * a refusal, its reason, so the capture pauses with that code or waits until `defer.until`
 * instead of taking a request that never left for an uncertain one (#421).
 */
export const authorizeTransport = internalMutation({
  args: claimFields,
  returns: v.union(v.object({ certificate: schema.doc("certificates") }), refusal),
  handler: (ctx, args) => authorizeUse(ctx, args),
});
export const complete = internalMutation({
  args: { ...claimFields, result: v.union(v.literal("success"), v.literal("failed")) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const op = await ctx.db.get("operations", args.operationId);
    if (!op?.certificate) return false;
    // An awareness whose answer is kept ended its use well, even if the operation already closed by
    // that answer or lost its access meanwhile (#590).
    const answered =
      isManifestTask(op.task) && args.result === "success" ? await answeredSend(ctx, args) : null;
    const cert = await ctx.db.get("certificates", answered?.certificateId ?? op.certificate.id);
    const claimed = await activeClaim(ctx, args);
    // Success or failure, the request may have left: the attempt can no longer be abandoned as
    // one that sent nothing, even when its access fell meanwhile.
    if (claimed) await markEffectSent(ctx, claimed);
    const current = !!answered || (!!claimed && (await executionAllowed(ctx, op)));
    if (cert)
      await certificateAudit(
        ctx,
        cert,
        isNfeTask(op)
          ? NFE_TRANSPORT
          : isNfseTask(op)
            ? nfseAction(op)
            : isManifestTask(op.task)
              ? MANIFEST_ACTION
              : captureAction(op),
        current ? args.result : "stale",
        actorOf(op),
        op._id,
      );
    return current;
  },
});

const probeArgs = {
  organizationId: v.id("organizations"),
  companyId: v.id("companies"),
  operator: v.string(),
  reason: v.string(),
};
const probeKind = v.union(v.literal("probe"), v.literal("verify-issued"));
const probeEnvironment = v.union(v.literal("producao-restrita"), v.literal("producao"));
const probeRead = v.object({
  target: v.string(),
  host: v.string(),
  outcome: v.string(),
  httpStatus: v.union(v.number(), v.null()),
});
/** The certificate audit of a probe says which world the customer's A1 was used against. */
const probeAction = (environment: "producao-restrita" | "producao") =>
  environment === "producao" ? NFSE_PROBE_PRODUCTION : NFSE_PROBE;

/**
 * The probe history row of Freecorps: the GitHub login stays here, never in the audit. The start
 * records the deployment from the profile; the completion repeats the start's, so a profile that
 * changed during the requests never loses the record of what was already sent.
 */
async function probeEvent(
  ctx: MutationCtx,
  fields: Omit<Doc<"issuanceProbeEvents">, "_id" | "_creationTime" | "buildSha" | "createdAt">,
) {
  return ctx.db.insert("issuanceProbeEvents", { ...fields, buildSha, createdAt: Date.now() });
}

type ProbeRequest = {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  kind: "probe" | "verify-issued";
  issuanceId?: Id<"issuances">;
  /** The world a `probe` reads; `verify-issued` reads the world that authorized the issuance. */
  environment?: "producao-restrita" | "producao";
  /** A `probe` that reads the company's document queue (`issuanceProbe.distribution`). */
  distribution?: boolean;
};

/**
 * Whether the probe may run, and why not. The production reads only on the site (sandbox base), for
 * a company whose issuance was released in the console, even if withdrawn since (ADR 0013); the
 * restricted production under the sandbox variables (`restrictedTransportAllowed`). `verify-issued`
 * reads an issuance authorized or cancelled by the Sefin Nacional (`sefin-nacional`), with its
 * access key, in the world that authorized it: in `production`, frozen for `producao`, under the
 * production rule; in `sandbox`, frozen for `producao-restrita`, under the same sandbox variables
 * as the probe (#244). The certificate must be active, usable and sealed.
 */
async function probePolicy(ctx: MutationCtx, args: ProbeRequest) {
  const platform = requirePlatformEnvironment();
  // A refusal before the issuance is read records the production, as before the restricted read.
  let environment: "producao-restrita" | "producao" =
    args.kind === "verify-issued" ? "producao" : (args.environment ?? "producao-restrita");
  const { deploymentUrl } = platform;
  const denied = (code: string, cert: Doc<"certificates"> | null = null) => ({
    deploymentUrl,
    environment,
    code,
    cert,
    issuance: null,
  });
  const company = await ctx.db.get("companies", args.companyId);
  if (!company || company.organizationId !== args.organizationId) return denied("NOT_FOUND");
  if (company.kind === "demonstration") return denied("ISSUANCE_DEMONSTRATION_DENIED");
  // Reading the queue of an archived company is new work (#1040); proving the connection and
  // checking an issued invoice are not.
  if (args.distribution && companyArchived(company)) return denied("COMPANY_ARCHIVED");
  let issuance: Doc<"issuances"> | null = null;
  if (args.kind === "verify-issued") {
    issuance = args.issuanceId ? await ctx.db.get("issuances", args.issuanceId) : null;
    if (
      !issuance ||
      issuance.organizationId !== args.organizationId ||
      issuance.companyId !== args.companyId
    )
      return denied("NOT_FOUND");
    // The issuance's own world from here on, so a refusal of a sandbox one is not recorded as
    // a read of production.
    environment = issuance.environment === "production" ? "producao" : "producao-restrita";
    const frozen = environment === "producao" ? "producao" : "producao-restrita";
    if (
      issuance.transport !== frozen ||
      issuance.target !== "sefin-nacional" ||
      !["authorized", "cancelled"].includes(issuance.state) ||
      !issuance.accessKey
    )
      return denied("ISSUANCE_NOT_AUTHORIZED");
  }
  const head = await certificateHead(ctx, args.companyId);
  const cert = head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
  if (
    !cert?.envelope ||
    !cert.metadata ||
    !(await certificateUsable(ctx, args, { id: cert._id, version: cert.version }, Date.now()))
  )
    return denied("CERTIFICATE_UNAVAILABLE");
  const allowed =
    environment === "producao"
      ? baseEnvironment() === "sandbox" &&
        ["released", "withdrawn"].includes(await issuanceReleaseState(ctx, company))
      : restrictedTransportAllowed(args.companyId);
  if (!allowed) return denied("ISSUANCE_PROBE_DISABLED", cert);
  return { deploymentUrl, environment, code: null, cert, issuance };
}

/**
 * Operator probe of the NFS-e transport (`issuanceProbe.verify` and `verifyIssued`): read-only
 * consultations with the company's active A1, without an operation. Once the operator and the
 * reason are valid, every answer goes to the probe history, with the GitHub login: a refusal too
 * (another organization, company or issuance, a demonstration company, no usable certificate, out
 * of the policy), as a `denied` row with its `code`, so nobody probes without a trace. The use of
 * the certificate is audited for the customer with the generic operator, as `nfse-probe` or, on
 * the fiscal production, `nfse-probe-production`.
 */
export const authorizeProbe = internalMutation({
  args: {
    ...probeArgs,
    kind: probeKind,
    issuanceId: v.optional(v.id("issuances")),
    environment: v.optional(probeEnvironment),
    distribution: v.optional(v.boolean()),
  },
  returns: v.union(
    v.object({
      certificate: schema.doc("certificates"),
      eventId: v.id("issuanceProbeEvents"),
      environment: probeEnvironment,
      issuance: v.union(
        v.object({
          id: v.id("issuances"),
          dpsId: v.string(),
          accessKey: v.string(),
          sefinApi: v.union(v.literal("v2"), v.null()),
          /** The site recorded the cancellation as registered by the authority. */
          cancelled: v.boolean(),
        }),
        v.null(),
      ),
    }),
    v.object({ denied: v.string() }),
  ),
  handler: async (ctx, args) => {
    const { operator, reason } = operatorAndReason(args);
    const policy = await probePolicy(ctx, args);
    if (policy.cert)
      await certificateAudit(
        ctx,
        policy.cert,
        probeAction(policy.environment),
        policy.code ? "denied" : "authorized",
        FREECORPS_OPERATOR,
      );
    const eventId = await probeEvent(ctx, {
      deployment: policy.deploymentUrl,
      organizationId: args.organizationId,
      companyId: args.companyId,
      kind: args.kind,
      environment: policy.environment,
      result: policy.code ? "denied" : "authorized",
      ...(policy.code ? { code: policy.code } : {}),
      operator,
      reason,
      ...(args.issuanceId ? { issuanceId: args.issuanceId } : {}),
    });
    if (policy.code || !policy.cert) return { denied: policy.code ?? "CERTIFICATE_UNAVAILABLE" };
    return {
      certificate: policy.cert,
      eventId,
      environment: policy.environment,
      issuance: policy.issuance
        ? {
            id: policy.issuance._id,
            dpsId: policy.issuance.dpsId,
            accessKey: policy.issuance.accessKey!,
            sefinApi: sefinApiOf(policy.issuance.snapshot) ?? null,
            cancelled: policy.issuance.state === "cancelled",
          }
        : null,
    };
  },
});

/**
 * Closes a probe run opened by `authorizeProbe`: once, for an `authorized` row of the same
 * company and certificate. Operator, reason, kind and environment come from that row, never from
 * the caller.
 */
export const completeProbe = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    eventId: v.id("issuanceProbeEvents"),
    certificateId: v.id("certificates"),
    version: v.number(),
    result: v.union(v.literal("success"), v.literal("failed")),
    reads: v.array(probeRead),
    single: v.optional(v.union(v.boolean(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const started = await ctx.db.get("issuanceProbeEvents", args.eventId);
    const cert = await ctx.db.get("certificates", args.certificateId);
    if (
      !started ||
      started.result !== "authorized" ||
      started.companyId !== args.companyId ||
      started.organizationId !== args.organizationId ||
      !cert ||
      cert.companyId !== args.companyId ||
      cert.organizationId !== args.organizationId
    )
      return null;
    const closed = await ctx.db
      .query("issuanceProbeEvents")
      .withIndex("by_startedId", (q) => q.eq("startedId", started._id))
      .first();
    if (closed) return null;
    const current =
      cert.version === args.version &&
      (await certificateUsable(ctx, args, { id: cert._id, version: args.version }, Date.now()));
    const result = current ? args.result : "stale";
    await certificateAudit(ctx, cert, probeAction(started.environment), result, FREECORPS_OPERATOR);
    await probeEvent(ctx, {
      deployment: started.deployment,
      organizationId: started.organizationId,
      companyId: started.companyId,
      kind: started.kind,
      environment: started.environment,
      result,
      operator: started.operator,
      reason: started.reason,
      ...(started.issuanceId ? { issuanceId: started.issuanceId } : {}),
      startedId: started._id,
      reads: args.reads,
      ...(args.single !== undefined ? { single: args.single } : {}),
    });
    return null;
  },
});

/**
 * Which NFS-e read from the ADN distribution came out of this site (#16): an issuance of the
 * company in `production` with the same DPS Id and access key. Looked up by the series and number
 * inside the DPS Id (`DPS` + municipality 7, kind 1, registration 14, series 5, number 15), the
 * profile keeping the series without leading zeros. Bounded by the probe's reads.
 */
export const probeIssuedHere = internalQuery({
  args: {
    companyId: v.id("companies"),
    notes: v.array(v.object({ dpsId: v.string(), accessKey: v.string() })),
  },
  returns: v.array(v.boolean()),
  handler: async (ctx, args) => {
    if (args.notes.length > 300) throw new Error("PROBE_NOTES_LIMIT");
    const found: boolean[] = [];
    for (const { dpsId, accessKey } of args.notes) {
      const match = /^DPS\d{8}[0-9A-Z]{14}(\d{5})(\d{15})$/.exec(dpsId);
      const issuance = match
        ? await ctx.db
            .query("issuances")
            .withIndex("by_companyId_and_environment_and_series_and_number", (q) =>
              q
                .eq("companyId", args.companyId)
                .eq("environment", "production")
                .eq("series", String(Number(match[1])))
                .eq("number", Number(match[2])),
            )
            .take(10)
        : [];
      found.push(issuance.some((row) => row.dpsId === dpsId && row.accessKey === accessKey));
    }
    return found;
  },
});
