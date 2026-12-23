// Orçamento versionado em budget.json (docs/desenvolvimento/ci.md, Orçamento de
// bundle e benchmarks): os tetos do gzip dos chunks principais do console, com
// uma folga acima do medido, e os dos benchmarks da plataforma. Cada número é um teto:
// maior afrouxa. Uma PR que aumenta ou remove um número precisa da label
// BUDGET_LABEL; um número novo só aperta e passa.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { repoRoot } from "./repo-root.mjs";

export const BUDGET_FILE = "budget.json";
export const BUDGET_LABEL = "budget-increase";

/**
 * O que a primeira visita carrega: `theme.js` (clássico e bloqueante no
 * `console.html`), o módulo da landing (`index.js`, do `index.html`) e o estilo dela
 * (`landing.css` e, depois do hero, `landing-below.css`, com o hash do conteúdo em
 * `assets/` desde a #574), e
 * o módulo do painel (`console.js`, do `console.html`), que importa `main.js`,
 * e este os demais. As rotas são chunks preguiçosos e entram só no total.
 */
export const PRINCIPAL_CHUNKS = [
  "theme.js",
  "assets/index.js",
  "assets/console.js",
  "assets/main.js",
  "assets/main.css",
  "assets/console-shared.js",
  "assets/rolldown-runtime.js",
  "assets/landing.css",
  "assets/landing-below.css",
];

// Chaves do manifesto do Vite que a carga a frio de cada rota pede. `console-entry.ts` pede as de
// `boot` em toda página; uma chave que começa por `_` é um chunk comum, sem o hash.
const boot = ["console.html", "_console-shared.js", "src/main.tsx"];
const organization = [
  ...boot,
  "src/session/protected-layout.tsx",
  "src/organizations/organization-layout.tsx",
];
/**
 * Rotas com teto próprio (#1022): o que `console-entry.ts` pede para o endereço mais o
 * componente preguiçoso da rota. A seção que uma página só baixa quando a pessoa a abre não
 * entra. Mudou o que uma delas pede, mude aqui.
 */
export const BUDGET_ROUTES = {
  "/login": boot,
  "/app/:org": [...organization, "src/organizations/organization-home.tsx"],
  "/app/:org/documents": [...organization, "src/documents/documents.tsx"],
  "/app/:org/companies": [...organization, "src/companies/companies.tsx"],
  "/app/:org/developer/projects": [...organization, "src/projects/projects.tsx"],
};

/** O guia que representa os demais no orçamento (#1023): todos abrem com os mesmos módulos. */
export const BUDGET_GUIDE = "/docs/primeira-chamada";

/** Nome do asset sem o hash de conteúdo do Rolldown (`main-Dq3xLm8f.js` vira `main.js`). */
export function stableName(file) {
  return file.replace(/-[\w-]{8}(\.\w+)$/, "$1");
}

/**
 * Troca por zeros o commit que o build carimba no bundle, inteiro ou abreviado
 * (7 caracteres ou mais): o gzip mudaria alguns bytes a cada commit. O
 * resultado é o texto que o mesmo código daria compilado com o SHA em zeros.
 * @param {string} text
 * @param {string} sha
 */
export function withoutRevision(text, sha) {
  const [head, tail] = [sha.slice(0, 7), sha.slice(7)];
  let optional = "";
  for (const digit of tail.split("").reverse()) optional = `(?:${digit}${optional})?`;
  return text.replace(new RegExp(head + optional, "g"), (stamp) => "0".repeat(stamp.length));
}

/**
 * Gzip nível 9 de cada arquivo separadamente, como `measure-console-bundle.mjs`,
 * depois de trocar no texto o nome com hash de cada asset pelo nome estável:
 * `main.js` importa as rotas pelo nome, e o hash novo de uma rota mudaria o
 * gzip dele em alguns bytes, para mais ou para menos, sem que ele mudasse.
 * Com `sha`, mede o pacote carimbado com esse commit como se fosse o build de
 * SHA em zeros (`withoutRevision`).
 * @param {string} dist
 * @param {string} [sha]
 * @param {string} [assets] a pasta dos arquivos com hash: a do painel ou a do site de documentação
 * @returns {Map<string, number>}
 */
