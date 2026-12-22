import { REFUSED_FALLBACK, messageForError } from "../lib/errors";
import { ConvexError } from "convex/values";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";
import {
  approxTaxRate,
  COM_EXT_DEFAULT_CODES,
  COM_EXT_FIELDS,
  cTribNacMatchesItem,
  campinasSeries,
  comExtChoiceValid,
  type ComExtField,
  stripPunctuation as digits,
  lc116Item,
  municipalityState,
  validEmail,
  validMunicipalityCode,
} from "../../../../platform/convex/lib/nfseProfileRules";
// The module `@freecorps/fiscal-nfse/pure` re-exports, by file like `route` in issuance-draft:
// the console does not depend on the package, and `src/pure.ts` would also bundle the DPS builder.
import { IBSCBS_RULES } from "../../../../packages/fiscal-nfse/src/ibsCbs";
import {
  PIS_COFINS_CST,
  PIS_COFINS_RETENTION,
  PIS_COFINS_UNWITHHELD,
} from "../../../../packages/fiscal-nfse/src/pisCofins";
import { formerSimplesApplies, type TaxRegime } from "../../../../packages/fiscal-nfse/src/route";
import type { FieldErrors } from "../lib/field";
import { formatRate } from "../lib/format";
import { exchangeRuleIn, type ExchangeRule, type FullExchangeRule } from "./exchange-rule";
import { decimalText } from "./issuance-draft";

// Draft of the NFS-e issuance profile: labels, conversion from and to the saved profile, the
// client-side validation and the mapping of server rejections to fields. No React here.

type Profile = NonNullable<FunctionReturnType<typeof api.nfseProfiles.get>>;
type SaveArgs = FunctionArgs<typeof api.nfseProfiles.save>;
export type Activity = {
  code: string;
  label: string;
  cnae: string;
  lc116Item: string;
  cTribNac: string;
  nbs: string;
  cTribMun: string;
  /** "yes" also sends `cTribMun` to the Sefin Nacional; a string, as drafts keep only text. */
  cTribMunAtSefin: "" | "yes";
  /** Export only: "yes" puts the taker's country as the place of supply (`cPaisPrestacao`). */
  cPaisPrestacaoFromTaker: "" | "yes";
  /** Export only: "yes" leaves `cPaisResult` out of the DPS. */
  cPaisResultOmitted: "" | "yes";
  ibsCIndOp: string;
  ibsCst: string;
  ibsCClassTrib: string;
  /** Approximate tax percentages (Lei 12.741), as typed: "3,45". Blank is zero. */
  approxTaxFederal: string;
  approxTaxState: string;
  /** Only for a domestic note without an ISS rate; elsewhere the DPS ignores it. */
  approxTaxMunicipal: string;
  /** CST of the PIS/COFINS (`tribFed/piscofins`); empty sends no group. */
  pisCofinsCst: string;
  /** Retention type of the PIS/COFINS, only those without retention; empty leaves it out. */
  pisCofinsRetention: string;
  description: string;
} & Record<ComExtField, string>;
export type Draft = {
  municipalRegistration: string;
  issuerEmail: string;
  municipalityCode: string;
  opSimpNac: SaveArgs["opSimpNac"];
  regApTribSN: NonNullable<SaveArgs["regApTribSN"]>;
  formerSimples: "" | "yes";
  regEspTrib: SaveArgs["regEspTrib"];
  dpsSeries: string;
  campinasDpsSeries: string;
  exchangeQuote: ExchangeRule["quote"];
  exchangeRounding: ExchangeRule["rounding"];
  exchangeReference: FullExchangeRule["reference"];
  activities: Activity[];
};
export const MAX_ACTIVITIES = 50;

