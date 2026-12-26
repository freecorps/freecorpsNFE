import { defineTable } from "convex/server";
import { v } from "convex/values";
import { archiveOriginFields } from "./coldArchiveSchema";
import { environment } from "./projectValues";
import {
  nfeArtifactKind,
  nfeEventHold,
  nfeEventRelease,
  nfeEventState,
  nfeIssuanceEventKind,
  nfeIssuanceState,
  nfeLogoFields,
  nfeProfileFields,
  nfeProtocolFields,
  nfeResendRejection,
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
   * The company's logo for the DANFE of the NF-e it issued here (#1129), one row. The bytes are
   * inline (at most `MAX_DANFE_LOGO_BYTES`): no file to orphan, and the row goes with the company.
   * Read only by the DANFE of an `issued-xml` original and by the console; never by an issuance.
   */
  nfeLogos: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    ...nfeLogoFields,
    updatedBy: v.string(),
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
     * Copied from the snapshot at acceptance, so a list never parses it. The row still carries the
     * snapshot (up to 256 KiB), and reading the row reads it: `NFE_PAGE_BYTES` bounds the page.
     * `issuedAt` is the `dhEmi`, in Brasília.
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
    /**
     * The authority rejected a resend while the fate of an earlier submission is unknown (#1405).
     * Once written nothing is sent again: the key decides, and the state stays `processing`.
     */
    resendRejection: v.optional(nfeResendRejection),
    protocol: v.optional(nfeProtocolFields),
    /** The protocol's decision, written with it; the checkpoint moves the state from it. */
    outcome: v.optional(v.union(v.literal("authorized"), v.literal("denied"))),
    recoveredByConsult: v.optional(v.boolean()),
    /** The original (`issued-xml`) of the authorized `nfeProc`, processed into the documents. */
    documentArtifactId: v.optional(v.id("documentArtifacts")),
    code: v.optional(v.string()),
    rejections: v.optional(v.array(rejectionItem)),
    /** The latest cancellation request (#595); every attempt stays in `nfeCancellations`. */
    cancellationId: v.optional(v.id("nfeCancellations")),
    /** The voiding that holds this rejected number, pending or homologated (#595). */
    voidingId: v.optional(v.id("nfeVoidings")),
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
    // The lists filtered by state, as on `issuances`: a key's (project) and the console's (every
    // project of the company, without `organizationId` for the 64-character limit). In the first,
    // the implicit `_creationTime` orders the same as `createdAt`, written as `Date.now()` on
    // insert, up to ties in the same millisecond. A `createdAt` written later (a backfill, a
    // migration) would break that: the key's list by state would no longer follow it.
    .index("by_projectId_and_companyId_and_environment_and_state", [
      "projectId",
      "companyId",
      "environment",
      "state",
    ])
    .index("by_companyId_and_environment_and_state_and_createdAt", [
      "companyId",
      "environment",
      "state",
      "createdAt",
    ])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
  /**
   * Cancellation (event 110111) of an authorized NF-e, one row per request (#595). `sequence` is
   * the event's `nSeqEvento`: 1 for the first request, +1 after each rejection.
   */
  nfeCancellations: defineTable({
    ...archiveOriginFields,
    ...scope,
    nfeIssuanceId: v.id("nfeIssuances"),
    operationId: v.id("operations"),
    sequence: v.number(),
    justification: v.string(),
    /** `dhEvento`, frozen at acceptance in Brasília. */
    requestedAt: v.string(),
    state: nfeEventState,
    /** Times the stored event may have reached the authority. */
    submissions: v.number(),
    /** `DigestValue` of the stored signed event, which a consulted registration must repeat. */
    digest: v.optional(v.string()),
    protocol: v.optional(nfeProtocolFields),
    /** The registered `procEventoNFe`, kept among the documents' originals (`issued-xml`). */
    documentArtifactId: v.optional(v.id("documentArtifacts")),
    recoveredByConsult: v.optional(v.boolean()),
    code: v.optional(v.string()),
    rejections: v.optional(v.array(rejectionItem)),
    /** The authority's answer that holds the request without a decision (#919). */
    hold: v.optional(nfeEventHold),
    /** The person's decision that ended the hold; the request is then `rejected`. */
    release: v.optional(nfeEventRelease),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_operationId", ["operationId"])
    .index("by_nfeIssuanceId", ["nfeIssuanceId"])
    // The held ones (`isHeld`) without reading the history (#1307), as in `nfeVoidings`.
    .index("by_companyId_environment_state_protocol_status_hold_at", [
      "companyId",
      "environment",
      "state",
      "protocol.status",
      "hold.at",
    ])
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
  /**
   * Voiding (inutilização) of a range of rejected numbers of one series (#595). Each covered
   * issuance points here through `voidingId` while the request is pending or after it was
   * homologated; a rejected voiding frees them.
   */
  nfeVoidings: defineTable({
    ...archiveOriginFields,
    ...scope,
    operationId: v.id("operations"),
    series: v.string(),
    first: v.number(),
    last: v.number(),
    /** `ano` of the request, two digits of the year in Brasília at acceptance. */
    year: v.string(),
    justification: v.string(),
    state: nfeEventState,
    submissions: v.number(),
    /** The stored request's `Id`, the same in every resend. */
    rangeId: v.optional(v.string()),
    protocol: v.optional(nfeProtocolFields),
    /** The protocol came with 563: the same range was already voided by an earlier send. */
    duplicate: v.optional(v.boolean()),
    code: v.optional(v.string()),
    rejections: v.optional(v.array(rejectionItem)),
    /** The authority's answer that holds the request without a decision (#919). */
    hold: v.optional(nfeEventHold),
    /** The person's decision that ended the hold; the request is then `rejected`. */
    release: v.optional(nfeEventRelease),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_operationId", ["operationId"])
    .index("by_organizationId_and_companyId_and_environment_and_createdAt", [
      "organizationId",
      "companyId",
      "environment",
      "createdAt",
    ])
    // The held ones (`isHeld`) without reading the history (#1281). With `_and_` between the
    // fields the name would pass Convex's 64 characters.
    .index("by_companyId_environment_state_protocol_status_hold_at", [
      "companyId",
      "environment",
      "state",
      "protocol.status",
      "hold.at",
    ])
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
  /**
   * Preserved XML of the issuance: the signed NFe, the denied `nfeProc`, the signed cancellation
   * events and the voiding's request and `ProcInutNFe` (on the lowest issuance of its range).
   */
  nfeIssuanceArtifacts: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    nfeIssuanceId: v.id("nfeIssuances"),
    cancellationId: v.optional(v.id("nfeCancellations")),
    voidingId: v.optional(v.id("nfeVoidings")),
    kind: nfeArtifactKind,
    storageId: v.id("_storage"),
    sha256: v.string(),
    size: v.number(),
    createdAt: v.number(),
  })
    .index("by_nfeIssuanceId_and_kind", ["nfeIssuanceId", "kind"])
    .index("by_nfeIssuanceId_and_kind_and_cancellationId", [
      "nfeIssuanceId",
      "kind",
      "cancellationId",
    ])
    .index("by_voidingId", ["voidingId"])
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
  /**
   * State of the synthetic authority of the simulated sandbox, per access key; for a cancellation
   * event or a voiding, `accessKey` holds the event's or the range's `Id` instead.
   */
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
