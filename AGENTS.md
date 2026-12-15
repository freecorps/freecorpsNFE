# freecorpsNFE

freecorpsNFE é a infraestrutura fiscal da Freecorps para software brasileiro:
importa XML de NF-e modelo 55, preserva os originais e entrega documentos
normalizados pelo console, pela API REST e pelo SDK TypeScript. As NFS-e
ABRASF importadas até 02/11/2026 ficam só para leitura. Tudo que o usuário vê
é em português do Brasil. O console (`apps/console`, SPA React com Vite+ num
Worker Cloudflare, que também serve `https://api.nfe.freecorps.com.br`) fala
com `platform/convex`, com pacotes em `packages/*` e sessões Better Auth.
Índice em [docs/README.md](docs/README.md); contrato REST em
[API-REFERENCE.md](docs/v1.0/API-REFERENCE.md). **A emissão NFS-e tem
validade fiscal em produção** para a empresa que ativa a emissão real no
console; no sandbox o transporte é simulado e a nota sai sem validade fiscal
([ISSUANCE.md](docs/plataforma/ISSUANCE.md)).
O backoffice legado saiu na #345 e não é contrato da plataforma.

## O que o freecorpsNFE não pode perder

### 1. O servidor manda

Permissão, escopo de organização, projeto, empresa e ambiente, valores e
transições se validam no Convex. O cliente envia a intenção; o servidor carrega
o registro e confere quem pode agir. `organizationId`, `projectId`, `companyId`
e ids de documentos são seletores, nunca prova de acesso. Validação no
formulário é feedback; a proteção fica na função que lê ou escreve, com um
helper de acesso antes do primeiro toque em dado (prova:
[`freecorps/require-access-helper-in-convex-functions`](docs/desenvolvimento/lint.md#require-access-helper-in-convex-functions)).

### 2. Retentativa não pode duplicar efeito

Importação, operações e webhooks podem ser repetidos. Preserve a deduplicação
por organização, empresa e ambiente (prova: `platform/convex/imports.test.ts` ›
"idempotências distintas e workers concorrentes convergem para uma nota
lógica"), as chaves de idempotência por projeto e operação (prova:
`platform/convex/operations.test.ts` › "mesma chave em outro projeto da
organização reserva outra operação sem ampliar leitura"), o XML original e o
histórico de tentativas. Um reenvio de webhook não vira outro efeito no
receptor (prova: `platform/convex/webhooks.test.ts` › "retries a failed attempt
with the same event bytes and identity, verifiable by the receiver"). Timeout
de transporte não prova falha: consulte e reconcilie antes de repetir (prova:
`platform/convex/operations.test.ts` › "falha transitória e ausência na
reconciliação nunca liberam nova execução").

### 3. Dinheiro e histórico fiscal exigem precisão

Valores fiscais são texto decimal exato, com os helpers de
`packages/fiscal-core` (prova: `freecorps/no-float-fiscal-values`). Documento
fiscal e auditoria preservam histórico, sem apagar o original (prova:
`platform/convex/imports.test.ts` › "duas versões reais do processador
preservam original e resultado anterior";
[RETENTION.md](docs/plataforma/RETENTION.md)).

### 4. Pessoas, projetos e empresas têm escopos distintos

O papel de cada membro na organização define o que ele pode fazer; login sem
membership não concede acesso (prova: `platform/convex/access.test.ts` ›
"enforces operator, viewer and missing grant on the server"). API keys
pertencem a um projeto e exigem escopo, ambiente e concessão ativa da empresa
(prova: `platform/convex/keys.test.ts` › "separates scope and product
environment without enabling production fiscal access"; prova:
`platform/convex/keys.test.ts` › "current grant reductions apply to existing
keys, and empty or malformed permissions fail"). Reutilize os helpers dos
`platform/convex/lib/*Access.ts`, cada export classificado (prova:
`tooling/oxlint-plugin-freecorps/access-helpers.test.ts` › "classifica cada
função exportada dos lib/\*Access.ts como checagem ou utilitário"). Uma chave
não lê dados de outra organização nem de empresa fora da concessão, inclusive
em downloads, respostas deduplicadas e webhooks (prova:
`platform/convex/documents.test.ts` › "rejects foreign documents, versions and
artifacts without revealing their existence"; prova:
`platform/convex/publicSurface.test.ts` › "keeps every public function inside
the caller's organization and company grants"; prova:
`platform/convex/restIsolation.test.ts` › "keeps every REST route of an API
key inside its project's company grants"). Cabeçalhos de proxy e IP vêm
só do Worker, nunca do chamador (prova: `apps/console/auth-proxy.test.ts` ›
"overwrites forged forwarding headers and signs the actual edge IP, body,
method and origin").

### 5. Sandbox, homologação e produção são ambientes diferentes

O perfil hospedado é sandbox, com `FISCAL_ENV=disabled` e crons desligados; o
tipo `prod` do Convex não muda isso (prova:
`scripts/deploy/platform-release.test.ts` › "preserva HTTPS no release
autorizado e mantém o bootstrap sem envio externo"). O site só chega à
produção fiscal por dois caminhos, cada um liberado pela empresa no console:
a captura de NF-e, sob as condições de
[CAPTURE.md](docs/plataforma/CAPTURE.md) (prova:
`platform/convex/environmentIsolation.test.ts` › "opens production for a
released company only for the capture and its documents"), e a emissão
NFS-e, com a chave geral `FNFE_ISSUANCE_FISCAL=enabled`
([ADR 0013](docs/adr/0013-emissao-fiscal-no-site.md); prova:
`platform/convex/issuanceFiscal.test.ts` › "liberada, emite em produção;
retirada, só cancela"). Preserve os gates de
ambiente de cada fluxo. Transporte simulado prova o comportamento local;
autorização real exige evidência do fisco no ambiente correto. Certificados A1,
senhas, CSC e chaves de integração ficam no cofre ou no ambiente, fora de
código, logs e fixtures (prova: `scripts/public-copy/check-secrets.test.ts` ›
"detecta tokens de serviço e chaves privadas pelo padrão compartilhado").

## Um recado do dono do projeto

Gosto de ideias ambiciosas, sistemas simples e software que parece óbvio.
Entenda a restrição real e escolha o menor modelo que torna o comportamento
correto previsível. Meça duas vezes, corte uma. Não amplie o escopo da tarefa
nem troque dependências de passagem. Mudou contrato, fluxo ou operação,
atualize o documento na mesma PR. Código que contraria uma decisão de
`docs/adr/` expõe a divergência, sem reescrever a decisão. As instruções e o
escopo do dev prevalecem sobre convenções importadas. Você trabalha na máquina
do dev: preserve processos, servidores, setup do editor e alterações locais.

## Como você trabalha

### Coordenação de agentes

No freecorpsNFE, o agente principal coordena a tarefa. Trabalhe sozinho em
perguntas, ajustes triviais e documentação simples, ou quando o dev pedir
solo. Se você é subagente, execute só o encargo recebido, sem delegar.

Para mudanças de comportamento, tarefas divisíveis ou de risco, siga
[orchestrate](.agents/skills/orchestrate/SKILL.md). Delegue a revisão do
plano antes de implementar e a revisão independente do resultado conforme
a régua do projeto, quando a sessão permitir. Respeite o modo pedido pelo
dev e o fluxo de uma skill já em uso, sem duplicar revisões nem ampliar o
escopo. Se a delegação falhar, informe a lacuna.

### Regras de trabalho

- **Idioma.** Escreva em pt-BR do começo ao fim da tarefa: respostas,
  relatórios, briefs e retornos de subagente, mesmo quando a skill ou a
  ferramenta está em inglês.
- **Edição.** Crie e altere arquivos com a ferramenta de edição. Conteúdo com
  aspas, crases ou `$` quebra no escape de heredoc e `echo`; o shell fica para
  comandos.
- **Mudança de CI.** Workflow do GitHub Actions alterado só está provado depois
  de rodar no próprio CI, no caminho de sucesso e no de falha, com o tempo do
  job contra o `timeout-minutes`. Use um commit descartável na branch quando o
  caminho de falha não ocorre sozinho, e reverta-o antes do merge
  ([ci-maintenance](.agents/skills/ci-maintenance/SKILL.md)).
- **Entrega parcial.** Quando um passo depende de pessoa (acesso que você não
  tem, decisão do dev, painel externo), entregue o que não depende dela e
  liste o resto: o que falta, quem faz e onde. A issue inteira que depende de
  pessoa segue o [full-stop](.agents/skills/full-stop/SKILL.md#issue-que-depende-de-pessoa).
- **Configuração e documentação.** Mudança de configuração, inclusive a pedida
  depois do merge, sai na mesma PR que corrige os documentos que citam o valor
  antigo; procure-o com `git grep` antes do commit.

## Glossário

- **Você** é o agente; **o dev** são os mantenedores da Freecorps.
- **Organização** é o cliente contratante; membros têm papéis `owner`, `admin`,
  `developer`, `operator` ou `viewer`. **Usuário** é quem opera o console.
- **Painel** é o nome que o usuário lê para o console, como em
  [/docs/conceitos](apps/docs/content/docs/conceitos.mdx); "console" fica no
  código e nos documentos internos.
- **Projeto** é a aplicação integradora, dona das API keys; **app consumidor**
  é o sistema que chama a API (na tela, "seu sistema"). **Empresa** é a pessoa jurídica administrada.
- **Documento fiscal** é o registro normalizado de uma NF-e ou NFS-e, com XML
  original, itens, eventos e histórico; **operação** é o trabalho assíncrono
  aceito; **outbox** é a fila persistida de webhooks.
- **DPS** é a declaração que a emissão NFS-e monta, assina e transmite;
  **homologação** é o teste do fisco (`producao-restrita` na NFS-e nacional).

## As três formas de se machucar

1. **Publicar no ambiente errado.** Leia
   [deploy-producao.md](docs/operacao/deploy-producao.md) antes de publicar ou
   alterar o CI. Push na `main` publica `platform/convex` e `apps/console` sem
   repetir o CI da PR; `validation:console:deploy` atende só à validação.
   Confira o alvo antes de qualquer comando Convex que publique, altere
   variáveis ou escreva.
2. **Editar o que é gerado.** `platform/convex/_generated/` sai da ferramenta;
   `docs/v1.0/openapi.json`, `API-REFERENCE.md` e
   `packages/sdk/src/resources.ts` saem de `bun run contracts:generate` (prova:
   `scripts/contracts/contract-drift.test.ts` › "rejects a hand-edited or
   missing derived file while the contract is unchanged"). Corrija na fonte. As
   rotas do console são escritas à mão em `apps/console/src/routes.tsx`.
3. **Corromper acentos no PowerShell.** Use a ferramenta de edição ou UTF-8
   explícito; `Get-Content | Set-Content` regrava em ANSI. Commit e PR com
   acentos vão por arquivo (`-F`, `--body-file`).

## Cubra todos os caminhos

- **Entradas.** Console, REST, SDK, filas e execução agendada chegam ao mesmo
  domínio; a correção vale em cada uma.
- **Documentos.** NF-e 55 importada, NFS-e emitida e NFS-e ABRASF (só leitura)
  diferem em payload, eventos e arquivos.
- **Permissões.** Cada papel, login sem membership, papel insuficiente, chave
  revogada, sem escopo ou sem concessão e dado de outra organização, projeto ou
  empresa. Esconder botão é só UX.
- **Contratos.** Schema ou validator mudou: funções, serializers, telas,
  webhooks, SDK e exemplos (`bun run contracts:check` e `bun run sdk:prove`).
- **Desfechos.** Duplicidade, rejeição, timeout, reconciliação, retry, limite
  de uso e cancelamento; a tela mostra o estado persistido.
- **Telas.** Carregamento, vazio, erro e dados, navegação, filtros e rota
  direta; visual em [DESIGN.md](DESIGN.md).
- **Docs.** Mudou o que existe ou seu limite, atualize
  [ACCEPTANCE.md](docs/v1.0/ACCEPTANCE.md).

## Ambiente e worktrees

Bun na versão de `package.json` e Vite+; `vp install --frozen-lockfile` instala
([README.md](README.md)). `bun run help` lista os scripts com aplicação e
ambiente; script novo, com atalho ou rodado pelo caminho, entra em
`scripts/lib/commands.mjs` (prova: `scripts/repo/commands.test.ts` › "descreve
cada script da raiz e só os que existem"; prova: `scripts/repo/commands.test.ts`
› "todo ponto de entrada de scripts/ tem chamador ou entra nos roteiros").
`bun run dev` roda só em worktree, com Convex local e console (prova:
`scripts/repo/commands.test.ts` › "no checkout principal, dev recusa e aponta o
worktree"); `vp dev` pula esse roteador. No Windows, passe temporários por
`$TEMP` (o Python não vê o `/tmp` do Git Bash). Em worktree, crie a branch a
partir de `origin/main`; `git switch main` falha.

Leia [docs/worktrees.md](docs/worktrees.md) antes de criar, iniciar ou remover
um worktree. Use `bun run worktree` e seus atalhos `worktree:*`; nunca
compartilhe `node_modules` por junction ou symlink. Leitura e revisão usam o
checkout disponível. Código, testes e build não exigem o Convex local, que só
`bun run dev`, sync e e2e pedem. Depois do merge, rode
`bun run worktree:finish` (no T3, acrescente `--no-sweep` para preservar os
demais checkouts). O T3 cria o checkout sem setup. O primeiro `bun run dev`
prepara o ambiente local. Credenciais fiscais e externas ficam fora dos
ambientes descartáveis.

Não há seed: contas e dados sintéticos nascem pelo cadastro em `/signup`
(código em `bun run worktree mail <e-mail>`) ou nos testes, com
`tests/fixtures/`, `tests/helpers/` e `convex-test`. Fisco, webhooks e e-mail
ficam simulados nos testes locais. Produção não alimenta banco de teste.

## Credenciais e dados reais

O repositório é público: commits, branches, PRs, issues, comentários, logs e
artefatos do CI ficam visíveis ao serem criados, e apagar não desfaz. O que um
comando imprime vai para o contexto, o histórico e o provedor do modelo;
mascarar com `sed` não protege.

- **Não leia credencial.** Não abra, liste nem filtre `~/.convex/` (nem o
  `.convex/` local), `.env.local`, `deployment.env`, `*.dpapi`, `*.pfx` ou
  `*.p12`. Use a ferramenta que os consome (`bunx convex`, `gh`) e veja se pede
  login. O hook de `.claude/settings.json` recusa esses caminhos, mas não um
  script que leia o arquivo: script nunca imprime o valor.
- **Dado real fica fora do Git e da saída.** Ao ler produção, exporte para fora
  do repositório, imprima só contagens, hashes e sufixos e apague ao terminar.
  CNPJ, nome de cliente, chave de acesso completa, valores de nota e XML não
  entram em documentos, testes, commits, PRs ou issues; exemplo usa dado
  fictício com dígito válido. Workflows e scripts seguem a regra no log e no
  artefato; evidência restrita segue
  [EVIDENCE-STORAGE.md](docs/v1.0/EVIDENCE-STORAGE.md#evidência-restrita).
- **Leia produção por consulta, não por tabela.** Para conferir uma empresa
  (liberação, A1, perfil NFS-e, numeração), rode
  `bunx convex run operatorSummary:companyFiscal '{"cnpj":"…"}'` (ou
  `companyId`): devolve códigos, estados e sufixos. Não rode `convex data` de
  tabela inteira da produção quando uma consulta resolve. O hook recusa
  `convex data` das tabelas com segredo (`certificates`, `apiKeys`,
  `webhookEndpoints` e as demais de `.claude/hooks/guard-credentials.mjs`,
  inclusive `session` e `account` do componente `betterAuth`) e `convex
  export` da produção; o backup da produção é o workflow de
  [backup](docs/operacao/backup.md). Script sobre dado real trata o erro sem
  ecoar a entrada: um erro de parse não tratado no `node` imprime o registro
  que falhou.
- **O hook `pre-push`** (`.vite-hooks/pre-push`) varre cada commit com as regras
  do `Public scan`, check obrigatório que repete a varredura na PR
  ([ci.md](docs/desenvolvimento/ci.md#varredura-pública); prova:
  `scripts/public-copy/pre-push.test.ts` › "varre cada commit enviado uma vez e
  ignora remoções"). Push recusado é achado a corrigir; não use `--no-verify`
  nem `VP_GIT_HOOKS=0`.
- **Texto do GitHub não passa por varredura.** Título e corpo de PR, issue,
  comentário e mensagem de commit vão para arquivo, passam por
  `node scripts/public-copy/scan-public-text.mjs <arquivos>` e são relidos.
- **Se vazar, diga** ao dono no mesmo turno, com o que vazou e onde, e peça a
  revogação. Não reescreva o histórico por conta própria.

## Verificando

- Rode a menor prova do comportamento alterado; mudança de acesso cobre também
  o caso negado e o isolamento entre organizações, projetos e empresas. O que
  testar, em que camada, como provar uma correção e como esperar trabalho
  assíncrono estão em [testes.md](docs/desenvolvimento/testes.md).
- Cada teste fica ao lado do módulo (convenção, sem verificação), num projeto do
  Vitest por área (prova: `tests/ci.testProjects.test.ts` › "assigns every test
  file to exactly one project and one report suite"); comandos, cache e montagem
  da integração estão em [ci.md#testes](docs/desenvolvimento/ci.md#testes).
  Teste não usa relógio real nem polling (prova:
  `freecorps/no-wall-clock-in-tests`).
- O hook `pre-commit` recusa o commit com arquivo staged mal formatado ou com
  erro ou aviso de lint ([detalhes](docs/desenvolvimento/ci.md#hook-pre-commit);
  convenção, sem verificação); corrija o achado, sem `--no-verify` nem
  `VP_GIT_HOOKS=0`.
- Antes de todo push, `bun run check:changed`
  ([detalhes](docs/desenvolvimento/ci.md#conferir-só-o-que-mudou)).
- Antes de concluir, `vp test run` sem cache e, antes da PR, `bun run ci:local`
  (aceita alterações locais) ou `bun run ci:prove` (candidato limpo, sem cache;
  não faça commit só para rodá-lo). `vp check`, `bun run platform:check` e
  `bun run build` conferem formatação, lint, tipos e compilação. Mudança só de documentação pede revisão do diff,
  das referências e dos comandos.
- Aplique [principle-prove-it-works](.agents/skills/principle-prove-it-works/SKILL.md)
  e informe o que verificou e o que ficou sem prova.

## Pull requests

- Commit, push, PR e merge seguem o escopo pedido, em branch própria.
- Título curto em pt-BR; o corpo começa pelo problema e explica o resultado e a
  validação, por `--body-file` e sem hard wrap (os Markdown versionados
  mantêm as quebras normais).
- Um assunto por PR, com a documentação junto do código; mudança visual leva
  evidência.
- Em review, leia todos os comentários inline, confira cada achado no código
  atual, corrija os válidos e explique os falsos positivos; publicar
  comentários depende do escopo autorizado.
- CI que não iniciou não é teste aprovado; bloqueio de runner ou orçamento se
  registra à parte ([ci.md](docs/desenvolvimento/ci.md)).

## Como funciona

O console assina queries do Convex e chama mutations com Better Auth; o Worker
encaminha `/api/auth/*`. Apps consumidores chamam a REST com API key pelo
Worker, que repassa às HTTP actions de `platform/convex/http.ts` com o IP
assinado. Mutations persistem pedido e operação; filas processam importação,
captura, exportação e webhooks. O mapa de pastas está em
[ARQUITETURA.md](docs/ARQUITETURA.md#mapa-do-repositório).

## Convenções e gosto

Convenção, sem verificação, salvo onde o item cita a prova.

- O console importa por caminhos relativos e pelos pacotes `@freecorps/*`;
  `platform/convex/` usa caminhos relativos.
- Reutilize os tipos gerados pelo Convex e estreite valores desconhecidos;
  evite `any`.
- Console: TanStack Router, `convex/react` e Better Auth, com tokens em
  `apps/console/src/ui/tokens.css` e componentes em `apps/console/src/ui/`
  ([frontend.md](docs/desenvolvimento/frontend.md)). Dados vivos vêm das
  assinaturas Convex, não de polling.
- Datas e dinheiro seguem `apps/console/src/lib/format.ts`; datas fiscais não mudam
  com o fuso do navegador. Decimal e data ISO exibidos vêm de
  `packages/fiscal-core/src/display.ts`, o mesmo do DANFE e do DANFSe.
- Integrações nas bordas, regras fiscais em helpers testáveis; comentários
  explicam decisões junto do código.
- Supressão de lint e teste pulado dizem por quê (prova:
  `freecorps/require-suppression-reason`).
- A UI mostra o que aconteceu e qual ação está disponível, sem sugerir sucesso
  antes de a operação ou o fisco responderem.
- Skills ficam em `.agents/skills/`: consulte
  [.agents/README.md](.agents/README.md) e
  [EXTERNAS.md](.agents/skills/EXTERNAS.md) antes de aplicar convenções
  importadas e carregue só a relevante. Exemplos de Next.js/RSC e SWR delas não
  definem a arquitetura daqui.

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

As guidelines ficam em `platform/convex/_generated/ai/`, o único projeto Convex
do repositório; `ai-files.state.json` registra a versão instalada.
