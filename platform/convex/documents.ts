import { moveFileOperation } from "./lib/importCore";
import { v, ConvexError } from "convex/values";
import { documentModelOfKey, nfseNationalKeyPattern } from "@freecorps/contracts";
import { query, type QueryCtx } from "./_generated/server";
import { refuseArchived } from "./lib/companyArchive";
import { companyScopeFields } from "./lib/operationValues";
import { findCompany } from "./lib/companyAccess";
import { environmentServed } from "./lib/environmentAccess";
import {
  documentAccess,
  loadDocument,
  loadScopedDocument,
  loadScopedRow,
  readTask,
  resolveDocumentVersion,
  summary,
  versionInfo,
  type DocumentScope,
} from "./lib/documentCore";
import { documentSummary, filters, originalIdField } from "./lib/documentValues";
import { contentNeed, ITEMS_PAGE_BYTES, type ContentPlan } from "./lib/documentContentPlan";
import type { DetailData, ItemsData, VersionsData } from "./lib/documentRender";
import { originalId } from "./lib/coldArchiveOrigin";
import { denialCode, deny, requireMembership } from "./lib/organizationAccess";
import { decodeBoundCursor, handleCursorError, nextBoundCursor } from "./lib/boundCursor";
import { ensureConsoleProject } from "./lib/projectAccess";
import { requestProjection } from "./documentProjection";
import { mutation } from "./_generated/server";
import { limitOrganizationAction } from "./lib/organizationAccess";
import { keyAccess, memberAccess } from "./lib/operationAccess";
import {
  capturedReprocessTask,
  importTask,
  PROCESSOR_VERSION,
  reprocessTask,
} from "./lib/importValues";
import { internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { originalAvailable } from "./lib/documentOriginalRead";
import { syncNfseBatch, unclassifiedOrigin } from "./lib/unclassifiedArtifacts";
import { listingNamespace, listingPage } from "./lib/listingCount";
import { SUMMARY_COMPLETENESS, summaryNamespace, summaryTotal } from "./lib/summaryCount";

export type ListFilters = {
  status?: "unknown" | "authorized" | "cancelled" | "denied" | "conflict";
  source?: "imported-xml" | "distribution-xml" | "issued-xml";
  from?: number;
  to?: number;
  key?: string;
  /** Console only (#433): NF-e that arrived only as the summary, without items. */
  completeness?: "summary";
};
type ListArgs = DocumentScope &
  ListFilters & {
    cursor: string | null;
    limit: number;
    /** Console only (#39): the page by position, 1-based; see `listDocumentRows`. */
    page?: number;
  };
type ListedRow = { doc: Doc<"fiscalDocuments">; summary: ReturnType<typeof summary> };
/** Where a page by position landed: the documents the list counts and the page served. */
type Position = { total: number; page: number } | null;
/** The REST page (v1, frozen): the summaries only, always by cursor. */
export async function listDocuments(ctx: QueryCtx, args: ListArgs, keyHash?: string) {
  const { page, nextCursor } = await listDocumentRows(ctx, args, keyHash);
  // Every document is listed by its own publication (#897); the published contract keeps the field.
  return { page: page.map((row) => row.summary), nextCursor, indexing: false };
}
/**
 * A page of documents, each with the row it was read from, so the console reads it only once.
 *
 * Without `page`, the cursor walks the list as the REST does (`position` null). With `page` (and
 * no cursor), the console asks for the page by position (#39): the count of `lib/listingCount.ts`
 * gives the total and opens page N, the last one included, without walking the ones before; a page
 * past the end serves the last. Two paths have no count and answer page 1 by cursor, with
 * `position` null, so the console falls back to previous/next: the summaries filter
 * (`completeness`), read from the document's own index, and every filter while the count's
 * backfill has not ended on the deployment. The key search reads at most one document, so its
 * total is the page itself.
 */
async function listDocumentRows(
  ctx: QueryCtx,
  args: ListArgs,
  keyHash?: string,
): Promise<{
  page: ListedRow[];
  nextCursor: string | null;
  position: Position;
}> {
  await documentAccess(ctx, args, keyHash);
  if (
    (args.page !== undefined &&
      (!Number.isSafeInteger(args.page) || args.page < 1 || args.cursor !== null)) ||
    !Number.isSafeInteger(args.limit) ||
    args.limit < 1 ||
    args.limit > 50 ||
    (args.from !== undefined && (!Number.isSafeInteger(args.from) || args.from < 0)) ||
    (args.to !== undefined && (!Number.isSafeInteger(args.to) || args.to < (args.from ?? 0))) ||
    (args.key !== undefined &&
      !(
        /^[0-9A-Z]{44}$/.test(args.key) ||
        nfseNationalKeyPattern.test(args.key) ||
        /^nfse:[0-9]{7}:[0-9]{14}:[A-Za-z0-9.%_-]*:[0-9]{1,15}$/.test(args.key)
      ))
  )
    return deny("INVALID_REQUEST");
  const binding = JSON.stringify([
    args.organizationId,
    args.companyId,
    args.projectId,
    args.environment,
    args.status ?? null,
    args.source ?? null,
    args.from ?? null,
    args.to ?? null,
    args.key ?? null,
    args.completeness ?? null,
  ]);
  const cursor = decodeBoundCursor(args.cursor, binding);
  if (args.key) {
    if (cursor) return deny("INVALID_CURSOR");
    const doc = await ctx.db
      .query("fiscalDocuments")
      .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("companyId", args.companyId)
          .eq("environment", args.environment)
          .eq("model", documentModelOfKey(args.key!))
          .eq("fiscalKey", args.key!),
      )
      .unique();
    let rows: ListedRow[] = [];
    if (doc?.publishedVersionId) {
      const value = summary(doc, (await loadScopedRow(ctx, args, doc)).version);
      if (
        (!args.status || value.fiscalStatus === args.status) &&
        (!args.source || value.source === args.source) &&
        (!args.completeness || value.completeness === args.completeness) &&
        doc.createdAt >= (args.from ?? 0) &&
        doc.createdAt <= (args.to ?? Number.MAX_SAFE_INTEGER)
      )
        rows = [{ doc, summary: value }];
    }
    return {
      page: rows,
      nextCursor: null,
      position: args.page === undefined ? null : { total: rows.length, page: 1 },
    };
  }
  if (args.completeness === "summary") {
    if (args.page !== undefined && args.page > 1) return deny("INVALID_REQUEST");
    // The summaries come from the document's own index, newest first; the other filters apply
    // to each row read, so a page may come shorter than the limit and still have a next one.
    const batch = await ctx.db
      .query("fiscalDocuments")
      .withIndex("by_organizationId_and_companyId_and_environment_and_completeness", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("companyId", args.companyId)
          .eq("environment", args.environment)
          .eq("completeness", SUMMARY_COMPLETENESS),
      )
      .order("desc")
      .paginate({ cursor, numItems: args.limit, maximumRowsRead: 50, maximumBytesRead: 250_000 })
      .catch((error: unknown) => handleCursorError(cursor, error));
    const rows: ListedRow[] = [];
    for (const doc of batch.page) {
      if (
        !doc.publishedVersionId ||
        doc.direction === "emitted" ||
        doc.createdAt < (args.from ?? 0) ||
        doc.createdAt > (args.to ?? Number.MAX_SAFE_INTEGER)
      )
        continue;
      const { version } = await loadScopedRow(ctx, args, doc);
      const value = summary(doc, version);
      if (
        (!args.status || value.fiscalStatus === args.status) &&
        (!args.source || value.source === args.source)
      )
        rows.push({ doc, summary: value });
    }
    return {
      page: rows,
      nextCursor: nextBoundCursor(binding, batch),
      position: null,
    };
  }
  const filterKey = `${args.status ?? "*"}:${args.source ?? "*"}`;
  if (args.page !== undefined) {
    const counted = await listingPage(
      ctx,
      listingNamespace({ companyId: args.companyId, environment: args.environment, filterKey }),
      { from: args.from ?? 0, to: args.to ?? Number.MAX_SAFE_INTEGER },
      args.page,
      args.limit,
    );
    // A document of the tree that no longer resolves in scope means the count drifted from the
    // table: the page leaves it out and logs it, so one stray id never breaks the list. The
    // repair is `documentListingRepair.rebuild` (DOCUMENTS.md).
    const rows: ListedRow[] = [];
    for (const listed of await Promise.all(
      counted.documentIds.map(async (documentId) => {
        try {
          const { doc, version } = await loadScopedDocument(ctx, args, documentId);
          return { doc, summary: summary(doc, version) };
        } catch (error) {
          if (denialCode(error) !== "NOT_FOUND") throw error;
          console.warn(
            JSON.stringify({
              type: "document_listing_drift",
              companyId: args.companyId,
              environment: args.environment,
              filterKey,
              documentId,
            }),
          );
          return null;
        }
      }),
    ))
      if (listed) rows.push(listed);
    return {
      page: rows,
      nextCursor: null,
      position: { total: counted.total, page: counted.page },
    };
  }
  const batch = await ctx.db
    .query("documentListings")
    .withIndex("by_companyId_environment_filterKey_date", (q) =>
      q
        .eq("companyId", args.companyId)
        .eq("environment", args.environment)
        .eq("filterKey", filterKey)
        .gte("date", args.from ?? 0)
        .lte("date", args.to ?? Number.MAX_SAFE_INTEGER),
    )
    .order("desc")
    .paginate({ cursor, numItems: args.limit, maximumRowsRead: 50, maximumBytesRead: 250_000 })
    .catch((error: unknown) => handleCursorError(cursor, error));
  const rows = await Promise.all(
    batch.page.map(async (row) => {
      const { doc, version } = await loadScopedDocument(ctx, args, row.documentId);
      return { doc, summary: summary(doc, version) };
    }),
  );
  return {
    page: rows,
    nextCursor: nextBoundCursor(binding, batch),
    position: null,
  };
}
/**
 * Console only: the summary plus where its content is (ADR 0010, phase C). The published REST
 * contract (v1) is frozen, so the tier stays out of it; reading is the same in both tiers.
 */
