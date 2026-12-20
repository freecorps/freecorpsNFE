import { v } from "convex/values";
import type { RequestOf } from "@freecorps/contracts/external";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { chargeOriginal } from "./documentDownloads";
import { currentRow } from "./lib/coldArchiveCurrent";
import { originalBody } from "./lib/documentOriginalRead";
import { originalSource } from "./lib/documentValues";
import { jsonRoute } from "./lib/externalHttp";
import {
  authorizedOriginal,
  cancellationOriginals,
  ownVoiding,
  nfeIssuanceAccess,
  nfeIssuanceView,
  scopedNfeIssuance,
  type NfeScope,
} from "./lib/nfeIssuanceCore";
import {
  MAX_NFE_REQUEST_BYTES,
  NFE_ISSUANCE_STATES,
  nfeIssuanceInput,
  type NfeIssuanceInput,
  type NfeIssuanceView,
} from "./lib/nfeIssuanceValues";
import { authenticateKey } from "./lib/operationAccess";
import { deny } from "./lib/organizationAccess";
import { servedOriginal } from "./lib/originalStore";
import { denyIdempotencyKey } from "./lib/publicErrors";
import { listNfeIssuancePage, requestNfeIssuance } from "./nfeIssuance";
import { requestNfeCancellation, requestNfeVoiding } from "./nfeEvents";

/**
 * Public REST of the NF-e 55 issuance (ADR 0016): `/v1/nfe-issuances`. The API key gives the
 * organization, project and environment; `companyId` is a selector checked by `nfeIssuanceAccess`
 * (scope `nfe:issue`, sandbox only, company in the key, active project grant). Answers mirror the
 * persisted state: `processing` is not success.
 */

type NfeIssuanceRequest = RequestOf<"createNfeIssuance">["body"];

const keyFields = { keyHash: v.string(), environment: v.string(), company: v.string() };

async function keyScope(
  ctx: QueryCtx,
  args: { keyHash: string; environment: string; company: string },
): Promise<NfeScope> {
  const key = await authenticateKey(ctx, args.keyHash);
  if (key.environment !== args.environment) return deny("ENVIRONMENT_DENIED");
  const companyId = ctx.db.normalizeId("companies", args.company);
  if (!companyId) return deny("NOT_FOUND");
  return {
    organizationId: key.organizationId,
    projectId: key.projectId,
    companyId,
    environment: key.environment,
  };
}
const idempotencyKey = (key: string) =>
  /^[\x21-\x7e]{1,128}$/.test(key) ? key : denyIdempotencyKey(key);

/** Public DTO: the view as it is; it carries no organization id. */
const publicIssuance = (view: NfeIssuanceView) => view;

export const issue = internalMutation({
  args: { ...keyFields, key: v.string(), input: nfeIssuanceInput },
  returns: v.string(),
  handler: async (ctx, args) => {
    const scope = await keyScope(ctx, args);
    const result = await requestNfeIssuance(
      ctx,
      scope,
      idempotencyKey(args.key),
      args.input,
      args.keyHash,
    );
    return JSON.stringify({ reused: result.reused, issuance: publicIssuance(result.issuance) });
  },
});

/** Cancellation (110111) of an authorized issuance of the key's project, under `nfe:cancel`. */
export const cancel = internalMutation({
  args: { ...keyFields, key: v.string(), issuanceId: v.string(), justification: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const scope = await keyScope(ctx, args);
    const result = await requestNfeCancellation(
      ctx,
      scope,
      idempotencyKey(args.key),
      { issuanceId: args.issuanceId, justification: args.justification },
      args.keyHash,
    );
    return JSON.stringify({ reused: result.reused, issuance: publicIssuance(result.issuance) });
  },
});

/**
 * Voiding of the number of one rejected issuance of the key's project, under `nfe:cancel`. The
 * answer is the issuance: the voiding's range and justification are the console's.
 */
