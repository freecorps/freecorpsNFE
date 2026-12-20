import type { LoadResult, Reprojection } from "./convex";
import { CRITERIA, LOADS, P95_LOAD, VARIANTS, type LoadId, type Variant } from "./protocol";
import { percentile, summarize, type Summary } from "./stats";

type Samples = Record<string, number[]>;
export type StageRun = {
  bytes: number;
  importMs: number;
  total: number[];
  spans: Samples;
  cpuMsPerDocument: number;
  peakRssMiB: number;
};
/**
 * O resultado bruto de uma execução, que `--compare` lê. Mudou como uma medida é colhida: suba
 * `version`, e a comparação recusa a mistura.
 */
export type BenchRun = {
  version: 1;
  quick: boolean;
  revision: { sha: string; dirty: boolean };
  environment: Record<string, string | number>;
  protocol: object;
  startedAt: string;
  finishedAt: string;
  stages: Record<string, StageRun>;
  coldProcesses: { importMs: number; firstMs: number; secondMs: number }[];
  loads: LoadResult[];
  reprojections: Reprojection[];
  coldStarts: LoadResult[];
  /** Pico desde a partida do backend até o fim das cargas aquecidas. */
  peakMiB: { backend: number; executor: number } | null;
  /** A mensagem pode citar caminho da máquina: fica no bruto, e o agregado leva só a rodada. */
  failures: { round: string; message: string }[];
};

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const round = (value: number) => Math.round(value * 100) / 100;
/** Junta as amostras de mesmo nome e resume cada uma. */
function summaries(all: readonly Samples[]): Record<string, Summary> {
  const merged: Samples = {};
  for (const one of all)
    for (const [name, samples] of Object.entries(one)) (merged[name] ??= []).push(...samples);
  return Object.fromEntries(
    Object.entries(merged).map(([name, samples]) => [name, summarize(samples)]),
  );
}
function counted(all: readonly Record<string, number>[]) {
  const total: Record<string, number> = {};
  for (const one of all)
    for (const [name, count] of Object.entries(one)) total[name] = (total[name] ?? 0) + count;
  return total;
}

function loadSummary(rounds: readonly LoadResult[]) {
  const files = rounds.flatMap((r) => r.files);
  const cpu = rounds.flatMap((r) => r.cpuMs ?? []);
  const other = rounds.flatMap((r) => r.otherCpuPct ?? []);
  return {
    rounds: rounds.length,
    documents: files.length,
    succeeded: files.filter((file) => file.state === "succeeded").length,
    attempts: sum(files.map((file) => file.attempts)),
    documentsPerSecond: round(files.length / (sum(rounds.map((r) => r.batchMs)) / 1000)),
    batchMs: summarize(rounds.map((r) => r.batchMs)),
    settledMs: summarize(rounds.map((r) => r.settledMs)),
    availableMs: summarize(files.map((file) => file.availableMs)),
    reserveMs: summarize(rounds.map((r) => r.reserveMs)),
    uploadMs: summarize(files.map((file) => file.uploadMs)),
    confirmMs: summarize(files.map((file) => file.confirmMs)),
    queueMs: summarize(files.map((file) => file.queueMs)),
    spans: summaries(rounds.map((r) => r.trace.spans)),
    conflictsRetried: counted(rounds.map((r) => r.trace.conflicts)),
    executions: sum(Object.values(counted(rounds.map((r) => r.trace.counts)))),
    cpuMsPerDocument: cpu.length
      ? {
          backend: round(sum(cpu.map((c) => c.backend)) / files.length),
          executor: round(sum(cpu.map((c) => c.executor)) / files.length),
        }
      : null,
    otherCpuPct: other.length ? summarize(other) : null,
  };
}

/** O agregado publicável: sem XML, IDs nem caminhos da máquina. */
export function aggregate(run: BenchRun) {
  const { stages, coldProcesses, loads, reprojections, coldStarts, failures, ...head } = run;
  const byLoad = LOADS.flatMap(({ id }) =>
    VARIANTS.map((variant) => ({
      name: `${id}/${variant}`,
      rounds: loads.filter((r) => r.load === id && r.variant === variant),
    })),
  );
  return {
    ...head,
    failures: failures.map((failure) => failure.round),
    /** `total` é `processNfe`; as etapas são chamadas de referência, medidas fora dele. */
    processNfe: Object.fromEntries(
      Object.entries(stages).map(([items, { total, spans, ...rest }]) => [
        items,
        { ...rest, ...summaries([{ total, ...spans }]) },
      ]),
    ),
    coldProcess: summaries(
      coldProcesses.map((one) =>
        Object.fromEntries(Object.entries(one).map(([name, ms]) => [name, [ms]])),
      ),
    ),
    loads: Object.fromEntries(
      byLoad.filter(({ rounds }) => rounds.length).map((l) => [l.name, loadSummary(l.rounds)]),
    ),
    coldStart: coldStarts.length ? loadSummary(coldStarts) : null,
    reprojection: Object.fromEntries(
      LOADS.map(({ id }) => ({ id, rows: reprojections.filter((r) => r.load === id) }))
        .filter(({ rows }) => rows.length)
        .map(({ id, rows }) => [id, summaries(rows.map(({ ms, spans }) => ({ ms, ...spans })))]),
    ),
  };
}

