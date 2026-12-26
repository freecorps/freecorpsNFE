import { deflateSync, inflateSync } from "node:zlib";
import { fail } from "../errors.js";

/**
 * Logomarca do emitente no quadro de identificação do DANFE (#1129): formato e limites, lidos do
 * cabeçalho antes de decodificar.
 */
export const MAX_DANFE_LOGO_BYTES = 128 * 1024;
/** Lado máximo em pixels; o quadro tem cerca de 2 cm, e 2000 px passam de 2.000 dpi. */
export const MAX_DANFE_LOGO_SIDE = 2000;
/**
 * O PDF regrava os pixels sem os filtros do PNG, até 4 bytes por pixel no pior caso: uma imagem
 * pequena em bytes pode gerar um PDF grande demais para a entrega.
 */
export const MAX_DANFE_LOGO_PIXELS = 1_000_000;

export interface DanfeLogoInfo {
  format: "png" | "jpeg";
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function sized(format: DanfeLogoInfo["format"], width: number, height: number): DanfeLogoInfo {
  if (
    width < 1 ||
    height < 1 ||
    Math.max(width, height) > MAX_DANFE_LOGO_SIDE ||
    width * height > MAX_DANFE_LOGO_PIXELS
  )
    return fail("DANFE_LOGO_INVALID", "logo");
  return { format, width, height };
}

function png(bytes: Uint8Array): DanfeLogoInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // O primeiro bloco é sempre o IHDR, com 13 bytes.
  const type = String.fromCharCode(...bytes.subarray(12, 16));
  if (bytes.length < 33 || view.getUint32(8) !== 13 || type !== "IHDR")
    return fail("DANFE_LOGO_INVALID", "logo");
  return sized("png", view.getUint32(16), view.getUint32(20));
}

/** Percorre os marcadores até o SOF, que traz altura e largura; SOF4, SOF8 e SOF12 não são SOF. */
function jpeg(bytes: Uint8Array): DanfeLogoInfo {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return fail("DANFE_LOGO_INVALID", "logo");
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    if (length < 2) return fail("DANFE_LOGO_INVALID", "logo");
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (at + 9 > bytes.length) break;
      const height = (bytes[at + 5]! << 8) | bytes[at + 6]!;
      const width = (bytes[at + 7]! << 8) | bytes[at + 8]!;
      return sized("jpeg", width, height);
    }
    // Início do scan ou fim da imagem sem SOF: não há dimensão para ler.
    if (marker === 0xda || marker === 0xd9) break;
    at += 2 + length;
  }
  return fail("DANFE_LOGO_INVALID", "logo");
}

/**
 * Confere a forma da logo: PNG ou JPEG pela assinatura dos bytes (nunca pelo nome ou pelo tipo
 * declarado), dentro dos limites acima. Recusa com `NfeError` `DANFE_LOGO_INVALID` (campo
 * `logo`) ou `DANFE_LOGO_TOO_LARGE`. Não decodifica a imagem; quem vai guardar a logo usa
 * `checkDanfeLogo`.
 */
export function inspectDanfeLogo(bytes: Uint8Array): DanfeLogoInfo {
  if (bytes.length > MAX_DANFE_LOGO_BYTES) return fail("DANFE_LOGO_TOO_LARGE", "logo");
  if (PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) return png(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpeg(bytes);
  return fail("DANFE_LOGO_INVALID", "logo");
}

/**
 * O arquivo está inteiro? Vale só para a logo que alguém vai guardar (`checkDanfeLogo`): o
 * `renderDanfe` não chama isto, para que a logo gravada antes desta conferência continue saindo.
 * Recusa com `DANFE_LOGO_INCOMPLETE`. Chame depois de `inspectDanfeLogo`, que limita os bytes e
 * os pixels.
 */
export function assertCompleteDanfeLogo(bytes: Uint8Array, info: DanfeLogoInfo) {
  if (!(info.format === "png" ? readPng(bytes, info) : completeJpeg(bytes)))
    return fail("DANFE_LOGO_INCOMPLETE", "logo");
}

/**
 * Percorre o JPEG até o fim da imagem (EOI), que todo corte no meio deixa de fora, baseline ou
 * progressivo. O `pdf-lib` embute os bytes sem decodificar, então nada mais percebe o corte. Não
 * decodifica Huffman: dado trocado no meio, sem corte, passa. Cada volta avança ao menos um byte.
 * Bytes depois do EOI são aceitos, como os que câmeras e editores acrescentam.
 */
function completeJpeg(bytes: Uint8Array): boolean {
  let at = 2;
  let scans = 0;
  while (at + 2 <= bytes.length) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1]!;
    // Preenchimento: um marcador pode vir depois de vários 0xFF.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9) return scans > 0;
    // Outro início de imagem antes do fim desta: arquivos colados.
    if (marker === 0xd8 || at + 4 > bytes.length) return false;
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    if (length < 2) return false;
    at += 2 + length;
    if (marker !== 0xda) continue;
    // Dados do scan: 0xFF só é marcador quando não o seguem 0x00 (byte escapado) ou RST0 a RST7.
    let data = false;
    while (at < bytes.length) {
      const next = bytes[at + 1]!;
      if (bytes[at] !== 0xff || next === 0x00) {
        data = true;
        at += bytes[at] === 0xff ? 2 : 1;
      } else if (next === 0xff) {
        // O 0xFF repetido é preenchimento, permitido também antes de um RST.
        at += 1;
      } else if (next >= 0xd0 && next <= 0xd7) {
        at += 2;
      } else break;
    }
    if (!data) return false;
    scans += 1;
  }
  return false;
}

