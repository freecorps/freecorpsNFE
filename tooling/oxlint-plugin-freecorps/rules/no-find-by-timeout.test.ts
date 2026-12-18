import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-find-by-timeout.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const tsx = (code: string) => ({ code, filename: "apps/console/src/example.test.tsx" });

new RuleTester().run("no-find-by-timeout", rule, {
  valid: [
    tsx(`await screen.findByRole("heading", { level: 1, name: "Membros" });`),
    tsx(`await findAllByText("Bia");`),
    // Another process's effect waits with `vi.waitFor` and its own deadline (testes.md).
    tsx(`await vi.waitFor(() => expect(done).toBe(true), { timeout: 5000, interval: 10 });`),
    tsx(`await screen.getByRole("button", { timeout: 1 });`),
  ],
  invalid: [
    {
      ...tsx(`await screen.findByRole("heading", { name: "Membros" }, { timeout: 5000 });`),
      errors: [{ messageId: "timeout" }],
    },
    {
      ...tsx(`await findAllByText("Bia", {}, { "timeout": 3000 });`),
      errors: [{ messageId: "timeout" }],
    },
    {
      ...tsx(`await within(menu).findByText("Sair", undefined, { timeout: 2000 });`),
      errors: [{ messageId: "timeout" }],
    },
  ],
});
