// Uma passagem pelo roteiro detecta mudanças de navegação sem impor um limite de desempenho.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dev } from "../../../scripts/lib/worktree/session.mjs";

const controller = new AbortController();
const output = ".browser-results/navigation-bench/result.json";
let benchmark;
await dev({
  signal: controller.signal,
  onReady() {
    benchmark = Bun.spawn(["node", "apps/console/e2e/navigation-bench.mjs"], {
      env: {
        ...process.env,
        BENCH_PROFILES: "0",
        BENCH_RUNS: "1",
        BENCH_WARMUP: "0",
        BENCH_OUTPUT: output,
      },
      stdout: "inherit",
      stderr: "inherit",
    });
    benchmark.exited.then(() => controller.abort());
  },
});
assert.equal(await benchmark.exited, 0, "O benchmark não terminou");
const { profiles } = JSON.parse(readFileSync(output, "utf8"));
for (const [step, sample] of Object.entries(profiles[0].summary)) {
  assert.equal(sample.failures, 0, `Falha de navegação em ${step}`);
}
