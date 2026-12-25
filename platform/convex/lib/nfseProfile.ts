import { ConvexError, type Infer } from "convex/values";
import {
  formerSimplesApplies,
  PIS_COFINS_CST,
  PIS_COFINS_UNWITHHELD,
} from "@freecorps/fiscal-nfse/pure";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  DEFAULT_EXCHANGE_RULE,
  type ComExtChoice,
  type ExchangeRule,
  type FullExchangeRule,
  type NfseActivity,
  type NfseProfileInput,
  type dpsSequenceView,
} from "./nfseProfileValues";
import {
  approxTaxRate,
  cTribNacMatchesItem,
  campinasSeries,
  COM_EXT_DEFAULT_CODES,
  COM_EXT_FIELDS,
  comExtChoiceValid,
  stripPunctuation as digits,
  hasControl,
  lc116Item as normalizeLc116Item,
  municipalityState,
  validEmail,
  validMunicipalityCode,
} from "./nfseProfileRules";

export const MAX_ACTIVITIES = 50;
/** `activity` is the zero-based position in the submitted list, so the form can point to it. */
function invalid(code: string, activity?: number): never {
  throw new ConvexError(activity === undefined ? { code } : { code, activity });
}
function text(value: string | undefined, max: number, code: string, activity?: number) {
  const result = (value ?? "").trim();
  if (result.length > max || hasControl(result)) invalid(code, activity);
  return result;
}

function activity(input: NfseActivity, index: number): NfseActivity {
  const code = text(input.code, 40, "INVALID_ACTIVITY_CODE", index);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(code)) invalid("INVALID_ACTIVITY_CODE", index);
  const label = text(input.label, 80, "INVALID_ACTIVITY_LABEL", index);
  if (!label) invalid("INVALID_ACTIVITY_LABEL", index);
  const cnae = digits(input.cnae);
  if (!/^\d{7}$/.test(cnae)) invalid("INVALID_CNAE", index);
  const lc116Item = normalizeLc116Item(input.lc116Item);
  if (!lc116Item) invalid("INVALID_LC116_ITEM", index);
  const cTribNac = digits(input.cTribNac);
  if (!/^\d{6}$/.test(cTribNac)) invalid("INVALID_CTRIBNAC", index);
  if (!cTribNacMatchesItem(cTribNac, lc116Item)) invalid("ACTIVITY_CODES_MISMATCH", index);
  const nbs = input.nbs === undefined ? "" : digits(input.nbs);
  if (nbs && !/^\d{9}$/.test(nbs)) invalid("INVALID_NBS", index);
  // TSCodTribMun of the national layout: 3 digits, the municipal suffix of cTribNac (the
  // Campinas validator answered E0314 to the 9-digit municipal code in 29/08/2026).
  const cTribMun = input.cTribMun === undefined ? "" : digits(input.cTribMun);
  if (cTribMun && !/^\d{3}$/.test(cTribMun)) invalid("INVALID_CTRIBMUN", index);
  const cTribMunAtSefin = input.cTribMunAtSefin === true;
  if (cTribMunAtSefin && !cTribMun) invalid("CTRIBMUN_REQUIRED", index);
  const cPaisPrestacaoFromTaker = input.cPaisPrestacaoFromTaker === true;
  const cPaisResultOmitted = input.cPaisResultOmitted === true;
  const ibsCbs = input.ibsCbs && {
    cIndOp: digits(input.ibsCbs.cIndOp),
    cst: digits(input.ibsCbs.cst),
    cClassTrib: digits(input.ibsCbs.cClassTrib),
  };
  if (
    ibsCbs &&
    (!/^\d{6}$/.test(ibsCbs.cIndOp) ||
      !/^\d{3}$/.test(ibsCbs.cst) ||
      !/^\d{6}$/.test(ibsCbs.cClassTrib))
  )
    invalid("INVALID_IBSCBS", index);
  const federal = input.approxTaxRates && approxTaxRate(input.approxTaxRates.federal);
  const state = input.approxTaxRates && approxTaxRate(input.approxTaxRates.state);
  const municipal = approxTaxRate(input.approxTaxRates?.municipal ?? "0");
  if (input.approxTaxRates && !federal) invalid("INVALID_APPROX_TAX_FEDERAL", index);
  if (input.approxTaxRates && !state) invalid("INVALID_APPROX_TAX_STATE", index);
  if (!municipal) invalid("INVALID_APPROX_TAX_MUNICIPAL", index);
  // All at zero is the default, so a profile saved before #476 and one that types 0 are equal;
  // likewise, a zero municipal percentage is stored as the profiles saved before it.
  const approxTaxRates =
    federal && state && [federal, state, municipal].some((rate) => rate !== "0.00")
      ? { federal, state, ...(municipal !== "0.00" ? { municipal } : {}) }
      : undefined;
  const comExt = storedComExt(input.comExt, index);
  // Exact codes of the XSD tables, not digits to normalize: "0" is no CST, "00" is.
  const pisCofins = input.pisCofins && {
    cst: input.pisCofins.cst,
    ...(input.pisCofins.tpRetPisCofins !== undefined
      ? { tpRetPisCofins: input.pisCofins.tpRetPisCofins }
      : {}),
  };
  if (pisCofins && !Object.hasOwn(PIS_COFINS_CST, pisCofins.cst))
    invalid("INVALID_PISCOFINS_CST", index);
  if (
    pisCofins?.tpRetPisCofins !== undefined &&
    !(PIS_COFINS_UNWITHHELD as readonly string[]).includes(pisCofins.tpRetPisCofins)
  )
    invalid("INVALID_PISCOFINS_RETENTION", index);
  const description = text(input.description, 1000, "INVALID_ACTIVITY_DESCRIPTION", index);
  return {
    code,
    label,
    cnae,
    lc116Item,
    cTribNac,
    ...(nbs ? { nbs } : {}),
    ...(cTribMun ? { cTribMun } : {}),
    ...(cTribMunAtSefin ? { cTribMunAtSefin } : {}),
    ...(cPaisPrestacaoFromTaker ? { cPaisPrestacaoFromTaker } : {}),
    ...(cPaisResultOmitted ? { cPaisResultOmitted } : {}),
    ...(ibsCbs ? { ibsCbs } : {}),
    ...(approxTaxRates ? { approxTaxRates } : {}),
    ...(comExt ? { comExt } : {}),
    ...(pisCofins ? { pisCofins } : {}),
    ...(description ? { description } : {}),
  };
}

