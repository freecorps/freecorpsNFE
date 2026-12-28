/**
 * Pedido de emissão da NF-e 55 no recorte da ADR 0016, §1: venda de mercadoria dentro da UF
 * (CFOP 5102) a contribuinte identificado por CNPJ, emitente no regime normal (CRT 3) ou no Simples
 * Nacional (CRT 1).
 *
 * O integrador informa valores e grupos tributários; aqui só se confere forma, conjunto fechado
 * de grupos e coerência. Nada é calculado: valor incoerente é recusado com o código e o campo,
 * antes de qualquer reserva de número. Os grupos aceitos e as regras estão em
 * docs/plataforma/NFE-ISSUANCE.md.
 */
import {
  accessKeyStates,
  add,
  decimal,
  multiply,
  normalizeCnpj,
  quantize,
  type ExactDecimal,
} from "@freecorps/fiscal-core";
import { fail, LIMITS } from "../errors.js";

export interface NfeAddress {
  street: string;
  number: string;
  complement?: string;
  district: string;
  /** Código IBGE do município, 7 dígitos; os dois primeiros são a UF. */
  cityCode: string;
  cityName: string;
  /** Sigla da UF. */
  state: string;
  postalCode: string;
  phone?: string;
}

export interface NfeIssuer {
  cnpj: string;
  name: string;
  tradeName?: string;
  stateRegistration: string;
  /** Código de regime tributário: 1 (Simples Nacional) ou 3 (regime normal). */
  taxRegime: string;
  /** Só no CRT 1: opção pelo regime regular do IBS e da CBS (`tpRegimeIBSCBS` 1). */
  regularIbsCbs?: boolean;
  address: NfeAddress;
}

export interface NfeRecipient {
  cnpj: string;
  name: string;
  stateRegistration: string;
  email?: string;
  address: NfeAddress;
}

export type NfeIcms =
  | { cst: "00"; origin: string; base: string; rate: string; amount: string }
  | {
      cst: "20";
      origin: string;
      baseReduction: string;
      base: string;
      rate: string;
      amount: string;
    }
  | { cst: "40" | "41"; origin: string }
  /** CRT 1: o `cst` leva o CSOSN do grupo `ICMSSN102`, sem valores de ICMS. */
  | { cst: "102" | "103" | "300" | "400"; origin: string };

/**
 * PIS ou COFINS: tributado por alíquota (01, 02), não tributado (04, 06, 07, 08, 09) ou, só no
 * CRT 1, outras operações por alíquota (49, 99).
 */
export type NfeContribution =
  | { cst: "01" | "02" | "49" | "99"; base: string; rate: string; amount: string }
  | { cst: "04" | "06" | "07" | "08" | "09" };

/** IBS e CBS com tributação integral (CST 000, cClassTrib 000001). */
export interface NfeIbsCbs {
  cst: "000";
  classification: "000001";
  base: string;
  stateRate: string;
  stateAmount: string;
  municipalRate: string;
  municipalAmount: string;
  ibsAmount: string;
  cbsRate: string;
  cbsAmount: string;
}

/**
 * IBS e CBS do Simples Nacional sem regime regular (`gTribSN`, NT 2026.005), com as alíquotas
 * efetivas e os valores que o integrador apurou.
 */
export interface NfeIbsCbsSimples {
  cst: "000";
  classification: "000001";
  ibsRate: string;
  ibsAmount: string;
  cbsRate: string;
  cbsAmount: string;
}

export interface NfeItem {
  code: string;
  /** GTIN-8, 12, 13 ou 14; sem ele, `SEM GTIN`. */
  gtin?: string;
  description: string;
  ncm: string;
  cfop: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  total: string;
  /** Frete, seguro, desconto e outras despesas: ausentes quando não há valor, nunca zero. */
  freight?: string;
  insurance?: string;
  discount?: string;
  other?: string;
  icms: NfeIcms;
  pis: NfeContribution;
  cofins: NfeContribution;
  /** `cAtivSN`, só no CRT 1; obrigatório com qualquer grupo de IBS e CBS. */
  simplesActivity?: "01";
  /** Obrigatório no CRT 3 e no CRT 1 com regime regular; recusado no CRT 1 sem ele. */
  ibsCbs?: NfeIbsCbs;
  /** Só no CRT 1 sem regime regular; obrigatório a partir de `SIMPLES_IBSCBS_FROM`. */
  ibsCbsSimples?: NfeIbsCbsSimples;
}

