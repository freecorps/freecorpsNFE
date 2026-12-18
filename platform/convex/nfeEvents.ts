import {
  checkJustification,
  NfeError,
  nfeHomologationAuthority,
} from "@freecorps/fiscal-nfe/issuance-request";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { checkCapacity, reserveCapacity } from "./lib/capacityCore";
import { issuanceCertificate } from "./lib/issuanceCore";
import {
  canonicalJson,
  nfeIssuanceAccess,
  nfeIssuanceEvent,
  nfeIssuanceView,
  nfeTransportServed,
  scopedNfeIssuance,
  type NfeScope,
  type NfeSnapshot,
} from "./lib/nfeIssuanceCore";
import {
  MAX_NFE_VOIDING_RANGE,
  NFE_CANCEL_DEADLINE_MS,
  NFE_HOMOLOGATION_TRANSPORT,
  nfeCancelTask,
  nfeIssuanceView as nfeIssuanceViewValidator,
  nfeVoidTask,
  nfeVoidingView as nfeVoidingViewValidator,
  type NfeIssuanceView,
} from "./lib/nfeIssuanceValues";
import { coveredIssuances, nfeVoidingView } from "./lib/nfeEventCore";
import { recordAudit } from "./lib/operationalAudit";
import { scopeFields } from "./lib/operationValues";
import { deny } from "./lib/organizationAccess";

/**
 * Cancellation (event 110111) and voiding (inutilização) of the NF-e 55 issued in the sandbox,
 * by the simulator or the SEFAZ homologation that decided it (ADR 0016, §6; #595). The REST (`nfeIssuanceRest.ts`) and the console
 * (`nfeIssuanceConsole.ts`) call these helpers; each checks access itself (`nfe:cancel` for a key;
 * owner, admin or operator for a member) and `organizationId`, `projectId` and `companyId` are
 * selectors only. Each accepted request is an operation (`nfe.cancel` or `nfe.void`) whose worker
 * goes through the same provider switch point as the authorization.
 */

const BRASILIA_MS = 3 * 60 * 60 * 1000;
/** "Duplicidade de NF-e com diferença na Chave de Acesso": the number is used by another NF-e. */
const OCCUPIED_NUMBER = "539";
const brasiliaNow = (now: number) =>
  new Date(now - BRASILIA_MS).toISOString().slice(0, 19) + "-03:00";

/** Whitespace collapsed, then the layout's `xJust` (15 to 255 Latin-1 characters). */
function justificationOf(raw: string) {
  const text = raw.trim().replace(/\s+/g, " ");
  try {
    return checkJustification(text);
  } catch (error) {
    if (error instanceof NfeError)
      throw new ConvexError({ code: error.code, field: "justification" });
    throw error;
  }
}

type Reserved = { operationId: Id<"operations">; reused: boolean };
type Pin = { id: Id<"certificates">; version: number };

/**
 * Events leave by the issuance's frozen transport, while the deployment still serves it to the
 * company (`NFE_EVENT_TRANSPORT_UNAVAILABLE` otherwise). The SEFAZ homologation also needs the
 * authority of the UF that authorized (the issuer's, frozen in the snapshot) and the company's own
 * active A1, pinned on the operation as the issuance's is; both are refused before any operation.
 * The simulator pins nothing.
 */
async function eventTransport(
  ctx: MutationCtx,
  scope: NfeScope,
  issuance: Doc<"nfeIssuances">,
): Promise<Pin | undefined> {
  if (!nfeTransportServed(issuance)) return deny("NFE_EVENT_TRANSPORT_UNAVAILABLE");
  if (issuance.transport !== NFE_HOMOLOGATION_TRANSPORT) return undefined;
  const request = (JSON.parse(issuance.snapshot) as NfeSnapshot).request;
  if (!nfeHomologationAuthority(request.issuer.address.state))
    return deny("NFE_AUTHORIZER_UF_UNSUPPORTED");
  const found = await issuanceCertificate(ctx, scope, Date.now());
  if (!("pin" in found)) return deny("CERTIFICATE_UNAVAILABLE");
  return found.pin;
}

