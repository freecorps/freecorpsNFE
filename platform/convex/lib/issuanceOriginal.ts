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

/** The preserved XML of an issuance of one kind; the cancellation event is one per cancellation. */
export async function artifactOf(
  ctx: QueryCtx,
  issuanceId: Id<"issuances">,
  kind: Doc<"issuanceArtifacts">["kind"],
  cancellationId?: Id<"issuanceCancellations">,
) {
  const rows = await ctx.db
    .query("issuanceArtifacts")
    .withIndex("by_issuanceId_and_kind", (q) => q.eq("issuanceId", issuanceId).eq("kind", kind))
    .take(20);
  return rows.find((row) => row.cancellationId === cancellationId) ?? null;
}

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
