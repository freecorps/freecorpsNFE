import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanup, dev } from "../lib/worktree/session.mjs";
import { ownsOperation, readOperation } from "../lib/worktree/operation.mjs";
import * as platformPaths from "../lib/worktree/paths.mjs";
import { readProcessRecord, writeProcessRecord } from "../lib/worktree/state.mjs";
import { stopRecordedProcesses } from "../lib/worktree/process-identity.mjs";
import {
  spawnConvexDev,
  stopWorktreeBackends,
  waitForBackend,
} from "../lib/worktree/convex-local.mjs";
import { syncWorktree } from "../lib/worktree/sync.mjs";
import { processIsRunning } from "../lib/worktree/exec.mjs";
import { stopSyntheticChildren } from "../../tests/helpers/worktree-children";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
vi.mock("../lib/worktree/state.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/state.mjs")>()),
  assertLinkedWorktree: vi.fn(),
}));
vi.mock("../lib/worktree/readiness.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/readiness.mjs")>()),
  waitForObservedSetup: vi.fn(async () => ({
    setup: { state: "unobserved" },
    configuration: { state: "present" },
  })),
}));
vi.mock("../lib/worktree/deployment.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/deployment.mjs")>()),
  readLocalConfig: vi.fn(() => ({
    deploymentName: "local-synthetic",
    ports: { cloud: 3210, site: 3211 },
    adminKey: "synthetic",
  })),
}));
vi.mock("../lib/worktree/registry.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/registry.mjs")>()),
  resolveConvexPort: vi.fn(async () => 3210),
  resolveFrontendPort: vi.fn(async () => 5205),
}));
vi.mock("../lib/worktree/env-file.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/env-file.mjs")>()),
  ensureBackendEnvFile: vi.fn(),
  writeRuntimeEnv: vi.fn(),
  readEnvFile: vi.fn(() => new Map()),
}));
vi.mock("../lib/worktree/sync.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/sync.mjs")>()),
  syncWorktree: vi.fn(async () => {}),
}));
vi.mock("../lib/worktree/convex-local.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/convex-local.mjs")>()),
  stopWorktreeBackends: vi.fn(async () => []),
  syncBackendEnvironment: vi.fn(),
  spawnConvexDev: vi.fn(),
  waitForBackend: vi.fn(),
}));
vi.mock("../lib/worktree/process-identity.mjs", async (original) => {
  const actual = await original<typeof import("../lib/worktree/process-identity.mjs")>();
  return { ...actual, stopRecordedProcesses: vi.fn(actual.stopRecordedProcesses) };
});
const children: ChildProcess[] = [];
const roots: string[] = [];
function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function synthetic(code = "setInterval(() => {}, 1000)") {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  const child = actual.spawn(process.execPath, ["-e", code], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  await once(child, "spawn");
  return child;
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "fnfe-dev-session-"));
  roots.push(root);
  const paths = platformPaths.worktreePaths(root);
  mkdirSync(paths.convexDir);
  return paths;
}
/** A parada que a sessão pede: só filhos sintéticos, até o `exit` de cada um. */
const stopSynthetic = (record: Parameters<typeof stopRecordedProcesses>[0]) =>
  stopSyntheticChildren(children, record);
