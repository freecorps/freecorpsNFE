import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

// Fonte única da classificação dos testes: vite.config.ts monta os projetos do
// Vitest a partir desta lista, e o relatório do CI (scripts/lib/ci.mjs) agrupa
// cada arquivo pela suíte `report` do projeto que o contém. Um caminho novo de
// teste entra aqui, num único projeto; um arquivo sem dono reprova
// tests/ci.testProjects.test.ts.
const tooling = [
  "scripts/**/*.test.ts",
  "tooling/**/*.test.ts",
  "apps/console/e2e/**/*.test.ts",
  ".agents/skills/*/scripts/*.test.ts",
  "apps/docs/scripts/**/*.test.ts",
  "apps/docs/app/**/*.test.ts",
  "tests/{worktree,validation,ci.,fixtureCorpus}*.test.ts",
];
const benchmarks = ["platform/**/*.benchmark.test.ts", "tests/**/*.benchmark.test.ts"];
// Testes que leem a árvore inteira: os identificadores de todo Markdown, a
// classificação de todo arquivo versionado para a cópia pública, o status das
// ADRs e os links relativos em todo Markdown, as provas citadas pelos
// documentos de entrada, que leem testes de qualquer pasta, e o guarda da lista
// de documentação, que lê todo código-fonte; e a tabela de recibos operacionais,
// que lê a história do Git até o HEAD (#127). Numa área própria, a `tooling` só
// repete a execução quando muda o que ela lê, não a cada arquivo do
// repositório. Os cinco primeiros são também
// os testes do modo de documentação do CI (`documentationTests` em
// scripts/lib/ci-changes.mjs).
const repository = [
  "scripts/public-copy/{public-identifiers,public-tree}.test.ts",
  "scripts/repo/adr-status.test.ts",
  "scripts/repo/doc-links.test.ts",
  "scripts/repo/docs-claims.test.ts",
  "tests/ci.changes.test.ts",
  "scripts/repo/receipts.test.ts",
];
// Os testes da plataforma ficam ao lado do módulo (platform/convex/, inclusive lib/ e
// testing/) e dos Workers de apps/console/; em tests/ ficam só os transversais.
const platform = [
  "platform/**/*.test.ts",
  "apps/console/*.test.ts",
  "tests/{publicSite,referenceCorpus}.test.ts",
];
const packages = ["packages/**/*.test.ts"];
// Testes de componente do console num Chromium de verdade, com layout, foco e
// CSS reais (docs/desenvolvimento/testes.md, "jsdom ou navegador").
const consoleBrowser = ["apps/console/src/**/*.browser.test.tsx"];

/**
 * `timeout` é o limite por teste em ms antes dos ajustes de ambiente;
 * `report` é a suíte do relatório do CI (.ci-results/tests.json);
 * `shared` roda a área sem isolamento por arquivo (`vitestProjects`);
 * `browser` roda a área no modo browser do Vitest, com Playwright e Chromium
 * headless (vite.config.ts).
 */
export const testProjects = [
  {
    name: "platform",
    include: platform,
    exclude: benchmarks,
    timeout: 20_000,
    report: "platform",
    shared: true,
  },
  { name: "packages", include: packages, timeout: 20_000, report: "platform", shared: true },
  {
    name: "console",
    include: ["apps/*/src/**/*.test.{ts,tsx}"],
    exclude: consoleBrowser,
    timeout: 20_000,
    report: "platform",
    shared: true,
  },
  {
    name: "console-browser",
    include: consoleBrowser,
    timeout: 20_000,
    report: "platform",
    browser: true,
  },
  {
    name: "tooling",
    include: tooling,
    exclude: [...benchmarks, ...repository],
    timeout: 60_000,
    report: "infrastructure",
    shared: true,
  },
  {
    name: "repository",
    include: repository,
    timeout: 60_000,
    report: "infrastructure",
    shared: true,
  },
  { name: "benchmark", include: benchmarks, timeout: 120_000, report: "platform", shared: true },
];

/**
 * Áreas de testes cujas tarefas `ci:test:<área>` estão em `tasks` (a lista do
 * modo `affected`, CI_VALIDATE_SKIP), na ordem de `testProjects`. O grafo
 * (vite.config.ts) e o resumo do job (`ci.mjs summary`) derivam daqui as
 * mesmas áreas puladas.
 * @param {string[]} tasks
 */
export function skippedAreas(tasks) {
  return testProjects.map(({ name }) => name).filter((name) => tasks.includes(`ci:test:${name}`));
}

export const reportSuites = ["platform", "infrastructure"];

