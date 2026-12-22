/**
 * Pure rules of the NFS-e issuing profile, without database access, shared by the server
 * normalization and by the console form (which only uses them as feedback). The issuance
 * request reuses the municipality, e-mail and control-character rules.
 */

// IBGE prefix of each state; the first two digits of a municipality code.
const IBGE_STATES: Record<string, string> = {
  "11": "RO",
  "12": "AC",
  "13": "AM",
  "14": "RR",
  "15": "PA",
  "16": "AP",
  "17": "TO",
  "21": "MA",
  "22": "PI",
  "23": "CE",
  "24": "RN",
  "25": "PB",
  "26": "PE",
  "27": "AL",
  "28": "SE",
  "29": "BA",
  "31": "MG",
  "32": "ES",
  "33": "RJ",
  "35": "SP",
  "41": "PR",
  "42": "SC",
  "43": "RS",
  "50": "MS",
  "51": "MT",
  "52": "GO",
  "53": "DF",
};

export function municipalityState(code: string) {
  return IBGE_STATES[code.slice(0, 2)];
}
/** IBGE municipality code: 7 digits under a known state prefix. */
export const validMunicipalityCode = (code: string) =>
  /^\d{7}$/.test(code) && municipalityState(code) !== undefined;
/** Punctuation people copy from registrations and tables; only the digits matter. */
export const stripPunctuation = (value: string) => value.trim().replace(/[\s./-]/g, "");
/**
 * CPF or CNPJ as a person or Stripe writes it, in the form the issuance accepts: no mask and the
 * letters of the alphanumeric CNPJ in upper case. Only normalizes; the issuance validates.
 */
