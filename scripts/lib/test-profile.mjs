import { relative } from "node:path";
import { projectsFor, testProjects, vitestProjects } from "./test-projects.mjs";

/**
 * Perfil de desempenho da suíte de testes (`bun run test:profile`): resume
 * tempos por área, arquivos mais lentos, testes individuais mais lentos e
 * compara duas medições salvas (`--save` / `--compare`).
 */

const areaNames = new Set(testProjects.map(({ name }) => name));

export const usage = `Uso: bun run test:profile [área ...] [--top N] [--save <arquivo>] [--compare <arquivo>] [--from <arquivo>] [--json]

Mede os tempos reais dos testes sem cache, aponta os arquivos e testes mais
lentos e compara com uma medição salva antes de uma otimização.

  área               Uma ou mais áreas (${[...areaNames].join(", ")}); sem argumento roda a suíte inteira.
  --top <N>          Quantos arquivos e testes mostrar (padrão 15).
  --save <arquivo>   Grava o resumo em JSON para comparar depois.
  --compare <arq>    Compara esta medição com um JSON gravado por --save.
  --from <arquivo>   Lê um relatório JSON do Vitest (ou um JSON de --save) sem reexecutar testes.
  --json             Imprime o resultado em JSON.
  --help             Mostra esta ajuda.`;

const nextValue = (argv, index, flag) => {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) throw new Error(`${flag} exige um valor`);
  return value;
};

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = {
    areas: [],
    top: 15,
    save: null,
    compare: null,
    from: null,
    json: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--top") {
      const raw = nextValue(argv, index++, "--top");
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1)
        throw new Error(`--top exige um inteiro positivo (recebido: ${raw})`);
      options.top = parsed;
    } else if (arg.startsWith("--top=")) {
      const raw = arg.slice("--top=".length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1)
        throw new Error(`--top exige um inteiro positivo (recebido: ${raw})`);
      options.top = parsed;
    } else if (arg === "--save") options.save = nextValue(argv, index++, "--save");
    else if (arg.startsWith("--save=")) {
      options.save = arg.slice("--save=".length);
      if (!options.save) throw new Error("--save exige um valor");
    } else if (arg === "--compare") options.compare = nextValue(argv, index++, "--compare");
    else if (arg.startsWith("--compare=")) {
      options.compare = arg.slice("--compare=".length);
      if (!options.compare) throw new Error("--compare exige um valor");
    } else if (arg === "--from") options.from = nextValue(argv, index++, "--from");
    else if (arg.startsWith("--from=")) {
      options.from = arg.slice("--from=".length);
      if (!options.from) throw new Error("--from exige um valor");
    } else if (arg.startsWith("-")) throw new Error(`Argumento desconhecido: ${arg}`);
    else if (areaNames.has(arg)) {
      if (!options.areas.includes(arg)) options.areas.push(arg);
    } else throw new Error(`Área desconhecida: ${arg} (use: ${[...areaNames].join(", ")})`);
  }
  return options;
}

