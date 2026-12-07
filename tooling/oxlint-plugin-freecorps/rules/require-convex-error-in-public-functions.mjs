import { defineRule } from "vite-plus/lint/plugins";
import { isFunction, memberPath, moduleFunctions, slashPath, unwrap } from "../lib/ast.mjs";

/**
 * Função pública do Convex recusa com `ConvexError({ code })`, em geral por `deny(code)`
 * (lib/organizationAccess.ts). Um `Error` puro chega ao console sem código e à REST como
 * `503 UNAVAILABLE` retentável (#148).
 *
 * - Reprova `throw new X(...)` com `X` diferente de `ConvexError` e fora de `allowedErrors`.
 *   Sem `new`, `throw X(...)` só conta quando o nome termina em `Error`.
 * - Vale dentro do handler de `query`, `mutation`, `action` e `httpAction` importados de
 *   `_generated/server`, e de `observedAction` e `jsonRoute` importados de `lib/externalHttp`,
 *   inclusive em callbacks aninhados.
 * - Segue as funções locais do mesmo arquivo que o handler chama ou passa adiante,
 *   transitivamente, também as guardadas num objeto (`helpers.check()`). Não segue imports:
 *   `lib/**` fica de fora, como as funções internas.
 * - Não reprova o relançamento de um valor (`throw error`) nem o `throw` dentro de um `try` cujo
 *   `catch` só converte: nenhum `throw` ou `Promise.reject` além de `ConvexError`, `deny(...)` ou
 *   classe de `allowedErrors`.
 * - Exceção: `// invariant: <motivo com 10+ caracteres>` na linha (ou linhas) logo acima do
 *   `throw` ou do `if` de que ele é o ramo.
 */
const BUILDER_MODULES = [
  [/^(?:\.\.?\/)+_generated\/server$/, new Set(["query", "mutation", "action", "httpAction"])],
  [/^(?:\.\.?\/)+lib\/externalHttp$/, new Set(["observedAction", "jsonRoute"])],
];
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

/** Visita cada nó de `node` para baixo. */
function each(node, visit) {
  if (!node || typeof node.type !== "string") return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) each(child, visit);
    else if (value && typeof value === "object") each(value, visit);
  }
}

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
        "`{{name}}` em função pública chega ao console sem código e à REST como 503. Recuse com `ConvexError({ code })` via `deny(code)`, ou justifique logo acima com `// invariant: <motivo>`.",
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

    /** `true` quando há `// invariant:` válido acima do throw ou do seu `if`; reporta o sem motivo. */
    function invariant(node) {
      let block = commentsAbove(node);
      const parent = node.parent;
      if (
        !block.some((comment) => INVARIANT.test(comment.value)) &&
        parent?.type === "IfStatement" &&
        parent.test !== node
      )
        block = commentsAbove(parent);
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

    /** `deny(...)`, `ConvexError` ou classe de `allowedErrors`: uma recusa já com código. */
    function refusal(argument) {
      const value = unwrap(argument);
      if (value?.type === "CallExpression" && memberPath(value.callee)?.at(-1) === "deny")
        return true;
      return allowed.has(thrownClass(value));
    }
    /** O `catch` só converte: todo `throw` e `Promise.reject` nele leva uma recusa com código. */
    function converts(clause) {
      let ok = true;
      each(clause.body, (node) => {
        if (node.type === "ThrowStatement" && !refusal(node.argument)) ok = false;
        if (
          node.type === "CallExpression" &&
          memberPath(node.callee)?.join(".") === "Promise.reject" &&
          !refusal(node.arguments[0])
        )
          ok = false;
      });
      return ok;
    }

    let locals = new Map();
    const objects = new Map();
    const builders = new Set();
    const reported = new Set();
    const visited = new Set();

    function walk(node, guarded) {
      if (!node || typeof node.type !== "string") return;
      if (node.type === "Identifier" && locals.has(node.name)) return follow(node.name, guarded);
      if (node.type === "MemberExpression" && !node.computed) {
        const path = memberPath(node)?.join(".");
        return locals.has(path) ? follow(path, guarded) : walk(node.object, guarded);
      }
      if (node.type === "Property" && !node.computed) return walk(node.value, guarded);
      if (node.type === "TryStatement") {
        walk(node.block, guarded || (node.handler != null && converts(node.handler)));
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
        let value = unwrap(argument);
        // `query(spec)` com `const spec = { handler }` no próprio módulo.
        if (value?.type === "Identifier" && objects.has(value.name))
          value = objects.get(value.name);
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
        locals = moduleFunctions(program);
        for (const statement of program.body) {
          if (statement.type === "ImportDeclaration") {
            const names = BUILDER_MODULES.find(([source]) =>
              source.test(statement.source.value),
            )?.[1];
            for (const specifier of statement.specifiers)
              if (
                names &&
                specifier.type === "ImportSpecifier" &&
                names.has(specifier.imported.name ?? specifier.imported.value)
              )
                builders.add(specifier.local.name);
          }
          const declaration =
            statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
          if (declaration?.type === "VariableDeclaration")
            for (const d of declaration.declarations)
              if (d.id.type === "Identifier" && unwrap(d.init)?.type === "ObjectExpression")
                objects.set(d.id.name, unwrap(d.init));
        }
        each(program, (node) => {
          if (node.type !== "CallExpression") return;
          const callee = unwrap(node.callee);
          if (callee.type === "Identifier" && builders.has(callee.name))
            for (const handler of handlers(node)) walk(handler, false);
        });
      },
    };
  },
});
