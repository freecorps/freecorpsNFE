import { readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/** Uma ação ou um código que o backend grava na trilha; `*` marca a parte que só a execução sabe. */
export type Recorded = {
  value: string;
  at: string;
  /**
   * A expressão que a leitura não resolveu; `isCode` quando ela viaja num nome `code`, e `lost`
   * quando é uma chamada que a leitura não segue, sem saber o que ela passa.
   */
  dynamic?: { text: string; isCode: boolean; lost?: boolean };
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
 * de uma função intermediária (`certificateAudit`, `pauseStream`) se resolve em quem a chama, e a
 * variável reatribuída, em cada atribuição. O que a leitura não segue fica em `dynamic`, também a
 * função que grava usada sem ser numa chamada direta.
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
  /** O que se atribui a cada variável ou parâmetro e, em `fields`, a `variável.campo`. */
  const assigned = new Map<ts.Symbol, ts.Expression[]>();
  /** De onde a desestruturação tira a variável: `({ code } = passo)`. */
  const taken = new Map<ts.Symbol, ts.Expression[]>();
  const fields = new Map<ts.Symbol, { name: string; value: ts.Expression }[]>();
  /** Identificadores fora de uma chamada direta, por nome: alias, callback, `modulo.funcao(...)`. */
  const loose = new Map<string, ts.Identifier[]>();
  const add = <K, V>(map: Map<K, V[]>, key: K | undefined, value: V) => {
    if (key === undefined) return;
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  const assignments = [
    ts.SyntaxKind.EqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.PlusEqualsToken,
  ];
  const index = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
      add(calls, symbolOf(node.expression), node);
    else if (ts.isBinaryExpression(node) && assignments.includes(node.operatorToken.kind)) {
      if (ts.isIdentifier(node.left)) add(assigned, symbolOf(node.left), node.right);
      else if (ts.isPropertyAccessExpression(node.left) && ts.isIdentifier(node.left.expression))
        add(fields, symbolOf(node.left.expression), {
          name: node.left.name.text,
          value: node.right,
        });
      else if (ts.isObjectLiteralExpression(node.left))
        for (const property of node.left.properties) {
          const target = ts.isPropertyAssignment(property) ? property.initializer : property.name;
          if (target && ts.isIdentifier(target)) add(taken, symbolOf(target), node.right);
        }
    } else if (
      ts.isIdentifier(node) &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
      !(
        (ts.isFunctionDeclaration(node.parent) || ts.isVariableDeclaration(node.parent)) &&
        node.parent.name === node
      )
    )
      add(loose, node.text, node);
    ts.forEachChild(node, index);
  };
  sources.forEach(index);

  const place = (node: ts.Node) => {
    const source = node.getSourceFile();
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    return `${source.fileName}:${line + 1}`;
  };
  const unread = (node: ts.Node, isCode = false, lost = false): Recorded => ({
    value: "*",
    at: place(node),
    dynamic: { text: node.getText(), isCode, lost },
  });
  /** O argumento `at` de quem chama a função, e cada uso dela que não é uma chamada direta. */
  function argumentsOf(symbol: ts.Symbol | undefined, at: number) {
    if (!symbol) return { passed: [], lost: [] };
    const lost: ts.Node[] = (loose.get(symbol.name) ?? []).filter(
      (node) => symbolOf(node) === symbol,
    );
    const passed: (ts.Expression | undefined)[] = [];
    for (const call of calls.get(symbol) ?? [])
      if (call.arguments.slice(0, at + 1).some(ts.isSpreadElement)) lost.push(call);
      else passed.push(call.arguments[at]);
    return { passed, lost };
  }

  function resolve(
    node: ts.Expression,
    seen: ReadonlyMap<ts.Node, Recorded[]> = new Map(),
  ): Recorded[] {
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
    if (declaration && seen.has(declaration)) return seen.get(declaration)!;
    if (declaration) {
      const next = new Map(seen).set(declaration, []);
      // Em `x = `${x}-novo``, o `x` da direita é o que chegou antes.
      const written = () => {
        const before = new Map(seen).set(declaration, found);
        return [
          ...writes.flatMap((value) => resolve(value, before)),
          ...(taken.get(symbolOf(node)!) ?? []).map((source) => unread(source)),
        ];
      };
      const writes = assigned.get(symbolOf(node)!) ?? [];
      if (ts.isParameter(declaration)) {
        const owner = declaration.parent;
        const name =
          owner.name ?? (ts.isVariableDeclaration(owner.parent) ? owner.parent.name : undefined);
        const { passed, lost } = argumentsOf(
          name && symbolOf(name),
          owner.parameters.indexOf(declaration),
        );
        found = [
          ...passed.flatMap((argument) => {
            const value = argument ?? declaration.initializer;
            return value ? resolve(value, next) : [];
          }),
          ...lost.map((use) => unread(use, false, true)),
        ];
        // Sem quem a chame, a reatribuição sozinha não diz o que chega.
        if (found.length) found = [...found, ...written()];
      } else if (ts.isVariableDeclaration(declaration)) {
        found = declaration.initializer ? resolve(declaration.initializer, next) : [];
        found = [...found, ...written()];
      }
    }
    const isCode =
      (ts.isIdentifier(node) && node.text === "code") ||
      (ts.isPropertyAccessExpression(node) && node.name.text === "code");
    if (!found.length) return [unread(node, isCode)];
    return found.map((item) =>
      item.dynamic && isCode && !item.dynamic.lost
        ? { ...item, dynamic: { ...item.dynamic, isCode } }
        : item,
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
      const symbol = symbolOf(node);
      const declaration = symbol?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
        const later = (fields.get(symbol!) ?? []).filter((write) => write.name === name);
        const first = field(declaration.initializer, name);
        return later.length
          ? [...(first ?? []), ...later.flatMap(({ value }) => resolve(value))]
          : first;
      }
    }
    if (!ts.isObjectLiteralExpression(node)) return [unread(node)];
    let found: Recorded[] | undefined;
    for (const property of node.properties) {
      // O espalhamento pode não trazer o campo (`...(x ? { action } : {})`): soma, não troca.
      if (ts.isSpreadAssignment(property)) {
        const spread = field(property.expression, name);
        if (spread) found = [...(found ?? []), ...spread];
      } else if (property.name?.getText() === name)
        found = ts.isShorthandPropertyAssignment(property)
          ? resolve(property.name)
          : ts.isPropertyAssignment(property)
            ? resolve(property.initializer)
            : found;
    }
    return found;
  }

  const recorder = [...calls.keys()].find((symbol) => symbol.name === "recordAudit");
  if (!recorder) throw new Error("recordedAudit: nenhuma chamada a recordAudit");
  const { passed, lost } = argumentsOf(recorder, 1);
  return [
    ...passed.map((entry) => ({
      actions: field(entry!, "action") ?? [unread(entry!)],
      codes: field(entry!, "code") ?? [],
    })),
    ...lost.map((use) => ({ actions: [unread(use)], codes: [] })),
  ];
}
