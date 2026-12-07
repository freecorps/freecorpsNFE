import { defineRule } from "vite-plus/lint/plugins";
import { memberPath, slashPath, unwrap } from "../lib/ast.mjs";

/**
 * Função pública do Convex recusa com `ConvexError({ code })`, em geral por `deny(code)`
 * (lib/organizationAccess.ts). Um `Error` puro chega ao console sem código e à REST como
 * `503 UNAVAILABLE` retentável (#148).
 *
 * - Reprova `throw new X(...)` e `throw X(...)` com `X` diferente de `ConvexError` e fora de
 *   `allowedErrors`, dentro do handler de `query`, `mutation`, `action`, `httpAction`,
 *   `observedAction` ou `jsonRoute`, inclusive em callbacks aninhados.
 * - Segue as funções locais do mesmo arquivo que o handler chama ou passa adiante, transitivamente.
 *   Não segue imports: `lib/**` fica de fora, como as funções internas.
 * - Não reprova o relançamento de um valor (`throw error`) nem o `throw` dentro de um `try` cujo
 *   `catch` não relança o erro capturado.
 * - Exceção: `// invariant: <motivo com 10+ caracteres>` na linha (ou linhas) logo acima.
 */
const PUBLIC_BUILDERS = new Set([
  "query",
  "mutation",
  "action",
  "httpAction",
  "observedAction",
  "jsonRoute",
]);
const INVARIANT = /^\s*invariant\b/;
const INVARIANT_REASON = /^\s*invariant:\s*(\S.{9,})$/;
const SKIP_KEYS = new Set([
  "parent",
  "type",
  "start",
  "end",
  "range",
  "loc",
  "typeAnnotation",
  "typeArguments",
  "typeParameters",
  "returnType",
]);

const isFunction = (node) =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression" ||
  node?.type === "FunctionDeclaration";

/** Nome da classe lançada: `new X()`, `new a.X()` ou `X()` terminado em `Error`; senão null. */
function thrownClass(argument) {
  const value = unwrap(argument);
  if (value?.type === "NewExpression") return memberPath(value.callee)?.at(-1) ?? "?";
  if (value?.type === "CallExpression") {
    const name = memberPath(value.callee)?.at(-1);
    return name?.endsWith("Error") ? name : null;
  }
  return null;
}