/** Totais que o integrador declara; a conferência os compara com os itens. */
export interface NfeTotals {
  icmsBase: string;
  icms: string;
  products: string;
  freight: string;
  insurance: string;
  discount: string;
  pis: string;
  cofins: string;
  other: string;
  invoice: string;
  ibsCbsBase: string;
  ibsState: string;
  ibsMunicipal: string;
  ibs: string;
  cbs: string;
  /** Totais do `gTribSN`; obrigatórios quando os itens levam `ibsCbsSimples`. */
  ibsSimples?: string;
  cbsSimples?: string;
}

export interface NfePayment {
  method: string;
  amount: string;
}

export interface NfeIssueRequest {
  operationNature: string;
  /** Indicador de presença do comprador: 1, 2, 3 ou 9. */
  presence: string;
  issuer: NfeIssuer;
  recipient: NfeRecipient;
  items: NfeItem[];
  totals: NfeTotals;
  /** 0: frete por conta do emitente; 9: sem frete. */
  freightMode: "0" | "9";
  payments: NfePayment[];
  additionalInfo?: string;
  technicalResponsible?: { cnpj: string; contact: string; email: string; phone: string };
}

/**
 * Data de emissão (de Brasília) a partir da qual a NF-e do Simples sai com o grupo de IBS e CBS:
 * Ato Conjunto RFB/CGIBS nº 4/2026, art. 1º, § 1º, II, com a redação do nº 7/2026.
 */
export const SIMPLES_IBSCBS_FROM = "2027-03-01";

/** Grupos e códigos aceitos nesta entrega, publicados no documento da emissão. */
export const ACCEPTED = {
  taxRegimes: ["1", "3"],
  cfops: ["5102"],
  /** Por regime: CST no regime normal, CSOSN no Simples (regras 590 e 591 do MOC). */
  icms: { "1": ["102", "103", "300", "400"], "3": ["00", "20", "40", "41"] },
  icmsOrigins: ["0", "1", "2", "3", "4", "5", "6", "7", "8"],
  contributions: {
    "1": ["01", "02", "04", "06", "07", "08", "09", "49", "99"],
    "3": ["01", "02", "04", "06", "07", "08", "09"],
  },
  ibsCbs: [{ cst: "000", classification: "000001" }],
  /** `cAtivSN`: a revenda de mercadoria, a única atividade do CFOP 5102 com ICMS. */
  simplesActivities: ["01"],
  presence: ["1", "2", "3", "9"],
  freightModes: ["0", "9"],
  payments: ["01", "02", "05", "15", "16"],
} as const;

const AMOUNT = /^(?:0|0\.\d{2}|[1-9]\d{0,12}(?:\.\d{2})?)$/; // TDec_1302
const RATE = /^(?:0|0\.\d{2,4}|[1-9]\d{0,2}(?:\.\d{2,4})?)$/; // TDec_0302a04
const QUANTITY = /^(?:0|0\.\d{1,4}|[1-9]\d{0,10}(?:\.\d{1,4})?)$/; // TDec_1104v
const UNIT_PRICE = /^(?:0|0\.\d{1,10}|[1-9]\d{0,10}(?:\.\d{1,10})?)$/; // TDec_1110v
/** TString: só Latin-1 imprimível, sem espaço nas pontas (o XSD recusaria depois). */
const TEXT = /^[!-\u00FF](?:[ -\u00FF]*[!-\u00FF])?$/;

