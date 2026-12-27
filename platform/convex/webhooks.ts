import { refuseArchived } from "./lib/companyArchive";
import { denyIdempotencyKey } from "./lib/publicErrors";
import { v, type Infer } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { webhookEventScope } from "@freecorps/contracts";
import { internal } from "./_generated/api";
import { scopeFields } from "./lib/operationValues";
import {
  endpointInput,
  subscriptionType,
  MAX_ENDPOINTS,
  MAX_ATTEMPT_ROWS,
  MAX_KEPT_ENDPOINTS,
  MAX_RESENDS,
  deliveryState,
} from "./lib/webhookValues";
import {
  endpointAccess,
  endpointUrl,
  keptEndpointAccess,
  keptWebhookAccess,
  webhookAccess,
  listedPurpose,
  subscribedAccess,
  subscribedTasks,
  validateEndpoint,
  type WebhookScope,
} from "./lib/webhookAccess";
import {
  SWITCH_OFF,
  integrationState,
  integrationStateOf,
  lostScopes,
  projectAccess,
} from "./lib/operationAccess";
import { integrationAudit } from "./lib/projectAccess";
import {
  boundedPagination,
  deny,
  limitOrganizationAction,
  requireRecentLogin,
} from "./lib/organizationAccess";
import { decryptSecret, encryptSecret, newWebhookSecret } from "./lib/webhookSecrets";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { emitEvent } from "./lib/webhookOutbox";
import { releaseWebhookSlot } from "./webhookDelivery";
import { pools } from "./lib/operationCore";
import { assertOrganizationHot } from "./lib/coldArchiveCore";
export const endpointSummary = v.object({
  id: v.id("webhookEndpoints"),
  name: v.string(),
  url: v.string(),
  events: v.array(subscriptionType),
  active: v.boolean(),
  version: v.number(),
  secretVersion: v.number(),
  previousUntil: v.union(v.number(), v.null()),
  createdAt: v.number(),
});
export function summarizeEndpoint(e: Doc<"webhookEndpoints">) {
  return {
    id: e._id,
    name: e.name,
    url: e.url,
    events: e.events,
    active: e.active,
    version: e.version,
    secretVersion: e.secretVersion,
    previousUntil: e.previousUntil ?? null,
    createdAt: e.createdAt,
  };
}
export const created = v.object({ endpoint: endpointSummary, secret: v.string() });
/** Destinations of the company and environment that receive events, up to the limit. */
async function activeEndpoints(ctx: QueryCtx, scope: WebhookScope) {
  return ctx.db
    .query("webhookEndpoints")
    .withIndex("by_companyId_and_environment_and_deletedAt_and_active", (q) =>
      q
        .eq("companyId", scope.companyId)
        .eq("environment", scope.environment)
        .eq("deletedAt", undefined)
        .eq("active", true),
    )
    .take(MAX_ENDPOINTS);
}
/**
 * Creates a destination. With an `Idempotency-Key` (REST, optional), the key is unique per
 * project: the same key and request answer the destination already created, with the secret of
 * that creation, as long as it was neither rotated nor deleted (`ENDPOINT_CHANGED` then: the
 * secret of a later rotation never comes out of a repeated creation); the same key with another
 * request answers `IDEMPOTENCY_CONFLICT`. A repetition revalidates the current access first; only
 * the identical one is still answered after the capture release was withdrawn (`SWITCH_OFF`): the
 * receiver needs that secret to verify the `connection.release_withdrawn` it still gets.
 */
