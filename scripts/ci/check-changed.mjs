// Confere só o que mudou desde a base antes do push: formatação, lint,
// typecheck dos projetos afetados, fronteiras dos pacotes, orçamento do console
// (budget.json) e testes alcançados.
// Regras em scripts/lib/check-changed.mjs; docs/desenvolvimento/ci.md,
// "Conferir só o que mudou". Não substitui bun run ci:local.
//
//   bun run check:changed [--base <ref>] [--dry-run]
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import {
  affectedProjects,
  classify,
  parseArgs,
  steps,
  typecheckProjects,
  usage,
} from "../lib/check-changed.mjs";
import { affectedWorkspaces } from "../lib/ci-changes.mjs";
import { repoRoot } from "../lib/repo-root.mjs";
import { hooksProblem } from "../lib/worktree/hooks.mjs";

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}\n\n${usage}`);
  process.exit(2);
}
if (options.help) {
  console.log(usage);
  process.exit(0);
}

const root = repoRoot;
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const toPosix = (path) => path.replaceAll("\\", "/");

let mergeBase;
try {
  mergeBase = git("merge-base", options.base, "HEAD").trim();
} catch {
  console.error(
    `Sem merge-base entre ${options.base} e HEAD. Atualize a ref (git fetch origin) ou passe --base <ref>.`,
  );
  process.exit(2);
}

// Do merge-base até a árvore de trabalho, com o que está no índice e fora dele,
// mais os arquivos novos que o Git não ignora. Uma renomeação conta dos dois lados.
const files = new Set();
const deleted = new Set();
const entries = git("diff", "--name-status", "--no-renames", "-z", mergeBase)
  .split("\0")
  .filter(Boolean);
for (let index = 0; index + 1 < entries.length; index += 2) {
  const path = entries[index + 1];
  if (entries[index] === "D") deleted.add(path);
  else files.add(path);
}
for (const path of git("ls-files", "-o", "--exclude-standard", "-z").split("\0").filter(Boolean))
  files.add(path);

const change = classify({ files: [...files], deleted: [...deleted] });
if (change.mode === "empty") {
  console.log(`check:changed: nada mudou desde ${options.base} (${mergeBase.slice(0, 7)})`);
  process.exit(0);
}

const execFileAsync = promisify(execFile);

/** Arquivos do programa de cada projeto, relativos à raiz, fora de node_modules. */
async function program(project) {
  const tsc = join(root, "node_modules/typescript-7/bin/tsc");
  let stdout = "";
  try {
    ({ stdout } = await execFileAsync(process.execPath, [tsc, "-p", project, "--listFilesOnly"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }));
  } catch (error) {
    // A lista sai mesmo com erro de tipo (exit code != 0); sem stdout, entra por precaução.
    // maxBuffer estourado ou processo interrompido devolve stdout truncado: trata como desconhecido.
    if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || error?.killed || error?.signal)
      return null;
    stdout = typeof error?.stdout === "string" ? error.stdout : "";
  }
  if (!stdout.trim()) return null;
  return stdout
    .split(/\r?\n/)
    .filter((line) => line && !line.includes("/node_modules/"))
    .map((line) => toPosix(relative(root, line)));
}

let projects = [];
let workspaces = { changed: [], dependents: [] };
if (change.mode === "full") {
  if (change.everyProject) {
    projects = [...typecheckProjects];
  } else {
    const entries = await Promise.all(
      typecheckProjects.map(async (project) => [project, await program(project)]),
    );
    const programs = {};
    let unknown = false;
    for (const [project, list] of entries) {
      if (list === null) unknown = true;
      programs[project] = list ?? [];
    }
    projects = affectedProjects(change.files, programs, unknown);
  }
  const boundaries = JSON.parse(
    readFileSync(join(root, "scripts/build/package-boundaries.json"), "utf8"),
  );
  const dirs = Object.keys(boundaries.workspaces);
  const manifests = Object.fromEntries(
    dirs.map((dir) => [dir, JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"))]),
  );
  workspaces = affectedWorkspaces(change.files, dirs, manifests);
}

const plan = steps(change, { base: mergeBase, projects });
const list = (items) => (items.length ? items.join(", ") : "nenhum");
console.log(
  [
    `check:changed: ${change.files.length} arquivos desde ${options.base} (${mergeBase.slice(0, 7)}), modo ${change.mode}`,
    ...(change.mode === "full"
      ? [
          `  pacotes alterados: ${list(workspaces.changed)}; dependentes: ${list(workspaces.dependents)}`,
          `  typecheck: ${list(projects)}`,
        ]
      : []),
  ].join("\n"),
);

if (options.dryRun) {
  for (const file of change.files) console.log(`  arquivo ${file}`);
  for (const step of plan) console.log(`  ${step.name}: ${step.command.join(" ")}`);
  console.log("  hooks do Git: core.hooksPath e dispatcher deste checkout");
  process.exit(0);
}

// 143, 137 e 130 são SIGTERM, SIGKILL e SIGINT. Um `timeout` em volta deste
// comando derruba a etapa e deixa o resumo sair, como se um teste falhasse.
const interrupted = (code, signal) => Boolean(signal) || [130, 137, 143].includes(code);

function runStepAsync(step) {
  const started = Date.now();
  const [command, ...args] = step.command;
  const bin = command === "vp" ? "bun" : command === "node" ? process.execPath : command;
  const argv = command === "vp" ? ["x", "vp", ...args] : args;
  return new Promise((resolve) => {
    const child = spawn(bin, argv, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) =>
      settle({
        name: step.name,
        passed: false,
        seconds: (Date.now() - started) / 1000,
        output: `${step.name}: ${error.message}\n`,
      }),
    );
    child.on("close", (code, signal) =>
      settle({
        name: step.name,
        passed: code === 0,
        interrupted: interrupted(code, signal),
        seconds: (Date.now() - started) / 1000,
        output: Buffer.concat(chunks).toString("utf8"),
      }),
    );
  });
}

const results = [];
// Sem o dispatcher, o Git pula o pre-commit e o pre-push sem avisar (#1325).
const missingHooks = hooksProblem(root);
if (missingHooks) {
  console.error(`\n▶ hooks do Git\n${missingHooks}`);
  results.push({ name: "hooks do Git", passed: false, seconds: 0 });
}
for (let index = 0; index < plan.length; index++) {
  const step = plan[index];
  // Projetos de typecheck são independentes entre si e cabem lado a lado.
  if (step.name.startsWith("typecheck ") && plan[index + 1]?.name.startsWith("typecheck ")) {
    const batch = [step];
    while (plan[index + 1]?.name.startsWith("typecheck ")) batch.push(plan[++index]);
    console.log(`\n▶ ${batch.map((item) => item.name).join(" + ")}`);
    const settled = await Promise.all(batch.map(runStepAsync));
    for (const item of settled) {
      if (item.output.trim()) process.stdout.write(item.output);
      results.push(item);
    }
    continue;
  }
  console.log(`\n▶ ${step.name}`);
  const started = Date.now();
  const [command, ...args] = step.command;
  // `vp` é o binário do projeto: `bun x` o acha sem shell, como no proof-runner,
  // e os caminhos dos arquivos chegam intactos.
  const result =
    command === "vp"
      ? spawnSync("bun", ["x", "vp", ...args], { cwd: root, stdio: "inherit" })
      : spawnSync(command === "node" ? process.execPath : command, args, {
          cwd: root,
          stdio: "inherit",
        });
  const passed = !result.error && result.status === 0;
  results.push({
    name: step.name,
    passed,
    interrupted: interrupted(result.status, result.signal),
    seconds: (Date.now() - started) / 1000,
  });
}

console.log("\ncheck:changed:");
for (const { name, passed, interrupted, seconds } of results)
  console.log(
    `  ${passed ? "ok    " : "FALHOU"} ${name} (${seconds.toFixed(1)} s)${interrupted ? ": encerrada de fora antes do fim; o resultado não vale" : ""}`,
  );
const failed = results.filter((result) => !result.passed);
if (failed.length) {
  console.log(`${failed.length} de ${results.length} etapas falharam.`);
  process.exitCode = 1;
} else console.log(`Todas as ${results.length} etapas passaram.`);
