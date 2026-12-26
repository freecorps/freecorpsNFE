import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, it } from "vite-plus/test";
import { subprocessEnvironment } from "../scripts/lib/subprocess-environment.mjs";

/**
 * O projeto `platform` roda sem isolamento por arquivo, e
 * tests/setup/file-isolation.ts, com tests/setup/pending-timers.ts, devolve ao
 * arquivo seguinte o worker como um worker novo o receberia. A fixture roda dois arquivos num worker só: o
 * primeiro deixa timers falsos, um timer real pendente, env, global e spy; o
 * segundo confere que nada disso chegou até ele.
 */
const run = (setup: boolean, cases?: string) =>
  spawnSync(
    process.execPath,
    [
      resolve("node_modules/vite-plus/bin/vp"),
      "test",
      "run",
      "--root",
      "tests/fixtures/file-isolation",
    ],
    {
      cwd: resolve("."),
      env: {
        ...subprocessEnvironment(process.env),
        ...(setup ? { FILE_ISOLATION_SETUP: "1" } : {}),
        ...(cases ? { FILE_ISOLATION_CASES: cases } : {}),
      },
      encoding: "utf8",
      windowsHide: true,
    },
  );

it("hands the next file a clean worker", () => {
  const result = run(true);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("3 passed");
});

it("fails the same files without the setup, so the fixture really leaks", () => {
  const result = run(false);
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/starts as a fresh worker would/);
  expect(result.stdout).toContain("2 passed");
});

/**
 * Um agendamento de 30 dias do convex-test num timer real dispararia em 1 ms (#1271). Vale em
 * qualquer ordem de `vi.useFakeTimers` e `platformTest()`, que `platform/test-setup.ts` não vê.
 */
it("fails the test that gives a real timer a delay past 32 bits", () => {
  const result = run(true, "overflow.case.ts");
  const output = stripVTControlCharacters(result.stdout + result.stderr);
  expect(result.status, output).toBe(1);
  expect(output).toContain(
    'Timer real de 2592000000 ms, criado em "schedules a month ahead on a real timer"',
  );
  expect(output).toContain("Timer real de 2592000001 ms");
  expect(output).not.toContain("TimeoutOverflowWarning");
  expect(output).toMatch(/Tests +2 failed \| 1 passed/);
});
