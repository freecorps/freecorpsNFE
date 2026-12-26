import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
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
 * Os desfechos que levam um código (`outcome`, em `lib/operationValues.ts`) e os três da Ciência
 * que não passam por eles: o `stop`, que encerra a operação (`Step`, em `lib/manifestation.ts`), e
 * o `unreadable` e o `failure` da resposta guardada (`manifestationWorker.ts`).
 */
const OUTCOMES = [
  "absent",
  "transient",
  "definitive",
  "wait",
  "uncertain",
  "stop",
  "unreadable",
  "failure",
];
/** As linhas cujo `code` a tela mostra na "Situação" ou a trilha copia depois. */
const STATES = ["operations", "captureStreams"];

/**
 * O que o backend grava, lido das fontes: em `audit`, o que cada chamada a `recordAudit`, a única
 * função que grava em `operationalAudit`, passa em `action` e em `code`; em `codes`, o código de
 * cada desfecho que um worker devolve e de cada estado salvo em `STATES`.
 *
 * O valor sai do tipo que o TypeScript dá à expressão, então vale também a constante importada, a
 * função que escolhe entre literais e a união de um validator. O parâmetro de uma função
 * intermediária (`certificateAudit`, `pauseStream`) se resolve em quem a chama, o argumento de uma
 * função do Convex, em cada `internal.<arquivo>.<função>`, o campo de um erro, em cada `new`, e a
 * variável reatribuída, em cada atribuição. O que a leitura não segue fica em `dynamic`, também a
 * função que grava usada sem ser numa chamada direta.
 */
