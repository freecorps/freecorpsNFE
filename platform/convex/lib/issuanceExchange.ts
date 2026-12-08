import { DEFAULT_EXCHANGE_RULE } from "./nfseProfileValues";
import type { FrozenExchangeRule } from "./issuanceValues";

/**
 * The exchange rule a frozen snapshot converts by. A snapshot of a foreign-currency service frozen
 * before #369 has no `exchangeRule`: it keeps the rule of then (sale, half-up), so a resend builds
 * the same DPS. A service in reais has none.
 */
export function exchangeRuleOf(snapshot: {
  amount: { currency: string };
  exchangeRule?: FrozenExchangeRule | null;
}): FrozenExchangeRule | null {
  if (snapshot.amount.currency === "BRL") return null;
  return snapshot.exchangeRule ?? { ...DEFAULT_EXCHANGE_RULE };
}
