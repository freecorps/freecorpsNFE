import { insertFiscal, patchFiscal, deleteFiscal } from "./capacityCore";
import { restoreListings } from "./listingCount";
import {
  projectCompanyRole,
  projectDocumentPayload,
  type PublicDocumentSummary,
  type DocumentModel,
  type PublicDocumentVersion,
} from "@freecorps/contracts";
import { accessKeyNumber } from "@freecorps/fiscal-core";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { keyAccess, memberAccess } from "./operationAccess";
import { currentRow } from "./coldArchiveCurrent";
import { originalId } from "./coldArchiveOrigin";
import { deny } from "./organizationAccess";
import { ConvexError } from "convex/values";
import { originalAvailable } from "./documentOriginalRead";

/** `projectId` comes from the API key's project; the console reads the company without one. */
export type DocumentScope = {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  projectId?: Id<"projects">;
  environment: "sandbox" | "production";
};
export const readTask = {
  name: "documents.read",
  scope: "documents:read",
  workload: "import",
} as const;
/** Keys read under their project's grant; people read the company (`memberAccess`). */
export async function documentAccess(ctx: QueryCtx, scope: DocumentScope, keyHash?: string) {
  if (keyHash) {
    if (!scope.projectId) return deny("NOT_FOUND");
    await keyAccess(ctx, keyHash, { ...scope, projectId: scope.projectId, task: readTask });
    return null;
  }
  return memberAccess(ctx, { ...scope, task: readTask }, false);
}
export async function loadDocument(
  ctx: QueryCtx,
  scope: DocumentScope,
  value: string,
  keyHash?: string,
) {
  await documentAccess(ctx, scope, keyHash);
  return loadScopedDocument(ctx, scope, value);
}
/**
 * Caller authorizes the page once; every persisted document still proves its own scope. An ID the
 * document had before a rehydration resolves through the organization's ID map (ADR 0009, §6).
 */
export async function loadScopedDocument(ctx: QueryCtx, scope: DocumentScope, value: string) {
  const doc = await currentRow(ctx, scope.organizationId, "fiscalDocuments", value);
  return loadScopedRow(ctx, scope, doc);
}
/** A busca por chave e o índice de resumos já entregam a linha na mesma transação. */
export async function loadScopedRow(
  ctx: QueryCtx,
  scope: DocumentScope,
  doc: Doc<"fiscalDocuments"> | null,
) {
  if (
    !doc ||
    doc.organizationId !== scope.organizationId ||
    doc.companyId !== scope.companyId ||
    doc.environment !== scope.environment ||
    !doc.publishedVersionId
  )
    return deny("NOT_FOUND");
  const version = await ctx.db.get("documentVersions", doc.publishedVersionId);
  const op = version ? await ctx.db.get("operations", version.operationId) : null;
  if (!version || version.state !== "complete" || op?.state !== "succeeded")
    return deny("NOT_FOUND");
  return { doc, version };
}
/** The public payload of a version, from its stored `result` text (inline or from the blob). */
export function payloadOf(result: string) {
  const stored = JSON.parse(result) as { document: unknown };
  return projectDocumentPayload(stored.document);
}
/** Inline only: callers that still read `result` from the row (before B6 moves them). */
export function payload(version: Doc<"documentVersions">) {
  if (version.result === undefined)
    throw new ConvexError({ code: "DOCUMENT_CONTENT_CORRUPT", reason: "inline content" });
  return payloadOf(version.result);
}
/**
 * The listing of a document. B4 writes the version's `card` with these same fields when it
 * stores the blob, so a listing never needs the content; a version without a card yet (no blob)
 * reads them from the inline `result`.
 */
