// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA
import { z } from "zod";

export const referenceDataset = z.enum([
  "municipalities",
  "ncm",
  "cfop",
  "cst-ibs-cbs",
  "cclasstrib",
  "ccredpres",
]);
export const referenceVersion = z
  .string()
  .max(100)
  .regex(/^[a-zA-Z0-9._-]{1,100}$/);
export const referenceDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const time = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
  });
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const manifestFields = {
  dataset: referenceDataset,
  version: referenceVersion,
  source: z.string().min(1).max(200),
  sourceUrl: z.url().refine((s) => s.startsWith("https://")),
  sourceVersion: z.string().min(1).max(200),
  retrievedAt: z.iso.datetime(),
  asOf: referenceDate,
  coverage: z.enum(["snapshot", "intervals"]),
  sourceSha256: hash,
  contentSha256: hash,
  count: z.number().int().min(1).max(30000),
  termsUrl: z.url().refine((s) => s.startsWith("https://")),
  redistribution: z.enum(["synthetic", "review-required", "permitted-with-attribution"]),
  terms: z.string().min(1).max(2000),
};
/**
 * The CST table a cClassTrib version belongs to: both come from the same sheet of IT 2025.002,
 * so the import requires that CST version, with the same source bytes, to hold every CST used.
 */
export const referenceParent = z.strictObject({
  dataset: z.literal("cst-ibs-cbs"),
  version: referenceVersion,
});
export const referenceManifest = z.strictObject({
  ...manifestFields,
  parent: referenceParent.optional(),
});
/** Code length of each dataset: IBGE municipality, NCM item, CFOP and the RTC tables. */
export const referenceCodeLength = {
  municipalities: 7,
  ncm: 8,
  cfop: 4,
  "cst-ibs-cbs": 3,
  cclasstrib: 6,
  ccredpres: 2,
} as const;
const flag = z.union([z.literal(0), z.literal(1)]);
/**
 * Percentage as exact decimal text, as the sheet declares it ("60" is 60%), from 0 to 100 with
 * at most six decimal places. Never a float: the collector converts the cell without rounding
 * beyond what the spreadsheet itself stores.
 */
export const referencePercent = z
  .string()
  .regex(/^(?:100(?:\.0{1,6})?|(?:0|[1-9]\d?)(?:\.\d{1,6})?)$/);
const note = z.string().trim().min(1).max(4000).nullable();
/**
 * Columns of the CFOP table (IT 2023.002) beyond code, title and validity. The indicators keep the
 * values of the official sheet; `indComb` also has 2. They describe the code, not the operation.
 */
export const cfopDetails = z.strictObject({
  kind: z.literal("cfop"),
  note,
  indNFe: flag,
  indComunica: flag,
  indTransp: flag,
  indDevol: flag,
  indRetor: flag,
  indAnula: flag,
  indRemes: flag,
  indComb: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  indExcIBSCBS: flag,
});
export type CfopDetails = z.infer<typeof cfopDetails>;
/** CST of IBS and CBS (IT 2025.002): the groups each situation requires (1) or forbids (0). */
export const cstIbsCbsDetails = z.strictObject({
  kind: z.literal("cst-ibs-cbs"),
  ind_gIBSCBS: flag,
  ind_gIBSCBSMono: flag,
  ind_gRed: flag,
  ind_gDif: flag,
  ind_gTransfCred: flag,
  ind_gCredPresIBSZFM: flag,
  ind_gAjusteCompet: flag,
  ind_RedutorBC: flag,
});
export type CstIbsCbsDetails = z.infer<typeof cstIbsCbsDetails>;
/**
 * cClassTrib (IT 2025.002): the CST it belongs to, the description, the article of LC 214/2025
 * and its link, the rate type, the reduction percentages and the indicators of the sheet. The
 * transcriptions of the law and of the regulations stay in the source.
 */
