import { defineRule } from "vite-plus/lint/plugins";
import { propertyName, unwrap } from "../lib/ast.mjs";

/**
 * Nos testes, `findBy*` e `findAllBy*` esperam a tela com o prazo padrão. Um
 * `timeout` maior esconde uma espera por outra coisa (o código da rota
 * compilando sob demanda, #889), que sob a suíte inteira passa de qualquer
 * prazo. O teste aguarda essa carga antes do render e o `findBy` volta ao
 * padrão. O escopo vem do override em vite.config.ts.
 */
const finder = /^find(All)?By[A-Z]/;

const calleeName = (callee) => {
  const target = unwrap(callee);
  if (target?.type === "Identifier") return target.name;
  if (target?.type === "MemberExpression") return propertyName(target);
  return null;
};

const withTimeout = (argument) =>
  argument?.type === "ObjectExpression" &&
  argument.properties.some(
    (property) =>
      property.type === "Property" &&
      !property.computed &&
      ((property.key.type === "Identifier" && property.key.name === "timeout") ||
        (property.key.type === "Literal" && property.key.value === "timeout")),
  );

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Reprova prazo explícito em `findBy*` e `findAllBy*` nos testes.",
      url: "docs/desenvolvimento/lint.md#no-find-by-timeout",
    },
    messages: {
      timeout:
        "`timeout` em `{{name}}` esconde uma espera por outra coisa, como o código da rota. Aguarde essa carga antes do render (`router.load()`, `router.loadRouteChunk`) e use o prazo padrão.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (!name || !finder.test(name) || !node.arguments.some(withTimeout)) return;
        context.report({ node, messageId: "timeout", data: { name } });
      },
    };
  },
});
