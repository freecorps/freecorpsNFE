import {
  checkNfeRequest,
  NfeError,
  nfeHomologationAuthority,
} from "@freecorps/fiscal-nfe/issuance-request";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { paginateBound } from "./lib/boundCursor";
import { checkCapacity, reserveCapacity } from "./lib/capacityCore";
import { refuseArchivedRequest } from "./lib/companyArchive";
import { issuanceCertificate, type CompanyIssuanceScope } from "./lib/issuanceCore";
import {
  canonicalJson,
  nfeIssuanceAccess,
  nfeIssuanceEvent,
  nfeIssuanceView,
  nfeIssuerOf,
  nfeIssuerRefusal,
  nfeProfileOf,
  nfeRequestOf,
  nfeTransportFor,
  scopedNfeIssuance,
  sha256Hex,
  type NfeScope,
  type NfeSnapshot,
  type VoidingRanges,
  reserveNfeNumber,
} from "./lib/nfeIssuanceCore";
import {
  MAX_NFE_REQUEST_BYTES,
  NFE_HOMOLOGATION_TRANSPORT,
  NFE_VER_PROC,
  SNAPSHOT_VERSION,
  nfeIssuanceInput,
  nfeIssuanceState,
  nfeIssuanceView as nfeIssuanceViewValidator,
  nfeIssueTask,
  type NfeIssuanceInput,
  type NfeIssuanceState,
  type NfeIssuanceView,
} from "./lib/nfeIssuanceValues";
import { recordAudit } from "./lib/operationalAudit";
import { scopeFields } from "./lib/operationValues";
import { deny } from "./lib/organizationAccess";
import { requireProductionPlan } from "./lib/usageCore";

/**
 * NF-e 55 issuance in the simulated sandbox (ADR 0016, slice 3). The REST routes
 * (`nfeIssuanceRest.ts`) and the console (`nfeIssuanceConsole.ts`) call these helpers; every entry
 * checks access itself, and `organizationId`, `projectId` and `companyId` are selectors only.
 */

/**
 * The request a refusal names, as `{code, field}` (400 in the REST). The core writes
 * `items[0].icms`; the contract's `error.field` is the dotted path (`items.0.icms`), and the REST
 * drops any other form.
 */
function refuseRequest(error: unknown): never {
  if (error instanceof NfeError) {
    const field = error.field?.replace(/\[(\d+)\]/g, ".$1");
    throw new ConvexError({ code: error.code, ...(field ? { field } : {}) });
  }
  throw error;
}

async function issuanceOfOperation(ctx: QueryCtx, operationId: Id<"operations">) {
  const issuance = await ctx.db
    .query("nfeIssuances")
    .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
    .unique();
  return issuance ?? deny("NOT_FOUND");
}

/**
 * Accepts an NF-e request: access, production refused, the company and its NF-e profile, the
 * whole request checked by the core (groups, totals, UF), and only then the operation, the number
 * and the frozen snapshot, in one transaction. The idempotency key is the project's: the same
 * request returns the original issuance (`reused`), even after the profile changed; a different
 * request under the key is `IDEMPOTENCY_CONFLICT`. The operation keeps only the request's hash,
 * since an NF-e may pass the 32 KiB of an operation request.
 */
