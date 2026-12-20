import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { spawnSync } from "node:child_process";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawnSync: vi.fn(),
}));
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