/**
 * The export group as stored: each code checked against the XSD enumerations it may use
 * (`COM_EXT_CHOICES`), and absent when it is `COM_EXT_DEFAULTS`, so a profile saved before #370
 * and one that picks the defaults again are the same profile.
 */
function storedComExt(input: ComExtChoice | undefined, index: number) {
  if (!input) return undefined;
  const codes = COM_EXT_FIELDS.map((field) => String(input[field]));
  COM_EXT_FIELDS.forEach((field, i) => {
    // `field` names the code, so the form points to it.
    if (!comExtChoiceValid(field, codes[i]!))
      throw new ConvexError({ code: "INVALID_COMEXT", activity: index, field });
  });
  if (COM_EXT_FIELDS.every((field, i) => codes[i] === COM_EXT_DEFAULT_CODES[field]))
    return undefined;
  return {
    mdPrestacao: input.mdPrestacao,
    vincPrest: input.vincPrest,
    mecAFComexP: input.mecAFComexP,
    mecAFComexT: input.mecAFComexT,
    movTempBens: input.movTempBens,
    mdic: input.mdic,
  };
}

/**
 * The rule as stored: absent when it is the default, so a profile saved before #369 and one that
 * picks the defaults again are the same profile (no new version). The reference is stored only
 * when it is the invoice date, so a rule saved before #381 and the same rule with the issue date
 * are the same, too.
 */