export async function createEndpoint(
  ctx: MutationCtx,
  scope: WebhookScope,
  input: { name: string; url: string; events: Infer<typeof subscriptionType>[] },
  keyHash?: string,
  idempotencyKey = "",
) {
  // Everything but the unserved environment is checked here; what is not an identical repetition
  // is checked for `webhooks:manage` below, before anything of `prior` is answered.
  const actor = await webhookAccess(ctx, scope, keyHash, idempotencyKey ? SWITCH_OFF : undefined);
  // The request's identity: the events are a set, and name and URL are compared normalized.
  const requestHash = idempotencyKey
    ? await hashApiKey(
        JSON.stringify([
          scope.companyId,
          scope.environment,
          input.name.trim(),
          endpointUrl(input.url),
          [...input.events].sort(),
        ]),
      )
    : undefined;
  const prior = idempotencyKey
    ? await ctx.db
        .query("webhookEndpoints")
        .withIndex("by_projectId_and_idempotencyKey", (q) =>
          q.eq("projectId", scope.projectId).eq("idempotencyKey", idempotencyKey),
        )
        .unique()
    : null;
  const purpose = prior && prior.requestHash === requestHash ? SWITCH_OFF : undefined;
  if (idempotencyKey && !purpose) await webhookAccess(ctx, scope, keyHash);
  if (idempotencyKey && !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey))
    return denyIdempotencyKey(idempotencyKey);
  const fields = validateEndpoint(input);
  await subscribedAccess(ctx, scope, fields.events, keyHash, purpose);
  if (prior) {
    if (prior.requestHash !== requestHash) return deny("IDEMPOTENCY_CONFLICT");
    if (prior.deletedAt !== undefined || prior.secretVersion !== 1) return deny("ENDPOINT_CHANGED");
    return {
      endpoint: summarizeEndpoint(prior),
      secret: await decryptSecret(prior.secret, `${prior._id}:1`),
    };
  }
  refuseArchived((await ctx.db.get("companies", scope.companyId))!);
  // A person confirms where the fiscal events go; a key has no login (#1045).
  if (!keyHash) await requireRecentLogin(ctx);
  await limitOrganizationAction(ctx, "webhook-create", scope.projectId);
  if ((await activeEndpoints(ctx, scope)).length >= MAX_ENDPOINTS) return deny("ENDPOINT_LIMIT");
  const kept = await ctx.db
    .query("webhookEndpoints")
    .withIndex("by_companyId_and_environment_and_deletedAt_and_active", (q) =>
      q
        .eq("companyId", scope.companyId)
        .eq("environment", scope.environment)
        .eq("deletedAt", undefined),
    )
    .take(MAX_KEPT_ENDPOINTS);
  if (kept.length >= MAX_KEPT_ENDPOINTS) return deny("ENDPOINT_LIMIT");
  const { project, grant } = await projectAccess(ctx, {
    ...scope,
    task: { scope: "webhooks:manage" },
  });
  const secret = newWebhookSecret(),
    now = Date.now();
  const id = await ctx.db.insert("webhookEndpoints", {
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    companyId: scope.companyId,
    environment: scope.environment,
    ...fields,
    active: true,
    version: 1,
    secretVersion: 1,
    secret: "",
    projectEpoch: project.accessEpoch,
    grantEpoch: grant.accessEpoch,
    createdAt: now,
    updatedAt: now,
    ...(idempotencyKey ? { idempotencyKey, requestHash } : {}),
  });
  await ctx.db.patch("webhookEndpoints", id, { secret: await encryptSecret(secret, `${id}:1`) });
  await integrationAudit(ctx, project, actor, "webhook.created", id, scope.environment);
  return { endpoint: summarizeEndpoint((await ctx.db.get("webhookEndpoints", id))!), secret };
}
export const create = mutation({
  args: { ...scopeFields, ...endpointInput },
  returns: created,
  handler: (ctx, args) => createEndpoint(ctx, args, args),
});
/**
 * The console's listing also says whether each destination delivers now (`integrationStateOf`,
 * the epochs `endpointAllowed` checks). The REST shape keeps the stored `active`: adding the
 * field there is a contract major. It is still served after the capture release is withdrawn
 * (`SWITCH_OFF`): the destinations left on are switched off and deleted from here (#1040).
 */
