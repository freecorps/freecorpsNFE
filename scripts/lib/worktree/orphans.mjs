import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { sleepSync } from "./exec.mjs";
import { resolveWorktreesRoot } from "./location.mjs";
import { defaultWorktreesRoot, displayPath, isWindows } from "./paths.mjs";
import { mainWorktreePath } from "./registry.mjs";

/**
 * Editores e agentes apagam o diretório do worktree sem rodar
 * `worktree:cleanup` antes ou sem passar pelo encerramento do T3. O backend
 * Convex, os executores Node destacados e o Vite continuam rodando de um
 * diretório que não existe mais e seguram os arquivos apagados abertos: o
 * espaço em disco nunca volta e o `du` não enxerga.
 *
 * Estes são os diretórios cujos filhos são worktrees deste checkout.
 */
export function worktreeParentDirs(mainRoot, home = homedir()) {
  const main = resolve(mainRoot);
  return [
    join(home, ".t3", "worktrees", basename(main)),
    defaultWorktreesRoot(main),
    join(main, ".claude", "worktrees"),
    join(main, ".codex", "worktrees"),
  ];
}

/** O worktree em que `path` está, quando fica sob um dos `parents`. */
export function owningWorktree(path, parents) {
  if (!path || !isAbsolute(path)) return null;
  for (const parent of parents) {
    const rel = relative(parent, path);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    return join(parent, rel.split(sep)[0]);
  }
  return null;
}

/**
 * O que um processo da sessão de dev é e o caminho que o liga ao worktree, ou
 * `null`. O diretório de trabalho não basta: o shell, o editor e o agente
 * parados no worktree apagado têm o mesmo. Na dúvida, `null`, e o processo fica.
 */
function devSessionProcess({ executable, cwd, argv }) {
  const [command = "", script = ""] = argv;
  if (basename(executable) === "convex-local-backend") {
    // O banco identifica o backend, como em `backendPidsFromProcessList`.
    // No macOS um caminho com espaço chega partido: vale até a próxima opção, e
    // só inteiro, porque cortado ele apontaria para outro worktree.
    const start = argv.indexOf("--local-storage") + 1;
    if (start === 0) return null;
    const end = argv.findIndex((arg, index) => index >= start && arg.startsWith("--"));
    const storage = argv.slice(start, end === -1 ? undefined : end).join(" ");
    return basename(storage) === "convex_local_storage"
      ? { kind: "backend Convex", path: storage }
      : null;
  }
  if (basename(command) === "node") {
    // No macOS o executável pode chegar só como `node`; aí resta o diretório.
    if (
      basename(script) === "local.cjs" &&
      argv.includes("--ipc-path") &&
      argv.includes("--tempdir")
    )
      return { kind: "executor Node do Convex", path: isAbsolute(executable) ? executable : cwd };
    if (displayPath(script).endsWith("/node_modules/.bin/vp") && argv[2] === "dev")
      return { kind: "Vite", path: script };
  }
  // Supervisores e CLI do Convex: só a sessão usa o Node privado do worktree.
  if (/\/\.convex\/runtime\/(?:.+\/)?bin\/node$/.test(displayPath(executable)))
    return { kind: "Node da sessão de dev", path: executable };
  return null;
}

/**
 * O worktree de `path` foi apagado: `path` sumiu e nada ali é um checkout. O
 * diretório pode existir, porque o Vite vivo recria `apps/console/.vite`. Um `.git` ou `package.json` entre
 * `path` e o worktree indica um checkout em uso, inclusive num nível abaixo.
 */
function worktreeIsGone(path, worktree, exists) {
  if (exists(path)) return false;
  for (let dir = resolve(path); dir.length >= worktree.length; dir = dirname(dir)) {
    if (exists(join(dir, ".git")) || exists(join(dir, "package.json"))) return false;
    if (dir === dirname(dir)) break;
  }
  return true;
}

/**
 * Processos da sessão de dev de um worktree apagado. `processes` é
 * `[{ pid, executable, cwd, argv }]`.
 */
export function findOrphanedProcesses(processes, parents, exists = existsSync) {
  const orphans = [];
  for (const entry of processes) {
    if (entry.pid === process.pid || entry.pid === process.ppid) continue;
    const found = devSessionProcess(entry);
    const worktree = found && owningWorktree(found.path, parents);
    if (!worktree || !worktreeIsGone(found.path, worktree, exists)) continue;
    // Depois de um `git worktree move` os argumentos citam o caminho antigo, mas
    // o diretório atual acompanha a mudança.
    if (!entry.cwd || owningWorktree(entry.cwd, parents) === worktree)
      orphans.push({ pid: entry.pid, worktree, kind: found.kind });
  }
  return orphans;
}

/** Converte a saída de `lsof -F pn` em pid -> caminho. */
export function parseLsofFields(output) {
  const byPid = new Map();
  let pid = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid > 0) byPid.set(pid, line.slice(1));
  }
  return byPid;
}