function storedExchangeRule(input: ExchangeRule | undefined): ExchangeRule | undefined {
  if (!input) return undefined;
  const rule = fullExchangeRule(input);
  if (
    !["sale", "purchase"].includes(rule.quote) ||
    !["half-up", "truncate"].includes(rule.rounding) ||
    !["issue", "invoice"].includes(rule.reference)
  )
    invalid("INVALID_EXCHANGE_RULE");
  if (
    (Object.keys(DEFAULT_EXCHANGE_RULE) as (keyof FullExchangeRule)[]).every(
      (key) => rule[key] === DEFAULT_EXCHANGE_RULE[key],
    )
  )
    return undefined;
  return {
    quote: rule.quote,
    rounding: rule.rounding,
    ...(rule.reference === "invoice" ? { reference: rule.reference } : {}),
  };
}
const fullExchangeRule = (rule: ExchangeRule): FullExchangeRule => ({
  quote: rule.quote,
  rounding: rule.rounding,
  reference: rule.reference ?? "issue",
});
/** The rule in force for a profile (or a profile not yet saved): the stored one or the default. */
export const exchangeRuleIn = (profile: { exchangeRule?: ExchangeRule } | null): FullExchangeRule =>
  profile?.exchangeRule ? fullExchangeRule(profile.exchangeRule) : { ...DEFAULT_EXCHANGE_RULE };

/**
 * Server-side normalization of the NFS-e issuing profile. Throws `ConvexError({ code })` on the
 * first invalid field; the form validates the same rules only as feedback.
 */
export function normalizeNfseProfile(
  input: NfseProfileInput,
  companyState: string,
): NfseProfileInput {
  const registration = digits(input.municipalRegistration ?? "").toUpperCase();
  if (registration && !/^[0-9A-Z]{1,15}$/.test(registration))
    invalid("INVALID_MUNICIPAL_REGISTRATION");
  const municipalityCode = input.municipalityCode.trim();
  if (!validMunicipalityCode(municipalityCode)) invalid("INVALID_MUNICIPALITY_CODE");
  if (municipalityState(municipalityCode) !== companyState) invalid("MUNICIPALITY_STATE_MISMATCH");
  // regApTribSN belongs to ME/EPP only (opSimpNac 3); the layout rejects it elsewhere.
  if ((input.opSimpNac === 3) !== (input.regApTribSN !== undefined)) invalid("INVALID_SIMPLES");
  const formerSimples = input.formerSimples === true;
  if (formerSimples && (input.opSimpNac !== 1 || !formerSimplesApplies(municipalityCode)))
    invalid("INVALID_FORMER_SIMPLES");
  const issuerEmail = (input.issuerEmail ?? "").trim();
  if (issuerEmail && !validEmail(issuerEmail)) invalid("INVALID_ISSUER_EMAIL");
  const series = input.dpsSeries.trim();
  if (!/^\d{1,5}$/.test(series) || !Number(series)) invalid("INVALID_DPS_SERIES");
  const campinas = (input.campinasDpsSeries ?? "").trim();
  if (campinas && !campinasSeries(campinas)) invalid("INVALID_CAMPINAS_DPS_SERIES");
  if (!input.activities.length) invalid("ACTIVITIES_REQUIRED");
  if (input.activities.length > MAX_ACTIVITIES) invalid("TOO_MANY_ACTIVITIES");
  const activities = input.activities.map(activity);
  const exchangeRule = storedExchangeRule(input.exchangeRule);
  const codes = new Set<string>(),
    classifications = new Set<string>();
  activities.forEach((item, index) => {
    const code = item.code.toUpperCase();
    const classification = [
      item.cnae,
      item.lc116Item,
      item.cTribNac,
      item.nbs ?? "",
      item.cTribMun ?? "",
    ].join(":");
    if (codes.has(code) || classifications.has(classification))
      invalid("DUPLICATE_ACTIVITY", index);
    codes.add(code);
    classifications.add(classification);
  });
  return {
    ...(registration ? { municipalRegistration: registration } : {}),
    ...(issuerEmail ? { issuerEmail } : {}),
    municipalityCode,
    opSimpNac: input.opSimpNac,
    ...(input.regApTribSN !== undefined ? { regApTribSN: input.regApTribSN } : {}),
    ...(formerSimples ? { formerSimples } : {}),
    regEspTrib: input.regEspTrib,
    dpsSeries: String(Number(series)),
    ...(campinas ? { campinasDpsSeries: campinas } : {}),
    ...(exchangeRule ? { exchangeRule } : {}),
    activities,
  };
}
export function nfseProfileOf(ctx: QueryCtx, companyId: Id<"companies">) {
  return ctx.db
    .query("nfseProfiles")
    .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
    .unique();
}
/** Series the profile can number: the Sefin Nacional one and, when set, the Campinas one. */
export const profileSeries = (profile: Doc<"nfseProfiles">) => [
  ...new Set([
    profile.dpsSeries,
    ...(profile.campinasDpsSeries ? [profile.campinasDpsSeries] : []),
  ]),
];
/** Highest DPS number of the layout (nDPS, 15 digits). */
export const MAX_DPS_NUMBER = 999_999_999_999_999;
/**
 * Numbering rows of the company. Each needs a person to save another series in the profile, so
 * the cut is far from any real company; the profile's own rows are read by key all the same,
 * because one left out would show as free (#1284).
 */