export const cClassTribDetails = z.strictObject({
  kind: z.literal("cclasstrib"),
  cst: z.string().regex(/^\d{3}$/),
  note,
  legalBasis: z.string().trim().min(1).max(200).nullable(),
  link: z
    .url()
    .max(500)
    .refine((s) => s.startsWith("https://"))
    .nullable(),
  rateType: z.string().trim().min(1).max(100),
  pRedIBS: referencePercent,
  pRedCBS: referencePercent,
  ind_gTribRegular: flag,
  ind_gCredPresOper: flag,
  ind_gMonoPadrao: flag,
  ind_gMonoReten: flag,
  ind_gMonoRet: flag,
  ind_gpBioDiferenca: flag,
  ind_gEstornoCred: flag,
  tpRBSN: z.number().int().min(0).max(9),
  tpDoacao: z.number().int().min(0).max(9),
  annex: z.string().trim().min(1).max(20).nullable(),
  updatedOn: referenceDate.nullable(),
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
export type CClassTribDetails = z.infer<typeof cClassTribDetails>;
const sheetText = (max: number) => z.string().trim().min(1).max(max).nullable();
/**
 * cCredPres (IT 2025.002). CBS and IBS have their own validity and rate; a rate the sheet gives
 * as a number is `pAliqCredPres*` (percentage), one it gives as a rule or formula stays as text
 * in `pAliqCredPres*Text`. `cClassTribNota` is the referenced classification as written: a code
 * or a phrase such as "Com incidência de CBS".
 */
export const cCredPresDetails = z.strictObject({
  kind: z.literal("ccredpres"),
  apropriaViaNF: flag,
  apropriaViaEvento: flag,
  indDeduzCredPres: flag.nullable(),
  ind_gCBSCredPres: flag.nullable(),
  ind_gIBSCredPres: flag.nullable(),
  aliquotaCBS: sheetText(200),
  pAliqCredPresCBS: referencePercent.nullable(),
  pAliqCredPresCBSText: sheetText(1000),
  aliquotaIBS: sheetText(200),
  pAliqCredPresIBS: referencePercent.nullable(),
  pAliqCredPresIBSText: sheetText(1000),
  pRedTransicaoIBS: sheetText(1000),
  cClassTribNota: sheetText(200),
  dIniVigCBS: referenceDate.nullable(),
  dFimVigCBS: referenceDate.nullable(),
  dIniVigIBS: referenceDate.nullable(),
  dFimVigIBS: referenceDate.nullable(),
  indDecPag: flag,
  indNFe: flag,
  indNFCe: flag,
  indCTe: flag,
  indNFSe: flag,
});
export type CCredPresDetails = z.infer<typeof cCredPresDetails>;
/** The `details` schema of each dataset that has one, by `kind` (equal to the dataset). */
export const referenceDetailsByDataset = {
  cfop: cfopDetails,
  "cst-ibs-cbs": cstIbsCbsDetails,
  cclasstrib: cClassTribDetails,
  ccredpres: cCredPresDetails,
} as const;
export const referenceDetails = z.discriminatedUnion("kind", [
  cfopDetails,
  cstIbsCbsDetails,
  cClassTribDetails,
  cCredPresDetails,
]);
export type ReferenceDetails = z.infer<typeof referenceDetails>;
export const referenceEntry = z.strictObject({
  code: z.string().regex(/^\d{2,8}$/),
  description: z.string().trim().min(1).max(2000),
  state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  validFrom: referenceDate.nullable(),
  validTo: referenceDate.nullable(),
  /** Present only in datasets whose source has more columns: CFOP and the RTC tables. */
  details: referenceDetails.optional(),
});
export const referenceStatus = z.enum(["valid", "out_of_validity", "validity_unknown"]);
export const referenceItem = referenceEntry.extend({ status: referenceStatus });
export const referencePage = z.strictObject({
  manifest: referenceManifest,
  date: referenceDate,
  page: z.array(referenceItem),
  nextCursor: z.string().nullable(),
});
export const referenceLookup = z.strictObject({
  manifest: referenceManifest,
  date: referenceDate,
  status: z.enum(["valid", "out_of_validity", "validity_unknown", "not_found"]),
  entry: referenceEntry.nullable(),
});
const referenceLookupStatus = z.enum(["valid", "out_of_validity", "validity_unknown", "not_found"]);
/**
 * Each route answers with its own table: municipalities and NCM keep the shape they were
 * published with (seven or eight digits, no `details`), and every other table always carries its
 * columns. `referencePage` and `referenceLookup` above stay the union the backend returns.
 */
function tableReference<M extends z.ZodType, S extends z.core.$ZodShape>(
  manifest: M,
  entry: z.ZodObject<S, z.core.$strict>,
) {
  return {
    page: z.strictObject({
      manifest,
      date: referenceDate,
      page: z.array(entry.extend({ status: referenceStatus })),
      nextCursor: z.string().nullable(),
    }),
    lookup: z.strictObject({
      manifest,
      date: referenceDate,
      status: referenceLookupStatus,
      entry: entry.nullable(),
    }),
  };
}
const baseEntry = referenceEntry.omit({ details: true });
function detailedReference<D extends keyof typeof referenceDetailsByDataset>(dataset: D) {
  return tableReference(
    z.strictObject({ ...manifestFields, dataset: z.literal(dataset) }),
    baseEntry.extend({
      code: z.string().regex(new RegExp(`^\\d{${referenceCodeLength[dataset]}}$`)),
      details: referenceDetailsByDataset[dataset],
    }),
  );
}
export const municipalityNcmReference = tableReference(
  z.strictObject({ ...manifestFields, dataset: z.enum(["municipalities", "ncm"]) }),
  baseEntry.extend({ code: z.string().regex(/^\d{7,8}$/) }),
);
export const cfopReference = detailedReference("cfop");
export const cstIbsCbsReference = detailedReference("cst-ibs-cbs");
export const cCredPresReference = detailedReference("ccredpres");
/** A cClassTrib answer always names the CST version it was imported against. */
export const cClassTribReference = tableReference(
  z.strictObject({
    ...manifestFields,
    dataset: z.literal("cclasstrib"),
    parent: referenceParent,
  }),
  baseEntry.extend({ code: z.string().regex(/^\d{6}$/), details: cClassTribDetails }),
);
export type ReferenceManifest = z.infer<typeof referenceManifest>;
export type ReferenceEntry = z.infer<typeof referenceEntry>;
export type ReferenceDataset = z.infer<typeof referenceDataset>;
export const referenceCursor = z.strictObject({
  version: referenceVersion,
  dataset: referenceDataset,
  date: referenceDate,
  q: z.string().max(100),
  after: z.string().max(2100),
});
export type ReferenceCursor = z.infer<typeof referenceCursor>;
export const municipalitySource = z.array(
  z.object({
    id: z.number().int(),
    nome: z.string(),
    microrregiao: z
      .object({ mesorregiao: z.object({ UF: z.object({ sigla: z.string() }) }) })
      .nullable(),
    "regiao-imediata": z.object({
      "regiao-intermediaria": z.object({ UF: z.object({ sigla: z.string() }) }),
    }),
  }),
);
export const ncmSource = z.object({
  Data_Ultima_Atualizacao_NCM: z.string(),
  Nomenclaturas: z.array(
    z.object({
      Codigo: z.string(),
      Descricao: z.string(),
      Data_Inicio: z.string(),
      Data_Fim: z.string(),
    }),
  ),
});

/** Unknown dates stay unknown. A snapshot only establishes presence on its reference date. */
export function referenceValidity(
  entry: ReferenceEntry,
  manifest: ReferenceManifest,
  date: string,
) {
  if ((entry.validFrom && date < entry.validFrom) || (entry.validTo && date > entry.validTo))
    return "out_of_validity" as const;
  if (manifest.coverage === "snapshot")
    return date === manifest.asOf ? ("valid" as const) : ("validity_unknown" as const);
  return entry.validFrom ? ("valid" as const) : ("validity_unknown" as const);
}
export function referenceSearch(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}