export async function requestNfeIssuance(
  ctx: MutationCtx,
  scope: NfeScope,
  idempotencyKey: string,
  input: NfeIssuanceInput,
  keyHash?: string,
): Promise<{ reused: boolean; issuance: NfeIssuanceView }> {
  const { actor } = await nfeIssuanceAccess(ctx, scope, "issue", keyHash);
  const canonical = canonicalJson(input);
  if (new TextEncoder().encode(canonical).length > MAX_NFE_REQUEST_BYTES)
    return deny("INVALID_REQUEST", { reason: "BODY_TOO_LARGE" });
  const request = JSON.stringify({ requestSha256: await sha256Hex(canonical) });
  // Only the SEFAZ homologation pins the company's A1; the simulated transport opens none.
  const reserve = (certificate?: { id: Id<"certificates">; version: number }) =>
    ctx.runMutation(internal.operations.reserve, {
      ...scope,
      ...(keyHash !== undefined ? { keyHash } : {}),
      key: idempotencyKey,
      request,
      task: nfeIssueTask,
      ...(certificate ? { certificate } : {}),
    }) as Promise<{ operationId: Id<"operations">; reused: boolean }>;
  const existing = await ctx.db
    .query("idempotencyRecords")
    .withIndex("by_organizationId_and_projectId_and_name_and_key", (q) =>
      q
        .eq("organizationId", scope.organizationId)
        .eq("projectId", scope.projectId)
        .eq("name", nfeIssueTask.name)
        .eq("key", idempotencyKey),
    )
    .unique();
  const company = await ctx.db.get("companies", scope.companyId);
  if (!company) return deny("NOT_FOUND");
  // `reserve` refuses it too, but only after the plan and the profile would hide the cause.
  await refuseArchivedRequest(ctx, company, scope.environment, existing);
  // A replay is answered before the profile is read again: `reserve` checks the access to the
  // original operation and compares the request's hash.
  if (existing) {
    const replay = await reserve();
    const issuance = await issuanceOfOperation(ctx, replay.operationId);
    return { reused: true, issuance: await nfeIssuanceView(ctx, issuance) };
  }
  await checkCapacity(ctx, scope.organizationId, "filesBytes", 1);
  await checkCapacity(ctx, scope.organizationId, "databaseBytes", 1);
  await requireProductionPlan(ctx, scope.organizationId, scope.environment);
  const profile = await nfeProfileOf(ctx, scope.companyId);
  const refusal = nfeIssuerRefusal(company, profile);
  if (refusal) return deny(refusal);
  const full = nfeRequestOf(input, nfeIssuerOf(company, profile!));
  // Everything the request decides is refused here, before any number is reserved (ADR 0016, §1).
  const now = Date.now();
  // Frozen already in Brasília (fixed -03:00, ADR 0016, §4) so the API and the console show the
  // date of the XML. The same instant decides the IBS/CBS group here and in the worker.
  const issuedAt = new Date(now - 3 * 60 * 60 * 1000).toISOString().slice(0, 19) + "-03:00";
  try {
    checkNfeRequest(full, issuedAt.slice(0, 10));
  } catch (error) {
    refuseRequest(error);
  }
  const transport = nfeTransportFor(scope);
  // The SEFAZ homologation needs the authority of the company's UF and the company's own A1;
  // both are refused here, before any number (ADR 0016, §1). The simulator pins no certificate.
  let certificate: { id: Id<"certificates">; version: number } | undefined;
  if (transport === NFE_HOMOLOGATION_TRANSPORT) {
    if (!nfeHomologationAuthority(company.address.state))
      return deny("NFE_AUTHORIZER_UF_UNSUPPORTED");
    const found = await issuanceCertificate(ctx, scope, Date.now());
    if (!("pin" in found)) return deny("CERTIFICATE_UNAVAILABLE");
    certificate = found.pin;
  }
  const reserved = await reserve(certificate);
  if (reserved.reused) {
    const issuance = await issuanceOfOperation(ctx, reserved.operationId);
    return { reused: true, issuance: await nfeIssuanceView(ctx, issuance) };
  }
  // At most 2 MiB signed NFe + 2 MiB nfeProc (the parser's own limit).
  await reserveCapacity(
    ctx,
    scope.organizationId,
    "filesBytes",
    `issuance:${reserved.operationId}`,
    4 * 1024 * 1024,
  );
  const series = profile!.series;
  const number = await reserveNfeNumber(ctx, scope, series);
  const snapshot: NfeSnapshot = {
    version: SNAPSHOT_VERSION,
    request: full,
    assignment: {
      environment: "homologation",
      series,
      number: String(number),
      // `dhEmi` and the key's year and month come from this instant.
      issuedAt,
      software: NFE_VER_PROC,
    },
  };
  const frozen = canonicalJson(snapshot);
  const issuanceId = await ctx.db.insert("nfeIssuances", {
    ...scope,
    operationId: reserved.operationId,
    state: "processing",
    transport,
    series,
    number,
    snapshot: frozen,
    snapshotSha256: await sha256Hex(frozen),
    summary: {
      issuedAt: snapshot.assignment.issuedAt,
      recipientCnpj: full.recipient.cnpj,
      recipientName: full.recipient.name,
      invoiceAmount: full.totals.invoice,
    },
    submissions: 0,
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  const issuance = (await ctx.db.get("nfeIssuances", issuanceId))!;
  await nfeIssuanceEvent(ctx, issuance, "accepted", undefined, reserved.operationId);
  await recordAudit(ctx, {
    ...scope,
    actor,
    action: "nfe_issuance.accepted",
    target: issuanceId,
    operationId: reserved.operationId,
  });
  return { reused: false, issuance: await nfeIssuanceView(ctx, issuance) };
}

/**
 * Bytes of issuances a page reads. A row carries its snapshot (up to 256 KiB, a few KiB in the
 * common invoice), so the ceiling cuts only pages of large invoices. The page then comes shorter
 * than `limit` with its `nextCursor`; the row that reaches the ceiling is still in it. The voided
 * ranges of the page are read besides it, each once and up to 5 MiB. In one series and one project
 * only the ranges at its two ends bring rows the page did not; interleaved series, or a range
 * across projects, may bring more.
 */
export const NFE_PAGE_BYTES = 1024 * 1024;

type PageArgs = { cursor: string | null; limit: number; state?: NfeIssuanceState };

/** Page of the project's NF-e issuances (REST), newest first, each with its whole view. */
export async function listNfeIssuancePage(
  ctx: QueryCtx,
  scope: CompanyIssuanceScope,
  args: PageArgs,
  keyHash?: string,
) {
  const { rows, nextCursor } = await nfeIssuanceRows(ctx, scope, args, keyHash);
  const page: NfeIssuanceView[] = [];
  // One after the other: the first row of a voided range reads it for the others.
  const ranges: VoidingRanges = new Map();
  for (const row of rows) page.push(await nfeIssuanceView(ctx, row, ranges));
  return { page, nextCursor };
}

/**
 * The rows of a page of NF-e issuances, newest first, for the REST view or the console's list
 * row. The cursor is bound to the scope and the filter; with a state, the page reads that state's
 * own index.
 */
export async function nfeIssuanceRows(
  ctx: QueryCtx,
  scope: CompanyIssuanceScope,
  args: PageArgs,
  keyHash?: string,
) {
  await nfeIssuanceAccess(ctx, scope, "read", keyHash);
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 50)
    return deny("INVALID_PAGINATION");
  const binding = JSON.stringify([
    "nfe",
    scope.organizationId,
    scope.projectId ?? null,
    scope.companyId,
    scope.environment,
    args.state ?? null,
    // As in `listIssuancePage`: a state cursor from the chronological index answers
    // `INVALID_CURSOR`.
    ...(args.state ? ["state-index"] : []),
  ]);
  const state = args.state;
  const projectId = scope.projectId;
  const issuances = ctx.db.query("nfeIssuances");
  // A key lists its project's issuances; the console (no project), every project's of the company.
  // With a state, an index with it: a page reads only rows in that state. The console's has no
  // `organizationId`; the filter below keeps the organization, a company never changes it.
  const query = projectId
    ? state
      ? issuances.withIndex("by_projectId_and_companyId_and_environment_and_state", (q) =>
          q
            .eq("projectId", projectId)
            .eq("companyId", scope.companyId)
            .eq("environment", scope.environment)
            .eq("state", state),
        )
      : issuances.withIndex("by_projectId_and_companyId_and_environment_and_createdAt", (q) =>
          q
            .eq("projectId", projectId)
            .eq("companyId", scope.companyId)
            .eq("environment", scope.environment),
        )
    : state
      ? issuances.withIndex("by_companyId_and_environment_and_state_and_createdAt", (q) =>
          q
            .eq("companyId", scope.companyId)
            .eq("environment", scope.environment)
            .eq("state", state),
        )
      : issuances.withIndex("by_organizationId_and_companyId_and_environment_and_createdAt", (q) =>
          q
            .eq("organizationId", scope.organizationId)
            .eq("companyId", scope.companyId)
            .eq("environment", scope.environment),
        );
  const batch = await paginateBound(query.order("desc"), binding, args.cursor, {
    numItems: args.limit,
    maximumRowsRead: 100,
    maximumBytesRead: NFE_PAGE_BYTES,
  });
  return {
    rows: batch.page.filter((row) => row.organizationId === scope.organizationId),
    nextCursor: batch.nextCursor,
  };
}

/** One issuance of the scope; without a project (console), any project's of the company. */
export async function getNfeIssuance(
  ctx: QueryCtx,
  scope: CompanyIssuanceScope,
  issuanceId: string,
  keyHash?: string,
) {
  await nfeIssuanceAccess(ctx, scope, "read", keyHash);
  return nfeIssuanceView(ctx, await scopedNfeIssuance(ctx, scope, issuanceId));
}

const keyArgs = { ...scopeFields, keyHash: v.optional(v.string()) };
const requestResult = v.object({ reused: v.boolean(), issuance: nfeIssuanceViewValidator });

/** Internal entry of the same request, for the operation proofs and tests. */
export const request = internalMutation({
  args: { ...keyArgs, idempotencyKey: v.string(), input: nfeIssuanceInput },
  returns: requestResult,
  handler: (ctx, { keyHash, idempotencyKey, input, ...scope }) =>
    requestNfeIssuance(ctx, scope, idempotencyKey, input, keyHash),
});

export const get = internalQuery({
  args: { ...keyArgs, issuanceId: v.string() },
  returns: nfeIssuanceViewValidator,
  handler: (ctx, { keyHash, issuanceId, ...scope }) =>
    getNfeIssuance(ctx, scope, issuanceId, keyHash),
});

export const list = internalQuery({
  args: {
    ...keyArgs,
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
    state: v.optional(nfeIssuanceState),
  },
  returns: v.object({
    page: v.array(nfeIssuanceViewValidator),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: (ctx, { keyHash, cursor, limit, state, ...scope }) =>
    listNfeIssuancePage(ctx, scope, { cursor, limit, ...(state ? { state } : {}) }, keyHash),
});