function text(value: unknown, max: number, field: string, min = 1): string {
  if (
    typeof value !== "string" ||
    value.length < min ||
    value.length > max ||
    !TEXT.test(value) ||
    /[\u007F-\u009F]/.test(value)
  )
    fail("NFE_ISSUE_TEXT_INVALID", field);
  return value;
}
function optionalText(value: unknown, max: number, field: string): string | undefined {
  return value === undefined ? undefined : text(value, max, field);
}
function pattern(value: unknown, re: RegExp, field: string, code = "NFE_ISSUE_FIELD_INVALID") {
  if (typeof value !== "string" || !re.test(value)) fail(code, field);
  return value;
}
function oneOf<T extends string>(
  value: unknown,
  accepted: readonly T[],
  code: string,
  field: string,
) {
  if (typeof value !== "string" || !accepted.includes(value as T)) fail(code, field);
  return value as T;
}
const amount = (value: unknown, field: string) =>
  decimal(pattern(value, AMOUNT, field, "NFE_ISSUE_VALUE_INVALID"));
const rate = (value: unknown, field: string) =>
  decimal(pattern(value, RATE, field, "NFE_ISSUE_VALUE_INVALID"));
const ZERO = decimal("0");
/** TDec_1302Opc: o campo opcional sem valor fica ausente; o XSD recusa o zero escrito. */
function optionalAmount(value: unknown, field: string) {
  if (value === undefined) return ZERO;
  const result = amount(value, field);
  if (result.coefficient === "0") fail("NFE_ISSUE_VALUE_INVALID", field);
  return result;
}

/** E-mail como o XSD o aceita: texto de 6 a 60 caracteres, sem espaço, com um `@`. */
function email(value: unknown, field: string) {
  text(value, 60, field, 6);
  pattern(value, /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/, field);
}

function cnpj(value: unknown, field: string): string {
  if (typeof value !== "string" || normalizeCnpj(value) !== value)
    fail("NFE_ISSUE_CNPJ_INVALID", field);
  return value;
}

/** Dígito verificador GS1 (GTIN-8, 12, 13 e 14). */
function validGtin(value: string): boolean {
  if (!/^(?:\d{8}|\d{12,14})$/.test(value)) return false;
  let sum = 0;
  for (let i = value.length - 2, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3)
    sum += Number(value[i]) * weight;
  return (10 - (sum % 10)) % 10 === Number(value.at(-1));
}

const NEGATIVE_ONE = decimal("-1");
const sum = (values: ExactDecimal[]) => values.reduce(add, ZERO);
const minus = (left: ExactDecimal, right: ExactDecimal) => add(left, multiply(right, NEGATIVE_ONE));
const same = (left: ExactDecimal, right: ExactDecimal) =>
  quantize(minus(left, right), 2, "reject") === "0.00";
const HUNDREDTH = decimal("0.01");
/** base × percentual / 100, exato. */
const percentOf = (base: ExactDecimal, percent: ExactDecimal) =>
  multiply(multiply(base, percent), HUNDREDTH);
/**
 * Regra do MOC 7.0 (nota *4) e da NT 2025.002: o produto arredondado a duas casas, com tolerância
 * de R$ 0,01 para mais ou para menos.
 */
function within(declared: ExactDecimal, product: ExactDecimal): boolean {
  const rounded = decimal(quantize(product, 2, "half-up"));
  return ["-0.01", "0.00", "0.01"].includes(quantize(minus(declared, rounded), 2, "reject"));
}

function address(value: NfeAddress, field: string) {
  if (!value || typeof value !== "object") fail("NFE_ISSUE_FIELD_INVALID", field);
  text(value.street, 60, field + ".street", 2);
  text(value.number, 60, field + ".number");
  optionalText(value.complement, 60, field + ".complement");
  text(value.district, 60, field + ".district", 2);
  pattern(value.cityCode, /^\d{7}$/, field + ".cityCode");
  text(value.cityName, 60, field + ".cityName", 2);
  const code = Object.entries(accessKeyStates).find(([, state]) => state === value.state)?.[0];
  if (!code || code === "91") fail("NFE_ISSUE_STATE_INVALID", field + ".state");
  if (!value.cityCode.startsWith(code)) fail("NFE_ISSUE_CITY_STATE_MISMATCH", field + ".cityCode");
  pattern(value.postalCode, /^\d{8}$/, field + ".postalCode");
  if (value.phone !== undefined) pattern(value.phone, /^\d{6,14}$/, field + ".phone");
  return code;
}

