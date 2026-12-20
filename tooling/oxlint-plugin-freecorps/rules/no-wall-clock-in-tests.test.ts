import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-wall-clock-in-tests.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const test = (code: string, filename = "tests/example.test.ts") => ({ code, filename });

new RuleTester().run("no-wall-clock-in-tests", rule, {
  valid: [
    // Timers falsos no arquivo: o relógio é o do Vitest.
    test(`beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 0, 15)); });
      it("x", () => { expect(Date.now()).toBe(1); setTimeout(() => {}, 10); });`),
    // Espera limitada do Vitest.
    test(`await vi.waitFor(() => expect(existsSync(file)).toBe(true));`),
  ],
  invalid: [
    { ...test(`const now = Date.now();`), errors: [{ messageId: "clock" }] },
    { ...test(`setTimeout(() => controller.abort(), 20);`), errors: [{ messageId: "timer" }] },
    {
      // Polling reprova mesmo com timers falsos no arquivo.
      ...test(`vi.useFakeTimers();
        while (!existsSync(ready)) await new Promise((resolve) => setTimeout(resolve, 30));`),
      errors: [{ messageId: "polling" }],
    },
  ],
});