export function readBackend(files: string[], options: ts.CompilerOptions = {}) {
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
  const calls = new Map<ts.Symbol, (ts.CallExpression | ts.NewExpression)[]>();
  /** O argumento de cada chamada a uma função do Convex, por `arquivo.função`. */
  const remotes = new Map<string, ts.Expression[]>();
  const literals: ts.ObjectLiteralExpression[] = [];
  /** O que cada `ctx.db.insert`, `patch` ou `replace` grava em `STATES`. */
  const saved: ts.Expression[] = [];
  /** O que se atribui a cada variável ou parâmetro e, em `fields`, a `variável.campo`. */
  const assigned = new Map<ts.Symbol, ts.Expression[]>();
  /** De onde a desestruturação tira a variável: `({ code } = passo)`. */
  const taken = new Map<ts.Symbol, { name: string; source: ts.Expression }[]>();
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
    if (ts.isObjectLiteralExpression(node)) literals.push(node);
    if (ts.isCallExpression(node)) {
      const [table] = node.arguments;
      if (
        /\.(insert|patch|replace)$/.test(node.expression.getText()) &&
        table &&
        ts.isStringLiteral(table) &&
        STATES.includes(table.text)
      )
        saved.push(node.arguments.at(-1)!);
      node.arguments.forEach((argument, at) => {
        const remote = /^internal\.([\w.]+)$/.exec(argument.getText())?.[1];
        const input = node.arguments[at + 1];
        if (remote && input) add(remotes, remote, input);
      });
    }
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && ts.isIdentifier(node.expression))
      add(calls, symbolOf(node.expression), node);
    else if (ts.isBinaryExpression(node) && assignments.includes(node.operatorToken.kind)) {
      if (ts.isIdentifier(node.left)) add(assigned, symbolOf(node.left), node.right);
      else if (ts.isPropertyAccessExpression(node.left) && ts.isIdentifier(node.left.expression))
        add(fields, symbolOf(node.left.expression), {
          name: node.left.name.text,
          value: node.right,
        });
      else if (
        ts.isElementAccessExpression(node.left) &&
        ts.isIdentifier(node.left.expression) &&
        ts.isStringLiteralLike(node.left.argumentExpression)
      )
        add(fields, symbolOf(node.left.expression), {
          name: node.left.argumentExpression.text,
          value: node.right,
        });
      else if (ts.isObjectLiteralExpression(node.left))
        for (const property of node.left.properties) {
          const target = ts.isPropertyAssignment(property) ? property.initializer : property.name;
          if (target && property.name && ts.isIdentifier(target))
            add(taken, symbolOf(target), { name: property.name.getText(), source: node.right });
        }
    } else if (
      ts.isIdentifier(node) &&
      !(
        (ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent)) &&
        node.parent.expression === node
      ) &&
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
    for (const call of calls.get(symbol) ?? []) {
      const given = call.arguments ?? [];
      if (given.slice(0, at + 1).some(ts.isSpreadElement)) lost.push(call);
      else passed.push(given[at]);
    }
    return { passed, lost };
  }
  /** O que chega num parâmetro: de quem chama a função pelo nome ou, no `handler`, pelo Convex. */
  function received(parameter: ts.ParameterDeclaration) {
    const owner = parameter.parent;
    const at = owner.parameters.indexOf(parameter);
    if (ts.isPropertyAssignment(owner.parent) && owner.parent.name.getText() === "handler") {
      const exported = owner.parent.parent.parent.parent;
      const file = basename(owner.getSourceFile().fileName, ".ts");
      return {
        passed:
          at === 1 && ts.isVariableDeclaration(exported)
            ? (remotes.get(`${file}.${exported.name.getText()}`) ?? [])
            : [],
        lost: [],
      };
    }
    const name =
      owner.name ?? (ts.isVariableDeclaration(owner.parent) ? owner.parent.name : undefined);
    return argumentsOf(name && symbolOf(name), at);
  }

  /** O nome do campo, também em `"code"` e `["code"]`. */
  const nameOf = (name: ts.PropertyName) => {
    const node = ts.isComputedPropertyName(name) ? name.expression : name;
    return ts.isStringLiteralLike(node) ? node.text : node.getText();
  };
  const awaited = (node: ts.Expression): ts.Expression =>
    ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)
      ? awaited(node.expression)
      : node;
  function returnsOf(body: ts.ConciseBody): ts.Expression[] {
    if (!ts.isBlock(body)) return [body];
    const found: ts.Expression[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
      ts.forEachChild(node, visit);
    };
    visit(body);
    return found;
  }

  /** Evita a volta infinita de uma função que se chama com o próprio campo. */
  const open = new Set<string>();
  /**
   * O campo `name` de um valor que não é um objeto escrito ali: seguido até quem o montou ou, sem
   * isso, lido do tipo. `undefined` quando o tipo não tem o campo, `null` quando não há como ler.
   */
  function traced(node: ts.Expression, name: string): Recorded[] | null | undefined {
    const found = checker.getTypeAtLocation(node);
    const type = checker.getAwaitedType(found) ?? found;
    const members = (type.isUnion() ? type.types : [type]).filter(
      (member) => !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
    );
    const known = !members.some(
      (member) => member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown),
    );
    const properties = members.flatMap((member) => checker.getPropertyOfType(member, name) ?? []);
    if (known && !properties.length) return undefined;
    const values = properties.flatMap((property) => {
      const value = checker.getTypeOfSymbolAtLocation(property, node);
      return value.isUnion() ? value.types : [value];
    });
    const written = values.filter(
      (value) => !(value.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
    );
    if (known && written.every((value) => value.isStringLiteral()))
      return written.map((value) => ({ value: value.value, at: place(node) }));
    const owner = properties[0]?.valueDeclaration?.parent;
    const declaration = ts.isIdentifier(node) ? symbolOf(node)?.valueDeclaration : undefined;
    const key = `${place(declaration ?? node)}:${(declaration ?? node).pos}:${name}`;
    if (open.has(key)) return [];
    open.add(key);
    try {
      if (owner && ts.isClassDeclaration(owner) && owner.name) {
        const made = owner.members.find(ts.isConstructorDeclaration);
        const at = made?.parameters.findIndex((item) => item.name.getText() === name) ?? -1;
        if (at < 0) return null;
        const { passed, lost } = argumentsOf(symbolOf(owner.name), at);
        // `instanceof`, `Classe["campo"]` e o tipo não constroem: só o que cria importa.
        const other = lost.filter((use) => ts.isCallExpression(use) || ts.isNewExpression(use));
        return [
          ...passed.flatMap((argument) => (argument ? resolve(argument) : [])),
          ...other.map((use) => unread(use, false, true)),
        ];
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        // `const { code } = localFailure(error)`: o que cada `return` da função monta.
        const made = symbolOf(node.expression)?.valueDeclaration;
        const callee = made && ts.isVariableDeclaration(made) ? made.initializer : made;
        if (!callee || !(ts.isFunctionDeclaration(callee) || ts.isArrowFunction(callee)))
          return null;
        if (!callee.body) return null;
        return returnsOf(callee.body).flatMap((value) => field(value, name) ?? []);
      }
      if (declaration && ts.isParameter(declaration)) {
        const { passed, lost } = received(declaration);
        if (!passed.length && !lost.length) return null;
        return [
          ...passed.flatMap((argument) => (argument && field(argument, name)) ?? []),
          ...lost.map((use) => unread(use, false, true)),
        ];
      }
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
        const from = awaited(declaration.initializer);
        if (ts.isObjectLiteralExpression(from)) return field(node, name);
        if (ts.isCallExpression(from)) return traced(from, name);
      }
      return null;
    } finally {
      open.delete(key);
    }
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
          ...(taken.get(symbolOf(node)!) ?? []).flatMap(
            ({ name, source }) => traced(source, name) ?? [unread(source)],
          ),
        ];
      };
      const writes = assigned.get(symbolOf(node)!) ?? [];
      if (ts.isParameter(declaration)) {
        const { passed, lost } = received(declaration);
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
      } else if (ts.isBindingElement(declaration)) {
        // `handler: async (ctx, { code })` e `const { code } = passo`.
        const whole = declaration.parent.parent;
        const name = (declaration.propertyName ?? declaration.name).getText();
        if (ts.isParameter(whole))
          found = received(whole).passed.flatMap(
            (argument) => (argument && field(argument, name)) ?? [],
          );
        else if (ts.isVariableDeclaration(whole) && whole.initializer)
          found = traced(whole.initializer, name) ?? [];
        if (found.length) found = [...found, ...written()];
      }
    } else if (ts.isPropertyAccessExpression(node))
      found = traced(node.expression, node.name.text) ?? [];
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
    if (!ts.isObjectLiteralExpression(node)) {
      const found = traced(node, name);
      return found === null ? [unread(node)] : found;
    }
    let found: Recorded[] | undefined;
    for (const property of node.properties) {
      // O espalhamento pode não trazer o campo (`...(x ? { action } : {})`): soma, não troca.
      if (ts.isSpreadAssignment(property)) {
        const spread = field(property.expression, name);
        if (spread) found = [...(found ?? []), ...spread];
      } else if (property.name && nameOf(property.name) === name)
        found = ts.isShorthandPropertyAssignment(property)
          ? resolve(property.name)
          : ts.isPropertyAssignment(property)
            ? resolve(property.initializer)
            : found;
    }
    return found;
  }

  const recorder = [...calls.keys()].find((symbol) => symbol.name === "recordAudit");
  if (!recorder) throw new Error("readBackend: nenhuma chamada a recordAudit");
  const { passed, lost } = argumentsOf(recorder, 1);
  const audit = [
    ...passed.map((entry) => ({
      actions: field(entry!, "action") ?? [unread(entry!)],
      codes: field(entry!, "code") ?? [],
    })),
    ...lost.map((use) => ({ actions: [unread(use)], codes: [] })),
  ];

  // O desfecho cujo `kind` a leitura não resolve conta como desfecho, para não sumir calado. O
  // validator (`kind: v.string()`) descreve o objeto, não o monta.
  const outcomes = literals
    .filter((node) =>
      field(node, "kind")?.some((kind) =>
        kind.dynamic ? !/^v\.\w+\(/.test(kind.dynamic.text) : OUTCOMES.includes(kind.value),
      ),
    )
    .flatMap((node) => {
      // `const saida = { … }; saida.code = …`: vale também o que se atribui depois.
      let whole: ts.Expression = node;
      while (ts.isAsExpression(whole.parent) || ts.isSatisfiesExpression(whole.parent))
        whole = whole.parent;
      const { parent } = whole;
      const name = ts.isVariableDeclaration(parent)
        ? parent.name
        : ts.isBinaryExpression(parent) && parent.right === whole
          ? parent.left
          : undefined;
      const later = (name && fields.get(symbolOf(name)!)) ?? [];
      return [
        ...(field(node, "code") ?? []),
        ...later.filter((write) => write.name === "code").flatMap(({ value }) => resolve(value)),
      ];
    });
  const states = saved.flatMap((value) => field(value, "code") ?? []);
  return { audit, codes: [...outcomes, ...states] };
}
