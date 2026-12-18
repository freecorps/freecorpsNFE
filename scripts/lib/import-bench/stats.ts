/** Resumo de uma amostra em milissegundos. */
export type Summary = {
  n: number;
  min: number;
  p50: number;
  p95: number;
  /** `null` abaixo de 100 amostras, em que seria o máximo com outro nome. */
  p99: number | null;
  max: number;
  mean: number;
  /** Metade da distância entre p25 e p75, em % do p50. */
  spreadPct: number;
};

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Percentil pelo posto mais próximo: sempre um valor observado. */
export function percentile(samples: readonly number[], p: number): number {
  if (!samples.length) throw new Error("Amostra vazia");
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export function summarize(samples: readonly number[]): Summary {
  const p50 = percentile(samples, 50),
    quartiles = percentile(samples, 75) - percentile(samples, 25);
  return {
    n: samples.length,
    min: round(percentile(samples, 0)),
    p50: round(p50),
    p95: round(percentile(samples, 95)),
    p99: samples.length >= 100 ? round(percentile(samples, 99)) : null,
    max: round(percentile(samples, 100)),
    mean: round(samples.reduce((sum, value) => sum + value, 0) / samples.length),
    spreadPct: p50 ? round((quartiles / 2 / p50) * 100) : 0,
  };
}
