import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { inspectPdf, readPdfText } from "../../tests/helpers/pdf";
import { code128Values, readNfeForDanfe, renderDanfe } from "./src/danfe";
import { code128Bars, code128Widths } from "./src/danfe/code128";
import { accessKey, eventXml, nfeXml, type FixtureOptions } from "./tests/danfeFixtures";

const KEY = accessKey();
const ALPHA_KEY = accessKey("12ABC34501DE35");
const ORIGIN = "evento preservado pela plataforma, sem consulta ao fisco";
const WATERMARKS = new Set(["SEM VALOR FISCAL", "NF-e CANCELADA", "NF-e DENEGADA"]);
const FOOTER_TOP = 20;

type Pages = Awaited<ReturnType<typeof readPdfText>>;

/**
 * Nenhum texto se sobrepõe a outro nem desce até o rodapé: blocos que invadem a tabela de itens
 * ou o rodapé aparecem como textos encavalados. A marca diagonal fica de fora, porque o leitor a
 * mede sem a rotação.
 */
function overlaps(pages: Pages) {
  const found: string[] = [];
  pages.forEach((page, p) => {
    const boxes = page.boxes.filter((b) => b.str.trim() && !WATERMARKS.has(b.str));
    const footer = boxes.filter((b) => b.y < FOOTER_TOP);
    if (footer.length !== 1 || !footer[0]!.str.startsWith("DANFE gerado"))
      found.push(`folha ${p + 1}: rodapé com ${footer.map((b) => b.str).join(" | ")}`);
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!,
          b = boxes[j]!;
        if (
          a.x < b.x + b.width - 0.3 &&
          b.x < a.x + a.width - 0.3 &&
          a.y < b.y + b.height - 0.3 &&
          b.y < a.y + a.height - 0.3
        )
          found.push(`folha ${p + 1}: "${a.str}" x "${b.str}"`);
      }
  });
  return found;
}

/**
 * Renderiza e lê o texto do PDF com outro motor (pdf.js). Com `DANFE_PNG_DIR`, rasteriza e grava
 * cada folha em PNG para conferência visual; a pasta fica fora do Git.
 */
