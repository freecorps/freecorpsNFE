import { z } from "zod";
export declare const referenceDataset: z.ZodEnum<{
    municipalities: "municipalities";
    ncm: "ncm";
    cfop: "cfop";
    "cst-ibs-cbs": "cst-ibs-cbs";
    cclasstrib: "cclasstrib";
    ccredpres: "ccredpres";
}>;
export declare const referenceVersion: z.ZodString;
export declare const referenceDate: z.ZodString;
/**
 * The CST table a cClassTrib version belongs to: both come from the same sheet of IT 2025.002,
 * so the import requires that CST version, with the same source bytes, to hold every CST used.
 */
export declare const referenceParent: z.ZodObject<{
    dataset: z.ZodLiteral<"cst-ibs-cbs">;
    version: z.ZodString;
}, z.core.$strict>;
export declare const referenceManifest: z.ZodObject<{
    parent: z.ZodOptional<z.ZodObject<{
        dataset: z.ZodLiteral<"cst-ibs-cbs">;
        version: z.ZodString;
    }, z.core.$strict>>;
    dataset: z.ZodEnum<{
        municipalities: "municipalities";
        ncm: "ncm";
        cfop: "cfop";
        "cst-ibs-cbs": "cst-ibs-cbs";
        cclasstrib: "cclasstrib";
        ccredpres: "ccredpres";
    }>;
    version: z.ZodString;
    source: z.ZodString;
    sourceUrl: z.ZodURL;
    sourceVersion: z.ZodString;
    retrievedAt: z.ZodISODateTime;
    asOf: z.ZodString;
    coverage: z.ZodEnum<{
        snapshot: "snapshot";
        intervals: "intervals";
    }>;
    sourceSha256: z.ZodString;
    contentSha256: z.ZodString;
    count: z.ZodNumber;
    termsUrl: z.ZodURL;
    redistribution: z.ZodEnum<{
        synthetic: "synthetic";
        "review-required": "review-required";
        "permitted-with-attribution": "permitted-with-attribution";
    }>;
    terms: z.ZodString;
}, z.core.$strict>;
/** Code length of each dataset: IBGE municipality, NCM item, CFOP and the RTC tables. */
export declare const referenceCodeLength: {
    readonly municipalities: 7;
    readonly ncm: 8;
    readonly cfop: 4;
    readonly "cst-ibs-cbs": 3;
    readonly cclasstrib: 6;
    readonly ccredpres: 2;
};
/**
 * Percentage as exact decimal text, as the sheet declares it ("60" is 60%), from 0 to 100 with
 * at most six decimal places. Never a float: the collector converts the cell without rounding
 * beyond what the spreadsheet itself stores.
 */
export declare const referencePercent: z.ZodString;
/**
 * Columns of the CFOP table (IT 2023.002) beyond code, title and validity. The indicators keep the
 * values of the official sheet; `indComb` also has 2. They describe the code, not the operation.
 */
