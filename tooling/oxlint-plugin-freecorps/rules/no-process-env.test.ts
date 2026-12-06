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
    // Outro `env`: um parâmetro, um campo ou outro módulo.
    test(`import { internalAction } from "./_generated/server"; import { env } from "./config";`),
    test(`function target(env: Record<string, string>) { return env.APP_ENV; }`),
    test(`const mode = config.env; const { env } = options;`),
    test(`process.exitCode = 1; const cwd = process.cwd();`),
  ],
  invalid: [
    { ...test(`const url = process.env.SITE_URL;`), errors: [{ messageId: "env" }] },
    { ...test(`const value = process.env[name];`), errors: [{ messageId: "env" }] },
    { ...test(`const all = process["env"];`), errors: [{ messageId: "env" }] },
    { ...test(`const mode = process.env?.WEBHOOK_MODE;`), errors: [{ messageId: "env" }] },
    { ...test(`const mode = globalThis.process.env.APP_ENV;`), errors: [{ messageId: "env" }] },
    { ...test(`const { env } = process;`), errors: [{ messageId: "env" }] },
    { ...test(`const { env: vars } = process;`), errors: [{ messageId: "env" }] },
    { ...test(`const { "env": vars } = process;`), errors: [{ messageId: "env" }] },
    { ...test(`import { env } from "node:process";`), errors: [{ messageId: "env" }] },
    // O `env` gerado pelo Convex é o próprio `process.env`.
    {
      ...test(`import { internalAction, env } from "../_generated/server";`),
      errors: [{ messageId: "env" }],
    },
  ],
});
