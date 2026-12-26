import { jsonRoute } from "./lib/externalHttp";
import { handleCursorError } from "./lib/boundCursor";
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { SWITCH_OFF, authenticateKey } from "./lib/operationAccess";
import { endpointAccess, keptEndpointAccess, keptWebhookAccess } from "./lib/webhookAccess";
import { assertOrganizationHot } from "./lib/coldArchiveCore";
import { deny } from "./lib/organizationAccess";
import { webhookEvents, type WebhookEventType } from "@freecorps/contracts";
import {
  createEndpoint,
  editEndpoint,
  removeEndpoint,
  rotateEndpoint,
  testEndpoint,
  retryDelivery,
  listEndpoints,
  summarizeDelivery,
  endpointDelivers,
  summarizeEndpoint,
} from "./webhooks";
function fields(body: Record<string, unknown>, names: string[]) {
  if (Object.keys(body).sort().join() !== names.sort().join()) return deny("INVALID_REQUEST");
}
function endpointInput(body: Record<string, unknown>) {
  if (
    typeof body.name !== "string" ||
    typeof body.url !== "string" ||
    !Array.isArray(body.events) ||
    body.events.some((e) => !webhookEvents.includes(e))
  )
    return deny("INVALID_REQUEST");
  return { name: body.name, url: body.url, events: body.events as WebhookEventType[] };
}
export const dispatch = internalMutation({
  args: {
    keyHash: v.string(),
    environment: v.string(),
    path: v.string(),
    search: v.string(),
    method: v.string(),
    key: v.string(),
    body: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    // In cold custody the key keeps three webhook actions (ADR 0009, §§2-3): listing, switching an
    // endpoint off and rotating its secret, each through `keptWebhookAccess`/`keptEndpointAccess`.
    // Any other route refuses `ORGANIZATION_ARCHIVED` here, as `authenticateKey` would.
    const key = await authenticateKey(ctx, args.keyHash, { archived: "allowed" });
    if (args.environment !== key.environment) return deny("ENVIRONMENT_DENIED");
    if (
      !(
        (args.path === "/v1/webhook-endpoints" && args.method === "GET") ||
        (/^\/v1\/webhook-endpoints\/[^/]+$/.test(args.path) && args.method === "PATCH") ||
        (/^\/v1\/webhook-endpoints\/[^/]+\/rotate-secret$/.test(args.path) &&
          args.method === "POST")
      )
    )
      await assertOrganizationHot(ctx, key.organizationId);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(args.body) as Record<string, unknown>;
    } catch {
      return deny("INVALID_REQUEST");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return deny("INVALID_REQUEST");
    const params = new URLSearchParams(args.search);
    if (args.method !== "GET" && args.search) return deny("INVALID_REQUEST");
    if (args.path === "/v1/webhook-endpoints") {
      if (args.method === "POST") {
        fields(body, ["companyId", "name", "url", "events"]);
        const companyId =
          typeof body.companyId === "string"
            ? ctx.db.normalizeId("companies", body.companyId)
            : null;
        if (!companyId) return deny("NOT_FOUND");
        return JSON.stringify(
          await createEndpoint(
            ctx,
            {
              organizationId: key.organizationId,
              projectId: key.projectId,
              companyId,
              environment: key.environment,
            },
            endpointInput(body),
            args.keyHash,
            args.key,
          ),
        );
      }
      if (args.method !== "GET" || [...params.keys()].join() !== "companyId")
        return deny("INVALID_REQUEST");
      const companyId = ctx.db.normalizeId("companies", params.get("companyId") ?? "");
      if (!companyId) return deny("NOT_FOUND");
      const scope = {
        organizationId: key.organizationId,
        projectId: key.projectId,
        companyId,
        environment: key.environment,
      };
      await keptWebhookAccess(ctx, scope, args.keyHash);
      return JSON.stringify(await listEndpoints(ctx, scope));
    }
    if (args.path === "/v1/webhook-deliveries" && args.method === "GET") {
      if (
        [...params.keys()].some((k) => !["endpointId", "cursor", "limit"].includes(k)) ||
        [...params.keys()].length !== new Set(params.keys()).size
      )
        return deny("INVALID_REQUEST");
      const endpointId = ctx.db.normalizeId("webhookEndpoints", params.get("endpointId") ?? "");
      if (!endpointId) return deny("NOT_FOUND");
      // The history of a deleted destination stays readable.
      const { endpoint } = await endpointAccess(ctx, endpointId, args.keyHash, { deleted: "kept" });
      const delivers = await endpointDelivers(ctx, endpoint);
      const limit = Number(params.get("limit") ?? 20);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) return deny("INVALID_PAGINATION");
      const cursor = params.get("cursor");
      if (cursor === "") return deny("INVALID_CURSOR");
      const page = await ctx.db
        .query("webhookDeliveries")
        .withIndex("by_endpointId", (q) => q.eq("endpointId", endpointId))
        .order("desc")
        .paginate({ numItems: limit, cursor, maximumRowsRead: 50 })
        .catch((error: unknown) => handleCursorError(cursor, error));
      return JSON.stringify({
        items: await Promise.all(page.page.map((d) => summarizeDelivery(ctx, d, delivers))),
        nextCursor: page.isDone ? null : page.continueCursor,
      });
    }
    const endpointMatch =
      /^\/v1\/webhook-endpoints\/([^/]+)(?:\/(rotate-secret|test|delete))?$/.exec(args.path);
    if (endpointMatch) {
      const id = ctx.db.normalizeId("webhookEndpoints", endpointMatch[1]!);
      if (!id) return deny("NOT_FOUND");
      // Before the general access, which answers a deleted destination as `NOT_FOUND`: a repeated
      // deletion answers the deleted destination again.
      if (args.method === "POST" && endpointMatch[2] === "delete") {
        fields(body, ["expectedVersion"]);
        if (!Number.isSafeInteger(body.expectedVersion)) return deny("INVALID_REQUEST");
        return JSON.stringify(
          await removeEndpoint(
            ctx,
            { endpointId: id, expectedVersion: body.expectedVersion as number },
            args.keyHash,
          ),
        );
      }
      // `editEndpoint` checks a PATCH again, by what it changes: only switching off gets through
      // with the capture release withdrawn.
      const { endpoint } = await keptEndpointAccess(
        ctx,
        id,
        args.keyHash,
        args.method === "PATCH" && !endpointMatch[2] ? SWITCH_OFF : undefined,
      );
      if (args.method === "GET" && !endpointMatch[2] && !args.search)
        return JSON.stringify(summarizeEndpoint(endpoint));
      if (args.method === "PATCH" && !endpointMatch[2]) {
        fields(body, ["name", "url", "events", "active", "expectedVersion"]);
        if (typeof body.active !== "boolean" || !Number.isSafeInteger(body.expectedVersion))
          return deny("INVALID_REQUEST");
        return JSON.stringify(
          await editEndpoint(
            ctx,
            {
              endpointId: id,
              expectedVersion: body.expectedVersion as number,
              active: body.active,
              ...endpointInput(body),
            },
            args.keyHash,
          ),
        );
      }
      if (args.method === "POST" && endpointMatch[2] === "rotate-secret") {
        fields(body, ["expectedVersion", "overlapMs"]);
        if (!Number.isSafeInteger(body.expectedVersion) || !Number.isSafeInteger(body.overlapMs))
          return deny("INVALID_REQUEST");
        return JSON.stringify(
          await rotateEndpoint(
            ctx,
            {
              endpointId: id,
              expectedVersion: body.expectedVersion as number,
              overlapMs: body.overlapMs as number,
            },
            args.keyHash,
          ),
        );
      }
      if (args.method === "POST" && endpointMatch[2] === "test") {
        fields(body, []);
        return JSON.stringify(await testEndpoint(ctx, id, args.key, args.keyHash));
      }
    }
    const retryMatch = /^\/v1\/webhook-deliveries\/([^/]+)\/retry$/.exec(args.path);
    if (retryMatch && args.method === "POST") {
      fields(body, ["expectedGeneration"]);
      const id = ctx.db.normalizeId("webhookDeliveries", retryMatch[1]!);
      if (!id) return deny("NOT_FOUND");
      if (!Number.isSafeInteger(body.expectedGeneration)) return deny("INVALID_REQUEST");
      return JSON.stringify(
        await retryDelivery(ctx, id, body.expectedGeneration as number, args.key, args.keyHash),
      );
    }
    return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
  },
});
export const route = jsonRoute(
  { notFound: "Endpoint ou entrega de webhook não encontrado.", maxBody: 8192 },
  async (input) => {
    const data = await input.ctx.runMutation(internal.webhookRest.dispatch, {
      keyHash: input.keyHash,
      environment: input.environment,
      path: input.url.pathname,
      search: input.url.search,
      method: input.request.method,
      key: input.idempotencyKey,
      body: JSON.stringify(input.body),
    });
    return { data: JSON.parse(data) as unknown };
  },
);
