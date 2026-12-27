import { defineRule } from "vite-plus/lint/plugins";
import { propertyName, unwrap } from "../lib/ast.mjs";

/**
 * `rejects.toThrow()` sem argumento passa com qualquer erro: um validator, um argumento
 * errado, outra recusa que veio antes. O teste diz qual recusa espera (#1390).
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Reprova `rejects.toThrow()` sem o erro esperado nos testes.",
      url: "docs/desenvolvimento/lint.md#no-bare-rejects-throw",
    },
    messages: {
      bare: '`rejects.{{name}}()` passa com qualquer erro. Afirme a recusa que o teste prova: `rejects.{{name}}("ACCESS_DENIED")`.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (node.arguments.length || callee.type !== "MemberExpression") return;
        const name = propertyName(callee);
        if (name !== "toThrow" && name !== "toThrowError") return;
        const target = unwrap(callee.object);
        if (target.type !== "MemberExpression" || propertyName(target) !== "rejects") return;
        context.report({ node: callee.property, messageId: "bare", data: { name } });
      },
    };
  },
});
