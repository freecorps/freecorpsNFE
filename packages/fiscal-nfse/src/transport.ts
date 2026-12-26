import { gunzipSync, gzipSync } from "node:zlib";
import { fail } from "./errors.js";

export type { NfseHttpRequest, NfseHttpResponse, NfseTransport } from "./http.js";

/** O XML fiscal viaja como gzip+base64 num campo JSON. */
export const gzipB64 = (xml: string): string =>
  gzipSync(Buffer.from(xml, "utf8")).toString("base64");

/** Teto do XML descompactado vindo do fisco: corta bomba de descompressão. */
export const MAX_XML_BYTES = 8 * 1024 * 1024;

/** `Buffer.from` pula em silêncio o que está fora do alfabeto; quebra de linha e falta do `=` valem. */
function base64Bytes(b64: string): Buffer {
  const compact = b64.replace(/[\t\n\r ]+/g, "");
  const data = compact.replace(/={1,2}$/, "");
  const padded = data.length !== compact.length;
  if (!/^[A-Za-z0-9+/]+$/.test(data) || data.length % 4 === 1 || (padded && compact.length % 4))
    throw new Error("BASE64_INVALID");
  return Buffer.from(data, "base64");
}

/**
 * O texto devolvido volta aos mesmos bytes que o fisco compactou, com o BOM se veio: é ele que
 * vira o original guardado. Base64, gzip ou UTF-8 inválido e teto excedido viram
 * `XML_DECOMPRESS_INVALID`.
 */
export const gunzipB64 = (b64: string): string => {
  try {
    const bytes = gunzipSync(base64Bytes(b64), { maxOutputLength: MAX_XML_BYTES });
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return fail("XML_DECOMPRESS_INVALID", "Não foi possível descompactar o XML recebido.");
  }
};
