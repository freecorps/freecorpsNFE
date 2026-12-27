// Quantities of the Uso e plano screen, in pt-BR. Bytes go through BigInt and integer rounding,
// so a limit shows the same unit and decimal on every machine; no step uses floating point.

import { formatInteger } from "../lib/format";

// Multiples of 1.024, named as people read them on their computer ("KB", "MB"), the same
// units as the import and certificate limits (#732).
const units = ["KB", "MB", "GB", "TB"] as const;

/**
 * `count` and the noun in the right number: "1 reservado", "0 reservados", "3.945 reservados".
 * Not `Intl.PluralRules("pt-BR")`: CLDR puts 0 in the singular for Portuguese ("0 reservado"),
 * which is not how the console writes. Counts here are whole numbers, so only 1 is singular.
 */
export function counted(count: number, one: string, other: string) {
  return `${formatInteger(count)} ${count === 1 ? one : other}`;
}

/**
 * Bytes in binary units with one decimal, rounded half up: 9.805 is "9,6 KB", 1.048.576 is
 * "1 MB". Below 1 KB it stays in bytes. The unit only goes up when the rounded value reaches
 * 1.024 of the one below, so 1.048.575 bytes reads "1 MB", never "1.024 KB".
 */
export function formatBytes(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "";
  if (bytes < 1024) return counted(bytes, "byte", "bytes");
  const value = BigInt(bytes);
  let index = 0;
  let size = 1024n;
  while (index < units.length - 1 && value >= size * 1024n) {
    index++;
    size *= 1024n;
  }
  // Tenths of the unit, half up: (value * 10 + size / 2) / size, all integers.
  let tenths = (value * 10n + size / 2n) / size;
  if (tenths >= 10240n && index < units.length - 1) {
    index++;
    size *= 1024n;
    tenths = (value * 10n + size / 2n) / size;
  }
  const whole = tenths / 10n;
  const decimal = tenths % 10n;
  return `${formatInteger(whole)}${decimal ? `,${decimal}` : ""} ${units[index]}`;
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
