import { companyCapabilities, organizationCapabilities } from "@freecorps/contracts";
import { v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { requirePlatformEnvironment } from "./environment";
import { baseEnvironment, environmentServed } from "./lib/environmentAccess";
import {
  captureRelease,
  captureReleaseStateOf,
  fiscalCaptureEnabled,
  ownCertificate,
  termsEvent,
  termsStanding,
} from "./lib/fiscalCaptureRelease";
import { stoppedByCut } from "./lib/captureAttention";
import { currentBatch, sourceEnd, streamSituation } from "./lib/captureCore";
import { captureService, type CaptureService } from "./lib/captureValues";
import { certificateHead } from "./lib/certificateAccess";
import { companySearchScan, reachableCompanies } from "./lib/companyAccess";
import { consoleTasks, tasksValue, type DeclaredFacts } from "./lib/consoleTasks";
import { importFileState } from "./lib/importCore";
import { importFileOutcome, needsAttention } from "./lib/importOutcome";
import { MAX_IMPORT_FILES } from "./lib/importValues";
import { transportModeFor } from "./lib/issuanceCore";
import { nfseCaptureReleaseState } from "./lib/nfseCaptureRelease";
import { nfseProfileOf } from "./lib/nfseProfile";
import {
  keyReachesCompany,
  originOf,
  READ_ROLES,
  recordOrigin,
  WRITE_ROLES,
} from "./lib/operationAccess";
import { deny, requireMembership } from "./lib/organizationAccess";
import { notesQuotaStop, planFor } from "./lib/usageCore";
import { noteLimit } from "./lib/usageValues";
import { canManageProject } from "./lib/projectAccess";

/**
 * Início of an organization in the console, in two queries. `summary` says what happened this
 * month and how far each task is (`tasks`); `alerts` says what needs action, for the Início and
 * for the shell's bell, which subscribe it with the same arguments, so the console runs it once
 * (#569). Everything is limited to the companies the member reaches (`findCompany`: managers see
 * all, the others only the companies granted to them), and the fiscal part to the roles that read
 * fiscal work (a developer reads it through integrations).
 *
 * `summary` reads no import file, no operation and no capture stream in attention: the files of a
 * running import change at every step, and only `alerts` needs them. Both are bounded: at most
 * MAX_COMPANIES companies and, per company, the newest MAX_ROWS issuances and documents of the
 * month and MAX_IMPORTS imports. A count that reached its limit comes with `partial`, so the
 * screen says "ou mais" instead of a wrong number. The clock comes from the client (`monthStart`,
 * `asOf`): a query does not read the time.
 */
const MAX_COMPANIES = 10;
const MAX_ROWS = 100;
const MAX_IMPORTS = 5;
/** Paused and failed import operations listed per state before each file's own is read. */
const MAX_STOPPED_IMPORTS = 20;
const MAX_PENDING = 10;
/** Projects read before the filter by state and manager, and the ones checked after it. */
const MAX_SCANNED_PROJECTS = 200;
const MAX_PROJECTS = 20;
const MAX_GRANTS = 50;
const MAX_KEYS = 20;
const EXPIRY_WINDOW = 30 * 86_400_000;
/**
 * A production capture without an answered query for this long is a pending item: the source
 * suspends the NSU generation of a CNPJ not queried for 60 days (#422).
 */
const CAPTURE_QUIET = 30 * 86_400_000;
const MAX_MONTH = 32 * 86_400_000;

const pendingKind = v.union(
  v.literal("issuance-rejected"),
  v.literal("issuance-reconciling"),
  v.literal("issuance-paused"),
  v.literal("certificate-expiring"),
  v.literal("certificate-expired"),
  v.literal("import-failed"),
  v.literal("capture-attention"),
  v.literal("capture-terms"),
  v.literal("capture-quiet"),
);
type PendingKind = Infer<typeof pendingKind>;
/** One item that asks for action, the same in the Início and in the console's bell. */
const pendingItemValue = v.object({
  kind: pendingKind,
  companyId: v.id("companies"),
  companyName: v.string(),
  /** Issuance, import or capture stream id for the direct link; `null` for a certificate. */
  recordId: v.union(v.string(), v.null()),
  at: v.number(),
  /** What a capture in attention reads; absent, the NF-e (ADR 0018). */
  service: v.optional(captureService),
  /** Why a production capture is in attention, so the Início says it (#432). */
  code: v.optional(v.string()),
  /** The attention came from the Freecorps cut by variable, now over (#601, `stoppedByCut`). */
  freecorpsCut: v.optional(v.boolean()),
  /** Its `SOURCE_589` found nothing after the checkpoint, as `captures.get` says it (#274). */
  sourceEnd: v.optional(v.boolean()),
  /** The plan caps the capture by new notes, and its `QUOTA_EXCEEDED` is that limit (ADR 0010), as `captures.get` says them. */
  countsNotes: v.optional(v.boolean()),
  notesQuota: v.optional(v.boolean()),
  /**
   * Who activated a capture in attention, as the capture panel says it (`captures.get`): on an
   * integration's capture, the Início says the integration resumes (#607).
   */
  origin: v.optional(recordOrigin),
});
type PendingItem = Infer<typeof pendingItemValue>;
const summaryValue = v.object({
  environment: v.union(v.literal("sandbox"), v.literal("production")),
  /** Active companies the member reaches, up to the limit. */
  companies: v.object({ count: v.number(), truncated: v.boolean() }),
  /** `null` for a role that does not read fiscal work in the console (developer). */
  month: v.union(
    v.null(),
    v.object({
      issuances: v.object({
        authorized: v.number(),
        processing: v.number(),
        rejected: v.number(),
        cancelled: v.number(),
      }),
      received: v.number(),
      /**
       * Documents received this month in production, for the companies whose fiscal capture was
       * released (ADR 0007); `null` when no company the member reaches has production.
       */
      production: v.union(v.null(), v.object({ received: v.number() })),
      partial: v.boolean(),
    }),
  ),
  /** Readiness by task (#510), in `lib/consoleTasks.ts`. */
  tasks: tasksValue,
});

/**
 * The active companies of the Início. The grants of archived ones (#1040) stay live, so the scan
 * goes past the limit: ten of them would otherwise hide every active company.
 */
const homeCompanies = (ctx: QueryCtx, membership: Doc<"memberships">) =>
  reachableCompanies(ctx, membership, MAX_COMPANIES, { scan: companySearchScan });

const urgent = (kind: PendingKind) => kind.startsWith("certificate") || kind.startsWith("capture");

/**
 * Whether an active integration this member manages exists, and whether one has a key that a
 * REST call would accept now (`keyReachesCompany`, #1011); `null` for a role that does not manage
 * integrations. The projects are filtered before the MAX_PROJECTS cut, and the keys come from the
 * index of the ones still in force, so neither disabled projects nor old keys hide a new one.
 */
async function integrationState(ctx: QueryCtx, membership: Doc<"memberships">, asOf: number) {
  if (!organizationCapabilities(membership.role).manageIntegrations) return null;
  const projects = (
    await ctx.db
      .query("projects")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", membership.organizationId))
      .take(MAX_SCANNED_PROJECTS)
  )
    .filter((project) => project.state === "active" && canManageProject(membership, project))
    .slice(0, MAX_PROJECTS);
  if (!projects.length) return { project: false, key: false };
  for (const project of projects) {
    const keys = await ctx.db
      .query("apiKeys")
      .withIndex("by_projectId_and_projectEpoch_and_revokedAt_and_expiresAt", (q) =>
        q
          .eq("projectId", project._id)
          .eq("projectEpoch", project.accessEpoch)
          .eq("revokedAt", null)
          .gt("expiresAt", asOf),
      )
      .order("desc")
      .take(MAX_KEYS);
    if (!keys.length) continue;
    // A project has at most 50 active grants (`grantCompany`, PROJECT_COMPANY_LIMIT).
    const grants = new Map(
      (
        await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_active", (q) =>
            q.eq("projectId", project._id).eq("active", true),
          )
          .take(MAX_GRANTS)
      ).map((grant) => [grant.companyId, grant]),
    );
    for (const key of keys)
      if (await keyReachesCompany(ctx, key, asOf, grants)) return { project: true, key: true };
  }
  return { project: true, key: false };
}

