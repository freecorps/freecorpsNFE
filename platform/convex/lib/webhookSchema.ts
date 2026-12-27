import { defineTable } from "convex/server";
import { v } from "convex/values";
import { vWorkId } from "@convex-dev/workpool";
import { scopeFields } from "./operationValues";
import { eventType, subscriptionType, deliveryState } from "./webhookValues";
export const webhookTables = {
  webhookEndpoints: defineTable({
    ...scopeFields,
    name: v.string(),
    url: v.string(),
    events: v.array(subscriptionType),
    active: v.boolean(),
    version: v.number(),
    secretVersion: v.number(),
    secret: v.string(),
    previousSecret: v.optional(v.string()),
    previousVersion: v.optional(v.number()),
    previousUntil: v.optional(v.number()),
    /** The `expireSecret` that erases `previousSecret` at `previousUntil`. */
    previousJobId: v.optional(v.id("_scheduled_functions")),
    projectEpoch: v.number(),
    grantEpoch: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    /**
     * Logical deletion: the row stays, inactive and without its secret, because deliveries,
     * attempts and audit point at it and closure drains them through it. A deleted destination
     * leaves the listing and the limits, and never sends again.
     */
    deletedAt: v.optional(v.number()),
    /** The `Idempotency-Key` of the REST creation, unique per project, and its request hash. */
    idempotencyKey: v.optional(v.string()),
    requestHash: v.optional(v.string()),
  })
    // `deletedAt` undefined selects the kept destinations; `active` true, the ones that receive.
    .index("by_companyId_and_environment_and_deletedAt_and_active", [
      "companyId",
      "environment",
      "deletedAt",
      "active",
    ])
    .index("by_projectId_and_companyId_and_environment_and_deletedAt_active", [
      "projectId",
      "companyId",
      "environment",
      "deletedAt",
      "active",
    ])
    .index("by_projectId_and_idempotencyKey", ["projectId", "idempotencyKey"]),
  outboxEvents: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    environment: scopeFields.environment,
    projectId: v.optional(v.id("projects")),
    logicalKey: v.string(),
    eventId: v.string(),
    type: eventType,
    resourceType: v.union(
      v.literal("document"),
      v.literal("import"),
      v.literal("endpoint"),
      v.literal("connection"),
      v.literal("issuance"),
      v.literal("nfe_issuance"),
    ),
    resourceId: v.string(),
    resourceVersion: v.number(),
    body: v.string(),
    createdAt: v.number(),
  })
    .index("by_logicalKey", ["logicalKey"])
    .index("by_organizationId", ["organizationId"]),
  webhookDeliveries: defineTable({
    endpointId: v.id("webhookEndpoints"),
    eventId: v.id("outboxEvents"),
    state: deliveryState,
    generation: v.number(),
    attempts: v.number(),
    resends: v.number(),
    cycleAttempts: v.number(),
    nextAttemptAt: v.number(),
    leaseUntil: v.number(),
    createdAt: v.number(),
    code: v.optional(v.string()),
    httpStatus: v.optional(v.number()),
    durationMs: v.optional(v.number()),
    response: v.optional(v.string()),
    lastRetryKey: v.optional(v.string()),
    recoveries: v.optional(v.number()),
    /** The Workpool job of the last dispatch: `recover` asks it whether the attempt is lost. */
    workId: v.optional(vWorkId),
    poolState: v.optional(v.union(v.literal("waiting"), v.literal("active"))),
  })
    .index("by_endpointId", ["endpointId"])
    .index("by_endpointId_and_poolState_and_nextAttemptAt", [
      "endpointId",
      "poolState",
      "nextAttemptAt",
    ])
    .index("by_endpointId_and_state_and_createdAt", ["endpointId", "state", "createdAt"])
    // Read by `operatorSummary.stopped` (#679) and reserved for a redelivery sweep. Recreating it
    // later would require a backfill of the whole table, so it stays declared.
    .index("by_state_and_nextAttemptAt", ["state", "nextAttemptAt"]),
  webhookAttempts: defineTable({
    deliveryId: v.id("webhookDeliveries"),
    generation: v.number(),
    number: v.number(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    code: v.optional(v.string()),
    httpStatus: v.optional(v.number()),
    durationMs: v.optional(v.number()),
    response: v.optional(v.string()),
  })
    .index("by_deliveryId", ["deliveryId"])
    .index("by_deliveryId_and_generation", ["deliveryId", "generation"]),
};
