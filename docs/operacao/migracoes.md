# Migrações de dados

Uma mudança de schema que estreita um campo segue três fases: o schema
aceita o formato velho e o novo, uma migração regrava as linhas e só depois o
schema perde o formato velho. O push recusa o schema estreito enquanto houver
uma linha fora dele, então a migração precisa terminar em cada deployment com
dados antes da PR que estreita.

As migrações ficam em `platform/convex/migrations.ts`, que só existe enquanto
há uma pendente (a PR que precisa dele o cria, com
`new Migrations(components.migrations, { schema })`), e rodam com o componente
`@convex-dev/migrations`, montado em `convex.config.ts`. O
componente grava o cursor e o estado de cada uma: uma execução interrompida
retoma do último lote, e uma já concluída é pulada. Nenhuma roda sozinha no
deploy; quem roda é o mantenedor, por linha de comando. O backup incremental
leva as tabelas do componente (`migrations` em `COMPONENT_PATHS`), então uma
restauração traz junto o estado de cada migração.

## Rodar

Os comandos rodam de `platform/` e escrevem no deployment de
`--deployment`: `elated-possum-295` é o hospedado e `modest-seal-118` a
validação. Sem a opção, o CLI usa o deployment do `.env.local`, que no
worktree é o local. Confira o alvo antes, como em
[deploy-producao.md](deploy-producao.md).

1. Antes da primeira execução, simule um lote de cada migração do grupo, sem
   gravar nada. O `dryRun` do runner para no primeiro lote da primeira
   migração, então simule cada uma pelo nome:

   ```bash
   bunx convex run migrations:<migração> '{"dryRun":true}' --deployment <deployment>
   ```

2. Rode o grupo:

   ```bash
   bunx convex run migrations:<runner> --deployment <deployment>
   ```

3. Acompanhe até cada migração do grupo constar como `success`:

   ```bash
   bunx convex run --component migrations lib:getStatus --watch --deployment <deployment>
   ```

Repetir o runner com tudo concluído não muda nada; um `dryRun` depois disso
termina em erro, porque não há lote a simular. `'{"reset":true}'` passa de
novo por todas as linhas do grupo; as migrações daqui só escrevem numa linha
que ainda tem o formato velho. Para interromper uma em andamento, use
`lib:cancel` do componente com `'{"name":"migrations:<migração>"}'`.

## Migrações

Nenhuma migração está pendente, e o arquivo saiu com a última. Uma migração
sai do código na PR que estreita o schema dela; o histórico abaixo registra as que já saíram.

