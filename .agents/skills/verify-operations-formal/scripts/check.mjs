#!/usr/bin/env node
/**
 * Roda o modelo TLA+ do ciclo da operação com o TLC e confere o desfecho esperado de cada
 * configuração: as principais terminam sem erro; as de quebra e de alcance violam a regra
 * nomeada. Roteiro e hipóteses em ../SKILL.md.
 *
 * Uso: node .agents/skills/verify-operations-formal/scripts/check.mjs [--only a,b] [--jar caminho] [--json]
 *
 * Exige Java 11+ no PATH. Sem --jar, baixa o tla2tools.jar 1.7.4 do release oficial para a
 * pasta temporária do sistema e confere o SHA-256 antes de executar. Cada execução roda numa
 * pasta temporária nova, com cópia do modelo, para que os estados do TLC não caiam no
 * repositório; a saída completa fica lá.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TLC_URL = "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar";
export const TLC_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const modelDir = fileURLToPath(new URL("../model/", import.meta.url));
const SPEC = "OperationLifecycle.tla";

/** Desfecho esperado por configuração: `null` é exploração completa sem erro. */
export const expectations = {
  main: null,
  deep: null,
  "no-reconciler": null,
  issuance: null,
  "broken-no-reconciliation-effect": "AtMostOneEffect",
  "broken-no-reconciliation-execute": "NoExecuteWhileOwed",
  "broken-resend-without-dedup": "AtMostOneEffect",
  "broken-resend-without-consult": "NoResendWithoutConsult",
  "broken-abandon-after-effect": "AtMostOneEffect",
  "reach-success-by-reconciliation": "NoSuccessByReconciliation",
  "reach-manual-reconciliation": "NoManualReconciliation",
};

/** Nomes das configurações em ../model, em ordem. */
export function configNames() {
  return readdirSync(modelDir)
    .filter((file) => file.endsWith(".cfg"))
    .map((file) => file.slice(0, -4))
    .sort();
}

/**
 * Configurações a rodar: todas, ou as de `--only`. Seleção vazia ou desconhecida é erro, para
 * que nenhuma execução termine aprovada sem ter rodado o TLC.
 * @param {string[] | null} only
 */
export function selectConfigs(only) {
  const names = only ?? Object.keys(expectations);
  if (!names.length) throw new Error("--only sem configuração; veja --help");
  const unknown = names.filter((name) => !(name in expectations));
  if (unknown.length) throw new Error(`configuração desconhecida: ${unknown.join(", ")}`);
  return names;
}

/**
 * Classifica uma execução do TLC contra o esperado. Erro de sintaxe, interrupção, deadlock ou
 * violação de outra regra nunca contam como o desfecho esperado.
 * @param {{ output: string, exit: number | null }} run
 * @param {string | null} expected
 */
export function classify({ output, exit }, expected) {
  // A linha final do resumo; as de progresso formatam os números com o separador do locale.
  const states = [...output.matchAll(/^\d+ states generated, (\d+) distinct states found/gm)].at(-1)?.[1];
  const violated = [...output.matchAll(/(?:Invariant|Action property|Temporal properties?) (\w+)? ?(?:is|were) violated/g)].map(
    (match) => match[1] ?? "temporal",
  );
  const found = violated.length ? `violated:${violated.join(",")}` : /^Error: Deadlock reached/m.test(output) ? "deadlock" : null;
  const clean = exit === 0 && /Model checking completed\. No error has been found\./.test(output);
  // 12 é o código de saída do TLC para violação de invariante (EC.ExitStatus.VIOLATION_SAFETY).
  const ok = expected === null ? clean : exit === 12 && violated.length === 1 && violated[0] === expected;
  const outcome = clean ? "no-error" : (found ?? `failed:exit-${exit}`);
  return { ok, outcome, states: states === undefined ? null : Number(states) };
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function ensureJar(given) {
  if (given) {
    // Absoluto: o Java roda com outra pasta de trabalho.
    const jar = resolve(given);
    if (sha256(jar) !== TLC_SHA256) throw new Error(`checksum divergente em ${jar}; não execute o arquivo`);
    return jar;
  }
  const dir = join(tmpdir(), "fnfe-tla2tools-1.7.4");
  const jar = join(dir, "tla2tools.jar");
  if (existsSync(jar)) {
    if (sha256(jar) !== TLC_SHA256) throw new Error(`checksum divergente em ${jar}; apague o arquivo e rode de novo`);
    return jar;
  }
  mkdirSync(dir, { recursive: true });
  const response = await fetch(TLC_URL);
  if (!response.ok) throw new Error(`download do TLC respondeu ${response.status}`);
  const partial = `${jar}.part`;
  writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
  if (sha256(partial) !== TLC_SHA256) throw new Error("checksum do TLC baixado diverge; arquivo não executado");
  renameSync(partial, jar);
  return jar;
}

function runConfig(jar, name, root) {
  const dir = join(root, name);
  mkdirSync(dir);
  copyFileSync(join(modelDir, SPEC), join(dir, SPEC));
  copyFileSync(join(modelDir, `${name}.cfg`), join(dir, `${name}.cfg`));
  const started = Date.now();
  const result = spawnSync(
    "java",
    ["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "auto", "-config", `${name}.cfg`, SPEC],
    { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) throw new Error(`java não executou: ${result.error.message}`);
  const output = `${result.stdout}${result.stderr}`;
  writeFileSync(join(dir, "tlc.out"), output);
  return { output, exit: result.status, seconds: Math.round((Date.now() - started) / 1000), dir };
}

function parseArgs(argv) {
  const args = { only: null, jar: null, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") args.json = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--only") args.only = (argv[++i] ?? "").split(",").filter(Boolean);
    else if (arg === "--jar") args.jar = argv[++i] ?? null;
    else throw new Error(`argumento desconhecido: ${arg} (veja --help)`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        "Uso: node .agents/skills/verify-operations-formal/scripts/check.mjs [--only a,b] [--jar caminho] [--json]",
        `Configurações: ${Object.keys(expectations).join(", ")}`,
        "Sai com 0 quando todas têm o desfecho esperado e 1 quando alguma diverge.",
      ].join("\n"),
    );
    return 0;
  }
  const names = selectConfigs(args.only);
  const jar = await ensureJar(args.jar);
  const root = mkdtempSync(join(tmpdir(), "fnfe-operations-formal-"));
  const results = [];
  for (const name of names) {
    const run = runConfig(jar, name, root);
    const expected = expectations[name];
    results.push({ name, expected: expected === null ? "no-error" : `violated:${expected}`, ...classify(run, expected), seconds: run.seconds });
    if (!args.json) {
      const last = results.at(-1);
      console.log(`${last.ok ? "ok  " : "FALHA"} ${name}: ${last.outcome} (esperado ${last.expected}; ${last.states ?? "?"} estados; ${last.seconds}s)`);
    }
  }
  const ok = results.every((result) => result.ok);
  if (args.json) console.log(JSON.stringify({ ok, outputDir: root, results }, null, 2));
  else console.log(`${ok ? "Todas as configurações tiveram o desfecho esperado." : "Há configuração com desfecho inesperado."} Saídas em ${root}`);
  return ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    },
  );
