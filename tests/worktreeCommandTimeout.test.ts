import { afterEach, expect, it, vi } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convexRun } from "../scripts/lib/worktree/convex-local.mjs";
import { worktreePaths } from "../scripts/lib/worktree/paths.mjs";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("encerra um CLI local bloqueado e devolve o controle para a limpeza", () => {
  const root = mkdtempSync(join(tmpdir(), "fnfe-worktree-timeout-"));
  roots.push(root);
  // O CLI roda com cwd no backend da plataforma do worktree.
  mkdirSync(join(root, "platform"));
  const cli = join(root, "hung-cli.mjs");
  // The fallback exit keeps the regression test finite before the fix.
  writeFileSync(cli, "process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 20000);");
  let cleanupReached = false;
  try {
    expect(() =>
      convexRun({ ...worktreePaths(root), nodeExecutable: process.execPath, convexCli: cli }, [], {
        capture: true,
        timeoutMs: 1000,
      }),
    ).toThrow("O comando excedeu o limite de 1000 ms.");
  } finally {
    cleanupReached = true;
  }
  expect(cleanupReached).toBe(true);
  // Quem dá o PID é o spawn, não o filho: com a máquina ocupada, o limite pode encerrar o CLI antes
  // da primeira linha dele. O sinal prova que foi o limite; a saída própria do CLI não tem sinal.
  expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    [cli],
    expect.objectContaining({ timeout: 1000, killSignal: "SIGKILL" }),
  );
  const { pid, signal, status } = vi.mocked(spawnSync).mock.results[0]!.value;
  expect({ signal, status }).toEqual({ signal: "SIGKILL", status: null });
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow();
});
