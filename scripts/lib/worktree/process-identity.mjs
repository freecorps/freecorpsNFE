import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { fail, processIsRunning, sleepSync, stopProcessTree, WorktreeError } from "./exec.mjs";
import { isFinishedZombie } from "./posix-process-state.mjs";

// No Windows, criação/executável/linha de início do próprio processo permanecem
// os mesmos durante esta instância. Só reaproveitamos uma leitura bem-sucedida
// de nós mesmos; PIDs externos e falhas precisam de uma nova observação.
let ownWindowsIdentity = null;

// `include/linux/sched.h`: marca, no campo `flags` do `stat`, uma thread do kernel.
const PF_KTHREAD = 0x00200000;

/**
 * Início e linha de comando no Linux, ou `null` se a linha não apareceu no
 * prazo. O `spawn` volta quando o `exec` fecha os descritores, antes de o kernel
 * publicar os argumentos, e nesse intervalo `/proc/<pid>/cmdline` está vazio. Um
 * registro com essa leitura nunca mais casaria com o processo: o cleanup o
 * deixaria vivo e liberaria o lock (#1194). Vazio só é definitivo num zumbi e
 * numa thread do kernel, que pode receber o PID gravado antes de um reboot.
 */
function linuxProcess(pid, timeoutMs) {
  const deadline = performance.now() + Math.min(1000, timeoutMs);
  for (;;) {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const [state, ...fields] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const commandLine = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    const settled = state === "Z" || (Number(fields[5]) & PF_KTHREAD) !== 0;
    if (commandLine || settled) return { started: fields[18], commandLine };
    if (performance.now() >= deadline) return null;
    sleepSync(1);
  }
}