const matches = (file, patterns = []) =>
  patterns.some((pattern) => posix.matchesGlob(file, pattern));

/** Projetos que contêm o arquivo, com o caminho relativo à raiz e `/`. */
export function projectsFor(file) {
  return testProjects.filter(
    ({ include, exclude }) => matches(file, include) && !matches(file, exclude),
  );
}

/** Suíte do relatório do único projeto que contém o arquivo. */
export function suiteFor(file) {
  const owners = projectsFor(file);
  if (owners.length !== 1)
    throw new Error(
      owners.length ? "Test file belongs to more than one project" : "Test file has no project",
    );
  return owners[0].report;
}

const root = fileURLToPath(new URL("../../", import.meta.url)).replaceAll("\\", "/");
const mocking = /\bvi\.(mock|doMock)\(/;
// `from "./x"`, `import "./x"` e `import("./x")`, com caminho relativo.
const localImport = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.\.?\/[^"']+)["']/g;

const ignoredDirs = new Set(["node_modules", "dist"]);
// Pastas geradas específicas (não pular nomes genéricos como `scripts/build`).
const ignoredPaths = new Set(["apps/docs/build"]);

/**
 * Prefixo fixo (sem coringas) de um padrão de glob e se ele precisa descer em
 * subpastas. Caminhar só a pasta alcançada evita listar pastas geradas como
 * `apps/docs/build` ou árvores de outras áreas que invalidariam o cache do
 * Vite Task.
 */
function walkRoot(pattern) {
  const parts = pattern.split("/");
  const literal = [];
  for (const part of parts.slice(0, -1)) {
    if (/[*?{}[\]]/.test(part)) break;
    literal.push(part);
  }
  const rest = parts.slice(literal.length);
  return {
    dir: literal.join("/"),
    recursive: rest.length > 1 || rest[0]?.includes("**"),
  };
}

/**
 * Arquivos de teste de um projeto, relativos à raiz e com `/`. A caminhada é
 * manual: pula `node_modules`, `dist`, `build` e pastas com ponto e nunca segue
 * symlink (o `Dirent` de um symlink não é diretório nem arquivo). O `recursive`
 * do `readdirSync` descia pelos links de `node_modules` até o `dist` que outra
 * tarefa do grafo recria ao mesmo tempo e falhava com ENOENT. Uma subpasta que
 * some durante a caminhada não tinha teste a contar.
 */
function filesOf({ include, exclude }) {
  const files = new Set();
  const seenDirs = new Map();
  for (const pattern of include) {
    const { dir, recursive } = walkRoot(pattern);
    seenDirs.set(dir, (seenDirs.get(dir) ?? false) || recursive);
  }
  const walk = (dir, top, recursive) => {
    let entries;
    try {
      entries = readdirSync(root + dir, { withFileTypes: true });
    } catch (error) {
      if (!top && (error.code === "ENOENT" || error.code === "ENOTDIR")) return;
      throw error;
    }
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (
          recursive &&
          !ignoredDirs.has(entry.name) &&
          !ignoredPaths.has(path) &&
          !entry.name.startsWith(".")
        )
          walk(path, false, true);
      } else if (entry.isFile() && matches(path, include) && !matches(path, exclude))
        files.add(path);
    }
  };
  for (const [dir, recursive] of seenDirs) walk(dir, true, recursive);
  return [...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * O arquivo, ou um módulo de `tests/` que ele importa (estático, de efeito ou
 * dinâmico; sem extensão, com `.js` ou como diretório com `index`), chama
 * vi.mock ou vi.doMock. Caminhos relativos à raiz, com `/`.
 */
export function mocks(file, seen = new Set()) {
  if (seen.has(file)) return false;
  seen.add(file);
  const source = readFileSync(root + file, "utf8");
  if (mocking.test(source)) return true;
  return [...source.matchAll(localImport)].some(([, specifier]) => {
    const target = posix.join(posix.dirname(file), specifier).replace(/\.[cm]?js$/, "");
    // Só helpers sob `tests/` são seguidos; checar antes de `existsSync` evita
    // que o Vite Task registre stat() em centenas de arquivos fora de `tests/`.
    if (!target.startsWith("tests/")) return false;
    const module = [
      target,
      ...[".ts", ".tsx", "/index.ts", "/index.tsx"].map((s) => target + s),
    ].find((path) => /\.tsx?$/.test(path) && existsSync(root + path));
    return Boolean(module && mocks(module, seen));
  });
}

function buildAreaProjects(project) {
  const base = { ...project, area: project.name };
  if (!project.shared) return [Object.freeze({ ...base, isolate: true })];
  const isolated = filesOf(project).filter((file) => mocks(file));
  if (isolated.length === 0) return [Object.freeze({ ...base, isolate: false })];
  return [
    { ...base, exclude: [...(project.exclude ?? []), ...isolated], isolate: false },
    { ...base, name: `${project.name}-isolated`, include: isolated, isolate: true },
  ].map((entry) => Object.freeze(entry));
}

/** @type {Map<string, ReadonlyArray<ReturnType<typeof buildAreaProjects>[number]>>} */
/** @type {Map<string, ReturnType<typeof buildAreaProjects>>} */
const areaCache = new Map();

/**
 * @param {(typeof testProjects)[number]} project
 * @returns {ReturnType<typeof buildAreaProjects>}
 */
function projectsOfArea(project) {
  let cached = areaCache.get(project.name);
  if (!cached) {
    cached = buildAreaProjects(project);
    areaCache.set(project.name, cached);
  }
  return cached;
}

/**
 * Os projetos do Vitest. Uma área `shared` com arquivos que chamam vi.mock ou
 * vi.doMock vira dois: `<área>`, sem isolamento por arquivo, e `<área>-isolated`,
 * com worker novo por arquivo. Quando nenhum arquivo da área moca módulo, roda
 * só `<área>` sem isolamento. O resultado por área é cacheado por carga do
 * módulo.
 */
export function vitestProjects() {
  projects ??= Object.freeze(testProjects.flatMap(projectsOfArea));
  return projects;
}

/**
 * Só os projetos do Vitest das áreas necessárias para `requested` (os nomes
 * passados em `--project`), sem ler arquivos de teste das outras áreas `shared`.
 * Sem lista (ou quando `tooling` entra, porque `tests/ci.testProjects.test.ts`
 * inspeciona todos os projetos), devolve `vitestProjects()` inteiro.
 * @param {string[] | null | undefined} requested
 */
export function vitestProjectsFor(requested) {
  if (!requested?.length) return vitestProjects();
  // `--project` aceita curingas no Vitest (ex.: `platform*`, `*`, `!tooling`):
  // quando há padrão, monta só as áreas que podem casar (ou todas em negação).
  if (requested.some((name) => name.startsWith("!"))) return vitestProjects();
  const hasGlob = (value) => /[*?{}[\]]/.test(value);
  const matched = testProjects.filter(({ name }) =>
    requested.some((pattern) =>
      hasGlob(pattern)
        ? posix.matchesGlob(name, pattern) || posix.matchesGlob(`${name}-isolated`, pattern)
        : pattern === name || pattern === `${name}-isolated`,
    ),
  );
  if (matched.some(({ name }) => name === "tooling")) return vitestProjects();
  return matched.flatMap(projectsOfArea);
}

/** @type {Readonly<ReturnType<typeof buildAreaProjects>[number][]> | undefined} */
let projects;

/**
 * Arquivos de teste que a área roda, somados os projetos dela, relativos à
 * raiz e com `/`. O CI confere que o recibo de cada área contou exatamente
 * esses arquivos (`collectTests` em scripts/lib/ci.mjs).
 */
export function areaFiles(area) {
  const project = testProjects.find(({ name }) => name === area);
  if (!project) throw new Error(`Unknown test area: ${area}`);
  return filesOf(project);
}

/**
 * Globs dos arquivos de teste da área, como entrada de cache das tarefas
 * `test:<área>` e `ci:test:<área>` (vite.config.ts). O rastreamento automático
 * não vê um teste novo quando a listagem da pasta dele está fora das entradas
 * (`!packages/*` e `!apps/*` em `generated`), e a tarefa repetia o recibo sem o
 * arquivo (#598). Com o glob, criar ou apagar um teste da área muda a chave.
 * Os `exclude` ficam de fora: um negativo tiraria também o que a execução lê.
 */
export function areaInputs(area) {
  const project = testProjects.find(({ name }) => name === area);
  if (!project) throw new Error(`Unknown test area: ${area}`);
  return [...project.include];
}

/** `vp test run` com todos os projetos do Vitest de uma área. */
export const areaCommand = (area) =>
  ["vp test run", ...areaProjects(area).map((name) => `--project ${name}`)].join(" ");

/** Nomes dos projetos do Vitest da área, na ordem de `vitestProjects`. */
export function areaProjects(area) {
  const project = testProjects.find(({ name }) => name === area);
  if (!project) throw new Error(`Unknown test area: ${area}`);
  if (!project.shared) return [project.name];
  return projectsOfArea(project).map(({ name }) => name);
}