const consoleDocumentSummary = documentSummary.extend({
  storageTier: v.union(v.literal("hot"), v.literal("cold")),
});
export const list = query({
  args: {
    ...companyScopeFields,
    ...filters,
    completeness: v.optional(v.literal("summary")),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
    page: v.optional(v.number()),
  },
  returns: v.object({
    page: v.array(consoleDocumentSummary),
    nextCursor: v.union(v.string(), v.null()),
    /** With `page`: the total the list counts and the page served; null where it keeps the cursor. */
    position: v.union(v.null(), v.object({ total: v.number(), page: v.number() })),
  }),
  handler: async (ctx, args) => {
    const result = await listDocumentRows(ctx, args);
    // A note still moving reads as hot: each version is read from wherever it is.
    const page = result.page.map(({ doc, summary: row }) => ({
      ...row,
      storageTier: doc.coldState === "cold" ? ("cold" as const) : ("hot" as const),
    }));
    return { ...result, page };
  },
});

/** At most this many summaries are counted; above it the console shows "100+". */
const SUMMARY_COUNTED = 100;
/**
 * Console (#433): how many documents of the company and environment arrived only as the summary
 * (`resNFe`), without items, for the link of the capture panel. Counted up to `SUMMARY_COUNTED`;
 * `more` says there are others. Rows the list hides (not published yet, emitted) do not count.
 * The same access as the list.
 *
 * The total comes from the aggregate of `lib/summaryCount.ts` (#618), a fixed number of reads
 * however many summaries the company has.
 */