beforeEach(() => {
  vi.mocked(stopRecordedProcesses).mockImplementation(stopSynthetic);
});
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  vi.restoreAllMocks();
  vi.resetAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.each(["during", "none"])(
  "a parada encerra só os próprios filhos com substituição %s da limpeza",
  async (replacementAt) => {
    const paths = fixture();
    const backend = await synthetic();
    const frontend = await synthetic(
      'process.stdin.once("data", () => console.log("http://localhost:5205/")); setInterval(() => {}, 1000)',
    );
    const foreign = await synthetic();
    vi.mocked(spawnConvexDev).mockReturnValueOnce(backend);
    vi.mocked(waitForBackend).mockResolvedValueOnce({
      deploymentName: "local-synthetic",
      ports: { cloud: 3210, site: 3211 },
      adminKey: "synthetic",
    });
    vi.mocked(spawn).mockImplementationOnce(() => {
      queueMicrotask(() => frontend.stdin!.write("ready"));
      return frontend;
    });
    let replacementRecord: ReturnType<typeof readProcessRecord>;
    let replacementLock: string | undefined;
    {
      const controller = new AbortController();
      const ready = latch();
      const stopping = latch();
      const releaseStop = latch();
      const done = dev({
        root: paths.root,
        signal: controller.signal,
        onReady: ready.release,
      });
      await ready.promise;
      const owned = readProcessRecord(paths);
      const replace = () => {
        replacementRecord = writeProcessRecord(paths, { cwd: paths.root, pid: foreign.pid });
        replacementLock = JSON.stringify({
          ...readOperation(paths),
          command: "dev",
          runId: randomUUID(),
        });
        writeFileSync(join(paths.convexDir, "worktree-operation.lock"), replacementLock);
      };
      if (replacementAt === "before") replace();
      vi.mocked(stopRecordedProcesses).mockImplementationOnce(async (record) => {
        expect(record).toEqual(owned);
        if (replacementAt === "during") replace();
        stopping.release();
        await releaseStop.promise;
        return stopSynthetic(record);
      });
      let finished = false;
      void done.then(() => {
        finished = true;
      });
      controller.abort();
      await stopping.promise;
      controller.abort();
      controller.abort();
      expect(finished).toBe(false);
      expect(processIsRunning(foreign.pid)).toBe(true);
      releaseStop.release();
      await done;
      expect(stopRecordedProcesses).toHaveBeenCalledOnce();
      expect(backend.exitCode !== null || backend.signalCode !== null).toBe(true);
      expect(frontend.exitCode !== null || frontend.signalCode !== null).toBe(true);
      expect(processIsRunning(foreign.pid)).toBe(true);
      if (replacementAt === "none") expect(readProcessRecord(paths)).toBeNull();
      else {
        expect(readProcessRecord(paths)).toEqual(replacementRecord);
        expect(ownsOperation(paths, ["dev"])).toBe(false);
      }
    }
    if (replacementAt === "none") expect(readOperation(paths).state).toBe("idle");
    else
      expect(readFileSync(join(paths.convexDir, "worktree-operation.lock"), "utf8")).toBe(
        replacementLock,
      );
  },
  30000,
);

/** Um dev sem `signal`, como o do terminal: só os sinais do processo o encerram. */
async function terminalDev(paths: ReturnType<typeof platformPaths.worktreePaths>) {
  const backend = await synthetic();
  const frontend = await synthetic(
    'process.stdin.once("data", () => console.log("http://localhost:5205/")); setInterval(() => {}, 1000)',
  );
  vi.mocked(spawnConvexDev).mockReturnValueOnce(backend);
  vi.mocked(spawn).mockImplementationOnce(() => {
    queueMicrotask(() => frontend.stdin!.write("ready"));
    return frontend;
  });
  const ready = latch();
  return {
    backend,
    frontend,
    ready: ready.promise,
    done: dev({ root: paths.root, onReady: ready.release }),
  };
}
const synthesized = {
  deploymentName: "local-synthetic",
  ports: { cloud: 3210, site: 3211 },
  adminKey: "synthetic",
};

it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
  "%s no dev pronto encerra os filhos, apaga o registro e solta o lock",
  async (signal) => {
    const paths = fixture();
    const before = process.listenerCount(signal);
    vi.mocked(waitForBackend).mockResolvedValueOnce(synthesized);
    const session = await terminalDev(paths);
    await session.ready;
    expect(process.listenerCount(signal)).toBe(before + 1);
    process.emit(signal, signal);
    await session.done;
    expect(processIsRunning(session.backend.pid)).toBe(false);
    expect(processIsRunning(session.frontend.pid)).toBe(false);
    expect(readProcessRecord(paths)).toBeNull();
    expect(readOperation(paths).state).toBe("idle");
    expect(process.listenerCount(signal)).toBe(before);
  },
  30000,
);

