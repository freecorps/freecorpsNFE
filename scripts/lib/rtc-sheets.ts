import { decimal, multiply, quantize } from "../../packages/fiscal-core/src/index";
import type {
  CClassTribDetails,
  CCredPresDetails,
  CstIbsCbsDetails,
  ReferenceEntry,
} from "../../packages/contracts/src/references";
import { readWorkbook, sheetDate, type XlsxCell } from "./xlsx";

/**
 * Reads the IBS/CBS tables of the Tax Reform (IT 2025.002) published by the NF-e portal: the
 * cClassTrib workbook, whose "CST" and "cClass" sheets give the CST table and the classifications,
 * and the cCredPres workbook. Columns are found by their header, without spaces, so a reordered
 * sheet still reads and a renamed or missing column fails. Values are copied, not interpreted.
 */
type Workbook = ReturnType<typeof readWorkbook>;
type Row = Map<number, XlsxCell>;

const key = (s: string) => s.normalize("NFC").replace(/\s+/g, "");
const clean = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
/** Long text keeps its line breaks, in `\n`. */
const block = (s: string) =>
  s
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

function table(rows: Row[], prefix: string, required: readonly string[]) {
  const [head, ...body] = rows;
  if (!head) throw new Error(`${prefix}_EMPTY_SHEET`);
  const at = new Map([...head].map(([index, cell]) => [key(cell.text), index]));
  const columns = new Map<string, number>();
  for (const name of required) {
    const found = at.get(key(name));
    if (found === undefined) throw new Error(`${prefix}_COLUMN_MISSING: ${name}`);
    columns.set(name, found);
  }
  const index = (name: string) => columns.get(name)!;
  const cell = (row: Row, name: string) => row.get(index(name));
  return { body, cell, index };
}

/**
 * The number of a cell as exact decimal text, as Excel shows it: the stored binary value with 15
 * significant digits ("7.0000000000000007E-2" is "0.07"). The conversion is textual, never a float.
 */
export function excelDecimal(raw: string) {
  const match = /^(\d+)(?:\.(\d+))?(?:E([+-]?\d{1,3}))?$/i.exec(raw.trim());
  if (!match) throw new Error("XLSX_INVALID_NUMBER");
  const digits = match[1]! + (match[2] ?? "");
  const point = match[1]!.length + Number(match[3] ?? "0");
  const plain =
    point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + "0".repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  const lead = digits.search(/[1-9]/);
  if (lead < 0) return "0";
  const scale = Math.max(0, 15 - (point - lead));
  const [, fraction = ""] = plain.split(".");
  // A fraction longer than 20 digits is beyond what the exact decimal holds; no table has one.
  if (fraction.length > 20) throw new Error("XLSX_NUMBER_OUT_OF_RANGE");
  return trimZeros(quantize(decimal(plain), Math.min(scale, fraction.length), "half-even"));
}
function trimZeros(value: string) {
  return value.includes(".") ? value.replace(/\.?0+$/, "") : value;
}
/**
 * A percentage as the IT writes it: a plain number in cClassTrib ("60" is 60%), or a cell
 * formatted as % in cCredPres (0.07 shown as "7%"), which is multiplied by 100 exactly.
 */
export function sheetPercent(cell: XlsxCell) {
  const value = excelDecimal(cell.text);
  if (!cell.percent) return value;
  return trimZeros(multiply(decimal(value), decimal("100")).declared);
}

function flag(value: XlsxCell | undefined, error: string) {
  const text = value?.text.trim();
  if (text === "0" || text === "1") return text === "1" ? 1 : 0;
  throw new Error(error);
}
function optionalFlag(value: XlsxCell | undefined, error: string) {
  return value === undefined ? null : flag(value, error);
}
/**
 * Rows without a code are notes under the table ("Legenda:"); a row with an indicator and no code
 * fails, so a data row is never dropped in silence.
 */
function dataRows(body: Row[], code: number, prefix: string, dataColumns: number[]) {
  return body.filter((row) => {
    if (row.has(code)) return true;
    if (dataColumns.some((index) => row.has(index))) throw new Error(`${prefix}_INVALID_CODE`);
    return false;
  });
}

const cstFlags = [
  "ind_gIBSCBS",
  "ind_gIBSCBSMono",
  "ind_gRed",
  "ind_gDif",
  "ind_gTransfCred",
  "ind_gCredPresIBSZFM",
  "ind_gAjusteCompet",
  "ind_RedutorBC",
] as const;

/** CST of IBS and CBS, from the sheet whose name starts with "CST". The sheet has no validity. */
export function parseCstSheet(book: Workbook): ReferenceEntry[] {
  const rows = book.sheet((name) => /^CST\b/i.test(name.trim()));
  const { body, cell, index } = table(rows, "CST", [
    "CST-IBS/CBS",
    "Descrição CST-IBS/CBS",
    ...cstFlags,
  ]);
  return dataRows(body, index("CST-IBS/CBS"), "CST", cstFlags.map(index)).map((row) => {
    const code = cell(row, "CST-IBS/CBS")!.text.trim();
    if (!/^\d{3}$/.test(code)) throw new Error("CST_INVALID_CODE");
    const description = clean(cell(row, "Descrição CST-IBS/CBS")?.text ?? "");
    if (!description) throw new Error(`CST_MISSING_DESCRIPTION: ${code}`);
    const details = {
      kind: "cst-ibs-cbs",
      ...Object.fromEntries(
        cstFlags.map((name) => [
          name,
          flag(cell(row, name), `CST_INVALID_INDICATOR: ${code} ${name}`),
        ]),
      ),
    } as CstIbsCbsDetails;
    return { code, description, state: null, validFrom: null, validTo: null, details };
  });
}

