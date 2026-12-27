import { companyCapabilities, organizationCapabilities } from "@freecorps/contracts";
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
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
import { issuanceReleaseState } from "./lib/issuanceRelease";
import { nfeIssueTask } from "./lib/nfeIssuanceValues";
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
 * MAX_COMPANIES companies and, per company, the newest MAX_ROWS issuances and received documents of
 * the month. `alerts` looks for each problem in an index that holds only problems, so good work never
 * hides one (#1356). An answer that reached a limit comes with `partial`: the screen says "ou mais"
 * instead of a wrong number, and never that everything was checked. The clock comes from the client
 * (`monthStart`, `asOf`): a query does not read the time.
 */
const MAX_COMPANIES = 10;
const MAX_ROWS = 100;
/**
 * The month's newest batches whose refusals no company index holds (`marksRefusals`), read one by one.
 * Only those count: a batch admitted after the index never pushes one of them out.
 */
const MAX_UNINDEXED_IMPORTS = 5;
/** Paused and failed import operations of a company read to find their batches. */
const MAX_STOPPED_IMPORTS = 40;
const MAX_PENDING = 10;
/**
 * Bytes of snapshots of NF-e issuances one run of the bell reads: each has up to 256 KiB, so rows
 * alone would not bound it (`nfeIssuance.NFE_PAGE_BYTES`, for the lists).
 */
const NFE_PENDING_BYTES = 1024 * 1024;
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
  /** Of an issuance: where it was issued, and `nfe` for the NF-e 55; absent, the NFS-e (#1356). */
  environment: v.optional(v.union(v.literal("sandbox"), v.literal("production"))),
  model: v.optional(v.literal("nfe")),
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
const issuanceCounts = v.object({
  authorized: v.number(),
  processing: v.number(),
  rejected: v.number(),
  cancelled: v.number(),
});
const summaryValue = v.object({
  environment: v.union(v.literal("sandbox"), v.literal("production")),
  /** Active companies the member reaches, up to the limit. */
  companies: v.object({ count: v.number(), truncated: v.boolean() }),
  /** `null` for a role that does not read fiscal work in the console (developer). */
  month: v.union(
    v.null(),
    v.object({
      issuances: issuanceCounts,
      received: v.number(),
      /**
       * The month in production, for the companies a release opened it to: the documents received
       * (ADR 0007) and the NFS-e issued, `null` when none ever released its issuance (ADR 0013).
       * `null` when no company the member reaches has production.
       */
      production: v.union(
        v.null(),
        v.object({ received: v.number(), issuances: v.union(v.null(), issuanceCounts) }),
      ),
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

    const noIssuances = () => ({ authorized: 0, processing: 0, rejected: 0, cancelled: 0 });
    const issuances = noIssuances();
    let productionIssuances: ReturnType<typeof noIssuances> | null = null;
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
        const documents = await monthReceivedOf(ctx, company._id, environment, monthStart);
        // One read of the release answers the three questions below (#569); a production
        // deployment serves no other environment and offers no release.
        const release = environment !== "production" ? await captureRelease(ctx, company) : null;
        const issuing =
          environment !== "production" ? await issuanceReleaseState(ctx, company) : "none";
        let captured: Doc<"fiscalDocuments">[] | null = null,
          issued: Awaited<ReturnType<typeof monthIssuancesOf>> | null = null,
          released = false,
          started = false;
        if (
          environment !== "production" &&
          (await environmentServed(ctx, company, "production", "documents:read", release, issuing))
        ) {
          // Released or withdrawn: what was captured in production stays readable (ADR 0007).
          captured = await monthReceivedOf(ctx, company._id, "production", monthStart);
          // So does what was issued there, by the issuance's own release (ADR 0013).
          if (issuing !== "none")
            issued = await monthIssuancesOf(
              ctx,
              organizationId,
              company._id,
              "production",
              monthStart,
            );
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
        return { company, month, documents, captured, issued, declared };
      }),
    );

    const receivedOf = (documents: Doc<"fiscalDocuments">[]) =>
      documents.slice(0, MAX_ROWS).filter((document) => document.organizationId === organizationId)
        .length;
    for (const { company, month, documents, captured, issued, declared } of perCompany) {
      if (month.partial) partial = true;
      for (const issuance of month.rows) issuances[issuance.state] += 1;
      if (documents.length > MAX_ROWS) partial = true;
      received += receivedOf(documents);
      if (captured) {
        if (captured.length > MAX_ROWS) partial = true;
        production = true;
        productionReceived += receivedOf(captured);
      }
      if (issued) {
        if (issued.partial) partial = true;
        productionIssuances ??= noIssuances();
        for (const issuance of issued.rows) productionIssuances[issuance.state] += 1;
      }
      if (declared) facts.declared.push(declared);

      // Any document of the base environment, not only this month's: the import task asks for a
      // first one, of the first company in order that has it. This month's, already read, answer
      // first; the index is read only while no earlier company answered, as before the reads ran
      // together. A demonstration company only counts where it is served, in the sandbox.
      const importable = environment === "sandbox" || company.kind !== "demonstration";
      if (!importable || facts.documentCompanyId) continue;
      if (
        // The same rows the index query below reads: an NFS-e the site issued is in neither.
        documents.some(
          (document) => document.organizationId === organizationId && document.completeness >= 0,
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
        production: production
          ? { received: productionReceived, issuances: productionIssuances }
          : null,
        partial,
      },
      tasks: consoleTasks(facts),
    };
  },
});

type CompanyAt = { companyId: Doc<"companies">["_id"]; companyName: string };
type BaseEnvironment = "sandbox" | "production";

/**
 * Certificates and captures first (they stop issuing and capturing), then the real issuances, which
 * test ones never push out of the list, then the newest work.
 */
const rank = (item: PendingItem) =>
  urgent(item.kind) ? 0 : item.environment === "production" ? 1 : 2;
const sortPending = (items: PendingItem[]) =>
  items.sort((a, b) => rank(a) - rank(b) || b.at - a.at);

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
 * The month's newest documents of a company, without the notes it issued here, up to one more than
 * MAX_ROWS (#1356).
 */
const monthReceivedOf = (
  ctx: QueryCtx,
  companyId: Doc<"companies">["_id"],
  environment: BaseEnvironment,
  monthStart: number,
) =>
  ctx.db
    .query("fiscalDocuments")
    .withIndex("by_companyId_environment_direction_listedAt", (q) =>
      q
        .eq("companyId", companyId)
        .eq("environment", environment)
        .eq("direction", undefined)
        .gte("listedAt", monthStart),
    )
    .order("desc")
    .take(MAX_ROWS + 1);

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
 * The month's issuances, NFS-e and NF-e 55, whose operation is paused or reconciling, and the
 * rejected ones, up to MAX_ROWS together for all of `environments`, in their order: a row carries
 * its frozen snapshot, and full lists of ten companies would not fit a query. An authorized
 * issuance, or one still advancing, is never read. `nfe.bytes` is what is left of
 * NFE_PENDING_BYTES, for all the companies.
 */
async function issuancePending(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  environments: BaseEnvironment[],
  monthStart: number,
  at: CompanyAt,
  nfe: { bytes: number },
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
  const add = (kind: PendingKind, issuance: Doc<"issuances"> | Doc<"nfeIssuances">) => {
    const isNfe = "summary" in issuance;
    if (isNfe) nfe.bytes -= issuance.snapshot.length;
    if (issuance.organizationId === organizationId && issuance.createdAt >= monthStart)
      items.push({
        ...at,
        kind,
        recordId: issuance._id,
        at: issuance.updatedAt,
        environment: issuance.environment,
        ...(isNfe ? { model: "nfe" as const } : {}),
      });
  };
  for (const environment of environments) {
    for (const [state, kind] of [
      ["paused", "issuance-paused"],
      ["reconciling", "issuance-reconciling"],
    ] as const) {
      const operations = within(
        await stoppedOperations(
          ctx,
          companyId,
          environment,
          "issuance",
          state,
          monthStart,
          left + 1,
        ),
      );
      // Cancellations share the workload: no issuance has their operation.
      const issuances = await Promise.all(
        operations
          .filter((operation) => !operation.task.name.startsWith("nfe."))
          .map((operation) =>
            ctx.db
              .query("issuances")
              .withIndex("by_operationId", (q) => q.eq("operationId", operation._id))
              .first(),
          ),
      );
      for (const issuance of issuances) if (issuance?.state === "processing") add(kind, issuance);
      // One at a time: only the row says how much it weighs.
      for (const operation of operations) {
        if (operation.task.name !== nfeIssueTask.name) continue;
        if (nfe.bytes <= 0) {
          partial = true;
          break;
        }
        const issuance = await ctx.db
          .query("nfeIssuances")
          .withIndex("by_operationId", (q) => q.eq("operationId", operation._id))
          .first();
        if (issuance?.state === "processing") add(kind, issuance);
      }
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
    // The NF-e is issued only in the Sandbox (ADR 0016, §7).
    if (environment !== "sandbox") continue;
    for await (const issuance of ctx.db
      .query("nfeIssuances")
      .withIndex("by_companyId_and_environment_and_state_and_createdAt", (q) =>
        q
          .eq("companyId", companyId)
          .eq("environment", environment)
          .eq("state", "rejected")
          .gte("createdAt", monthStart),
      )
      .order("desc")) {
      if (left <= 0 || nfe.bytes <= 0) {
        partial = true;
        break;
      }
      left--;
      add("issuance-rejected", issuance);
    }
  }
  return { items, partial };
}

/**
 * The month's import batches with a file that needs attention (`needsAttention`), up to MAX_PENDING
 * per company. They come from the problem, never from the list of batches, so no number of good ones
 * hides a bad one (#1356): the company's refused files, and its paused and failed operations.
 */
async function failedImportsOf(
  ctx: QueryCtx,
  organizationId: Doc<"organizations">["_id"],
  companyId: Doc<"companies">["_id"],
  environment: BaseEnvironment,
  monthStart: number,
  at: CompanyAt,
) {
  const failed = new Map<Id<"imports">, PendingItem>();
  let partial = false;
  const add = (batch: Doc<"imports"> | null) => {
    if (batch?.organizationId === organizationId && batch.createdAt >= monthStart)
      failed.set(batch._id, {
        ...at,
        kind: "import-failed",
        recordId: batch._id,
        at: batch.createdAt,
      });
  };
  const batches = () =>
    ctx.db
      .query("imports")
      .withIndex("by_organizationId_and_companyId_and_environment", (q) =>
        q
          .eq("organizationId", organizationId)
          .eq("companyId", companyId)
          .eq("environment", environment)
          .gte("_creationTime", monthStart),
      );
  const oldest = await batches().first();
  if (!oldest) return { items: [], partial };

  const refused = await ctx.db
    .query("importFiles")
    .withIndex("by_companyId_and_environment_and_refused", (q) =>
      q
        .eq("companyId", companyId)
        .eq("environment", environment)
        .eq("refused", true)
        .gte("_creationTime", monthStart),
    )
    .order("desc")
    .take(MAX_ROWS + 1);
  const refusedIds = [...new Set(refused.map((file) => file.importId))];
  if (refused.length > MAX_ROWS || refusedIds.length > MAX_PENDING) partial = true;
  for (const batch of await Promise.all(
    refusedIds.slice(0, MAX_PENDING).map((importId) => ctx.db.get("imports", importId)),
  ))
    add(batch);

  let left = MAX_STOPPED_IMPORTS;
  /** Operations of the batches already read: one batch of many failed files is read once. */
  const settled = new Set<Id<"operations"> | undefined>();
  for (const state of ["paused", "failed"] as const) {
    const operations = await stoppedOperations(
      ctx,
      companyId,
      environment,
      "import",
      state,
      monthStart,
      left + 1,
    );
    if (operations.length > left) partial = true;
    for (const { _id } of operations.slice(0, left)) {
      if (settled.has(_id)) continue;
      if (failed.size >= MAX_PENDING) {
        partial = true;
        break;
      }
      const file =
        (await ctx.db
          .query("importFiles")
          .withIndex("by_operationId", (q) => q.eq("operationId", _id))
          .first()) ??
        (await ctx.db
          .query("importFiles")
          .withIndex("by_processingOperationId", (q) => q.eq("processingOperationId", _id))
          .first());
      // A reprocessing took its place, or it never was an import's: a document published here.
      if (!file || currentOperation(file) !== _id) continue;
      for (const sibling of await ctx.db
        .query("importFiles")
        .withIndex("by_importId", (q) => q.eq("importId", file.importId))
        .take(MAX_IMPORT_FILES))
        settled.add(currentOperation(sibling));
      if (!failed.has(file.importId)) add(await ctx.db.get("imports", file.importId));
    }
    left -= Math.min(operations.length, left);
  }

  // Batches are admitted in order: with the month's oldest one in the index, every one is. The rest
  // goes when no month holds a batch from before the index.
  if (oldest.marksRefusals !== "company") {
    const newest = (
      await Promise.all(
        ([true, undefined] as const).map((marksRefusals) =>
          ctx.db
            .query("imports")
            .withIndex("by_companyId_and_environment_and_marksRefusals", (q) =>
              q
                .eq("companyId", companyId)
                .eq("environment", environment)
                .eq("marksRefusals", marksRefusals)
                .gte("_creationTime", monthStart),
            )
            .order("desc")
            .take(MAX_UNINDEXED_IMPORTS + 1),
        ),
      )
    )
      .flat()
      .sort((a, b) => b._creationTime - a._creationTime);
    if (newest.length > MAX_UNINDEXED_IMPORTS) partial = true;
    await Promise.all(
      newest.slice(0, MAX_UNINDEXED_IMPORTS).map(async (batch) => {
        if (failed.has(batch._id)) return;
        // Only an accepted file has an operation; the others were not sent or still wait.
        const files = await ctx.db
          .query("importFiles")
          .withIndex("by_importId_and_state", (q) =>
            q.eq("importId", batch._id).eq("state", "accepted"),
          )
          .take(MAX_IMPORT_FILES);
        for (const file of files)
          if (
            batch.marksRefusals
              ? file.refused
              : needsAttention(importFileOutcome(await importFileState(ctx, file)))
          )
            return add(batch);
      }),
    );
  }
  return { items: [...failed.values()], partial };
}
const currentOperation = (file: Doc<"importFiles">) =>
  file.processingOperationId ?? file.operationId;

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
 * issuance or import limit was reached, so an empty `pending` is not "nothing pending" (#1356).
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
        // The real issuance first: with its own release, held or withdrawn (ADR 0013).
        const environments: BaseEnvironment[] = [environment];
        if (environment !== "production") {
          const issuing = await issuanceReleaseState(ctx, company);
          if (issuing !== "none") environments.unshift("production");
          // One read of the release for the access check and the state (#569).
          const release = await captureRelease(ctx, company);
          if (
            (await environmentServed(
              ctx,
              company,
              "production",
              "documents:read",
              release,
              issuing,
            )) &&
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
          environments,
          failed: failed.items.length,
          partial: failed.partial,
        };
      }),
    );
    const nfe = { bytes: NFE_PENDING_BYTES };
    for (const company of perCompany) {
      const issuances = await issuancePending(
        ctx,
        organizationId,
        company.environments,
        monthStart,
        company.at,
        nfe,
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