type Regime = (typeof ACCEPTED.taxRegimes)[number];
/** CST de PIS e COFINS que levam base, alíquota e valor (`Aliq` e `Outr` por alíquota). */
const RATED_CONTRIBUTIONS: readonly string[] = ["01", "02", "49", "99"];

function contribution(value: NfeContribution, field: string, regime: Regime) {
  oneOf(value?.cst, ACCEPTED.contributions[regime], "NFE_ISSUE_GROUP_UNSUPPORTED", field + ".cst");
  if (!RATED_CONTRIBUTIONS.includes(value.cst)) return { base: ZERO, amount: ZERO };
  value = value as Extract<NfeContribution, { base: string }>;
  const base = amount(value.base, field + ".base");
  const result = amount(value.amount, field + ".amount");
  if (!within(result, percentOf(base, rate(value.rate, field + ".rate"))))
    fail("NFE_ISSUE_TAX_AMOUNT_MISMATCH", field + ".amount");
  return { base, amount: result };
}

/** Os valores do item que entram nos totais. */
interface ItemFigures {
  icmsBase: ExactDecimal;
  icms: ExactDecimal;
  total: ExactDecimal;
  freight: ExactDecimal;
  insurance: ExactDecimal;
  discount: ExactDecimal;
  other: ExactDecimal;
  pis: ExactDecimal;
  cofins: ExactDecimal;
  ibsCbsBase: ExactDecimal;
  ibsState: ExactDecimal;
  ibsMunicipal: ExactDecimal;
  ibs: ExactDecimal;
  cbs: ExactDecimal;
  ibsSimples: ExactDecimal;
  cbsSimples: ExactDecimal;
}

/** Qual grupo de IBS e CBS os itens da nota levam; o mesmo para todos. */
type IbsCbsMode = "regular" | "simples" | "none";

function ibsCbsMode(request: NfeIssueRequest, regime: Regime, issuedOn: string): IbsCbsMode {
  if (regime === "3" || request.issuer.regularIbsCbs) return "regular";
  return issuedOn >= SIMPLES_IBSCBS_FROM ||
    request.items.some((entry) => entry?.ibsCbsSimples !== undefined)
    ? "simples"
    : "none";
}

const acceptedIbsCbs = (group: { cst: string; classification: string }) =>
  ACCEPTED.ibsCbs.some((g) => g.cst === group.cst && g.classification === group.classification);

