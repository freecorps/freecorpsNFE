import { expect, it } from "vite-plus/test";
import { DEFAULT_EXCHANGE_RULE as serverDefault } from "../../../../platform/convex/lib/nfseProfileValues";
import { DEFAULT_EXCHANGE_RULE, exchangeRuleIn } from "./exchange-rule";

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
