import { expect, it } from "vite-plus/test";
import { DEFAULT_EXCHANGE_RULE as serverDefault } from "../../../../platform/convex/lib/nfseProfileValues";
import { DEFAULT_EXCHANGE_RULE, exchangeRuleIn, exchangeRuleText } from "./exchange-rule";

it("o padrão do console é o do servidor: perfil sem regra converte por venda, half-up e emissão", () => {
  expect(DEFAULT_EXCHANGE_RULE).toEqual(serverDefault);
  expect(exchangeRuleIn(null)).toEqual(serverDefault);
  expect(exchangeRuleIn({})).toEqual(serverDefault);
  // A rule saved before #381 has no reference: it is the issue date.
  expect(exchangeRuleIn({ exchangeRule: { quote: "purchase", rounding: "truncate" } })).toEqual({
    quote: "purchase",
    rounding: "truncate",
    reference: "issue",
  });
});

it("descreve a regra com a data de referência quando conhecida", () => {
  expect(
    exchangeRuleText({ quote: "purchase", rounding: "truncate", reference: "issue" }, "2026-10-05"),
  ).toBe(
    "PTAX de compra do dia útil anterior à data da emissão (05/10/2026), com o valor em reais truncado no centavo",
  );
  expect(exchangeRuleText(DEFAULT_EXCHANGE_RULE)).toBe(
    "PTAX de venda do dia útil anterior à data da emissão, com o valor em reais arredondado ao centavo mais próximo",
  );
  expect(exchangeRuleText({ ...DEFAULT_EXCHANGE_RULE, reference: "invoice" }, "2026-09-30")).toBe(
    "PTAX de venda do dia útil anterior à data da fatura (30/09/2026), com o valor em reais arredondado ao centavo mais próximo",
  );
});
