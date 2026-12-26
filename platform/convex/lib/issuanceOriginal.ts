import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { originalSource } from "./documentValues";
import { insertOriginal } from "./originalStore";

/** A document the capture created for a note the site issued, and the originals to read (#1346). */
export const capturedNote = v.object({
  documentId: v.id("fiscalDocuments"),
  accessKey: v.string(),
  dpsId: v.string(),
  originals: v.array(
    v.object({ artifactId: v.id("documentArtifacts"), source: v.union(originalSource, v.null()) }),
  ),
});
export type CapturedNote = Infer<typeof capturedNote>;

/**
 * The preserved XML of an issuance of one kind; those of a cancellation are one per request, read
 * by the request itself: earlier rejected ones never hide it (#1350).
 */
export async function artifactOf(
  ctx: QueryCtx,
  issuanceId: Id<"issuances">,
  kind: Doc<"issuanceArtifacts">["kind"],
  cancellationId?: Id<"issuanceCancellations">,
) {
  return ctx.db
    .query("issuanceArtifacts")
    .withIndex("by_issuanceId_and_kind_and_cancellationId", (q) =>
      q.eq("issuanceId", issuanceId).eq("kind", kind).eq("cancellationId", cancellationId),
    )
    .first();
}

/** The order the views list files in: by kind, each kind as the rows came (newest first). */
export const byKind = (a: { kind: string }, b: { kind: string }) =>
  a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;

/**
 * Makes an XML the issuance preserved an original of its document (`issued-xml`), sharing the
 * artifact's file: `storageHolders` keeps it while either row holds it (ADR 0018, §5).
 */
export function insertIssuedOriginal(
  ctx: MutationCtx,
  issuance: Doc<"issuances">,
  documentId: Id<"fiscalDocuments">,
  xml: Doc<"issuanceArtifacts">,
  importedAt: number,
) {
  return insertOriginal(ctx, {
    organizationId: issuance.organizationId,
    projectId: issuance.projectId,
    companyId: issuance.companyId,
    environment: issuance.environment,
    documentId,
    source: "issued-xml",
    storageId: xml.storageId,
    sha256: xml.sha256,
    size: xml.size,
    // The DPS `tpAmb` the transport implies: only real production is 1. The worker refuses an
    // XML that declares another one.
    tpAmb: issuance.transport === "producao" ? "1" : "2",
    importedAt,
  });
}
