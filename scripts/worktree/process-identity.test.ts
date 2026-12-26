import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawnSync: vi.fn(),
}));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const response = (stdout: string) => ({
  pid: 123,
  output: [],
  stdout,
  stderr: "",
  status: 0,
  signal: null,
});

beforeEach(() => {
  vi.resetModules();
  vi.mocked(spawnSync).mockReset();
  Object.defineProperty(process, "platform", { value: "win32" });
});
afterEach(() => Object.defineProperty(process, "platform", platform));

it("consulta novamente PID externo e observa identidade substituída ou indisponível", async () => {
  vi.mocked(spawnSync)
    .mockReturnValueOnce(response("external-original"))
    .mockReturnValueOnce(response("external-reused"))
    .mockReturnValueOnce(response(""));
  const { readProcessIdentity } = await import("../lib/worktree/process-identity.mjs");
  const pid = process.pid + 1;
  const original = readProcessIdentity(pid);
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  const replaced = readProcessIdentity(pid);
  expect(replaced).toMatch(/^[a-f0-9]{64}$/);
  expect(replaced).not.toBe(original);
  expect(readProcessIdentity(pid)).toBeNull();
  expect(spawnSync).toHaveBeenCalledTimes(3);
});

it("no Linux, espera a linha de comando que o exec ainda não publicou (#1194)", async () => {
  Object.defineProperty(process, "platform", { value: "linux" });
  const { readProcessIdentity } = await import("../lib/worktree/process-identity.mjs");
  const actual = vi.mocked(readFileSync).getMockImplementation()!;
  let state = "S";
  let flags = 0;
  let commandLines: string[] = [];
  const reads = vi.fn(() => commandLines.shift() ?? "");
  vi.mocked(readFileSync).mockImplementation(((path: string) => {
    if (path === "/proc/sys/kernel/random/boot_id") return "boot\n";
    // Depois do nome e do estado, `flags` é o sexto campo e `starttime` o décimo nono.
    if (path === "/proc/123/stat")
      return `123 (node) ${state} ${"0 ".repeat(5)}${flags} ${"0 ".repeat(12)}4567 ${"0 ".repeat(10)}`;
    if (path === "/proc/123/cmdline") return reads();
    throw new Error(`leitura inesperada: ${path}`);
  }) as unknown as typeof readFileSync);
  let clock = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
  try {
    commandLines = ["bun\0install\0"];
    const published = readProcessIdentity(123);
    expect(published).toMatch(/^[a-f0-9]{64}$/);
    // Lida logo depois do spawn, a identidade é a mesma que o cleanup vai ler.
    commandLines = ["", "", "bun\0install\0"];
    expect(readProcessIdentity(123)).toBe(published);
    expect(reads).toHaveBeenCalledTimes(4);
    // Um zumbi não volta a ter argumentos: responde na hora, com outra identidade.
    state = "Z";
    const zombie = readProcessIdentity(123);
    expect(zombie).toMatch(/^[a-f0-9]{64}$/);
    expect(zombie).not.toBe(published);
    expect(reads).toHaveBeenCalledTimes(5);
    // Nem uma thread do kernel, que pode ter herdado o PID depois de um reboot.
    state = "I";
    flags = 0x00200040;
    expect(readProcessIdentity(123)).toBe(zombie);
    expect(reads).toHaveBeenCalledTimes(6);
    // Sem a linha no prazo, a identidade é ilegível, nunca uma errada.
    state = "S";
    flags = 0x00400000;
    reads.mockImplementation(() => {
      clock += 500;
      return "";
    });
    expect(readProcessIdentity(123)).toBeNull();
  } finally {
    now.mockRestore();
    vi.mocked(readFileSync).mockImplementation(actual);
  }
});

