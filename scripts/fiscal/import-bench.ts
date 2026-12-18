/**
 * Mede a importação de NF-e até a conclusão, no Convex local do worktree e com notas sintéticas
 * (#924). Sobe o próprio backend: pare o `bun run dev` antes e não rode testes, build ou outro dev
 * enquanto mede. Nada sai da máquina.
 *
 *   bun run bench:import [--output <arquivo.json>]   publica este checkout e mede
 *   bun run bench:import --quick                     duas rodadas por carga, só para conferir
 *   bun run bench:import --profile                   perfil de CPU de processNfe, sem cronometrar
 *   bun run bench:import --compare --base a.json,d.json --candidate b.json,c.json
 *
 * Grava o bruto em .ci-results/import-bench/ e o agregado ao lado, em `<arquivo>.summary.json`.
 * Cargas e critérios: scripts/lib/import-bench/protocol.ts.
 * Saída 0: medido, ou comparação sem regressão; 1: falha, regressão ou comparação inválida;
 * 2: uso inválido.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { startConvex } from "../lib/import-bench/convex";
import { profileByOwner } from "../lib/import-bench/profile";
import {
  COLD_PROCESSES,
  COLD_STARTS,
  CRITERIA,
  LOADS,
  STAGES,
  WARMUP_ROUNDS,
} from "../lib/import-bench/protocol";
import { aggregate, compare, type BenchRun, type StageRun } from "../lib/import-bench/report";
import { ORACLE_OPTIONS, signedNote } from "../lib/nfe-oracle/cases";
import { repoRoot } from "../lib/repo-root.mjs";
import { readLocalConfig } from "../lib/worktree/deployment.mjs";
import { withOperation } from "../lib/worktree/operation.mjs";
import { worktreePaths } from "../lib/worktree/paths.mjs";
import { assertLinkedWorktree } from "../lib/worktree/state.mjs";
import { syncWorktree } from "../lib/worktree/sync.mjs";

const usage = (message: string): never => {
  console.error(
    `${message}\nUso: bun run bench:import [--quick] [--output <arquivo.json>] | --profile | --compare --base <a.json,d.json> --candidate <b.json,c.json>`,
  );
  process.exit(2);
};
const flags = new Set<string>(),
  values = new Map<string, string>();
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (["--quick", "--profile", "--compare"].includes(arg)) flags.add(arg);
  else if (["--output", "--base", "--candidate"].includes(arg))
    values.set(arg, args[++i] ?? usage(`${arg} pede um valor`));
  else usage(`Argumento desconhecido: ${arg}`);
}

if (flags.has("--compare")) {
  const read = (name: string) =>
    (values.get(name) ?? usage(`--compare pede ${name}`))
      .split(",")
      .map((file) => JSON.parse(readFileSync(resolve(file), "utf8")) as BenchRun);
  const result = compare(read("--base"), read("--candidate"));
  console.log(JSON.stringify(result, null, 2));
  process.exit(["gain", "no-relevant-gain"].includes(result.verdict) ? 0 : 1);
}

const quick = flags.has("--quick");
const paths = worktreePaths(repoRoot);
assertLinkedWorktree(paths);
const git = (...command: string[]) =>
  execFileSync("git", command, { cwd: repoRoot, encoding: "utf8" }).trim();
const scratch = mkdtempSync(join(tmpdir(), "fnfe-import-bench-"));
function stage(mode: string, items: number, warmup = 0, samples = 0, node: string[] = []) {
  const file = join(scratch, `nota-${items}.xml`);
  writeFileSync(file, signedNote(1, items));
  return execFileSync(
    paths.nodeExecutable,
    [
      ...node,
      join(repoRoot, "scripts/lib/import-bench/stages.mjs"),
      mode,
      file,
      ORACLE_OPTIONS.evaluatedAt,
      String(warmup),
      String(samples),
    ],
    { encoding: "utf8", cwd: scratch, maxBuffer: 64 * 1024 * 1024 },
  );
}

async function measure(): Promise<BenchRun> {
  assert.ok(readLocalConfig(paths), "Rode bun run worktree:setup primeiro.");
  const revision = { sha: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain") !== "" };
  // Publica este checkout: a medição é da revisão que o recibo cita.
  await syncWorktree(paths);
  const config = readLocalConfig(paths)!;
  const cpu = cpus();
  const convexPackage = readFileSync(
    join(repoRoot, "platform/node_modules/convex/package.json"),
    "utf8",
  );
  const run: BenchRun = {
    version: 1,
    quick,
    revision,
    environment: {
      os: `${process.platform} ${release()}`,
      cpu: cpu[0]!.model.trim(),
      logicalCores: cpu.length,
      memoryGiB: Math.round(totalmem() / 2 ** 30),
      node: execFileSync(paths.nodeExecutable, ["--version"], { encoding: "utf8" }).trim(),
      bun: process.versions.bun!,
      convex: (JSON.parse(convexPackage) as { version: string }).version,
      convexBackend: String(config.backendVersion),
    },
    protocol: { LOADS, STAGES, WARMUP_ROUNDS, COLD_STARTS, COLD_PROCESSES, CRITERIA },
    startedAt: new Date().toISOString(),
    finishedAt: "",
    stages: {},
    coldProcesses: [],
    loads: [],
    reprojections: [],
    coldStarts: [],
    peakMiB: null,
    failures: [],
  };

  for (const { items, warmup, samples } of STAGES) {
    const sizes = quick ? ([5, 10] as const) : ([warmup, samples] as const);
    run.stages[items] = {
      ...(JSON.parse(stage("warm", items, ...sizes)) as Omit<StageRun, "spans">),
      spans: JSON.parse(stage("stages", items, ...sizes)) as StageRun["spans"],
    };
    console.log(`processNfe isolado: ${items} itens`);
  }
  for (let i = 0; i < (quick ? 2 : COLD_PROCESSES); i++)
    run.coldProcesses.push(JSON.parse(stage("cold", 20)) as BenchRun["coldProcesses"][number]);

  // As mesmas notas em toda rodada: a organização nova é que as torna inéditas.
  const notes = Object.fromEntries(
    LOADS.map(({ id, files, items }) => [
      id,
      Array.from({ length: files }, (_, i) => signedNote(1000 + i, items)),
    ]),
  );
  const cnpj = /<emit>\s*<CNPJ>(\d{14})<\/CNPJ>/.exec(notes["1x20"]![0]!.toString("utf8"))![1]!;
  // A rodada que falha fica no recibo e invalida a comparação; não é repetida até passar.
  const attempt = async (name: string, work: () => Promise<void>) => {
    try {
      await work();
      console.log(name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      run.failures.push({ round: name, message });
      console.error(`${name}: ${message}`);
    }
  };
  let convex = await startConvex(paths, config.ports);
  try {
    const round = async ({ id }: (typeof LOADS)[number], keep: boolean) => {
      const scope = await convex.scope(cnpj);
      const unique = await convex.importLoad(scope, id, "unique", notes[id]!);
      const duplicate = await convex.importLoad(scope, id, "duplicate", notes[id]!);
      const reprojection = await convex.reproject(id, duplicate.documents);
      if (!keep) return;
      run.loads.push(unique.result, duplicate.result);
      run.reprojections.push(reprojection);
    };
    for (let i = 1; i <= WARMUP_ROUNDS; i++)
      for (const load of LOADS)
        await attempt(`aquecimento ${load.id} ${i}`, () => round(load, false));
    // Intercala as cargas: uma deriva da máquina atinge todas, não só a última.
    const turns = quick ? 2 : Math.max(...LOADS.map((load) => load.rounds));
    for (let turn = 1; turn <= turns; turn++)
      for (const load of LOADS)
        if (quick || turn % (turns / load.rounds) === 0)
          await attempt(`${load.id} volta ${turn}/${turns}`, () => round(load, true));
    const peaks = convex.processes();
    run.peakMiB = peaks && { backend: peaks.backend.peakMiB, executor: peaks.executor.peakMiB };
    for (let i = 1; i <= (quick ? 1 : COLD_STARTS); i++) {
      await convex.stop();
      convex = await startConvex(paths, config.ports);
      await attempt(`partida fria ${i}`, async () => {
        const scope = await convex.scope(cnpj);
        const { result } = await convex.importLoad(scope, "1x20", "unique", notes["1x20"]!);
        run.coldStarts.push(result);
      });
    }
  } finally {
    await convex.stop();
  }
  run.finishedAt = new Date().toISOString();
  return run;
}

try {
  if (flags.has("--profile")) {
    execFileSync(process.execPath, ["run", "packages:build"], { cwd: repoRoot, stdio: "ignore" });
    const profiles: Record<string, Record<string, number>> = {};
    for (const { items, warmup, samples } of STAGES.filter(
      (s) => s.items === 20 || s.items === 990,
    )) {
      const name = `${items}.cpuprofile`;
      stage("profile", items, warmup, samples, ["--cpu-prof", `--cpu-prof-name=${name}`]);
      profiles[items] = profileByOwner(readFileSync(join(scratch, name), "utf8"));
    }
    console.log(JSON.stringify({ revision: git("rev-parse", "HEAD"), profiles }, null, 2));
  } else {
    const run = await withOperation(paths, "sync", measure);
    const name = `${run.revision.sha.slice(0, 8)}-${run.startedAt.replace(/\D/g, "").slice(0, 14)}`;
    const output = resolve(
      values.get("--output") ?? join(repoRoot, `.ci-results/import-bench/${name}.json`),
    );
    const summary = output.replace(/(\.json)?$/, ".summary.json");
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, JSON.stringify(run) + "\n");
    writeFileSync(summary, JSON.stringify(aggregate(run), null, 2) + "\n");
    console.log(`Bruto: ${output}\nAgregado: ${summary}\nFalhas: ${run.failures.length}`);
    if (run.failures.length) process.exitCode = 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
