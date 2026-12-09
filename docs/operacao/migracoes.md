# Migrações de dados

Uma mudança de schema que estreita um campo segue três fases: o schema
aceita o formato velho e o novo, uma migração regrava as linhas e só depois o
schema perde o formato velho. O push recusa o schema estreito enquanto houver
uma linha fora dele, então a migração precisa terminar em cada deployment com
dados antes da PR que estreita.

As migrações ficam em `platform/convex/migrations.ts` e rodam com o
componente `@convex-dev/migrations`, montado em `convex.config.ts`. O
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

Nenhuma migração está pendente. Uma migração sai do código na PR que
estreita o schema dela; o histórico abaixo registra as que já saíram.

| Runner        | O que fez                                                                                                                                                           | Rodou em                                                                             | Saiu com                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `dropCustody` | Retirou `custodyCents` e `allocatedCustodyCents` de `platformPlanSettings` e `custodyCents` de `platformPlanAllocations`. Os recibos mantêm o campo como histórico. | Hospedado e validação ([#510](https://github.com/freecorps/freecorpsNFE/issues/510)) | Fase narrow do schema ([#511](https://github.com/freecorps/freecorpsNFE/issues/511)) |

Um snapshot de antes da migração ainda traz as linhas no formato velho. A
[restauração](backup.md) publica o `codeSha` do recibo e importa sem
problema, mas o código atual não publica sobre essas linhas. Antes de
atualizar o deployment restaurado, publique nele um commit entre a #516, que
trouxe `dropCustody`, e o merge da #511, rode o runner como acima e só então
publique o código atual.
