/** Formatação própria do DANFE; valores e datas vêm de `display.ts` do fiscal-core. */
import { formatDecimal } from "@freecorps/fiscal-core";

/** Alíquota com as casas do XML, ao menos duas, seguida de "%". */
export const formatPercent = (value: string | null) =>
  value === null ? "" : `${formatDecimal(value)}%`;

/** CNPJ numérico ou alfanumérico (12.ABC.345/01DE-35) e CPF; outro texto volta como veio. */
export function formatDocument(value: string | null): string {
  if (!value) return "";
  if (/^[A-Z0-9]{12}\d{2}$/.test(value))
    return `${value.slice(0, 2)}.${value.slice(2, 5)}.${value.slice(5, 8)}/${value.slice(8, 12)}-${value.slice(12)}`;
  if (/^\d{11}$/.test(value))
    return `${value.slice(0, 3)}.${value.slice(3, 6)}.${value.slice(6, 9)}-${value.slice(9)}`;
  return value;
}

/** Chave de acesso em 11 grupos de 4 caracteres. */
export const formatKey = (key: string) => key.replace(/(.{4})(?=.)/g, "$1 ");

/** Número da NF-e com 9 dígitos em grupos de 3 ("000.000.069"). */
export const formatNumber = (nNF: string) => nNF.padStart(9, "0").replace(/(\d{3})(?=\d)/g, "$1.");

export const formatSeries = (serie: string) => serie.padStart(3, "0");

export const formatCep = (cep: string | null) =>
  cep && /^\d{8}$/.test(cep) ? `${cep.slice(0, 5)}-${cep.slice(5)}` : (cep ?? "");

export function formatPhone(fone: string | null): string {
  if (!fone) return "";
  const match = /^(\d{2})(\d{4,5})(\d{4})$/.exec(fone);
  return match ? `(${match[1]}) ${match[2]}-${match[3]}` : fone;
}