export const summary = query({
  args: {
    organizationId: v.id("organizations"),
    /** Start of the member's current month, in its own time zone. */
    monthStart: v.number(),
    /** Client clock, rounded by the caller; certificates expire relative to it. */
    asOf: v.number(),
    contextKey: v.string(),
  },
  returns: summaryValue,
  handler: async (ctx, { organizationId, monthStart, asOf }) => {
    requirePlatformEnvironment();
    const { membership } = await requireMembership(ctx, organizationId);
    if (!validClock(monthStart, asOf)) return deny("INVALID_REQUEST");
    const environment = baseEnvironment();
    const { companies, truncated } = await homeCompanies(ctx, membership);
    const integrationFacts = await integrationState(ctx, membership, asOf);
    const base = {
      environment: environment as "sandbox" | "production",
      companies: { count: companies.length, truncated },
    };
    const facts = {
      role: membership.role,
      manage: companyCapabilities(membership.role).manage,
      write: WRITE_ROLES.includes(membership.role),
      // A demonstration company exists only in the sandbox (`environmentServed`).
      companies: companies
        .filter((company) => environment === "sandbox" || company.kind !== "demonstration")
        .map((company) => company._id),
      demonstrationCompanyId:
        environment === "sandbox"
          ? (companies.find((company) => company.kind === "demonstration")?._id ?? null)
          : null,
      documentCompanyId: null as Doc<"companies">["_id"] | null,
      declared: [] as DeclaredFacts[],
      // The task is the simulated sandbox issuance; the fiscal production one is not it.
      issuanceAvailable: environment === "sandbox",
      // The same answer as `captureRelease.status.available`.
      captureAvailable: environment === "sandbox" && fiscalCaptureEnabled(),
      integration: integrationFacts,
    };
    if (!READ_ROLES.includes(membership.role))
      return { ...base, month: null, tasks: consoleTasks(facts) };

    const issuances = { authorized: 0, processing: 0, rejected: 0, cancelled: 0 };
    let received = 0,
      partial = truncated;
    let production = false,
      productionReceived = 0;

    // Each company's reads run together; their results fold below in the companies' order.
    const perCompany = await Promise.all(
      companies.map(async (company) => {
        const month = await monthIssuancesOf(
          ctx,
          organizationId,
          company._id,
          environment,
          monthStart,
        );
        const documents = await ctx.db
          .query("fiscalDocuments")
          .withIndex("by_companyId_environment_listedAt", (q) =>
            q
              .eq("companyId", company._id)
              .eq("environment", environment)
              .gte("listedAt", monthStart),
          )
          .take(MAX_ROWS + 1);
        // One read of the release answers the three questions below (#569); a production
        // deployment serves no other environment and offers no release.
        const release = environment !== "production" ? await captureRelease(ctx, company) : null;
        let captured: Doc<"fiscalDocuments">[] | null = null,
          released = false,
          started = false;
        if (
          environment !== "production" &&
          (await environmentServed(ctx, company, "production", "documents:read", release))
        ) {
          // Released or withdrawn: what was captured in production stays readable (ADR 0007).
          captured = await ctx.db
            .query("fiscalDocuments")
            .withIndex("by_companyId_environment_listedAt", (q) =>
              q
                .eq("companyId", company._id)
                .eq("environment", "production")
                .gte("listedAt", monthStart),
            )
            .take(MAX_ROWS + 1);
          if (captureReleaseStateOf(release) === "released") {
            released = true;
            started = (await captureStarted(ctx, organizationId, company._id)) !== null;
          }
        }
        let declared: DeclaredFacts | null = null;
        if (company.kind === "declared") {
          const certificate = await activeCertificate(ctx, company._id);
          const profile = await nfseProfileOf(ctx, company._id);
          declared = {
            companyId: company._id,
            certificate: !!certificate && ownCertificate(company, certificate, asOf),
            profile: profile?.organizationId === organizationId,
            certificateForIssuance:
              transportModeFor({ environment, companyId: company._id }) !== "simulated",
            released,
            // A Freecorps block makes `captureRelease.enable` refuse the release.
            releaseBlocked: facts.captureAvailable && !released && !!release?.blocked,
            started,
          };
        }
        return { company, month, documents, captured, declared };
      }),
    );

    // Received in the month: the organization's documents, without the company's own emitted ones.
    const receivedOf = (documents: Doc<"fiscalDocuments">[]) =>
      documents
        .slice(0, MAX_ROWS)
        .filter(
          (document) =>
            document.organizationId === organizationId && document.direction !== "emitted",
        ).length;
    for (const { company, month, documents, captured, declared } of perCompany) {
      if (month.partial) partial = true;
      for (const issuance of month.rows) issuances[issuance.state] += 1;
      if (documents.length > MAX_ROWS) partial = true;
      received += receivedOf(documents);
      if (captured) {
        if (captured.length > MAX_ROWS) partial = true;
        production = true;
        productionReceived += receivedOf(captured);
      }
      if (declared) facts.declared.push(declared);

      // Any document of the base environment, not only this month's: the import task asks for a
      // first one, of the first company in order that has it. This month's, already read, answer
      // first; the index is read only while no earlier company answered, as before the reads ran
      // together. A demonstration company only counts where it is served, in the sandbox.
      const importable = environment === "sandbox" || company.kind !== "demonstration";
      if (!importable || facts.documentCompanyId) continue;
      if (
        documents.some(
          // The same rows the index query below reads: an NFS-e the site issued is not a first
          // received document, published or not.
          (document) =>
            document.organizationId === organizationId &&
            document.direction !== "emitted" &&
            document.completeness >= 0,
        )
      )
        facts.documentCompanyId = company._id;
      else {
        const first = await ctx.db
          .query("fiscalDocuments")
          .withIndex("by_organizationId_companyId_environment_direction_completeness", (q) =>
            q
              .eq("organizationId", organizationId)
              .eq("companyId", company._id)
              .eq("environment", environment)
              .eq("direction", undefined)
              .gte("completeness", 0),
          )
          .first();
        if (first) facts.documentCompanyId = company._id;
      }
    }

    return {
      ...base,
      month: {
        issuances,
        received,
        production: production ? { received: productionReceived } : null,
        partial,
      },
      tasks: consoleTasks(facts),
    };
  },
});

