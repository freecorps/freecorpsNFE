import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { isProjectRepository } from "./repository.mjs";
import { subprocessEnvironment } from "./subprocess-environment.mjs";
import { projectsFor, reportSuites, suiteFor, testProjects } from "./test-projects.mjs";

const SHA = /^[a-f0-9]{40}$/;
const SAFE_TEST_PATH = /^[a-zA-Z0-9_./-]+$/;
const MAX_SLOWEST_FILES = 5;
const VALIDATION_WORKFLOW = ".github/workflows/deploy-validation.yml@refs/heads/main";

/**
 * Workers padrão de uma área em `ci.mjs test-area` quando `VITEST_MAX_WORKERS`
 * não foi definido. No grafo `validate`, até 4 tarefas rodam lado a lado: dar 3
 * workers a cada área num runner de 4 vCPUs gera 12+ threads disputando 4
 * núcleos. Áreas pequenas ou de navegador ficam com 1 worker; as demais usam 2
 * até 4 vCPUs e 3 em máquinas maiores.
 * @param {string} area
 * @param {Record<string, string | undefined>} [env]
 * @param {number} [cpus]
 */
export function areaWorkers(area, env = {}, cpus = availableParallelism()) {
  const configured = env.VITEST_MAX_WORKERS?.trim();
  if (configured) return configured;
  if (area === "console-browser" || area === "repository") return "1";
  // `platform` é o caminho crítico do grafo e termina por último no runner:
  // manter 3 workers aproveita os núcleos livres na cauda sem disputar no início.
  if (area === "platform") return "3";
  return cpus <= 4 ? "2" : "3";
}
export function revision(env, event, checkedSha) {
  if (!SHA.test(checkedSha) || (env.GITHUB_SHA && checkedSha !== env.GITHUB_SHA))
    throw new Error("Checkout differs from the workflow SHA");
  const headSha = event.pull_request?.head?.sha ?? checkedSha;
  const baseSha = event.pull_request?.base?.sha ?? null;
  if (!SHA.test(headSha) || (baseSha !== null && !SHA.test(baseSha)))
    throw new Error("Invalid revision metadata");
  return {
    checkedSha,
    headSha,
    baseSha,
    kind: env.GITHUB_EVENT_NAME === "pull_request" ? "pr-merge" : "commit",
    draft: event.pull_request?.draft === true,
  };
}

// Onde o Playwright procura o Chromium da área console-browser, quando não é o padrão.
const browserPaths = ["PLAYWRIGHT_BROWSERS_PATH", "XDG_CACHE_HOME"];

export function testEnvironment(env) {
  return {
    ...subprocessEnvironment(env),
    ...Object.fromEntries(
      browserPaths.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]),
    ),
  };
}

export function sanitizeReport(raw, root, metadata, exitCode) {
  const suites = Object.fromEntries(
    reportSuites.map((name) => [name, { files: 0, passed: 0, failed: 0, pending: 0 }]),
  );
  for (const result of raw.testResults ?? []) {
    const file = relative(root, result.name).replaceAll("\\", "/");
    if (!/^[a-zA-Z0-9_./-]+$/.test(file) || file.startsWith("../"))
      throw new Error("Report contains an unexpected test path");
    const suite = suites[suiteFor(file)];
    suite.files++;
    for (const test of result.assertionResults ?? []) {
      if (test.status === "passed") suite.passed++;
      else if (test.status === "failed") suite.failed++;
      else suite.pending++;
    }
  }
  return {
    schemaVersion: 1,
    revision: metadata,
    result: exitCode === 0 && raw.success === true ? "passed" : "failed",
    suites,
  };
}

/**
 * Testes pendentes (pulados ou `todo`) que cada área aceita no CI, com o motivo.
 * Área fora da lista aceita zero. Acima do teto a área reprova: um `skipIf` ou
 * `runIf` novo não aprova em silêncio, como os testes de cifra sem o age
 * (issue #109). O teto vale só com `CI=true`, no runner Linux; numa máquina
 * Windows ou sem o age, outros testes ficam pendentes de propósito.
 * @type {Record<string, { max: number, reason: string }>}
 */
export const pendingBudget = {
  tooling: {
    max: 3,
    reason:
      "Provas só do Windows: scripts/proofs/private-run-state.test.ts (1) e scripts/worktree/worktree-replace-file.test.ts (2)",
  },
  repository: {
    max: 2,
    reason:
      "scripts/public-copy/public-tree.test.ts lê a denylist e as edições restritas do repositório privado, ausentes na cópia pública (2)",
  },
};

/** O número de pendentes cabe no teto da área, ou o teto não vale fora do CI. */
export const withinPendingBudget = (area, pending, env = {}) =>
  env.CI !== "true" || pending <= (pendingBudget[area]?.max ?? 0);

const counts = () => ({ files: 0, passed: 0, failed: 0, pending: 0 });
const tally = (target, assertions = []) => {
  target.files++;
  for (const test of assertions) {
    if (test.status === "passed") target.passed++;
    else if (test.status === "failed") target.failed++;
    else target.pending++;
  }
};

