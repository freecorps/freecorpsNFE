import { defineTable } from "convex/server";
import { v } from "convex/values";
import { archiveOriginFields } from "./coldArchiveSchema";
import { scopeFields } from "./operationValues";
import {
  DOCUMENT_CONTENT_FORMAT,
  documentCard,
  documentModel,
  fiscalView,
  projectionState,
} from "./documentValues";

export const importTables = {
  importMaintenance: defineTable({
    key: v.literal("storage-cleanup"),
    lastSweptAt: v.number(),
    requestedUntil: v.number(),
    nextAt: v.optional(v.number()),
    /** The run scheduled for `nextAt` (#679); absent on rows written before it. */
    scheduledId: v.optional(v.id("_scheduled_functions")),
    cursor: v.optional(v.string()),
    scanBefore: v.optional(v.number()),
  }).index("by_key", ["key"]),
  imports: defineTable({
    ...archiveOriginFields,
    ...scopeFields,
    key: v.string(),
    requestHash: v.string(),
    completedAt: v.optional(v.number()),
    /**
     * How the bell finds the batch's refused files (`consoleHome.failedImportsOf`): `company`, by the
     * company's index, since each file carries `companyId` and `environment` (#1356); `true`, by the
     * `refused` of the files of that batch (#1015); absent, admitted before both, only by the
     * responses of their operations. Older batches are never filled in: the bell reads the month's.
     */
    marksRefusals: v.optional(v.union(v.literal(true), v.literal("company"))),
    /** The job of `imports.expire`, for `retentionRecovery`; absent on batches from before #1365. */
    expireJobId: v.optional(v.id("_scheduled_functions")),
    createdAt: v.number(),
  })
    .index("by_organizationId_and_projectId_and_key", ["organizationId", "projectId", "key"])
    .index("by_organizationId_and_companyId_and_environment", [
      "organizationId",
      "companyId",
      "environment",
    ])
    .index("by_organizationId_and_environment", ["organizationId", "environment"])
    // The batches from before the company's index of refusals, apart from the ones in it (#1356).
    .index("by_companyId_and_environment_and_marksRefusals", [
      "companyId",
      "environment",
      "marksRefusals",
    ])
    // The batches still open, oldest first, for `operatorSummary.stopped` (#679).
    .index("by_completedAt_and_createdAt", ["completedAt", "createdAt"]),
  importFiles: defineTable({
    ...archiveOriginFields,
    importId: v.id("imports"),
    /** The batch's own, for the index of the refused files (#1356); absent on files before it. */
    companyId: v.optional(v.id("companies")),
    environment: v.optional(scopeFields.environment),
    position: v.number(),
    name: v.string(),
    size: v.number(),
    sha256: v.string(),
    state: v.union(
      v.literal("reserved"),
      v.literal("uploaded"),
      v.literal("accepted"),
      v.literal("expired"),
    ),
    expiresAt: v.number(),
    tokenHash: v.optional(v.string()),
    tokenExpiresAt: v.optional(v.number()),
    tokenKeyId: v.optional(v.id("apiKeys")),
    tokenMembershipId: v.optional(v.id("memberships")),
    tokenAccessVersion: v.optional(v.string()),
    tokenProjectEpoch: v.optional(v.number()),
    tokenGrantEpoch: v.optional(v.number()),
    storageId: v.optional(v.id("_storage")),
    operationId: v.optional(v.id("operations")),
    processingOperationId: v.optional(v.id("operations")),
    /** The file's current operation succeeded and refused the XML (`importOutcome`, #1015). */
    refused: v.optional(v.literal(true)),
    /** When it was refused, so a new refusal shows a batch marked as seen again. */
    refusedAt: v.optional(v.number()),
    uploadedAt: v.optional(v.number()),
  })
    .index("by_importId", ["importId"])
    .index("by_importId_and_state", ["importId", "state"])
    .index("by_state", ["state"])
    .index("by_operationId", ["operationId"])
    // The bell (`consoleHome.failedImportsOf`, #1356): the file of a stopped reprocessing, and the
    // company's refused files, without walking its batches.
    .index("by_processingOperationId", ["processingOperationId"])
    .index("by_companyId_and_environment_and_refused", ["companyId", "environment", "refused"])
    .index("by_storageId", ["storageId"])
    .index("by_tokenHash", ["tokenHash"]),
  fiscalDocuments: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    environment: scopeFields.environment,
    model: documentModel,
    // Absent: received (imported or captured), or an NF-e the platform issued before #1524.
    // `emitted`: a note authorized by the platform and published in `documents/1` from its
    // `issued-xml` original, NFS-e (`issuances.documentId`; ADR 0018, §5) or NF-e (ADR 0016).
    // The Início's counts and the summary listing leave it out.
    direction: v.optional(v.literal("emitted")),
    // #108: the `tpAmb` that the note's own XML declares, written by each published version
    // (`importProcessing.publishVersion`); "1" is never replaced. A received note may be real
    // whatever `environment` holds it, so the early purge reads this mark, never `environment`.
    // Absent (a summary only, a version published before #108, an ABRASF NFS-e): not known to be
    // homologação, so treated as real.
    tpAmb: v.optional(v.union(v.literal("1"), v.literal("2"))),
    fiscalKey: v.string(),
    publishedVersionId: v.optional(v.id("documentVersions")),
    publicVersion: v.optional(v.number()),
    listedAt: v.optional(v.number()),
    projectionGeneration: v.optional(v.number()),
    projectionVerifyOriginals: v.optional(v.boolean()),
    // The current projection already started over once by itself, after a step that died (#942).
    projectionRetried: v.optional(v.boolean()),
    evidenceBackfill: v.optional(v.boolean()),
    // No longer read or written (#897): rows indexed by the old backfill still carry `false`.
    historyIndexing: v.optional(v.boolean()),
    projectionState: v.optional(projectionState),
    fiscalSituation: v.optional(fiscalView),
    // The authority confirmed the cancellation of this NFS-e, issued here, without serving its
    // event (#1056). Kept once written: `cancellationUnreadOf` stops showing it when the event is read.
    cancellationUnread: v.optional(v.literal(true)),
    completeness: v.number(),
    createdAt: v.number(),
    // ADR 0010, phase C: the passage of the note's content to the cold tier (`coldTier.ts`).
    // Absent while hot; `moving` from the claim until every published version is cold; `cold`
    // after. The row itself, its listing and its dedup key always stay hot (the residue).
    coldState: v.optional(v.union(v.literal("moving"), v.literal("cold"))),
    coldClaimedAt: v.optional(v.number()),
    coldAt: v.optional(v.number()),
  })
    .index("by_companyId_environment_listedAt", ["companyId", "environment", "listedAt"])
    // The Início's month of received documents (#1356): the company's own emitted notes stay out of
    // the range, so they never take the place of a received one in the limit.
    .index("by_companyId_environment_direction_listedAt", [
      "companyId",
      "environment",
      "direction",
      "listedAt",
    ])
    // `direction` before the date: the sweep's range leaves out the emitted notes, which never go cold.
    .index("by_coldState_and_direction_and_createdAt", ["coldState", "direction", "createdAt"])
    .index("by_organizationId_and_coldState", ["organizationId", "coldState"])
    .index("by_organizationId_companyId_environment_model_fiscalKey", [
      "organizationId",
      "companyId",
      "environment",
      "model",
      "fiscalKey",
    ])
    .index("by_organizationId_and_companyId_and_environment_and_completeness", [
      "organizationId",
      "companyId",
      "environment",
      "completeness",
    ])
    // The Início's first received document (`consoleHome`): a note the site issued, published
    // since ADR 0018, is not one, and the index skips it without reading it.
    .index("by_organizationId_companyId_environment_direction_completeness", [
      "organizationId",
      "companyId",
      "environment",
      "direction",
      "completeness",
    ])
    .index("by_organizationId_and_environment", ["organizationId", "environment"])
    .index("by_organizationId_and_direction_and_tpAmb", ["organizationId", "direction", "tpAmb"]),
  documentArtifacts: defineTable({
    ...archiveOriginFields,
    parentArtifactId: v.optional(v.id("documentArtifacts")),
    entryIndex: v.optional(v.number()),
    entrySha256: v.optional(v.string()),
    ...scopeFields,
    documentId: v.optional(v.id("fiscalDocuments")),
    fileId: v.optional(v.id("importFiles")),
    captureStreamId: v.optional(v.id("captureStreams")),
    processingOperationId: v.optional(v.id("operations")),
    // The raw XML in Convex file storage (hot), or, once its note went cold (ADR 0010, decision
    // 8), absent: the original then lives in the cold tier's bucket under `objectKey`, as the
    // gzip of the raw bytes. Exactly one of the two is set; `sha256` and `size` stay those of the
    // raw XML in both, and every read checks them (`lib/documentOriginalRead.ts`).
    storageId: v.optional(v.id("_storage")),
    objectKey: v.optional(v.string()),
    // The SHA-256 and size of the object's bytes (the gzip), so the backup and the ADR 0009
    // package check the bucket without decompressing.
    objectSha256: v.optional(v.string()),
    objectSize: v.optional(v.number()),
    sha256: v.string(),
    size: v.number(),
    // `issued-xml`: the authorized `nfeProc` of an NF-e the platform issued (ADR 0016, §3).
    source: v.union(
      v.literal("imported-xml"),
      v.literal("distribution-xml"),
      v.literal("issued-xml"),
    ),
    importedAt: v.number(),
    // An accepted ABRASF NFS-e batch: no document of its own, since each of its notes has an
    // entry artifact with one, and not a refusal. Absent on every other artifact, so the files
    // without a recognized document are one index range (`lib/unclassifiedArtifacts.ts`, #44).
    nfseBatch: v.optional(v.literal(true)),
    // The `tpAmb` that an imported file refused without a document declares, from its normalized
    // note or, without one, from its bytes (`documentValues.scannedTpAmb`), written by
    // `importProcessing.stage`; "1" is never replaced. The fiscal guard reads it, since such an
    // original has no `fiscalDocuments.tpAmb` to carry the mark.
    tpAmb: v.optional(v.union(v.literal("1"), v.literal("2"))),
  })
    .index("by_storageId", ["storageId"])
    .index("by_objectKey", ["objectKey"])
    .index("by_fileId", ["fileId"])
    .index("by_parentArtifactId_entryIndex", ["parentArtifactId", "entryIndex"])
    .index("by_companyId_environment_documentId_importedAt", [
      "companyId",
      "environment",
      "documentId",
      "importedAt",
    ])
    .index("by_companyId_environment_documentId_nfseBatch_importedAt", [
      "companyId",
      "environment",
      "documentId",
      "nfseBatch",
      "importedAt",
    ])
    .index("by_documentId", ["documentId"])
    .index("by_organizationId_and_documentId_and_tpAmb", ["organizationId", "documentId", "tpAmb"]),
  documentVersions: defineTable({
    ...archiveOriginFields,
    parentVersionId: v.optional(v.id("documentVersions")),
    entryIndex: v.optional(v.number()),
    artifactId: v.id("documentArtifacts"),
    operationId: v.id("operations"),
    documentId: v.optional(v.id("fiscalDocuments")),
    state: v.union(v.literal("staging"), v.literal("complete")),
    code: v.string(),
    kind: v.string(),
    completeness: v.number(),
    schema: v.union(v.string(), v.null()),
    parserVersion: v.string(),
    normalizerVersion: v.union(v.string(), v.null()),
    processorVersion: v.string(),
    // ADR 0010, B8: absent once the content lives only in the verified blob (`contentStorageId`),
    // with `fiscalEvidence` and the version's `documentItems` rows. A version without a blob keeps
    // them inline for good.
    result: v.optional(v.string()),
    // Older complete versions stay readable; staging without a hash cannot resume.
    outputHash: v.optional(v.string()),
    // What the publication compares to send `document.updated` (`importWorker.publicHashOf`).
    // Absent on versions staged before #943: the next publication over one always notifies.
    publicHash: v.optional(v.string()),
    fiscalEvidence: v.optional(v.string()),
    // B8: the SHA-256 of `fiscalEvidence` when the cleanup removed it, so `PROCESSING_CHANGED`
    // still compares a repeated stage with it (`importProcessing.stage`).
    fiscalEvidenceSha256: v.optional(v.string()),
    fiscalFingerprint: v.optional(v.string()),
    // ADR 0010, phase B: the gzip blob of `result`, `fiscalEvidence`, the items and the evidence
    // snapshot (`lib/documentContent.ts`), identified by the SHA-256 and size of its uncompressed
    // JSON, plus the card. Flat, so the storage inventories see the file field. B4 writes them
    // after publication (`lib/documentContentWriter.ts`); the document readers resolve the blob
    // through `storedRef` (`lib/documentContentPlan.ts`), and the cold tier, the cold archive and
    // the storage inventory (`lib/storageHolders.ts`) follow the field.
    contentStorageId: v.optional(v.id("_storage")),
    // ADR 0010, phase C: the same blob, byte for byte, once moved to the cold tier's bucket
    // (`lib/coldObjects.ts`). Exactly one of the two locations is set; the hash, size and format
    // below identify the content in both, and every read checks them.
    contentObjectKey: v.optional(v.string()),
    // The SHA-256 and size of the object's bytes (the gzip), so the backup checks the bucket
    // without decompressing (`scripts/lib/incremental-backup.mjs`).
    contentObjectSha256: v.optional(v.string()),
    contentObjectSize: v.optional(v.number()),
    contentSha256: v.optional(v.string()),
    contentSize: v.optional(v.number()),
    contentFormat: v.optional(v.literal(DOCUMENT_CONTENT_FORMAT)),
    card: v.optional(documentCard),
    // When the writer read the blob back through the codec and found it equal to what it encoded
    // from the inline content (`importProcessing.storeContent`). B8 clears the inline copy only of
    // a version that has it.
    contentVerifiedAt: v.optional(v.number()),
    itemCount: v.number(),
    writtenItems: v.number(),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
    publishedAt: v.optional(v.number()),
  })
    .index("by_parentVersionId", ["parentVersionId"])
    .index("by_operationId_entryIndex", ["operationId", "entryIndex"])
    .index("by_documentId", ["documentId"])
    .index("by_documentId_publishedAt", ["documentId", "publishedAt"])
    .index("by_documentId_kind_publishedAt", ["documentId", "kind", "publishedAt"])
    .index("by_artifactId", ["artifactId"])
    .index("by_artifactId_and_publishedAt", ["artifactId", "publishedAt"])
    .index("by_contentStorageId", ["contentStorageId"])
    .index("by_contentObjectKey", ["contentObjectKey"]),
  documentItems: defineTable({
    ...archiveOriginFields,
    versionId: v.id("documentVersions"),
    position: v.number(),
    data: v.string(),
  }).index("by_versionId_and_position", ["versionId", "position"]),
};
