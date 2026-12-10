import { canonicalEntries, sha256 } from "../../platform/convex/lib/referenceDataset";
import {
  referenceCodeLength,
  type ReferenceDataset,
  type ReferenceEntry,
  type ReferenceManifest,
} from "../../packages/contracts/src/references";

/** Synthetic-only rows: no official payload or implied legal classification. */
export async function referenceCorpus(dataset: ReferenceDataset = "ncm", version = "synthetic-v1") {
  const entries: ReferenceEntry[] = Array.from({ length: 25 }, (_, i) => ({
    code: String(99 * 10 ** (referenceCodeLength[dataset] - 2) + i),
    description: `Árvore de teste ${String(i).padStart(2, "0")}`,
    state: dataset === "municipalities" ? "SP" : null,
    validFrom: "2025-01-01",
    validTo: i === 0 ? "2025-12-31" : null,
    ...(dataset === "cfop"
      ? {
          details: {
            kind: "cfop" as const,
            note: i === 1 ? null : `Nota inventada ${i}`,
            indNFe: 1 as const,
            indComunica: 0 as const,
            indTransp: 0 as const,
            indDevol: (i % 2) as 0 | 1,
            indRetor: 0 as const,
            indAnula: 0 as const,
            indRemes: 0 as const,
            indComb: (i % 3) as 0 | 1 | 2,
            indExcIBSCBS: (i === 2 ? 1 : 0) as 0 | 1,
          },
        }
      : {}),
  }));
  const hash = await sha256(canonicalEntries(entries));
  const manifest: ReferenceManifest = {
    dataset,
    version,
    source: "Corpus sintético Freecorps",
    sourceUrl: "https://example.invalid/references",
    sourceVersion: version,
    retrievedAt: "2026-09-22T00:00:00Z",
    asOf: "2026-09-22",
    coverage: "intervals",
    sourceSha256: hash,
    contentSha256: hash,
    count: entries.length,
    termsUrl: "https://example.invalid/synthetic-terms",
    redistribution: "synthetic",
    terms:
      "Dados inventados para testes, sem correspondência fiscal. Reprodução permitida para os testes do projeto.",
  };
  return { manifest, entries };
}
