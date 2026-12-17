import { describe, expect, it } from "vite-plus/test";
import { readingFrom, type Barcode } from "./danfe-barcode";

// Fictitious keys: only their length, characters and model matter here; the validator checks
// the rest.
const key = "35260911222333000181550010000000691123456787";
const other = "35260911222333000181550010000000701123456780";
const nfce = "35260911222333000181650010000000691123456787";
const bars = (...texts: string[]): Barcode[] => texts.map((text) => ({ format: "Code128", text }));
const qr = (text: string): Barcode => ({ format: "QRCode", text });

describe("o que os códigos lidos da foto significam", () => {
  it("uma chave, a mesma lida mais de uma vez, vai para o campo como foi lida", () => {
    expect(readingFrom(bars(key))).toEqual({ kind: "one", key });
    expect(readingFrom(bars(key, key))).toEqual({ kind: "one", key });
  });

  it("chaves diferentes ficam para a pessoa escolher", () => {
    expect(readingFrom(bars(key, other, key))).toEqual({ kind: "many", keys: [key, other] });
  });

  it.each([
    ["incompleto", [key.slice(0, 43)], [43], false],
    [
      "de 44 com caractere estranho, ao lado de outros",
      ["0123456789", key.slice(0, 43) + "#"],
      [10],
      true,
    ],
  ])("um código %s não é chave e não é corrigido", (_, texts, lengths, malformed) => {
    expect(readingFrom(bars(...texts))).toEqual({ kind: "not_key", lengths, malformed });
  });

  it("o QR code de um cupom NFC-e diz só que é NFC-e", () => {
    const v2 = `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${nfce}|2|1|1|ABCDEF`;
    const v1 = `http://www.fazenda.pr.gov.br/nfce/qrcode?chNFe=${nfce}&nVersao=100&tpAmb=1`;
    expect(readingFrom([qr(v2)])).toEqual({ kind: "nfce" });
    expect(readingFrom([qr(v1)])).toEqual({ kind: "nfce" });
    // A DANFE key beside it wins: the person reads the NF-e.
    expect(readingFrom([qr(v2), ...bars(key)])).toEqual({ kind: "one", key });
  });
});
