import { releaseCapacity, releaseStoredFile } from "./capacityCore";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { keyAccess, humanAccess } from "./operationAccess";
import { resumeDenial } from "./operationCore";
import { completeImport } from "./webhookOutbox";
import { deny, requireUser, type Proven } from "./organizationAccess";
import { importResult, importTask, MAX_IMPORT_FILES, UPLOAD_TTL } from "./importValues";
import { importFileOutcome, needsAttention } from "./importOutcome";
import { releaseUsage } from "./usageCore";
import { chainStopped } from "./chainGuard";
import { originalId } from "./coldArchiveOrigin";
import { ConvexError, type Infer } from "convex/values";
import { contentNeed, type ContentPlan } from "./documentContentPlan";
import { renderInline, type ImportSummaryData } from "./documentRender";

/**
 * Usage key of the provisional note an import file holds in Production under a plan with `notes`
 * (ADR 0010, decision 10), from its admission until its processing ends or it expires. The note
 * keys of documents are their ids, so the prefix never collides with one.
 */
export const pendingNoteKey = (fileId: Id<"importFiles">) => `import:${fileId}`;
/**
 * The file left the pending notes: it expired, or its processing ended, publishing the real notes
 * in the same transaction or none. A file that never held one, or already gave it back, is a no-op.
 */
export const releasePendingNote = (
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  fileId: Id<"importFiles">,
) => releaseUsage(ctx, organizationId, "documents", pendingNoteKey(fileId));
/**
 * Usage key of the new notes an NFS-e batch held from its staging until its processing ended
 * (#649), one per operation. The ABRASF import is retired and nothing reserves under it anymore;
 * the release stays so an operation staged before the retirement still ends its hold.
 */
export const batchNotesKey = (operationId: Id<"operations">) => `import-batch:${operationId}`;
/** The operation ended, publishing the batch's real notes in the same transaction or none. */
export const releaseBatchNotes = (
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  operationId: Id<"operations">,
) => releaseUsage(ctx, organizationId, "documents", batchNotesKey(operationId));

export async function importAccess(
  ctx: QueryCtx,
  batch: Doc<"imports">,
  keyHash?: string,
  write = true,
  proven?: Proven,
) {
  const scope = { ...batch, task: importTask };
  if (keyHash) await keyAccess(ctx, keyHash, scope);
  else await humanAccess(ctx, scope, write, proven);
}
/**
 * A file and its batch, for a key or, without one, the caller's session. The session is checked
 * before the record is read: after it, UNAUTHENTICATED would confirm that the id exists (#1190).
 */
export async function getFile(
  ctx: QueryCtx,
  fileId: Id<"importFiles">,
  keyHash?: string,
  write = true,
) {
  const proven = keyHash ? undefined : { user: await requireUser(ctx) };
  const file = await ctx.db.get("importFiles", fileId);
  const batch = file ? await ctx.db.get("imports", file.importId) : null;
  if (!file || !batch) return deny("NOT_FOUND");
  await importAccess(ctx, batch, keyHash, write, proven);
  return { file, batch };
}
function batchFiles(ctx: QueryCtx, batch: Doc<"imports">) {
  return ctx.db
    .query("importFiles")
    .withIndex("by_importId", (q) => q.eq("importId", batch._id))
    .take(MAX_IMPORT_FILES);
}
/**
 * A file's current operation and, when that operation succeeded with a complete version, the
 * version it published. State and result code come from here for both the summary and the
 * console's recent list; the published entries are read only by `importSummary`.
 */
