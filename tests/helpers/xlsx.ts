import { crc32, deflateRawSync } from "node:zlib";

/** A minimal XLSX like the portal's: deflated entries, shared strings and one sheet. */
export function xlsx(files: Record<string, string>, method: 0 | 8 = 8) {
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
/** A cell of `workbook`: text, a number, a number formatted as percentage, or empty. */
export type SheetCell = string | number | { percent: number | string } | null;
const letter = (index: number) =>
  (index >= 26 ? String.fromCharCode(64 + Math.floor(index / 26)) : "") +
  String.fromCharCode(65 + (index % 26));
/**
 * A workbook of several named sheets, with shared strings and a `0.00%` style (`s="1"`), as the
 * portal's IBS/CBS tables.
 */
export function workbook(sheets: Array<{ name: string; rows: SheetCell[][] }>) {
  const shared: string[] = [];
  const cell = (value: SheetCell, ref: string) => {
    if (value === null) return `<c r="${ref}"/>`;
    if (typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
    if (typeof value === "object") return `<c r="${ref}" s="1"><v>${value.percent}</v></c>`;
    shared.push(value.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
    return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
  };
  const files: Record<string, string> = {};
  sheets.forEach((sheet, s) => {
    const body = sheet.rows
      .map(
        (row, r) =>
          `<row r="${r + 1}">${row.map((v, c) => cell(v, `${letter(c)}${r + 1}`)).join("")}</row>`,
      )
      .join("");
    files[`xl/worksheets/sheet${s + 1}.xml`] =
      `<worksheet><sheetData>${body}</sheetData></worksheet>`;
  });
  return xlsx({
    "xl/workbook.xml": `<workbook><sheets>${sheets
      .map((sheet, s) => `<sheet name="${sheet.name}" sheetId="${s + 1}" r:id="rId${s + 1}"/>`)
      .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets
      .map(
        (_, s) =>
          `<Relationship Id="rId${s + 1}" Type="worksheet" Target="worksheets/sheet${s + 1}.xml"/>`,
      )
      .join("")}</Relationships>`,
    "xl/styles.xml": `<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="10"/></cellXfs></styleSheet>`,
    "xl/sharedStrings.xml": `<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`,
    ...files,
  });
}