export const simplesLabels: Record<SaveArgs["opSimpNac"], string> = {
  1: "Não optante",
  2: "Optante MEI",
  3: "Optante ME/EPP",
};
export const apuracaoLabels: Record<NonNullable<SaveArgs["regApTribSN"]>, string> = {
  1: "Tributos federais e municipal pelo Simples Nacional",
  2: "Tributos federais pelo Simples Nacional e ISSQN fora dele",
  3: "Tributos federais e municipal fora do Simples Nacional",
};
export const regimeLabels: Record<SaveArgs["regEspTrib"], string> = {
  0: "Nenhum",
  1: "Ato cooperado (cooperativa)",
  2: "Estimativa",
  3: "Microempresa municipal",
  4: "Notário ou registrador",
  5: "Profissional autônomo",
  6: "Sociedade de profissionais",
};
export const profileMessages: Record<string, string> = {
  INVALID_MUNICIPAL_REGISTRATION:
    "A inscrição municipal aceita até 15 letras ou números. Pontos e traços são removidos.",
  INVALID_MUNICIPALITY_CODE: "Informe o código IBGE do município com sete dígitos.",
  MUNICIPALITY_STATE_MISMATCH:
    "O código IBGE precisa ser de um município da UF cadastrada no endereço da empresa.",
  INVALID_SIMPLES:
    "O regime de apuração do Simples Nacional só vale para optantes ME/EPP e é obrigatório para eles.",
  INVALID_FORMER_SIMPLES:
    "A permanência no Emissor Nacional só vale para não optante do Simples Nacional em São Paulo.",
  INVALID_DPS_SERIES: "A série da DPS tem de um a cinco dígitos e não pode ser zero.",
  INVALID_ISSUER_EMAIL: "Informe um e-mail válido do prestador, com até 80 caracteres.",
  INVALID_CAMPINAS_DPS_SERIES:
    "A série de Campinas precisa estar entre 10001 e 49999, a faixa de integração da Prefeitura.",
  INVALID_CTRIBMUN: "O código de tributação municipal tem três dígitos, como 001.",
  INVALID_APPROX_TAX_FEDERAL:
    "O percentual de tributos federais vai de 0 a 100, com até duas casas decimais, como 3,45.",
  INVALID_APPROX_TAX_STATE:
    "O percentual de tributos estaduais vai de 0 a 100, com até duas casas decimais, como 3,45.",
  INVALID_APPROX_TAX_MUNICIPAL:
    "O percentual de tributos municipais vai de 0 a 100, com até duas casas decimais, como 2,01.",
  CTRIBMUN_REQUIRED:
    "Informe o código de tributação municipal para enviá-lo também à Sefin Nacional.",
  NFSE_MUNICIPAL_CODE_UNKNOWN:
    "O município não parametrizou este código de tributação municipal na Sefin Nacional. Confira o código com a contabilidade.",
  INVALID_EXCHANGE_RULE: "Escolha a cotação e o arredondamento da regra de câmbio.",
  INVALID_COMEXT:
    "Escolha os códigos de exportação (comExt) entre as opções da lista; o leiaute não aceita outro valor.",
  INVALID_PISCOFINS_CST: "Escolha o CST do PIS/COFINS da tabela da NFS-e nacional.",
  INVALID_PISCOFINS_RETENTION:
    "O tipo de retenção do PIS/COFINS aceita só PIS/COFINS/CSLL não retidos ou PIS/COFINS não retidos.",
  INVALID_IBSCBS:
    "A classificação IBS/CBS exige os três campos: indicador da operação (6 dígitos), CST (3 dígitos) e classificação tributária (6 dígitos).",
  ACTIVITIES_REQUIRED: "Cadastre ao menos uma atividade.",
  TOO_MANY_ACTIVITIES: `O perfil aceita até ${MAX_ACTIVITIES} atividades.`,
  INVALID_ACTIVITY_CODE:
    "O código interno tem até 40 letras, números, ponto, hífen ou sublinhado, sem espaços.",
  INVALID_ACTIVITY_LABEL: "Informe um rótulo de até 80 caracteres.",
  INVALID_CNAE: "O CNAE tem sete dígitos, como 6202-3/00.",
  INVALID_LC116_ITEM: "Informe o item da LC 116 no formato 01.05.",
  INVALID_CTRIBNAC: "O código de tributação nacional tem seis dígitos, como 01.05.01.",
  ACTIVITY_CODES_MISMATCH:
    "O código de tributação nacional precisa começar pelo item da LC 116 informado.",
  INVALID_NBS: "O código NBS tem nove dígitos, como 1.1103.22.00.",
  INVALID_ACTIVITY_DESCRIPTION: "A descrição padrão aceita até 1000 caracteres.",
  DUPLICATE_ACTIVITY:
    "Atividade repetida: o código interno ou a mesma classificação fiscal já aparece na lista.",
  NFSE_PROFILE_CHANGED:
    "O perfil mudou em outra sessão. Confira os dados atualizados antes de salvar novamente.",
  DEMONSTRATION_READ_ONLY: "Os dados de demonstração não podem ser alterados.",
  ACCESS_DENIED: "Seu acesso mudou ou esta ação não está disponível para seu papel.",
  UNAUTHENTICATED: "Sua sessão terminou. Entre novamente para continuar.",
};
export function profileError(error: unknown) {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const index =
    data && typeof data === "object" && "activity" in data && typeof data.activity === "number"
      ? data.activity
      : null;
  // The municipal parameters check (#815) names the code and the date of the reading it used.
  const detail =
    data &&
    typeof data === "object" &&
    "code" in data &&
    data.code === "NFSE_MUNICIPAL_CODE_UNKNOWN" &&
    "message" in data &&
    typeof data.message === "string"
      ? data.message
      : null;
  const message =
    detail ??
    messageForError(
      error,
      profileMessages,
      "Não foi possível salvar. Confira sua conexão e tente novamente.",
      REFUSED_FALLBACK,
    );
  return index === null ? message : `Atividade ${index + 1}: ${message}`;
}
export const emptyActivity: Activity = {
  code: "",
  label: "",
  cnae: "",
  lc116Item: "",
  cTribNac: "",
  nbs: "",
  cTribMun: "",
  cTribMunAtSefin: "",
  cPaisPrestacaoFromTaker: "",
  cPaisResultOmitted: "",
  ibsCIndOp: "",
  ibsCst: "",
  ibsCClassTrib: "",
  approxTaxFederal: "",
  approxTaxState: "",
  approxTaxMunicipal: "",
  ...COM_EXT_DEFAULT_CODES,
  pisCofinsCst: "",
  pisCofinsRetention: "",
  description: "",
};
const yes = (option: boolean | undefined) => (option ? ("yes" as const) : ("" as const));
/** A stored percentage as the form shows it: "3.45" → "3,45"; zero or absent is blank. */
const typedRate = (rate: string | undefined) =>
  !rate || rate === "0.00" ? "" : rate.replace(".", ",");
