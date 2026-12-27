import { defineTable } from "convex/server";
import { v } from "convex/values";
import { scopeFields } from "./operationValues";
import { OPERATION_SOURCES } from "./operationSources";
import { authorityValue } from "./authorityHealth";

export const metricKind = v.union(
  v.literal("queue"),
  v.literal("lease"),
  v.literal("cursor"),
  v.literal("source"),
  v.literal("webhook"),
  v.literal("certificate"),
);
export const auditFields = {
  organizationId: v.id("organizations"),
  projectId: v.optional(v.id("projects")),
  companyId: v.optional(v.id("companies")),
  environment: v.optional(scopeFields.environment),
  actor: v.string(),
  action: v.string(),
  target: v.string(),
  requestId: v.optional(v.string()),
  operationId: v.optional(v.id("operations")),
  eventId: v.optional(v.string()),
  code: v.optional(v.string()),
  status: v.optional(v.number()),
  durationMs: v.optional(v.number()),
};
export const thresholds = v.object({
  queue: v.number(),
  lease: v.number(),
  cursor: v.number(),
  source: v.number(),
  webhook: v.number(),
  certificate: v.number(),
});
export const operationSource = v.union(...OPERATION_SOURCES.map((source) => v.literal(source)));
export const sourceFailures = v.object({
  source: operationSource,
  count: v.number(),
  capped: v.boolean(),
});
export const metric = v.object({
  kind: metricKind,
  value: v.union(v.number(), v.null()),
  capped: v.boolean(),
  target: v.string(),
  sources: v.optional(v.array(sourceFailures)),
  /**
   * The instant a time metric counts from (#571): `value` is `now - anchor` for `queue`, `cursor`
   * and `webhook` and `anchor - now` for `certificate`, at the evaluation that measured it. The
   * console counts from the anchor, so a metric whose anchor and counts did not move keeps its
   * stored row and the panel does not run again every minute. Absent when there is nothing to
   * count from (an empty queue, no stream, no certificate).
   */
  anchor: v.optional(v.number()),
});
export const observabilityTables = {
  /**
   * Production calls to each fiscal authority, summed per five minutes and per company (#900,
   * `authorityHealth.ts`), for the public status page. `source` is a hash of the company id, so a
   * row names no organization or company; rows leave 24 hours after their bucket.
   */
  authorityCalls: defineTable({
    authority: authorityValue,
    bucket: v.number(),
    source: v.string(),
    answered: v.number(),
    failed: v.number(),
  }).index("by_authority_and_bucket_and_source", ["authority", "bucket", "source"]),
  operationalRetention: defineTable({
    organizationId: v.id("organizations"),
    nextAt: v.number(),
    generation: v.number(),
    scheduledId: v.id("_scheduled_functions"),
  }).index("by_organizationId", ["organizationId"]),
  operationalFailures: defineTable({
    ...scopeFields,
    operationId: v.id("operations"),
    source: operationSource,
    code: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_projectId_companyId_environment_source_createdAt", [
      "projectId",
      "companyId",
      "environment",
      "source",
      "createdAt",
    ])
    .index("by_organizationId_and_expiresAt", ["organizationId", "expiresAt"]),
  operationalAudit: defineTable({ ...auditFields, createdAt: v.number(), expiresAt: v.number() })
    .index("by_organizationId_and_createdAt", ["organizationId", "createdAt"])
    .index("by_organizationId_and_actor_and_createdAt", ["organizationId", "actor", "createdAt"])
    .index("by_organizationId_and_action_and_createdAt", ["organizationId", "action", "createdAt"])
    .index("by_organizationId_and_actor_and_action_and_createdAt", [
      "organizationId",
      "actor",
      "action",
      "createdAt",
    ])
    .index("by_organizationId_and_requestId", ["organizationId", "requestId"])
    .index("by_organizationId_and_operationId", ["organizationId", "operationId"])
    .index("by_organizationId_and_eventId", ["organizationId", "eventId"])
    .index("by_organizationId_and_target", ["organizationId", "target"])
    .index("by_organizationId_and_expiresAt", ["organizationId", "expiresAt"]),
  /**
   * The successful REST reads of an API key (#641), summed by key, route and minute instead of a
   * row each in `operationalAudit`. `lane` spreads the reads of one key, route and minute over
   * `READ_TOTAL_LANES` (eight) documents, so concurrent calls rarely write the same one; the total of a
   * minute is the sum of its lanes. `durationMs` is the sum of the durations, `maxDurationMs` the
   * longest. Leaves 30 days after its minute, with the HTTP rows of the audit.
   */
  restReadTotals: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    environment: scopeFields.environment,
    keyId: v.id("apiKeys"),
    route: v.string(),
    minute: v.number(),
    lane: v.number(),
    count: v.number(),
    durationMs: v.number(),
    maxDurationMs: v.number(),
    expiresAt: v.number(),
  })
    .index("by_keyId_and_route_and_minute_and_lane", ["keyId", "route", "minute", "lane"])
    .index("by_organizationId_and_minute", ["organizationId", "minute"])
    .index("by_organizationId_and_expiresAt", ["organizationId", "expiresAt"]),
  operationalMonitors: defineTable({
    ...scopeFields,
    ownerMembershipId: v.id("memberships"),
    enabled: v.boolean(),
    notify: v.boolean(),
    thresholds,
    /**
     * The settings' version: `configure` and `remove` compare it with the one the console read,
     * and an evaluation or a closure that stops the monitor moves it. The minute-by-minute chain
     * keeps its own fence in `operationalMonitorRuns` (#571), so this one changes only with what
     * the panel shows.
     */
    generation: v.number(),
    /** Written by evaluations before #571; the chain's next run is in `operationalMonitorRuns`. */
    scheduledId: v.optional(v.id("_scheduled_functions")),
    /** When `metrics` last changed (#571); the evaluation runs every minute regardless. */
    checkedAt: v.optional(v.number()),
    metrics: v.array(metric),
    /**
     * Why the evaluation turned the monitor off by itself, for the panel (#422):
     * `COMPANY_ARCHIVED`; `CAPTURE_RELEASE_WITHDRAWN` when production stopped being served because
     * the company's captures were withdrawn and it never released the issuance; `ACCESS_REVOKED`
     * for any other loss of access. Cleared when a manager configures the monitor again.
     */
    stopped: v.optional(v.object({ code: v.string(), at: v.number() })),
    createdAt: v.number(),
  })
    .index("by_organizationId", ["organizationId"])
    .index("by_projectId_and_companyId_and_environment", ["projectId", "companyId", "environment"]),
  /**
   * The evaluation chain of an enabled monitor (#571), apart from the monitor the console
   * subscribes to: each evaluation consumes `tick` and schedules the next with `tick + 1`, so a
   * duplicate or stale scheduled evaluation is a no-op, and writing it every minute runs no
   * query of the panel again. `checkedAt` is the last evaluation. Pausing, removing or losing access deletes it;
   * a monitor turned off by a patch (hosted cleanup scripts) keeps it, inert, as its next evaluation
   * finds the generation moved, until the recovery sweep's inspection deletes it (#679).
   */
  operationalMonitorRuns: defineTable({
    monitorId: v.id("operationalMonitors"),
    organizationId: v.id("organizations"),
    tick: v.number(),
    scheduledId: v.id("_scheduled_functions"),
    checkedAt: v.optional(v.number()),
  })
    .index("by_monitorId", ["monitorId"])
    .index("by_organizationId", ["organizationId"]),
  operationalAlerts: defineTable({
    monitorId: v.id("operationalMonitors"),
    organizationId: v.id("organizations"),
    kind: metricKind,
    state: v.union(v.literal("open"), v.literal("recovered")),
    /**
     * The value at the transition. While the alert stays open it follows count metrics; a time
     * metric only ages (#571), so it is kept until the target or the threshold changes.
     */
    value: v.number(),
    threshold: v.number(),
    target: v.string(),
    openedAt: v.number(),
    recoveredAt: v.optional(v.number()),
    lastNotifiedAt: v.number(),
    notifiedOpen: v.optional(v.boolean()),
    occurrences: v.number(),
  })
    .index("by_monitorId_and_kind", ["monitorId", "kind"])
    .index("by_organizationId_and_state", ["organizationId", "state"]),
  operationalNotifications: defineTable({
    organizationId: v.id("organizations"),
    monitorId: v.id("operationalMonitors"),
    alertId: v.id("operationalAlerts"),
    transition: v.union(v.literal("open"), v.literal("recovered")),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_expiresAt", ["organizationId", "expiresAt"]),
  /**
   * Unexpected errors of the console, the Worker and the backend (#665), one row per fingerprint
   * (`platformErrors.ts`). Saneado por `platform/error-report.ts`: no organization, company,
   * document, IP or message with data. Leaves 30 days after its last occurrence.
   */
  platformErrors: defineTable({
    fingerprint: v.string(),
    source: v.union(v.literal("console"), v.literal("worker"), v.literal("convex")),
    /**
     * Who reported it: `browser` (the console, unauthenticated, relayed by the Worker) or
     * `server` (the Worker itself or the backend). Each has its own hourly ceilings, so reports
     * forged from a browser never silence the server's.
     */
    channel: v.union(v.literal("browser"), v.literal("server")),
    kind: v.string(),
    where: v.string(),
    message: v.optional(v.string()),
    frame: v.optional(v.string()),
    sha: v.optional(v.string()),
    /** Occurrences recorded, at most one a minute. */
    count: v.number(),
    firstAt: v.number(),
    lastAt: v.number(),
    /** When the last e-mail of this error was handed over, for the hourly ceiling. */
    alertedAt: v.optional(v.number()),
    /** The `expire` that deletes the row. */
    expireJobId: v.optional(v.id("_scheduled_functions")),
    delivery: v.union(
      v.literal("unconfigured"),
      v.literal("pending"),
      v.literal("sent"),
      v.literal("failed"),
      v.literal("uncertain"),
      v.literal("suppressed"),
    ),
  })
    .index("by_fingerprint", ["fingerprint"])
    .index("by_channel_and_firstAt", ["channel", "firstAt"])
    .index("by_channel_and_alertedAt", ["channel", "alertedAt"]),
};