function gzipSizes(dist, sha, assets = "assets") {
  if (sha !== undefined && !/^[a-f0-9]{40}$/.test(sha))
    throw new Error("O pacote do console não registra o commit do build");
  const all = readdirSync(join(dist, assets));
  const renames = all
    .filter((file) => stableName(file) !== file)
    .map((file) => [file, stableName(file)]);
  const files = [
    ...all.filter((file) => /\.(js|css)$/.test(file)).map((file) => `${assets}/${file}`),
    ...(assets === "assets" ? ["theme.js"] : []),
  ];
  const sizes = new Map();
  for (const path of files) {
    // latin1 preserva cada byte; só os nomes, em ASCII, mudam.
    let text = readFileSync(join(dist, path), "latin1");
    for (const [hashed, stable] of renames) text = text.replaceAll(hashed, stable);
    if (sha) text = withoutRevision(text, sha);
    sizes.set(path, gzipSync(Buffer.from(text, "latin1"), { level: 9 }).length);
  }
  return sizes;
}

/**
 * O JS que cada rota de BUDGET_ROUTES baixa a frio: o fechamento por import estático das chaves
 * dela no manifesto do Vite (`vp build --manifest`), cada arquivo uma vez. O CSS fica de fora: é
 * o mesmo em todas e `main.css` já tem teto.
 * @param {string} dist
 * @param {Map<string, number>} sizes
 */
function measureRoutes(dist, sizes) {
  const manifest = JSON.parse(readFileSync(join(dist, ".vite/manifest.json"), "utf8"));
  const chunk = (key) => {
    const matches = manifest[key]
      ? [key]
      : Object.keys(manifest).filter((candidate) => stableName(candidate) === key);
    if (matches.length !== 1)
      throw new Error(
        `O manifesto do console tem ${matches.length} chunk(s) ${key}; atualize BUDGET_ROUTES em scripts/lib/budget.mjs`,
      );
    return manifest[matches[0]];
  };
  return Object.fromEntries(
    Object.entries(BUDGET_ROUTES).map(([route, keys]) => {
      const files = new Set();
      const visit = (key) => {
        const { file, imports = [] } = chunk(key);
        if (files.has(file)) return;
        files.add(file);
        imports.forEach(visit);
      };
      keys.forEach(visit);
      return [route, [...files].reduce((sum, file) => sum + sizes.get(file), 0)];
    }),
  );
}

/**
 * O site de documentação: o JS que um guia pede ao abrir, pelos módulos que o HTML anuncia
 * (`modulepreload`, o fechamento da rota escrito pelo React Router), e `docs/total`, todo JS e
 * CSS de `docs/assets/`, que pega o que só carrega depois (a referência da API, a busca). Os
 * scripts que o build tira do HTML, em `inline/`, levam os dados da página e ficam de fora.
 * @param {string} dist
 * @param {string} [sha]
 */
function measureDocs(dist, sha) {
  const sizes = gzipSizes(dist, sha, "docs/assets");
  const html = readFileSync(join(dist, `${BUDGET_GUIDE}.html`), "utf8");
  const files = new Set(
    [...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g)].map(([, file]) => file),
  );
  if (!files.size) throw new Error(`${BUDGET_GUIDE} não anuncia nenhum módulo`);
  return {
    [BUDGET_GUIDE]: [...files].reduce((sum, file) => sum + sizes.get(file), 0),
    "docs/total": [...sizes.values()].reduce((sum, size) => sum + size, 0),
  };
}

/**
 * O gzip dos chunks principais, `total` (todo JS e CSS de `assets/`, inclusive os chunks
 * preguiçosos, mais `theme.js`), o JS de cada rota de BUDGET_ROUTES e o site de documentação,
 * que fica fora do `total`.
 * @param {string} dist
 * @param {string} [sha]
 * @returns {Record<string, number>}
 */
export function measureConsole(dist, sha) {
  const sizes = gzipSizes(dist, sha);
  const files = [...sizes.keys()];
  const measured = {};
  for (const name of PRINCIPAL_CHUNKS) {
    // Só os principais precisam de nome único; os demais entram no total pelo nome real.
    const matches = files.filter((path) => stableName(path) === name);
    if (matches.length !== 1)
      throw new Error(
        `O build do console tem ${matches.length} arquivo(s) ${name}; atualize PRINCIPAL_CHUNKS em scripts/lib/budget.mjs`,
      );
    measured[name] = sizes.get(matches[0]);
  }
  measured.total = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  return { ...measured, ...measureRoutes(dist, sizes), ...measureDocs(dist, sha) };
}

/** Folga mínima, em bytes, de um teto do console: protege os chunks pequenos. */
export const CONSOLE_MIN_HEADROOM = 256;

