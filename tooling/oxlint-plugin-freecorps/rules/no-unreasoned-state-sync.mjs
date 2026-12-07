import { defineRule } from "vite-plus/lint/plugins";
import { isFunction, memberPath, unwrap } from "../lib/ast.mjs";

/**
 * Um `useEffect` ou `useLayoutEffect` que só grava estado costuma copiar uma prop ou uma query
 * para o estado, ou reagir a uma mudança de estado que um handler já conhece (#166). Ele
 * renderiza duas vezes e mostra um quadro com o valor velho. A regra pede, logo acima,
 * `// sync: <motivo>` (10+ caracteres, sem `TODO`) dizendo com o que de fora o efeito sincroniza.
 *
 * "Só grava estado": o corpo tem apenas chamadas a setters, `if`/`else` com apenas isso e
 * `return;`. Setter é o segundo nome de `const [x, setX] = useState(...)` (ou `useReducer`) no
 * arquivo, ou qualquer identificador `setAlgo` (menos `setTimeout`, `setInterval` e
 * `setImmediate`), que cobre o setter recebido por prop. Ler o DOM,
 * declarar uma variável ou chamar outra função já tira o efeito da regra.
 */
const EFFECTS = new Set(["useEffect", "useLayoutEffect"]);
const STATE_HOOKS = new Set(["useState", "useReducer"]);
const SETTER = /^set[A-Z]/;
/** Timers que começam com `set` e não gravam estado: agendar é sincronizar com o relógio. */
const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const REASON = /^\s*sync:\s*(?!TODO\b)\S.{9,}$/i;

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Exige motivo num efeito que só grava estado.",
      url: "docs/desenvolvimento/lint.md#no-unreasoned-state-sync",
    },
    messages: {
      sync: "`{{hook}}` só grava estado. Calcule o valor no render ou mova a gravação para o handler do evento; se ele sincroniza com algo de fora do React, ponha acima `// sync: <motivo>` (10+ caracteres).",
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode;
    const setters = new Set();
    const isSetterCall = (node) => {
      const call = unwrap(node);
      if (call?.type !== "CallExpression") return false;
      const callee = unwrap(call.callee);
      return (
        callee?.type === "Identifier" &&
        !TIMERS.has(callee.name) &&
        (SETTER.test(callee.name) || setters.has(callee.name))
      );
    };
    // Cada comando grava estado (ou só sai); um `if` vale se os dois ramos valem.
    const onlySets = (statement) => {
      if (!statement) return true;
      switch (statement.type) {
        case "ExpressionStatement":
          return isSetterCall(statement.expression);
        case "BlockStatement":
          return statement.body.every(onlySets);
        case "IfStatement":
          return onlySets(statement.consequent) && onlySets(statement.alternate);
        case "ReturnStatement":
          return statement.argument === null;
        case "EmptyStatement":
          return true;
        default:
          return false;
      }
    };
    const setsSomething = (node) => {
      if (!node) return false;
      if (node.type === "ExpressionStatement") return true;
      if (node.type === "BlockStatement") return node.body.some(setsSomething);
      if (node.type === "IfStatement")
        return setsSomething(node.consequent) || setsSomething(node.alternate);
      return false;
    };
    return {
      VariableDeclarator(node) {
        const init = unwrap(node.init);
        if (node.id.type !== "ArrayPattern" || init?.type !== "CallExpression") return;
        if (!STATE_HOOKS.has(memberPath(init.callee)?.at(-1) ?? "")) return;
        const setter = node.id.elements[1];
        if (setter?.type === "Identifier") setters.add(setter.name);
      },
      CallExpression(node) {
        const hook = memberPath(node.callee)?.at(-1);
        if (!hook || !EFFECTS.has(hook)) return;
        const callback = unwrap(node.arguments[0]);
        if (!isFunction(callback)) return;
        const body = callback.body;
        const flagged =
          body.type === "BlockStatement"
            ? body.body.length > 0 && onlySets(body) && setsSomething(body)
            : isSetterCall(body);
        if (!flagged) return;
        let statement = node;
        while (
          statement.parent &&
          statement.parent.type !== "Program" &&
          statement.parent.type !== "BlockStatement"
        )
          statement = statement.parent;
        if (sourceCode.getCommentsBefore(statement).some((c) => REASON.test(c.value))) return;
        context.report({ node, messageId: "sync", data: { hook } });
      },
    };
  },
});