/** PID sozinho pode pertencer a outro programa depois de um crash/reboot. */
export function readProcessIdentity(pid, { deadlineMs = Infinity } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const timeout = Math.min(10000, Math.floor(deadlineMs - performance.now()));
  // timeout: 0 em spawnSync significa espera ilimitada, não prazo esgotado.
  if (timeout <= 0) return null;
  const ownWindowsProcess = process.platform === "win32" && pid === process.pid;
  if (ownWindowsProcess && ownWindowsIdentity) return ownWindowsIdentity;
  try {
    let identity;
    if (process.platform === "linux") {
      const observed = linuxProcess(pid, timeout);
      if (!observed) return null;
      identity = JSON.stringify([
        readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
        observed.started,
        observed.commandLine,
      ]);
    } else {
      const windows = process.platform === "win32";
      const result = spawnSync(
        windows ? "powershell.exe" : "ps",
        windows
          ? [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { @($p.CreationDate.ToUniversalTime().ToString('o'), $p.ExecutablePath, $p.CommandLine) | ConvertTo-Json -Compress }`,
            ]
          : ["-p", String(pid), "-o", "lstart=", "-o", "command="],
        { encoding: "utf8", windowsHide: true, timeout },
      );
      if (result.error || result.status !== 0 || !result.stdout.trim()) return null;
      identity = result.stdout.trim();
    }
    // Não persiste a linha de comando, que pode conter credenciais.
    const hash = createHash("sha256").update(identity).digest("hex");
    if (ownWindowsProcess) ownWindowsIdentity = hash;
    return hash;
  } catch {
    return null;
  }
}

export function recordedProcessIsRunning(record, pid) {
  if (!processIsRunning(pid)) return false;
  const expected = record.identities?.[pid];
  const actual = expected ? readProcessIdentity(pid) : null;
  // Identidade indisponível conta como ocupado, mas nunca autoriza matar.
  return !expected || !actual || actual === expected;
}

export async function stopRecordedProcesses(record) {
  const stopped = [];
  const pids = Array.isArray(record.pids) ? record.pids : [record.pid];
  const errors = [];
  for (const pid of new Set(pids)) {
    try {
      if (!processIsRunning(pid)) {
        await waitForRecordedGroup(pid);
        continue;
      }
      const expected = record.identities?.[pid];
      // Antes da identidade: entre conferi-la e encerrar, o PID poderia mudar de dono.
      const processes = process.platform === "win32" ? windowsProcesses() : null;
      const actual = readProcessIdentity(pid);
      // Parar um filho pode fazer o orquestrador encerrar os demais enquanto
      // consultamos a identidade. Processo já encerrado não exige intervenção.
      if (!actual && !processIsRunning(pid)) {
        await waitForRecordedGroup(pid);
        continue;
      }
      if (!expected || !actual) {
        fail(
          `Não consegui confirmar a identidade do PID ${pid}. Verifique o processo manualmente antes de remover o registro de processos do worktree.`,
        );
      }
      if (actual !== expected) {
        // Um zumbi perdeu a linha de comando, então o hash pode diferir sem
        // que o PID tenha sido reutilizado. Ele não segura recursos, mas os
        // membros restantes do grupo precisam terminar antes de apagar o registro.
        if (process.platform !== "win32") {
          const state = spawnSync("ps", ["-p", String(pid), "-o", "stat="], {
            encoding: "utf8",
            timeout: 5000,
          });
          if (state.error || state.stderr?.trim() || (state.status !== 0 && state.status !== 1)) {
            fail(`Não consegui verificar o estado do PID ${pid}.`);
          }
          if (!state.stdout.trim() || state.stdout.trim().startsWith("Z")) {
            await waitForRecordedGroup(pid);
          }
        }
        continue;
      }
      if (process.platform === "win32") {
        await stopWindowsTree(pid, processes);
      } else {
        // Só o líder vivo sinaliza o próprio grupo. A limpeza externa nunca
        // escala contra um PGID guardado depois de uma espera assíncrona.
        if (readProcessIdentity(pid) === expected) {
          try {
            process.kill(pid, "SIGTERM");
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
        }
        await waitForRecordedGroup(pid, expected);
      }
      stopped.push(pid);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) {
    const failure = new WorktreeError(errors.map((error) => error.message).join("\n"));
    failure.survivors = Object.assign({}, ...errors.map((error) => error.survivors));
    throw failure;
  }
  return stopped;
}

/** Todo processo do Windows, como `{ pid, parent, started }`, ou `null` se a consulta falhou. */
function windowsProcesses() {
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      'Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToFileTimeUtc())" }',
    ],
    { encoding: "utf8", windowsHide: true, timeout: 10_000 },
  );
  if (result.error || result.status !== 0 || !result.stdout.trim()) return null;
  return result.stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const [pid, parent, started] = line.trim().split(" ").map(Number);
      return { pid, parent, started };
    });
}

/**
 * Encerra a árvore e só volta quando ela saiu. O `taskkill` pode falhar inteiro
 * ou deixar um filho, como o backend na porta, e o código de saída dele não
 * separa isso de um filho que saiu sozinho. Por isso `processes` é listado antes.
 */
async function stopWindowsTree(pid, processes) {
  const tree = processes?.filter((entry) => entry.pid === pid) ?? [];
  if (tree.length === 0) {
    if (!processIsRunning(pid)) return;
    fail(`Não consegui listar os filhos do PID ${pid}; preservando o registro. Repita o comando.`);
  }
  for (const parent of tree) {
    // Um pai mais novo que o filho é outro processo que herdou o PID do pai.
    tree.push(
      ...processes.filter(
        (entry) =>
          entry.parent === parent.pid && entry.started >= parent.started && !tree.includes(entry),
      ),
    );
  }
  await stopProcessTree(pid);
  const deadline = performance.now() + 10_000;
  let alive;
  while ((alive = tree.filter((entry) => processIsRunning(entry.pid))).length > 0) {
    if (performance.now() >= deadline) {
      // Um PID vivo com outra data de criação já é de outro programa.
      const current = windowsProcesses();
      if (current)
        alive = alive.filter((entry) =>
          current.some((other) => other.pid === entry.pid && other.started === entry.started),
        );
      if (alive.length === 0) return;
      const error = new WorktreeError(
        `O Windows não encerrou o PID ${alive.map((entry) => entry.pid).join(", ")}; preservando o registro. Encerre-o manualmente e repita o comando.`,
      );
      // Sem a segunda listagem o PID pode já ser de outro programa. Sem identidade,
      // a repetição pede conferência manual em vez de encerrá-lo.
      error.survivors = Object.fromEntries(
        alive.map((entry) => [entry.pid, current ? readProcessIdentity(entry.pid) : null]),
      );
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Acrescenta ao registro os filhos que uma parada não encerrou. Se o líder já
 * saiu, só assim a próxima tentativa os encontra em vez de dar tudo por parado.
 * A geração nova impede o dono do registro antigo de apagar este.
 */
export function recordSurvivors(file, record, survivors = {}) {
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") return;
    // O dono viu o líder sair e apagou o registro enquanto a parada esperava.
    saved = { ...record };
  }
  const pidsOf = (value) => (Array.isArray(value?.pids) ? value.pids : [value?.pid]);
  // Outro dev pode ter gravado o registro dele nesse meio-tempo.
  if (!pidsOf(record).every((pid) => saved?.identities?.[pid] === record.identities?.[pid])) return;
  const added = Object.keys(survivors)
    .map(Number)
    .filter((pid) => !pidsOf(saved).includes(pid));
  if (added.length === 0) return;
  saved.pids = [...pidsOf(saved), ...added];
  saved.identities = { ...survivors, ...saved.identities };
  saved.recordId = randomUUID();
  writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
}

// `ps -g` seleciona sessão no Linux e grupo no BSD/macOS. O líder detached é
// dono dos dois identificadores; o PGID é filtrado explicitamente em ambos os
// casos. Lê só estado e PGID, nunca nomes, argumentos ou comandos de outros worktrees.
export function recordedGroupIsRunning(pid, { timeoutMs = 5000 } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const result = spawnSync("ps", ["-g", String(pid), "-o", "pgid=", "-o", "stat="], {
    encoding: "utf8",
    // timeout: 0 em spawnSync significa espera ilimitada.
    timeout: Math.max(1, Math.min(5000, timeoutMs)),
  });
  if (result.error || result.stderr?.trim() || (result.status !== 0 && result.status !== 1)) {
    fail(`Não consegui verificar o grupo ${pid}; preservando o registro.`);
  }
  return result.stdout
    .trim()
    .split("\n")
    .some((line) => {
      const [group, state] = line.trim().split(/\s+/);
      return Number(group) === pid && state && !isFinishedZombie(state);
    });
}

async function waitForRecordedGroup(pid, expectedIdentity) {
  if (process.platform === "win32") return;
  const deadline = performance.now() + 10000;
  // Uma sonda que falha, como um `ps` que passa de 5 s sob carga, não decide
  // nada: repete até o prazo. Só um grupo visto vazio libera o registro. Cada
  // sonda recebe só o tempo que falta, então os 10 s são um teto.
  let probeSucceeded = false;
  // Grupo lido vazio, mas a identidade do líder ficou ilegível no prazo.
  let leaderUnconfirmed = false;
  for (;;) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) {
      if (!probeSucceeded) fail(`Não consegui verificar o grupo ${pid}; preservando o registro.`);
      if (leaderUnconfirmed) {
        fail(
          `Não consegui confirmar se o líder ${pid} saiu; preservando o registro para verificação manual.`,
        );
      }
      // Uma sonda lida que não liberou o registro viu o grupo ou o líder vivos.
      fail(
        `O grupo ${pid} ainda possui processos; preservando o registro para verificação manual.`,
      );
    }
    let running;
    try {
      running = recordedGroupIsRunning(pid, { timeoutMs: remaining });
      probeSucceeded = true;
    } catch {
      // Sonda sem resposta: tenta de novo até o prazo.
    }
    if (running) leaderUnconfirmed = false;
    if (running === false) {
      if (!expectedIdentity || !processIsRunning(pid)) return;
      // Identidade ilegível no prazo conta como o líder ainda vivo.
      const actual = readProcessIdentity(pid, { deadlineMs: deadline });
      if (actual !== null && actual !== expectedIdentity) return;
      leaderUnconfirmed = actual === null;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