export const summaryCount = query({
  args: companyScopeFields,
  returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async (ctx, args) => {
    await documentAccess(ctx, args);
    const total = await summaryTotal(ctx, summaryNamespace(args));
    return { count: Math.min(total, SUMMARY_COUNTED), more: total > SUMMARY_COUNTED };
  },
});

/**
 * The detail of a document, at its published version or `versionId`, as a content plan
 * (`lib/documentContentPlan.ts`): the payload comes from the version's content.
 */
export async function getDocument(
  ctx: QueryCtx,
  args: DocumentScope & { documentId: string; versionId?: string },
  keyHash?: string,
): Promise<ContentPlan<DetailData>> {
  const { doc, version } = await resolveDocumentVersion(ctx, args, keyHash);
  return {
    renderer: "detail",
    data: {
      model: doc.model,
      summary: summary(doc, version),
      version: await versionInfo(ctx, version),
      fiscalSituation: doc.projectionState === "ready" ? (doc.fiscalSituation ?? null) : null,
      previousFiscalSituation:
        doc.projectionState !== "ready" ? (doc.fiscalSituation ?? null) : null,
    },
    needs: [await contentNeed(ctx, "v", version, { result: true })],
  };
}
/**
 * One page of the items of a version, in position order. The cursor is the next position, bound
 * to the document and version; a page holds at most `limit` items and about 400 KB.
 */
