/**
 * Exibição pt-BR de texto fiscal, compartilhada por DANFE, DANFSe e console. Valor e data
 * entram e saem como texto: nada passa por ponto flutuante nem por `Date`, então nada
 * arredonda e nada muda com o fuso de quem exibe. Texto que não é decimal nem data volta
 * como veio; recusar é papel de quem lê o XML (`decimal`), não de quem exibe.
 */
export interface DisplayOptions {
  /** O que exibir quando o valor falta (nulo ou em branco). O padrão é vazio. */
  absent?: string;
}

/**
 * "1234567.5" → "1.234.567,50": milhar com ponto, vírgula decimal, todas as casas declaradas
 * e ao menos `minScale` (padrão 2; 0 mostra só as declaradas). Zeros à esquerda saem.
 */
export function formatDecimal(
  value: string | null | undefined,
  { minScale = 2, absent = "" }: DisplayOptions & { minScale?: number } = {},
): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return absent;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) return value!;
  const [, sign, integer = "", fraction = ""] = match;
  const decimals = fraction.padEnd(minScale, "0");
  return `${sign}${groupThousands(integer.replace(/^0+(?=\d)/, ""))}${decimals ? `,${decimals}` : ""}`;
}

/**
 * Alíquota em pt-BR com "%": "2.5000" → "2,50%", "2.0125" → "2,0125%", "5" → "5,00%". Zeros à
 * direita saem até sobrarem duas casas; casa significativa nunca sai, então nada arredonda.
 * DANFE, DANFSe e console usam esta regra; o motivo está em `display.test.ts`. Texto que não é
 * decimal volta como veio, sem "%". O corte percorre as casas uma vez: o XML não limita o tamanho.
 */
export function formatRate(
  value: string | null | undefined,
  { absent = "" }: DisplayOptions = {},
): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return absent;
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return value!;
  const dot = trimmed.indexOf(".");
  if (dot < 0) return `${formatDecimal(trimmed)}%`;
  let end = trimmed.length;
  while (end > dot + 3 && trimmed[end - 1] === "0") end--;
  return `${formatDecimal(trimmed.slice(0, end))}%`;
}

/**
 * "1234567" → "1.234.567". Laço em grupos de três a partir da esquerda: o valor vem do XML sem
 * limite de tamanho, e uma regex com lookahead revarreria o resto do número em cada posição.
 */
function groupThousands(digits: string): string {
  const head = digits.length % 3 || 3;
  let grouped = digits.slice(0, head);
  for (let i = head; i < digits.length; i += 3) grouped += `.${digits.slice(i, i + 3)}`;
  return grouped;
}

/**
 * Data e hora como estão no texto ISO, sem conversão de fuso: "2026-09-12T12:00:00-03:00"
 * vira data "12/09/2026" e hora "12:00:00"; o fuso declarado não é aplicado. Data fora do
 * calendário (30/02, mês 13) ou texto que não começa por data sai em `date`. Os espaços das
 * pontas saem antes de recortar, como em `formatDecimal`.
 */
export function splitIsoDateTime(value: string | null | undefined): {
  date: string;
  time: string;
} {
  const text = value?.trim() ?? "";
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}:\d{2}))?/.exec(text);
  if (!match) return { date: text, time: "" };
  const [, year = "", month = "", day = ""] = match;
  if (!isCalendarDate(Number(year), Number(month), Number(day))) return { date: text, time: "" };
  return { date: `${day}/${month}/${year}`, time: match[4] ?? "" };
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]!;
}

/** "2026-10-08T12:00:00-03:00" → "08/10/2026 12:00:00"; só a data quando o texto não tem hora. */
export function formatIsoDateTime(
  value: string | null | undefined,
  { absent = "" }: DisplayOptions = {},
): string {
  if (!value?.trim()) return absent;
  const { date, time } = splitIsoDateTime(value);
  return time ? `${date} ${time}` : date;
}

/** "2026-10-02T14:03:00-03:00" ou "2026-10-02" → "02/10/2026", sem converter fuso. */
export function formatIsoDate(
  value: string | null | undefined,
  { absent = "" }: DisplayOptions = {},
): string {
  return value?.trim() ? splitIsoDateTime(value).date : absent;
}
