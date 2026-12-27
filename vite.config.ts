import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";
import { consoleReact } from "./apps/console/react-compiler";
import { finishedAreas, graphPart, testsPart, validateSkip } from "./scripts/lib/ci-changes.mjs";
import {
  areaCommand,
  areaInputs,
  skippedAreas as areasIn,
  testProjects,
  vitestProjects,
  vitestProjectsFor,
} from "./scripts/lib/test-projects.mjs";
import { DurationSequencer } from "./tests/setup/sequencer";

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// `vp test run --changed` segue o grafo de imports (inclusive o
// import.meta.glob do convex-test). O que os testes leem do disco ou executam
// como processo fica fora do grafo: uma mudança nesses caminhos roda a suíte
// toda. Caminhos absolutos porque o `**` do padrão do Vitest não atravessa
// diretórios com ponto, como `.claude/worktrees/`.
const root = fileURLToPath(new URL("./", import.meta.url)).replaceAll("\\", "/");
const forceRerunTriggers = [
  "{package.json,bun.lock,vite.config.ts,tsconfig.json}",
  "{apps,packages}/*/{package.json,tsconfig.json}",
  "platform/{package.json,tsconfig.json}",
  "{tests/fixtures,tests/setup,patches,.github,deploy}/**",
  "packages/*/{fixtures,schemas}/**",
  "packages/sdk/{published.json,published/**}",
  "scripts/**/*.{mjs,js,json}",
].map((pattern) => `${root}${pattern}`);
// Escritos pelas próprias ferramentas durante o grafo, nunca entradas: os
// caches do Vitest e do Vite, inclusive os que os testes criam dentro das
// fixtures (tests/fixtures/file-isolation), que `vp check` leria se rodasse
// depois deles.
//
// Depois, as listagens das pastas em que o grafo cria entradas (`dist`,
// `.wrangler`, `.react-router`, `build`, caches em `node_modules`), também
// pelos links de `node_modules/@freecorps/*`. O Vite Task registra a lista de
// cada pasta que a tarefa leu; num checkout novo, como o do CI, essas pastas
// ainda não têm o que a execução anterior criou, e a tarefa nunca repetia.
// Um padrão sem `/**` exclui só a listagem daquela pasta: o conteúdo de cada
// arquivo lido continua entrada. A raiz não entra aqui (`!.` excluiria tudo):
// `node scripts/ci/ci.mjs identity` cria `.browser-results` antes do grafo.
// Medido em clones novos no mesmo caminho (docs/desenvolvimento/ci.md, Cache
// do grafo).
const generated = [
  "!**/node_modules/.vite/**",
  "!**/node_modules/.vite-temp/**",
  "!**/node_modules/.vitest-cache/**",
  "!**/node_modules/.mf/**",
  "!node_modules",
  "!apps/*",
  "!apps/*/node_modules",
  "!packages/*",
  "!**/node_modules/@freecorps/*",
  "!**/node_modules/@freecorps/*/dist",
  // Os relatórios das provas dos Workers, que a tarefa grava, não lê.
  "!.browser-results",
  "!.browser-results/**",
  // Os testes criam node_modules/.vite nesta fixture enquanto `vp check`, que
  // procura um node_modules ali, pode estar rodando.
  "!tests/fixtures/file-isolation",
  "!tests/fixtures/file-isolation/node_modules",
  // ci:distribution compila packages/contracts/dist ao lado das outras tarefas;
  // os exports do pacote apontam para src/, e só a própria distribuição, sem
  // cache, lê esse dist. Pelo mesmo motivo, tsconfig.json o exclui do programa
  // de ci:check.
  "!packages/contracts/dist",
  "!packages/contracts/dist/**",
  // Saídas temporárias de ci:docs e ci:console recriadas durante o grafo;
  // apps/docs/dist fica fora desta lista porque ci:console e ci:budget:local o leem.
  "!apps/docs/build",
  "!apps/docs/build/**",
  "!apps/docs/.react-router",
  "!apps/docs/.react-router/**",
  "!apps/console/.wrangler",
  "!apps/console/.wrangler/**",
];
// ci:sdk:build, ci:sdk, ci:docs e ci:console compilam suas saídas ao lado dos
// testes, que não dependem delas: os testes resolvem os pacotes pelo código-fonte,
// e o único que cita o dist do SDK o substitui por vi.mock
// (apps/console/e2e/runner-lifecycle.test.ts). Sem isso, a entrada de uma área
// dependeria de qual tarefa terminou antes.
const concurrentBuilds = [
  "!packages/sdk/dist",
  "!packages/sdk/dist/**",
  "!apps/docs/dist",
  "!apps/docs/dist/**",
  "!apps/console/dist",
  "!apps/console/dist/**",
];
// `exclude` de um projeto substitui o padrão do Vitest; preserva o node_modules.
const exclude = (...patterns: string[]) => ["**/node_modules/**", "**/.git/**", ...patterns];
// Limites de recurso vêm do ambiente para que vários agentes na mesma máquina
// possam dividir os núcleos (VITEST_MAX_WORKERS=2, por exemplo).
const maxWorkers = process.env.VITEST_MAX_WORKERS;
// Sob carga (vários agentes ou o Windows), convex-test e processos filhos
// passam dos 5 s padrão mesmo passando sozinhos. Nenhum teste mede tempo pelo
// timeout; ele só separa um teste travado de um lento.
const timeout = (fallback: number) =>
  Number(process.env.VITEST_TEST_TIMEOUT) ||
  (process.platform === "win32" ? Math.max(fallback, 30_000) : fallback);

