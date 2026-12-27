// Only the types: the module's validators would bring `@freecorps/contracts` into the bundle.
import type {
  ExchangeRule,
  FullExchangeRule,
} from "../../../../platform/convex/lib/nfseProfileValues";
import { formatIsoDate } from "../lib/format";

// Exchange rule of exports (#369, #381): the company picks it in the NFS-e profile, the server
// freezes it on acceptance. The texts here describe it in the profile, the issuance form and its
// detail.

export type { ExchangeRule, FullExchangeRule };
/** The server's `DEFAULT_EXCHANGE_RULE`; `exchange-rule.test.ts` keeps the two equal. */
export const DEFAULT_EXCHANGE_RULE: FullExchangeRule = {
  quote: "sale",
  rounding: "half-up",
  reference: "issue",
};
export const quoteLabels: Record<FullExchangeRule["quote"], string> = {
  sale: "Venda",
  purchase: "Compra",
};
export const roundingLabels: Record<FullExchangeRule["rounding"], string> = {
  "half-up": "Arredondar ao centavo mais próximo",
  truncate: "Truncar no centavo",
};
export const referenceLabels: Record<FullExchangeRule["reference"], string> = {
  issue: "Data da emissão da DPS",
  invoice: "Data da fatura",
};
/** The rule in force, with every choice made: a rule saved before #381 has no reference. */
export const exchangeRuleIn = (
  profile: { exchangeRule?: ExchangeRule } | null | undefined,
): FullExchangeRule => ({
  ...DEFAULT_EXCHANGE_RULE,
  ...profile?.exchangeRule,
  reference: profile?.exchangeRule?.reference ?? "issue",
});

/**
 * "PTAX de compra do dia útil anterior à data da fatura (02/10/2026), com o valor em reais
 * truncado no centavo". `date`, the issue or invoice date the rule names, is shown when known.
 */
export function exchangeRuleText(rule: FullExchangeRule, date?: string) {
  const rounding =
    rule.rounding === "half-up" ? "arredondado ao centavo mais próximo" : "truncado no centavo";
  const reference = rule.reference === "invoice" ? "da fatura" : "da emissão da DPS";
  return `PTAX de ${rule.quote === "sale" ? "venda" : "compra"} do dia útil anterior à data ${reference}${date ? ` (${formatIsoDate(date)})` : ""}, com o valor em reais ${rounding}`;
}
