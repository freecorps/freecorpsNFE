/** AAAA-MM-DD que existe no calendário (recusa 2026-02-30). */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * `TSDateTimeUTC`: data e hora que existem, com fuso, como o fisco escreve. A fração de segundo e
 * o `Z` ficam aceitos além do XSD.
 */
export function isDateTime(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T(?!24)\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    isCalendarDate(value.slice(0, 10)) &&
    Number.isFinite(Date.parse(value))
  );
}