async function fileOutcome(ctx: QueryCtx, file: Doc<"importFiles">) {
  const operationId = file.processingOperationId ?? file.operationId;
  const op = operationId ? await ctx.db.get("operations", operationId) : null;
  const version =
    op?.state === "succeeded"
      ? await ctx.db
          .query("documentVersions")
          .withIndex("by_operationId_entryIndex", (q) =>
            q.eq("operationId", op._id).eq("entryIndex", undefined),
          )
          .unique()
      : null;
  const visible = version?.state === "complete" ? version : null;
  return {
    op,
    visible,
    state: op?.state ?? file.state,
    code: visible ? visible.code : (op?.code ?? null),
  };
}
/** Result code an import operation records in its response when it publishes (`published`). */
function responseCode(response: string | undefined) {
  try {
    const code: unknown = response ? JSON.parse(response).code : undefined;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}
/**
 * Current state and result code of one file, the input of `importFileOutcome`, for the Início
 * (#507). It follows the file's current operation (`processingOperationId`, moved by a
 * reprocessing), so a newer result replaces an older refusal there as in the import screen. A
 * succeeded operation carries the published code in its response, the same code its version
 * has; reading the version, which holds the whole result (up to 128 KB), would not fit a query
 * over 1,000 files. Every import operation has written `code` in its response since the first
 * import commit (1c69202), so the version read below is not expected; it stays for safety.
 */
export async function importFileState(ctx: QueryCtx, file: Doc<"importFiles">) {
  const operationId = file.processingOperationId ?? file.operationId;
  const op = operationId ? await ctx.db.get("operations", operationId) : null;
  if (op?.state !== "succeeded") return { state: op?.state ?? file.state, code: op?.code ?? null };
  const code = responseCode(op.response);
  if (code !== null) return { state: op.state, code };
  const { state, code: stored } = await fileOutcome(ctx, file);
  return { state, code: stored };
}
/** The only writer of a file's new current operation: the refusal of the earlier one goes with it. */
export async function moveFileOperation(
  ctx: MutationCtx,
  fileId: Id<"importFiles">,
  operationId: Id<"operations">,
) {
  await ctx.db.patch("importFiles", fileId, {
    processingOperationId: operationId,
    refused: undefined,
    refusedAt: undefined,
  });
}
/**
 * Marks the file whose current operation just published `code`, when that code is a refusal, so
 * the bell finds it without reading the operation (#1015). An accepted XML writes nothing.
 */
export async function markRefusal(
  ctx: MutationCtx,
  file: Doc<"importFiles">,
  operationId: Id<"operations">,
  code: string | null,
) {
  if ((file.processingOperationId ?? file.operationId) !== operationId) return;
  if (needsAttention(importFileOutcome({ state: "succeeded", code })))
    await ctx.db.patch("importFiles", file._id, { refused: true, refusedAt: Date.now() });
}
/** State and result code of each file of a batch, without its published documents. */
export async function importStates(ctx: QueryCtx, batch: Doc<"imports">) {
  return Promise.all(
    (await batchFiles(ctx, batch)).map(async (file) => {
      const { state, code } = await fileOutcome(ctx, file);
      return { state, code };
    }),
  );
}
/**
 * The summary of a batch answered in the query itself: without `includeResults`, nothing in it
 * is a version's content. With it, REST renders it in the query when the content is inline and
 * reads the plan through `documentContentNode.importRead` when a blob holds it (#640).
 */
export async function importSummary(
  ctx: QueryCtx,
  batch: Doc<"imports">,
  includeResults = true,
): Promise<Infer<typeof importResult>> {
  return renderInline(await importSummaryPlan(ctx, batch, includeResults));
}
/**
 * O Painel mostra o processador da mesma versão visível, sem relê-la nem carregar o resultado, e
 * só oferece retomar a operação pausada que `operations.control` aceitaria (#1519).
 */
export async function selectedImportSummary(ctx: QueryCtx, batch: Doc<"imports">) {
  const { plan, visible, operations } = await prepareSummary(ctx, batch, false);
  const resumable = await Promise.all(
    operations.map(async (op) => op?.state === "paused" && (await resumeDenial(ctx, op)) === null),
  );
  const summary = renderInline<Infer<typeof importResult>>(plan);
  return {
    ...summary,
    files: summary.files.map((file, index) => ({
      ...file,
      processorVersion: visible[index]?.processorVersion ?? null,
      resumable: resumable[index]!,
    })),
  };
}
/**
 * The summary of a batch as a content plan (ADR 0010, B5): each file's `result` comes from its
 * version's content (`f<index>`), and an entry's number from the version's card.
 */
export async function importSummaryPlan(
  ctx: QueryCtx,
  batch: Doc<"imports">,
  includeResults = true,
): Promise<ContentPlan<ImportSummaryData>> {
  return (await prepareSummary(ctx, batch, includeResults)).plan;
}
/** The number of a published entry of a batch, from its card or, without one, its `result`. */
function entryNumber(entry: Doc<"documentVersions">) {
  if (entry.card) return entry.card.number;
  if (entry.result === undefined)
    throw new ConvexError({ code: "DOCUMENT_CONTENT_CORRUPT", reason: "entry card" });
  return (JSON.parse(entry.result) as { document: { number: string } }).document.number;
}
/** A versão visível de cada arquivo serve ao plano de conteúdo e ao processador do Painel. */
async function prepareSummary(ctx: QueryCtx, batch: Doc<"imports">, includeResults: boolean) {
  const files = await batchFiles(ctx, batch);
  const versions: (Doc<"documentVersions"> | null)[] = [];
  const operations: (Doc<"operations"> | null)[] = [];
  const summary = {
    id: batch._id,
    ...originalId(batch),
    createdAt: batch.createdAt,
    files: await Promise.all(
      files.map(async (file, index) => {
        const { op, visible, state, code } = await fileOutcome(ctx, file);
        versions[index] = visible;
        operations[index] = op;
        // Uma versão com documento próprio não é o lote ABRASF que agrupa notas filhas.
        const entries =
          visible && !visible.documentId
            ? await ctx.db
                .query("documentVersions")
                .withIndex("by_parentVersionId", (q) => q.eq("parentVersionId", visible._id))
                .take(20)
            : [];
        return {
          documents: entries
            .filter(
              (entry) =>
                entry.state === "complete" && entry.publishedAt !== undefined && entry.documentId,
            )
            .map((entry) => ({
              documentId: String(entry.documentId),
              versionId: String(entry._id),
              number: entryNumber(entry),
              code: entry.code,
            })),
          id: file._id,
          ...originalId(file),
          name: file.name,
          size: file.size,
          sha256: file.sha256,
          state,
          operationId: op?._id ?? null,
          generation: op?.generation ?? 0,
          code,
          documentId: visible ? (visible.documentId ?? null) : null,
          versionId: visible ? visible._id : null,
          // `true`: the renderer takes it from the version's content (`importSummaryPlan`).
          result: visible && includeResults ? (true as const) : null,
        };
      }),
    ),
  };
  const needs = [];
  for (const [index, file] of summary.files.entries())
    if (file.result === true)
      needs.push(await contentNeed(ctx, `f${index}`, versions[index]!, { result: true }));
  const plan = { renderer: "importSummary", data: { summary }, needs };
  return { plan, visible: versions, operations };
}
/** Schedules the release of what the batch's files still reserve at `at` (`imports.expire`). */
export async function armImportExpiry(ctx: MutationCtx, importId: Id<"imports">, at: number) {
  const expireJobId = await ctx.scheduler.runAt(at, internal.imports.expire, { importId });
  await ctx.db.patch("imports", importId, { expireJobId });
}
export async function expireFile(ctx: MutationCtx, file: Doc<"importFiles">) {
  if (file.state === "accepted" || file.state === "expired") return;
  const batch = (await ctx.db.get("imports", file.importId))!;
  await releaseUsage(ctx, batch.organizationId, "imports", String(file._id));
  await releaseUsage(ctx, batch.organizationId, "bytes", String(file._id));
  await releasePendingNote(ctx, batch.organizationId, file._id);
  await releaseCapacity(ctx, batch.organizationId, "filesBytes", `import:${file._id}`);
  if (file.storageId) {
    await ctx.storage.delete(file.storageId);
    await releaseStoredFile(ctx, batch.organizationId, file.storageId);
  }
  await ctx.db.patch("importFiles", file._id, {
    state: "expired",
    storageId: undefined,
    tokenHash: undefined,
    tokenExpiresAt: undefined,
  });
  await completeImport(ctx, file.importId);
}

/** One scheduled scanner owns a monotonically advancing storage window for this deployment. */
export async function requestCleanup(ctx: MutationCtx, until: number) {
  const state = await ctx.db
    .query("importMaintenance")
    .withIndex("by_key", (q) => q.eq("key", "storage-cleanup"))
    .unique();
  const nextAt = Date.now() + UPLOAD_TTL;
  // Cover a full minute once; admitted imports must not all write the same global row.
  // Rounding upward only extends the scanner's lifetime, never advances its safe cutoff.
  const requestedUntil = Math.ceil(until / 60_000) * 60_000;
  // A recorded `nextAt` whose run is gone (#679) no longer holds the chain: it is armed again.
  const stopped = state?.nextAt !== undefined && (await cleanupStopped(ctx, state));
  if (state?.nextAt !== undefined && state.requestedUntil >= requestedUntil && !stopped) return;
  if (state) {
    await ctx.db.patch("importMaintenance", state._id, {
      requestedUntil: Math.max(state.requestedUntil, requestedUntil),
      ...(!state.nextAt ? { nextAt } : {}),
    });
    if (stopped) await rearmCleanup(ctx, state);
    if (state.nextAt) return;
  } else
    await ctx.db.insert("importMaintenance", {
      key: "storage-cleanup",
      lastSweptAt: Date.now() - 1,
      requestedUntil,
      nextAt,
    });
  const scheduledId = await ctx.scheduler.runAt(nextAt, internal.importUpload.cleanup, {});
  const row = state ?? (await cleanupState(ctx));
  if (row) await ctx.db.patch("importMaintenance", row._id, { scheduledId });
}
export function cleanupState(ctx: QueryCtx) {
  return ctx.db
    .query("importMaintenance")
    .withIndex("by_key", (q) => q.eq("key", "storage-cleanup"))
    .unique();
}
/** Whether the cleanup chain has a `nextAt` long past and no run coming (#679). */
export function cleanupStopped(ctx: MutationCtx, state: Doc<"importMaintenance">) {
  return state.nextAt !== undefined && chainStopped(ctx, state.nextAt, state.scheduledId);
}
/**
 * Runs the stopped cleanup now. Its window (`lastSweptAt`, `cursor`) is where the last committed
 * run left it, so nothing is skipped; a duplicate run finds `nextAt` ahead and does nothing.
 */
export async function rearmCleanup(ctx: MutationCtx, state: Doc<"importMaintenance">) {
  const now = Date.now();
  const scheduledId = await ctx.scheduler.runAt(now, internal.importUpload.cleanup, {});
  await ctx.db.patch("importMaintenance", state._id, { nextAt: now, scheduledId });
  console.warn(
    JSON.stringify({ type: "chain_rearmed", chain: "upload_cleanup", target: state._id }),
  );
}
/**
 * `completeImport` in its own transaction, right after this one commits (#652). A file's
 * processing ends in a long transaction; reading the batch's files there made every ticket,
 * upload and confirmation of a sibling file restart it, until it ran out of retries. The check
 * still meets those writes, and the workers' writes to the operations it reads, but it is short,
 * so a conflict costs a cheap retry of the check alone. Two checks of one batch, from files that
 * ended together, finish it once: the second finds `completedAt`.
 */
export async function scheduleImportCompletion(ctx: MutationCtx, importId: Id<"imports">) {
  await ctx.scheduler.runAfter(0, internal.imports.complete, { importId });
}
