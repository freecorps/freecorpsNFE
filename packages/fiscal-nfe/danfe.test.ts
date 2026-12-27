import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { redPixels, solidLogo as solidImage } from "../../tests/helpers/logo";
import { inspectPdf, readPdfText } from "../../tests/helpers/pdf";
import {
  DANFE_GENERATOR_VERSION,
  MAX_EVENTS,
  MAX_ORIGIN_LENGTH,
  checkDanfeLogo,
  code128Values,
  readNfeForDanfe,
  renderDanfe,
} from "./src/danfe";
import { code128Bars, code128Widths } from "./src/danfe/code128";
import { MIN_SIZE, breakLines } from "./src/danfe/draw";
import {
  assertCompleteDanfeLogo,
  deinterlacedPng,
  MAX_DANFE_LOGO_BYTES,
  MAX_DANFE_LOGO_SIDE,
} from "./src/danfe/logo";
import { BASELINE_JPEG, PROGRESSIVE_JPEG, RESTART_JPEG } from "./tests/jpegFixtures";
import { deriveFiscalSituation, processNfe } from "./src/index";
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
  // A marca, girada, começa embaixo à esquerda: com os quadros até o fim da folha, o começo cairia no rodapé.
  const marks = pages.map((p) => p.boxes.filter((b) => WATERMARKS.has(b.str)));
  expect(marks.flat().filter((b) => b.y < FOOTER_TOP)).toEqual([]);
  // O menor corpo que o DANFE.md declara vale para todo texto, rótulo ou valor.
  const small = pages.flatMap((p) => p.boxes).filter((b) => b.str.trim() && b.height < MIN_SIZE);
  expect(small.map((b) => `${b.str} (${b.height})`)).toEqual([]);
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
  it("item sem quantidade é recusado antes do leiaute", async () => {
    const xml = nfeXml({})
      .replace(/<qCom>[^<]*<\/qCom>/, "")
      .replace(/<vProd>[^<]*<\/vProd>/, "");
    await expect(renderDanfe(xml)).rejects.toThrow("XML_FIELD_INVALID");
  });

  it("reproduz o exemplo da NT 2025.001: C, troca para A nas letras e DV 30", () => {
    expect(code128Values("5225AB83")).toEqual([105, 52, 25, 101, 33, 34, 99, 83, 30, 106]);
  });

  it("codifica a chave numérica inteira no conjunto C, com DV módulo 103", () => {
    const values = code128Values(KEY);
    expect(values[0]).toBe(105);
    expect(values.slice(1, 23)).toEqual(KEY.match(/\d\d/g)!.map(Number));
    const sum = values.slice(0, 23).reduce((total, v, i) => total + v * (i || 1), 0);
    expect(values.slice(23)).toEqual([sum % 103, 106]);
  });

  it("chave com CNPJ alfanumérico alterna para A nas letras e volta a C", () => {
    // 352610 | 12ABC34501DE35 | ...: dígito ímpar antes da letra fica em A.
    expect(code128Values(ALPHA_KEY).slice(0, 12)).toEqual([
      105, 35, 26, 10, 12, 101, 33, 34, 35, 19, 99, 45,
    ]);
    expect(code128Values("123A")).toEqual([105, 12, 101, 19, 33, expect.any(Number), 106]);
  });

  it("as barras desenhadas decodificam de volta para a chave, com DV e parada", () => {
    for (const key of [KEY, ALPHA_KEY, "5225AB83"])
      expect(decodeBars(key)).toEqual({ decoded: key, checksumOk: true, stop: 106 });
  });

  it("tabela de símbolos: 11 módulos, barras somando par e padrões distintos", () => {
    const seen = new Set<string>();
    for (let v = 0; v <= 105; v++) {
      const widths = code128Widths(v);
      expect(widths.reduce((a, b) => a + b)).toBe(11);
      expect((widths[0]! + widths[2]! + widths[4]!) % 2).toBe(0);
      seen.add(widths.join(""));
    }
    expect(seen.size).toBe(106);
    expect(code128Widths(106)).toEqual([2, 3, 3, 1, 1, 1, 2]);
    expect(code128Bars(KEY).modules).toBe(24 * 11 + 13);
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

  it("sem protocolo, protocolo de outro ambiente ou cStat que não autoriza", () => {
    expect(statusOf(xmlWith({ protocol: null }))).toEqual({
      kind: "unauthorized",
      reason: "sem protocolo de autorização de uso",
    });
    expect(statusOf(xmlWith({ protocol: { tpAmb: "2" } }))).toMatchObject({
      kind: "unauthorized",
      reason: expect.stringContaining("NFE_PROTOCOL_MISMATCH"),
    });
    expect(statusOf(xmlWith({ protocol: { cStat: "204" } }))).toEqual({
      kind: "unauthorized",
      reason: "protocolo com cStat 204, que não autoriza o uso",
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

  it("evento de outro ambiente que não contaria é ignorado, como na derivação", () => {
    const xml = xmlWith({});
    const tamperedEvent = eventXml(KEY, { tpAmb: "2" }).replace(
      "CANCELAMENTO DE FIXTURE SINTETICA",
      "CANCELAMENTO ADULTERADO SINTETICO",
    );
    for (const event of [
      eventXml(KEY, { tpAmb: "2", cStat: "573" }),
      eventXml(KEY, { tpAmb: "2", cStat: "136" }),
      tamperedEvent,
    ])
      expect(statusOf(xml, { events: [event], origin: ORIGIN })).toMatchObject({
        kind: "authorized",
      });
    // O mesmo cancelamento, registrado e íntegro, continua em conflito.
    expect(statusOf(xml, cancellation(KEY, { tpAmb: "2" }))).toEqual({
      kind: "conflict",
      conflicts: ["ENVIRONMENT_MISMATCH"],
    });
  });

  it("conflito de ambiente mostra também os demais códigos", () => {
    const events = [
      eventXml(KEY, { tpAmb: "2" }),
      eventXml(KEY, { nProt: "135260000000777", sequence: 2 }),
    ];
    expect(statusOf(xmlWith({}), { events, origin: ORIGIN })).toEqual({
      kind: "conflict",
      conflicts: ["CANCELLATION_PROTOCOL_CONFLICT", "ENVIRONMENT_MISMATCH"],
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

  it("dois cancelamentos registrados: o de menor sequência, em qualquer ordem", async () => {
    const xml = xmlWith({});
    const first = eventXml(KEY, { sequence: 1 });
    const second = eventXml(KEY, { sequence: 2 });
    expect(statusOf(xml, { events: [second, first], origin: ORIGIN })).toMatchObject({
      kind: "cancelled",
      event: { number: "135260000000999" },
    });
    const a = await renderDanfe(xml, { events: [first, second], origin: ORIGIN });
    const b = await renderDanfe(xml, { events: [second, first], origin: ORIGIN });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it("limita a quantidade de eventos e recusa origem sem evento", () => {
    const xml = xmlWith({});
    const limit = Array.from({ length: MAX_EVENTS }, (_, i) => eventXml(KEY, { sequence: i + 1 }));
    expect(statusOf(xml, { events: limit, origin: ORIGIN })).toMatchObject({
      kind: "cancelled",
      event: { number: "135260000000999" },
    });
    const many = [...limit, eventXml(KEY, { sequence: MAX_EVENTS + 1 })];
    expect(() => statusOf(xml, { events: many, origin: ORIGIN })).toThrow(
      expect.objectContaining({ code: "DANFE_EVIDENCE_INVALID", field: "events" }),
    );
    expect(() => statusOf(xml, { origin: ORIGIN })).toThrow(
      expect.objectContaining({ code: "DANFE_EVIDENCE_INVALID", field: "origin" }),
    );
  });

  it("aceita os bytes preservados e produz o mesmo PDF do texto", async () => {
    const xml = xmlWith({});
    const fromText = await renderDanfe(xml, cancellation());
    const fromBytes = await renderDanfe(new TextEncoder().encode(xml), cancellation());
    expect(Buffer.from(fromBytes).equals(Buffer.from(fromText))).toBe(true);
  });

  it("denegada com cancelamento é conflito, como na situação do documento", () => {
    expect(statusOf(xmlWith({ protocol: { cStat: "302" } }), cancellation())).toEqual({
      kind: "conflict",
      conflicts: ["FISCAL_STATUS_CONFLICT"],
    });
  });

  it("evento 136, rejeitado ou que não é cancelamento não muda a situação", () => {
    for (const options of [{ cStat: "136" }, { cStat: "573" }, { tpEvento: "110110" }])
      expect(statusOf(xmlWith({}), cancellation(KEY, options))).toMatchObject({
        kind: "authorized",
      });
  });

  it("evento exige origem curta e XML de evento", async () => {
    const xml = xmlWith({});
    expect(() => statusOf(xml, { events: [eventXml(KEY)] })).toThrow(
      expect.objectContaining({ code: "DANFE_EVIDENCE_INVALID", field: "origin" }),
    );
    expect(() => statusOf(xml, { events: [xml], origin: ORIGIN })).toThrow(
      expect.objectContaining({ code: "DANFE_EVIDENCE_INVALID", field: "procEventoNFe" }),
    );
    // Origem de 13 mil caracteres: recusada na hora, sem paginar.
    // oxlint-disable-next-line freecorps/no-wall-clock-in-tests -- limite de tempo real contra paginação patológica da origem
    const started = performance.now();
    await expect(
      renderDanfe(xml, { events: [eventXml(KEY)], origin: "x".repeat(13_000) }),
    ).rejects.toMatchObject({ code: "DANFE_EVIDENCE_INVALID", field: "origin" });
    // oxlint-disable-next-line freecorps/no-wall-clock-in-tests -- limite de tempo real contra paginação patológica da origem
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(
      statusOf(xml, { events: [eventXml(KEY)], origin: "o".repeat(MAX_ORIGIN_LENGTH) }),
    ).toMatchObject({ kind: "cancelled" });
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

  it("é determinístico e registra a versão do gerador no rodapé", async () => {
    const xml = xmlWith({ rtc: true, duplicates: 4 });
    const a = await renderDanfe(xml);
    const b = await renderDanfe(xml);
    expect(createHash("sha256").update(a).digest("hex")).toBe(
      createHash("sha256").update(b).digest("hex"),
    );
    const [page] = await readPdfText(a);
    expect(page!.text).toContain(`gerador versão ${DANFE_GENERATOR_VERSION}`);
  });

  it("muitos itens continuam em outras folhas, com cabeçalho e Folha N/M", async () => {
    const { pages, text } = await render("muitos-itens", xmlWith({ items: 90, rtc: true }));
    expect(pages.length).toBeGreaterThanOrEqual(3);
    pages.forEach((page, i) => {
      expect(page.text).toContain(`FOLHA ${i + 1}/${pages.length}`);
      expect(page.text).toContain("DADOS DOS PRODUTOS / SERVIÇOS");
      expect(page.text).toContain("CHAVE DE ACESSO");
    });
    expect(pages[1]!.text).not.toContain("RECEBEMOS DE");
    expect(pages[1]!.text).not.toContain("TOTAL DO ICMS / IPI");
    for (let n = 1; n <= 90; n++) expect(text).toContain(`COD-${n} - PRODUTO SINTETICO ${n}`);
  });

  it("descrições e informações complementares longas continuam sem perda", async () => {
    const infCpl = Array.from({ length: 180 }, (_, i) => `obs-${i}`).join(" linha complementar ");
    const { pages, text } = await render(
      "textos-longos",
      xmlWith({ items: 6, longDescriptions: true, infCpl }),
    );
    expect(pages.length).toBeGreaterThan(1);
    expect(text).toContain("obs-0");
    expect(text).toContain("obs-179");
    expect(text).toContain("(continua em DADOS ADICIONAIS (CONTINUAÇÃO))");
    expect(pages.at(-1)!.text).toContain("DADOS ADICIONAIS (CONTINUAÇÃO)");
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain("mantendo todas as palavras do XML");
    expect(flat.match(/Item 6:/g)).toHaveLength(1);
  });

  it("120 duplicatas e 200 volumes: folha 1 limitada e o resto em continuação", async () => {
    const { pages, text } = await render(
      "duplicatas-volumes",
      xmlWith({ duplicates: 120, volumes: 200 }),
    );
    expect(pages[0]!.text).toContain(
      "FATURA / DUPLICATAS (6 de 120; as demais em FATURA / DUPLICATAS (CONTINUAÇÃO))",
    );
    expect(pages[0]!.text).toContain("(2 de 200 volumes;");
    expect(pages[0]!.text).toContain("COD-1 - PRODUTO SINTETICO 1");
    for (let n = 1; n <= 120; n++) expect(text).toContain(String(n).padStart(3, "0"));
    for (let n = 1; n <= 200; n++) expect(text).toContain(`${n}/3`);
    expect(text).toContain("28/02/2027");
    expect(text).toContain("VOLUMES TRANSPORTADOS (CONTINUAÇÃO)");
  });

  it("emitente com nome e endereço longos fica dentro do quadro", async () => {
    const { text } = await render(
      "emitente-longo",
      xmlWith({
        emitterName: "EMITENTE SINTETICO DE NOME LONGO PARA TESTAR O QUADRO LTDA M",
        emitterStreet: "Avenida de Logradouro Sintetico Muito Longo Para Testar Quad",
      }),
    );
    expect(text).toContain("EMITENTE SINTETICO DE NOME LONGO");
    expect(text).not.toContain("SEM VALOR FISCAL");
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

  it("CNPJ alfanumérico na chave e no emitente", async () => {
    const { text } = await render("cnpj-alfanumerico", xmlWith({ cnpj: "12ABC34501DE35" }));
    expect(text).toContain("12.ABC.345/01DE-35");
    expect(text).toContain(ALPHA_KEY.replace(/(.{4})(?=.)/g, "$1 "));
    expect(text).not.toContain("SEM VALOR FISCAL");
  });

  it.each(["AB123456789012", "12345678901", "WWWWWWWWWWWWWWWWWWWW"])(
    "destinatário estrangeiro %s: identificador e telefone como vieram, com rótulo próprio",
    async (id) => {
      const { text } = await render(
        `estrangeiro-${id}`,
        xmlWith({
          edit: (xml) =>
            xml
              .replace(
                "<dest><CNPJ>11444777000161</CNPJ>",
                `<dest><idEstrangeiro>${id}</idEstrangeiro>`,
              )
              .replace("<UF>SP</UF><CEP>13000000</CEP>", "<UF>EX</UF><CEP>13000000</CEP>")
              .replace("<fone>19999990000</fone>", "<fone>2125550100</fone>")
              .replace("<indIEDest>1</indIEDest><IE>244000000110</IE>", "<indIEDest>9</indIEDest>"),
        }),
      );
      expect(text).toContain(`ID. ESTRANGEIRO  ${id}  `);
      expect(text).toContain("FONE / FAX  2125550100  ");
      expect(text.match(/CNPJ \/ CPF/g)).toHaveLength(2);
    },
  );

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

  it("denegada: marca DENEGADA e SEM VALOR FISCAL", async () => {
    const { text } = await render("denegada", xmlWith({ protocol: { cStat: "302" } }));
    expect(text).toContain(
      "NF-e DENEGADA - uso denegado pelo fisco (cStat 302). SEM VALOR FISCAL.",
    );
    expect(text).toContain("DENEGADA - 135260000000123 - 30/10/2026 23:31:05");
  });

  it("homologação sai sempre com SEM VALOR FISCAL", async () => {
    const { pages } = await render("homologacao", xmlWith({ tpAmb: "2", items: 40 }));
    for (const page of pages)
      expect(page.text).toContain("SEM VALOR FISCAL - NF-e emitida em ambiente de homologação.");
    expect(pages[0]!.text).toContain("NF-e EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO - SEM VALOR FISCAL.");
  });

  it("cancelada: marca, protocolo do evento e origem; sem autorização, SEM VALOR FISCAL", async () => {
    const xml = xmlWith({});
    const before = xml.slice();
    const { text } = await render("cancelada", xml, cancellation());
    expect(text).toContain(
      `NF-e CANCELADA - evento de cancelamento registrado sob o protocolo 135260000000999 em 31/10/2026 09:00:07. Origem da informação: ${ORIGIN}.`,
    );
    expect(text).not.toContain("SEM VALOR FISCAL");
    expect(xml).toBe(before);
    const loose = await render(
      "cancelada-sem-autorizacao",
      xmlWith({ protocol: null }),
      cancellation(),
    );
    expect(loose.text).toContain("NF-e CANCELADA");
    expect(loose.text).toContain(
      "SEM VALOR FISCAL - autorização da NF-e não comprovada: sem protocolo de autorização de uso.",
    );
    const conflict = await render("conflito", xml, cancellation(KEY, { tpAmb: "2" }));
    expect(conflict.text).toContain(
      "SEM VALOR FISCAL - evidências fiscais em conflito: ENVIRONMENT_MISMATCH.",
    );
    expect(conflict.text).not.toContain("NF-e CANCELADA -");
  });

  it("fatura com duplicatas e cálculo do ISSQN", async () => {
    const { text } = await render("duplicatas-issqn", xmlWith({ duplicates: 7, issqn: true }));
    for (const piece of [
      "FATURA / DUPLICATAS",
      "VALOR ORIGINAL",
      "001",
      "007",
      "01/11/2026",
      "07/11/2026",
      "10,01",
      "CÁLCULO DO ISSQN",
      "12345",
      "300,00",
      "15,00",
    ])
      expect(text).toContain(piece);
  });
});

/**
 * O MOC 7.0, Anexo II, item 3.2, nomeia os dois campos que podem dividir a coluna com o CFOP:
 * "CST" e "CSOSN". Quem decide é a tag do item, não o CRT.
 */
describe("CST e CSOSN no quadro de produtos (#1257)", () => {
  const SN102 = "<ICMSSN102><orig>0</orig><CSOSN>102</CSOSN></ICMSSN102>";
  const SN900 = "<ICMSSN900><orig>0</orig><CSOSN>900</CSOSN></ICMSSN900>";
  const ICMS40 = "<ICMS40><orig>0</orig><CST>40</CST></ICMS40>";
  const MONO =
    "<ICMS61><orig>0</orig><CST>61</CST><qBCMonoRet>2.0000</qBCMonoRet><adRemICMSRet>1.0000</adRemICMSRet><vICMSMonoRet>2.00</vICMSMonoRet></ICMS61>";

  it.each([
    { crt: "1", icms: [SN102, SN900], title: "CSOSN/CFOP", codes: ["CSOSN 0102", "CSOSN 0900"] },
    { crt: "2", icms: [ICMS40], title: "CST / CFOP", codes: ["CST 040", "CST 040"] },
    { crt: "3", icms: undefined, title: "CST / CFOP", codes: ["CST 000", "CST 000"] },
    { crt: "4", icms: [SN102], title: "CSOSN/CFOP", codes: ["CSOSN 0102", "CSOSN 0102"] },
    // A NT 2023.001, regra N12-20, deixa o Simples usar o CST do combustível monofásico.
    { crt: "1", icms: [SN102, MONO], title: "CST / CFOP", codes: ["CSOSN 0102", "CST 061"] },
  ] as const)("CRT $crt imprime $title com $codes", async ({ crt, icms, title, codes }) => {
    const xml = xmlWith({ crt, icms: icms && [...icms] });
    const { pages } = await render(`situacao-crt-${crt}-${codes[1].replace(" ", "")}`, xml);
    const texts = pages[0]!.boxes.map((box) => box.str);
    expect(texts.filter((text) => /^(CST|CSOSN) ?\/ ?CFOP$/.test(text))).toEqual([title]);
    expect(texts.filter((text) => /^(CST|CSOSN) \d/.test(text))).toEqual(codes);
  });
});

/**
 * Mede como o laço de quebra de linha cresce sem depender do relógio: conta os caracteres que ele
 * pede para medir. A medida de mentira dá 1 a cada caractere.
 */
function measuredWrap(text: string, width: number) {
  let measured = 0;
  const lines = breakLines(text, width, (part) => {
    measured += part.length;
    return part.length;
  });
  return { lines, measured };
}

describe("logomarca do emitente (#1129)", () => {
  it("PNG e JPEG entram em todas as folhas, sem tirar o emitente do quadro", async () => {
    const xml = xmlWith({
      items: 90,
      emitterName: "EMITENTE SINTETICO DE NOME LONGO PARA TESTAR O QUADRO LTDA M",
      emitterStreet: "Avenida de Logradouro Sintetico Muito Longo Para Testar Quad",
    });
    for (const logo of [solidImage("png", 300, 60), solidImage("jpeg", 40, 120)]) {
      const { bytes, pages, text } = await render("logo", xml, { logo });
      expect(pages.length).toBeGreaterThanOrEqual(3);
      expect(text).toContain("EMITENTE SINTETICO DE NOME");
      const red = await redPixels(bytes);
      expect(red.every((count) => count > 100)).toBe(true);
    }
    expect((await redPixels(await renderDanfe(xml))).every((count) => count === 0)).toBe(true);
  }, 60_000);

  it("a mesma logo dá os mesmos bytes, e outra logo dá outro PDF", async () => {
    const xml = xmlWith({});
    const logo = solidImage("png", 120, 40);
    const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const a = hash(await renderDanfe(xml, { logo }));
    expect(hash(await renderDanfe(xml, { logo: logo.slice() }))).toBe(a);
    expect(hash(await renderDanfe(xml, { logo: solidImage("png", 60, 60) }))).not.toBe(a);
    expect(hash(await renderDanfe(xml))).not.toBe(a);
  });

  it("recusa o que não é PNG nem JPEG, imagem corrompida, grande demais ou fora do lado máximo", async () => {
    const xml = xmlWith({});
    const refused = async (logo: Uint8Array) =>
      renderDanfe(xml, { logo }).then(
        () => "OK",
        (error: { code?: string }) => error.code,
      );
    const png = solidImage("png", 10, 10);
    const corrupted = png.slice(0, 40);
    expect(await refused(new TextEncoder().encode("<svg/>"))).toBe("DANFE_LOGO_INVALID");
    expect(await refused(corrupted)).toBe("DANFE_LOGO_INVALID");
    expect(await refused(solidImage("png", MAX_DANFE_LOGO_SIDE + 1, 1))).toBe("DANFE_LOGO_INVALID");
    const big = new Uint8Array(MAX_DANFE_LOGO_BYTES + 1);
    big.set(png);
    expect(await refused(big)).toBe("DANFE_LOGO_TOO_LARGE");
    expect(await checkDanfeLogo(png)).toEqual({ format: "png", width: 10, height: 10 });
    expect(await checkDanfeLogo(solidImage("jpeg", 33, 17))).toEqual({
      format: "jpeg",
      width: 33,
      height: 17,
    });
    // Quem guarda a logo recebe a mesma recusa que o DANFE daria depois.
    for (const logo of [solidImage("png", 1001, 1000), big])
      await expect(checkDanfeLogo(logo)).rejects.toMatchObject({ code: await refused(logo) });
    // Um JPEG dentro de um buffer maior, como o do pool do Node.
    const jpeg = solidImage("jpeg", 33, 17);
    const pool = new Uint8Array(jpeg.length + 16);
    pool.set(jpeg, 16);
    expect(await refused(pool.subarray(16))).toBe("OK");
    // O XML recusado vem antes da logo: a recusa diz o que impede o DANFE.
    await expect(renderDanfe("<x/>", { logo: corrupted })).rejects.toMatchObject({
      code: "DANFE_XML_INVALID",
    });
  });
});

/** Arquivo PNG com o cabeçalho dado e `raw` como linhas, já com o byte do filtro. */
function pngFile(
  header: { width: number; height: number; depth: number; color: number; interlace: number },
  raw: Buffer,
  {
    keep = 1,
    extra = [],
    stored = false,
  }: { keep?: number; extra?: Array<[string, Uint8Array]>; stored?: boolean } = {},
) {
  const chunk = (type: string, content: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), content]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(content.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(header.width, 0);
  ihdr.writeUInt32BE(header.height, 4);
  ihdr.set([header.depth, header.color, 0, 0, header.interlace], 8);
  const packed = deflateSync(raw, { level: stored ? 0 : 6 });
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      ...extra.map(([type, content]) => chunk(type, content)),
      chunk("IDAT", packed.subarray(0, Math.ceil(packed.length * keep))),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

/**
 * PNG RGB de 40 × 20 com ruído determinístico: numa imagem de cor única, o corte dos dados quase
 * não deixa o que ler. `keep` guarda só o começo dos dados comprimidos, num bloco íntegro;
 * `extra` entra antes dos dados, e `trailing` sobra depois das linhas.
 */
function noisyPng(
  options: {
    interlace?: 0 | 1;
    keep?: number;
    extra?: Array<[string, Uint8Array]>;
    trailing?: number;
    depth?: number;
    /** Altura que o cabeçalho declara, com os dados de sempre. */
    declaredHeight?: number;
  } = {},
) {
  const width = 40,
    height = 20;
  // Larguras e alturas das sete passadas do Adam7; sem entrelaçado, uma passada só.
  const passes = options.interlace
    ? [
        [5, 3],
        [5, 3],
        [10, 2],
        [10, 5],
        [20, 5],
        [20, 10],
        [40, 10],
      ]
    : [[width, height]];
  let seed = 1257;
  const rows = passes.flatMap(([w, h]) =>
    Array.from({ length: h! }, () =>
      Buffer.from([
        0,
        ...Array.from({ length: w! * 3 }, () => {
          seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
          return (seed >>> 16) % 97;
        }),
      ]),
    ),
  );
  return pngFile(
    {
      width,
      height: options.declaredHeight ?? height,
      depth: options.depth ?? 8,
      color: 2,
      interlace: options.interlace ?? 0,
    },
    Buffer.concat([...rows, Buffer.alloc(options.trailing ?? 0)]),
    options,
  );
}

describe("logomarca incompleta (#1257)", () => {
  const check = (logo: Uint8Array) =>
    checkDanfeLogo(logo).then(
      () => "OK",
      (error: { code?: string }) => error.code,
    );
  const join = (...parts: Array<Uint8Array | number[]>) =>
    new Uint8Array(parts.flatMap((part) => [...part]));
  /** Onde começa o marcador `FF code`. */
  const markerAt = (bytes: Uint8Array, code: number) =>
    bytes.findIndex((byte, i) => byte === 0xff && bytes[i + 1] === code);

  it.each([
    { name: "baseline", jpeg: BASELINE_JPEG, sof: 0xc0 },
    { name: "progressivo", jpeg: PROGRESSIVE_JPEG, sof: 0xc2 },
    { name: "com reinícios", jpeg: RESTART_JPEG, sof: 0xc0 },
    { name: "do canvas", jpeg: solidImage("jpeg", 33, 17), sof: 0xc0 },
  ])("JPEG $name inteiro passa, e cortado em qualquer ponto é recusado", async ({ jpeg, sof }) => {
    expect(await check(jpeg)).toBe("OK");
    // Depois das dimensões, o cabeçalho está íntegro: só a falta do resto denuncia o corte.
    const header = markerAt(jpeg, sof) + 9;
    expect(header).toBeGreaterThan(9);
    const accepted: number[] = [];
    for (let cut = 0; cut < jpeg.length; cut++) {
      const code = await check(jpeg.slice(0, cut));
      if (code !== (cut < header ? "DANFE_LOGO_INVALID" : "DANFE_LOGO_INCOMPLETE"))
        accepted.push(cut);
    }
    expect(accepted).toEqual([]);
  });

  it("JPEG válido com miniatura EXIF, preenchimento e bytes depois do fim continua passando", async () => {
    // A miniatura é outro JPEG, com SOF e EOI próprios, dentro do segmento APP1.
    const size = BASELINE_JPEG.length + 8;
    const app1 = [0xff, 0xe1, size >> 8, size & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0];
    const withThumbnail = join([0xff, 0xd8], app1, BASELINE_JPEG, PROGRESSIVE_JPEG.subarray(2));
    expect(await check(withThumbnail)).toBe("OK");
    expect(await check(withThumbnail.slice(0, -2))).toBe("DANFE_LOGO_INCOMPLETE");
    expect(await check(join(BASELINE_JPEG, new Uint8Array(64)))).toBe("OK");
    expect(await check(join(BASELINE_JPEG.slice(0, -2), [0xff, 0xff, 0xff, 0xd9]))).toBe("OK");
    // Preenchimento também antes de um RST, no meio dos dados.
    const rst = markerAt(RESTART_JPEG, 0xd0);
    expect(await check(join(RESTART_JPEG.slice(0, rst), [0xff], RESTART_JPEG.slice(rst)))).toBe(
      "OK",
    );
    // O fim da imagem logo depois do cabeçalho do scan não traz imagem nenhuma.
    const sos = markerAt(BASELINE_JPEG, 0xda);
    const empty = join(BASELINE_JPEG.slice(0, sos + 14), [0xff, 0xd9]);
    expect(await check(empty)).toBe("DANFE_LOGO_INCOMPLETE");
    const padded = join(BASELINE_JPEG.slice(0, sos + 14), [0xff, 0xff, 0xd9]);
    expect(await check(padded)).toBe("DANFE_LOGO_INCOMPLETE");
    // Um arquivo cortado seguido de outro inteiro.
    expect(await check(join(BASELINE_JPEG.slice(0, -40), BASELINE_JPEG))).toBe(
      "DANFE_LOGO_INCOMPLETE",
    );
  });

  it("PNG cortado em qualquer ponto é recusado, sem prender o decodificador", async () => {
    for (const interlace of [0, 1] as const) {
      const png = noisyPng({ interlace });
      expect(await check(png)).toBe("OK");
      const accepted: number[] = [];
      for (let cut = 0; cut < png.length; cut++)
        if ((await check(png.slice(0, cut))) === "OK") accepted.push(cut);
      expect(accepted).toEqual([]);
    }
  });

  it("PNG montado para prender o decodificador é recusado", async () => {
    const text = (value: string) => new TextEncoder().encode(value);
    const half = noisyPng({ keep: 0.5 });
    expect(await check(half)).toBe("DANFE_LOGO_INCOMPLETE");
    expect(await check(noisyPng({ extra: [["iTXt", text("Title\0\0")]] }))).toBe(
      "DANFE_LOGO_INCOMPLETE",
    );
    expect(await check(noisyPng({ extra: [["fdAT", text("quadro")]] }))).toBe("DANFE_LOGO_INVALID");
    // Um quadro só, sem dados próprios, mas com 20.000 de lado: o decodificador reservaria 1,6 GB.
    const frame = new Uint8Array(26);
    frame.set([0, 0, 0x4e, 0x20, 0, 0, 0x4e, 0x20], 4);
    const animation = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0]);
    const single = noisyPng({
      extra: [
        ["acTL", animation],
        ["fcTL", frame],
      ],
    });
    expect(await check(single)).toBe("DANFE_LOGO_INVALID");
    // Profundidade que não existe, e menos linhas do que o cabeçalho declara.
    expect(await check(noisyPng({ depth: 255 }))).toBe("DANFE_LOGO_INVALID");
    expect(await check(noisyPng({ declaredHeight: 900 }))).toBe("DANFE_LOGO_INCOMPLETE");
    // Um segundo cabeçalho com outras dimensões escaparia do limite de pixels.
    const header = [0, 0, 0x4e, 0x20, 0, 0, 0x4e, 0x20, 8, 2, 0, 0, 0];
    expect(await check(noisyPng({ extra: [["IHDR", new Uint8Array(header)]] }))).toBe(
      "DANFE_LOGO_INCOMPLETE",
    );
    // Mais dados do que as dimensões comportam.
    expect(await check(noisyPng({ trailing: 4_000_000 }))).toBe("DANFE_LOGO_INCOMPLETE");
    expect(
      await check(
        noisyPng({
          extra: [
            ["tEXt", text("Software\0sintetico")],
            ["iTXt", text("Title\0\0\0pt\0Titulo\0Logomarca")],
          ],
        }),
      ),
    ).toBe("OK");
  });

  it("PNG de toda cor, profundidade e entrelaçado precisa de todas as linhas que declara", () => {
    // Bytes das linhas contados pixel a pixel, sem a fórmula do código.
    const pass = (x: number, y: number) =>
      y % 2 ? 6 : x % 2 ? 5 : y % 4 ? 4 : x % 4 ? 3 : y % 8 ? 2 : x % 8 ? 1 : 0;
    const colors: Array<[number, number, number[]]> = [
      [0, 1, [1, 2, 4, 8, 16]],
      [2, 3, [8, 16]],
      [3, 1, [1, 2, 4, 8]],
      [4, 2, [8, 16]],
      [6, 4, [8, 16]],
    ];
    const wrong: string[] = [];
    for (const [color, channels, depths] of colors)
      for (const depth of depths)
        for (const interlace of [0, 1])
          for (const [width, height] of [
            [1, 1],
            [3, 5],
            [9, 2],
            [17, 11],
          ] as const) {
            const bits = new Map<string, number>();
            for (let y = 0; y < height; y++)
              for (let x = 0; x < width; x++) {
                const row = `${interlace ? pass(x, y) : 0}:${y}`;
                bits.set(row, (bits.get(row) ?? 0) + channels * depth);
              }
            const size = [...bits.values()].reduce((sum, b) => sum + 1 + Math.ceil(b / 8), 0);
            const accepts = (length: number) => {
              const logo = pngFile(
                { width, height, depth, color, interlace },
                Buffer.alloc(length),
              );
              try {
                assertCompleteDanfeLogo(logo, { format: "png", width, height });
                return true;
              } catch {
                return false;
              }
            };
            if (!accepts(size) || accepts(size - 1))
              wrong.push(`${width}x${height} cor ${color} de ${depth} bits, ${interlace}`);
          }
    expect(wrong).toEqual([]);
  });

  it("a logo gravada antes, mesmo cortada, não impede o DANFE", async () => {
    for (const jpeg of [BASELINE_JPEG, PROGRESSIVE_JPEG]) {
      const stored = jpeg.slice(0, markerAt(jpeg, 0xda) + 60);
      expect(await check(stored)).toBe("DANFE_LOGO_INCOMPLETE");
      const pdf = await renderDanfe(xmlWith({}), { logo: stored });
      expect((await readPdfText(pdf)).map((page) => page.text).join(" ")).toContain(
        "EMITENTE SINTETICO DE TESTE LTDA",
      );
    }
  });
});

/** Passada do Adam7 a que o pixel pertence, pela matriz de 8 × 8 da especificação do PNG. */
const ADAM7_MATRIX = [
  "16462646",
  "77777777",
  "56565656",
  "77777777",
  "36463646",
  "77777777",
  "56565656",
  "77777777",
];

/**
 * A mesma imagem, com ou sem entrelaçado, montada pixel a pixel sem as fórmulas do código. Cada
 * linha usa o filtro seguinte (nenhum, Sub, Up, Average, Paeth), calculado sobre as linhas da
 * própria passada. `stored` grava os dados sem compressão, e `transparent` torna transparente a cor
 * do primeiro pixel.
 */
function patternPng(options: {
  width: number;
  height: number;
  depth: number;
  color: number;
  interlace: 0 | 1;
  extra?: Array<[string, Uint8Array]>;
  stored?: boolean;
  transparent?: boolean;
  keep?: number;
}) {
  const { width, height, depth, color, interlace } = options;
  const channels = [1, 0, 3, 1, 2, 0, 4][color]!;
  let seed = 1343;
  const pixels = Array.from({ length: height }, () =>
    Array.from({ length: width }, () =>
      Array.from({ length: channels }, () => {
        seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
        return (((seed >>> 8) % 65_536) >> (16 - depth)).toString(2).padStart(depth, "0");
      }).join(""),
    ),
  );
  const step = Math.max(1, (channels * depth) / 8);
  const out: number[] = [];
  let filter = 0;
  for (const pass of interlace ? "1234567" : "0") {
    let previous: number[] = [];
    for (let y = 0; y < height; y++) {
      const bits = pixels[y]!.filter(
        (_, x) => !interlace || ADAM7_MATRIX[y % 8]![x % 8] === pass,
      ).join("");
      if (!bits) continue;
      const line = (bits.match(/.{1,8}/g) ?? []).map((byte) => parseInt(byte.padEnd(8, "0"), 2));
      out.push(filter);
      line.forEach((byte, i) => {
        const left = line[i - step] ?? 0,
          up = previous[i] ?? 0,
          corner = previous[i - step] ?? 0;
        // Empate do Paeth: esquerda, acima, canto.
        const near = (value: number) => Math.abs(left + up - corner - value);
        const paeth = [left, up, corner].reduce((best, v) => (near(v) < near(best) ? v : best));
        out.push((byte - [0, left, up, (left + up) >> 1, paeth][filter]!) & 255);
      });
      filter = (filter + 1) % 5;
      previous = line;
    }
  }
  const samples = pixels[0]![0]!.match(new RegExp(`.{${depth}}`, "g")) ?? [];
  const clear = samples.flatMap((bits) => [parseInt(bits, 2) >> 8, parseInt(bits, 2) & 255]);
  return pngFile({ width, height, depth, color, interlace }, Buffer.from(out), {
    ...options,
    extra: [
      ...(options.extra ?? []),
      ...(options.transparent ? [["tRNS", Uint8Array.from(clear)] as [string, Uint8Array]] : []),
    ],
  });
}

describe("logomarca em PNG entrelaçado (#1343)", () => {
  const xml = xmlWith({});
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  /** O PDF com a logo, por hash: os pixels entram nele sem perda, então um pixel errado o muda. */
  const danfe = async (logo: Uint8Array) => {
    try {
      await checkDanfeLogo(logo);
      return hash(await renderDanfe(xml, { logo }));
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };
  const differs = async (cases: Array<Omit<Parameters<typeof patternPng>[0], "interlace">>) => {
    const wrong: string[] = [];
    for (const image of cases) {
      const plain = await danfe(patternPng({ ...image, interlace: 0 }));
      expect(plain).toMatch(/^[0-9a-f]{64}$/);
      const interlaced = await danfe(patternPng({ ...image, interlace: 1 }));
      if (interlaced !== plain)
        wrong.push(
          `${image.width}x${image.height} cor ${image.color} de ${image.depth} bits: ${interlaced}`,
        );
    }
    return wrong;
  };

  it("os tamanhos da issue, com e sem compressão, saem iguais à imagem sem entrelaçado", async () => {
    const sizes = [
      [200, 60],
      [16, 16],
      [120, 40],
      [5, 100],
      [300, 100],
    ] as const;
    const cases = sizes.flatMap(([width, height]) =>
      [false, true].map((stored) => ({ width, height, depth: 1, color: 0, stored })),
    );
    expect(await differs([...cases, { width: 5, height: 5, depth: 8, color: 2 }])).toEqual([]);
  }, 60_000);

  it("toda cor, profundidade e transparência sai igual, também com passadas vazias", async () => {
    const palette = (depth: number): [string, Uint8Array] => [
      "PLTE",
      Uint8Array.from({ length: 3 * 2 ** depth }, (_, i) => (i * 37) % 256),
    ];
    const formats: Array<
      Pick<Parameters<typeof patternPng>[0], "color" | "depth" | "extra" | "transparent">
    > = [
      ...[1, 2, 4, 8, 16].flatMap((depth) => [
        { color: 0, depth },
        { color: 0, depth, transparent: true },
      ]),
      ...[8, 16].flatMap((depth) => [2, 4, 6].map((color) => ({ color, depth }))),
      ...[8, 16].map((depth) => ({ color: 2, depth, transparent: true })),
      ...[1, 2, 4, 8].flatMap((depth) => [
        { color: 3, depth, extra: [palette(depth)] },
        {
          color: 3,
          depth,
          extra: [palette(depth), ["tRNS", new Uint8Array([0, 128])] as [string, Uint8Array]],
        },
      ]),
    ];
    const sizes = [
      [1, 1],
      [3, 9],
      [9, 3],
      [17, 11],
    ] as const;
    expect(
      await differs(
        formats.flatMap((format) => sizes.map(([width, height]) => ({ ...format, width, height }))),
      ),
    ).toEqual([]);
  }, 120_000);

  it("o PNG sem entrelaçado e o entrelaçado cortado chegam ao decodificador como vieram", () => {
    const info = { format: "png", width: 40, height: 20 } as const;
    for (const png of [noisyPng(), noisyPng({ interlace: 1, keep: 0.5 })])
      expect(deinterlacedPng(png, info)).toBe(png);
    expect(deinterlacedPng(noisyPng({ interlace: 1 }), info)[28]).toBe(0);
  });

  it("a imagem entrelaçada no limite de pixels passa, e a cortada continua recusada", async () => {
    const limit = { width: 1000, height: 1000, depth: 1, color: 3 };
    const extra: Array<[string, Uint8Array]> = [["PLTE", new Uint8Array(6)]];
    expect(await differs([{ ...limit, extra }])).toEqual([]);
    const small = { width: 16, height: 16, depth: 1, color: 0, interlace: 1 } as const;
    expect(await danfe(patternPng({ ...small, keep: 0.5 }))).toBe("DANFE_LOGO_INCOMPLETE");
    expect(await danfe(patternPng({ ...small, width: 1001, height: 1000 }))).toBe(
      "DANFE_LOGO_INVALID",
    );
  }, 60_000);
});

describe("desempenho da quebra de linha", () => {
  // Hoje cada palavra é medida inteira e, se for cortada, cada caractere dela mais uma vez: duas
  // medidas por caractere. Medir a linha crescente a cada caractere custa de 18 a 53 por caractere
  // nesses casos, e procurar o maior prefixo que cabe custa de 1.500 a 43 mil.
  const BUDGET = 3;

  it.each([
    { name: "infCpl de 5.000 caracteres sem espaço", text: "A".repeat(5000), width: 100 },
    { name: "infAdProd de 500 caracteres sem espaço", text: "B".repeat(500), width: 30 },
    { name: "texto de 5.000 palavras", text: "palavra ".repeat(5000), width: 100 },
  ])(`$name mede cada caractere no máximo ${BUDGET} vezes`, ({ text, width }) => {
    const { lines, measured } = measuredWrap(text, width);
    expect(measured).toBeLessThanOrEqual(BUDGET * text.length);
    expect(lines.every((line) => line.length <= width)).toBe(true);
    expect(lines.join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""));
  });

  it("o custo dobra quando o texto dobra", () => {
    const small = measuredWrap("C".repeat(5000), 100).measured;
    const large = measuredWrap("C".repeat(10_000), 100).measured;
    expect(large).toBeLessThanOrEqual(2 * small + 1);
  });

  it("infCpl de 5.000 caracteres sem espaço sai inteiro no PDF", async () => {
    const bytes = await renderDanfe(xmlWith({ infCpl: "A".repeat(5000) }));
    const pages = await readPdfText(bytes);
    const printed = pages.flatMap((p) => p.boxes).filter((b) => /^A+$/.test(b.str));
    expect(printed.reduce((total, b) => total + b.str.length, 0)).toBe(5000);
  });

  it("600 itens com infAdProd de 500 caracteres sem espaço geram o PDF", async () => {
    const bytes = await renderDanfe(xmlWith({ items: 600, itemExtra: "B".repeat(500) }));
    expect(bytes.byteLength).toBeGreaterThan(0);
  }, 60_000);
});

/**
 * NT 2026.010 v1.10. O gerador aplica as regras novas às notas com `dhEmi` a partir de 01/01/2027;
 * a anterior sai com o conteúdo de antes, porque a NT não trata da nota já emitida.
 */
describe("NT 2026.010 v1.10 (#1344)", () => {
  const JANUARY = "2027-01-01T00:00:00-03:00";
  const DECEMBER = "2026-12-31T23:59:59-03:00";
  const IS = (rates: string, value: string) =>
    `<IS><CSTIS>000</CSTIS><cClassTribIS>000001</cClassTribIS><vBCIS>100.00</vBCIS>${rates}<vIS>${value}</vIS></IS>`;
  const IS_PERCENT = IS("<pIS>10.0000</pIS>", "10.00");
  const IS_BOTH = IS(
    "<pIS>10.0000</pIS><adRemIS>1.5000</adRemIS><uTrib>20UN</uTrib><qTrib>2.0000</qTrib>",
    "13.00",
  );
  const IBSCBS = (cst: string, group: string) =>
    `<IBSCBS><CST>${cst}</CST><cClassTrib>${cst}001</cClassTrib>${group}</IBSCBS>`;
  const REGULAR = IBSCBS(
    "000",
    `<gIBSCBS><vBC>100.00</vBC><gIBSUF><pIBSUF>0.0500</pIBSUF><vIBSUF>0.05</vIBSUF></gIBSUF>` +
      `<gIBSMun><pIBSMun>0.0500</pIBSMun><vIBSMun>0.05</vIBSMun></gIBSMun><vIBS>0.10</vIBS>` +
      `<gCBS><pCBS>8.7000</pCBS><vCBS>8.70</vCBS></gCBS></gIBSCBS>`,
  );
  const monoTotals = (ibs: string, cbs: string) =>
    `<vTotIBSMonoItem>${ibs}</vTotIBSMonoItem><vTotCBSMonoItem>${cbs}</vTotCBSMonoItem>`;
  const AD_REM = IBSCBS(
    "620",
    `<gIBSCBSMono><gIBSMonoAdRem><gMonoPadrao><qBCMono>1000.0000</qBCMono><adRemIBS>0.0123</adRemIBS><vIBSMono>12.30</vIBSMono></gMonoPadrao></gIBSMonoAdRem>` +
      `<gCBSMonoAdRem><gMonoPadrao><qBCMono>1000.0000</qBCMono><adRemCBS>0.4567</adRemCBS><vCBSMono>456.70</vCBSMono></gMonoPadrao></gCBSMonoAdRem>` +
      `${monoTotals("12.30", "456.70")}</gIBSCBSMono>`,
  );
  const AD_VALOREM = IBSCBS(
    "620",
    `<gIBSCBSMono><gIBSMonoAdValorem><gMonoPadrao><vBCMono>200.00</vBCMono><pAliqMonoUF>0.0500</pAliqMonoUF><vIBSMonoUF>0.10</vIBSMonoUF>` +
      `<pAliqMonoMun>0.0700</pAliqMonoMun><vIBSMonoMun>0.14</vIBSMonoMun><vIBSMono>0.24</vIBSMono></gMonoPadrao></gIBSMonoAdValorem>` +
      `<gCBSMonoAdValorem><gMonoPadrao><vBCMono>200.00</vBCMono><pAliqMonoCBS>9.1250</pAliqMonoCBS><vCBSMono>18.25</vCBSMono></gMonoPadrao></gCBSMonoAdValorem>` +
      `${monoTotals("0.24", "18.25")}</gIBSCBSMono>`,
  );
  /** Padrão, sujeita à retenção, retida antes e diferença de biocombustível, com o maior valor do XSD. */
  const AD_REM_FULL = IBSCBS(
    "620",
    `<gIBSCBSMono><gCBSMonoAdRem><gMonoPadrao><qBCMono>12345678901.2345</qBCMono><adRemCBS>123.4567</adRemCBS><vCBSMono>9999999999999.99</vCBSMono></gMonoPadrao>` +
      `<gMonoReten><qBCMonoReten>10.0000</qBCMonoReten><adRemCBSReten>0.1111</adRemCBSReten><vCBSMonoReten>1.11</vCBSMonoReten></gMonoReten>` +
      `<gMonoRet><vCBSMonoRet>2.22</vCBSMonoRet></gMonoRet>` +
      `<gpBioDiferenca><qBCBioComb>30.0000</qBCBioComb><vCBSDiferenca>3.33</vCBSDiferenca></gpBioDiferenca></gCBSMonoAdRem>` +
      `${monoTotals("0.00", "9999999999999.99")}</gIBSCBSMono>`,
  );
  const MONO_TOTAL =
    `<IBSCBSTot><vBCIBSCBS>0.00</vBCIBSCBS><gMono><vIBSMono>12.30</vIBSMono><vCBSMono>456.70</vCBSMono>` +
    `<vIBSMonoReten>0.00</vIBSMonoReten><vCBSMonoReten>0.00</vCBSMonoReten><vIBSMonoRet>0.00</vIBSMonoRet><vCBSMonoRet>0.00</vCBSMonoRet></gMono></IBSCBSTot>`;

  /** Põe os tributos da reforma em cada item, na ordem, e os totais depois do ICMSTot. */
  const reform =
    (taxes: readonly string[], totals = "") =>
    (xml: string) => {
      let item = 0;
      return xml
        .replace(/<\/COFINS><\/imposto>/g, (end) =>
          end.replace("</imposto>", `${taxes[item++] ?? ""}</imposto>`),
        )
        .replace("</ICMSTot>", `</ICMSTot>${totals}`);
    };
  const FINAL_UNIT = "59.3750000001";
  /** Campos da NT 2026.012 v1.00, ainda fora do XSD fixado: a nota sai como não autorizada. */
  const finals = (xml: string) =>
    xml
      .replaceAll(
        "</vProd><cEANTrib>",
        `</vProd><vUnComFinal>${FINAL_UNIT}</vUnComFinal><vProdFinal>118.75</vProdFinal><cEANTrib>`,
      )
      .replaceAll(
        "</vUnTrib><indTot>",
        "</vUnTrib><vFrete>6.17</vFrete><vFreteLiq>6.00</vFreteLiq><vFreteFinal>7.33</vFreteFinal>" +
          "<vDesc>0.75</vDesc><vDescLiq>0.70</vDescLiq><vDescFinal>0.89</vDescFinal><indTot>",
      )
      .replace(
        "<total>",
        "<total><vProdFinalTot>237.50</vProdFinalTot><vDescFinalTot>1.78</vDescFinalTot><vFreteFinalTot>14.66</vFreteFinalTot>",
      );
  const boxes = (pages: Pages) => pages.flatMap((page) => page.boxes.map((box) => box.str));
  /** Valor impresso no campo do quadro de totais: o primeiro texto na vertical do rótulo. */
  const field = (pages: Pages, label: string) => {
    const all = pages[0]!.boxes.filter((box) => box.str.trim());
    const at = all.find((box) => box.str === label)!;
    const next = all
      .filter((box) => box.x > at.x - 3 && box.y < at.y && box.y > at.y - 14)
      .sort((a, b) => a.x - b.x);
    return next[0]!.str;
  };

  it("item monofásico ad rem: quantidade e valor por unidade, sem %", async () => {
    const { pages, text } = await render(
      "nt110-mono-ad-rem",
      xmlWith({ issuedAt: JANUARY, items: 1, edit: reform([AD_REM], MONO_TOTAL) }),
    );
    for (const piece of [
      "CBS MONO QTD 1.000,0000",
      "CBS MONO AD REM 0,4567",
      "CBS MONO 456,70",
      "IBS MONO QTD 1.000,0000",
      "IBS MONO AD REM 0,0123",
      "IBS MONO 12,30",
      "cClassTrib 620001",
    ])
      expect(text).toContain(piece);
    expect(text).not.toMatch(/0,4567%|0,0123%/);
    // As alíquotas gerais saem do item: o grupo não as traz.
    expect(boxes(pages).filter((str) => /^(IBS\/CBS|CBS|IBS UF|IBS MUN)$/.test(str))).toEqual([]);
    expect(text).not.toContain("SEM VALOR FISCAL");
  });

  it("item monofásico ad valorem: base em reais e alíquota percentual por ente", async () => {
    const { text } = await render(
      "nt110-mono-ad-valorem",
      xmlWith({ issuedAt: JANUARY, items: 1, edit: reform([AD_VALOREM], MONO_TOTAL) }),
    );
    for (const piece of [
      "CBS MONO 200,00",
      "CBS MONO 9,125%",
      "CBS MONO 18,25",
      "IBS MONO 200,00",
      "IBS UF MONO 0,05%",
      "IBS UF MONO 0,10",
      "IBS MUN MONO 0,07%",
      "IBS MUN MONO 0,14",
      "IBS MONO TOTAL 0,24",
    ])
      expect(text).toContain(piece);
    expect(text).not.toContain("AD REM");
  });

  it("todos os subgrupos monofásicos e os maiores valores do XSD cabem na coluna", async () => {
    const { text } = await render(
      "nt110-mono-completo",
      xmlWith({ issuedAt: JANUARY, items: 1, edit: reform([AD_REM_FULL], MONO_TOTAL) }),
    );
    for (const piece of [
      "12.345.678.901,2345",
      "AD REM 123,4567",
      "9.999.999.999.999,99",
      "CBS MONO RETENÇÃO QTD 10,0000",
      "AD REM 0,1111",
      "CBS MONO RETENÇÃO 1,11",
      "CBS MONO RETIDA ANTES 2,22",
      "CBS DIF. BIOCOMB. QTD 30,0000",
      "CBS DIF. BIOCOMB. 3,33",
      "CBS MONO TOTAL",
    ])
      expect(text).toContain(piece);
    expect(text).not.toContain("SEM VALOR FISCAL");
  });

  it("cada subgrupo monofásico do XSD é lido do próprio campo, nos dois tributos", () => {
    const subgroups = (tax: "IBS" | "CBS", standard: string, withheld: string) =>
      `<gMonoPadrao>${standard}</gMonoPadrao><gMonoReten>${withheld}</gMonoReten>` +
      `<gMonoRet><v${tax}MonoRet>7.07</v${tax}MonoRet></gMonoRet>` +
      `<gpBioDiferenca><qBCBioComb>8.0000</qBCBioComb><v${tax}Diferenca>9.09</v${tax}Diferenca></gpBioDiferenca>`;
    const group = (kind: "AdRem" | "AdValorem", ibs: string, cbs: string) =>
      IBSCBS(
        "620",
        `<gIBSCBSMono><gIBSMono${kind}>${ibs}</gIBSMono${kind}><gCBSMono${kind}>${cbs}</gCBSMono${kind}>` +
          `${monoTotals("10.10", "11.11")}</gIBSCBSMono>`,
      );
    const adRem = group(
      "AdRem",
      subgroups(
        "IBS",
        "<qBCMono>1.0000</qBCMono><adRemIBS>2.0000</adRemIBS><vIBSMono>3.03</vIBSMono>",
        "<qBCMonoReten>4.0000</qBCMonoReten><adRemIBSReten>5.0000</adRemIBSReten><vIBSMonoReten>6.06</vIBSMonoReten>",
      ),
      subgroups(
        "CBS",
        "<qBCMono>1.1000</qBCMono><adRemCBS>2.1000</adRemCBS><vCBSMono>3.13</vCBSMono>",
        "<qBCMonoReten>4.1000</qBCMonoReten><adRemCBSReten>5.1000</adRemCBSReten><vCBSMonoReten>6.16</vCBSMonoReten>",
      ),
    );
    const adValorem = group(
      "AdValorem",
      subgroups(
        "IBS",
        "<vBCMono>1.20</vBCMono><pAliqMonoUF>2.2000</pAliqMonoUF><vIBSMonoUF>3.23</vIBSMonoUF>" +
          "<pAliqMonoMun>2.3000</pAliqMonoMun><vIBSMonoMun>3.33</vIBSMonoMun><vIBSMono>6.56</vIBSMono>",
        "<vBCMonoReten>4.20</vBCMonoReten><pAliqMonoReten>5.2000</pAliqMonoReten><vIBSMonoReten>6.26</vIBSMonoReten>",
      ),
      subgroups(
        "CBS",
        "<vBCMono>1.40</vBCMono><pAliqMonoCBS>2.4000</pAliqMonoCBS><vCBSMono>3.43</vCBSMono>",
        "<vBCMonoReten>4.40</vBCMonoReten><pAliqMonoReten>5.4000</pAliqMonoReten><vCBSMonoReten>6.46</vCBSMonoReten>",
      ),
    );
    const data = readNfeForDanfe(
      xmlWith({ issuedAt: JANUARY, items: 2, edit: reform([adRem, adValorem], MONO_TOTAL) }),
    );
    expect(data.status.kind).toBe("authorized");
    const rows = data.items.map((item) =>
      item.ibsCbs!.monophase!.map(({ label, base, rate, value, adRem }) =>
        [label, base, rate, value, adRem ? "ad rem" : "%"].join("|"),
      ),
    );
    expect(rows[0]).toEqual([
      "CBS MONO|1.1000|2.1000|3.13|ad rem",
      "CBS MONO RETENÇÃO|4.1000|5.1000|6.16|ad rem",
      "CBS MONO RETIDA ANTES|||7.07|ad rem",
      "CBS DIF. BIOCOMB.|8.0000||9.09|ad rem",
      "CBS MONO TOTAL|||11.11|ad rem",
      "IBS MONO|1.0000|2.0000|3.03|ad rem",
      "IBS MONO RETENÇÃO|4.0000|5.0000|6.06|ad rem",
      "IBS MONO RETIDA ANTES|||7.07|ad rem",
      "IBS DIF. BIOCOMB.|8.0000||9.09|ad rem",
      "IBS MONO TOTAL|||10.10|ad rem",
    ]);
    expect(rows[1]).toEqual([
      "CBS MONO|1.40|2.4000|3.43|%",
      "CBS MONO RETENÇÃO|4.40|5.4000|6.46|%",
      "CBS MONO RETIDA ANTES|||7.07|%",
      "CBS DIF. BIOCOMB.|8.0000||9.09|ad rem",
      "CBS MONO TOTAL|||11.11|%",
      "IBS UF MONO|1.20|2.2000|3.23|%",
      "IBS MUN MONO||2.3000|3.33|%",
      "IBS MONO RETENÇÃO|4.20|5.2000|6.26|%",
      "IBS MONO RETIDA ANTES|||7.07|%",
      "IBS DIF. BIOCOMB.|8.0000||9.09|ad rem",
      "IBS MONO TOTAL|||10.10|%",
    ]);
  });

  it("imposto só retido antes mostra o total zero do item, para não parecer devido", async () => {
    const withheldBefore = IBSCBS(
      "620",
      `<gIBSCBSMono><gCBSMonoAdRem><gMonoRet><vCBSMonoRet>2.22</vCBSMonoRet></gMonoRet></gCBSMonoAdRem>` +
        `${monoTotals("0.00", "0.00")}</gIBSCBSMono>`,
    );
    const { text } = await render(
      "nt110-mono-retida-antes",
      xmlWith({ issuedAt: JANUARY, items: 1, edit: reform([withheldBefore], MONO_TOTAL) }),
    );
    expect(text.replace(/\s+/g, " ")).toContain("CBS MONO RETIDA ANTES 2,22");
    expect(text).toContain("CBS MONO TOTAL 0,00");
    expect(text).not.toContain("SEM VALOR FISCAL");
  });

  it("IS percentual e por unidade no mesmo item saem separados, com a unidade e a quantidade", async () => {
    const { pages, text } = await render(
      "nt110-is",
      xmlWith({
        issuedAt: JANUARY,
        items: 2,
        edit: reform([IS_BOTH + REGULAR, IS_PERCENT + REGULAR]),
      }),
    );
    for (const piece of [
      "IS 100,00",
      "IS 10,00%",
      "IS 13,00",
      "IS QTD 2,0000 20UN",
      "IS AD REM 1,5000/20UN",
    ])
      expect(text).toContain(piece);
    // O item só com alíquota percentual não ganha a faixa por unidade.
    expect(boxes(pages).filter((str) => str.startsWith("IS QTD"))).toHaveLength(1);
    expect(text).not.toContain("SEM VALOR FISCAL");
  });

  it("lê o IS também no grupo gIS da NT 2026.013", () => {
    const wrapped = IS_BOTH.replace("<vBCIS>", "<gIS><vBCIS>").replace("</IS>", "</gIS></IS>");
    const data = readNfeForDanfe(
      xmlWith({ issuedAt: JANUARY, items: 1, edit: reform([wrapped + REGULAR]) }),
    );
    expect(data.items[0]!.is).toEqual({
      base: "100.00",
      rate: "10.0000",
      value: "13.00",
      specific: { unit: "20UN", quantity: "2.0000", rate: "1.5000" },
    });
  });

  it("itens mistos em várias folhas: cada item só com os tributos do próprio XML", async () => {
    const kinds = [AD_REM, IS_BOTH + REGULAR, REGULAR, "", AD_VALOREM];
    const taxes = Array.from({ length: 40 }, (_, i) => kinds[i % kinds.length]!);
    const { pages, text } = await render(
      "nt110-mistos",
      xmlWith({ issuedAt: JANUARY, items: 40, edit: reform(taxes, MONO_TOTAL) }),
    );
    expect(pages.length).toBeGreaterThan(1);
    for (let n = 1; n <= 40; n++) expect(text).toContain(`COD-${n} - PRODUTO SINTETICO ${n}`);
    const all = boxes(pages);
    expect(all.filter((str) => str === "QTD 1.000,0000")).toHaveLength(16);
    expect(all.filter((str) => str === "CBS 8,70%")).toHaveLength(16);
    expect(all.filter((str) => str.startsWith("IS QTD"))).toHaveLength(8);
  });

  it("VALOR TOTAL DA NOTA é o vNFTot informado, e o DANFE explica a diferença para o vNF", async () => {
    const total = (value: string) => reform([REGULAR, REGULAR], `<vNFTot>${value}</vNFTot>`);
    const { pages, text } = await render(
      "nt110-vnftot",
      xmlWith({ issuedAt: JANUARY, crt: "1", edit: total("1234585.49") }),
    );
    expect(field(pages, "VALOR TOTAL DA NOTA")).toBe("1.234.585,49");
    expect(text).toContain(
      "VALOR TOTAL DA NOTA é o vNFTot do XML, com IBS, CBS e IS. vNF: 1.234.567,89.",
    );
    // Sem o preço final no XML, item e quadro continuam com o que o XML declara: nada é calculado.
    expect(field(pages, "VALOR TOTAL DOS PRODUTOS")).toBe("200,00");
    expect(boxes(pages).filter((str) => str === "100,00")).toHaveLength(2);
    expect(text).not.toContain("SEM VALOR FISCAL");

    const same = await render(
      "nt110-vnftot-igual",
      xmlWith({ issuedAt: JANUARY, edit: total("1234567.89") }),
    );
    expect(field(same.pages, "VALOR TOTAL DA NOTA")).toBe("1.234.567,89");
    expect(same.text).not.toContain("vNFTot");
    const none = await render(
      "nt110-sem-vnftot",
      xmlWith({ issuedAt: JANUARY, edit: reform([REGULAR]) }),
    );
    expect(field(none.pages, "VALOR TOTAL DA NOTA")).toBe("1.234.567,89");
    expect(none.text).not.toContain("vNFTot");
  });

  it("preço final da NT 2026.012 no XML é o que sai nos itens e no quadro de totais", async () => {
    const { pages, text } = await render(
      "nt110-preco-final",
      xmlWith({
        issuedAt: JANUARY,
        edit: (xml) => finals(reform([REGULAR, REGULAR], "<vNFTot>1234585.49</vNFTot>")(xml)),
      }),
    );
    expect(boxes(pages).filter((str) => str === "59,3750000001")).toHaveLength(2);
    expect(boxes(pages).filter((str) => str === "118,75")).toHaveLength(2);
    expect(text).not.toContain("50,0000000001");
    expect(field(pages, "VALOR TOTAL DOS PRODUTOS")).toBe("237,50");
    expect(field(pages, "VALOR DO FRETE")).toBe("14,66");
    expect(field(pages, "DESCONTO")).toBe("1,78");
    expect(field(pages, "VALOR DO SEGURO")).toBe("0,00");
    expect(text).toContain("valores finais declarados no XML, com IBS, CBS e IS");
    expect(text).toContain("VALOR TOTAL DA NOTA é o vNFTot do XML");

    // Entre 15/03 e 26/04/2027 o XML pode trazer os preços finais sem o vNFTot.
    const partial = await render(
      "nt110-preco-final-sem-vnftot",
      xmlWith({ issuedAt: JANUARY, edit: finals }),
    );
    expect(field(partial.pages, "VALOR TOTAL DOS PRODUTOS")).toBe("237,50");
    expect(field(partial.pages, "VALOR TOTAL DA NOTA")).toBe("1.234.567,89");
    expect(partial.text).toContain("VALOR TOTAL DA NOTA é o vNF; o XML não informa o vNFTot");
  });

  it.each([
    [
      "um item sem o preço final",
      (xml: string) => xml.replace(/<vUnComFinal>.*?<\/vProdFinal>/, ""),
    ],
    [
      "um frete sem o valor final",
      (xml: string) => xml.replace(/<vFreteLiq>.*?<\/vFreteFinal>/, ""),
    ],
    [
      "total dos produtos ausente",
      (xml: string) => xml.replace(/<vProdFinalTot>.*?<\/vProdFinalTot>/, ""),
    ],
    [
      "total do desconto ausente",
      (xml: string) => xml.replace(/<vDescFinalTot>.*?<\/vDescFinalTot>/, ""),
    ],
  ])("preço final incompleto (%s) não se mistura com vUnCom e vProd", (_, cut) => {
    const data = readNfeForDanfe(xmlWith({ issuedAt: JANUARY, edit: (xml) => cut(finals(xml)) }));
    expect(data.items.map((item) => [item.unitValue, item.total])).toEqual([
      ["50.0000000001", "100.00"],
      ["50.0000000001", "100.00"],
    ]);
    expect(data.invoiceTotals).toMatchObject({ vProd: "200.00", vFrete: "12.34", vDesc: "1.50" });
    expect(data.finalPrices).toBe(false);
  });

  it("nota emitida até 31/12/2026 mantém o conteúdo de antes, mesmo gerada depois", async () => {
    const edit = (xml: string) =>
      finals(reform([AD_REM, IS_BOTH + REGULAR], `${MONO_TOTAL}<vNFTot>1234585.49</vNFTot>`)(xml));
    const { pages, text } = await render("nt110-antes", xmlWith({ issuedAt: DECEMBER, edit }));
    expect(field(pages, "VALOR TOTAL DA NOTA")).toBe("1.234.567,89");
    expect(field(pages, "VALOR TOTAL DOS PRODUTOS")).toBe("200,00");
    expect(text).toContain("50,0000000001");
    expect(text).toContain("IS 10,00%");
    expect(text).not.toMatch(/AD REM|QTD 1|CBS MONO |vNFTot|valores finais/);
  });

  // PL 010i v1.03: os dois pontos em que o pacote passou a aceitar o que o v1.02 recusava.
  it("nota com vários cIdentProd ou total sem vBCIBSCBS sai autorizada", async () => {
    const identified = (xml: string) =>
      xml.replace(
        "<indTot>1</indTot></prod>",
        "<indTot>1</indTot><identProd><tpIdentProd>05</tpIdentProd><cIdentProd>NS-SINTETICO-01</cIdentProd><cIdentProd>NS-SINTETICO-02</cIdentProd></identProd></prod>",
      );
    const monoOnly = reform([AD_REM], MONO_TOTAL.replace("<vBCIBSCBS>0.00</vBCIBSCBS>", ""));
    for (const [name, edit] of [
      ["pl010i-identprod", identified],
      ["pl010i-mono-sem-vbc", monoOnly],
    ] as const) {
      const options = { issuedAt: JANUARY, items: 1, edit };
      expect((await render(name, xmlWith(options))).text, name).not.toContain("SEM VALOR FISCAL");
      // Sem protocolo, a marca continua.
      const bare = await render(`${name}-sem-protocolo`, xmlWith({ ...options, protocol: null }));
      expect(bare.text, name).toContain("documento não autorizado: sem protocolo");
    }
  });

  /**
   * Falta de esquema, não de autorização (#1417): nenhum pacote do portal traz ainda os campos das
   * NT 2026.012 e 2026.013. Quando o pacote que os traz for fixado, este teste passa a falhar e a
   * marca destas notas deve sumir.
   */
  it("gIS e v*Final só falham no XSD: assinatura, identidade e original intactos", async () => {
    const gIS = IS_BOTH.replace("<vBCIS>", "<gIS><vBCIS>").replace("</IS>", "</gIS></IS>");
    for (const [name, edit] of [
      ["nt2026013-gis", reform([gIS + REGULAR])],
      ["nt2026012-final", finals],
    ] as const) {
      const xml = xmlWith({ issuedAt: JANUARY, items: 1, edit });
      const processed = processNfe(Buffer.from(xml), {
        evaluatedAt: "2027-02-02T00:00:00.000Z",
      });
      const { checks, metadata } = processed;
      expect(checks.xsd, name).toEqual({ status: "failed", code: "XSD_INVALID" });
      expect(deriveFiscalSituation([processed]).reportedStatus, name).toBe("unknown");
      expect([checks.parsing, checks.identity, checks.signature].map((c) => c.status)).toEqual([
        "passed",
        "passed",
        "passed",
      ]);
      expect(metadata!.originalSha256).toBe(createHash("sha256").update(xml).digest("hex"));
      expect((await render(name, xml)).text, name).toContain("SEM VALOR FISCAL");
    }
  });
});

/** Os maiores valores e textos do leiaute 4.00 (XSD), que o quadro precisa mostrar inteiros. */
describe("extremos do leiaute (#1404)", () => {
  const logo = solidImage("png", 64, 64);
  const LARGEST = "9999999999999.99";
  const LARGEST_TEXT = "9.999.999.999.999,99";
  type Texts = Pages[number]["boxes"];
  const flat = (text: string) => text.replace(/\s+/g, "");

  /** Cada item recebe a quantidade, o valor unitário e o total de `values`, em rodízio. */
  const priced = (values: ReadonlyArray<readonly [string, string, string]>) => (xml: string) => {
    let n = 0;
    return xml.replace(
      /<uCom>UN<\/uCom><qCom>[^<]*<\/qCom><vUnCom>[^<]*<\/vUnCom><vProd>[^<]*<\/vProd>/g,
      () => {
        const [quantity, unit, total] = values[n++ % values.length]!;
        return `<uCom>WWWWWW</uCom><qCom>${quantity}</qCom><vUnCom>${unit}</vUnCom><vProd>${total}</vProd>`;
      },
    );
  };
  /** O texto está numa peça só e entre as divisórias da coluna, que o título delimita à direita. */
  const inColumn = (boxes: Texts, text: string, title: string, previous: string) => {
    const right = (name: string) => {
      const box = boxes.find((b) => b.str === name)!;
      return box.x + box.width + 2;
    };
    const found = boxes.filter((b) => b.str === text);
    expect(found.length, `${title}: ${text}`).toBeGreaterThan(0);
    for (const box of found) {
      expect(box.x, text).toBeGreaterThanOrEqual(right(previous));
      expect(box.x + box.width, text).toBeLessThanOrEqual(right(title));
    }
    return found;
  };

  it("valor unitário de três dígitos com dez casas sai numa linha, no corpo que couber", async () => {
    const { pages } = await render(
      "1404-valor-unitario",
      xmlWith({ edit: priced([["2.0000", "150.0000000000", "300.00"]]) }),
    );
    const [value] = inColumn(pages[0]!.boxes, "150,0000000000", "VLR UNIT", "QTD / UN");
    expect(value!.height).toBe(6.25);
    // O que já cabia não muda de corpo.
    expect(pages[0]!.boxes.find((b) => b.str === "2,0000")!.height).toBe(6.5);
    expect(pages[0]!.boxes.find((b) => b.str === "300,00")!.height).toBe(6.5);
  });

  it.each([
    { name: "sem-logo", options: {} },
    { name: "com-logo", options: { logo } },
  ])(
    "quantidade, valor unitário e total máximos saem inteiros em todas as folhas ($name)",
    async ({ name, options }) => {
      const { pages } = await render(
        `1404-itens-${name}`,
        xmlWith({
          items: 60,
          rtc: true,
          edit: priced([
            ["99999999999.9999", "99999999999.9999999999", LARGEST],
            ["1.0000", "150.0000000000", "150.00"],
          ]),
        }),
        options,
      );
      expect(pages.length).toBeGreaterThan(1);
      for (const { boxes } of pages) {
        inColumn(boxes, "99.999.999.999,9999", "QTD / UN", "CST / CFOP");
        inColumn(boxes, "99.999.999.999,9999999999", "VLR UNIT", "QTD / UN");
        inColumn(boxes, LARGEST_TEXT, "VLR TOTAL", "VLR UNIT");
        inColumn(boxes, "150,0000000000", "VLR UNIT", "QTD / UN");
      }
    },
  );

  it("a coluna do valor unitário só alarga na nota que precisa", async () => {
    const left = async (unit: string) => {
      const pages = await readPdfText(
        await renderDanfe(xmlWith({ edit: priced([["1", unit, "1.00"]]) })),
      );
      return pages[0]!.boxes.find((b) => b.str === "CST / CFOP")!.x;
    };
    const usual = await left("50.0000000001");
    expect(await left("9999999.9999999999")).toBe(usual);
    expect(await left("99999999999.9999999999")).toBeCloseTo(usual - 10, 5);
  });

  /** Textos de 60 caracteres, o máximo do leiaute: largos, só dígitos e palavras que mais quebram. */
  const LONG_TEXTS = [
    (n: number) => `${"W".repeat(57)}${String(n).padStart(3, "0")}`,
    (n: number) => `${"8".repeat(57)}${String(n).padStart(3, "0")}`,
    (n: number) => `${`@ ${"@".repeat(12)} `.repeat(4).slice(0, 56)} ${String(n).padStart(3, "0")}`,
  ];
  const longText = (n: number) => LONG_TEXTS[n % LONG_TEXTS.length]!(n);
  const longDuplicates = (xml: string) => {
    let n = 0;
    return xml.replace(/<nDup>[^<]*<\/nDup>/g, () => `<nDup>${longText(n++)}</nDup>`);
  };
  const longVolumes = (xml: string) => {
    let n = 0;
    return xml.replace(
      /<esp>[^<]*<\/esp><marca>[^<]*<\/marca><nVol>[^<]*<\/nVol>/g,
      () =>
        `<esp>${longText(100 + n)}</esp><marca>${longText(200 + n)}</marca><nVol>${longText(300 + n++)}</nVol>`,
    );
  };

  it.each([
    { name: "sem-logo", options: {} },
    { name: "com-logo", options: { logo } },
  ])("número de duplicata de 60 caracteres sai inteiro em toda folha ($name)", async (test) => {
    const { pages } = await render(
      `1404-duplicatas-${test.name}`,
      xmlWith({
        duplicates: 90,
        edit: (xml) =>
          longDuplicates(xml).replace("<nFat>123</nFat>", `<nFat>${longText(2)}</nFat>`),
      }),
      test.options,
    );
    const printed = flat(pages.map((p) => p.text).join(""));
    for (let n = 0; n < 90; n++) expect(printed, `${n}`).toContain(flat(longText(n)));
    expect(printed).not.toContain("…");
    expect(pages.length).toBeGreaterThan(2);
  });

  it("espécie, marca e numeração de volume de 60 caracteres saem inteiras", async () => {
    const { pages } = await render("1404-volumes", xmlWith({ volumes: 60, edit: longVolumes }));
    expect(pages.length).toBeGreaterThan(1);
    const printed = flat(pages.map((p) => p.text).join(""));
    for (let n = 0; n < 60; n++)
      for (const base of [100, 200, 300])
        expect(printed, `${base + n}`).toContain(flat(longText(base + n)));
  });

  /** ICMSTot com as tags opcionais de `optional`, na ordem do XSD, todas com o maior valor. */
  const icmsTotals = (optional: readonly string[]) => (xml: string) => {
    const tag = (name: string) => `<${name}>${LARGEST}</${name}>`;
    const some = (...names: string[]) =>
      names
        .filter((name) => optional.includes(name))
        .map(tag)
        .join("");
    return xml
      .replace(
        /<ICMSTot>.*<vProd>/,
        `<ICMSTot>${tag("vBC")}${tag("vICMS")}<vICMSDeson>0.00</vICMSDeson>${some("vFCPUFDest", "vICMSUFDest")}` +
          `${some("vFCP") || "<vFCP>0.00</vFCP>"}${tag("vBCST")}${tag("vST")}${some("vFCPST") || "<vFCPST>0.00</vFCPST>"}<vFCPSTRet>0.00</vFCPSTRet>` +
          `${some("qBCMono", "vICMSMono", "qBCMonoReten", "vICMSMonoReten")}<vProd>`,
      )
      .replace("<vIPI>5.00</vIPI><vIPIDevol>", `${tag("vIPI")}<vIPIDevol>`);
  };
  const MONO = ["qBCMono", "vICMSMono", "qBCMonoReten", "vICMSMonoReten"];
  const DIFAL = ["vFCPUFDest", "vICMSUFDest"];

  it.each([
    { name: "todas", optional: ["vFCP", "vFCPST", ...DIFAL, ...MONO] },
    { name: "monofasico", optional: MONO },
    { name: "difal", optional: DIFAL },
    { name: "retencao", optional: MONO.slice(2) },
  ])("totais do ICMS com o maior valor: rótulo e valor legíveis ($name)", async (test) => {
    const { pages } = await render(
      `1404-icms-${test.name}`,
      xmlWith({ edit: icmsTotals(test.optional) }),
    );
    // O valor inteiro numa peça só; `render` confere o corpo mínimo e a sobreposição.
    expect(pages[0]!.boxes.filter((b) => b.str === LARGEST_TEXT)).toHaveLength(
      5 + test.optional.length,
    );
  });

  it("todos os quadros da folha 1 com textos máximos ainda deixam espaço para o item", async () => {
    const mono =
      `<IBSCBSTot><vBCIBSCBS>0.00</vBCIBSCBS><gMono><vIBSMono>${LARGEST}</vIBSMono><vCBSMono>${LARGEST}</vCBSMono>` +
      `<vIBSMonoReten>${LARGEST}</vIBSMonoReten><vCBSMonoReten>${LARGEST}</vCBSMonoReten><vIBSMonoRet>0.00</vIBSMonoRet><vCBSMonoRet>0.00</vCBSMonoRet></gMono></IBSCBSTot>`;
    const { pages } = await render(
      "1404-folha-cheia",
      xmlWith({
        tpAmb: "2",
        protocol: null,
        duplicates: 9,
        volumes: 4,
        issqn: true,
        edit: (xml) =>
          icmsTotals(["vFCP", "vFCPST", ...DIFAL, ...MONO])(longVolumes(longDuplicates(xml)))
            .replace("</ISSQNtot>", `</ISSQNtot>${mono}`)
            .replace("<nFat>123</nFat>", `<nFat>${longText(2)}</nFat>`),
      }),
      { logo, events: [eventXml(KEY, { tpAmb: "2" })], origin: "o".repeat(MAX_ORIGIN_LENGTH) },
    );
    expect(pages[0]!.text).toContain("COD-1 - PRODUTO SINTETICO 1");
    const printed = flat(pages.map((p) => p.text).join(""));
    for (let n = 0; n < 9; n++) expect(printed, `${n}`).toContain(flat(longText(n)));
    for (let n = 0; n < 4; n++)
      for (const base of [100, 200, 300])
        expect(printed, `${base + n}`).toContain(flat(longText(base + n)));
  });

  it("a marca não desce ao rodapé quando os quadros ocupam quase toda a folha", async () => {
    const { pages } = await render(
      "1404-marca",
      xmlWith({
        tpAmb: "2",
        items: 1,
        rtc: true,
        issqn: true,
        duplicates: 6,
        volumes: 2,
        edit: icmsTotals(["vFCP", "vFCPST", ...DIFAL, ...MONO]),
      }),
    );
    expect(pages[0]!.boxes.map((b) => b.str)).toContain("SEM VALOR FISCAL");
  });

  it("número fora do leiaute não derruba o DANFE", async () => {
    const { text } = await render(
      "1404-fora-do-leiaute",
      xmlWith({
        duplicates: 1,
        edit: (xml) =>
          priced([["1", "9".repeat(30), "1.00"]])(xml).replace(
            /<nDup>[^<]*</,
            `<nDup>${"W".repeat(5000)}<`,
          ),
      }),
    );
    expect(text).toContain("SEM VALOR FISCAL");
  });

  it("nome com pares que a fonte aproxima fica dentro do campo", async () => {
    const { pages } = await render(
      "1404-kerning",
      xmlWith({ edit: (xml) => xml.replace("TRANSPORTADORA SINTETICA", "AV".repeat(20)) }),
    );
    const name = pages[0]!.boxes.find((b) => b.str.startsWith("AVAV"))!;
    const next = pages[0]!.boxes.find((b) => b.str === "FRETE POR CONTA")!;
    expect(name.x + name.width).toBeLessThanOrEqual(next.x - 2.5);
  });
});
