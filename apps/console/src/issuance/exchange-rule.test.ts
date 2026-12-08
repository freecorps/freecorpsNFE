import { expect, it } from "vite-plus/test";
import { DEFAULT_EXCHANGE_RULE as serverDefault } from "../../../../platform/convex/lib/nfseProfileValues";
import { DEFAULT_EXCHANGE_RULE, exchangeRuleIn, exchangeRuleText } from "./exchange-rule";

it("o padrão do console é o do servidor: perfil sem regra converte por venda e half-up", () => {
  expect(DEFAULT_EXCHANGE_RULE).toEqual(serverDefault);
  expect(exchangeRuleIn(null)).toEqual(serverDefault);
  expect(exchangeRuleIn({})).toEqual(serverDefault);
});

it("descreve a regra com a data da emissão quando conhecida", () => {
  expect(exchangeRuleText({ quote: "purchase", rounding: "truncate" }, "2026-10-05")).toBe(
    "PTAX de compra do dia útil anterior à data da emissão (05/10/2026), com o valor em reais truncado no centavo",
  );
  expect(exchangeRuleText(DEFAULT_EXCHANGE_RULE)).toBe(
    "PTAX de venda do dia útil anterior à data da emissão, com o valor em reais arredondado ao centavo mais próximo",
  );
});
