import { ConvexError } from "convex/values";
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { authenticateKey, keyAccess, projectAccess, SWITCH_OFF } from "./operationAccess";
import { inCustody } from "./coldArchiveCore";
import { connectionName, nfseCaptureTask } from "./captureValues";
import { baseEnvironment, environmentServed, type EnvironmentPurpose } from "./environmentAccess";
import {
  isConsoleProject,
  projectGrant,
  requireProject,
  requireGrantableCompany,
} from "./projectAccess";
import { deny, requireInsider } from "./organizationAccess";
import { normalizeWebhookUrl } from "./webhookUrl";
import {
  webhookEventScope,
  webhookEvents,
  type WebhookEnvelope,
  type WebhookEventType,
} from "@freecorps/contracts";
export type WebhookScope = Pick<
  Doc<"webhookEndpoints">,
  "organizationId" | "projectId" | "companyId" | "environment"
>;
/** `purpose` is what the environment is checked for; the callers that only switch off pass `SWITCH_OFF`. */
export async function webhookAccess(
  ctx: QueryCtx,
  scope: WebhookScope,
  keyHash?: string,
  purpose: EnvironmentPurpose = "webhooks:manage",
) {
  const op = { ...scope, task: { scope: "webhooks:manage" as const } };
  if (keyHash) {
    const key = await keyAccess(ctx, keyHash, op, purpose);
    return `key:${key._id}`;
  }
  const { membership, user } = await requireProject(ctx, scope.organizationId, scope.projectId);
  await requireGrantableCompany(ctx, membership, scope.companyId);
  await projectAccess(ctx, op, purpose);
  return user._id;
}
/**
 * `deleted: "kept"` reaches a deleted destination too: its delivery history stays readable and a
 * repeated deletion answers the same result. Every other caller sees a deleted destination as
 * `NOT_FOUND`, after the access checks, so only who could manage it learns it is gone.
 */
type EndpointOptions = { deleted?: "kept"; purpose?: EnvironmentPurpose };
export async function endpointAccess(
  ctx: QueryCtx,
  id: Id<"webhookEndpoints">,
  keyHash?: string,
  options: EndpointOptions = {},
) {
  const endpoint = await ctx.db.get("webhookEndpoints", id);
  if (!endpoint) return deny("NOT_FOUND");
  if (!keyHash) await requireInsider(ctx, endpoint.organizationId);
  const actor = await webhookAccess(ctx, endpoint, keyHash, options.purpose);
  if (endpoint.deletedAt !== undefined && options.deleted !== "kept") return deny("NOT_FOUND");
  return { endpoint, actor };
}
/**
 * The access path of what custody keeps for webhooks (ADR 0009, §§2-3): listing, switching off and
 * rotating the secret. The key (or the member who manages the project, with access to the
 * company), the active project and the grant's `webhooks:manage` in the environment are checked
 * as in `webhookAccess`, without the archive refusal of `companyScopeAccess` and without reading
 * fiscal data. `companyScopeAccess` keeps that refusal for everything else, idempotent
 * repetitions included.
 */
async function custodyAccess(
  ctx: QueryCtx,
  scope: WebhookScope,
  keyHash?: string,
  purpose: EnvironmentPurpose = "webhooks:manage",
) {
  let actor: string;
  let grantEpoch: number | null = null;
  if (keyHash) {
    const key = await authenticateKey(ctx, keyHash, { archived: "allowed" });
    if (key.organizationId !== scope.organizationId || key.projectId !== scope.projectId)
      return deny("NOT_FOUND");
    const index = key.companyIds.indexOf(scope.companyId);
    if (index < 0) return deny("NOT_FOUND");
    grantEpoch = key.grantEpochs[index]!;
    if (key.environment !== scope.environment) deny("ENVIRONMENT_DENIED");
    if (!key.scopes.includes("webhooks:manage")) deny("SCOPE_DENIED");
    actor = `key:${key._id}`;
  } else {
    const { membership, user } = await requireProject(ctx, scope.organizationId, scope.projectId, {
      archived: "allowed",
    });
    await requireGrantableCompany(ctx, membership, scope.companyId);
    actor = user._id;
  }
  const company = await ctx.db.get("companies", scope.companyId);
  const project = await ctx.db.get("projects", scope.projectId);
  const grant = await projectGrant(ctx, scope.projectId, scope.companyId);
  if (
    !company ||
    company.organizationId !== scope.organizationId ||
    !(await environmentServed(ctx, company, scope.environment, purpose)) ||
    !project ||
    project.organizationId !== scope.organizationId ||
    project.state !== "active" ||
    isConsoleProject(project) ||
    !grant?.active ||
    grant.organizationId !== scope.organizationId ||
    !grant.environments.includes(scope.environment) ||
    (grantEpoch !== null && grantEpoch !== grant.accessEpoch)
  )
    return deny("NOT_FOUND");
  if (!grant.scopes.includes("webhooks:manage"))
    return deny("NOT_FOUND", grantEpoch !== null ? { reason: "SCOPE_NOT_GRANTED" } : {});
  return actor;
}
/**
 * `webhookAccess` for what custody keeps: a hot organization (or one in its notice) takes the
 * usual path; one in custody, `custodyAccess`.
 */
