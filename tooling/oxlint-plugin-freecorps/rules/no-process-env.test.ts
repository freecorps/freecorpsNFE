import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-process-env.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const test = (code: string, filename = "platform/convex/example.ts") => ({ code, filename });

new RuleTester().run("no-process-env", rule, {
  valid: [
    // O perfil validado e as chaves sem perfil.
    test(
      `const { siteUrl } = requirePlatformEnvironment(); const { coldTier } = deploymentSwitches();`,
    ),
    // Um parâmetro chamado `env` não é o do processo.
    test(`function target(env: Record<string, string>) { return env.APP_ENV; }`),
  ],
  invalid: [
    { ...test(`const url = process.env.SITE_URL;`), errors: [{ messageId: "env" }] },
    { ...test(`const { env } = process;`), errors: [{ messageId: "env" }] },
    // O `env` gerado pelo Convex é o próprio `process.env`.
    {
      ...test(`import { internalAction, env } from "../_generated/server";`),
      errors: [{ messageId: "env" }],
    },
  ],
});
