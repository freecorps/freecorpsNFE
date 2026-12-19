import { defineTable } from "convex/server";
import { v } from "convex/values";
import { archiveOriginFields } from "./coldArchiveSchema";
import { environment } from "./projectValues";

const companyFields = {
  organizationId: v.id("organizations"),
  companyId: v.id("companies"),
  environment,
};

/** Ciência da Operação of received NF-e (#590; `lib/manifestationValues.ts`). */
export const manifestationTables = {
  /**
   * One row per company, environment and access key. It names who asked and the current operation,
   * never the result: the outcome is read from the sends (`outcomeOf`), so no copied state can
   * disagree with them.
   */
  nfeManifestations: defineTable({
    ...archiveOriginFields,
    ...companyFields,
    accessKey: v.string(),
    documentId: v.id("fiscalDocuments"),
    /** The person of the current request and the terms they accepted. */
    membershipId: v.id("memberships"),
    terms: v.string(),
    /** Number of the current request; each one has its own operation. */
    request: v.number(),
    requestedAt: v.number(),
    /** The current request only checks an uncertain result: it never sends a new event. */
    checking: v.boolean(),
    operationId: v.optional(v.id("operations")),
    /** The search of the full XML opened when the awareness was registered, once per row. */
    xmlOperationId: v.optional(v.id("operations")),
    createdAt: v.number(),
  })
    .index("by_organizationId_and_companyId_and_environment_and_accessKey", [
      "organizationId",
      "companyId",
      "environment",
      "accessKey",
    ])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
  /**
   * One send of the event. It is written before the network with the signed bytes and belongs to
   * the row, not to the attempt: its answer is kept even when the operation already ended.
   */
  nfeManifestationSends: defineTable({
    ...archiveOriginFields,
    ...companyFields,
    manifestationId: v.id("nfeManifestations"),
    operationId: v.id("operations"),
    generation: v.number(),
    fence: v.number(),
    request: v.number(),
    /** `idLote` of this send. */
    lot: v.string(),
    /** The signed `evento`, repeated byte by byte while some send is of unknown fate. */
    event: v.string(),
    /** A1 that signed the event and A1 of the mTLS of this send; absent in the local simulation. */
    signerCertificateId: v.optional(v.id("certificates")),
    certificateId: v.optional(v.id("certificates")),
    startedAt: v.number(),
    /** The call ends by itself before this; only then another send may leave. */
    deadline: v.number(),
    unsent: v.optional(v.string()),
    failure: v.optional(v.string()),
    httpStatus: v.optional(v.number()),
    /** The answer as it came, at most `MANIFEST_RESPONSE_BYTES`. */
    response: v.optional(v.bytes()),
    responseSha256: v.optional(v.string()),
    answeredAt: v.optional(v.number()),
    readAt: v.optional(v.number()),
    unreadable: v.optional(v.string()),
    batchStatus: v.optional(v.string()),
    status: v.optional(v.string()),
    protocol: v.optional(v.string()),
    registeredAt: v.optional(v.string()),
    /** The `procEventoNFe`, only of a registration (`135`, `136`). */
    proc: v.optional(v.string()),
    /** The service asked to come back later; holds for every awareness of the company. */
    blockedUntil: v.optional(v.number()),
  })
    .index("by_manifestationId", ["manifestationId"])
    .index("by_operationId_and_generation_and_fence", ["operationId", "generation", "fence"])
    .index("by_organizationId_and_environment", ["organizationId", "environment"])
    .index("by_companyId_and_environment_and_blockedUntil", [
      "companyId",
      "environment",
      "blockedUntil",
    ]),
  /** Acceptances of the awareness terms, insert only: person, version and SHA-256 of the text. */
  nfeManifestationTerms: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    membershipId: v.id("memberships"),
    version: v.string(),
    sha256: v.string(),
    createdAt: v.number(),
  })
    .index("by_companyId_and_version", ["companyId", "version"])
    .index("by_organizationId", ["organizationId"]),
};
