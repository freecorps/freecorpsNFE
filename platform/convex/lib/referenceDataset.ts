import {
  referenceCodeLength,
  referenceEntry,
  referenceManifest,
  type ReferenceEntry,
  type ReferenceManifest,
} from "../../../packages/contracts/src/references";

export async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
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
      ...(r.details
        ? {
            details: {
              kind: r.details.kind,
              note: r.details.note,
              indNFe: r.details.indNFe,
              indComunica: r.details.indComunica,
              indTransp: r.details.indTransp,
              indDevol: r.details.indDevol,
              indRetor: r.details.indRetor,
              indAnula: r.details.indAnula,
              indRemes: r.details.indRemes,
              indComb: r.details.indComb,
              indExcIBSCBS: r.details.indExcIBSCBS,
            },
          }
        : {}),
    })),
  );
}
export function validateEntries(manifest: ReferenceManifest, input: unknown): ReferenceEntry[] {
  const rows = referenceEntry.array().max(30000).parse(input);
  if (rows.length !== manifest.count) throw new Error("REFERENCE_COUNT_MISMATCH");
  let previous = "";
  for (const row of rows) {
    if (
      row.code <= previous ||
      row.code.length !== referenceCodeLength[manifest.dataset] ||
      (row.validFrom && row.validTo && row.validTo < row.validFrom) ||
      (manifest.coverage === "intervals" && !row.validFrom) ||
      (manifest.dataset === "municipalities" && !row.state) ||
      (manifest.dataset !== "municipalities" && row.state !== null) ||
      (manifest.dataset === "cfop") !== (row.details !== undefined)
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