export const list = query({
  args: { ...scopeFields },
  returns: v.array(
    v.object({
      ...endpointSummary.fields,
      state: integrationState,
      /** Subscribed events a destination that delivers no longer gets: the grant lost their scope. */
      refusedEvents: endpointSummary.fields.events,
    }),
  ),
  handler: async (ctx, args) => {
    await keptWebhookAccess(ctx, args, undefined, SWITCH_OFF);
    const rows = await endpointRows(ctx, args);
    return Promise.all(
      rows.map(async (e) => {
        const state = await integrationStateOf(
          ctx,
          e,
          "webhooks:manage",
          await listedPurpose(ctx, e),
        );
        const lost = await lostScopes(
          ctx,
          e,
          state === "active" ? await subscribedTasks(ctx, e, e.events) : [],
        );
        return {
          ...summarizeEndpoint(e),
          state,
          refusedEvents: e.events.filter((event) => lost.has(webhookEventScope(event))),
        };
      }),
    );
  },
});
export async function listEndpoints(ctx: QueryCtx, scope: WebhookScope) {
  return (await endpointRows(ctx, scope)).map(summarizeEndpoint);
}
async function endpointRows(ctx: QueryCtx, scope: WebhookScope) {
  return ctx.db
    .query("webhookEndpoints")
    .withIndex("by_projectId_and_companyId_and_environment_and_deletedAt_active", (q) =>
      q
        .eq("projectId", scope.projectId)
        .eq("companyId", scope.companyId)
        .eq("environment", scope.environment)
        .eq("deletedAt", undefined),
    )
    .take(MAX_KEPT_ENDPOINTS);
}
export const editArgs = {
  endpointId: v.id("webhookEndpoints"),
  expectedVersion: v.number(),
  ...endpointInput,
  active: v.boolean(),
};
type EndpointEdit = { [K in keyof typeof editArgs]: Infer<(typeof editArgs)[K]> };
/** The edit leaves the destination off with the same name, URL and events: it changes nothing else. */
function switchesOff(endpoint: Doc<"webhookEndpoints">, args: EndpointEdit) {
  return (
    !args.active &&
    args.name.trim() === endpoint.name &&
    endpointUrl(args.url) === endpoint.url &&
    args.events.length === endpoint.events.length &&
    endpoint.events.every((event) => args.events.includes(event))
  );
}
/**
 * The only edit kept in cold custody (ADR 0009, §§2-3) and after the capture release is withdrawn
 * (#1040). The epochs stay: the endpoint is off and only sends again after an edit that turns it
 * on, which pins them again.
 */