/** O grupo do item no modo da nota: o do outro modo é recusado, e o do modo é obrigatório. */
function itemIbsCbs(value: NfeItem, field: string, regime: Regime, mode: IbsCbsMode) {
  const none = {
    ibsCbsBase: ZERO,
    ibsState: ZERO,
    ibsMunicipal: ZERO,
    ibs: ZERO,
    cbs: ZERO,
    ibsSimples: ZERO,
    cbsSimples: ZERO,
  };
  const activity = value.simplesActivity;
  if (regime === "3") {
    if (activity !== undefined) fail("NFE_ISSUE_GROUP_UNSUPPORTED", field + ".simplesActivity");
  } else if (activity !== undefined || mode !== "none")
    oneOf(
      activity,
      ACCEPTED.simplesActivities,
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      field + ".simplesActivity",
    );
  if (mode !== "regular" && value.ibsCbs !== undefined)
    fail("NFE_ISSUE_GROUP_UNSUPPORTED", field + ".ibsCbs");
  if (mode === "none") return none;

  if (mode === "simples") {
    const group = value.ibsCbsSimples;
    const at = field + ".ibsCbsSimples";
    if (!group || !acceptedIbsCbs(group)) fail("NFE_ISSUE_GROUP_UNSUPPORTED", at);
    // A NT 2026.005 não diz a base da alíquota efetiva nem confere o produto; só o percentual
    // zero decide o valor sozinho.
    const effective = (tax: "ibs" | "cbs") => {
      const percent = rate(group[`${tax}Rate`], `${at}.${tax}Rate`);
      const result = amount(group[`${tax}Amount`], `${at}.${tax}Amount`);
      if (percent.coefficient === "0" && result.coefficient !== "0")
        fail("NFE_ISSUE_TAX_AMOUNT_MISMATCH", `${at}.${tax}Amount`);
      return result;
    };
    return { ...none, ibsSimples: effective("ibs"), cbsSimples: effective("cbs") };
  }

  if (value.ibsCbsSimples !== undefined)
    fail("NFE_ISSUE_GROUP_UNSUPPORTED", field + ".ibsCbsSimples");
  const ibsCbs = value.ibsCbs;
  if (!ibsCbs || !acceptedIbsCbs(ibsCbs)) fail("NFE_ISSUE_GROUP_UNSUPPORTED", field + ".ibsCbs");
  const ibsCbsBase = amount(ibsCbs.base, field + ".ibsCbs.base");
  const ibsState = amount(ibsCbs.stateAmount, field + ".ibsCbs.stateAmount");
  const ibsMunicipal = amount(ibsCbs.municipalAmount, field + ".ibsCbs.municipalAmount");
  const ibs = amount(ibsCbs.ibsAmount, field + ".ibsCbs.ibsAmount");
  const cbs = amount(ibsCbs.cbsAmount, field + ".ibsCbs.cbsAmount");
  const rated: Array<[ExactDecimal, string, string]> = [
    [ibsState, ibsCbs.stateRate, "stateAmount"],
    [ibsMunicipal, ibsCbs.municipalRate, "municipalAmount"],
    [cbs, ibsCbs.cbsRate, "cbsAmount"],
  ];
  for (const [declared, percent, name] of rated) {
    const rateField = field + ".ibsCbs." + name.replace("Amount", "Rate");
    if (!within(declared, percentOf(ibsCbsBase, rate(percent, rateField))))
      fail("NFE_ISSUE_TAX_AMOUNT_MISMATCH", field + ".ibsCbs." + name);
  }
  // vIBS é a soma de vIBSUF e vIBSMun (NT 2025.002, UB15), sem tolerância.
  if (!same(ibs, add(ibsState, ibsMunicipal)))
    fail("NFE_ISSUE_TAX_AMOUNT_MISMATCH", field + ".ibsCbs.ibsAmount");
  return { ...none, ibsCbsBase, ibsState, ibsMunicipal, ibs, cbs };
}

