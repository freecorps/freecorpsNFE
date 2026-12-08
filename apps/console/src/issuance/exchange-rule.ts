// Only the type: the module's validators would bring `@freecorps/contracts` into the bundle.
import type { ExchangeRule } from "../../../../platform/convex/lib/nfseProfileValues";
import { formatIsoDate } from "../lib/format";

// Exchange rule of exports (#369): the company picks it in the NFS-e profile, the server freezes
// it on acceptance. The texts here describe it in the profile, the issuance form and its detail.

export type { ExchangeRule };
/** The server's `DEFAULT_EXCHANGE_RULE`; `exchange-rule.test.ts` keeps the two equal. */
export const DEFAULT_EXCHANGE_RULE: ExchangeRule = { quote: "sale", rounding: "half-up" };
export const quoteLabels: Record<ExchangeRule["quote"], string> = {
  sale: "Venda",
  purchase: "Compra",
};
export const roundingLabels: Record<ExchangeRule["rounding"], string> = {
  "half-up": "Arredondar ao centavo mais próximo",
  truncate: "Truncar no centavo",
};
export const exchangeRuleIn = (profile: { exchangeRule?: ExchangeRule } | null | undefined) =>
  profile?.exchangeRule ?? DEFAULT_EXCHANGE_RULE;

/**
 * "PTAX de compra do dia útil anterior à data da emissão (05/10/2026), com o valor em reais
 * truncado no centavo". `issueDate`, when known, is shown.
 */
export function exchangeRuleText(rule: ExchangeRule, issueDate?: string) {
  const rounding =
    rule.rounding === "half-up" ? "arredondado ao centavo mais próximo" : "truncado no centavo";
  return `PTAX de ${rule.quote === "sale" ? "venda" : "compra"} do dia útil anterior à data da emissão${issueDate ? ` (${formatIsoDate(issueDate)})` : ""}, com o valor em reais ${rounding}`;
}
