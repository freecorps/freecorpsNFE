import { describe, expect, it } from "vite-plus/test";
import {
  formatDecimal,
  formatIsoDate,
  formatIsoDateTime,
  formatRate,
  splitIsoDateTime,
} from "./src/index";

// Um teste por divergência entre as antigas cópias do DANFE, do DANFSe e do console: o nome diz
// qual comportamento ficou e por quê.
describe("formatDecimal: uma formatação para DANFE, DANFSe e console", () => {
  it("valor ausente vira o texto que cada documento escolhe (DANFE em branco, console travessão)", () => {
    expect(formatDecimal(null)).toBe("");
    expect(formatDecimal(undefined)).toBe("");
    expect(formatDecimal("  ")).toBe("");
    expect(formatDecimal(null, { absent: "—" })).toBe("—");
    expect(formatDecimal("", { absent: "—" })).toBe("—");
  });

  it("completa duas casas por padrão, como os PDFs; minScale 0 mantém só as declaradas, como o console", () => {
    expect(formatDecimal("0.1")).toBe("0,10");
    expect(formatDecimal("0")).toBe("0,00");
    expect(formatDecimal("2", { minScale: 0 })).toBe("2");
    expect(formatDecimal("1.5", { minScale: 3 })).toBe("1,500");
  });

  it("nunca arredonda nem corta: todas as casas declaradas ficam, como nos três antes", () => {
    expect(formatDecimal("50.0000000001")).toBe("50,0000000001");
    expect(formatDecimal("5.123400", { minScale: 0 })).toBe("5,123400");
    expect(formatDecimal("2.0125")).toBe("2,0125");
  });

  it("agrupa milhar com ponto em todo lugar, como os PDFs e o formatBRL do console", () => {
    expect(formatDecimal("1234567.89")).toBe("1.234.567,89");
    expect(formatDecimal("1234.5", { minScale: 0 })).toBe("1.234,5");
    expect(formatDecimal("9007199254740993.01")).toBe("9.007.199.254.740.993,01");
    // Referência: o agrupamento por regex que o DANFE usava, para qualquer tamanho.
    const regex = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    for (let length = 1; length <= 40; length++) {
      const digits = "9876543210".repeat(4).slice(0, length);
      expect(formatDecimal(`-${digits}.5`)).toBe(`-${regex(digits)},50`);
    }
  });

  it("tira zeros à esquerda e espaços nas pontas, como os PDFs já faziam", () => {
    expect(formatDecimal("000012345.678")).toBe("12.345,678");
    expect(formatDecimal(" 1.5 ")).toBe("1,50");
  });

  it("mantém o sinal negativo, como nos três", () => {
    expect(formatDecimal("-1234.5")).toBe("-1.234,50");
    expect(formatDecimal("-0.01", { minScale: 0 })).toBe("-0,01");
  });

  it("devolve como veio o texto que não é decimal: exibir não recusa, quem lê o XML recusa", () => {
    expect(formatDecimal("12,34")).toBe("12,34");
    expect(formatDecimal("1e3")).toBe("1e3");
    expect(formatDecimal("abc", { absent: "—" })).toBe("abc");
  });

  it("formata um valor de 300 mil dígitos, sem limite de tamanho", () => {
    expect(formatDecimal("1".repeat(300_000))).toBe(`${Array(100_000).fill("111").join(".")},00`);
  });
});