/**
 * Extrai os nomes passados em `--project` na linha de comando do Vitest.
 * Quando um processo roda só uma área (ex.: `vp test run --project packages`),
 * `vite.config.ts` evita caminhar e ler arquivos `.test.ts` de outras áreas
 * `shared` — que contaminavam o cache do Vite Task entre áreas independentes.
 */
function requestedProjects(argv: string[]) {
  const names: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--project" && argv[index + 1]) names.push(argv[++index]!);
    else if (arg.startsWith("--project=")) names.push(arg.slice("--project=".length));
  }
  return names;
}

/**
 * As tarefas do Vite Task. `skipped` são as tarefas que a PR pula no modo
 * `affected` do job Validate, que passa a lista em CI_VALIDATE_SKIP
 * (scripts/lib/ci-changes.mjs, optionalTasks); vazia, como no ci:local e no
 * ci:prove, o grafo é o inteiro. `finished` são as áreas de testes que já
 * gravaram recibo quando o grafo falhou (CI_TESTS_FINISHED), ou `null` fora do
 * passo que completa as interrompidas. Nesse passo, `ci:tests` não espera as
 * de `finished`, e as outras rodam até o fim mesmo quando uma reprova. `part` é a
 * metade do grafo que o job executa (CI_GRAPH_PART), ou `null` para o inteiro:
 * nela, `ci:areas` roda as áreas da metade, e quem junta os recibos é o job
 * Validate, não `ci:tests`. Exportada para tests/ci.changes.test.ts montar o
 * grafo de cada lista sem recarregar a configuração.
 */