export function summary(
  doc: Doc<"fiscalDocuments">,
  version: Doc<"documentVersions">,
): PublicDocumentSummary {
  const card = version.card ?? cardOf(doc, version);
  return {
    id: String(doc._id),
    ...originalId(doc),
    model: doc.model,
    key: doc.fiscalKey,
    kind: card.kind,
    importedAt: doc.createdAt,
    issuedAt: card.issuedAt,
    number: card.number,
    issuer: card.issuer,
    total: card.total,
    completeness:
      card.kind === "invoice" || card.kind === "service-invoice" || card.kind === "transport"
        ? ("full-xml" as const)
        : card.kind === "summary"
          ? ("summary" as const)
          : ("event-only" as const),
    source: card.source,
    // Only a national NFS-e has the field (ADR 0018, §5): every other envelope keeps its shape.
    ...(card.companyRole ? { companyRole: card.companyRole } : {}),
    fiscalStatus:
      doc.projectionState === "ready"
        ? (doc.fiscalSituation?.reportedStatus ?? "unknown")
        : "unknown",
    ...cancellationUnreadOf(doc),
    projectionState: doc.projectionState ?? ("pending" as const),
    versionId: String(version._id),
    resourceVersion: doc.publicVersion ?? 0,
    processing: "complete" as const,
  };
}
/**
 * The cancellation the authority confirmed on the issuance while its event is still unread (#1056).
 * The situation comes only from preserved XML, so it may still say `authorized`; once the event is
 * read, it says `cancelled` and this field leaves. Only on such an NFS-e: no other envelope changes.
 */
export const cancellationUnreadOf = (
  doc: Pick<Doc<"fiscalDocuments">, "cancellationUnread" | "fiscalSituation">,
) =>
  doc.cancellationUnread && doc.fiscalSituation?.reportedStatus !== "cancelled"
    ? { cancellationUnread: true as const }
    : {};
export type DocumentCard = Pick<
  PublicDocumentSummary,
  "kind" | "issuedAt" | "number" | "issuer" | "total" | "source" | "companyRole"
> & { cancellation?: boolean };
/**
 * Whether a published version of the model has a DANFE (#402). The console ticket and the download
 * both ask here, and a model added to `documentModels` fails to compile until it answers.
 */
export const modelHasDanfe: Record<DocumentModel, boolean> = {
  "55": true,
  // The DANFE NFC-e is another layout; the generator refuses it (#540).
  "65": false,
  // The DACTE stays out of the CT-e import (#560, ADR 0015, decision 4).
  "57": false,
  "67": false,
  nfse: false,
};
/** nCT of positions 26 to 34 of a CT-e key, for a document known only by its events (#560). */
function cteNumber(key: string) {
  const digits = key.slice(25, 34);
  return /^[0-9]{9}$/.test(digits) && digits !== "000000000" ? digits.replace(/^0+/, "") : null;
}
/** The number a summary or an event reads from the key (#462); the NFS-e key carries none. */
const numberFromKey: Record<DocumentModel, (key: string) => string | null> = {
  "55": (key) => accessKeyNumber(key)?.number ?? null,
  // Only full notes arrive as model 65, and they carry nNF; no summary or event reads its key.
  "65": () => null,
  "57": cteNumber,
  "67": cteNumber,
  nfse: () => null,
};
/** The card of a version from its inline `result`, as the writer (B4) stores it. */
export function cardOf(
  doc: Doc<"fiscalDocuments">,
  version: Doc<"documentVersions">,
): DocumentCard {
  const data = payload(version);
  if (data.kind === "transport" || data.kind === "transport-event")
    return {
      kind: data.kind,
      issuedAt: data.kind === "transport" ? data.issuedAt : null,
      number: data.kind === "transport" ? data.number : numberFromKey[doc.model](doc.fiscalKey),
      issuer: data.kind === "transport" ? data.issuer.name : null,
      total: data.kind === "transport" ? data.values.total : null,
      source: sourceOf(version),
    };
  return {
    kind: data.kind,
    issuedAt:
      data.kind === "invoice" || data.kind === "summary" || data.kind === "service-invoice"
        ? data.issuedAt
        : null,
    // A summary or an event names its NF-e only by the key; the number comes from it (#462).
    number:
      data.kind === "invoice" || data.kind === "service-invoice"
        ? data.number
        : numberFromKey[doc.model](doc.fiscalKey),
    issuer:
      data.kind === "invoice" || data.kind === "summary" || data.kind === "service-invoice"
        ? data.issuer.name
        : null,
    total:
      data.kind === "invoice" || data.kind === "summary" || data.kind === "service-invoice"
        ? data.total
        : null,
    source: sourceOf(version),
    ...companyRoleOf(version),
    // Always present on an event card written since B5. One without it, written before, is read
    // inline instead, and the cleanup keeps its inline copy (`clearInlineContent`). The 07/12/2026
    // reading found none left; the data shows it, not the code.
    ...(data.kind === "event" ? { cancellation: Boolean(data.cancellation && data.receipt) } : {}),
  };
}
/** The company's role a national NFS-e version stores beside its document, when it has one. */
function companyRoleOf(version: Doc<"documentVersions">) {
  const role = projectCompanyRole(
    (JSON.parse(version.result!) as { companyRole?: unknown }).companyRole,
  );
  return role ? { companyRole: role } : {};
}
function sourceOf(version: Doc<"documentVersions">) {
  return (
    (
      JSON.parse(version.result!) as {
        metadata?: { source?: "imported-xml" | "distribution-xml" | "issued-xml" };
      }
    ).metadata?.source ?? "imported-xml"
  );
}
export async function versionInfo(
  ctx: QueryCtx,
  version: Doc<"documentVersions">,
): Promise<PublicDocumentVersion> {
  const artifact = (await ctx.db.get("documentArtifacts", version.artifactId))!;
  return {
    id: String(version._id),
    ...originalId(version),
    operationId: String(version.operationId),
    artifactId: String(artifact._id),
    sha256: artifact.sha256,
    source: artifact.source,
    importedAt: artifact.importedAt,
    publishedAt: version.publishedAt ?? version.completedAt!,
    parserVersion: version.parserVersion,
    normalizerVersion: version.normalizerVersion,
    processorVersion: version.processorVersion,
    schema: version.schema,
    code: version.code,
    kind: version.kind,
    itemCount: version.itemCount,
    originalAvailable: await originalAvailable(ctx, artifact),
  };
}
/**
 * The four listings of a document (situation or `*`, source or `*`), written only where they
 * changed: a listing whose filter, company, environment and date stay is kept as it is, so a
 * projection that changes nothing touches neither the table, the count of the list nor the
 * document.
 */
