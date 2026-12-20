import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./require-suppression-reason.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const ts = (code: string) => ({ code, filename: "apps/console/src/example.test.ts" });

new RuleTester().run("require-suppression-reason", rule, {
  valid: [
    {
      filename: "apps/site/src/example.ts",
      code: "// eslint-disable-next-line react-hooks/exhaustive-deps -- roda só na montagem, de propósito\nuseEffect(() => load(), []);",
    },
    ts(`// oxlint-disable-next-line no-control-regex -- controles são justamente o alvo
      const re = /[\\x00-\\x1f]/;`),
    ts(`// quarantine: #123 instável no Windows até trocar o lock de arquivo
      it.skip("trava", () => {});`),
  ],
  invalid: [
    {
      ...ts(`// eslint-disable-next-line react-hooks/exhaustive-deps\nuseEffect(() => {}, []);`),
      errors: [{ messageId: "dependencies" }, { messageId: "directive" }],
    },
    {
      ...ts(`// oxlint-disable-next-line no-control-regex -- curto\nconst re = 1;`),
      errors: [{ messageId: "directive" }],
    },
    { ...ts(`it.skip("trava", () => {});`), errors: [{ messageId: "skip" }] },
    { ...ts(`// quarantine: #12 curto\nit.skip("x", () => {});`), errors: [{ messageId: "skip" }] },
  ],
});
