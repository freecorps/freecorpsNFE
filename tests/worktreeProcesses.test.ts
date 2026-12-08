import { expect, it } from "vite-plus/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { spawnOwnedProcess } from "../scripts/lib/worktree/owned-process.mjs";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backendPidsFromProcessList,
  stopWorktreeBackends,
} from "../scripts/lib/worktree/convex-local.mjs";
import { processIsRunning } from "../scripts/lib/worktree/exec.mjs";
import { worktreePaths } from "../scripts/lib/worktree/paths.mjs";
import { readProcessRecord, writeProcessRecord } from "../scripts/lib/worktree/state.mjs";
import {
  readProcessIdentity,
  recordedProcessIsRunning,
  stopRecordedProcesses,
} from "../scripts/lib/worktree/process-identity.mjs";

/**
 * Primeira linha do stdout de um filho sintético. É o sinal de prontidão destes
 * testes: chega só depois que o filho já roda o próprio código, sem prazo de
 * parede. Se o filho sair antes, ou o stdout fechar, a promessa rejeita com o
 * que ele escreveu. Um descendente vivo pode manter o pipe aberto sem nunca
 * escrever; por isso ela também rejeita quando `signal` aborta, que o Vitest
 * faz no timeout do teste, e o `finally` do teste roda de qualquer forma.
 */
function firstLine(child: ChildProcess, signal: AbortSignal, stream = child.stdout!) {
  return new Promise<string>((resolve, reject) => {
    let text = "";
    const settle = (done: () => void) => {
      stream.off("data", onData);
      stream.off("end", onGone);
      stream.off("error", onError);
      child.off("exit", onGone);
      signal.removeEventListener("abort", onAbort);
      done();
    };
    const onAbort = () =>
      settle(() =>
        reject(new Error(`Interrompido antes da linha de prontidão: ${JSON.stringify(text)}`)),
      );
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort);
    const onData = (chunk: Buffer) => {
      text += chunk;
      const end = text.indexOf("\n");
      if (end >= 0) settle(() => resolve(text.slice(0, end)));
    };
    const onGone = () =>
      settle(() =>
        reject(new Error(`O filho saiu antes de ficar pronto: ${JSON.stringify(text)}`)),
      );
    const onError = (error: Error) => settle(() => reject(error));
    stream.on("data", onData);
    stream.once("end", onGone);
    stream.once("error", onError);
    child.once("exit", onGone);
  });
}

