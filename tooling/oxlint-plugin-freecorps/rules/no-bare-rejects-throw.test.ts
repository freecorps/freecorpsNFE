import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-bare-rejects-throw.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const ts = (code: string) => ({ code, filename: "platform/convex/example.test.ts" });

new RuleTester().run("no-bare-rejects-throw", rule, {
  valid: [
    ts(`await expect(run()).rejects.toThrow("ACCESS_DENIED");`),
    ts(`await expect(run()).rejects.toThrowError(/NOT_FOUND/);`),
    ts(`await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });`),
    // Outside the rule: a synchronous call, and the assertion that nothing is thrown.
    ts(`expect(() => parse("x")).toThrow();`),
    ts(`await expect(run()).resolves.not.toThrow();`),
  ],
  invalid: [
    {
      ...ts(`await expect(run()).rejects.toThrow();`),
      errors: [{ messageId: "bare" }],
    },
    {
      ...ts(`await expect(run(), "papel").rejects.toThrowError();`),
      errors: [{ messageId: "bare" }],
    },
    {
      ...ts(`await expect(run())["rejects"].toThrow();`),
      errors: [{ messageId: "bare" }],
    },
  ],
});
