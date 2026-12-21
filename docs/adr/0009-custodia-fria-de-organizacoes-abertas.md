# Custódia fria de organizações abertas

Data: 28/10/2026 · Status: **Aceita** pelo dono do projeto
em 28/10/2026, na [#549](https://github.com/freecorps/freecorpsNFE-arquivo/issues/549).

Em 09/12/2026, a [ADR 0014](0014-guarda-so-com-a-conta-ativa.md) substituiu a
custódia fria de organizações abertas e o financiamento pelo aporte (§8):
organização parada recebe aviso e é encerrada depois de 60 dias de
exportação, sem guarda. O texto abaixo fica como registro da decisão. Desde
a [#498](https://github.com/freecorps/freecorpsNFE/issues/498), não há código
vivo que leve uma organização aberta à custódia: `coldArchive:notice` e
`freeze` a recusam (`ARCHIVE_OPEN_ORGANIZATION`), e o aviso de arquivamento,
o e-mail dele e o "Manter ativa" do arquivo saíram. Continuam no código, sem
caminho novo que os alcance, as regras de custódia (§2), a reidratação (§5) e
o aviso do console de uma organização aberta em custódia; o
[arquivo econômico](../operacao/arquivo-economico.md) diz o que resta.

## Contexto

O [arquivo econômico](../operacao/arquivo-economico.md) (`coldArchive.ts`,
`scripts/cold-tier/cold-archive.mjs`, `scripts/lib/cold-archive.mjs`) move as 25 tabelas
da classe `fiscal` e seus arquivos para um pacote cifrado com age no R2,
depois de aviso, congelamento com quiescência e prova de importação e
reexportação num Convex isolado. Ele só serve a organizações encerradas e
`purged`, porque o Convex recusa recriar na origem um ID apagado:
`import --append` falha com `Cannot recreate document with _id ... that was
deleted` (recibo).
Desde então, organizações abertas, inclusive o Gratuito inativo e o plano pago
sem renovação, conservam todo o estoque quente.

Esse estoque não tem receita. No modelo de custos (cenário
`openOrganizationRetention`), manter quente por 72 meses o estoque de uma
organização sem novas operações custava de 11 a 18 vezes o aporte que a
Freecorps reservava na admissão, conforme o plano. Por isso o catálogo de
planos pagos continuava desligado
([PLATFORM-COSTS.md](../plataforma/PLATFORM-COSTS.md)).

O próprio catálogo frio pesa. `coldArchiveEntries` guarda uma entrada por
registro e arquivo arquivados; numa organização de 100 mil registros, ele
custa em 72 meses a mesma ordem da guarda quente que o arquivo deveria evitar.

A #549 listou três caminhos: aporte maior, revisão de preço ou estoque, e
custódia fria que não dependa de recriar IDs na origem. Uma reserva mensal
tirada da margem foi discutida como variante do primeiro.

## Decisão

O dono do projeto escolheu, em 28/10/2026, a **custódia fria de organizações
abertas com reidratação sob identidades novas**. Uma organização aberta,
inativa ou sem renovação, vai para um pacote cifrado no R2. Na reativação, os
dados voltam à origem com novos IDs do Convex. Enquanto estiver arquivada, a
consulta é somente leitura, por exportação assistida do pacote. Aporte maior,
revisão de preço ou estoque e reserva mensal de margem foram recusados.

As regras abaixo são normativas para a implementação.

### 1. Elegibilidade, aviso e congelamento

A elegibilidade reutiliza a avaliação que já existe em `coldArchive.ts`:

- **Gratuito:** 90 dias sem atividade. Contam mudanças na organização e no
  plano, o consumo em `usageEvents` e os eventos de `capacityEvents`,
  inclusive leituras REST, downloads e exports. Login isolado não conta.
  Contam também as leituras de dados fiscais pelo console, como abrir a
  lista ou o detalhe de um documento
  ([#641](https://github.com/freecorps/freecorpsNFE-arquivo/issues/641)).
- **Plano pago:** 30 dias depois do fim do período pago (`endsAt`) sem
  renovação.

Depois disso vale o aviso de 30 dias, persistido no run. No Gratuito, o aviso
oferece a Proprietário e Administrador a ação "manter ativa", que conta como
atividade e cancela o aviso. No plano pago, a elegibilidade ignora atividade
(`coldArchive.ts` só confere `endsAt`), e o aviso oferece "renovar". O
congelamento recarrega elegibilidade e versão do plano e só grava `frozen`
quando prova, na mesma transação, que não há operação ativa ou incerta, lease,
export, upload, captura nem webhook pendente. Como ele refaz a avaliação,
qualquer atividade no Gratuito ou renovação no plano pago durante o aviso
também impede o congelamento; a organização só volta a ser elegível depois de
cumprir de novo o prazo inteiro.

Nada sai do quente antes da prova de importação e reexportação no destino
isolado, com a validade de 24 horas que o executor já aplica. Uma retenção
legal ativa impede o arquivamento. A guarda fiscal de
[RETENTION.md](../plataforma/RETENTION.md) nunca encurta: o horizonte de 72
meses do modelo é orçamento, não prazo de exclusão.

O executor recusa pacotes acima dos limites de registros, de JSON fiscal e de
arquivos de `lib/coldArchiveCore.ts`. A cota do plano não basta para prever
isso: `databaseBytes` conta só as tabelas de documentos
([USAGE.md](../plataforma/USAGE.md)), enquanto o executor conta todas as de
`ARCHIVE_TABLES`, inclusive operações, tentativas, auditorias e envelopes, e
o JSON serializado pode passar do banco lógico. Com o banco cheio e linhas
pequenas, qualquer plano passa do limite de registros.
Uma organização acima de qualquer limite não é arquivada e fica no caminho
quente, sem financiamento por esta decisão, até os limites subirem com prova
([O que continua em aberto](#o-que-continua-em-aberto)).

**Organização só com Sandbox.** Uma organização que nunca teve dados de
Produção, pelo mesmo critério de `sandboxOnly` de
[RETENTION.md](../plataforma/RETENTION.md#organização-sem-produção-decidido-em-27102026),
não é elegível: o executor não cria run para ela. Assim o expurgo antecipado
do encerramento (`fiscalGuard:early`) continua valendo, porque ele trata
qualquer run em `coldArchiveRuns` como Produção. A alternativa, arquivar e
não contar o run, poria dados sem validade fiscal num pacote com lock no R2,
que não pode ser apagado antes do prazo; o expurgo antecipado deixaria de
alcançá-los. Uma organização com Produção arquiva também suas linhas de
Sandbox, que já seguem a guarda inteira. A consequência é que uma
organização aberta e inativa que só usou Sandbox fica quente sem prazo; o
custo está na seção 8, e o tratamento dela é decisão pendente do dono do
projeto.

### 2. A organização continua aberta

Só a classe `fiscal` vai para o frio, inclusive as auditorias fiscais
(`operationAudit`, `captureAudit` e `certificateAudit`). Ficam quentes as
demais classes de `retentionClasses.ts`: `closure` (organização, membros,
convites, empresas, projetos, chaves, credenciais no cofre, endpoints,
entregas e tentativas de webhook, eventos de outbox, downloads e as
auditorias da organização, da empresa, da integração e operacional),
`commercial` (planos, consumo, totais, recibos e chaves de idempotência),
`control` (inclusive `coldArchiveRuns`, mas não `coldArchiveEntries`, que a
seção 4 compacta), `decision` e `access`.

**O que continua permitido com a organização arquivada.** Hoje o arquivo é
recusado por quatro caminhos, todos com `assertOrganizationHot`:

- `requireMembership` (`platform/convex/lib/organizationAccess.ts`), em toda
  chamada do console, salvo as leituras de estado com `archived: "status"`
  (`plans.ts`, `usage.ts`). Isso recusa hoje até o encerramento (`close`, em
  `organizationClosure.ts`);
- `authenticateKey` e `companyScopeAccess`
  (`platform/convex/lib/operationAccess.ts`), em toda chamada REST com chave;
- `usage.chargeRestRead`, que cobra toda leitura `GET` da REST
  (`lib/externalHttp.ts`) por `reserveCapacity`, cuja
  `assertCapacityWritable` (`lib/capacityCore.ts`) chama
  `assertOrganizationHot` quando a política de capacidade está ligada;
- `allocateOffer` (`platform/convex/lib/planCore.ts`), na atribuição de plano.

A implementação muda esses caminhos para liberar exatamente as ações da tabela
abaixo. Na REST, as leituras liberadas são só as rotas não fiscais que
existem: `GET /v1/companies`, `GET /v1/companies/{id}`, `GET /v1/capabilities`
e `GET /v1/webhook-endpoints`. As escritas liberadas são o `PATCH` de
`/v1/webhook-endpoints/{id}`, só para desligar o endpoint (`active: false`),
e o `POST` de `/v1/webhook-endpoints/{id}/rotate-secret`. Essas leituras
continuam cobradas na cota `restReads`, sem a recusa do arquivo. Elas geram
`capacityEvents` e contam como atividade enquanto o run está em `notice`; a
partir de `frozen`, nada reabre a organização sozinho, e só a reativação
explícita da seção 6 a traz de volta.

| Ação                                                                                                                                 | `notice` | `frozen`, `sealed`, `verified`, `deleting` | `archived` | `restoring`              |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------ | ---------- | ------------------------ |
| Revogar chave de API ou credencial (certificado no cofre, conexão)                                                                   | Sim      | Sim                                        | Sim        | Sim                      |
| Revogar o acesso de um projeto a uma empresa, retirar a liberação da captura, desligar endpoint de webhook ou rotacionar seu segredo | Sim      | Sim                                        | Sim        | Sim                      |
| Remover membro ou cancelar convite                                                                                                   | Sim      | Sim                                        | Sim        | Sim                      |
| Pedido de direitos de titular ([RIGHTS.md](../plataforma/RIGHTS.md))                                                                 | Sim      | Sim                                        | Sim        | Sim                      |
| Solicitar o encerramento (Proprietário)                                                                                              | Sim      | Sim\*                                      | Sim        | Sim\*                    |
| Leituras não fiscais no console e nas rotas REST acima                                                                               | Sim      | Sim                                        | Sim        | Sim                      |
| Pedir a exportação assistida pelo console (seções 3 e 7)                                                                             | Não†     | Sim                                        | Sim        | Sim                      |
| Contratar, renovar ou mudar de plano                                                                                                 | Sim      | `ORGANIZATION_ARCHIVING`                   | Sim        | `ORGANIZATION_ARCHIVING` |
| "Manter ativa" (Gratuito) ou "reativar" (seção 6)                                                                                    | Sim      | `ORGANIZATION_ARCHIVING`                   | Sim        | Repete sem efeito        |

\*O pedido é aceito; o expurgo do encerramento espera o run sair de `deleting`
ou `restoring`. †Em `notice` os dados estão quentes e a exportação normal
continua valendo. `ORGANIZATION_ARCHIVING` é o código proposto para recusar a
troca de plano e a reativação enquanto o arquivamento ou a reidratação estão
em curso; a organização tenta de novo quando o run chegar a `archived` ou
`hot`. Os estados são os de `archiveState`, em `lib/coldArchiveSchema.ts`. **A
revogação de uma chave ou credencial vazada nunca pode ser bloqueada pelo
arquivo.**

Toda outra escrita e toda leitura de dado fiscal continuam recusadas com
`ORGANIZATION_ARCHIVED`.

**Prazo do pacote.** Para organização aberta, o executor grava `retainUntil`
pela guarda contada da data do arquivamento. Enquanto a organização continuar
aberta, o `retainUntil` do run e o lock dos objetos no R2 (pacote, catálogo e
mapa) são renovados antes de vencer. Um pacote nunca vence com a organização
aberta e arquivada. Depois da conferência final da reidratação e da volta a
`hot`, a renovação do lock daquele pacote para: ele vence no `retainUntil`
vigente e não é apagado antes. Até vencer, um pacote de ciclo anterior
continua custando no R2.

**Encerramento de uma organização arquivada.** Encerrar continua possível. A
janela de 30 dias da D01 vale como de costume, e a exportação nessa janela é
a assistida da seção 7, porque os dados estão no frio. A guarda após o
encerramento conta da data do encerramento, como em
[RETENTION.md](../plataforma/RETENTION.md#guarda-implementada-d01), e o
`retainUntil` do run e o lock passam ao maior entre o prazo atual e o do
encerramento: o lock só pode ser estendido. O run arquivado
continua como o arquivo de uma organização encerrada.

### 3. Estado arquivado e recusa de admissões

Do congelamento até o fim da reidratação, o servidor recusa toda admissão
fiscal da organização: importação, captura, emissão e cancelamento NFS-e e
exportação de dados fiscais. A recusa já existe em `assertOrganizationHot`,
lida na mesma transação da escrita, com o código interno
`ORGANIZATION_ARCHIVED`. Hoje o REST a traduz para `SCOPE_DENIED`, HTTP 403.
A implementação passa a responder `ORGANIZATION_ARCHIVED` como código próprio
do contrato, proposto com HTTP 409, para que a integração distinga arquivo de
falta de permissão. A versão do contrato segue o comparador de
`packages/contracts`.

Uma leitura REST de documento, operação, importação ou emissão de organização
arquivada responde `ORGANIZATION_ARCHIVED`, nunca `NOT_FOUND`. O console
mostra o estado arquivado, a data, o motivo e o caminho para reativar ou
pedir a exportação assistida, sem sugerir retomada imediata.

A recusa protege a regra "retentativa não pode duplicar efeito". Com a
identidade de deduplicação no frio, uma importação aceita durante o arquivo
passaria pela deduplicação sem encontrar o original; uma emissão poderia
reutilizar um número de DPS. Por isso:

- **Chaves de idempotência e recibos** (`idempotencyRecords`,
  `operationReceipts`) já são `commercial` e ficam quentes. Durante o
  arquivo, uma repetição com a mesma chave responde `ORGANIZATION_ARCHIVED`
  antes de ler o registro: `authenticateKey` e `companyScopeAccess`, em
  `platform/convex/lib/operationAccess.ts`, e `requireMembership`, no
  console, já chamam `assertOrganizationHot` antes de ler o registro de
  idempotência. A guarda que precisa manter `assertOrganizationHot` é
  `companyScopeAccess`: `memberAccess` a chama, e `keyAccess` e
  `connectionAccess` (`lib/stripeAccess.ts`) passam por ela em
  `projectAccess`. Assim a garantia vale mesmo com as exceções da seção 2,
  que não passam por essa guarda. Desligar e rotacionar um endpoint de
  webhook pela REST hoje passa por `endpointAccess`, `keyAccess` e
  `projectAccess` (`lib/webhookAccess.ts`); a implementação dá a essas duas
  ações um caminho próprio, que confere chave, projeto e concessão sem a
  recusa do arquivo e não lê dado fiscal, em vez de afrouxar
  `companyScopeAccess`. Depois da reidratação, a repetição devolve
  a operação sob o ID novo, resolvido pelo mapa da seção 6.
- **Numeração e captura** ficam quentes como cerca mínima: as linhas
  inteiras de `dpsSequences` e de `captureStreams` entram no pacote, mas não
  saem do banco. Ficam com os IDs originais. São poucas linhas por
  organização, até mil streams pelo limite do executor, e impedem reusar
  número ou recomeçar a captura do zero.
- **Identidade de deduplicação dos documentos** vai para o frio com o
  documento. A cerca é a própria recusa: nenhuma admissão reabre antes de a
  reidratação gravar e conferir todos os documentos. Uma cópia quente por
  documento custaria o mesmo que o catálogo que esta decisão compacta.

### 4. Catálogo compactado

Depois de `archived`, `coldArchiveEntries` não fica quente. As entradas do run
viram um objeto cifrado com age, com os mesmos custodiantes do backup, gravado
no R2 por escrita condicional. Um manifesto próprio do catálogo, imutável,
guarda hash e tamanho do texto claro e da cifra; o run guarda o hash desse
manifesto. O manifesto do pacote, já selado, não muda.

As entradas só saem do banco depois de baixar, decifrar e comparar o objeto
com elas: contagem, IDs originais, hashes e metadados de storage. Da custódia
ficam quentes somente a linha de `coldArchiveRuns` e a cerca da seção 3.
Também ficam quentes, como diz a seção 2, as classes `closure`, `commercial`,
`control` (sem `coldArchiveEntries`), `decision` e `access`. O objeto do
catálogo passa a ser dependência permanente do backup, como o pacote. A regra
vale para todo run que chega a `archived`, inclusive de organizações
encerradas, porque o custo do catálogo é o mesmo.

### 5. Reidratação com identidades novas

A reidratação nunca usa `import --append` nem `--replace` na origem com os IDs
originais. Ela:

1. Exige, para planos pagos, plano ativo, e para qualquer plano, que o
   estoque do pacote caiba na capacidade do plano atual de banco e arquivos.
   Se não couber, recusa antes de gravar e indica o plano que comporta. A
   checagem usa a unidade que `capacityCore` conta, o tamanho lógico de
   `getDocumentSize`, e não o `databaseBytes` do manifesto, que mede JSON. O
   executor soma só as linhas das tabelas rastreadas pela cota, as seis de
   documentos, já com os campos que a reidratação acrescenta, mais o mapa de
   IDs da seção 6. Acrescenta uma margem de segurança fixada e documentada em
   [USAGE.md](../plataforma/USAGE.md) e confere os arquivos pelos bytes do
   manifesto. O mapa passa a ser rastreado como estoque; essa contabilização
   é implementada no PR do mapa. Passada essa admissão, a reidratação não
   falha no meio por cota: as linhas entram na contabilidade em modo de
   inventário, como na recuperação (`restoringInventory`, em `capacity.ts`).
2. Baixa e decifra pacote e catálogo e confere seus hashes com os manifestos.
3. Trabalha em duas passagens. Na primeira, envia cada arquivo e insere cada
   linha com `insert`, que gera ID novo, gravando o mapa; as referências
   ainda apontam para os IDs originais. Na segunda, reescreve as
   referências. Assim uma referência à frente, como
   `documentVersions.operationId` para `operations`, encontra o ID novo
   qualquer que seja a ordem das tabelas. O SHA-256 e o tamanho de cada
   original precisam ser iguais aos do pacote; a diferença interrompe a
   reidratação. As linhas que ficaram quentes (`dpsSequences` e
   `captureStreams`) não são recriadas: mantêm os IDs, e as referências a
   elas não são reescritas.
4. Os uploads correm numa action, fora da transação. O mapa de arquivos usa
   como chave o ID de storage original. Antes de enviar, o executor grava a
   intenção de upload (run e ID de storage original) e, depois, o ID de
   storage novo nela. Numa tentativa repetida, reaproveita só o ID de storage
   gravado na intenção, se ele existir e tiver o SHA-256 e o tamanho
   esperados; se não, envia de novo. O executor nunca escolhe um arquivo que
   não esteja registrado na intenção nem procura arquivos por SHA-256 no
   `_storage`: não há índice, e originais iguais existem entre organizações e
   dentro de uma mesma organização. A regra de não compartilhar arquivo de
   `exclusiveFile` continua valendo. Uma queda entre `ctx.storage.store` e a
   gravação do ID novo na intenção deixa um arquivo órfão, que nenhum registro
   aponta. A limpeza desses órfãos fica em aberto.
5. Reescreve toda referência para o ID novo. A lista de campos sai do
   schema, não de uma enumeração escrita à mão: todo `v.id` que aponta para
   uma tabela de `ARCHIVE_TABLES` ou para `_storage`, em qualquer tabela,
   mais os campos de `ARCHIVE_STORAGE_FIELDS`. Os campos que `archiveOwner`
   segue (`documentId`, `operationId`, `batchId` e outros) são exemplos, não
   a lista. O inventário de capacidade não é reescrito: `removeHotBatch`
   (`coldArchive.ts`) já apaga `capacityRecords` e `capacityFiles` das
   linhas e arquivos removidos, e a reidratação os recria com
   `trackDatabaseRecord` e `trackStoredFile`, em modo de inventário, para os
   IDs novos. O inventário das linhas da cerca (`dpsSequences` e
   `captureStreams`) nunca sai e continua com os IDs delas. Referências
   guardadas como texto seguem regra explícita:
   - `capacityRecords.key` (`tabela:id`) é recriado com o ID novo, como
     acima, e não entra na lista de campos reescritos;
   - `outboxEvents.resourceId`, `logicalKey` e `body`, e `capacityEvents.key`
     registram o que já aconteceu e mantêm o ID antigo, resolvido pelo mapa
     quando lido;
   - `idempotencyRecords.key` não é reescrito. Algumas chaves são compostas
     com IDs de linhas arquivadas, como as do reprocessamento de recusas
     (`refusalReprocess.ts`: a operação anterior, e a operação com o
     artefato). Todo código que compõe uma chave assim usa o primeiro ID de
     cada linha (item 6), para que a chave continue a mesma em todos os
     ciclos e a repetição não refaça o efeito;
   - `operations.request` e `operations.response` são JSON da linha
     arquivada e entram na conferência de hash como estão. Os IDs dentro
     deles (`artifactId`, `previousOperationId`, `documentId`) não são
     reescritos; quem os lê depois da reidratação os resolve pelo mapa.

   Um teste de cobertura falha se um `v.id` desses ficar fora da lista, ou se
   um campo de texto que guarda ID de tabela arquivada não estiver
   classificado como reescrito ou mantido, como o `satisfies` de
   `retentionClasses.ts` falha com uma tabela sem classe.

6. Grava em cada linha o par "primeiro ID / primeira criação": o `_id` e o
   `_creationTime` que a linha teve antes do primeiro arquivamento. O par é
   gravado uma vez, no primeiro ciclo, e nunca muda. Listagens, ordenação e
   paginação usam a primeira criação, para que um documento reidratado não
   apareça como novo.
7. Reidrata o histórico inteiro: versões, itens, eventos, tentativas,
   auditorias e originais de lotes. Nada é descartado para caber.
8. Não enfileira webhooks. Eventos históricos não são entregues de novo; a
   integração lê o estado atual pela API.
9. Não conta como consumo mensal de importação ou captura. Conta no estoque.

**Mudança de schema durante a guarda.** O manifesto registra a versão do
schema fiscal com que o pacote foi feito. A reidratação e a restauração
isolada aplicam, antes do `insert`, as migrações de pacote versionadas desde
essa versão até a atual. A conferência de hash compara a forma anterior à
migração, o JSON do pacote, e não a linha migrada. As migrações de pacote são
idempotentes e testadas contra pacotes de cada versão anterior.

A reidratação é idempotente e retomável. O run fica em `restoring`, com
cursor e passagem; cada linha nova e sua entrada no mapa são gravadas na
mesma transação, então repetir um lote encontra o mapa e não duplica.

A conferência final tem uma forma canônica. Para cada linha reidratada, o
executor reconstrói a linha como ela estava no pacote deste ciclo: remove só
os campos acrescentados neste ciclo, troca cada referência pelo ID anterior
com o mapa inverso deste ciclo, devolve o `_id` e o `_creationTime` que o
mapa guarda como anteriores e serializa com `archiveRowJson`. No primeiro
ciclo, isso remove também o par "primeiro ID / primeira criação"; num ciclo
seguinte, o par já estava na linha arquivada e fica. O SHA-256 desse
texto precisa ser igual ao `sha256` da entrada do catálogo. Para arquivos, os
metadados de storage reconstruídos com o ID de storage, o `_creationTime` e o
`contentType` originais seguem a mesma regra, e os bytes do upload novo
precisam ter o SHA-256 e o tamanho gravados nesses metadados. Só depois de
todas as linhas e arquivos conferirem o estado volta a `hot` e as admissões
reabrem.

### 6. IDs antigos

Ao reidratar, a origem passa a guardar quente um mapa por organização. Cada
entrada guarda a tabela, o ciclo, o `_id` e o `_creationTime` anteriores e o
ID novo. O mapa só existe depois da reidratação e acompanha a organização
enquanto ela e a guarda existirem. Ele conta no estoque da organização e na
checagem da seção 5, item 1. Tem uma entrada por linha, a mesma ordem do
catálogo: pela medida do catálogo, cerca de 33 MiB por 100 mil linhas, valor
não medido para o mapa. Ao arquivar de novo, o mapa vai para o pacote ou é
compactado, como diz a regra abaixo.

Integrações guardaram IDs antigos em seus bancos e em webhooks já entregues.
Uma rota REST que recebe um ID primeiro busca o registro; não o encontrando,
busca o ID no mapa da organização da chave. Se houver, responde o recurso
atual, com o `id` novo, depois de conferir acesso, escopo e concessão sobre o
registro resolvido. `NOT_FOUND` só sai quando o ID não pertence à organização
em nenhum dos dois lugares. O SDK e o contrato documentam essa troca de `id`.
Um ID antigo de outra organização nunca resolve.

Depois da reativação, respostas REST e eventos de webhook de um recurso
reidratado trazem também o primeiro ID, num campo como `originalId`, e
opcionalmente a cadeia de IDs anteriores. Um
receptor que deduplica pelo ID reconhece o recurso que já conhece e não cria
outro efeito.

Uma chave de idempotência compara o pedido pelo `requestHash`, calculado
sobre o ID exatamente como o chamador o enviou. O servidor nunca traduz um ID
antigo pelo mapa antes do hash: a repetição legítima de um pedido feito antes
do arquivo precisa dar o mesmo hash, e não `IDEMPOTENCY_CONFLICT`.

**Arquivar de novo depois de uma reativação.** Uma organização reativada pode
voltar a ser elegível. O novo arquivamento leva o mapa no pacote seguinte, ou
o compacta no R2 como o catálogo; ele não fica quente por inteiro enquanto a
organização estiver arquivada. As referências se compõem: um ID de qualquer
ciclo, inclusive um intermediário, resolve pela cadeia antigo → novo1 → novo2
até o ID atual, sem parar no meio. Antes de cada novo arquivamento, a
Freecorps recompõe o aporte da organização para o ciclo seguinte. Se o
Gratuito terá limite de reativações é decisão pendente do dono do projeto.

**Quem reativa.** Num plano pago, a reativação começa com a contratação ou a
renovação do plano. No Gratuito, o Proprietário pede a reativação no console,
pela ação "reativar", equivalente ao "manter ativa" do aviso. Nos dois casos a
reidratação segue a seção 5, e o aporte é recomposto antes de um novo
arquivamento, pela regra acima.

### 7. Consulta somente leitura enquanto arquivada

Direitos de acesso e portabilidade não dependem de reativar. Enquanto a
organização estiver arquivada, o atendimento autorizado restaura o pacote no
destino isolado (`scripts/cold-tier/cold-archive.mjs restore`) e entrega
a exportação a quem tem papel para recebê-la, conforme
[RIGHTS.md](../plataforma/RIGHTS.md). Até a PR 8 esse comando recusava um
run com `reason` diferente de `closed` (`ARCHIVE_REACTIVATION_UNPROVEN`); desde
ela, serve a organizações encerradas e abertas
([O que continua em aberto](#o-que-continua-em-aberto)). Isso não é reativação
comercial, não exige plano ativo e não altera a origem. Cada exportação assistida custa uma
restauração isolada, que o aporte não financia: o pacote frio inclui só a
reidratação. Formato, canal e custo da entrega foram decididos em
[30/10/2026](#decisões-de-30102026).

### 8. Financiamento

O aporte de cada organização, reservado na entrada do plano, financiaria
este caminho: o pacote frio, que já inclui uma reidratação, um mês de
transição quente e a linha do run quente por 72 meses (cenário
`openOrganizationColdCustody` do modelo de custos). A conta só fechava na
aritmética, com folga de R$ 0,30 no Intermediário e R$ 1,27 no Grande, dentro dos
limites do executor e sem contar as linhas `closure` e `commercial` que ficam
quentes durante a custódia, as tabelas fiscais que a cota não mede, as
exportações assistidas e o rearquivamento. Ficavam fora do financiamento a
janela sem receita do plano pago e as organizações abertas só com Sandbox,
quentes sem prazo.

A [ADR 0014](0014-guarda-so-com-a-conta-ativa.md) substituiu esta seção e
tirou o aporte por organização.

## Consequências

- O catálogo deixa de ser bloqueado pela guarda quente das organizações
  abertas **quando** a custódia estiver implementada e provada. Até lá, nada
  muda no hospedado: o fluxo continua atrás de `FNFE_COLD_ARCHIVE=enabled`,
  desligado, e organizações abertas ficam quentes.
- A integração passa a lidar com um estado novo (`ORGANIZATION_ARCHIVED`) e
  com a troca de `id` depois da reativação. As duas coisas mudam o contrato
  REST e o SDK.
- Uma organização reativada continua com o mesmo histórico, mas cada registro
  fiscal recriado tem ID novo. O ID original fica no registro e no mapa.
- A reativação não é imediata: depende do tamanho do pacote e da operação
  assistida. O console e a API não prometem prazo antes de medi-lo.
- Enquanto a organização estiver arquivada, a captura NF-e fica parada. A
  Receita só distribui documentos por tempo limitado. Se, na volta, ela não
  tiver mais o começo do trecho, o stream fica em atenção com
  `RECONCILIATION_UNAVAILABLE`, como na
  [ADR 0008](0008-perda-fiscal-em-captura-de-integracao.md): só o
  Proprietário aceita a perda, com motivo, e ela nunca é aceita
  automaticamente. O aviso de 30 dias precisa dizer isso.
- O objeto do catálogo e o pacote são dependências permanentes do backup.
  Rotação de custódia e coleta precisam considerá-los.

## Decisões de 29/10/2026

O dono do projeto decidiu, na
[#549](https://github.com/freecorps/freecorpsNFE-arquivo/issues/549), duas regras que
completam a seção 1. O texto acima continua como foi aceito; onde ele diverge,
valem estas.

1. **Plano pago sem renovação: um só mês quente.** O aviso de 30 dias começa
   logo no fim do período pago (`endsAt`), e o congelamento fica possível 30
   dias depois do aviso. Antes eram 30 dias depois de `endsAt` e mais os 30
   do aviso, dois meses quentes. O mês que sobra é o do aviso, que o aporte
   financia como mês de transição. Com isso fecha o déficit da janela sem
   receita da seção 8: não há mais um segundo mês quente sem financiamento
   (cenário `paidExpiryWindow` do modelo). A folga é tão pequena que o tempo
   de prova e remoção depois do aviso, fora do modelo, volta a ser déficit se
   atrasar o congelamento. O Gratuito não muda: 90 dias sem atividade e
   depois o aviso de 30 dias.
2. **Organização aberta só com Sandbox.** Continua inelegível ao arquivo:
   `coldArchive:notice` recusa com `ARCHIVE_SANDBOX_ONLY`, pelo mesmo critério
   de `sandboxOnly` (`fiscalGuard.ts`), e nenhum run é criado. Depois de 90
   dias sem atividade, ela recebe um aviso de 30 dias e, sem resposta, a
   Freecorps a encerra. O encerramento segue o caminho de hoje, com o expurgo
   antecipado do Sandbox (`fiscalGuard:early`).

   Uma escolha da implementação, fora do texto da decisão: organização com
   plano pago em vigor, pedido aguardando pagamento ou cartão renovando não
   recebe aviso nem é encerrada, como no encerramento pelo operador
   ([arquivo econômico](../operacao/arquivo-economico.md#encerramento-de-organização-só-com-sandbox)).

### Emendas tomadas com a ADR 0010

Com a ADR 0010, da guarda em camadas
([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642), talvez ainda
não integrada), o dono do projeto decidiu duas emendas a esta ADR. O texto
das seções 4 e 5 continua como foi aceito; onde diverge, valem estas.

1. **Reidratação só da janela quente** (emenda ao item 7 e à checagem de
   capacidade do item 1 da seção 5). Volta ao banco quente só o que cai na
   janela quente do plano: 3 meses no Gratuito e 12 meses nos planos pagos.
   O resto vai direto para a camada fria da ADR 0010, sem apagar nada. A
   checagem de capacidade da reidratação conta a janela quente mais o
   resíduo de todas as notas. Por ordem do dono do projeto, a reidratação
   começou com o histórico inteiro no quente, porque a camada fria da ADR
   0010 só existe depois da fase C dela; a emenda veio na fase C2
   ([#689](https://github.com/freecorps/freecorpsNFE-arquivo/issues/689),
   [ADR 0010](0010-guarda-em-camadas-e-custo-dos-planos.md#fases)).
2. **Pacote por referência** (emenda ao empacotamento das seções 4 e 5). O
   pacote desta ADR referencia por hash os objetos que já estão na camada
   fria da ADR 0010, sem copiá-los, e o lock do R2 segue o mais longo dos
   dois prazos. Por consequência, a camada fria da ADR 0010 fica no R2, fora
   do deployment. Pela ADR 0010, o XML original de uma nota fria também fica
   no R2, então os objetos referenciados incluem o original. A referência
   por hash entra na fase C da ADR 0010: antes dela não há objeto frio a
   referenciar.

## Decisões de 30/10/2026

Tomadas pelo dono do projeto, sobre a exportação assistida da seção 7, que a
PR 8 deixou em aberto:

1. **Formato.** O cliente recebe a mesma exportação de
   [EXPORTS.md](../plataforma/EXPORTS.md), só com os documentos fiscais da
   organização. O JSONL do Convex restaurado no destino isolado não sai da
   Freecorps: ele traz campos internos, como hashes, tabelas de controle e
   IDs internos, que não fazem parte do que o cliente recebe. A entrega usa
   o mesmo download assinado e com prazo das exportações, nunca anexo de
   e-mail. O destino isolado é apagado depois da entrega, como em
   [restauracao.md](../operacao/restauracao.md).
2. **Canal.** O pedido passa pelo suporte e só vale quando vem do
   Proprietário da organização, conferido pela conta. Não há botão no
   console na 1.0. O caminho principal para quem quer os dados continua
   sendo reativar e usar a exportação normal. A linha "Pedir a exportação
   assistida pelo console" da tabela da seção 2 descreve o fluxo futuro.
3. **Custo.** A Freecorps paga a restauração isolada, sem cobrar do cliente.
   Para conter abuso, vale no máximo uma exportação assistida a cada 30 dias
   por organização. O limite não se aplica a pedido de titular por
   [RIGHTS.md](../plataforma/RIGHTS.md), que segue os prazos de lá.

## O que continua em aberto

A série de PRs do plano da #549 e a #691 implementaram as seções 1 a 7 e as
decisões de 29/10 e 30/10, atrás de `FNFE_COLD_ARCHIVE`. O que resta no
código e as escolhas da implementação onde esta ADR é omissa estão no
[arquivo econômico](../operacao/arquivo-economico.md). Depois da ADR 0014,
nada novo chega à custódia, e o que segue em aberto vale só para os runs que
já existem:

- levar o mapa de IDs no pacote ou compactá-lo num novo arquivamento; hoje o
  mapa do ciclo anterior fica quente por inteiro durante a custódia, contra a
  seção 6;
- as migrações de pacote, quando houver a versão 2 do schema fiscal; até lá
  um pacote de outra versão é recusado (`ARCHIVE_SCHEMA_MIGRATION_REQUIRED`);
- duas cópias independentes do pacote e a decifração com as identidades dos
  custodiantes reais, que o ensaio da #691 não cobriu;
- os limites do executor da seção 1, que precisam subir com prova antes de
  uma organização acima deles usar este caminho;
- o backup integral do Grande: o incremental recusa conjuntos acima de
  1 GiB, incluindo arquivos, e o Grande admite 2 GiB de arquivos.

Num deployment restaurado de um backup para ensaio, só se usa `restore`, que
é somente leitura: `archive` e `compact` gravam no mesmo prefixo `cold/` do
R2 que a produção usa, e `rehydrate` e `orphans` gravam na origem. O executor
não tem como reconhecer um deployment restaurado.

Os demais itens que ficaram em aberto (custos não medidos da custódia, limite
de reativações do Gratuito, textos jurídicos de aviso e reativação, margem e
fundos reais, aceite final para ligar o catálogo) tratavam do financiamento e
da custódia de organizações abertas, que a ADR 0014 substituiu.

Nada desta decisão foi medido em produção.
