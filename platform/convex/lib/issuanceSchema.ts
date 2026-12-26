import { defineTable } from "convex/server";
import { v } from "convex/values";
import { archiveOriginFields } from "./coldArchiveSchema";
import { environment } from "./projectValues";
import { municipalReadingFields } from "./municipalParameterValues";
import {
  cancelReason,
  cancellationState,
  exchangeFields,
  issuanceEventKind,
  issuanceState,
  rejectionItem,
  transportMode,
  storedArtifactKind,
} from "./issuanceValues";

const scope = {
  organizationId: v.id("organizations"),
  projectId: v.id("projects"),
  companyId: v.id("companies"),
  environment,
};

export const issuanceTables = {
  /**
   * One row per accepted request and per reserved DPS number: the row is also the ledger of the
   * number (`series` + `number`), created in the transaction that reserves it.
   */
  issuances: defineTable({
    ...archiveOriginFields,
    ...scope,
    operationId: v.id("operations"),
    state: issuanceState,
    transport: transportMode,
    target: v.string(),
    series: v.string(),
    number: v.number(),
    dpsId: v.string(),
    /** Canonical JSON of the frozen fiscal snapshot (profile + request), never rewritten. */
    snapshot: v.string(),
    snapshotSha256: v.string(),
    exchange: v.optional(exchangeFields),
    /** Times the persisted DPS may have reached the tax authority. */
    submissions: v.number(),
    accessKey: v.optional(v.string()),
    nfseNumber: v.optional(v.string()),
    authorizedAt: v.optional(v.number()),
    recoveredByConsult: v.optional(v.boolean()),
    documentId: v.optional(v.id("fiscalDocuments")),
    code: v.optional(v.string()),
    rejections: v.optional(v.array(rejectionItem)),
    cancellationId: v.optional(v.id("issuanceCancellations")),
    version: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_operationId", ["operationId"])
    // No reader today: the "number ledger" lookup of an issuance by series and
    // number, for incidents and reconciliation (docs/plataforma/ISSUANCE.md,
    // docs/operacao/emissao-nfse.md). It does not enforce uniqueness;
    // `dpsSequences` does.
    .index("by_companyId_and_environment_and_series_and_number", [
      "companyId",
      "environment",
      "series",
      "number",
    ])
    .index("by_organizationId_and_companyId_and_environment_and_createdAt", [
      "organizationId",
      "companyId",
      "environment",
      "createdAt",
    ])
    // The console list filtered by state: the state before the period, so a page reads only
    // rows in that state instead of walking the company's history. Without `organizationId`,
    // which a company never changes: with it the name passes Convex's 64-character limit.
    .index("by_companyId_and_environment_and_state_and_createdAt", [
      "companyId",
      "environment",
      "state",
      "createdAt",
    ])
    .index("by_projectId_and_companyId_and_environment_and_createdAt", [
      "projectId",
      "companyId",
      "environment",
      "createdAt",
    ])
    // The REST list filtered by state. `createdAt` would pass Convex's 64-character limit; the
    // implicit `_creationTime` orders the same, since the row is inserted with `createdAt: now`,
    // up to ties in the same millisecond. A `createdAt` written later (a backfill, a migration)
    // would break that: the list by state would no longer follow it.
    .index("by_projectId_and_companyId_and_environment_and_state", [
      "projectId",
      "companyId",
      "environment",
      "state",
    ])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
  /**
   * Last DPS number handed out per company, environment and series. Never decreases once a
   * number is reserved. `start` is the first number of the series (1 when absent); an owner or
   * admin may set it while no number was reserved (`last < start`), with `last = start - 1`.
   */
  dpsSequences: defineTable({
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
   * Adhesion of a municipality to the Emissor Nacional as the ADN answers it
   * (`GET /parametrizacao/{IBGE}/convenio`), one row per fiscal world and municipality (#814).
   * Public parameters of the municipality, of no organization: the read uses the A1 of the
   * company that triggered it, but the answer is the same for everyone. `readAt` and the flags
   * come from the last answer that carried a flag; `attemptedAt` and `outcome` from the last
   * attempt, which may have failed without touching them.
   */
  municipalAdhesions: defineTable({
    world: v.union(v.literal("producao"), v.literal("producao-restrita")),
    municipalityCode: v.string(),
    /** `aderenteEmissorNacional`: 1 when the municipality takes the DPS in the Sefin Nacional. */
    emissorNacional: v.optional(v.number()),
    /** `aderenteAmbienteNacional`, recorded for reading, never decides. */
    ambienteNacional: v.optional(v.number()),
    readAt: v.optional(v.number()),
    attemptedAt: v.number(),
    /** HTTP status of the last attempt, `pending` while it runs or the sanitized error code. */
    outcome: v.string(),
  }).index("by_world_and_municipalityCode", ["world", "municipalityCode"]),
  issuanceCancellations: defineTable({
    ...archiveOriginFields,
    ...scope,
    issuanceId: v.id("issuances"),
    operationId: v.id("operations"),
    /**
     * 1 for the first request on the invoice, +1 after each rejection. Internal order only: the
     * event XML no longer carries it, because `nPedRegEvento` is not in the official XSD.
     */
    sequence: v.number(),
    reasonCode: cancelReason,
    reason: v.string(),
    /** dhEvento frozen at acceptance. */
    requestedAt: v.string(),
    state: cancellationState,
    submissions: v.number(),
    alreadyRegistered: v.optional(v.boolean()),
    /** The preserved `cancel-event` is one the reader refused: it waits for a later one (#1373). */
    eventRefused: v.optional(v.boolean()),
    code: v.optional(v.string()),
    rejections: v.optional(v.array(rejectionItem)),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_operationId", ["operationId"])
    .index("by_issuanceId", ["issuanceId"]),
  /** Preserved XML of the issuance: signed DPS, authorized NFS-e and cancellation event. */
  issuanceArtifacts: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    issuanceId: v.id("issuances"),
    cancellationId: v.optional(v.id("issuanceCancellations")),
    kind: storedArtifactKind,
    storageId: v.id("_storage"),
    sha256: v.string(),
    size: v.number(),
    signed: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_issuanceId_and_kind", ["issuanceId", "kind"])
    .index("by_issuanceId_and_kind_and_cancellationId", ["issuanceId", "kind", "cancellationId"])
    .index("by_storageId", ["storageId"]),
  issuanceEvents: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    issuanceId: v.id("issuances"),
    kind: issuanceEventKind,
    operationId: v.optional(v.id("operations")),
    code: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_issuanceId", ["issuanceId"]),
  /**
   * Fiscal issuance release per company on the hosted site (ADR 0013), derived from its last
   * `issuanceGateEvents` row and written in the same transaction. `production` opens new
   * invoices in `production`; `releasedBefore` keeps the cancellation and the reconciliation of
   * what was already sent after the company withdraws it; `blocked` is the Freecorps emergency,
   * which stops both and keeps the company from releasing again until Freecorps unblocks it.
   * `actor` is `member:<membershipId>` or the generic `operator:freecorps`: logins stay in the
   * history. The fields after `eventId` are absent only on rows of the retired separate
   * deployment (ADR 0004 §8), which never existed in production. The one other eventless row is
   * the local proof's (`testing/usageProof.offerProduction`, local profile only): a demonstration
   * company withdrawn and never in production, actor `native-proof`, a state the product never
   * stores since the release refuses demonstration companies.
   */
  issuanceGates: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    production: v.boolean(),
    actor: v.string(),
    reason: v.string(),
    version: v.number(),
    updatedAt: v.number(),
    eventId: v.optional(v.id("issuanceGateEvents")),
    /** Released at least once: only then may an issuance already sent still be cancelled. */
    releasedBefore: v.optional(v.boolean()),
    blocked: v.optional(v.boolean()),
  })
    .index("by_companyId", ["companyId"])
    .index("by_organizationId", ["organizationId"])
    // `deployment.environments`, as on `captureReleases`; an absent `releasedBefore` is never
    // `true`, so it stays out of the range, as never released.
    .index("by_organizationId_and_releasedBefore", ["organizationId", "releasedBefore"]),
  /**
   * Append-only history of the fiscal issuance release: the company's manager who released or
   * withdrew it in the console, with the accepted terms, or the Freecorps person who withdrew or
   * unblocked it by workflow, with run and attempt. Never patched nor deleted while the
   * organization exists; kept until the end of the fiscal guard (retention class `commercial`).
   */
  issuanceGateEvents: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    version: v.number(),
    kind: v.union(
      v.literal("console_release"),
      v.literal("console_withdraw"),
      v.literal("emergency_withdraw"),
      v.literal("unblock"),
      /** Kinds of the retired separate deployment (ADR 0004 §8); none was ever recorded. */
      v.literal("enable"),
      v.literal("emergency_disable"),
    ),
    production: v.boolean(),
    blocked: v.optional(v.boolean()),
    /**
     * Console changes: the manager and, on release, the version of the accepted terms and the
     * SHA-256 of their archived text (`ISSUANCE_TERMS_ARCHIVE`).
     */
    membershipId: v.optional(v.id("memberships")),
    terms: v.optional(v.string()),
    termsSha256: v.optional(v.string()),
    /** Production API keys with issuance scopes revoked by this release. */
    revokedKeys: v.optional(v.number()),
    /** Workflow changes: who triggered the run or attempt (`github.triggering_actor`). */
    operator: v.optional(v.string()),
    /** `github.actor`, who dispatched the original run, when it differs from the operator. */
    actor: v.optional(v.string()),
    /** Only on events of the retired separate deployment. */
    approver: v.optional(v.string()),
    reason: v.string(),
    /** GitHub Actions run id and attempt of a workflow change. */
    runId: v.optional(v.string()),
    runAttempt: v.optional(v.number()),
    /** Published revision of the backend (`buildSha`), `null` when unpublished. */
    buildSha: v.union(v.string(), v.null()),
    /** `CONVEX_CLOUD_URL` of the deployment that recorded the change. */
    deployment: v.string(),
    createdAt: v.number(),
  })
    .index("by_companyId_and_version", ["companyId", "version"])
    .index("by_organizationId", ["organizationId"]),
  /**
   * Append-only history of the operator probes of the NFS-e transport (`issuanceProbe.verify` and
   * `issuanceProbe.verifyIssued`): who ran each one with the company's A1, why, against which
   * environment and with what result. A record of Freecorps itself, outside the audit the customer
   * sees (which keeps `operator:freecorps`), retention class `commercial` like the gate history.
   * Each run writes an `authorized` or `denied` row and, once it ends, a row that points to it.
   */
  issuanceProbeEvents: defineTable({
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    /** `probe`: mTLS, adhesion and parameters. `verify-issued`: the reading of an issuance. */
    kind: v.union(v.literal("probe"), v.literal("verify-issued")),
    /** Fiscal environment the reads go to. */
    environment: v.union(v.literal("producao-restrita"), v.literal("producao")),
    result: v.union(
      v.literal("authorized"),
      v.literal("denied"),
      v.literal("success"),
      v.literal("failed"),
      v.literal("stale"),
    ),
    /** GitHub login of whoever ran it, and why. */
    operator: v.string(),
    reason: v.string(),
    /** The issuance read by `verify-issued`. */
    issuanceId: v.optional(v.id("issuances")),
    /** Why a `denied` row was refused (`NOT_FOUND`, `ISSUANCE_PROBE_DISABLED`...). */
    code: v.optional(v.string()),
    /** The `authorized` row this result closes. */
    startedId: v.optional(v.id("issuanceProbeEvents")),
    /** Outcome of each read (target, host, outcome, HTTP status); never a body. */
    reads: v.optional(
      v.array(
        v.object({
          target: v.string(),
          host: v.string(),
          outcome: v.string(),
          httpStatus: v.union(v.number(), v.null()),
        }),
      ),
    ),
    /**
     * `verify-issued`: `true` when a single NFS-e, the recorded one, answers for the DPS Id;
     * `false` when the authority answered another one; `null` when the reads were not
     * conclusive.
     */
    single: v.optional(v.union(v.boolean(), v.null())),
    buildSha: v.union(v.string(), v.null()),
    deployment: v.string(),
    createdAt: v.number(),
  })
    .index("by_startedId", ["startedId"])
    .index("by_organizationId", ["organizationId"]),
  /**
   * Municipal parameters of the national NFS-e (#815), one row per world, municipality and full
   * service code: the ISS rates the ADN answered to the operator probe, or that the code has
   * none. Global reference data, not of an organization: the probe replaces the row at each read
   * and the snapshot of an issuance freezes what it used (`municipalParameters`).
   */
  nfseMunicipalParameters: defineTable({
    ...municipalReadingFields,
    /** GitHub login of the operator whose probe read it. */
    readBy: v.string(),
  }).index("by_world_and_municipalityCode_and_serviceCode", [
    "world",
    "municipalityCode",
    "serviceCode",
  ]),
  /** State of the synthetic tax authority used by the simulated sandbox transport. */
  issuanceSimulations: defineTable({
    ...archiveOriginFields,
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    environment,
    dpsId: v.string(),
    posts: v.number(),
    /** Consultations that still answer 404 (scenario `duplicada`). */
    lag: v.number(),
    accessKey: v.optional(v.string()),
    nfseXml: v.optional(v.string()),
    cancelled: v.boolean(),
    eventPosts: v.number(),
    /** The registered cancellation event, served by `GET /nfse/{key}/eventos` (#1001). */
    eventXml: v.optional(v.string()),
    /** Reads of the events (scenario `eventos-indisponivel`). */
    eventReads: v.optional(v.number()),
  })
    .index("by_companyId_and_environment_and_dpsId", ["companyId", "environment", "dpsId"])
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_environment", ["organizationId", "environment"]),
};