export async function dpsSequencesOf(
  ctx: QueryCtx,
  companyId: Id<"companies">,
  profile: Doc<"nfseProfiles"> | null,
) {
  const rows = await ctx.db
    .query("dpsSequences")
    .withIndex("by_companyId_and_environment_and_series", (q) => q.eq("companyId", companyId))
    .take(1000);
  const current = await Promise.all(
    (["sandbox", "production"] as const).flatMap((environment) =>
      (profile ? profileSeries(profile) : []).map((series) =>
        ctx.db
          .query("dpsSequences")
          .withIndex("by_companyId_and_environment_and_series", (q) =>
            q.eq("companyId", companyId).eq("environment", environment).eq("series", series),
          )
          .unique(),
      ),
    ),
  );
  const byId = new Map(rows.map((row) => [row._id, row]));
  for (const row of current) if (row) byId.set(row._id, row);
  return [...byId.values()];
}
export function sequenceView(row: Doc<"dpsSequences">): Infer<typeof dpsSequenceView> {
  const start = row.start ?? 1;
  return {
    environment: row.environment,
    series: row.series,
    start,
    next: row.last < MAX_DPS_NUMBER ? row.last + 1 : null,
    locked: row.last >= start,
    startSetAt: row.startSetAt ?? null,
  };
}

/** Key order is not part of a Convex document; compare the fields of the profile only. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}
export function sameProfile(stored: Doc<"nfseProfiles">, next: NfseProfileInput) {
  const { version: _version, updatedAt: _updatedAt, ...current } = profileView(stored);
  return JSON.stringify(canonical(current)) === JSON.stringify(canonical(next));
}
export function profileView(profile: Doc<"nfseProfiles">) {
  return {
    ...(profile.municipalRegistration
      ? { municipalRegistration: profile.municipalRegistration }
      : {}),
    ...(profile.issuerEmail ? { issuerEmail: profile.issuerEmail } : {}),
    municipalityCode: profile.municipalityCode,
    opSimpNac: profile.opSimpNac,
    ...(profile.regApTribSN !== undefined ? { regApTribSN: profile.regApTribSN } : {}),
    ...(profile.formerSimples ? { formerSimples: true } : {}),
    regEspTrib: profile.regEspTrib,
    dpsSeries: profile.dpsSeries,
    ...(profile.campinasDpsSeries ? { campinasDpsSeries: profile.campinasDpsSeries } : {}),
    ...(profile.exchangeRule ? { exchangeRule: profile.exchangeRule } : {}),
    activities: profile.activities,
    version: profile.version,
    updatedAt: profile.updatedAt,
  };
}