export const voidNumber = internalMutation({
  args: { ...keyFields, key: v.string(), issuanceId: v.string(), justification: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const scope = await keyScope(ctx, args);
    const result = await requestNfeVoiding(
      ctx,
      scope,
      idempotencyKey(args.key),
      { issuanceId: args.issuanceId, justification: args.justification },
      args.keyHash,
    );
    const issuance = await scopedNfeIssuance(ctx, scope, result.issuanceIds[0] ?? args.issuanceId);
    return JSON.stringify({
      reused: result.reused,
      issuance: publicIssuance(await nfeIssuanceView(ctx, issuance)),
    });
  },
});

export const read = internalQuery({
  args: {
    ...keyFields,
    issuanceId: v.union(v.string(), v.null()),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
    state: v.union(v.string(), v.null()),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const scope = await keyScope(ctx, args);
    if (args.issuanceId !== null) {
      await nfeIssuanceAccess(ctx, scope, "read", args.keyHash);
      const view = await nfeIssuanceView(ctx, await scopedNfeIssuance(ctx, scope, args.issuanceId));
      return JSON.stringify(publicIssuance(view));
    }
    const state = args.state;
    if (state !== null && !(NFE_ISSUANCE_STATES as readonly string[]).includes(state))
      return deny("INVALID_REQUEST");
    const result = await listNfeIssuancePage(
      ctx,
      scope,
      {
        cursor: args.cursor,
        limit: args.limit,
        ...(state ? { state: state as NfeIssuanceView["state"] } : {}),
      },
      args.keyHash,
    );
    return JSON.stringify({ page: result.page.map(publicIssuance), nextCursor: result.nextCursor });
  },
});

/**
 * Authorizes one preserved XML of the issuance: the signed NFe, the denied `nfeProc` or the
 * authorized `nfeProc` kept among the documents' originals. Only an artifact of this issuance
 * resolves. A mutation, so the key expiry is checked on every download; the route calls it again
 * after reading the bytes. With `transferKey`, the first call charges the download bytes.
 */
export const artifact = internalMutation({
  args: {
    ...keyFields,
    issuanceId: v.string(),
    artifactId: v.string(),
    transferKey: v.optional(v.string()),
  },
  returns: v.object({ source: originalSource, kind: v.string() }),
  handler: async (ctx, args) => {
    const scope = await keyScope(ctx, args);
    await nfeIssuanceAccess(ctx, scope, "read", args.keyHash);
    const issuance = await scopedNfeIssuance(ctx, scope, args.issuanceId);
    const authorized = await authorizedOriginal(ctx, issuance);
    if (authorized && authorized._id === args.artifactId) {
      const source = await servedOriginal(ctx, authorized);
      if (args.transferKey)
        await chargeOriginal(ctx, scope.organizationId, source, args.transferKey);
      return { source, kind: "nfe-proc" };
    }
    const { found } = await cancellationOriginals(ctx, issuance);
    const cancelProc = found.find(({ original }) => original._id === args.artifactId)?.original;
    if (cancelProc) {
      const source = await servedOriginal(ctx, cancelProc);
      if (args.transferKey)
        await chargeOriginal(ctx, scope.organizationId, source, args.transferKey);
      return { source, kind: "cancel-proc" };
    }
    const row = await currentRow(
      ctx,
      scope.organizationId,
      "nfeIssuanceArtifacts",
      args.artifactId,
    );
    if (!row || row.organizationId !== scope.organizationId) return deny("NOT_FOUND");
    // The voiding's XML may name other projects' numbers: only the issuance's own voiding serves it.
    const voidXml = row.kind === "void-request" || row.kind === "void-proc";
    const own = voidXml ? await ownVoiding(ctx, issuance) : null;
    if (voidXml ? !own || row.voidingId !== own._id : row.nfeIssuanceId !== issuance._id)
      return deny("NOT_FOUND");
    const source = { storageId: row.storageId, sha256: row.sha256, size: row.size };
    if (args.transferKey) await chargeOriginal(ctx, scope.organizationId, source, args.transferKey);
    return { source, kind: row.kind };
  },
});