async function switchOff(ctx: MutationCtx, endpoint: Doc<"webhookEndpoints">, actor: string) {
  await limitOrganizationAction(ctx, "webhook-edit", endpoint._id);
  await ctx.db.patch("webhookEndpoints", endpoint._id, {
    active: false,
    version: endpoint.version + 1,
    updatedAt: Date.now(),
  });
  await integrationAudit(
    ctx,
    (await ctx.db.get("projects", endpoint.projectId))!,
    actor,
    "webhook.updated",
    endpoint._id,
    endpoint.environment,
  );
  return summarizeEndpoint((await ctx.db.get("webhookEndpoints", endpoint._id))!);
}
export async function editEndpoint(ctx: MutationCtx, args: EndpointEdit, keyHash?: string) {
  // Read before the access only to choose what the environment is checked for.
  const stored = await ctx.db.get("webhookEndpoints", args.endpointId);
  const off = stored !== null && switchesOff(stored, args);
  const { endpoint, actor, custody } = await keptEndpointAccess(
    ctx,
    args.endpointId,
    keyHash,
    off ? SWITCH_OFF : undefined,
  );
  if (endpoint.version !== args.expectedVersion) return deny("ENDPOINT_CHANGED");
  const fields = validateEndpoint(args);
  if (off) return switchOff(ctx, endpoint, actor);
  if (custody) await assertOrganizationHot(ctx, endpoint.organizationId);
  const eventsChanged =
    fields.events.length !== endpoint.events.length ||
    fields.events.some((event) => !endpoint.events.includes(event));
  if (args.active || eventsChanged) await subscribedAccess(ctx, endpoint, fields.events, keyHash);
  // Saving pins the epochs again, so a destination off or waiting for confirmation would deliver
  // from here on: for an archived company that is turning on (#1040), as is subscribing to another
  // event. One that delivers is edited.
  if (
    args.active &&
    (fields.events.some((event) => !endpoint.events.includes(event)) ||
      (await integrationStateOf(ctx, endpoint, "webhooks:manage")) !== "active")
  )
    refuseArchived((await ctx.db.get("companies", endpoint.companyId))!);
  // Another address is a new destination for the same events.
  if (!keyHash && fields.url !== endpoint.url) await requireRecentLogin(ctx);
  await limitOrganizationAction(ctx, "webhook-edit", endpoint._id);
  // Reactivating takes a place among the active destinations, as a creation does.
  if (
    args.active &&
    !endpoint.active &&
    (await activeEndpoints(ctx, endpoint)).length >= MAX_ENDPOINTS
  )
    return deny("ENDPOINT_LIMIT");
  const { project, grant } = await projectAccess(ctx, {
    ...endpoint,
    task: { scope: "webhooks:manage" },
  });
  await ctx.db.patch("webhookEndpoints", endpoint._id, {
    ...fields,
    active: args.active,
    version: endpoint.version + 1,
    projectEpoch: project.accessEpoch,
    grantEpoch: grant.accessEpoch,
    updatedAt: Date.now(),
  });
  await integrationAudit(
    ctx,
    project,
    actor,
    "webhook.updated",
    endpoint._id,
    endpoint.environment,
  );
  return summarizeEndpoint((await ctx.db.get("webhookEndpoints", endpoint._id))!);
}
export const update = mutation({
  args: editArgs,
  returns: endpointSummary,
  handler: (ctx, args) => editEndpoint(ctx, args),
});
export const rotateArgs = {
  endpointId: v.id("webhookEndpoints"),
  expectedVersion: v.number(),
  overlapMs: v.number(),
};
/** Erases the previous secret at `at`, unless another rotation replaced it before. */
export async function armSecretExpiry(
  ctx: MutationCtx,
  endpointId: Id<"webhookEndpoints">,
  version: number,
  at: number,
) {
  const previousJobId = await ctx.scheduler.runAt(at, internal.webhookDelivery.expireSecret, {
    endpointId,
    version,
  });
  await ctx.db.patch("webhookEndpoints", endpointId, { previousJobId });
}
export async function rotateEndpoint(
  ctx: MutationCtx,
  args: { [K in keyof typeof rotateArgs]: Infer<(typeof rotateArgs)[K]> },
  keyHash?: string,
) {
  // Rotating a secret is kept in cold custody (ADR 0009, §2).
  const { endpoint, actor } = await keptEndpointAccess(ctx, args.endpointId, keyHash);
  if (endpoint.version !== args.expectedVersion) return deny("ENDPOINT_CHANGED");
  if (!Number.isSafeInteger(args.overlapMs) || args.overlapMs < 0 || args.overlapMs > 86_400_000)
    return deny("INVALID_REQUEST");
  if ((endpoint.previousUntil ?? 0) > Date.now()) return deny("ROTATION_IN_PROGRESS");
  // The new secret signs events to the customer's receiver after the session ends (#1149).
  if (!keyHash) await requireRecentLogin(ctx);
  await limitOrganizationAction(ctx, "webhook-rotate", endpoint._id, 3);
  const secret = newWebhookSecret(),
    version = endpoint.secretVersion + 1;
  const previousUntil = Date.now() + args.overlapMs;
  await ctx.db.patch("webhookEndpoints", endpoint._id, {
    secret: await encryptSecret(secret, `${endpoint._id}:${version}`),
    secretVersion: version,
    previousSecret: args.overlapMs ? endpoint.secret : undefined,
    previousVersion: args.overlapMs ? endpoint.secretVersion : undefined,
    previousUntil: args.overlapMs ? previousUntil : undefined,
    version: endpoint.version + 1,
    updatedAt: Date.now(),
  });
  if (args.overlapMs) await armSecretExpiry(ctx, endpoint._id, version, previousUntil);
  await integrationAudit(
    ctx,
    (await ctx.db.get("projects", endpoint.projectId))!,
    actor,
    "webhook.rotated",
    endpoint._id,
    endpoint.environment,
  );
  return {
    endpoint: summarizeEndpoint((await ctx.db.get("webhookEndpoints", endpoint._id))!),
    secret,
  };
}
export const rotate = mutation({
  args: rotateArgs,
  returns: created,
  handler: (ctx, args) => rotateEndpoint(ctx, args),
});
export const removeArgs = { endpointId: v.id("webhookEndpoints"), expectedVersion: v.number() };
/**
 * Deletes a destination logically: it switches off, loses its secret (and the one of a rotation
 * still coexisting) and leaves the listing and the limits. The row stays, as the deliveries,
 * attempts and audit that point at it, until the organization's closure (RETENTION.md, class
 * `closure`). A pending delivery never goes out: the claim and the check before sending refuse an
 * inactive destination, and the new version fences an attempt already running. Repeating the
 * deletion answers the deleted destination again. Both still work after the capture release is
 * withdrawn (`SWITCH_OFF`). Refused in cold custody, which keeps only
 * listing, switching off and rotating (ADR 0009, §2).
 */