export function runTasks(
  skipped: string[],
  finished: string[] | null = null,
  part: "tests" | "rest" | null = null,
) {
  const skippedAreas = areasIn(skipped);
  const unlessSkipped = (tasks: string[]) => tasks.filter((task) => !skipped.includes(task));
  // Quem lê packages/sdk/dist espera ci:sdk, que o compila antes de provar. Sem
  // ci:sdk, no grafo reduzido, espera ci:sdk:build, que só compila, com cache.
  const sdkBuild = skipped.includes("ci:sdk") ? "ci:sdk:build" : "ci:sdk";
  const collect = part ? "ci:areas" : "ci:tests";
  return {
    // Testes por área para o ciclo local (`vp run test:<área>`). O Vite Task
    // registra cada arquivo que a execução leu (código importado, fixtures e
    // o que os testes leem do disco) e repete o resultado aprovado enquanto
    // nenhum deles muda. O grafo do CI usa as tarefas ci:test:<área>, com o
    // mesmo comando mais o recibo.
    ...Object.fromEntries(
      testProjects.map(({ name }) => [
        `test:${name}`,
        {
          command: areaCommand(name),
          // O Vitest grava a ordem dos testes em node_modules/.vite/vitest.
          // Os globs da área tornam um teste novo entrada (`areaInputs`).
          cache: {
            input: [
              { auto: true },
              ...areaInputs(name),
              ...generated,
              ...concurrentBuilds,
              "!.ci-results/**",
            ],
            output: [],
            untrackedEnv: ["VITEST_MAX_WORKERS", "VITEST_TEST_TIMEOUT"],
          },
        },
      ]),
    ),
    // dist dos pacotes fiscais, importado por SDK, Convex, console e tipos.
    // A própria saída não é entrada.
    "ci:packages": {
      command: "node scripts/build/build-fiscal-packages.mjs",
      cache: {
        input: [
          { auto: true },
          ...generated,
          // O build de um pacote lê o dist do anterior pelo link do workspace.
          "!**/node_modules/@freecorps/*/dist/**",
          "!packages/fiscal-core/dist/**",
          "!packages/fiscal-nfe/dist/**",
          "!packages/fiscal-nfse/dist/**",
        ],
        output: [
          "packages/fiscal-core/dist/**",
          "packages/fiscal-nfe/dist/**",
          "packages/fiscal-nfse/dist/**",
        ],
      },
    },
    // No grafo reduzido, que pula ci:sdk, compila o SDK em packages/sdk/dist
    // para quem lê a árvore (`sdkBuild`). A própria saída, inclusive o tarball
    // e o metafile em .ci-results/74, não é entrada.
    "ci:sdk:build": {
      command: "bun run sdk:build",
      dependsOn: ["ci:packages"],
      cache: {
        input: [{ auto: true }, ...generated, ...concurrentBuilds, "!.ci-results/**"],
        output: [
          "packages/sdk/dist/**",
          ".ci-results/74/sdk-metafile.json",
          ".ci-results/74/*.tgz",
        ],
      },
    },
    // Compara a API TypeScript do SDK com a versão publicada e exige o bump
    // coerente (sdk:compat, #135), compila o SDK (packages/sdk/dist, incluído
    // pelo tsconfig da raiz) e prova o tarball num consumidor limpo. O que lê a
    // árvore espera por ele (`sdkBuild`). Sem cache: o consumidor instala do
    // registro npm e o recibo carimba o commit e o estado do checkout, lidos do
    // Git. Uma PR que não alcança os pacotes publicados pula esta tarefa,
    // ci:xml-prove e ci:distribution (`optionalTasks`).
    "ci:sdk": {
      command: "bun run sdk:compat && bun run sdk:prove",
      dependsOn: ["ci:packages"],
      cache: false,
    },
    // CONTRACT_BASE é o commit da comparação de compatibilidade; o workflow
    // o define e ci:local/ci:prove passam o SHA resolvido de origin/main
    // (ou --base). A task isolada conserva o fallback HEAD^ do script.
    "ci:contracts": {
      command: "bun scripts/contracts/check-contracts-ci.mjs",
      dependsOn: ["ci:packages"],
      cache: { input: [{ auto: true }, ...generated], env: ["CONTRACT_BASE"] },
    },
    // Sem cache: o consumidor limpo instala as dependências do registro npm.
    "ci:xml-prove": {
      command: "node scripts/distribution/prove-xml-package.mjs",
      dependsOn: ["ci:packages"],
      cache: false,
    },
    // Sem cache: instala do registro npm e carimba o commit no recibo.
    "ci:distribution": {
      command: "bun run contracts:build && bun run licenses:check && bun run distribution:prove",
      dependsOn: ["ci:sdk", "ci:xml-prove"],
      cache: false,
    },
    // Formatação (inclusive dos Markdown), lint e tipos de toda a árvore. Os tipos
    // vêm do lint (`typeCheck`, abaixo), pelo `tsrs` do Vite+: um tsc a mais no
    // grafo repetia os mesmos diagnósticos (#1035, #1345).
    "ci:check": {
      command: "vp check",
      dependsOn: ["ci:packages", sdkBuild],
      cache: { input: [{ auto: true }, ...generated], output: [] },
    },
    // Credenciais nos arquivos de texto versionados (scripts/public-copy/check-secrets.mjs).
    // Sem cache: lê a lista do índice do Git, e um arquivo novo não estaria
    // entre as entradas registradas.
    "ci:secrets": { command: "node scripts/public-copy/check-secrets.mjs", cache: false },
    // Licença própria, escopo MIT e manifests de todo workspace, inclusive
    // platform e apps (parte de licenses:check, em ci:distribution). Fica fora
    // dela porque o grafo reduzido pula ci:distribution. Sem cache: lê a lista
    // do índice do Git, como ci:secrets.
    "ci:first-party-licenses": {
      command: "node scripts/licenses/check-first-party-licenses.mjs",
      cache: false,
    },
    // Arquivos, dependências e exports de platform/convex/lib/ e packages/ sem uso (knip.jsonc). Lê
    // manifests e node_modules, que o Vite Task não rastreia como entrada.
    "ci:knip": { command: "bun run knip:check", cache: false },
    // Uma tarefa por área de testes, com recibo em .ci-results/tests/<área>.json
    // (`ci.mjs test-area`). Uma área só repete o recibo aprovado enquanto nada
    // do que a execução leu mudou, e o Vite Task nunca guarda uma execução que
    // falhou. O recibo não lê revision.json, que muda a cada commit. Os testes
    // resolvem os pacotes pelo código-fonte e não leem o SDK compilado;
    // esperam ci:packages só porque o teste de fronteiras inspeciona o dist
    // fiscal quando ele existe, e ci:packages o apaga e recria.
    //
    // No passo que completa as áreas interrompidas (`finished` não nulo), uma
    // área reprovada grava o recibo e sai com 0 (`--keep-going`): o Vite Task
    // encerraria as outras com 137 numa saída diferente de 0, e quem reprova é
    // ci:tests, que lê o recibo. Sem cache, para que o Vite Task não guarde
    // como aprovada uma execução que reprovou.
    ...Object.fromEntries(
      testProjects.map(({ name }) => [
        `ci:test:${name}`,
        finished
          ? {
              command: `node scripts/ci/ci.mjs test-area ${name} --keep-going`,
              dependsOn: ["ci:packages"],
              cache: false,
            }
          : {
              command: `node scripts/ci/ci.mjs test-area ${name}`,
              dependsOn: ["ci:packages"],
              cache: {
                input: [
                  { auto: true },
                  ...areaInputs(name),
                  ...generated,
                  ...concurrentBuilds,
                  "!.ci-results/**",
                ],
                output: [`.ci-results/tests/${name}.json`],
                untrackedEnv: ["VITEST_MAX_WORKERS", "FNFE_VALIDATION_LOCK_TOKEN"],
              },
            },
      ]),
    ),
    // Junta os recibos das áreas em .ci-results/tests.json, sob a revisão de
    // `node scripts/ci/ci.mjs identity`, e reprova se falta área ou arquivo. Lê a
    // revisão do checkout: nunca usa cache. Uma área pulada no modo
    // `affected` fica no relatório como pulada, e o recibo não aprova o checkout.
    // Uma área de `finished` já gravou recibo: ci:tests o lê sem rodá-la de novo.
    "ci:tests": {
      command: [
        "node scripts/ci/ci.mjs collect-tests",
        ...(skippedAreas.length ? [`--skip ${skippedAreas.join(",")}`] : []),
      ].join(" "),
      dependsOn: unlessSkipped(
        testProjects
          .filter(({ name }) => !finished?.includes(name))
          .map(({ name }) => `ci:test:${name}`),
      ),
      cache: false,
    },
    // As áreas de uma metade do grafo, sem juntar os recibos.
    ...(part
      ? {
          "ci:areas": {
            command: "echo ci:areas: ok",
            dependsOn: unlessSkipped(
              testProjects
                .filter(({ name }) => testsPart.includes(name) === (part === "tests"))
                .filter(({ name }) => !finished?.includes(name))
                .map(({ name }) => `ci:test:${name}`),
            ),
            cache: false,
          },
        }
      : {}),
    // O Miniflare regrava o cache de request.cf em node_modules/.mf (em
    // `generated`).
    "ci:tooling": {
      command: "node .github/scripts/check-tooling.mjs",
      cache: { input: [{ auto: true }, ...generated], output: [] },
    },
    // Documentação pública (apps/docs) compilada para apps/docs/dist, o
    // artefato que o build do console copia para /docs. Entradas automáticas:
    // conteúdo MDX, o OpenAPI de docs/v1.0 e a CSP de
    // apps/console/public/_headers, lida para conferir o hash do estilo
    // inline. O que o próprio build apaga e recria não é entrada. O build do
    // React Router informa ao Vite Task toda variável de ambiente como
    // entrada, e `untrackedEnv` não a tira: no CI, onde GITHUB_RUN_ID muda a
    // cada run, a tarefa sempre executa (cerca de 20 s, ao lado dos testes).
    // A saída é a mesma, e ci:console continua repetindo.
    "ci:docs": {
      command: "node apps/docs/scripts/build.mjs",
      cache: {
        input: [
          { auto: true },
          ...generated,
          "!apps/docs/build/**",
          "!apps/docs/dist/**",
          "!apps/docs/.react-router/**",
        ],
        output: ["apps/docs/dist/**"],
      },
    },
    // Compõe landing, painel e documentação. A origem pública muda canonical,
    // sitemap e headers da saída.
    "ci:console": {
      command: "node scripts/console/console.mjs package",
      dependsOn: ["ci:packages", sdkBuild, "ci:docs"],
      // A saída (dist, inclusive a cópia da documentação) não é entrada. O Git
      // só carimba o SHA em dist/build.json e no bundle; o build e as provas não
      // dependem dele, e o CI nunca publica este pacote, então `.git` fica fora
      // das entradas: uma repetição traz o dist carimbado com o SHA do run que
      // o compilou.
      cache: {
        input: [
          { auto: true },
          ...generated,
          "!.git/**",
          "!apps/console/dist/**",
          "!apps/console/.wrangler/**",
        ],
        output: [{ auto: true }, "!apps/console/.wrangler/**"],
        env: ["PUBLIC_SITE_ORIGIN"],
        untrackedEnv: ["WRANGLER_SEND_METRICS"],
      },
    },
    // O gzip dos chunks principais do console fica na faixa dos tetos de budget.json
    // (scripts/ci/budget.mjs), medido no pacote de ci:console: o commit carimbado vira
    // zeros antes do gzip. Sem cache: só lê o dist, em segundos.
    "ci:budget": {
      command: "node scripts/ci/budget.mjs check --dist apps/console/dist",
      dependsOn: ["ci:console"],
      cache: false,
    },
    // A mesma conferência antes do push (`bun run check:changed`), sem esperar
    // o pacote inteiro de ci:console: compila com o SHA em zeros, em
    // node_modules/.vite/console-budget, e só precisa dos pacotes fiscais e da
    // documentação. Repete do cache enquanto nada que o
    // build lê muda, então uma mudança que não alcança o bundle sai barata.
    "ci:budget:local": {
      command: "node scripts/ci/budget.mjs check",
      dependsOn: ["ci:packages", "ci:docs"],
      cache: {
        input: [{ auto: true }, ...generated, "!apps/console/dist/**"],
        output: [],
      },
    },
    // Sem cache: o relatório carimba o commit e o estado do checkout, lidos do Git.
    "ci:auth-worker": {
      command: "node --experimental-strip-types scripts/proofs/prove-auth-worker.mjs",
      cache: false,
    },
    validate: {
      command: "echo validate: ok",
      cache: false,
      dependsOn:
        part === "tests"
          ? [collect]
          : unlessSkipped([
              "ci:sdk",
              "ci:contracts",
              "ci:xml-prove",
              "ci:distribution",
              "ci:check",
              "ci:secrets",
              "ci:first-party-licenses",
              "ci:knip",
              collect,
              "ci:tooling",
              "ci:console",
              "ci:budget",
              "ci:auth-worker",
            ]),
    },
  };
}

