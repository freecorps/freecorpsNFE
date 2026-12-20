import type { CfopDetails, ReferenceEntry } from "../../packages/contracts/src/references";
import { readFirstSheet, sheetDate } from "./xlsx";

/**
 * Reads the CFOP table of the NF-e portal (IT 2023.002), an XLSX with one sheet. Columns are
 * found by their header, so a reordered sheet still reads and a renamed or missing one fails.
 */
const flags = [
  "indNFe",
  "indComunica",
  "indTransp",
  "indDevol",
  "indRetor",
  "indAnula",
  "indRemes",
  "indComb",
  "indExcIBSCBS",
] as const;
const headers = {
  code: "CFOP",
  validFrom: "Início de vigência",
  validTo: "Fim de vigência",
  title: "Título do CFOP",
  note: "Descrição (nota explicativa)",
} as const;

export function parseCfopSheet(
  bytes: Uint8Array,
): Array<ReferenceEntry & { details: CfopDetails }> {
  const [head, ...rows] = readFirstSheet(bytes);
  if (!head) throw new Error("CFOP_EMPTY_SHEET");
  const normalized = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
  const at = new Map([...head].map(([index, name]) => [normalized(name), index]));
  const index = (name: string) => {
    const found = at.get(name);
    if (found === undefined) throw new Error(`CFOP_COLUMN_MISSING: ${name}`);
    return found;
  };
  const columns = {
    ...Object.fromEntries(Object.entries(headers).map(([key, name]) => [key, index(name)])),
    ...Object.fromEntries(flags.map((flag) => [flag, index(flag)])),
  } as Record<keyof typeof headers | (typeof flags)[number], number>;
  return rows
    .filter((row) => row.size > 0)
    .map((row) => {
      const code = row.get(columns.code)?.trim() ?? "";
      if (!/^\d{4}$/.test(code)) throw new Error("CFOP_INVALID_CODE");
      const flag = (name: (typeof flags)[number]) => {
        const value = row.get(columns[name])?.trim();
        if (value === "0" || value === "1" || (name === "indComb" && value === "2"))
          return Number(value);
        throw new Error(`CFOP_INVALID_INDICATOR: ${code} ${name}`);
      };
      const title = normalized(row.get(columns.title) ?? "");
      if (!title) throw new Error(`CFOP_MISSING_TITLE: ${code}`);
      const note = row.get(columns.note)?.trim() || null;
      const details = {
        kind: "cfop",
        note,
        ...Object.fromEntries(flags.map((name) => [name, flag(name)])),
      } as CfopDetails;
      return {
        code,
        description: title,
        state: null,
        validFrom: sheetDate(row.get(columns.validFrom), "CFOP_INVALID_DATE"),
        validTo: sheetDate(row.get(columns.validTo), "CFOP_INVALID_DATE"),
        details,
      };
    });
}

/** "IT_2023_002_v2_10_Tabela_CFOP_Descrição.xlsx" → "IT 2023.002 v2.10"; another file fails. */
export function cfopSourceVersion(filename: string) {
  const match = /^IT[ _]?(\d{4})[._](\d{3})[ _.]?v[._]?(\d+)[._](\d+).*CFOP.*\.xlsx$/i.exec(
    filename,
  );
  if (!match || match[1] !== "2023" || match[2] !== "002") throw new Error("CFOP_UNEXPECTED_FILE");
  return `IT ${match[1]}.${match[2]} v${match[3]}.${match[4]}`;
}