/** Canais e profundidades de cada tipo de cor do PNG; as demais combinações não existem. */
const PNG_COLORS: Record<number, { channels: number; depths: number[] }> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};
/** Primeira coluna, primeira linha e passos de cada passada do entrelaçado Adam7. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

interface PngPass {
  x: number;
  y: number;
  stepX: number;
  stepY: number;
  columns: number;
  rows: number;
  /** Bytes de cada linha, sem o do filtro. */
  stride: number;
}

/** Bits por pixel e passadas com pixels; `null` se o cabeçalho pede o que não existe. */
function pngLayout(bytes: Uint8Array, { width, height }: DanfeLogoInfo) {
  const depth = bytes[24]!;
  const color = PNG_COLORS[bytes[25]!];
  const interlace = bytes[28]!;
  if (!color?.depths.includes(depth) || interlace > 1) return null;
  const pixelBits = color.channels * depth;
  const passes: PngPass[] = [];
  for (const [x, y, stepX, stepY] of interlace ? ADAM7 : [[0, 0, 1, 1] as const]) {
    const columns = Math.max(0, Math.ceil((width - x) / stepX));
    const rows = Math.max(0, Math.ceil((height - y) / stepY));
    const stride = Math.ceil((columns * pixelBits) / 8);
    if (columns && rows) passes.push({ x, y, stepX, stepY, columns, rows, stride });
  }
  return { pixelBits, passes };
}

/**
 * Percorre os blocos do PNG até o IEND e descomprime a imagem com o zlib do Node. O decodificador
 * do `pdf-lib` não confere limites: com os dados cortados, ele repete para sempre ou devolve uma
 * imagem pela metade, procura além do arquivo o byte zero que separa os textos e reserva memória
 * pelo que o cabeçalho e os quadros de animação declaram. Devolve as linhas, com o byte do filtro, e
 * os blocos de cor inteiros; `null` se o arquivo não está inteiro.
 */
