import { v, type Infer } from "convex/values";
import { environment } from "./projectValues";

/**
 * Codes of the national NFS-e layout (DPS 1.01, group `regTrib` of the provider).
 * opSimpNac: 1 not opting, 2 MEI, 3 ME/EPP. regApTribSN exists only for ME/EPP:
 * 1 federal and municipal taxes by the Simples, 2 federal by the Simples and ISSQN outside,
 * 3 federal and municipal outside. regEspTrib: 0 none, 1 cooperative act, 2 estimate,
 * 3 municipal microenterprise, 4 notary or registrar, 5 self-employed professional,
 * 6 professional partnership.
 */
export const opSimpNac = v.union(v.literal(1), v.literal(2), v.literal(3));
export const regApTribSN = v.union(v.literal(1), v.literal(2), v.literal(3));
export const regEspTrib = v.union(
  v.literal(0),
  v.literal(1),
  v.literal(2),
  v.literal(3),
  v.literal(4),
  v.literal(5),
  v.literal(6),
);
/**
 * Minimum of the group `IBSCBS` of the DPS 1.01 (NT 005/2025): the operation indicator
 * (`cIndOp`, 6 digits, annex VII), the CST (3 digits) and the tax classification
 * (`cClassTrib`, 6 digits, annex VI). `finNFSe` is always 0 (regular) and `indDest` 0 (the
 * recipient is the taker); no IBS/CBS amount is declared here.
 */
export const ibsCbsClassification = v.object({
  cIndOp: v.string(),
  cst: v.string(),
  cClassTrib: v.string(),
});
/**
 * The choices of the export group `comExt` (DPS 1.01): mode of supply, link between the parties,
 * trade support mechanism of the provider and of the taker, temporary movement of goods and
 * whether the note goes to the MDIC. Codes and types as the core package's `ComExt`; the
 * accepted codes are `COM_EXT_CHOICES` (`nfseProfileRules.ts`).
 */
export const comExtChoice = v.object({
  mdPrestacao: v.number(),
  vincPrest: v.number(),
  mecAFComexP: v.string(),
  mecAFComexT: v.string(),
  movTempBens: v.number(),
  mdic: v.number(),
});
export type ComExtChoice = Infer<typeof comExtChoice>;
/**
 * `tribFed/piscofins` of the DPS 1.01: the CST (`TSTipoCST`, 2 digits) and the retention type
 * (`TSTipoRetPISCofins`), restricted to 0 (PIS/COFINS/CSLL not withheld) and 2 (PIS/COFINS not
 * withheld): federal retentions stay out of the platform.
 */
export const pisCofinsClassification = v.object({
  cst: v.string(),
  tpRetPisCofins: v.optional(v.string()),
});
export const approxTaxRates = v.object({
  federal: v.string(),
  state: v.string(),
  municipal: v.optional(v.string()),
});
export const nfseActivity = v.object({
  /** Internal code the integrator uses to pick the activity; unique in the profile. */
  code: v.string(),
  label: v.string(),
  /** CNAE subclass, 7 digits. */
  cnae: v.string(),
  /** Item of the LC 116/2003 list, `01.05`. */
  lc116Item: v.string(),
  /** National taxation code, 6 digits: LC 116 item, subitem and national breakdown. */
  cTribNac: v.string(),
  /** NBS, 9 digits. Some municipalities require it (Campinas: E0316). */
  nbs: v.optional(v.string()),
  /**
   * Municipal taxation code of the national layout (`cTribMun`, 3 digits): the suffix the
   * municipality appends to `cTribNac` (`010501` + `001`). The Campinas validator requires it.
   */
  cTribMun: v.optional(v.string()),
  /**
   * Also send `cTribMun` to the Sefin Nacional (#370), as some accountants fill it. The Campinas
   * channel always gets it; without this, the Sefin never does. Stored only when true, and only
   * with `cTribMun`.
   */
  cTribMunAtSefin: v.optional(v.boolean()),
  /**
   * Export only (#474): the place of supply is the taker's country (`cPaisPrestacao`) instead of
   * the provider's municipality (`cLocPrestacao`). The domestic DPS ignores it. Stored only when
   * true.
   */
  cPaisPrestacaoFromTaker: v.optional(v.boolean()),
  /**
   * Export only (#474): leave `cPaisResult` out of the DPS (`minOccurs="0"` in both XSD), as the
   * accountant's note authorized on 29/11/2026. The domestic DPS ignores it. Stored only when true.
   */
  cPaisResultOmitted: v.optional(v.boolean()),
  /**
   * IBS/CBS classification of the activity (group `IBSCBS`). Issuing requires it when the Ato
   * Conjunto RFB/CGIBS 4/2026 makes the group mandatory, and the Campinas validator always does.
   */
  ibsCbs: v.optional(ibsCbsClassification),
  /**
   * Approximate tax percentages of the service (Lei 12.741/2012, #476), as decimal text from 0 to
   * 100 with two places. The DPS writes `vTotTribFed` and `vTotTribEst` as these percentages of
   * `vServ`, and `vTotTribMun` too when a domestic note states no ISS rate. Stored only when one
   * of them is above zero, `municipal` only when it is; absent, they go as 0.00.
   */
  approxTaxRates: v.optional(approxTaxRates),
  /**
   * Export group `comExt` of the activity (#370): only an export DPS carries it. Absent means
   * `COM_EXT_DEFAULTS`, and it is stored only when it differs, like a profile saved before.
   */
  comExt: v.optional(comExtChoice),
  /**
   * PIS/COFINS of the activity (group `tribFed/piscofins`, #370): the CST and, optional, the
   * retention type, only among those without any federal retention. No base, rate or amount is
   * declared; without it the DPS has no `tribFed`.
   */
  pisCofins: v.optional(pisCofinsClassification),
  description: v.optional(v.string()),
});
/**
 * How an export converts the service value to reals (#369, #381): the PTAX quote of the bulletin
 * of the business day before a reference date (sale or purchase), the rounding of the BRL amount
 * to 2 places (half-up or truncate) and which date is the reference: the issue date or the
 * invoice date, sent with each request (`invoiceDate`). Which rule the law requires for export
 * revenue is not confirmed, so the company chooses; a profile without it keeps sale, half-up and
 * the issue date.
 */