/**
 * Folga que `budget:update` deixa acima do medido: 1% dele, no mínimo
 * CONSOLE_MIN_HEADROOM. Uma PR que muda o bundle dentro da folga não toca
 * budget.json, e duas PRs do console abertas ao mesmo tempo não conflitam no
 * arquivo (#443).
 * @param {number} measured
 */
export function consoleHeadroom(measured) {
  return Math.max(CONSOLE_MIN_HEADROOM, Math.ceil(measured / 100));
}

/**
 * O que cada teto registrado diz do gzip medido, nome a nome: `acima` quando o
 * medido passou do teto, `folgado` quando o teto ficou mais de duas folgas
 * acima do medido (uma redução que não baixou o teto deixaria um aumento
 * posterior entrar sem label e sem diff) e `ausente` quando um lado não tem o
 * nome. Dentro da faixa, nada aparece.
 * @param {Record<string, number> | undefined} ceilings
 * @param {Record<string, number>} measured
 * @returns {{ name: string, ceiling: number | undefined, measured: number | undefined, problem: "acima" | "folgado" | "ausente" }[]}
 */
export function consoleViolations(ceilings, measured) {
  const names = [...new Set([...Object.keys(ceilings ?? {}), ...Object.keys(measured)])];
  return names.flatMap((name) => {
    const ceiling = ceilings?.[name];
    const value = measured[name];
    const row = { name, ceiling, measured: value };
    if (ceiling === undefined || value === undefined) return [{ ...row, problem: "ausente" }];
    if (value > ceiling) return [{ ...row, problem: "acima" }];
    if (ceiling - value > 2 * consoleHeadroom(value)) return [{ ...row, problem: "folgado" }];
    return [];
  });
}

/**
 * Tetos que `budget:update` grava: o registrado continua quando o medido está
 * dentro da faixa dele; os demais passam a medido mais a folga. Assim rodar o
 * comando numa PR que não saiu da faixa não muda o arquivo.
 * @param {Record<string, number> | undefined} ceilings
 * @param {Record<string, number>} measured
 * @returns {Record<string, number>}
 */
export function updatedCeilings(ceilings, measured) {
  const outside = new Set(consoleViolations(ceilings, measured).map(({ name }) => name));
  return Object.fromEntries(
    Object.entries(measured).map(([name, value]) => {
      const kept = ceilings?.[name];
      // Um nome fora de `outside` já tem teto registrado dentro da faixa, que fica; o teste
      // de `kept` só estreita o tipo.
      return [
        name,
        outside.has(name) || kept === undefined ? value + consoleHeadroom(value) : kept,
      ];
    }),
  );
}

/**
 * A entrada `"console"` de budget.json com os tetos dados, na indentação do
 * arquivo, para trocar a registrada sem rodar o build.
 * @param {Record<string, number>} ceilings
 */
export function consoleEntry(ceilings) {
  return JSON.stringify({ console: { gzipBytes: ceilings } }, null, 2)
    .split("\n")
    .slice(1, -1)
    .join("\n");
}

const problemText = {
  acima: "acima do teto",
  folgado: "teto folgado",
  ausente: "ausente",
};

/**
 * Resumo em Markdown do que saiu da faixa, para o resumo do job: cada teto e
 * medido, o comando e a entrada com os tetos novos pronta para copiar.
 * @param {ReturnType<typeof consoleViolations>} violations
 * @param {Record<string, number> | undefined} ceilings
 * @param {Record<string, number>} measured
 */
export function violationSummary(violations, ceilings, measured) {
  const cell = (value) => (value === undefined ? "ausente" : String(value));
  return [
    `### O bundle medido saiu da faixa de ${BUDGET_FILE}`,
    "",
    "| Arquivo ou rota | Teto | Medido | Situação |",
    "| --- | ---: | ---: | --- |",
    ...violations.map(
      (row) =>
        `| \`${row.name}\` | ${cell(row.ceiling)} | ${cell(row.measured)} | ${problemText[row.problem]} |`,
    ),
    "",
    `Rode \`bun run budget:update\` e faça commit, ou troque a entrada \`console\` de \`${BUDGET_FILE}\` por esta, medida neste runner. Um teto maior pede a label \`${BUDGET_LABEL}\` na PR.`,
    "",
    "```json",
    consoleEntry(updatedCeilings(ceilings, measured)),
    "```",
    "",
  ].join("\n");
}

