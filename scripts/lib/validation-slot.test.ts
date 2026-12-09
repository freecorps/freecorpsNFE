import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireValidationLock, recordedOwnerIsRunning } from "./validation-lock.mjs";
import { acquireValidationSlot, runInValidationQueue } from "./validation-slot.mjs";

let directory: string;
let root: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "validation-slot-"));
  root = mkdtempSync(join(tmpdir(), "validation-checkout-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

const owner = () => readFileSync(join(directory, "slot/owner.json"), "utf8");
const neverWait = () => {
  throw new Error("Esperou com a vaga livre");
};

describe("fila de validações da máquina", () => {
  it("ocupa a vaga com o dono gravado e a libera", () => {
    const release = acquireValidationSlot({ root, directory, wait: neverWait, log: () => {} });
    expect(JSON.parse(owner())).toMatchObject({
      schemaVersion: 1,
      pid: process.pid,
      checkout: root,
    });
    release();
    expect(existsSync(join(directory, "slot"))).toBe(false);
    acquireValidationSlot({ root, directory, wait: neverWait, log: () => {} })();
  });

  it("espera a validação ativa terminar, avisando uma vez", () => {
    const first = acquireValidationSlot({ root: "outro", directory, wait: neverWait });
    const lines: string[] = [];
    let waits = 0;
    const release = acquireValidationSlot({
      root,
      directory,
      log: (line) => lines.push(line),
      isRunning: () => true,
      wait: () => {
        if (++waits === 3) first();
      },
    });
    expect(waits).toBe(3);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`Validação na fila`);
    expect(lines[0]).toContain("outro");
    expect(JSON.parse(owner()).checkout).toBe(root);
    release();
  });

  it.each([
    ["dono encerrado", JSON.stringify({ schemaVersion: 1, pid: 99999999, identity: "x" })],
    ["dono ilegível", "{"],
  ])("retoma a vaga de um %s sem esperar", (_case, contents) => {
    mkdirSync(join(directory, "slot"), { recursive: true });
    writeFileSync(join(directory, "slot/owner.json"), contents);
    const release = acquireValidationSlot({ root, directory, wait: neverWait, log: () => {} });
    expect(JSON.parse(owner()).pid).toBe(process.pid);
    release();
  });

  it("dono vivo que não conseguiu gravar a identidade continua vivo", () => {
    expect(recordedOwnerIsRunning({ pid: process.pid, identity: null })).toBe(true);
    expect(recordedOwnerIsRunning({ pid: 99999999, identity: null })).toBe(false);
  });

  it("reconfere a identidade periodicamente e retoma a vaga de um PID reaproveitado", () => {
    mkdirSync(join(directory, "slot"), { recursive: true });
    writeFileSync(
      join(directory, "slot/owner.json"),
      JSON.stringify({ schemaVersion: 1, pid: 4242, identity: "antigo" }),
    );
    let checks = 0;
    const release = acquireValidationSlot({
      root,
      directory,
      log: () => {},
      wait: () => {},
      // O PID segue existindo, mas a partir da segunda conferência é outro programa.
      isRunning: () => ++checks === 1,
      pidExists: () => true,
    });
    expect(checks).toBe(2);
    expect(JSON.parse(owner()).pid).toBe(process.pid);
    release();
  });

  it("confere a identidade do dono uma vez e depois só o PID", () => {
    const first = acquireValidationSlot({ root: "outro", directory, wait: neverWait });
    let checks = 0;
    let pids = 0;
    let waits = 0;
    const release = acquireValidationSlot({
      root,
      directory,
      log: () => {},
      isRunning: () => (++checks, true),
      pidExists: () => (++pids, true),
      wait: () => {
        if (++waits === 4) first();
      },
    });
    expect([checks, pids]).toEqual([1, 3]);
    release();
  });

  it("a liberação não apaga a vaga que outro processo retomou", () => {
    const release = acquireValidationSlot({ root, directory, wait: neverWait });
    const other = JSON.stringify({ schemaVersion: 1, token: "outro", pid: 1, checkout: "outro" });
    writeFileSync(join(directory, "slot/owner.json"), other);
    release();
    expect(owner()).toBe(other);
  });

  it("recusa antes da fila o checkout que já valida", () => {
    const lock = acquireValidationLock(root);
    try {
      expect(() =>
        runInValidationQueue(root, () => "rodou", { directory, wait: neverWait }),
      ).toThrow(/Outra validação deste checkout está em andamento/);
      expect(existsSync(join(directory, "slot"))).toBe(false);
    } finally {
      lock();
    }
    expect(runInValidationQueue(root, () => "rodou", { directory, wait: neverWait })).toBe("rodou");
    expect(existsSync(join(directory, "slot"))).toBe(false);
  });

  it("três validações em processos paralelos nunca rodam juntas", async () => {
    const moduleUrl = new URL("./validation-slot.mjs", import.meta.url).href;
    const inside = join(directory, "inside");
    // Cada processo marca a execução com um mkdir exclusivo: duas ao mesmo tempo falham.
    const code = `import { runInValidationQueue } from ${JSON.stringify(moduleUrl)};
      import { mkdirSync, rmdirSync } from "node:fs";
      const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      runInValidationQueue(process.argv[1], () => {
        mkdirSync(${JSON.stringify(inside)});
        pause(150);
        rmdirSync(${JSON.stringify(inside)});
      }, { directory: ${JSON.stringify(directory)}, wait: () => pause(10), log: () => {} });`;
    const runs = [1, 2, 3].map((index) => {
      const checkout = join(root, String(index));
      mkdirSync(checkout);
      const child = spawn(process.execPath, ["--input-type=module", "-e", code, checkout], {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += String(chunk)));
      return new Promise<{ code: number | null; stderr: string }>((resolve) =>
        child.once("exit", (code) => resolve({ code, stderr })),
      );
    });
    for (const result of await Promise.all(runs)) expect(result.code, result.stderr).toBe(0);
    expect(existsSync(join(directory, "slot"))).toBe(false);
  }, 30000);
});