// Nos testes, os pacotes fiscais do workspace resolvem pelo código-fonte:
// nenhum `build-fiscal-packages` antes de testar e um único módulo por
// pacote no processo (antes, a plataforma carregava o dist e os testes o
// src). O dist continua provado no CI por ci:packages, ci:xml-prove e
// ci:boundaries.
const fiscalSources = [
  {
    find: /^@freecorps\/fiscal-nfe\/(danfe|distribution|manifestation|cte|cte-distribution|issuance|issuance-request)$/,
    replacement: source("./packages/fiscal-nfe/src/$1.ts"),
  },
  {
    find: /^@freecorps\/fiscal-nfse\/(pure|danfse)$/,
    replacement: source("./packages/fiscal-nfse/src/$1.ts"),
  },
  ...["fiscal-core", "fiscal-nfe", "fiscal-nfse"].map((name) => ({
    find: new RegExp(`^@freecorps/${name}$`),
    replacement: source(`./packages/${name}/src/index.ts`),
  })),
];

type VitestProject = ReturnType<typeof vitestProjects>[number];

/** Um projeto em Node (ou jsdom, por arquivo), com a configuração de `test` da raiz. */
const nodeProject = (project: VitestProject) => ({
  extends: true,
  ...(project.area === "console" ? { plugins: [consoleReact()] } : {}),
  test: {
    name: project.name,
    include: project.include,
    ...(project.exclude ? { exclude: exclude(...project.exclude) } : {}),
    testTimeout: timeout(project.timeout),
    isolate: project.isolate,
    // terms-of-use.ts: nos testes da plataforma, nenhuma versão dos termos de uso vigora;
    // as suítes dos termos usam a própria (tests/setup/terms-of-use.ts).
    // build-info.ts: permite stubBuildSha() sem vi.mock("./buildInfo") por arquivo.
    // pending-timers.ts: nenhum timer do arquivo dispara depois dele, com o ambiente desmontado.
    // console-query-cache.ts: responde pelos mocks de `convex/react` só nos testes do console.
    setupFiles: [
      "./tests/setup/pending-timers.ts",
      ...(project.isolate ? [] : ["./tests/setup/file-isolation.ts"]),
      ...(project.area === "platform" ? ["./tests/setup/terms-of-use.ts"] : []),
      ...(project.area === "platform" || project.area === "benchmark"
        ? ["./tests/setup/build-info.ts"]
        : []),
      ...(project.area === "console" ? ["./tests/setup/console-query-cache.ts"] : []),
    ],
  },
});

