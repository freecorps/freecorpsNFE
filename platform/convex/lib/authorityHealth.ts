import { v, type Infer } from "convex/values";

/**
 * Whether the fiscal authorities answer, from the platform's own production calls (#900): the
 * public status page shows it (docs/operacao/monitoramento.md#página-de-status). Homologação,
 * produção restrita and the simulators never count: only an operation of the `production`
 * environment reaches the authority the page names, and `authorityHealth.record` checks that on
 * the server.
 */
export const AUTHORITIES = ["sefin-nacional", "nfe-distribuicao"] as const;
export type Authority = (typeof AUTHORITIES)[number];
export const authorityValue = v.union(...AUTHORITIES.map((authority) => v.literal(authority)));

export const callResult = v.union(v.literal("answered"), v.literal("failed"));
export type CallResult = Infer<typeof callResult>;

export const authorityState = v.union(
  v.literal("operando"),
  v.literal("instavel"),
  v.literal("sem-dados"),
);
export type AuthorityState = Infer<typeof authorityState>;

/** The sums are kept per five minutes; the page reads the last hour. */
export const BUCKET_MS = 5 * 60_000;
export const WINDOW_MS = 60 * 60_000;
/** Older sums leave when a new one is written: the hosted profile runs no crons. */
export const KEEP_MS = 24 * 60 * 60_000;
/**
 * Below two companies with calls in the hour, the page says it has no data: one company's
 * expired A1 or its retries would otherwise speak for the authority.
 */
export const MIN_SOURCES = 2;

/**
 * A transport error that says the authority did not answer: the request timed out or the
 * connection failed. A denied host, a redirect, an oversized answer or a certificate change are
 * the platform's own refusals and say nothing about the authority. A TLS handshake the server
 * refused also lands in `CERTIFICATE_NETWORK_ERROR` (a client A1 the authority rejects); counting
 * by company, not by call, keeps one such company from marking the authority unstable.
 */
export function transportFailure(error: unknown): CallResult | null {
  const code = error instanceof Error ? error.message : "";
  return code === "CERTIFICATE_TIMEOUT" || code === "CERTIFICATE_NETWORK_ERROR" ? "failed" : null;
}

/** An HTTP answer: a server error is the authority failing; anything below it is an answer. */
export const httpResult = (status: number): CallResult => (status >= 500 ? "failed" : "answered");

/**
 * A distribution answer read: 108 and 109 are the SEFAZ saying the service is stopped
 * (NT 2014.002), which the HTTP status alone does not show.
 */
export const distributionResult = (cStat: string): CallResult =>
  cStat === "108" || cStat === "109" ? "failed" : "answered";

/**
 * What the page says about one authority from the sums of the window, by company: a company
 * fails when most of its calls failed. Unstable needs two failing companies and at least half of
 * those with calls.
 */
export function stateOf(rows: { source: string; answered: number; failed: number }[]) {
  const bySource = new Map<string, { answered: number; failed: number }>();
  for (const row of rows) {
    const sum = bySource.get(row.source) ?? { answered: 0, failed: 0 };
    sum.answered += row.answered;
    sum.failed += row.failed;
    bySource.set(row.source, sum);
  }
  const sources = bySource.size;
  if (sources < MIN_SOURCES) return "sem-dados" as const;
  const failing = [...bySource.values()].filter((sum) => sum.failed > sum.answered).length;
  return failing >= 2 && failing * 2 >= sources ? ("instavel" as const) : ("operando" as const);
}