type CompanyAt = { companyId: Doc<"companies">["_id"]; companyName: string };
type BaseEnvironment = "sandbox" | "production";

/** Certificates and captures first (they stop issuing and capturing), then the newest work. */
const sortPending = (items: PendingItem[]) =>
  items.sort((a, b) => (urgent(a.kind) === urgent(b.kind) ? b.at - a.at : urgent(a.kind) ? -1 : 1));

/** The month's newest issuances of a company, up to MAX_ROWS. */
async function monthIssuancesOf(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  companyId: Doc<"companies">["_id"],
  environment: BaseEnvironment,
  monthStart: number,
) {
  const rows = await ctx.db
    .query("issuances")
    .withIndex("by_organizationId_and_companyId_and_environment_and_createdAt", (q) =>
      q
        .eq("organizationId", organizationId)
        .eq("companyId", companyId)
        .eq("environment", environment)
        .gte("createdAt", monthStart),
    )
    .order("desc")
    .take(MAX_ROWS + 1);
  return { rows: rows.slice(0, MAX_ROWS), partial: rows.length > MAX_ROWS };
}

/**
 * The company's newest `limit` operations of `workload` in `state` created since `since`. The
 * range holds only stopped work, so an operation that advances never runs the bell again (#1015).
 * `_creationTime` bounds it: a rehydrated row is newer than its `createdAt`, never older, so the
 * callers still check the date of their own record.
 */
