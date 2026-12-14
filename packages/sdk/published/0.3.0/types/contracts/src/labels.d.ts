/**
 * Lists and labels of the document contract without zod. The console imports them from here, so
 * its Documentos chunk does not carry the REST schemas of `external.ts` (#581); `external.ts`
 * builds `fiscalStatus` from the same list.
 */
export declare const fiscalStatuses: readonly ["unknown", "authorized", "cancelled", "denied", "conflict"];
export type FiscalStatus = (typeof fiscalStatuses)[number];
/**
 * `gPgto/tpMeioPgto` codes of the IT DFe 2026.001 v1.01 ("meios de pagamento", published on
 * 2026-08-25, page 3), with its descriptions verbatim, minus the asterisk on 23 and 24 ("Novos
 * códigos que serão atualizados na tabela nacional"). The XSD only checks two digits; the IT
 * provides for the rejection of any other code at authorization, a rule the platform does not
 * evaluate. New codes arrive by updates of the IT, so this table names its version.
 */
export declare const nfePaymentMeansLabelsSource = "IT DFe 2026.001 v1.01";
export declare const nfePaymentMeansLabels: Readonly<Record<string, string>>;
/**
 * `detPag/tPag` codes of the national "Tabela de Meios de pagamento" published on the NF-e portal
 * on 2026-03-06 (XLSX, SHA-256 f85d4a6d…8a2d), column "Descrição", verbatim without the trailing
 * spaces of 05 and 24. The XSD only checks two digits; a code outside the table keeps its value
 * with a `null` label.
 */
export declare const nfePaymentTypeLabelsSource = "Tabela de Meios de Pagamento de 06/03/2026";
export declare const nfePaymentTypeLabels: Readonly<Record<string, string>>;
