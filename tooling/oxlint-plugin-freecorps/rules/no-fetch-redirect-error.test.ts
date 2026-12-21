import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-fetch-redirect-error.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const test = (code: string, filename = "apps/console/example.ts") => ({ code, filename });
const errors = [{ messageId: "redirect" }];

new RuleTester().run("no-fetch-redirect-error", rule, {
  valid: [
    test(`await fetch(url, { redirect: "manual" });`),
    test(`await fetch(url, { redirect: "follow" });`),
    // Ler o modo, como o fake de fetch dos testes faz, não é pedir o modo.
    test(`if (init.redirect === "error") throw new TypeError("Invalid redirect value.");`),
    // Outra propriedade com o texto "error".
    test(`log({ level: "error" });`),
  ],
  invalid: [
    { ...test(`await fetch(url, { redirect: "error", signal });`), errors },
    { ...test(`const init = { redirect: \`error\` } as RequestInit;`), errors },
    { ...test(`const init = { ["redirect"]: "error" };`), errors },
    { ...test(`init.redirect = "error";`), errors },
  ],
});