function stoppedOperations(
  ctx: QueryCtx,
  companyId: Doc<"companies">["_id"],
  environment: BaseEnvironment,
  workload: Doc<"operations">["task"]["workload"],
  state: "reconciling" | "paused" | "failed",
  since: number,
  limit: number,
) {
  return ctx.db
    .query("operations")
    .withIndex("by_companyId_and_environment_and_task_workload_and_state", (q) =>
      q
        .eq("companyId", companyId)
        .eq("environment", environment)
        .eq("task.workload", workload)
        .eq("state", state)
        .gte("_creationTime", since),
    )
    .order("desc")
    .take(limit);
}

/**
 * The month's issuances whose operation is paused or reconciling, and the rejected ones, up to
 * MAX_ROWS together: a row carries its frozen snapshot, and three full lists of ten companies
 * would not fit a query. An authorized issuance, or one still advancing, is never read.
 */
async function issuancePending(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  environment: BaseEnvironment,
  monthStart: number,
  at: CompanyAt,
) {
  const { companyId } = at;
  let left = MAX_ROWS,
    partial = false;
  /** What fits in the limit of a list read with one row more than `left`. */
  const within = <T>(rows: T[]) => {
    if (rows.length > left) partial = true;
    const kept = rows.slice(0, left);
    left -= kept.length;
    return kept;
  };
  const items: PendingItem[] = [];
  const add = (kind: PendingKind, issuance: Doc<"issuances">) => {
    if (issuance.organizationId === organizationId)
      items.push({ ...at, kind, recordId: issuance._id, at: issuance.updatedAt });
  };
  for (const [state, kind] of [
    ["paused", "issuance-paused"],
    ["reconciling", "issuance-reconciling"],
  ] as const) {
    const operations = within(
      await stoppedOperations(ctx, companyId, environment, "issuance", state, monthStart, left + 1),
    );
    // Cancellations share the workload: no issuance has their operation.
    const issuances = await Promise.all(
      operations.map((operation) =>
        ctx.db
          .query("issuances")
          .withIndex("by_operationId", (q) => q.eq("operationId", operation._id))
          .first(),
      ),
    );
    for (const issuance of issuances)
      if (issuance?.state === "processing" && issuance.createdAt >= monthStart) add(kind, issuance);
  }
  const rejected = await ctx.db
    .query("issuances")
    .withIndex("by_companyId_and_environment_and_state_and_createdAt", (q) =>
      q
        .eq("companyId", companyId)
        .eq("environment", environment)
        .eq("state", "rejected")
        .gte("createdAt", monthStart),
    )
    .order("desc")
    .take(left + 1);
  for (const issuance of within(rejected)) add("issuance-rejected", issuance);
  return { items, partial };
}

