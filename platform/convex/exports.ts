import { denyIdempotencyKey } from "./lib/publicErrors";
import {
  reserveCapacity,
  commitCapacity,
  releaseCapacity,
  trackStoredFile,
  releaseStoredFile,
  ensureCapacityReady,
} from "./lib/capacityCore";
import { Workpool, vOnCompleteArgs } from "@convex-dev/workpool";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  exportSelection,
  exportSummary,
  nfseConference,
  partFormat,
  partSummary,
} from "./lib/exportSchema";
import {
  exportActor,
  exportAllowed,
  exportStateAt,
  summarizeExport,
  summarizePart,
} from "./lib/exportAccess";
import {
  deny,
  requireMembership,
  requireManager,
  limitOrganizationAction,
  boundedPagination,
} from "./lib/organizationAccess";
import { documentAccess, loadDocument } from "./lib/documentCore";
import { authenticateKey } from "./lib/operationAccess";
import { ensureConsoleProject, isConsoleProject } from "./lib/projectAccess";
import { recordAudit, DAY } from "./lib/operationalAudit";
import { requestCleanup } from "./lib/importCore";
import { environment } from "./lib/projectValues";
import { documentModel } from "./lib/documentValues";
import {
  baseEnvironment,
  organizationEnvironmentServed,
  type ProductEnvironment,
} from "./lib/environmentAccess";
import { findCompany } from "./lib/companyAccess";
import { issuanceAccess } from "./lib/issuanceCore";
import { isCompetence } from "./lib/issuanceRules";
import { initialNfseCheckpoint } from "./lib/nfseExport";

