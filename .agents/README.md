# Skills do projeto

O fluxo de worktrees de outro projeto do mantenedor, o projeto de origem, também foi adaptado ao projeto, com ferramentas
próprias em `scripts/lib/worktree/`. Consulte [worktrees](../docs/worktrees.md)
para setup, isolamento do Convex, crons e limpeza. Essa importação é separada
do catálogo de skills abaixo.

Foram trazidas 66 das 69 skills de `.agents/skills` do projeto de origem.
A seleção inclui qualquer skill com utilidade direta ou indireta para o
freecorpsNFE: backend, operação, integrações, design web e trabalho de engenharia.

Depois foram adicionadas cinco skills de `mattpocock/skills`: `retro`,
`code-review`, `codebase-design`, `to-spec` e `to-tickets`, totalizando 71.
As orientações de `pr` foram incorporadas ao `file-pr` existente. Em 09/10,
16 skills de design, animação e mobile entraram pelo instalador, levando o
catálogo a 87. Em 20/10/2026, três skills adaptadas do Effect incluído no T3 Code elevaram
o total a 90: `dependency-maintenance`, `ci-maintenance` e
`performance-analysis`. A origem e as alterações nas skills existentes estão
registradas em [EXTERNAS.md](skills/EXTERNAS.md#importação-do-t3-code-em-20102026),
e os autores de cada origem, nos [créditos](skills/EXTERNAS.md#créditos).

Na mesma data, a seleção do pstack acrescentou
`principle-test-behavior-not-implementation`, `typescript-best-practices` e
`technical-writing`, levando o catálogo a 93. Também aprimorou as skills de
medição, diagnóstico, registro de decisões e escrita existentes. Consulte
[essa importação](skills/EXTERNAS.md#importação-do-pstack-em-20102026).

Em 26/10/2026, `manager` veio do Brigade, também da Freecorps, e levou o
catálogo a 94. Ela conduz um objetivo até PRs revisadas e mergeadas,
delegando implementação e revisão. Consulte
[essa importação](skills/EXTERNAS.md#importação-do-brigade-em-26102026).

Em 27/10/2026, quatro frentes do `cursor/plugins` acrescentaram seis skills:
criação e manutenção de roteiros de verificação, idempotência, CLIs para
agentes e verificação formal com diagramas de estados. O catálogo passa a
100 skills. Revisão de código, análise de impacto, prova de comportamento e
preparação de PR também receberam trechos adaptados. Consulte
[origem e limites](skills/EXTERNAS.md#importação-do-cursor-plugins-em-27102026).

Em 03/11/2026, `file-issue` entrou como skill local, irmã de `file-pr`, e
levou o catálogo a 101. Ela decide se o relato pode ser público, busca
duplicatas, segue os formulários de `.github/ISSUE_TEMPLATE/` e varre título
e corpo com `scripts/public-copy/scan-public-text.mjs` antes de publicar.

Em 04/11/2026, seis skills locais levaram o catálogo a 107. `full-stop` leva
uma mudança até a PR pronta para merge e para; `full-send`, só por invocação
do dev, vai até o merge e confere o deploy. Os nomes vêm de skills citadas no
T3 Code que não estão no repositório público, e o conteúdo foi escrito aqui.
`fiscal-review`, `test-and-verify`, `ui-review` e `council` cobrem as regras
fiscais do projeto, o bloco de verificação, a revisão da interface rodando e
as decisões arquiteturais caras de reverter. O padrão de interface de
`manager` passou a viver em `ui-review`. Consulte
[essa criação](skills/EXTERNAS.md#skills-locais-de-04112026).

Em 08/12/2026, uma revisão contra as origens levou o catálogo de 108 (com
`verify-console`) a 113. As 14 skills de Emil Kowalski foram atualizadas e
cinco novas entraram: `learn-taste`, `fix-layout-shift`, `remove-animations`,
`choreograph` e `animation-performance`. O taste-skill foi reorganizado na
origem: as seis skills de estilo clássicas passaram a só por invocação, as de
geração de imagem mudaram de repositório, e `redesign-existing-projects` e
`full-output-enforcement` saíram. Do pstack vieram
`principle-experience-first` e `principle-exhaust-the-design-space`, e as
skills de engenharia de pstack e de Matt Pocock receberam as mudanças das
origens que servem aqui. Consulte
[essa sincronização](skills/EXTERNAS.md#sincronização-de-skills-em-08122026).

Em 09/12/2026, quatro skills que disputavam o mesmo pedido saíram e o
catálogo ficou com 109: `grill-me`, só um atalho para `grilling`, e
`design-taste-frontend-v1`, `gpt-taste` e `stitch-design-taste`, variantes
de `design-taste-frontend` ou geradoras de um `DESIGN.md` que o projeto já
tem. As vizinhas dizem a fronteira na descrição: `design-taste-frontend`
infere a direção do pedido e os três estilos clássicos impõem uma estética
chamada pelo nome; `full-stop` para antes do merge e `full-send`, só por
invocação do dev, vai até o deploy. Consulte
[essa remoção](skills/EXTERNAS.md#remoção-de-skills-sobrepostas-em-09122026).

Em 15/12/2026, a inclusão de [orchestrate](skills/orchestrate/SKILL.md)
levou o catálogo a 110 skills.

Em 17/12/2026, [verify-operations-formal](skills/verify-operations-formal/SKILL.md)
levou o catálogo a 111. É o roteiro gerado por `create-formal-verification-skill`
para o ciclo da operação: um modelo TLA+ verificado com TLC, as configurações
de quebra e o vínculo com as funções do protocolo (#840).

Em 17/12/2026, as skills de entrega foram redefinidas a partir do
[tstack](https://github.com/t3dotgg/tstack), de Theo Browne: `full-send`,
`full-stop`, `council`, `file-pr` e `babysit-pr` seguem a estrutura de lá,
adaptadas ao projeto, e cinco novas levaram o catálogo a 116: `sol-loop`,
`takeover`, `modernize`, `ketchup` (o `catch-up` de lá) e
`leaving-pr-comments`. O `full-send`
deixou de perguntar o modo de revisão: a régua do `full-stop` escolhe entre a
leitura própria e o `sol-loop`. Consulte
[essa redefinição](skills/EXTERNAS.md#redefinição-pelo-tstack-em-17122026).

Na mesma data saíram 17 skills que quase não foram usadas nas sessões do
projeto, levando o catálogo a 99. Consulte
[essa remoção](skills/EXTERNAS.md#remoção-por-pouco-uso-em-17122026).

Em 21/12/2026, as 13 skills de Emil Kowalski que ficaram no catálogo foram
atualizadas para a revisão atual da origem, sem skill nova. Consulte
[essa atualização](skills/EXTERNAS.md#atualização-das-skills-de-emil-kowalski-em-21122026).

Os diretórios vindos do projeto de origem preservam seu conteúdo e arquivos de apoio,
salvo as adaptações documentadas; as importações seguintes seguem o fluxo local.
Consulte [origem e adaptações](skills/EXTERNAS.md) antes de aplicar as convenções
importadas. O `skills-lock.json` na raiz registra as 51 skills instaladas
pelo instalador `skills`; a procedência das demais está documentada.

Para revisão, use `code-review`; para discutir interfaces, `codebase-design`.
`retro`, `to-spec` e `to-tickets` preservam a invocação explícita da origem.
Specs e tickets podem ficar locais, sem configurar outro tracker. Consulte o
[fluxo de engenharia](skills/EXTERNAS.md#fluxo-das-skills-de-engenharia).

Para entender o código, `how` rastreia o comportamento e `why` investiga a
motivação histórica. Ambas começam diretamente e ampliam a investigação por
lacunas concretas. `code-review` mantém dois eixos com passagens diretas ou
delegação quando útil e permitida. `file-pr` usa as convenções conhecidas e
pergunta apenas por decisões ainda abertas. Consulte a
[adaptação local do workflow](skills/EXTERNAS.md#adaptação-local-do-workflow-em-21102026).

O Claude Code só encontra skills em `.claude/skills/<nome>/SKILL.md`. Por isso,
`.claude/skills` é um symlink versionado para `../.agents/skills`, como no
T3 Code, e as skills existem num lugar só. No Windows o checkout precisa de
`core.symlinks=true` e do Modo de desenvolvedor (ou de um terminal de
administrador); sem isso o Git grava `.claude/skills` como um arquivo de uma
linha e o Claude Code deixa de ver as skills. Depois de `skills add`
ou `skills update`, confira no `git status` que `.claude/skills` continua
sendo o symlink, e não uma pasta com junctions; o teste
`scripts/repo/claude-skills.test.ts` reprova a troca. As versões atuais do instalador também regravam o
`skills-lock.json` inteiro, com hashes recalculados para todas as entradas.
Mantenha só as entradas das skills instaladas ou atualizadas e confira o diff
do lock antes do commit.

## Coordenação no freecorpsNFE

O [AGENTS.md](../AGENTS.md#coordenação-de-agentes) orienta a escolha
automática. O [CLAUDE.md](../CLAUDE.md) só importa o AGENTS.md, então o
Claude lê a mesma instrução.
Para escolher o modo, peça “faça sozinho”, “trabalhe em par”, “divida em
equipe” ou “use revisão crítica”. [orchestrate](skills/orchestrate/SKILL.md)
concentra essas opções. Os atalhos existentes de conselho e arena continuam
disponíveis por invocação explícita.

Com `/full-send #123` ou `/full-stop #123`, o agente lê a issue e segue sem
perguntar o modo e sem chamar revisor: a revisão é a do bot de review da PR.
No `manager` e no `orchestrate`, a [régua](skills/orchestrate/SKILL.md#régua-de-revisão)
decide entre a leitura própria e o [sol-loop](skills/sol-loop/SKILL.md). O
[conselho](skills/council/SKILL.md) fica para quando o dev o chama.

Para conferir em um checkout que já contém a mudança, abra uma conversa
nova por provedor e peça apenas a classificação dos casos abaixo. Compare
com a tabela sem fornecer as respostas ao agente.

| Caso | Resultado esperado |
| --- | --- |
| Corrigir uma palavra no README | Solo |
| Reiniciar a paginação do Painel ao filtrar | Par |
| Alterar a idempotência da emissão | Crítico |
| Adicionar um botão no Painel e um iterador independente no SDK | Equipe |
| Corrigir uma mensagem visível sem delegar | Solo |

Para testar a delegação, peça uma segunda opinião sobre um plano sintético
com outro provedor. Verifique o modelo executado e o parecer na atividade
do T3. Repita no sentido inverso. Uma classificação correta só comprova a
escolha do modo. Se o provedor recusar, confira que o coordenador registra
a lacuna sem declarar aprovação.

## Exclusões

| Skill | Motivo |
| --- | --- |
| `convex-agent` | Implementa agentes de IA e RAG dentro do produto; este serviço fiscal não tem essa funcionalidade. |
| `convex-improve-convex-plugin` | Envia transcrições da sessão para aprimorar o plugin do Convex, uma atividade externa ao desenvolvimento deste produto. |

`imagegen-frontend-mobile` foi excluída na importação inicial, mas foi
adicionada posteriormente e consta no catálogo atual.

As skills de design e integrações foram mantidas mesmo quando o uso é ocasional.
A seleção não exige instalar novos serviços ou alterar a arquitetura atual.
As skills são carregadas conforme a tarefa; o catálogo inteiro não é uma
sequência obrigatória de trabalho.

## Convex: desenvolvimento e operação — 32 skills

- [convex](skills/convex/SKILL.md)
- [convex-add](skills/convex-add/SKILL.md)
- [convex-advisor](skills/convex-advisor/SKILL.md)
- [convex-auth](skills/convex-auth/SKILL.md)
- [convex-authz](skills/convex-authz/SKILL.md)
- [convex-backup](skills/convex-backup/SKILL.md)
- [convex-billing](skills/convex-billing/SKILL.md)
- [convex-cost](skills/convex-cost/SKILL.md)
- [convex-create-component](skills/convex-create-component/SKILL.md)
- [convex-crons](skills/convex-crons/SKILL.md)
- [convex-deploy-guard](skills/convex-deploy-guard/SKILL.md)
- [convex-docs](skills/convex-docs/SKILL.md)
- [convex-domains](skills/convex-domains/SKILL.md)
- [convex-env](skills/convex-env/SKILL.md)
- [convex-expert](skills/convex-expert/SKILL.md)
- [convex-explain-app](skills/convex-explain-app/SKILL.md)
- [convex-launch-readiness](skills/convex-launch-readiness/SKILL.md)
- [convex-migrate](skills/convex-migrate/SKILL.md)
- [convex-migrate-rehearse](skills/convex-migrate-rehearse/SKILL.md)
- [convex-migration-helper](skills/convex-migration-helper/SKILL.md)
- [convex-monitor](skills/convex-monitor/SKILL.md)
- [convex-optimize](skills/convex-optimize/SKILL.md)
- [convex-performance-audit](skills/convex-performance-audit/SKILL.md)
- [convex-quickstart](skills/convex-quickstart/SKILL.md)
- [convex-reviewer](skills/convex-reviewer/SKILL.md)
- [convex-seed](skills/convex-seed/SKILL.md)
- [convex-self-heal](skills/convex-self-heal/SKILL.md)
- [convex-sentinel](skills/convex-sentinel/SKILL.md)
- [convex-setup-auth](skills/convex-setup-auth/SKILL.md)
- [convex-suggest](skills/convex-suggest/SKILL.md)
- [convex-test](skills/convex-test/SKILL.md)
- [convex-verify](skills/convex-verify/SKILL.md)

## Frontend e design web — 4 skills

- [brandkit](skills/brandkit/SKILL.md)
- [design-taste-frontend](skills/design-taste-frontend/SKILL.md)
- [imagegen-frontend-web](skills/imagegen-frontend-web/SKILL.md)
- [vercel-react-best-practices](skills/vercel-react-best-practices/SKILL.md)

## Estilos clássicos do taste-skill, só por invocação — 1 skill

Impõe uma estética própria, que pode brigar com o
[DESIGN.md](../DESIGN.md). O agente não a escolhe sozinho; chame pelo nome
quando quiser explorar essa direção. Para a direção inferida do pedido, use
`design-taste-frontend`.

- [industrial-brutalist-ui](skills/industrial-brutalist-ui/SKILL.md)

## Adições de interface, movimento e clientes — 15 skills

- [animate-expo](skills/animate-expo/SKILL.md)
- [animation-vocabulary](skills/animation-vocabulary/SKILL.md)
- [ask-sonner](skills/ask-sonner/SKILL.md)
- [choreograph](skills/choreograph/SKILL.md)
- [emil-design-eng](skills/emil-design-eng/SKILL.md)
- [find-animation-opportunities](skills/find-animation-opportunities/SKILL.md)
- [imagegen-frontend-mobile](skills/imagegen-frontend-mobile/SKILL.md)
- [improve-animations](skills/improve-animations/SKILL.md)
- [learn-taste](skills/learn-taste/SKILL.md)
- [pick-ui-library](skills/pick-ui-library/SKILL.md)
- [prototype](skills/prototype/SKILL.md)
- [remove-animations](skills/remove-animations/SKILL.md)
- [review-animations](skills/review-animations/SKILL.md)
- [ui-review](skills/ui-review/SKILL.md)
- [write-swift](skills/write-swift/SKILL.md)

## Diagnóstico, planejamento, escrita e PRs — 47 skills

- [arena](skills/arena/SKILL.md)
- [babysit-pr](skills/babysit-pr/SKILL.md)
- [blast-radius](skills/blast-radius/SKILL.md)
- [ci-maintenance](skills/ci-maintenance/SKILL.md)
- [cli-for-agents](skills/cli-for-agents/SKILL.md)
- [code-review](skills/code-review/SKILL.md)
- [codebase-design](skills/codebase-design/SKILL.md)
- [council](skills/council/SKILL.md)
- [create-formal-verification-skill](skills/create-formal-verification-skill/SKILL.md)
- [dependency-maintenance](skills/dependency-maintenance/SKILL.md)
- [diagnosing-bugs](skills/diagnosing-bugs/SKILL.md)
- [domain-modeling](skills/domain-modeling/SKILL.md)
- [file-issue](skills/file-issue/SKILL.md)
- [file-pr](skills/file-pr/SKILL.md)
- [fiscal-review](skills/fiscal-review/SKILL.md)
- [full-send](skills/full-send/SKILL.md)
- [full-stop](skills/full-stop/SKILL.md)
- [how](skills/how/SKILL.md)
- [ketchup](skills/ketchup/SKILL.md)
- [leaving-pr-comments](skills/leaving-pr-comments/SKILL.md)
- [maintain-verification-skill](skills/maintain-verification-skill/SKILL.md)
- [manager](skills/manager/SKILL.md)
- [modernize](skills/modernize/SKILL.md)
- [orchestrate](skills/orchestrate/SKILL.md)
- [performance-analysis](skills/performance-analysis/SKILL.md)
- [principle-encode-lessons-in-structure](skills/principle-encode-lessons-in-structure/SKILL.md)
- [principle-make-operations-idempotent](skills/principle-make-operations-idempotent/SKILL.md)
- [principle-prove-it-works](skills/principle-prove-it-works/SKILL.md)
- [principle-redesign-from-first-principles](skills/principle-redesign-from-first-principles/SKILL.md)
- [principle-separate-before-serializing-shared-state](skills/principle-separate-before-serializing-shared-state/SKILL.md)
- [principle-test-behavior-not-implementation](skills/principle-test-behavior-not-implementation/SKILL.md)
- [retro](skills/retro/SKILL.md)
- [show-me-your-work](skills/show-me-your-work/SKILL.md)
- [sol-loop](skills/sol-loop/SKILL.md)
- [statechart](skills/statechart/SKILL.md)
- [takeover](skills/takeover/SKILL.md)
- [technical-writing](skills/technical-writing/SKILL.md)
- [test-and-verify](skills/test-and-verify/SKILL.md)
- [to-tickets](skills/to-tickets/SKILL.md)
- [triage](skills/triage/SKILL.md)
- [typescript-best-practices](skills/typescript-best-practices/SKILL.md)
- [unslop](skills/unslop/SKILL.md)
- [verify-console](skills/verify-console/SKILL.md)
- [verify-operations-formal](skills/verify-operations-formal/SKILL.md)
- [why](skills/why/SKILL.md)
- [wizard](skills/wizard/SKILL.md)
- [writing-for-agents](skills/writing-for-agents/SKILL.md)