export async function documentItems(
  ctx: QueryCtx,
  args: DocumentScope & {
    documentId: string;
    versionId: string;
    cursor: string | null;
    limit: number;
  },
  keyHash?: string,
): Promise<ContentPlan<ItemsData>> {
  const { version } = await resolveDocumentVersion(ctx, args, keyHash);
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 25)
    return deny("INVALID_PAGINATION");
  const binding = `${args.documentId}:${version._id}`;
  // A posição do próximo item, que `itemsCursor` emitiu; fora da nota, o cursor é recusado.
  const from = Number(
    decodeBoundCursor(
      args.cursor,
      binding,
      (cursor) => /^(0|[1-9][0-9]{0,8})$/.test(cursor) && Number(cursor) < version.itemCount,
    ) ?? 0,
  );
  return {
    renderer: "items",
    data: { binding, versionId: String(version._id), from, itemCount: version.itemCount },
    needs:
      version.itemCount === 0
        ? [{ key: "v", want: {}, inline: { items: [] } }]
        : [
            await contentNeed(ctx, "v", version, {
              items: { from, limit: args.limit, maxBytes: ITEMS_PAGE_BYTES },
            }),
          ],
  };
}
export async function documentVersions(
  ctx: QueryCtx,
  args: DocumentScope & { documentId: string; kind?: string; cursor: string | null; limit: number },
  keyHash?: string,
): Promise<ContentPlan<VersionsData>> {
  const { doc } = await loadDocument(ctx, args, args.documentId, keyHash);
  if (
    !Number.isSafeInteger(args.limit) ||
    args.limit < 1 ||
    args.limit > 20 ||
    (args.kind && !["event", "event-summary"].includes(args.kind))
  )
    return deny("INVALID_REQUEST");
  // A CT-e's full events are stored as `transport-event` (#560), and a national NFS-e's as
  // `service-invoice-event` (ADR 0018); the `event` filter brings them.
  const kind =
    args.kind !== "event"
      ? args.kind
      : doc.model === "57" || doc.model === "67"
        ? "transport-event"
        : doc.model === "nfse"
          ? "service-invoice-event"
          : args.kind;
  const binding = `${doc._id}:${args.kind ?? "*"}`;
  const cursor = decodeBoundCursor(args.cursor, binding);
  const query = kind
    ? ctx.db
        .query("documentVersions")
        .withIndex("by_documentId_kind_publishedAt", (q) =>
          q.eq("documentId", doc._id).eq("kind", kind).gt("publishedAt", 0),
        )
    : ctx.db
        .query("documentVersions")
        .withIndex("by_documentId_publishedAt", (q) =>
          q.eq("documentId", doc._id).gt("publishedAt", 0),
        );
  const batch = await query
    .order("desc")
    .paginate({ cursor, numItems: args.limit, maximumRowsRead: 20, maximumBytesRead: 500_000 })
    .catch((error: unknown) => handleCursorError(cursor, error));
  return {
    renderer: "versions",
    data: {
      page: await Promise.all(batch.page.map((version) => versionInfo(ctx, version))),
      nextCursor: nextBoundCursor(binding, batch),
    },
    needs: await Promise.all(
      batch.page.map((version, index) => contentNeed(ctx, `v${index}`, version, { result: true })),
    ),
  };
}
export const rebuild = mutation({
  args: { ...companyScopeFields, documentId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { doc } = await loadDocument(ctx, args, args.documentId);
    const { company } = await memberAccess(ctx, { ...args, task: importTask }, true);
    refuseArchived(company);
    await limitOrganizationAction(ctx, "documents-rebuild", args.organizationId, 10);
    await requestProjection(ctx, doc._id, true);
    return null;
  },
});
/** Whether `check` admits the person: the refusals of access and of an archived company answer no. */
async function admits(check: () => Promise<unknown>) {
  try {
    await check();
    return true;
  } catch (error) {
    if (
      error instanceof ConvexError &&
      ["NOT_FOUND", "SCOPE_DENIED", "COMPANY_ARCHIVED"].includes(error.data?.code)
    )
      return false;
    throw error;
  }
}
/**
 * Whether the deployment serves this environment for reading the company's documents, by the rule
 * of every read here (`environmentServed`). The console asks it instead of joining the releases
 * itself, which left out the issuance (#1131). It answers about the environment only: the role is
 * checked by each read.
 */
