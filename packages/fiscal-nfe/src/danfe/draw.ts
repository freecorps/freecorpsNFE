import { rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { code128Bars } from "./code128.js";

/** Medidas em pontos (1/72 pol.). A4 retrato. */
export const PAGE = { width: 595.28, height: 841.89, margin: 14 } as const;
export const CONTENT_WIDTH = PAGE.width - 2 * PAGE.margin;
export const INK = rgb(0, 0, 0);
export const MUTED = rgb(0.3, 0.3, 0.3);
/** Rótulos dos campos: cinza escuro, para o valor ser o que se lê primeiro. */
export const LABEL = rgb(0.32, 0.32, 0.32);
/** Linhas internas das tabelas, mais leves que a moldura. */
export const RULE = rgb(0.68, 0.68, 0.68);
/** Fundo do cabeçalho de tabela e das linhas alternadas. */
export const SHADE = rgb(0.9, 0.9, 0.9);
export const STRIPE = rgb(0.965, 0.965, 0.965);
export const ALERT = rgb(0.75, 0.1, 0.1);
export const ALERT_FILL = rgb(0.99, 0.93, 0.93);
/** Espessura da moldura dos quadros. */
export const FRAME = 0.6;
/** Recuo do texto dentro de um campo. */
export const PAD = 2.5;
/** Altura padrão de um campo: rótulo em cima, valor embaixo. */
export const CELL_HEIGHT = 19;
export const TITLE_HEIGHT = 10;
export const LABEL_SIZE = 5.5;
export const VALUE_SIZE = 7.5;
/** Menor corpo de rótulo e de valor, o que o DANFE.md declara. */
export const MIN_SIZE = 4.5;
/**
 * Linhas de um valor `whole`. Os 60 caracteres do leiaute, nas letras mais largas e com as palavras
 * que mais desperdiçam linha, pedem 9 no campo da duplicata; só XML fora do XSD passa daqui.
 */
const MAX_WHOLE_LINES = 12;

export interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  /** Troca o que a fonte padrão (WinAnsi) não codifica por "?" e controles por espaço. */
  safe: (value: string) => string;
}

export function encoder(font: PDFFont) {
  const supported = new Set(font.getCharacterSet());
  return (value: string) =>
    Array.from(value)
      .map((char) => {
        const code = char.codePointAt(0)!;
        if (code < 32 || code === 127) return " ";
        return supported.has(code) ? char : "?";
      })
      .join("");
}

const widths = new WeakMap<PDFFont, Map<string, number>>();

/**
 * Largura de um texto somando a de cada caractere, guardada por fonte. É a largura desenhada:
 * o pdf-lib não aplica kerning ao escrever. Linear no tamanho do texto.
 */
export function textWidth(text: string, font: PDFFont, size: number): number {
  let cache = widths.get(font);
  if (!cache) widths.set(font, (cache = new Map()));
  let total = 0;
  for (const char of text) {
    let width = cache.get(char);
    if (width === undefined) cache.set(char, (width = font.widthOfTextAtSize(char, 1)));
    total += width;
  }
  return total * size;
}

/** Maior corpo, de `size` até `MIN_SIZE`, em que `text` cabe numa linha de largura `room`. */
export function fitSize(text: string, font: PDFFont, size: number, room: number): number {
  const units = textWidth(text, font, 1);
  while (size > MIN_SIZE && units * size > room) size -= 0.25;
  return size;
}

/** Quebra em linhas que cabem em `width`, medindo com a fonte e o corpo dados. */
export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  return breakLines(text, width, (part) => textWidth(part, font, size));
}

/**
 * Quebra em linhas cuja largura, segundo `measure`, cabe em `width`; palavra maior que a linha é
 * cortada caractere a caractere. Cada palavra é medida inteira uma vez e, se for cortada, cada
 * caractere dela mais uma: o custo é linear no tamanho do texto.
 */
export function breakLines(
  text: string,
  width: number,
  measure: (part: string) => number,
): string[] {
  const lines: string[] = [];
  const space = measure(" ");
  for (const paragraph of text.split("\n")) {
    let current = "";
    let currentWidth = 0;
    const push = () => {
      if (current) lines.push(current);
      current = "";
      currentWidth = 0;
    };
    for (const word of paragraph.replace(/\s+/g, " ").trim().split(" ")) {
      if (!word) continue;
      const wordWidth = measure(word);
      if (current && currentWidth + space + wordWidth <= width) {
        current += " " + word;
        currentWidth += space + wordWidth;
        continue;
      }
      push();
      if (wordWidth <= width) {
        current = word;
        currentWidth = wordWidth;
        continue;
      }
      // Palavra maior que a linha: pedaços tão longos quanto couberem, ao menos um caractere.
      for (const char of word) {
        const charWidth = measure(char);
        if (current && currentWidth + charWidth > width) push();
        current += char;
        currentWidth += charWidth;
      }
    }
    push();
  }
  return lines;
}

/** Corta o fim de `text` e acrescenta "…" até caber em `width`. */
export function ellipsize(text: string, font: PDFFont, size: number, width: number): string {
  let chars = Array.from(text);
  while (chars.length && textWidth(chars.join("") + "…", font, size) > width)
    chars = chars.slice(0, -1);
  return chars.join("").trimEnd() + "…";
}

