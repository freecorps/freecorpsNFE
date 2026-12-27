import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import {
  convertToBrl,
  fetchPtax,
  fetchPtaxSale,
  parsePtaxBulletins,
  previousDay,
  ptaxDateParam,
  ptaxForReference,
  ptaxSaleForIssue,
  type NfseTransport,
} from "./src/index";

const cadFixture = readFileSync(
  new URL("./fixtures/ptax-cad-2026-08-28.json", import.meta.url),
  "utf8",
);

/** Transporte falso: data (AAAA-MM-DD) → corpo; dias ausentes = sem boletim. */
function fakeOlinda(days: Record<string, string>) {
  const calls: string[] = [];
  const transport: NfseTransport = async (request) => {
    const m = /dataCotacao='(\d{2})-(\d{2})-(\d{4})'/.exec(request.url);
    const iso = m ? `${m[3]}-${m[1]}-${m[2]}` : "";
    calls.push(iso);
    return { status: 200, body: days[iso] ?? JSON.stringify({ value: [] }) };
  };
  return { transport, calls };
}

/** Fórmula do legado `convertToBrlCents`, reescrita aqui só para comparação. */
const legacyCents = (minor: bigint, micros: bigint) => (minor * micros + 500_000n) / 1_000_000n;
const toCents = (brl: string) => BigInt(brl.replace(".", ""));

describe("conversão PTAX", () => {
  it("produto exato com half-up em 2 casas", () => {
    // USD 49.00 × 5.4321 = 266.1729 → 266.17
    expect(convertToBrl("49.00", "5.4321")).toBe("266.17");
    // 0.01 × 0.5 = 0.005 → 0.01 (half-up)
    expect(convertToBrl("0.01", "0.5")).toBe("0.01");
    expect(convertToBrl("1000.00", "3.987600")).toBe("3987.60");
  });

  it("preserva centavos com produto grande, sem limite de inteiro seguro", () => {
    expect(convertToBrl("9999999999.99", "5.4321")).toBe("54320999999.95");
    expect(convertToBrl("90071992547409.91", "2")).toBe("180143985094819.82");
  });

  it("dá o mesmo resultado do legado em casos de borda", () => {
    const cases: [string, string][] = [
      ["49.00", "5.432100"],
      ["0.01", "0.500000"],
      ["0.01", "0.499999"],
      ["123.45", "6.234500"],
      ["999.99", "4.999995"],
      ["1.00", "0.000001"],
      ["7.77", "5.555555"],
    ];
    for (const [amount, rate] of cases) {
      const expected = legacyCents(toCents(amount), BigInt(rate.replace(".", "")));
      expect(toCents(convertToBrl(amount, rate))).toBe(expected);
    }
  });

  it("trunca em 2 casas quando a regra pede, sem mudar o produto exato", () => {
    // USD 49.00 × 5.4321 = 266.1729: half-up e truncamento coincidem.
    expect(convertToBrl("49.00", "5.4321", "truncate")).toBe("266.17");
    // 1234.56 × 3.986200 = 4921.203072 → 4921.20 nas duas regras.
    expect(convertToBrl("1234.56", "3.986200", "truncate")).toBe("4921.20");
    // 0.01 × 0.5 = 0.005: half-up sobe a 0.01, truncamento fica em 0.00.
    expect(convertToBrl("0.01", "0.5", "half-up")).toBe("0.01");
    expect(convertToBrl("0.01", "0.5", "truncate")).toBe("0.00");
    // 7.77 × 5.555555 = 43.16666235: o centavo da divergência da #6.
    expect(convertToBrl("7.77", "5.555555", "half-up")).toBe("43.17");
    expect(convertToBrl("7.77", "5.555555", "truncate")).toBe("43.16");
    expect(() => convertToBrl("1.00", "5", "half-even" as never)).toThrow(/half-up ou truncamento/);
  });

  it("recusa escala excedente, zero, negativo e texto inválido", () => {
    expect(() => convertToBrl("49.005", "5")).toThrow(/2 casas/);
    expect(() => convertToBrl("49", "5.1234567")).toThrow(/6 casas/);
    expect(() => convertToBrl("0", "5")).toThrow(/positivos/);
    expect(() => convertToBrl("10", "0.000000")).toThrow(/positivos/);
    expect(() => convertToBrl("-0", "5")).toThrow(/positivos/);
    expect(() => convertToBrl("10", "-0.00")).toThrow(/positivos/);
    expect(() => convertToBrl("-1", "5")).toThrow(/decimal não negativo/);
    expect(() => convertToBrl("1e2", "5")).toThrow(/decimal não negativo/);
  });
});

describe("datas da PTAX", () => {
  it("formata no padrão Olinda (MM-DD-AAAA) e recusa data inexistente", () => {
    expect(ptaxDateParam("2026-08-29")).toBe("08-29-2026");
    expect(() => ptaxDateParam("29/08/2026")).toThrow(/inválida/);
    expect(() => ptaxDateParam("2026-02-29")).toThrow(/inválida/);
    expect(() => previousDay("2026-02-31")).toThrow(/inválida/);
  });

  it("previousDay atravessa mês, ano e fevereiro bissexto", () => {
    expect(previousDay("2026-08-01")).toBe("2026-07-31");
    expect(previousDay("2026-01-01")).toBe("2025-12-31");
    expect(previousDay("2028-03-01")).toBe("2028-02-29");
  });
});

