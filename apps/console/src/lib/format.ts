/** Formatação pt-BR compartilhada pelo console. Valores chegam como texto decimal exato. */
import {
  formatDecimal as formatDecimalText,
  formatIsoDate as formatIsoDateText,
  formatIsoDateTime as formatIsoDateTimeText,
  formatRate as formatRateText,
} from "../../../../packages/fiscal-core/src/display";
export { formatCnpj } from "@freecorps/contracts/companies";

const integerFormat = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const dateTimeSeconds = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "medium",
});
const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });

/**
 * "1234.5" → "R$ 1.234,50", para totais. Casas além dos centavos são arredondadas meio para
 * cima em inteiros, sem passar por ponto flutuante; preço unitário usa `formatBRLExact`. Texto que não
 * é decimal volta como veio, sem presumir moeda.
 */
export function formatBRL(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const negative = value.startsWith("-");
  const [integer = "0", fraction = ""] = value.replace("-", "").split(".");
  const padded = (fraction + "000").slice(0, 3);
  let cents = BigInt(integer) * 100n + BigInt(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1n;
  const whole = integerFormat.format(cents / 100n);
  const rest = String(cents % 100n).padStart(2, "0");
  return `${negative && cents > 0n ? "-" : ""}R$\u00a0${whole},${rest}`;
}

/**
 * Preço unitário com todas as casas declaradas, como no DANFE: "0.0049" → "R$ 0,0049", onde
 * `formatBRL` mostraria "R$ 0,00". Ao menos duas casas; ausente, "—"; texto que não é decimal
 * volta como veio. Totais seguem em `formatBRL`.
 */
export function formatBRLExact(value: string | null | undefined): string {
  if (!value?.trim()) return "—";
  if (!/^-?\d+(\.\d+)?$/.test(value.trim())) return value;
  const text = formatDecimalText(value);
  return text.startsWith("-") ? `-R$ ${text.slice(1)}` : `R$ ${text}`;
}

/**
 * Valor exato em qualquer moeda: BRL como `formatBRL`; as demais com o código ISO na frente,
 * "1000.5" + "USD" → "USD 1.000,50". O código evita confundir símbolos como "$".
 */
export function formatMoney(value: string | null | undefined, currency: string): string {
  if (currency === "BRL") return formatBRL(value);
  const brl = formatBRL(value);
  return brl.startsWith("R$") || brl.startsWith("-R$") ? brl.replace("R$ ", `${currency} `) : brl;
}

/**
 * Decimal exato com as casas declaradas, sem arredondar: "1234.123400" → "1.234,123400". A
 * formatação é a do DANFE e do DANFSe (`display.ts` do fiscal-core); o console não completa
 * casas e mostra "—" no lugar do valor ausente.
 */
export const formatDecimal = (value: string | null | undefined) =>
  formatDecimalText(value, { minScale: 0, absent: "—" });

/** "2.5000" → "2,50%": a alíquota do DANFE e do DANFSe, com o "%", ou "—" quando falta. */
export const formatRate = (value: string | null | undefined) =>
  formatRateText(value, { absent: "—" });

/** Competência fiscal "2026-10" → "10/2026". */
export function formatCompetence(value: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  return match ? `${match[2]}/${match[1]}` : value;
}

const months = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
/** Competência fiscal "2026-10" → "outubro de 2026", sem passar por `Date` nem fuso. */
export function formatCompetenceLong(value: string): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  return match ? `${months[Number(match[2]) - 1]} de ${match[1]}` : value;
}

const brasilia = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
/** Data civil de Brasília, "AAAA-MM-DD", qualquer que seja o fuso do navegador. */
export function todayInBrasilia(now: number = Date.now()): string {
  return brasilia.format(now);
}

/**
 * Dia civil de Brasília "AAAA-MM-DD" → o primeiro e o último milissegundo dele, para os filtros
 * de período do servidor. Brasília é UTC−3 o ano inteiro, sem horário de verão desde 2019.
 * Texto que não é um dia, ou um dia que não existe (30/02, que o `Date.parse` levaria a março),
 * devolve `NaN`, que quem chama recusa.
 */
export function brasiliaDayStart(day: string): number {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00-03:00`) : NaN;
  return Number.isFinite(start) && todayInBrasilia(start) === day ? start : NaN;
}
export function brasiliaDayEnd(day: string): number {
  const start = brasiliaDayStart(day);
  return Number.isFinite(start) ? start + 86_400_000 - 1 : NaN;
}

/** Epoch em milissegundos → "02/10/2026", o dia civil de Brasília, qualquer que seja o fuso do navegador. */
export const formatBrasiliaDate = (ms: number) => formatIsoDate(todayInBrasilia(ms));

/** "52998224725" → "529.982.247-25"; outro texto volta como veio. */
export function formatCpf(value: string): string {
  return value.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
}

const regions = new Intl.DisplayNames(["pt-BR"], { type: "region" });
/** "US" → "Estados Unidos (US)"; um código que o navegador não conhece volta como veio. */
export function countryLabel(code: string): string {
  try {
    const name = regions.of(code.toUpperCase());
    return name && name !== code.toUpperCase() ? `${name} (${code.toUpperCase()})` : code;
  } catch {
    return code;
  }
}

/**
 * A forma da palavra para a contagem: singular só para 1, plural para 0 e para os demais, como
 * se fala no Brasil ("0 arquivos", "1 arquivo", "2 arquivos"). Devolve só a palavra; quem chama
 * põe o número.
 */
export const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Contagem inteira em pt-BR, com milhar por ponto: 3945 → "3.945". Para quantidades, não dinheiro. */
export function formatInteger(value: number | bigint): string {
  return integerFormat.format(value);
}

/** Múltiplos de 1.024 com o nome que a pessoa lê no computador, como nos limites de envio (#732). */
const byteUnits = ["KB", "MB", "GB", "TB"] as const;
/**
 * Tamanho de arquivo com uma casa, meio para cima: 9.805 → "9,6 KB", 1.048.576 → "1 MB". Abaixo
 * de 1 KB fica em bytes. A unidade só sobe quando o valor arredondado chega a 1.024 da anterior:
 * 1.048.575 é "1 MB", nunca "1.024 KB". Só inteiros, sem ponto flutuante.
 */
export function formatBytes(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${formatInteger(bytes)} ${plural(bytes, "byte", "bytes")}`;
  const value = BigInt(bytes);
  let index = 0;
  let size = 1024n;
  while (index < byteUnits.length - 1 && value >= size * 1024n) {
    index++;
    size *= 1024n;
  }
  // Tenths of the unit, half up: (value * 10 + size / 2) / size, all integers.
  let tenths = (value * 10n + size / 2n) / size;
  if (tenths >= 10240n && index < byteUnits.length - 1) {
    index++;
    size *= 1024n;
    tenths = (value * 10n + size / 2n) / size;
  }
  const whole = tenths / 10n;
  const decimal = tenths % 10n;
  return `${formatInteger(whole)}${decimal ? `,${decimal}` : ""} ${byteUnits[index]}`;
}

