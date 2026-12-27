import { cancelReasonsOf, dhBrasilia } from "@freecorps/fiscal-nfse/pure";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { companyArchived, refuseArchivedRequest } from "./lib/companyArchive";
import { baseEnvironment } from "./lib/environmentAccess";
import { capacityAdmission, checkCapacity, reserveCapacity } from "./lib/capacityCore";
import { activePlanRefusal, productionPlanMissing, requireProductionPlan } from "./lib/usageCore";
import { termsOfUseRefusal } from "./lib/termsOfUse";
import {
  buildSnapshot,
  cnpjFitsRoute,
  municipalReadingsFor,
  dpsIdOf,
  hasSimulationMarker,
  ISSUANCE_BLOCKERS,
  issRateRule,
  profileTarget,
  issuanceAccess,
  issuanceBlocker,
  issuanceCertificate,
  issuanceEvent,
  issuanceView,
  invoiceDateRule,
  issuerRefusals,
  normalizeIssuanceInput,
  PRODUCTION_TARGET,
  productionRequestRefusal,
  reserveDpsNumber,
  scopeOf,
  scopedIssuance,
  transportModeFor,
  type IssuanceBlockerCause,
  type IssuanceScope,
  type ProductionPurpose,
} from "./lib/issuanceCore";
import { hasControl } from "./lib/nfseProfileRules";
import {
  cancelReason,
  cancelTask,
  issuanceInput,
  issuanceView as issuanceViewValidator,
  issueTask,
  type IssuanceInput,
  type IssuanceView,
  type TransportMode,
} from "./lib/issuanceValues";
import { nfseProfileOf } from "./lib/nfseProfile";
import { municipalAdhesionRefusal, requireMunicipalAdhesion } from "./lib/municipalAdhesion";
import { recordAudit } from "./lib/operationalAudit";
import { scopeFields } from "./lib/operationValues";
import { boundedPagination, deny } from "./lib/organizationAccess";
import { paginateBound } from "./lib/boundCursor";
import { sha256Hex } from "./lib/sha256";

/**
 * Internal API of the NFS-e issuance (ADR 0004, phase 2). The REST routes (`issuanceRest.ts`)
 * and the console call these helpers or the internal functions below. Every entry checks
 * access itself: `organizationId`, `projectId` and `companyId` are selectors, never proof.
 */
const requestResult = v.object({ reused: v.boolean(), issuance: issuanceViewValidator });
/**
 * The key or the Stripe connection is checked again by `operations.reserve`, which records it as
 * the operation source. Without either, the caller is a console member.
 */
const keyArg = (keyHash?: string, connectionId?: Id<"stripeConnections">) => ({
  ...(keyHash !== undefined ? { keyHash } : {}),
  ...(connectionId !== undefined ? { connectionId } : {}),
});

/**
 * Closed for every company unless its manager released the fiscal issuance in the console
 * (ADR 0013). Checked right after the caller's access (organization, project, company, grant,
 * scope, environment), never before: whoever lacks access gets the same answer whether the
 * release holds, was withdrawn or is cut, and cannot probe it; before the first release,
 * `production` does not exist for the company's issuance and every caller gets `NOT_FOUND`. Only the hosted site issues in `production`: elsewhere, such
 * as the #50 capture target, whose environment is `production` too, the request ends as
 * `NOT_FOUND` before any number is reserved. A new invoice needs the release to hold; a
 * cancellation also goes on after the company withdraws it, never after a Freecorps block or the
 * general cut (`issuanceReleaseState`).
 */
async function productionGateRefusal(
  ctx: QueryCtx,
  scope: IssuanceScope,
  purpose: ProductionPurpose,
) {
  if (scope.environment !== "production") return null;
  if (baseEnvironment() !== "sandbox") return deny("NOT_FOUND");
  const company = { _id: scope.companyId, organizationId: scope.organizationId };
  return productionRequestRefusal(ctx, company, purpose);
}
async function requireProductionGate(
  ctx: QueryCtx,
  scope: IssuanceScope,
  purpose: ProductionPurpose,
) {
  if (await productionGateRefusal(ctx, scope, purpose)) deny("ISSUANCE_PRODUCTION_DISABLED");
}