export declare const cfopDetails: z.ZodObject<{
    kind: z.ZodLiteral<"cfop">;
    note: z.ZodNullable<z.ZodString>;
    indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
    indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>;
export type CfopDetails = z.infer<typeof cfopDetails>;
/** CST of IBS and CBS (IT 2025.002): the groups each situation requires (1) or forbids (0). */
export declare const cstIbsCbsDetails: z.ZodObject<{
    kind: z.ZodLiteral<"cst-ibs-cbs">;
    ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>;
export type CstIbsCbsDetails = z.infer<typeof cstIbsCbsDetails>;
/**
 * cClassTrib (IT 2025.002): the CST it belongs to, the description, the article of LC 214/2025
 * and its link, the rate type, the reduction percentages and the indicators of the sheet. The
 * transcriptions of the law and of the regulations stay in the source.
 */
export declare const cClassTribDetails: z.ZodObject<{
    kind: z.ZodLiteral<"cclasstrib">;
    cst: z.ZodString;
    note: z.ZodNullable<z.ZodString>;
    legalBasis: z.ZodNullable<z.ZodString>;
    link: z.ZodNullable<z.ZodURL>;
    rateType: z.ZodString;
    pRedIBS: z.ZodString;
    pRedCBS: z.ZodString;
    ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    tpRBSN: z.ZodNumber;
    tpDoacao: z.ZodNumber;
    annex: z.ZodNullable<z.ZodString>;
    updatedOn: z.ZodNullable<z.ZodString>;
    indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>;
export type CClassTribDetails = z.infer<typeof cClassTribDetails>;
/**
 * cCredPres (IT 2025.002). CBS and IBS have their own validity and rate; a rate the sheet gives
 * as a number is `pAliqCredPres*` (percentage), one it gives as a rule or formula stays as text
 * in `pAliqCredPres*Text`. `cClassTribNota` is the referenced classification as written: a code
 * or a phrase such as "Com incidência de CBS".
 */
export declare const cCredPresDetails: z.ZodObject<{
    kind: z.ZodLiteral<"ccredpres">;
    apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
    ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
    ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
    aliquotaCBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
    aliquotaIBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
    pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
    cClassTribNota: z.ZodNullable<z.ZodString>;
    dIniVigCBS: z.ZodNullable<z.ZodString>;
    dFimVigCBS: z.ZodNullable<z.ZodString>;
    dIniVigIBS: z.ZodNullable<z.ZodString>;
    dFimVigIBS: z.ZodNullable<z.ZodString>;
    indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>;
export type CCredPresDetails = z.infer<typeof cCredPresDetails>;
/** The `details` schema of each dataset that has one, by `kind` (equal to the dataset). */
export declare const referenceDetailsByDataset: {
    readonly cfop: z.ZodObject<{
        kind: z.ZodLiteral<"cfop">;
        note: z.ZodNullable<z.ZodString>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
        indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>;
    readonly "cst-ibs-cbs": z.ZodObject<{
        kind: z.ZodLiteral<"cst-ibs-cbs">;
        ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>;
    readonly cclasstrib: z.ZodObject<{
        kind: z.ZodLiteral<"cclasstrib">;
        cst: z.ZodString;
        note: z.ZodNullable<z.ZodString>;
        legalBasis: z.ZodNullable<z.ZodString>;
        link: z.ZodNullable<z.ZodURL>;
        rateType: z.ZodString;
        pRedIBS: z.ZodString;
        pRedCBS: z.ZodString;
        ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        tpRBSN: z.ZodNumber;
        tpDoacao: z.ZodNumber;
        annex: z.ZodNullable<z.ZodString>;
        updatedOn: z.ZodNullable<z.ZodString>;
        indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>;
    readonly ccredpres: z.ZodObject<{
        kind: z.ZodLiteral<"ccredpres">;
        apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        aliquotaCBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
        aliquotaIBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
        pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
        cClassTribNota: z.ZodNullable<z.ZodString>;
        dIniVigCBS: z.ZodNullable<z.ZodString>;
        dFimVigCBS: z.ZodNullable<z.ZodString>;
        dIniVigIBS: z.ZodNullable<z.ZodString>;
        dFimVigIBS: z.ZodNullable<z.ZodString>;
        indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>;
};
export declare const referenceDetails: z.ZodDiscriminatedUnion<[z.ZodObject<{
    kind: z.ZodLiteral<"cfop">;
    note: z.ZodNullable<z.ZodString>;
    indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
    indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>, z.ZodObject<{
    kind: z.ZodLiteral<"cst-ibs-cbs">;
    ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>, z.ZodObject<{
    kind: z.ZodLiteral<"cclasstrib">;
    cst: z.ZodString;
    note: z.ZodNullable<z.ZodString>;
    legalBasis: z.ZodNullable<z.ZodString>;
    link: z.ZodNullable<z.ZodURL>;
    rateType: z.ZodString;
    pRedIBS: z.ZodString;
    pRedCBS: z.ZodString;
    ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    tpRBSN: z.ZodNumber;
    tpDoacao: z.ZodNumber;
    annex: z.ZodNullable<z.ZodString>;
    updatedOn: z.ZodNullable<z.ZodString>;
    indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>, z.ZodObject<{
    kind: z.ZodLiteral<"ccredpres">;
    apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
    ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
    ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
    aliquotaCBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
    aliquotaIBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
    pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
    pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
    cClassTribNota: z.ZodNullable<z.ZodString>;
    dIniVigCBS: z.ZodNullable<z.ZodString>;
    dFimVigCBS: z.ZodNullable<z.ZodString>;
    dIniVigIBS: z.ZodNullable<z.ZodString>;
    dFimVigIBS: z.ZodNullable<z.ZodString>;
    indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
}, z.core.$strict>], "kind">;
export type ReferenceDetails = z.infer<typeof referenceDetails>;
export declare const referenceEntry: z.ZodObject<{
    code: z.ZodString;
    description: z.ZodString;
    state: z.ZodNullable<z.ZodString>;
    validFrom: z.ZodNullable<z.ZodString>;
    validTo: z.ZodNullable<z.ZodString>;
    details: z.ZodOptional<z.ZodDiscriminatedUnion<[z.ZodObject<{
        kind: z.ZodLiteral<"cfop">;
        note: z.ZodNullable<z.ZodString>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
        indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>, z.ZodObject<{
        kind: z.ZodLiteral<"cst-ibs-cbs">;
        ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>, z.ZodObject<{
        kind: z.ZodLiteral<"cclasstrib">;
        cst: z.ZodString;
        note: z.ZodNullable<z.ZodString>;
        legalBasis: z.ZodNullable<z.ZodString>;
        link: z.ZodNullable<z.ZodURL>;
        rateType: z.ZodString;
        pRedIBS: z.ZodString;
        pRedCBS: z.ZodString;
        ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        tpRBSN: z.ZodNumber;
        tpDoacao: z.ZodNumber;
        annex: z.ZodNullable<z.ZodString>;
        updatedOn: z.ZodNullable<z.ZodString>;
        indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>, z.ZodObject<{
        kind: z.ZodLiteral<"ccredpres">;
        apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        aliquotaCBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
        aliquotaIBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
        pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
        cClassTribNota: z.ZodNullable<z.ZodString>;
        dIniVigCBS: z.ZodNullable<z.ZodString>;
        dFimVigCBS: z.ZodNullable<z.ZodString>;
        dIniVigIBS: z.ZodNullable<z.ZodString>;
        dFimVigIBS: z.ZodNullable<z.ZodString>;
        indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>], "kind">>;
}, z.core.$strict>;
export declare const referenceStatus: z.ZodEnum<{
    valid: "valid";
    out_of_validity: "out_of_validity";
    validity_unknown: "validity_unknown";
}>;
export declare const referenceItem: z.ZodObject<{
    code: z.ZodString;
    description: z.ZodString;
    state: z.ZodNullable<z.ZodString>;
    validFrom: z.ZodNullable<z.ZodString>;
    validTo: z.ZodNullable<z.ZodString>;
    details: z.ZodOptional<z.ZodDiscriminatedUnion<[z.ZodObject<{
        kind: z.ZodLiteral<"cfop">;
        note: z.ZodNullable<z.ZodString>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
        indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>, z.ZodObject<{
        kind: z.ZodLiteral<"cst-ibs-cbs">;
        ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>, z.ZodObject<{
        kind: z.ZodLiteral<"cclasstrib">;
        cst: z.ZodString;
        note: z.ZodNullable<z.ZodString>;
        legalBasis: z.ZodNullable<z.ZodString>;
        link: z.ZodNullable<z.ZodURL>;
        rateType: z.ZodString;
        pRedIBS: z.ZodString;
        pRedCBS: z.ZodString;
        ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        tpRBSN: z.ZodNumber;
        tpDoacao: z.ZodNumber;
        annex: z.ZodNullable<z.ZodString>;
        updatedOn: z.ZodNullable<z.ZodString>;
        indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>, z.ZodObject<{
        kind: z.ZodLiteral<"ccredpres">;
        apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
        aliquotaCBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
        aliquotaIBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
        pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
        pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
        cClassTribNota: z.ZodNullable<z.ZodString>;
        dIniVigCBS: z.ZodNullable<z.ZodString>;
        dFimVigCBS: z.ZodNullable<z.ZodString>;
        dIniVigIBS: z.ZodNullable<z.ZodString>;
        dFimVigIBS: z.ZodNullable<z.ZodString>;
        indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
    }, z.core.$strict>], "kind">>;
    status: z.ZodEnum<{
        valid: "valid";
        out_of_validity: "out_of_validity";
        validity_unknown: "validity_unknown";
    }>;
}, z.core.$strict>;
export declare const referencePage: z.ZodObject<{
    manifest: z.ZodObject<{
        parent: z.ZodOptional<z.ZodObject<{
            dataset: z.ZodLiteral<"cst-ibs-cbs">;
            version: z.ZodString;
        }, z.core.$strict>>;
        dataset: z.ZodEnum<{
            municipalities: "municipalities";
            ncm: "ncm";
            cfop: "cfop";
            "cst-ibs-cbs": "cst-ibs-cbs";
            cclasstrib: "cclasstrib";
            ccredpres: "ccredpres";
        }>;
        version: z.ZodString;
        source: z.ZodString;
        sourceUrl: z.ZodURL;
        sourceVersion: z.ZodString;
        retrievedAt: z.ZodISODateTime;
        asOf: z.ZodString;
        coverage: z.ZodEnum<{
            snapshot: "snapshot";
            intervals: "intervals";
        }>;
        sourceSha256: z.ZodString;
        contentSha256: z.ZodString;
        count: z.ZodNumber;
        termsUrl: z.ZodURL;
        redistribution: z.ZodEnum<{
            synthetic: "synthetic";
            "review-required": "review-required";
            "permitted-with-attribution": "permitted-with-attribution";
        }>;
        terms: z.ZodString;
    }, z.core.$strict>;
    date: z.ZodString;
    page: z.ZodArray<z.ZodObject<{
        code: z.ZodString;
        description: z.ZodString;
        state: z.ZodNullable<z.ZodString>;
        validFrom: z.ZodNullable<z.ZodString>;
        validTo: z.ZodNullable<z.ZodString>;
        details: z.ZodOptional<z.ZodDiscriminatedUnion<[z.ZodObject<{
            kind: z.ZodLiteral<"cfop">;
            note: z.ZodNullable<z.ZodString>;
            indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
            indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>, z.ZodObject<{
            kind: z.ZodLiteral<"cst-ibs-cbs">;
            ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>, z.ZodObject<{
            kind: z.ZodLiteral<"cclasstrib">;
            cst: z.ZodString;
            note: z.ZodNullable<z.ZodString>;
            legalBasis: z.ZodNullable<z.ZodString>;
            link: z.ZodNullable<z.ZodURL>;
            rateType: z.ZodString;
            pRedIBS: z.ZodString;
            pRedCBS: z.ZodString;
            ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            tpRBSN: z.ZodNumber;
            tpDoacao: z.ZodNumber;
            annex: z.ZodNullable<z.ZodString>;
            updatedOn: z.ZodNullable<z.ZodString>;
            indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>, z.ZodObject<{
            kind: z.ZodLiteral<"ccredpres">;
            apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
            ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
            ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
            aliquotaCBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
            aliquotaIBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
            pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
            cClassTribNota: z.ZodNullable<z.ZodString>;
            dIniVigCBS: z.ZodNullable<z.ZodString>;
            dFimVigCBS: z.ZodNullable<z.ZodString>;
            dIniVigIBS: z.ZodNullable<z.ZodString>;
            dFimVigIBS: z.ZodNullable<z.ZodString>;
            indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>], "kind">>;
        status: z.ZodEnum<{
            valid: "valid";
            out_of_validity: "out_of_validity";
            validity_unknown: "validity_unknown";
        }>;
    }, z.core.$strict>>;
    nextCursor: z.ZodNullable<z.ZodString>;
}, z.core.$strict>;
export declare const referenceLookup: z.ZodObject<{
    manifest: z.ZodObject<{
        parent: z.ZodOptional<z.ZodObject<{
            dataset: z.ZodLiteral<"cst-ibs-cbs">;
            version: z.ZodString;
        }, z.core.$strict>>;
        dataset: z.ZodEnum<{
            municipalities: "municipalities";
            ncm: "ncm";
            cfop: "cfop";
            "cst-ibs-cbs": "cst-ibs-cbs";
            cclasstrib: "cclasstrib";
            ccredpres: "ccredpres";
        }>;
        version: z.ZodString;
        source: z.ZodString;
        sourceUrl: z.ZodURL;
        sourceVersion: z.ZodString;
        retrievedAt: z.ZodISODateTime;
        asOf: z.ZodString;
        coverage: z.ZodEnum<{
            snapshot: "snapshot";
            intervals: "intervals";
        }>;
        sourceSha256: z.ZodString;
        contentSha256: z.ZodString;
        count: z.ZodNumber;
        termsUrl: z.ZodURL;
        redistribution: z.ZodEnum<{
            synthetic: "synthetic";
            "review-required": "review-required";
            "permitted-with-attribution": "permitted-with-attribution";
        }>;
        terms: z.ZodString;
    }, z.core.$strict>;
    date: z.ZodString;
    status: z.ZodEnum<{
        valid: "valid";
        out_of_validity: "out_of_validity";
        validity_unknown: "validity_unknown";
        not_found: "not_found";
    }>;
    entry: z.ZodNullable<z.ZodObject<{
        code: z.ZodString;
        description: z.ZodString;
        state: z.ZodNullable<z.ZodString>;
        validFrom: z.ZodNullable<z.ZodString>;
        validTo: z.ZodNullable<z.ZodString>;
        details: z.ZodOptional<z.ZodDiscriminatedUnion<[z.ZodObject<{
            kind: z.ZodLiteral<"cfop">;
            note: z.ZodNullable<z.ZodString>;
            indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
            indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>, z.ZodObject<{
            kind: z.ZodLiteral<"cst-ibs-cbs">;
            ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>, z.ZodObject<{
            kind: z.ZodLiteral<"cclasstrib">;
            cst: z.ZodString;
            note: z.ZodNullable<z.ZodString>;
            legalBasis: z.ZodNullable<z.ZodString>;
            link: z.ZodNullable<z.ZodURL>;
            rateType: z.ZodString;
            pRedIBS: z.ZodString;
            pRedCBS: z.ZodString;
            ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            tpRBSN: z.ZodNumber;
            tpDoacao: z.ZodNumber;
            annex: z.ZodNullable<z.ZodString>;
            updatedOn: z.ZodNullable<z.ZodString>;
            indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>, z.ZodObject<{
            kind: z.ZodLiteral<"ccredpres">;
            apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
            ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
            ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
            aliquotaCBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
            aliquotaIBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
            pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
            pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
            cClassTribNota: z.ZodNullable<z.ZodString>;
            dIniVigCBS: z.ZodNullable<z.ZodString>;
            dFimVigCBS: z.ZodNullable<z.ZodString>;
            dIniVigIBS: z.ZodNullable<z.ZodString>;
            dFimVigIBS: z.ZodNullable<z.ZodString>;
            indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
        }, z.core.$strict>], "kind">>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export declare const municipalityNcmReference: {
    page: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodEnum<{
                municipalities: "municipalities";
                ncm: "ncm";
            }>;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        page: z.ZodArray<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            status: z.ZodEnum<{
                valid: "valid";
                out_of_validity: "out_of_validity";
                validity_unknown: "validity_unknown";
            }>;
        }, z.core.$strict>>;
        nextCursor: z.ZodNullable<z.ZodString>;
    }, z.core.$strict>;
    lookup: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodEnum<{
                municipalities: "municipalities";
                ncm: "ncm";
            }>;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        status: z.ZodEnum<{
            valid: "valid";
            out_of_validity: "out_of_validity";
            validity_unknown: "validity_unknown";
            not_found: "not_found";
        }>;
        entry: z.ZodNullable<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
        }, z.core.$strict>>;
    }, z.core.$strict>;
};
export declare const cfopReference: {
    page: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"cfop">;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        page: z.ZodArray<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"cfop">;
                note: z.ZodNullable<z.ZodString>;
                indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
                indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
            status: z.ZodEnum<{
                valid: "valid";
                out_of_validity: "out_of_validity";
                validity_unknown: "validity_unknown";
            }>;
        }, z.core.$strict>>;
        nextCursor: z.ZodNullable<z.ZodString>;
    }, z.core.$strict>;
    lookup: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"cfop">;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        status: z.ZodEnum<{
            valid: "valid";
            out_of_validity: "out_of_validity";
            validity_unknown: "validity_unknown";
            not_found: "not_found";
        }>;
        entry: z.ZodNullable<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"cfop">;
                note: z.ZodNullable<z.ZodString>;
                indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indComunica: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indTransp: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDevol: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indRetor: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indAnula: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indRemes: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indComb: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>, z.ZodLiteral<2>]>;
                indExcIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
};
export declare const cstIbsCbsReference: {
    page: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"cst-ibs-cbs">;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        page: z.ZodArray<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"cst-ibs-cbs">;
                ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
            status: z.ZodEnum<{
                valid: "valid";
                out_of_validity: "out_of_validity";
                validity_unknown: "validity_unknown";
            }>;
        }, z.core.$strict>>;
        nextCursor: z.ZodNullable<z.ZodString>;
    }, z.core.$strict>;
    lookup: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"cst-ibs-cbs">;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        status: z.ZodEnum<{
            valid: "valid";
            out_of_validity: "out_of_validity";
            validity_unknown: "validity_unknown";
            not_found: "not_found";
        }>;
        entry: z.ZodNullable<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"cst-ibs-cbs">;
                ind_gIBSCBS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gIBSCBSMono: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gRed: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gDif: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gTransfCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gCredPresIBSZFM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gAjusteCompet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_RedutorBC: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
};
export declare const cCredPresReference: {
    page: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"ccredpres">;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        page: z.ZodArray<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"ccredpres">;
                apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
                ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
                ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
                aliquotaCBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
                aliquotaIBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
                pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
                cClassTribNota: z.ZodNullable<z.ZodString>;
                dIniVigCBS: z.ZodNullable<z.ZodString>;
                dFimVigCBS: z.ZodNullable<z.ZodString>;
                dIniVigIBS: z.ZodNullable<z.ZodString>;
                dFimVigIBS: z.ZodNullable<z.ZodString>;
                indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
            status: z.ZodEnum<{
                valid: "valid";
                out_of_validity: "out_of_validity";
                validity_unknown: "validity_unknown";
            }>;
        }, z.core.$strict>>;
        nextCursor: z.ZodNullable<z.ZodString>;
    }, z.core.$strict>;
    lookup: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"ccredpres">;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        status: z.ZodEnum<{
            valid: "valid";
            out_of_validity: "out_of_validity";
            validity_unknown: "validity_unknown";
            not_found: "not_found";
        }>;
        entry: z.ZodNullable<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"ccredpres">;
                apropriaViaNF: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                apropriaViaEvento: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDeduzCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
                ind_gCBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
                ind_gIBSCredPres: z.ZodNullable<z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>>;
                aliquotaCBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresCBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresCBSText: z.ZodNullable<z.ZodString>;
                aliquotaIBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresIBS: z.ZodNullable<z.ZodString>;
                pAliqCredPresIBSText: z.ZodNullable<z.ZodString>;
                pRedTransicaoIBS: z.ZodNullable<z.ZodString>;
                cClassTribNota: z.ZodNullable<z.ZodString>;
                dIniVigCBS: z.ZodNullable<z.ZodString>;
                dFimVigCBS: z.ZodNullable<z.ZodString>;
                dIniVigIBS: z.ZodNullable<z.ZodString>;
                dFimVigIBS: z.ZodNullable<z.ZodString>;
                indDecPag: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
};
/** A cClassTrib answer always names the CST version it was imported against. */
export declare const cClassTribReference: {
    page: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"cclasstrib">;
            parent: z.ZodObject<{
                dataset: z.ZodLiteral<"cst-ibs-cbs">;
                version: z.ZodString;
            }, z.core.$strict>;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        page: z.ZodArray<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"cclasstrib">;
                cst: z.ZodString;
                note: z.ZodNullable<z.ZodString>;
                legalBasis: z.ZodNullable<z.ZodString>;
                link: z.ZodNullable<z.ZodURL>;
                rateType: z.ZodString;
                pRedIBS: z.ZodString;
                pRedCBS: z.ZodString;
                ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                tpRBSN: z.ZodNumber;
                tpDoacao: z.ZodNumber;
                annex: z.ZodNullable<z.ZodString>;
                updatedOn: z.ZodNullable<z.ZodString>;
                indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
            status: z.ZodEnum<{
                valid: "valid";
                out_of_validity: "out_of_validity";
                validity_unknown: "validity_unknown";
            }>;
        }, z.core.$strict>>;
        nextCursor: z.ZodNullable<z.ZodString>;
    }, z.core.$strict>;
    lookup: z.ZodObject<{
        manifest: z.ZodObject<{
            dataset: z.ZodLiteral<"cclasstrib">;
            parent: z.ZodObject<{
                dataset: z.ZodLiteral<"cst-ibs-cbs">;
                version: z.ZodString;
            }, z.core.$strict>;
            version: z.ZodString;
            source: z.ZodString;
            sourceUrl: z.ZodURL;
            sourceVersion: z.ZodString;
            retrievedAt: z.ZodISODateTime;
            asOf: z.ZodString;
            coverage: z.ZodEnum<{
                snapshot: "snapshot";
                intervals: "intervals";
            }>;
            sourceSha256: z.ZodString;
            contentSha256: z.ZodString;
            count: z.ZodNumber;
            termsUrl: z.ZodURL;
            redistribution: z.ZodEnum<{
                synthetic: "synthetic";
                "review-required": "review-required";
                "permitted-with-attribution": "permitted-with-attribution";
            }>;
            terms: z.ZodString;
        }, z.core.$strict>;
        date: z.ZodString;
        status: z.ZodEnum<{
            valid: "valid";
            out_of_validity: "out_of_validity";
            validity_unknown: "validity_unknown";
            not_found: "not_found";
        }>;
        entry: z.ZodNullable<z.ZodObject<{
            description: z.ZodString;
            state: z.ZodNullable<z.ZodString>;
            validFrom: z.ZodNullable<z.ZodString>;
            validTo: z.ZodNullable<z.ZodString>;
            code: z.ZodString;
            details: z.ZodObject<{
                kind: z.ZodLiteral<"cclasstrib">;
                cst: z.ZodString;
                note: z.ZodNullable<z.ZodString>;
                legalBasis: z.ZodNullable<z.ZodString>;
                link: z.ZodNullable<z.ZodURL>;
                rateType: z.ZodString;
                pRedIBS: z.ZodString;
                pRedCBS: z.ZodString;
                ind_gTribRegular: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gCredPresOper: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gMonoPadrao: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gMonoReten: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gMonoRet: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gpBioDiferenca: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                ind_gEstornoCred: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                tpRBSN: z.ZodNumber;
                tpDoacao: z.ZodNumber;
                annex: z.ZodNullable<z.ZodString>;
                updatedOn: z.ZodNullable<z.ZodString>;
                indNFeABI: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFCe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indCTe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indCTeOS: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indBPe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indBPeTA: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indBPeTM: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNF3e: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFSe: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFSeVia: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFCom: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFAg: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indNFGas: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDERE: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDIR: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
                indDUIMP: z.ZodUnion<readonly [z.ZodLiteral<0>, z.ZodLiteral<1>]>;
            }, z.core.$strict>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
};
export type ReferenceManifest = z.infer<typeof referenceManifest>;
export type ReferenceEntry = z.infer<typeof referenceEntry>;
export type ReferenceDataset = z.infer<typeof referenceDataset>;
export declare const referenceCursor: z.ZodObject<{
    version: z.ZodString;
    dataset: z.ZodEnum<{
        municipalities: "municipalities";
        ncm: "ncm";
        cfop: "cfop";
        "cst-ibs-cbs": "cst-ibs-cbs";
        cclasstrib: "cclasstrib";
        ccredpres: "ccredpres";
    }>;
    date: z.ZodString;
    q: z.ZodString;
    after: z.ZodString;
}, z.core.$strict>;
export type ReferenceCursor = z.infer<typeof referenceCursor>;
export declare const municipalitySource: z.ZodArray<z.ZodObject<{
    id: z.ZodNumber;
    nome: z.ZodString;
    microrregiao: z.ZodNullable<z.ZodObject<{
        mesorregiao: z.ZodObject<{
            UF: z.ZodObject<{
                sigla: z.ZodString;
            }, z.core.$strip>;
        }, z.core.$strip>;
    }, z.core.$strip>>;
    "regiao-imediata": z.ZodObject<{
        "regiao-intermediaria": z.ZodObject<{
            UF: z.ZodObject<{
                sigla: z.ZodString;
            }, z.core.$strip>;
        }, z.core.$strip>;
    }, z.core.$strip>;
}, z.core.$strip>>;
export declare const ncmSource: z.ZodObject<{
    Data_Ultima_Atualizacao_NCM: z.ZodString;
    Nomenclaturas: z.ZodArray<z.ZodObject<{
        Codigo: z.ZodString;
        Descricao: z.ZodString;
        Data_Inicio: z.ZodString;
        Data_Fim: z.ZodString;
    }, z.core.$strip>>;
}, z.core.$strip>;
/** Unknown dates stay unknown. A snapshot only establishes presence on its reference date. */
export declare function referenceValidity(entry: ReferenceEntry, manifest: ReferenceManifest, date: string): "valid" | "out_of_validity" | "validity_unknown";
export declare function referenceSearch(value: string): string;