function item(value: NfeItem, field: string, regime: Regime, mode: IbsCbsMode): ItemFigures {
  if (!value || typeof value !== "object") fail("NFE_ISSUE_FIELD_INVALID", field);
  text(value.code, 60, field + ".code");
  if (value.gtin !== undefined && (typeof value.gtin !== "string" || !validGtin(value.gtin)))
    fail("NFE_ISSUE_GTIN_INVALID", field + ".gtin");
  text(value.description, 120, field + ".description");
  pattern(value.ncm, /^\d{8}$/, field + ".ncm");
  oneOf(value.cfop, ACCEPTED.cfops, "NFE_ISSUE_OPERATION_UNSUPPORTED", field + ".cfop");
  text(value.unit, 6, field + ".unit");
  const quantity = decimal(
    pattern(value.quantity, QUANTITY, field + ".quantity", "NFE_ISSUE_VALUE_INVALID"),
  );
  const unitPrice = decimal(
    pattern(value.unitPrice, UNIT_PRICE, field + ".unitPrice", "NFE_ISSUE_VALUE_INVALID"),
  );
  const total = amount(value.total, field + ".total");
  if (quantity.coefficient === "0") fail("NFE_ISSUE_VALUE_INVALID", field + ".quantity");
  if (!within(total, multiply(quantity, unitPrice)))
    fail("NFE_ISSUE_ITEM_TOTAL_MISMATCH", field + ".total");

  const icms = value.icms;
  oneOf(icms?.cst, ACCEPTED.icms[regime], "NFE_ISSUE_GROUP_UNSUPPORTED", field + ".icms.cst");
  oneOf(icms.origin, ACCEPTED.icmsOrigins, "NFE_ISSUE_FIELD_INVALID", field + ".icms.origin");
  let icmsBase = ZERO,
    icmsAmount = ZERO;
  if (icms.cst === "00" || icms.cst === "20") {
    if (icms.cst === "20") {
      const reduction = rate(icms.baseReduction, field + ".icms.baseReduction");
      if (reduction.coefficient === "0")
        fail("NFE_ISSUE_VALUE_INVALID", field + ".icms.baseReduction");
    }
    icmsBase = amount(icms.base, field + ".icms.base");
    icmsAmount = amount(icms.amount, field + ".icms.amount");
    if (!within(icmsAmount, percentOf(icmsBase, rate(icms.rate, field + ".icms.rate"))))
      fail("NFE_ISSUE_TAX_AMOUNT_MISMATCH", field + ".icms.amount");
  }
  const pis = contribution(value.pis, field + ".pis", regime);
  const cofins = contribution(value.cofins, field + ".cofins", regime);
  return {
    icmsBase,
    icms: icmsAmount,
    total,
    freight: optionalAmount(value.freight, field + ".freight"),
    insurance: optionalAmount(value.insurance, field + ".insurance"),
    discount: optionalAmount(value.discount, field + ".discount"),
    other: optionalAmount(value.other, field + ".other"),
    pis: pis.amount,
    cofins: cofins.amount,
    ...itemIbsCbs(value, field, regime, mode),
  };
}

/**
 * Confere o pedido inteiro e devolve o código da UF do emitente e o grupo de IBS e CBS da nota.
 * Lança `NfeError` com o código e o caminho do primeiro campo recusado. Roda antes de reservar
 * número: não depende de série, número nem certificado, só da data de emissão em Brasília
 * (`issuedOn`, AAAA-MM-DD), que decide o grupo do Simples.
 */