/**
 * Julga a candidata pelos critérios de `protocol.ts`, com duas execuções de cada lado na ordem
 * base, candidata, candidata, base. A distância entre as duas da base é o ruído: um ganho menor
 * que ele não conta.
 */
export function compare(base: readonly BenchRun[], candidate: readonly BenchRun[]) {
  const runs = [...base, ...candidate];
  const problems = runs.flatMap((run) => run.failures.map(({ round }) => `Falhou: ${round}.`));
  const differ = (side: readonly BenchRun[], read: (run: BenchRun) => unknown) =>
    new Set(side.map((run) => JSON.stringify(read(run)))).size > 1;
  const order = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  if (order.some((run, i) => i > 0 && run.startedAt <= order[i - 1]!.finishedAt))
    problems.push("Há execução repetida ou sobreposta a outra.");
  if (
    base.length !== 2 ||
    candidate.length !== 2 ||
    order.map((run) => base.includes(run)).join() !== "true,false,false,true"
  )
    problems.push("São quatro execuções, na ordem base, candidata, candidata, base.");
  if (runs.some((run) => run.quick)) problems.push("Execução --quick não serve de comparação.");
  if (runs.some((run) => run.revision.dirty)) problems.push("Há execução com alterações locais.");
  if ([base, candidate].some((side) => differ(side, (run) => run.revision.sha)))
    problems.push("As execuções de um mesmo lado têm revisões diferentes.");
  if (differ(runs, (run) => run.environment)) problems.push("Os ambientes diferem.");
  if (differ(runs, (run) => [run.version, run.protocol])) problems.push("Os protocolos diferem.");

  const check = (metric: string, from: number, to: number, limitPct: number) => {
    const changePct = round((to / from - 1) * 100);
    return {
      metric,
      base: round(from),
      candidate: round(to),
      changePct,
      limitPct,
      ok: changePct <= limitPct,
    };
  };
  const select = (run: BenchRun, load: LoadId, variant: Variant) =>
    run.loads.filter((r) => r.load === load && r.variant === variant);
  const batchP50 = (rounds: readonly LoadResult[]) =>
    percentile(
      rounds.map((r) => r.batchMs),
      50,
    );
  const available = (rounds: readonly LoadResult[], p: number) =>
    percentile(
      rounds.flatMap((r) => r.files.map((file) => file.availableMs)),
      p,
    );
  const gains: ReturnType<typeof check>[] = [],
    guards: ReturnType<typeof check>[] = [];
  for (const { id, files, rounds } of LOADS)
    for (const variant of VARIANTS) {
      const complete = (run: BenchRun) => {
        const done = select(run, id, variant);
        return done.length === rounds && done.every((r) => r.files.length === files);
      };
      if (!runs.every(complete)) {
        problems.push(`A carga ${id}/${variant} está incompleta numa execução.`);
        continue;
      }
      const before = base.flatMap((run) => select(run, id, variant)),
        after = candidate.flatMap((run) => select(run, id, variant));
      if (variant === "unique") {
        const medians = base.map((run) => batchP50(select(run, id, variant)));
        const noisePct = ((Math.max(...medians) - Math.min(...medians)) / batchP50(before)) * 100;
        const limit = -round(Math.max(CRITERIA.minGainPct, noisePct));
        gains.push(check(`${id}/${variant} batchMs p50`, batchP50(before), batchP50(after), limit));
      }
      const guard = (p: number, limit: number) =>
        guards.push(
          check(
            `${id}/${variant} availableMs p${p}`,
            available(before, p),
            available(after, p),
            limit,
          ),
        );
      guard(50, CRITERIA.maxP50IncreasePct);
      if (id === P95_LOAD) guard(95, CRITERIA.maxP95IncreasePct);
    }
  for (const [metric, read] of [
    ["pico do backend, MiB", (run: BenchRun) => run.peakMiB?.backend],
    ["pico do executor Node, MiB", (run: BenchRun) => run.peakMiB?.executor],
    ["pico de processNfe com 990 itens, MiB", (run: BenchRun) => run.stages["990"]?.peakRssMiB],
  ] as const) {
    const [from, to] = [base, candidate].map((side) =>
      side.map(read).filter((v) => v !== undefined),
    );
    if (from!.length + to!.length < runs.length) problems.push(`Falta medida: ${metric}.`);
    else
      guards.push(
        check(metric, Math.max(...from!), Math.max(...to!), CRITERIA.maxMemoryIncreasePct),
      );
  }
  const verdict = problems.length
    ? "invalid"
    : guards.some((guard) => !guard.ok)
      ? "regression"
      : gains.some((gain) => gain.ok)
        ? "gain"
        : "no-relevant-gain";
  return { verdict, problems, criteria: CRITERIA, gains, guards };
}
