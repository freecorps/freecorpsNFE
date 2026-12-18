import { defineTable } from "convex/server";
import { v } from "convex/values";
import { archiveOriginFields } from "./coldArchiveSchema";
import { environment } from "./projectValues";
import {
  nfeArtifactKind,
  nfeIssuanceEventKind,
  nfeIssuanceState,
  nfeProfileFields,
  nfeProtocolFields,
  nfeTransport,
  rejectionItem,
} from "./nfeIssuanceValues";

const scope = {
  organizationId: v.id("organizations"),
  projectId: v.id("projects"),
  companyId: v.id("companies"),
  environment,
};

/** NF-e 55 issuance (ADR 0016, slice 3), apart from the NFS-e tables. */
export const nfeIssuanceTables = {
  /** NF-e profile of a company, one row; every change bumps `version` and writes companyAudit. */
  nfeProfiles: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    ...nfeProfileFields,
    version: v.number(),
    updatedBy: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_companyId", ["companyId"])
    .index("by_organizationId", ["organizationId"]),
  /**
   * Last NF-e number handed out per company, environment and series; never decreases. `start` is
   * the first number (1 when absent); an owner or admin sets it while nothing was reserved.
   */
  nfeSequences: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    environment,
    series: v.string(),
    last: v.number(),
    start: v.optional(v.number()),
    startSetBy: v.optional(v.string()),
    startSetAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_companyId_and_environment_and_series", ["companyId", "environment", "series"])
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
  /**
   * One row per accepted request and per reserved number, created in the transaction that
   * reserves it. A rejected or denied number stays here, never reserved again.
   */
  nfeIssuances: defineTable({
    ...archiveOriginFields,
    ...scope,
    operationId: v.id("operations"),
    state: nfeIssuanceState,
    transport: nfeTransport,
    series: v.string(),
    number: v.number(),
    /** Canonical JSON of the frozen request (issuer included) and assignment, never rewritten. */
    snapshot: v.string(),
    snapshotSha256: v.string(),
    /**
     * Copied from the snapshot at acceptance, so a list page never reads snapshots of up to
     * 256 KiB each. `issuedAt` is the `dhEmi`, in Brasília.
     */
    summary: v.object({
      issuedAt: v.string(),
      recipientCnpj: v.string(),
      recipientName: v.string(),
      invoiceAmount: v.string(),
    }),
    /** Times the stored NFe may have reached the authority. */
    submissions: v.number(),
    /** Fixed with the signed XML, before the first submission. */
    accessKey: v.optional(v.string()),
    /** `DigestValue` of the stored signature, which the protocol's `digVal` must repeat. */
    digest: v.optional(v.string()),
    /**
     * `nRec` of the last batch the authority took with a receipt (cStat 103). The next attempt
     * asks the receipt before the key: while the batch is processing the key reads "não consta",
     * which would let the same bytes leave again.
     */
    receipt: v.optional(v.string()),
    protocol: v.optional(nfeProtocolFields),
    /** The protocol's decision, written with it; the checkpoint moves the state from it. */
    outcome: v.optional(v.union(v.literal("authorized"), v.literal("denied"))),
    recoveredByConsult: v.optional(v.boolean()),
    /** The original (`issued-xml`) of the authorized `nfeProc`, processed into the documents. */
    documentArtifactId: v.optional(v.id("documentArtifacts")),
    code: v.optional(v.string()),
    rejections: v.optional(v.array(rejectionItem)),
    version: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_operationId", ["operationId"])
    .index("by_companyId_and_environment_and_series_and_number", [
      "companyId",
      "environment",
      "series",
      "number",
    ])
    .index("by_projectId_and_companyId_and_environment_and_createdAt", [
      "projectId",
      "companyId",
      "environment",
      "createdAt",
    ])
    .index("by_organizationId_and_companyId_and_environment_and_createdAt", [
      "organizationId",
      "companyId",
      "environment",
      "createdAt",
    ])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
  /** Preserved XML of the issuance: the signed NFe and, for a denial, the denied `nfeProc`. */
  nfeIssuanceArtifacts: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    nfeIssuanceId: v.id("nfeIssuances"),
    kind: nfeArtifactKind,
    storageId: v.id("_storage"),
    sha256: v.string(),
    size: v.number(),
    createdAt: v.number(),
  })
    .index("by_nfeIssuanceId_and_kind", ["nfeIssuanceId", "kind"])
    .index("by_storageId", ["storageId"])
    .index("by_organizationId", ["organizationId"]),
  /** Append-only history of the issuance. */
  nfeIssuanceEvents: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    nfeIssuanceId: v.id("nfeIssuances"),
    kind: nfeIssuanceEventKind,
    operationId: v.optional(v.id("operations")),
    code: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_nfeIssuanceId", ["nfeIssuanceId"])
    .index("by_organizationId", ["organizationId"]),
  /** State of the synthetic authority of the simulated sandbox, per access key. */
  nfeIssuanceSimulations: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    environment,
    accessKey: v.string(),
    /** Submissions that reached the synthetic authority. */
    posts: v.number(),
    /** Consultations that still answer "não consta" (scenario `duplicidade`). */
    lag: v.number(),
    /** Set when the authority decided: the protocol it keeps for the key. */
    status: v.optional(v.string()),
    protocolNumber: v.optional(v.string()),
    receivedAt: v.optional(v.string()),
    digest: v.optional(v.string()),
  })
    .index("by_companyId_and_environment_and_accessKey", ["companyId", "environment", "accessKey"])
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
};