const classGroups = [
  "ind_gTribRegular",
  "ind_gCredPresOper",
  "ind_gMonoPadrao",
  "ind_gMonoReten",
  "ind_gMonoRet",
  "ind_gpBioDiferenca",
  "ind_gEstornoCred",
] as const;
/** Document indicators; the sheet's "indNFSe Via" is `indNFSeVia`, its header without spaces. */
const classDocuments = [
  "indNFeABI",
  "indNFe",
  "indNFCe",
  "indCTe",
  "indCTeOS",
  "indBPe",
  "indBPeTA",
  "indBPeTM",
  "indNF3e",
  "indNFSe",
  "indNFSeVia",
  "indNFCom",
  "indNFAg",
  "indNFGas",
  "indDERE",
  "indDIR",
  "indDUIMP",
] as const;
const classColumns = [
  "CST-IBS/CBS",
  "cClassTrib",
  "Nome cClassTrib",
  "Descrição cClassTrib",
  "LC 214/25",
  "Tipo de Alíquota",
  "pRedIBS",
  "pRedCBS",
  ...classGroups,
  "tpRBSN",
  "tpDoacao",
  "dIniVig",
  "dFimVig",
  "DataAtualização",
  ...classDocuments,
  "ANEXO",
  "Link",
] as const;

/** cClassTrib, from the sheet whose name starts with "cClass". */
export function parseClassTribSheet(book: Workbook): ReferenceEntry[] {
  const rows = book.sheet((name) => /^cClass\b/i.test(name.trim()));
  const { body, cell, index } = table(rows, "CCLASSTRIB", classColumns);
  return dataRows(body, index("cClassTrib"), "CCLASSTRIB", [
    ...classGroups.map(index),
    ...classDocuments.map(index),
  ]).map((row) => {
    const code = cell(row, "cClassTrib")!.text.trim();
    if (!/^\d{6}$/.test(code)) throw new Error("CCLASSTRIB_INVALID_CODE");
    const fail = (what: string) => new Error(`CCLASSTRIB_INVALID_${what}: ${code}`);
    const cst = cell(row, "CST-IBS/CBS")?.text.trim() ?? "";
    if (!/^\d{3}$/.test(cst)) throw fail("CST");
    const description = clean(cell(row, "Nome cClassTrib")?.text ?? "");
    if (!description) throw fail("NAME");
    const optional = (name: string, format = clean) => {
      const value = cell(row, name);
      return value ? format(value.text) || null : null;
    };
    const digit = (name: string) => {
      const value = cell(row, name)?.text.trim() ?? "";
      if (!/^\d$/.test(value)) throw fail(name.toUpperCase());
      return Number(value);
    };
    const percent = (name: string) => {
      const value = cell(row, name);
      if (!value) throw fail(name.toUpperCase());
      return sheetPercent(value);
    };
    const date = (name: string) =>
      sheetDate(cell(row, name)?.text, `CCLASSTRIB_INVALID_DATE: ${code}`);
    const flags = (names: readonly string[]) =>
      Object.fromEntries(
        names.map((name) => [
          name,
          flag(cell(row, name), `CCLASSTRIB_INVALID_INDICATOR: ${code} ${name}`),
        ]),
      );
    const details = {
      kind: "cclasstrib",
      cst,
      note: optional("Descrição cClassTrib", block),
      legalBasis: optional("LC 214/25"),
      link: optional("Link"),
      rateType: optional("Tipo de Alíquota") ?? "",
      pRedIBS: percent("pRedIBS"),
      pRedCBS: percent("pRedCBS"),
      ...flags(classGroups),
      tpRBSN: digit("tpRBSN"),
      tpDoacao: digit("tpDoacao"),
      annex: optional("ANEXO"),
      updatedOn: date("DataAtualização"),
      ...flags(classDocuments),
    } as CClassTribDetails;
    if (!details.rateType) throw fail("RATE_TYPE");
    return {
      code,
      description,
      state: null,
      validFrom: date("dIniVig"),
      validTo: date("dFimVig"),
      details,
    };
  });
}

const credDocuments = ["indDecPag", "indNFe", "indNFCe", "indCTe", "indNFSe"] as const;
const credColumns = [
  "cCredPres",
  "Descrição",
  "Apropria via NF?",
  "Apropria via evento?",
  "indDeduzCredPres",
  "ind_gCBSCredPres",
  "ind_gIBSCredPres",
  "Alíquota CBS",
  "Alíquota IBS",
  "pAliqCredPresCBS",
  "pAliqCredPresIBS",
  "pRedTransicaoIBS",
  "cClassTrib nota referenciada",
  "dIniVigCBS",
  "dFimVigCBS",
  "dIniVigIBS",
  "dFimVigIBS",
  ...credDocuments,
] as const;