async function existingOperation(ctx: QueryCtx, scope: IssuanceScope, name: string, key: string) {
  return ctx.db
    .query("idempotencyRecords")
    .withIndex("by_organizationId_and_projectId_and_name_and_key", (q) =>
      q
        .eq("organizationId", scope.organizationId)
        .eq("projectId", scope.projectId)
        .eq("name", name)
        .eq("key", key),
    )
    .unique();
}

const byOperation = (ctx: QueryCtx, operationId: Id<"operations">) =>
  ctx.db
    .query("issuances")
    .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
    .unique();
const issuanceOfOperation = async (ctx: MutationCtx, operationId: Id<"operations">) =>
  (await byOperation(ctx, operationId)) ?? deny("NOT_FOUND");

/**
 * The issuance a key of the project asked for. Keys are the project's, whatever the company: one
 * of another company or environment is not the caller's. Call it after the caller's access check.
 */
export async function issuanceOfKey(ctx: QueryCtx, scope: IssuanceScope, key: string) {
  const record = await existingOperation(ctx, scope, issueTask.name, key);
  const issuance = record ? await byOperation(ctx, record.operationId) : null;
  return issuance?.companyId === scope.companyId && issuance.environment === scope.environment
    ? issuance
    : null;
}

/** Certificate pinned to the operation when the DPS leaves for a real tax authority. */
async function certificatePin(ctx: MutationCtx, scope: IssuanceScope, mode: TransportMode) {
  if (mode === "simulated") return undefined;
  const found = await issuanceCertificate(ctx, scope, Date.now());
  return "pin" in found ? found.pin : deny("CERTIFICATE_UNAVAILABLE");
}

/**
 * Accepts an issuance request: validates it against the profile in force, freezes the fiscal
 * snapshot, reserves the DPS number and the `documents.issue` operation in one transaction.
 * The same idempotency key with the same request returns the original issuance (`reused`),
 * before the profile is consulted again; a different request with the key fails with
 * `IDEMPOTENCY_CONFLICT`.
 */
