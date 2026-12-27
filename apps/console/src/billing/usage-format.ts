// Quantities of the Uso e plano screen, in pt-BR.

import { formatInteger } from "../lib/format";

/**
 * `count` and the noun in the right number: "1 reservado", "0 reservados", "3.945 reservados".
 * Not `Intl.PluralRules("pt-BR")`: CLDR puts 0 in the singular for Portuguese ("0 reservado"),
 * which is not how the console writes. Counts here are whole numbers, so only 1 is singular.
 */
export function counted(count: number, one: string, other: string) {
  return `${formatInteger(count)} ${count === 1 ? one : other}`;
}

/**
 * Whole percent of the limit used, rounded down: 99,6% reads 99%, so "100% usado" only appears
 * when the limit is really reached. Integers up to 1e12 times 100 stay exact in a double.
 */
export function usedPercent(used: number, limit: number) {
  // A limit of zero keeps the unit out of the plan: there is no quota to use (#1509).
  if (limit <= 0) return 0;
  return Math.min(100, Math.floor((used * 100) / limit));
}