it("cleanup preserva PID reutilizado e só encerra o processo com identidade confirmada", async ({
  signal,
  onTestFinished,
}) => {
  const child = spawnOwnedProcess(
    process.execPath,
    ["-e", "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"],
    {
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const exited = once(child, "exit");
  const root = mkdtempSync(join(tmpdir(), "fnfe-process-test-"));
  // Roda mesmo quando o teste esgota o tempo, ao contrário de um `finally`.
  onTestFinished(async () => {
    child.kill();
    await exited;
    rmSync(root, { recursive: true, force: true });
  });
  // Fora do Windows, `pid` é o líder de grupo e a linha vem do filho dele:
  // a identidade é lida com os dois processos já rodando o próprio código.
  expect(await firstLine(child, signal)).toBe("ready");
  const pid = child.pid!;
  const identity = readProcessIdentity(pid);
  expect(identity).toMatch(/^[a-f0-9]{64}$/);
  const stale = { pids: [pid], identities: { [pid]: "previous-process" } };
  expect(recordedProcessIsRunning(stale, pid)).toBe(false);
  expect(await stopRecordedProcesses(stale)).toEqual([]);
  expect(processIsRunning(pid)).toBe(true);
  await expect(stopRecordedProcesses({ pids: [pid] })).rejects.toThrow(/identidade/);
  expect(processIsRunning(pid)).toBe(true);
  const paths = worktreePaths(root);
  mkdirSync(paths.convexDir);
  writeFileSync(paths.processFile, JSON.stringify({ ...stale, cwd: root, pid }));
  writeProcessRecord(paths, { cwd: root, pid, pids: [pid] }, stale.identities);
  expect(readProcessRecord(paths).identities[pid]).toBe("previous-process");
  expect(await stopRecordedProcesses(readProcessRecord(paths))).toEqual([]);
  expect(processIsRunning(pid)).toBe(true);
  writeProcessRecord(paths, { cwd: root, pid, pids: [pid] });
  const record = readProcessRecord(paths);
  expect(record.identities[pid]).toBe(identity);
  expect(recordedProcessIsRunning(record, pid)).toBe(true);
  expect(await stopRecordedProcesses(record)).toEqual([pid]);
  await exited;
  expect(processIsRunning(pid)).toBe(false);
}, 30000);

it("acha só os backends cujo banco fica dentro deste worktree", () => {
  // Só a raiz do banco importa; `worktreePaths` resolveria `/w/wt` para `C:\w\wt` no Windows.
  const posix = { backendRoot: "/w/wt" };
  const storage = (root: string) => `${root}/.convex/local/default/convex_local_storage`;
  const backend = "/home/dev/.cache/convex/binaries/x/convex-local-backend --port 3210";
  expect(
    backendPidsFromProcessList(
      [
        `  101 ${backend} --local-storage ${storage("/w/wt")} /w/wt/.convex/local/default/db.sqlite3`,
        // Outro worktree com o mesmo prefixo de caminho.
        `  102 ${backend} --local-storage ${storage("/w/wt-2")} /w/wt-2/db.sqlite3`,
        // Backend de outro projeto na máquina.
        `  103 ${backend} --local-storage /outro/projeto/.convex/local/default/s /outro/db`,
        // Processo que só menciona o caminho, sem ser backend.
        `  104 /usr/bin/node script.js --local-storage ${storage("/w/wt")}`,
        "  linha malformada",
      ],
      posix,
      "linux",
    ),
  ).toEqual([101]);

  // No Windows a caixa do caminho varia entre shells e o CIM pode citar o argumento.
  const windows = { backendRoot: "C:\\w\\wt" };
  const root = windows.backendRoot;
  expect(
    backendPidsFromProcessList(
      [
        `7 "C:\\cache\\convex-local-backend.exe" --local-storage "${root.toUpperCase()}\\.convex\\local\\default\\s"`,
        `8 C:\\cache\\convex-local-backend.exe --local-storage ${root}-2\\.convex\\local\\default\\s`,
      ],
      windows,
      "win32",
    ),
  ).toEqual([7]);
});

it.skipIf(process.platform === "win32")(
  "encerra o backend órfão deste worktree e preserva o de outro",
  async ({ signal, onTestFinished }) => {
    const base = mkdtempSync(join(tmpdir(), "fnfe-backend-test-"));
    const own = worktreePaths(join(base, "wt"));
    const other = worktreePaths(join(base, "wt-2"));
    // Processos que imitam a linha de comando do backend local do Convex.
    const fake = (root: string) =>
      spawn(
        process.execPath,
        [
          "-e",
          "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)",
          "convex-local-backend",
          "--local-storage",
          join(root, ".convex", "local", "default", "convex_local_storage"),
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
    const children = [fake(own.backendRoot), fake(other.backendRoot)];
    const exits = children.map((child) => once(child, "exit"));
    onTestFinished(async () => {
      for (const child of children) child.kill("SIGKILL");
      await Promise.all(exits);
      rmSync(base, { recursive: true, force: true });
    });
    // A busca lê a linha de comando no `ps`; o filho que já escreveu a
    // linha de prontidão terminou o exec e mostra a linha completa.
    await Promise.all(children.map((child) => firstLine(child, signal)));
    const [ownPid, otherPid] = children.map((child) => child.pid!);
    expect(await stopWorktreeBackends(own)).toEqual([ownPid]);
    await exits[0];
    expect(processIsRunning(ownPid)).toBe(false);
    expect(processIsRunning(otherPid)).toBe(true);
  },
  30000,
);

// O recurso observável é um socket real. A folha ignora TERM, então matar só o
// CLI (ou esperar só a saída dele) não satisfaz a asserção.
async function canBind(port: number) {
  const server = createServer();
  return new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

it.skipIf(process.platform === "win32").for(["alive", "exited", "unowned-control"])(
  "grupo próprio e porta real: %s",
  { timeout: 30000 },
  async (mode, { signal, onTestFinished }) => {
    const exitCli = mode !== "alive";
    const root = mkdtempSync(join(tmpdir(), "fnfe-owned-group-"));
    const release = join(root, "exit");
    // A folha anuncia PID e porta no stdout herdado, depois do listen. A
    // limpeza do teste a encerra pela identidade. O limite de 5 min é só uma
    // rede de segurança se o processo do teste morrer antes; fica muito acima
    // do timeout de 30 s, para que um teste lento sob carga não veja o grupo
    // "sem dono" esvaziar antes da recusa que o caso prova, como podia
    // acontecer com o limite antigo de 15 s.
    const leaf = `
      const net = require('node:net');
      process.on('SIGTERM', () => {});
      const server = net.createServer().listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({pid: process.pid, port: server.address().port}) + '\\n');
      });
      setTimeout(() => process.exit(), 300000);
    `;
    const owner = launchCli(mode, leaf, release);
    const exited = once(owner, "exit");
    let leafRecord: { pid: number; identity: string | null } | undefined;
    // Roda mesmo quando o teste esgota o tempo, ao contrário de um `finally`.
    onTestFinished(async () => {
      try {
        owner.kill("SIGTERM");
        await exited;
        // Só a folha sintética capturada, e só com identidade lida.
        const identity = leafRecord?.identity;
        if (identity && readProcessIdentity(leafRecord!.pid) === identity) {
          try {
            process.kill(leafRecord!.pid, "SIGKILL");
          } catch (error) {
            // Saiu entre a leitura da identidade e o sinal.
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
    const resource = JSON.parse(await firstLine(owner, signal));
    const pid = owner.pid!;
    const record = { pids: [pid], identities: { [pid]: readProcessIdentity(pid) } };
    leafRecord = { pid: resource.pid, identity: readProcessIdentity(resource.pid) };
    expect(await canBind(resource.port)).toBe(false);
    // Um registro antigo preserva o substituto vivo e o recurso dele.
    await stopRecordedProcesses({ pids: [pid], identities: { [pid]: "old-owner" } });
    expect(await canBind(resource.port)).toBe(false);
    if (exitCli) {
      writeFileSync(release, "exit");
      await exited;
    }
    if (mode === "unowned-control") {
      expect(await canBind(resource.port)).toBe(false);
      await expect(stopRecordedProcesses(record)).rejects.toThrow(/ainda possui processos/);
      return;
    }
    // Com o líder vivo, a parada tem de confirmá-lo; se devolvesse [] por
    // engano, o `await exited` abaixo só falharia no timeout do teste.
    expect(await stopRecordedProcesses(record)).toEqual(exitCli ? [] : [pid]);
    await exited;
    expect(await canBind(resource.port)).toBe(true);
    expect(await stopRecordedProcesses(record)).toEqual([]);
    expect(await canBind(resource.port)).toBe(true);
  },
);

// CLI sintético que cria `leaf` com o stdout herdado e sai quando `release`
// existe. Com supervisor, o stdout passa por ele; sem, o CLI é o processo
// lançado. Um stdin herdado não serviria de vigia da folha: o Node fecha o
// stdin de um filho quando ele sai, e o CLI sai de propósito em dois casos.
function launchCli(mode: string, leaf: string, release: string) {
  const cli = `
    const {spawn} = require('node:child_process'), fs = require('node:fs');
    const leaf = spawn(process.execPath, ['-e', ${JSON.stringify(leaf)}], {stdio:['ignore','inherit','ignore']});
    leaf.unref();
    leaf.on('exit', (code) => process.stderr.write(JSON.stringify({cli: process.pid, leafExit: code}) + '\\n'));
    setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) process.exit(); }, 10);
  `;
  const launch = mode === "unowned-control" ? spawn : spawnOwnedProcess;
  return launch(process.execPath, ["-e", cli], {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
}

// A folha cai antes da linha de prontidão e o CLI continua vivo com o pipe
// aberto: a espera tem de terminar pelo `signal`, e a limpeza não pode
// depender da linha para encerrar o supervisor e o CLI.
it.skipIf(process.platform === "win32")(
  "folha que sai sem a linha de prontidão não prende o teste nem deixa processos",
  async ({ signal, onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "fnfe-owned-group-"));
    const owner = launchCli("alive", "process.exit(3)", join(root, "exit"));
    const exited = once(owner, "exit");
    onTestFinished(async () => {
      owner.kill("SIGKILL");
      await exited;
      rmSync(root, { recursive: true, force: true });
    });
    // Faz o papel do timeout do Vitest, que aborta o `signal` do teste.
    const timeout = new AbortController();
    const ready = firstLine(owner, timeout.signal);
    // O CLI avisa no stderr que a folha saiu; o stdout segue aberto por ele.
    const report = JSON.parse(await firstLine(owner, signal, owner.stderr!));
    expect(report.leafExit).toBe(3);
    timeout.abort();
    await expect(ready).rejects.toThrow(/Interrompido antes da linha de prontidão/);
    expect(processIsRunning(report.cli)).toBe(true);
    // A mesma parada da limpeza dos casos acima.
    owner.kill("SIGTERM");
    await exited;
    // O CLI é filho do supervisor, que só sai depois de colhê-lo.
    expect(processIsRunning(report.cli)).toBe(false);
  },
  30000,
);

it.skipIf(process.platform === "win32").each([
  ["process.exit(7)", 7, null],
  ['process.kill(process.pid, "SIGUSR2")', null, "SIGUSR2"],
])("supervisor repassa o desfecho do CLI: %s", async (code, exitCode, signalCode) => {
  const owner = spawnOwnedProcess(process.execPath, ["-e", code], { stdio: "ignore" });
  const [actualCode, actualSignal] = await once(owner, "exit");
  expect([actualCode, actualSignal]).toEqual([exitCode, signalCode]);
});