/** CEP de oito dígitos "13010000" → "13010-000"; outro texto volta como veio. */
export const formatCep = (cep: string) => cep.replace(/^(\d{5})(\d{3})$/, "$1-$2");

/**
 * Epoch em milissegundos → "02/10/2026, 14:03", no fuso do navegador. Para instantes do
 * sistema (criação, eventos, tentativas); data e hora fiscal do XML usam `formatIsoDate`.
 */
export function formatDateTime(ms: number): string {
  return dateTime.format(ms);
}

/**
 * Epoch em milissegundos → "02/10/2026, 14:03:27", no mesmo fuso de `formatDateTime`. Para
 * históricos em que a ordem de eventos do mesmo minuto precisa ficar legível.
 */
export function formatDateTimeSeconds(ms: number): string {
  return dateTimeSeconds.format(ms);
}

const shortParts = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
/**
 * Epoch em milissegundos → "22/10 14:03", com o ano só quando não é o de `now`
 * ("22/10/2025 14:03"). Para horários recentes, como os da captura.
 */
export function formatShortDateTime(ms: number, now: number = Date.now()): string {
  const part = (parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const parts = shortParts.formatToParts(ms);
  const year = part(parts, "year");
  const day = `${part(parts, "day")}/${part(parts, "month")}`;
  const sameYear = year === part(shortParts.formatToParts(now), "year");
  return `${sameYear ? day : `${day}/${year}`} ${part(parts, "hour")}:${part(parts, "minute")}`;
}

/** Epoch em milissegundos → "02/10/2026". */
export function formatDate(ms: number): string {
  return date.format(ms);
}

/**
 * Período entre dois instantes, para o meio da frase: "de 10/07/2026 a 22/10/2026", ou
 * "em 26/10/2026" quando os dois caem no mesmo dia. `start` põe a primeira letra em maiúscula.
 */
export function formatDateRange(from: number, to: number, start = false): string {
  const [first, last] = [formatDate(from), formatDate(to)];
  const range = first === last ? `em ${first}` : `de ${first} a ${last}`;
  return start ? range[0]!.toUpperCase() + range.slice(1) : range;
}

const brasiliaParts = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
/**
 * Epoch em milissegundos → "30/11/2026 às 21:00", no horário de Brasília, com os segundos só
 * quando não são zero ("27/11/2026 às 08:59:29"). Para prazos contratados, que o servidor
 * calcula em UTC (vigência do plano, período de cota, ADR 0012): a tela mostra o mesmo instante
 * no horário de Brasília, igual em qualquer fuso do navegador, e diz uma vez que é esse o
 * horário. O fim é o instante em que o período seguinte começa, e a frase diz isso ("renova
 * em", "termina em"), sem "até".
 */
export function formatBrasiliaInstant(ms: number): string {
  const parts = brasiliaParts.formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const seconds = part("second") === "00" ? "" : `:${part("second")}`;
  return `${part("day")}/${part("month")}/${part("year")} às ${part("hour")}:${part("minute")}${seconds}`;
}

/**
 * "2026-10-02T14:03:00-03:00" ou "2026-10-02" → "02/10/2026", sem converter fuso, como no
 * DANFE (`display.ts` do fiscal-core). Data fora do calendário volta como veio; ausente, "—".
 */
export const formatIsoDate = (value: string | null | undefined) =>
  formatIsoDateText(value, { absent: "—" });

/** "2026-10-08T12:00:00-03:00" → "08/10/2026 12:00:00", a hora declarada, sem converter fuso. */
export const formatIsoDateTime = (value: string | null | undefined) =>
  formatIsoDateTimeText(value, { absent: "—" });

/** Chave de 44 (NF-e) ou 50 posições (NFS-e) em grupos de quatro; outras voltam como vieram. */
export function groupKey(key: string): string {
  return /^(?:[0-9A-Z]{44}|[0-9A-Z]{50})$/.test(key) ? key.replace(/(.{4})(?=.)/g, "$1 ") : key;
}

/** Final da chave para listas: "…1234 59". */
export function shortKey(key: string): string {
  return /^[0-9A-Z]{44}$/.test(key) ? `…${key.slice(-6, -2)} ${key.slice(-2)}` : key;
}