| Runner        | O que fez                                                                                                                                                           | Rodou em                                                                             | Saiu com                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `dropCustody` | Retirou `custodyCents` e `allocatedCustodyCents` de `platformPlanSettings` e `custodyCents` de `platformPlanAllocations`. Os recibos mantêm o campo como histórico. | Hospedado e validação ([#510](https://github.com/freecorps/freecorpsNFE/issues/510)) | Fase narrow do schema ([#511](https://github.com/freecorps/freecorpsNFE/issues/511)) |

Um snapshot de antes da migração ainda traz as linhas no formato velho. A
[restauração](backup.md) publica o `codeSha` do recibo e importa sem
problema, mas o código atual não publica sobre essas linhas. Antes de
atualizar o deployment restaurado, publique nele um commit entre a #516, que
trouxe `dropCustody`, e o merge da #511, rode o runner como acima e só então
publique o código atual.

## Backfills de uso único

Os backfills da contagem da lista (#39), da contagem de resumos (#618), da
marca `nfseBatch` (#44), da limpeza dos recibos da API e da indexação de
publicações antigas terminaram na produção e na validação em 19/12/2026 e
saíram do código
([evidência na #897](https://github.com/freecorps/freecorpsNFE/issues/897)).
Um deployment novo não precisa de nenhum deles: os escritores mantêm tudo
desde a primeira linha.

Um snapshot de antes dessa data pode voltar sem parte desses dados, e o código
atual não percebe a falta: a contagem sai menor que a tabela. Depois de
restaurar um deles, refaça as contagens de cada empresa com
`documentListingRepair:rebuild` e `summaryCountRepair:rebuild`
([DOCUMENTS.md](../plataforma/DOCUMENTS.md#total-e-página-por-posição-39)).

Os outros pedem o código de antes da remoção. O commit `6670f78f` da `main`
tem todos os backfills e a consulta que diz o que falta. No deployment
restaurado:

1. Publique esse commit e rode `operatorSummary:backfills`.
2. Se `nfseBatchesUnmarked` não for zero, rode
   `unclassifiedMigration:markNfseBatches`; se
   `organizationsWithoutRetention` não for zero, rode
   `telemetryRetention:backfillApiUsage`; os dois com `{"cursor":null}`.
3. Se `documentsUnindexed` não for zero, abra Documentos de cada empresa no
   painel dessa versão: a primeira leitura indexa as publicações antigas.
4. Repita a consulta até essas três contagens zerarem e só então publique o
   código atual.

## NFS-e emitidas sem versão

`issuanceDocumentBackfill:run` (#985) publica em `documents/1` as NFS-e que o
site emitiu antes da #980 e aquelas cuja publicação terminou sem versão, com o
evento de cancelamento das canceladas. É um comando de pessoa e não entra no
componente de migrações: o que ele pede são operações, e o resultado só
aparece quando elas rodam. Fica no código porque uma publicação pode voltar a
parar, por acesso revogado ou falha definitiva.

De `platform/`, com o alvo conferido como em [Rodar](#rodar):

1. Conte sem gravar:

   ```bash
   bunx convex run issuanceDocumentBackfill:run '{"cursor":null,"dryRun":true}' --deployment <deployment>
   ```

   Cada página agenda a seguinte. O total sai na linha
   `issuance_document_backfill` com `isDone: true` do log
   (`bunx convex logs --deployment <deployment>`), só com contagens.

2. Rode de novo sem `dryRun`. As publicações saem uma por segundo, e cada nota
   que ganha a primeira versão envia um `document.received`.
3. Quando terminarem, repita o passo 1: `notes` e `events` precisam dar zero.
   `pending` ainda pode andar sozinha ou ser retomada por alguém em Operação e
   suporte; `refused` é XML que o processamento leu e recusou, e
   `unavailable`, emissão sem o XML preservado: as duas pedem investigação, e
   repetir não muda nada. A exceção é o evento de cancelamento que o leitor
   recusou (#1373): cada execução pede outra leitura do XML guardado, e um
   leitor novo o publica. Ela segue as condições das leituras agendadas: com a
   chave que cancelou revogada, o A1 inutilizável ou o transporte fechado, não
   roda, e `refused` se repete.

## Remover um índice

Remover um índice do schema não regrava linhas: o push do Convex apaga o
índice ao publicar, e cada escrita na tabela passa a atualizar um índice a
menos. É mudança de deploy, e o merge na `main` a publica. Antes de remover:

1. Prove que nenhuma função o lê: retire o índice do schema e rode
   `bun run platform:check`. O `withIndex` é tipado pelo schema, então cada
   leitor em `platform/convex/` (funções, `testing/` e testes) vira erro de
   tipo.
2. Procure o nome do índice no que o tipo não vê: `git grep` em `scripts/`,
   `apps/console/e2e/` e nas consultas montadas como texto
   (`scripts/lib/hosted-proof.mjs` recebe tabela e índice por argumento).
3. Leitor de um índice que é prefixo de outro pode passar para o maior só
   quando lê um conjunto (`take`, `collect`, drenagem) sem depender da ordem
   dos empates; paginação com cursor guardado ou lista mostrada em ordem de
   criação ficam no índice atual, porque o cursor e a ordem mudam. Trocar o
   índice de um cursor guardado só é seguro se o leitor reconhecer o cursor
   antigo e puder recomeçar da primeira página sem repetir efeito, como a
   varredura da camada fria (`sweepCursor` em `coldTier.ts`).

Voltar atrás é publicar o índice de novo: o Convex o reconstrói antes de
ativar o deploy, e uma tabela grande pode precisar de `staged: true`.

A #630 removeu assim, com a prova dos passos 1 e 2 na PR: `imports` por
organização, empresa, projeto e ambiente; `coldArchiveEntries.by_originalId`;
`coldArchiveRuns.by_key` e `by_noticeMail_state_and_noticeAt`; `by_expiresAt`
de `operationalAudit`, `operationalNotifications`, `adConversions` e
`documentDownloads`; `organizationClosures.by_state`;
`referenceAudit.by_dataset`; `stripeConnections.by_organizationId`; e os
prefixos `documentVersions.by_operationId` e o de `usageTotals` sem a faixa.
Ficaram, pelo passo 3, `documentVersions.by_documentId` (indexação do
histórico pagina com cursor guardado), `documentVersions.by_artifactId`
(provas hospedadas leem os mais novos por criação),
`memberships.by_organizationId_and_state` (o acesso dos membros a uma empresa
pagina em ordem de entrada) e `documentFiscalEvidence.by_documentId_ruleVersion` (projeção
pagina com cursor).