export async function updateListings(ctx: MutationCtx, doc: Doc<"fiscalDocuments">) {
  const rows = await ctx.db
    .query("documentListings")
    .withIndex("by_documentId", (q) => q.eq("documentId", doc._id))
    .take(5);
  const status =
    doc.projectionState === "ready"
      ? (doc.fiscalSituation?.reportedStatus ?? "unknown")
      : "unknown";
  const version = doc.publishedVersionId
    ? await ctx.db.get("documentVersions", doc.publishedVersionId)
    : null;
  const artifact = version ? await ctx.db.get("documentArtifacts", version.artifactId) : null;
  const source = artifact?.source ?? "imported-xml";
  const wanted = new Set([`*:*`, `*:${source}`, `${status}:*`, `${status}:${source}`]);
  const kept: Doc<"documentListings">[] = [];
  let duplicateRemoved = false;
  for (const row of rows) {
    const current =
      row.companyId === doc.companyId &&
      row.environment === doc.environment &&
      row.date === doc.createdAt;
    if (current && wanted.has(row.filterKey)) {
      wanted.delete(row.filterKey);
      kept.push(row);
    } else {
      // A duplicate of a kept row shares its entry in the count, which this delete removes.
      if (current && kept.some((other) => other.filterKey === row.filterKey))
        duplicateRemoved = true;
      await deleteFiscal(ctx, "documentListings", row._id);
    }
  }
  if (duplicateRemoved) await restoreListings(ctx, kept);
  for (const filterKey of wanted)
    await insertFiscal(ctx, "documentListings", {
      documentId: doc._id,
      companyId: doc.companyId,
      environment: doc.environment,
      filterKey,
      date: doc.createdAt,
    });
  // `listedAt` is when the document first entered the lists, the moment the Início counts the
  // month by: set once, never rewritten by a later projection (#572).
  if (doc.listedAt === undefined)
    await patchFiscal(ctx, "fiscalDocuments", doc._id, { listedAt: Date.now() });
}

/** The published version of a document, or `versionId` of the same document when given. */
export async function resolveDocumentVersion(
  ctx: QueryCtx,
  args: DocumentScope & { documentId: string; versionId?: string },
  keyHash?: string,
) {
  const { doc, version: current } = await loadDocument(ctx, args, args.documentId, keyHash);
  if (!args.versionId || (args.versionId === current._id && current.documentId === doc._id))
    return { doc, version: current };
  const candidate = await currentRow(ctx, args.organizationId, "documentVersions", args.versionId);
  const op = candidate ? await ctx.db.get("operations", candidate.operationId) : null;
  if (
    !candidate ||
    candidate.documentId !== doc._id ||
    candidate.state !== "complete" ||
    op?.state !== "succeeded"
  )
    return deny("NOT_FOUND");
  return { doc, version: candidate };
}