describe("boletins", () => {
  it("prefere o boletim de Fechamento e fixa 6 casas", () => {
    expect(parsePtaxBulletins(cadFixture)).toBe("3.987600");
  });

  it("lê a cotação de compra do mesmo boletim quando a regra pede", () => {
    expect(parsePtaxBulletins(cadFixture, "sale")).toBe("3.987600");
    expect(parsePtaxBulletins(cadFixture, "purchase")).toBe("3.986200");
    expect(() =>
      parsePtaxBulletins('{"value":[{"cotacaoVenda":5.1,"cotacaoCompra":"5.0"}]}', "purchase"),
    ).toThrow(/compra da PTAX ilegível/);
    // A bulletin without the requested side fails instead of walking back to another day.
    const onlySale = '{"value":[{"cotacaoVenda":5.1,"tipoBoletim":"Fechamento"}]}';
    expect(parsePtaxBulletins(onlySale, "sale")).toBe("5.100000");
    expect(() => parsePtaxBulletins(onlySale, "purchase")).toThrow(/sem a cotação de compra/);
    expect(() => parsePtaxBulletins('{"value":[{"cotacaoCompra":5.1}]}')).toThrow(
      /sem a cotação de venda/,
    );
  });

  it("dia sem boletim devolve null; corpo ilegível é erro", () => {
    expect(parsePtaxBulletins('{"value":[]}')).toBeNull();
    expect(() => parsePtaxBulletins("<html>erro</html>")).toThrow(/JSON/);
    expect(() => parsePtaxBulletins('{"x":1}')).toThrow(/lista/);
    expect(() => parsePtaxBulletins('{"value":[{"cotacaoVenda":"5.1"}]}')).toThrow(/ilegível/);
    expect(() => parsePtaxBulletins('{"value":[{"cotacaoVenda":1e-7}]}')).toThrow(/ilegível/);
  });

  it.each([
    ["só um item nulo", "[null]"],
    ["item nulo depois da cotação", '[{"cotacaoVenda":5.1,"tipoBoletim":"Fechamento"},null]'],
    ["item que não é objeto", '[0,{"cotacaoVenda":5.1}]'],
  ])("boletim malformado (%s) é erro e não recua de data", async (_, value) => {
    const { transport, calls } = fakeOlinda({
      "2026-08-30": `{"value":${value}}`,
      "2026-08-28": cadFixture,
    });
    await expect(ptaxForReference("CAD", "2026-08-31", "sale", transport)).rejects.toMatchObject({
      code: "PTAX_RESPONSE_INVALID",
    });
    expect(calls).toEqual(["2026-08-30"]);
  });

  it("fetchPtax recusa HTTP diferente de 200", async () => {
    const transport: NfseTransport = async () => ({ status: 503, body: "" });
    await expect(fetchPtax("USD", "2026-08-28", "sale", transport)).rejects.toThrow(/HTTP 503/);
  });

  it("emissão na segunda usa a PTAX da sexta (recua sobre o fim de semana)", async () => {
    const { transport, calls } = fakeOlinda({ "2026-08-28": cadFixture });
    const quote = await ptaxForReference("CAD", "2026-08-31", "sale", transport);
    expect(quote).toEqual({
      currency: "CAD",
      side: "sale",
      rate: "3.987600",
      quoteDate: "2026-08-28",
    });
    expect(calls).toEqual(["2026-08-30", "2026-08-29", "2026-08-28"]);
  });

  it("a regra de compra recua do mesmo jeito e devolve a cotação de compra", async () => {
    const { transport } = fakeOlinda({ "2026-08-28": cadFixture });
    await expect(ptaxForReference("CAD", "2026-08-29", "purchase", transport)).resolves.toEqual({
      currency: "CAD",
      side: "purchase",
      rate: "3.986200",
      quoteDate: "2026-08-28",
    });
  });

  it("os nomes da 0.1.0 continuam buscando a cotação de venda", async () => {
    const { transport } = fakeOlinda({ "2026-08-28": cadFixture });
    await expect(ptaxSaleForIssue("CAD", "2026-08-31", transport)).resolves.toMatchObject({
      side: "sale",
      rate: "3.987600",
    });
    await expect(fetchPtaxSale("CAD", "2026-08-28", transport)).resolves.toMatchObject({
      side: "sale",
      rate: "3.987600",
    });
  });

  it("janela de 10 dias sem boletim falha com erro claro", async () => {
    const { transport, calls } = fakeOlinda({});
    await expect(ptaxForReference("USD", "2026-08-31", "sale", transport)).rejects.toThrow(
      /nenhum boletim/,
    );
    expect(calls).toHaveLength(10);
  });
});