const pool = new Workpool(components.exportPool, {
  maxParallelism: 2,
  retryActionsByDefault: true,
});
export const stepArgs = { exportId: v.id("documentExports"), sequence: v.number() };
const storedPart = v.object({ storageId: v.id("_storage"), sha256: v.string(), size: v.number() });
export async function enqueue(ctx: MutationCtx, exportId: Id<"documentExports">, sequence: number) {
  await pool.enqueueAction(
    ctx,
    internal.exportWorker.run,
    { exportId, sequence },
    {
      retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 },
      onComplete: internal.exports.completed,
      context: { exportId, sequence },
    },
  );
}
export async function createExport(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    selection: Infer<typeof exportSelection>;
    key: string;
    environment: ProductEnvironment;
  },
  keyHash?: string,
) {
  if (!/^[\x21-\x7e]{1,128}$/.test(args.key)) return denyIdempotencyKey(args.key);
  const { member, key } = keyHash
    ? { member: null, key: await authenticateKey(ctx, keyHash) }
    : {
        member: (await requireMembership(ctx, args.organizationId, { closed: "export" }))
          .membership,
        key: null,
      };
  const environment = args.environment;
  let epochs: { accessVersion?: string; projectEpoch?: number; grantEpoch?: number } = {};
  if (args.selection.kind === "organization") {
    if (!member) return deny("SCOPE_DENIED");
    requireManager(member);
    if (
      !(await organizationEnvironmentServed(
        ctx,
        args.organizationId,
        environment,
        "documents:read",
      ))
    )
      return deny("ENVIRONMENT_DENIED");
  } else if (args.selection.kind === "nfse-competence") {
    // Console only; the member reads the company's issuances (`issuanceConsole`).
    if (!member) return deny("SCOPE_DENIED");
    if (!isCompetence(args.selection.competence)) return deny("INVALID_REQUEST");
    const scope = {
      organizationId: args.organizationId,
      companyId: args.selection.companyId,
      environment,
    };
    await issuanceAccess(ctx, scope, "read");
    const access = await findCompany(ctx, member, scope.companyId);
    if (!access) return deny("NOT_FOUND");
    epochs = { accessVersion: access.accessVersion };
  } else {
    const scope = { ...args.selection, organizationId: args.organizationId, environment };
    await loadDocument(ctx, scope, args.selection.documentId, keyHash);
    const access = await documentAccess(ctx, scope, keyHash);
    if (access) {
      // A member exports under the console project, which has no grant: its company access counts.
      const project = await ctx.db.get("projects", scope.projectId);
      if (!project || !isConsoleProject(project)) return deny("NOT_FOUND");
      epochs = {
        projectEpoch: project.accessEpoch,
        grantEpoch: 0,
        accessVersion: access.accessVersion,
      };
    } else {
      const project = await ctx.db.get("projects", scope.projectId);
      const grant = await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", scope.projectId).eq("companyId", scope.companyId),
        )
        .unique();
      epochs = { projectEpoch: project!.accessEpoch, grantEpoch: grant!.accessEpoch };
    }
  }
  const actor = member ? `member:${member._id}` : `key:${key!._id}`;
  const prior = await ctx.db
    .query("documentExports")
    .withIndex("by_organizationId_and_actor_and_key", (q) =>
      q.eq("organizationId", args.organizationId).eq("actor", actor).eq("key", args.key),
    )
    .unique();
  if (prior) {
    await exportActor(ctx, prior, keyHash);
    // Validators normalize the selection's shape; compare its fields, not object insertion order.
    if (
      prior.selection.kind !== args.selection.kind ||
      prior.environment !== environment ||
      (prior.selection.kind === "document" &&
        args.selection.kind === "document" &&
        (prior.selection.documentId !== args.selection.documentId ||
          prior.selection.companyId !== args.selection.companyId ||
          prior.selection.projectId !== args.selection.projectId)) ||
      (prior.selection.kind === "nfse-competence" &&
        args.selection.kind === "nfse-competence" &&
        (prior.selection.companyId !== args.selection.companyId ||
          prior.selection.competence !== args.selection.competence))
    )
      return deny("IDEMPOTENCY_CONFLICT");
    return summarizeExport(prior, Date.now());
  }
  await limitOrganizationAction(ctx, "export", args.organizationId, 2);
  const running = await ctx.db
    .query("documentExports")
    .withIndex("by_organizationId_and_state", (q) =>
      q.eq("organizationId", args.organizationId).eq("state", "running"),
    )
    .take(2);
  if (running.length >= 2) return deny("EXPORTS_RUNNING");
  await ensureCapacityReady(ctx, args.organizationId);
  const now = Date.now();
  const id = await ctx.db.insert("documentExports", {
    ...args,
    ...epochs,
    environment,
    actor,
    ...(member
      ? { membershipId: member._id, membershipVersion: member.version }
      : { keyId: key!._id }),
    state: "running",
    checkpoint: JSON.stringify(
      args.selection.kind === "nfse-competence"
        ? initialNfseCheckpoint()
        : { phase: "documents", cursor: null, pagination: "keyset-v1" },
    ),
    sequence: 0,
    bytes: 0,
    createdAt: now,
    expiresAt: now + DAY,
  });
  await reserveCapacity(ctx, args.organizationId, "exportsCount", `export:${id}`, 1);
  await recordAudit(ctx, {
    organizationId: args.organizationId,
    environment,
    actor,
    action: "export.requested",
    target: id,
  });
  await enqueue(ctx, id, 0);
  const expireJobId = await ctx.scheduler.runAt(now + DAY, internal.exports.expire, {
    exportId: id,
  });
  await ctx.db.patch("documentExports", id, { expireJobId });
  await requestCleanup(ctx, now + DAY + 3_600_000);
  return summarizeExport((await ctx.db.get("documentExports", id))!, Date.now());
}
/**
 * Console: a document export belongs to the organization's console project. The environment is
 * the document's; without it, the deployment's base environment. On the hosted site, Produção
 * needs a company that released a capture or the fiscal issuance at least once (ADRs 0007, 0013
 * and 0018): a withdrawn release still exports (`environmentServed`). An `nfse-competence`
 * export follows the issuance's release alone, withdrawn included (`issuanceAccess`).
 */
export const create = mutation({
  args: {
    organizationId: v.id("organizations"),
    environment: v.optional(environment),
    selection: v.union(
      v.object({ kind: v.literal("organization") }),
      v.object({
        kind: v.literal("document"),
        documentId: v.id("fiscalDocuments"),
        companyId: v.id("companies"),
      }),
      v.object({
        kind: v.literal("nfse-competence"),
        companyId: v.id("companies"),
        competence: v.string(),
      }),
    ),
    key: v.string(),
  },
  returns: exportSummary,
  handler: async (ctx, { selection, environment, ...rest }) => {
    const args = { ...rest, environment: environment ?? baseEnvironment() };
    if (selection.kind !== "document") return createExport(ctx, { ...args, selection });
    const { membership } = await requireMembership(ctx, args.organizationId);
    const projectId = await ensureConsoleProject(ctx, membership);
    return createExport(ctx, { ...args, selection: { ...selection, projectId } });
  },
});
/**
 * Console: the environments an organization export may cover, for a manager. Produção appears
 * on the hosted site once a company released a capture or the fiscal issuance, and stays after a
 * withdrawal (`organizationEnvironmentServed`; ADRs 0007, 0013 and 0018).
 */