export const served = query({
  args: companyScopeFields,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { membership } = await requireMembership(ctx, args.organizationId, {
      archived: "allowed",
    });
    const access = await findCompany(ctx, membership, args.companyId);
    if (!access) return deny("NOT_FOUND");
    return environmentServed(ctx, access.company, args.environment, readTask.scope);
  },
});
export const canProcess = query({
  args: companyScopeFields,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    // Without a key, `documentAccess` answers the member it checked (#570).
    const read = await documentAccess(ctx, args);
    return admits(async () => {
      const access = await memberAccess(ctx, { ...args, task: importTask }, true, read?.member);
      refuseArchived(access.company);
    });
  },
});
/**
 * The original a reprocessing rereads and the task it runs under, after the access check. A person
 * reprocesses a captured original as `capturedReprocessTask` (#962), whose purpose a production
 * capture serves, released or withdrawn; an imported one, and anything a key asks, keeps the
 * import's scope, which production never opens on the site.
 */
async function reprocessTarget(
  ctx: QueryCtx,
  args: DocumentScope & { documentId: string },
  keyHash?: string,
) {
  const { version } = await loadDocument(ctx, args, args.documentId, keyHash);
  const selected = (await ctx.db.get("documentArtifacts", version.artifactId))!;
  const artifact = selected.parentArtifactId
    ? (await ctx.db.get("documentArtifacts", selected.parentArtifactId))!
    : selected;
  const task =
    !keyHash && artifact.source === "distribution-xml" ? capturedReprocessTask : reprocessTask;
  if (keyHash) {
    if (!args.projectId) return deny("NOT_FOUND");
    await keyAccess(ctx, keyHash, { ...args, projectId: args.projectId, task: importTask });
  } else await memberAccess(ctx, { ...args, task }, true);
  return { artifact, task };
}
export async function reprocessDocument(
  ctx: MutationCtx,
  args: DocumentScope & { projectId: Id<"projects">; documentId: string; key: string },
  keyHash?: string,
): Promise<{ operationId: Id<"operations">; reused: boolean }> {
  const target = await reprocessTarget(ctx, args, keyHash);
  const { artifact } = target;
  let { task } = target;
  if (!keyHash) {
    // A person's key names one request whatever task it got: if the published original changed
    // source between two attempts (a captured summary replaced by the imported XML), the retry
    // finds the first reservation instead of opening a second operation.
    const other = task === capturedReprocessTask ? reprocessTask : capturedReprocessTask;
    const earlier = await ctx.db
      .query("idempotencyRecords")
      .withIndex("by_organizationId_and_projectId_and_name_and_key", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("projectId", args.projectId)
          .eq("name", other.name)
          .eq("key", args.key),
      )
      .unique();
    if (earlier) task = other;
  }
  const result = await ctx.runMutation(internal.operations.reserve, {
    organizationId: args.organizationId,
    companyId: args.companyId,
    projectId: args.projectId,
    environment: args.environment,
    key: args.key,
    ...(keyHash ? { keyHash } : {}),
    task,
    // The ID exactly as the caller sent it (ADR 0009, §6): a repetition after a rehydration with
    // the ID of before keeps the hash of before. Without a rehydration it is `doc._id`.
    idempotencyRequest: JSON.stringify({ documentId: args.documentId }),
    request: JSON.stringify({ artifactId: artifact._id, processorVersion: PROCESSOR_VERSION }),
  });
  if (!result.reused && artifact.fileId && artifact.projectId === args.projectId) {
    await moveFileOperation(ctx, artifact.fileId, result.operationId);
    // Reprocessing a note of an NFS-e batch rereads the batch: until it succeeds again, the file
    // is no longer an accepted batch (`lib/unclassifiedArtifacts.ts`).
    await syncNfseBatch(ctx, artifact._id);
  }
  return result;
}
/**
 * Console reprocessing: the operation and its idempotency key belong to the console project.
 * `reprocessDocument` checks the access for the document's own task.
 */