export function draftOf(profile: Profile | null): Draft {
  return {
    municipalRegistration: profile?.municipalRegistration ?? "",
    issuerEmail: profile?.issuerEmail ?? "",
    municipalityCode: profile?.municipalityCode ?? "",
    opSimpNac: profile?.opSimpNac ?? 1,
    regApTribSN: profile?.regApTribSN ?? 1,
    formerSimples: yes(profile?.formerSimples),
    regEspTrib: profile?.regEspTrib ?? 0,
    dpsSeries: profile?.dpsSeries ?? "",
    campinasDpsSeries: profile?.campinasDpsSeries ?? "",
    exchangeQuote: exchangeRuleIn(profile).quote,
    exchangeRounding: exchangeRuleIn(profile).rounding,
    exchangeReference: exchangeRuleIn(profile).reference,
    activities: profile?.activities.map(
      ({
        ibsCbs,
        cTribMunAtSefin,
        cPaisPrestacaoFromTaker,
        cPaisResultOmitted,
        approxTaxRates,
        comExt,
        pisCofins,
        ...a
      }) => ({
        ...a,
        ...COM_EXT_DEFAULT_CODES,
        ...(comExt &&
          Object.fromEntries(COM_EXT_FIELDS.map((field) => [field, String(comExt[field])]))),
        nbs: a.nbs ?? "",
        cTribMun: a.cTribMun ?? "",
        cTribMunAtSefin: yes(cTribMunAtSefin),
        cPaisPrestacaoFromTaker: yes(cPaisPrestacaoFromTaker),
        cPaisResultOmitted: yes(cPaisResultOmitted),
        ibsCIndOp: ibsCbs?.cIndOp ?? "",
        ibsCst: ibsCbs?.cst ?? "",
        ibsCClassTrib: ibsCbs?.cClassTrib ?? "",
        approxTaxFederal: typedRate(approxTaxRates?.federal),
        approxTaxState: typedRate(approxTaxRates?.state),
        approxTaxMunicipal: typedRate(approxTaxRates?.municipal),
        pisCofinsCst: pisCofins?.cst ?? "",
        pisCofinsRetention: pisCofins?.tpRetPisCofins ?? "",
        description: a.description ?? "",
      }),
    ) ?? [{ ...emptyActivity }],
  };
}
/** The declaration exists only where the route reads it; hidden, it is not sent. */
export const formerSimplesShown = (draft: Pick<Draft, "opSimpNac" | "municipalityCode">) =>
  draft.opSimpNac === 1 && formerSimplesApplies(draft.municipalityCode.trim());