export const environments = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(environment),
  handler: async (ctx, args) => {
    const { membership } = await requireMembership(ctx, args.organizationId, {
      closed: "export",
      // The assisted export of an archived organization is delivered on this page (ADR 0009, §7).
      archived: "allowed",
    });
    requireManager(membership);
    const base = baseEnvironment();
    const other = base === "sandbox" ? ("production" as const) : ("sandbox" as const);
    return (await organizationEnvironmentServed(ctx, args.organizationId, other, "documents:read"))
      ? [base, other]
      : [base];
  },
});
/** Readable scope for the console list. Read only after `exportAllowed` passed for the job. */
const exportDescription = v.union(
  v.null(),
  v.object({
    companyName: v.string(),
    model: documentModel,
    fiscalKey: v.string(),
  }),
  v.object({ companyName: v.string(), cnpj: v.string() }),
);
async function describeExport(ctx: QueryCtx, job: Doc<"documentExports">) {
  if (job.selection.kind === "nfse-competence") {
    const company = await ctx.db.get("companies", job.selection.companyId);
    return company?.organizationId === job.organizationId
      ? { companyName: company.name, cnpj: company.cnpj }
      : null;
  }
  if (job.selection.kind !== "document") return null;
  const [company, document] = await Promise.all([
    ctx.db.get("companies", job.selection.companyId),
    ctx.db.get("fiscalDocuments", job.selection.documentId),
  ]);
  if (
    company?.organizationId !== job.organizationId ||
    document?.organizationId !== job.organizationId ||
    document.companyId !== company._id
  )
    return null;
  return { companyName: company.name, model: document.model, fiscalKey: document.fiscalKey };
}
const listedExport = exportSummary.extend({
  description: exportDescription,
  conference: v.union(nfseConference, v.null()),
});
/**
 * The console's row of an export, only while its original authorization still holds: no private
 * metadata survives revocation, and the caller reads `null`.
 */
