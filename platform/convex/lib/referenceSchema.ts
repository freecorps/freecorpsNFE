import { defineTable } from "convex/server";
import { v, type Validator } from "convex/values";

export const dataset = v.union(
  v.literal("municipalities"),
  v.literal("ncm"),
  v.literal("cfop"),
  v.literal("cst-ibs-cbs"),
  v.literal("cclasstrib"),
  v.literal("ccredpres"),
);
const flag = v.union(v.literal(0), v.literal(1));
const nullable = <T extends Validator<unknown, "required", string>>(value: T) =>
  v.union(value, v.null());
const text = nullable(v.string());
/** Mirrors `cfopDetails` of the public contract. */
const cfopDetails = v.object({
  kind: v.literal("cfop"),
  note: text,
  indNFe: flag,
  indComunica: flag,
  indTransp: flag,
  indDevol: flag,
  indRetor: flag,
  indAnula: flag,
  indRemes: flag,
  indComb: v.union(v.literal(0), v.literal(1), v.literal(2)),
  indExcIBSCBS: flag,
});
/** Mirrors `cstIbsCbsDetails`. */
const cstIbsCbsDetails = v.object({
  kind: v.literal("cst-ibs-cbs"),
  ind_gIBSCBS: flag,
  ind_gIBSCBSMono: flag,
  ind_gRed: flag,
  ind_gDif: flag,
  ind_gTransfCred: flag,
  ind_gCredPresIBSZFM: flag,
  ind_gAjusteCompet: flag,
  ind_RedutorBC: flag,
});
/** Mirrors `cClassTribDetails`; percentages are decimal text. */
const cClassTribDetails = v.object({
  kind: v.literal("cclasstrib"),
  cst: v.string(),
  note: text,
  legalBasis: text,
  link: text,
  rateType: v.string(),
  pRedIBS: v.string(),
  pRedCBS: v.string(),
  ind_gTribRegular: flag,
  ind_gCredPresOper: flag,
  ind_gMonoPadrao: flag,
  ind_gMonoReten: flag,
  ind_gMonoRet: flag,
  ind_gpBioDiferenca: flag,
  ind_gEstornoCred: flag,
  tpRBSN: v.number(),
  tpDoacao: v.number(),
  annex: text,
  updatedOn: text,
  indNFeABI: flag,
  indNFe: flag,
  indNFCe: flag,
  indCTe: flag,
  indCTeOS: flag,
  indBPe: flag,
  indBPeTA: flag,
  indBPeTM: flag,
  indNF3e: flag,
  indNFSe: flag,
  indNFSeVia: flag,
  indNFCom: flag,
  indNFAg: flag,
  indNFGas: flag,
  indDERE: flag,
  indDIR: flag,
  indDUIMP: flag,
});
/** Mirrors `cCredPresDetails`. */
const cCredPresDetails = v.object({
  kind: v.literal("ccredpres"),
  apropriaViaNF: flag,
  apropriaViaEvento: flag,
  indDeduzCredPres: nullable(flag),
  ind_gCBSCredPres: nullable(flag),
  ind_gIBSCredPres: nullable(flag),
  aliquotaCBS: text,
  pAliqCredPresCBS: text,
  pAliqCredPresCBSText: text,
  aliquotaIBS: text,
  pAliqCredPresIBS: text,
  pAliqCredPresIBSText: text,
  pRedTransicaoIBS: text,
  cClassTribNota: text,
  dIniVigCBS: text,
  dFimVigCBS: text,
  dIniVigIBS: text,
  dFimVigIBS: text,
  indDecPag: flag,
  indNFe: flag,
  indNFCe: flag,
  indCTe: flag,
  indNFSe: flag,
});
export const entryFields = {
  code: v.string(),
  description: v.string(),
  state: v.union(v.string(), v.null()),
  validFrom: v.union(v.string(), v.null()),
  validTo: v.union(v.string(), v.null()),
  details: v.optional(v.union(cfopDetails, cstIbsCbsDetails, cClassTribDetails, cCredPresDetails)),
};
const status = [
  v.literal("valid"),
  v.literal("out_of_validity"),
  v.literal("validity_unknown"),
] as const;
/** Mirrors `referenceManifest` of the public contract, so reads return the object itself. */
const manifest = v.object({
  dataset,
  version: v.string(),
  source: v.string(),
  sourceUrl: v.string(),
  sourceVersion: v.string(),
  retrievedAt: v.string(),
  asOf: v.string(),
  coverage: v.union(v.literal("snapshot"), v.literal("intervals")),
  parent: v.optional(v.object({ dataset: v.literal("cst-ibs-cbs"), version: v.string() })),
  sourceSha256: v.string(),
  contentSha256: v.string(),
  count: v.number(),
  termsUrl: v.string(),
  redistribution: v.union(
    v.literal("synthetic"),
    v.literal("review-required"),
    v.literal("permitted-with-attribution"),
  ),
  terms: v.string(),
});
/** A search returns a page; a lookup by `code` returns the entry (`referencePage`/`referenceLookup`). */
export const referenceResult = v.union(
  v.object({
    manifest,
    date: v.string(),
    page: v.array(v.object({ ...entryFields, status: v.union(...status) })),
    nextCursor: v.union(v.string(), v.null()),
  }),
  v.object({
    manifest,
    date: v.string(),
    status: v.union(...status, v.literal("not_found")),
    entry: v.union(v.object(entryFields), v.null()),
  }),
);
/** The console's answer: also the table with no complete version published yet. */
export const consoleReferenceResult = v.union(
  ...referenceResult.members,
  v.object({ unavailable: v.literal(true), dataset, date: v.string() }),
);
export const referenceTables = {
  referenceVersions: defineTable({
    storageId: v.optional(v.id("_storage")),
    dataset,
    version: v.string(),
    manifest: v.string(),
    count: v.number(),
    imported: v.number(),
    lastCode: v.string(),
    state: v.union(v.literal("candidate"), v.literal("ready")),
    publishedAt: v.union(v.number(), v.null()),
    createdAt: v.number(),
  })
    .index("by_dataset_and_version", ["dataset", "version"])
    .index("by_storageId", ["storageId"]),
  referenceEntries: defineTable({
    versionId: v.id("referenceVersions"),
    ...entryFields,
    nameKey: v.string(),
  })
    .index("by_versionId_and_code", ["versionId", "code"])
    .index("by_versionId_and_nameKey", ["versionId", "nameKey"]),
  referenceActive: defineTable({
    dataset,
    versionId: v.id("referenceVersions"),
    generation: v.number(),
  }).index("by_dataset", ["dataset"]),
  referenceAudit: defineTable({
    dataset,
    versionId: v.id("referenceVersions"),
    previousVersionId: v.union(v.id("referenceVersions"), v.null()),
    generation: v.number(),
    reason: v.string(),
    createdAt: v.number(),
  }),
};