export async function keptWebhookAccess(
  ctx: QueryCtx,
  scope: WebhookScope,
  keyHash?: string,
  purpose?: EnvironmentPurpose,
) {
  if (!(await inCustody(ctx, scope.organizationId)))
    return webhookAccess(ctx, scope, keyHash, purpose);
  return custodyAccess(ctx, scope, keyHash, purpose);
}
/** `endpointAccess` for switching off and rotating, which custody keeps; `custody` says which. */
export async function keptEndpointAccess(
  ctx: QueryCtx,
  id: Id<"webhookEndpoints">,
  keyHash?: string,
  purpose?: EnvironmentPurpose,
) {
  const endpoint = await ctx.db.get("webhookEndpoints", id);
  if (!endpoint) return deny("NOT_FOUND");
  // Before the custody state, which an outsider must not learn either.
  if (!keyHash) await requireInsider(ctx, endpoint.organizationId);
  if (!(await inCustody(ctx, endpoint.organizationId)))
    return { ...(await endpointAccess(ctx, id, keyHash, { purpose })), custody: false };
  const actor = await custodyAccess(ctx, endpoint, keyHash, purpose);
  if (endpoint.deletedAt !== undefined) return deny("NOT_FOUND");
  return { endpoint, actor, custody: true };
}
type EventTask = { scope: ReturnType<typeof webhookEventScope>; name?: string };
/** The reading of the NFS-e connection, told by its task (`environmentPurpose`). */
const nfseConnectionTask: EventTask = { scope: "connections:read", name: nfseCaptureTask.name };
/**
 * What subscribing to `events` is checked for, one task per scope. A `connection.*` event covers
 * the NF-e and the NFS-e captures, each opened in production by its own release (ADR 0018, §5):
 * either reading allows the subscription. What is delivered is decided event by event
 * (`deliveredTask`), so subscribing never opens the capture that was not released.
 */
export async function subscribedTasks(
  ctx: QueryCtx,
  scope: Pick<WebhookScope, "organizationId" | "companyId" | "environment">,
  events: readonly string[],
): Promise<EventTask[]> {
  const tasks: EventTask[] = [];
  for (const required of new Set(events.map((e) => webhookEventScope(e as WebhookEventType)))) {
    if (required === "connections:read") {
      // A company that is not the organization's is refused by the access check that follows.
      const company = await ctx.db.get("companies", scope.companyId);
      if (
        company?.organizationId === scope.organizationId &&
        !(await environmentServed(ctx, company, scope.environment, required))
      ) {
        tasks.push(nfseConnectionTask);
        continue;
      }
    }
    tasks.push({ scope: required });
  }
  return tasks;
}
type DeliveredEvent = Pick<Doc<"outboxEvents">, "type" | "body">;
/**
 * What delivering an event is checked for: a `connection.*` event, by the capture it came from.
 * One without `service` predates the field, and with it the NFS-e connection.
 */
function deliveredTask(event: DeliveredEvent): EventTask {
  const scope = webhookEventScope(event.type as WebhookEventType);
  if (scope !== "connections:read") return { scope };
  const { resource } = JSON.parse(event.body) as WebhookEnvelope;
  return resource.service === connectionName("nfse-distribution") ? nfseConnectionTask : { scope };
}
export async function subscribedAccess(
  ctx: QueryCtx,
  endpoint: WebhookScope,
  events: readonly string[],
  keyHash?: string,
  purpose?: EnvironmentPurpose,
) {
  for (const task of await subscribedTasks(ctx, endpoint, events)) {
    const op = { ...endpoint, task };
    if (keyHash) await keyAccess(ctx, keyHash, op, purpose);
    else await projectAccess(ctx, op, purpose);
  }
}
/**
 * The last event of a production capture whose release was withdrawn (#422). Withdrawing takes
 * `webhooks:manage` away from production (`environmentServed`), so this event is checked
 * with the reading either withdrawn release keeps (`SWITCH_OFF`), plus the grant's own
 * `webhooks:manage` (the NFS-e already captured have their own rule, `deliveryPurpose`): it
 * reaches, and is retried to, the endpoints that subscribed to it while the release held. Every
 * other check (active endpoint, project, grant, epochs, closure) stays.
 */