export async function requestIssuance(
  ctx: MutationCtx,
  scopeArgs: IssuanceScope,
  idempotencyKey: string,
  input: IssuanceInput,
  keyHash?: string,
  connectionId?: Id<"stripeConnections">,
  stripeNifGrant?: string,
): Promise<{ reused: boolean; issuance: IssuanceView }> {
  const scope = scopeOf(scopeArgs);
  const actor = await issuanceAccess(ctx, scope, "issue", keyHash, connectionId);
  const previous = await existingOperation(ctx, scope, issueTask.name, idempotencyKey);
  const company = await ctx.db.get("companies", scope.companyId);
  // Before the gate: archiving withdraws the release, and the gate would hide the cause (#1040).
  if (company) await refuseArchivedRequest(ctx, company, scope.environment, previous);
  await requireProductionGate(ctx, scope, "issue");
  const request = JSON.stringify(normalizeIssuanceInput(input));
  if (previous) {
    const replay: { operationId: Id<"operations">; reused: boolean } = await ctx.runMutation(
      internal.operations.reserve,
      { ...scope, ...keyArg(keyHash, connectionId), key: idempotencyKey, request, task: issueTask },
    );
    const issuance = await issuanceOfOperation(ctx, replay.operationId);
    return { reused: true, issuance: await issuanceView(ctx, issuance) };
  }
  // New fiscal work needs available stock. Previously admitted requests still reconcile above.
  await checkCapacity(ctx, scope.organizationId, "filesBytes", 1);
  await checkCapacity(ctx, scope.organizationId, "databaseBytes", 1);
  await requireProductionPlan(ctx, scope.organizationId, scope.environment);
  if (!company) return deny("NOT_FOUND");
  const profile = await nfseProfileOf(ctx, scope.companyId);
  const [refusal] = issuerRefusals(company, profile);
  if (refusal) return deny(ISSUANCE_BLOCKERS[refusal].refusal);
  // Only narrows the type: `issuerRefusals` already named a missing profile.
  if (!profile) return deny("NFSE_PROFILE_REQUIRED");
  const transport = transportModeFor(scope);
  const now = Date.now();
  const normalized = JSON.parse(request) as ReturnType<typeof normalizeIssuanceInput>;
  if (scope.environment === "production" && hasSimulationMarker(normalized.description))
    throw new ConvexError({ code: "ISSUANCE_FIELD_INVALID", field: "description" });
  // Route and validation happen before any number is reserved.
  const snapshot = buildSnapshot({
    request: normalized,
    company,
    profile,
    environment: scope.environment,
    transport,
    now,
    municipalReadings: await municipalReadingsFor(ctx, profile, normalized.activityCode, transport),
  });
  // Only the Sefin Nacional has real production here; another channel is never forced.
  if (scope.environment === "production" && snapshot.target !== PRODUCTION_TARGET)
    throw new ConvexError({
      code: "NFSE_ROUTE_UNSUPPORTED",
      reason: "ROUTE_PRODUCTION",
      message:
        "O canal da nota não tem emissão em produção na plataforma; só a Sefin Nacional tem.",
    });
  // A non-opting provider of a municipality that did not adhere to the Emissor Nacional (#814).
  await requireMunicipalAdhesion(ctx, {
    ...scope,
    transport,
    target: snapshot.target,
    municipalityCode: snapshot.profile.municipalityCode,
    simples: snapshot.profile.opSimpNac !== 1,
    now,
  });
  const certificate = await certificatePin(ctx, scope, transport);
  const reserved: { operationId: Id<"operations">; reused: boolean } = await ctx.runMutation(
    internal.operations.reserve,
    {
      ...scope,
      ...keyArg(keyHash, connectionId),
      key: idempotencyKey,
      request,
      task: issueTask,
      ...(stripeNifGrant ? { stripeNifGrant } : {}),
      ...(certificate ? { certificate } : {}),
    },
  );
  if (reserved.reused) {
    const issuance = await issuanceOfOperation(ctx, reserved.operationId);
    return { reused: true, issuance: await issuanceView(ctx, issuance) };
  }
  // At most 8 MiB DPS + 8 MiB authorized XML + 2 MiB best-effort DANFSe.
  await reserveCapacity(
    ctx,
    scope.organizationId,
    "filesBytes",
    `issuance:${reserved.operationId}`,
    18 * 1024 * 1024,
  );
  const series = snapshot.profile.dpsSeries;
  const number = await reserveDpsNumber(ctx, scope, series);
  const dpsId = dpsIdOf(snapshot, number);
  const frozen = JSON.stringify({ ...snapshot, series, number, dpsId });
  const issuanceId = await ctx.db.insert("issuances", {
    ...scope,
    operationId: reserved.operationId,
    state: "processing",
    transport,
    target: snapshot.target,
    series,
    number,
    dpsId,
    snapshot: frozen,
    snapshotSha256: await sha256Hex(frozen),
    submissions: 0,
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  const issuance = (await ctx.db.get("issuances", issuanceId))!;
  await issuanceEvent(ctx, issuance, "accepted", undefined, reserved.operationId);
  await recordAudit(ctx, {
    ...scope,
    actor,
    action: "issuance.accepted",
    target: issuanceId,
    operationId: reserved.operationId,
  });
  return { reused: false, issuance: await issuanceView(ctx, issuance) };
}

/**
 * Requests the cancellation (event e101101) of an authorized NFS-e. A cancellation already
 * registered or still in progress is returned as is (`reused`); after a rejected one, a new
 * request goes out with the next `sequence` (internal: the XSD has no `nPedRegEvento`).
 */
export async function requestCancellation(
  ctx: MutationCtx,
  scopeArgs: IssuanceScope,
  idempotencyKey: string,
  args: { issuanceId: string; reasonCode: Infer<typeof cancelReason>; reason: string },
  keyHash?: string,
  connectionId?: Id<"stripeConnections">,
): Promise<{ reused: boolean; issuance: IssuanceView }> {
  const scope = scopeOf(scopeArgs);
  const actor = await issuanceAccess(ctx, scope, "cancel", keyHash, connectionId);
  await requireProductionGate(ctx, scope, "cancel");
  const reason = args.reason.trim().replace(/\s+/g, " ");
  if (reason.length < 15 || reason.length > 255 || hasControl(reason))
    return deny("CANCEL_REASON_INVALID");
  // The simulator also reads the cancellation reason; in production it would go to a real event.
  if (scope.environment === "production" && hasSimulationMarker(reason))
    return deny("CANCEL_REASON_INVALID");
  const request = JSON.stringify({
    issuanceId: args.issuanceId,
    reasonCode: args.reasonCode,
    reason,
  });
  if (await existingOperation(ctx, scope, cancelTask.name, idempotencyKey)) {
    const replay: { operationId: Id<"operations">; reused: boolean } = await ctx.runMutation(
      internal.operations.reserve,
      {
        ...scope,
        ...keyArg(keyHash, connectionId),
        key: idempotencyKey,
        request,
        task: cancelTask,
      },
    );
    const cancellation = await ctx.db
      .query("issuanceCancellations")
      .withIndex("by_operationId", (q) => q.eq("operationId", replay.operationId))
      .unique();
    const issuance = cancellation ? await ctx.db.get("issuances", cancellation.issuanceId) : null;
    if (!issuance) return deny("NOT_FOUND");
    return { reused: true, issuance: await issuanceView(ctx, issuance) };
  }
  // A person cancels any issuance of the company; a key or a connection, only its project's.
  const issuance = await scopedIssuance(
    ctx,
    keyHash !== undefined || connectionId !== undefined
      ? scope
      : { ...scope, projectId: undefined },
    args.issuanceId,
  );
  if (!cancelReasonsOf(issuance.target).includes(args.reasonCode))
    return deny("CANCEL_REASON_NOT_ACCEPTED");
  const current = issuance.cancellationId
    ? await ctx.db.get("issuanceCancellations", issuance.cancellationId)
    : null;
  if (issuance.state === "cancelled" || current?.state === "processing")
    return { reused: true, issuance: await issuanceView(ctx, issuance) };
  if (issuance.state !== "authorized" || !issuance.accessKey)
    return deny("ISSUANCE_NOT_CANCELLABLE");
  // The event goes to the same world that authorized the invoice.
  const mode = transportModeFor(scope);
  if (mode !== issuance.transport) return deny("ISSUANCE_TRANSPORT_CHANGED");
  const certificate = await certificatePin(ctx, scope, mode);
  const reserved: { operationId: Id<"operations">; reused: boolean } = await ctx.runMutation(
    internal.operations.reserve,
    {
      ...scope,
      ...keyArg(keyHash, connectionId),
      key: idempotencyKey,
      request,
      task: cancelTask,
      ...(certificate ? { certificate } : {}),
    },
  );
  if (reserved.reused) return { reused: true, issuance: await issuanceView(ctx, issuance) };
  await reserveCapacity(
    ctx,
    scope.organizationId,
    "filesBytes",
    `issuance:${reserved.operationId}`,
    16 * 1024 * 1024,
  );
  const now = Date.now();
  const cancellationId = await ctx.db.insert("issuanceCancellations", {
    ...scope,
    issuanceId: issuance._id,
    operationId: reserved.operationId,
    // The issuance points to its last request and is written with each one: no count, no race.
    sequence: (current?.sequence ?? 0) + 1,
    reasonCode: args.reasonCode,
    reason,
    requestedAt: dhBrasilia(new Date(now)),
    state: "processing",
    submissions: 0,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.patch("issuances", issuance._id, {
    cancellationId,
    version: issuance.version + 1,
    updatedAt: now,
  });
  await issuanceEvent(ctx, issuance, "cancel_requested", undefined, reserved.operationId);
  await recordAudit(ctx, {
    ...scope,
    actor,
    action: "issuance.cancel_requested",
    target: issuance._id,
    operationId: reserved.operationId,
  });
  return {
    reused: false,
    issuance: await issuanceView(ctx, (await ctx.db.get("issuances", issuance._id))!),
  };
}

/**
 * What an API key learns before asking for an issuance (`GET /v1/issuance-readiness`): whether
 * a request for the company and environment would get past the checks that do not depend on the
 * request, and, when not, every blocker in the order the request meets them, so the first one is
 * the error the request would answer. Each blocker comes from the same predicate the request calls,
 * in its order: the archived company, the production gate, the capacity admission of the
 * organization (plan, term and inventory, before any volume is counted), the production plan, the
 * company and its profile, the A1 of a real transport, then what `operations.reserve` checks
 * (plan term, terms of use). Route,
 * IBS/CBS, Campinas fields, dates and amounts depend on the request; whether the volume fits the
 * stock, the quotas and the rate depends on it and on the moment: only the request checks them.
 * It also lists the profile's activities with what a request needs from them. Access is the
 * request's own (`documents:issue`, environment, company in the key, active grant), an archived
 * organization gets the same refusal, and a production that does not exist for the company
 * answers `NOT_FOUND` here too. `now` is the instant the validities are read at, from the caller:
 * a query does not read the clock.
 */
export async function issuanceReadiness(
  ctx: QueryCtx,
  scopeArgs: IssuanceScope,
  keyHash: string,
  now: number,
) {
  const scope = scopeOf(scopeArgs);
  await issuanceAccess(ctx, scope, "issue", keyHash);
  const gate = await productionGateRefusal(ctx, scope, "issue");
  // `checkCapacity` of the request, without the quantity: the files and the database bytes share
  // the same plan and inventory.
  const capacity = (await capacityAdmission(ctx, scope.organizationId, "filesBytes", now)).refusal;
  const company = await ctx.db.get("companies", scope.companyId);
  if (!company) return deny("NOT_FOUND");
  const profile = await nfseProfileOf(ctx, scope.companyId);
  const transport = transportModeFor(scope);
  const certificate = transport === "simulated" ? null : await issuanceCertificate(ctx, scope, now);
  const target = profile && profileTarget(profile, now);
  const causes = new Set<IssuanceBlockerCause>([
    ...(companyArchived(company) ? (["COMPANY_ARCHIVED"] as const) : []),
    ...(gate ? [gate] : []),
    ...(capacity ? [capacity] : []),
    ...((await productionPlanMissing(ctx, scope.organizationId, scope.environment))
      ? (["PLAN_WITHOUT_PRODUCTION"] as const)
      : []),
    ...issuerRefusals(company, profile),
    // `buildSnapshot`, after the route. In production every target has one layout, so a profile
    // without a single target answers too.
    ...(profile && !cnpjFitsRoute(company.cnpj, target ?? PRODUCTION_TARGET, transport)
      ? (["ISSUER_CNPJ_UNSUPPORTED"] as const)
      : []),
    // `requireMunicipalAdhesion`, after the route and before the certificate; only when every
    // activity of the profile goes to the same target, so the answer holds for any activityCode.
    ...(profile &&
    (await municipalAdhesionRefusal(ctx, {
      transport,
      target: target ?? "",
      municipalityCode: profile.municipalityCode,
      simples: profile.opSimpNac !== 1,
      now,
    })) !== null
      ? (["MUNICIPALITY_NOT_ADHERENT"] as const)
      : []),
    ...(certificate && "cause" in certificate ? [certificate.cause] : []),
  ]);
  // `operations.reserve`, after the snapshot and the certificate; the same plan state counts once.
  const active = await activePlanRefusal(ctx, scope.organizationId, now);
  if (active) causes.add(active);
  if (await termsOfUseRefusal(ctx, scope.organizationId, now)) causes.add("TERMS_OF_USE_REQUIRED");
  return {
    companyId: scope.companyId,
    environment: scope.environment,
    transport,
    // Only the production transport gives the invoice fiscal validity; the sandbox simulates it
    // or, for an allowed company, talks to the tax authority's homologation.
    fiscalValidity: transport === "producao",
    ready: causes.size === 0,
    blockers: [...causes].map(issuanceBlocker),
    profile: profile
      ? {
          version: profile.version,
          issuerEmailRequired: !profile.issuerEmail,
          issRate: issRateRule(profile, target ?? null),
          invoiceDate: invoiceDateRule(profile),
          // At most `MAX_ACTIVITIES` (50) by the profile's own rule: one bounded list, no page.
          activities: profile.activities.map((activity) => ({
            code: activity.code,
            label: activity.label,
            cnae: activity.cnae,
            lc116Item: activity.lc116Item,
            cTribNac: activity.cTribNac,
            nbs: activity.nbs ?? null,
            description: activity.description ?? null,
          })),
        }
      : null,
  };
}

const keyArgs = { ...scopeFields, keyHash: v.optional(v.string()) };

/**
 * REST page of the project's issuances, newest first. The cursor is bound to the scope and the
 * filter, like the document listings. With a state, its own index: a page reads only rows in
 * that state, however many of other states the project has.
 */
export async function listIssuancePage(
  ctx: QueryCtx,
  scopeArgs: IssuanceScope,
  args: { cursor: string | null; limit: number; state?: IssuanceView["state"] },
  keyHash?: string,
) {
  const scope = scopeOf(scopeArgs);
  await issuanceAccess(ctx, scope, "read", keyHash);
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 50)
    return deny("INVALID_PAGINATION");
  const binding = JSON.stringify([
    scope.organizationId,
    scope.projectId,
    scope.companyId,
    scope.environment,
    args.state ?? null,
    // A cursor from before the state's own index (a filter over the chronological one) answers
    // `INVALID_CURSOR`, not a cursor of another index.
    ...(args.state ? ["state-index"] : []),
  ]);
  const state = args.state;
  const issuances = ctx.db.query("issuances");
  const batch = await paginateBound(
    (state
      ? issuances.withIndex("by_projectId_and_companyId_and_environment_and_state", (q) =>
          q
            .eq("projectId", scope.projectId)
            .eq("companyId", scope.companyId)
            .eq("environment", scope.environment)
            .eq("state", state),
        )
      : issuances.withIndex("by_projectId_and_companyId_and_environment_and_createdAt", (q) =>
          q
            .eq("projectId", scope.projectId)
            .eq("companyId", scope.companyId)
            .eq("environment", scope.environment),
        )
    ).order("desc"),
    binding,
    args.cursor,
    { numItems: args.limit, maximumRowsRead: 100 },
  );
  const page: IssuanceView[] = [];
  for (const row of batch.page)
    if (row.organizationId === scope.organizationId) page.push(await issuanceView(ctx, row));
  return {
    page,
    nextCursor: batch.nextCursor,
  };
}

export const request = internalMutation({
  args: { ...keyArgs, idempotencyKey: v.string(), input: issuanceInput },
  returns: requestResult,
  handler: (ctx, { keyHash, idempotencyKey, input, ...scope }) =>
    requestIssuance(ctx, scope, idempotencyKey, input, keyHash),
});

export const cancel = internalMutation({
  args: {
    ...keyArgs,
    idempotencyKey: v.string(),
    issuanceId: v.string(),
    reasonCode: cancelReason,
    reason: v.string(),
  },
  returns: requestResult,
  handler: (ctx, { keyHash, idempotencyKey, issuanceId, reasonCode, reason, ...scope }) =>
    requestCancellation(ctx, scope, idempotencyKey, { issuanceId, reasonCode, reason }, keyHash),
});

export const get = internalQuery({
  args: { ...keyArgs, issuanceId: v.string() },
  returns: issuanceViewValidator,
  handler: async (ctx, { keyHash, issuanceId, ...scope }) => {
    await issuanceAccess(ctx, scope, "read", keyHash);
    return issuanceView(ctx, await scopedIssuance(ctx, scope, issuanceId));
  },
});

/** Newest first, only the issuances requested through this project. */
export const list = internalQuery({
  args: { ...keyArgs, paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(issuanceViewValidator),
  handler: async (ctx, { keyHash, paginationOpts, ...scope }) => {
    await issuanceAccess(ctx, scope, "read", keyHash);
    const page = await ctx.db
      .query("issuances")
      .withIndex("by_projectId_and_companyId_and_environment_and_createdAt", (q) =>
        q
          .eq("projectId", scope.projectId)
          .eq("companyId", scope.companyId)
          .eq("environment", scope.environment),
      )
      .order("desc")
      .paginate(boundedPagination(paginationOpts));
    const rows: IssuanceView[] = [];
    // The project was authorized above; each row still proves its organization.
    for (const row of page.page)
      if (row.organizationId === scope.organizationId) rows.push(await issuanceView(ctx, row));
    return { ...page, page: rows };
  },
});
