import { defineTable } from "convex/server";
import { v } from "convex/values";
import { environment } from "./projectValues";

export const exportSelection = v.union(
  v.object({ kind: v.literal("organization") }),
  v.object({
    kind: v.literal("document"),
    documentId: v.id("fiscalDocuments"),
    companyId: v.id("companies"),
    projectId: v.id("projects"),
  }),
  /**
   * The XMLs of the NFS-e a company issued in one competence (`AAAA-MM`), for the accounting
   * close (#746): console only, under the member's company access.
   */
  v.object({
    kind: v.literal("nfse-competence"),
    companyId: v.id("companies"),
    competence: v.string(),
  }),
);
/** Format of a part: the JSON Lines package, or the ZIP of XMLs and the CSV report of NFS-e. */
export const partFormat = v.union(v.literal("jsonl"), v.literal("zip"), v.literal("csv"));
/** Persisted counts of an NFS-e export (#746): the report's summary, read by the console. */
export const nfseConference = v.object({
  notes: v.number(),
  authorized: v.number(),
  cancelled: v.number(),
  processing: v.number(),
  rejected: v.number(),
  /** Authorized notes with a cancellation without an outcome. */
  cancellationPending: v.number(),
  /**
   * The part of `processing` and of `cancellationPending` whose operation stopped and needs a
   * person (#1514). Absent in exports that started before these counts.
   */
  paused: v.optional(v.number()),
  failed: v.optional(v.number()),
  cancellationStopped: v.optional(v.number()),
  /** Notes whose preserved XML was missing or failed its size or SHA-256. */
  unavailable: v.number(),
  /** No pending note, pending cancellation nor unavailable file. */
  complete: v.boolean(),
  /** Exact decimal sums per situation and currency of the service: original and in reais. */
  totals: v.array(
    v.object({
      situation: v.union(v.literal("authorized"), v.literal("cancelled")),
      currency: v.string(),
      count: v.number(),
      amount: v.string(),
      brl: v.string(),
    }),
  ),
});
export const exportState = v.union(
  v.literal("running"),
  v.literal("succeeded"),
  v.literal("failed"),
  v.literal("revoked"),
  v.literal("expired"),
);
export const exportSummary = v.object({
  id: v.id("documentExports"),
  selection: exportSelection,
  environment,
  state: exportState,
  createdAt: v.number(),
  expiresAt: v.number(),
  parts: v.number(),
  bytes: v.number(),
  code: v.union(v.string(), v.null()),
});
export const partSummary = v.object({
  id: v.id("exportParts"),
  sequence: v.number(),
  sha256: v.string(),
  size: v.number(),
});
/**
 * What the isolated destination of an assisted export cannot read by itself (ADR 0009, §7): the
 * package holds only the `fiscal` class, so the companies (`closure`) come from the origin, as
 * the normal export would read them, with whether the origin serves the export's environment to
 * each one (`environmentServed`).
 */
export const assistedCompany = v.object({
  id: v.id("companies"),
  cnpj: v.string(),
  name: v.string(),
  createdAt: v.number(),
  served: v.boolean(),
});
export const assistedSource = v.object({
  // The origin's export: the manifest names it, so the file is the one the owner downloads.
  exportId: v.id("documentExports"),
  companies: v.array(assistedCompany),
});
export const exportTables = {
  /**
   * Assisted export requests of archived organizations (ADR 0009, §7, decisions of 30/10/2026),
   * recorded by the operator's command after checking the owner's account. An owner's request
   * counts for the limit of one each 30 days per organization; a data subject's request under
   * RIGHTS.md (`basis: "rights"`) does not.
   */
  assistedExports: defineTable({
    organizationId: v.id("organizations"),
    runId: v.id("coldArchiveRuns"),
    // The support ticket: repeating it returns the same request.
    key: v.string(),
    basis: v.union(v.literal("owner"), v.literal("rights")),
    rightsReference: v.optional(v.string()),
    authUserId: v.string(),
    membershipId: v.id("memberships"),
    environments: v.array(environment),
    createdAt: v.number(),
  })
    .index("by_organizationId_and_key", ["organizationId", "key"])
    .index("by_organizationId_and_basis_and_createdAt", ["organizationId", "basis", "createdAt"]),
  documentExports: defineTable({
    organizationId: v.id("organizations"),
    environment,
    selection: exportSelection,
    actor: v.string(),
    membershipId: v.optional(v.id("memberships")),
    membershipVersion: v.optional(v.number()),
    keyId: v.optional(v.id("apiKeys")),
    accessVersion: v.optional(v.string()),
    projectEpoch: v.optional(v.number()),
    grantEpoch: v.optional(v.number()),
    key: v.string(),
    state: exportState,
    checkpoint: v.string(),
    sequence: v.number(),
    bytes: v.number(),
    createdAt: v.number(),
    expiresAt: v.number(),
    // The pending expiry job, so a restore can tell which deadlines lost their job.
    expireJobId: v.optional(v.id("_scheduled_functions")),
    code: v.optional(v.string()),
    // Summary of an NFS-e export, written by the commit that ends it.
    conference: v.optional(nfseConference),
    // Origin side of an assisted export (ADR 0009, §7): the request it delivers. The operator
    // attaches the parts generated in the isolated destination; no worker runs here.
    assistedRequestId: v.optional(v.id("assistedExports")),
    // Destination side: the job that generates those parts in the isolated destination.
    assisted: v.optional(assistedSource),
  })
    .index("by_organizationId_and_actor_and_key", ["organizationId", "actor", "key"])
    .index("by_organizationId_and_state", ["organizationId", "state"])
    .index("by_organizationId_and_actor", ["organizationId", "actor"])
    .index("by_assistedRequestId_and_environment", ["assistedRequestId", "environment"]),
  exportParts: defineTable({
    exportId: v.id("documentExports"),
    sequence: v.number(),
    storageId: v.id("_storage"),
    sha256: v.string(),
    size: v.number(),
    // Absent: the `.jsonl.gz` part. An NFS-e export writes a ZIP of XMLs and a CSV fragment of
    // the report, both with the step's sequence.
    format: v.optional(v.union(v.literal("zip"), v.literal("csv"))),
  })
    .index("by_exportId_and_sequence", ["exportId", "sequence"])
    .index("by_storageId", ["storageId"]),
  exportTickets: defineTable({
    exportId: v.id("documentExports"),
    partId: v.id("exportParts"),
    tokenHash: v.string(),
    expiresAt: v.number(),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_exportId", ["exportId"]),
};