export const RELEASE_WITHDRAWN_EVENT = "connection.release_withdrawn" satisfies WebhookEventType;
/** What delivering an NFS-e already stored asks of the environment (ADR 0018, §3). */
const NFSE_DELIVERY = "nfse-documents:deliver" satisfies EnvironmentPurpose;
/**
 * What the environment is checked for to deliver `event`; undefined, `webhooks:manage` itself. An
 * NFS-e of the destination's own company goes out also after the NFS-e capture is withdrawn; an
 * NF-e, or a document that no longer resolves, does not.
 */
async function deliveryPurpose(
  ctx: QueryCtx,
  endpoint: WebhookScope,
  event: DeliveredEvent,
): Promise<EnvironmentPurpose | undefined> {
  if (event.type === RELEASE_WITHDRAWN_EVENT) return SWITCH_OFF;
  // The base environment has no release to withdraw: no document is read for it.
  if (!event.type.startsWith("document.") || endpoint.environment === baseEnvironment()) return;
  const { resource } = JSON.parse(event.body) as WebhookEnvelope;
  const id = ctx.db.normalizeId("fiscalDocuments", resource.id);
  const document = id && (await ctx.db.get("fiscalDocuments", id));
  return document &&
    document.model === "nfse" &&
    document.organizationId === endpoint.organizationId &&
    document.companyId === endpoint.companyId &&
    document.environment === endpoint.environment
    ? NFSE_DELIVERY
    : undefined;
}
/**
 * What the listing checks the environment for to say that a destination delivers: one that
 * subscribes to documents still does after the NFS-e capture is withdrawn (`deliveryPurpose`).
 */
export async function listedPurpose(
  ctx: QueryCtx,
  endpoint: WebhookScope & { events: readonly string[] },
): Promise<EnvironmentPurpose> {
  const company = await ctx.db.get("companies", endpoint.companyId);
  return company?.organizationId === endpoint.organizationId &&
    endpoint.events.some((event) => event.startsWith("document.")) &&
    (await environmentServed(ctx, company, endpoint.environment, NFSE_DELIVERY))
    ? NFSE_DELIVERY
    : "webhooks:manage";
}
export async function endpointAllowed(
  ctx: QueryCtx,
  endpoint: Doc<"webhookEndpoints">,
  event: DeliveredEvent,
) {
  // Deletion also switches the destination off; both are checked before each send.
  if (!endpoint.active || endpoint.deletedAt !== undefined) return false;
  try {
    const notice = event.type === RELEASE_WITHDRAWN_EVENT;
    const { project, grant } = await projectAccess(
      ctx,
      { ...endpoint, task: { scope: notice ? "connections:read" : "webhooks:manage" } },
      await deliveryPurpose(ctx, endpoint, event),
    );
    if (endpoint.projectEpoch !== project.accessEpoch || endpoint.grantEpoch !== grant.accessEpoch)
      return false;
    if (notice && !isConsoleProject(project)) {
      const own = await projectGrant(ctx, endpoint.projectId, endpoint.companyId);
      if (!own?.scopes.includes("webhooks:manage")) return false;
    }
    if (event.type !== "webhook.test")
      await projectAccess(ctx, { ...endpoint, task: deliveredTask(event) });
    return true;
  } catch (error) {
    if (error instanceof ConvexError) return false;
    throw error;
  }
}
export function validateEndpoint(input: { name: string; url: string; events: WebhookEventType[] }) {
  if (
    !input.name.trim() ||
    input.name.length > 100 ||
    !input.events.length ||
    input.events.length > webhookEvents.length ||
    new Set(input.events).size !== input.events.length
  )
    return deny("INVALID_REQUEST");
  const url = endpointUrl(input.url);
  // The console and the REST answer (`error.field`) point at the URL, not at the whole request.
  if (url === null) return deny("INVALID_REQUEST", { field: "url" });
  return { name: input.name.trim(), url, events: input.events };
}
/**
 * The normalized destination: https:// with a public DNS name, port 443, no IP literal,
 * credentials, query or fragment. Null when any of these fails.
 */
export function endpointUrl(value: string) {
  if (value.length > 2048) return null;
  try {
    if (new URL(value).hash) return null;
    const url = new URL(normalizeWebhookUrl(value));
    if ((url.port && url.port !== "443") || url.search || url.hash) return null;
    return url.href;
  } catch {
    return null;
  }
}