async function listedRow(ctx: QueryCtx, job: Doc<"documentExports">) {
  try {
    await exportAllowed(ctx, job);
    return {
      ...summarizeExport(job, null),
      description: await describeExport(ctx, job),
      conference: job.conference ?? null,
    };
  } catch {
    return null; // fail closed
  }
}
/** The console's exports are the member's own, as `create` records them. */
async function consoleActor(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const { membership } = await requireMembership(ctx, organizationId, {
    closed: "export",
    archived: "allowed",
  });
  return `member:${membership._id}`;
}
export const list = query({
  args: { organizationId: v.id("organizations"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(listedExport),
  handler: async (ctx, args) => {
    const actor = await consoleActor(ctx, args.organizationId);
    const result = await ctx.db
      .query("documentExports")
      .withIndex("by_organizationId_and_actor", (q) =>
        q.eq("organizationId", args.organizationId).eq("actor", actor),
      )
      .order("desc")
      .paginate(boundedPagination(args.paginationOpts));
    const page = [];
    for (const job of result.page) {
      const row = await listedRow(ctx, job);
      if (row) page.push(row);
    }
    return { ...result, page };
  },
});
/**
 * One export of the list, by id, for the feedback of the request just made, without
 * subscribing to the whole list. Under the list's rules: another member's, another
 * organization's or one no longer allowed reads `null`.
 */
export const get = query({
  args: { organizationId: v.id("organizations"), exportId: v.id("documentExports") },
  returns: v.union(listedExport, v.null()),
  handler: async (ctx, args) => {
    const actor = await consoleActor(ctx, args.organizationId);
    const job = await ctx.db.get("documentExports", args.exportId);
    if (!job || job.organizationId !== args.organizationId || job.actor !== actor) return null;
    return listedRow(ctx, job);
  },
});
export const parts = query({
  args: { exportId: v.id("documentExports"), paginationOpts: paginationOptsValidator },
  // The console also reads the part's format; the REST manifest keeps `partSummary`.
  returns: paginationResultValidator(partSummary.extend({ format: partFormat })),
  handler: async (ctx, args) => {
    const job = await ctx.db.get("documentExports", args.exportId);
    if (!job) return deny("NOT_FOUND");
    await exportActor(ctx, job);
    // `exports.expire` turns the job `expired` at `expiresAt`; a query never reads the clock (#45).
    if (job.state !== "succeeded") return deny("NOT_FOUND");
    const result = await ctx.db
      .query("exportParts")
      .withIndex("by_exportId_and_sequence", (q) => q.eq("exportId", job._id))
      .paginate(boundedPagination(args.paginationOpts));
    return {
      ...result,
      page: result.page.map((part) => ({
        ...summarizePart(part),
        format: part.format ?? ("jsonl" as const),
      })),
    };
  },
});
/** Console and REST, after `exportActor`. A final state stays as it is and is answered (#1263). */
export async function revokeExport(ctx: MutationCtx, job: Doc<"documentExports">) {
  const now = Date.now();
  if (!["running", "succeeded"].includes(exportStateAt(job, now))) return summarizeExport(job, now);
  await ctx.db.patch("documentExports", job._id, { state: "revoked" });
  await recordAudit(ctx, {
    organizationId: job.organizationId,
    environment: job.environment,
    actor: job.actor,
    action: "export.revoked",
    target: job._id,
  });
  await ctx.scheduler.runAfter(0, internal.exports.expire, { exportId: job._id });
  return summarizeExport({ ...job, state: "revoked" }, now);
}
export const revoke = mutation({
  args: { exportId: v.id("documentExports") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get("documentExports", args.exportId);
    if (!job) return deny("NOT_FOUND");
    await exportActor(ctx, job);
    await revokeExport(ctx, job);
    return null;
  },
});
export const commit = internalMutation({
  args: {
    ...stepArgs,
    checkpoint: v.string(),
    done: v.boolean(),
    part: v.optional(storedPart),
    // NFS-e export (#746): the step's XMLs go in `part` as a ZIP and its report rows here.
    report: v.optional(storedPart),
    conference: v.optional(nfseConference),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get("documentExports", args.exportId);
    const nfse = job?.selection.kind === "nfse-competence";
    const files = [
      ...(args.part ? [{ ...args.part, ...(nfse ? { format: "zip" as const } : {}) }] : []),
      ...(args.report ? [{ ...args.report, format: "csv" as const }] : []),
    ];
    const size = files.reduce((total, file) => total + file.size, 0);
    const discard = async () => {
      for (const file of files) {
        const linked = await ctx.db
          .query("exportParts")
          .withIndex("by_storageId", (q) => q.eq("storageId", file.storageId))
          .unique();
        if (!linked) await ctx.storage.delete(file.storageId);
      }
      return null;
    };
    // Only an NFS-e export writes a report, and only it ends with a conference.
    if (job && !nfse && (args.report || args.conference)) return discard();
    if (
      !job ||
      job.sequence !== args.sequence ||
      job.state !== "running" ||
      job.expiresAt <= Date.now()
    )
      return discard();
    try {
      await exportAllowed(ctx, job);
    } catch {
      await ctx.db.patch("documentExports", job._id, { state: "failed", code: "ACCESS_REVOKED" });
      await discard();
      await ctx.scheduler.runAfter(0, internal.exports.expire, { exportId: job._id });
      return null;
    }
    if (job.sequence >= 10_000 || job.bytes + size > 2 * 1024 ** 3) {
      await ctx.db.patch("documentExports", job._id, {
        state: "failed",
        code: "EXPORT_LIMIT_EXCEEDED",
      });
      await discard();
      await ctx.scheduler.runAfter(0, internal.exports.expire, { exportId: job._id });
      return null;
    }
    // In the isolated destination of an assisted export (ADR 0009, §7) the organization has no
    // capacity, audit nor Workpool: the operator drives each step and publishes the parts in the
    // origin, where the Freecorps pays for them.
    const assisted = !!job.assisted;
    const key = `export:${job._id}:${args.sequence}`;
    if (files.length && !assisted) {
      for (const file of files)
        await trackStoredFile(ctx, job.organizationId, file.storageId, key, { temporary: true });
      await commitCapacity(ctx, job.organizationId, "temporaryBytes", key, 0);
      await commitCapacity(ctx, job.organizationId, "exportsBytes", key, size);
    } else if (!assisted) {
      // An NFS-e step that met no note of the competence writes no file: its reservation of
      // `reservePart` is released here, or it would hold 20 MiB until the inventory runs.
      await releaseCapacity(ctx, job.organizationId, "temporaryBytes", key);
      await releaseCapacity(ctx, job.organizationId, "exportsBytes", key);
    }
    for (const file of files)
      await ctx.db.insert("exportParts", { ...file, exportId: job._id, sequence: job.sequence });
    if (args.done && !assisted)
      await commitCapacity(ctx, job.organizationId, "exportsCount", `export:${job._id}`);
    await ctx.db.patch("documentExports", job._id, {
      checkpoint: args.checkpoint,
      sequence: job.sequence + 1,
      bytes: job.bytes + size,
      state: args.done ? "succeeded" : "running",
      ...(args.done && args.conference ? { conference: args.conference } : {}),
    });
    if (assisted) return null;
    if (!args.done) await enqueue(ctx, job._id, job.sequence + 1);
    else
      await recordAudit(ctx, {
        organizationId: job.organizationId,
        environment: job.environment,
        actor: job.actor,
        action: "export.succeeded",
        target: job._id,
      });
    return null;
  },
});
export const completed = internalMutation({
  args: vOnCompleteArgs(v.object(stepArgs)),
  returns: v.null(),
  handler: async (ctx, { context }) => {
    const job = await ctx.db.get("documentExports", context.exportId);
    // A step that ends past the deadline published nothing because of it: `expire` ends the export.
    if (job && exportStateAt(job, Date.now()) === "running" && job.sequence === context.sequence) {
      await ctx.db.patch("documentExports", job._id, { state: "failed", code: "EXPORT_FAILED" });
      await recordAudit(ctx, {
        organizationId: job.organizationId,
        environment: job.environment,
        actor: job.actor,
        action: "export.failed",
        target: job._id,
        code: "EXPORT_FAILED",
      });
      await ctx.scheduler.runAfter(0, internal.exports.expire, { exportId: job._id });
    }
    return null;
  },
});
export const expire = internalMutation({
  args: { exportId: v.id("documentExports") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get("documentExports", args.exportId);
    if (!job || (job.expiresAt > Date.now() && !["failed", "revoked"].includes(job.state)))
      return null;
    const state = exportStateAt(job, Date.now());
    if (state !== job.state) await ctx.db.patch("documentExports", job._id, { state });
    await releaseCapacity(ctx, job.organizationId, "exportsCount", `export:${job._id}`);
    await releaseCapacity(
      ctx,
      job.organizationId,
      "exportsBytes",
      `export:${job._id}:${job.sequence}`,
    );
    await releaseCapacity(
      ctx,
      job.organizationId,
      "temporaryBytes",
      `export:${job._id}:${job.sequence}`,
    );
    const parts = await ctx.db
      .query("exportParts")
      .withIndex("by_exportId_and_sequence", (q) => q.eq("exportId", job._id))
      .take(20);
    for (const part of parts) {
      await ctx.storage.delete(part.storageId);
      await releaseStoredFile(ctx, job.organizationId, part.storageId);
      await ctx.db.delete("exportParts", part._id);
    }
    if (Date.now() >= job.createdAt + 30 * DAY && !parts.length)
      await ctx.db.delete("documentExports", job._id);
    else {
      const at = parts.length ? Date.now() : job.createdAt + 30 * DAY;
      const expireJobId = await ctx.scheduler.runAt(at, internal.exports.expire, args);
      await ctx.db.patch("documentExports", job._id, { expireJobId });
    }
    return null;
  },
});

/** Reserve the bounded part before reading originals or generating the compressed output. */
export const reservePart = internalMutation({
  args: stepArgs,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get("documentExports", args.exportId);
    if (
      !job ||
      job.state !== "running" ||
      job.sequence !== args.sequence ||
      job.expiresAt <= Date.now()
    )
      return false;
    await exportAllowed(ctx, job);
    // The isolated destination of an assisted export has no capacity to reserve (ADR 0009, §7).
    if (job.assisted) return true;
    await reserveCapacity(ctx, job.organizationId, "exportsCount", `export:${job._id}`, 1);
    const key = `export:${job._id}:${args.sequence}`;
    await reserveCapacity(ctx, job.organizationId, "exportsBytes", key, 20 * 1024 * 1024);
    await reserveCapacity(ctx, job.organizationId, "temporaryBytes", key, 20 * 1024 * 1024);
    return true;
  },
});
