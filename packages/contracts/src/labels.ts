// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA
/**
 * Lists and labels of the document contract without zod. The console imports them from here, so
 * its Documentos chunk does not carry the REST schemas of `external.ts` (#581); `external.ts`
 * builds `fiscalStatus` from the same list.
 */

/**
 * The fiscal models the platform stores. The single source: Convex validators and the console
 * derive from it, and each consumer that decides by model keys a `Record` on it (#136).
 */
export const documentModels = ["55", "57", "65", "67", "nfse"] as const;
/** The stored NFS-e key, at most 128 characters: `external.ts` and the projection share it. */
export const nfseKeyPattern = /^nfse:[0-9]{7}:[0-9]{14}:[A-Za-z0-9.%_-]*:[0-9]{1,15}$/;
/**
 * The access key of the national NFS-e (ADR 0018, §5): 50 positions, as the issuance stores it.
 * Letters only in the issuer's CNPJ, positions 10 to 21 (#1374), and, since layout 1.02, in the
 * random code, positions 46 to 49 (`TSIdNFSe` of NT 009). The SDK takes this file without
 * `fiscal-nfse`, so it is a copy of `NFSE_KEY`, pinned by a test there.
 */
export const nfseNationalKeyPattern =
  /^[0-9]{8}(?:[0-9]{13}|2[0-9A-Z]{12})[0-9]{24}[0-9A-Z]{4}[0-9]$/;
/** Role of the company in a national NFS-e, read from the XML (ADR 0018, §5). */
export const nfseCompanyRoles = ["issuer", "taker", "intermediary"] as const;
export type NfseCompanyRole = (typeof nfseCompanyRoles)[number];
export const fiscalStatuses = ["unknown", "authorized", "cancelled", "denied", "conflict"] as const;
export type FiscalStatus = (typeof fiscalStatuses)[number];
/**
 * `gPgto/tpMeioPgto` codes of the IT DFe 2026.001 v1.01 ("meios de pagamento", published on
 * 2026-08-25, page 3), with its descriptions verbatim, minus the asterisk on 23 and 24 ("Novos
 * códigos que serão atualizados na tabela nacional"). The XSD only checks two digits; the IT
 * provides for the rejection of any other code at authorization, a rule the platform does not
 * evaluate. New codes arrive by updates of the IT, so this table names its version.
 */
export const nfePaymentMeansLabelsSource = "IT DFe 2026.001 v1.01";
export const nfePaymentMeansLabels: Readonly<Record<string, string>> = {
  "15": "Boleto",
  "17": "Pix QRCode",
  "18": "TED",
  "20": "PIX chave ou QRCode estático",
  "23": "Pix automático",
  "24": "TEF / booktransfer",
};
/**
 * `detPag/tPag` codes of the national "Tabela de Meios de pagamento" published on the NF-e portal
 * on 2026-03-06 (XLSX, SHA-256 f85d4a6d…8a2d), column "Descrição", verbatim without the trailing
 * spaces of 05 and 24. The XSD only checks two digits; a code outside the table keeps its value
 * with a `null` label.
 */
export const nfePaymentTypeLabelsSource = "Tabela de Meios de Pagamento de 06/03/2026";
export const nfePaymentTypeLabels: Readonly<Record<string, string>> = {
  "01": "Dinheiro",
  "02": "Cheque",
  "03": "Cartão de Crédito",
  "04": "Cartão de Débito",
  "05": "Cartão da Loja (Private Label), Crediário Digital, Outros Crediários",
  "10": "Vale Alimentação",
  "11": "Vale Refeição",
  "12": "Vale Presente",
  "13": "Vale Combustível",
  "14": "Duplicata Mercantil",
  "15": "Boleto Bancário",
  "16": "Depósito Bancário",
  "17": "Pagamento Instantâneo (PIX) - Dinâmico",
  "18": "TED (Transferência Eletrônica Disponível)",
  "19": "Programa de fidelidade, Cashback, Crédito Virtual",
  "20": "Pagamento Instantâneo (PIX) - Estático",
  "21": "Crédito em Loja",
  "22": "Pagamento Eletrônico não Informado - falha de hardware do sistema emissor",
  "23": "Pagamento Instantâneo (PIX) - Automático",
  "24": 'TEF - "Book Transfer"',
  "90": "Sem Pagamento",
  "91": "Pagamento Posterior",
  "99": "Outros",
};