it.each(["backend", "frontend"])(
  "SIGHUP enquanto o %s sobe encerra o que já nasceu e solta o lock",
  async (stage) => {
    const paths = fixture();
    const before = process.listenerCount("SIGHUP");
    const waiting = latch();
    const backend = await synthetic();
    const frontend = await synthetic();
    vi.mocked(spawnConvexDev).mockReturnValueOnce(backend);
    vi.mocked(waitForBackend).mockImplementationOnce(async (_paths, _child, options) => {
      if (stage === "frontend") return synthesized;
      waiting.release();
      return new Promise((_resolve, reject) => {
        options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason));
      });
    });
    vi.mocked(spawn).mockImplementationOnce(() => {
      queueMicrotask(waiting.release);
      return frontend;
    });
    const done = dev({ root: paths.root });
    await waiting.promise;
    expect(process.listenerCount("SIGHUP")).toBe(before + 1);
    process.emit("SIGHUP", "SIGHUP");
    await expect(done).rejects.toThrow(/SIGHUP/);
    expect(processIsRunning(backend.pid)).toBe(false);
    // Na fase do backend o frontend nem chega a nascer.
    expect(spawn).toHaveBeenCalledTimes(stage === "frontend" ? 1 : 0);
    expect(processIsRunning(frontend.pid)).toBe(stage === "backend");
    expect(readProcessRecord(paths)).toBeNull();
    expect(readOperation(paths).state).toBe("idle");
    expect(process.listenerCount("SIGHUP")).toBe(before);
  },
  30000,
);

it("cancelamento no startup espera a etapa em curso e não inicia o dev", async () => {
  const paths = fixture();
  const entered = latch();
  const release = latch();
  vi.mocked(syncWorktree).mockImplementationOnce(async () => {
    entered.release();
    await release.promise;
  });
  const controller = new AbortController();
  const done = dev({ root: paths.root, signal: controller.signal });
  await entered.promise;
  controller.abort();
  controller.abort();
  expect(readOperation(paths).command).toBe("dev");
  expect(readOperation(paths).state).toBe("running");
  release.release();
  await expect(done).rejects.toBe(controller.signal.reason);
  expect(spawnConvexDev).not.toHaveBeenCalled();
  expect(stopRecordedProcesses).not.toHaveBeenCalled();
  expect(readOperation(paths).state).toBe("idle");
});

/** Um lock de dev como o que `withOperation` grava, com o dono informado. */
async function devLock(paths: ReturnType<typeof platformPaths.worktreePaths>, owner: ChildProcess) {
  const { readProcessIdentity } = await vi.importActual<
    typeof import("../lib/worktree/process-identity.mjs")
  >("../lib/worktree/process-identity.mjs");
  const record = {
    version: 1,
    runId: randomUUID(),
    pid: owner.pid,
    identity: readProcessIdentity(owner.pid!),
    command: "dev",
    startedAt: "2026-11-04T12:00:00.000Z",
    outcome: "running",
  };
  writeFileSync(join(paths.convexDir, "worktree-operation.lock"), JSON.stringify(record));
  return record;
}

it("cleanup libera o lock de um dev que morreu sem soltá-lo, depois de parar os filhos", async () => {
  const paths = fixture();
  const owner = await synthetic();
  await devLock(paths, owner);
  // O filho continua vivo depois que o dono morre, como o Vite e o Convex de
  // um dev encerrado à força.
  const orphan = await synthetic();
  writeProcessRecord(paths, { cwd: paths.root, pid: orphan.pid, pids: [orphan.pid] });
  const ownerExited = once(owner, "exit");
  owner.kill("SIGKILL");
  await ownerExited;
  expect(readOperation(paths).state).toBe("interrupted");
  vi.mocked(stopRecordedProcesses).mockImplementationOnce(async (record) => {
    expect(readOperation(paths).state).toBe("interrupted");
    return stopSynthetic(record);
  });

  await cleanup({ root: paths.root, quiet: true });

  expect(orphan.exitCode ?? orphan.signalCode).not.toBeNull();
  expect(processIsRunning(orphan.pid!)).toBe(false);
  expect(readProcessRecord(paths)).toBeNull();
  expect(readOperation(paths).state).toBe("idle");
}, 30000);

it("cleanup mantém o lock de um dev morto se o backend dele não para", async () => {
  const paths = fixture();
  const owner = await synthetic();
  await devLock(paths, owner);
  const ownerExited = once(owner, "exit");
  owner.kill("SIGKILL");
  await ownerExited;
  // O dono morreu antes de registrar o backend: só a varredura o alcança.
  vi.mocked(stopWorktreeBackends).mockRejectedValueOnce(new Error("backend continua rodando"));
  await expect(cleanup({ root: paths.root, quiet: true })).rejects.toThrow("continua rodando");
  expect(readOperation(paths).state).toBe("interrupted");
  vi.mocked(stopWorktreeBackends).mockResolvedValueOnce([]);
  await cleanup({ root: paths.root, quiet: true });
  expect(readOperation(paths).state).toBe("idle");
}, 30000);

