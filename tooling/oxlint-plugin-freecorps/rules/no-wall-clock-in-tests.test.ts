import { fileURLToPath } from "node:url";
import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-wall-clock-in-tests.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

// Caminho real: a regra lê os helpers importados.
const filename = fileURLToPath(new URL("../../../tests/example.test.ts", import.meta.url));
const test = (code: string) => ({ code, filename });

new RuleTester().run("no-wall-clock-in-tests", rule, {
  valid: [
    // Timers falsos no arquivo: o relógio é o do Vitest.
    test(`beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 0, 15)); });
      it("x", () => { expect(Date.now()).toBe(1); setTimeout(() => {}, 10); });`),
    // Helper que lê o relógio, com ele fixo; helper que não o lê; e só o tipo.
    test(`import { signedIn } from "./helpers/platform"; vi.setSystemTime(Date.UTC(2026, 0, 15));`),
    test(`import { guide } from "./helpers/guide";`),
    test(`import type { PlatformTest } from "./helpers/platform";`),
    // Espera limitada do Vitest.
    test(`await vi.waitFor(() => expect(existsSync(file)).toBe(true));`),
  ],
  invalid: [
    { ...test(`const now = Date.now();`), errors: [{ messageId: "clock" }] },
    { ...test(`setTimeout(() => controller.abort(), 20);`), errors: [{ messageId: "timer" }] },
    ...[
      // Direto, e por outro helper que ele importa.
      `import { signedIn } from "./helpers/platform";`,
      `import { addMember } from "./helpers/documents";`,
    ].map((code) => ({ ...test(code), errors: [{ messageId: "helper" as const }] })),
    {
      // Polling reprova mesmo com timers falsos no arquivo.
      ...test(`vi.useFakeTimers();
        while (!existsSync(ready)) await new Promise((resolve) => setTimeout(resolve, 30));`),
      errors: [{ messageId: "polling" }],
    },
  ],
});