async function idempotencyRecord(ctx: MutationCtx, scope: NfeScope, name: string, key: string) {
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

// ---------------------------------------------------------------------------------------------
// Cancellation

/**
 * Requests the cancellation of an authorized NF-e. A cancellation in progress or registered is
 * returned as is (`reused`); after a rejected one, a new request goes out as the next `sequence`
 * (internal order: the event's `nSeqEvento` is always 1, MOC P15-10). Refused before any
 * operation: a state other than `authorized`, the authorization protocol older than the deadline
 * (24 h from its `dhRecbto`), a transport no longer served. A key cancels only its project's
 * issuance; a member, any project's of the company, and the webhook goes to the issuance's project.
 */
export async function requestNfeCancellation(
  ctx: MutationCtx,
  scope: NfeScope,
  idempotencyKey: string,
  args: { issuanceId: string; justification: string },
  keyHash?: string,
): Promise<{ reused: boolean; issuance: NfeIssuanceView }> {
  const { actor } = await nfeIssuanceAccess(ctx, scope, "cancel", keyHash);
  const justification = justificationOf(args.justification);
  const request = canonicalJson({ issuanceId: args.issuanceId, justification });
  const reserve = (certificate?: Pin): Promise<Reserved> =>
    ctx.runMutation(internal.operations.reserve, {
      ...scope,
      ...(keyHash !== undefined ? { keyHash } : {}),
      key: idempotencyKey,
      request,
      task: nfeCancelTask,
      ...(certificate ? { certificate } : {}),
    }) as Promise<Reserved>;
  // A replay is answered before the deadline and the state are read again: `reserve` checks the
  // access to the original operation and compares the request.
  if (await idempotencyRecord(ctx, scope, nfeCancelTask.name, idempotencyKey)) {
    const replay = await reserve();
    const cancellation = await ctx.db
      .query("nfeCancellations")
      .withIndex("by_operationId", (q) => q.eq("operationId", replay.operationId))
      .unique();
    const issuance = cancellation
      ? await ctx.db.get("nfeIssuances", cancellation.nfeIssuanceId)
      : null;
    if (!issuance) return deny("NOT_FOUND");
    return { reused: true, issuance: await nfeIssuanceView(ctx, issuance) };
  }
  const issuance = await scopedNfeIssuance(
    ctx,
    keyHash !== undefined ? scope : { ...scope, projectId: undefined },
    args.issuanceId,
  );
  const current = issuance.cancellationId
    ? await ctx.db.get("nfeCancellations", issuance.cancellationId)
    : null;
  if (issuance.state === "cancelled" || current?.state === "processing")
    return { reused: true, issuance: await nfeIssuanceView(ctx, issuance) };
  const protocol = issuance.protocol;
  if (
    issuance.state !== "authorized" ||
    !issuance.accessKey ||
    !protocol?.number ||
    !protocol.receivedAt
  )
    return deny("NFE_ISSUANCE_NOT_CANCELLABLE");
  const now = Date.now();
  const authorizedAt = Date.parse(protocol.receivedAt);
  if (!Number.isFinite(authorizedAt) || now - authorizedAt > NFE_CANCEL_DEADLINE_MS)
    return deny("NFE_CANCEL_DEADLINE_EXPIRED");
  // The event goes to the authority that authorized the invoice, still served for the company.
  const certificate = await eventTransport(ctx, scope, issuance);
  await checkCapacity(ctx, scope.organizationId, "filesBytes", 1);
  const reserved = await reserve(certificate);
  if (reserved.reused) return { reused: true, issuance: await nfeIssuanceView(ctx, issuance) };
  // The signed event plus the registered `procEventoNFe`, far below this.
  await reserveCapacity(
    ctx,
    scope.organizationId,
    "filesBytes",
    `issuance:${reserved.operationId}`,
    1024 * 1024,
  );
  const cancellationId = await ctx.db.insert("nfeCancellations", {
    organizationId: issuance.organizationId,
    projectId: issuance.projectId,
    companyId: issuance.companyId,
    environment: issuance.environment,
    nfeIssuanceId: issuance._id,
    operationId: reserved.operationId,
    sequence: (current?.sequence ?? 0) + 1,
    justification,
    requestedAt: brasiliaNow(now),
    state: "processing",
    submissions: 0,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.patch("nfeIssuances", issuance._id, {
    cancellationId,
    version: issuance.version + 1,
    updatedAt: now,
  });
  await nfeIssuanceEvent(ctx, issuance, "cancel_requested", undefined, reserved.operationId);
  await recordAudit(ctx, {
    ...scope,
    actor,
    action: "nfe_issuance.cancel_requested",
    target: issuance._id,
    operationId: reserved.operationId,
  });
  return {
    reused: false,
    issuance: await nfeIssuanceView(ctx, (await ctx.db.get("nfeIssuances", issuance._id))!),
  };
}

// ---------------------------------------------------------------------------------------------
// Voiding

/**
 * The issuances of the range, each one a number the platform knows was never authorized: an
 * issuance of the company, environment and series, `rejected`, not held by another voiding. A
 * denied number is consumed by the authority and never voided; a number never reserved, below the
 * series' start or still processing is unknown here. All of them share the issuer's CNPJ, the UF
 * and the transport frozen at acceptance.
 */
async function voidableRange(
  ctx: MutationCtx,
  scope: NfeScope,
  range: { series: string; first: number; last: number },
  projectId?: Id<"projects">,
) {
  const rows: Array<Doc<"nfeIssuances">> = [];
  let issuer: { cnpj: string; state: string; transport: string } | null = null;
  for (let number = range.first; number <= range.last; number++) {
    const row = await ctx.db
      .query("nfeIssuances")
      .withIndex("by_companyId_and_environment_and_series_and_number", (q) =>
        q
          .eq("companyId", scope.companyId)
          .eq("environment", scope.environment)
          .eq("series", range.series)
          .eq("number", number),
      )
      .unique();
    if (
      !row ||
      row.organizationId !== scope.organizationId ||
      (projectId && row.projectId !== projectId)
    )
      return deny("NFE_VOIDING_NUMBER_UNKNOWN", { field: `number:${number}` });
    // A voided number keeps its `voidingId`: the state answers first, so it is not "pending".
    if (row.state !== "rejected")
      return deny("NFE_VOIDING_NUMBER_NOT_VOIDABLE", { field: `number:${number}` });
    if (row.voidingId) return deny("NFE_VOIDING_NUMBER_PENDING", { field: `number:${number}` });
    // 539: another NF-e (another key) holds this number at the authority, which would answer 241.
    if (row.rejections?.some((item) => item.code === OCCUPIED_NUMBER))
      return deny("NFE_VOIDING_NUMBER_NOT_VOIDABLE", { field: `number:${number}` });
    const request = (JSON.parse(row.snapshot) as NfeSnapshot).request;
    const own = {
      cnpj: request.issuer.cnpj,
      state: request.issuer.address.cityCode.slice(0, 2),
      transport: row.transport,
    };
    if (
      issuer &&
      (issuer.cnpj !== own.cnpj || issuer.state !== own.state || issuer.transport !== own.transport)
    )
      return deny("NFE_VOIDING_RANGE_MIXED", { field: `number:${number}` });
    issuer = own;
    rows.push(row);
  }
  return { rows, issuer: issuer! };
}

export type NfeVoidingArgs =
  | { issuanceId: string; justification: string }
  | { series: string; first: number; last: number; justification: string };

/**
 * Requests the voiding (inutilização) of rejected numbers. A key voids the number of one rejected
 * issuance of its project (`issuanceId`). A member voids one number (owner, admin or operator) or
 * a range of a series (owner or admin, ADR 0016, §8), up to `MAX_NFE_VOIDING_RANGE` numbers, each
 * one rejected. The accepting transaction holds every covered issuance (`voidingId`), so two
 * requests never void the same number; a rejected voiding frees them.
 */
export async function requestNfeVoiding(
  ctx: MutationCtx,
  scope: NfeScope,
  idempotencyKey: string,
  args: NfeVoidingArgs,
  keyHash?: string,
): Promise<{
  reused: boolean;
  voidingId: Id<"nfeVoidings">;
  issuanceIds: Array<Id<"nfeIssuances">>;
}> {
  const { actor, role } = await nfeIssuanceAccess(ctx, scope, "cancel", keyHash);
  const justification = justificationOf(args.justification);
  let range: { series: string; first: number; last: number };
  if ("issuanceId" in args) {
    const issuance = await scopedNfeIssuance(
      ctx,
      keyHash !== undefined ? scope : { ...scope, projectId: undefined },
      args.issuanceId,
    );
    range = { series: issuance.series, first: issuance.number, last: issuance.number };
  } else {
    if (keyHash !== undefined) return deny("SCOPE_DENIED");
    range = { series: args.series, first: args.first, last: args.last };
    const valid = (n: number) => Number.isSafeInteger(n) && n >= 1;
    if (
      !/^(?:0|[1-9]\d{0,2})$/.test(range.series) ||
      !valid(range.first) ||
      !valid(range.last) ||
      range.last < range.first
    )
      return deny("NFE_VOIDING_INVALID");
    if (range.last - range.first + 1 > MAX_NFE_VOIDING_RANGE)
      return deny("NFE_VOIDING_RANGE_TOO_LARGE");
    // A range of more than one number is the owner's or the admin's (ADR 0016, §8).
    if (range.last > range.first && role !== "owner" && role !== "admin")
      return deny("SCOPE_DENIED");
  }
  const request = canonicalJson({ ...range, justification });
  const reserve = (certificate?: Pin): Promise<Reserved> =>
    ctx.runMutation(internal.operations.reserve, {
      ...scope,
      ...(keyHash !== undefined ? { keyHash } : {}),
      key: idempotencyKey,
      request,
      task: nfeVoidTask,
      ...(certificate ? { certificate } : {}),
    }) as Promise<Reserved>;
  const replayOf = async (operationId: Id<"operations">) => {
    const voiding = await ctx.db
      .query("nfeVoidings")
      .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
      .unique();
    if (!voiding) return deny("NOT_FOUND");
    return {
      reused: true,
      voidingId: voiding._id,
      issuanceIds: await coveredIssuances(ctx, voiding),
    };
  };
  if (await idempotencyRecord(ctx, scope, nfeVoidTask.name, idempotencyKey))
    return replayOf((await reserve()).operationId);
  const { rows } = await voidableRange(
    ctx,
    scope,
    range,
    keyHash !== undefined ? scope.projectId : undefined,
  );
  // Every row shares the transport and the issuer (`voidableRange`): the first one decides.
  const certificate = await eventTransport(ctx, scope, rows[0]!);
  await checkCapacity(ctx, scope.organizationId, "filesBytes", 1);
  const reserved = await reserve(certificate);
  if (reserved.reused) return replayOf(reserved.operationId);
  await reserveCapacity(
    ctx,
    scope.organizationId,
    "filesBytes",
    `issuance:${reserved.operationId}`,
    1024 * 1024,
  );
  const now = Date.now();
  const voidingId = await ctx.db.insert("nfeVoidings", {
    ...scope,
    operationId: reserved.operationId,
    ...range,
    // `ano` of the request, frozen here in Brasília: the same bytes on every resend.
    year: brasiliaNow(now).slice(2, 4),
    justification,
    state: "processing",
    submissions: 0,
    createdAt: now,
    updatedAt: now,
  });
  for (const row of rows) {
    await ctx.db.patch("nfeIssuances", row._id, {
      voidingId,
      version: row.version + 1,
      updatedAt: now,
    });
    await nfeIssuanceEvent(ctx, row, "void_requested", undefined, reserved.operationId);
  }
  await recordAudit(ctx, {
    ...scope,
    actor,
    action: "nfe_voiding.requested",
    target: voidingId,
    operationId: reserved.operationId,
  });
  return { reused: false, voidingId, issuanceIds: rows.map((row) => row._id) };
}

const keyArgs = { ...scopeFields, keyHash: v.optional(v.string()) };

/** Internal entries of the same requests, for the operation proofs and tests. */
export const cancel = internalMutation({
  args: {
    ...keyArgs,
    idempotencyKey: v.string(),
    issuanceId: v.string(),
    justification: v.string(),
  },
  returns: v.object({ reused: v.boolean(), issuance: nfeIssuanceViewValidator }),
  handler: (ctx, { keyHash, idempotencyKey, issuanceId, justification, ...scope }) =>
    requestNfeCancellation(ctx, scope, idempotencyKey, { issuanceId, justification }, keyHash),
});

export const voidNumbers = internalMutation({
  args: {
    ...keyArgs,
    idempotencyKey: v.string(),
    issuanceId: v.optional(v.string()),
    series: v.optional(v.string()),
    first: v.optional(v.number()),
    last: v.optional(v.number()),
    justification: v.string(),
  },
  returns: v.object({ reused: v.boolean(), voiding: nfeVoidingViewValidator }),
  handler: async (
    ctx,
    { keyHash, idempotencyKey, issuanceId, series, first, last, justification, ...scope },
  ) => {
    const args: NfeVoidingArgs =
      issuanceId !== undefined
        ? { issuanceId, justification }
        : { series: series ?? "", first: first ?? 0, last: last ?? 0, justification };
    const result = await requestNfeVoiding(ctx, scope, idempotencyKey, args, keyHash);
    return {
      reused: result.reused,
      voiding: await nfeVoidingView(ctx, (await ctx.db.get("nfeVoidings", result.voidingId))!),
    };
  },
});