it("a causa da falha do dev não some quando a parada também falha", async () => {
  const paths = fixture();
  const backend = await synthetic();
  vi.mocked(spawnConvexDev).mockReturnValueOnce(backend);
  vi.mocked(waitForBackend).mockRejectedValueOnce(new Error("backend não subiu"));
  vi.mocked(stopRecordedProcesses).mockRejectedValueOnce(new Error("parada não confirmada"));
  const printed = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(dev({ root: paths.root })).rejects.toThrow("backend não subiu");
  expect(printed).toHaveBeenCalledWith("parada não confirmada");
  expect(readProcessRecord(paths)?.pids).toEqual([backend.pid]);
});

it("cleanup que deixou um filho vivo mantém o lock e o procura na repetição", async () => {
  const paths = fixture();
  const owner = await synthetic();
  await devLock(paths, owner);
  const leader = await synthetic();
  const survivor = await synthetic();
  writeProcessRecord(paths, { cwd: paths.root, pid: leader.pid, pids: [leader.pid] });
  const ownerExited = once(owner, "exit");
  owner.kill("SIGKILL");
  await ownerExited;
  vi.mocked(stopRecordedProcesses).mockImplementationOnce(async (record) => {
    await stopSynthetic(record);
    throw Object.assign(new Error("sobrou um filho"), {
      survivors: { [survivor.pid!]: "identidade-do-filho" },
    });
  });

  await expect(cleanup({ root: paths.root, quiet: true })).rejects.toThrow("sobrou um filho");
  expect(readOperation(paths).state).toBe("interrupted");
  expect(processIsRunning(survivor.pid)).toBe(true);
  // O filho que sobrou pode ser o backend, que a varredura encerra pelo banco.
  expect(stopWorktreeBackends).toHaveBeenCalledOnce();

  await cleanup({ root: paths.root, quiet: true });
  expect(processIsRunning(survivor.pid)).toBe(false);
  expect(readProcessRecord(paths)).toBeNull();
  expect(readOperation(paths).state).toBe("idle");
}, 30000);

it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
  "`bun run dev` repassa %s à sessão e espera ela terminar",
  async (signal) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "fnfe-dev-signal-")));
    roots.push(base);
    const linked = join(base, "linked");
    const identity = ["-c", "user.name=Teste", "-c", "user.email=teste@example.com"];
    for (const args of [
      ["init", "-q", "-b", "main"],
      [...identity, "-c", "commit.gpgsign=false", "commit", "-qm", "base", "--allow-empty"],
      ["worktree", "add", "-q", "-b", "linked", linked],
    ])
      execFileSync("git", args, { cwd: base, stdio: "pipe" });
    cpSync(resolve("scripts/lib"), join(linked, "scripts/lib"), { recursive: true });
    cpSync(resolve("scripts/worktree/dev.mjs"), join(linked, "scripts/worktree/dev.mjs"));
    writeFileSync(
      join(linked, "package.json"),
      JSON.stringify({ private: true, scripts: { "worktree:dev": "bun sessao.mjs" } }),
    );
    // Faz o papel da sessão: diz o sinal que recebeu e só então termina.
    writeFileSync(
      join(linked, "sessao.mjs"),
      `for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
        process.on(signal, () => { console.log("recebi " + signal); process.exit(0); });
      setInterval(() => {}, 1000);
      console.log("sessao pronta");`,
    );
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const child = actual.spawn("bun", ["scripts/worktree/dev.mjs"], {
      cwd: linked,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let output = "";
    const ready = latch();
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += chunk;
        if (output.includes("sessao pronta")) ready.release();
      });
    const closed = once(child, "close");
    await Promise.race([ready.promise, closed]);
    expect(output).toContain("sessao pronta");
    child.kill(signal);
    await closed;
    expect(output).toContain(`recebi ${signal}`);
  },
  30000,
);
