/**
 * `worktree install`: instala as dependências sob o lock do worktree, sem
 * preparar o Convex (#852). Só usa módulos do Node: roda antes de existir
 * `node_modules`.
 */
import { once } from "node:events";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail } from "./exec.mjs";
import { hooksProblem, repairHooksPath } from "./hooks.mjs";
import { readOperation } from "./operation.mjs";
import { spawnOwnedProcess } from "./owned-process.mjs";
import { bunExecutable } from "./paths.mjs";
import {
  readProcessIdentity,
  recordSurvivors,
  stopRecordedProcesses,
} from "./process-identity.mjs";

/** O `preinstall` da raiz deixa passar só a instalação que carrega esta marca. */
export const OWNED_INSTALL_ENV = "FNFE_WORKTREE_OWNED_INSTALL";

/**
 * Como `worktree install` e o setup rodam o `bun install`: com a marca e sem
 * entrada. O Bun não define `npm_lifecycle_event`, então o `vp config` do
 * `prepare` não sabe que roda numa instalação e, com terminal, pergunta se
 * instala os hooks e espera a resposta (#1224). Sem terminal, ele não pergunta.
 */
export const ownedInstallOptions = (paths) => ({
  cwd: paths.root,
  env: { ...process.env, [OWNED_INSTALL_ENV]: "1" },
  stdio: ["ignore", "inherit", "inherit"],
});

/**
 * Envolve a instalação para o `vp config` do `prepare` deixar o dispatcher dos
 * hooks. O que restar de errado sai como aviso: as dependências estão prontas,
 * e quem reprova antes do push é o `check:changed`.
 */
export async function withGitHooks(paths, install) {
  if (repairHooksPath(paths.root))
    console.log("core.hooksPath apontava para outro checkout; voltou ao caminho relativo.");
  const result = await install();
  const problem = hooksProblem(paths.root);
  if (problem) console.warn(`AVISO: ${problem}`);
  return result;
}

const recordPath = (paths) => join(paths.convexDir, "worktree-install.json");

/**
 * A operação que instala neste worktree e com que uma instalação de fora
 * correria junto; `null` quando ela pode seguir. Dono morto deixa o lock para
 * o cleanup; identidade ilegível conta como viva.
 */
export function competingInstall(paths, env = process.env) {
  if (env[OWNED_INSTALL_ENV]) return null;
  const operation = readOperation(paths);
  if (!["install", "setup"].includes(operation.command)) return null;
  return operation.state === "interrupted" ? null : operation.command;
}

/**
 * Roda `bun install --frozen-lockfile` e registra o filho. Se o T3 matar este
 * processo no meio, o filho pode sobreviver (no Windows, matar o pai não mata
 * a árvore); o registro deixa `worktree:cleanup` pará-lo antes de liberar o lock.
 */
export async function installDependencies(
  paths,
  { command = bunExecutable, args = ["install", "--frozen-lockfile"] } = {},
) {
  const child = spawnOwnedProcess(command, args, {
    ...ownedInstallOptions(paths),
    windowsHide: true,
  });
  const exited = once(child, "exit");
  await Promise.race([once(child, "spawn"), exited]);
  const identity = child.pid ? readProcessIdentity(child.pid) : null;
  if (child.pid)
    writeFileSync(
      recordPath(paths),
      JSON.stringify({
        pid: child.pid,
        pids: [child.pid],
        identities: identity ? { [child.pid]: identity } : {},
      }),
      { mode: 0o600 },
    );
  // Ctrl+C e o encerramento do terminal chegam ao filho, que no POSIX roda em
  // outro grupo de processos.
  const forward = (signal) => child.kill(signal);
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, forward);
  try {
    const [code, signal] = await exited;
    if (code !== 0)
      fail(
        `bun ${args.join(" ")} falhou com ${code === null ? `o sinal ${signal}` : `código ${code}`}.`,
      );
  } finally {
    for (const signal of signals) process.off(signal, forward);
    rmSync(recordPath(paths), { force: true });
  }
}

/** Para o `bun install` que uma instalação interrompida deixou vivo. */
export async function stopInterruptedInstall(paths) {
  let record;
  try {
    record = JSON.parse(readFileSync(recordPath(paths), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    fail("Registro da instalação ilegível. Confira os processos deste worktree manualmente.");
  }
  // Sem identidade confirmada, falha e preserva lock e registro.
  let stopped;
  try {
    stopped = await stopRecordedProcesses(record);
  } catch (error) {
    recordSurvivors(recordPath(paths), record, error.survivors);
    throw error;
  }
  rmSync(recordPath(paths), { force: true });
  return stopped;
}