async function render(name: string, xml: string, evidence?: Parameters<typeof renderDanfe>[1]) {
  const bytes = await renderDanfe(xml, evidence);
  const pages = await readPdfText(bytes);
  const dir = process.env.DANFE_PNG_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${name}.pdf`), bytes);
    (await inspectPdf(bytes)).forEach((page, i) =>
      writeFileSync(path.join(dir, `${name}-${i + 1}.png`), page.png),
    );
  }
  expect(pages.flatMap((p) => p.outside).filter((item) => !WATERMARKS.has(item))).toEqual([]);
  expect(overlaps(pages)).toEqual([]);
  return { bytes, pages, text: pages.map((p) => p.text).join(" ") };
}
const xmlWith = (options: FixtureOptions) => nfeXml(options);
const cancellation = (key = KEY, options: Parameters<typeof eventXml>[1] = {}) => ({
  events: [eventXml(key, options)],
  origin: ORIGIN,
});

/** Lê de volta as barras desenhadas: larguras → símbolos → valores → texto da chave. */
function decodeBars(text: string) {
  const { bars, modules } = code128Bars(text);
  const widths: number[] = [];
  bars.forEach(([start, width], i) => {
    widths.push(width);
    const next = bars[i + 1];
    if (next) widths.push(next[0] - start - width);
  });
  if (widths.reduce((a, b) => a + b) !== modules) throw new Error("barras fora da conta");
  const table = new Map(
    Array.from({ length: 107 }, (_, v) => [code128Widths(v).join(""), v] as const),
  );
  const values: number[] = [];
  for (let i = 0; i < widths.length;) {
    const size = widths.length - i === 7 ? 7 : 6;
    const value = table.get(widths.slice(i, i + size).join(""));
    if (value === undefined) throw new Error(`símbolo desconhecido na posição ${i}`);
    values.push(value);
    i += size;
  }
  const [start, ...rest] = values;
  const stop = rest.pop();
  const check = rest.pop()!;
  const sum = [start!, ...rest].reduce((total, v, i) => total + v * (i || 1), 0);
  let set = start === 105 ? "C" : "A";
  let decoded = "";
  for (const v of rest) {
    if (set === "C" && v === 101) set = "A";
    else if (set === "A" && v === 99) set = "C";
    else decoded += set === "C" ? String(v).padStart(2, "0") : String.fromCharCode(v + 32);
  }
  return { decoded, checksumOk: sum % 103 === check, stop };
}

describe("CODE-128 da chave de acesso", () => {
  it("reproduz o exemplo da NT 2025.001: C, troca para A nas letras e DV 30", () => {
    expect(code128Values("5225AB83")).toEqual([105, 52, 25, 101, 33, 34, 99, 83, 30, 106]);
  });

  it("as barras desenhadas decodificam de volta para a chave, com DV e parada", () => {
    for (const key of [KEY, ALPHA_KEY])
      expect(decodeBars(key)).toEqual({ decoded: key, checksumOk: true, stop: 106 });
  });
});

describe("leitura do XML para o DANFE", () => {
  it("lê partes, protocolo, totais e itens com o texto decimal do XML", () => {
    const data = readNfeForDanfe(xmlWith({ rtc: true }));
    expect(data).toMatchObject({
      key: KEY,
      status: {
        kind: "authorized",
        protocol: { number: "135260000000123", receivedAt: "2026-10-30T23:31:05-03:00" },
      },
      totals: { vNF: "1234567.89", vFrete: "12.34", vFCP: "0.00", vICMSUFDest: null },
      ibsCbsTotals: { vCBS: "0.72", vIS: "10.00", vIBSMono: null },
    });
    expect(data.items[0]).toMatchObject({
      cst: "000",
      quantity: "2.0000",
      unitValue: "50.0000000001",
      // gRed informado: a alíquota impressa é a efetiva, não a vigente (NT 2026.010, 4.3).
      ibsCbs: { rateCbs: "0.3600", rateUf: "0.1000", classTrib: "000001" },
      is: { rate: "10.0000", value: "10.00" },
    });
  });

  it("recusa outro modelo, chave com DV errado e valor não decimal", () => {
    const xml = xmlWith({});
    expect(() => readNfeForDanfe(xml.replace("<mod>55</mod>", "<mod>65</mod>"))).toThrow(
      expect.objectContaining({ code: "DANFE_MODEL_UNSUPPORTED" }),
    );
    expect(() => readNfeForDanfe(xml.replace(`NFe${KEY}`, `NFe${KEY.slice(0, 43)}0`))).toThrow(
      expect.objectContaining({ code: "DANFE_XML_INVALID", field: "Id" }),
    );
    expect(() => readNfeForDanfe(xml.replace("<vFrete>12.34", "<vFrete>12,34"))).toThrow(
      expect.objectContaining({ code: "DANFE_XML_INVALID", field: "vFrete" }),
    );
  });
});

describe("situação impressa: mesmas regras da importação", () => {
  const statusOf = (xml: string, evidence?: Parameters<typeof readNfeForDanfe>[1]) =>
    readNfeForDanfe(xml, evidence).status;

  it("assinatura, protocolo completo e digVal válidos: autorizada", () => {
    expect(statusOf(xmlWith({}))).toMatchObject({ kind: "authorized" });
  });

  it("protocolo sem digVal, com digVal errado ou sem nProt não autoriza", () => {
    expect(statusOf(xmlWith({ protocol: { digVal: null } }))).toEqual({
      kind: "unauthorized",
      reason: "identidade da chave e do protocolo não confere (NFE_PROTOCOL_INCOMPLETE)",
    });
    expect(statusOf(xmlWith({ protocol: { digVal: "AAAAAAAAAAAAAAAAAAAAAAAAAAA=" } }))).toEqual({
      kind: "unauthorized",
      reason: "identidade da chave e do protocolo não confere (NFE_PROTOCOL_DIGEST_MISMATCH)",
    });
    expect(statusOf(xmlWith({ protocol: { nProt: null } }))).toEqual({
      kind: "unauthorized",
      reason: "identidade da chave e do protocolo não confere (NFE_PROTOCOL_INCOMPLETE)",
    });
  });

  it("XML alterado depois de assinado, mantendo o DigestValue, não sai como autorizado", () => {
    const tampered = xmlWith({
      tamper: (signed) => signed.replace("PRODUTO SINTETICO 1<", "PRODUTO ADULTERADO 1<"),
    });
    expect(statusOf(tampered)).toEqual({
      kind: "unauthorized",
      reason: "assinatura XML não confere (SIGNATURE_INVALID_OR_UNSUPPORTED)",
    });
  });

  it("denegada (110, 301, 302, 303) é DENEGADA", () => {
    for (const cStat of ["110", "301", "302", "303"])
      expect(statusOf(xmlWith({ protocol: { cStat } }))).toMatchObject({ kind: "denied", cStat });
  });

  it("cancelamento registrado sobre autorização comprovada: CANCELADA com protocolo", () => {
    expect(statusOf(xmlWith({}), cancellation())).toEqual({
      kind: "cancelled",
      event: { number: "135260000000999", registeredAt: "2026-10-31T09:00:07-03:00" },
      origin: ORIGIN,
      authorization: { number: "135260000000123", receivedAt: "2026-10-30T23:31:05-03:00" },
    });
  });

  it("cancelamento sem autorização comprovada continua SEM VALOR FISCAL", () => {
    expect(statusOf(xmlWith({ protocol: null }), cancellation())).toMatchObject({
      kind: "cancelled",
      authorization: { missing: "sem protocolo de autorização de uso" },
    });
    // Evento de outro ambiente sobre nota não comprovada: conflito, não cancelamento.
    expect(statusOf(xmlWith({ protocol: null }), cancellation(KEY, { tpAmb: "2" }))).toEqual({
      kind: "conflict",
      conflicts: ["ENVIRONMENT_MISMATCH"],
    });
  });

  it("evento de outro ambiente ou de outro protocolo é conflito", () => {
    expect(statusOf(xmlWith({}), cancellation(KEY, { tpAmb: "2" }))).toEqual({
      kind: "conflict",
      conflicts: ["ENVIRONMENT_MISMATCH"],
    });
    expect(statusOf(xmlWith({}), cancellation(KEY, { nProt: "135260000000777" }))).toEqual({
      kind: "conflict",
      conflicts: ["CANCELLATION_PROTOCOL_CONFLICT"],
    });
  });

  it("evento de outra nota é recusado, mesmo com a nota não comprovada", () => {
    const foreign = cancellation(accessKey("11444777000161"));
    const tampered = xmlWith({
      tamper: (signed) => signed.replace("PRODUTO SINTETICO 1<", "PRODUTO ADULTERADO 1<"),
    });
    for (const xml of [xmlWith({}), xmlWith({ protocol: null }), tampered])
      expect(() => statusOf(xml, foreign)).toThrow(
        expect.objectContaining({ code: "DANFE_EVIDENCE_INVALID", field: "chNFe" }),
      );
    // Nota adulterada com evento da mesma chave em outro ambiente: conflito.
    expect(statusOf(tampered, cancellation(KEY, { tpAmb: "2" }))).toEqual({
      kind: "conflict",
      conflicts: ["ENVIRONMENT_MISMATCH"],
    });
    // Nota adulterada com cancelamento próprio: CANCELADA sem autorização comprovada.
    expect(statusOf(tampered, cancellation())).toMatchObject({
      kind: "cancelled",
      authorization: { missing: "assinatura XML não confere (SIGNATURE_INVALID_OR_UNSUPPORTED)" },
    });
  });
});

describe("DANFE em PDF", () => {
  it("nota simples autorizada: quadros, valores exatos e protocolo, sem marca", async () => {
    const { pages, text } = await render("simples", xmlWith({ infCpl: "Pedido 42." }));
    expect(pages).toHaveLength(1);
    for (const piece of [
      "RECEBEMOS DE EMITENTE SINTETICO DE TESTE LTDA",
      "DANFE",
      "Nº 000.000.123",
      "SÉRIE 001",
      "FOLHA 1/1",
      "11.222.333/0001-81",
      "11.444.777/0001-61",
      "135260000000123 - 30/10/2026 23:31:05",
      "VENDA DE MERCADORIA SINTETICA",
      "3 - REGIME NORMAL",
      // Data e hora do XML, sem conversão de fuso.
      "30/10/2026",
      "31/10/2026",
      "08:15:00",
      "1.234.567,89",
      "12,34",
      "50,0000000001",
      "2,0000",
      "ICMS 18,00%",
      "IPI 5,00%",
      "0 - Remetente (CIF)",
      "ABC1D23",
      "12.345.678/0001-95",
      "13,250",
      "Inf. ao fisco: DOCUMENTO SINTETICO",
      "Pedido 42.",
    ])
      expect(text).toContain(piece);
    expect(text).toContain(KEY.replace(/(.{4})(?=.)/g, "$1 "));
    expect(text).not.toContain("SEM VALOR FISCAL");
    expect(text).not.toContain("TOTAL DO IBS / CBS / IS");
    expect(text).not.toContain("FATURA / DUPLICATAS");
    expect(text).not.toContain("CÁLCULO DO ISSQN");
  });

  it("grupos RTC: total do IBS/CBS/IS e tributos alinhados por item", async () => {
    const { text, pages } = await render("rtc", xmlWith({ rtc: true }));
    for (const piece of [
      "TOTAL DO IBS / CBS / IS",
      "VALOR DA CBS",
      "0,72",
      "VALOR DO IMPOSTO SELETIVO",
      "10,00",
      "cClassTrib 000001",
      "CBS 0,36%",
      "IBS UF 0,10%",
      "IBS MUN 0,00%",
      "IS 10,00%",
      "IBS/CBS 100,00",
    ])
      expect(text).toContain(piece);
    expect(text).not.toContain("VALOR DO IBS MONOFÁSICO");
    // Base, alíquota e valor de cada tributo na mesma linha de base.
    const y = (str: string) => pages[0]!.boxes.find((b) => b.str === str)!.y;
    expect(y("IS 100,00")).toBe(y("IS 10,00%"));
    expect(y("IPI 100,00")).toBe(y("IPI 5,00%"));
    expect(y("IBS/CBS 100,00")).toBe(y("CBS 0,36%"));
  });

  it("sem autorização comprovada: SEM VALOR FISCAL e o motivo", async () => {
    const none = await render("sem-protocolo", xmlWith({ protocol: null }));
    expect(none.text).toContain(
      "SEM VALOR FISCAL - documento não autorizado: sem protocolo de autorização de uso.",
    );
    expect(none.text).toContain("NÃO AUTORIZADA - SEM PROTOCOLO VÁLIDO");
    const tampered = await render(
      "adulterada",
      xmlWith({ tamper: (s) => s.replace("PRODUTO SINTETICO 1<", "PRODUTO ADULTERADO 1<") }),
    );
    expect(tampered.text).toContain("assinatura XML não confere");
    expect(tampered.text).not.toContain("135260000000123 - 30/10/2026");
  });

  it("homologação sai sempre com SEM VALOR FISCAL", async () => {
    const { pages } = await render("homologacao", xmlWith({ tpAmb: "2", items: 40 }));
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages)
      expect(page.text).toContain("SEM VALOR FISCAL - NF-e emitida em ambiente de homologação.");
    expect(pages[0]!.text).toContain("NF-e EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO - SEM VALOR FISCAL.");
  });
});

describe("quebra de linha no PDF", () => {
  it("infCpl de 5.000 caracteres sem espaço sai inteiro no PDF", async () => {
    const bytes = await renderDanfe(xmlWith({ infCpl: "A".repeat(5000) }));
    const pages = await readPdfText(bytes);
    const printed = pages.flatMap((p) => p.boxes).filter((b) => /^A+$/.test(b.str));
    expect(printed.reduce((total, b) => total + b.str.length, 0)).toBe(5000);
  });
});
