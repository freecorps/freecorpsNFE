# Camada fria dos documentos

Este guia descreve a passagem do conteúdo das notas para a camada fria da
[ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md), fase C1
([#689](https://github.com/freecorps/freecorpsNFE-arquivo/issues/689)). **A passagem
está ligada em produção** (`elated-possum-295`) desde 02/11/2026, por
autorização do dono registrada na #689, com o bucket
`freecorpsnfe-cold-documents` e regras de lock até 2033. A extensão anual das
regras está na [#739](https://github.com/freecorps/freecorpsNFE-arquivo/issues/739).

## O que a passagem faz

Uma nota fica quente por 3 meses no plano `free` (o Sandbox, desde a #708) e
por 12 meses em qualquer outro plano, inclusive a organização sem plano. A
contagem começa na entrada da nota na plataforma (`fiscalDocuments.createdAt`),
e vale o plano em vigor no momento da varredura. Passado esse prazo, o blob de
cada versão publicada (o gzip da fase B) e o XML original da nota vão, byte a
byte, para o bucket da camada fria e saem do armazenamento de arquivos do
Convex.

Ficam no banco a linha da nota, a listagem, o cartão e a chave de
deduplicação. O detalhe, os itens, as versões, os eventos e o original são lidos
do bucket, com o SHA-256 conferido em toda leitura. Um objeto ausente ou
divergente responde `UNAVAILABLE` (503), e a leitura nunca cai para outra
cópia. O mesmo vale para o bucket que não responde no prazo de cada chamada
(`COLD_DEADLINE_MS`, que inclui o corpo) e para o objeto maior que o tamanho
guardado na linha, cuja leitura para nesse tamanho. Um objeto indisponível no
reprocessamento é falha temporária, repetida, e não original perdido. Na
projeção fiscal, o bucket que não responde faz a projeção recomeçar uma vez; se
falhar de novo, ela fica `unavailable`, sem trocar a situação que já existia,
até a próxima publicação ou um novo pedido.

Uma nota não passa enquanto a organização tem um run da ADR 0009 fora de
`hot` ou uma retenção legal ativa, nem enquanto a nota tem versão em
processamento, versão publicada sem blob ou blob que o escritor não conseguiu
reler e verificar (veja [Encontrar e reparar](#encontrar-e-reparar)). A
varredura seguinte confere de novo.

Vai para o bucket só o original que é da nota. O lote de NFS-e e as suas
entradas, que dividem o arquivo do lote, ficam quentes, assim como qualquer
original compartilhado, sem impedir a nota de ficar fria. O original frio fica
em exatamente um lugar, sem `storageId`. Quando a nota fica fria, o PDF guardado
do DANFE sai, e o próximo download o gera de novo a partir do original no
bucket. As notas que ficaram frias antes de o original passar a ir junto
mantêm o original quente; uma nota assim volta à passagem se for posta em
`moving` com `coldClaimedAt: 0`.

## Configuração

| Variável                         | Valor                                                     |
| -------------------------------- | --------------------------------------------------------- |
| `FNFE_COLD_TIER`                 | `enabled` liga a passagem; qualquer outro valor a desliga |
| `FNFE_COLD_R2_ENDPOINT`          | `https://<conta>.r2.cloudflarestorage.com`                |
| `FNFE_COLD_R2_BUCKET`            | O bucket próprio da camada fria, sem outro conteúdo       |
| `FNFE_COLD_R2_ACCESS_KEY_ID`     | Token S3 com leitura e escrita restritas a esse bucket    |
| `FNFE_COLD_R2_SECRET_ACCESS_KEY` | Segredo do mesmo token, guardado no cofre                 |
| `FNFE_COLD_LOCKED_THROUGH`       | Último ano de guarda com regra de lock confirmada         |

As quatro variáveis do bucket vão juntas: com só parte delas, a leitura de
uma nota fria falha com erro de configuração. Sem `FNFE_COLD_TIER=enabled` e
sem o bucket, a passagem não roda.

## Como a passagem roda

Não há cron registrado, porque o smoke da publicação exige zero crons. Depois
de ligar o gate, o operador inicia a primeira varredura:

```sh
cd platform
npx convex run coldTier:start
```

A resposta é `started`, `running` (já há uma varredura em curso, com o próximo
passo agendado) ou `disabled` (gate desligado ou bucket sem configuração). Cada
varredura que termina agenda a seguinte para um dia depois. Rodar `start` à mão cancela a próxima varredura
agendada, e assim só existe uma cadeia. Uma cadeia que para sozinha é
[reiniciada pelo vigia](#varredura-parada).

Para cada nota elegível, uma action registra a intenção de cada objeto, grava,
relê do bucket, compara os bytes e só então aponta a linha para o objeto. O
arquivo quente sai uma hora depois, para os leitores que já tinham selecionado
a versão. A nota só fica `cold` quando todas as versões publicadas e todos os
seus originais estão no bucket; até lá fica em `moving`, que conta como quente.

Antes de gravar, a action lê a chave. Se o objeto já está lá com o mesmo
SHA-256 e o mesmo tamanho, ela não grava de novo e só confere a releitura.
Isso importa em Produção: o lock do ano de guarda recusa sobrescrever a
chave, e um objeto gravado e não vinculado por uma passagem anterior fica no
bucket até o fim do lock. Uma gravação que estoura o prazo pode ter acontecido:
nada é vinculado, o arquivo quente fica, e a passagem seguinte encontra o
objeto pela mesma leitura. Uma falha deixa a nota em `moving`, e a varredura
retoma depois; o que já foi vinculado fica.

Dois casos não convergem antes do fim do lock: um objeto diferente na chave
recebe 409 do bucket em cada varredura de Produção, e um vínculo recusado
porque o conteúdo ganhou outra chave deixa o objeto antigo esperando a coleta.
No primeiro, a nota fica em `moving`, e uma organização com nota em `moving`
não recebe aviso nem é congelada pela ADR 0009 (`ARCHIVE_COLD_TIER_MOVING`).
Com notas só `cold`, ela é arquivada como qualquer outra: o pacote referencia
os objetos frios pelo hash
([arquivo econômico](arquivo-economico.md#documentos-frios-no-pacote)).

O estado da varredura fica em `coldTierSweeps`, com contagens por motivo
([consulta](#varredura-parada)). Uma nota reclamada que não está pronta é
devolvida pela action, que registra o motivo no log da função.

## Ritmo e atraso

A varredura lê uma página de 16 notas por minuto, com ou sem nota a mover:
perto de 23 mil notas por dia. Uma varredura percorre toda nota recebida que
entrou há mais de 3 meses e ainda não está fria. Entram nessa conta, e são
relidas a cada varredura, as notas que continuam quentes: as de 3 a 12 meses
nos planos de 12 meses, as de organização com retenção legal ou run da ADR
0009 e as que ainda não podem passar (por exemplo, sem o ano de lock
confirmado). A nota emitida pela plataforma nunca esfria e fica fora do
intervalo lido (prova: `platform/convex/coldTier.test.ts` › "goes over no
emitted note: the received one behind a page of them moves in the first"). A
exceção é a nota capturada que esfriou antes de a emissão dela concluir (#1346):
ela já está fria, e a varredura só termina a passagem que uma versão nova reabrir.

A varredura seguinte começa um dia depois do fim da anterior. O atraso, do fim
da janela quente até a nota ser reclamada, depende da janela. Na de 12 meses,
conferida a cada página, é no máximo a duração da varredura mais um dia. Na de
3 meses, chega a duas durações mais um dia: a data-limite é a do início da
varredura, então a nota que completa 3 meses logo depois espera a varredura
seguinte e, por ser das mais novas, sai no fim dela.

| Notas recebidas no intervalo | Duração da varredura | Atraso máximo, 12 meses | Atraso máximo, 3 meses |
| ---------------------------- | -------------------- | ----------------------- | ---------------------- |
| 1 mil                        | cerca de 1 hora      | 1 dia                   | 1,1 dia                |
| 25 mil                       | 1,1 dia              | 2,1 dias                | 3,2 dias               |
| 100 mil                      | 4,3 dias             | 5,3 dias                | 9,7 dias               |
| 500 mil                      | 21,7 dias            | 22,7 dias               | 44,4 dias              |

Os números saem do ritmo configurado, não de medição em produção.

O atraso adia só a economia de armazenamento: até passar, o original e o
conteúdo continuam guardados no Convex. Para medir a duração real, compare
`startedAt` com `updatedAt` de uma varredura `done` na
[consulta](#varredura-parada). `counts` diz quantas notas ficaram quentes pela
janela, por retenção legal ou por run da ADR 0009; a que foi reclamada e
devolvida conta como `claimed`, com o motivo no log. Se o atraso incomodar, o ajuste é o ritmo (`STEP_DOCUMENTS` e
`STEP_SPACING_MS` em `coldTier.ts`), que não exige migração.

## Varredura parada

Cada passo agenda o seguinte, então um passo que falha de vez encerra a cadeia.
Para ver a última varredura, com a chave de deploy:

```sh
cd platform
bunx convex run operatorSummary:coldTier
```

A resposta traz só estado, datas e contagens. A idade é a hora atual menos
`updatedAt`, o fim do último passo: a query não lê o relógio. `chain` diz se há
execução à vista:

| `chain`         | O que quer dizer                                                                 |
| --------------- | -------------------------------------------------------------------------------- |
| `off`           | Gate desligado ou bucket sem configuração                                        |
| `misconfigured` | Gate ligado e variáveis do bucket incompletas ou inválidas: nada roda            |
| `never_started` | Gate ligado, sem a primeira varredura; rode `coldTier:start`                     |
| `scheduled`     | O próximo passo ou a próxima varredura está agendado                             |
| `stopped`       | Gate ligado e nada agendado: a cadeia parou; `coldTier:start` a reinicia na hora |

O vigia (`coldTier.watch`) roda dentro da
[varredura de recuperação das operações](../plataforma/OPERATIONS.md#varredura-e-alertas-de-operação),
a cada 5 minutos, sem cron. Ele reinicia a cadeia parada quando a varredura
seguinte já deveria ter começado: um dia depois do início da varredura que
parou no meio, ou do fim da que terminou. Antes disso, só a consulta mostra a
parada. Uma execução atrasada, ainda na fila do Convex, não conta como parada
(prova: `platform/convex/coldTier.test.ts` › "leaves alone a sweep never
started, one just started and one whose next run is late").

Com as variáveis do bucket inválidas, o vigia não reinicia nada e manda o e-mail
`ColdTierMisconfigured em coldTier:watch`, um só enquanto a configuração
continuar inválida; corrigidas, a cadeia volta no prazo acima ou, na hora, com
`coldTier:start`.

Reiniciar é seguro porque a varredura recomeça da primeira página com outra
geração: o passo atrasado da anterior não faz nada, e a nota já reclamada é
pulada (prova: `platform/convex/coldTier.test.ts` › "keeps a single chain when
it starts one again, and a late step of the old one does nothing"). Um passo que
falha sempre é tentado uma vez por dia, não em laço, e cada reinício manda à
Freecorps o e-mail de
[erro inesperado](monitoramento.md#erro-inesperado) `ColdTierSweepStopped em
coldTier:watch` (prova: `platform/convex/coldTier.test.ts` › "starts again once a
day a sweep whose step fails for good, telling the operator, until it passes").
Ao recebê-lo, procure no log do Convex a falha de `coldTier:step` ou
`coldTier:start` anterior à linha `chain_rearmed`; se o e-mail se repete a cada
dia, o passo falha sempre e precisa de correção. Sem falha no log, a causa foi o
gate religado sem `coldTier:start`.

Só `coldTier:start` arma o vigia. Uma cadeia já parada antes da #1261 pode não
ser vista por ele num deployment sem operação nem monitor: rode a consulta depois
do deploy e `coldTier:start` se ela disser `stopped`.

## Desligar

Remova `FNFE_COLD_TIER` ou troque o valor por outro diferente de `enabled`.
Os passos e as actions já agendados conferem o gate e não fazem nada, e a
cadeia de varreduras termina; o vigia não a reinicia com o gate desligado
(prova: `platform/convex/coldTier.test.ts` › "with the gate off, starts nothing
and lets the recovery sweep end; on again, the watch starts it"). Ao religar,
rode `coldTier:start`: a varredura recomeça na hora, mesmo que a anterior tenha
parado no meio. As notas que já estão frias continuam sendo
lidas do bucket enquanto as quatro variáveis do bucket existirem. **Não remova
as credenciais do bucket com notas frias**: elas ficariam indisponíveis.

## Expurgo

Quando a guarda fiscal expurga uma versão fria ou um original frio, ela grava
o objeto em `coldObjectDeletions`, na mesma transação. A próxima varredura agenda
`coldTierWorker:collect`, que apaga esses objetos do bucket. Uma exclusão que o
bucket recusa, pelo lock ou por indisponibilidade, ou não responde no prazo
volta para a fila com o horário da próxima tentativa em `requestedAt`: depois do
lock e com um atraso que cresce a cada recusa, até um dia. A coleta agenda a si
mesma para quando a próxima exclusão vence, sem cron, com uma só rodada agendada
por vez; se a action cai no meio, uma rodada de segurança retoma esta fila em 15
minutos (os [órfãos](#objetos-órfãos) esperam mais). Com o gate desligado, ela não
apaga nem se agenda; a primeira varredura depois de religar retoma a fila.

## Backup

Os objetos frios ficam fora do export do Convex. O banco guarda a chave, o
SHA-256 e o tamanho de cada objeto frio e vai cifrado no snapshot, e o
manifesto do backup amarra a lista desses objetos
([backup.md](backup.md#documentos-frios-da-adr-0010)).

Antes de ligar o gate:

1. Acrescente `"coldTier": { "bucket": "<bucket frio>" }` em
   `deploy/offsite-backup.json`. Sem isso, o snapshot com nota fria falha.
2. Crie um token R2 **Object Read only** restrito ao bucket frio e grave-o
   nos secrets `R2_COLD_READ_ACCESS_KEY_ID` e `R2_COLD_READ_SECRET_ACCESS_KEY`
   do environment `offsite-backup`. O snapshot e
   a conferência leem o bucket frio só com ele; o token de escrita do backup
   não ganha acesso ao bucket frio. Sem esses secrets, o backup usa as
   próprias credenciais R2, que então precisam de leitura no bucket frio.
3. Acrescente `"coldBucket": "<bucket frio>"` na configuração do executor do
   arquivo econômico (`scripts/cold-tier/cold-archive.mjs`) e defina as mesmas
   `R2_COLD_READ_*` ao rodá-lo. Sem leitura no bucket frio, o pacote de uma
   organização com nota fria não é selado.
4. Grave as regras de lock e defina `FNFE_COLD_LOCKED_THROUGH`, como na seção
   [Lock](#lock).

## Lock

O R2 não tem prazo de retenção por objeto, só regras por prefixo. Por isso, a
chave leva o que o lock precisa:

- `documents/production/guard-<ano>/<organização>/…` para Produção. O ano é
  aquele em que termina a guarda da nota pela D01: 31/12 do quinto ano depois
  da emissão, em Brasília, ou da entrada na plataforma quando o cartão não tem
  data. O original usa o maior ano entre as versões que o leem.
- `documents/sandbox/<organização>/…` para Sandbox, sem lock, para não impedir
  o expurgo antecipado da organização sem Produção.

Cada ano de guarda tem uma regra de lock por data, que vence em 01/01 do ano
seguinte, às 00:00 de Brasília. Para gravar as regras, use um token da API do
Cloudflare com administração do R2:

```sh
CLOUDFLARE_API_TOKEN=<token> node scripts/cold-tier/cold-tier-locks.mjs --through 2033
```

O script acrescenta as regras que faltam do ano corrente até `--through`, ou
as estende. Nunca encurta nem remove uma regra, e relê as regras depois de
gravar. Defina então `FNFE_COLD_LOCKED_THROUGH` com o mesmo ano. Uma nota de
Produção cuja guarda termina depois desse ano fica quente: nenhum objeto vai
ao bucket sem a regra do seu ano. Renove as regras antes de virar o ano.

O pacote da ADR 0009 que referencia notas frias estende o lock delas até o
`retainUntil` do pacote, com uma regra por organização e ano de guarda
(`archive-<runId>-<ano>`), conferida antes da selagem
([arquivo econômico](arquivo-economico.md#documentos-frios-no-pacote)). O
executor usa o mesmo `CLOUDFLARE_API_TOKEN`.

## Na REST, no SDK e no console

A REST e o SDK não mudam: o contrato v1 já foi publicado, e o gate de
compatibilidade recusa qualquer campo novo num schema existente sem uma
versão major. Só o console mostra na listagem que a nota está
em guarda de longo prazo.

## Objetos órfãos

A intenção registrada em `coldObjectUploads` antes de gravar é apagada pelo
vínculo. Uma intenção que sobra por mais de um dia (a action caiu, o vínculo
foi recusado ou a passagem parou antes de gravar) entra na coleta junto com a fila de
expurgo:

- se uma versão ou um original aponta para a chave, só a intenção sai;
- se a chave ainda está no lock do seu ano de guarda, a coleta espera o fim
  do lock; se a próxima passagem da nota encontra ali o mesmo objeto que
  gravaria, ela o vincula sem gravar de novo;
- senão, o objeto é apagado e a intenção sai.

Enquanto a coleta apaga uma chave, uma nova gravação da mesma chave é
recusada, e a nota volta para a varredura seguinte. O órfão fica com uma coleta
só: uma segunda exclusão da mesma chave, ainda a caminho, apagaria o objeto que
uma nova passagem já vinculou. A exclusão que o bucket recusa é tentada de novo
na primeira coleta depois de um dia. A que fica sem desfecho (prazo, rede, erro
5xx ou a action que caiu) ainda pode acontecer depois: a chave continua recusada
para gravação, e outra coleta só pega o órfão depois de 30 minutos, no mais
tardar na varredura do dia seguinte.

## Na reidratação

Quando uma organização arquivada pela ADR 0009 é reidratada, só a janela
quente do plano volta ao armazenamento de arquivos do Convex (ADR 0010,
decisão 5, fase C2). As notas mais antigas voltam com o resíduo inteiro no
banco e com o conteúdo e o original no bucket frio, em `cold`. A janela é a
mesma da varredura, com o plano em vigor no começo da reidratação.

O executor do arquivo econômico não grava no bucket frio: depois das linhas,
cada lote sobe ao Convex e passa por esta mesma passagem, reivindicada pelo
run da reidratação. O arquivo quente sai na hora, porque a organização
continua fora de alcance até o fim da reidratação. Valem as mesmas condições
da varredura: com retenção legal ativa, o gate desligado ou sem bucket, tudo
volta quente, e a nota de Produção cujo ano de guarda passa de
`FNFE_COLD_LOCKED_THROUGH` volta quente.

A varredura diária não toca na organização enquanto o run não voltar a
`hot`. Depois disso, ela move as notas que a reidratação deixou quentes,
quando puderem passar. O procedimento está em
[arquivo-economico.md](arquivo-economico.md#etapa-fria-adr-0010-c2).

## Encontrar e reparar

A migração da fase B (o blob `document-content/1`) rodou uma vez em cada
deployment e saiu do código em 07/12/2026 (#62). Hoje o escritor de cada versão
publicada grava o blob, relê pelo codec, marca `contentVerifiedAt` e retira a
cópia em linha (`lib/documentContentCleanup.ts`). Uma versão publicada sem
blob (grande demais, com itens fora de posição ou depois de três falhas do
escritor) guarda a cópia em linha e é lida dela: é estado normal, não
pendência.

Uma versão com blob vinculado e sem `contentVerifiedAt` guarda a cópia em linha
e fica quente: a camada fria não move blob sem verificação. A nova tentativa do
escritor repara esse caso, e a cópia só sai se ainda codificar para o hash do
blob. Não têm nova tentativa automática o escritor que morre entre o vínculo e
a verificação, a versão de nota grande gravada antes da correção da #940 e a
versão de organização sob custódia do arquivo econômico (o log registra
`not verified: organization in custody`).

Confira o alvo antes de cada comando. Execute em `platform/`, com `<arquivo>`
contendo a linha `CONVEX_DEPLOY_KEY=...` do alvo, fora de qualquer
repositório. Em produção, use só a chave de deploy de produção, por
`--env-file`, nunca por variável do terminal.

A consulta `importProcessing:unverifiedContent` só lê e lista as versões
publicadas com blob vinculado, sem `contentVerifiedAt` e com a cópia em linha:

```sh
bunx convex run --env-file <arquivo> importProcessing:unverifiedContent '{"paginationOpts":{"cursor":null,"numItems":100}}'
```

Uma página pode voltar com menos entradas, ou nenhuma. Repita com o
`continueCursor` devolvido no lugar de `null` até `isDone` ser `true`. Uma
versão substituída por reprocessamento continua listada, com `current: false`;
repará-la só libera a cópia em linha.

Para cada versão listada, rode o escritor de novo:

```sh
bunx convex run --env-file <arquivo> importProcessing:storeContent '{"versionId":"<versão>","attempt":1}'
```

Numa versão com `inCustody: true`, espere a restauração da organização. A
restauração recria as linhas com `_id` novo e guarda o antigo só em
`originId`, e `storeContent` com o id antigo não faz nada. Depois da
restauração, rode a consulta de novo e use os ids que ela listar.

Para confirmar, rode a consulta de novo: a versão não deve mais aparecer. Se a
releitura falhou, as tentativas 2 e 3 do escritor ainda podem estar na fila
por alguns segundos. Repetir a execução numa versão já verificada não muda
nada. Se o blob não ler ou diferir da referência em toda execução, reprocesse o
documento a partir do XML original: o reprocessamento publica uma versão nova,
com o seu próprio blob.