function decoded(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return deny("INVALID_REQUEST");
  }
}
function only(url: URL, allowed: string[], required: string[]) {
  for (const name of url.searchParams.keys())
    if (!allowed.includes(name) || url.searchParams.getAll(name).length !== 1)
      deny("INVALID_REQUEST");
  for (const name of required) if (!url.searchParams.has(name)) deny("INVALID_REQUEST");
}

export const route = jsonRoute(
  { notFound: "Emissão de NF-e não encontrada.", maxBody: MAX_NFE_REQUEST_BYTES },
  async ({ ctx, request, url, requestId, route, ...input }) => {
    if (request.url.length > 8192) return deny("INVALID_REQUEST", { reason: "URL_TOO_LONG" });
    const base = { keyHash: input.keyHash, environment: input.environment };

    if (
      request.method === "POST" &&
      (route?.name === "cancelNfeIssuance" || route?.name === "voidNfeIssuance")
    ) {
      if (url.search) return deny("NOT_FOUND");
      const { companyId, justification } = route.value.body as {
        companyId: string;
        justification: string;
      };
      const issuanceId = (route.value.path as { issuanceId: string }).issuanceId;
      const args = {
        ...base,
        company: companyId,
        key: input.idempotencyKey,
        issuanceId,
        justification,
      };
      const data = JSON.parse(
        route.name === "cancelNfeIssuance"
          ? await ctx.runMutation(internal.nfeIssuanceRest.cancel, args)
          : await ctx.runMutation(internal.nfeIssuanceRest.voidNumber, args),
      ) as unknown;
      return { data, status: 202 };
    }

    if (request.method === "POST") {
      if (route?.name !== "createNfeIssuance")
        return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
      if (url.search) return deny("NOT_FOUND");
      // The contract already parsed the body; the validator checks it again.
      const { companyId, ...issuance } = route.value.body as NfeIssuanceRequest;
      const data = JSON.parse(
        await ctx.runMutation(internal.nfeIssuanceRest.issue, {
          ...base,
          company: companyId,
          key: input.idempotencyKey,
          input: issuance as NfeIssuanceInput,
        }),
      ) as { issuance: { id: string } };
      return { data, status: 202, headers: { Location: `/v1/nfe-issuances/${data.issuance.id}` } };
    }

    const download = /^\/v1\/nfe-issuances\/([^/]+)\/artifacts\/([^/]+)$/.exec(url.pathname);
    if (download) {
      only(url, ["companyId"], ["companyId"]);
      const args = {
        ...base,
        company: url.searchParams.get("companyId")!,
        issuanceId: decoded(download[1]!),
        artifactId: decoded(download[2]!),
      };
      const found = await ctx.runMutation(internal.nfeIssuanceRest.artifact, {
        ...args,
        transferKey: crypto.randomUUID(),
      });
      const blob = await originalBody(ctx.storage, found.source);
      if (!blob) return deny("ORIGINAL_UNAVAILABLE");
      // Access may have been revoked while the bytes were read.
      await ctx.runMutation(internal.nfeIssuanceRest.artifact, args);
      return new Response(blob, {
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${found.kind}.xml"`,
          "X-Request-Id": requestId,
        },
      });
    }

    if (route?.name !== "listNfeIssuances" && route?.name !== "getNfeIssuance")
      return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
    const limitText = url.searchParams.get("limit") ?? "20";
    if (!/^\d{1,2}$/.test(limitText)) return deny("INVALID_PAGINATION");
    const data = await ctx.runQuery(internal.nfeIssuanceRest.read, {
      ...base,
      company: url.searchParams.get("companyId")!,
      issuanceId:
        route.name === "getNfeIssuance"
          ? (route.value.path as { issuanceId: string }).issuanceId
          : null,
      cursor: url.searchParams.get("cursor"),
      limit: Number(limitText),
      state: url.searchParams.get("state"),
    });
    return { data: JSON.parse(data) as unknown };
  },
);