/** The month's import batches with a file that needs attention, newest MAX_IMPORTS. */
async function failedImportsOf(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  companyId: Doc<"companies">["_id"],
  environment: BaseEnvironment,
  monthStart: number,
  at: CompanyAt,
) {
  const imports = await ctx.db
    .query("imports")
    .withIndex("by_organizationId_and_companyId_and_environment", (q) =>
      q
        .eq("organizationId", organizationId)
        .eq("companyId", companyId)
        .eq("environment", environment),
    )
    .order("desc")
    .take(MAX_IMPORTS + 1);
  const monthImports = imports.filter((batch) => batch.createdAt >= monthStart);
  const batches = monthImports.slice(0, MAX_IMPORTS);
  // The operations of a file are created after its batch.
  const since = Math.min(
    ...batches.filter((batch) => batch.marksRefusals).map((batch) => batch.createdAt),
  );
  const stopped = Number.isFinite(since)
    ? await Promise.all(
        (["paused", "failed"] as const).map((state) =>
          stoppedOperations(
            ctx,
            companyId,
            environment,
            "import",
            state,
            since,
            MAX_STOPPED_IMPORTS + 1,
          ),
        ),
      )
    : [];
  // Over the limit the list may miss a file's operation: a batch it does not settle reads its own.
  const complete = stopped.every((operations) => operations.length <= MAX_STOPPED_IMPORTS);
  const stoppedIds = new Set(stopped.flat().map((operation) => operation._id));
  const results = await Promise.all(
    batches.map(async (batch): Promise<PendingItem | null> => {
      const item = {
        ...at,
        kind: "import-failed" as const,
        recordId: batch._id,
        at: batch.createdAt,
      };
      // Only an accepted file has an operation; the others were not sent or still wait.
      const files = await ctx.db
        .query("importFiles")
        .withIndex("by_importId_and_state", (q) =>
          q.eq("importId", batch._id).eq("state", "accepted"),
        )
        .take(MAX_IMPORT_FILES);
      if (batch.marksRefusals) {
        const pending = files.some((file) => {
          const operationId = file.processingOperationId ?? file.operationId;
          return file.refused || (operationId !== undefined && stoppedIds.has(operationId));
        });
        if (pending) return item;
        if (complete) return null;
      }
      // Lotes independentes. Em cada um, pare no primeiro XML que pede atenção,
      // inclusive uma recusa com operação concluída (#507).
      for (const file of files)
        if (needsAttention(importFileOutcome(await importFileState(ctx, file)))) return item;
      return null;
    }),
  );
  return {
    items: results.filter((item) => item !== null),
    partial: monthImports.length > MAX_IMPORTS,
  };
}

