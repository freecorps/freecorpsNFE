import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { readProcessIdentity } from "./worktree/process-identity.mjs";
import { processIsRunning } from "./worktree/exec.mjs";
import { assertValidationLockFree, recordedOwnerIsRunning } from "./validation-lock.mjs";

/**
 * Fila das validações completas (`ci:local`, `ci:prove`) desta máquina. Três
 * delas em worktrees diferentes disputavam a CPU e estouravam os timeouts de
 * testes sensíveis a carga (#445). Uma vaga por usuário da máquina: o grafo
 * `validate` já usa todos os núcleos.
 *
 * A vaga regula carga, não protege arquivos; quem protege o checkout é
 * `.ci-results/validation.lock`. Por isso a vaga de um dono encerrado é
 * retomada: no pior caso, duas validações rodam juntas, como antes da fila.
 * A vaga só existe com o dono gravado: nasce num diretório próprio e entra por
 * rename, e sai por rename antes de ser apagada.
 */
// O nome do usuário separa as filas onde o temporário é compartilhado (/tmp no Linux).
export const VALIDATION_SLOT_DIRECTORY = join(
  tmpdir(),
  `freecorpsNFE-validation-${userInfo().username.replace(/[^\w.-]/g, "_")}`,
);
const POLL_MS = 5_000;
const VERIFY_EVERY = 12;

/** @param {number} ms */
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @param {string} file */
function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Move a vaga para fora e a apaga só se o dono for o esperado. Se outro
 * processo a trocou no intervalo, devolve-a; falhando, a sobra fica no
 * diretório temporário, sem bloquear ninguém.
 * @param {string} directory @param {string | null} expected
 * @returns {boolean} se a vaga saiu do lugar
 */
function removeSlot(directory, expected) {
  const slot = join(directory, "slot");
  const moved = join(directory, `removed-${randomUUID()}`);
  try {
    renameSync(slot, moved);
  } catch {
    return !existsSync(slot);
  }
  if (readText(join(moved, "owner.json")) === expected) {
    rmSync(moved, { recursive: true, force: true });
    return true;
  }
  try {
    renameSync(moved, slot);
  } catch {
    // Outro processo já ocupou a vaga.
  }
  return true;
}

/**
 * Espera a vaga da máquina e devolve a função que a libera.
 * @param {{
 *   root: string,
 *   directory?: string,
 *   wait?: (ms: number) => void,
 *   log?: (line: string) => void,
 *   isRunning?: (owner: { pid?: unknown, identity?: unknown }) => boolean,
 *   pidExists?: (pid: number) => boolean,
 * }} options
 */
export function acquireValidationSlot({
  root,
  directory = VALIDATION_SLOT_DIRECTORY,
  wait = sleep,
  log = console.log,
  isRunning = recordedOwnerIsRunning,
  pidExists = processIsRunning,
}) {
  mkdirSync(directory, { recursive: true });
  const slot = join(directory, "slot");
  const token = randomUUID();
  const owner = `${JSON.stringify({
    schemaVersion: 1,
    token,
    pid: process.pid,
    identity: readProcessIdentity(process.pid),
    checkout: root,
  })}\n`;
  const claim = join(directory, `claim-${token}`);
  let announced = false;
  let failures = 0;
  // Entre conferências da identidade do dono basta o PID existir: no Windows a
  // conferência abre um PowerShell, carga que a fila quer evitar sobre a
  // validação em andamento. A cada VERIFY_EVERY esperas ela volta, para que um
  // PID reaproveitado por outro programa não prenda a fila.
  let verified = "";
  let sinceVerified = 0;
  for (;;) {
    mkdirSync(claim, { recursive: true });
    writeFileSync(join(claim, "owner.json"), owner, "utf8");
    try {
      renameSync(claim, slot);
      return () => {
        removeSlot(directory, owner);
      };
    } catch (error) {
      rmSync(claim, { recursive: true, force: true });
      const current = readText(join(slot, "owner.json"));
      if (current === null && !existsSync(slot)) {
        // A vaga saiu entre o rename e a leitura. Sem vaga, o rename falhou
        // por outro motivo (antivírus segurando o arquivo, permissão).
        if (++failures >= 10) throw error;
        wait(POLL_MS / 10);
        continue;
      }
      failures = 0;
      /** @type {{ pid?: number, identity?: string, checkout?: string } | null} */
      let holder = null;
      try {
        holder = current === null ? null : JSON.parse(current);
      } catch {
        // Dono ilegível não prova execução; a vaga é retomada abaixo.
      }
      const alive =
        holder !== null &&
        (current === verified && ++sinceVerified % VERIFY_EVERY !== 0
          ? pidExists(Number(holder.pid))
          : isRunning(holder));
      if (alive && holder) {
        if (current !== verified) sinceVerified = 0;
        verified = current ?? "";
        if (!announced)
          log(
            `Validação na fila: outra validação desta máquina está em andamento (PID ${holder.pid ?? "?"}, ${holder.checkout ?? "?"}). Esta começa quando ela terminar.`,
          );
        announced = true;
        wait(POLL_MS);
        continue;
      }
      log(`Retomando a vaga de uma validação encerrada (PID ${holder?.pid ?? "?"}).`);
      verified = "";
      // Uma vaga que o sistema não deixa mover espera como uma ocupada.
      if (!removeSlot(directory, current)) wait(POLL_MS);
    }
  }
}

/**
 * Roda uma validação completa na vez dela. Recusa antes da fila o checkout que
 * já tem uma validação, que a trava recusaria depois da espera.
 * @template T
 * @param {string} root
 * @param {() => T} run
 * @param {Omit<Parameters<typeof acquireValidationSlot>[0], "root">} [options]
 * @returns {T}
 */
export function runInValidationQueue(root, run, options = {}) {
  assertValidationLockFree(root);
  const release = acquireValidationSlot({ root, ...options });
  try {
    return run();
  } finally {
    release();
  }
}
