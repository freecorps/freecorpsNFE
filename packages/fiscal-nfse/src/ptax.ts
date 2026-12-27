/**
 * Câmbio oficial: PTAX do dia útil anterior a uma data de referência, na API
 * pública BCB/Olinda. Portado de `convex/engine/ptax.ts`, sem rede própria:
 * a consulta usa o transporte injetado. A cotação é a de venda ou a de compra,
 * conforme a regra da empresa; o padrão é venda.
 *
 * Taxa e valores são texto decimal. A taxa é fixada em 6 casas com half-up,
 * como os micros do legado (`Math.round(cotacao * 1e6)`); a conversão para
 * BRL é o produto exato em 2 casas, com half-up (padrão, o mesmo resultado
 * de `convertToBrlCents` ((menor × micros + 500000) / 1e6) para valores
 * positivos) ou truncado.
 *
 * Fins de semana e feriados não têm boletim (`value: []`). A busca anda para
 * trás dia a dia, por no máximo 10 dias.
 */
import { decimal, quantize } from "@freecorps/fiscal-core";
import { fail } from "./errors.js";
import { multiplyRounded } from "./decimal.js";
import type { NfseTransport } from "./http.js";

const OLINDA = "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata";
export const PTAX_RATE_SCALE = 6;
const LOOKBACK_DAYS = 10;
const ZERO = /^-?0+(?:\.0+)?$/;

/** Cotação do boletim usada na conversão: `cotacaoVenda` ou `cotacaoCompra`. */
export type PtaxSide = "sale" | "purchase";
/** Arredondamento do valor em reais, em 2 casas. */
export type PtaxRounding = "half-up" | "truncate";

export interface PtaxQuote {
  currency: string; // ISO 4217, ex. "CAD"
  side: PtaxSide;
  rate: string; // cotação de venda ou de compra, 6 casas
  quoteDate: string; // AAAA-MM-DD do boletim usado
}

const SIDE_FIELD = { sale: "cotacaoVenda", purchase: "cotacaoCompra" } as const;
const SIDE_LABEL = { sale: "venda", purchase: "compra" } as const;