/** The organization's production capture stream of the company, or `null`. */
async function productionStream(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  companyId: Doc<"companies">["_id"],
  service: CaptureService = "nfe-distribution",
) {
  const stream = await ctx.db
    .query("captureStreams")
    .withIndex("by_companyId_and_environment_and_service", (q) =>
      q.eq("companyId", companyId).eq("environment", "production").eq("service", service),
    )
    .first();
  return stream?.organizationId === organizationId ? stream : null;
}

/** The production capture that runs (not paused), for the capture task; `null` when none. */
async function captureStarted(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  companyId: Doc<"companies">["_id"],
) {
  const stream = await productionStream(ctx, organizationId, companyId);
  return stream && stream.state !== "paused" ? stream : null;
}

/**
 * The deadline that passed without the company accepting the current terms, while the capture waits
 * for them (#1188), or `null`. The situation is the panel's (`streamSituation`), read only past the
 * deadline: it reads the running operation, which would run the bell again at every step (#1015).
 */
async function overdueTerms(
  ctx: QueryCtx,
  stream: Doc<"captureStreams">,
  release: Doc<"captureReleases">,
  asOf: number,
) {
  if (stream.state !== "active") return null;
  const standing = termsStanding((await termsEvent(ctx, release))?.terms ?? null);
  if (!standing || asOf < standing.deadline) return null;
  return (await streamSituation(ctx, stream)).termsDeadline;
}

/**
 * The production capture of `service` of a company that released it: in attention, or, only for
 * the NF-e, waiting for the company to accept the new terms (`release` given: the NFS-e terms have
 * no deadline to accept again, ADR 0018, §6) or without an answered query for CAPTURE_QUIET (the
 * ADN has no known suspension for it).
 */
async function capturePending(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  companyId: Doc<"companies">["_id"],
  asOf: number,
  at: CompanyAt,
  service: CaptureService = "nfe-distribution",
  release: Doc<"captureReleases"> | null = null,
): Promise<PendingItem | null> {
  const stream = await productionStream(ctx, organizationId, companyId, service);
  if (!stream) return null;
  const lastQuery = stream.lastSuccessAt ?? stream.createdAt;
  if (stream.state === "attention")
    return {
      ...at,
      kind: "capture-attention",
      recordId: stream._id,
      at: stream.lastAttemptAt ?? lastQuery,
      ...(service === "nfe-distribution" ? {} : { service }),
      ...(stream.code ? { code: stream.code } : {}),
      ...(stoppedByCut(stream) ? { freecorpsCut: true } : {}),
      ...(stream.code === "SOURCE_589" && sourceEnd(stream, await currentBatch(ctx, stream))
        ? { sourceEnd: true }
        : {}),
      ...(noteLimit(await planFor(ctx, organizationId), "captures", "production") !== null
        ? { countsNotes: true }
        : {}),
      ...((await notesQuotaStop(ctx, stream, stream.code)) ? { notesQuota: true } : {}),
      origin: await originOf(ctx, stream),
    };
  const deadline = release && (await overdueTerms(ctx, stream, release, asOf));
  if (deadline !== null)
    return { ...at, kind: "capture-terms", recordId: stream._id, at: deadline };
  if (service === "nfe-distribution" && asOf - lastQuery >= CAPTURE_QUIET)
    return { ...at, kind: "capture-quiet", recordId: stream._id, at: lastQuery };
  return null;
}

/** The active A1 of a company, as its certificate head names it. */
async function activeCertificate(ctx: QueryCtx, companyId: Doc<"companies">["_id"]) {
  const head = await certificateHead(ctx, companyId);
  return head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
}

/** Whether the active A1 of a declared company expired or expires within 30 days. */
async function certificatePending(
  ctx: QueryCtx,
  companyId: Doc<"companies">["_id"],
  asOf: number,
  at: CompanyAt,
): Promise<PendingItem | null> {
  const certificate = await activeCertificate(ctx, companyId);
  const notAfter =
    certificate?.state === "active" && certificate.companyId === companyId
      ? (certificate.metadata?.notAfter ?? null)
      : null;
  return notAfter !== null && notAfter <= asOf
    ? { ...at, kind: "certificate-expired", recordId: null, at: notAfter }
    : notAfter !== null && notAfter - asOf <= EXPIRY_WINDOW
      ? { ...at, kind: "certificate-expiring", recordId: null, at: notAfter }
      : null;
}

