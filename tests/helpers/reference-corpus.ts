import { canonicalEntries } from "../../platform/convex/lib/referenceDataset";
import { sha256Hex } from "../../platform/convex/lib/sha256";
import {
  referenceCodeLength,
  type ReferenceDataset,
  type ReferenceDetails,
  type ReferenceEntry,
  type ReferenceManifest,
} from "../../packages/contracts/src/references";

const flag = (on: boolean) => (on ? 1 : 0) as 0 | 1;
/** Synthetic codes: 99… for the long codes, and short ones that keep their digit count. */
function syntheticCode(dataset: ReferenceDataset, i: number) {
  if (dataset === "cst-ibs-cbs") return String(900 + i);
  // Five classifications for each of the first five synthetic CSTs, so the CST prefixes the code.
  if (dataset === "cclasstrib")
    return `${900 + Math.floor(i / 5)}${String(i % 5).padStart(3, "0")}`;
  if (dataset === "ccredpres") return String(70 + i);
  return String(99 * 10 ** (referenceCodeLength[dataset] - 2) + i);
}
function syntheticDetails(dataset: ReferenceDataset, i: number): ReferenceDetails | undefined {
  if (dataset === "cfop")
    return {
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
    };
  if (dataset === "cst-ibs-cbs")
    return {
      kind: "cst-ibs-cbs",
      ind_gIBSCBS: flag(i % 2 === 0),
      ind_gIBSCBSMono: flag(i === 3),
      ind_gRed: flag(i === 1),
      ind_gDif: 0,
      ind_gTransfCred: 0,
      ind_gCredPresIBSZFM: 0,
      ind_gAjusteCompet: 0,
      ind_RedutorBC: flag(i === 2),
    };
  if (dataset === "cclasstrib")
    return {
      kind: "cclasstrib",
      cst: String(900 + Math.floor(i / 5)),
      note: i === 1 ? null : `Descrição inventada da classificação ${i}`,
      legalBasis: i === 1 ? null : `Art. ${100 + i}`,
      link: i === 1 ? null : `https://example.invalid/lei#art${100 + i}`,
      rateType: i % 2 ? "Fixa" : "Padrão",
      pRedIBS: ["0", "60", "100", "33.5", "12.345678"][i % 5]!,
      pRedCBS: ["0", "60", "100", "40", "12.345678"][i % 5]!,
      ind_gTribRegular: flag(i === 2),
      ind_gCredPresOper: 0,
      ind_gMonoPadrao: 0,
      ind_gMonoReten: 0,
      ind_gMonoRet: 0,
      ind_gpBioDiferenca: 0,
      ind_gEstornoCred: flag(i === 4),
      tpRBSN: i % 6,
      tpDoacao: i % 3,
      annex: i === 3 ? "1" : null,
      updatedOn: "2026-09-01",
      indNFeABI: 0,
      indNFe: 1,
      indNFCe: flag(i % 2 === 0),
      indCTe: 0,
      indCTeOS: 0,
      indBPe: 0,
      indBPeTA: 0,
      indBPeTM: 0,
      indNF3e: 0,
      indNFSe: flag(i % 3 === 0),
      indNFSeVia: 0,
      indNFCom: 0,
      indNFAg: 0,
      indNFGas: 0,
      indDERE: 0,
      indDIR: 0,
      indDUIMP: 0,
    };
  if (dataset === "ccredpres")
    return {
      kind: "ccredpres",
      apropriaViaNF: flag(i % 2 === 0),
      apropriaViaEvento: flag(i % 2 === 1),
      indDeduzCredPres: i === 2 ? 1 : null,
      ind_gCBSCredPres: 1,
      ind_gIBSCredPres: i === 1 ? null : 1,
      aliquotaCBS: "Alíquota fixa",
      pAliqCredPresCBS: i === 1 ? null : "7",
      pAliqCredPresCBSText: i === 1 ? "pAliqInventada" : null,
      aliquotaIBS: "Alíquota fixa",
      pAliqCredPresIBS: "7.5",
      pAliqCredPresIBSText: null,
      pRedTransicaoIBS: i === 2 ? "Redução inventada:\nI - 9/10" : null,
      cClassTribNota: i === 2 ? "900002" : "Com incidência inventada",
      dIniVigCBS: "2025-01-01",
      dFimVigCBS: i === 0 ? "2025-12-31" : null,
      dIniVigIBS: i === 3 ? null : "2025-01-01",
      dFimVigIBS: i === 0 ? "2025-12-31" : null,
      indDecPag: flag(i === 1),
      indNFe: 1,
      indNFCe: 0,
      indCTe: 0,
      indNFSe: 0,
    };
  return undefined;
}
/** The CST and cClassTrib corpora share a synthetic source, as one sheet gives both tables. */
const rtcSource = "5ea2a1d0c1b0c6a2b1f3d2e4c5a6b7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6e";

/**
 * Synthetic-only rows: no official payload or implied legal classification. A cClassTrib corpus
 * names the CST version `parentVersion` (by default, its own version) of the synthetic source.
 */
export async function referenceCorpus(
  dataset: ReferenceDataset = "ncm",
  version = "synthetic-v1",
  parentVersion = version,
) {
  const entries: ReferenceEntry[] = Array.from({ length: 25 }, (_, i) => {
    const details = syntheticDetails(dataset, i);
    return {
      code: syntheticCode(dataset, i),
      description: `Árvore de teste ${String(i).padStart(2, "0")}`,
      state: dataset === "municipalities" ? "SP" : null,
      validFrom: "2025-01-01",
      validTo: i === 0 ? "2025-12-31" : null,
      ...(details ? { details } : {}),
    };
  });
  const hash = await sha256Hex(canonicalEntries(entries));
  const manifest: ReferenceManifest = {
    dataset,
    version,
    source: "Corpus sintético Freecorps",
    sourceUrl: "https://example.invalid/references",
    sourceVersion: version,
    retrievedAt: "2026-09-22T00:00:00Z",
    asOf: "2026-09-22",
    coverage: "intervals",
    sourceSha256: dataset === "cst-ibs-cbs" || dataset === "cclasstrib" ? rtcSource : hash,
    contentSha256: hash,
    count: entries.length,
    termsUrl: "https://example.invalid/synthetic-terms",
    redistribution: "synthetic",
    terms:
      "Dados inventados para testes, sem correspondência fiscal. Reprodução permitida para os testes do projeto.",
    ...(dataset === "cclasstrib"
      ? { parent: { dataset: "cst-ibs-cbs" as const, version: parentVersion } }
      : {}),
  };
  return { manifest, entries };
}
