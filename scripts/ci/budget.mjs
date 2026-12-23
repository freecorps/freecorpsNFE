// Orçamento de bundle e benchmarks (budget.json; docs/desenvolvimento/ci.md,
// Orçamento de bundle e benchmarks). Regras em scripts/lib/budget.mjs.
//
//   node scripts/ci/budget.mjs check     o gzip medido está na faixa de cada teto
//                                        (ci:budget:local); fora dela,
//                                        imprime a entrada com os tetos novos e a
//                                        põe no resumo do job
//   node scripts/ci/budget.mjs check --dist <pasta>
//                                        o mesmo, sobre o pacote que ci:console já
//                                        compilou (ci:budget)
//   node scripts/ci/budget.mjs write     regrava só os tetos fora da faixa
//                                        (bun run budget:update)
//   node scripts/ci/budget.mjs compare --base <ref> [--labels a,b]
//                                        recusa teto maior ou removido sem a label
//
// check e write compilam o console com o SHA fixo em zeros: o build real carimba
// o commit no bundle (por inteiro e abreviado), e o gzip mudaria a cada commit.
// Com o SHA fixo, dois builds do mesmo código dão os mesmos bytes. Com --dist, o
// commit que build.json registra vira zeros antes do gzip, e a medida é a mesma.
// A saída fica em node_modules/.vite, fora das entradas do Vite Task.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  BUDGET_FILE,
  BUDGET_LABEL,
  compareBudget,
  consoleEntry,
  consoleViolations,
  measureConsole,
  parseLabels,
  readBudget,
  updatedCeilings,
  violationSummary,
} from "../lib/budget.mjs";
import { consoleEnvironment } from "../lib/console.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

const usage = `Uso: node scripts/ci/budget.mjs check [--dist <pasta>] | write | compare --base <ref> [--labels a,b]`;
const out = join(repoRoot, "node_modules/.vite/console-budget");

function buildConsole() {
  rmSync(out, { recursive: true, force: true });
  const result = spawnSync(
    process.execPath,
    [
      join(repoRoot, "node_modules/vite-plus/bin/vp"),
      "build",
      "--outDir",
      out,
      "--emptyOutDir",
      "--manifest",
      "--logLevel",
      "warn",
    ],
    {
      cwd: join(repoRoot, "apps/console"),
      env: consoleEnvironment(process.env, "0".repeat(40)),
      stdio: "inherit",
    },
  );
  if (result.error || result.status !== 0) throw new Error("O build do console falhou");
  return measureConsole(out);
}

/** O pacote pronto, medido pelo commit que ele registra: um cache repetido traz o de outro run. */
function packagedConsole(dist) {
  const { sha } = JSON.parse(readFileSync(join(dist, "build.json"), "utf8"));
  return measureConsole(dist, sha ?? "");
}

function check(dist) {
  const measured = dist ? packagedConsole(dist) : buildConsole();
  const ceilings = readBudget().console?.gzipBytes;
  const violations = consoleViolations(ceilings, measured);
  if (violations.length) {
    for (const { name, ceiling, measured: value, problem } of violations)
      console.error(
        `${name}: teto ${ceiling ?? "ausente"}, medido ${value ?? "ausente"} (${problem})`,
      );
    console.error(
      `\nEntrada com os tetos novos para ${BUDGET_FILE}:\n${consoleEntry(updatedCeilings(ceilings, measured))}\n`,
    );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        violationSummary(violations, ceilings, measured),
      );
    throw new Error(
      `O bundle medido saiu da faixa de ${BUDGET_FILE}. Rode bun run budget:update e faça commit; um teto maior pede a label ${BUDGET_LABEL} na PR.`,
    );
  }
  console.log(
    `${BUDGET_FILE}: o gzip do console está na faixa dos tetos (total ${measured.total} de ${ceilings?.total} bytes)`,
  );
}

function write() {
  const budget = readBudget();
  const measured = buildConsole();
  const before = budget.console?.gzipBytes;
  const ceilings = updatedCeilings(before, measured);
  if (!consoleViolations(before, measured).length) {
    console.log(`${BUDGET_FILE}: o medido está na faixa de cada teto; nada a gravar`);
    return;
  }
  budget.console = { gzipBytes: ceilings };
  writeFileSync(join(repoRoot, BUDGET_FILE), `${JSON.stringify(budget, null, 2)}\n`);
  for (const name of Object.keys(ceilings).filter((key) => before?.[key] !== ceilings[key]))
    console.log(
      `${name}: teto ${before?.[name] ?? "ausente"} -> ${ceilings[name]} (medido ${measured[name]})`,
    );
  console.log(`${BUDGET_FILE}: tetos fora da faixa regravados`);
}

/** Rótulos atuais da PR, lidos na hora: uma reexecução vê a label adicionada depois do push. */
async function pullRequestLabels() {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !/^\d+$/.test(PR_NUMBER ?? ""))
    throw new Error(
      "Sem --labels, compare lê a PR: defina GITHUB_TOKEN, GITHUB_REPOSITORY e PR_NUMBER",
    );
  const response = await fetch(
    `https://api.github.com/repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${GITHUB_TOKEN}`,
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error(`A API do GitHub respondeu ${response.status} ao ler a PR`);
  return (await response.json()).labels.map((label) => label.name);
}

async function compare(args) {
  const base = args[args.indexOf("--base") + 1];
  if (!args.includes("--base") || !base || base.startsWith("--")) throw new Error(usage);
  const labelsAt = args.indexOf("--labels");
  const labelsArg = labelsAt === -1 ? null : args[labelsAt + 1];
  if (labelsAt !== -1 && (!labelsArg || labelsArg.startsWith("--"))) throw new Error(usage);
  await compareBudget({
    base,
    readLabels: () => (labelsArg === null ? pullRequestLabels() : parseLabels(labelsArg)),
  });
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "check" && !args.length) check();
  else if (command === "check" && args.length === 2 && args[0] === "--dist")
    check(resolve(repoRoot, args[1]));
  else if (command === "write" && !args.length) write();
  else if (command === "compare") await compare(args);
  else throw new Error(usage);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
