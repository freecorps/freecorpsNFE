# Operações persistidas

Contrato B05 da gestão de operações em `platform/convex`. O domínio reserva uma operação e
seu agendamento na mesma mutation. As operações usam Workpool 0.4.13 com
três componentes distintos: importação 4, captura 2 e webhook 4 execuções
simultâneas. A exportação tem um quarto pool próprio, `exportPool`, com 2, e a
emissão NFS-e (workload `issuance`, tarefas `documents.issue` e
`documents.cancel`) usa `issuancePool`, com 2; veja [ISSUANCE.md](ISSUANCE.md).
O blob de conteúdo de cada versão publicada (ADR 0010, B4) passa por
`contentPool`, com 2, inclusive nas novas tentativas do writer. Cada writer
regrava os totais de estoque da organização em `capacityTotals`; sem o
limite, um lote importado disparava um writer por versão ao mesmo tempo, e os
conflitos de escrita nessas linhas esgotavam as retentativas. Desde a #579 os
totais ficam em faixas ([USAGE.md](USAGE.md#estoque-e-tráfego)), e os writers
só disputam uma linha quando sorteiam a mesma faixa.
Estes limites são por deployment e carga, não por organização.

## Identidade e autorização

`operations.reserve` é interna. O módulo consumidor fornece a tarefa, os
seletores autorizados, a chave da solicitação e JSON limitado a 32 KiB.
Referências de executor, reconciliador e checkpoint vêm exclusivamente do
servidor. Não existe endpoint público para escolher uma função arbitrária.

A reserva usa organização + projeto + nome da operação lógica + chave. O que
pessoas pedem no console usa o projeto do console da organização
([ADR 0005](../adr/0005-console-sem-projeto.md)); a reserva recusa operação de
pessoa em projeto de integração.
O hash SHA-256 cobre o JSON canônico, empresa e ambiente. A ordenação das
propriedades de objetos não altera o hash; arrays e tipos continuam distintos.
Pedido equivalente recupera o mesmo ID. Divergência produz
`IDEMPOTENCY_CONFLICT`, HTTP 409 via `publicError`
(`platform/convex/lib/publicErrors.ts`).
Identidade documental e SHA-256 dos bytes pertencem à importação XML e não substituem
o hash do pedido. As reservas não expiram nesta entrega.

Toda entrada revalida o ator, empresa e ambiente; para chaves, também projeto e
concessão vigente, inclusive ao recuperar uma resposta reservada. Execução
confere também as épocas do projeto e da concessão registradas na aceitação;
o projeto do console não tem concessão e registra época 0. Revogar e conceder
novamente não ressuscita trabalho antigo. A chave que aceitou o trabalho
precisa continuar válida para iniciar o próximo passo. Nenhum segredo da
chave fica na operação.

Na importação XML, a reserva pelo painel usa a sessão humana autorizada, sem criar uma
chave de API fictícia, no projeto do console. Registra membership e versão de
acesso à empresa. Execução confere papel com escrita, membership e essa versão,
além da época do projeto. `recordOutcome` revalida acesso antes de aceitar o resultado;
revogação após `beginEffect` pausa o trabalho. As provas de ambas as entradas
estão em `platform/convex/imports.test.ts`, em
`platform/convex/importsUpload.test.ts` e no recorte importação XML.

### Empresa arquivada

Uma empresa está arquivada enquanto `companies.archivedAt` existe, e só
[arquivar e reativar](COMPANIES.md#arquivar-e-reativar) (#1040) gravam o campo.
A regra fica em `lib/companyArchive.ts` e separa duas perguntas:

- **Admitir trabalho novo.** `reserve` recusa com `COMPANY_ARCHIVED` (409),
  depois do acesso e da resposta idempotente. Passam a importação cujo lote já
  foi aceito, o cancelamento de NFS-e e NF-e e a inutilização, que têm prazo
  fiscal, e a conferência de uma ciência incerta. As escritas que não passam
  por `reserve` (cadastro, certificado, perfis e numeração, primeiros passos,
  reserva de importação, leitura do documento refeita a pedido, leitura da
  distribuição pelo operador, acesso do projeto, chave, destino de webhook,
  conexão e pagamento Stripe, monitor, liberação fiscal, transferência recebida
  e perda aceita na captura) chamam `refuseArchived` depois do próprio acesso,
  para quem não alcança a empresa receber a mesma resposta de antes (prova:
  `platform/convex/archivedCompanyDoors.test.ts` › "REST: lote novo recebe 409,
  e chave de outra organização ou projeto não descobre o estado"). Ligar é
  recusado; desligar, revogar, retirar uma liberação e o corte da Freecorps
  passam sempre.
- **Continuar sem `reserve`.** `continueOperation` não confere o arquivamento,
  porque publica o que já foi aceito. Quem a usa para consultar a fonte confere
  antes: a perda aceita na captura de uma integração (`acceptGap`) é recusada, e
  a busca do XML depois da ciência (`openXmlSearch`) não abre, com a ciência
  registrada. A próxima consulta da captura não confere nada, porque arquivar
  pausa os streams.
- **Desligar o que rodaria sozinho.** `stopCompany` (`companyStop.ts`), que o
  comando de arquivar chama na mesma transação, retira as três liberações
  fiscais, pausa todos os streams e para os monitores da empresa. Não confere
  acesso: quem a chama confere antes. O critério é a liberação gravada,
  não a que vale na hora: num corte geral ela já lê como retirada, e deixá-la
  gravada religaria a arquivada na volta da chave (prova:
  `platform/convex/companyStop.test.ts` › "com as chaves gerais desligadas,
  a retirada grava, e a volta das chaves não religa").
- **Concluir trabalho aceito.** A retomada de operação pausada passa quando ela
  está em `response` ou `checkpoint`, quando está incerta e quando a carga é
  `import`, que só lê originais guardados: o reprocessamento de recusas espera
  em `ready` entre páginas, com cursor e filhos já gravados. Consulta à fonte ou
  emissão pausada em `ready` sem incerteza sairia pela primeira vez, e a
  retomada é recusada. `observability.operation` responde em `resumeDenial` o
  motivo de qualquer recusa da retomada, pela mesma regra do comando, e a origem
  da operação: o painel só oferece o que o servidor aceitaria. Uma
  tarefa nova que consulte a fonte ou o fisco não pode usar a carga `import`;
  ler o original já guardado, inclusive no R2, pode.

A operação incerta consulta antes de tudo e, se a consulta provar a ausência,
pode reenviar os mesmos bytes: é o fim do pedido já aceito, não um pedido novo.
Isso vale no sandbox e na homologação. Em `production`, reenviar uma emissão
NFS-e exige a liberação valendo; retirada, a operação só consulta (prova:
`platform/convex/lib/issuanceProductionReconciliation.test.ts` › "timeout e gate
desligado: a consulta não acha e nada é reenviado até religar").

A chave de idempotência é do projeto. Na emissão, só conta como repetição a
operação da mesma empresa e ambiente; a chave usada por outra empresa recebe
`COMPANY_ARCHIVED`, como uma chave nova.

A resposta idempotente de `reserve` não dispensa o que cada domínio confere
antes dela: repetir um pedido de NFS-e em `production` com a liberação retirada
continua respondendo `ISSUANCE_PRODUCTION_DISABLED`, arquivada ou não.

As listas e buscas de empresas do painel deixam a arquivada de fora, menos
`projects.companies`, que a devolve com `archived` para dar para revogar o
acesso; plano, encerramento, exportação e custódia leem todas. Um leitor novo de `companies`
por organização escolhe o índice por essa pergunta: `by_organizationId` para
todas, `by_organizationId_and_archivedAt` para as ativas. O que as telas fazem
com a arquivada está em
[frontend.md](../desenvolvimento/frontend.md#contexto-de-empresa).

Os helpers de acesso e a execução não consultam o arquivamento: leitura e
trabalho aceito continuam (prova: `platform/convex/issuanceDocument.test.ts` ›
"empresa arquivada: a nota autorizada antes é publicada e ainda se cancela
(#1040)").

Pessoas usam Better Auth e `humanAccess`/`memberAccess`, sem concessão de
projeto. Consultam operações de qualquer projeto da empresa, mas só pausam e
retomam as do projeto do console; a operação de uma integração responde
`INTEGRATION_RECORD` e é gerida por ela (`POST /v1/operations/:id/pause|retry`).
Owner/admin alcançam todas as empresas da organização; operator, as empresas
concedidas a ele; viewer consulta, sem intervenção. Developer só
alcança operações de projetos que administra, pela concessão desse projeto, e
só intervém em trabalho com `webhooks:manage`. A retomada ainda passa pela
revalidação de execução: uma operação aceita por chave depende da chave e da
concessão do projeto dela.
Quem chega pelo id de uma operação, de um lote de importação ou de uma
exportação sem ser membro ativo da organização dela (login sem membership,
membro removido, outra organização) recebe `NOT_FOUND`, a mesma resposta de
um id inexistente (`requireMembership` com `outsider: "NOT_FOUND"`).

Depois da reativação de uma organização do arquivo econômico, as rotas de
operação aceitam o ID anterior, resolvido pelo mapa da organização da chave,
e respondem a operação atual com `originalId`, o primeiro ID
([SDK.md](../v1.0/SDK.md#ids-depois-da-reativação)). A repetição de um pedido
com a mesma chave de idempotência compara o ID como foi enviado e devolve a
operação sob o ID novo.

## Estados e posse da execução

O diagrama mostra os estados que o painel e a API devolvem e as transições
do [modelo verificado](#modelo-verificado-do-ciclo), uma seta por ação do
modelo que muda o estado:

```mermaid
stateDiagram-v2
    [*] --> queued: reserva e agendamento
    queued --> running: claim autorizado
    retry_wait --> running: claim na janela
    reconciling --> running: claim do reconciliador
    queued --> paused: pausa
    retry_wait --> paused: claim com tentativas esgotadas ou pausa
    reconciling --> paused: claim com tentativas esgotadas ou pausa
    queued --> retry_wait: recuperação de job perdido
    running --> succeeded: resposta, checkpoint e publicação
    running --> failed: recusa definitiva
    running --> retry_wait: falha transitória ou lease perdida antes de calling, sem incerteza anterior
    running --> reconciling: efeito incerto, ausência observada ou lease perdida em calling
    running --> paused: orçamento esgotado, sem reconciliador, abandono, pausa ou espera por operação pausada
    paused --> retry_wait: retomada sem incerteza ou da operação esperada
    paused --> reconciling: retomada de efeito incerto
    succeeded --> [*]
    failed --> [*]
```

`retry_wait` e `reconciling` também voltam a si mesmos quando a recuperação
encontra o job do pool perdido, sem setas próprias no desenho. Uma operação em
`running` com resposta ou checkpoint gravado e lease perdida volta a
`retry_wait`, pois a resposta gravada encerrou a incerteza, e retoma do
estágio gravado, sem repetir a chamada externa. Uma falha transitória de uma
operação já incerta volta a `reconciling`, não a `retry_wait`.

Cada claim recebe generation + fence e lease de 60 segundos. Todas as
gravações de resultado exigem a geração e o fence atuais, estado running
e lease ainda válida. Resultado tardio é recusado inclusive antes de a
recuperação criar outra geração. Pausar invalida a geração e cancela trabalho
pendente; uma chamada externa que já começou pode terminar.

As etapas persistidas são ready, calling, response e checkpoint. A mutation
`beginEffect` revalida acesso antes de passar para calling, e `recordOutcome`,
`checkpoint` e `publish` revalidam de novo antes de gravar, com ou sem
certificado. Acesso perdido em qualquer desses passos pausa com
`ACCESS_REVOKED` sem publicar: uma chave revogada entre o checkpoint e a
publicação deixa a operação parada em checkpoint, sem recibos. Na emissão e no
cancelamento, o A1 fixado deixa de ser conferido quando o fisco já respondeu:
nada mais é enviado, e a nota que existe lá precisa do documento aqui mesmo que
o A1 vença ou seja trocado (#1066). As demais conferências continuam, e o cofre
não abre nessas etapas. O executor recebe
operationId, generation, fence e request. O reconciliador recebe o mesmo
contrato e deve consultar o efeito anterior, sem retransmitir implicitamente.

O domínio pode fornecer `onSucceeded`, uma mutation interna executada na mesma
transação que grava `state: succeeded` e os recibos finais. A importação XML usa esse
callback para indexar versões visíveis no histórico. Não aceita referências
vindas do cliente e não chama efeitos externos.

A operação grava os nomes de executor, reconciliador, checkpoint e
`onSucceeded` como texto (`módulo:função`), resolvidos só na hora de rodar.
`platform/convex/operationTasks.test.ts` guarda a lista de todo nome que uma
operação pode ter gravado e exige que cada tarefa exportada pelo produto use
só nomes dela. Cada nome da lista precisa existir como função interna, action
no executor e no reconciliador e mutation no checkpoint e no `onSucceeded`,
com os argumentos e tipos que o protocolo passa. Renomear ou remover uma
dessas funções quebra as operações pendentes que gravaram o nome antigo:
mantenha o export antigo como alias e só tire o nome da lista depois de migrar
ou encerrar essas operações.

| Resultado do adaptador | Comportamento                                                      |
| ---------------------- | ------------------------------------------------------------------ |
| success + response     | Persiste resposta limitada a 32 KiB; avança para checkpoint        |
| transient + code       | Retenta com backoff, somente quando o adaptador comprova segurança |
| uncertain + code       | Usa reconciliador; sem reconciliador, pausa                        |
| wait + code            | Espera o horário pedido e devolve a tentativa                      |
| absent + code          | Ausência observada mantém reconciliação; não libera execução       |
| definitive + code      | Encerra com falha definitiva                                       |

A espera sem horário, por outra operação que está pausada, para a operação em
`paused` nos mesmos termos do `wait`, sem gastar tentativa nem contar falha
(`waitOperation` com `notBefore` nulo). Ela volta à fila sozinha quando a outra
é retomada, salvo se `POST /v1/operations/:id/pause` a pausar antes; o painel só oferece
retomá-la. Só o evento de CT-e capturado a usa
([CAPTURE.md](CAPTURE.md#captura-de-ct-e-no-sandbox-542)).

Falha transitória e ausência observada pelo reconciliador preservam a incerteza.
Uma chamada antiga pode produzir o efeito depois da consulta. Mesmo que o
worker termine, a fonte pode continuar processando a requisição. Este protocolo
nunca retorna da reconciliação para a execução original; ele consulta novamente
ou pausa ao esgotar o orçamento. Exceção ou queda
durante calling também exige reconciliação. Não há promessa de exactly-once
para efeitos externos. Adaptadores precisam respeitar o fence e a janela
antes de cada novo efeito; a infraestrutura não cancela uma requisição já enviada.

O checkpoint opcional é uma mutation interna que recebe operationId e
response. Suas escritas e a passagem para checkpoint são uma transação sob
o fence atual. Ela deve aplicar as regras de identidade documental do módulo.
A publicação cria um recibo lógico de resultado e um de consumo por operação,
atomicamente com succeeded. São recibos da operação, ainda sem agregação de
cobrança ou entrega de outbox. Tentativas têm registros distintos.

## Escritas dos domínios

Só `operations.ts` e `lib/operationCore.ts` escrevem na tabela `operations`.
Um domínio que precisa mexer na sua operação usa um destes helpers do núcleo,
cada um com a cerca do seu momento:

| Helper                 | Quando                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `abandonBeforeEffect`  | A tentativa não enviou nada (gate, limite de uso, cofre, acesso perdido): volta a `ready` e pausa com o código, mantendo a incerteza que já tinha; `uncertain` a acrescenta quando um envio anterior da mesma operação pode ter chegado à fonte. Só em `running`, de `ready` ou `calling`; em `response` ou `checkpoint` recusa, pois perderia o resultado. Recusa também a tentativa cujo uso do certificado o cofre já encerrou (`certificateUse.complete`, com sucesso ou falha): a requisição pode ter saído, e a tentativa só grava o resultado ou é recuperada como incerta. |
| `patchOperationDomain` | Progresso do domínio na tentativa em execução: `usageCaptureKey`, `captureReservation` e `refusalSweep`. Estado, estágio, geração e fence ficam fora do tipo.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `endManifestOperation` | Só a [ciência](CAPTURE.md#ciência-da-operação-590) (`nfe.manifest`): encerra em qualquer estado vivo, sem `recoveryAt` nem incerteza, que nela mora nos envios. `pauseOperation` termina aqui para essa tarefa, que nunca fica em `paused`.                                                                                                                                                                                                                                                                                                                                        |
| `setResult`            | Reescreve o DTO do resultado no checkpoint (`stage: "response"`) ou depois do sucesso, como no `onSucceeded`, até 32 KiB.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `continueOperation`    | Cria a operação seguinte com o ator e as épocas da que a pediu.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`operationWrites.test.ts` reprova `db.patch`, `db.replace`, `db.insert` ou
`db.delete` com a tabela `"operations"` em qualquer outro módulo, e a forma
antiga sem tabela (`db.patch(id, ...)`) em qualquer módulo; os testes e
`testing/` montam estado sintético e ficam fora da varredura. As escritas
genéricas de custódia (arquivo econômico, reidratação, purga), que recebem a
tabela numa variável, também ficam fora: movem a linha ou reescrevem suas
referências, sem tocar no protocolo.

## Recuperação e limites

Próxima data, backoff e jitter ficam no banco. O scheduler só entrega ao
Workpool depois da data exata, pois o componente agrupa horários em segmentos.
Nenhuma action dorme aguardando janela. Retry automático do Workpool fica
desativado; o domínio decide se pode repetir ou precisa reconciliar.

Cada operação tem watchdog persistido: `schedule` grava `recoveryAt` e agenda
`recoverOne` para essa data. Trabalho ainda pendente no pool é observado sem
reenfileiramento duplicado. O watchdog não depende de cron, e a
[varredura](#varredura-e-alertas-de-operação) cobre o watchdog que não volta.

O orçamento é de seis chamadas de execução/reconciliação e doze recuperações.
Retomar resposta/checkpoint não repete a chamada externa. Esgotamento pausa;
retry manual não reinicia orçamento nem antecipa a próxima data.

A espera entre duas tentativas dobra a cada uma, até 5 minutos. A base é de
1 segundo, salvo na emissão e no cancelamento NFS-e (`workload: "issuance"`),
cuja base é de 30 segundos (`ISSUANCE_BACKOFF_BASE_MS`, #679): as falhas ali
são do fisco (503, limite de taxa 429, timeout a reconciliar) e duram minutos.
As seis chamadas cobrem então cerca de 17 minutos (60 s, 120 s, 240 s e duas
de 5 minutos, mais o jitter) antes da pausa, em vez do minuto que a base de
1 segundo dava. A espera não muda a regra: uma tentativa incerta volta como
reconciliação e consulta a DPS antes de qualquer reenvio (prova:
`platform/convex/issuanceOutcomes.test.ts` › "com o fisco fora o tempo todo, a
emissão espera minutos entre tentativas antes de pausar (#679)").
Intervenções geram auditoria, sem request, XML, credenciais ou stack.

Operação incerta com reconciliador não fica presa ao esgotar as seis
chamadas. Retomá-la, pelo console ou por `POST /v1/operations/:id/retry`,
concede exatamente uma reconciliação além do limite: `maxAttempts` passa a
`attempts + 1`, o histórico de tentativas fica intacto, o estado vai a
reconciling e a auditoria registra `retry_requested` e `MANUAL_RECONCILE`.
A tentativa roda em modo reconcile, com o reconciliador, nunca com o
executor. Se a incerteza persistir, a operação pausa de novo com
`RECONCILIATION_REQUIRED`; cada retomada consome uma recuperação do
orçamento de doze (`RECOVERY_BUDGET_EXHAUSTED` ao esgotar). Sem reconciliador,
a retomada de operação incerta é recusada com `RECONCILIATION_REQUIRED`;
operação esgotada sem incerteza, com `ATTEMPTS_EXHAUSTED`.

## Varredura e alertas de operação

O watchdog de uma operação pode não voltar: o callback do pool se perde e o
`recoverOne` agendado por `schedule` ou pelo claim (no fim da lease) falha ou
não roda. Antes da #667, nada revisitava a operação depois disso. A varredura
de recuperação (`lib/operationRecovery.ts`) é o apoio desse caso.

**Cadeia, não cron.** `operations.sweep` roda numa cadeia que se reagenda,
como a [supervisão da captura](CAPTURE.md#supervisão-e-alertas-422):
`schedule` arma a cadeia sempre que não há execução pendente ou em andamento,
e cada execução consome a sua geração (`operationRecovery.generation`), de
modo que uma execução atrasada ou duplicada não faz nada. Enquanto alguma
operação tiver `recoveryAt` ou existir cadeia de monitor operacional
(`operationalMonitorRuns`, #679), ou a camada fria estiver ligada e já iniciada
(#1261), ou houver expurgo de encerramento atrasado (#1365), a execução agenda a
seguinte para dali a 5
minutos, ou para 1 segundo depois quando leu um lote cheio. Sem nenhum dos
quatro, a cadeia para, e a próxima operação agendada, o próximo monitor ativado,
o próximo início da varredura da camada fria ou o prazo de expurgo que passar a
arma de novo. `crons.ts` continua vazio e `FNFE_CRONS=off` continua em todos os
perfis, mas a variável não controla a varredura, assim como não controla o
watchdog de cada operação nem a supervisão da captura: a varredura roda em
todo deployment com operação viva, inclusive no sandbox hospedado, porque sem
ela uma operação cujo watchdog se perdeu fica parada para sempre. Ela não consulta fonte externa, não antecipa
`nextAttemptAt` nem janela da fonte e não reinicia orçamento: só faz o que o
watchdog de cada operação já faria.

Diferente da supervisão da captura, que é por empresa, a varredura é uma
agenda do deployment inteiro. A [ADR 0007](../adr/0007-captura-fiscal-no-site.md)
(§4) deixa "os crons gerais do site" desligados até decisão própria e não
trata desse caso. Esta é a exceção registrada: uma cadeia interna, fora de
`crons.ts`, que existe só enquanto há operação com `recoveryAt`, cadeia de
monitor, camada fria ligada ou expurgo atrasado e não liga nenhuma rotina nova. Ligar crons gerais continua dependendo daquela decisão.

**O que cada execução faz.** `recoverBatch` lê o índice `by_recoveryAt` até a
hora atual, com no máximo 20 operações (`RECOVERY_BATCH`); não lê operações
terminais, pausadas ou futuras, nem varre a base. Cada operação lida passa
pelo mesmo `recover` do watchdog: trabalho pendente no pool é só observado, e
uma tentativa em `calling` ou incerta vai a `reconciling` com o
reconciliador, ou pausa com `RECONCILIATION_REQUIRED` sem ele, sem executar
de novo. A operação recuperada recebe outra data, fora da janela, então uma
segunda varredura, o `recoverOne` atrasado ou um `recoverBatch` repetido não
mudam nada (prova: `platform/convex/operationRecovery.test.ts` › "varredura
repetida não altera a operação recuperada nem duplica alerta, auditoria ou
agendamento").

**Uma operação quebrada não trava as outras.** Cada operação do lote é
recuperada na sua própria subtransação (`recoverOne`). Se ela lançar, por um
registro inesperado, só ela é desfeita: o `recoveryAt` dela avança um
intervalo da varredura, para não ocupar a frente do índice, sai uma linha
`operation_recovery_error` com o id, o nome do erro e o começo da mensagem,
cortada antes de qualquer valor entre aspas ou estruturado e com dígitos em
forma de CNPJ ou sequências de 11 dígitos ou mais mascarados, e um alerta `operation_stalled` com o código
`RECOVERY_FAILED`, um por geração, que substitui o de parada no mesmo
incidente. As outras seguem (prova:
`platform/convex/operationRecovery.test.ts` › "lote cheio continua logo; uma
operação cuja recuperação lança é pulada sem travar as outras").

**A cadeia não para em silêncio.** O lote inteiro roda como subtransação, com
limites próprios. Se lançar, só ele é desfeito: a execução agenda a seguinte,
grava em `operationRecovery.failingSince` a geração em que a sequência de
falhas começou e registra uma linha `operation_recovery_error` com a geração.
Esse caso só vai para o log, sem alerta, porque não há empresa a quem
atribuí-lo. Um lote bem-sucedido encerra a sequência (prova:
`platform/convex/operationRecovery.test.ts` › "lote que lança inteiro ainda
agenda a próxima varredura e registra a sequência de falhas").

**As outras cadeias que se reagendam (#679).** A avaliação dos monitores
operacionais (`observability.evaluate`), a limpeza de uploads órfãos
(`importUpload.cleanup`) e a retenção de telemetria
(`telemetryRetention.sweep`) seguem o mesmo modelo: o trabalho de cada
execução roda como subtransação dentro de `try`, e a próxima execução é
agendada fora dele. Uma exceção desfaz só aquele trabalho e gera uma linha
`chain_error` com a cadeia, o id da linha e o erro cortado como acima. O
monitor avalia de novo no minuto seguinte; a limpeza mantém a janela onde a
última execução confirmada a deixou e tenta de novo depois de 15 minutos; a
retenção tenta de novo depois de uma hora (prova:
`platform/convex/chainInspection.test.ts` › "avaliação de monitor que lança
ainda agenda a próxima e registra a falha", "limpeza de uploads que lança
mantém a janela e agenda a próxima" e "retenção de telemetria que lança é
armada de novo uma hora depois").

Uma cadeia ainda pode parar fora do `try`, ou ter parado antes da #679: a data
da próxima execução fica no passado e nada está agendado. Antes, a limpeza e a
retenção recusavam rearmar enquanto essa data existisse. Agora uma data vencida
há mais de 5 minutos (`CHAIN_STALL_GRACE`) cuja execução registrada não está
pendente nem rodando conta como cadeia parada, e é armada de novo de dois
jeitos: pelo próximo pedido que a armaria (uma importação admitida, uma
telemetria retida) e pela varredura de recuperação. A cada execução, a
varredura inspeciona a limpeza e uma página de 50 cadeias de monitor e de
retenção, continuando de onde a anterior parou (`operationRecovery.chainCursor`),
numa subtransação própria (`chainInspection.inspect`) cuja falha só gera
`chain_inspection_error`. Cada cadeia armada de novo gera uma linha
`chain_rearmed` (prova: `platform/convex/chainInspection.test.ts` › "cadeia
parada sem execução à vista é armada de novo pela inspeção da varredura; a
viva fica" e "pedido seguinte arma de novo a limpeza e a retenção paradas, sem
esperar a varredura"). O monitor não tem pedido que o rearme, por isso a
varredura continua viva enquanto houver cadeia de monitor; a inspeção apaga o
run de um monitor desligado por patch (scripts de limpeza do hospedado), que
de outro modo a manteria viva para sempre. Depois do deploy da #679, uma cadeia
de monitor que já estava parada só volta quando a varredura rodar pela primeira
vez, armada pela próxima operação agendada ou pelo próximo monitor ativado. O trabalho de cada
uma das três cadeias tem limites próprios (`CHAIN_LIMITS`, metade dos de uma
mutation): uma execução que os estoura é desfeita sozinha e ainda deixa folga
para agendar a seguinte.

A mesma inspeção vigia a varredura da camada fria (#1261), com regra própria,
porque reiniciá-la recomeça a varredura inteira:
[camada-fria.md](../operacao/camada-fria.md#varredura-parada).

**O expurgo do encerramento (#1365).** Cada lote agenda o seguinte, e um que
lança para a cadeia. A varredura lê, numa subtransação própria
(`chainInspection.closures`), os encerramentos ainda não expurgados com o prazo
vencido e só [avisa o operador](../operacao/monitoramento.md#expurgo-de-encerramento-atrasado):
não os rearma, porque retomar um apagamento que falhou é decisão de uma pessoa.
O pedido de encerramento agenda para o próprio prazo um job avulso
(`closureDue`), que arma a varredura num deployment sem outra coisa que a
mantenha viva. Não o têm o encerramento anterior à #1365 nem o reaplicado por
`organizationClosure:reapply`, e ele não volta com um restore; nesses casos o vigia vale desde a primeira operação, e
`retentionRecovery:recover` não arma a varredura, que retomaria operações antes
de o acesso ser liberado (prova:
`platform/convex/closureOverdue.test.ts` › "o expurgo parado avisa depois do
prazo, uma vez e sem dado de cliente, e o aviso cessa quando ele termina").

**Por que o expurgo ainda segue linha a linha (#1016).** A retenção de
telemetria acorda no vencimento da próxima linha e troca a linha de controle
que toda auditoria da organização lê; `accessRetention` e `operationRecovery`
também são linhas lidas por muitas escritas. Medido na produção em 22/12/2026,
isso não custa nada hoje: nenhum conflito nessas três tabelas nos insights de
72 horas e, em 7 dias, 14 rodadas de `telemetryRetention.sweep` (10 no dia mais
cheio), uma de `accessRecords.sweep` e as 288 por dia que a varredura de
recuperação faz por desenho. O tráfego era baixo, então a medição não vale para
escrita contínua. Refaça-a antes de mexer nas cadeias, com
`bunx convex insights` e a contagem por função de `_scheduled_functions`, que
guarda 7 dias. Se aparecer conflito em `operationalRetention`, arredonde a
próxima rodada para um intervalo grosso; isso soma o intervalo ao prazo de
expurgo de [RETENTION.md](RETENTION.md).

**Alertas para a Freecorps.** Dois casos viram alerta da Freecorps, na mesma
tabela `captureAlerts` e no mesmo e-mail operacional da
[supervisão da captura](../operacao/captura-fiscal.md#alertas-da-captura),
com um teto próprio de 20 e-mails por hora no deployment, separado do teto dos
alertas da captura: uma rajada de operações não segura o e-mail de uma
atenção da captura. Passado o teto, o alerta fica `suppressed`, só no log e na
lista. Um e-mail que o Ember Mail recusou (`failed`) tem uma nova tentativa
uma hora depois, e um sem resposta (`uncertain`) não é reenviado, como na
[supervisão](CAPTURE.md#supervisão-e-alertas-422). Cada alerta é uma linha
`capture_alert` no log, com o id da operação, e nunca traz CNPJ, nome, pedido ou resposta. Organização em encerramento não
recebe alerta, porque o purge esvazia a tabela. Num deployment sem o perfil da
plataforma (preview de prova, destino de restauração), o destino recusa antes
de gravar, e a recusa só vai ao log (`operation_alert_error`): o alerta nunca
desfaz a pausa nem a recuperação.

| Alerta              | Quando                                                                                                                                                                                                                                             | Chave                                    | O que fazer                                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `operation_paused`  | A operação pausou porque o protocolo desistiu: `ATTEMPTS_EXHAUSTED`, `RECONCILIATION_REQUIRED` ou `RECOVERY_BUDGET_EXHAUSTED`. Só uma pessoa a retoma                                                                                              | Operação e geração da pausa              | Abra a operação pelo id em Operação e suporte da organização; a retomada de operação incerta reconcilia antes de qualquer reenvio. Não a edite |
| `operation_stalled` | A varredura achou a operação mais de 5 leases (5 minutos) depois do seu `recoveryAt`: o watchdog não voltou. Ela é recuperada na mesma execução, e a linha `operation_stalled` vai para o log. Com `RECOVERY_FAILED`, a própria recuperação lançou | Operação, geração e a data (ou `failed`) | Procure `operation_stalled` no log do Convex pelo id e abra uma issue com a linha; não edite a operação                                        |

Um scheduler atrasado mais de 5 minutos também gera `operation_stalled`, mesmo
sem defeito na operação. Na primeira varredura depois do deploy da #667, as
operações que esperavam desde antes viram uma rajada de `operation_stalled`,
contida pelo teto de e-mail.

Pausas decididas por alguém (`PAUSED_BY_USER`, liberação retirada, empresa arquivada), acesso
perdido (`ACCESS_REVOKED`) e gates do domínio (uso, certificado, política de
prova) não avisam a Freecorps: são do cliente, que os vê no console. A
captura de produção do site já avisa pela atenção do stream e não repete o
alerta. Uma operação pausada não tem `recoveryAt`, então a varredura não a lê
nem avisa de novo (prova: `platform/convex/operationRecovery.test.ts` ›
"operação pausada porque o protocolo desistiu avisa a Freecorps uma vez;
pausa decidida pelo cliente não"; prova:
`platform/convex/operationRecovery.test.ts` › "cadeia parada: a varredura
recupera a operação cujo watchdog não voltou, sem repetir o efeito incerto, e
avisa uma vez").

**O que está parado no deployment.** `bunx convex run operatorSummary:stopped`
(#679), com a chave de deploy, devolve o que está parado em todas as
organizações: operações `paused` e `failed` contadas por tarefa e por código,
com a data da mais antiga; entregas de webhook esperando (`queued` e
`retry_wait`) e pausadas, com a criação da mais antiga, e as últimas 200 com
falha contadas por código, com o agendamento da última tentativa da mais
recente (#693; é aí
que aparece um destino fora por dias, cujo roteiro está em
[WEBHOOKS.md](WEBHOOKS.md#destino-fora-por-dias)); lotes de importação
ainda abertos, com a criação do mais antigo; e as últimas 500 linhas de
alertas da captura e de operação contadas por estado de entrega, com a data do
mais antigo não entregue; e as organizações encerradas ainda não expurgadas, com
o prazo (`purgeBy`) mais próximo ou mais vencido. Só números, estados, nomes de tarefa, códigos e
datas, sem organização, empresa, pedido ou resposta. Cada leitura tem teto
(50 operações por estado, 1.000 organizações, 200 entregas por estado, 200
lotes); uma contagem no teto vem com `capped: true` e quer dizer "pelo menos",
e então a data mais antiga, as tarefas e os códigos valem só para o que foi
lido (as operações vêm das primeiras organizações lidas).
A idade é a hora atual menos a data devolvida: a query não lê o relógio
(prova: `platform/convex/operatorSummary.test.ts` › "conta operações pausadas
e com falha de todas as organizações, só com números, estados e datas").

## Contratos de consulta e controle

| Entrada                         | Contrato                                                    |
| ------------------------------- | ----------------------------------------------------------- |
| `operations.get`                | Query humana autenticada por operationId                    |
| `operations.control`            | Mutation humana com action pause/retry e expectedGeneration |
| `GET /v1/operations/:id`        | Chave de projeto com escopo da operação original            |
| `POST /v1/operations/:id/pause` | Corpo `{ "expectedGeneration": 1 }`                         |
| `POST /v1/operations/:id/retry` | Mesmo corpo; retoma somente operação pausada elegível       |

No console, gestores abrem uma operação em
`/app/:organizationSlug/operations?ref=<operationId>`; a tela mostra estado,
situação legível com o código e o controle de pausa/retomada
([OBSERVABILITY.md](OBSERVABILITY.md#investigação-por-link-e-leitura-da-trilha-no-console)).

REST exige `Authorization: Bearer ...` e `X-Environment` igual ao ambiente
da chave; outro valor responde `ENVIRONMENT_DENIED`, antes de procurar a
operação ou conferir o escopo. Uma operação do outro ambiente também é
recusada. Em `production` no site, só as operações que as liberações fiscais da
empresa atendem, como a captura
([CAPTURE.md](CAPTURE.md#liberação-fiscal-no-site)) e a emissão
([ISSUANCE.md](ISSUANCE.md#liberação-da-emissão-real)).
Retorna `{ data, requestId }`, X-Request-Id gerado pelo servidor e Cache-Control
no-store. O DTO contém id, state, generation, attempts, nextAttemptAt,
code, result e uncertain. Result só aparece após succeeded e deve ser um
DTO seguro serializado pelo adaptador, nunca XML ou resposta externa bruta.

IDs ausentes ou de outro cliente retornam 404. Chave inválida/expirada/revogada
retorna 401; escopo ou ambiente negado, 403; versão concorrente, orçamento
esgotado ou reconciliação obrigatória, 409. Corpo inválido retorna 400.
Retry de operação cuja autorização original foi revogada retorna
`ACCESS_REVOKED`, 409, antes de alterar estado ou consumir orçamento.

O escopo da operação original é o `task.scope` gravado, exceto nas operações
de emissão (workload `issuance`): `documents.issue` exige `documents:issue` e
`documents.cancel` exige `documents:cancel`, na chave e na concessão, mesmo
que a operação tenha sido gravada com `documents:import` antes da #206
(`requiredScope` em `lib/operationAccess.ts`). A mesma regra vale para a
revalidação do executor e para developers em `operations.get` e
`operations.control`; as demais pessoas não dependem de escopo de concessão
([ISSUANCE.md](ISSUANCE.md#acesso-e-escopos)).

## Provas e integração dos módulos

`platform/convex/operations.test.ts` exercita transações, tokens, permissões,
estados e recuperação. `node scripts/proofs/prove-operations.mjs` exige este worktree
com `bun run dev`, usa fonte HTTP loopback e inspeciona o banco real.
`testing/operationProof` e `testing/operationTransport` são funções internas
recusadas fora do ambiente local, com dados exclusivamente sintéticos.

`platform/convex/operationInterleaving.test.ts` prova as garantias sob
intercalação. Cada semente fixa conduz uma operação, com relógio falso, por uma
ordem aleatória de claims, worker real, `beginEffect`, `recordOutcome`,
`checkpoint`, `publish`, `recoverOne`, `onComplete` duplicado ou tardio,
pausa, retomada, abandono, lease vencida e tokens antigos ou com geração e
fence cruzados. Depois de cada passo, confere: só a claim ativa grava; depois
de `calling`, efeito que pode ter saído só é reconciliado ou retomado, e o
executor nunca roda sobre operação incerta; um documento e um recibo de cada
tipo por operação; `succeeded` só por `publish`; tentativas e recuperações
dentro dos limites. A falha imprime a semente e os passos. O teste reprova o
worker sem `op.uncertain ?` e `activeClaim` sem a conferência de geração ou de
fence. O abandono depois de `certificateUse.complete` é provado em
`certificates.test.ts`.

A importação XML, a outbox e a captura NF-e já consomem esse protocolo. Cada
módulo conserva seu contrato e aceite. A prova própria de operações usa um
documento sintético no checkpoint; não substitui as provas desses módulos ou
a autorização do fisco. O aceite técnico B05
consolida a matriz de falhas, os testes atuais e a repetição no Convex local,
preservando os recibos originais.

`documents.reprocess_refusals` (#499, `refusalReprocess.ts`) é pedida só pelo
console, por empresa e ambiente, por owner, admin ou operator, no workload de
importação. Enquanto a execução da empresa e ambiente está viva (não terminal,
pausada enquanto uma pessoa ainda pode retomá-la, ou concluída com filha
pendente), repetir o pedido a
devolve; depois, o pedido abre uma nova, que só pega o que sobrou. Um registro
`current:<empresa>:<ambiente>` em `idempotencyRecords`, lido e reescrito na
transação do pedido, impede que dois pedidos simultâneos abram duas execuções.
O ambiente é conferido para `capture-processing` (`environmentPurpose`), como
o processamento do que a captura já recebeu. O reconciliador é o próprio
executor. Nenhum desfecho deliberado vira falha de fonte: a espera entre
páginas (`SWEEP_CONTINUES`) é `wait` e `ACCESS_REVOKED` é uma decisão. Uma
lease perdida não é registrada pelo executor; a recuperação a trata como
qualquer execução perdida (`EXECUTION_LOST`): conta como uma nova tentativa,
gasta uma recuperação e grava uma linha em `operationalFailures`.

O executor lê uma página por tentativa e guarda cursor e total em
`operations.refusalSweep`, na mesma transação das filhas; perder a lease não
perde o progresso, e a recuperação retoma do cursor. Cada original vira uma
operação filha (`continueOperation`, com a pessoa como origem), registrada em
`idempotencyRecords` como `<execução>:<artefato>` e `latest:<artefato>`.
Ritmo: as filhas de uma página começam uma a cada 2 segundos (`nextAttemptAt`
escalonado), e a página seguinte só é lida depois que a última filha começou,
pelo desfecho `wait`, que não gasta tentativa. Assim uma empresa põe no
`importPool`, compartilhado pelo deployment, no máximo uma filha nova a cada 2
segundos, e as importações das outras organizações continuam entrando. O ritmo
é por empresa e ambiente, não global: várias empresas pedindo ao mesmo tempo
somam as filhas no pool. A operação termina quando a última página foi lida;
o resultado de cada filha é lido dela
([IMPORTS.md](IMPORTS.md#recusas-técnicas-de-um-leitor-anterior)).

## Modelo verificado do ciclo

O modelo TLA+ em
[verify-operations-formal](../../.agents/skills/verify-operations-formal/SKILL.md)
percorre com o TLC todas as ordens de claim, envio, chegada tardia da
requisição, resposta, lease vencida, recuperação, pausa e retomada, com dois
workers, uma operação, 2 tentativas (4 numa configuração) e 3 recuperações.
Nesses limites, a fonte recebe no máximo um efeito por operação, o executor
nunca volta depois que uma tentativa saiu de `calling` sem resposta
registrada (timeout, queda do worker, lease vencida, pausa, `uncertain` ou
ausência observada), `succeeded` só existe com o efeito aplicado e
`succeeded` e `failed` são finais. Uma falha transitória registrada volta ao
executor; na emissão, onde ela não prova ausência, a proteção é a consulta
antes do reenvio. Sem a regra de que lease perdida em `calling` vai a
reconciliação, o TLC acha a duplicação: a requisição chega depois da lease
vencida, a recuperação volta a `retry_wait` e outro worker reenvia. A mesma
quebra no código reprova `operations.test.ts` e `operationInterleaving.test.ts`.

Na emissão NFS-e ([ISSUANCE.md](ISSUANCE.md)), com submissão registrada,
toda tentativa consulta a DPS antes de reenviar, e o modelo confere essa
consulta. Uma falha transitória do fisco (429, 5xx) não prova que a DPS não
chegou, e uma requisição anterior pode chegar depois da consulta: o reenvio
só não duplica porque o fisco deduplica pelo Id da DPS. O modelo mostra a
duplicação sem essa deduplicação e a trata como hipótese externa.

Roda localmente com
`node .agents/skills/verify-operations-formal/scripts/check.mjs` (Java 11+).
`platform/convex/operationModel.test.ts` guarda o hash de cada função que o
modelo descreve e falha quando uma delas muda, até alguém revisar o modelo e
gravar o hash novo.
