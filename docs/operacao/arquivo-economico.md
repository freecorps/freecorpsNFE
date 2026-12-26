# Arquivo econômico

O arquivo econômico conserva os originais e os registros fiscais de uma
organização encerrada e `purged` sob o D01 em um pacote cifrado com age, fora
do storage quente do Convex. Somente depois de baixar, decifrar, importar em
um Convex isolado e comparar a reexportação, o executor administrativo
autoriza a remoção em lotes. A organização encerrada se recupera somente em
destino isolado, para a
[exportação assistida](#recuperação-isolada-e-exportação-assistida). O fluxo
é desligado por padrão: exige `FNFE_COLD_ARCHIVE=enabled` no backend, que
nunca foi ligado no hospedado. Nenhuma organização real foi arquivada, e não
há economia medida a declarar.

**Organização aberta.** A [ADR 0009](../adr/0009-custodia-fria-de-organizacoes-abertas.md)
decidiu a custódia fria de organizações abertas, com reidratação sob IDs
novos; a [ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md), §3, a
substituiu. `coldArchive:notice` recusa organização aberta com
`ARCHIVE_OPEN_ORGANIZATION`, e `freeze` recusa o run aberto que exista.
Continuam no código, sem caminho novo que os alcance, as regras de custódia
da ADR 0009, §2, a [reidratação com IDs novos](#reidratação-com-ids-novos) e
o aviso do console de uma organização aberta em custódia
(`archiveNotice.status`, lido pelo campo `custody` de
`organizations.context`); a remoção desse código fica para uma PR própria. A
organização encerrada sem guarda (`withoutGuard`) não é elegível
(`ARCHIVE_CLOSURE_NOT_ELIGIBLE`).

O executor está em `scripts/cold-tier/cold-archive.mjs`. Não há API REST nem
mutation pública que aceite um recibo de prova. As funções de
`coldArchive.ts` são internas e exigem a credencial administrativa do
deployment. A autorização vem desse executor; uma conta do console, mesmo
owner, não a concede.

## O que sai do quente

O pacote inclui as tabelas da classe `fiscal` (`ARCHIVE_TABLES`, em
`lib/coldArchiveCore.ts`, que um teste compara com a classificação de
retenção), com seus IDs e `_creationTime`, e os arquivos que elas
referenciam. Três dessas tabelas entram no pacote mas não saem do quente: a
[cerca de numeração e captura](#a-cerca-de-numeração-e-captura).

O catálogo `coldArchiveEntries` mantém uma entrada por registro ou arquivo,
com ID original, hash, tamanho, estado da remoção e, nos arquivos, todos os
metadados do `_storage`. O pacote cifrado não substitui esse catálogo: ambos
precisam ser recuperáveis. Depois de `archived`, o catálogo sai do banco para
um objeto cifrado no R2 ([catálogo compactado](#catálogo-compactado)).
`coldArchiveRuns` guarda a versão, o aviso, os cursores, o manifesto
imutável, as provas e o hash do manifesto do catálogo.

O pacote tem limites próprios de JSON fiscal, arquivos e registros
(`lib/coldArchiveCore.ts`); acima deles, a varredura recusa antes de qualquer
remoção. O executor trabalha com arquivos em disco e streams, sem carregar o
pacote na memória. O limite do pacote não amplia o do backup
([backup.md](backup.md#custo)), que recusa no preflight.

Dados comerciais, controle, acesso e cadastro continuam no Convex. Até a
compactação, o catálogo e seus índices também continuam; depois dela, ficam
a linha do run e a cerca. **O custo quente não zera**: o dimensionamento deve
contar esses dados e a cópia externa, e não se desconta economia antes de
`archived`. `coldArchive:catalogueCost` mede o catálogo paginado com
`getDocumentSize`, sem conteúdo fiscal; num run compactado, `entryBytes` zero
quer dizer que o catálogo está no R2. Uma linha fiscal menor que sua entrada
de catálogo aumenta o banco quente: no ensaio local, o catálogo da fixture
ficou maior que o JSON fiscal dela. A economia depende da medição do
conjunto, não da quantidade removida.

### A cerca de numeração e captura

As linhas de `dpsSequences`, `nfeSequences` e `captureStreams` da
organização são a cerca mínima da
[ADR 0009, §3](../adr/0009-custodia-fria-de-organizacoes-abertas.md#3-estado-arquivado-e-recusa-de-admissões)
(`ARCHIVE_FENCE_TABLES`, em `lib/coldArchiveCore.ts`). Elas impedem reusar um
número de DPS ou de NF-e ou recomeçar a captura do zero enquanto a
organização está arquivada.

- **No pacote.** Cada linha da cerca tem entrada no catálogo e vai inteira
  para o pacote, com o ID original. O pacote leva a cópia lida na varredura
  (`snapshot`), e não a linha relida: como a cerca continua quente, ela pode
  mudar depois, por exemplo quando a retirada da liberação da captura pausa
  o stream.
- **Na remoção.** `removeHotBatch` não apaga a linha da cerca nem o
  inventário de capacidade dela. Só confere que a linha ainda existe e é da
  organização; se não, para com `ARCHIVE_FENCE_MISSING`, sem apagar nada do
  lote. Não compara o hash, porque a mudança em custódia é legítima.
- **Na reidratação**, a cerca não é recriada nem entra no mapa de IDs; só é
  conferida.

Uma linha fiscal criada depois da varredura, como a `captureAudit` da
retirada da liberação ou a `certificateAudit` de uma revogação, não tem
entrada no catálogo, então a remoção não a apaga: fica quente, com seu ID.
Recusar `archived` por causa dela deixaria o run preso, porque o pacote
selado é imutável e não há nova varredura sobre ele.

### Catálogo compactado

Depois de `archived`, as entradas do run saem do banco
([ADR 0009, §4](../adr/0009-custodia-fria-de-organizacoes-abertas.md#4-catálogo-compactado)),
também em run de organização encerrada. O executor serializa as entradas em
JSONL canônico, cifra para os mesmos custodiantes do pacote, publica por
escrita condicional `<prefixo><runId>/catalog.jsonl.age` e o manifesto
imutável `catalog-manifest.json` ao lado do pacote, baixa e confere linha a
linha com o banco, e só então grava o hash do manifesto no run
(`coldArchive:catalogVerified`). Depois, `coldArchive:compactCatalogBatch`
apaga as entradas em lotes até `compacted`. Nada sai do banco antes do
registro, com retenção legal ativa ou com contagem divergente do objeto.

Enquanto o catálogo está em `compacting` ou `compacted`, ler as entradas do
banco é recusado com `ARCHIVE_CATALOG_COMPACTED`: uma página vazia passaria
por catálogo inteiro ou por restauração completa. O objeto e o manifesto do
catálogo seguem o prefixo, o lock e o `retainUntil` do pacote, e a
[renovação](#prazo-do-pacote-e-lock-no-r2) vale para os dois.

### Base da reidratação: referências, mapa de IDs e versão do schema

A [reidratação](#reidratação-com-ids-novos)
([ADR 0009, §5 e §6](../adr/0009-custodia-fria-de-organizacoes-abertas.md#5-reidratação-com-identidades-novas))
depende de quatro regras, cada uma guardada por teste:

- **Toda referência tem classe.** `lib/coldArchiveReferences.ts` percorre os
  validators do schema e classifica cada `v.id` que aponta para uma tabela
  arquivada ou para `_storage` como reescrito, mantido ou recriado
  (`ARCHIVE_ID_REFERENCES`), e cada campo de texto que guarda ID dessas
  tabelas (`ARCHIVE_TEXT_REFERENCES`). O teste falha se um campo novo ficar
  sem classe ou se uma referência à cerca não for mantida. Campo de arquivo
  novo entra em `ARCHIVE_STORAGE_FIELDS`. O blob de `documentVersions` sobe
  com ID novo, mas nunca é reescrito: os IDs dentro dele continuam os
  antigos, e o `contentSha256` continua valendo.
- **Primeiro ID e primeira criação.** A reidratação grava `originId` e
  `originCreationTime` uma vez, no primeiro ciclo, e nunca os muda.
  Chave de deduplicação composta com o ID de uma linha que pode ser
  reidratada usa `firstId` (`lib/coldArchiveOrigin.ts`), para não contar de
  novo uso já cobrado.
- **Mapa de IDs.** `coldArchiveIdMap` liga o ID anterior ao novo, gravado na
  mesma transação que insere a linha (`lib/coldArchiveIdMap.ts`); outro ID
  novo para o mesmo anterior é `ARCHIVE_MAP_CONFLICT`. O mapa é da classe
  `fiscal` e sai no expurgo com as linhas fiscais.
- **Versão do schema fiscal.** O manifesto leva `schemaVersion`
  (`ARCHIVE_SCHEMA_VERSION`, igual em `lib/coldArchiveCore.ts` e
  `scripts/lib/cold-archive.mjs`). A versão sobe, com uma migração de pacote,
  quando uma linha válida no schema antigo de uma tabela arquivada deixa de
  ser válida ou muda de sentido no novo; campo opcional que as linhas antigas
  não têm não muda a versão. Ainda não há migração de pacote: pacote de outra
  versão é recusado com `ARCHIVE_SCHEMA_MIGRATION_REQUIRED`.

## Reidratação com IDs novos

Só existe para run de organização aberta, que nenhum caminho cria desde a
ADR 0014; um run de organização encerrada é recusado
(`ARCHIVE_CLOSED_NOT_REACTIVATABLE`). O código fica em
`coldArchiveRehydration.ts`, interno e atrás de `FNFE_COLD_ARCHIVE`.

A organização volta à origem com IDs novos do Convex e com o histórico
inteiro. O Convex não deixa recriar um ID já excluído
(`import --append` recusa com
`Cannot recreate document with _id … that was deleted`), por isso nunca
volta pelos IDs originais nem por `--replace` na origem. O operador executa:

```sh
node scripts/cold-tier/cold-archive.mjs rehydrate plano.json RUN_ID /caminho/identidade-age
```

Usa só a origem e o R2. O run fica em `restoring` do começo ao fim, e as
admissões continuam recusadas com `ORGANIZATION_ARCHIVED` até a volta a
`hot`. A admissão confere plano ativo e capacidade antes de gravar
(`QUOTA_EXCEEDED`, com o menor plano que comporta). Os passos (arquivos,
linhas, reescrita das referências, etapa fria, conferência por hash contra o
pacote e fim) retomam do progresso gravado no run: uma resposta perdida é
lida de volta no run, nunca adivinhada, e repetir um passo não grava de
novo. Nenhum webhook é enfileirado e nada conta no consumo mensal.

O executor nunca escolhe arquivo fora da intenção de upload
(`coldArchiveUploads`) nem procura por hash. Uma queda entre o envio e
`recordUpload` deixa um arquivo órfão; o fim de `rehydrate` faz uma coleta e
informa `orphansPending`, o que ainda é recente demais. Depois de duas horas e
meia, repita:

```sh
node scripts/cold-tier/cold-archive.mjs orphans plano.json RUN_ID
```

Um envio que falha para a execução; rodar `rehydrate` de novo retoma do mesmo
original, quantas vezes for preciso. O limite é de envios do mesmo original
que ainda podem ter deixado órfão: acima dele, o executor coleta o que já dá
para julgar e, se não liberar vaga, para com `ARCHIVE_UPLOAD_ATTEMPTS`. Rode
`rehydrate` outra vez a partir do `retryAt` da resposta (milissegundos desde
1970): antes disso, nada é enviado.

Um original que chega com hash, tamanho ou tipo de conteúdo diferente do
pacote para a execução na hora, como manda a
[ADR 0009, §5](../adr/0009-custodia-fria-de-organizacoes-abertas.md#5-reidratação-com-identidades-novas),
com `ARCHIVE_UPLOAD_MISMATCH`, e o servidor apaga o que chegou. A ADR não diz
como retomar; a decisão da
[#1447](https://github.com/Freecorps/freecorpsNFE/issues/1447) é que a parada
não é definitiva: rode `rehydrate` de novo, e o mesmo original é reenviado.
Isso não afrouxa a proteção: cada execução confere o pacote contra o manifesto
antes de enviar, então um pacote divergente para antes disso, e o servidor só
aceita os bytes exatos. O que resta é o caminho entre a máquina do operador e
o Convex. Quando a recusa traz `retryAt`, o mesmo original já divergiu várias
vezes e nada é enviado até lá: procure o que altera o envio
(proxy, antivírus, disco, rede) antes de repetir, de preferência em outra
máquina ou rede.

Uma exceção: se a execução cai depois de um envio divergente e antes de
`recordUpload`, o arquivo fica no armazenamento, e `orphans` não o encontra.
Nada liga esse arquivo ao envio, e apagar por suposição poderia levar o de
outra organização. Ele nunca vira o original.

A primeira passagem insere as linhas na ordem do catálogo, então as listagens
mantêm a ordem; cursores de paginação emitidos antes do arquivamento não
continuam depois da reidratação.

### Etapa fria (ADR 0010, C2)

Com a camada fria ligada, só a janela quente do plano volta ao armazenamento
de arquivos; as notas mais antigas voltam com todas as linhas e com o
conteúdo e o original no bucket frio, pela passagem da camada fria
([camada-fria.md](camada-fria.md#na-reidratação)). O executor nunca recebe
credencial do bucket frio. O executor para com
`ARCHIVE_REHYDRATE_COLD_STALLED` depois de várias tentativas do mesmo lote na
mesma execução e com `ARCHIVE_REHYDRATE_COLD_TIMEOUT` sem resposta. Rodar
`rehydrate` de novo retoma o lote em curso, com novas tentativas; se parar
outra vez com `ARCHIVE_REHYDRATE_COLD_STALLED`, a causa da falha continua.

### IDs anteriores na REST

Depois do `finish`, as rotas REST que recebem ID de documento, versão,
original, importação, arquivo de lote, operação, emissão ou artefato de
emissão, e o `documentId` de `POST /v1/exports`, procuram primeiro a linha e,
sem ela, o mapa da organização da chave (`currentRow`, em
`lib/coldArchiveCurrent.ts`), seguindo a cadeia de ciclos até a linha atual.
Só então a rota confere acesso, escopo e concessão sobre a linha encontrada.
Um ID anterior de outra organização nunca resolve e recebe `NOT_FOUND`. As
respostas e os webhooks de um recurso reidratado trazem `originalId`. O
contrato e o SDK estão em [SDK.md](../v1.0/SDK.md#ids-depois-da-reativação).

## Elegibilidade e congelamento

- Organização encerrada: somente `organizationClosures.state=purged`, sem
  expiração fiscal, durante a guarda existente, e nunca a encerrada sem
  guarda.
- Organização aberta: inelegível, parada ou não, em qualquer plano (ADR
  0014, §3). O Gratuito parado é encerrado depois do
  [aviso](#gratuito-parado); a organização só com Sandbox, depois do
  [dela](#encerramento-de-organização-só-com-sandbox); o plano pago vencido
  segue a inadimplência (ADR 0014, §2).
- A atividade que esses avisos leem (`lastActivity`): mudanças na
  organização e no plano, o consumo em `usageEvents`, as consultas REST,
  downloads e exports em `capacityEvents` e a leitura de documentos e
  emissões pelo console por qualquer membro ativo; login isolado não conta.
  Como a leitura vem de uma query, o console chama
  `archiveNotice.markFiscalRead`, que move `organizations.updatedAt` no
  máximo uma vez por dia por organização.

O run guarda `eligibleAt`; antes dele, `freeze` recusa com
`ARCHIVE_NOTICE_PENDING`. O congelamento recarrega a elegibilidade e, na
mesma transação, consulta operações ativas ou incertas, leases, exports,
uploads, capturas e webhooks. Se uma chamada ao fisco está em andamento,
mantém `notice`; o worker ainda pode persistir sua resposta. Só grava
`frozen` quando provou ausência de trabalho admitido. Admissões e escritas
leem `assertOrganizationHot` na própria transação, dentro da mesma
verificação de concorrência do Convex. Uma nota da camada fria em passagem
impede o aviso e o congelamento (`ARCHIVE_COLD_TIER_MOVING`). Os limites de
streams e de entradas ativas de upload e webhook recusam o congelamento sem
bloquear workers.

Do congelamento ao fim do run, só passam as ações que a ADR 0009, §2 mantém
(revogar acessos, retirar a liberação da captura, desligar webhooks, remover
membros, pedir o encerramento, ler o que não é fiscal e trocar de plano já em
`archived`). Elas declaram `archived: "allowed"` em `requireMembership` ou
`authenticateKey`; tudo o mais continua em `assertOrganizationHot`, e
`companyScopeAccess` não tem exceção. A REST responde `ORGANIZATION_ARCHIVED`
com HTTP 409. Um encerramento pedido nesse período espera, no expurgo, o run
sair de `deleting` ou `restoring` (`PURGE_ARCHIVE_WAIT`). O detalhe está em
[ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#organização-arquivada) e
[WEBHOOKS.md](../plataforma/WEBHOOKS.md#organização-arquivada).

Uma retenção legal ativa impede a movimentação para o frio. A guarda fiscal
existente não muda. O horizonte comercial de 72 meses **não é autorização de
exclusão**. Não há GC por idade neste executor; um objeto ainda referido por
catálogo ou backup retido não pode sair, mesmo depois de uma recuperação.

## E-mail dos avisos de encerramento

O aviso de encerramento, da organização só com Sandbox ou do Gratuito parado,
registra o e-mail na própria linha (`noticeMail`) e agenda o envio
(`sandboxClosure.deliver`) na mesma transação. Repetir o `notice` com a mesma
chave devolve o aviso, sem novo envio. O envio reserva a linha (`pending` →
`sending`) e manda uma mensagem por `owner` e `admin` ativo pelo canal do
e-mail de contas, como o
[aviso dos termos de uso](../plataforma/ORGANIZATIONS.md#termos-de-uso): fora
do desenvolvimento, só os endereços de `ACCOUNT_EMAIL_RECIPIENTS` recebem
(`withheld` conta os outros); no desenvolvimento, o coletor guarda a mensagem
(`mail:inbox`, tipo `sandbox-closure-notice`). Não há reenvio: fora de
`sent`, uma linha `sandbox_closure_notice_delivery` vai ao log, sem endereço.
Com o e-mail de contas desligado, o aviso nasce `skipped` e o aviso do
console vale sozinho.

Duas situações deixam o e-mail sem desfecho. `pending` antigo: o envio
agendado se perdeu antes de reservar a linha; nada saiu. `sending` antigo: a
reserva aconteceu e o fim não foi gravado; as mensagens podem ter saído. Para
conferir, pela CLI do Convex com o alvo conferido
([deploy](deploy-producao.md)):

```sh
bunx convex run sandboxClosure:mailStatus '{"before":<epoch em ms de uma hora atrás>}' --deployment <deployment>
```

A resposta lista até 100 avisos por estado (`pending` e `sending`) criados
antes de `before`.

- **`pending`:** `bunx convex run sandboxClosure:resumePending '{}'
  --deployment <deployment>` agenda de novo o envio dos avisos `pending`
  antigos (`olderThanMinutes` muda o prazo), em páginas; repita enquanto
  `resumed` não for zero. Repetir é seguro: só uma reserva vence, então o
  envio original atrasado e o retomado não mandam duas vezes.
- **`sending`, `partial` e `unconfirmed`:** nunca são retomados, porque o
  efeito é incerto. O operador confere no Email Sending da conta Cloudflare
  se saíram mensagens com o assunto do aviso perto de `claimedAt`; se não
  saíram, ou não dá para saber, o aviso do console continua valendo, e o
  operador decide avisar pelo suporte, fora da plataforma.

## Encerramento de organização só com Sandbox

Uma organização aberta que só teve Sandbox (`sandboxOnly`) não vai para o
arquivo: depois de 90 dias sem atividade, recebe um aviso de 30 dias e, sem
"Manter ativa", a Freecorps a encerra pelo encerramento de sempre, com o
expurgo antecipado do Sandbox (ADR 0009, decisão 2 de 29/10/2026). O aviso
fica em `sandboxClosureNotices`, fora de `coldArchiveRuns`, porque o
expurgo antecipado lê qualquer run como Produção. As funções são internas,
pela CLI do Convex com o alvo conferido ([deploy](deploy-producao.md)), e
exigem `FNFE_COLD_ARCHIVE=enabled`, como o resto do arquivo; não há cron.

```sh
bunx convex run sandboxClosure:notice '{"organizationId":"<id>","key":"<chave-unica>"}' --deployment <deployment>
```

`notice` confere, na mesma transação, organização aberta, sem encerramento,
só com Sandbox (toda nota recebida declara homologação no próprio XML,
`tpAmb` 2), sem plano pago em vigor e 90 dias sem atividade, e recusa com um
código `SANDBOX_CLOSURE_*`. É idempotente pela chave; a mesma chave em outra
organização é recusada. O aviso grava `closeAt`, 30 dias depois, e o e-mail
único, com as regras do
[e-mail dos avisos](#e-mail-dos-avisos-de-encerramento).

Passado `closeAt`, o operador lista os avisos vencidos e encerra cada um com
o `noticeId` e a `version` da lista:

```sh
bunx convex run sandboxClosure:due '{"before":<epoch em ms de agora>}' --deployment <deployment>
bunx convex run sandboxClosure:close '{"noticeId":"<id>","version":1}' --deployment <deployment>
```

`close` recusa antes de `closeAt` e com `version` antiga. Na mesma
transação, confere de novo a elegibilidade, agora sem atividade depois do
aviso. Atividade, dado de Produção, plano pago ou um encerramento pelo owner
no meio tempo terminam o aviso como `cancelled`, e nada é encerrado. Se o
Stripe não foi lido há pouco, devolve `state: "notice"` e
`waiting: "PAYMENT_UNCONFIRMED"`, ou `CHECKOUT_UNCONFIRMED` com um Checkout
vencido, sem mudar o aviso, e agenda a conferência: repita alguns minutos depois
([prazo e limite](../plataforma/BILLING.md#pagamento-sem-leitura-e-encerramento)). Com um
pagamento que espera uma pessoa, devolve `waiting: "HELD_PAYMENT"` e os
`grantId` em `payments`, também sem mudar o aviso: repetir não basta,
[resolva cada um](../plataforma/BILLING.md#pagamento-retido-e-encerramento)
antes. Senão, abre o mesmo encerramento do owner, com
`requestedBy` `freecorps:sandbox-inactive` e auditoria com o ator
`operator:freecorps`. Repetir `close` não faz nada e devolve como o aviso
terminou. Daí em diante valem as janelas e o expurgo do encerramento, com a
remoção antecipada do Sandbox
([RETENTION.md](../plataforma/RETENTION.md#organização-sem-produção-decidido-em-27102026)).

"Manter ativa" (`sandboxClosure.keepActive`), por owner ou admin ativo,
termina o aviso como `kept_active` e conta como atividade
([ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#organização-só-com-sandbox)).

## Gratuito parado

O nome é o da #498; desde a #708 o plano que era gratuito é o Sandbox, e o
aviso (`free_idle`) vale para a organização sem plano pago. Uma organização
aberta no Sandbox, ou sem plano, com dados de Produção e 12 meses (365 dias)
sem atividade recebe aviso e tem 60 dias para exportar; sem atividade, a
Freecorps a encerra sem nova janela e sem a guarda D01
([ADR 0014, §§3-4](../adr/0014-guarda-so-com-a-conta-ativa.md#3-gratuito-parado)).
O aviso segue as mesmas funções, gate e regras de e-mail da organização só
com Sandbox, com `kind: "free_idle"`. Só existe a partir de 08/01/2027,
quando os termos de uso 1.5 valem para todas as organizações: antes,
`notice` recusa com `FREE_IDLE_NOT_IN_EFFECT`. Não há cron: o operador
escolhe as organizações.

```sh
bunx convex run sandboxClosure:notice '{"organizationId":"<id>","key":"<chave-unica>","kind":"free_idle"}' --deployment <deployment>
```

`notice` confere organização aberta, sem encerramento, com Produção (a só
com Sandbox recebe o aviso dela), no Sandbox ou sem plano, sem plano pago em
vigor nem vencido (o vencido segue a inadimplência) e 365 dias sem
atividade. O aviso grava `closeAt`, 60 dias depois. A mensagem diz que no
encerramento os dados e os documentos fiscais são apagados sem novo prazo e
que a guarda exigida em lei é do emitente e do destinatário.

Durante os 60 dias a organização segue aberta: importa, emite, lê e exporta.
A exportação, como qualquer atividade, faz o encerramento cancelar o aviso;
os 12 meses recomeçam.

Passado `closeAt`, `sandboxClosure:due` lista o aviso com `kind`, e
`sandboxClosure:close` confere de novo o plano, a Produção, o encerramento e
a atividade desde o aviso. Se algo mudou, o aviso termina `cancelled`. Se
responder `waiting`, siga o
[aviso de Sandbox](#encerramento-de-organização-só-com-sandbox): repita, ou
resolva antes o pagamento retido. Senão, abre o encerramento com `requestedBy` `freecorps:free-inactive` e
`withoutGuard`: `exportUntil` é o próprio pedido, o expurgo começa na hora e
os documentos fiscais saem logo depois, pelo
[encerramento sem guarda](../plataforma/RETENTION.md#encerramento-sem-guarda-adr-0014).

## Execução administrativa

Prepare um arquivo JSON de configuração fora do repositório, sem segredos:

```json
{
  "sourceUrl": "https://deployment.convex.cloud",
  "destinationUrl": "http://127.0.0.1:3260",
  "destinationIsDisposable": true,
  "retentionConfigured": true,
  "accountId": "identificador-da-conta",
  "bucket": "bucket-de-backup",
  "prefix": "deployment/cold/",
  "recipients": ["destinatario-age-custodiante-1", "destinatario-age-custodiante-2"]
}
```

Use os mesmos custodiantes do backup. `retentionConfigured` confirma que o
bucket tem retenção por referências; o lock de cada run é do executor
([abaixo](#prazo-do-pacote-e-lock-no-r2)). O destino precisa ser um Convex
local separado e descartável, com as funções desta versão, `FNFE_CRONS=off`,
`FISCAL_ENV=disabled` e captura de NF-e desativada. O executor verifica esses
controles antes do ensaio e de novo imediatamente antes de cada importação
destrutiva, e recusa origem igual ao destino. Somente esse destino recebe
`import --replace-all`: o `--replace` falhou por colisão de números de
tabelas. Uma admin key separada não substitui a verificação de URLs,
deployment e controles fiscais.

O ambiente do processo fornece `CONVEX_DEPLOY_KEY`,
`COLD_ARCHIVE_DESTINATION_ADMIN_KEY`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY` e `R2_LOCK_API_TOKEN`, um token da API Cloudflare com
Workers R2 Storage Edit na conta do bucket, para as regras de lock. A
identidade age é um caminho do custodiante; o programa age a consome. Não
copie esses valores para argumentos de chat, logs ou arquivos versionados. O
executor não imprime saída do CLI Convex. O diretório temporário, fora do
checkout, é removido ao terminar.

```sh
node scripts/cold-tier/cold-archive.mjs notice plano.json ORGANIZATION_ID chave-unica-do-aviso
# Depois do prazo persistido, usando o runId devolvido pelo notice:
node scripts/cold-tier/cold-archive.mjs freeze plano.json RUN_ID
node scripts/cold-tier/cold-archive.mjs archive plano.json RUN_ID /caminho/identidade-age
# Retoma ou faz só a compactação do catálogo de um run em archived:
node scripts/cold-tier/cold-archive.mjs compact plano.json RUN_ID /caminho/identidade-age
```

`notice` é idempotente pela chave. O operador dispara `freeze` quando o
prazo termina; não há cron. Falha de quiescência exige resolver a operação
pendente e repetir o congelamento.

O executor varre todas as tabelas, conserva hashes no catálogo e reconstrói
o snapshot a partir dele, o que permite retomar uma resposta perdida da
varredura. O R2 recebe pacote e manifesto por escrita condicional; um
manifesto existente nunca é sobrescrito, e a retomada depois de selado baixa
o mesmo pacote. Uma interrupção entre publicar a cifra e publicar o
manifesto deixa um objeto órfão e conserva todos os dados quentes; exige
revisão administrativa, sem apagar o objeto.

A prova importa o pacote no destino isolado, reexporta banco e storage e
compara cada registro, ID, metadado e byte original antes de gravar a prova
interna. A prova vale 24 horas para a remoção; depois disso o executor
precisa refazer o ensaio. Os lotes verificam de novo versão, prova, retenção
legal e hashes, salvo os da cerca. Arquivos saem antes das linhas fiscais;
referência de outra organização, referência desconhecida ou excesso de
referências ao mesmo arquivo impedem a remoção. Cada lote altera storage,
banco e contabilidade de capacidade na mesma transação.

`archive` termina com a [compactação do catálogo](#catálogo-compactado).
`compact` faz só essa etapa, sem o destino isolado. Uma falha na compactação
depois de `archived` não reabre nada; repita `compact`:

- **Antes do registro** (`catalog` ausente no run), a compactação começa de
  novo. Um manifesto já publicado é reaproveitado se descrever o mesmo texto
  claro; senão, o executor para com "Catálogo publicado diverge do banco".
  Uma cifra publicada sem manifesto é reaproveitada só se decifrar no mesmo
  catálogo; senão, para com "Catálogo órfão no R2 diverge do banco" e exige
  revisão administrativa. Nada é sobrescrito.
- **Depois do registro** (`verified` ou `compacting`), o executor confere o
  manifesto no R2 pelo hash do run e a cifra pelo manifesto, e continua os
  lotes de onde pararam.
- **Comparação divergente**, cifra corrompida, objeto ausente ou contagem
  diferente param antes do registro: nenhuma entrada sai do banco.

Para ensaiar o ciclo com dados sintéticos, `bun run archive:prove-local`
(`scripts/cold-tier/prove-cold-archive-local.mjs`) exige o caminho do destino
descartável e portas explícitas. Ele não exercita R2 real, lock, lifecycle
nem RTO.

### Prazo do pacote e lock no R2

O R2 não tem retenção por objeto, só regras de lock por prefixo, com limite
de regras por bucket. Cada run tem a sua, `fnfe-cold-<runId>`, no prefixo
`<prefix><runId>/`, que guarda pacote, manifesto, catálogo e manifesto do
catálogo, com a data da primeira meia-noite UTC depois do `retainUntil`.
Enquanto vale, sobrescrever ou apagar esses objetos responde HTTP 409.

`archive` e `compact` criam ou conferem a regra antes de escrever qualquer
objeto. A API da Cloudflare só troca o conjunto inteiro de regras: o
executor relê as regras, mantém as outras, grava e relê de novo. Ele recusa
uma regra do run com outro prefixo ou com condição de idade e nunca troca
uma regra indefinida por uma data. **Um único operador por vez**: dois
escritores simultâneos podem perder uma regra do outro.

Enquanto o run segue arquivado, o operador renova:

```sh
# Runs com pacote cujo prazo termina nos próximos N dias:
node scripts/cold-tier/cold-archive.mjs due plano.json 400
node scripts/cold-tier/cold-archive.mjs renew plano.json RUN_ID
```

`renew` pede ao servidor o prazo de hoje (`coldArchive:retention`), estende
primeiro a regra no R2 e só depois grava o novo `retainUntil` no run: o run
nunca promete uma data que o R2 ainda não garante. Só estende, é
idempotente, e uma retenção legal não o impede. Como a guarda conta por ano
civil, o prazo só anda na virada do ano: rode `due` e `renew` ao menos uma
vez por ano para cada run arquivado. Os manifestos continuam com a data do
selo. Sem pacote selado, `renew` recusa com `ARCHIVE_NOT_SEALED`. Após a
reidratação (`hot`), recusa com `ARCHIVE_ORGANIZATION_HOT` e a regra do R2
mantém a última data garantida.

Retirar a regra exige uma credencial com Workers R2 Storage Edit; o lock não
é WORM de conformidade, e a proteção depende de quem guarda esse token.

## Recuperação isolada e exportação assistida

```sh
node scripts/cold-tier/cold-archive.mjs restore plano.json RUN_ID /caminho/identidade-age
```

A restauração isolada é a base da exportação assistida (ADR 0009, §7) e não
reativa a organização. O run precisa ter pacote selado; em `notice` e
`frozen` recusa com `ARCHIVE_NOT_SEALED`, porque os dados ainda estão quentes
e quem faz o pacote é `archive`. O comando baixa e decifra o pacote, importa
no destino isolado com `--replace-all`, reexporta e compara IDs, registros,
metadados e bytes. Num run com catálogo compactado, antes de importar,
confere o manifesto do catálogo contra o run e cada linha do pacote contra o
catálogo; qualquer divergência interrompe a restauração.

Não importa na origem nem altera seu estado, não grava no R2 e não registra
prova. Por isso pode ser repetida, e uma interrupção se resolve rodando de
novo. A função interna `beginRestore`, que restauraria na própria origem,
recusa com `ARCHIVE_SAME_ORIGIN_RESTORE_UNSUPPORTED`.

O destino recebe o pacote como foi selado: a cerca como a varredura a leu e
sem as linhas fiscais gravadas em custódia depois da varredura, que
continuam quentes na origem. O recibo, em JSON, não traz dado fiscal. O
conteúdo do destino não sai da Freecorps: o cliente recebe a exportação
assistida. Cada restauração custa uma execução isolada, fora do orçamento
dos planos.

### Exportação assistida

Pelas decisões de 30/10/2026 da ADR 0009, o cliente recebe a mesma
exportação de [EXPORTS.md](../plataforma/EXPORTS.md), só com os documentos
fiscais da organização, pelo mesmo download com ticket e prazo de 24 horas.
Nunca por anexo de e-mail. O pedido chega pelo suporte; o console não tem
botão.

O suporte grava o pedido num JSON fora do repositório:

```json
{
  "key": "chamado-do-suporte",
  "email": "conta-que-pediu@exemplo.invalid",
  "basis": "owner",
  "environments": ["production"]
}
```

`key` é o chamado e torna o pedido idempotente. `email` é o da conta de onde
o pedido veio, não um endereço digitado no chamado. `basis` é `owner` ou,
para atender um pedido de titular encaminhado ao cliente
([RIGHTS.md](../plataforma/RIGHTS.md#como-atender)), `rights`, com
`rightsReference`, a referência do registro restrito. `environments` lista
os ambientes; cada um vira uma exportação.

```sh
node scripts/cold-tier/cold-archive.mjs export plano.json RUN_ID /caminho/identidade-age pedido.json
```

O comando segue esta ordem:

1. **Pedido na origem** (`assistedExport:request`), antes de baixar qualquer
   coisa do R2. Recusa se a conta do e-mail não tem e-mail verificado ou não
   é Proprietário ativo da organização do run
   (`ASSISTED_EXPORT_NOT_OWNER`), e um segundo pedido `owner` da organização
   dentro de 30 dias (`ASSISTED_EXPORT_RATE_LIMITED`, com `retryAt`). O
   pedido `rights` não conta nem é limitado. O mesmo chamado com o mesmo
   conteúdo devolve o mesmo pedido; outro conteúdo recusa com
   `IDEMPOTENCY_CONFLICT`.
2. **Restauração isolada** (`restore`), sem mudança.
3. **Exportação da origem** (`assistedExport:prepare`): uma exportação em
   nome do Proprietário, em `running`, com o prazo de 24 horas contado daqui.
   Ela aparece em Exportações no console, mas nenhum worker roda na origem.
4. **Geração no destino** (`assistedExport:generate` e `exportWorker:run`):
   o mesmo gerador da exportação normal, com o ID da exportação da origem no
   manifesto. A geração recusa com `ASSISTED_EXPORT_NOT_ISOLATED` onde a
   organização existe ou sem os controles do destino.
5. **Publicação na origem**: cada parte é baixada do destino, conferida por
   SHA-256 e tamanho, enviada a uma URL de upload da origem e anexada
   (`assistedExport:attachPart`) na ordem. A origem confere de novo hash,
   tamanho e MIME; se não conferir, apaga o arquivo e não anexa. A última
   parte põe a exportação em `succeeded`.

O suporte avisa o Proprietário, pelo canal do pedido, que a exportação está
em Exportações; ele baixa pelo ticket normal. Com a organização arquivada,
só a exportação assistida passa; qualquer outra continua recusada com
`ORGANIZATION_ARCHIVED`. A Freecorps paga a exportação assistida: as partes e
o download não entram na capacidade nem na cota da organização.

Repetir o comando é seguro: o mesmo chamado devolve o mesmo pedido, uma
exportação publicada não é gerada de novo e as partes já anexadas são
reaproveitadas. Se o destino foi perdido depois de algumas partes, o comando
falha a exportação parcial da origem (`ASSISTED_EXPORT_RESTARTED`) e
recomeça outra, porque as partes de duas gerações não se misturam. Depois
das 24 horas de uma exportação publicada, o mesmo pedido recusa com
`ASSISTED_EXPORT_DELIVERED`: é preciso outro pedido, sujeito ao limite. O
executor imprime só o recibo ou, numa recusa, só o código.

**Depois da entrega, apague o destino isolado**, como em
[restauração](restauracao.md#exportação-assistida-e-destino-isolado). O
comando não o apaga.

## Backup e recuperação da plataforma

O backup incremental inclui `coldArchives`, com o corpo e o hash dos
manifestos frios e, num run compactado, o hash do manifesto do catálogo
(`catalogSha256`). Publicação e recuperação conferem cada manifesto no R2 e
percorrem a cifra do pacote e do catálogo; catálogo sem manifesto, objeto
ausente ou cifra alterada interrompe o backup. Com um run em `deleting` ou
`restoring`, o backup recusa, para não publicar uma movimentação parcial. O
formato 1 recusa organizações já arquivadas.

Os pacotes e os catálogos compactados são dependências permanentes do
backup: depois da compactação, o catálogo só existe no objeto cifrado.
Rotação de custódia precisa considerar todos eles, inclusive cópias
históricas. Não aplique o lifecycle dos snapshots ao prefixo `cold/`. A
coleta precisa provar ausência de referência no banco, no catálogo e em
todos os backups retidos, além de conferir guarda e retenções legais.

O snapshot traz o run e a cerca como estavam; o pacote e o catálogo no R2
não fazem parte dele, e o lock os conserva. Depois de restaurar o
deployment, conforme o estado do run no snapshot:

- **`archived`:** a [restauração isolada](#recuperação-isolada-e-exportação-assistida)
  atende a exportação assistida a partir do deployment restaurado; ela só lê
  origem e R2.
- **`sealed` ou `verified`:** os dados ainda estão quentes, e o pacote
  selado está no R2. `archive` refaz a prova e continua.
- **`frozen`:** os dados ainda estão quentes. Se o pacote e o manifesto
  foram publicados no R2 depois do snapshot, `archive` não os sobrescreve:
  só sela com aquele manifesto se resumo, contagem e bytes forem iguais aos
  da varredura gravada no run (`coldArchive:seal`). Se não forem, para, e o
  caso exige revisão administrativa, sem apagar o objeto.

Num deployment restaurado só para ensaio, use apenas `restore`: `archive` e
`compact` gravam no mesmo prefixo `cold/` do R2 que a produção usa.

### Documentos frios no pacote

Com a [camada fria](camada-fria.md) da ADR 0010, o conteúdo e o XML original
de uma nota antiga podem estar no bucket frio. O pacote leva a linha da
versão e do original, com a chave, o SHA-256 e o tamanho do objeto, mas não
copia o objeto (decisões 6 e 8 da ADR 0010).

- **Selagem:** o executor lê `coldBucket` na configuração, relê cada objeto
  frio e confere o SHA-256. Grava a lista imutável `cold-documents.txt` ao
  lado do pacote antes do manifesto, que leva `coldDocuments` (bucket,
  contagem e SHA-256 da lista). Objeto ausente ou alterado impede a selagem.
- **Backup:** confere a lista pelo hash do manifesto e cada objeto no bucket
  frio.
- **Lock:** antes de selar, o executor estende o lock das notas frias de
  Produção até o `retainUntil` do pacote, com uma regra por organização e
  ano de guarda (`archive-<runId>-<ano>`) e `CLOUDFLARE_API_TOKEN`
  ([lock da camada fria](camada-fria.md#lock)).