/**
 * Um projeto no modo browser do Vitest: cada arquivo numa página do Chromium
 * headless, pelo Playwright. Não herda o `test` da raiz: os setups de lá
 * bloqueiam `node:http` e mocam o cache de consultas do console, e no
 * navegador o teste monta o cache real sobre um cliente Convex simulado
 * (apps/console/test/render.tsx). browser-offline.ts bloqueia a rede da
 * página, como offline.ts faz em Node. O Chromium vem de
 * `vp exec playwright install chromium` (docs/desenvolvimento/testes.md).
 */
const browserProject = (project: VitestProject) => ({
  extends: false,
  plugins: [consoleReact()],
  test: {
    name: project.name,
    include: project.include,
    ...(project.exclude ? { exclude: exclude(...project.exclude) } : {}),
    testTimeout: timeout(project.timeout),
    isolate: project.isolate,
    alias: fiscalSources,
    setupFiles: ["./tests/setup/browser-offline.ts"],
    // O CSS importado passa pelo Vite, em vez de virar módulo vazio: o layout é o da tela.
    css: true,
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: "chromium" as const }],
      // A falha se lê no relatório; uma captura por falha só enche o disco.
      screenshotFailures: false,
    },
  },
});

const selectedProjects = requestedProjects(process.argv);
const isVitestProcess = process.env.VITEST === "true" || process.argv.includes("test");
const scopedVitest =
  isVitestProcess &&
  selectedProjects.length > 0 &&
  !selectedProjects.some(
    (name) => name === "tooling" || name === "tooling-isolated" || name === "repository",
  );

