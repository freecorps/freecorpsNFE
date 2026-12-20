import { DEFAULT_EXCHANGE_RULE } from "./nfseProfileValues";
import type { FrozenExchangeRule } from "./issuanceValues";

type ExchangeSnapshot = {
  amount: { currency: string };
  issueDate: string;
  invoiceDate?: string;
  exchangeRule?: Partial<FrozenExchangeRule> | null;
};

/**
 * The exchange rule a frozen snapshot converts by. A snapshot of a foreign-currency service frozen
 * before #369 has no `exchangeRule`: it keeps the rule of then (sale, half-up, issue date), so a
 * resend builds the same DPS; one frozen before #381 has no reference, which was the issue date.
 * A service in reais has none.
 */
export function exchangeRuleOf(snapshot: ExchangeSnapshot): FrozenExchangeRule | null {
  if (snapshot.amount.currency === "BRL") return null;
  const rule = snapshot.exchangeRule;
  return rule
    ? {
        quote: rule.quote ?? DEFAULT_EXCHANGE_RULE.quote,
        rounding: rule.rounding ?? DEFAULT_EXCHANGE_RULE.rounding,
        reference: rule.reference ?? "issue",
      }
    : { ...DEFAULT_EXCHANGE_RULE };
}

/**
 * The date whose previous business day gives the PTAX bulletin: the invoice date frozen at
 * acceptance when the rule takes it (#381), the issue date otherwise.
 */
export function ptaxReferenceDate(snapshot: ExchangeSnapshot): string {
  if (exchangeRuleOf(snapshot)?.reference !== "invoice") return snapshot.issueDate;
  // `buildSnapshot` never freezes the invoice reference without the date.
  if (!snapshot.invoiceDate) throw new Error("ISSUANCE_INVOICE_DATE_MISSING");
  return snapshot.invoiceDate;
}