function run(command, args) {
  // O lsof sai com 1 quando não consegue inspecionar algum processo, mas imprime o resto.
  return spawnSync(command, args, { encoding: "utf8" }).stdout ?? "";
}

/** Lê uma saída `pid valor` do `ps` em pid -> valor. */
function parsePsColumn(output) {
  const byPid = new Map();
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    if (match) byPid.set(Number(match[1]), match[2].trim());
  }
  return byPid;
}

/**
 * Junta `ps -o pid=,comm=` e `ps -o pid=,command=`. O macOS não separa os
 * argumentos; o `comm` diz onde o executável termina quando ele tem espaço. Um
 * argumento com espaço chega partido em vários.
 */
export function parsePsProcesses(commOutput, commandOutput) {
  const commands = parsePsColumn(commandOutput);
  return [...parsePsColumn(commOutput)].map(([pid, executable]) => {
    const command = commands.get(pid);
    let argv = [];
    if (command === executable) argv = [executable];
    else if (command?.startsWith(`${executable} `))
      argv = [executable, ...command.slice(executable.length + 1).split(" ")];
    else if (command) argv = command.split(" ");
    return { pid, executable, argv };
  });
}

function readQuietly(read) {
  try {
    return read();
  } catch {
    // Processo de outro usuário, ou já saiu.
    return "";
  }
}

/** Todo processo do usuário atual: executável, diretório de trabalho e argumentos. */
export function listUserProcesses() {
  if (isWindows) return [];
  const uid = String(process.getuid());

  if (process.platform === "linux") {
    const processes = [];
    for (const entry of readdirSync("/proc")) {
      const pid = Number(entry);
      if (!Number.isSafeInteger(pid)) continue;
      // Alvo apagado volta como "/caminho (deleted)".
      const [executable, cwd] = ["exe", "cwd"].map((link) =>
        readQuietly(() => readlinkSync(`/proc/${pid}/${link}`)).replace(/ \(deleted\)$/, ""),
      );
      if (!executable && !cwd) continue;
      const commandLine = readQuietly(() => readFileSync(`/proc/${pid}/cmdline`, "utf8"));
      const argv = commandLine ? commandLine.replace(/\0$/, "").split("\0") : [];
      processes.push({ pid, executable, cwd, argv });
    }
    return processes;
  }

  // macOS: o lsof dá o cwd, mesmo quando o diretório foi apagado.
  const list = (column) => run("ps", ["-ww", "-U", uid, "-o", `pid=,${column}=`]);
  const cwds = parseLsofFields(run("lsof", ["-a", "-u", uid, "-d", "cwd", "-F", "pn"]));
  return parsePsProcesses(list("comm"), list("command")).map((entry) => ({
    ...entry,
    cwd: cwds.get(entry.pid) ?? "",
  }));
}

function signalQuietly(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch {
    // Já saiu.
  }
}

/**
 * Para os processos da sessão de dev deixados por um worktree apagado deste
 * checkout, diz quais parou e limpa o registro do Git desses worktrees. A busca
 * de processos é POSIX; o `git worktree prune` roda em toda plataforma.
 */
export function reapOrphanedWorktrees(mainRoot, { parents = worktreeParentDirs(mainRoot) } = {}) {
  const find = () => findOrphanedProcesses(listUserProcesses(), parents);
  const orphans = find();
  if (orphans.length > 0) {
    for (const { pid } of orphans) signalQuietly(pid, "SIGTERM");
    sleepSync(1000);
    // Um PID que saiu no prazo pode já ser de outro programa: o SIGKILL só vai
    // a quem continua identificado como órfão.
    const remaining = new Set(find().map(({ pid }) => pid));
    for (const { pid } of orphans) if (remaining.has(pid)) signalQuietly(pid, "SIGKILL");
    const stopped = orphans.map(
      ({ pid, kind, worktree }) => `${kind} (PID ${pid}, ${basename(worktree)})`,
    );
    console.log(
      `Parei ${orphans.length} processo(s) deixados por worktrees apagados: ${stopped.join(", ")}.`,
    );
  }
  spawnSync("git", ["worktree", "prune"], { cwd: mainRoot, stdio: "ignore" });
  return orphans;
}

/**
 * Ponto de entrada de setup, cleanup e `worktree reap`, a partir de qualquer
 * checkout do repositório. Inclui o diretório de worktrees configurado
 * (`worktree config --set-dir`). É limpeza de melhor esforço: fora de um
 * repositório Git, ou se a listagem falhar, não faz nada em vez de derrubar o
 * comando que a chamou.
 */
export function reapDeletedWorktrees(root) {
  try {
    const mainRoot = mainWorktreePath(root);
    const parents = worktreeParentDirs(mainRoot);
    try {
      parents.push(resolveWorktreesRoot(mainRoot).path);
    } catch {
      // Configuração inválida: o `worktree config` já reclama dela.
    }
    return reapOrphanedWorktrees(mainRoot, { parents: [...new Set(parents)] });
  } catch {
    return [];
  }
}