export const takerDocumentOf = (document: string) => stripPunctuation(document).toUpperCase();
/** C0 controls and DEL: XML 1.0 refuses most of them and they have no place in a fiscal text. */
export function hasControl(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
/** Profile and issuance request: printable, at most 80 characters (`prest/email`, `toma/email`). */
export function validEmail(value: string) {
  return (
    value.length <= 80 &&
    !hasControl(value) &&
    /^[^\s@<>&"']+@[^\s@<>&"']+\.[^\s@<>&"']+$/.test(value)
  );
}
/** LC 116 item as `01.05`; `1.05` and `0105` are the same item. `null` outside 01.01 to 40.99. */
export function lc116Item(value: string) {
  const item = /^(\d{1,2})\.?(\d{2})$/.exec(value.trim());
  const group = Number(item?.[1]),
    subitem = Number(item?.[2]);
  if (!item || group < 1 || group > 40 || subitem < 1) return null;
  return `${String(group).padStart(2, "0")}.${item[2]}`;
}
/** The national code is the LC 116 item and subitem followed by the national breakdown. */
export const cTribNacMatchesItem = (cTribNac: string, item: string) =>
  cTribNac.slice(0, 4) === item.replace(".", "");
/** Integration series of the Campinas webservice (L0022). */
export const campinasSeries = (series: string) =>
  /^\d{5}$/.test(series) && series >= "10001" && series <= "49999";
/**
 * Approximate tax percentage of an activity (Lei 12.741/2012), federal, state or municipal: 0
 * to 100 with at most two decimal places (`pTotTrib` is TSDec3V2 in the DPS 1.01), dot as the separator.
 * Returns it with exactly two places (`"3"` → `"3.00"`), or `null` when out of the rule.
 */
export function approxTaxRate(value: string) {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const integer = match[1]!.replace(/^0+(?=\d)/, "");
  const fraction = (match[2] ?? "").padEnd(2, "0");
  if (integer.length === 3 && (integer !== "100" || fraction !== "00")) return null;
  return `${integer}.${fraction}`;
}

/**
 * Codes of the export group `comExt` an activity may choose (#370), with the label the console
 * shows. Each one is in the enumeration of both XSD (production `nfse-1.01-20260209` and
 * produção restrita `nfse-1.01-prodrest-20261124`). Left out: "desconhecido" (`mdPrestacao` 0,
 * `vincPrest` 9, `mecAFComexP`/`mecAFComexT` 00, `movTempBens` 0), which the layout reserves
 * for a municipality sharing a note with the ADN, and `mdPrestacao` 5 (consumption both here
 * and abroad), which only the produção restrita layout knows and asks for a second, domestic
 * note.
 */
export const COM_EXT_CHOICES = {
  mdPrestacao: {
    "1": "Transfronteiriço",
    "2": "Consumo no Brasil",
    "3": "Movimento temporário de pessoas físicas",
    "4": "Consumo no exterior",
  },
  vincPrest: {
    "0": "Sem vínculo com o tomador",
    "1": "Controlada",
    "2": "Controladora",
    "3": "Coligada",
    "4": "Matriz",
    "5": "Filial ou sucursal",
    "6": "Outro vínculo",
  },
  mecAFComexP: {
    "01": "Nenhum",
    "02": "ACC: Adiantamento sobre Contrato de Câmbio",
    "03": "ACE: Adiantamento sobre Cambiais Entregues",
    "04": "BNDES-Exim Pós-Embarque: serviços",
    "05": "BNDES-Exim Pré-Embarque: serviços",
    "06": "FGE: Fundo de Garantia à Exportação",
    "07": "PROEX: equalização",
    "08": "PROEX: financiamento",
  },
  mecAFComexT: {
    "01": "Nenhum",
    "02": "Administração pública e representação internacional",
    "03": "Aluguéis e arrendamento mercantil de máquinas, equipamentos, embarcações e aeronaves",
    "04": "Arrendamento mercantil de aeronave para empresa de transporte aéreo público",
    "05": "Comissão a agentes externos na exportação",
    "06": "Despesas de armazenagem, movimentação e transporte de carga no exterior",
    "07": "Eventos FIFA (subsidiária)",
    "08": "Eventos FIFA",
    "09": "Fretes, arrendamentos de embarcações ou aeronaves e outros",
    "10": "Material aeronáutico",
    "11": "Promoção de bens no exterior",
    "12": "Promoção de destinos turísticos brasileiros",
    "13": "Promoção do Brasil no exterior",
    "14": "Promoção de serviços no exterior",
    "15": "RECINE",
    "16": "RECOPA",
    "17": "Registro e manutenção de marcas, patentes e cultivares",
    "18": "REICOMP",
    "19": "REIDI",
    "20": "REPENEC",
    "21": "REPES",
    "22": "RETAERO",
    "23": "RETID",
    "24": "Royalties, assistência técnica, científica e assemelhados",
    "25": "Avaliação da conformidade vinculada aos acordos da OMC",
    "26": "ZPE",
  },
  movTempBens: {
    "1": "Não",
    "2": "Vinculada à Declaração Única de Importação",
    "3": "Vinculada à Declaração Única de Exportação",
  },
  mdic: {
    "0": "Não enviar ao MDIC",
    "1": "Enviar ao MDIC",
  },
} as const satisfies Record<string, Record<string, string>>;
export type ComExtField = keyof typeof COM_EXT_CHOICES;
export const COM_EXT_FIELDS = Object.keys(COM_EXT_CHOICES) as ComExtField[];
/**
 * The group as the DPS sent it before #370: `COM_EXT_DEFAULTS` of `@freecorps/fiscal-nfse`,
 * repeated here so the console does not bundle the DPS builder (a test keeps both equal).
 */
export const COM_EXT_DEFAULT_CODES: Record<ComExtField, string> = {
  mdPrestacao: "1",
  vincPrest: "0",
  mecAFComexP: "01",
  mecAFComexT: "01",
  movTempBens: "1",
  mdic: "0",
};
/** A code of the field's list; `Object.hasOwn` keeps `toString` and friends out. */
export const comExtChoiceValid = (field: ComExtField, code: string) =>
  Object.hasOwn(COM_EXT_CHOICES[field], code);