/** A clock the queries accept: the month start before `asOf`, at most a month apart. */
const validClock = (monthStart: number, asOf: number) =>
  Number.isFinite(monthStart) &&
  Number.isFinite(asOf) &&
  monthStart <= asOf &&
  asOf - monthStart <= MAX_MONTH;

/**
 * What asks for action, for the Início and for the bell of the console shell, with the same
 * arguments, so one subscription serves both (#569). It reads no fiscal document, so a new note
 * does not run it again, and of operations only the stopped ones, so neither does a step of a
 * running import or issuance (#1015); the one exception is the capture that waits for overdue
 * terms (`overdueTerms`), whose operation the gate only postpones, once an hour.
 * `total` counts every item found, `pending` keeps the first MAX_PENDING; `failedImports` counts
 * the month's batches that need attention, for the Início's month; `partial` says a company,
 * issuance or import limit was reached.
 */
export const alerts = query({
  args: {
    organizationId: v.id("organizations"),
    monthStart: v.number(),
    asOf: v.number(),
    contextKey: v.string(),
  },
  returns: v.object({
    pending: v.array(pendingItemValue),
    total: v.number(),
    failedImports: v.number(),
    partial: v.boolean(),
  }),
  handler: async (ctx, { organizationId, monthStart, asOf }) => {
    requirePlatformEnvironment();
    const { membership } = await requireMembership(ctx, organizationId);
    if (!validClock(monthStart, asOf)) return deny("INVALID_REQUEST");
    if (!READ_ROLES.includes(membership.role))
      return { pending: [], total: 0, failedImports: 0, partial: false };
    const environment = baseEnvironment() as BaseEnvironment;
    const { companies, truncated } = await homeCompanies(ctx, membership);
    let partial = truncated,
      failedImports = 0;
    const pending: PendingItem[] = [];
    // Each company's reads run together, except its issuances, read below one company at a time:
    // up to MAX_ROWS concurrent reads each, and Convex runs at most 1000 concurrent IO operations
    // in one function (docs.convex.dev/production/state/limits). The items join in the companies'
    // order, the order `sortPending` keeps among equals.
    const perCompany = await Promise.all(
      companies.map(async (company) => {
        const at = { companyId: company._id, companyName: company.name };
        const items: PendingItem[] = [];
        const failed = await failedImportsOf(
          ctx,
          organizationId,
          company._id,
          environment,
          monthStart,
          at,
        );
        items.push(...failed.items);
        if (environment !== "production") {
          // One read of the release for the access check and the state (#569).
          const release = await captureRelease(ctx, company);
          if (
            (await environmentServed(ctx, company, "production", "documents:read", release)) &&
            captureReleaseStateOf(release) === "released"
          ) {
            const item = await capturePending(
              ctx,
              organizationId,
              company._id,
              asOf,
              at,
              "nfe-distribution",
              release,
            );
            if (item) items.push(item);
          }
          // Its own release, independent of the NF-e's (ADR 0018, §2).
          if (
            company.kind === "declared" &&
            (await nfseCaptureReleaseState(ctx, company)) === "released"
          ) {
            const item = await capturePending(
              ctx,
              organizationId,
              company._id,
              asOf,
              at,
              "nfse-distribution",
            );
            if (item) items.push(item);
          }
        }
        if (company.kind === "declared") {
          const item = await certificatePending(ctx, company._id, asOf, at);
          if (item) items.push(item);
        }
        return {
          at,
          items,
          failed: failed.items.length,
          partial: failed.partial,
        };
      }),
    );
    for (const company of perCompany) {
      const issuances = await issuancePending(
        ctx,
        organizationId,
        environment,
        monthStart,
        company.at,
      );
      if (company.partial || issuances.partial) partial = true;
      failedImports += company.failed;
      pending.push(...issuances.items);
      pending.push(...company.items);
    }
    return {
      pending: sortPending(pending).slice(0, MAX_PENDING),
      total: pending.length,
      failedImports,
      partial,
    };
  },
});
