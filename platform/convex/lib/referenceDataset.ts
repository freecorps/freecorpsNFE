import {
  referenceCodeLength,
  referenceDetailsByDataset,
  referenceEntry,
  referenceManifest,
  type ReferenceDetails,
  type ReferenceEntry,
  type ReferenceManifest,
} from "../../../packages/contracts/src/references";

export async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** `details` in the order its schema declares, so the hash ignores the source's key order. */
function canonicalDetails(details: ReferenceDetails) {
  const keys = Object.keys(referenceDetailsByDataset[details.kind].shape);
  const values: Record<string, unknown> = details;
  return Object.fromEntries(keys.map((key) => [key, values[key]]));
}
/**
 * Stable field order is part of the import contract, independent of source JSON formatting.
 * `details` enters only when present, so municipalities and NCM keep the hashes they had.
 */
export function canonicalEntries(rows: ReferenceEntry[]) {
  return JSON.stringify(
    rows.map((r) => ({
      code: r.code,
      description: r.description,
      state: r.state,
      validFrom: r.validFrom,
      validTo: r.validTo,
      ...(r.details ? { details: canonicalDetails(r.details) } : {}),
    })),
  );
}
const inverted = (from: string | null, to: string | null) => !!from && !!to && to < from;
/** Rules the row schema cannot see alone: the dataset decides the columns and the relations. */
function invalidDetails(dataset: ReferenceManifest["dataset"], row: ReferenceEntry) {
  const details = row.details;
  if (!(dataset in referenceDetailsByDataset)) return details !== undefined;
  if (details?.kind !== dataset) return true;
  if (details.kind === "cclasstrib") return !row.code.startsWith(details.cst);
  if (details.kind === "ccredpres")
    return (
      inverted(details.dIniVigCBS, details.dFimVigCBS) ||
      inverted(details.dIniVigIBS, details.dFimVigIBS)
    );
  return false;
}
export function validateEntries(manifest: ReferenceManifest, input: unknown): ReferenceEntry[] {
  const rows = referenceEntry.array().max(30000).parse(input);
  if (rows.length !== manifest.count) throw new Error("REFERENCE_COUNT_MISMATCH");
  // Only cClassTrib declares a parent table, and it always does.
  if ((manifest.dataset === "cclasstrib") !== (manifest.parent !== undefined))
    throw new Error("INVALID_REFERENCE_PARENT");
  let previous = "";
  for (const row of rows) {
    if (
      row.code <= previous ||
      row.code.length !== referenceCodeLength[manifest.dataset] ||
      inverted(row.validFrom, row.validTo) ||
      (manifest.coverage === "intervals" && !row.validFrom) ||
      (manifest.dataset === "municipalities" && !row.state) ||
      (manifest.dataset !== "municipalities" && row.state !== null) ||
      invalidDetails(manifest.dataset, row)
    )
      throw new Error("INVALID_REFERENCE_ENTRY");
    previous = row.code;
  }
  return rows;
}
export async function parseReferencePayload(payload: string) {
  if (new TextEncoder().encode(payload).byteLength > 8_000_000)
    throw new Error("REFERENCE_TOO_LARGE");
  const raw: unknown = JSON.parse(payload);
  if (!raw || typeof raw !== "object" || !("manifest" in raw) || !("entries" in raw))
    throw new Error("INVALID_REFERENCE_PAYLOAD");
  const manifest = referenceManifest.parse(raw.manifest);
  const entries = validateEntries(manifest, raw.entries);
  if ((await sha256(canonicalEntries(entries))) !== manifest.contentSha256)
    throw new Error("REFERENCE_HASH_MISMATCH");
  return { manifest, entries };
}