export async function removeEndpoint(
  ctx: MutationCtx,
  args: { [K in keyof typeof removeArgs]: Infer<(typeof removeArgs)[K]> },
  keyHash?: string,
) {
  const { endpoint, actor } = await endpointAccess(ctx, args.endpointId, keyHash, {
    deleted: "kept",
    purpose: SWITCH_OFF,
  });
  if (endpoint.deletedAt !== undefined) return summarizeEndpoint(endpoint);
  if (endpoint.version !== args.expectedVersion) return deny("ENDPOINT_CHANGED");
  await limitOrganizationAction(ctx, "webhook-edit", endpoint._id);
  const now = Date.now();
  await ctx.db.patch("webhookEndpoints", endpoint._id, {
    active: false,
    deletedAt: now,
    secret: "",
    previousSecret: undefined,
    previousVersion: undefined,
    previousUntil: undefined,
    version: endpoint.version + 1,
    updatedAt: now,
  });
  await integrationAudit(
    ctx,
    (await ctx.db.get("projects", endpoint.projectId))!,
    actor,
    "webhook.deleted",
    endpoint._id,
    endpoint.environment,
  );
  return summarizeEndpoint((await ctx.db.get("webhookEndpoints", endpoint._id))!);
}
export const remove = mutation({
  args: removeArgs,
  returns: endpointSummary,
  handler: (ctx, args) => removeEndpoint(ctx, args),
});
export async function testEndpoint(
  ctx: MutationCtx,
  endpointId: Id<"webhookEndpoints">,
  key: string,
  keyHash?: string,
) {
  const { endpoint, actor } = await endpointAccess(ctx, endpointId, keyHash);
  if (!endpoint.active) return deny("INVALID_REQUEST");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) return denyIdempotencyKey(key);
  await limitOrganizationAction(ctx, "webhook-test", endpointId, 5);
  const id = await emitEvent(ctx, {
    organizationId: endpoint.organizationId,
    companyId: endpoint.companyId,
    projectId: endpoint.projectId,
    environment: endpoint.environment,
    logicalKey: `test:${endpointId}:${key}`,
    type: "webhook.test",
    resourceType: "endpoint",
    resourceId: endpointId,
    resourceVersion: endpoint.version,
    endpointId,
  });
  await integrationAudit(
    ctx,
    (await ctx.db.get("projects", endpoint.projectId))!,
    actor,
    "webhook.test",
    id,
    endpoint.environment,
  );
  return { eventId: (await ctx.db.get("outboxEvents", id))!.eventId };
}
export const test = mutation({
  args: { endpointId: v.id("webhookEndpoints"), key: v.string() },
  returns: v.object({ eventId: v.string() }),
  handler: (ctx, args) => testEndpoint(ctx, args.endpointId, args.key),
});
export const deliverySummary = v.object({
  id: v.id("webhookDeliveries"),
  eventId: v.string(),
  type: v.string(),
  resourceVersion: v.number(),
  state: deliveryState,
  attempts: v.number(),
  resends: v.number(),
  generation: v.number(),
  nextAttemptAt: v.union(v.number(), v.null()),
  code: v.union(v.string(), v.null()),
  httpStatus: v.union(v.number(), v.null()),
  durationMs: v.union(v.number(), v.null()),
  response: v.union(v.string(), v.null()),
  createdAt: v.number(),
  canRetry: v.boolean(),
});
/**
 * Whether the destination delivers now: on, not deleted, and under the epochs it was saved with
 * (`integrationStateOf`). A resend to one that does not would spend a resend and only pause.
 * Read once per destination, by the caller that already checked access to it.
 */
export async function endpointDelivers(ctx: QueryCtx, endpoint: Doc<"webhookEndpoints">) {
  return (
    endpoint.deletedAt === undefined &&
    (await integrationStateOf(ctx, endpoint, "webhooks:manage")) === "active"
  );
}
/**
 * The rule `retryDelivery` applies, so `canRetry` never offers a resend it refuses (#1010): not to
 * a destination switched off, deleted or waiting for confirmation (`endpointDelivers`).
 */
