import { fail } from "../errors.js";

/**
 * Logomarca do emitente no quadro de identificação do DANFE (#1129). Sem dependência de PDF: a
 * mutation que guarda a logo confere o mesmo que o gerador antes de aceitá-la.
 */
export const MAX_DANFE_LOGO_BYTES = 128 * 1024;
/** Lado máximo em pixels; o quadro tem cerca de 2 cm, e 2000 px passam de 2.000 dpi. */
export const MAX_DANFE_LOGO_SIDE = 2000;

export interface DanfeLogoInfo {
  format: "png" | "jpeg";
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function sized(format: DanfeLogoInfo["format"], width: number, height: number): DanfeLogoInfo {
  if (width < 1 || height < 1 || width > MAX_DANFE_LOGO_SIDE || height > MAX_DANFE_LOGO_SIDE)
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
 * declarado), até `MAX_DANFE_LOGO_BYTES` e com cada lado entre 1 e `MAX_DANFE_LOGO_SIDE` px.
 * Recusa com `NfeError` `DANFE_LOGO_INVALID` (campo `logo`) ou `DANFE_LOGO_TOO_LARGE`. Não
 * decodifica a imagem: dado comprimido corrompido só aparece no gerador, que também recusa.
 */
export function inspectDanfeLogo(bytes: Uint8Array): DanfeLogoInfo {
  if (bytes.length > MAX_DANFE_LOGO_BYTES) return fail("DANFE_LOGO_TOO_LARGE", "logo");
  if (PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) return png(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpeg(bytes);
  return fail("DANFE_LOGO_INVALID", "logo");
}
