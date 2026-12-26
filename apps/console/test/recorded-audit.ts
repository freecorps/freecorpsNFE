import { readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/** Uma ação ou um código que o backend grava na trilha; `*` marca a parte que só a execução sabe. */
export type Recorded = {
  value: string;
  at: string;
  /** A expressão que a leitura não resolveu; `isCode` quando ela viaja num nome `code`. */
  dynamic?: { text: string; isCode: boolean };
};

/** Arquivos de produção do Convex: sem testes, gerados nem provas sintéticas (`testing/`). */
export function convexSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return ["_generated", "testing", "node_modules"].includes(entry.name)
        ? []
        : convexSources(path);
    return /(?<!\.test|\.d)\.ts$/.test(entry.name) ? [path] : [];
  });
}

/**
 * O que cada chamada a `recordAudit`, a única função que grava em `operationalAudit`, passa em
 * `action` e em `code`. O valor sai do tipo que o TypeScript dá à expressão, então vale também a
 * constante importada, a função que escolhe entre literais e a união de um validator. O parâmetro
 * de uma função intermediária (`certificateAudit`, `pauseStream`) se resolve em quem a chama.
 */
export function recordedAudit(files: string[], options: ts.CompilerOptions = {}) {
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
    ...options,
  });
  const checker = program.getTypeChecker();
  const sources = files.map((file) => program.getSourceFile(file)!);

  function symbolOf(node: ts.Node) {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  }
  const calls = new Map<ts.Symbol, ts.CallExpression[]>();
  const index = (node: ts.Node) => {
    const symbol =
      ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        ? symbolOf(node.expression)
        : undefined;
    if (symbol) calls.set(symbol, [...(calls.get(symbol) ?? []), node as ts.CallExpression]);
    ts.forEachChild(node, index);
  };
  sources.forEach(index);

  const place = (node: ts.Node) => {
    const source = node.getSourceFile();
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    return `${source.fileName}:${line + 1}`;
  };
  const callersOf = (declaration: ts.SignatureDeclaration) => {
    const name =
      declaration.name ??
      (ts.isVariableDeclaration(declaration.parent) ? declaration.parent.name : undefined);
    const symbol = name && symbolOf(name);
    return (symbol && calls.get(symbol)) ?? [];
  };

  function resolve(node: ts.Expression, seen: readonly ts.Node[] = []): Recorded[] {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    )
      return resolve(node.expression, seen);
    if (ts.isConditionalExpression(node))
      return [...resolve(node.whenTrue, seen), ...resolve(node.whenFalse, seen)];
    if (
      ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(
        node.operatorToken.kind,
      )
    )
      return [...resolve(node.left, seen), ...resolve(node.right, seen)];
    if (ts.isTemplateExpression(node))
      return node.templateSpans.reduce<Recorded[]>(
        (heads, span) =>
          heads.flatMap((head) =>
            resolve(span.expression, seen).map((part) => ({
              ...part,
              value: head.value + part.value + span.literal.text,
              dynamic: head.dynamic ?? part.dynamic,
            })),
          ),
        [{ value: node.head.text, at: place(node) }],
      );
    const type = checker.getTypeAtLocation(node);
    const members = (type.isUnion() ? type.types : [type]).filter(
      (member) => !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
    );
    if (members.every((member) => member.isStringLiteral()))
      return members.map((member) => ({ value: member.value, at: place(node) }));
    const declaration = ts.isIdentifier(node) ? symbolOf(node)?.valueDeclaration : undefined;
    let found: Recorded[] = [];
    if (declaration && !seen.includes(declaration)) {
      const next = [...seen, declaration];
      if (ts.isParameter(declaration)) {
        const at = declaration.parent.parameters.indexOf(declaration);
        found = callersOf(declaration.parent).flatMap((call) => {
          const argument = call.arguments[at] ?? declaration.initializer;
          return argument ? resolve(argument, next) : [];
        });
      } else if (
        ts.isVariableDeclaration(declaration) &&
        declaration.initializer &&
        ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
      )
        found = resolve(declaration.initializer, next);
    } else if (declaration) return [];
    const isCode =
      (ts.isIdentifier(node) && node.text === "code") ||
      (ts.isPropertyAccessExpression(node) && node.name.text === "code");
    if (!found.length)
      return [{ value: "*", at: place(node), dynamic: { text: node.getText(), isCode } }];
    return found.map((item) =>
      item.dynamic && isCode ? { ...item, dynamic: { ...item.dynamic, isCode } } : item,
    );
  }

  /** `undefined` quando o objeto não tem o campo; um objeto ilegível conta como valor dinâmico. */
  function field(node: ts.Expression, name: string): Recorded[] | undefined {
    if (ts.isParenthesizedExpression(node)) return field(node.expression, name);
    if (ts.isConditionalExpression(node)) {
      const sides = [field(node.whenTrue, name), field(node.whenFalse, name)];
      return sides.some(Boolean) ? sides.flatMap((side) => side ?? []) : undefined;
    }
    if (ts.isIdentifier(node)) {
      const declaration = symbolOf(node)?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer)
        return field(declaration.initializer, name);
    }
    if (!ts.isObjectLiteralExpression(node))
      return [{ value: "*", at: place(node), dynamic: { text: node.getText(), isCode: false } }];
    let found: Recorded[] | undefined;
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) found = field(property.expression, name) ?? found;
      else if (property.name?.getText() === name)
        found = ts.isShorthandPropertyAssignment(property)
          ? resolve(property.name)
          : ts.isPropertyAssignment(property)
            ? resolve(property.initializer)
            : found;
    }
    return found;
  }

  return [...calls]
    .filter(([symbol]) => symbol.name === "recordAudit")
    .flatMap(([, found]) => found)
    .map((call) => ({
      at: place(call),
      actions: field(call.arguments[1]!, "action") ?? [],
      codes: field(call.arguments[1]!, "code") ?? [],
    }));
}