/** O `catch` relança o erro capturado (`throw error`) em algum ponto. */
function rethrows(clause) {
  const param = clause.param?.type === "Identifier" ? clause.param.name : null;
  if (!param) return false;
  let found = false;
  (function visit(node) {
    if (found || !node || typeof node.type !== "string") return;
    if (node.type === "ThrowStatement" && unwrap(node.argument)?.type === "Identifier")
      found = unwrap(node.argument).name === param;
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  })(clause.body);
  return found;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Exige ConvexError, e não Error puro, nos throws das funções públicas do Convex.",
      url: "docs/desenvolvimento/lint.md#require-convex-error-in-public-functions",
    },
    messages: {
      plainError:
        "`throw new {{name}}` em função pública chega ao console sem código e à REST como 503. Recuse com `ConvexError({ code })` via `deny(code)`, ou justifique logo acima com `// invariant: <motivo>`.",
      shortInvariant:
        "`// invariant:` sem motivo. Diga em 10+ caracteres por que este erro nunca vem de uma ação do usuário.",
    },
    schema: [
      {
        type: "object",
        properties: { allowedErrors: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const match = /(?:^|\/)platform\/convex\/(.+)\.ts$/.exec(slashPath(context.filename));
    if (
      !match ||
      match[1].startsWith("_generated/") ||
      match[1].startsWith("lib/") ||
      /\.(test|d)$/.test(match[1])
    )
      return {};
    const allowed = new Set(["ConvexError", ...(context.options[0]?.allowedErrors ?? [])]);
    const sourceCode = context.sourceCode;
    const text = sourceCode.text;
    const comments = sourceCode.getAllComments();
    const lineStart = (index) => text.lastIndexOf("\n", index - 1) + 1;

    /** Comentários de linha própria, contíguos, logo acima da linha de `node`, de cima para baixo. */
    function commentsAbove(node) {
      const block = [];
      let limit = lineStart(node.start);
      for (let i = comments.length - 1; i >= 0; i--) {
        const comment = comments[i];
        if (comment.end > limit) continue;
        const gap = text.slice(comment.end, limit);
        const own = text.slice(lineStart(comment.start), comment.start);
        if (!/^[ \t]*\r?\n$/.test(gap) || own.trim()) break;
        block.unshift(comment);
        limit = lineStart(comment.start);
      }
      return block;
    }

    /** `true` quando há `// invariant:` válido; reporta o marcador sem motivo. */
    function invariant(node) {
      const block = commentsAbove(node);
      const at = block.findIndex((comment) => INVARIANT.test(comment.value));
      if (at < 0) return false;
      const reason = block
        .slice(at)
        .map((comment) => comment.value.trim())
        .join(" ");
      if (INVARIANT_REASON.test(reason)) return true;
      context.report({ node: block[at], messageId: "shortInvariant" });
      return true;
    }

    const locals = new Map();
    const reported = new Set();
    const visited = new Set();

    function walk(node, guarded) {
      if (!node || typeof node.type !== "string") return;
      if (node.type === "Identifier" && locals.has(node.name)) return follow(node.name, guarded);
      if (node.type === "MemberExpression" && !node.computed) return walk(node.object, guarded);
      if (node.type === "Property" && !node.computed) return walk(node.value, guarded);
      if (node.type === "TryStatement") {
        walk(node.block, guarded || (node.handler != null && !rethrows(node.handler)));
        walk(node.handler, guarded);
        walk(node.finalizer, guarded);
        return;
      }
      if (node.type === "ThrowStatement" && !guarded && !reported.has(node)) {
        const name = thrownClass(node.argument);
        if (name && !allowed.has(name)) {
          reported.add(node);
          if (!invariant(node)) context.report({ node, messageId: "plainError", data: { name } });
        }
      }
      for (const key of Object.keys(node)) {
        if (SKIP_KEYS.has(key)) continue;
        const value = node[key];
        if (Array.isArray(value)) for (const child of value) walk(child, guarded);
        else if (value && typeof value === "object") walk(value, guarded);
      }
    }
    function follow(name, guarded) {
      const key = `${name}:${guarded}`;
      if (visited.has(key)) return;
      visited.add(key);
      walk(locals.get(name).body, guarded);
    }

    /** Handler de um registro: a função passada direto ou a propriedade `handler`. */
    function handlers(call) {
      const found = [];
      for (const argument of call.arguments) {
        const value = unwrap(argument);
        if (isFunction(value) || value?.type === "Identifier") found.push(value);
        if (value?.type === "ObjectExpression")
          for (const property of value.properties)
            if (property.type === "Property" && property.key?.name === "handler")
              found.push(unwrap(property.value));
      }
      return found;
    }

    return {
      Program(program) {
        for (const statement of program.body) {
          const declaration =
            statement.type === "ExportNamedDeclaration" ||
            statement.type === "ExportDefaultDeclaration"
              ? statement.declaration
              : statement;
          if (declaration?.type === "FunctionDeclaration" && declaration.id)
            locals.set(declaration.id.name, declaration);
          if (declaration?.type === "VariableDeclaration")
            for (const d of declaration.declarations)
              if (d.id.type === "Identifier" && isFunction(unwrap(d.init)))
                locals.set(d.id.name, unwrap(d.init));
        }
        (function find(node) {
          if (!node || typeof node.type !== "string") return;
          if (node.type === "CallExpression") {
            const callee = unwrap(node.callee);
            if (callee.type === "Identifier" && PUBLIC_BUILDERS.has(callee.name))
              for (const handler of handlers(node)) walk(handler, false);
          }
          for (const key of Object.keys(node)) {
            if (SKIP_KEYS.has(key)) continue;
            const value = node[key];
            if (Array.isArray(value)) value.forEach(find);
            else if (value && typeof value === "object") find(value);
          }
        })(program);
      },
    };
  },
});