export const exchangeQuote = v.union(v.literal("sale"), v.literal("purchase"));
export const exchangeRounding = v.union(v.literal("half-up"), v.literal("truncate"));
export const exchangeReference = v.union(v.literal("issue"), v.literal("invoice"));
export const exchangeRule = v.object({
  quote: exchangeQuote,
  rounding: exchangeRounding,
  /** Absent means the issue date: rules saved before #381 have no reference. */
  reference: v.optional(exchangeReference),
});
export type ExchangeRule = Infer<typeof exchangeRule>;
/** A rule with every choice made, as the snapshot freezes it. */
export type FullExchangeRule = Required<ExchangeRule>;
export const DEFAULT_EXCHANGE_RULE: FullExchangeRule = {
  quote: "sale",
  rounding: "half-up",
  reference: "issue",
};

/**
 * The ISS rate is not part of the profile: it comes with each request, by competence.
 * The environment gate belongs to the emission, too; the profile is the company's.
 */
export const nfseProfileFields = {
  municipalRegistration: v.optional(v.string()),
  /** Provider e-mail of the DPS (`prest/email`); a request without `issuerEmail` uses it. */
  issuerEmail: v.optional(v.string()),
  /** IBGE code of the provider's municipality, 7 digits. */
  municipalityCode: v.string(),
  opSimpNac,
  regApTribSN: v.optional(regApTribSN),
  /**
   * Declared by a provider not opting anymore that stayed in the Emissor Nacional after leaving the
   * Simples (São Paulo, #963): it changes the route only. Stored only when true, for
   * `opSimpNac` 1 in a municipality whose route reads it.
   */
  formerSimples: v.optional(v.boolean()),
  regEspTrib,
  /** DPS series, 1 to 5 digits, stored without leading zeros. Used by the Sefin Nacional. */
  dpsSeries: v.string(),
  /**
   * DPS series of the Campinas municipal webservice (`campinas-adn`), 10001 to 49999 (L0022:
   * 1 to 10000 belong to the municipal web issuer). Without it, that route uses `dpsSeries`
   * when it is in the range.
   */
  campinasDpsSeries: v.optional(v.string()),
  /** Exchange rule of exports; absent means `DEFAULT_EXCHANGE_RULE`, stored only when it differs. */
  exchangeRule: v.optional(exchangeRule),
  activities: v.array(nfseActivity),
};
export const nfseProfileInput = v.object(nfseProfileFields);
export type NfseProfileInput = Infer<typeof nfseProfileInput>;
export type NfseActivity = Infer<typeof nfseActivity>;

/** DPS numbering of a series and environment of the company. */
export const dpsSequenceView = v.object({
  environment,
  series: v.string(),
  /** First number the platform uses in the series; 1 unless configured. */
  start: v.number(),
  /** Number the next accepted request receives; null once the last one was reserved. */
  next: v.union(v.number(), v.null()),
  /** A number was already reserved: the start can no longer change. */
  locked: v.boolean(),
  startSetAt: v.union(v.number(), v.null()),
});
export const nfseProfileView = v.object({
  ...nfseProfileFields,
  version: v.number(),
  updatedAt: v.number(),
});