function canRetryDelivery(d: Doc<"webhookDeliveries">, delivers: boolean) {
  return (
    delivers &&
    ["retry_wait", "failed", "paused", "delivered"].includes(d.state) &&
    d.resends < MAX_RESENDS
  );
}
/** `delivers` is `endpointDelivers` of the delivery's own destination. */
export async function summarizeDelivery(
  ctx: QueryCtx,
  d: Doc<"webhookDeliveries">,
  delivers: boolean,
) {
  const event = (await ctx.db.get("outboxEvents", d.eventId))!;
  return {
    id: d._id,
    eventId: event.eventId,
    type: event.type,
    resourceVersion: event.resourceVersion,
    state: d.state,
    attempts: d.attempts,
    resends: d.resends,
    generation: d.generation,
    nextAttemptAt: ["queued", "retry_wait"].includes(d.state) ? d.nextAttemptAt : null,
    code: d.code ?? null,
    httpStatus: d.httpStatus ?? null,
    durationMs: d.durationMs ?? null,
    response: d.response ?? null,
    createdAt: d.createdAt,
    canRetry: canRetryDelivery(d, delivers),
  };
}
export const deliveries = query({
  args: { endpointId: v.id("webhookEndpoints"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(deliverySummary),
  handler: async (ctx, args) => {
    // The history of a deleted destination stays readable.
    const { endpoint } = await endpointAccess(ctx, args.endpointId, undefined, {
      deleted: "kept",
    });
    const page = await ctx.db
      .query("webhookDeliveries")
      .withIndex("by_endpointId", (q) => q.eq("endpointId", args.endpointId))
      .order("desc")
      .paginate(boundedPagination(args.paginationOpts));
    const delivers = await endpointDelivers(ctx, endpoint);
    return {
      ...page,
      page: await Promise.all(page.page.map((d) => summarizeDelivery(ctx, d, delivers))),
    };
  },
});
export const attempts = query({
  args: { deliveryId: v.id("webhookDeliveries") },
  returns: v.array(
    v.object({
      number: v.number(),
      startedAt: v.number(),
      finishedAt: v.union(v.number(), v.null()),
      code: v.union(v.string(), v.null()),
      httpStatus: v.union(v.number(), v.null()),
      durationMs: v.union(v.number(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const d = await ctx.db.get("webhookDeliveries", args.deliveryId);
    if (!d) return deny("NOT_FOUND");
    await endpointAccess(ctx, d.endpointId, undefined, { deleted: "kept" });
    // The newest attempts, listed oldest first: they explain the current state.
    const rows = (
      await ctx.db
        .query("webhookAttempts")
        .withIndex("by_deliveryId", (q) => q.eq("deliveryId", d._id))
        .order("desc")
        .take(MAX_ATTEMPT_ROWS)
    ).reverse();
    return rows.map((a) => ({
      number: a.number,
      startedAt: a.startedAt,
      finishedAt: a.finishedAt ?? null,
      code: a.code ?? null,
      httpStatus: a.httpStatus ?? null,
      durationMs: a.durationMs ?? null,
    }));
  },
});
export async function retryDelivery(
  ctx: MutationCtx,
  id: Id<"webhookDeliveries">,
  expectedGeneration: number,
  key: string,
  keyHash?: string,
) {
  const d = await ctx.db.get("webhookDeliveries", id);
  if (!d) return deny("NOT_FOUND");
  // A delivery of a deleted destination is listed but not resent: it is inactive (conflict).
  const { endpoint, actor } = await endpointAccess(ctx, d.endpointId, keyHash, { deleted: "kept" });
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) return denyIdempotencyKey(key);
  const delivers = await endpointDelivers(ctx, endpoint);
  if (d.lastRetryKey === key) return summarizeDelivery(ctx, d, delivers);
  if (d.generation !== expectedGeneration || !canRetryDelivery(d, delivers))
    return deny("OPERATION_CONFLICT");
  await limitOrganizationAction(ctx, "webhook-retry", endpoint._id, 5);
  const generation = d.generation + 1;
  // O cancelamento é assíncrono. Se o worker já partiu, o claim recusa a geração antiga.
  if (d.state === "retry_wait" && d.workId) await pools.webhook.cancel(ctx, d.workId);
  await releaseWebhookSlot(ctx, d);
  await ctx.db.patch("webhookDeliveries", id, {
    state: "queued",
    generation,
    cycleAttempts: 0,
    resends: d.resends + 1,
    nextAttemptAt: Date.now(),
    leaseUntil: 0,
    code: undefined,
    httpStatus: undefined,
    durationMs: undefined,
    response: undefined,
    lastRetryKey: key,
    recoveries: 0,
  });
  await ctx.scheduler.runAfter(0, internal.webhookDelivery.dispatch, {
    deliveryId: id,
    generation,
  });
  await integrationAudit(
    ctx,
    (await ctx.db.get("projects", endpoint.projectId))!,
    actor,
    "webhook.retried",
    id,
    endpoint.environment,
  );
  return summarizeDelivery(ctx, (await ctx.db.get("webhookDeliveries", id))!, delivers);
}
export const retry = mutation({
  args: { deliveryId: v.id("webhookDeliveries"), expectedGeneration: v.number(), key: v.string() },
  returns: deliverySummary,
  handler: (ctx, args) => retryDelivery(ctx, args.deliveryId, args.expectedGeneration, args.key),
});
