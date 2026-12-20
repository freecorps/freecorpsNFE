import type { ChildProcess } from "node:child_process";

type ProcessRecord = {
  pid?: number;
  pids?: number[];
  identities?: Record<string | number, string | null>;
};

const isRunning = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/**
 * Substituto de `stopRecordedProcesses` para os testes de sessão e limpeza do
 * worktree: encerra os PIDs do registro que são filhos sintéticos do próprio
 * teste e só devolve depois do evento `exit` de cada um. A parada real sonda
 * `/proc`, `ps` e o PowerShell com prazos de parede e falhava sob a carga do
 * CI (#310); ela tem prova própria com processos reais em
 * tests/worktreeProcesses.test.ts e scripts/worktree/process-identity.test.ts.
 * Um PID que não é filho do teste falha, para que a sessão nunca pareça parar
 * um processo alheio.
 */
export async function stopSyntheticChildren(
  children: readonly ChildProcess[],
  record: ProcessRecord,
): Promise<number[]> {
  const stopped: number[] = [];
  for (const pid of new Set(record.pids ?? [record.pid])) {
    // Como a parada real, recusa PID sem identidade registrada. Só a chave
    // conta: o valor pode ser null quando a sonda do PowerShell esgota sob carga.
    if (!record.identities || !Object.hasOwn(record.identities, String(pid)))
      throw new Error(`O PID ${pid} não tem identidade registrada.`);
    const matches = children.filter((candidate) => candidate.pid === pid);
    const child = matches.find(isRunning) ?? matches[0];
    if (!child) throw new Error(`O PID ${pid} não é filho sintético deste teste.`);
    if (!isRunning(child)) continue;
    // `events.once` rejeitaria num "error" sintético; aqui só importa a saída.
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;
    stopped.push(pid!);
  }
  return stopped;
}
