import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { preloadInTurn, preloadWhenIdle } from "./when-idle";

/** A load that resolves or fails when the test says so. */
function deferred() {
  let settle!: (ok: boolean) => void;
  const promise = new Promise<void>((resolve, reject) => {
    settle = (ok) => (ok ? resolve() : reject(new Error("rede")));
  });
  return { promise, settle };
}
const started: number[] = [];
let pending: Array<ReturnType<typeof deferred>> = [];
const loads = [0, 1, 2].map((index) => () => {
  started.push(index);
  const next = deferred();
  pending[index] = next;
  return next.promise;
});

beforeEach(() => {
  vi.useFakeTimers();
  started.length = 0;
  pending = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("poupa os downloads especulativos quando o navegador pede economia de dados", async () => {
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  vi.stubGlobal("requestIdleCallback", undefined);
  preloadWhenIdle(...loads);
  preloadInTurn(loads);
  await vi.runAllTimersAsync();
  expect(started).toEqual([]);
});

it("baixa um chunk por vez depois do atraso, e uma falha passa ao próximo (#605)", async () => {
  // Safari: no idle callbacks; the next chunk follows the previous one at once.
  vi.stubGlobal("requestIdleCallback", undefined);
  preloadInTurn(loads, 2000);
  await vi.advanceTimersByTimeAsync(1999);
  expect(started).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toEqual([0]);
  await vi.advanceTimersByTimeAsync(5000);
  // The second waits for the first to arrive.
  expect(started).toEqual([0]);
  pending[0]!.settle(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toEqual([0, 1]);
  pending[1]!.settle(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toEqual([0, 1, 2]);
});

it("cada chunk espera o navegador ocioso, quando há idle callback", async () => {
  const idle: Array<() => void> = [];
  vi.stubGlobal("requestIdleCallback", (task: () => void) => idle.push(task));
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  preloadInTurn(loads);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toEqual([]);
  idle.shift()!();
  expect(started).toEqual([0]);
  pending[0]!.settle(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toEqual([0]);
  idle.shift()!();
  expect(started).toEqual([0, 1]);
});

it("cancelar antes do atraso ou no meio da fila não pede mais nada", async () => {
  vi.stubGlobal("requestIdleCallback", undefined);
  preloadInTurn(loads, 2000)();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(started).toEqual([]);

  const cancel = preloadInTurn(loads, 0);
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toEqual([0]);
  cancel();
  pending[0]!.settle(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(started).toEqual([0]);
});