export const FORMER_SIMPLES_LABEL = "Saiu do Simples Nacional e continua no Emissor Nacional";
export function argsOf(draft: Draft) {
  return {
    ...(draft.municipalRegistration.trim()
      ? { municipalRegistration: draft.municipalRegistration }
      : {}),
    ...(draft.issuerEmail.trim() ? { issuerEmail: draft.issuerEmail } : {}),
    municipalityCode: draft.municipalityCode,
    opSimpNac: draft.opSimpNac,
    ...(draft.opSimpNac === 3 ? { regApTribSN: draft.regApTribSN } : {}),
    ...(formerSimplesShown(draft) && draft.formerSimples === "yes" ? { formerSimples: true } : {}),
    regEspTrib: draft.regEspTrib,
    dpsSeries: draft.dpsSeries,
    ...(draft.campinasDpsSeries.trim() ? { campinasDpsSeries: draft.campinasDpsSeries } : {}),
    // The server stores the default rule as no rule at all.
    exchangeRule: {
      quote: draft.exchangeQuote,
      rounding: draft.exchangeRounding,
      reference: draft.exchangeReference,
    },
    activities: draft.activities.map(
      ({
        nbs,
        cTribMun,
        cTribMunAtSefin,
        cPaisPrestacaoFromTaker,
        cPaisResultOmitted,
        ibsCIndOp,
        ibsCst,
        ibsCClassTrib,
        approxTaxFederal,
        approxTaxState,
        approxTaxMunicipal,
        pisCofinsCst,
        pisCofinsRetention,
        description,
        mdPrestacao,
        vincPrest,
        mecAFComexP,
        mecAFComexT,
        movTempBens,
        mdic,
        ...activity
      }) => ({
        ...activity,
        ...(nbs.trim() ? { nbs } : {}),
        ...(cTribMun.trim() ? { cTribMun } : {}),
        // Sent even without the code, so the server names the missing one.
        ...(cTribMunAtSefin === "yes" ? { cTribMunAtSefin: true } : {}),
        ...(cPaisPrestacaoFromTaker === "yes" ? { cPaisPrestacaoFromTaker: true } : {}),
        ...(cPaisResultOmitted === "yes" ? { cPaisResultOmitted: true } : {}),
        // Any of the three fields sends the group, so the server names an incomplete one.
        ...(ibsCIndOp.trim() || ibsCst.trim() || ibsCClassTrib.trim()
          ? { ibsCbs: { cIndOp: ibsCIndOp, cst: ibsCst, cClassTrib: ibsCClassTrib } }
          : {}),
        // Any percentage sends the group, a blank one as zero; the server drops it all at zero.
        ...(approxTaxFederal.trim() || approxTaxState.trim() || approxTaxMunicipal.trim()
          ? {
              approxTaxRates: {
                federal: decimalText(approxTaxFederal) || "0",
                state: decimalText(approxTaxState) || "0",
                ...(approxTaxMunicipal.trim()
                  ? { municipal: decimalText(approxTaxMunicipal) }
                  : {}),
              },
            }
          : {}),
        // Always sent: the server stores the defaults as no group at all.
        comExt: {
          mdPrestacao: Number(mdPrestacao),
          vincPrest: Number(vincPrest),
          mecAFComexP,
          mecAFComexT,
          movTempBens: Number(movTempBens),
          mdic: Number(mdic),
        },
        // The retention alone also sends the group, so the server names the missing CST.
        ...(pisCofinsCst || pisCofinsRetention
          ? {
              pisCofins: {
                cst: pisCofinsCst,
                ...(pisCofinsRetention ? { tpRetPisCofins: pisCofinsRetention } : {}),
              },
            }
          : {}),
        ...(description.trim() ? { description } : {}),
      }),
    ),
  };
}

export const activityFields: Array<{
  key: Exclude<
    keyof Activity,
    "description" | ActivityOption | ComExtField | "pisCofinsCst" | "pisCofinsRetention"
  >;
  label: string;
  help?: string;
  max: number;
  numeric?: boolean;
  /** Decimal number with a comma: the phone keyboard needs it, unlike the codes. */
  decimal?: boolean;
  optional?: boolean;
}> = [
  {
    key: "code",
    label: "Código interno",
    help: "Identifica a atividade nos pedidos de emissão.",
    max: 40,
  },
  { key: "label", label: "Rótulo", max: 80 },
  { key: "cnae", label: "CNAE", help: "Sete dígitos, como 6202-3/00.", max: 10, numeric: true },
  {
    key: "lc116Item",
    label: "Item da LC 116",
    help: "Formato 01.05.",
    max: 5,
    numeric: true,
  },
  {
    key: "cTribNac",
    label: "Código de tributação nacional",
    help: "Seis dígitos, começando pelo item da LC 116.",
    max: 8,
    numeric: true,
  },
  {
    key: "nbs",
    label: "Código NBS (opcional)",
    help: "Nove dígitos. Alguns municípios exigem, como Campinas.",
    max: 12,
    numeric: true,
    optional: true,
  },
  {
    key: "cTribMun",
    label: "Código de tributação municipal (opcional)",
    help: "Três dígitos que o município acrescenta ao código nacional, como 001. Campinas exige.",
    max: 3,
    numeric: true,
    optional: true,
  },
  {
    key: "ibsCIndOp",
    label: "IBS/CBS: indicador da operação (opcional)",
    help: "Seis dígitos (Anexo VII da NT 005/2025), como 100501.",
    max: 6,
    numeric: true,
    optional: true,
  },
  {
    key: "ibsCst",
    label: "IBS/CBS: CST (opcional)",
    help: "Três dígitos, como 000. Confirme com a contabilidade.",
    max: 3,
    numeric: true,
    optional: true,
  },
  {
    key: "ibsCClassTrib",
    label: "IBS/CBS: classificação tributária (opcional)",
    help: "Seis dígitos (Anexo VI da NT 005/2025), como 000001.",
    max: 6,
    numeric: true,
    optional: true,
  },
  {
    key: "approxTaxFederal",
    label: "Tributos federais aproximados, em % (opcional)",
    help: "Lei 12.741: o percentual vira valor sobre o serviço em cada nota. Em branco, 0.",
    max: 6,
    numeric: true,
    decimal: true,
    optional: true,
  },
  {
    key: "approxTaxState",
    label: "Tributos estaduais aproximados, em % (opcional)",
    help: "Lei 12.741: o percentual vira valor sobre o serviço em cada nota. Em branco, 0.",
    max: 6,
    numeric: true,
    decimal: true,
    optional: true,
  },
  {
    key: "approxTaxMunicipal",
    label: "Tributos municipais aproximados, em % (opcional)",
    help: "Lei 12.741: só para nota nacional sem alíquota de ISS, como a do Simples sem retenção. Com alíquota, vale o ISS calculado. Em branco, 0.",
    max: 6,
    numeric: true,
    decimal: true,
    optional: true,
  },
];

