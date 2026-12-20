import { defineRule } from "vite-plus/lint/plugins";
import { propertyName, unwrap } from "../lib/ast.mjs";

/**
 * O backend lê o ambiente só pelo perfil (#130): `requirePlatformEnvironment`, que recusa uma
 * combinação parcial ou inválida, e `deploymentSwitches`, ambos em `platform/convex/environment.ts`.
 * Fora dele, `process.env` reprova em qualquer forma: `process.env.X`, `process.env[x]`,
 * `process["env"]`, `globalThis.process.env`, `const { env } = process`,
 * `import { env } from "node:process"` e o `env` gerado pelo Convex
 * (`import { env } from "./_generated/server"`, que é o próprio `process.env`). Um segredo lido na chamada fica onde é usado, com a
 * exceção marcada: `// oxlint-disable-next-line freecorps/no-process-env -- <motivo>`.
 */
const isProcess = (node) => {
  const target = unwrap(node);
  if (target?.type === "Identifier") return target.name === "process";
  return (
    target?.type === "MemberExpression" &&
    unwrap(target.object)?.type === "Identifier" &&
    unwrap(target.object).name === "globalThis" &&
    propertyName(target) === "process"
  );
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Proíbe ler process.env no backend fora do perfil de ambiente.",
      url: "docs/desenvolvimento/lint.md#no-process-env",
    },
    messages: {
      env: "Leia o ambiente pelo perfil validado (`requirePlatformEnvironment` ou `deploymentSwitches`, em `environment.ts`). Segredo lido na chamada: `// oxlint-disable-next-line freecorps/no-process-env -- <motivo>`.",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (propertyName(node) === "env" && isProcess(node.object))
          context.report({ node, messageId: "env" });
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || !node.init || !isProcess(node.init)) return;
        for (const property of node.id.properties) {
          if (property.type !== "Property") continue;
          const key = property.key.name ?? property.key.value;
          if (key === "env") context.report({ node: property, messageId: "env" });
        }
      },
      ImportDeclaration(node) {
        const source = String(node.source.value);
        if (
          source !== "process" &&
          source !== "node:process" &&
          !/(^|\/)_generated\/server(\.js)?$/.test(source)
        )
          return;
        for (const specifier of node.specifiers)
          if (
            specifier.type === "ImportSpecifier" &&
            (specifier.imported.name ?? specifier.imported.value) === "env"
          )
            context.report({ node: specifier, messageId: "env" });
      },
    };
  },
});