const nonNegativeMs = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

const sanitizeSlowest = (value) => {
  if (!Array.isArray(value)) return [];
  const entries = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    if (
      typeof item.file !== "string" ||
      !SAFE_TEST_PATH.test(item.file) ||
      item.file.startsWith("../")
    )
      continue;
    const durationMs = nonNegativeMs(item.durationMs);
    const tests = nonNegativeMs(item.tests);
    if (durationMs === null || tests === null) continue;
    entries.push({ file: item.file, durationMs, tests });
    if (entries.length >= MAX_SLOWEST_FILES) break;
  }
  return entries;
};

/**
 * Recibo de uma área de testes (`ci.mjs test-area`): contagens, duração e os
 * arquivos mais lentos (só caminhos validados e números), sem a revisão nem
 * títulos de teste. A tarefa `ci:test:<área>` o guarda no cache do Vite Task,
 * que só o repete quando nada do que a execução leu mudou; por isso o recibo
 * não pode ler `revision.json`, que muda a cada commit. `ranOn` diz em que run
 * do GitHub os testes rodaram de fato (nulo fora do Actions), para o resumo
 * distinguir uma execução de uma repetição.
 */
export function areaReceipt(raw, root, area, exitCode, env = {}) {
  const totals = counts();
  const fileDurations = [];
  let minStart = Number.isFinite(raw?.startTime) ? raw.startTime : Infinity;
  let maxEnd = -Infinity;
  for (const result of raw.testResults ?? []) {
    const file = relative(root, result.name).replaceAll("\\", "/");
    if (!SAFE_TEST_PATH.test(file) || file.startsWith("../"))
      throw new Error("Report contains an unexpected test path");
    const owners = projectsFor(file);
    if (owners.length !== 1 || owners[0].name !== area)
      throw new Error("Report contains a test outside the area");
    tally(totals, result.assertionResults);
    if (
      Number.isFinite(result.startTime) &&
      Number.isFinite(result.endTime) &&
      result.endTime >= result.startTime
    ) {
      if (result.startTime < minStart) minStart = result.startTime;
      if (result.endTime > maxEnd) maxEnd = result.endTime;
      fileDurations.push({
        file,
        durationMs: Math.round(result.endTime - result.startTime),
        tests: (result.assertionResults ?? []).length,
      });
    }
  }
  const durationMs =
    Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd >= minStart
      ? Math.round(maxEnd - minStart)
      : null;
  const slowest = fileDurations
    .sort((a, b) => b.durationMs - a.durationMs || a.file.localeCompare(b.file))
    .slice(0, MAX_SLOWEST_FILES);
  return {
    schemaVersion: 1,
    area,
    // Uma área que não rodou nenhum arquivo, ou que pulou mais testes do que o
    // teto dela no CI, reprova aqui, antes de o Vite Task guardar o recibo.
    result:
      exitCode === 0 &&
      raw.success === true &&
      totals.failed === 0 &&
      totals.files > 0 &&
      withinPendingBudget(area, totals.pending, env)
        ? "passed"
        : "failed",
    ...totals,
    ...(durationMs !== null ? { durationMs } : {}),
    ...(slowest.length ? { slowest } : {}),
    ranOn: SHA.test(env.GITHUB_SHA ?? "")
      ? { sha: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID ?? null }
      : null,
  };
}

/** `ranOn` de um recibo, só no formato que `areaReceipt` grava; qualquer outro vira nulo. */
const ranOn = (value) =>
  value && typeof value === "object" && SHA.test(value.sha ?? "")
    ? { sha: value.sha, runId: typeof value.runId === "string" ? value.runId : null }
    : null;

/**
 * Áreas que já gravaram recibo neste checkout, aprovado ou reprovado, na ordem
 * de `testProjects`. `files` é a listagem de `.ci-results/tests`. O Vite Task
 * encerra com 137 as tarefas ainda em execução quando uma falha, e uma área
 * encerrada assim não deixa recibo (`ci.mjs test-area` apaga o antigo antes de
 * rodar): ela é a que falta, não uma das concluídas.
 * @param {string[]} files
 */
export function receiptAreas(files) {
  return testProjects.map(({ name }) => name).filter((name) => files.includes(`${name}.json`));
}

/**
 * `tests.json` do grafo: junta os recibos das áreas sob a revisão do checkout.
 * Passa só se toda área de `testProjects` tem recibo aprovado que contou
 * exatamente os arquivos que ela tem agora (`expectedFiles`) e, com `CI=true`,
 * não passou do teto de pendentes (`pendingBudget`). Área ausente, reprovada,
 * de outro esquema, com outra contagem ou acima do teto reprova o conjunto. Um
 * recibo repetido do cache vale porque o Vite Task só o restaura para as
 * mesmas entradas e nunca guarda uma execução que falhou.
 *
 * Uma área de `skipped` (o modo `affected` do job Validate) fica como
 * `skipped`, sem recibo e sem reprovar o conjunto, e o relatório lista as
 * puladas: `approvedTests` nunca aprova um checkout com área pulada.
 * @param {Record<string, unknown>} metadata revision.json
 * @param {Record<string, any>} receipts recibo por área, ou ausente
 * @param {Record<string, number>} expectedFiles arquivos de teste por área
 * @param {Record<string, string | undefined>} [env] ambiente; `CI` liga o teto de pendentes
 * @param {string[]} [skipped] áreas que o grafo não executou
 */