/** The entry's validity spans both taxes: the first start, and an end only when both have ended. */
function span(sides: Array<{ from: string | null; to: string | null }>) {
  const present = sides.filter((s) => s.from !== null);
  if (!present.length) return { validFrom: null, validTo: null };
  const starts = present.map((s) => s.from!).sort();
  const ends = present.map((s) => s.to);
  return {
    validFrom: starts[0]!,
    validTo: ends.every((end) => end !== null) ? ends.sort().at(-1)! : null,
  };
}

/** cCredPres, from the sheet of that name. */
export function parseCredPresSheet(book: Workbook): ReferenceEntry[] {
  const rows = book.sheet((name) => key(name) === "cCredPres");
  const { body, cell, index } = table(rows, "CCREDPRES", credColumns);
  return dataRows(body, index("cCredPres"), "CCREDPRES", credDocuments.map(index)).map((row) => {
    const code = cell(row, "cCredPres")!.text.trim();
    if (!/^\d{2}$/.test(code)) throw new Error("CCREDPRES_INVALID_CODE");
    const fail = (what: string) => new Error(`CCREDPRES_INVALID_${what}: ${code}`);
    const description = clean(cell(row, "Descrição")?.text ?? "");
    if (!description) throw fail("DESCRIPTION");
    const text = (name: string) => {
      const value = cell(row, name);
      return value ? block(value.text) || null : null;
    };
    const indicator = (name: string) =>
      flag(cell(row, name), `CCREDPRES_INVALID_INDICATOR: ${code} ${name}`);
    const optionalIndicator = (name: string) =>
      optionalFlag(cell(row, name), `CCREDPRES_INVALID_INDICATOR: ${code} ${name}`);
    /** A number must be formatted as %; otherwise "7" could mean 7% or 700%. A rule stays text. */
    const rate = (name: string) => {
      const value = cell(row, name);
      if (!value || !/^\d+(?:\.\d+)?(?:E[+-]?\d+)?$/i.test(value.text.trim()))
        return { percent: null, text: value ? block(value.text) || null : null };
      if (!value.percent) throw fail(`RATE_FORMAT ${name}`);
      return { percent: sheetPercent(value), text: null };
    };
    const date = (name: string) =>
      sheetDate(cell(row, name)?.text, `CCREDPRES_INVALID_DATE: ${code}`);
    const cbs = rate("pAliqCredPresCBS"),
      ibs = rate("pAliqCredPresIBS");
    const details: CCredPresDetails = {
      kind: "ccredpres",
      apropriaViaNF: indicator("Apropria via NF?"),
      apropriaViaEvento: indicator("Apropria via evento?"),
      indDeduzCredPres: optionalIndicator("indDeduzCredPres"),
      ind_gCBSCredPres: optionalIndicator("ind_gCBSCredPres"),
      ind_gIBSCredPres: optionalIndicator("ind_gIBSCredPres"),
      aliquotaCBS: text("Alíquota CBS"),
      pAliqCredPresCBS: cbs.percent,
      pAliqCredPresCBSText: cbs.text,
      aliquotaIBS: text("Alíquota IBS"),
      pAliqCredPresIBS: ibs.percent,
      pAliqCredPresIBSText: ibs.text,
      pRedTransicaoIBS: text("pRedTransicaoIBS"),
      cClassTribNota: text("cClassTrib nota referenciada"),
      dIniVigCBS: date("dIniVigCBS"),
      dFimVigCBS: date("dFimVigCBS"),
      dIniVigIBS: date("dIniVigIBS"),
      dFimVigIBS: date("dFimVigIBS"),
      ...(Object.fromEntries(credDocuments.map((name) => [name, indicator(name)])) as Pick<
        CCredPresDetails,
        (typeof credDocuments)[number]
      >),
    };
    return {
      code,
      description,
      state: null,
      ...span([
        { from: details.dIniVigCBS, to: details.dFimVigCBS },
        { from: details.dIniVigIBS, to: details.dFimVigIBS },
      ]),
      details,
    };
  });
}

/**
 * "Tabela IT 2025.002 v.1.71 - cClassTrib.xlsx" → "IT 2025.002 v1.71". Another IT, another table
 * or another format fails: the portal gives each publication its own link.
 */
export function rtcSourceVersion(filename: string, expected: "cClassTrib" | "cCredPres") {
  const match =
    /^(?:Tabela[ _])?IT[ _]?(\d{4})[._](\d{3})[ _.-]*v[._]?(\d+)[._](\d+)\b.*?\b(cClassTrib|cCredPres)\b[^/\\]*\.xlsx$/i.exec(
      filename.trim(),
    );
  if (
    !match ||
    match[1] !== "2025" ||
    match[2] !== "002" ||
    match[5]!.toLowerCase() !== expected.toLowerCase()
  )
    throw new Error("RTC_UNEXPECTED_FILE");
  return `IT ${match[1]}.${match[2]} v${match[3]}.${match[4]}`;
}
