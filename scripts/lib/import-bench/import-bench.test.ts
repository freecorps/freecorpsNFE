import { describe, expect, it } from "vite-plus/test";
import type { LoadResult } from "./convex";
import { LOADS, VARIANTS } from "./protocol";
import { compare, type BenchRun } from "./report";
import { summarize } from "./stats";
import { trace, type LogEntry } from "./trace";

const entry = (
  executionId: string,
  identifier: string,
  fromMs: number,
  ms: number,
  rest: Partial<LogEntry> = {},
): LogEntry => ({
  kind: "Completion",
  identifier,
  componentPath: null,
  executionId,
  parentExecutionId: null,
  executionTimestamp: fromMs / 1000,
  executionTime: ms / 1000,
  error: null,
  occInfo: null,
  ...rest,
});

describe("trace", () => {
  it("mede o trabalho da action entre duas chamadas e soma as repetições por conflito", () => {
    const child = { parentExecutionId: "w" };
    const result = trace([
      entry("w", "importWorker:execute", 1000, 200),
      entry("l", "importProcessing:load", 1010, 20, child),
      entry("s1", "importProcessing:stage", 1080, 30, { ...child, occInfo: {} }),
      entry("s2", "importProcessing:stage", 1110, 40, child),
      entry("r", "operations:recoverOne", 60_000, 5),
    ]);
    const { spans } = result;
    expect(spans["worker.start"]![0]).toBeCloseTo(10);
    expect(spans["worker.readAndProcess"]![0]).toBeCloseTo(50);
    expect(spans["worker.stage"]![0]).toBeCloseTo(70);
    expect(result.conflicts).toEqual({ "importProcessing:stage": 1 });
    expect(result.counts["importProcessing:stage"]).toBe(1);
    // O vigia agendado não estica a carga.
    expect(result.lastEnd).toBeCloseTo(1200);
  });
});

it("resume pelo posto mais próximo e só publica p99 com 100 amostras", () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);
  expect(summarize(samples)).toMatchObject({ n: 100, p50: 50, p95: 95, p99: 99, max: 100 });
  expect(summarize(samples.slice(1)).p99).toBeNull();
});

describe("compare", () => {
  type Change = { batchMs?: number; availableMs?: number; backend?: number; failures?: string[] };
  const run = (sha: string, change: Change = {}): BenchRun => ({
    version: 1,
    quick: false,
    revision: { sha, dirty: false },
    environment: { os: "teste" },
    protocol: {},
    startedAt: "",
    finishedAt: "",
    stages: {
      990: { bytes: 1, importMs: 1, total: [1], spans: {}, cpuMsPerDocument: 1, peakRssMiB: 100 },
    },
    coldProcesses: [],
    loads: LOADS.flatMap(({ id }) =>
      VARIANTS.map((variant): LoadResult => ({
        load: id,
        variant,
        startedAt: "",
        reserveMs: 1,
        batchMs: change.batchMs ?? 1000,
        settledMs: 1,
        files: [
          {
            uploadMs: 1,
            confirmMs: 1,
            queueMs: 1,
            availableMs: change.availableMs ?? 500,
            attempts: 1,
            state: "succeeded",
            code: "IMPORTED",
          },
        ],
        trace: { spans: {}, errors: {}, conflicts: {}, counts: {} },
        cpuMs: null,
        otherCpuPct: null,
      })),
    ),
    reprojections: [],
    coldStarts: [],
    peakMiB: { backend: change.backend ?? 1000, executor: 300 },
    failures: change.failures ?? [],
  });
  const base = [run("a"), run("a")];
  const verdict = (change: Change, from = base) =>
    compare(from, [run("b", change), run("b", change)]).verdict;

  it("separa ganho, ganho irrelevante e regressão de p95 ou memória", () => {
    expect(verdict({})).toBe("no-relevant-gain");
    expect(verdict({ batchMs: 500 })).toBe("gain");
    expect(verdict({ batchMs: 990 })).toBe("no-relevant-gain");
    expect(verdict({ batchMs: 500, availableMs: 1000 })).toBe("regression");
    expect(verdict({ batchMs: 500, backend: 2000 })).toBe("regression");
  });

  it("não aceita ganho menor que a distância entre as duas bases", () => {
    const noisy = [run("a", { batchMs: 1000 }), run("a", { batchMs: 2000 })];
    expect(verdict({ batchMs: 700 }, noisy)).toBe("no-relevant-gain");
  });

  it("invalida a comparação com falha ou com uma execução só", () => {
    expect(verdict({ batchMs: 500, failures: ["1x20 volta 1: erro"] })).toBe("invalid");
    expect(compare([run("a")], [run("b"), run("b")]).verdict).toBe("invalid");
  });
});