/** Folhas numéricas por caminho (`console.gzipBytes.total`). */
function leaves(value, prefix = "", out = new Map()) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`${prefix} em ${BUDGET_FILE} não é um número finito e não negativo`);
    // Uma chave com ponto daria o mesmo caminho que um objeto aninhado, e a
    // última esconderia a outra.
    if (out.has(prefix)) throw new Error(`${prefix} aparece duas vezes em ${BUDGET_FILE}`);
    out.set(prefix, value);
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value))
      leaves(child, prefix ? `${prefix}.${key}` : key, out);
  } else throw new Error(`${prefix || "A raiz"} de ${BUDGET_FILE} não é número nem objeto`);
  return out;
}

/**
 * O que a PR afrouxa em relação à base: um teto maior ou removido. Um teto novo
 * aperta e não aparece aqui.
 * @returns {{ path: string, base: number, head: number | undefined }[]}
 */
export function budgetIncreases(base, head) {
  const before = leaves(base);
  const after = leaves(head);
  return [...before]
    .filter(([path, value]) => !after.has(path) || after.get(path) > value)
    .map(([path, value]) => ({ path, base: value, head: after.get(path) }));
}

/** Rótulos separados por vírgula ou quebra de linha, como o passo do CI os passa. */
export function parseLabels(text) {
  return (text ?? "")
    .split(/[\n,]/)
    .map((label) => label.trim())
    .filter(Boolean);
}

/**
 * Veredito da PR: aprova sem aumento, ou com aumento e a label.
 * @param {unknown} base budget.json da base, ou `null` quando a base não o tem
 * @param {unknown} head budget.json da PR
 * @param {string[]} labels
 */
export function budgetVerdict(base, head, labels) {
  // Sem base, compara com o vazio: nada aumenta, mas o arquivo novo passa pela
  // mesma validação de tetos numéricos.
  const increases = budgetIncreases(base ?? {}, head);
  const accepted = labels.includes(BUDGET_LABEL);
  return { increases, accepted, ok: increases.length === 0 || accepted };
}

export function readBudget(root = repoRoot) {
  return JSON.parse(readFileSync(join(root, BUDGET_FILE), "utf8"));
}

/**
 * Compara o budget.json do checkout com o da base e lança quando um teto
 * aumentou ou saiu sem a label. Os rótulos só são lidos quando há aumento.
 * @param {{ base: string, readLabels: () => Promise<string[]> | string[], root?: string, log?: (line: string) => void }} options
 */
export async function compareBudget({ base, readLabels, root = repoRoot, log = console.log }) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  // Uma ref que não resolve é erro, nunca "base sem arquivo", que aprovaria tudo.
  try {
    git("rev-parse", "--verify", `${base}^{commit}`);
  } catch {
    throw new Error(`A base ${base} não é um commit deste checkout`);
  }
  let baseBudget = null;
  try {
    baseBudget = JSON.parse(git("show", `${base}:${BUDGET_FILE}`));
  } catch (error) {
    if (error instanceof SyntaxError) throw error;
    // A base anterior ao orçamento não tem o arquivo: não há teto a afrouxar.
    log(`${base} não tem ${BUDGET_FILE}; nada a comparar`);
  }
  // A PR que apaga o arquivo remove todos os tetos: cada um aparece como removido.
  let head = {};
  try {
    head = readBudget(root);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (budgetVerdict(baseBudget, head, []).ok) {
    log(`${BUDGET_FILE}: nenhum teto aumentou nem saiu em relação a ${base}`);
    return;
  }
  const verdict = budgetVerdict(baseBudget, head, await readLabels());
  for (const { path, base: before, head: after } of verdict.increases)
    log(`${path}: ${before} -> ${after ?? "removido"}`);
  if (!verdict.ok)
    throw new Error(
      `A PR aumenta ou remove tetos de ${BUDGET_FILE}. Se o aumento é de propósito, adicione a label ${BUDGET_LABEL} e reexecute o Validate.`,
    );
  log(`Aumento aceito pela label ${BUDGET_LABEL}`);
}

/**
 * Tetos de um benchmark, com as chaves que o teste usa; uma chave ausente é
 * erro, nunca um teto `undefined` que toda comparação aceitaria.
 * @template {string} K
 * @param {string} name
 * @param {readonly K[]} keys
 * @returns {Record<K, number>}
 */
export function benchmarkLimits(name, keys, budget = readBudget()) {
  const limits = budget.benchmarks?.[name];
  const result = /** @type {Record<K, number>} */ ({});
  for (const key of keys) {
    const value = limits?.[key];
    if (typeof value !== "number")
      throw new Error(`${BUDGET_FILE} não tem benchmarks.${name}.${key}`);
    result[key] = value;
  }
  return result;
}