// A #311 achou a mesma alíquota "2.5000" como "2,5%" no console, "2,50%" no DANFSe e "2,5000%"
// no DANFE. Venceu a regra do DANFSe: zero à direita não muda o valor, e as casas declaradas
// variam com a origem, não com a alíquota. O XSD da NF-e aceita de 2 a 4 casas em pICMS e pIPI
// (TDec_0302a04) e em pCBS, pIBSUF, pIBSMun e pIS (TDec_0302_04RTC), então "18.00" e "18.0000"
// precisam sair iguais, e a plataforma guarda a alíquota do ISS com 4 (`issuanceCore.ts`). Duas casas
// mínimas seguem os demais valores dos PDFs, e casa significativa nunca sai, porque cortar
// "2,0125" seria arredondar. Nenhuma regra do DANFE pede todas as casas declaradas da alíquota
// (`docs/plataforma/DANFE.md` pede todas só para valores, e zero à direita não muda o valor),
// por isso os três saem iguais, sem divergência.
describe("formatRate: a alíquota de DANFE, DANFSe e console", () => {
  it("corta zeros à direita até duas casas: as formas do mesmo valor saem iguais", () => {
    expect(formatRate("2.5000")).toBe("2,50%");
    expect(formatRate("2.50")).toBe("2,50%");
    expect(formatRate("2.5")).toBe("2,50%");
    expect(formatRate("18.0000")).toBe("18,00%");
    expect(formatRate("2.000000")).toBe("2,00%");
  });

  it("mantém toda casa significativa, sem arredondar", () => {
    expect(formatRate("2.0125")).toBe("2,0125%");
    expect(formatRate("2.01250")).toBe("2,0125%");
    expect(formatRate("0.3600")).toBe("0,36%");
    expect(formatRate("50.0000000001")).toBe("50,0000000001%");
  });

  it("zero e inteiro ganham duas casas", () => {
    expect(formatRate("0")).toBe("0,00%");
    expect(formatRate("0.0000")).toBe("0,00%");
    expect(formatRate("5")).toBe("5,00%");
    expect(formatRate("100")).toBe("100,00%");
    expect(formatRate("1234.5")).toBe("1.234,50%");
  });

  it("tira espaços nas pontas e zeros à esquerda, e mantém o sinal, como formatDecimal", () => {
    expect(formatRate(" 002.5000 ")).toBe("2,50%");
    expect(formatRate("-1.500")).toBe("-1,50%");
  });

  it("ausente vira o texto que cada documento escolhe; texto que não é decimal volta como veio", () => {
    expect(formatRate(null)).toBe("");
    expect(formatRate(undefined)).toBe("");
    expect(formatRate("  ")).toBe("");
    expect(formatRate(null, { absent: "-" })).toBe("-");
    expect(formatRate("2,5")).toBe("2,5");
    expect(formatRate("1e3")).toBe("1e3");
    expect(formatRate("2.")).toBe("2.");
  });

  it("corta zeros de uma alíquota de 300 mil casas sem limite de tamanho", () => {
    expect(formatRate(`2.5${"0".repeat(300_000)}`)).toBe("2,50%");
    expect(formatRate(`2.${"0".repeat(300_000)}1`)).toBe(`2,${"0".repeat(300_000)}1%`);
  });
});

describe("data e hora fiscal do texto ISO", () => {
  it("recorta data e hora do texto sem aplicar o fuso declarado nem o do ambiente", () => {
    expect(formatIsoDateTime("2026-10-08T23:30:00-03:00")).toBe("08/10/2026 23:30:00");
    expect(formatIsoDateTime("2026-10-08T00:10:00+05:00")).toBe("08/10/2026 00:10:00");
    expect(formatIsoDate("2026-10-08T23:30:00-03:00")).toBe("08/10/2026");
    expect(formatIsoDateTime("2026-10-08")).toBe("08/10/2026");
  });

  it("data fora do calendário sai como está, como no DANFE, em vez de virar 30/02 impresso", () => {
    expect(splitIsoDateTime("2028-02-29T10:00:00-03:00")).toEqual({
      date: "29/02/2028",
      time: "10:00:00",
    });
    expect(splitIsoDateTime("2026-02-30")).toEqual({ date: "2026-02-30", time: "" });
    expect(formatIsoDateTime("2026-13-01T10:00:00-03:00")).toBe("2026-13-01T10:00:00-03:00");
    expect(formatIsoDate("2026-02-30")).toBe("2026-02-30");
  });

  it("apara os espaços das pontas antes de recortar, como formatDecimal", () => {
    expect(splitIsoDateTime(" 2026-10-08T12:00:00-03:00 ")).toEqual({
      date: "08/10/2026",
      time: "12:00:00",
    });
    expect(formatIsoDate(" 2026-10-08\n")).toBe("08/10/2026");
    expect(splitIsoDateTime(" ontem ")).toEqual({ date: "ontem", time: "" });
  });

  it("data ausente vira o texto que cada documento escolhe; texto sem data volta como veio", () => {
    expect(formatIsoDateTime(null)).toBe("");
    expect(formatIsoDateTime(null, { absent: "-" })).toBe("-");
    expect(formatIsoDateTime("", { absent: "-" })).toBe("-");
    expect(formatIsoDateTime("  ")).toBe("");
    expect(formatIsoDate(undefined, { absent: "—" })).toBe("—");
    expect(formatIsoDate("ontem")).toBe("ontem");
  });
});
