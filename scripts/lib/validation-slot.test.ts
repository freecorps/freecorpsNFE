import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireValidationSlot } from "./validation-slot.mjs";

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
  it.each([["dono encerrado", JSON.stringify({ schemaVersion: 1, pid: 99999999, identity: "x" })]])(
    "retoma a vaga de um %s sem esperar",
    (_case, contents) => {
      mkdirSync(join(directory, "slot"), { recursive: true });
      writeFileSync(join(directory, "slot/owner.json"), contents);
      const release = acquireValidationSlot({ root, directory, wait: neverWait, log: () => {} });
      expect(JSON.parse(owner()).pid).toBe(process.pid);
      release();
    },
  );

  it("a liberação não apaga a vaga que outro processo retomou", () => {
    const release = acquireValidationSlot({ root, directory, wait: neverWait });
    const other = JSON.stringify({ schemaVersion: 1, token: "outro", pid: 1, checkout: "outro" });
    writeFileSync(join(directory, "slot/owner.json"), other);
    release();
    expect(owner()).toBe(other);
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