export function collectTests(metadata, receipts, expectedFiles, env = {}, skipped = []) {
  const unknown = skipped.filter((name) => !testProjects.some((project) => project.name === name));
  if (unknown.length) throw new Error(`Unknown skipped test area: ${unknown.join(", ")}`);
  const suites = Object.fromEntries(reportSuites.map((name) => [name, counts()]));
  /**
   * @type {Record<string, { result: string, files?: number, passed?: number,
   *   failed?: number, pending?: number, durationMs?: number,
   *   slowest?: Array<{ file: string, durationMs: number, tests: number }>,
   *   ranOn?: { sha: string, runId: string | null } | null }>}
   */
  const areas = {};
  let passed = true;
  for (const { name, report } of testProjects) {
    const receipt = receipts[name];
    if (skipped.includes(name)) {
      areas[name] = { result: "skipped" };
      continue;
    }
    if (!receipt) {
      passed = false;
      areas[name] = { result: "missing" };
      continue;
    }
    const pending = Number(receipt.pending) || 0;
    const valid =
      receipt.schemaVersion === 1 &&
      receipt.area === name &&
      receipt.result === "passed" &&
      receipt.failed === 0 &&
      receipt.files > 0 &&
      receipt.files === expectedFiles[name] &&
      withinPendingBudget(name, pending, env);
    if (!valid) passed = false;
    const durationMs = nonNegativeMs(receipt.durationMs);
    const slowest = sanitizeSlowest(receipt.slowest);
    const entry = {
      result: valid ? "passed" : "failed",
      files: Number(receipt.files) || 0,
      passed: Number(receipt.passed) || 0,
      failed: Number(receipt.failed) || 0,
      pending,
      ...(durationMs !== null ? { durationMs } : {}),
      ...(slowest.length ? { slowest } : {}),
      ranOn: ranOn(receipt.ranOn),
    };
    areas[name] = entry;
    for (const key of ["files", "passed", "failed", "pending"]) suites[report][key] += entry[key];
  }
  return {
    schemaVersion: 2,
    revision: metadata,
    result: passed ? "passed" : "failed",
    suites,
    areas,
    ...(skipped.length ? { skipped: [...skipped] } : {}),
  };
}

/**
 * O recibo de testes aprova este checkout: todas as áreas passaram sob a mesma
 * revisão. Uma área pulada não é aprovada.
 */
export function approvedTests(revisionData, report) {
  return (
    report?.schemaVersion === 2 &&
    report.result === "passed" &&
    revisionData?.checkedSha === report.revision?.checkedSha &&
    testProjects.every(({ name }) => report.areas?.[name]?.result === "passed")
  );
}

/**
 * Parágrafo do resumo do job quando o passo `Build, check and test` reprovou
 * (#382). A falha original é a do grafo; o passo que completa as áreas
 * interrompidas só completa o relatório. Sem `tests.json` (`collected` falso),
 * `ci:tests` não juntou os recibos: o passo estourou o prazo dele, parou antes
 * das áreas ou o job foi cancelado, e as áreas sem recibo ficaram sem resultado.
 * @param {Record<string, string | undefined>} env `CI_GRAPH_OUTCOME`, o outcome do passo do grafo
 * @param {boolean} collected `.ci-results/tests.json` existe
 */
export function graphFailureNote(env, collected) {
  if (env.CI_GRAPH_OUTCOME !== "failure") return "";
  let note =
    "A falha original deste job é a do passo `Build, check and test`: o grafo `validate` reprovou, e o resumo do grafo nesse passo diz qual tarefa falhou. O passo `Finish the test areas the failure interrupted` só completa o relatório das áreas de teste.";
  if (!collected)
    note +=
      " Ele não chegou a juntar os recibos: estourou o prazo, parou antes das áreas ou o job foi cancelado. Cada área sem recibo ficou sem resultado.";
  return `\n${note}\n`;
}

export function publicationSha(env, testedSha) {
  if (!SHA.test(testedSha) || testedSha !== env.GITHUB_SHA)
    throw new Error("Publication requires the exact validated commit");
  // Under workflow_call the caller owns event, ref and workflow_ref: only the
  // manual validation workflow on main gets a SHA, never the production push.
  return env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REF === "refs/heads/main" &&
    isProjectRepository(env.GITHUB_REPOSITORY) &&
    env.GITHUB_WORKFLOW_REF === `${env.GITHUB_REPOSITORY}/${VALIDATION_WORKFLOW}`
    ? testedSha
    : "";
}
