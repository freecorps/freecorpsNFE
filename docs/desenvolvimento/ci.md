# CI

Referência do que o CI confere, de como reproduzi-lo localmente e de onde os
jobs rodam. A escolha dos checks durante o desenvolvimento está na seção
"Verificando" do [AGENTS.md](../../AGENTS.md#verificando). CI aprovado não
comprova autorização fiscal real, piloto humano nem aceite da release; a fila
de aceite fica na [matriz de aceite](../v1.0/ACCEPTANCE.md).

## Workflows e gatilhos

`.github/workflows/ci.yml` executa em PRs, incluindo Draft, em push na `main`,
por `workflow_dispatch` e como workflow reutilizável. `deploy-validation.yml` o
chama quando disparado manualmente na `main`; `deploy.yml` não o chama nem
espera por ele ([Produção sem nova validação](#produção-sem-nova-validação)).
Não usa `pull_request_target` (só os workflows dos
[termos de contribuição](#termos-de-contribuição) e do
[tamanho da PR](#tamanho-da-pr-e-issues-sem-resposta) usam; o
[reenvio por falha de infraestrutura](#reenvio-por-falha-de-infraestrutura)
roda depois do CI, por `workflow_run`), environments com credenciais nem
secrets herdados. O token do job tem `contents: read`, `actions: read` e
`pull-requests: read`: o push na `main` procura o run da PR mesclada e baixa o
cache dela ([Cache do grafo](#cache-do-grafo)), e a PR lê as próprias labels no
gate do [orçamento](#orçamento-de-bundle-e-benchmarks); o token só chega a
esses passos. Um workflow chamado não recebe mais que o chamador concede, então
`deploy-validation.yml` concede as mesmas três. Checkout não persiste
credenciais. Em PR, um push novo cancela a execução anterior; cada push na
`main` tem grupo próprio e termina, para salvar o cache que as PRs seguintes
restauram.

Em PR, o checkout padrão é o merge sintético. `revision.json` registra
`checkedSha`, `headSha`, `baseSha`, tipo e estado Draft separadamente, e o
script confere `git rev-parse HEAD` com `GITHUB_SHA`. Não descreva o head como
testado quando o runner executou outro commit.

Cada job começa classificando a mudança (`scripts/ci/ci-changes.mjs`): só
documentação ([Mudança só de documentação](#mudança-só-de-documentação)),
dentro dos workspaces da plataforma ([Grafo reduzido](#grafo-reduzido)) ou o
grafo inteiro. Nos dois primeiros modos o CI não produz `tested_sha`. No
terceiro, os dois [jobs do grafo](#jobs-do-grafo) instalam pelo lockfile e
executam o grafo `validate` (formatação, lint, tipos, testes, provas de
consumidor e empacotamento do console, sem publicar) e `vp run ci:boundaries`;
só com os dois aprovados `Validate` produz `tested_sha`. O último passo dele,
`Require successful checks for the same commit`, recusa SHA diferente e produz
`publication_sha` apenas para `workflow_dispatch` de `deploy-validation.yml` na
`main` do repositório esperado; PR, fork, outra branch e os outros chamadores
não recebem esse output. Em `workflow_call`, evento, ref e
`GITHUB_WORKFLOW_REF` são os do chamador. `continue-on-error` aparece só nos
passos que transferem o cache, que não conferem nada. Output não é credencial
nem autoriza publicação sozinho: o chamador deve depender do sucesso do
workflow e publicar esse SHA.

A validação automática não publica serviços. A
[publicação de validação](../operacao/validacao.md) conecta o CI ao deploy com
dependência explícita, checkout do `tested_sha` e conferência do evento,
repositório e SHA antes de escrever; a de produção segue
[deploy-producao.md](../operacao/deploy-producao.md). O push na `main` executa
o `ci.yml` só para repetir os resultados da PR mesclada e salvar o cache; nada
nele publica.

`navigation-bench.yml` executa o benchmark de navegação toda semana e nas PRs
que alteram o workflow ou o roteiro, com Convex local e dados sintéticos. O job
falha se o roteiro parar; os tempos ficam no log, sem limite de aprovação. Para
repetir num worktree com `bun run dev` ativo, rode `vp run docs:build` e
`bun run bench:navigation` com `BENCH_PROFILES=0`, `BENCH_RUNS=1` e
`BENCH_WARMUP=0`.

`windows-proofs.yml` roda num runner Windows, toda semana e nas PRs que alteram
o que ele prova, os testes que o grafo pula ou não consegue reprovar no Linux.
O job não é check obrigatório. Um teste novo que só vale no Windows entra na
lista desse workflow, além do teto de `pendingBudget`
([Cache do grafo](#cache-do-grafo)).

### Produção sem nova validação

O `Validate` da PR é a validação da plataforma. O merge na `main` publica pelo
`deploy.yml` sem rodar o CI de novo nem esperar aprovação: `Publish production`
compila o commit e roda o smoke. A repetição do `Validate` no commit da `main`
foi retirada porque custava cerca de um terço do CI e reprovava quase só por
teste instável.

O ruleset da `main` não exige PR atualizada e aceita merge, squash e rebase.
Se outra PR entrou depois do `Validate`, a combinação publicada não passou pelo
CI inteiro antes do deploy; a compilação e o smoke do publicador continuam
valendo para ela. O `CI` roda também no push na `main`, ao lado do deploy e sem
bloqueá-lo: repete do cache o que a PR aprovou e executa o que a combinação
mudou. Uma falha ali aparece depois da publicação e abre a issue do
[alerta de CI vermelho na main](../operacao/monitoramento.md#ci-vermelho-na-main).
A publicação de validação e a da produção fiscal da emissão, ambas manuais,
continuam validando o SHA que publicam, sem cache.

## O grafo `validate`

Cada job do grafo instala as dependências uma vez e executa
`vp run --verbose --log grouped validate`, com o cache do Vite Task em PR e
push na `main` e com `--no-cache` nas execuções manuais e nas publicações que
chamam o CI. As tarefas ficam em `vite.config.ts`, na chave `run.tasks`; o
resumo final diz, tarefa a tarefa, se executou ou repetiu um resultado e por
quê.

As tarefas sem cache têm motivo: as provas de consumidor (`ci:sdk`,
`ci:xml-prove`, `ci:distribution`) instalam tarballs com dependências do
registro npm, que o Vite Task não registra como entrada, e carimbam no recibo o
commit lido do Git, como `ci:auth-worker`. `ci:secrets` e
`ci:first-party-licenses` varrem a lista do índice do Git, em que um arquivo
novo não estaria entre as entradas anteriores; `ci:knip` lê manifests e
`node_modules`; `ci:tests` lê a revisão do checkout. Essas instalações ficam sem
cache do gerenciador de pacotes porque terminam antes da área de testes mais
longa (#582). `ci:contracts` usa cache com `CONTRACT_BASE` na chave. `ci:docs`
filtra o ambiente do build (`subprocessEnvironment`) para que variáveis voláteis
do runner não quebrem o cache. `ci:console` carimba o SHA no bundle, que o CI
nunca publica; uma repetição traz o pacote carimbado com o SHA do run que o
compilou.

`ci:packages` aguarda os dois compiladores paralelos mesmo quando um falha,
antes de liberar o diretório de saída. O que lê a árvore espera o SDK, porque
os tsconfigs da raiz incluem `packages/sdk/dist`. Os testes resolvem os pacotes
pelo código-fonte; cada `ci:test:<área>` espera só `ci:packages`, porque o
teste de fronteiras inspeciona o `dist` fiscal quando ele existe e
`ci:packages` o apaga e recria.

### Jobs do grafo

O grafo gasta toda a CPU de um runner de 4 vCPUs, então mais workers não o
encurtam; um segundo runner, sim. `Graph (tests)` roda as áreas `platform` e
`console` (`testsPart` em `scripts/lib/ci-changes.mjs`), e `Graph (rest)`, todas
as outras tarefas. No mesmo processador, o grafo inteiro levava 424 s, e as
metades levam 199 e 218 s (#1034). Ao mover uma tarefa de lado, compare o tempo
das duas: o CI dura o da mais longa. O runner do GitHub varia de processador, e
o mesmo grafo foi de 256 a 428 s, então só compare runs com o mesmo
`Model name` do `lscpu`.

Fora do CI, `validate` é o grafo inteiro. `CI_GRAPH_PART` deixa nele só a
metade do job, com `ci:areas` no lugar de `ci:tests`: as áreas gravam os
recibos, e quem os junta é `Validate`, que baixa os das duas metades. Ele roda
com `always()` e reprova quando uma metade não passou, porque o GitHub aceita
como aprovado um check obrigatório pulado. O artifact dos recibos não leva a
tentativa no nome, para que `gh run rerun --failed` refaça só a metade
reprovada.

### Cache do grafo

Em PR e push na `main`, cada job do grafo restaura `node_modules/.vite/task-cache` depois
do `vp install`, como no
[guia do Vite+](https://viteplus.dev/guide/github-actions-cache), com a entrada
mais recente da mesma metade que o ref pode ler (a da própria PR ou a da
`main`). O Vite Task
registra os arquivos que cada tarefa leu, as variáveis da chave e os
argumentos, e só repete uma tarefa quando tudo isso é igual ao de uma execução
aprovada. Uma execução que falhou nunca entra no cache.

O Vite Task registra também a listagem de cada pasta lida. Como o runner começa
de um checkout novo, sem `dist`, `.react-router`, `.wrangler` e caches, nenhuma
tarefa repetia num clone novo. Por isso a constante `generated` de
`vite.config.ts` tira das entradas as listagens dessas pastas e os caches das
ferramentas; o conteúdo de cada arquivo lido continua entrada. A raiz não pode
sair assim (`!.` exclui a árvore inteira), e `node scripts/ci/ci.mjs identity`
cria `.browser-results` antes do grafo.

Sem a listagem de `packages/*` e `apps/*`, um arquivo de teste novo direto
nessas pastas não mudava a chave, e `ci:tests` reprovava pela contagem (#598).
Por isso as tarefas `test:<área>` e `ci:test:<área>` têm como entrada os globs
de teste da área (`areaInputs` em `scripts/lib/test-projects.mjs`).

Cada área de testes grava o recibo `.ci-results/tests/<área>.json`, a saída
guardada no cache, sem ler `revision.json`, que muda a cada commit. `ci:tests`
junta os recibos em `tests.json` e reprova se uma área falta, falhou ou contou
outro número de arquivos que o checkout. Com `CI=true`, a área reprova também
quando pulou mais testes que o teto de `pendingBudget` em `scripts/lib/ci.mjs`,
que registra o motivo de cada pendente aceito: um `skipIf` ou `runIf` novo que
pula no runner Linux entra nessa lista com o motivo, ou não aprova. Fora do CI o
teto não vale. O passo `approve` só emite `tested_sha` com todas as áreas
aprovadas.

Quando uma tarefa falha, o `vp run` encerra as que ainda rodam (`exit code:
137`), e o Vite+ não tem opção para continuar. Para que uma falha rápida não
esconda o resultado das áreas de teste, o passo
`Finish the test areas the failure interrupted` roda `ci:areas` só com as
áreas da metade que não gravaram recibo (`CI_TESTS_FINISHED`), com `--keep-going` e
sem cache: uma área reprovada grava o recibo e sai com 0, e o Vite Task não
guarda como aprovada uma execução que reprovou. O job já falhou; o passo só
completa o relatório. O passo tem prazo próprio, menor que o do job, para que o
job termine reprovado, e não cancelado, mesmo num runner lento. O resumo do
`Validate` lista cada área com o resultado ou `missing`, sem aprovar o
checkout. Quem grava o recibo é o processo da tarefa, não o Vitest
que ela inicia, então um Vitest que sobreviva ao 137 nunca deixa recibo.

O push na `main` não lê o cache do Actions de uma PR, que o GitHub restringe ao
ref dela. Por isso o run aprovado de cada PR envia o cache como artifact
`vite-task-cache-<metade>`, e o push procura a PR mesclada pelo commit, o run aprovado
mais recente na ponta final dela e o artifact desse run
(`scripts/lib/ci-task-cache.mjs`). Só vale um run deste repositório: uma PR de
fork grava o artifact que quiser, então o dela nunca é usado. Aceitar o
artifact equivale a confiar no código revisado que a PR mesclou. A PR também
salva o seu cache depois de uma falha, para que uma nova tentativa repita o que
passou; num fork, o token do cache é só de leitura e o passo apenas avisa.

Execuções manuais do `ci.yml` e as chamadas por `workflow_call` rodam o grafo
com `--no-cache`, sem restaurar nem salvar. Para uma execução limpa de uma
revisão, dispare o CI manualmente.

### Mudança só de documentação

`scripts/lib/ci-changes.mjs` compara o merge sintético da PR com o primeiro
pai. Se todo arquivo mudado é documentação que só a formatação e a varredura
leem, `Graph (rest)` roda `vp fmt --check`, `check-secrets.mjs` e os testes que leem toda
a documentação versionada, e termina aprovado sem executar o grafo nem emitir
`tested_sha`. `Graph (tests)` só classifica a mudança. O check obrigatório
continua sendo o mesmo `Validate`:
`paths-ignore` deixaria o check ausente.

Documentação, aqui, é `*.md` da raiz, `docs/**/*.md`, `.agents/**/*.md` e
`.claude/**/*.md`, menos o que um teste, build ou prova consome
(`consumedDocumentation`, com o motivo de cada entrada).
`tests/ci.changes.test.ts` recusa um caminho de documentação citado entre aspas
no código-fonte fora das menções conhecidas. Apagar ou renomear um arquivo roda
o grafo, porque `tests/fixtureCorpus.test.ts` confere a existência das
evidências citadas em `tests/coverage-matrix.json`. Se o diff não puder ser
resolvido, o grafo roda.

O risco que sobra é um teste passar a ler um desses arquivos por um caminho
calculado, que o teste de mudanças não vê; o push na `main` roda o grafo e o
pegaria ali.

`ci:docs` compila a documentação pública, e `ci:console` só a copia; uma falha
da documentação aparece na própria tarefa
([PUBLIC.md](../plataforma/PUBLIC.md#fontes-e-construção)).
`scripts/console/prove-public-site.mjs` confere, depois do build, landing e
documentação legíveis sem JavaScript, sem script ou estilo inline, referências
locais existentes e nenhum chunk de `apps/console/src/dev/` no bundle.

### Grafo reduzido

O cache decide arquivo a arquivo o que repete, mas não poupa as tarefas sem
cache, e as áreas de testes leem mais do que importam. Por isso a classificação
tem um terceiro modo, `affected`, para PR deste repositório: lê os workspaces de
`scripts/build/package-boundaries.json` e marca como alcançados os workspaces
com arquivo alterado e, por transitividade, os que dependem deles.

| Grupo opcional                              | Workspaces que prova                                        |
| ------------------------------------------- | ----------------------------------------------------------- |
| `ci:sdk`, `ci:xml-prove`, `ci:distribution` | os pacotes publicados (`kind` `pure` ou `node`)             |
| `ci:test:packages`                          | todo workspace em `packages/`, onde ficam os testes da área |

Um grupo sai do grafo quando nenhum workspace alcançado é dele
(`CI_VALIDATE_SKIP`). `collect-tests` registra a área pulada como `skipped`,
`approvedTests` nunca aprova um checkout com área pulada e o job não emite
`tested_sha`. Sem `ci:sdk`, quem lê o SDK espera `ci:sdk:build`, que o compila
sem prová-lo. `validateSkip` recusa um grupo pela metade. O que `licenses:check`
confere em todo workspace roda sempre, em `ci:first-party-licenses`.

O grafo inteiro roda quando um arquivo além da documentação fica fora dos
workspaces (configuração da raiz, `patches/`, `.github/`, `tests/setup/`,
`tests/helpers/`, `tests/fixtures/`, `scripts/`, `tooling/`, `examples/`,
`deploy/` e a documentação consumida), quando a PR muda um `package.json` de
workspace, quando alcança um pacote publicado, no push na `main`, nas execuções
manuais, nas chamadas por `workflow_call` e quando o diff ou os manifestos não
podem ser lidos.

Uma regressão que só uma prova de distribuição veria aparece no push na `main`,
não na PR. O caso conhecido: `distribution:prove` recusa um tarball com os
bytes de uma fixture de qualquer pasta, e uma fixture nova na plataforma
idêntica a um arquivo publicado só reprova no push. `tests/ci.changes.test.ts`
confere os casos, a falha aberta e que nenhuma tarefa fora de um grupo depende
de uma tarefa dele.

### Tipos

`tsconfig.platform.json` estende o `tsconfig.json` da raiz e confere a
plataforma, os pacotes, `tests/` e os scripts. A raiz inclui a mesma árvore
porque o editor e o lint type-aware precisam de um projeto que contenha cada
arquivo. No CI, quem confere os tipos é o próprio lint de `ci:check`
(`typeCheck`), pelo `tsrs`, o porte do TypeScript 7 que vem com o Vite+ e segue
versão própria. O grafo rodava também o `tsc` sobre `tsconfig.platform.json`, e a
#1035 comparou os dois: com um erro de cada classe plantado em cada pasta (tipo,
índice sem guarda, sobra, sintaxe não apagável, import ausente, `declare global`
em conflito, `types` inexistente no `tsconfig.json`), o lint apontou tudo o que o
`tsc` apontou, menos nas pastas que ele ignorava. Por isso `lint.ignorePatterns`
só pode ter declarações e JavaScript (prova: `tests/ci.testProjects.test.ts` › "checks the types of every TypeScript file through the lint").
A #1345 repetiu a comparação com o `tsrs`, que só deixa de apontar o erro de
sintaxe no `tsconfig.json` de um pacote (oxc-project/tsrs#1533); o `tsc` da build
aponta. Repita-a quando o Vite+ trocar a versão dele. O lint lê o `tsconfig.json` mais próximo do arquivo, e o de um
pacote sem uma opção estrita da raiz deixa passar no CI o que o `tsc` recusa
(prova: `tests/ci.testProjects.test.ts` › "checks each package with the strict options of the root").
`platform:check` e `check:changed` continuam no `tsc`, para uma conferência só de
tipos.

Além de `strict`, a raiz liga `noUncheckedIndexedAccess` e `noImplicitOverride`
(#140), e os `tsconfig.json` dos pacotes também. Com a primeira, índice
de array e chave de `Record` valem `T | undefined`: código novo trata o vazio
com guarda, `??`, desestruturação conferida ou tupla tipada, sem `!`, `as` ou
`@ts-expect-error` para calar o compilador. Os `!` anteriores à #140 continuam
onde estavam.

`exactOptionalPropertyTypes` fica desligado: na #140 acusou centenas de erros,
quase todos `undefined` explícito em propriedade opcional (props do console e
objetos passados ao Convex). O `ctx.db.patch` aceita `undefined`, que apaga o
campo, mesmo com a flag; `patchFiscal` de `platform/convex/lib/capacityCore.ts`,
os `insert` com campo `undefined` e os objetos aninhados de um `patch`,
não. Ligar a flag pede uma frente própria, fatiada por diretório, que comece
por tipar o `patchFiscal` como o `patch` do Convex.

As checagens de tipos usam o TypeScript 7, o compilador nativo, instalado como
`typescript-7` (`scripts/build/typecheck.mjs`). O pacote `typescript` continua
no 6.0 para o editor, as builds que emitem código e a prova do consumidor do
SDK; `xml:check` e o `check` de `fiscal-nfe` e `fiscal-nfse` também ficam no
6.0, o mesmo que a build emite. O `check` de `platform/` e
`packages/contracts/` confere o projeto inteiro de `tsconfig.platform.json`;
`contracts` não tem projeto próprio.

### Orçamento de bundle e benchmarks

`budget.json`, na raiz, guarda dois tipos de teto: o gzip dos chunks
principais do console (`PRINCIPAL_CHUNKS` em `scripts/lib/budget.mjs`, o que a
primeira visita carrega, mais `total`, que soma todo JS e CSS de `assets/` e o `theme.js`,
o JS que cada rota de `BUDGET_ROUTES` baixa a frio e o site de documentação) e
os limites que os benchmarks da plataforma afirmam. Cada número é um teto:
maior afrouxa. Os nomes saem sem o hash de conteúdo, e cada nome com hash
citado no texto vira o nome estável antes do gzip, para que o hash novo de uma
rota não mude o gzip de quem a importa.

A soma por rota (#1022) segue os imports estáticos do manifesto do Vite, que só
o pacote de CI e o build do orçamento gravam. Uma seção que a página baixa sob
demanda sai da conta da rota e fica só no `total`: um `import()` novo que a
tela pede logo ao abrir baixa o número sem aliviar quem espera. As rotas são
declaradas à mão, e o que `console-entry.ts` ou `routes.tsx` passar a pedir
para uma delas entra em `BUDGET_ROUTES` na mesma PR.

Do site de documentação (#1023) entram o JS que um guia anuncia ao abrir e
`docs/total`, que soma `docs/assets/` e pega o peso que só chega depois, como a
referência da API e a busca.

O teto de cada chunk tem folga (`consoleHeadroom`): `bun run budget:update`
grava o medido mais a folga, e a faixa aceita vai do teto até duas folgas
abaixo dele. Assim duas PRs do console abertas ao mesmo tempo não conflitam no
arquivo (#443), e uma redução que não baixa o teto só fica guardada como folga
até o limite de baixo.

- **`ci:budget`** mede o pacote que `ci:console` compilou, com o commit
  carimbado trocado por zeros antes do gzip, porque o carimbo mudaria o número
  a cada commit (`withoutRevision`), e reprova o medido acima do teto
  (`acima`), o teto mais de duas folgas acima do medido (`folgado`) e o chunk
  que só um dos lados tem. Fora da faixa, imprime no resumo do job a entrada
  `"console"` com os tetos novos. `check:changed` faz a mesma conferência sem o
  pacote: `ci:budget:local` compila o console com o SHA em zeros, e a medida é
  a mesma ([Conferir só o que mudou](#conferir-só-o-que-mudou)).
- **O passo `Require the label for a budget increase`**, em toda PR, compara o
  `budget.json` do merge sintético com o da base (`HEAD^1`) e reprova quando um
  teto aumentou ou saiu do arquivo sem a label `budget-increase`. Teto novo ou
  redução passam. Uma base que não resolve num commit reprova o passo.

Os benchmarks leem os tetos por `benchmarkLimits`, que reprova uma chave
ausente em vez de comparar com `undefined`; `budget.json` muda só o número.

Para aceitar um aumento de propósito:

1. Rode `bun run budget:update` (para o console) ou edite o teto do benchmark,
   e faça commit.
2. Explique na descrição da PR por que o aumento vale, com o número antes e
   depois que o passo imprime.
3. Adicione a label `budget-increase` e reexecute o `Validate` que reprovou
   (`gh run rerun <run> --failed`).

O aumento é julgado uma vez, na PR; o passo não roda no push na `main` nem nas
publicações manuais. Duas PRs que mudam o bundle dentro da faixa podem, juntas,
sair dela, porque o ruleset não exige PR atualizada: o `Validate` do push na
`main` e a próxima mudança do console reprovam; rode `bun run budget:update` e
faça commit, com a label se o teto subir.

## Testes

`scripts/lib/test-projects.mjs` divide a suíte em projetos do Vitest por área,
que `vite.config.ts` monta com as tarefas `test:<área>` do ciclo local e
`ci:test:<área>` do grafo, cada uma com o seu timeout. No CI, `areaWorkers` em
`scripts/lib/ci.mjs` calibra os workers por área quando `VITEST_MAX_WORKERS`
não é definido, para evitar contenção entre as tarefas do mesmo job. O
timeout só separa um teste travado de um lento; `VITEST_MAX_WORKERS` e
`VITEST_TEST_TIMEOUT` ajustam os limites sem mudar o resultado.
`bun run ci:test` roda a suíte inteira num processo só.
As áreas do CI usam `--silent=passed-only`: o teste aprovado não imprime nada
no log, e o reprovado sai com a saída dele, a do módulo e a dos hooks do
arquivo.

Os projetos são `platform` (e `platform-isolated`), `packages`, `console`
(jsdom), `console-browser` (Chromium), `tooling`, `repository` e `benchmark`.
`repository` reúne os testes cujas entradas são quase todo o repositório (todo
Markdown, a lista do Git, todo código-fonte, a história do Git até o HEAD em
`scripts/repo/receipts.test.ts`); separados, `tooling` repete o resultado
enquanto não muda o que ela lê. `benchmark` reúne os testes cujo objetivo é
medir, fora de `vp run test:platform`. Os recibos da pegada por nota da ADR
0010 se regravam rodando o Vitest direto, um arquivo depois do outro, porque a
segunda medição lê o recibo da primeira e o Vite Task não repassa
`FNFE_FOOTPRINT_WRITE`:

```bash
FNFE_FOOTPRINT_WRITE=1 vp test run --project benchmark platform/convex/documentFootprint.benchmark.test.ts
FNFE_FOOTPRINT_WRITE=1 vp test run --project benchmark platform/convex/documentFootprintAfter.benchmark.test.ts
```

O `convex-test` executa uma transação por vez e nunca mostra um conflito de
escrita (OCC). `tests/helpers/transactionLedger.ts` registra o que cada
transação lê e grava, por tabela e função, e aproxima por baixo a superfície de
conflito: leituras por id, intervalos por prefixo, varreduras e paginações não
entram como leitura da linha, e o número real de conflitos só os insights do
deployment mostram. Os benchmarks de contenção (`capacityContention`,
`captureEnvelopes`, `coldTierPassage`) afirmam com ele tetos de transações e de
gravações em `capacityTotals`; contam só as funções do app, sem workpool,
limitador de taxa e o `t.run` do teste, e afirmam também que não houve rollback
nem função agendada terminada como `failed`, que o `convex-test` marca fora de
qualquer chamada ao banco. Os outros limites estão no comentário do módulo.

Cada teste fica ao lado do código que exercita; em `tests/` ficam só os
transversais, com `helpers/`, `setup/`, `fixtures/` e `coverage-matrix.json`.
Os testes ao lado dos módulos do Convex carregam a pasta por
`tests/helpers/convex-modules.ts`, que tira os `*.test.ts` da lista: o Convex
não publica arquivo com mais de um ponto no nome. Um arquivo de teste sem
projeto, ou em dois, reprova `tests/ci.testProjects.test.ts`.

As áreas em Node/jsdom rodam sem isolamento por arquivo (`shared: true`): com
isolamento, o primeiro teste de cada arquivo carregava de novo o grafo de
`platform/convex`, Better Auth e jsdom, segundos dentro do timeout.
`tests/setup/file-isolation.ts` devolve ao arquivo seguinte o worker como um
worker novo o receberia (`process.env`, globais de `vi.stubGlobal`,
spies, `buildSha`, DOM e storage); uma atribuição direta em `globalThis` fica,
porque apagá-la quebraria um módulo que a fez ao ser importado.
`tests/setup/pending-timers.ts` cancela os timers que o arquivo deixou, também
nos projetos isolados: a limpeza adiada da sessão do Better Auth disparava com o
jsdom já desmontado (#1086). O mesmo setup mantém pendente um timer real com
prazo acima de 32 bits, que o Node dispararia em 1 ms (#1271).
`tests/ci.fileIsolation.test.ts` prova os dois. `vi.mock` não substitui um módulo
que outro arquivo do worker já carregou, então os arquivos que mocam, direto ou
por um helper de `tests/`, vão para `<área>-isolated`, com worker novo por
arquivo; a lista vem da leitura dos arquivos. Em `platform` e `benchmark`, use
`stubBuildSha` de `tests/helpers/platform.ts` em vez de mockar `./buildInfo`.
`--project platform` sozinho deixa os isolados de fora.

`console-browser` roda cada arquivo numa página do Chromium headless pelo
provider Playwright e não herda o `test` da raiz, porque
`tests/setup/offline.ts` importa `node:http` e
`tests/setup/console-query-cache.ts` substituiria o cache de consultas que o
teste de navegador usa de verdade. `Graph (rest)` instala o Chromium antes do grafo, na
revisão que o `playwright` do `bun.lock` espera, sem `--with-deps` (a imagem já
traz as bibliotecas, e o apt estourava o prazo, #342) e sem cache do Actions
(o download é curto e a chave teria de seguir a versão do `playwright`, #582).
Quando escrever um teste de navegador está em
[testes.md](testes.md#jsdom-ou-navegador).

`tests/setup/sequencer.ts` mantém uma fila só, dos arquivos mais longos aos
mais curtos, porque o sequenciador padrão ordena projeto a projeto e o mais
lento do último projeto alongava a suíte. Nos testes, os pacotes fiscais
resolvem para `src/` por alias; o `dist` continua provado por `ci:packages`,
`ci:xml-prove` e `ci:boundaries`.

Localmente, `vp run test:<área>` repete o resultado aprovado enquanto nenhum
arquivo lido muda. `bun run test:changed` usa `vp test run --changed
origin/main`, pelo grafo de imports; mudanças em fixtures, configuração,
scripts `.mjs`, `deploy/` e workflows rodam a suíte toda
(`forceRerunTriggers`, com caminhos absolutos porque o `**` do Vitest não
atravessa `.claude/worktrees/`).

### Rodar e escrever testes

O que testar, em que camada e como provar uma correção estão em
[testes.md](testes.md). Durante o desenvolvimento, rode só a área alterada:

| Comando                 | O que roda                                                        |
| ----------------------- | ----------------------------------------------------------------- |
| `vp run test:<área>`    | Um projeto; repete o resultado aprovado se nada lido mudou        |
| `bun run platform:test` | `test:platform` e `test:packages`                                 |
| `test` de um workspace  | Só aquele workspace; em `platform/`, a área `platform`            |
| `bun run test:changed`  | Só os testes alcançados pelas mudanças desde `origin/main`        |
| `bun run test:profile`  | Mede tempos por área, arquivos e testes mais lentos (`--compare`) |
| `vp test run <arquivo>` | Um arquivo, sem cache                                             |
| `vp test run`           | A suíte toda, sem cache                                           |

Com vários agentes na mesma máquina, `VITEST_MAX_WORKERS=2` (ou `50%`) divide
os núcleos e `VITEST_TEST_TIMEOUT` amplia o limite por teste.

Os testes importam de `vite-plus/test`. Um caminho novo de teste entra num
único projeto em `scripts/lib/test-projects.mjs`. Nenhum teste de
`packages/fiscal-nfe` ou `packages/fiscal-nfse` comprova autorização ou emissão
homologada.

Os testes de cifra do arquivo frio, do backup e do recibo selado usam o `age`
real (`hasAge` de `tests/helpers/age.ts`). Sem os binários eles ficam
pendentes numa máquina local; com `CI=true`, o arquivo reprova. O `validate`
instala no PATH a mesma versão e checksum do `offsite-backup.yml`, porque a
tarefa de testes não recebe `AGE_BIN`.

Três varreduras alcançam sozinhas toda função ou rota nova; um teste novo de
acesso estende o domínio, não elas:

- `platform/convex/publicSurface.test.ts` chama, sem sessão, toda query,
  mutation e action pública com argumentos gerados pelo validador e IDs
  forjados. Só `access:session` e `account:capabilities` respondem sem sessão;
  qualquer outra resposta ou recusa fora de `UNAUTHENTICATED`, `ACCESS_DENIED`
  e `NOT_FOUND` reprova. O mesmo arquivo varre o isolamento entre organizações
  e empresas (#132): cada função é chamada como owner e como operator sem
  concessão de A com ids de A, de B e misturados, e sem sessão com ids de B, e
  reprova id ou marcador de B
  na resposta ou no erro, escrita ou agendamento que toque B, resposta aos ids
  de B diferente da resposta a ids inexistentes e erro sem código. Seletores em
  texto têm a tabela declarada em `tests/helpers/isolation-sweep.ts`; um
  argumento de texto fora desse mapa reprova. Cada função que os
  dados gerados não alcançam cita o teste de domínio que prova o isolamento;
  uma exceção aceita diz o que expõe e sai da lista quando o defeito é
  corrigido.
- `platform/convex/restIsolation.test.ts` faz o mesmo em cada operação de
  `docs/v1.0/openapi.json` autenticada por API key, pela rota real, com uma
  chave com a empresa de A concedida e outra do mesmo projeto sem concessão.
  Também reprova status 5xx fora do caso válido e confere que toda rota de
  chave do roteador tem uma operação no contrato. Uma segunda varredura chama
  as mesmas operações com o `X-Environment` do outro ambiente, ausente ou
  desconhecido e reprova a que responde algo diferente de `ENVIRONMENT_DENIED`,
  muda a recusa conforme o id ou escreve além da auditoria. Uma terceira compara
  o escopo declarado (`x-scope`) com o que o servidor exige da chave (#1413).
- `platform/convex/httpSurface.test.ts` exige de cada rota de
  `http.getRoutes()` uma classe de credencial que bata com o marcador
  `freecorps-access:` do handler, e chama cada rota sem credencial válida num
  banco vazio, sem poder escrever.

Limites comuns: os documentos gerados são mínimos, e um caminho que só um
estado específico alcança pode recusar antes do ponto que leria B; seletores
opcionais vão sempre preenchidos; as tabelas dos componentes (auth, limites,
filas) ficam fora da conferência de escrita; rota de prefixo recebe uma sonda
só. Papéis, membership e dados reais de outra organização continuam nos testes
de cada domínio.

### Isolamento

`convex-test` cria bancos em memória por instância; casos de filesystem usam
diretórios temporários exclusivos; certificados descartáveis são gerados em
memória, sem A1 real no CI.

Regras para um teste novo, das falhas que suítes parecidas já tiveram:

- **Nada de estado para trás.** Env com `vi.stubEnv` e `vi.unstubAllEnvs`
  (`usePlatformEnvironment` faz isso), timers falsos desfeitos no
  `afterEach`, nenhum estado mutável no topo de um helper compartilhado: no
  projeto `platform`, o topo de um módulo roda uma vez por worker, não por
  arquivo. O setup de isolamento é a rede, não o contrato.
- **Mock de módulo isola o arquivo.** Um `vi.mock` leva o arquivo para
  `platform-isolated`, mais lento. Prefira injetar o transporte ou usar
  `vi.spyOn`.
- **Relógio fixo para dia, semana e mês.** Um teste que grava num balde de
  dia e relê pelo relógio real falha perto da meia-noite, ainda mais quando
  `vi.runAllTimers()` adianta o relógio falso. Fixe o instante longe de
  viradas (`now` de `usePlatformEnvironment` ou `vi.setSystemTime`).
  `freecorps/no-wall-clock-in-tests` reprova relógio e timers reais num
  arquivo sem relógio falso, e loop de polling em qualquer teste
  ([lint.md](lint.md#no-wall-clock-in-tests)).
- **Bytes grandes por hash ou primeira diferença.** `toEqual` em dois
  `Uint8Array` de megabytes leva segundos; compare um hash ou o primeiro
  índice que difere.
- **Rode a área inteira.** `vp run test:platform`, não `--project platform`.

`tests/setup/offline.ts` bloqueia `fetch` e `http(s).request/get` sem mock
explícito, e `tests/setup/browser-offline.ts` bloqueia `fetch` e
`XMLHttpRequest` nos testes de navegador; mesmo quando o código captura a
falha, o teardown reprova o caso. Isso detecta chamadas acidentais; **não é uma
sandbox de rede para código hostil**. PRs externos não recebem credenciais de
deploy, certificados ou dados de clientes. Não use snapshots da validação
persistente em testes destrutivos ou no CI comum.

Testes e builds recebem só a lista explícita de variáveis de
`scripts/lib/subprocess-environment.mjs`; nomes desconhecidos, inclusive
`ACTIONS_RUNTIME_TOKEN` e tokens de publicação, não são herdados, e não há
liberação genérica de `GITHUB_*` ou `ACTIONS_*`. O filtro reduz a exposição de
credenciais; não isola arquivos, sockets ou executáveis hostis.

## Checks de fronteiras e contratos

- Grafo de pacotes com classificação de puro, conector Node e plataforma
  ([Fronteiras](#fronteiras-dos-pacotes-independentes)).
- Instalação limpa do artefato e execução do consumidor sem conta,
  configuração ou dependências SaaS (`ci:sdk`, `ci:xml-prove`).
- Compatibilidade do SDK com a versão publicada (`sdk:compat`): a API
  TypeScript é comparada com `packages/sdk/published/`, e a versão precisa do
  incremento coerente ([Versão do SDK](../v1.0/SDK.md#versão-do-sdk)).
- Geração determinística de OpenAPI, SDK e referência a partir da origem
  canônica. `scripts/contracts/contract-drift.test.ts` altera as rotas numa
  pasta temporária e exige que a comparação de `contracts:check` aponte os
  artefatos como desatualizados e aceite os regenerados; também recusa
  artefato editado à mão ou ausente. Os arquivos de `/developer/` saem das
  fontes no build do console (`apps/console/developer-plugin.ts`); os exemplos
  `.ts` precisam da regra de `public/_headers` que os serve como texto, ou a
  camada de assets os servia como `video/mp2t` (#707).
- Corpus compartilhado com versão, hash, procedência e resultado esperado por
  etapa ([corpus versionado](../../tests/fixtures/fiscal-v1/README.md), com
  bytes sintéticos). Cobertura do corpus e licença para distribuição são
  verificações distintas.

### Fronteiras dos pacotes independentes

`vp run ci:boundaries` exige uma entrada em
`scripts/build/package-boundaries.json` para cada workspace; classificação
ausente, inválida ou sem workspace reprova. O CI o executa depois do grafo, que
compila os pacotes fiscais, e antes da aprovação do SHA, porque o check
inspeciona também o `dist`.

As classes são `pure`, `node` e `platform`. Um pacote puro não importa um
conector Node; nenhum dos dois alcança a plataforma. `fiscal-core` e
`contracts` são puros; `fiscal-nfe` e `fiscal-nfse` são bibliotecas Node
independentes, sem depender dos contratos do SaaS; `convex-rate-limiter`,
`platform`, `apps/console` e `apps/docs` são da plataforma. A classificação
Node permite criptografia nativa, sem dependências da plataforma nem
configuração ambiente implícita.

Um subpath de `exports` pode ter classificação própria em `entryPoints`, mais
estreita que a do workspace, nunca mais larga. O `./pure` de `fiscal-nfse`,
importado pelas funções Convex de emissão, só alcança `fiscal-core`; o
`./distribution` de `fiscal-nfe`, importado pela action de captura, não alcança
`xml-crypto` nem `pdf-lib`. A violação reprova com a cadeia de imports até ela.
Por isso os tipos do transporte ficam em `src/http.ts` e a política de
assinatura em `src/targets.ts`: a PTAX e os alvos importam só tipos.

O verificador percorre as dependências declaradas e a árvore externa instalada
e recusa Convex, Better Auth/Clerk, React e Cloudflare, inclusive por alias
npm. Imports calculados ou não resolvidos reprovam; aliases só de bundler
precisam resolver também pelo TypeScript. `module`/`node:module` são recusados
até em conectores Node, porque `createRequire` cria loaders que o analisador não
acompanha, assim como aliases de `require`, acessos calculados a runtimes e
acesso ambiente por `process`, `Bun`, `Deno` e `import.meta.env`. Configuração
chega aos pacotes independentes por argumentos explícitos. Testes, fixtures e
`devDependencies` ficam fora das raízes de runtime até que o código de runtime
os importe. O check verifica dependências estáticas; não é sandbox contra
carregadores construídos em runtime.

`scripts/distribution/prove-xml-package.mjs` (`vp run xml:prove`) empacota os
pacotes fiscais, inspeciona cada tarball e os instala num diretório limpo fora
do monorepo, onde os consumidores de `scripts/lib/nfse-consumer.mjs` e
`scripts/lib/nfe-consumer.mjs` exercitam os exports instalados com dados
sintéticos. Localmente, a prova exige npm junto do Node. Nada disso prova
autorização fiscal.

### Distribuição

`ci:distribution` roda depois dos consumidores SDK/XML, confere inventário
contra o lock e avisos de runtime e inspeciona os tarballs finais publicáveis
pelos mesmos bytes que o consumidor limpo exercita. Em contracts, só os
arquivos do escopo MIT têm o cabeçalho MIT, acompanhados de `LICENSE-MIT`; em
fiscal-nfe e fiscal-nfse, o catálogo de schemas precisa bater com os hashes do
`schemas/manifest.json` do próprio tarball, e em fiscal-nfse, sob CC BY-ND,
com os dos originais. Sucesso desse check valida os bytes; a publicação vale só
para os hashes aceitos ([release.md](../operacao/release.md)).

Os testes que conferem workflows leem o YAML com o pacote `yaml` e comparam
gatilhos, jobs, passos e expressões normalizadas: reformatar o arquivo não os
quebra; remover o gate de SHA, a etapa obrigatória ou a restrição de
publicação, sim. `tests/ci.changes.test.ts` confere no `ci.yml` que aprovação,
gate, grafo e fronteiras rodam sob a mesma condição, que o modo de
documentação não emite SHA, a chave do cache e que o token só chega aos passos
do push.

### Arquivos, dependências e exports sem uso

`ci:knip` (`bun run knip:check`) reprova arquivo que nenhuma entrada alcança,
dependência declarada sem import no workspace e, só em `platform/convex/lib/` e
`packages/`, export que nenhum outro arquivo usa; os outros workspaces ficam de
fora por `ignoreIssues`. O plugin Vite fica desligado porque faria de cada
arquivo de um `import.meta.glob` uma entrada sem conferência de exports, e o
glob do convex-test alcança `platform/convex/**` inteiro; em `platform/`, as
entradas são o que o Convex publica como função e os testes. O
`_generated/api.d.ts` importa cada módulo como namespace, por isso a checagem
inclui `nsExports` e `nsTypes`.

Quando a tarefa reprova, remova o arquivo, a dependência ou o export órfão. Se
o uso for real e o knip não o enxergar, declare a entrada em `knip.jsonc` com o
motivo, em vez de ignorar o achado. Todo script de `scripts/` é entrada do
knip, porque é chamado pelo caminho; quem acha script sem chamador é
`scripts/repo/commands.test.ts`.

### Organização de `scripts/`

Cada script fica na pasta do seu domínio (`backup/`, `ci/`, `deploy/`,
`fiscal/`, `public-copy/`, `triage/`, `worktree/` etc.), com o teste ao lado.
Os helpers de mais de um domínio ficam em `scripts/lib/`.

Quatro arquivos ficam na raiz de `scripts/`, porque algo de fora do checkout os
chama pelo caminho:

- `worktree.mjs`: `scripts/lib/worktree/lifecycle.mjs` roda o `worktree.mjs`
  do checkout recém-criado, que pode vir de uma ref anterior.
- `selfhost.mjs`: a documentação pública da instalação própria manda o
  operador rodá-lo pelo caminho.
- `contribution-terms.mjs` e o teste dele: o workflow `pull_request_target` faz
  checkout da base da PR e roda o script pelo caminho.

Um script em `scripts/<domínio>/` acha a raiz do repositório por `repoRoot` ou
`repoUrl`, de `scripts/lib/repo-root.mjs`, e não subindo pastas a partir de si
mesmo nem por `process.cwd()`: um `..` a mais ou a menos não falha, lê e grava
no lugar errado. `scripts/repo/scripts-layout.test.ts` reprova arquivo novo
solto na raiz de `scripts/`, cálculo de raiz pela própria pasta ou pela pasta
de execução e caminho de `scripts/` citado que não existe.
`scripts/repo/commands.test.ts` reprova ponto de entrada que nada alcança e que
não está nos roteiros de `scripts/lib/commands.mjs`.

### Segredos no repositório

Duas barreiras evitam que uma credencial entre por acidente. O `.gitignore`
recusa variantes privadas de configuração (`.env.*`, `.dev.vars.*`) e
certificados ou chaves (`*.pfx`, `*.p12`, `*.key`, `*.pem`), com exceção
explícita para as fixtures sintéticas de `tests/fixtures/nfe/4.00/`.
`ci:secrets` (`bun run secrets:check`) varre todo arquivo de texto de
`git ls-files` com as regras de `scripts/lib/credentials.mjs`, as mesmas da
checagem dos tarballs, e falha com arquivo, linha e regra, sem imprimir o
valor. Os falsos positivos conhecidos ficam no próprio script, por arquivo e
regra, cada um com o número exato de ocorrências e o motivo: uma ocorrência a
mais bloqueia o grupo inteiro, para que uma credencial real não passe atrás de
uma exceção, e uma a menos faz a exceção falhar como obsoleta.

Limites:

- Ignorar não remove nem revoga o que já está versionado. Um segredo que
  chegou a um commit continua no histórico até ser revogado na origem. O
  repositório é público: o push protection do GitHub e este scanner são a
  barreira antes do push.
- O scanner lê só texto e pula binários: não vê um segredo dentro de uma
  imagem. Roteiros de captura precisam mascarar o campo (veja
  `apps/console/e2e/keys.mjs`).
- Segredos sem prefixo fixo (senhas, segredos de webhook, chaves de
  integração) dependem do caminho ignorado e da revisão.
- Os arquivos não versionados ficam fora da varredura até o `git add`.
- Symlinks versionados não são seguidos; o alvo é varrido por conta própria.

Secret scanning e push protection do GitHub estão ligados e não substituem
`ci:secrets`.

### Termos de contribuição

O workflow `Contribution terms` roda em toda PR aberta, atualizada ou, quando
o autor é externo, editada. PR de dono, membro, colaborador ou bot passa. As
demais só passam com a frase de aceite de `CONTRIBUICOES.md` no texto visível
da descrição; dentro de um comentário HTML, como no modelo de PR, não conta. As
execuções entram numa fila por PR (`queue: max`), sem cancelar a anterior, e
cada uma julga a descrição do próprio evento.

Usa `pull_request_target` para que workflow e script sejam os da `main`, e a
PR não mude o check que a julga, e para rodar numa PR de fork sem esperar
aprovação. Não faz checkout nem execução do código da PR, não tem secret e só
lê do evento a associação, o tipo do autor e a descrição, por `env:`.

O check não é obrigatório no ruleset da `main`, que exige só `Validate` e
`Public scan`: quem mergeia uma PR externa confere que ele passou. Um run que
não inicia não aparece como check vermelho; o
[alerta de workflow que não inicia](#workflow-que-não-inicia) cobre esse caso.

### Tamanho da PR e issues sem resposta

O workflow `PR size` deixa em cada PR uma só label `size/*`, pela soma das
linhas adicionadas e removidas que o GitHub conta, sem descontar lockfile nem
gerado (`scripts/triage/pr-size.mjs`), e a troca quando um push ou a troca da
base muda a faixa. Usa `pull_request_target`, que dá ao token escrita nas
labels de uma PR de fork; faz checkout só da base, não tem secret e recebe da
PR só o número.

Nos dois workflows de `pull_request_target`, a execução entra no grupo de
concorrência antes de o `if:` do job ser lido. Por isso a execução que o `if:`
pula ganha um grupo só dela (`<workflow>-skip-<run_id>`) e não cancela nada: o
rodapé que um bot de revisão acrescenta à descrição deixava um run cancelado
em quase toda PR (#384). A condição se repete no grupo e no `if:`, e os testes
dos scripts conferem que são a mesma.

O workflow `Stale needs-more-info` fecha como "não planejada" a issue que está
com a label `needs-more-info` há um prazo sem comentário do autor
(`scripts/triage/stale-needs-more-info.mjs`). Antes de fechar, comenta que um
comentário com o que foi pedido leva um mantenedor a reabrir, e tira a label
para que a reabertura não seja fechada de novo. PRs ficam de fora. Os dois
scripts aceitam `--dry-run`.

### Workflow que não inicia

Um run que termina em `startup_failure` não cria job: não aparece como check
vermelho na PR e não falha nada obrigatório. Em dezembro de 2026,
`Contribution terms` e `PR size` não iniciaram em nenhuma PR por quatro dias
sem que ninguém percebesse (#347).

O workflow `Startup failure alert` lista os runs de qualquer workflow com
conclusão `startup_failure` desde a última verificação bem-sucedida, com janela
mínima e máxima para que um cron atrasado não deixe intervalo sem olhar
(`scripts/triage/startup-failure-alert.mjs`). Se houver algum, abre ou comenta a
issue `startup-failure-alert`, atribuída ao dono, com a contagem por workflow e
branch e o link do último run; uma verificação sem nenhum fecha a issue. Os
runs de PR também contam, e a coluna de branch mostra se a `main` foi afetada.
O script aceita `--dry-run`.

Ao receber o alerta, abra o último run no navegador: a página mostra o erro
que a API resume como "This run likely failed because of a workflow file
issue". As causas comuns são uma ação fora da lista permitida, uma ação sem SHA
fixado (o repositório exige `sha_pinning_required`), um YAML inválido ou uma
mudança na política de Actions da organização, que só o log de auditoria da
organização mostra.

O alerta não cobre a própria falha: uma política que impeça todo workflow de
iniciar também impede este, e então o sinal é a ausência dos checks
obrigatórios `Validate` e `Public scan`, que travam o merge.

### Alertas de produção

O monitor do site (`uptime-monitor.yml`), o alerta de deploy vermelho
(`deploy-alert.yml`) e o de CI vermelho na `main` (`ci-alert.yml`) rodam o
código da `main`, sem segredo e sem checkout do código do run, e abrem ou
fecham uma issue. O que cada um confere e o roteiro de quem recebe a issue
estão em [monitoramento.md](../operacao/monitoramento.md).

### Reenvio por falha de infraestrutura

Uma falha da máquina, e não da mudança, derruba o `Validate`: o download do
Chromium que estoura o prazo, o runner perdido, o setup do Vite+ ou o checkout
(#445). O workflow `CI retry` roda por `workflow_run` quando um run do CI
termina em `failure` na primeira tentativa, com o código da `main`,
`actions: write` e `checks: read`, sem segredo e sem checkout do código do run.
`scripts/triage/ci-retry.mjs` reenvia os jobs reprovados só quando cada um
falhou num passo de preparação da máquina ou terminou sem passo reprovado com a
annotation de runner perdido. O `Validate` que reprova atrás de um job do grafo
não conta, e volta com ele. Não volta: job que estourou o `timeout-minutes`
(pode ser um teste travado), falha sem annotation conhecida, falha em
`Build, check and test` ou outro passo, run substituído por um push mais novo
da mesma branch e run que a consulta não encontra. A segunda tentativa não
dispara o reenvio: uma falha que se repete fica vermelha para alguém olhar.
`Install locked dependencies` também falha com lockfile desatualizado; o
reenvio gasta uma tentativa e reprova de novo.

O log do `CI retry` diz a decisão e o motivo; `--dry-run` só lê e imprime a
decisão. O reenvio não cobre `Deploy production`: repetir uma publicação é
decisão do dev ([deploy-producao.md](../operacao/deploy-producao.md)).

### Varredura pública

O workflow `Public scan` roda em toda PR, em todo push na `main` e por disparo
manual. Ele confere o que é, ou vai ser, público com
`scripts/public-copy/public-tree.mjs`: as regras de `check-secrets.mjs`, o
Gitleaks com o SHA-256 fixado, CNPJ, CPF e chave de acesso reais, e-mail
externo, caminho local, deployment Convex desconhecido e os nomes restritos. O
relatório `varredura.json` fica no artefato `public-scan`, com caminho, linha e
tipo de cada achado, sem o valor. Uma varredura bloqueada reprova o check
(`PUBLIC_SCAN_ENFORCE: "true"`), assim como um erro de uso.

`scripts/public-copy/public-scan.mjs` escolhe o modo pelo checkout:

- **No repositório arquivado**, onde a lista em custódia existe, ele monta a
  cópia pública do commit, com seleção e edições, e a varre. Um drift de
  edição ou um nome novo aparece no PR que o causa.
- **No repositório público**, ele varre todo arquivo versionado
  (`--checkout`). Os nomes restritos vêm do secret `FNFE_PUBLIC_DENYLIST`, que
  guarda só os SHA-256 dos nomes. PR de fork não recebe secrets: é varrida sem
  os nomes, com aviso, e o push na `main` repete a varredura com eles.

Para rodar localmente, com o Gitleaks da versão fixada no PATH ou em
`GITLEAKS_BIN`: `node scripts/public-copy/public-scan.mjs <pasta vazia fora do repositório>`.
Sem a lista de nomes restritos, as exceções deles não são julgadas obsoletas;
com a lista, uma exceção sem a ocorrência bloqueia.

### Hook pre-push

O `Public scan` roda depois do push, quando a branch já está pública. O hook
`.vite-hooks/pre-push` chama `scripts/public-copy/pre-push.mjs`, que varre cada
commit enviado com `public-tree.mjs --checkout` antes de ele sair da máquina.
Um achado que bloqueia recusa o push e mostra caminho, linha e tipo, sem o
valor.

O script `prepare` (`vp config --no-agent`) instala o dispatcher do Vite+ em
`.vite-hooks/_` a cada `vp install` e aponta `core.hooksPath` para ele. A
configuração é do repositório e vale para todos os worktrees, então o valor
precisa ser o relativo, `.vite-hooks/_`. Se alguma ferramenta o troca pelo
caminho absoluto de um checkout, o `prepare` e o `vp hooks enable` dos outros
worktrees dizem "already set, skipping", não instalam nada e saem com 0.
`bun run worktree install` e o setup devolvem o valor relativo antes de
instalar, sem regravar o `.git/config` quando ele já está certo, e avisam se os
hooks ainda não vão rodar.

Um worktree sem `.vite-hooks/_` faria commit e push sem conferência nem aviso
do Git; por isso `check:changed` reprova na etapa "hooks do Git". Quem os
desligou com `VP_GIT_HOOKS=0` ou `vp hooks disable` não é reprovado.
`vp hooks status` mostra o estado; antes de a instalação do worktree terminar,
ele diz `missing`.

Limites:

- Sem o Gitleaks no PATH ou em `GITLEAKS_BIN`, o hook passa `--sem-gitleaks`
  e avisa; as regras de credenciais e os identificadores continuam. Os nomes
  restritos, que vêm do secret do CI, nunca são conferidos no hook.
- Ele varre o commit na ponta de cada ref enviada, como o CI. Um dado
  adicionado num commit intermediário e removido no seguinte passa pelos dois
  e fica no histórico público.
- Título e corpo de PR, issue, comentário e mensagem de commit não são
  arquivos e ficam fora do hook e do `Public scan`. Quem escreve passa o
  texto, gravado em arquivo, por `node scripts/public-copy/scan-public-text.mjs`,
  que aplica as regras de credenciais e identificadores, sem Gitleaks nem
  nomes restritos.
- `git push --no-verify` e `VP_GIT_HOOKS=0` pulam o hook. Agentes não usam
  nenhum dos dois para passar um bloqueio (AGENTS.md, Credenciais e dados
  reais).

## Instalação reproduzível e cache

Bun, Node e Vite+ ficam em versões fixadas, e as dependências resolvem pelo
`bun.lock`. Actions são fixadas por SHA. O CI não usa cache de dependências e
executa `vp install --frozen-lockfile` em runner novo; o único cache é o do
Vite Task ([Cache do grafo](#cache-do-grafo)).

A atualização de dependências mantém Better Auth na linha que o peer do
adaptador Convex aceita e React/tipos na linha atual; mudar de linha fica
separado. TypeScript 6 continua para os scripts que usam sua API JavaScript, e
o alias `typescript-7` atende às checagens nativas. Os tipos do Node seguem a
linha do CI. Vite+ e seu alias `vite` avançam juntos, com `oxfmt` e
`oxlint` na versão exata que o Vite+ exige. O número do alias `vite` não é o do
Vite+: é o que `npm view vite-plus@<versão> dependencies.vite` mostra. Mudanças de
linha do plugin React e do xmldom ficam separadas.

A chave do cache segue o guia do Vite+, com OS, arquitetura e run, sem hash do
lockfile: o Vite Task confere sozinho, porque lockfile, `node_modules` e
executáveis lidos são entradas registradas de cada tarefa, e pôr esses hashes
na chave só impediria a restauração antes de ele decidir. Continua valendo:
nunca restaurar `node_modules`, builds fora do cache do Vite Task ou o recibo de
aprovação no lugar dos checks (`tests.json` é refeito a cada execução), e
manter uma execução limpa verificável, o disparo manual do CI.

```powershell
bunx bun@1.4.0 install --frozen-lockfile
bunx bun@1.4.0 run ci:local
```

`ci:local` executa o mesmo grafo do CI, inteiro, e a checagem de fronteiras, com o cache
do Vite Task (`vp cache clean` o apaga; `vp run --no-cache validate` repete a
execução limpa). As provas de consumidor, a prova do proxy de autenticação e a
varredura de credenciais nunca usam cache.

`ci:local` aceita arquivos staged, unstaged e novos e grava recibo e resumo,
inclusive quando uma etapa falha, em `.ci-results/local/<tentativa>/`. O modo é
`local`: `codeSha` permanece nulo, e o SHA aparece como **HEAD de
referência**, com o estado inicial e final da árvore. Mesmo uma árvore limpa
neste modo não recebe aprovação de commit. O fingerprint não prova ausência de
edição intermediária revertida nem acompanha arquivos ignorados.

Para provar um commit já preparado, use `bun run ci:prove`. Ele exige árvore
limpa antes e depois, HEAD estável e grafo sem cache. Não crie commit apenas
para satisfazer esse comando quando a tarefa pede alterações locais. O T3
oferece **Validar alterações** e **Provar commit**, que chamam esses mesmos
scripts.

Os dois entram numa fila da máquina, uma validação por vez entre todos os
worktrees do mesmo usuário (`scripts/lib/validation-slot.mjs`): validações em
paralelo disputavam a CPU e estouravam os timeouts de testes sensíveis a carga
(#445). A que chega depois imprime `Validação na fila` com o PID e o checkout
da que está rodando. `ci:local` valida a árvore como ela está ao sair da fila,
não ao ser chamado. A vaga regula carga, não protege arquivos: a de um processo
encerrado é retomada sozinha pela próxima validação. Um checkout que já valida
recusa a segunda validação antes da fila, pela trava descrita em
[Roteiros de prova com recibo](#roteiros-de-prova-com-recibo), e `ci:prove`
recusa a árvore suja também antes da fila.

Ambos aceitam `--base <ref>` e resolvem a base uma vez: o SHA registrado é
exatamente o passado em `CONTRACT_BASE`. O padrão é `origin/main`; numa stack,
informe a base apropriada. O CI usa checkout e base do evento.

### Conferir só o que mudou

`bun run check:changed` é a conferência antes de cada push. Compara o
merge-base entre `origin/main` (ou `--base <ref>`) e `HEAD` com a árvore de
trabalho, inclusive o índice e os arquivos novos, e roda só o que essa mudança
pede: formatação e lint dos arquivos alterados (um aviso novo reprova),
`ci:packages`, typecheck dos projetos que contêm um arquivo alterado,
fronteiras quando muda um pacote, manifest ou `bun.lock`, o orçamento do
console quando a mudança alcança o build dele e os testes alcançados pelo grafo
de imports. Também reprova o checkout em que os [hooks do Git](#hook-pre-push)
não rodam. As etapas rodam mesmo quando uma anterior falha. `--dry-run` mostra
arquivos, projetos e comandos sem executar.

O projeto de typecheck entra pelo programa real de cada `tsconfig`, não só pelo
grafo de pacotes, porque o console importa `platform/convex` por caminho
relativo, sem declarar a dependência. Uma mudança em `tsconfig*.json`,
`package.json` ou `bun.lock`, ou um arquivo de código apagado, checa todos os
projetos. Uma mudança só de documentação, pela mesma regra do `Validate`, roda
a formatação e os testes que leem toda a documentação.

O orçamento entra também quando muda algo de `apps/console/`, um patch, um
texto de `docs/termos/arquivo/`, `budget.json` ou as regras da medição;
`ci:budget:local` repete do cache enquanto nada que o build lê muda.

`check:changed` não substitui `ci:local`: não roda as provas de consumidor,
distribuição, contratos, Workers, varredura de credenciais nem os testes que o
grafo de imports não alcança. Também não entra no hook pre-push, que segue só
com a varredura pública, para não deixar cada push minutos mais lento.

O Vite Task faz aqui o papel do Turborepo de outros projetos da Freecorps:
registra os arquivos efetivamente lidos sem `inputs` declarados à mão, e
`vp test run --changed` escolhe arquivos de teste. Adotar o Turborepo poria um
segundo executor de tarefas ao lado do Vite Task.

### Hook pre-commit

`.vite-hooks/pre-commit` roda `vp staged`, que lê o bloco `staged` de
`vite.config.ts` e repete a formatação (`vp fmt --check`) e, nos JS e TS, o
lint de `check:changed` só nos arquivos do commit. Arquivo mal formatado, erro
ou aviso de lint recusa o commit: formate com `vp fmt <arquivo>`, corrija o
lint, ponha de novo no índice e repita o commit.

Num arquivo parcialmente staged, as alterações fora do índice ficam escondidas
enquanto o hook roda e voltam por um patch em `lint-staged/`, dentro da pasta
Git do checkout; se o processo for interrompido, elas estão nesse patch
(`git apply <patch>`).

O hook não corrige sozinho porque roda com `--no-stash`. O backup padrão do
`vp staged` fica na pilha de stash, compartilhada por todos os worktrees,
durante o hook inteiro: um `git stash pop` de outra sessão nesse intervalo
levaria o backup, e o `stash drop` final apaga pela posição na lista. Sem o
backup, uma correção gravada sobre linhas com alteração fora do índice deixaria
o arquivo em conflito. Conferir sem gravar evita os dois casos.

Typecheck e testes ficam para `check:changed` e o CI. O hook depende do mesmo
dispatcher do [pre-push](#hook-pre-push). `git commit --no-verify` e
`VP_GIT_HOOKS=0` também o pulam; agentes corrigem o achado em vez disso.

## Custo dos locks no Windows

Os locks consultam criação, executável e linha de início do processo para não
confundir um PID reutilizado com seu dono original. No Windows, cada consulta
abre PowerShell e chama `Get-CimInstance`, o que custa segundos num ciclo
repetido. Por isso a identidade válida do próprio processo é reaproveitada em
memória durante a instância; falhas e PIDs externos sempre exigem nova
consulta, e a validação do prazo acontece antes do cache. O cache não se aplica
a Linux/macOS, onde alterar `process.title` pode alterar a linha observada.

`bun run bench:workflow --base <revisão>` compara uma revisão anterior com os
módulos locais em snapshots em `.ci-results/workflow-bench`, sem alterar
fontes nem iniciar serviços; o [recibo da medição](workflow-locks-20261021.json)
que justificou o cache registra as amostras.

## Relatórios e artifacts

O JSON bruto do Vitest fica em pasta temporária, é reduzido a contagens e
removido. O artifact `ci-*` guarda `revision.json`, `tests.json`, os recibos
das áreas, `summary.md`, os recibos das provas de pacote e o relatório
sanitizado da prova do proxy no runtime Workers; o `sdk-*` guarda o tarball de
validação do SDK; os `ci-graph-*`, os recibos que `Validate` junta; os
`vite-task-cache-*`, o cache que o push na `main` repete depois de uma PR
aprovada. Um recibo repetido do cache traz o commit e o run em que a
tarefa de fato rodou. Nada disso inclui XML, resultados de funções, nomes de
testes, mensagens de falha, stack traces, caminhos absolutos, env, arquivos de
acesso ou HAR. Os logs de falha ficam no job e devem conter só dados
sintéticos. Relatório não substitui a conclusão dos steps de build e lint.

## Roteiros de prova com recibo

`scripts/lib/proof-runner.mjs` é o executor comum das provas locais com
recibo. `runProof` recusa checkout sujo; `runLocalValidation` identifica
explicitamente a validação da árvore de trabalho. Ele roda as etapas em
sequência com o ambiente reduzido, grava o log de cada etapa com o hash e
escreve `receipt.json` com revisão, base de contrato, runtime, hashes do runner
e das entradas, comandos, códigos de saída e duração. A primeira etapa que
falha interrompe a sequência e gera um recibo `failed`; a prova também falha
se o checkout mudar. O recibo é gravado como `running` antes das etapas: uma
execução interrompida permanece incompleta e não reutiliza a aprovação da
anterior. Testes aprovados não encobrem falha de lint, build ou fronteiras.

A validação geral reaproveita o grafo `validate`, sem cache, e
`ci:boundaries`. Os roteiros recorrentes são `scripts/ci/prove-acceptance.mjs`
(`bun run ci:prove`; `--input <arquivo>` registra o hash de um schema ou corpus
da entrega) e `scripts/fiscal/prove-capture.mjs`, que acrescenta TLS real em
loopback e a jornada de captura no navegador, com `bun run dev` ativo.

`.ci-results/validation.lock` impede validações concorrentes no mesmo
checkout; subprocessos do runner precisam apresentar o token da posse ativa.
Worktrees diferentes validam independentemente. Uma interrupção, timeout ou
sinal preserva a trava, pois filhos podem continuar escrevendo. Não a apague
apenas pela idade ou pela morte do processo principal: confira o encerramento
de todos os executores desse checkout antes da remoção manual. A recusa diz o
caso: validação em andamento (com o PID), dono encerrado sem liberar a trava ou
trava ilegível; os dois últimos pedem a conferência e a remoção manual.

Compare durações só entre execuções com máquina, runtime, revisão e modo
conhecidos. O resumo informa cache **permitido**, sem afirmar que houve
reutilização; somar tempos de tarefas paralelas não mede tempo de parede.

Os recibos de entregas anteriores, em `docs/v1.0/evidence/<n>/`, são
históricos e ficam sem alteração. O `runnerSha256` de cada um corresponde ao
roteiro no `codeSha` registrado (`git show <codeSha>:scripts/<roteiro>`), não à
versão atual.

As demais provas `scripts/<domínio>/prove-*` são roteiros próprios, fora do CI
obrigatório e sem esse executor. Exigem ambiente local, Convex local ou
operador e não usam dados fiscais reais; o catálogo de `bun run help` lista
cada um, com aplicação e ambiente.

Os roteiros hospedados não compartilham uma única guarda de destino. Cada um
confere o próprio alvo antes de escrever:

- `prove-hosted-operations.mjs` usa `hostedProof`
  (`scripts/lib/hosted-proof.mjs`): a credencial do operador precisa apontar
  para a validação persistente de `platform/validation.json` (tipo `dev`), e o
  helper recusa `CONVEX_DEPLOY_KEY`, `CONVEX_SELF_HOSTED_URL` e
  `CONVEX_SELF_HOSTED_ADMIN_KEY` herdados, antes de qualquer chamada de rede
  (`scripts/proofs/hosted-proof.test.ts`). Os outros roteiros abaixo não passam
  por esse helper.
- `prove-hosted-rate-limits.mjs` exige a credencial do operador da instalação,
  confere que o `/health` serve o SHA informado, lê em
  `operatorSummary:deployment` que o perfil é `installation` e `sandbox` e só
  cria orçamentos sintéticos com prefixo aleatório, que reseta no fim. O
  [README do componente](../../packages/convex-rate-limiter/README.md) a exige
  antes do aceite de mudanças no limitador.
- `prove-certificates-hosted.ts` e `deploy-nfe-proof.mjs` publicam cada um
  num deployment `dev` isolado e exigem deploy key `dev:` do mesmo nome e
  checkout limpo. Antes de trocar variáveis ou publicar, recusam todo
  deployment compartilhado, o de desenvolvimento inclusive, e um alvo cujo
  `/health` não seja de validação em sandbox com o fisco desligado; o deployment
  novo, sem código, passa (`scripts/fiscal/hosted-proof-target.test.ts`). O segundo
  confere depois o SHA publicado, o perfil sandbox e fiscal, emissão, capturas
  e manifestação desligados. `prove-nfe-runtime.mjs hosted` não publica: recusa
  os mesmos deployments compartilhados e exige que `/health` sirva o `HEAD`
  local.
- `fiscal-proof.mjs` segue as regras próprias de
  [CAPTURE.md](../plataforma/CAPTURE.md#execução-fiscal-manual-da-50).

## Matriz de entrega

`tests/coverage-matrix.json` relaciona entrega a arquivos reais de evidência.
Cada novo módulo atualiza esse arquivo e os testes no mesmo PR. Não marque
`delivered` com fixture apenas ou teste todo/skip. O estado de cada bloco fica
na [matriz de aceite](../v1.0/ACCEPTANCE.md).

## Revisão automática (Mira)

O app `freecorps-review` revisa cada commit enviado a uma PR e publica o check
`mira/review`, uma revisão e o comentário de walkthrough. O check não é
obrigatório; reprovado, deixa a PR `UNSTABLE` sem bloquear o merge.

Responder a um apontamento não reexecuta o check daquele commit, e a API de
checks recusa `rerequest` com o token do usuário. A forma verificada de obter
nova revisão é enviar um novo commit à PR. Antes de mergear com o check
reprovado, confirme que cada apontamento foi respondido.

## Runners e custo

Todos os jobs rodam no runner padrão do GitHub, em VM efêmera, gratuito e sem
limite de minutos em repositório público: `ubuntu-24.04`, menos as provas do
Windows (`windows-proofs.yml`), em `windows-2025`. Nenhum workflow usa
runner próprio nem a Blacksmith, onde os jobs rodaram antes de o repositório
ser público.

Os termos de uso e a política de privacidade nomeiam o GitHub como o
suboperador que executa a publicação e o backup de produção
([termos](../termos/README.md#termos-de-uso)). Trocar de provedor de runner
muda esse suboperador e pede a atualização dos termos.

`Deploy validation` e `Deploy NFS-e fiscal production` chamam o `CI` como
workflow reutilizável; `Validate` não recebe segredos. Snapshot e monitor do
backup têm agendas independentes, mas compartilham o GitHub Actions: uma
indisponibilidade dele pode impedir ambos de iniciar, e o operador confere os
horários das duas execuções.

O runner do GitHub pode ter fila: o plano da organização limita os jobs
simultâneos somando todos os repositórios. CI que não iniciou não é teste
aprovado; registre esse bloqueio separadamente das falhas de código.
