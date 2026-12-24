# freecorpsNFE

freecorpsNFE é a infraestrutura fiscal da Freecorps para software brasileiro:
importa XML de NF-e modelo 55, preserva os originais e entrega documentos
normalizados pelo console, pela API REST e pelo SDK TypeScript. Também emite
NFS-e, **com validade fiscal em produção** para a empresa que ativa a emissão
real no console; no sandbox o transporte é simulado e a nota sai sem validade
([ISSUANCE.md](docs/plataforma/ISSUANCE.md)). As NFS-e ABRASF importadas até
02/11/2026 ficam só para leitura. Tudo que o usuário vê é em português do
Brasil.

## O que o freecorpsNFE não pode perder

### 1. O servidor manda

Permissão, escopo de organização, projeto, empresa e ambiente, valores e
transições se validam no Convex. `organizationId`, `projectId`, `companyId` e
ids de documentos são seletores, nunca prova de acesso; validação no formulário
é só feedback. Toda função que lê ou escreve chama um helper de acesso antes do
primeiro toque em dado (prova:
[`freecorps/require-access-helper-in-convex-functions`](docs/desenvolvimento/lint.md#require-access-helper-in-convex-functions)).

### 2. Retentativa não pode duplicar efeito

Importação, operações e webhooks podem ser repetidos. Preserve a deduplicação
por organização, empresa e ambiente (prova: `platform/convex/imports.test.ts` ›
"idempotências distintas e workers concorrentes convergem para uma nota
lógica"), as chaves de idempotência por projeto e operação, o XML original e o
histórico de tentativas. Reenvio de webhook não vira outro efeito no receptor.
Timeout de transporte não prova falha: consulte e reconcilie antes de repetir
(prova: `platform/convex/operations.test.ts` › "falha transitória e ausência na
reconciliação nunca liberam nova execução").

### 3. Dinheiro e histórico fiscal exigem precisão

Valores fiscais são texto decimal exato, com os helpers de
`packages/fiscal-core` (prova: `freecorps/no-float-fiscal-values`). Documento
fiscal e auditoria guardam histórico sem apagar o original
([RETENTION.md](docs/plataforma/RETENTION.md)).

### 4. Pessoas, projetos e empresas têm escopos distintos

O papel do membro na organização define o que ele pode fazer; login sem
membership não concede acesso (prova: `platform/convex/access.test.ts` ›
"enforces operator, viewer and missing grant on the server"). API key pertence
a um projeto e exige escopo, ambiente e concessão ativa da empresa. Ela nunca
lê outra organização nem empresa fora da concessão, inclusive em download,
resposta deduplicada e webhook (prova: `platform/convex/restIsolation.test.ts`
› "keeps every REST route of an API key inside its project's company grants").
Reutilize os helpers de `platform/convex/lib/*Access.ts`. Cabeçalhos de proxy e
IP vêm só do Worker, nunca do chamador (prova: `apps/console/auth-proxy.test.ts`
› "overwrites forged forwarding headers and signs the actual edge IP, body,
method and origin").

### 5. Sandbox, homologação e produção são ambientes diferentes

O perfil hospedado é sandbox, com `FISCAL_ENV=disabled` e crons desligados,
mesmo num deployment `prod` do Convex. A produção fiscal só se abre por três
caminhos, cada um com variável própria no deployment e liberação própria da
empresa no console:

- **Captura de NF-e**, com `FNFE_CAPTURE_FISCAL=enabled`
  ([CAPTURE.md](docs/plataforma/CAPTURE.md#liberação-fiscal-no-site); prova:
  `platform/convex/environmentIsolation.test.ts` › "opens production for a
  released company only for the capture and its documents"). Inclui a Ciência
  da Operação pedida por uma pessoa, nota a nota, com
  `FNFE_MANIFEST_FISCAL=enabled`
  ([CAPTURE.md](docs/plataforma/CAPTURE.md#ciência-da-operação-590)).
- **Emissão NFS-e**, com `FNFE_ISSUANCE_FISCAL=enabled`
  ([ADR 0013](docs/adr/0013-emissao-fiscal-no-site.md); prova:
  `platform/convex/issuanceFiscal.test.ts` › "liberada, emite em produção;
  retirada, só cancela").
- **Captura de NFS-e**, com `FNFE_CAPTURE_NFSE_FISCAL=enabled`
  ([ADR 0018](docs/adr/0018-captura-nfse-no-site.md); prova:
  `platform/convex/capturesNfse.test.ts` › "só a empresa liberada consulta,
  pela rota, CNPJ e intervalo dela").

Nenhuma liberação nem variável abre ou fecha o caminho das outras (prova:
`platform/convex/nfseCaptureRelease.test.ts` › "ligar, retirar, bloquear e
cortar uma não liga nem retira as outras").

Transporte simulado prova o comportamento local; autorização real exige
evidência do fisco no ambiente certo. Certificados A1, senhas, CSC e chaves de
integração ficam no cofre ou no ambiente.

## Um recado do dono do projeto

Gosto de ideias ambiciosas, sistemas simples e software que parece óbvio.
Entenda a restrição real e escolha o menor modelo que torna o comportamento
correto previsível. Meça duas vezes, corte uma. Não amplie o escopo da tarefa
nem troque dependências de passagem. As instruções e o escopo do dev prevalecem
sobre convenções importadas.

Você trabalha na máquina do dev, muitas vezes de dentro do T3 Code: preserve
processos, servidores, setup do editor e alterações locais.

## Como você trabalha

### Coordenação de agentes

O agente principal coordena. Perguntas, ajustes triviais e documentação simples
você faz sozinho. Mudança de comportamento, tarefa divisível ou de risco segue
[orchestrate](.agents/skills/orchestrate/SKILL.md): revisão do plano antes de
implementar e revisão independente do resultado, quando a sessão permitir.
Respeite o modo pedido pelo dev e a skill já em uso, sem duplicar revisões. Se
a delegação falhar, informe a lacuna. Subagente executa só o encargo recebido,
sem delegar.

### Regras de trabalho

- **Idioma.** pt-BR do começo ao fim: respostas, relatórios, briefs e retornos
  de subagente, mesmo quando a skill ou a ferramenta está em inglês.
- **Edição.** Crie e altere arquivos com a ferramenta de edição; o shell fica
  para comandos.
- **Entrega parcial.** Quando um passo depende de pessoa (acesso, decisão do
  dev, painel externo), entregue o resto e liste o que falta, quem faz e onde.
  A issue inteira que depende de pessoa segue o
  [full-stop](.agents/skills/full-stop/SKILL.md#issue-que-depende-de-pessoa).
- **Mudança de CI.** Workflow alterado só está provado depois de rodar no
  próprio CI, no caminho de sucesso e no de falha, com o tempo do job contra o
  `timeout-minutes`
  ([ci-maintenance](.agents/skills/ci-maintenance/SKILL.md)).

## Glossário

- **Você** é o agente; **o dev** são os mantenedores da Freecorps.
- **Organização** é o cliente contratante; membros têm papéis `owner`, `admin`,
  `developer`, `operator` ou `viewer`. **Usuário** é quem opera o console.
- **Painel** é o nome que o usuário lê para o console; "console" fica no código
  e nos documentos internos.
- **Projeto** é a aplicação integradora, dona das API keys; **app consumidor**
  é o sistema que chama a API (na tela, "seu sistema"). **Empresa** é a pessoa
  jurídica administrada.
- **Documento fiscal** é o registro normalizado de uma NF-e ou NFS-e, com XML
  original, itens, eventos e histórico; **operação** é o trabalho assíncrono
  aceito; **outbox** é a fila persistida de webhooks.
- **DPS** é a declaração que a emissão NFS-e monta, assina e transmite;
  **homologação** é o teste do fisco (`producao-restrita` na NFS-e nacional).

## As três formas de se machucar

1. **Publicar no ambiente errado.** Push na `main` publica `platform/convex` e
   `apps/console` sem repetir o CI da PR. Leia
   [deploy-producao.md](docs/operacao/deploy-producao.md) antes de publicar ou
   alterar o CI, e confira o alvo antes de qualquer comando Convex que
   publique, altere variáveis ou escreva.
2. **Editar o que é gerado.** `platform/convex/_generated/` sai da ferramenta;
   `docs/v1.0/openapi.json`, `API-REFERENCE.md` e
   `packages/sdk/src/resources.ts` saem de `bun run contracts:generate`.
   Corrija na fonte.
3. **Corromper acentos no PowerShell.** `Get-Content | Set-Content` regrava em
   ANSI. Use a ferramenta de edição ou UTF-8 explícito; commit e PR com acentos
   vão por arquivo (`-F`, `--body-file`).

## Cubra todos os caminhos

O defeito mais comum aqui é a mudança que funciona no caminho testado e falta
nos outros. Antes de dar por pronto, percorra a lista e diga quais entradas se
aplicaram:

- **Entradas.** Console, REST, SDK, filas e execução agendada chegam ao mesmo
  domínio; a correção vale em cada uma.
- **Documentos.** NF-e 55 importada, NFS-e emitida e NFS-e ABRASF (só leitura)
  diferem em payload, eventos e arquivos.
- **Permissões.** Cada papel, login sem membership, chave revogada, sem escopo
  ou sem concessão e dado de outra organização, projeto ou empresa. Esconder
  botão é só UX.
- **Contratos.** Schema ou validator mudou: funções, serializers, telas,
  webhooks, SDK e exemplos (`bun run contracts:check` e `bun run sdk:prove`).
- **Desfechos.** Duplicidade, rejeição, timeout, reconciliação, retry, limite
  de uso e cancelamento; a tela mostra o estado persistido.
- **Volta.** Toda entrada tem saída e um jeito de vê-la: ativar e retirar a
  emissão, liberar e retirar a captura, revogar uma chave e criar outra. Uma
  porta só de ida é defeito.
- **Telas.** Carregamento, vazio, erro e dados, navegação, filtros e rota
  direta; visual em [DESIGN.md](DESIGN.md).
- **Docs.** Veja [Documentação](#documentação).

## Ambiente e worktrees

Instalação, versões e scripts estão no [README.md](README.md); `bun run help`
lista os scripts. Script novo entra em `scripts/lib/commands.mjs` (prova:
`scripts/repo/commands.test.ts` › "descreve cada script da raiz e só os que
existem"). Regras para agentes:

- **Worktree.** Leia [docs/worktrees.md](docs/worktrees.md) antes de criar,
  iniciar ou remover um e use `bun run worktree:*`. Crie a branch a partir de
  `origin/main`. `node_modules` nunca é compartilhado por junction ou symlink.
  Depois do merge, `bun run worktree:finish --no-sweep` no T3.
- **Dependências.** O T3 roda `bun run worktree install` ao criar o worktree
  e marca o checkout para limpeza ao encerrar a thread
  (prova: `scripts/repo/commands.test.ts` › "T3 chama install ao criar o worktree e settle ao encerrar a thread"). Enquanto a instalação ou um
  setup instalam, o `preinstall` recusa `bun install` e `vp install` manuais
  (prova: `scripts/worktree/worktree-readiness.test.ts` › "preinstall recusa
  instalação de fora durante install ou setup e deixa passar a marcada");
  aguarde. Para reinstalar num worktree, rode o mesmo comando.
- **Dev local.** `bun run dev` roda só em worktree, aguarda a instalação e
  prepara o Convex local na primeira vez. Código, testes e build não precisam
  dele.
- **Dados de teste.** Não há seed: contas nascem pelo `/signup` (código em
  `bun run worktree mail <e-mail>`) ou nos testes, com `tests/fixtures/`,
  `tests/helpers/` e `convex-test`. Fisco, webhooks e e-mail ficam simulados.
  Produção não alimenta banco de teste.
- **Windows.** Temporários vão por `$TEMP`; o Python não vê o `/tmp` do Git
  Bash.

## Credenciais e dados reais

O repositório é público: commit, branch, PR, issue, comentário, log e artefato
do CI ficam visíveis ao serem criados, e apagar não desfaz. O que um comando
imprime vai para o contexto e o provedor do modelo; mascarar com `sed` não
protege.

- **Não leia credencial.** `~/.convex/`, `.convex/`, `.env.local`,
  `deployment.env`, `*.dpapi`, `*.pfx` e `*.p12` só são lidos pela ferramenta
  que os consome (`bunx convex`, `gh`). O hook de `.claude/settings.json`
  recusa esses caminhos; script seu nunca imprime o valor.
- **Dado real fica fora do Git e da saída.** CNPJ, nome de cliente, chave de
  acesso completa, valores de nota e XML não entram em documento, teste,
  commit, PR ou issue; exemplo usa dado fictício com dígito válido. Ao ler
  produção, exporte para fora do repositório, imprima só contagens, hashes e
  sufixos e apague ao terminar
  ([EVIDENCE-STORAGE.md](docs/v1.0/EVIDENCE-STORAGE.md#evidência-restrita)).
- **Leia produção por consulta.** Para conferir uma empresa, rode
  `bunx convex run operatorSummary:companyFiscal '{"cnpj":"…"}'`. O backup da
  produção é o workflow de [backup](docs/operacao/backup.md); o hook recusa
  `convex export` da produção e `convex data` das tabelas com segredo.
- **Texto do GitHub passa por varredura.** Título e corpo de PR, issue,
  comentário e mensagem de commit vão para arquivo e passam por
  `node scripts/public-copy/scan-public-text.mjs <arquivos>`. O hook `pre-push`
  varre os commits; push recusado é achado a corrigir, sem `--no-verify` nem
  `VP_GIT_HOOKS=0`.
- **Se vazar, diga** ao dono no mesmo turno, com o que vazou e onde, e peça a
  revogação. Não reescreva o histórico por conta própria.

## Verificando

- Rode a menor prova do comportamento alterado; mudança de acesso cobre também
  o caso negado e o isolamento entre organizações, projetos e empresas. Camada,
  espera de trabalho assíncrono e prova de correção estão em
  [testes.md](docs/desenvolvimento/testes.md). Teste não usa relógio real nem
  polling (prova: `freecorps/no-wall-clock-in-tests`).
- Antes de todo push, `bun run check:changed`. Antes de concluir,
  `vp test run` sem cache; antes da PR, `bun run ci:local` ou
  `bun run ci:prove` (candidato limpo). Comandos e cache em
  [ci.md](docs/desenvolvimento/ci.md).
- O hook `pre-commit` recusa formatação e lint; corrija o achado, sem
  `--no-verify` nem `VP_GIT_HOOKS=0`.
- Mudança só de documentação pede revisão do diff, das referências e dos
  comandos.
- Aplique
  [principle-prove-it-works](.agents/skills/principle-prove-it-works/SKILL.md)
  e informe o que verificou e o que ficou sem prova.

## Pull requests

- Commit, push, PR e merge só dentro do escopo pedido, em branch própria.
- Título curto em pt-BR. O corpo começa pelo problema e explica o resultado e a
  validação, por `--body-file` e sem hard wrap.
- Um assunto por PR, com a documentação junto do código.
- A prova diz quais testes ficam; `Testes mantidos: nenhum` vale quando a
  prova está registrada ([testes.md](docs/desenvolvimento/testes.md#manter-o-teste-ou-descartar)).
- Mudança visual leva captura antes e depois; movimento ou tempo, um vídeo
  curto. Anexe à PR: mídia de revisão não entra no Git, e o diretório de
  evidência só aceita exceção listada (prova:
  `scripts/repo/evidence-media.test.ts` › "só versiona a mídia de evidência
  listada como exceção").
- O corpo termina com o modelo e o harness que fizeram a mudança.
- Em review, confira cada comentário no código atual, corrija os válidos e
  explique os falsos positivos.
- CI que não iniciou não é teste aprovado.

## Documentação

- Documente só o que um mantenedor erraria sem o texto: decisões e seus
  motivos, restrições entre componentes e armadilhas que o código não mostra.
  Se ler o código responde, não escreva. Não liste campos, constantes,
  timeouts nem passos do fluxo, nem resuma a PR num documento: o que pode
  divergir do código vai divergir. Motivo local vai num comentário curto junto
  do código.
- Mudou contrato, fluxo, operação ou configuração: corrija na mesma PR os
  documentos que citam o comportamento ou o valor antigo (procure com
  `git grep`). Reescreva o trecho afetado em vez de acrescentar outro relato.
- Plano de implementação, nota de pesquisa e rascunho de agente não entram no
  repositório: ficam fora do worktree, e o trabalho em andamento se acompanha
  na issue. A PR mergeada é o registro da implementação.
- Mudou o que existe ou seu limite: atualize
  [ACCEPTANCE.md](docs/v1.0/ACCEPTANCE.md).
- Código que contraria uma decisão de `docs/adr/` expõe a divergência, sem
  reescrever a decisão.
- Regra destes documentos de entrada cita a prova (`prova:` com teste ou regra
  de lint) ou se declara "convenção, sem verificação"; o teste
  `scripts/repo/docs-claims.test.ts` confere as provas.

## Onde fica o código

- `apps/console`: SPA React com Vite+ num Worker Cloudflare, que também serve
  `https://api.nfe.freecorps.com.br`. O Worker encaminha `/api/auth/*` e a REST
  às HTTP actions do Convex, com o IP assinado. Rotas escritas à mão em
  `src/routes.tsx`.
- `apps/docs`: site público de documentação (`/docs`).
- `platform/convex`: backend. Mutations persistem pedido e operação; filas
  processam importação, captura, exportação e webhooks; a REST entra por
  `http.ts`.
- `packages/*`: `fiscal-core` (decimais, datas, exibição), `fiscal-nfe`,
  `fiscal-nfse`, `contracts`, `sdk` e `convex-rate-limiter`.
- `tooling/oxlint-plugin-freecorps`: regras deste arquivo que viraram lint
  ([lint.md](docs/desenvolvimento/lint.md)).

Mapa completo em [ARQUITETURA.md](docs/ARQUITETURA.md#mapa-do-repositório);
índice de documentos em [docs/README.md](docs/README.md).

### Leia antes de mexer

| Área                         | Leia primeiro                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Backend Convex               | [arquitetura-backend.md](docs/plataforma/arquitetura-backend.md), `platform/convex/_generated/ai/guidelines.md`           |
| API REST e SDK               | [API-REFERENCE.md](docs/v1.0/API-REFERENCE.md), [SDK.md](docs/v1.0/SDK.md)                                                |
| Importação e documentos      | [IMPORTS.md](docs/plataforma/IMPORTS.md), [DOCUMENTS.md](docs/plataforma/DOCUMENTS.md)                                    |
| Captura de NF-e              | [CAPTURE.md](docs/plataforma/CAPTURE.md)                                                                                  |
| Emissão NFS-e e certificados | [ISSUANCE.md](docs/plataforma/ISSUANCE.md), [CERTIFICATES.md](docs/plataforma/CERTIFICATES.md)                            |
| Webhooks                     | [WEBHOOKS.md](docs/plataforma/WEBHOOKS.md)                                                                                |
| Cobrança e uso               | [BILLING.md](docs/plataforma/BILLING.md), [STRIPE.md](docs/plataforma/STRIPE.md), [USAGE.md](docs/plataforma/USAGE.md)    |
| Guarda e expurgo             | [RETENTION.md](docs/plataforma/RETENTION.md)                                                                              |
| Console e visual             | [frontend.md](docs/desenvolvimento/frontend.md), [DESIGN.md](DESIGN.md)                                                   |
| Testes, CI e lint            | [testes.md](docs/desenvolvimento/testes.md), [ci.md](docs/desenvolvimento/ci.md), [lint.md](docs/desenvolvimento/lint.md) |
| Deploy e operação            | [deploy-producao.md](docs/operacao/deploy-producao.md), [docs/operacao/](docs/operacao/)                                  |

## Convenções e gosto

Convenção, sem verificação, salvo onde o item cita a prova.

- Integrações nas bordas, regras fiscais em helpers testáveis.
- O console importa por caminhos relativos e pelos pacotes `@freecorps/*`;
  `platform/convex/` usa caminhos relativos.
- Console: TanStack Router, `convex/react` e Better Auth, com tokens em
  `apps/console/src/ui/tokens.css` e componentes em `apps/console/src/ui/`.
  Dados vivos vêm das assinaturas Convex, não de polling.
- Datas e dinheiro seguem `apps/console/src/lib/format.ts`; datas fiscais não
  mudam com o fuso do navegador. Decimal e data ISO exibidos vêm de
  `packages/fiscal-core/src/display.ts`, o mesmo do DANFE e do DANFSe.
- A UI mostra o que aconteceu e qual ação está disponível, sem sugerir sucesso
  antes de a operação ou o fisco responderem.
- Comentários explicam decisões junto do código. Supressão de lint e teste
  pulado dizem por quê (prova: `freecorps/require-suppression-reason`).
- Skills ficam em `.agents/skills/`. Antes de aplicar uma importada, veja
  [EXTERNAS.md](.agents/skills/EXTERNAS.md); exemplos de Next.js/RSC e SWR
  delas não definem a arquitetura daqui.
- Se uma regra daqui briga com a tarefa, diga isso claramente e peça o aval do
  dev antes de quebrá-la.

<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install --frozen-lockfile` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

<!-- `vp config` regrava o trecho entre os marcadores VITE PLUS a partir do
modelo do vite-plus, que usa `vp install` sem flag. Escolha só o AGENTS.md
como alvo: o CLAUDE.md apenas importa este arquivo. Depois de rodá-lo,
reaplique `--frozen-lockfile` no checklist: sem a flag, a instalação pode
regravar o `bun.lock`. -->

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`platform/convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data and take
precedence over imported Convex skill examples.

Convex agent skills for common tasks can be installed by running
`cd platform && bunx convex ai-files install`; the root has no Convex project,
so running it there would recreate `convex/_generated/ai/`. Inside `platform/`
it also creates `platform/AGENTS.md`, `platform/CLAUDE.md` and agent skills.

<!-- convex-ai-end -->