export function checkNfeRequest(
  request: NfeIssueRequest,
  issuedOn: string,
): { stateCode: string; ibsCbs: IbsCbsMode } {
  if (!request || typeof request !== "object") fail("NFE_ISSUE_FIELD_INVALID", "request");
  text(request.operationNature, 60, "operationNature");
  oneOf(request.presence, ACCEPTED.presence, "NFE_ISSUE_FIELD_INVALID", "presence");
  oneOf(
    request.freightMode,
    ACCEPTED.freightModes,
    "NFE_ISSUE_OPERATION_UNSUPPORTED",
    "freightMode",
  );

  const issuer = request.issuer;
  if (!issuer || typeof issuer !== "object") fail("NFE_ISSUE_FIELD_INVALID", "issuer");
  cnpj(issuer.cnpj, "issuer.cnpj");
  text(issuer.name, 60, "issuer.name", 2);
  optionalText(issuer.tradeName, 60, "issuer.tradeName");
  pattern(issuer.stateRegistration, /^\d{2,14}$/, "issuer.stateRegistration");
  const regime = oneOf(
    issuer.taxRegime,
    ACCEPTED.taxRegimes,
    "NFE_ISSUE_REGIME_UNSUPPORTED",
    "issuer.taxRegime",
  );
  if (issuer.regularIbsCbs && regime !== "1")
    fail("NFE_ISSUE_REGIME_UNSUPPORTED", "issuer.regularIbsCbs");
  const stateCode = address(issuer.address, "issuer.address");

  const recipient = request.recipient;
  if (!recipient || typeof recipient !== "object") fail("NFE_ISSUE_FIELD_INVALID", "recipient");
  cnpj(recipient.cnpj, "recipient.cnpj");
  text(recipient.name, 60, "recipient.name", 2);
  pattern(recipient.stateRegistration, /^\d{2,14}$/, "recipient.stateRegistration");
  if (recipient.email !== undefined) email(recipient.email, "recipient.email");
  // idDest 1: operação interna. Destinatário de outra UF muda CFOP, DIFAL e o recorte.
  if (address(recipient.address, "recipient.address") !== stateCode)
    fail("NFE_ISSUE_OPERATION_UNSUPPORTED", "recipient.address.state");

  if (
    !Array.isArray(request.items) ||
    request.items.length < 1 ||
    request.items.length > LIMITS.items
  )
    fail("NFE_ISSUE_FIELD_INVALID", "items");
  const mode = ibsCbsMode(request, regime, issuedOn);
  const figures = request.items.map((entry, index) => item(entry, `items[${index}]`, regime, mode));

  const totals = request.totals;
  if (!totals || typeof totals !== "object") fail("NFE_ISSUE_FIELD_INVALID", "totals");
  const total = (key: keyof ItemFigures) => sum(figures.map((f) => f[key]));
  const expected: Record<keyof NfeTotals, ExactDecimal> = {
    icmsBase: total("icmsBase"),
    icms: total("icms"),
    products: total("total"),
    freight: total("freight"),
    insurance: total("insurance"),
    discount: total("discount"),
    pis: total("pis"),
    cofins: total("cofins"),
    other: total("other"),
    // vNF do recorte (MOC 7.0, W16-10): sem ST, IPI, II nem serviços.
    invoice: minus(
      sum([total("total"), total("freight"), total("insurance"), total("other")]),
      total("discount"),
    ),
    ibsCbsBase: total("ibsCbsBase"),
    ibsState: total("ibsState"),
    ibsMunicipal: total("ibsMunicipal"),
    ibs: total("ibs"),
    cbs: total("cbs"),
    ibsSimples: total("ibsSimples"),
    cbsSimples: total("cbsSimples"),
  };
  // Sem `gTribSN` nos itens, os totais dele podem faltar: a nota sai sem eles (W59h-20).
  const optional = (key: keyof NfeTotals) =>
    (key === "ibsSimples" || key === "cbsSimples") &&
    mode !== "simples" &&
    totals[key] === undefined;
  for (const key of Object.keys(expected) as Array<keyof NfeTotals>)
    if (!optional(key) && !same(amount(totals[key], "totals." + key), expected[key]))
      fail("NFE_ISSUE_TOTAL_MISMATCH", "totals." + key);
  if (expected.invoice.coefficient.startsWith("-") || expected.invoice.coefficient === "0")
    fail("NFE_ISSUE_TOTAL_MISMATCH", "totals.invoice");

  if (
    !Array.isArray(request.payments) ||
    request.payments.length < 1 ||
    request.payments.length > 100
  )
    fail("NFE_ISSUE_FIELD_INVALID", "payments");
  const paid = request.payments.map((payment, index) => {
    oneOf(
      payment?.method,
      ACCEPTED.payments,
      "NFE_ISSUE_PAYMENT_UNSUPPORTED",
      `payments[${index}].method`,
    );
    return amount(payment.amount, `payments[${index}].amount`);
  });
  // Sem troco nesta entrega: o pago é o total da nota.
  if (!same(sum(paid), expected.invoice)) fail("NFE_ISSUE_PAYMENT_MISMATCH", "payments");

  optionalText(request.additionalInfo, 5000, "additionalInfo");
  const responsible = request.technicalResponsible;
  if (responsible !== undefined) {
    cnpj(responsible?.cnpj, "technicalResponsible.cnpj");
    text(responsible.contact, 60, "technicalResponsible.contact", 2);
    email(responsible.email, "technicalResponsible.email");
    pattern(responsible.phone, /^\d{6,14}$/, "technicalResponsible.phone");
  }
  return { stateCode, ibsCbs: mode };
}
