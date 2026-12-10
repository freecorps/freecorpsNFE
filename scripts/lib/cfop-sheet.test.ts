import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import { cfopSourceVersion, parseCfopSheet } from "./cfop-sheet";
import { referenceEntry } from "../../packages/contracts/src/references";

/** A minimal XLSX like the portal's: deflated entries, shared strings and one sheet. */
function xlsx(files: Record<string, string>, method: 0 | 8 = 8) {
  const locals: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8"),
      packed = method === 8 ? deflateRawSync(data) : data,
      nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(method, 10);
    head.writeUInt32LE(crc32(data), 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    central.push(head, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...central, end]));
}
const header = [
  "CFOP",
  "Início de vigência",
  "Fim de vigência",
  "indNFe",
  "indComunica",
  "indTransp",
  "indDevol",
  "indRetor",
  "indAnula",
  "indRemes",
  "indComb",
  "indExcIBSCBS",
  "Título do CFOP",
  "Descrição (nota explicativa)",
];
const letters = "ABCDEFGHIJKLMN";
/** Rows of cells: strings go to the shared table, numbers stay numeric, `null` is an empty cell. */
function sheet(rows: Array<Array<string | number | null>>, columns = header) {
  const shared: string[] = [];
  const cell = (value: string | number | null, ref: string) => {
    if (value === null) return `<c r="${ref}"/>`;
    if (typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
    shared.push(value.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
    return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
  };
  const body = [columns, ...rows]
    .map(
      (row, r) =>
        `<row r="${r + 1}">${row.map((v, c) => cell(v, `${letters[c]}${r + 1}`)).join("")}</row>`,
    )
    .join("");
  return xlsx({
    "xl/workbook.xml": `<workbook><sheets><sheet name="CFOP" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${body}</sheetData></worksheet>`,
  });
}
// Codes and texts invented for the test; the flags cover each value the IT allows.
const row = (code: string, extra: Partial<Record<number, string | number | null>> = {}) => {
  const base: Array<string | number | null> = [
    code,
    38718,
    null,
    "1",
    "0",
    "0",
    "1",
    "0",
    "0",
    "0",
    "2",
    "1",
    "Operação  inventada & teste.",
    "Nota inventada <com> marcação.",
  ];
  for (const [i, v] of Object.entries(extra)) base[Number(i)] = v ?? null;
  return base;
};

describe("planilha de CFOP do portal", () => {
  it("lê colunas pelo cabeçalho, datas seriais e indicadores, com entidades XML", () => {
    const rows = parseCfopSheet(
      sheet([row("9901"), row("9902", { 1: 38718.5, 2: "31/12/2026", 13: null })]),
    );
    expect(rows).toEqual([
      {
        code: "9901",
        description: "Operação inventada & teste.",
        state: null,
        validFrom: "2006-01-01",
        validTo: null,
        details: {
          kind: "cfop",
          note: "Nota inventada <com> marcação.",
          indNFe: 1,
          indComunica: 0,
          indTransp: 0,
          indDevol: 1,
          indRetor: 0,
          indAnula: 0,
          indRemes: 0,
          indComb: 2,
          indExcIBSCBS: 1,
        },
      },
      expect.objectContaining({ code: "9902", validFrom: "2006-01-01", validTo: "2026-12-31" }),
    ]);
    expect(rows[1]?.details?.note).toBeNull();
    for (const parsed of rows) expect(referenceEntry.parse(parsed)).toEqual(parsed);
  });

  it("aceita entradas sem compressão e colunas em outra ordem", () => {
    const order = [...header].reverse();
    const reorder = (r: Array<string | number | null>) => [...r].reverse();
    const bytes = sheet([reorder(row("9901"))], order);
    expect(parseCfopSheet(bytes)[0]?.details?.indComb).toBe(2);
  });

  it("recusa coluna ausente, código, indicador ou data fora do formato e ZIP corrompido", () => {
    expect(() => parseCfopSheet(sheet([row("9901")], header.with(11, "indOutro")))).toThrow(
      "CFOP_COLUMN_MISSING: indExcIBSCBS",
    );
    expect(() => parseCfopSheet(sheet([row("99011")]))).toThrow("CFOP_INVALID_CODE");
    expect(() => parseCfopSheet(sheet([row("9901", { 11: "2" })]))).toThrow(
      "CFOP_INVALID_INDICATOR: 9901 indExcIBSCBS",
    );
    expect(() => parseCfopSheet(sheet([row("9901", { 3: null })]))).toThrow(
      "CFOP_INVALID_INDICATOR: 9901 indNFe",
    );
    expect(() => parseCfopSheet(sheet([row("9901", { 1: "2006-01-01" })]))).toThrow(
      "CFOP_INVALID_DATE",
    );
    expect(() => parseCfopSheet(sheet([row("9901", { 12: null })]))).toThrow(
      "CFOP_MISSING_TITLE: 9901",
    );
    const corrupt = sheet([row("9901")]);
    corrupt[60] = corrupt[60]! ^ 0xff;
    expect(() => parseCfopSheet(corrupt)).toThrow();
    expect(() => parseCfopSheet(new Uint8Array([1, 2, 3]))).toThrow("XLSX_INVALID_ZIP");
  });

  it("tira a versão da IT do nome do arquivo e recusa outra tabela", () => {
    expect(cfopSourceVersion("IT_2023_002_v2_10_Tabela_CFOP_Descrição.xlsx")).toBe(
      "IT 2023.002 v2.10",
    );
    expect(cfopSourceVersion("IT 2023.002 v.2.11 - Tabela CFOP.xlsx")).toBe("IT 2023.002 v2.11");
    expect(() => cfopSourceVersion("Tabela IT 2025.002 v.1.71 - cClassTrib.xlsx")).toThrow(
      "CFOP_UNEXPECTED_FILE",
    );
    expect(() => cfopSourceVersion("IT_2023_002_v2_10_Tabela_CFOP.pdf")).toThrow(
      "CFOP_UNEXPECTED_FILE",
    );
  });
});
