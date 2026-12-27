# Consumo, planos e capacidade

A plataforma mede consumo em `platform/convex`. O legado não participa
desses totais. A medição inicia com esta entrega; não reconstrói retroativamente
o consumo nem o estoque de arquivos anterior. Organização sem plano atribuído
fica em medição sem cota comercial, exceto para novas consultas de captura em
Produção: elas exigem plano vigente com cotas finitas de consultas (ou de
notas) e bytes. Desde a #708, o plano Sandbox (`notes: 0`) não inclui Produção:
importação, captura e emissão NFS-e nova em Produção são recusadas com
`PLAN_REQUIRED` ([Cota de notas do Essencial](#cota-de-notas-do-essencial)).
Desde a #429, cada unidade é medida
e cobrada no ambiente em que aconteceu, `sandbox` ou `production`
([Ambientes](#ambientes)).

## Unidades e período

| Unidade    | Identidade e momento                                                                                                                        | Limite                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Importação | Um `importFiles` confirmado, inclusive XML rejeitado pelo parser. Reserva no pedido e confirmação após upload validado.                     | Arquivos por mês             |
| Documento  | Um `fiscalDocuments` publicado; artefatos, resumos, eventos e reprocessamentos da mesma identidade não somam outra unidade.                 | Notas por mês ou informativo |
| Captura    | Consulta lógica de distribuição admitida antes do transporte, se houver um. A reconciliação da mesma intenção conserva a identidade.        | Consultas por mês            |
| CNPJ       | Despacho à fonte, mesmo com resultado incerto. Cache não conta.                                                                             | Despachos por mês            |
| Bytes      | Bytes de originais confirmados e lotes brutos/envelopes persistidos na captura. Não inclui índices, itens, PFX ou todo o estoque histórico. | Bytes recebidos por mês      |
| Webhook    | Uma entrega admitida por evento e destino. Retry e reenvio da mesma entrega não somam. Admissão não significa recebimento confirmado.       | Entregas por mês             |
| Tentativa  | Claim de operação, retomada ou tentativa de webhook.                                                                                        | Informativo                  |
| Emissão    | Uma NFS-e ou NF-e autorizada pela plataforma, contada no checkpoint da autorização; reconciliação e repetição não somam.                    | Informativo, só medida       |

O período é o período de cota do plano no instante da reserva. Uma reserva
de setembro concluída em outubro continua em setembro. Os inteiros
representam unidades e bytes, sem conversão para dinheiro. Repetir outra
intenção de importação pode consumir outro arquivo e outros bytes, mas nunca
outro documento único da mesma identidade.

### Período de cota

Em 03/11/2026 o dono decidiu que o período dos planos pagos passa a ser o mês
da assinatura, a partir do instante da contratação, e que o Sandbox (o antigo
Gratuito) continua no mês civil UTC ([ADR 0012](../adr/0012-periodo-por-aniversario.md)). A
fatia Q da ADR implementou o modelo do período em
`platform/convex/lib/quotaPeriod.ts`:

- **Âncora.** `usagePlans.periodAnchor`, opcional, é o instante, em
  milissegundos truncados ao segundo, cujos aniversários mensais abrem os
  períodos. Sem âncora, ou num instante anterior a ela, o período é o mês
  civil UTC. Com ela, `quotaPeriod(plano, instante)` devolve o mês da âncora
  que contém o instante, de um aniversário ao seguinte, calculados por
  `addMonths` a partir da âncora original: 31/01 10:00 UTC dá 28/02 10:00 e
  depois 31/03 10:00.
- **Chave.** Um período que começa no dia 1 às 00:00:00.000 UTC tem a chave
  `AAAA-MM`, como as linhas atuais; qualquer outro, o instante exato de
  `toISOString()`, como `2026-11-15T14:30:00.000Z`. Só essas duas formas são
  aceitas, e a ordem alfabética das chaves é a cronológica. `stock`, a chave
  fixa do estoque em `capacityTotals` e `capacityEvents`, é a única exceção.
- **Reserva.** `reserveUsage` e `reserveCapacity` resolvem o período uma
  vez, pela linha de `usagePlans` lida na mesma transação, em vigor ou não.
  Confirmação, liberação e estorno usam o período gravado no evento. Vale
  para todas as unidades de `usageTotals` e para as de capacidade por período
  (leituras REST, downloads, exportações e bytes de exportação).
- **Quem tem âncora.** A linha concedida pelo cartão leva o
  `billing_cycle_anchor` da assinatura, no mensal
  ([BILLING.md](BILLING.md#período-da-fatura-mensal)) e no anual, em que a
  âncora é a da cadeia de termos
  ([BILLING.md](BILLING.md#fatura-anual-do-cartão)): numa cadeia de
  29/02/2028, o termo renovado começa em 28/02/2029 e o período seguinte em
  29/03/2029, não em 28/03. Assinaturas anteriores às fatias 2a e 2b têm a
  âncora no dia 1 às 00:00 UTC e ficam nas chaves `AAAA-MM`. O Sandbox nunca
  tem âncora; o Personalizado segue
  [Plano e autorização](#plano-e-autorização). Uma linha que substitui outra
  não herda a âncora dela; os contadores já gravados ficam na chave antiga.

A retomada automática da captura parada por cota espera o fim do período de
cota do plano (`quotaPeriod`, em `captureProcessing.ts`): o próximo dia 1 no
mês civil, ou o aniversário seguinte da âncora. Retomar no console ou
atribuir um plano continua liberando na hora.

`usageEvents` conserva a chave idempotente, o ambiente e o estado reservado,
confirmado ou liberado. `usageTotals` agrega por organização, período, unidade e
ambiente na mesma transação do evento e da escrita do domínio. Não existe
contador global compartilhado entre clientes. A disputa pela última unidade de
uma organização é serializada pelo controle transacional do Convex, inclusive
quando há duas chaves de API.

Desde a #559, o total de cada ambiente é dividido em faixas (`lane`; a linha
sem `lane` é a faixa 0 e guarda os totais anteriores), para que admissões
simultâneas da mesma organização disputem documentos diferentes. O saldo é a
soma das faixas. Cada evento grava a sua faixa, e confirmação, liberação e
estorno voltam a ela. Uma faixa pode guardar uma parcela do limite do plano
(`allowance`), válida só para o plano, a versão e o limite que a concederam
(`grant`); a reserva que cabe na parcela lê e grava só a sua faixa, e a que não
cabe lê todas, recusa se passar do limite e reparte o que sobra. O invariante
é que o consumo contado mais as parcelas válidas nunca passa do limite, então
nenhuma faixa admite além dele; unidades só medidas gastam primeiro as
parcelas pelo mesmo motivo. A prova está em
`platform/convex/usageLanes.test.ts`.

Os campos novos são opcionais, mas o schema anterior às faixas não os
declara: depois que um documento os grava, publicar o código anterior falha na
validação do schema. Para voltar atrás, defina `FNFE_USAGE_LANES=off` no
deployment e execute `usageLanes:foldLanes` com `{"cursor":null}`. Com as
faixas desligadas, toda gravação de total vai para a faixa 0 e não grava
`lane`, `allowance` nem `grant`; uma linha que ainda tenha parcela a perde, o
que só reduz o que está reservado, então a cota continua exata. O fold soma
cada faixa na faixa 0, remove as parcelas e, na segunda etapa
(`foldLaneEvents`), tira `lane` dos eventos. Ao terminar, nenhum documento tem
os campos novos e o tráfego seguinte não os grava, então o código anterior pode
ser publicado com o deployment em uso.

A liquidação (confirmação, liberação, estorno) tira as unidades da faixa do
evento; se essa faixa não as tiver todas, porque o fold as levou para a faixa 0
e as faixas foram religadas antes do fim de `foldLaneEvents`, tira o que ela
tem e o resto da faixa 0 e das outras, na ordem, lendo no máximo as 8 faixas do
total. O saldo é a soma das faixas, então a cota não muda com as faixas que
pagam, e nenhuma fica negativa. Como as unidades de todo evento vivo estão em
alguma das faixas do seu total, religar as faixas, mesmo no meio do fold, não
exige desfazer nada.

## Ambientes

O ambiente de uma unidade é o do registro que a gerou: o lote de importação,
a operação (captura, CNPJ, tentativas), o documento, a NFS-e ou o destino do
webhook. A função que reserva recebe esse ambiente do registro, nunca do
chamador. Confirmar, liberar e estornar seguem o ambiente gravado no evento.
Uma chave pertence a um registro de um só ambiente; reservar a mesma chave em
outro ambiente é recusado com `OPERATION_CONFLICT`.

Cada ambiente tem saldo próprio sob os mesmos números do plano. O limite de
`imports`, `captures`, `registry`, `bytes` e `deliveries` vale inteiro no
`sandbox` e inteiro em `production`. A exceção é a cota de notas
(`notes`), que só existe em Produção e, no plano que a tem, substitui ali
`imports` e `captures` ([Cota de notas do Essencial](#cota-de-notas-do-essencial)). Até a #429 os dois ambientes somavam
contra um limite só: um teste no sandbox podia esgotar a cota e pausar a
captura de NF-e no site, e o inverso também. Agora o limite atingido num
ambiente não recusa nem pausa nada no outro. Em consequência, a organização
pode consumir, somando os dois ambientes, até o dobro de cada limite do plano.
Os números de cada plano não mudaram.

### Cota de notas do Essencial

Em 29/10/2026, o dono decidiu que o Gratuito, em Produção, admite no máximo
100 notas novas por mês, somando importação e captura
([ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md), decisões 10
e 11). Em 11/12/2026 (#708), o dono passou essa cota para o **Essencial**,
plano pago de R$ 50,00 por mês, e o antigo Gratuito virou o **Sandbox**, com
`notes: 0`: em Produção, importação, captura e emissão NFS-e nova são recusadas
com `PLAN_REQUIRED` (`requireNotes` com limite zero; `requireProductionPlan`
na emissão), porque Produção pede outro plano, não o mês seguinte. Pelo mesmo
motivo, a captura que parou na cota de notas e cuja organização o operador
passou ao Sandbox responde `PLAN_REQUIRED` no Painel e na REST, embora o stream guarde
`QUOTA_EXCEEDED` (`shownPauseCode`, #1509). O limite
fica em `limits.notes` do plano e, no catálogo, só o Sandbox (zero) e o
Essencial o têm. O Intermediário, o Grande e o Personalizado do catálogo não
têm `notes` e continuam com as unidades de antes. Um plano gravado antes da
#708 mantém os limites gravados na linha (`usagePlans`); a única organização
no antigo Gratuito em produção é a da própria Freecorps. `usage:assignPlan` aceita `notes` e pode
atribuí-lo a um Personalizado, que passa a seguir a mesma regra.

- **O que é uma nota.** É a unidade Documento em Produção: um
  `fiscalDocuments` publicado pela primeira vez. Como o documento é único por
  organização, empresa, ambiente, modelo e chave, uma chave de acesso conta 1
  nota por empresa. Resumo, XML completo, eventos e reprocessamento da mesma
  chave voltam ao mesmo documento e à mesma chave de uso (o id do documento),
  então não somam. A mesma chave em duas empresas da organização conta 2.
  Uma NFS-e ABRASF importada antes da retirada contou pela sua chave, como
  uma NF-e. A NFS-e
  emitida pela plataforma (`issuances`) não conta na emissão, embora o XML
  autorizado publique o documento em `documents/1` (ADR 0018, §5): só a versão
  de outra origem, como a da captura, conta o documento, uma vez, no mês dela,
  coerente com "somando importação e captura". A NF-e 55
  emitida no sandbox (#593) é diferente: o `nfeProc` autorizado passa pelo
  processamento da importação e publica o documento, que conta 1 nota pela
  chave, além da unidade de emissão; importar o mesmo `nfeProc` depois volta
  ao mesmo documento e não soma.
- **Quando conta.** Na publicação da primeira versão do documento, no mês UTC
  dessa publicação. A contagem é só medida: nunca recusa, então uma consulta ou
  importação já admitida entra inteira, mesmo que passe de 100.
- **Notas pendentes da importação.** A reserva de um lote vale 24 horas e o
  upload e a confirmação não reconferem a cota. Por isso, em Produção e num
  plano com `notes`, cada arquivo admitido reserva uma nota provisória na
  unidade Documento (chave `import:<arquivo>`, liberada e nunca confirmada).
  Ela sai quando o arquivo expira sem envio, quando o processamento publica as
  notas reais, na mesma transação, ou quando ele falha de vez sem publicar
  nada. Um arquivo recusado pelo parser não publica nota e devolve a
  provisória. Uma operação de processamento pausada ou cancelada conserva a
  provisória até o fim do mês dela, o que só reduz o saldo. Repetir a admissão
  com a mesma chave de idempotência devolve o lote existente e não reserva de
  novo.
- **`NOTES_QUOTA_EXCEEDED`.** Só aparece em lotes NFS-e ABRASF antigos
  ([#649](https://github.com/freecorps/freecorpsNFE-arquivo/issues/649)), que
  podiam publicar várias notas e falhavam inteiros acima da cota. Desde a
  [retirada da importação ABRASF](IMPORTS.md#lotes-nfs-e-abrasf-retirados),
  um arquivo publica no máximo uma nota, e o código não é mais emitido.
- **O que recusa.** Uma nova consulta de captura ou um novo arquivo de
  importação em Produção é recusado com `QUOTA_EXCEEDED`
  (`metric: "documents"`) quando as notas publicadas e as pendentes do mês já
  somam 100 ou mais. Num lote, os arquivos reservam um a um: se os do lote
  passam do limite, o lote inteiro é recusado e nada fica reservado. A
  reconciliação de uma consulta já cobrada e o reenvio de uma admissão
  existente não passam pela cota. A captura pausada pela cota volta sozinha no
  mês seguinte, como na cota de consultas.
- **O que deixa de valer em Produção.** Com `notes`, os limites de `imports` e
  `captures` não recusam nada em Produção; os dois continuam medidos. Os
  limites técnicos ficam: o teto de 120 consultas por hora por empresa, os
  intervalos da SEFAZ, a reserva de 18 MiB por consulta, a cota de `bytes` e
  os orçamentos de admissão.
- **Sandbox.** A cota de teste continua: 100 arquivos importados e 100
  consultas de captura por mês. O que entra no Sandbox não conta nota.

A plataforma hospedada tem base Sandbox, e nela a Produção serve só as
empresas liberadas para a captura de NF-e (ADR 0007), a emissão NFS-e (ADR 0013)
ou a captura de NFS-e (ADR 0018); a importação em Produção só existe num
deployment de base Produção. A regra vale nos dois casos, no núcleo de uso
(`reserveUsage` e `requireQuota`, em `platform/convex/lib/usageCore.ts`),
então REST, console e workers passam por ela.

A conferência tem um custo de concorrência, só em planos com `notes`: cada
nova admissão em Produção lê os totais de `documents` da organização no mês, e
cada publicação de documento grava um deles. Uma admissão e uma publicação
simultâneas da mesma organização podem então conflitar e uma delas ser
repetida pelo Convex. O saldo continua exato; o efeito é latência, não medida.

Em 27/10/2026, o mantenedor decidiu que a captura em Produção exige plano
atribuído, inclusive no plano então gratuito, com cotas explícitas (desde a
#708, o Sandbox não inclui Produção). Ausência de
plano, limite `null` de `bytes` ou limite `null` de `captures` num plano sem
`notes` impedem novas consultas.
Plano fora da vigência continua recusado; limite zero é uma cota explícita
que bloqueia o consumo. A decisão não exige plano para testar a captura no
Sandbox nem altera a política das outras unidades sem plano.

O catálogo, com preços e cotas, está em
[`planCatalog.ts`](../../platform/convex/lib/planCatalog.ts), e suas decisões
comerciais em [BILLING.md](BILLING.md). O console permite ativar o Sandbox ou
contratar um plano pago quando o operador habilita admissões com inventário e
orçamento. Os planos pagos são vendidos só pelo cartão, pelo Stripe.

A organização nova já nasce no Sandbox (`startInSandbox`), porque sem plano nem
a demonstração funciona. Ela nasce sem plano, sem falhar, quando o catálogo está
desligado, o orçamento do Sandbox acabou ou a pessoa já usou o Sandbox dela em
outra organização; o botão de Uso e plano continua para esses casos (prova:
`platform/convex/plans.test.ts` › "starts the owner's first organization in the Sandbox, and only that one").

O Checkout não muda o plano atual nem reserva o orçamento global. O servidor
confere disponibilidade, a mensalidade integral e a diferença de upgrade, e o
mês corre de aniversário a aniversário da contratação
([BILLING.md](BILLING.md#contratação-e-ciclo)). Só a fatura paga, lida de
volta do Stripe, ativa o plano e reserva os recursos na mesma transação; se o
orçamento se esgotar, a fatura fica bloqueada, e o pagamento recebido exige
conciliação ou devolução pelo atendimento. Nenhuma chamada pública confirma
pagamento. Personalizado usa `usage:assignPlan`, com cotas finitas e
condições comerciais auditadas.

Cada ativação de plano de catálogo (`activateCatalogPlan`, em
`platform/convex/lib/planCore.ts`) copia para `usagePlans` as cotas e a
capacidade de `planCatalog.ts` daquele momento, e os limites de empresas,
membros e integrações leem essa cópia. Uma mudança no catálogo chega a uma
organização na ativação seguinte: o mês pago seguinte ou um upgrade. O mês já ativado mantém o que foi vendido. A empresa arquivada conta como
qualquer outra ([BILLING.md](BILLING.md)). Por exemplo, um
Intermediário ativado com 3 empresas passa a 5 no mês seguinte. O Sandbox não
vence e não é reativado, então mantém a cópia até outra ativação. A ativação
que vem de um termo anual também grava `termId`. Quando um termo anual se
sobrepõe ao período do plano mensal, a ativação mensal é recusada com
`ANNUAL_TERM_ACTIVE`, como em `plans:claimFree`; `usage:assignPlan` é recusado quando um termo cobre o
instante atual. O cartão mensal é recusado enquanto houver qualquer termo
em vigor, mesmo agendado para depois, com a data em que o último termina
([BILLING.md](BILLING.md#plano-anual)).

### Estoque e tráfego

`capacityEvents`, `capacityTotals`, `capacityFiles` e `capacityRecords` medem
estoque e transferências por organização, somando os dois ambientes. Arquivos
originais e lotes brutos usam `filesBytes`; partes de exportação usam estoque
separado `temporaryBytes`, limitado por `capacity.exportsBytes`. Downloads,
quantidade e volume exportados e leituras REST têm cotas mensais próprias.
Os PDFs do DANFE guardados como cache (`documentDanfes`, #402) não entram
em `filesBytes` nem em outro estoque da organização: são refeitos do original,
que já conta, e só o download conta em `downloadsBytes`.

Todo download confere a cota antes de ler o arquivo e só a debita depois da
leitura, na mesma transação que confere o acesso de novo (#1410). Falha de
leitura não consome nada, e não há reserva que uma execução interrompida deixe
presa. Downloads simultâneos podem ler o mesmo saldo livre, mas só saem os que
cabem no limite; os outros recebem a recusa de cota depois da leitura. Conexão
que cai depois do débito conta, porque a plataforma não sabe o que chegou. O
DANFE ainda não gerado não tem tamanho: a cota esgotada recusa antes de gerar,
e o saldo menor que o PDF, só depois.

`databaseBytes` mede os registros fiscais com `getDocumentSize`, incluindo os
campos de sistema. Não mede índices, réplicas, dados operacionais, auth ou o
banco físico faturado pelo Convex. Não vender essa medida como tamanho total
do banco.

A exportação assistida de uma organização arquivada (ADR 0009, §7) não entra
nesses totais: a Freecorps a paga (decisão 3 de 30/10/2026). Suas partes não
reservam `temporaryBytes` nem `exportsBytes`, e o download não conta em
`downloadsBytes`.

A admissão verifica estoques e reserva antes do transporte; captura mantém
18 MiB, emissão 18 MiB e cancelamento 16 MiB. Na importação, com a política de
capacidade ligada, o lote reserva `filesBytes` na admissão e é recusado ali
se o estoque não comporta. Com ela desligada, nada é recusado por estoque e a
admissão não grava estoque: o upload reserva a mesma chave antes de guardar o
primeiro byte (`importUpload.inspect`), e o estoque mede o arquivo desde ali.
Assim as admissões simultâneas de uma organização não regravam o mesmo total
de estoque (#559). Se a política for ligada com um lote já admitido e ainda
sem upload, o upload passa pela checagem completa de estoque e plano e pode ser
recusado; nenhum byte é guardado sem reserva, e a reserva de uso do lote é
liberada na expiração. A revisão de `capacityAccounts` só sobe enquanto a conta
não está pronta, que é quando uma recontagem precisa saber de gravações
concorrentes. Uma reserva, confirmação ou liberação que não move nada, como a
confirmação de zero byte depois que o upload consumiu a reserva ou um registro
fiscal regravado do mesmo tamanho, não lê nem regrava o total nem a conta
(#67): o estoque não mudou, e um total ausente vale zero. Isso corta
gravações, não conflitos; os conflitos caem com as faixas abaixo. A medida
está em `platform/convex/capacityContention.benchmark.test.ts`.

Cada total de capacidade também fica dividido em faixas (`lane`) de
`capacityTotals` (#579, #671), com a mesma regra de exatidão das faixas de
uso: parcela por concessão (`grant`, que inclui a versão da política de
planos) e o contado mais as parcelas válidas nunca acima do limite. Cada
transação sorteia uma faixa e faz nela os seus movimentos; a reserva guarda a
faixa no evento, e a confirmação, a liberação e o arquivo que consome a reserva
voltam a ela. Assim, projeção, checkpoint e as etapas de importação e captura
da mesma organização só disputam uma linha quando sorteiam a mesma faixa. A
checagem (`checkCapacity`) e o movimento ficam na mesma transação, na mesma
faixa. Um limite menor que o número de faixas não tem parcela por faixa, e
toda reserva dele lê todas as faixas.

O estoque que sai (arquivo apagado, registro que diminui) sai da faixa sorteada
pela transação, mesmo que outra faixa o tenha recebido. Por isso o `committed`
de uma faixa pode ficar negativo; o total, a soma das faixas, não fica, porque
`capacityFiles`, `capacityRecords` e `capacityEvents` contam cada unidade uma
vez, e a soma é conferida sempre que todas as faixas são lidas. Reserva e
parcela nunca ficam negativas: a reserva sai da faixa do evento, ou, se ela não
a tiver mais (faixas dobradas ou recontadas), da faixa 0 e das outras. Uma
faixa diferente de 0 que fica vazia é apagada. A recontagem
(`capacity.reconcile`) grava o estoque recontado na faixa 0 e apaga as outras
faixas e as parcelas. A prova está em `platform/convex/capacityLanes.test.ts`.

Os campos novos (`lane` e `allowance`/`grant` nos totais, `lane` nos eventos e
`slot` nos leases de concorrência) são opcionais, mas o schema anterior não os
declara. Voltar a 8 faixas também exige o fold antes: o código de 8 faixas
recusa um total com mais de 8 linhas (`Invalid capacity balance`) e, com 8 ou
menos, não lê as faixas 8 a 15, então não vê as parcelas delas e poderia
admitir além do limite. As parcelas
repartidas com 8 faixas continuam válidas com 16, porque a soma do contado com
as parcelas de uma concessão nunca passa do limite, qualquer que seja o número
de faixas. Para voltar atrás, defina `FNFE_CAPACITY_LANES=off` no deployment e
execute `capacityLanes:foldLanes` com `{"stage":"totals","cursor":null}`. Com a
chave desligada, toda gravação nova vai para a faixa 0 sem parcela, e um lease
novo não ocupa vaga. O fold soma cada faixa na faixa 0 e remove as parcelas;
as etapas seguintes, agendadas por ele, tiram `lane` dos eventos e `slot` dos
leases. Ao terminar, o código anterior pode ser publicado com o deployment em
uso.

Uma resposta fiscal admitida
permanece preservada mesmo após vencimento ou mudança do plano. Materialização
fiscal interrompida por limite mantém o original para reparação. Exportar
continua possível com o estoque original cheio, sujeito à reserva temporária
e às cotas de tráfego. Não há cobrança de excedente nem exclusão por atingir cota.

A conta de capacidade (`capacityAccounts`) nasce pronta quando a organização
ainda não tem fonte fiscal. Ela é aberta antes da primeira fonte: na reserva
de importação, exportação ou emissão, no plano e na ativação da captura, antes
de gravar o fluxo ou de receber um fluxo transferido (#309). Uma captura
ativada primeiro não deixa a conta à espera de um inventário que ninguém
dispara. O fluxo transferido não leva estoque: os arquivos e registros dos
lotes que ele já capturou continuam contados na organização de origem. A
recontagem segue a mesma regra: `capacity:inventory` atribui cada lote à
organização da operação que o gravou, não à dona atual do fluxo, como já fazem
o arquivo econômico e a guarda fiscal. Recontar o destino não conta os lotes
da origem, e recontar a origem, inclusive depois de um restore, não os perde
(#332).

Organizações que ativaram a captura antes dessa correção podem ter ficado com
a conta não pronta, ou com o fluxo e sem conta, que a primeira reserva abre
não pronta. Elas só saem desse estado pelo inventário: o operador roda
`capacity:inventory` com o `organizationId` da organização, uma página por
chamada, até a resposta trazer `ready: true`. Nada roda sozinho; até lá, cada
gravação de estoque regrava a conta e, com a política ligada, as admissões
de estoque são recusadas com `CAPACITY_INVENTORY_REQUIRED`.

Contas com dados anteriores ou restaurados exigem `capacity:inventory`, em
páginas. O inventário reconcilia fontes, remove contabilidade órfã e reconta
reservas e estoque; gravações concorrentes reiniciam a recontagem. Enquanto
não terminar, `CAPACITY_INVENTORY_REQUIRED` recusa novas admissões. Plano e
inventário concluídos reavaliam as capturas de Produção pausadas; no Sandbox,
alguém as retoma. Estoque não renova no mês.

O mapa de IDs de uma organização reidratada do arquivo econômico
(`coldArchiveIdMap`, ADR 0009, §6) conta em `databaseBytes`, como os registros
fiscais: cada entrada é gravada com a linha nova, em modo de inventário, e
entra em `capacity:inventory`.

A reidratação (ADR 0009, §5) só começa se o estoque medido, com margem de
segurança (`lib/coldArchiveRehydration.ts`), couber no plano pago ativo; senão,
recusa antes de gravar com `QUOTA_EXCEEDED` e o menor plano do catálogo que
comporta. Admitida, ela grava em modo de inventário, sem falhar no meio por
cota, e não conta consumo mensal. A exceção é o arquivo adiado que precisa
voltar quente no meio da etapa fria: cada envio confere o estoque e para antes
de passar do plano.

A restauração isolada de uma organização arquivada, base da exportação
assistida (ADR 0009, §7), não passa por essa admissão. Ela não grava na
origem, não conta estoque nem consumo e não exige plano ativo. Seu custo, uma
execução num Convex descartável, fica fora dos orçamentos dos planos.

Os orçamentos globais reservam a capacidade integral dos planos, inclusive
exportações temporárias, e o subsídio do Sandbox. Não há aporte de custódia
por organização ([ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md),
§7). Cada proprietário pode obter uma organização no Sandbox (sem custo); empresas, membros
e integrações têm limites. O projeto interno do console não consome uma vaga
de integração, nem a empresa de demonstração uma de empresa.

O [arquivo econômico](../operacao/arquivo-economico.md) tem gate próprio.
O ensaio real provou restauração isolada, mas o Convex recusa recriar na origem
os IDs já apagados. Por isso, organizações abertas conservam registros e
arquivos quentes; a remoção desse fluxo está bloqueada. Não há reativação
assistida comprovada nem economia fria para contas abertas inativas.
Encerramento e guarda fiscal continuam regidos por [RETENTION.md](RETENTION.md).
Com a organização em custódia fria, as leituras REST não fiscais
(`GET /v1/companies`, `GET /v1/companies/{id}`, `GET /v1/capabilities` e
`GET /v1/webhook-endpoints`) continuam cobradas em `restReads`, sem a recusa do
arquivo; qualquer outro `GET` responde `ORGANIZATION_ARCHIVED` antes da cobrança
(`usage.chargeRestRead`).
A leitura de documentos e emissões pelo console não consome cota, mas conta
como atividade do [Gratuito parado](ORGANIZATIONS.md#gratuito-parado) para o arquivo econômico: o console grava no máximo
uma marca por organização a cada dia (`archiveNotice.markFiscalRead`, #641).

Um plano sem vencimento usa `endsAt: null`. Ele começa em `startsAt` e
continua sujeito às cotas mensais, sem expirar depois de um período de teste.
O saldo não utilizado não acumula. Ao atingir uma cota, novas operações
daquela unidade são recusadas e podem ser reenviadas no próximo período de
cota ou após a atribuição de um plano com mais capacidade. A captura volta a conferir
a cota no próximo período. O histórico e os
documentos guardados continuam disponíveis, sem cobrança automática de
excedentes ou obrigação de migrar para o pago.

Continuam por organização, sem separação por ambiente, a vigência do plano,
a concorrência dos leases (`usageLeases`), os orçamentos técnicos de
admissão (`usage-organization`, `usage-key`) e a proteção das requisições
REST. Um plano fora da vigência bloqueia os dois ambientes.

Cada lease de concorrência ocupa uma vaga numerada abaixo do limite do plano
(`concurrency`, 8 sem plano) (#579). Um `claim` procura vaga a partir de uma
posição derivada da chave e fica com a primeira livre (vazia, vencida ou já
sua), então dois `claim` da mesma organização só leem os mesmos documentos
quando passam pela mesma vaga, e a liberação apaga só a sua. Renovar um lease
ativo não muda a contagem. Enquanto houver lease ativo sem vaga (anterior às
vagas ou com `FNFE_CAPACITY_LANES=off`) ou numa vaga acima de um limite
reduzido, o `claim` conta todos os leases ativos, como antes das vagas.

A recusa de cota leva `{ code: "QUOTA_EXCEEDED", metric, environment, period }`
nos dados internos. O REST conserva o código público `RATE_LIMITED` e a mesma
mensagem; a chave já define o ambiente da requisição.

`environment` é obrigatório em `usageEvents` e `usageTotals`. Uma instalação
com uso anterior à #429, sem ambiente, publica e migra primeiro uma revisão
que ainda tem `usageMigration`; senão, o schema atual recusa a publicação.

## Admissão e recuperação

A importação reserva arquivos e bytes antes de emitir tickets. Cancelamento
ou expiração do upload libera a reserva. O console cancela só lotes criados
no console; a reserva de uma integração é liberada pela expiração do upload
(`platform/convex/usage.test.ts`). Confirmar novamente não aumenta uso.
O REST repete a mutation de admissão no máximo uma vez após erro técnico,
conservando chave e corpo. A transação pode ter concluído antes da perda da
resposta; nesse caso devolve a reserva existente. Erros de domínio não são
repetidos. Upload, confirmação, reprocessamento e transporte fiscal não usam
essa política. O ensaio hospedado identificou conflitos esgotados no rate
limiter sob rajadas; a repetição reduz a exposição ao erro, mas não amplia
cota nem comprova a meta de latência.
Uploads admitidos podem concluir depois do fim da vigência; novas intenções e
reprocessamentos exigem plano vigente quando existe plano atribuído.

Cada consulta de captura reserva 18 MiB antes de IO: 2 MiB de resposta bruta
e 16 MiB de envelopes expandidos, limites do conector. Ao persistir o lote,
confirma somente os bytes efetivos e libera a diferença. Assim, saldo inferior
a 18 MiB impede nova consulta mesmo se a próxima resposta pudesse ser pequena.
Resultado externo incerto conserva a reserva até reconciliação. Não libere
essa reserva por timeout nem avance o NSU sem persistência.
A reserva sai do saldo de `bytes` do ambiente da captura, que no site é
`production`. Importações e capturas do sandbox não consomem a margem de
18 MiB de que a captura de NF-e precisa para a próxima consulta. O confirmado
costuma ser uma fração pequena da reserva, mas a revisão técnica da #429
manteve a reserva no teto aceito pelo conector. Ela e o teto de 120 consultas
autorizadas por empresa em qualquer hora não aumentam com o preço do plano.

O componente `@freecorps/convex-rate-limiter` aplica orçamentos de admissão
por organização e por chave, além dos limites específicos de cada domínio. Os
orçamentos REST e de uso dividem o saldo em partições, sem renovar a cota na
transição; a recusa consulta todo o saldo disponível e não consome o outro
orçamento. A migração e as restrições de rollback estão em
[patches/README.md](../../patches/README.md). Desde a #559, a admissão de
importação sorteia uma única faixa (`pickLane`) e a usa nos totais de uso e
em todos os orçamentos cobrados juntos, e a proteção REST faz o mesmo: duas
admissões simultâneas da mesma organização só disputam documentos quando
sorteiam a mesma faixa. A captura conserva o cooldown da identidade fiscal,
que não pode ser encurtado pelo plano ou retry manual. Saturação dos leases
adia o claim sem consumir tentativa técnica.

A admissão de importações agrupa pedidos de limpeza de storage em janelas
de um minuto, evitando regravar o mesmo registro global a cada pedido.
O arredondamento só amplia a cobertura do scanner; o prazo mínimo para
excluir um upload órfão e a janela paginada de varredura são preservados.

Cota ou vigência bloqueia novas admissões, sem apagar documentos ou impedir
leitura/download/exportação permitidos pelo escopo. Webhooks já criados
permanecem na outbox; os ainda não admitidos ficam pausados e podem ser
reenviados após a renovação ou a mudança do plano. Os retries da entrega já
admitida mantêm a identidade comercial. CNPJ e captura mostram a operação pausada e seu motivo.

No REST, cota usa HTTP 429/`RATE_LIMITED`; vigência usa HTTP 403/`SCOPE_DENIED`.
A mensagem identifica o plano e `retryable` é `false`. Não tratar todo 429 como
retry automático. Limites técnicos mantêm o comportamento anterior. O console
usa os códigos internos `QUOTA_EXCEEDED`, `PLAN_INACTIVE` e `PLAN_REQUIRED`
para a orientação. `PLAN_REQUIRED` indica falta de plano com cotas: em Produção,
a ação é contratar um plano pago em Uso e plano; no Sandbox, o plano Sandbox
serve, e só o proprietário o ativa.

A tela Uso e plano é só de proprietários e administradores, então a
orientação de um erro de uso depende do papel
(`apps/console/src/billing/usage-errors.tsx`): o gestor é levado à tela; os
demais papéis são orientados a falar com um gestor. A tela mostra o consumo do
ambiente escolhido no seletor da lateral, e o número, a barra e o percentual
contam o mesmo que a cota: confirmados mais reservados. Limite zero aparece como
"fora do plano", nunca como limite atingido, e o limite atingido no outro
ambiente só é avisado quando a lateral oferece a troca (#1509). Os campos de captura
que dizem que o plano conta notas (`countsNotes`, `notesQuota`) chegam a quem
lê a captura, não só aos gestores. `rows`, a soma dos dois ambientes em
`usage:overview`, fica só para o console publicado antes da #429, que uma aba
aberta ainda executa; o console atual não o lê.

O console não calcula a chave do período. `usage:overview` recebe `period`,
uma chave canônica, ou `asOf`, e exige ao menos um deles, porque a query não
lê o relógio. A tela pede `asOf` na hora cheia e o adianta quando um instante
entre ele e o relógio muda o período. A lista de períodos recentes só alcança
os 12 mais novos; um mais antigo continua acessível pela chave.

## Proteção das requisições REST

O wrapper das rotas `/v1/*` autenticadas por API key admite até 60 requisições
por chave e 120 por organização, compartilhadas entre projetos e rotas.
Usa o componente `@freecorps/convex-rate-limiter` com token buckets de capacidade
60/120 e reposição contínua de 60/120 tokens por minuto. Os dois saldos são
conferidos e debitados na mesma mutation. Uma recusa por chave não consome o
saldo da organização. A mutation termina antes da validação do corpo,
consulta de domínio, leitura de storage e telemetria por chamada; falhas
posteriores de parâmetros, escopo ou domínio não devolvem os tokens.

Se a chamada direta do limitador terminar com o erro conhecido de conflito
OCC esgotado em `rateLimits`, o wrapper tenta uma vez adicional, após 25–74 ms.
Esse erro indica uma transação abortada, conforme a
[documentação do Convex](https://docs.convex.dev/error/#write-conflict-optimistic-concurrency-control).
A regra aceita somente a mensagem de sistema conhecida e exclui `ConvexError`;
se o formato mudar, a falha continua sendo propagada. Timeout, transporte,
erro desconhecido e recusa de cota não são repetidos. Assim, a nova tentativa
não trata uma resposta perdida após consumo como se o orçamento estivesse intacto.

A cobrança da leitura (`usage.chargeRestRead`), o limitador e a telemetria
(`observability.recordRequest`) ficam em transações separadas de propósito
(#1019). Juntar a cobrança à telemetria, que roda depois da rota, entregaria o
dado antes da recusa por cota, deixaria de cobrar a leitura recusada com 429 e
perderia a cobrança quando a telemetria falha, porque a falha dela não muda a
resposta. O recibo de `GET /v1/companies` e de `GET /v1/companies/{id}` fica na
transação da consulta porque, na telemetria, se perderia com ela e nas
organizações em custódia fria.

Esse orçamento é independente de `usage-*`, das cotas e da vigência do plano.
Ler e exportar continuam permitidos após o vencimento, sujeitos ao escopo e
ao limite técnico. A admissão não substitui as verificações de autorização
do domínio. Rotação de chave não reinicia o saldo da organização.

Saturação retorna HTTP 429/`RATE_LIMITED`, `retryable: true`, `Retry-After`
em segundos inteiros arredondados para cima, `X-Request-Id` e
`Cache-Control: no-store`. O prazo indica quando haverá saldo se nenhuma outra
requisição o consumir antes. A resposta conserva o envelope de erro do REST.
Não há recibo, auditoria ou log HTTP por recusa. O diagnóstico
`http.rateLimited` é amostrado a no máximo um evento por organização por
minuto, com reposição contínua, e segue a retenção HTTP de 30 dias.
Esse evento não é um contador exato de recusas.

A proteção inclui listagens, detalhes, referências, operações, leitura de
artefatos e endpoints de escrita. Downloads por ticket usam o orçamento da
chave que criou a exportação ou do membro que solicitou o ticket, também
compartilhado por organização. Emitir outro ticket não cria outro orçamento.
A autorização é revalidada pelo download antes e depois de carregar o arquivo.
O envio por ticket não gasta esse orçamento, para um lote íntegro não travar a
chave ou o membro: só o envio recusado depois de ler o corpo conta, num limite
por minuto de quem emitiu o ticket (#1393). Esgotado, todo envio desse emissor
recebe 429 com `Retry-After` antes da leitura do corpo, e outro ticket não abre
outro limite. `OPTIONS` e `/health` não consomem o orçamento REST. Headers Bearer acrescentados a transferências
por ticket não criam uma segunda auditoria de API key.

## Plano e autorização

`usage:assignPlan` é mutation **interna**, destinada ao administrador do
deployment. Com a política comercial ligada, aceita apenas Personalizado,
com cotas e capacidade finitas, preço, custos base/estresse e referência
de pagamento. Recusa organização encerrada e, do congelamento à remoção e
durante a reidratação, responde `ORGANIZATION_ARCHIVING`; uma organização já
arquivada recebe plano ([ADR 0009, §2](../adr/0009-custodia-fria-de-organizacoes-abertas.md#2-a-organização-continua-aberta)). Os planos de catálogo
usam `plans:claimFree` ou a fatura paga do cartão;
o membro não escolhe os números das cotas nem confirma o próprio pagamento.
Com a política desligada, a atribuição assistida anterior continua disponível.
Recebe organização, nome, `startsAt`, `endsAt`, limites de
`imports/captures/registry/bytes/deliveries` e, opcionalmente, `notes`,
concorrência, `expectedVersion`,
referência do operador e motivo. Na atribuição anterior, `null` significa sem cota; zero bloqueia
novas unidades. Cada limite vale separadamente em cada ambiente
([Ambientes](#ambientes)). `startsAt` é epoch em milissegundos. `endsAt` pode
ser epoch em milissegundos, com fim exclusivo, ou `null`, sem vencimento.
Não use uma data distante para simular a ausência de vencimento. O valor
`null` de uma cota significa ausência de limite; o `null` de `endsAt`
significa ausência de prazo e não remove nenhuma cota.

`periodAnchor` é opcional e segue a
[ADR 0012](../adr/0012-periodo-por-aniversario.md#4-modelo-do-período-de-cota):
um instante em milissegundos, no segundo inteiro, até `startsAt`; senão, a
atribuição responde `INVALID_REQUEST`. Uma linha do Sandbox
(`catalogTier: "free"`, a chave interna que o antigo Gratuito manteve) não aceita âncora.

- **Política desligada.** Sem `periodAnchor`, a linha não tem âncora e conta
  pelo mês civil UTC. O operador pode passar uma.
- **Política ligada.** O Personalizado sempre tem âncora: a passada ou, por
  padrão, `startsAt` truncado ao segundo. `endsAt` precisa ser o aniversário
  da âncora que fecha o mês da âncora em andamento, um mês pago por vez. Essa
  regra substitui a recusa de um `endsAt` depois do próximo dia 1. Para
  manter o mês civil, passe a âncora no dia 1 à meia-noite UTC; `endsAt` é
  então o dia 1 seguinte.

A linha nova nunca herda a âncora da linha que substitui.

A operação compara a versão, valida inteiros e grava antes/depois em
`usagePlanAudit`. Alterar plano não zera uso nem desfaz trabalho admitido.
O limite mostrado é o do plano atual, inclusive ao consultar meses anteriores.
Owner/admin consultam os totais organizacionais; papéis com acesso restrito a
empresas não podem inferir atividade de outras empresas pelos totais.

Para operar, identifique o alvo seguindo `docs/operacao/deploy-producao.md` e o runbook da
plataforma antes de chamar a mutation. Conserve o recibo sanitizado de alteração
e informe a versão retornada na próxima mudança. Não publique credencial
administrativa, XML, CPF/CNPJ ou dados de tomadores no motivo.

A ampliação de `endsAt` para aceitar `null` conserva os planos existentes
com datas; não os converte automaticamente. Publique o backend e o console
que reconhecem o valor antes de atribuir o primeiro plano sem vencimento.
Uma aba antiga do console pode interpretar `null` como data zero; peça a
reabertura da tela após a atualização. Um rollback para o schema anterior
não aceita os planos com `null`: não faça esse rollback sem uma migração
explicitamente planejada, nem imponha um vencimento aos planos gratuitos
para contornar a incompatibilidade.

## Retenção

Limite ou vencimento de plano não dispara expurgo. Originais seguem a política
documental; cache CNPJ conserva o expurgo próprio. Eventos de uso e alterações
de plano guardam apenas identificadores internos, unidades, datas e motivo
administrativo. Na 1.0 ficam retidos para reconciliação/auditoria, sem TTL que
permita cobrar novamente uma intenção antiga. Tentativas detalhadas permanecem
no histórico operacional existente. Qualquer redução dessa retenção exige
migração que preserve as chaves idempotentes e os totais; não é tarefa de um
job automático de vencimento comercial. A exceção é o encerramento da
organização: depois dele, uso, totais, planos, recibos e idempotência seguem
a [guarda após o encerramento](RETENTION.md#guarda-implementada-d01) e saem
juntos ao fim dela, quando nenhuma nova intenção pode mais chegar.

`apiUsageEvents` é uma classe diferente: recibos de consultas de empresas que
retornaram sucesso, sem relação com a idempotência comercial de `usageEvents`.
Cada recibo fica até 00:00 UTC do dia de criação mais 31 dias, conservando
30 dias completos após o dia da chamada. O TTL resulta do campo `day` e do
índice existente `by_organizationId_and_day_and_shard`, inclusive em registros
antigos que não possuem `expiresAt`.

`telemetryRetention:sweep` agrega até 50 recibos vencidos por transação e os
apaga na mesma transação. `apiUsageTotals` conserva contagem acumulada e
primeira/última data por organização, projeto, ambiente e rota. Reexecutar o
lote não duplica os totais. O total histórico é a soma do agregado com os
recibos ainda detalhados; não somar novamente os recibos já apagados.
O agregado não tem TTL nem dimensões de dia ou chave: há no máximo quatro
registros por projeto para as duas rotas e os dois ambientes atuais.
Não há novo endpoint público para esses totais.

O detalhe cresce com o tráfego admitido durante a janela, não com todas as
tentativas, e o teto da proteção REST limita a cardinalidade, sem medir custo.
Sem recibos ou outras classes de telemetria pendentes, a limpeza não mantém
job recorrente.

### Conferência da limpeza

Cada recibo arma a limpeza da organização ao ser inserido, por agendamento
explícito, sem depender de crons. Confira no deployment os agendamentos de
`telemetryRetention:sweep`, a ausência de recibos vencidos após drenar os
lotes e a conservação de `apiUsageTotals.count + quantidade de detalhes` por
organização/projeto/ambiente/rota. Uma cadeia parada é rearmada pelo próximo
recibo e pela varredura de recuperação (`chainInspection.ts`); se o expurgo
atrasar, investigue falhas do scheduler e não apague recibos manualmente.
Histórico fiscal, `usageEvents`, `usageTotals`, planos e outbox não participam
dessa compactação.

## Provas

Uma chamada ao componente confere e consome os dois orçamentos REST na mesma
transação, e a recusa não consome nenhum. A admissão da importação reserva
arquivos e bytes em paralelo por arquivo, pois são métricas distintas, e
consome o limite técnico ao final da mesma mutation, para reduzir a janela de
conflito dos contadores; se recusar, a transação inteira desfaz lote,
arquivos, reservas e agendamentos.

Para o piloto privado, o mantenedor fixou p95 de até 1.200 ms nas leituras e
2.500 ms nas admissões, com 20 clientes em duas organizações; o perfil com
plano e leituras concorrentes foi aceito em 29/10 na #79. Os 800 ms/1 s
continuam alvos de otimização. Nenhum desses critérios é SLA público. A
retenção dos contadores e do layout de partições está em
[RETENTION.md](RETENTION.md).

As provas locais estão em `platform/convex/usage.test.ts`,
`usageLanes.test.ts`, `lib/quotaPeriod.test.ts`,
`lib/siteCaptureQuota.test.ts`, `freeNotes.test.ts` e `keys.test.ts`, e a
jornada do console em `apps/console/e2e/imports.mjs --usage`. Elas não medem
contenção, latência ou custo do deployment hospedado. O Convex local não
oferece Produção no seletor do console; a jornada a libera para a própria
empresa de demonstração com a mutation local
`testing/usageProof:offerProduction`, sem tocar nas chaves fiscais do
deployment.
