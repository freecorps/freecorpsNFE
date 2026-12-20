import { crc32, inflateRawSync } from "node:zlib";

/**
 * Reads the XLSX tables of the NF-e portal (CFOP, IBS/CBS). Only what the collectors need: the
 * ZIP directory, shared strings, the number formats and the sheets' cells.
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

/** A non-empty cell: its text and whether its number format shows a percentage. */
export interface XlsxCell {
  text: string;
  percent: boolean;
}
/**
 * Indexes of the cell styles (`s`) whose number format is a percentage: the built-in 9 (`0%`) and
 * 10 (`0.00%`), or a custom format with `%` outside quotes.
 */
function percentStyles(styles: string | undefined) {
  if (!styles) return new Set<number>();
  const custom = new Set(
    [...styles.matchAll(/<numFmt\b[^>]*\bnumFmtId="(\d+)"[^>]*\bformatCode="([^"]*)"/g)]
      .filter((m) =>
        decodeXml(m[2] ?? "")
          .replace(/"[^"]*"/g, "")
          .includes("%"),
      )
      .map((m) => m[1]),
  );
  const xfs = (tag: string) =>
    [
      ...(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(styles)?.[1] ?? "").matchAll(
        /<xf\b([^>]*?)\/?>/g,
      ),
    ].map((xf) => xf[1] ?? "");
  const format = (attributes: string) => /\bnumFmtId="(\d+)"/.exec(attributes)?.[1];
  // A cell format without its own numFmtId inherits the one of its cell style (`xfId`).
  const named = xfs("cellStyleXfs").map(format);
  const percent = new Set<number>();
  xfs("cellXfs").forEach((xf, index) => {
    const id = format(xf) ?? named[Number(/\bxfId="(\d+)"/.exec(xf)?.[1] ?? 0)] ?? "0";
    if (id === "9" || id === "10" || custom.has(id)) percent.add(index);
  });
  return percent;
}

/** The workbook's sheets by name, each as rows of cells by column index. Empty cells are absent. */
export function readWorkbook(bytes: Uint8Array) {
  const files = readZip(bytes);
  const text = (name: string) => files.get(name)?.toString("utf8");
  const workbook = text("xl/workbook.xml");
  const rels = text("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) throw new Error("XLSX_SHEET_NOT_FOUND");
  const shared = [...(text("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
    (m) => textOf(m[1] ?? ""),
  );
  const percent = percentStyles(text("xl/styles.xml"));
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => {
    const attrs = m[1] ?? "";
    return {
      name: decodeXml(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? ""),
      rel: /\br:id="([^"]+)"/.exec(attrs)?.[1] ?? "",
    };
  });
  const rows = (rel: string) => {
    const target = new RegExp(`<Relationship\\b[^>]*\\bId="${rel}"[^>]*\\bTarget="([^"]+)"`).exec(
      rels,
    )?.[1];
    const sheet = target && text(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    if (!sheet) throw new Error("XLSX_SHEET_NOT_FOUND");
    return [...sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((row) => {
      const cells = new Map<number, XlsxCell>();
      for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cell[1] ?? "",
          body = cell[2] ?? "";
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
        if (!ref) throw new Error("XLSX_INVALID_CELL");
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
        const style = /\bs="(\d+)"/.exec(attrs)?.[1];
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value: string | undefined;
        if (type === "s") value = raw === undefined ? undefined : shared[Number(raw)];
        else if (type === "inlineStr") value = textOf(body);
        else value = raw === undefined ? undefined : decodeXml(raw);
        // A percentage format applies to numbers only; text in a percent-styled cell stays text.
        const numeric = type === undefined || type === "n";
        if (value !== undefined && value.trim() !== "")
          cells.set(column(ref), {
            text: value,
            percent: numeric && style !== undefined && percent.has(Number(style)),
          });
      }
      return cells;
    });
  };
  return {
    names: sheets.map((s) => s.name),
    /** Rows of the first sheet whose name `match` accepts; none fails. */
    sheet(match: (name: string) => boolean) {
      const found = sheets.find((s) => match(s.name));
      if (!found) throw new Error("XLSX_SHEET_NOT_FOUND");
      return rows(found.rel);
    },
  };
}

/** Rows of the first sheet as text, by column index. Empty cells are absent. */
export function readFirstSheet(bytes: Uint8Array) {
  const book = readWorkbook(bytes);
  return book
    .sheet((name) => name === book.names[0])
    .map((row) => new Map([...row].map(([index, cell]) => [index, cell.text])));
}

/** Excel's 1900 date system (with its fictitious 29/02/1900), or a `dd/mm/aaaa` text. */
export function sheetDate(value: string | undefined, error = "XLSX_INVALID_DATE") {
  if (value === undefined) return null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (br) {
    const iso = `${br[3]}-${br[2]}-${br[1]}`;
    // 31/02 is not a day: a date that does not round-trip fails here, with this error.
    const date = new Date(Date.UTC(Number(br[3]), Number(br[2]) - 1, Number(br[1])));
    if (date.toISOString().slice(0, 10) !== iso) throw new Error(error);
    return iso;
  }
  // A date cell may carry a time fraction; the day is the integer part.
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) < 61) throw new Error(error);
  const day = Math.floor(Number(value));
  return new Date(Date.UTC(1899, 11, 30) + day * 86_400_000).toISOString().slice(0, 10);
}
