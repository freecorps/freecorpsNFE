# Compactação dos documentos (ADR 0010, fase B): registro

A migração do conteúdo das versões de documento para o blob
`document-content/1` rodou uma vez em cada deployment e saiu do código em
07/12/2026 (#62). Este documento registra o que ela fez e o resultado. O
desenho está na
[ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md).

## O que a migração fazia

A migração tinha três etapas, cada uma com um cursor e contagens gravados em
`contentMigrations`:

| Etapa      | O que fazia                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| `backfill` | Agendava o escritor da B4 para cada versão publicada sem blob e regravava o cartão de evento anterior à B5. |
| `audit`    | Lia cada blob pelo codec, comparava seu hash com o do conteúdo em linha e marcava `contentVerifiedAt`.      |
| `cleanup`  | Retirava a cópia em linha das versões verificadas (B8), só com a auditoria concluída e sem bloqueio.        |

## Resultado em 07/12/2026

| Deployment                      | `backfill`           | `audit`              | `cleanup`            | Versões publicadas                                  |
| ------------------------------- | -------------------- | -------------------- | -------------------- | --------------------------------------------------- |
| Hospedado (`elated-possum-295`) | `done`               | `done`, sem bloqueio | `done`               | 268, todas com blob verificado e sem cópia em linha |
| Validação (`modest-seal-118`)   | `done`, 25 agendadas | `done`, 25 `cleaned` | `done`, 25 `already` | 25, todas com blob e sem cópia em linha             |

Nenhum dos dois deployments tem run ou entrada do arquivo frio da ADR 0009.
Por isso, não existe pacote anterior à B7 que uma restauração possa trazer de
volta. Cada deployment guarda três linhas em `contentMigrations`, uma por
etapa. A tabela saiu do schema na mesma entrega, e as linhas ficam no
deployment, fora do schema, até serem apagadas pelo painel do Convex.

## O que continua sem a migração

O escritor da B4 grava o blob de cada versão publicada, relê o blob pelo codec,
marca `contentVerifiedAt` e retira a cópia em linha
(`lib/documentContentCleanup.ts`). Uma versão publicada sem blob (acima de
8 MiB, com itens fora de posição, de organização arquivada quando escrita ou
depois de três falhas do escritor) guarda a cópia em linha e é lida dela. Esse
estado é normal, não uma pendência da migração. Para refazer o conteúdo de uma
versão sem a cópia, reprocesse o documento a partir do XML original.

## Versão com blob não verificado

Se a releitura do blob falhar ou a verificação não gravar (um conflito de
escrita nos totais de capacidade, por exemplo), a versão fica com o blob
vinculado, sem `contentVerifiedAt` e com a cópia em linha. A auditoria
reparava esse caso. Agora a nova tentativa do escritor repara: relê o blob
vinculado, sem gravar outro, marca `contentVerifiedAt` e retira a cópia, que
só sai se ainda codificar para o hash do blob. Um blob que não lê ou que
difere da referência nunca retira a cópia. O escritor tenta três vezes; depois
da última, o log registra `document content of <versão> failed 3 tries; stays
inline`.

Três casos não têm nova tentativa automática:

- uma versão de nota grande, a partir de algum ponto entre 350 e 400 itens,
  gravada antes da correção da #940: a limpeza passava dos 16 MiB de leitura
  por transação, as três tentativas falhavam e o log registrava `failed 3
  tries`. Com a correção publicada, o reparo abaixo funciona nelas como nas
  outras;
- um escritor que morre entre o vínculo e a verificação (limite de tempo,
  reinício ou publicação), porque nada o reagenda;
- uma versão de organização sob custódia do arquivo econômico (ADR 0009): o
  escritor não lê nem grava nada, e o log registra `document content of
  <versão> not verified: organization in custody`.

Essas versões guardam a cópia em linha e ficam quentes: a camada fria não
move blob sem verificação.

Quando a verificação grava, mas a limpeza guarda a cópia, o log registra
`document content of <versão> keeps its inline copy: <motivo>`. Os motivos
são `changed` (a cópia em linha mudou depois do vínculo e não confere mais
com o blob) e `cardPending` (versão com documento sem cartão, ou cartão de
evento sem `cancellation`).

## Encontrar e reparar

Confira o alvo antes de cada comando. Execute em `platform/`, com `<arquivo>`
contendo a linha `CONVEX_DEPLOY_KEY=...` do alvo, fora de qualquer
repositório. Em produção, use só a chave de deploy de produção, por
`--env-file`, nunca por variável do terminal.

A consulta `importProcessing:unverifiedContent` só lê. Ela lista as versões
publicadas com blob vinculado, sem `contentVerifiedAt` e com a cópia em linha,
com `versionId`, `organizationId`, `inCustody`, `publishedAt` e `current`:

```sh
bunx convex run --env-file <arquivo> importProcessing:unverifiedContent '{"paginationOpts":{"cursor":null,"numItems":100}}'
```

Cada página lê até 100 versões com blob quente e pode voltar com menos
entradas, ou nenhuma. Repita com o `continueCursor` devolvido no lugar de
`null` até `isDone` ser `true`.

A consulta filtra por versão publicada, não pela versão publicada atual da
nota. Uma versão substituída por reprocessamento continua listada, com a
cópia em linha, e vem com `current: false`; a versão de lote sem nota também.
Ela não aparece mais na listagem da nota, e repará-la só libera a cópia em
linha.

Para cada versão listada, rode o escritor de novo:

```sh
bunx convex run --env-file <arquivo> importProcessing:storeContent '{"versionId":"<versão>","attempt":1}'
```

Numa versão com `inCustody: true`, espere a restauração da organização. A
restauração recria as linhas com `_id` novo e guarda o antigo só em
`originId`, e `storeContent` com o id antigo não faz nada. Depois da
restauração, rode a consulta de novo e use os ids que ela listar.

Para confirmar, rode a consulta de novo depois do reparo: a versão não deve
mais aparecer. Se a releitura falhou, as tentativas 2 e 3 do escritor ainda
podem estar na fila por alguns segundos; repita a consulta depois delas.

Não é preciso migração. O que a execução faz depende da versão:

- com `contentStorageId` preenchido, sem `contentVerifiedAt` e com `result`
  presente, relê o blob vinculado e verifica, sem gravar outro;
- sem `contentStorageId` nem `contentObjectKey`, roda o escritor completo:
  codifica, grava, vincula e verifica, com as mesmas três tentativas. Sob
  custódia, o vínculo recusa o blob (`archived`) e a varredura de arquivos o
  recolhe;
- de organização sob custódia, com blob vinculado: não faz nada e registra o
  aviso de custódia;
- com `contentVerifiedAt` preenchido, já na camada fria, não publicada ou
  apagada: não faz nada;
- com blob vinculado e `result` já retirado: não faz nada.

Repetir a execução numa versão já verificada não muda nada. Se o blob não
ler ou diferir da referência em toda execução, a versão guarda a cópia em
linha e fica quente. Para ter um blob íntegro, reprocesse o documento a
partir do XML original: o reprocessamento publica uma versão nova, com o seu
próprio blob.
