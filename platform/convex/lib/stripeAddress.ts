/**
 * Street and number from Stripe's single address line. "Rua das Flores, 120" and "120 Main St"
 * both split; anything else keeps the whole line as the street and `missingNumber` as the
 * number. Each flow chooses it: the automatic request writes "S/N", the console prefill leaves
 * the field empty for the person to complete.
 */
export function splitStreet(line1: string, missingNumber: string) {
  const trailing = /^(.+?),\s*(\d[\w\-/]*)\b(.*)$/.exec(line1);
  if (trailing) return { street: `${trailing[1]}${trailing[3]}`.trim(), number: trailing[2]! };
  const leading = /^(\d[\w\-/]*)\s+(.+)$/.exec(line1);
  if (leading) return { street: leading[2]!, number: leading[1]! };
  return { street: line1, number: missingNumber };
}

/**
 * District (`xBairro`, required in the DPS) of a taker abroad without one (#744). An address
 * abroad has no district field: Stripe's line 2 is the unit, so the district takes the default
 * the XSD accepts (`TSBairro`, 1 to 60 characters), as ISSUANCE.md suggests.
 */
export const FOREIGN_DISTRICT_DEFAULT = "N/A";
/** Most characters of the address complement (`xCpl`, TSComplementoEndereco). */
export const TAKER_COMPLEMENT_MAX = 156;