function readPng(bytes: Uint8Array, info: DanfeLogoInfo) {
  const layout = pngLayout(bytes, info);
  if (!layout) return fail("DANFE_LOGO_INVALID", "logo");
  const expected = layout.passes.reduce((sum, pass) => sum + pass.rows * (1 + pass.stride), 0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data: Uint8Array[] = [];
  const colors: Uint8Array[] = [];
  let at = 8;
  for (;;) {
    // Tamanho, tipo e CRC ocupam 12 bytes em volta do conteúdo.
    if (at + 12 > bytes.length) return null;
    const end = at + 8 + view.getUint32(at);
    if (end + 4 > bytes.length) return null;
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const content = bytes.subarray(at + 8, end);
    if (type === "IEND") break;
    // Um segundo cabeçalho trocaria as dimensões já conferidas.
    if (type === "IHDR" && at !== 8) return null;
    if (type === "IDAT") data.push(content);
    if (type === "PLTE" || type === "tRNS") colors.push(bytes.subarray(at, end + 4));
    // Animação, mesmo de um quadro só: o quadro traz dimensões próprias, fora do limite de pixels.
    if (["acTL", "fcTL", "fdAT"].includes(type)) return fail("DANFE_LOGO_INVALID", "logo");
    if ((type === "tEXt" || type === "iTXt") && !separated(content, type)) return null;
    at = end + 4;
  }
  try {
    // Sobra pequena depois das linhas não é corte. No entrelaçado ela é descartada; no outro, quem
    // decide se a aceita é o decodificador.
    const maxOutputLength = expected + 64 * 1024;
    const rows = inflateSync(Buffer.concat(data), { maxOutputLength });
    return rows.length >= expected ? { ...layout, rows, colors } : null;
  } catch {
    return null;
  }
}

/** Desfaz os filtros das linhas de uma passada, que começa em `start`, no próprio `rows`. */
function unfilter(rows: Uint8Array, start: number, pass: PngPass, pixelBytes: number) {
  const line = pass.stride + 1;
  for (let y = 0; y < pass.rows; y++) {
    const at = start + y * line;
    const filter = rows[at]!;
    for (let i = 1; filter && i < line; i++) {
      const left = i > pixelBytes ? rows[at + i - pixelBytes]! : 0;
      const up = y ? rows[at + i - line]! : 0;
      const corner = y && i > pixelBytes ? rows[at + i - line - pixelBytes]! : 0;
      let guess = filter === 1 ? left : filter === 2 ? up : (left + up) >> 1;
      if (filter > 3) {
        const [a, b, c] = [
          Math.abs(up - corner),
          Math.abs(left - corner),
          Math.abs(left + up - 2 * corner),
        ];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      rows[at + i] = rows[at + i]! + guess;
    }
  }
}

/**
 * O mesmo PNG sem entrelaçado (#1343). O decodificador do `pdf-lib` reserva memória de menos para as
 * sete passadas e estraga o filtro da passada seguinte a uma vazia: a imagem pequena ou de poucos
 * bits é recusada ou sai com pixels errados. O PNG sem entrelaçado volta como veio, e também o que
 * não está inteiro, para que a logo gravada antes da conferência tenha o tratamento de sempre.
 */
export function deinterlacedPng(bytes: Uint8Array, info: DanfeLogoInfo): Uint8Array {
  if (bytes[28] !== 1) return bytes;
  let png: ReturnType<typeof readPng>;
  try {
    png = readPng(bytes, info);
  } catch {
    return bytes;
  }
  if (!png) return bytes;
  const { pixelBits, passes, rows, colors } = png;
  const pixelBytes = Math.ceil(pixelBits / 8);
  const line = 1 + Math.ceil((info.width * pixelBits) / 8);
  // Linhas com o filtro zero, que não muda os bytes.
  const out = new Uint8Array(line * info.height);
  let start = 0;
  for (const pass of passes) {
    unfilter(rows, start, pass, pixelBytes);
    for (let row = 0; row < pass.rows; row++) {
      const from = start + row * (pass.stride + 1) + 1;
      const to = (pass.y + row * pass.stepY) * line + 1;
      for (let column = 0; column < pass.columns; column++) {
        const x = pass.x + column * pass.stepX;
        if (pixelBits >= 8) {
          for (let i = 0; i < pixelBytes; i++)
            out[to + x * pixelBytes + i] = rows[from + column * pixelBytes + i]!;
          continue;
        }
        // Vários pixels por byte, do bit mais alto para o mais baixo.
        const read = column * pixelBits;
        const write = x * pixelBits;
        const value =
          (rows[from + (read >> 3)]! >> (8 - pixelBits - (read & 7))) & (2 ** pixelBits - 1);
        out[to + (write >> 3)]! |= value << (8 - pixelBits - (write & 7));
      }
    }
    start += pass.rows * (pass.stride + 1);
  }
  // Assinatura e IHDR, só com o entrelaçado desligado.
  const head = bytes.slice(0, 33);
  head[28] = 0;
  return Buffer.concat([
    head,
    ...colors,
    pngChunk("IDAT", deflateSync(out)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

/** Bloco com o CRC zerado: só o decodificador do `pdf-lib` lê esse PNG, e ele não o confere. */
function pngChunk(type: string, content: Uint8Array) {
  const chunk = Buffer.alloc(content.length + 12);
  chunk.writeUInt32BE(content.length, 0);
  chunk.write(type, 4, "latin1");
  chunk.set(content, 8);
  return chunk;
}

/** Os separadores do texto do PNG estão dentro do bloco: um no `tEXt`, três no `iTXt`. */
function separated(content: Uint8Array, type: "tEXt" | "iTXt"): boolean {
  const keyword = content.indexOf(0);
  if (keyword < 0 || type === "tEXt") return keyword >= 0;
  // Depois da palavra-chave vêm dois bytes de compressão, o idioma e a palavra traduzida.
  const language = content.indexOf(0, keyword + 3);
  return language >= 0 && content.indexOf(0, language + 1) >= 0;
}