export const reprocess = mutation({
  args: { ...companyScopeFields, documentId: v.string(), key: v.string() },
  returns: v.object({ operationId: v.id("operations"), reused: v.boolean() }),
  handler: async (ctx, args) => {
    const { membership } = await requireMembership(ctx, args.organizationId);
    return reprocessDocument(ctx, {
      ...args,
      projectId: await ensureConsoleProject(ctx, membership),
    });
  },
});
/** Whether `reprocess` would take a new request of this person for this document. */
export const canReprocess = query({
  args: { ...companyScopeFields, documentId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    return admits(async () => {
      await reprocessTarget(ctx, args);
      refuseArchived((await ctx.db.get("companies", args.companyId))!);
    });
  },
});
export const unclassifiedValue = v.object({
  id: v.string(),
  ...originalIdField,
  name: v.string(),
  sha256: v.string(),
  importedAt: v.number(),
  size: v.number(),
  code: v.string(),
  originalAvailable: v.boolean(),
});
export const fileValue = v.object({
  id: v.string(),
  ...originalIdField,
  name: v.string(),
  sha256: v.string(),
  size: v.number(),
  source: v.union(
    v.literal("imported-xml"),
    v.literal("distribution-xml"),
    v.literal("issued-xml"),
  ),
  importedAt: v.number(),
  originalAvailable: v.boolean(),
});
export async function documentFiles(
  ctx: QueryCtx,
  args: DocumentScope & { documentId: string; cursor: string | null; limit: number },
  keyHash?: string,
) {
  const { doc } = await loadDocument(ctx, args, args.documentId, keyHash);
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 20)
    return deny("INVALID_PAGINATION");
  const binding = `${args.organizationId}:${args.companyId}:${args.projectId}:${args.environment}:${doc._id}:files`;
  const cursor = decodeBoundCursor(args.cursor, binding);
  const batch = await ctx.db
    .query("documentArtifacts")
    .withIndex("by_companyId_environment_documentId_importedAt", (q) =>
      q
        .eq("companyId", args.companyId)
        .eq("environment", args.environment)
        .eq("documentId", doc._id),
    )
    .order("desc")
    .paginate({ cursor, numItems: args.limit, maximumRowsRead: 20, maximumBytesRead: 200_000 })
    .catch((error: unknown) => handleCursorError(cursor, error));
  return {
    page: await Promise.all(
      batch.page.map(async (artifact) => {
        const file = artifact.fileId ? await ctx.db.get("importFiles", artifact.fileId) : null;
        return {
          id: String(artifact._id),
          ...originalId(artifact),
          name:
            file?.name ??
            (artifact.parentArtifactId
              ? "Lote original de NFS-e.xml"
              : "Documento da distribuição.xml"),
          sha256: artifact.sha256,
          size: artifact.size,
          source: artifact.source,
          importedAt: artifact.importedAt,
          originalAvailable: await originalAvailable(ctx, artifact),
        };
      }),
    ),
    nextCursor: nextBoundCursor(binding, batch),
  };
}
export const files = query({
  args: {
    ...companyScopeFields,
    documentId: v.string(),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
  },
  returns: v.object({ page: v.array(fileValue), nextCursor: v.union(v.string(), v.null()) }),
  handler: (ctx, args) => documentFiles(ctx, args),
});
export async function unclassifiedArtifacts(
  ctx: QueryCtx,
  args: DocumentScope & { cursor: string | null; limit: number },
  keyHash?: string,
) {
  await documentAccess(ctx, args, keyHash);
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 20)
    return deny("INVALID_PAGINATION");
  // `nfseBatch`: a cursor of the index read before #44 is refused, never resumed on this one.
  const binding = `${args.companyId}:${args.environment}:unclassified:nfseBatch`;
  const cursor = decodeBoundCursor(args.cursor, binding);
  const batch = await ctx.db
    .query("documentArtifacts")
    .withIndex("by_companyId_environment_documentId_nfseBatch_importedAt", (q) =>
      q
        .eq("companyId", args.companyId)
        .eq("environment", args.environment)
        .eq("documentId", undefined)
        .eq("nfseBatch", undefined),
    )
    .order("desc")
    .paginate({ cursor, numItems: args.limit, maximumRowsRead: 20, maximumBytesRead: 200_000 })
    .catch((error: unknown) => handleCursorError(cursor, error));
  const page = await Promise.all(
    batch.page.map(async (artifact) => {
      const { file, op, version, listed } = await unclassifiedOrigin(ctx, artifact);
      // The index already leaves the batches out; a batch not yet marked stays out of the page.
      if (!listed) return null;
      return {
        id: String(artifact._id),
        ...originalId(artifact),
        name: file?.name ?? "Envelope da distribuição.xml",
        sha256: artifact.sha256,
        importedAt: artifact.importedAt,
        size: artifact.size,
        code:
          version?.state === "complete" && op?.state === "succeeded"
            ? version.code
            : (op?.code ?? op?.state ?? "PROCESSING_PENDING"),
        originalAvailable: await originalAvailable(ctx, artifact),
      };
    }),
  );
  return {
    page: page.filter((entry) => entry !== null),
    nextCursor: nextBoundCursor(binding, batch),
  };
}
/** At most this many files without a document are counted; above it the console says "20+". */
const UNCLASSIFIED_COUNTED = 20;
/**
 * Console: how many files of the company and environment were kept without a recognized
 * document, for the notice of the documents list, which points to them in the import page.
 * Counted up to `UNCLASSIFIED_COUNTED`, with the same index range `unclassified` lists; `more`
 * says there are others; `latestAt`, when the newest of them arrived, lets the console show its
 * notice again after the person closed it. The same access as the list.
 *
 * It runs on every console page, so it reads only the index: at most 21 artifacts and nothing
 * they point to, and it reruns only when an artifact enters or leaves that range (#44).
 */
export const unclassifiedCount = query({
  args: companyScopeFields,
  returns: v.object({
    count: v.number(),
    more: v.boolean(),
    latestAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    await documentAccess(ctx, args);
    const rows = await ctx.db
      .query("documentArtifacts")
      .withIndex("by_companyId_environment_documentId_nfseBatch_importedAt", (q) =>
        q
          .eq("companyId", args.companyId)
          .eq("environment", args.environment)
          .eq("documentId", undefined)
          .eq("nfseBatch", undefined),
      )
      .order("desc")
      .take(UNCLASSIFIED_COUNTED + 1);
    return {
      count: Math.min(rows.length, UNCLASSIFIED_COUNTED),
      more: rows.length > UNCLASSIFIED_COUNTED,
      // Newest first: the first row is the latest arrival.
      latestAt: rows[0]?.importedAt ?? null,
    };
  },
});
export const unclassified = query({
  args: { ...companyScopeFields, cursor: v.union(v.string(), v.null()), limit: v.number() },
  returns: v.object({
    page: v.array(unclassifiedValue),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: (ctx, args) => unclassifiedArtifacts(ctx, args),
});