export interface Cell {
  label: string;
  value: string;
  /** Peso na divisão da largura da linha. */
  weight?: number;
  align?: "left" | "right" | "center";
  bold?: boolean;
  /** O valor não pode ser cortado: a linha de campos cresce no lugar das reticências. */
  whole?: boolean;
}

/** Corpo de um rótulo em `room`: rótulo longo diminui para não invadir o campo vizinho. */
const labelFit = (label: string, fonts: Fonts, room: number) =>
  (room / fonts.bold.widthOfTextAtSize(label, 1)) * 0.98;

/**
 * Larguras dos campos: pelos pesos, salvo quando um rótulo não caberia no corpo mínimo. Esse campo
 * recebe a largura de que o rótulo precisa, e os outros dividem o resto pelos pesos.
 */
function cellWidths(fonts: Fonts, width: number, cells: Cell[]): number[] {
  const needs = cells.map(
    (cell) => MIN_SIZE / labelFit(fonts.safe(cell.label), fonts, 1) + 2 * PAD,
  );
  const fixed = new Set<number>();
  for (;;) {
    let free = width;
    let weights = 0;
    cells.forEach((cell, i) => {
      if (fixed.has(i)) free -= needs[i]!;
      else weights += cell.weight ?? 1;
    });
    const widths = cells.map((cell, i) =>
      fixed.has(i) ? needs[i]! : (free * (cell.weight ?? 1)) / weights,
    );
    const narrow = widths.findIndex((w, i) => !fixed.has(i) && w < needs[i]!);
    if (narrow < 0) return widths;
    fixed.add(narrow);
  }
}

/**
 * Corpo e linhas do valor. Um valor longo diminui até `MIN_SIZE`; se ainda não couber, quebra em
 * duas linhas (em quantas precisar, se `whole`), e a última termina em "…" se faltar espaço.
 */
function valueLines(fonts: Fonts, cell: Cell, cellWidth: number) {
  const font = cell.bold ? fonts.bold : fonts.regular;
  const value = fonts.safe(cell.value);
  const room = cellWidth - 2 * PAD;
  const size = fitSize(value, font, VALUE_SIZE, room);
  let lines = textWidth(value, font, size) > room ? wrap(value, font, size, room) : [value];
  const limit = cell.whole ? MAX_WHOLE_LINES : 2;
  if (lines.length > limit)
    lines = [...lines.slice(0, limit - 1), ellipsize(lines[limit - 1]!, font, size, room)];
  return { font, size, lines };
}

/** Altura de uma linha de campos: a padrão, mais o que um valor `whole` passar de duas linhas. */
export function cellsHeight(fonts: Fonts, width: number, cells: Cell[]): number {
  const widths = cellWidths(fonts, width, cells);
  const lines = cells.map((cell, i) =>
    cell.whole ? valueLines(fonts, cell, widths[i]!).lines.length : 1,
  );
  return CELL_HEIGHT + Math.max(0, Math.max(...lines) - 2) * (MIN_SIZE + 0.5);
}

/** Linha de campos com moldura. Devolve a altura usada. */
export function drawCells(
  page: PDFPage,
  fonts: Fonts,
  x: number,
  top: number,
  width: number,
  cells: Cell[],
  height = cellsHeight(fonts, width, cells),
) {
  const widths = cellWidths(fonts, width, cells);
  let left = x;
  cells.forEach((cell, i) => {
    const w = widths[i]!;
    page.drawRectangle({
      x: left,
      y: top - height,
      width: w,
      height,
      borderColor: INK,
      borderWidth: FRAME,
    });
    const label = fonts.safe(cell.label);
    page.drawText(label, {
      x: left + PAD,
      y: top - 6.2,
      size: Math.max(MIN_SIZE, Math.min(LABEL_SIZE, labelFit(label, fonts, w - 2 * PAD))),
      font: fonts.bold,
      color: LABEL,
    });
    const { font, size, lines } = valueLines(fonts, cell, w);
    lines.forEach((line, index) => {
      const lineWidth = textWidth(line, font, size);
      const dx =
        cell.align === "right"
          ? w - PAD - lineWidth
          : cell.align === "center"
            ? (w - lineWidth) / 2
            : PAD;
      const baseline =
        lines.length > 1 ? top - 12.5 - index * (size + 0.5) : top - CELL_HEIGHT + 3.5;
      page.drawText(line, { x: left + dx, y: baseline, size, font, color: INK });
    });
    left += w;
  });
  return height;
}

export function drawTitle(page: PDFPage, fonts: Fonts, x: number, top: number, title: string) {
  page.drawText(fonts.safe(title), { x, y: top - 7.8, size: 6.5, font: fonts.bold, color: INK });
  return TITLE_HEIGHT;
}

/**
 * Código de barras CODE-128 com zona de silêncio de 10 módulos de cada lado. O módulo é a maior
 * largura que cabe em `width`; barras como retângulos vetoriais.
 */
export function drawBarcode(
  page: PDFPage,
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const { bars, modules } = code128Bars(text);
  const unit = width / (modules + 20);
  const start = x + (width - modules * unit) / 2;
  for (const [offset, size] of bars)
    page.drawRectangle({ x: start + offset * unit, y, width: size * unit, height, color: INK });
  return unit;
}
