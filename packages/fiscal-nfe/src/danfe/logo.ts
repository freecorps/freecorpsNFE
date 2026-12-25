import { inflateSync } from "node:zlib";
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
  if (!(info.format === "png" ? completePng(bytes, info) : completeJpeg(bytes)))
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
    const start = at;
    while (at < bytes.length) {
      const next = bytes[at + 1]!;
      if (bytes[at] !== 0xff) at += 1;
      else if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) at += 2;
      else break;
    }
    if (at === start) return false;
    scans += 1;
  }
  return false;
}

/**
 * Percorre os blocos do PNG até o IEND e descomprime a imagem com o zlib do Node. O decodificador
 * do `pdf-lib` não confere limites: com os dados cortados, ele repete para sempre ou devolve uma
 * imagem pela metade, e procura além do arquivo o byte zero que separa os textos.
 */
function completePng(bytes: Uint8Array, { width, height }: DanfeLogoInfo): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data: Uint8Array[] = [];
  let at = 8;
  for (;;) {
    // Tamanho, tipo e CRC ocupam 12 bytes em volta do conteúdo.
    if (at + 12 > bytes.length) return false;
    const end = at + 8 + view.getUint32(at);
    if (end + 4 > bytes.length) return false;
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const content = bytes.subarray(at + 8, end);
    if (type === "IEND") break;
    // Um segundo cabeçalho trocaria as dimensões já conferidas.
    if (type === "IHDR" && at !== 8) return false;
    if (type === "IDAT") data.push(content);
    // Quadro de animação: o `pdf-lib` o descomprimiria sem esta conferência.
    if (type === "fdAT") return fail("DANFE_LOGO_INVALID", "logo");
    if ((type === "tEXt" || type === "iTXt") && !separated(content, type)) return false;
    at = end + 4;
  }
  try {
    // Teto: 8 bytes por pixel (RGBA de 16 bits) e, por linha, o filtro e a sobra do entrelaçado.
    const maxOutputLength = 8 * width * height + 4 * height + 64;
    return inflateSync(Buffer.concat(data), { maxOutputLength }).length > 0;
  } catch {
    return false;
  }
}

/** Os separadores do texto do PNG estão dentro do bloco: um no `tEXt`, três no `iTXt`. */
function separated(content: Uint8Array, type: "tEXt" | "iTXt"): boolean {
  const keyword = content.indexOf(0);
  if (keyword < 0 || type === "tEXt") return keyword >= 0;
  // Depois da palavra-chave vêm dois bytes de compressão, o idioma e a palavra traduzida.
  const language = content.indexOf(0, keyword + 3);
  return language >= 0 && content.indexOf(0, language + 1) >= 0;
}