it("sonda POSIX distingue grupo ativo, zumbi e grupo diferente sem sinalizar", async () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  const { recordedGroupIsRunning } = await import("../lib/worktree/process-identity.mjs");
  vi.mocked(spawnSync).mockReturnValue(response("123 Z\n456 S"));
  expect(recordedGroupIsRunning(123)).toBe(false);
  vi.mocked(spawnSync).mockReturnValue(response("123 S\n123 Z"));
  expect(recordedGroupIsRunning(123)).toBe(true);
  // Líder zumbi com threads ainda saindo: a porta só fecha com a última delas.
  vi.mocked(spawnSync).mockReturnValue(response("123 Zl\n456 S"));
  expect(recordedGroupIsRunning(123)).toBe(true);
  vi.mocked(spawnSync).mockReturnValue({ ...response(""), status: 2 });
  expect(() => recordedGroupIsRunning(123)).toThrow(/verificar o grupo/);
});

const timedOut = { ...response(""), status: null, error: new Error("spawnSync ps ETIMEDOUT") };

it("grupo vazio com identidade do líder ilegível no prazo preserva o registro", async () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  const { readProcessIdentity, stopRecordedProcesses } =
    await import("../lib/worktree/process-identity.mjs");
  // O próprio processo faz o papel do líder vivo; o TERM não chega a ele.
  const kill = process.kill.bind(process);
  const signals = vi
    .spyOn(process, "kill")
    .mockImplementation((pid, signal) => (signal === "SIGTERM" ? true : kill(pid, signal)));
  let clock = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
  try {
    vi.mocked(spawnSync).mockReturnValue(response("leader"));
    const expected = readProcessIdentity(process.pid);
    let identityReads = 0;
    vi.mocked(spawnSync)
      .mockReset()
      .mockImplementation((_command, args) => {
        // `ps -g`: grupo lido vazio.
        if (args?.[0] === "-g") return response("");
        // `ps -p`: a parada confirma o líder duas vezes antes do TERM; depois
        // da espera começar, a leitura estoura e consome o prazo inteiro.
        identityReads += 1;
        if (identityReads <= 2) return response("leader");
        clock = 20_000;
        return timedOut;
      });
    await expect(
      stopRecordedProcesses({ pids: [process.pid], identities: { [process.pid]: expected } }),
    ).rejects.toThrow(/confirmar se o líder \d+ saiu/);
    expect(signals).toHaveBeenCalledWith(process.pid, "SIGTERM");
    expect(identityReads).toBe(3);
  } finally {
    now.mockRestore();
    signals.mockRestore();
  }
});