function calendarDate(iso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const date = match ? new Date(`${iso}T12:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso)
    return fail("PTAX_DATE_INVALID", `Data inválida para PTAX: ${iso}`);
  return date;
}

/** AAAA-MM-DD → MM-DD-AAAA (formato da API Olinda). */
export function ptaxDateParam(isoDate: string): string {
  calendarDate(isoDate);
  return `${isoDate.slice(5, 7)}-${isoDate.slice(8, 10)}-${isoDate.slice(0, 4)}`;
}

/** Dia anterior no calendário. */
export function previousDay(isoDate: string): string {
  const date = calendarDate(isoDate);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function ptaxQuoteUrl(currency: string, isoDate: string): string {
  if (!/^[A-Z]{3}$/.test(currency))
    fail("PTAX_CURRENCY_INVALID", "Moeda da PTAX deve ser código ISO de 3 letras.");
  const data = ptaxDateParam(isoDate);
  if (currency === "USD")
    return `${OLINDA}/CotacaoDolarDia(dataCotacao=@dataCotacao)?@dataCotacao='${data}'&$format=json`;
  return `${OLINDA}/CotacaoMoedaDia(moeda=@moeda,dataCotacao=@dataCotacao)?@moeda='${currency}'&@dataCotacao='${data}'&$format=json`;
}

/**
 * Lê a resposta Olinda de um dia. Devolve a cotação de venda ou de compra
 * (6 casas) ou null quando o dia não tem boletim. Moedas não-dólar têm vários
 * boletins no dia; o oficial é o de Fechamento.
 */
export function parsePtaxBulletins(body: string, side: PtaxSide = "sale"): string | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return fail("PTAX_RESPONSE_INVALID", "Resposta da PTAX não é JSON.");
  }
  const value = (data as { value?: unknown } | null)?.value;
  if (!Array.isArray(value))
    return fail("PTAX_RESPONSE_INVALID", "Resposta da PTAX sem a lista de boletins.");
  // Só a lista vazia é "dia sem boletim"; item malformado faria a busca recuar de data.
  if (value.some((item) => typeof item !== "object" || item === null))
    return fail("PTAX_RESPONSE_INVALID", "Resposta da PTAX com boletim malformado.");
  const bulletins = value as Record<string, unknown>[];
  const chosen =
    bulletins.find((b) => b.tipoBoletim === "Fechamento") ?? bulletins[bulletins.length - 1];
  if (!chosen) return null;
  // Boletim publicado sem a cotação pedida não é "dia sem boletim": recuar
  // pegaria a cotação de outro dia sem ninguém saber.
  const rate = chosen[SIDE_FIELD[side]];
  if (rate === undefined || rate === null)
    return fail("PTAX_RESPONSE_INVALID", `Boletim da PTAX sem a cotação de ${SIDE_LABEL[side]}.`);
  // O JSON traz número; a forma mais curta que o representa é o texto
  // publicado (4 casas no boletim). Notação exponencial ou sinal é recusado.
  const text = typeof rate === "number" ? String(rate) : "";
  if (!/^\d+(?:\.\d+)?$/.test(text) || ZERO.test(text))
    return fail("PTAX_RESPONSE_INVALID", `Cotação de ${SIDE_LABEL[side]} da PTAX ilegível.`);
  return quantize(decimal(text), PTAX_RATE_SCALE, "half-up");
}

/** Boletim de um dia; null quando o dia não tem cotação. */
export async function fetchPtax(
  currency: string,
  isoDate: string,
  side: PtaxSide,
  transport: NfseTransport,
): Promise<PtaxQuote | null> {
  const response = await transport({
    method: "GET",
    url: ptaxQuoteUrl(currency, isoDate),
    headers: { Accept: "application/json" },
  });
  if (response.status !== 200)
    fail("PTAX_HTTP_ERROR", `PTAX: HTTP ${response.status} para ${currency} em ${isoDate}.`);
  const rate = parsePtaxBulletins(response.body, side);
  return rate === null ? null : { currency, side, rate, quoteDate: isoDate };
}

/**
 * Taxa para emissão: começa no DIA ANTERIOR à data de referência (a plataforma
 * passa a data da emissão) e recua até achar boletim, na cotação de `side`.
 */
export async function ptaxForReference(
  currency: string,
  referenceDate: string,
  side: PtaxSide,
  transport: NfseTransport,
): Promise<PtaxQuote> {
  let day = previousDay(referenceDate);
  for (let i = 0; i < LOOKBACK_DAYS; i++) {
    const quote = await fetchPtax(currency, day, side, transport);
    if (quote) return quote;
    day = previousDay(day);
  }
  return fail(
    "PTAX_NOT_FOUND",
    `PTAX: nenhum boletim de ${currency} nos ${LOOKBACK_DAYS} dias anteriores a ${referenceDate}.`,
  );
}

/** @deprecated Use `fetchPtax(currency, isoDate, "sale", transport)`. Mantida da 0.1.0. */
export const fetchPtaxSale = (currency: string, isoDate: string, transport: NfseTransport) =>
  fetchPtax(currency, isoDate, "sale", transport);
/** @deprecated Use `ptaxForReference(currency, issueDate, "sale", transport)`. Mantida da 0.1.0. */
export const ptaxSaleForIssue = (currency: string, issueDate: string, transport: NfseTransport) =>
  ptaxForReference(currency, issueDate, "sale", transport);

/**
 * Converte um valor na moeda original para BRL: produto exato em 2 casas,
 * half-up (padrão) ou truncado. `amount` aceita até 2 casas e `rate` até 6,
 * como o legado. Zero é recusado na entrada; o produto que arredonda para
 * "0.00" é devolvido, e só ocorre com taxa menor que 1.
 */
export function convertToBrl(
  amount: string,
  rate: string,
  rounding: PtaxRounding = "half-up",
): string {
  // O padrão half-up mantém a assinatura de duas posições da 0.1.0; a
  // plataforma sempre passa o arredondamento congelado na emissão.
  const scale = (value: string) => value.split(".")[1]?.length ?? 0;
  if (scale(amount) > 2) fail("PTAX_AMOUNT_INVALID", "Valor na moeda original aceita até 2 casas.");
  if (scale(rate) > PTAX_RATE_SCALE)
    fail("PTAX_RATE_INVALID", `Taxa PTAX aceita até ${PTAX_RATE_SCALE} casas.`);
  if (rounding !== "half-up" && rounding !== "truncate")
    fail("PTAX_ROUNDING_INVALID", "Arredondamento da conversão deve ser half-up ou truncamento.");
  const brl = multiplyRounded(amount, rate, 2, rounding, ["Valor na moeda original", "Taxa PTAX"]);
  if (ZERO.test(amount) || ZERO.test(rate))
    fail("PTAX_AMOUNT_INVALID", "Valor e taxa da conversão devem ser positivos.");
  return brl;
}