/** @param {number} ms */
export function formatDuration(ms) {
  if (!Number.isFinite(ms)) return "—";
  const sign = ms < 0 ? "-" : "";
  const abs = Math.abs(ms);
  if (abs < 1000) return `${sign}${Math.round(abs)} ms`;
  if (abs < 60_000) return `${sign}${(abs / 1000).toFixed(2)} s`;
  const tenths = Math.round(abs / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = ((tenths % 600) / 10).toFixed(1).padStart(4, "0");
  return `${sign}${minutes}m ${seconds}s`;
}

/** Conjunto de arquivos isolados em todos os projetos `shared`. */
export function isolatedFileSet(projects = vitestProjects()) {
  const set = new Set();
  for (const project of projects)
    if (project.isolate && project.name.endsWith("-isolated"))
      for (const file of project.include ?? []) set.add(file);
  return set;
}

/**
 * Resume um relatório JSON do Vitest em métricas por área, por arquivo e por
 * teste individual.
 * @param {any} raw
 * @param {string} root
 * @param {{ wallMs?: number | null, areas?: string[], isolated?: Set<string> }} [context]
 */
export function summarizeVitestReport(raw, root, context = {}) {
  if (raw?.schemaVersion === 1 && Array.isArray(raw.files)) return raw;
  const isolated = context.isolated ?? isolatedFileSet();
  const files = [];
  const slowestTests = [];
  /** @type {Record<string, { files: number, tests: number, failed: number, sumMs: number }>} */
  const areas = {};
  let minStart = Number.isFinite(raw?.startTime) ? raw.startTime : Infinity;
  let maxEnd = -Infinity;
  let totalTests = 0;
  let failedTests = 0;

  for (const result of raw?.testResults ?? []) {
    const file = relative(root, result.name).replaceAll("\\", "/");
    const owners = projectsFor(file);
    const area = owners.length === 1 ? owners[0].name : "other";
    const start = Number.isFinite(result.startTime) ? result.startTime : null;
    const end = Number.isFinite(result.endTime) ? result.endTime : null;
    const durationMs = start !== null && end !== null && end >= start ? Math.round(end - start) : 0;
    if (start !== null && start < minStart) minStart = start;
    if (end !== null && end > maxEnd) maxEnd = end;

    const assertions = result.assertionResults ?? [];
    let failed = 0;
    for (const assertion of assertions) {
      totalTests++;
      if (assertion.status === "failed") {
        failed++;
        failedTests++;
      }
      if (typeof assertion.duration === "number" && Number.isFinite(assertion.duration)) {
        slowestTests.push({
          area,
          file,
          name: assertion.fullName || assertion.title || "(sem nome)",
          durationMs: Math.round(assertion.duration),
        });
      }
    }

    files.push({
      area,
      file,
      durationMs,
      tests: assertions.length,
      failed,
      isolated: isolated.has(file),
    });
    areas[area] ??= { files: 0, tests: 0, failed: 0, sumMs: 0 };
    areas[area].files++;
    areas[area].tests += assertions.length;
    areas[area].failed += failed;
    areas[area].sumMs += durationMs;
  }

  files.sort((a, b) => b.durationMs - a.durationMs || a.file.localeCompare(b.file));
  slowestTests.sort((a, b) => b.durationMs - a.durationMs || a.file.localeCompare(b.file));

  const inferredWall =
    Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd >= minStart
      ? Math.round(maxEnd - minStart)
      : 0;
  const totalDurationMs =
    typeof context.wallMs === "number" && Number.isFinite(context.wallMs) && context.wallMs >= 0
      ? Math.round(context.wallMs)
      : inferredWall;
  const sumFilesMs = files.reduce((sum, item) => sum + item.durationMs, 0);

  return {
    schemaVersion: 1,
    success: raw?.success === true && failedTests === 0,
    scope: context.areas?.length ? [...context.areas] : ["all"],
    totalDurationMs,
    sumFilesMs,
    totalFiles: files.length,
    totalTests,
    failedTests,
    areas,
    files,
    slowestTests: slowestTests.slice(0, 50),
  };
}

/**
 * Compara um perfil anterior (`baseline`) com o atual (`current`).
 * @param {ReturnType<typeof summarizeVitestReport>} baseline
 * @param {ReturnType<typeof summarizeVitestReport>} current
 * @param {{ top?: number }} [options]
 */
export function compareProfiles(baseline, current, options = {}) {
  const top = options.top ?? 10;
  const pct = (before, after) => (before > 0 ? ((after - before) / before) * 100 : null);
  const beforeFiles = new Map((baseline.files ?? []).map((item) => [item.file, item]));
  const diffs = [];
  for (const item of current.files ?? []) {
    const previous = beforeFiles.get(item.file);
    if (!previous) continue;
    const deltaMs = item.durationMs - previous.durationMs;
    diffs.push({
      area: item.area,
      file: item.file,
      beforeMs: previous.durationMs,
      afterMs: item.durationMs,
      deltaMs,
      deltaPct: pct(previous.durationMs, item.durationMs),
    });
  }
  const regressions = diffs
    .filter((item) => item.deltaMs > 0)
    .sort((a, b) => b.deltaMs - a.deltaMs)
    .slice(0, top);
  const improvements = diffs
    .filter((item) => item.deltaMs < 0)
    .sort((a, b) => a.deltaMs - b.deltaMs)
    .slice(0, top);

  const areaNamesAll = new Set([
    ...Object.keys(baseline.areas ?? {}),
    ...Object.keys(current.areas ?? {}),
  ]);
  const areas = {};
  for (const name of [...areaNamesAll].sort()) {
    const beforeMs = baseline.areas?.[name]?.sumMs ?? 0;
    const afterMs = current.areas?.[name]?.sumMs ?? 0;
    areas[name] = {
      beforeMs,
      afterMs,
      deltaMs: afterMs - beforeMs,
      deltaPct: pct(beforeMs, afterMs),
    };
  }

  return {
    totalBeforeMs: baseline.totalDurationMs,
    totalAfterMs: current.totalDurationMs,
    totalDeltaMs: current.totalDurationMs - baseline.totalDurationMs,
    totalDeltaPct: pct(baseline.totalDurationMs, current.totalDurationMs),
    sumBeforeMs: baseline.sumFilesMs,
    sumAfterMs: current.sumFilesMs,
    sumDeltaMs: current.sumFilesMs - baseline.sumFilesMs,
    sumDeltaPct: pct(baseline.sumFilesMs, current.sumFilesMs),
    areas,
    regressions,
    improvements,
  };
}

const formatDelta = (deltaMs, deltaPct) => {
  const sign = deltaMs > 0 ? "+" : "";
  const pctText = deltaPct === null ? "" : ` (${deltaPct > 0 ? "+" : ""}${deltaPct.toFixed(1)}%)`;
  return `${sign}${formatDuration(deltaMs)}${pctText}`;
};

/**
 * Formata o perfil de desempenho para o terminal em pt-BR.
 * @param {ReturnType<typeof summarizeVitestReport>} profile
 * @param {{ top?: number, comparison?: ReturnType<typeof compareProfiles> | null }} [options]
 */
export function formatProfileReport(profile, options = {}) {
  const top = options.top ?? 15;
  const lines = [
    `Perfil de testes (${profile.scope.join(", ")}): ${profile.totalFiles} arquivos, ${profile.totalTests} testes${profile.failedTests ? `, ${profile.failedTests} falharam` : ""}`,
    `  Tempo real: ${formatDuration(profile.totalDurationMs)} | Soma dos arquivos: ${formatDuration(profile.sumFilesMs)}`,
  ];

  const sortedAreas = Object.entries(profile.areas).sort((a, b) => b[1].sumMs - a[1].sumMs);
  if (sortedAreas.length) {
    lines.push("", "Áreas (soma do tempo por arquivo):");
    for (const [name, info] of sortedAreas) {
      const share =
        profile.sumFilesMs > 0 ? ((info.sumMs / profile.sumFilesMs) * 100).toFixed(1) : "0.0";
      lines.push(
        `  ${name.padEnd(16)} ${formatDuration(info.sumMs).padStart(10)} (${share.padStart(5)}%)  ${String(info.files).padStart(3)} arquivos  ${String(info.tests).padStart(4)} testes`,
      );
    }
  }

  if (profile.files.length) {
    lines.push("", `Top ${Math.min(top, profile.files.length)} arquivos mais lentos:`);
    for (const item of profile.files.slice(0, top)) {
      const share =
        profile.sumFilesMs > 0 ? ((item.durationMs / profile.sumFilesMs) * 100).toFixed(1) : "0.0";
      const tag = item.isolated ? " [isolado]" : "";
      lines.push(
        `  ${formatDuration(item.durationMs).padStart(10)} (${share.padStart(5)}%)  [${item.area}] ${item.file} (${item.tests}t)${tag}`,
      );
    }
  }

  if (profile.slowestTests.length) {
    const shown = profile.slowestTests.slice(0, Math.min(top, 10));
    lines.push("", `Top ${shown.length} testes individuais mais lentos:`);
    for (const item of shown)
      lines.push(`  ${formatDuration(item.durationMs).padStart(10)}  ${item.file} > ${item.name}`);
  }

  const comparison = options.comparison;
  if (comparison) {
    lines.push(
      "",
      "Comparação com a base:",
      `  Tempo real:        ${formatDuration(comparison.totalBeforeMs)} → ${formatDuration(comparison.totalAfterMs)}  ${formatDelta(comparison.totalDeltaMs, comparison.totalDeltaPct)}`,
      `  Soma dos arquivos: ${formatDuration(comparison.sumBeforeMs)} → ${formatDuration(comparison.sumAfterMs)}  ${formatDelta(comparison.sumDeltaMs, comparison.sumDeltaPct)}`,
    );
    if (comparison.improvements.length) {
      lines.push("", "Maiores ganhos:");
      for (const item of comparison.improvements.slice(0, 8))
        lines.push(
          `  ${formatDelta(item.deltaMs, item.deltaPct).padStart(22)}  ${formatDuration(item.beforeMs)} → ${formatDuration(item.afterMs)}  ${item.file}`,
        );
    }
    if (comparison.regressions.length) {
      lines.push("", "Maiores regressões:");
      for (const item of comparison.regressions.slice(0, 8))
        lines.push(
          `  ${formatDelta(item.deltaMs, item.deltaPct).padStart(22)}  ${formatDuration(item.beforeMs)} → ${formatDuration(item.afterMs)}  ${item.file}`,
        );
    }
  }

  return lines.join("\n");
}
