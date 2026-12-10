import { crc32, inflateRawSync } from "node:zlib";
import type { CfopDetails, ReferenceEntry } from "../../packages/contracts/src/references";

/**
 * Reads the CFOP table of the NF-e portal (IT 2023.002), an XLSX with one sheet. Only what the
 * collector needs: the ZIP directory, shared strings and the first sheet's cells. Columns are
 * found by their header, so a reordered sheet still reads and a renamed or missing one fails.
 */
const MAX_UNZIPPED = 30_000_000;

function readZip(bytes: Uint8Array) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > b.length) throw new Error("XLSX_INVALID_ZIP");
  const count = b.readUInt16LE(end + 10);
  let offset = b.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > b.length || b.readUInt32LE(offset) !== 0x02014b50)
      throw new Error("XLSX_INVALID_ZIP");
    const method = b.readUInt16LE(offset + 10),
      crc = b.readUInt32LE(offset + 16),
      compressed = b.readUInt32LE(offset + 20),
      size = b.readUInt32LE(offset + 24),
      nameSize = b.readUInt16LE(offset + 28),
      extraSize = b.readUInt16LE(offset + 30),
      commentSize = b.readUInt16LE(offset + 32),
      local = b.readUInt32LE(offset + 42);
    const name = b.toString("utf8", offset + 46, offset + 46 + nameSize);
    total += size;
    if (total > MAX_UNZIPPED) throw new Error("XLSX_TOO_LARGE");
    if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50)
      throw new Error("XLSX_INVALID_ZIP");
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(start, start + compressed);
    if (raw.length !== compressed) throw new Error("XLSX_INVALID_ZIP");
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    // `maxOutputLength` must be at least 1; an empty deflated part still has its size and CRC checked.
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
    else throw new Error("XLSX_UNSUPPORTED_COMPRESSION");
    if (data.length !== size || crc32(data) !== crc) throw new Error("XLSX_CORRUPT_ENTRY");
    files.set(name, data);
    offset += 46 + nameSize + extraSize + commentSize;
  }
  return files;
}

function decodeXml(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) => {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (entity[0] !== "#") return named[entity.toLowerCase()]!;
    return String.fromCodePoint(
      entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)),
    );
  });
}
/** Concatenated `<t>` runs of a shared string or inline string, keeping rich-text pieces. */
function textOf(xml: string) {
  // Phonetic runs (`<rPh>`) are reading aids, not part of the text.
  return [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
    .map((m) => decodeXml(m[1] ?? ""))
    .join("");
}
function column(ref: string) {
  const letters = /^([A-Z]+)\d+$/.exec(ref)?.[1];
  if (!letters) throw new Error("XLSX_INVALID_CELL");
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64;
  return n - 1;
}

/** Rows of the first sheet as text, by column index. Empty cells are absent. */
export function readFirstSheet(bytes: Uint8Array) {
  const files = readZip(bytes);
  const text = (name: string) => files.get(name)?.toString("utf8");
  const workbook = text("xl/workbook.xml");
  const rels = text("xl/_rels/workbook.xml.rels");
  const sheetRel = workbook && /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1];
  const target =
    sheetRel &&
    rels &&
    new RegExp(`<Relationship\\b[^>]*\\bId="${sheetRel}"[^>]*\\bTarget="([^"]+)"`).exec(rels)?.[1];
  const sheet = target && text(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  if (!sheet) throw new Error("XLSX_SHEET_NOT_FOUND");
  const shared = [...(text("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
    (m) => textOf(m[1] ?? ""),
  );
  return [...sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((row) => {
    const cells = new Map<number, string>();
    for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1] ?? "",
        body = cell[2] ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      if (!ref) throw new Error("XLSX_INVALID_CELL");
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: string | undefined;
      if (type === "s") value = raw === undefined ? undefined : shared[Number(raw)];
      else if (type === "inlineStr") value = textOf(body);
      else value = raw === undefined ? undefined : decodeXml(raw);
      if (value !== undefined && value.trim() !== "") cells.set(column(ref), value);
    }
    return cells;
  });
}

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

/** Excel's 1900 date system (with its fictitious 29/02/1900), or a `dd/mm/aaaa` text. */
function sheetDate(value: string | undefined) {
  if (value === undefined) return null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  // A date cell may carry a time fraction; the day is the integer part.
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) < 61) throw new Error("CFOP_INVALID_DATE");
  const day = Math.floor(Number(value));
  return new Date(Date.UTC(1899, 11, 30) + day * 86_400_000).toISOString().slice(0, 10);
}

export function parseCfopSheet(bytes: Uint8Array): ReferenceEntry[] {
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
        validFrom: sheetDate(row.get(columns.validFrom)),
        validTo: sheetDate(row.get(columns.validTo)),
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