/**
 * "a partir da competência 10/2026". The server decides by `dCompet`, which always falls inside
 * the competence month, so a rule that starts on the 1st reads exactly as a competence; any other
 * start keeps the full date.
 */
function fromDate(since: string) {
  const [year, month, day] = since.split("-");
  return day === "01"
    ? `a partir da competência ${month}/${year}`
    : `a partir de ${day}/${month}/${year}`;
}
const listed = (items: readonly string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} e ${items.at(-1)}` : (items[0] ?? "");

/**
 * When issuing needs the IBS/CBS classification, for the regime chosen in the form, written from
 * `IBSCBS_RULES`, the table the server applies on acceptance. The profile saves without it. The
 * export line appears only once some export of the regime would be refused
 * (`ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`).
 */
export function ibsCbsNote(opSimpNac: Draft["opSimpNac"], today: string, rules = IBSCBS_RULES) {
  const regime: TaxRegime = opSimpNac === 1 ? "nao-optante" : "simples-nacional";
  const own = rules.filter((rule) => rule.regimes.includes(regime));
  const general = own.find((rule) => !rule.subitens);
  // Subitems with a start of their own, grouped by that start, in the order of the table.
  const exceptions = new Map<string, string[]>();
  for (const rule of own)
    if (rule.subitens && rule.since !== general?.since)
      exceptions.set(rule.since, [...(exceptions.get(rule.since) ?? []), ...rule.subitens]);
  const who = regime === "nao-optante" ? "Para não optante" : "Para optante do Simples Nacional";
  const when = [
    general ? fromDate(general.since) : "",
    ...[...exceptions].map(([since, subitens]) => {
      const scope = `${subitens.length > 1 ? "nos subitens" : "no subitem"} ${listed(subitens)}`;
      return general ? `ou ${fromDate(since)} ${scope}` : `${fromDate(since)} ${scope}`;
    }),
  ]
    .filter(Boolean)
    .join(", ");
  const first = own.map((rule) => rule.since).sort()[0];
  return {
    requirement: `${who}, a emissão exige a classificação IBS/CBS ${when}. No canal de Campinas, ela é sempre exigida.`,
    export:
      first !== undefined && today >= first
        ? "Exportação que já exige a classificação ainda não é emitida."
        : null,
  };
}

export const activityId = (index: number, key: keyof Activity) => `nfse-activity-${index}-${key}`;
export const CTRIBMUN_AT_SEFIN_LABEL = "Enviar o código municipal também à Sefin Nacional";
/** The activity's checkboxes, by key, with the label the form and the conflict list show. */
export const activityOptionLabels = {
  cTribMunAtSefin: CTRIBMUN_AT_SEFIN_LABEL,
  cPaisPrestacaoFromTaker: "Local da prestação no país do tomador",
  cPaisResultOmitted: "Omitir o país do resultado (cPaisResult)",
} as const;
export type ActivityOption = keyof typeof activityOptionLabels;
/** The export group (`comExt`) of an activity, in the order of the DPS. */
export const comExtLabels: Record<ComExtField, string> = {
  mdPrestacao: "Modo de prestação",
  vincPrest: "Vínculo com o tomador",
  mecAFComexP: "Mecanismo de apoio do prestador",
  mecAFComexT: "Mecanismo de apoio do tomador",
  movTempBens: "Movimentação temporária de bens",
  mdic: "Envio ao MDIC",
};
/** Whether the activity's export group differs from the defaults the DPS always had. */
export const comExtChanged = (activity: Activity) =>
  COM_EXT_FIELDS.some((field) => activity[field] !== COM_EXT_DEFAULT_CODES[field]);

/** The PIS/COFINS selects of an activity: label and options, the empty one first. */
export const pisCofinsFields = {
  pisCofinsCst: {
    label: "PIS/COFINS: CST",
    empty: "Não informar",
    // Sorted: integer-like keys ("49") would otherwise come before "00".
    options: Object.entries(PIS_COFINS_CST)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([code, text]) => [code, `${code} · ${text}`]),
  },
  pisCofinsRetention: {
    label: "PIS/COFINS: tipo de retenção",
    empty: "Não informar",
    options: PIS_COFINS_UNWITHHELD.map((code) => [code, `${code} · ${PIS_COFINS_RETENTION[code]}`]),
  },
} satisfies Record<
  "pisCofinsCst" | "pisCofinsRetention",
  { label: string; empty: string; options: Array<[string, string]> }
>;
/** "CST 00 · PIS/COFINS Não Retidos", as the profile summary shows it. */
export function pisCofinsText(cst: string, retention: string) {
  return `CST ${cst}${retention ? ` · ${PIS_COFINS_RETENTION[retention] ?? retention}` : ""}`;
}
/**
 * What the DPS will carry of the activity's approximate taxes and PIS/COFINS, for the issuance
 * form. `municipal` says where `vTotTribMun` comes from, as `issuanceDps.ts` decides it: the ISS
 * of the request, nothing (export), the profile's percentage, or not known yet.
 */
export function activityTaxText(
  { approxTaxRates: rates, pisCofins }: Profile["activities"][number],
  municipal: "iss" | "none" | "profile" | "pending",
) {
  const municipalText = {
    iss: "pelo ISS calculado",
    none: formatRate("0.00"),
    profile: formatRate(rates?.municipal ?? "0.00"),
    pending: "conforme o destino da nota",
  }[municipal];
  return `Tributos aproximados, sobre o valor do serviço: federais ${formatRate(rates?.federal ?? "0.00")} · estaduais ${formatRate(rates?.state ?? "0.00")} · municipais ${municipalText}. PIS/COFINS: ${pisCofins ? pisCofinsText(pisCofins.cst, pisCofins.tpRetPisCofins ?? "") : "não informado"}. Para mudar, edite a atividade no perfil NFS-e.`;
}
const profileFieldLabels: Array<[id: string, label: string]> = [
  ["nfse-municipality", "Código IBGE do município"],
  ["nfse-registration", "Inscrição municipal"],
  ["nfse-simples", "Situação no Simples Nacional"],
  ["nfse-apuracao", "Regime de apuração no Simples Nacional"],
  ["nfse-former-simples", FORMER_SIMPLES_LABEL],
  ["nfse-regime", "Regime especial de tributação"],
  ["nfse-series", "Série da DPS"],
  ["nfse-campinas-series", "Série da DPS em Campinas"],
  ["nfse-email", "E-mail do prestador"],
  ["nfse-exchange-quote", "Cotação PTAX"],
  ["nfse-exchange-rounding", "Arredondamento em reais"],
  ["nfse-exchange-reference", "Data de referência da PTAX"],
];
/** Element id → label, in form order, for the error summary. */
export function fieldOrder(draft: Draft): Array<[string, string]> {
  return [
    ...profileFieldLabels,
    ...draft.activities.flatMap((_, index) => [
      ...activityFields.map((field): [string, string] => [
        activityId(index, field.key),
        `Atividade ${index + 1}, ${field.label.replace(" (opcional)", "")}`,
      ]),
      // The PIS/COFINS selects come before the export group in the form.
      ...(["pisCofinsCst", "pisCofinsRetention"] as const).map((key): [string, string] => [
        activityId(index, key),
        `Atividade ${index + 1}, ${pisCofinsFields[key].label}`,
      ]),
      ...COM_EXT_FIELDS.map((field): [string, string] => [
        activityId(index, field),
        `Atividade ${index + 1}, exportação: ${comExtLabels[field].toLowerCase()}`,
      ]),
      [activityId(index, "description"), `Atividade ${index + 1}, descrição padrão`] as [
        string,
        string,
      ],
    ]),
  ];
}

/**
 * The server rules (`platform/convex/lib/nfseProfile.ts`) applied to every field at once, so
 * the form points all problems before sending. The server still decides.
 */
export function validateProfile(draft: Draft, companyState: string): FieldErrors {
  const errors: FieldErrors = {};
  const registration = digits(draft.municipalRegistration).toUpperCase();
  if (registration && !/^[0-9A-Z]{1,15}$/.test(registration))
    errors["nfse-registration"] = profileMessages.INVALID_MUNICIPAL_REGISTRATION!;
  const municipality = draft.municipalityCode.trim();
  if (!municipality) errors["nfse-municipality"] = "Informe o código IBGE do município.";
  else if (!validMunicipalityCode(municipality))
    errors["nfse-municipality"] = profileMessages.INVALID_MUNICIPALITY_CODE!;
  else if (municipalityState(municipality) !== companyState)
    errors["nfse-municipality"] =
      `O código IBGE precisa ser de um município de ${companyState}, a UF cadastrada no endereço da empresa.`;
  const email = draft.issuerEmail.trim();
  if (email && !validEmail(email)) errors["nfse-email"] = profileMessages.INVALID_ISSUER_EMAIL!;
  const series = draft.dpsSeries.trim();
  if (!series) errors["nfse-series"] = "Informe a série da DPS.";
  else if (!/^\d{1,5}$/.test(series) || !Number(series))
    errors["nfse-series"] = profileMessages.INVALID_DPS_SERIES!;
  const campinas = draft.campinasDpsSeries.trim();
  if (campinas && !campinasSeries(campinas))
    errors["nfse-campinas-series"] = profileMessages.INVALID_CAMPINAS_DPS_SERIES!;
  // The selects only offer valid values; this mirrors the server for a recovered draft.
  if (!["sale", "purchase"].includes(draft.exchangeQuote))
    errors["nfse-exchange-quote"] = profileMessages.INVALID_EXCHANGE_RULE!;
  if (!["half-up", "truncate"].includes(draft.exchangeRounding))
    errors["nfse-exchange-rounding"] = profileMessages.INVALID_EXCHANGE_RULE!;
  if (!["issue", "invoice"].includes(draft.exchangeReference))
    errors["nfse-exchange-reference"] = profileMessages.INVALID_EXCHANGE_RULE!;
  const codes = new Set<string>();
  draft.activities.forEach((activity, index) => {
    const set = (key: keyof Activity, message: string) => {
      errors[activityId(index, key)] ??= message;
    };
    const code = activity.code.trim();
    if (!code) set("code", "Informe o código interno da atividade.");
    else if (code.length > 40 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(code))
      set("code", profileMessages.INVALID_ACTIVITY_CODE!);
    else if (codes.has(code.toUpperCase()))
      set("code", "Este código interno já aparece em outra atividade.");
    codes.add(code.toUpperCase());
    if (!activity.label.trim()) set("label", "Informe o rótulo da atividade.");
    else if (activity.label.trim().length > 80)
      set("label", profileMessages.INVALID_ACTIVITY_LABEL!);
    if (!activity.cnae.trim()) set("cnae", "Informe o CNAE da atividade.");
    else if (!/^\d{7}$/.test(digits(activity.cnae))) set("cnae", profileMessages.INVALID_CNAE!);
    const item = lc116Item(activity.lc116Item);
    if (!activity.lc116Item.trim()) set("lc116Item", "Informe o item da LC 116.");
    else if (!item) set("lc116Item", profileMessages.INVALID_LC116_ITEM!);
    const cTribNac = digits(activity.cTribNac);
    if (!cTribNac) set("cTribNac", "Informe o código de tributação nacional.");
    else if (!/^\d{6}$/.test(cTribNac)) set("cTribNac", profileMessages.INVALID_CTRIBNAC!);
    else if (item && !cTribNacMatchesItem(cTribNac, item))
      set("cTribNac", profileMessages.ACTIVITY_CODES_MISMATCH!);
    if (activity.nbs.trim() && !/^\d{9}$/.test(digits(activity.nbs)))
      set("nbs", profileMessages.INVALID_NBS!);
    if (activity.cTribMun.trim() && !/^\d{3}$/.test(digits(activity.cTribMun)))
      set("cTribMun", profileMessages.INVALID_CTRIBMUN!);
    else if (activity.cTribMunAtSefin && !activity.cTribMun.trim())
      set("cTribMun", profileMessages.CTRIBMUN_REQUIRED!);
    const ibs = [activity.ibsCIndOp, activity.ibsCst, activity.ibsCClassTrib].map(digits);
    if (ibs.some(Boolean)) {
      const missing = "A classificação IBS/CBS exige os três campos.";
      if (!/^\d{6}$/.test(ibs[0]!))
        set("ibsCIndOp", ibs[0] ? "O indicador da operação tem seis dígitos." : missing);
      if (!/^\d{3}$/.test(ibs[1]!)) set("ibsCst", ibs[1] ? "O CST tem três dígitos." : missing);
      if (!/^\d{6}$/.test(ibs[2]!))
        set("ibsCClassTrib", ibs[2] ? "A classificação tributária tem seis dígitos." : missing);
    }
    for (const [key, code] of [
      ["approxTaxFederal", "INVALID_APPROX_TAX_FEDERAL"],
      ["approxTaxState", "INVALID_APPROX_TAX_STATE"],
      ["approxTaxMunicipal", "INVALID_APPROX_TAX_MUNICIPAL"],
    ] as const) {
      const rate = decimalText(activity[key]);
      if (rate && !approxTaxRate(rate)) set(key, profileMessages[code]!);
    }
    // The selects only offer valid codes; this mirrors the server for a recovered draft.
    for (const field of COM_EXT_FIELDS)
      if (!comExtChoiceValid(field, activity[field])) set(field, profileMessages.INVALID_COMEXT!);
    // The selects only offer valid codes; this mirrors the server for a recovered draft.
    if (activity.pisCofinsRetention && !activity.pisCofinsCst)
      set("pisCofinsCst", "Escolha o CST do PIS/COFINS para informar o tipo de retenção.");
    else if (activity.pisCofinsCst && !Object.hasOwn(PIS_COFINS_CST, activity.pisCofinsCst))
      set("pisCofinsCst", profileMessages.INVALID_PISCOFINS_CST!);
    if (
      activity.pisCofinsRetention &&
      !(PIS_COFINS_UNWITHHELD as readonly string[]).includes(activity.pisCofinsRetention)
    )
      set("pisCofinsRetention", profileMessages.INVALID_PISCOFINS_RETENTION!);
    if (activity.description.trim().length > 1000)
      set("description", profileMessages.INVALID_ACTIVITY_DESCRIPTION!);
  });
  return errors;
}

const profileTargets: Record<string, string> = {
  INVALID_FORMER_SIMPLES: "nfse-former-simples",
  INVALID_MUNICIPAL_REGISTRATION: "nfse-registration",
  INVALID_MUNICIPALITY_CODE: "nfse-municipality",
  MUNICIPALITY_STATE_MISMATCH: "nfse-municipality",
  INVALID_DPS_SERIES: "nfse-series",
  INVALID_ISSUER_EMAIL: "nfse-email",
  INVALID_CAMPINAS_DPS_SERIES: "nfse-campinas-series",
  INVALID_EXCHANGE_RULE: "nfse-exchange-quote",
};
const activityTargets: Record<string, keyof Activity> = {
  INVALID_ACTIVITY_CODE: "code",
  INVALID_ACTIVITY_LABEL: "label",
  INVALID_CNAE: "cnae",
  INVALID_LC116_ITEM: "lc116Item",
  INVALID_CTRIBNAC: "cTribNac",
  ACTIVITY_CODES_MISMATCH: "cTribNac",
  INVALID_NBS: "nbs",
  INVALID_CTRIBMUN: "cTribMun",
  CTRIBMUN_REQUIRED: "cTribMun",
  NFSE_MUNICIPAL_CODE_UNKNOWN: "cTribMun",
  INVALID_IBSCBS: "ibsCIndOp",
  INVALID_APPROX_TAX_FEDERAL: "approxTaxFederal",
  INVALID_APPROX_TAX_STATE: "approxTaxState",
  INVALID_APPROX_TAX_MUNICIPAL: "approxTaxMunicipal",
  INVALID_COMEXT: "mdPrestacao",
  INVALID_PISCOFINS_CST: "pisCofinsCst",
  INVALID_PISCOFINS_RETENTION: "pisCofinsRetention",
  INVALID_ACTIVITY_DESCRIPTION: "description",
  DUPLICATE_ACTIVITY: "code",
};
/** Element the server rejection points to, when it names a field or an activity. */
export function profileErrorField(error: unknown, draft: Draft): string | null {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  if (!data || typeof data !== "object" || !("code" in data)) return null;
  const code = String(data.code);
  if (code === "INVALID_SIMPLES") return draft.opSimpNac === 3 ? "nfse-apuracao" : "nfse-simples";
  if (profileTargets[code]) return profileTargets[code];
  const index = "activity" in data && typeof data.activity === "number" ? data.activity : null;
  // The export group names the code that failed.
  const comExtField =
    code === "INVALID_COMEXT" &&
    "field" in data &&
    COM_EXT_FIELDS.includes(data.field as ComExtField)
      ? (data.field as ComExtField)
      : null;
  if (index !== null && comExtField) return activityId(index, comExtField);
  return index !== null && activityTargets[code] ? activityId(index, activityTargets[code]) : null;
}