export default defineConfig({
  test: {
    setupFiles: ["./tests/setup/offline.ts"],
    environment: "node",
    forceRerunTriggers,
    ...(maxWorkers
      ? { maxWorkers: maxWorkers.endsWith("%") ? maxWorkers : Number(maxWorkers) }
      : {}),
    alias: fiscalSources,
    // Threads iniciam mais rápido e gastam menos CPU que processos; nenhum
    // teste muda cwd, sinais ou a saída do próprio processo (os que precisam
    // disso iniciam um processo filho).
    pool: "threads",
    // Uma fila só, dos arquivos mais longos aos mais curtos, em vez de projeto
    // por projeto (tests/setup/sequencer.ts).
    sequence: { sequencer: DurationSequencer },
    // Um projeto por área: cada agente roda só o que mudou (`vp run
    // test:<área>`), e o CI roda todos. Padrões, timeouts e a suíte do
    // relatório do CI vêm de scripts/lib/test-projects.mjs. Uma área `shared`
    // roda sem isolamento por arquivo, e os arquivos dela que usam vi.mock
    // ficam em `<área>-isolated`, com worker novo por arquivo. Uma área
    // `browser` roda no Chromium (`browserProject`).
    projects: vitestProjectsFor(scopedVitest ? selectedProjects : null).map((project) =>
      project.browser ? browserProject(project) : nodeProject(project),
    ),
  },
  // Grafo de validação do CI (`vp run validate`). Em PR e push na `main`, o job
  // Validate o executa com o cache do Vite Task restaurado da `main` (ou da
  // PR mesclada); nas publicações manuais, com --no-cache
  // (docs/desenvolvimento/ci.md, Cache do grafo). `bun run ci:local` o executa
  // com cache. O Vite Task registra o que cada tarefa lê e escreve e só repete
  // um resultado enquanto nada do que ela leu mudou; falha nunca é guardada.
  // Tarefas que leem o Git para a própria prova, instalam do registro npm num
  // consumidor temporário ou carimbam o commit no recibo nunca usam cache.
  // Ordem em docs/desenvolvimento/ci.md (O grafo `validate`) e tempos em Runners e custo.
  ...(scopedVitest
    ? {}
    : {
        run: {
          tasks: runTasks(
            validateSkip(process.env.CI_VALIDATE_SKIP),
            finishedAreas(process.env.CI_TESTS_FINISHED),
            graphPart(process.env.CI_GRAPH_PART),
          ),
        },
      }),
  // Hook pre-commit (`.vite-hooks/pre-commit`, `vp staged`): recusa o commit com
  // formatação ou lint errados nos arquivos staged, como `check:changed` faz
  // antes do push (docs/desenvolvimento/ci.md, Hook pre-commit). Nada aqui grava
  // arquivo: o hook roda sem o backup em stash, e uma correção sobre um arquivo
  // parcialmente staged não voltaria limpa. O lint com tipos lê o dist dos
  // pacotes fiscais: `ci:packages` o compila antes, do cache quando nada deles
  // mudou; o comando que a função devolve roda sem a lista de arquivos.
  staged: {
    "*": "vp fmt --check --no-error-on-unmatched-pattern",
    "*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}": [
      () => "vp run ci:packages",
      "vp lint --deny-warnings --no-error-on-unmatched-pattern",
    ],
  },
  fmt: {
    // Código gerado e skills importadas preservam a formatação de origem; .claude/skills é
    // um symlink para .agents/skills.
    // Os termos arquivados são os bytes que alguém aceitou, identificados por SHA-256: o
    // formatador não os toca.
    ignorePatterns: [
      "platform/convex/_generated/**",
      // O deploy do Convex regenera este código no checkout e a publicação exige a árvore limpa.
      "packages/convex-rate-limiter/src/component/_generated/**",
      ".agents/**",
      ".claude/skills/**",
      "skills-lock.json",
      "docs/termos/arquivo/**",
      // Declarações do SDK publicado, copiadas do tarball aceito e conferidas por SHA-256.
      "packages/sdk/published/**",
      // Os recibos JSON em docs/v1.0/evidence/ são conferidos pelo SHA-256 que
      // deploy/receipts.json e deploy/platform-release.json guardam; o
      // formatador não pode regravá-los.
      "docs/v1.0/evidence/**/*.json",
    ],
  },
  lint: {
    // Só declarações e JavaScript: um .ts fora do lint ficaria sem checagem de tipos no CI.
    ignorePatterns: ["platform/convex/_generated/**", "packages/sdk/published/**"],
    // Os quatro plugins padrão do Oxlint mais `import`, que só monta o grafo de
    // módulos quando ligado aqui: num override, `import/no-cycle` não dispara.
    // As duas regras que o plugin liga por padrão repetem o typecheck e ficam
    // desligadas, para que ele não valha além do override de platform/convex.
    plugins: ["eslint", "typescript", "unicorn", "oxc", "import"],
    jsPlugins: [
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
      // Regras do AGENTS.md como verificação mecânica (docs/desenvolvimento/lint.md).
      { name: "freecorps", specifier: "./tooling/oxlint-plugin-freecorps/index.mjs" },
    ],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      "freecorps/no-float-fiscal-values": "error",
      "freecorps/require-suppression-reason": "error",
      "import/default": "off",
      "import/namespace": "off",
    },
    overrides: [
      // O núcleo fiscal é quem implementa a aritmética decimal exata.
      { files: ["packages/fiscal-core/**"], rules: { "freecorps/no-float-fiscal-values": "off" } },
      // Gerado pelo wrangler com `/* eslint-disable */`; fica no lint por causa dos tipos.
      {
        files: ["**/worker-configuration.d.ts"],
        rules: { "freecorps/require-suppression-reason": "off" },
      },
      // Sem ciclo de imports de valor no backend (`import type` não conta): num
      // ciclo, um módulo pode ler o export do outro ainda não inicializado (#112).
      // `ignoreTypes` também ignora `import { type X }`, que com
      // verbatimModuleSyntax ainda carrega o módulo; a regra do typescript exige
      // `import type` quando todos os nomes são tipos.
      {
        files: ["platform/convex/**/*.ts"],
        rules: {
          "freecorps/require-access-helper-in-convex-functions": "error",
          // StripeApiError vira BILLING_UNAVAILABLE no `stripe()` de billing.ts e no catch do
          // próprio `checkout`. A folga vale para todo arquivo: um throw público novo dela, fora
          // desses dois, passa sem aviso.
          "freecorps/require-convex-error-in-public-functions": [
            "error",
            { allowedErrors: ["StripeApiError"] },
          ],
          "freecorps/no-process-env": "error",
          "import/no-cycle": ["error", { ignoreTypes: true }],
          "typescript/no-import-type-side-effects": "error",
        },
      },
      // O perfil é o leitor do ambiente (#130); os testes montam o ambiente com `vi.stubEnv`.
      {
        files: ["platform/convex/environment.ts", "platform/convex/**/*.test.ts"],
        rules: { "freecorps/no-process-env": "off" },
      },
      {
        files: ["**/*.test.{ts,tsx,mts,mjs,js}"],
        rules: {
          "freecorps/no-wall-clock-in-tests": "error",
          "freecorps/no-find-by-timeout": "error",
        },
      },
      // Efeito que só grava estado diz com o que sincroniza (#166, docs/desenvolvimento/frontend.md).
      {
        files: ["apps/console/src/**/*.{ts,tsx}"],
        rules: { "freecorps/no-unreasoned-state-sync": "error" },
      },
      // A tela mostra o ambiente escolhido na lateral; o ambiente base, só quem está na lista
      // seguinte (#1520, docs/desenvolvimento/lint.md, "Ambiente base nas telas").
      {
        files: ["apps/console/src/**/*.{ts,tsx}"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: ["**/deployment"],
                  importNames: ["useBaseEnvironment"],
                  message:
                    "O ambiente base ignora o escolhido na lateral. Use o escopo de `CompanyContext` ou `useScreenEnvironment` (lib/screen-environment); a tela que precisa do base entra na lista de vite.config.ts com o motivo.",
                },
              ],
            },
          ],
        },
      },
      {
        files: [
          // Quem resolve o ambiente da tela e a casca, que mostra o do deployment.
          "apps/console/src/lib/screen-environment.tsx",
          "apps/console/src/session/protected-layout.tsx",
          // Importar XML só existe no ambiente base.
          "apps/console/src/imports/imports.tsx",
          // Defeitos a corrigir; a correção tira a linha.
          "apps/console/src/operations/operations.tsx", // #1508
          "apps/console/src/organizations/organization-home.tsx", // #1511
          "apps/console/src/issuance/nfe-issuances.tsx", // #1513
        ],
        rules: { "no-restricted-imports": "off" },
      },
      // O que roda no workerd: o Worker do console e o SDK, que roda no Workers sem adaptador.
      {
        files: ["apps/console/*.{ts,mts,js,mjs}", "packages/sdk/src/**/*.ts"],
        rules: { "freecorps/no-fetch-redirect-error": "error" },
      },
      // O render dos testes de navegador desmonta por `await using` (apps/console/test/render.tsx).
      {
        files: ["**/*.browser.test.{ts,tsx}"],
        rules: { "freecorps/require-disposable-render": "error" },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
});