describe("parada no Windows", () => {
  const leader = 900_001;
  const child = 900_002;
  /** Árvore `leader` -> `child`; `killed` diz quem o `taskkill` de fato encerra. */
  async function stopTree({
    killed,
    listing = `${leader} 1 100\r\n${child} ${leader} 200\r\n900003 ${leader} 50`,
    later = listing ?? "",
  }: {
    killed: number[];
    listing?: string | null;
    later?: string;
  }) {
    const { readProcessIdentity, stopRecordedProcesses } =
      await import("../lib/worktree/process-identity.mjs");
    const alive = new Set([leader, child, 900_003]);
    let clock = 0;
    let listings = 0;
    let kills = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 1000));
    vi.spyOn(process, "kill").mockImplementation((pid) => {
      if (alive.has(pid)) return true;
      throw Object.assign(new Error("ausente"), { code: "ESRCH" });
    });
    vi.mocked(spawnSync).mockImplementation((command, args) => {
      if (command === "taskkill.exe") {
        kills += 1;
        for (const pid of killed) alive.delete(pid);
        return { ...response(""), status: killed.length === 2 ? 0 : 1 };
      }
      // A identidade consulta um PID; a árvore lista todos.
      if (args?.at(-1)?.includes("ProcessId=")) return response("identidade");
      listings += 1;
      if (listing === null) return { ...response(""), status: 1 };
      return response(listings === 1 ? listing : later);
    });
    const identities = { [leader]: readProcessIdentity(leader) };
    const record = { pids: [leader], identities };
    const result = stopRecordedProcesses(record);
    return { result, record, kills: () => kills };
  }
  afterEach(() => vi.restoreAllMocks());

  it("confirma a saída da árvore inteira antes de dar o processo por parado", async () => {
    const { result } = await stopTree({ killed: [leader, child] });
    await expect(result).resolves.toEqual([leader]);
  });

  it.each([
    ["o taskkill falha", [], new RegExp(`${leader}, ${child}`)],
    ["um filho sobrevive ao líder", [leader], new RegExp(`${child}`)],
  ])("preserva o registro quando %s", async (_case, killed, pids) => {
    const { result } = await stopTree({ killed: killed as number[] });
    await expect(result).rejects.toThrow(/preservando o registro/);
    await expect(result).rejects.toThrow(pids as RegExp);
  });

  it("a repetição ainda encontra o filho que sobreviveu ao líder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fnfe-survivors-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "registro.json");
    const { recordSurvivors, stopRecordedProcesses } =
      await import("../lib/worktree/process-identity.mjs");
    const { result, record } = await stopTree({ killed: [leader] });
    writeFileSync(file, JSON.stringify({ ...record, recordId: "geração" }));
    const error = await result.catch((reason) => reason);
    recordSurvivors(file, record, error.survivors);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.pids).toEqual([leader, child]);
    // Outra geração: o dono do registro antigo não apaga este ao sair.
    expect(saved.recordId).not.toBe("geração");
    // O líder já saiu; sem o filho no registro, isto daria tudo por parado.
    await expect(stopRecordedProcesses(saved)).rejects.toThrow(`${child}`);

    // O dono já tinha apagado o registro: ele volta com o sobrevivente.
    rmSync(file);
    recordSurvivors(file, record, error.survivors);
    expect(JSON.parse(readFileSync(file, "utf8")).pids).toEqual([leader, child]);

    // Registro de outro dev, gravado nesse meio-tempo, fica como está.
    const other = JSON.stringify({ pids: [leader], identities: { [leader]: "outro" } });
    writeFileSync(file, other);
    recordSurvivors(file, record, error.survivors);
    expect(readFileSync(file, "utf8")).toBe(other);
  });

  it("não diz que não há backend quando não consegue listar os processos", async () => {
    const { stopWorktreeBackends } = await import("../lib/worktree/convex-local.mjs");
    vi.mocked(spawnSync).mockReturnValue({ ...response(""), status: 1 });
    await expect(stopWorktreeBackends({ backendRoot: "C:\\w\\wt" })).rejects.toThrow(/listar/);
  });

  it("não confunde com o filho encerrado outro processo que herdou o PID dele", async () => {
    const { result } = await stopTree({
      killed: [leader],
      later: `${child} 1 999`,
    });
    await expect(result).resolves.toEqual([leader]);
  });

  it("backend órfão que o taskkill não encerra não passa por parado", async () => {
    const { stopWorktreeBackends } = await import("../lib/worktree/convex-local.mjs");
    const backendRoot = "C:\\w\\wt";
    vi.spyOn(process, "kill").mockReturnValue(true);
    vi.mocked(spawnSync).mockImplementation((command) =>
      command === "taskkill.exe"
        ? { ...response(""), status: 1 }
        : response(
            `${child} convex-local-backend.exe --local-storage ${backendRoot}\\.convex\\local\\default`,
          ),
    );
    await expect(stopWorktreeBackends({ backendRoot }, { timeoutMs: 0 })).rejects.toThrow(
      `continua rodando (PID ${child})`,
    );
  });

  it("não encerra nada se não consegue listar a árvore que teria de confirmar", async () => {
    const { result, kills } = await stopTree({ killed: [leader, child], listing: null });
    await expect(result).rejects.toThrow(/preservando o registro/);
    expect(kills()).toBe(0);
  });
});
