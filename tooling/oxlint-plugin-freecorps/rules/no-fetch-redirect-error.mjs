import { defineRule } from "vite-plus/lint/plugins";
import { propertyName, unwrap } from "../lib/ast.mjs";

/**
 * O workerd recusa `fetch` com `redirect: "error"` sem a flag `fetch_redirect_error`, antes de abrir
 * a conexão. Os fakes de `fetch` dos testes aceitam o modo, e a falha só aparece em produção: já
 * derrubou o Worker de e-mail, o SDK (#472) e a página de status (#975). A regra reprova a
 * propriedade `redirect` com o texto `"error"`, num objeto ou numa atribuição; o modo que vale em
 * todo runtime é `"manual"`, tratando o 3xx como falha.
 */
const isError = (node) => {
  const value = unwrap(node);
  if (value?.type === "Literal") return value.value === "error";
  return (
    value?.type === "TemplateLiteral" &&
    value.expressions.length === 0 &&
    value.quasis[0]?.value.cooked === "error"
  );
};

const keyName = (property) =>
  property.computed
    ? property.key.type === "Literal"
      ? String(property.key.value)
      : null
    : (property.key.name ?? property.key.value);

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: 'Proíbe fetch com redirect "error" no código que roda no workerd.',
      url: "docs/desenvolvimento/lint.md#no-fetch-redirect-error",
    },
    messages: {
      redirect:
        'O workerd recusa `redirect: "error"` sem a flag fetch_redirect_error. Use `redirect: "manual"` e trate o 3xx como falha.',
    },
    schema: [],
  },
  create(context) {
    return {
      Property(node) {
        if (keyName(node) === "redirect" && isError(node.value))
          context.report({ node, messageId: "redirect" });
      },
      AssignmentExpression(node) {
        const target = unwrap(node.left);
        if (
          target?.type === "MemberExpression" &&
          propertyName(target) === "redirect" &&
          isError(node.right)
        )
          context.report({ node, messageId: "redirect" });
      },
    };
  },
});
