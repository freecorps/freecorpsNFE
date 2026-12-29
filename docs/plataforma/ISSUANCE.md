# Emissão NFS-e

Fase 2 da [ADR 0004](../adr/0004-motor-de-emissao-nfse.md) (issue
[#196](https://github.com/freecorps/freecorpsNFE-arquivo/issues/196)). A plataforma
aceita pedidos de emissão e cancelamento de NFS-e pela [API REST](#api-rest)
(`/v1/issuances`), pelo SDK, pelo [console](#console), com sessão Better Auth,
e por funções internas do Convex (`platform/convex/issuance.ts`), e avisa as
transições por [webhooks](#webhooks). No sandbox o transporte é simulado e a
nota sai "sem validade fiscal". A emissão real, em `production`, roda no
próprio site, para a empresa que a [liberou no console](#liberação-da-emissão-real)
([ADR 0013](../adr/0013-emissao-fiscal-no-site.md)). O núcleo fiscal é
`@freecorps/fiscal-nfse` ([README](../../packages/fiscal-nfse/README.md)). O
procedimento do operador está no [runbook](../operacao/emissao-nfse.md).

> [!WARNING]
> Os testes usam o provedor simulado do sandbox ou um transporte substituído,
> com dados e certificado sintéticos, e não comprovam autorização no fisco. A
> prova real vem das notas de teste pelo
> [runbook](../operacao/emissao-nfse.md): uma nota doméstica na homologação da
> IMA de Campinas, exportações na Sefin Nacional de produção restrita e, em
> 08/12/2026, a primeira NFS-e de produção, uma exportação de teste autorizada
> e cancelada pela Sefin Nacional (#6). O resto está em
> [O que não está provado](#o-que-não-está-provado).

## Ambientes e transporte

| Ambiente do projeto | Transporte                                               | Certificado                        | Condição                                                                                                                                             |
| ------------------- | -------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox`           | `simulated` (padrão): autoridade sintética, sem rede     | Não usa                            | Nenhuma. É o perfil hospedado e o transporte de toda empresa fora da lista abaixo.                                                                   |
| `sandbox`           | `producao-restrita`: Sefin/ADN real em produção restrita | A1 ativo da empresa no cofre, mTLS | `FNFE_NFSE_SANDBOX_TRANSPORT=producao-restrita` **e** o id da empresa em `FNFE_NFSE_RESTRICTED_COMPANIES` no deployment (fase 3)                     |
| `production`        | `producao`: produção real                                | A1 ativo da empresa no cofre, mTLS | O site com `FNFE_ISSUANCE_FISCAL=enabled` **e** a empresa com a [emissão liberada](#liberação-da-emissão-real) no console, sem bloqueio da Freecorps |

O transporte é escolhido na aceitação e congelado na emissão. Se a variável,
a lista de empresas ou a liberação mudarem com a operação em andamento, o executor
para: falha definitiva (`ISSUANCE_TRANSPORT_DISABLED`) se nada foi enviado, ou
resultado incerto, que fica em reconciliação, se algo pode ter chegado ao
fisco. O cancelamento só sai pelo mesmo transporte que autorizou a nota
(`ISSUANCE_TRANSPORT_CHANGED`).

A lista `FNFE_NFSE_RESTRICTED_COMPANIES` existe porque o perfil hospedado
atende várias organizações: só a variável de transporte mandaria ao fisco toda
empresa com A1 no cofre. Uma lista vazia ou malformada vale como nenhuma
empresa.

No transporte real, o mesmo A1 aberto do cofre assina a DPS ou o evento e
autentica o mTLS, somente para a origem do alvo resolvido pelo pacote
(`allowedOrigins`, sem redirects). Em produção, o executor ainda confere a
origem contra uma lista fixa no código (`PRODUCTION_ORIGINS` em
`issuanceWorker.ts`), antes da tentativa e de novo antes do cofre; outra
origem recusa a tentativa sem nada sair (`ISSUANCE_TARGET_INVALID`), e o banco
decide o desfecho (`issuanceProcessing.stopIfClosed`): rejeitada de vez se
nada foi enviado, em reconciliação se algo foi. O ADN de produção só recebe os
`GET` da [verificação](#verificação-de-mtls-e-adesão). A chave não é
persistida, retornada nem registrada em log. A PTAX real vem da API pública
Olinda do Banco Central, por HTTPS comum, sem certificado; o executor recusa
outro host. O Convex não tem allowlist de saída: as origens permitidas são as
fixadas no código.

O site é o único lugar da emissão real. Ali, `production` só existe para a
emissão de uma empresa que a liberou ao menos uma vez: antes disso, um pedido
`production` termina em `NOT_FOUND` pelo acesso. O alvo da #50 tem
`PRODUCT_ENV=production`, mas só lê a distribuição de NF-e: lá, emitir ou
cancelar em `production` termina em `NOT_FOUND`, antes de qualquer número
reservado (`requireProductionGate` em `issuance.ts`), e o cofre recusa o A1 da
emissão. O deployment fiscal separado da ADR 0004 §8 foi substituído pela
ADR 0013: `FNFE_ISSUANCE_ENV` e `FNFE_NFSE_PRODUCTION_COMPANIES` são recusadas
em qualquer deployment, mesmo vazias (`Invalid platform configuration`).

### Chave geral do site

`FNFE_ISSUANCE_FISCAL=enabled` no site (`APP_ENV=installation`, base
`sandbox`) deixa as empresas liberarem a emissão real. Na pilha local e na
validação a chave nunca liga, qualquer que seja o valor. Qualquer outro valor,
inclusive ausente, é o corte geral: nenhuma empresa libera, e toda empresa
liberada fica cortada, inclusive para cancelar e reconciliar. Só a leitura do
que foi emitido continua. O resumo do deployment
([`operatorSummary:deployment`](../operacao/deploy-producao.md#perfil-e-chaves-fiscais-do-site),
com a deploy key) informa `issuanceFiscal`; o `/health` público do site só diz
`status` e `sha`.

Uma única resposta decide se uma emissão (ou cancelamento) `production` pode
sair: `productionTransportAllowed` (`lib/issuanceCore.ts`), sobre o transporte
congelado e o estado da liberação da empresa (`issuanceReleaseState`). O
executor a lê antes de cada tentativa e o cofre a lê ao entregar o A1, então
os dois nunca discordam. Se ela fecha antes de uma tentativa que não enviou
nada, a emissão termina rejeitada com `ISSUANCE_TRANSPORT_DISABLED`, de vez e
sem reconciliação. A nota pedida por uma conexão Stripe tem uma condição a
mais nas colunas "Nota nova" e "Reenvio após 404": a liberação que a aceitou
ainda valer e a conexão não esperar confirmação, nessa ordem
([Liberação da emissão real](#liberação-da-emissão-real)).

| Estado da liberação | Nota nova | Cancelamento | Reconciliação sem reenvio | Reenvio após 404 | Leitura |
| ------------------- | --------- | ------------ | ------------------------- | ---------------- | ------- |
| `none`              | Não       | Não          | Não                       | Não              | Não     |
| `released`          | Sim       | Sim          | Sim                       | Sim              | Sim     |
| `withdrawn`         | Não       | Sim          | Sim                       | Não              | Sim     |
| `cut`               | Não       | Não          | Não                       | Não              | Sim     |

`cut` vale para a empresa bloqueada pela Freecorps e para toda empresa
liberada antes quando a chave geral está desligada.

- **Cancelamento de nota autorizada.** Vale também depois que a empresa
  retira a liberação: cancelar não cria nota nova. Bloqueio ou corte geral
  recusam o pedido (`ISSUANCE_PRODUCTION_DISABLED`), e um cancelamento já
  aceito para de vez sem enviar.
- **Reconciliação de emissão já enviada.** Segue a regra do cancelamento: com
  a liberação retirada, a tentativa consulta a DPS pelo Id e, se a nota
  existe, autoriza sem reenviar. Reenviar depois de um 404 é um novo envio e
  exige a liberação valendo, conferida na mesma transação que marca o envio
  (`issuanceProcessing.markSubmitted`): sem ela, nada é reenviado e a operação
  fica em `reconciling` com `ISSUANCE_RESEND_BLOCKED`, até pausar com
  `RECONCILIATION_REQUIRED` e só andar por retomada manual
  ([Retomada](#transmissão-e-reconciliação)). Sem a DPS gravada, uma emissão
  já enviada nunca recebe DPS nova: fica incerta com `DPS_UNAVAILABLE`.
- **Corte.** Bloqueio ou chave geral desligada param tudo, inclusive
  cancelamento e consulta: a emissão já enviada fica em reconciliação sem
  nada sair (`ISSUANCE_TRANSPORT_DISABLED`). A chave geral não apaga a
  liberação, que volta a valer com ela; por isso `status.releaseRecorded` diz
  se há liberação gravada, e o painel deixa o gestor retirá-la durante o
  corte. O mesmo vale para as duas capturas (prova:
  `platform/convex/nfseCaptureRelease.test.ts` › "sob os três cortes, a
  retirada de uma vale quando eles acabam, e as outras voltam (#1132)").

Além disso, em `production`:

- **Só a Sefin Nacional.** O canal de Campinas (`campinas-adn`) não tem
  autorização vista em produção. Uma rota que resolva para ele é recusada
  antes de reservar número (`NFSE_ROUTE_UNSUPPORTED`), sem forçar outro canal.
  O que falta para liberá-lo está na
  [ADR 0004](../adr/0004-motor-de-emissao-nfse.md#6-canal-de-campinas).
- **Sem marcadores do simulador.** Uma descrição com `[simular:` (sem
  diferenciar caixa) é recusada antes de reservar número
  (`ISSUANCE_FIELD_INVALID` com `field` `description`): o marcador iria como
  texto para uma nota real. O mesmo vale para o motivo do cancelamento, que o
  simulador também lê (`CANCEL_REASON_INVALID`). Os códigos são os do contrato
  atual: um código novo exigiria uma versão major da API.

### Política do cofre na emissão

`certificateUse.authorize` trata a emissão como finalidade própria, separada
da captura. Para `documents.issue` e `documents.cancel`, entrega o certificado
só quando o transporte congelado é `producao-restrita` no `sandbox`, com a
empresa ainda liberada pelas duas variáveis acima, ou `producao` em
`production`, quando `productionTransportAllowed` responde sim, a mesma
resposta que o executor lê ([Chave geral do site](#chave-geral-do-site)). O
alvo da #50 nunca recebe o A1 da emissão.

Se o cofre recusa o A1, uma única mutation (`issuanceProcessing.stopIfClosed`)
decide o desfecho na mesma transação, sob o claim da tentativa e pelo que está
gravado. Se algo já foi enviado, a operação segue em reconciliação e nada é
rejeitado. Se a política continua aberta, a recusa é do próprio certificado
(revogado, trocado, vencido) e a tentativa espera. Só sem nenhum envio e com a
política fechada a emissão ou o cancelamento termina de vez com
`ISSUANCE_TRANSPORT_DISABLED`; um cancelamento rejeitado assim deixa a nota
autorizada. Claim perdido não grava nada. A decisão não depende de
`FISCAL_ENV`, que pertence à captura e fica `disabled` no perfil hospedado.

A leitura da [adesão do município](#adesão-do-município) usa o A1 sem
operação, sob a mesma política por ambiente, com ações de auditoria próprias.

Cada uso entra em `certificateAudit` com uma ação por ambiente
(`nfse-transport` na produção restrita, `nfse-production` na produção). O ator
é a origem da operação (a chave, a conexão Stripe ou o membro do cliente),
nunca um login da equipe da Freecorps. Como as ações são distintas das da
captura, emitir não consome o orçamento da prova de captura
(`FNFE_FISCAL_PROOF`) e a política de captura não libera a emissão.

### Liberação da emissão real

A empresa libera e retira a própria emissão real no console
([ADR 0013](../adr/0013-emissao-fiscal-no-site.md)), como a
[captura de NF-e](CAPTURE.md#liberação-fiscal-no-site). As funções ficam em
`issuanceFiscal.ts`; o estado, em `issuanceGates`, e o histórico, em
`issuanceGateEvents`.

- **Liberar** (`issuanceFiscal.enable`): só proprietário ou administrador,
  com login por senha recente ([Organizações](ORGANIZATIONS.md)), chave geral
  ligada, empresa declarada, os
  [termos](../termos/README.md#termos-da-emissão-fiscal) atuais, organização
  aberta, sem bloqueio, A1 ativo e próprio da empresa, perfil NFS-e e plano
  ativo, quando houver. Revoga as chaves de API de produção da organização que
  alcançam a empresa com `documents:issue` ou `documents:cancel`: uma chave
  criada antes da liberação nunca passa a emitir por ela. As demais, como as
  da captura, continuam. Pelo mesmo motivo, deixa à espera de confirmação as
  conexões Stripe de Produção da empresa que ficaram ligadas (abaixo).
- **Retirar** (`issuanceFiscal.disable`): só proprietário ou administrador.
  Nada novo sai; as notas emitidas continuam legíveis e canceláveis, e um
  envio incerto continua reconciliado.
- **Emergência da Freecorps** (`internal.issuanceFiscal.set`): `emergency_withdraw`
  retira e bloqueia, o que para também cancelamento e reenvio; `unblock` tira
  o bloqueio sem liberar nada. Operador e motivo seguem a validação de
  `lib/issuanceGate.ts`, a mesma da emergência da captura. O workflow
  `nfse-fiscal.yml` chama as duas operações só pelo id da empresa e da
  organização, porque as entradas de um run são públicas
  ([runbook](../operacao/emissao-nfse.md#fase-4-produção-fiscal)).

Cada troca acrescenta uma linha a `issuanceGateEvents`, regrava
`issuanceGates` com o id desse evento e grava a auditoria operacional, tudo na
mesma transação. O estado e a auditoria, que o cliente vê, levam `member:<id>`
ou o ator genérico `operator:freecorps`; os logins da equipe ficam só no
histórico, que só recebe acréscimos
([Retenção](#documento-emitido-artefatos-uso-e-auditoria)). A única linha de
`issuanceGates` sem evento, fora as do deployment aposentado, vem da prova
local `testing/usageProof:offerProduction`, só no perfil local; o produto
nunca grava esse estado, porque a liberação recusa empresa de demonstração.
`issuanceFiscal.status` mostra a qualquer membro com acesso à empresa a
disponibilidade, o estado, o bloqueio, o que falta para liberar e o aceite dos
termos; o nome de quem aceitou só para proprietários e administradores.

Emitir e cancelar em `production` conferem, nesta ordem: o acesso do chamador
(`issuanceAccess`), que só serve `production` à empresa liberada ao menos uma
vez; na emissão nova, a empresa arquivada (`COMPANY_ARCHIVED`), que cancelar e
repetir um pedido não conferem; a base do deployment (`NOT_FOUND` fora do
site); e o estado da liberação (`ISSUANCE_PRODUCTION_DISABLED`). Tudo acontece
antes de reservar número. Repetir um pedido aceito passa pela mesma liberação:
retirada, a repetição recebe `ISSUANCE_PRODUCTION_DISABLED`, sem emitir de
novo. Quem não tem acesso recebe a mesma resposta com a liberação valendo,
retirada ou cortada; `ISSUANCE_PRODUCTION_DISABLED` só chega a quem poderia
emitir ou cancelar na empresa.

Criar ou reativar uma conexão Stripe em `production` exige a liberação
valendo (`ISSUANCE_PRODUCTION_DISABLED`). Salvar uma conexão que segue ligada
é edição e não confere a liberação.

A retirada e o bloqueio não desligam a conexão, mas ela não volta a emitir
sozinha na liberação seguinte: por decisão do dono do projeto (#1355), espera a
confirmação de um proprietário ou administrador, como na
[empresa reativada](STRIPE.md#à-espera-de-confirmação). Nada emite por uma
liberação sem uma confirmação posterior a ela. O corte geral não passa por
isso, porque a liberação que volta é a mesma. A nota que a conexão pediu numa
liberação anterior e ainda não foi enviada termina rejeitada com
`ISSUANCE_TRANSPORT_DISABLED`, mesmo que a conexão já tenha sido confirmada ou
desligada e religada, e uma pessoa libera a cobrança de novo (prova:
`platform/convex/stripeRelease.test.ts` › "a emissão aceita antes da retirada e
ainda não enviada não sai pela liberação nova"). Já enviada, só é consultada, e
o reenvio espera a confirmação. As
conexões que emitiam quando a regra entrou no ar não mudaram: só uma liberação
posterior as deixa à espera.

## Acesso e escopos

Todas as entradas conferem o acesso do chamador no servidor; organização,
projeto e empresa são seletores. `documents:issue` autoriza emitir e
`documents:cancel`, cancelar; ler uma emissão aceita qualquer um dos dois. A
regra está em `issuanceAccess` (`lib/issuanceCore.ts`):

- **Chave de API** (`keyAccess`): chave vigente do projeto, com o escopo, no
  ambiente pedido, com a empresa entre as suas e a concessão ativa do projeto
  para a empresa com o escopo e o ambiente. `operations.reserve` grava a chave
  como origem da operação, revalidada a cada tentativa.
- **Membro** (`memberAccess`, [ADR 0005](../adr/0005-console-sem-projeto.md)):
  sem projeto nem concessão; exige acesso à empresa. Ler aceita `owner`,
  `admin`, `operator` e `viewer`; pedir e cancelar exigem `owner`, `admin` ou
  `operator`. `developer` não usa a emissão pelo console. O pedido de uma
  pessoa pertence ao projeto do console da organização, e a chave de
  idempotência fica no namespace dele.
- **Conexão Stripe** (`connectionAccess`,
  [ADR 0006](../adr/0006-conexao-stripe.md)): pede emissão e cancelamento,
  nunca lê, para o próprio projeto, empresa e ambiente, sob a concessão ativa
  do projeto. O executor revalida a conexão a cada tentativa. O fluxo está em
  [STRIPE.md](STRIPE.md).

`documents:import` não autoriza emissão. Só owner/admin concedem os escopos
novos ([PROJECTS.md](PROJECTS.md#emissão-nfs-e)).

As operações `documents.issue` e `documents.cancel` são conferidas pelo escopo
que vem do nome da tarefa (`requiredScope` de `lib/operationAccess.ts`), nunca
pelo `task.scope` gravado, porque antes da #206 o console gravava
`documents:import` nessas operações. Não há migração automática: um projeto
cuja concessão tem só `documents:import` precisa receber `documents:issue` e
`documents:cancel` para que suas chaves continuem emitindo e vendo as emissões
feitas antes da #206. A conferência se repete na transação que marca o envio
(`markSubmitted` e `markCancelSubmitted`): chave revogada, concessão retirada,
membro rebaixado ou A1 inutilizável depois da preparação pausam a operação
com `ACCESS_REVOKED`, sem marcar nem transmitir, mesmo com o certificado já
aberto pela tentativa. Editar os escopos da concessão não muda a época dela,
então a retentativa manual retoma a mesma operação.

## API REST

Rotas em `platform/convex/issuanceRest.ts`, contrato em
`packages/contracts/src/external.ts` ([referência gerada](../v1.0/API-REFERENCE.md));
no SDK, `client.issuances` ([SDK.md](../v1.0/SDK.md#emissão-nfs-e-em-sandbox),
[exemplo](../../examples/nfse-issuance.ts)). A admissão REST e a telemetria
por requisição valem aqui; o pedido aceito ainda passa pelo plano ativo e pela
taxa de operações de `operations.reserve`.

Valor e alíquota são texto decimal; um número JSON ou uma escala maior é
recusado na borda com `INVALID_REQUEST`, nunca arredondado. A borda confere
tipos, escalas e tamanhos; as regras fiscais respondem com o código
específico de [erros](#códigos-de-erro) e, quando há, `error.field` com o
caminho do campo. `NFSE_ROUTE_PROFILE_INCOMPLETE` traz `error.missing` com os
campos do perfil que faltam para o canal ou para o
[grupo IBSCBS](#grupo-ibscbs).

`202` quer dizer **aceito**, não autorizado: a resposta reflete o estado
persistido, em geral `processing`. Acompanhe `state` pela consulta, pelos
webhooks ou por `GET /v1/operations/{operationId}`. A mesma chave de
idempotência com o mesmo pedido devolve a emissão original (`reused: true`),
sem reservar outro número; com outro pedido, `409 IDEMPOTENCY_CONFLICT`. No
cancelamento, um pedido em andamento ou já registrado também volta como
`reused`.

`documentId` leva ao documento da nota em `GET /v1/documents/{documentId}`, que
exige `documents:read`. Como `originalId`, o campo só aparece onde se aplica: a
partir da publicação do documento, uma continuação que roda depois da
autorização. A ausência não desfaz a autorização; sem publicação o documento
responderia `404`. As autorizadas antes da #980, e aquelas cuja publicação
terminou sem versão, ficam sem o campo até o operador rodar a
[migração delas](../operacao/migracoes.md#nfs-e-emitidas-sem-versão). A busca por
`GET /v1/documents?key=` também não as acha, porque exige a mesma publicação:
o XML e o DANFSe delas saem pelos artefatos da emissão. O ID indica a primeira
versão consultável, que pode ser só a do cancelamento, se ele for publicado
antes da nota: `payload.kind` é então `service-invoice-event`, e passa a
`service-invoice` no mesmo ID quando a nota é publicada. A NF-e segue a mesma
condição, mas manda `documentId: null`. A lista filtrada por `state` lê um índice com o
estado, então uma página só lê emissões naquele estado. O download confere
acesso, a emissão no escopo da chave e o artefato daquela emissão, e confere
de novo depois de ler os bytes; outra emissão, empresa, projeto ou organização
responde `404`.

Depois da reativação de uma organização do arquivo econômico, a consulta, o
cancelamento e o download aceitam o ID anterior da emissão e do artefato e
respondem a emissão atual, com `originalId`
([SDK.md](../v1.0/SDK.md#ids-depois-da-reativação)). O cancelamento compara a
chave de idempotência pelo ID como foi enviado.

### Prontidão da emissão

`GET /v1/issuance-readiness?companyId=` diz ao sistema integrador, antes do
pedido, se a empresa pode emitir no ambiente da chave e com quais atividades.
O acesso é o do `POST /v1/issuances`: quem não tem acesso recebe a mesma
recusa do pedido, e `production` de empresa nunca liberada responde `404` como
ele. Nada do cofre, do certificado, do CNPJ ou da classificação IBS/CBS sai
nessa leitura. O contrato da resposta está em
[`issuanceReadiness`](../../packages/contracts/src/external.ts).
`blockers` vem na ordem em que o pedido recusa, e cada `code` é
o erro público que o `POST` responderia:

| `cause`                       | `code`                          | Quando                                                                                                                                           |
| ----------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `COMPANY_ARCHIVED`            | `COMPANY_ARCHIVED`              | Empresa arquivada ([OPERATIONS.md](OPERATIONS.md#empresa-arquivada)); um gestor a reativa no painel                                              |
| `PRODUCTION_NOT_RELEASED`     | `ISSUANCE_PRODUCTION_DISABLED`  | `production` com a liberação retirada pela empresa                                                                                               |
| `PRODUCTION_BLOCKED`          | `ISSUANCE_PRODUCTION_DISABLED`  | `production` bloqueada pela Freecorps                                                                                                            |
| `FISCAL_ISSUANCE_DISABLED`    | `ISSUANCE_PRODUCTION_DISABLED`  | `production` com a [chave geral](#chave-geral-do-site) desligada                                                                                 |
| `PLAN_REQUIRED`               | `SCOPE_DENIED`                  | Política de capacidade ligada e organização sem plano (ADR 0012); pela REST, a chamada inteira já é recusada e a causa não chega                 |
| `PLAN_INACTIVE`               | `SCOPE_DENIED`                  | Plano fora da vigência, em qualquer ambiente                                                                                                     |
| `CAPACITY_INVENTORY_REQUIRED` | `SCOPE_DENIED`                  | Política de capacidade ligada e inventário da organização pendente                                                                               |
| `PLAN_WITHOUT_PRODUCTION`     | `SCOPE_DENIED`                  | `production` no plano Sandbox (#708)                                                                                                             |
| `DEMONSTRATION_COMPANY`       | `ISSUANCE_DEMONSTRATION_DENIED` | Empresa de demonstração                                                                                                                          |
| `PROFILE_MISSING`             | `NFSE_PROFILE_REQUIRED`         | Empresa sem perfil NFS-e                                                                                                                         |
| `ISSUER_CNPJ_UNSUPPORTED`     | `NFSE_ROUTE_UNSUPPORTED`        | CNPJ da empresa com letras e leiaute da rota que só aceita o numérico ([CNPJ alfanumérico](#cnpj-alfanumérico))                                  |
| `MUNICIPALITY_NOT_ADHERENT`   | `NFSE_ROUTE_UNSUPPORTED`        | Não optante cujas atividades vão todas à Sefin Nacional e cujo município, na leitura recente do ADN, não aderiu ([adesão](#adesão-do-município)) |
| `CERTIFICATE_MISSING`         | `CERTIFICATE_UNAVAILABLE`       | Transporte real sem A1 ativo da empresa                                                                                                          |
| `CERTIFICATE_EXPIRED`         | `CERTIFICATE_UNAVAILABLE`       | Transporte real com o A1 ativo vencido no instante da leitura                                                                                    |
| `CERTIFICATE_UNUSABLE`        | `CERTIFICATE_UNAVAILABLE`       | Transporte real com o A1 revogado, sem envelope no cofre ou que ainda não começou a valer                                                        |
| `TERMS_OF_USE_REQUIRED`       | `SCOPE_DENIED`                  | Versão dos termos de uso em vigor sem o aceite da organização                                                                                    |

Os motivos saem dos mesmos predicados que o pedido chama, e
`issuanceReadiness.test.ts` confere, estado a estado, que o primeiro motivo é
o código que o `POST` responde. `invoiceDate` sai da
[regra de câmbio](#regra-de-câmbio) do perfil.

`ready: true` não garante o aceite: atividade, rota e canal, grupo IBSCBS,
e-mail, datas, valores e a conferência com os parâmetros municipais dependem
do pedido, e o estoque de capacidade, as cotas e a taxa de operações dependem
do volume e do instante; só o `POST` confere. A adesão do município só aparece
quando todas as atividades do perfil vão à Sefin Nacional na data de hoje; sem
leitura recente do ADN, a leitura não diz nada e a Sefin decide. A recusa do
não optante de [São Paulo](#são-paulo-capital) é da rota, então só o `POST` a
responde.

### `IssuanceInput`

O pedido (`issuanceInput` em `lib/issuanceValues.ts`, normalizado por
`normalizeIssuanceInput`) é o mesmo nas funções internas, na REST, no console e
no Stripe. As regras que o validador não explica sozinho:

- **Datas.** `issueDate` é a data civil de Brasília, nunca futura, e é a
  referência da PTAX, salvo quando a [regra de câmbio](#regra-de-câmbio) usa a
  da fatura. Data passada vai em `dhEmi` com `T12:00:00-03:00`; a de hoje vai
  com um minuto a menos que o aceite, sem voltar ao dia anterior, porque o
  relógio da Sefin atrasa e ela recusa `dhEmi` à frente dele (E0008). Nos
  primeiros segundos do dia a folga é menor. A competência
  não pode ser posterior ao mês da emissão, e `dCompet` é o último dia do mês
  ou a data de emissão, o que vier antes (E0015).
  A NFS-e tem ainda a data em que o fisco a gerou (`dhProc`), que é o `issuedAt`
  do documento e pode ser posterior. As duas nunca levam o mesmo nome na tela
  nem no CSV: são "Emissão da DPS" e "Emissão da NFS-e", como no DANFSe (#1522).
- **Documento do tomador.** A máscara é aceita, mas a API pública é estrita
  quanto à caixa: as letras do CNPJ alfanumérico vão em maiúsculas
  (`ISSUANCE_TAKER_DOCUMENT_INVALID`), porque o pedido de uma integração é dado
  de máquina e a forma canônica é uma só. As entradas em que uma pessoa ou o
  Stripe escrevem o documento passam as letras para maiúsculas antes de montar
  o pedido (`takerDocumentOf`, em `lib/nfseProfileRules.ts`); a validação do
  servidor é a mesma.
- **Tomador no exterior.** Todo o endereço é obrigatório, porque o XSD da DPS
  exige `endExt` completo e o fim de `TCEndereco` (`xLgr`, `nro`, `xBairro`)
  também fora do país. Sem bairro, informe a região, o distrito ou `N/A`: o
  tipo do XSD (`TSBairro`) aceita qualquer texto de 1 a 60 caracteres. O
  complemento é opcional nos dois mercados e vai em `xCpl` (#473); em branco,
  conta como ausente, e sem ele o pedido normalizado, a idempotência e a DPS
  ficam como antes do campo.
- **Alíquota.** Texto com até 4 casas, a 3ª e a 4ª só zero: a DPS leva 2
  (`TSDec1V2`) e o valor nunca é arredondado. O ISS da DPS (`vTotTribMun`) é
  valor × alíquota, exato, arredondado em 2 casas half-up; sem alíquota, vale o
  [percentual municipal da atividade](#campos-configuráveis-da-dps). Nenhum
  valor passa por ponto flutuante.
- **ISS por regime e canal.** Na Sefin Nacional, com regime especial
  (`regEspTrib` diferente de zero), a Sefin recusa alíquota (E0604) e retenção
  (E0588): omita `issRate` e envie `issWithheld: false`. No canal de Campinas,
  inclusive com regime especial, e na Sefin sem regime especial, o não optante
  informa a alíquota; o optante do Simples sem retenção não informa (E0625); a
  retenção exige alíquota e tomador com CNPJ. Exportação não tem ISS
  (`tribISSQN` 3, LC 116/2003, art. 2º, I), nem alíquota, nem retenção.

### Regra de câmbio

O valor em reais de uma exportação (`vServ`) é o valor na moeda original
multiplicado pela PTAX do dia útil anterior a uma data de referência, em 2
casas. A empresa escolhe a regra no
[perfil NFS-e](COMPANIES.md#perfil-de-emissão-nfs-e) (#369, #381), porque a
norma exigida para a receita de exportação não está confirmada:

| Escolha                          | Padrão                                   | Alternativa                                  |
| -------------------------------- | ---------------------------------------- | -------------------------------------------- |
| Cotação (`quote`)                | `sale`: `cotacaoVenda` do boletim        | `purchase`: `cotacaoCompra` do mesmo boletim |
| Arredondamento (`rounding`)      | `half-up`: ao centavo mais próximo       | `truncate`: descarta além do centavo         |
| Data de referência (`reference`) | `issue`: a data da emissão (`issueDate`) | `invoice`: a data da fatura (`invoiceDate`)  |

O perfil sem regra converte pelo padrão, e uma regra salva antes da #381, sem
`reference`, usa a data da emissão. Com a data da fatura, cada pedido de
exportação traz `invoiceDate` (não futura), senão é recusado antes de
reservar número (`ISSUANCE_INVOICE_DATE_REQUIRED`); fora dessa regra,
`invoiceDate` é recusada (`ISSUANCE_INVOICE_DATE_NOT_ALLOWED`). A data da
fatura pode ser anterior ou posterior à `issueDate`, porque a issue #381 pede
só que não seja futura e a prática do contador não define outra restrição.

Na aceitação, a regra e a data da fatura ficam congeladas no snapshot; mudar o
perfil depois não altera a emissão. Um snapshot de antes da #369 ou da #381
converte pela regra de então, a data da emissão (`exchangeRuleOf`), e o
reenvio monta a mesma DPS. Na REST, `exchangeRule` e `invoiceDate` só aparecem
onde se aplicam, como `originalId`, para que uma emissão em reais continue
legível pelo SDK 0.2.0, cujos objetos de resposta são estritos. Desde o
contrato 10.0.0 isso vale só até o documento ser publicado, quando a emissão
ganha `documentId` ([SDK.md](../v1.0/SDK.md#fonte-e-atualização)). A
[emissão automática do Stripe](STRIPE.md#data-da-fatura) manda a data da
fatura só quando a regra a usa.

A Freecorps emitiu com o contador pela PTAX de compra do dia útil anterior à
data da fatura, com o valor em reais truncado
([comparação](../v1.0/evidence/6/2026-12-08/README.md#o-que-diverge)). A
prática não cita a norma; por isso a escolha é configurável e o padrão não
mudou. O [ADR 0004](../adr/0004-motor-de-emissao-nfse.md) fixou a conversão
pela PTAX de venda; ela segue como padrão, e a de compra é uma escolha da
empresa, não uma revisão da decisão. Do mesmo modo, a data da emissão segue
como referência padrão, e a da fatura é uma escolha da empresa (#381).

## Webhooks

| Evento                           | Transição persistida                                    | Assinatura exige   |
| -------------------------------- | ------------------------------------------------------- | ------------------ |
| `issuance.authorized`            | `checkpointIssue` grava `authorized`                    | `documents:issue`  |
| `issuance.rejected`              | `rejectIssue` grava `rejected`                          | `documents:issue`  |
| `issuance.cancelled`             | `checkpointCancel` grava `cancelled`                    | `documents:cancel` |
| `issuance.cancellation_rejected` | `rejectCancel` grava o pedido de cancelamento rejeitado | `documents:cancel` |

O evento entra na outbox na mesma transação da transição, com chave lógica
`issuance:{id}:{transição}` (na rejeição do cancelamento, por pedido): um
checkpoint repetido ou uma reconciliação não cria outro. Só destinos do projeto
que pediu a emissão, na mesma empresa e ambiente, recebem. O envelope leva a
`version` da emissão e nenhum XML, tomador, motivo ou segredo. O documento da
nota vai em `resource.documentId` só se já estava publicado quando o evento
nasceu ([WEBHOOKS.md](WEBHOOKS.md#eventos-e-identidade)).

## Estados

```
processing ──▶ authorized ──▶ cancelled
     │
     └──────▶ rejected
```

| Emissão      | Significado                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `processing` | Aceita; em transmissão, nova tentativa ou reconciliação. Veja `operationState` (`queued`, `retry_wait`, `reconciling`, `paused`) |
| `authorized` | NFS-e autorizada, XML preservado, documento emitido criado                                                                       |
| `rejected`   | Rejeição definitiva do fisco ou erro local antes do envio; o número fica consumido                                               |
| `cancelled`  | Evento de cancelamento registrado                                                                                                |

| Cancelamento | Significado                                                                            |
| ------------ | -------------------------------------------------------------------------------------- |
| `processing` | Em envio ou reconciliação                                                              |
| `registered` | Evento registrado (inclusive "evento já registrado" após reenvio: `alreadyRegistered`) |
| `rejected`   | Rejeitado; a nota segue autorizada e um novo pedido sai com a `sequence` seguinte      |

Operação pausada (tentativas esgotadas, acesso revogado) deixa a emissão em
`processing`. Retomar é `operations.control` com `retry`, que reconcilia antes
de qualquer reenvio.

## Numeração e snapshot

- **Número da DPS.** `dpsSequences` guarda o último número por empresa,
  ambiente e série do perfil. A mutation que aceita o pedido reserva o próximo
  e cria a linha de `issuances` na mesma transação; o Convex serializa
  conflitos, então dois pedidos nunca recebem o mesmo número. A linha de
  `issuances` é o livro do número: cada número reservado pertence a uma
  emissão e registra o que aconteceu com ele.
- **Política de rejeição.** Número rejeitado nunca volta ao estoque: a lacuna
  fica, como o padrão nacional aceita (ADR 0004, §7). Uma nova tentativa é um
  novo pedido, com nova chave de idempotência e novo número.
- **Série por canal.** A Sefin Nacional usa `dpsSeries` do perfil; Campinas usa
  `campinasDpsSeries` ou, sem ela, `dpsSeries` se estiver na faixa da IMA. A
  numeração é por empresa, ambiente e série, então dois canais com a mesma
  série nunca repetem número.
- **Número inicial.** Se a empresa já emitiu DPS com a série fora daqui, o Id
  coincidiria e a reconciliação acharia a nota alheia. Owner ou admin define
  o primeiro número da série no ambiente
  ([COMPANIES.md](COMPANIES.md#número-inicial-da-dps)) antes da primeira
  emissão; a primeira reserva trava a configuração (`DPS_START_LOCKED`). A
  plataforma não consulta o fisco para descobrir o último número usado: o
  número informado é responsabilidade de quem configura. No Painel, o número
  digitado pertence à série e ao ambiente que estavam na tela: trocar a escolha
  limpa o campo e, se eles deixam de estar livres durante a edição, o
  formulário pede nova escolha, porque o servidor aceitaria o número em outra
  série livre, inclusive da produção (#1284). A série que saiu do perfil fica
  na lista como fora de uso, com a numeração guardada, e só volta ao
  formulário se voltar ao perfil: `setDpsStart` recusa as demais com
  `INVALID_DPS_SERIES`. A NF-e difere: `nfeIssuanceConsole.setStart` aceita
  série fora do perfil.
- **Snapshot.** Na aceitação, o pedido normalizado, o perfil vigente, a rota,
  a decisão sobre o [grupo IBSCBS](#grupo-ibscbs), a leitura dos parâmetros
  municipais usada, o transporte, `dhEmi`, `dCompet`, número e `dpsId` são
  congelados em `issuances.snapshot`. Mudar o perfil depois não altera a
  emissão; repetir o pedido com a mesma chave devolve a emissão original sem
  consultar o perfil.
- **PTAX.** Para moeda estrangeira, a primeira tentativa busca a PTAX pela
  regra congelada e a congela em `issuances.exchange` antes de montar a DPS.
  No sandbox simulado, a cotação é fixa por moeda e por lado. Sem cotação, a
  tentativa é transitória (`PTAX_UNAVAILABLE`) e nenhuma DPS é montada.
- **Antes do número.** A rota (`resolveRoute`, com município, regime, subitem
  e data da emissão), o [CNPJ no leiaute dela](#cnpj-alfanumérico), a
  [adesão do município](#adesão-do-município), a
  [conferência pelos parâmetros municipais](#conferência-pelos-parâmetros-municipais)
  e o [grupo IBSCBS](#grupo-ibscbs) são conferidos antes de reservar número,
  para que uma recusa previsível não consuma número.

## Adesão do município

Desde 01/01/2026 o município escolhe entre autorizar a emissão no ambiente
nacional e manter emissor próprio, só compartilhando as notas com o ADN. A
rota manda todo município sem regra própria à Sefin Nacional, e a Sefin
rejeita a DPS do município sem adesão (E0039, ADR 0004). O optante do Simples
emite pelo Emissor Nacional desde 01/11/2026 (Resolução CGSN 191/2026); o não
optante continua no emissor do município que não aderiu, que a plataforma não
opera (#814).

A plataforma guarda em `municipalAdhesions`, por mundo fiscal (`producao` ou
`producao-restrita`) e município, os flags da última resposta do ADN e o
desfecho da última tentativa. São parâmetros públicos do município, sem
organização: a leitura usa o A1 da empresa que a disparou, mas a resposta vale
para todos.

Na aceitação, depois da rota e antes do número
(`requireMunicipalAdhesion` em `lib/municipalAdhesion.ts`):

| Situação                                                 | Resultado                                                                                                |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Rota fora da Sefin Nacional, ou prestador do Simples     | A adesão não é consultada                                                                                |
| Leitura de até 24 horas com `aderenteEmissorNacional: 0` | `NFSE_ROUTE_UNSUPPORTED`, `reason` `ROUTE_NO_ADHESION`, com município e data da leitura na mensagem      |
| Leitura de até 24 horas com `aderenteEmissorNacional: 1` | Segue                                                                                                    |
| Sem leitura, leitura mais velha ou ADN sem resposta      | Segue: a plataforma não supõe nada e a resposta da Sefin decide; com transporte real, agenda uma leitura |

O mundo da leitura é o do transporte; o simulador, que imita a produção, usa a
leitura de produção que outra empresa ou o probe deixaram no deployment e
nunca lê o ADN.

A leitura automática (`municipalAdhesionRead.read`) é um `GET` com o A1 da
empresa, só para o host fixo no código; nada é assinado nem enviado ao fisco.
Ela é agendada pela aceitação sem leitura recente e pelo salvamento do perfil
NFS-e, e `municipalAdhesion.authorizeRead` decide na própria transação se
roda: a mesma política do transporte do ambiente, A1 utilizável e no máximo
uma tentativa por hora por mundo e município. Uma falha só grava o desfecho: a
leitura boa anterior continua. O resultado `success` na auditoria do
certificado diz que o ADN respondeu, qualquer que seja o status HTTP; o status
fica em `outcome`.

A recusa não agenda leitura: a mutation que recusa desfaz tudo o que fez. Por
isso, depois de 24 horas sem leitura nova, a próxima aceitação do não optante
segue, a DPS vai à Sefin e a leitura é agendada; enquanto o município não
aderir, isso custa no máximo um número por dia e por mundo, o mesmo que a
rejeição custava antes. No sentido inverso, um município que aderiu continua
recusado até a leitura vencer, ou até alguém salvar o perfil NFS-e de novo.

Na REST, a recusa sai com o código e a mensagem genérica de
`NFSE_ROUTE_UNSUPPORTED`; o motivo e a data da leitura chegam ao painel e às
funções internas, como os demais motivos da rota.

### São Paulo capital

São Paulo (3550308) consta no ADN como aderente ao Emissor Nacional, mas a
adesão não vale para todo prestador: a prefeitura manteve a Nota Fiscal
Paulistana para quem não optou pelo Simples. Por isso quem decide é uma regra
da rota, com fonte em `packages/fiscal-nfse/src/route.ts`, e não a leitura do
ADN: o não optante recebe `NFSE_ROUTE_UNSUPPORTED` (`ROUTE_MUNICIPAL_ISSUER`)
antes de reservar número, em qualquer ambiente (#963).

A exceção é quem era optante em 01/11/2026 ou depois e saiu do Simples. Esse
prestador continua no Emissor Nacional e não pode voltar ao emissor municipal
(IN SF/SUREM 10/2011, art. 1º-A, § 2º). A plataforma não tem como saber disso:
quem administra a empresa declara no perfil (`formerSimples`), e a nota segue
para a Sefin. Uma declaração errada emite pelo canal errado.

## Cobertura de municípios

A [consulta pública](https://nfe.freecorps.com.br/docs/cobertura-nfse) usa a
mesma classificação da medição. A fonte é a planilha oficial de
[Monitoramento das Adesões à NFS-e](https://www.gov.br/nfse/pt-br/municipios/monitoramento-adesoes)
(`municipios-aderentes-AAAAMMDD.xlsx`): baixe pelo link do arquivo com
`/@@download/file` no fim (sem o sufixo, o portal devolve HTML) e preserve o
nome oficial com a data. A planilha não traz código IBGE, só UF e nome; o
script os casa com a lista de municípios do IBGE (a mesma das
[referências](REFERENCES.md)) e com os apelidos de `NAME_ALIASES`. Para
atualizar a consulta pública, rode na raiz, trocando a data pela do arquivo
novo:

```sh
bun scripts/fiscal/municipal-coverage.ts --sheet "$TEMP/municipios-aderentes-20261124.xlsx" --site
vp fmt apps/docs/app/lib/coverage.json
vp test run municipal-coverage municipalAdhesion
```

Revise e versione o JSON na PR. O modo `--site` usa apenas IBGE e planilha e
recusa o arquivo de empresas. Confira grafias novas (`sheet.unmatched`) antes
de ajustar os apelidos. O resultado é uma previsão, sem consulta ao ADN pelo
visitante.

A [medição de demanda da #817](https://github.com/freecorps/freecorpsNFE/issues/817),
quantas empresas cadastradas caem em município que a emissão não atende por
inteiro, fica separada da base pública:

```sh
cd platform
export CONVEX_DEPLOY_KEY='prod:…'   # colar, sem gravar em arquivo
bunx convex run operatorSummary:companyMunicipalities > "$TEMP/empresas-municipios.json"
cd ..
bun scripts/fiscal/municipal-coverage.ts --sheet "$TEMP/municipios-aderentes.xlsx" --companies "$TEMP/empresas-municipios.json"
rm "$TEMP/empresas-municipios.json"
```

`operatorSummary:companyMunicipalities` conta as empresas declaradas pelo
município do perfil NFS-e ou, sem perfil, pela cidade e UF do endereço, e
devolve só códigos, cidades e contagens, sem organização, CNPJ ou linha de
endereço. A saída do script tem só códigos IBGE e contagens.

A classe prevê o desfecho da emissão pela rota, pela
[adesão](#adesão-do-município) e pelo fisco:

| Classe         | Município                                                                   | Emissão                                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `own-route`    | Com regra própria na rota (Campinas, ADR 0004)                              | Pelo alvo da regra                                                                                                                                              |
| `sefin`        | `AderenteEmissorNacional` `Sim`                                             | Todo regime pela Sefin Nacional                                                                                                                                 |
| `simples-only` | No Ambiente Nacional, `AderenteEmissorNacional` `Não`, ou São Paulo capital | Só o Simples Nacional; o não optante é recusado: `ROUTE_NO_ADHESION` com leitura do ADN de até 24 horas, senão a Sefin; em São Paulo, sempre pela regra da rota |
| `outside`      | `AderenteAmbienteNacional` `Não`, ou ausente da planilha                    | Nenhuma: a plataforma transmite e a Sefin recusa (E0039)                                                                                                        |

Em Campinas, a regra própria leva o Simples à Sefin desde 01/11/2026; para não
optantes, o alvo é `campinas-adn`, que a plataforma ainda recusa em produção.
A planilha é um retrato do dia; na aceitação vale a leitura do ADN.

## Grupo IBSCBS

O grupo `IBSCBS` da DPS 1.01 tem ocorrência 0-1 no leiaute. A obrigação de
informá-lo na NFS-e vem do
[Ato Conjunto RFB/CGIBS nº 4, de 30/07/2026](https://www.cgibs.gov.br/upload/arquivos/202607/31091735-20260730-16h30-ato-conjunto-rfb-cgibs-na-c2-ba-4-260731-090909.pdf),
art. 1º, III e § 1º, "em relação aos fatos geradores que vierem a ocorrer a
partir" de cada data. O
[nº 7, de 11/11/2026](https://cgibs.gov.br/upload/arquivos/202611/13061456-ato-conjunto-7-rfb-cgibs-alteracao-ato-4.pdf),
adiou parte das alíneas, e o
[nº 27, de 22/12/2026](https://www.cgibs.gov.br/upload/arquivos/202612/23212123-ato-conjunto-rfb-cgibs-27pdf-261223-212048.pdf),
levou para 01/03/2027 as alíneas "e" a "g" e todo o Simples Nacional não
optante pelo regime regular da CBS e do IBS. O adiamento da cobrança para
01/03/2027, homologado no STF em 21/12/2026 e ainda sem o referendo do
Plenário, não muda essas datas: o
[comunicado conjunto de 24/12/2026](https://www.gov.br/fazenda/pt-br/canais_atendimento/imprensa/notas-conjuntas/comite-gestor-do-IBS-e-receita-federal-emitem-comunicado-conjunto-sobre-adiamento-da-reforma-tributaria)
mantém o destaque nas notas como teste.
A [orientação da CGNFS-e de 07/08/2026](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-orienta-sobre-os-prazos-para%20destaque-de-ibs-cbs-nas-notas-fiscais-de-servico)
diz que, até 31/12/2026, a ausência das informações de IBS/CBS não gera
rejeição no sistema nacional, mas deixa o documento em desconformidade,
sujeito às sanções do Ato. A plataforma trata a obrigação como existente
mesmo sem rejeição.

A regra é pura, em `packages/fiscal-nfse/src/ibsCbs.ts` (`IBSCBS_RULES`,
`ibsCbsRequirement`), no formato de `ROUTE_RULES`: a primeira regra que casa
regime e subitem dá o início da obrigação, com fonte.

| `ruleId`       | Regime                         | Subitem da LC 116 | Grupo obrigatório desde | Fonte (Ato Conjunto 4/2026)          |
| -------------- | ------------------------------ | ----------------- | ----------------------- | ------------------------------------ |
| `ato4-simples` | Simples Nacional, MEI incluído | todos             | 01/03/2027              | art. 1º, § 1º, na redação do 27/2026 |
| `ato4-iii-b`   | não optante                    | 1.03, 1.05 e 1.09 | 01/03/2027              | art. 1º, III, "b", redação do 7/2026 |
| `ato4-iii-c`   | não optante                    | 16.01             | 01/03/2027              | art. 1º, III, "c", redação do 7/2026 |
| `ato4-iii-d`   | não optante                    | todos os outros   | 01/10/2026              | art. 1º, III, "d"                    |

Os ids são os da primeira versão da tabela, porque a emissão congela o
`ruleId`; a data e a fonte seguem a redação vigente. O `ato4-simples-ii`, que
separava quatro subitens do Simples no Ato 7/2026, só aparece em emissões
aceitas antes desta mudança. Uma emissão de não optante nos subitens das
alíneas "b" e "c", aceita entre 01/12/2026 e a publicação da regra do Ato
7/2026, congelou o grupo obrigatório e o levou; mandá-lo antes da obrigação
não é rejeitado.

- _Data de referência._ O Ato conta pelo fato gerador, e a DPS o declara em
  `dCompet`: a regra usa `dCompet`, não a data da emissão. Uma nota de
  setembro emitida em 01/10/2026 sai sem o grupo; uma de outubro, com ele. A
  rota continua pela data da emissão, como o guia de Campinas.
- _Escolha conservadora._ As plataformas digitais (alínea "a") e as alíneas
  "e" a "h" (fora da lista da LC 116, condomínios, locações e demais) não se
  reconhecem pelo subitem; a NFS-e daqui sempre tem um subitem da lista. Todo
  subitem do não optante fora das alíneas "b" e "c" segue a data mais cedo, a
  da "d". Mandar o grupo antes da obrigação não é rejeitado (0-1 no leiaute);
  omiti-lo depois é desconformidade.
- _Simples com regime regular._ O § 1º não alcança o optante do Simples que
  escolheu o regime regular da CBS e do IBS: para ele valem as datas do inciso
  III. O perfil NFS-e não guarda essa escolha (o da NF-e guarda, em `regularIbsCbs`), e o campo dela na DPS
  (`regApIBSCBSSN`, da NT 009) não está em nenhum dos XSD fixados, então a
  plataforma o trata como os demais do Simples. **Limite:** até 28/02/2027, a nota dele sai sem o grupo.
- _Perfil._ Com o grupo obrigatório, a atividade precisa da classificação
  IBS/CBS (`cIndOp`, CST e `cClassTrib`) em qualquer canal, senão o pedido é
  recusado antes de reservar número (`NFSE_ROUTE_PROFILE_INCOMPLETE`,
  `missing: ["ibsCbs"]`). O perfil continua salvando sem ela; a proteção é a
  aceitação da emissão.
- _Exportação._ Com o grupo obrigatório pelo Ato, o tomador no exterior não
  pode levar a classificação da atividade nacional: o `cIndOp` 100501 localiza
  a operação no endereço do tomador no País (Anexo VII), e o `cIndOp`, o CST e
  o `cClassTrib` da exportação imune ainda não têm fonte oficial (veja
  [Canal de Campinas](#canal-de-campinas) e a
  [#198](https://github.com/freecorps/freecorpsNFE-arquivo/issues/198)). O
  pedido é recusado antes de reservar número com
  `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`, em qualquer canal; a API REST responde
  `409 NFSE_ROUTE_UNSUPPORTED` com mensagem própria, porque o enum público de
  erros não muda sem versão major do contrato. Para a Freecorps (01.05, Simples
  pela Sefin), isso vale a partir das competências de 03/2027. Em 12/12/2026, o
  Portal NFS-e ainda não trazia a classificação oficial
  ([evidência](../v1.0/evidence/244/2026-12-12/README.md)).
- _Canal de Campinas._ O validador da IMA exige o grupo de todos, antes do Ato
  (L9999). Nesse canal ele vai sempre; quando é só pelo validador, o
  `ruleId` congelado é `campinas-ima`.
- _Snapshot._ A decisão fica em `ibsCbsGroup` e a DPS é montada por ela, não
  pelo destino. Uma emissão aceita antes desta regra não tem o campo e segue a
  regra da época, com o grupo só em Campinas; uma DPS já persistida nunca é
  remontada.
- _Conteúdo._ A plataforma modela só a classificação por atividade, sem
  cálculo nem valores de IBS/CBS, com `finNFSe` 0 e `indDest` 0. O leiaute
  segue o 1.01; a migração para a NT 009 é outro trabalho.

## Campos configuráveis da DPS

A DPS sai de `platform/convex/lib/issuanceDps.ts`. A #370 tornou parte dos
seus campos configurável, no perfil NFS-e (por atividade, quando o campo
depende do serviço) ou no pedido (só dado da nota, sem mudar a tributação), e
registra os demais em [Campos que seguem fixos](#campos-que-seguem-fixos),
com o motivo. O padrão de cada campo continua o de antes, e o snapshot
congelado no aceite guarda a atividade inteira: uma emissão aceita antes de
uma opção existir, ou antes de a empresa marcá-la, monta a mesma DPS.

| Campo                                 | Onde se configura                                   | Padrão                        |
| ------------------------------------- | --------------------------------------------------- | ----------------------------- |
| `cTribMun` na Sefin Nacional          | Atividade do perfil (`cTribMunAtSefin`)             | Só o canal de Campinas recebe |
| `xCpl` do tomador                     | Pedido (`taker.address.complement`)                 | Ausente                       |
| Local da prestação no país do tomador | Atividade do perfil (`cPaisPrestacaoFromTaker`)     | Município do prestador        |
| `cPaisResult` omitido                 | Atividade do perfil (`cPaisResultOmitted`)          | Enviado com o país do tomador |
| Tributos aproximados (`vTotTrib`)     | Atividade do perfil (`approxTaxRates`, percentuais) | 0.00                          |
| Grupo `comExt` (exportação)           | Atividade do perfil (`comExt`)                      | `COM_EXT_DEFAULTS`            |
| `tribFed/piscofins`                   | Atividade do perfil (`pisCofins`)                   | Sem `tribFed`                 |

Cada opção nasceu de uma divergência com a nota de exportação do contador
([evidência](../v1.0/evidence/6/2026-12-08/README.md#o-que-diverge)). Toda DPS
com elas passa no XSD de produção e no da produção restrita, mas nenhuma foi
enviada ao fisco por esta plataforma; a escolha de cada valor é da
contabilidade. O que não aparece no código:

- **`cTribMun` na Sefin.** Opcional nos dois XSD, mas um código que o
  município não parametrizou para o `cTribNac` pode ser recusado.
- **Exportação (#474).** As duas opções valem só para `market` `export`. O
  `TCLocPrest` dos dois XSD é a escolha entre `cLocPrestacao` (município do
  prestador) e `cPaisPrestacao` (país do tomador), e `cPaisResult` é
  `minOccurs="0"`. Nenhuma muda o ISS. Se a omissão do `cPaisResult` na nota do
  contador é a regra ou acaso depende da confirmação da contabilidade; por isso
  a opção começa desligada.
- **Tributos aproximados (Lei 12.741/2012, #476).** Percentual de `vServ` em
  reais, depois do câmbio, com a regra de arredondamento do ISS. O municipal
  (`vTotTribMun`) só usa o percentual na nota nacional sem alíquota (Simples
  sem retenção, regime especial na Sefin); com alíquota vale o ISS calculado,
  e a exportação leva 0.00, porque o ISS não incide. A plataforma não envia
  `pTotTrib`, `pTotTribSN` nem `indTotTrib`.
- **`comExt`.** O perfil só aceita códigos das enumerações dos dois XSD, sem
  os de "desconhecido", reservados ao compartilhamento de nota pelo município
  com o ADN, e sem o `mdPrestacao` 5, que só a produção restrita conhece e pede
  uma segunda nota para a parcela nacional (`COM_EXT_CHOICES`). A plataforma
  não envia o número da declaração de importação ou exportação, opcional nos
  dois XSD; a Sefin pode exigi-lo com `movTempBens` 2 ou 3.
- **PIS/COFINS (#477).** Só `CST` e, quando informado, `tpRetPisCofins` (`0` ou
  `2`). Bases, alíquotas, valores e as retenções federais ficam fora: só fazem
  sentido com retenção, que exige valores por nota que a plataforma não
  declara. Se um CST tributável sem base é aceito pelo fisco não está provado.
  O padrão é não enviar o grupo, porque o CST é uma declaração da contabilidade;
  o formulário de emissão mostra o que a atividade envia.

### Campos que seguem fixos

Três grupos ficam fixos por decisão da #370: cada um muda o cálculo do ISS
ou exige valores por nota, nenhuma empresa da plataforma precisa dele hoje e
nenhuma DPS com ele foi autorizada. Cada um vira issue própria quando uma
empresa precisar; abri-lo pede a DPS validada nos dois XSD e evidência do
fisco.

| Campo                                                                                                  | Mercado  | Valor fixo                                   | Motivo                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------ | -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tribISSQN` 2 (imunidade, com `tpImunidade`) e 4 (não incidência)                                      | Nacional | `tribISSQN` 1 (tributável)                   | Mudam o cálculo do ISS (sem `pAliq`, `vTotTribMun` 0.00) e a validação do aceite; nenhuma empresa é imune nem tem evidência de autorização. A exportação leva `tribISSQN` 3, que o mercado define.      |
| Local da prestação em outro município (`cLocPrestacao`)                                                | Nacional | Município do prestador                       | Desloca a incidência e a alíquota do ISS para outro município (LC 116/2003, art. 3º), que o perfil não conhece. Na exportação, o país do tomador é configurável (`cPaisPrestacaoFromTaker`).            |
| Retenções federais (`vRetCP`, `vRetIRRF`, `vRetCSLL` e PIS/COFINS retidos: bases, alíquotas e valores) | Ambos    | Sem retenção; `tpRetPisCofins` só `0` ou `2` | Dependem do tomador e exigem valores por nota que a plataforma não declara. O `tribFed/piscofins` da atividade leva só `CST` e o tipo de retenção. A retenção do ISS (`tpRetISSQN`) continua no pedido. |

## Canal de Campinas

Prestador em Campinas (IBGE 3509502) segue as regras C2 a C5 da ADR 0004 para
o canal `campinas-adn`: não optante desde 01/10/2026 e optante do Simples de
01/10 a 31/10/2026. A partir de 01/11/2026, o Simples vai à Sefin Nacional
(C6) e nada desta seção se aplica a ele.

O validador da Prefeitura (IMA) exige, além do leiaute nacional, o que o legado
observou na homologação e, desde dezembro de 2026, a inscrição municipal. Na
aceitação, faltando qualquer item, o pedido é recusado antes de reservar
número com `NFSE_ROUTE_PROFILE_INCOMPLETE` e `missing`:

| Exigência                   | Origem no perfil ou no pedido                         | `missing`               |
| --------------------------- | ----------------------------------------------------- | ----------------------- |
| `IM` (E0116)                | `municipalRegistration`                               | `municipalRegistration` |
| `cTribMun` (L0017/E0314)    | `cTribMun` da atividade, três dígitos                 | `cTribMun`              |
| `cNBS` (E0316)              | `nbs` da atividade                                    | `nbs`                   |
| Grupo `IBSCBS` (L9999)      | `ibsCbs` da atividade (`cIndOp`, `CST`, `cClassTrib`) | `ibsCbs`                |
| Série 10001 a 49999 (L0022) | `campinasDpsSeries`, ou `dpsSeries` na faixa          | `campinasDpsSeries`     |

**Cancelamento.** Campinas só registra os motivos 2 e 9 (L5 no 1, pelo art. 21
da IN DRM/SMF 02/2025, que prevê o 9 só para emissão em duplicidade). O pedido
com o motivo 1 é recusado com `CANCEL_REASON_INVALID` e `field` `reasonCode`,
sem reservar operação. O cancelamento automático do Stripe usa o 9 com a
referência do reembolso; se a Prefeitura o aceita para esse caso não está
verificado.

**Leiaute.** O endpoint novo da IMA valida o XSD nacional v1.01-20260209, o
mesmo que a plataforma incorpora. A DPS de Campinas leva o grupo `IBSCBS` como
último filho de `infDPS`, sem valores, e, quando há alíquota, `pAliq` depois
de `tpRetISSQN`, com 2 casas. Não leva `dest`: no XSD ele é filho de `IBSCBS`
e o Anexo I só o admite com `indDest` 1 (E0910), quando o destinatário difere
do tomador. Não leva `cLocIncid`, que não existe na DPS 1.01. O legado fazia
diferente e teve nota autorizada no homolog antigo da IMA, que não validava o
esquema.

**Caminhos.** A base da IMA é `/notafiscal-ws/nfse` (guia de 18/09/2026, ADR
0004 §6), e a da Sefin, `/SefinNacional` (ou `/v2`, na produção em 1.02); os
caminhos são explícitos por alvo no pacote (`submitUrl`, `dpsUrl`, `nfseUrl`,
`eventsUrl`). Na consulta por DPS da Sefin, o `{id}` são os 42 dígitos, sem o prefixo "DPS" (`dpsIdForm`): com o
prefixo, a Sefin restrita responde 400 com E2400, e uma emissão em
reconciliação não acharia a própria DPS. Na IMA, o `{id}` continua o Id
inteiro.

**Inscrição municipal.** Em Campinas, a DPS leva `<IM>` em `prest`, da
`municipalRegistration` que o perfil precisa ter. A Sefin Nacional nunca a
recebe: pela regra E0120 do Anexo I, a IM não é informada quando o
contribuinte não tem cadastro complementar no CNC do município emissor, e pela
E0116 ela é obrigatória quando tem. Omitir a IM na Sefin parte da premissa,
não verificada, de que a empresa não tem esse registro no CNC de Campinas; uma
rejeição E0116 (ou E0084) a desmente e pede mudança no código. A IM vem do
snapshot: emissões aceitas sem ela continuam sem `<IM>`, sem migração.

**Alíquota.** Campinas segue a regra nacional: não optante e retenção informam
`issRate`; optante do Simples sem retenção não informa (E0625), e a DPS sai sem
`pAliq`, com `vTotTribMun` 0.00 ou o do percentual municipal da atividade, que
nenhuma homologação provou. A prova é a homologação da IMA em
09/10/2026 (#197), com prestador Simples ME/EPP no 01.05: com `pAliq`, a IMA
respondeu L0006 (alíquota não confere com a regra municipal), com e sem `<IM>`;
com retenção, L0009 (o serviço não está sujeito a retenção); a mesma nota sem
`pAliq` foi autorizada e cancelada. Os parâmetros municipais davam a mesma
alíquota que o pedido: o valor não era o problema. A regra anterior
(alíquota em toda nota doméstica de Campinas) vinha do endpoint antigo da
IMA, que não vale mais.

**Exportação e E0187.** Na mesma homologação, a DPS de exportação (com ou sem
NIF) passou no XSD e voltou com E0187, citando o `cIndOp` 100501. A causa não
foi identificada:

- A DPS atende à regra 234 do Anexo I v1.01-20260209 (o grupo `toma` com `NIF`
  ou `cNaoNIF`, nome e `endExt` completo).
- _Hipótese principal:_ o `cIndOp` 100501 não serve ao adquirente no exterior.
  A DPS levou a classificação da nota doméstica, e o Anexo VII v1.03.00 (NT 009)
  localiza o 100501 no domicílio do adquirente no País (LC 214/2025, art. 11,
  X, "a", 1); o Anexo VIII v1.01.00 só correlaciona o 01.05 e a NBS
  1.1103.22.00 ao 100501 com adquirente no País.
- _Hipótese contraditória:_ o Anexo VIII manda a operação com adquirente no
  exterior para 100102, 100302 ou 100502, mas o Anexo VII define o 100502 pelo
  destinatário no País, informado em `dest` com `indDest` 1, o que conflita com
  a decisão de não enviar `dest` e não descreve a exportação da Freecorps.
- _Classificação IBS/CBS:_ CST `000` com `cClassTrib` `000001` é tributação
  integral, e a exportação é imune (LC 214/2025, art. 8º); o código de
  exportação de uma réplica não oficial da tabela não foi conferido na fonte
  oficial nem consta do Anexo VIII para o 01.05.
- _Validador da IMA:_ pode exigir tomador com endereço nacional para o 100501.

A plataforma não muda a DPS sem resposta oficial (consulta à Prefeitura e à
contadora na [#198](https://github.com/freecorps/freecorpsNFE-arquivo/issues/198)).
A exportação do Simples pela IMA, até 31/10/2026, seguiu com a classificação
da atividade, porque o validador exige o grupo de todos. A do não optante de
Campinas, quando o Ato já exige o grupo, é recusada na aceitação com
`ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`, em vez de ir com a classificação
doméstica que provavelmente volta com o mesmo E0187.

**IBS/CBS.** As datas da obrigação estão em [Grupo IBSCBS](#grupo-ibscbs). A
data de 03/08/2026 que a pesquisa inicial dava para o regime regular vale para
NF-e e NFC-e (Ato Conjunto 4/2026, art. 1º, I e II), não para a NFS-e. A
plataforma modela só a classificação por atividade, sem valores: é o mínimo
que o legado provou aceito, numa nota de optante do Simples. Se o validador
novo de Campinas exigir valores de IBS/CBS para não optantes, a modelagem
cresce. A assinatura segue a política do alvo (RSA-SHA1 em Campinas), aceita
pela IMA na DPS e no pedido de cancelamento.

## CNPJ alfanumérico

O leiaute 1.01 só tem CNPJ numérico no `TSCNPJ`; o 1.02 (NT 009) admite letras
maiúsculas. A regra mora num lugar só: `dpsLayoutOf`
(`lib/issuanceValues.ts`) diz o leiaute da rota e `cnpjFitsLayout`
(`packages/fiscal-nfse`) diz se ele admite letras, com um teste que lê o
`TSCNPJ` de cada XSD. O aceite recusa o prestador e o tomador que não cabem,
antes de reservar número, e a prontidão usa a mesma pergunta. Na produção, a
recusa cai quando as notas novas vão ao `/v2`
([leiaute por ambiente](#transmissão-e-reconciliação)). Campinas usa o 1.01
também na homologação e recusa nos dois ambientes.

A captura do ADN segue só para empresa de CNPJ numérico: nenhuma fonte oficial
diz que `cnpjConsulta` aceita letras. A empresa numérica recebe normalmente a
nota de prestador com letras.

## Transmissão e reconciliação

**XSD oficial antes de assinar.** O pacote `@freecorps/fiscal-nfse` incorpora
os esquemas da NFS-e nacional (com manifesto e hashes em
`packages/fiscal-nfse/schemas/`) e confere cada DPS e cada pedido de
cancelamento montados contra eles, na action Node, antes de assinar. Desvio do
esquema rejeita a emissão (ou o cancelamento) localmente com
`DPS_SCHEMA_INVALID` (`EVENT_SCHEMA_INVALID`), definitivo e sem transmitir;
a rejeição traz o elemento e a regra que falharam. O número da DPS fica
consumido, como em qualquer rejeição. O pedido de cancelamento não leva
`nPedRegEvento`, que não existe no XSD nem no Anexo II; `sequence` é só a
ordem interna.

**Leiaute por ambiente.** A DPS e o pedido de cancelamento para a Sefin
Nacional com `tpAmb` 2 (produção restrita e o sandbox simulado) seguem o leiaute
1.02 (NT 009), do pacote da produção restrita de 08/12/2026, que só admite
`versao="1.02"`. Os da IMA seguem o v1.01-20260209. Na produção (`tpAmb` 1), a
Sefin tem dois endereços e cada um só recebe um leiaute: `/SefinNacional`, o
v1.01-20260209, e `/v2`, o 1.02. A variável `FNFE_ISSUANCE_SEFIN_API=v2` do site
manda as notas novas ao `/v2`; ausente ou com outro valor, elas seguem no
endereço antigo. Ela não abre a emissão, que continua na
[chave geral](#chave-geral-do-site) e na liberação da empresa, e
`operatorSummary:deployment` a informa em `issuanceSefinApi`. O endereço fica
congelado no snapshot (`sefinApi`): consulta, reenvio, cancelamento e verificação
de uma nota vão sempre aonde ela foi emitida, e ligar ou retirar a variável só
muda as próximas. O leiaute também sai do snapshot (destino, `tpAmb` e endereço),
então uma nova tentativa monta os mesmos bytes; uma DPS já montada num leiaute
que o ambiente deixou de aceitar é reenviada como está e deve ser recusada.

Um XML montado acima do teto do executor termina com `NFSE_XML_LIMIT`, sem
gravar, transmitir ou tentar de novo. Se o XML excedido for uma resposta de
autorização ou cancelamento, o desfecho permanece incerto e segue para
reconciliação: a recusa local de armazenamento não prova rejeição pelo fisco.

`issuanceWorker.ts` (Node) executa as duas tarefas, sob o claim e o fencing de
`operations`. A DPS é montada a partir do snapshot, assinada e **persistida**
antes do primeiro envio; tentativas seguintes enviam o texto persistido, nunca
uma DPS remontada. `submissions` sobe antes de cada transmissão. Timeout,
conexão interrompida, resposta ilegível e "DPS já existe" são `uncertain` e
levam a operação a `reconciling`, nunca a rejeitar.

A NFS-e devolvida só autoriza depois de conferida, tanto na resposta do envio
quanto na consulta: o `infDPS` precisa ter o Id enviado, e o `infNFSe`, a chave
que a resposta informou. Divergência é `uncertain` com `NFSE_DPS_MISMATCH`, sem
autorizar nem rejeitar: a biblioteca `4success/nfse-campinas` registrou a IMA
devolvendo para uma DPS a chave de uma nota de outra. A NFS-e que o leitor de
`documents/1` recusa também é `uncertain`, com `NFSE_XML_UNREADABLE` (#1373): a
nota existe no fisco, a recusa é nossa, e a reconciliação a baixa de novo pela
chave. Se ele continuar devolvendo o mesmo XML, a emissão pausa com
`RECONCILIATION_REQUIRED`, e alguém a retoma depois de um leitor posterior. O
primeiro XML recusado fica guardado como `nfse-refused`, fora da API, do painel
e da exportação, porque ali pareceria uma nota autorizada.

Sempre que `submissions > 0`, a tentativa seguinte **consulta a DPS pelo Id**
antes de qualquer outra coisa. Encontrada, baixa a NFS-e pela chave, faz a
mesma conferência e autoriza sem reenviar; a divergência mantém a
reconciliação. Só um 404 com o JSON do fisco libera o reenvio do mesmo XML, com
o mesmo número e Id.

**Critério do 404.** Um 404 na consulta só confirma ausência quando o corpo é
o JSON do fisco: um objeto com o envelope do padrão nacional (`tipoAmbiente`,
`versaoAplicativo` ou `dataHoraProcessamento`) ou com código ou mensagem em
`erros`, `erro` ou `alertas`. 404 vazio, HTML, texto ou outro JSON, como o erro de rota
do servidor de aplicação, pode ser uma rota inexistente ou um proxy e vira
`CONSULT_INCONCLUSIVE`: nada é reenviado. O critério nasceu na homologação da
IMA (#197), em que a consulta numa rota inexistente levou a reenvios
respondidos com "DPS já existe".

**Diagnóstico de respostas ilegíveis.** Quando o desfecho é incerto e houve
resposta, a tentativa em `operationAttempts` guarda `diagnostic` com a forma
da resposta e os nomes das chaves de topo do JSON, nunca valores nem o corpo,
e nada vai a log. É assim que se descobre o formato de sucesso de um fisco sem
expor a nota. O formato de sucesso do envio à IMA segue desconhecido, e cada
emissão em Campinas pode passar pela reconciliação.

**Retomada de emissão incerta.** Uma emissão cuja operação esgotou as
tentativas ainda incerta pausa com `RECONCILIATION_REQUIRED`. "Retomar
operação" (ou `POST /v1/operations/{id}/retry`) concede uma reconciliação além
do limite, dentro do orçamento de recuperação
([OPERATIONS.md](OPERATIONS.md#recuperação-e-limites)): consulta a DPS pelo Id
e só reenvia o mesmo XML assinado depois de um 404 com o JSON do fisco. Se
continuar incerta, pausa de novo e pode ser retomada outra vez.

No cancelamento, o pedido de evento assinado também é persistido antes do
envio. O Id do evento é determinístico (`PRE` + chave + `101101`) e o fisco
responde a um evento repetido com "evento já registrado", que o adaptador
trata como sucesso. Por isso a reconciliação do cancelamento reenvia o mesmo
pedido em vez de consultar. Essa resposta não traz o XML do evento; a mesma
tentativa o lê na consulta de eventos da NFS-e, pelo mesmo transporte e pela
mesma liberação, e preserva o `101101` como `cancel-event`. Falha transitória
da leitura repete a tentativa, que reenvia o pedido e lê de novo, até a
última: o fisco já confirmou o cancelamento, e a leitura não o segura. Nesse
caso, ou numa resposta que não traz esse evento (nenhum evento, outro tipo, ou
um XML em que a consulta não acha chave, tipo, sequência ou data do registro), o cancelamento fica
registrado sem o XML. O evento reconhecido, na
resposta do pedido ou na consulta, mas que o leitor recusa fica guardado na
emissão (`NFSE_EVENT_UNREADABLE`) e não vira original do documento, que avisa do
cancelamento com `cancellationUnread`. As leituras posteriores abrem o XML
guardado, sem reenvio nem nova consulta, e um leitor novo o publica.

## Documento emitido, artefatos, uso e auditoria

- **Documento.** Ao autorizar, o checkpoint cria um `fiscalDocuments` emitido,
  ligado por `issuances.documentId`, e publica o XML autorizado em
  `documents/1` pelo mesmo caminho da NF-e emitida (ADR 0018, §5): o XML vira
  um original `issued-xml` que divide o arquivo com o artefato `nfse`, e uma
  continuação da operação (`documents.issue_document`, sem certificado) o
  processa pela importação. O processamento recusa, sem perder o original, o
  XML cujo `emit` não é a empresa ou cuja DPS declara outro `tpAmb` que o do
  transporte. O documento aparece na lista, no detalhe, nos downloads e no
  `document.received`, com `companyRole: "issuer"` e a situação da regra
  `nfse-status/1` ([DOCUMENTS.md](DOCUMENTS.md#campos-projetados-e-omitidos)); não conta
  nota ([USAGE.md](USAGE.md)) nem a tarefa de primeira importação do Início. As
  emissões autorizadas antes disso, ou cuja continuação terminou sem versão,
  ganham a versão por uma
  [migração](../operacao/migracoes.md#nfs-e-emitidas-sem-versão) que o operador
  roda; a operação dela tem a própria emissão como origem
  (`sourceIssuanceId`), porque a chave, a pessoa ou a concessão que pediu a
  nota pode já não valer, e essa origem só publica o XML da emissão.
- **Nota que a captura recebeu antes.** Enquanto a emissão espera, por timeout
  ou pausa, a [captura do ADN](CAPTURE.md#fila-do-adn-adr-0018-4) pode criar o
  documento da mesma nota, sem a marca de emitido. A emissão lê cada original
  dele e só o assume, na mesma transação do checkpoint, quando todos vieram da
  fila do ADN, têm a chave autorizada e toda NFS-e traz a DPS enviada. O evento
  não traz DPS: com só ele capturado, a prova é a chave, que a resposta do fisco
  à DPS já ligou à emissão (prova:
  `platform/convex/issuanceDocument.test.ts` › "%s: a emissão converge para o
  documento capturado"). Fora disso o checkpoint recusa com `DOCUMENT_CONFLICT`,
  nada muda e a operação pausa ao esgotar as recuperações (prova:
  `platform/convex/issuanceDocument.test.ts` › "%s: recusa com
  DOCUMENT_CONFLICT e não muda nada"). O motor chama a leitura
  antes do checkpoint (`checkpointReaders`), e não no executor, porque a operação
  retomada com a resposta guardada não o executa. A captura já contou a nota e
  enviou `document.received`; a emissão soma só a unidade dela e
  `issuance.authorized`.
  O XML da emissão passa a ser a versão publicada, com a origem `issued-xml`, e
  essa troca sai num `document.updated`. Se a leitura dos dois XMLs diverge, a
  versão capturada fica e a da emissão termina em `ARTIFACT_CONFLICT`, para a
  divergência não sumir.
- **Cancelamento no documento.** O `checkpointCancel` faz o mesmo com o XML do
  evento que o ADN devolve: vira outro original `issued-xml` do documento,
  processado por `documents.cancel_document`, sob `documents:cancel` para que
  a chave que só cancela publique o próprio evento. O evento chega como
  `service-invoice-event` e a situação passa a `cancelled`, na ordem em que as
  duas continuações rodarem. Quando o ADN responde "evento já registrado" (a
  resposta do primeiro envio se perdeu), o XML vem da consulta de eventos e
  segue o mesmo caminho ([#1001](https://github.com/freecorps/freecorpsNFE/issues/1001)).
  Se a consulta não o devolve, a emissão fica `cancelled` sem artefato
  `cancel-event`. A situação do documento não muda, porque a regra só lê XML
  preservado, mas ele passa a trazer `cancellationUnread: true`
  ([DOCUMENTS.md](DOCUMENTS.md#campos-projetados-e-omitidos)) e sai em
  `document.updated`; o histórico da emissão registra o motivo
  (`cancel_event_unread`, com o código da consulta).
- **Nova leitura do evento.** O evento que faltou é consultado de novo em
  rodadas cada vez mais espaçadas (`CANCEL_EVENT_READS`), só com a consulta e
  sem reenviar o pedido ([#1056](https://github.com/freecorps/freecorpsNFE/issues/1056)).
  Cada rodada é uma operação nova (`documents.cancel_event`), criada na hora com
  o A1 e o acesso vigentes, para que um certificado renovado sirva; se eles não
  permitem, a rodada é pulada. Se o evento já está guardado, porque o leitor o
  recusou, a rodada só relê o XML dele. Lido o evento, o documento passa a
  `cancelled`.
  Depois da última rodada, a marca permanece; o evento guardado ainda se relê por
  [`issuanceDocumentBackfill:run`](../operacao/migracoes.md#nfs-e-emitidas-sem-versão).
- **Artefatos.** Cada XML e o DANFSe ficam em `issuanceArtifacts` com SHA-256.
  Cada pedido de cancelamento rejeitado deixa o seu, sem limite de pedidos. Por
  isso o XML de um pedido é lido pelo próprio pedido, nunca procurado numa lista
  limitada: sem achá-lo, a reconciliação assinaria outra cópia (#1350). A
  emissão lista os da nota e os dos pedidos mais recentes, e diz com
  `historyTruncated` quando os mais antigos ficaram fora. O histórico no painel
  corta do mesmo jeito.
  O download conta em `downloadsBytes` antes de entregar o arquivo, como o do
  original de documento ([USAGE.md](USAGE.md#estoque-e-tráfego)).
- **Sequência do pedido.** Interna, continua da do último pedido da emissão. Um
  histórico anterior à #1350 pode repetir a 101; as linhas ficam como estão, e
  o pedido seguinte recebe a 102.
- **DANFSe.** Gerado na mesma tentativa que recebe a NFS-e autorizada, a
  partir do XML que será preservado, por `renderDanfse`
  ([README](../../packages/fiscal-nfse/README.md#danfse)). Só `producao` sai
  sem "NFS-e SEM VALIDADE JURÍDICA". O PDF é melhor esforço: se a geração
  falhar, a autorização segue, o evento `danfse_failed` registra o código e
  não há nova tentativa automática. O PDF não é regenerado quando o
  cancelamento é registrado. Por que na autorização, e não sob demanda: o
  DANFSe é artefato preservado pela ADR 0004 (§7), com hash, como o XML;
  gerado uma vez, o PDF entregue não muda se o renderizador mudar depois, e a
  leitura não precisa de uma action Node por download. A geração é pura sobre
  o XML, então uma falha não deixa estado parcial.
- **Uso.** Uma unidade `issuances` por emissão autorizada, gravada no
  checkpoint. É só medida, sem limite de plano.
- **Retenção.** As tabelas da emissão são classe `fiscal`: ficam até o fim da
  guarda e saem no expurgo de `fiscalGuard`. `issuanceGateEvents`, o histórico
  da liberação, é classe `commercial`: registro da própria Freecorps, como
  controladora, de quem liberou, retirou ou bloqueou a produção de cada
  empresa, com os termos aceitos, com o mesmo prazo e o mesmo expurgo das
  notas que justifica ([RETENTION.md](RETENTION.md#histórico-do-gate-de-produção)).
  `issuanceGates`, o estado atual, é classe `closure`.

## Console

`/app/:slug/issuances` (menu "Emissões NFS-e") usa as funções públicas de
`platform/convex/issuanceConsole.ts`, que só ligam a sessão aos helpers
`requestIssuance` e `requestCancellation`; as regras continuam neles. Na
lista, "Exportar XMLs da competência" pede o lote dos XMLs das NFS-e para o
fechamento contábil (#746,
[EXPORTS.md](EXPORTS.md#lote-de-xmls-das-nfs-e-por-competência)).

Permissões: as de membro em [Acesso e escopos](#acesso-e-escopos), sem
projeto ([ADR 0005](../adr/0005-console-sem-projeto.md)). A lista e o detalhe
mostram todas as emissões da empresa, inclusive as pedidas por integrações, e
o console pode cancelar qualquer uma delas: é a exceção à regra de que o
console só altera o que criou. O que o console pede pertence ao projeto do
console, sem webhooks: os eventos de uma emissão feita no console não vão a
endpoints de integração; o cancelamento de uma emissão de integração notifica
o projeto dono dela. O ticket de download confere a mesma regra de leitura
quando é usado. O ambiente do console é o do deployment
([frontend.md](../desenvolvimento/frontend.md)): num deployment de base
`production` (o alvo da #50), a tela não oferece emitir. No site, Emissão
NFS-e em Produção mostra primeiro a [liberação](#liberação-da-emissão-real)
da empresa; a lista e o formulário só aparecem depois que a empresa teve a
emissão real ativada.

- **Idempotência.** O formulário gera uma chave por conteúdo do pedido.
  Clique duplo ou reenvio dos mesmos dados depois de uma resposta perdida
  reaproveitam a chave e recebem a mesma emissão, mesmo que outros dados tenham
  sido enviados no meio; mudar os dados gera outra chave. Como a primeira
  tentativa pode ter sido aceita, mudar os dados depois de uma resposta perdida
  mostra, junto do botão e na confirmação de produção, que o pedido pode emitir
  uma segunda nota. O aviso só sai quando a recusa do reenvio prova que a
  primeira tentativa não foi aceita (`provesNotAccepted`): falta de acesso ou de
  liberação recusa até um pedido já aceito e não prova nada. O cancelamento
  também reaproveita a chave, e o servidor não abre outro pedido enquanto houver
  um em andamento.
- **Destino.** Antes do pedido, a tela mostra o transporte que o deployment
  usaria e o canal previsto, calculado no navegador pela mesma tabela de rotas
  (`resolveRoute`). É uma previsão: o servidor resolve de novo na aceitação e
  congela canal e transporte no snapshot, que o detalhe mostra.
- **Produção.** Emitir e cancelar passam por uma confirmação com o resumo da
  nota; só a confirmação envia, com a mesma chave de idempotência da
  tentativa. No sandbox e em produção restrita, não há passo a mais. Com a
  emissão real suspensa ou interrompida, `detail.canCancel` é falso, como em
  `requireProductionGate`; desativada pela empresa, as notas continuam
  canceláveis.
- **Corrigir e emitir de novo.** Numa emissão rejeitada, o formulário vem
  preenchido pelo pedido congelado (`issuanceConsole.resubmission`), com a
  data de hoje e a data da fatura congelada; o pedido é novo, com nova chave e
  outro número de DPS, e a rejeitada não muda.

A prova no navegador é `apps/console/e2e/issuances.mjs`, com `bun run dev`
aberto no worktree.

## Provedor simulado do sandbox

`issuanceSimulator.exchange` responde ao mesmo contrato ADN, pelo mesmo
adaptador `nacional`, com estado por empresa e ambiente e sem rede. A NFS-e
simulada traz `xOutInf` "sem validade fiscal", chave sintética de 50 posições
e o grupo `emit` com CNPJ e nome da empresa, como a NFS-e real.
Marcadores na descrição do serviço escolhem o desfecho, para ensaiar a
integração:

| Marcador                 | Emissão                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| (nenhum)                 | Autoriza no primeiro envio                                                                                            |
| `[simular:rejeicao]`     | Rejeição `SIM100` (definitiva)                                                                                        |
| `[simular:indisponivel]` | Primeiro envio 503 (transitório); depois autoriza                                                                     |
| `[simular:timeout]`      | Primeiro envio autoriza e a resposta se perde; a reconciliação encontra sem reenviar                                  |
| `[simular:perda]`        | Primeiro envio se perde antes do fisco; a reconciliação recebe 404 e reenvia o mesmo XML                              |
| `[simular:duplicada]`    | Como `timeout`, mas a primeira consulta ainda dá 404; o reenvio recebe "DPS já existe" e a consulta seguinte encontra |

No motivo do cancelamento, `[simular:rejeicao]` rejeita com `SIM200` e
`[simular:timeout]` registra o evento e perde a resposta;
`[simular:eventos-indisponivel]` responde 503 à primeira consulta de eventos.
O simulador
responde à DPS ausente com o envelope do fisco, e a uma rota desconhecida com
404 vazio.

## Verificação de mTLS e adesão

`internal.issuanceProbe.verify` prova o caminho real antes de qualquer nota:
abre o A1 ativo da empresa no cofre e faz só `GET`, sem corpo, para origens
fixas (o transporte do probe recusa qualquer outro método). Não assina nada,
não reserva número, não cria operação nem grava artefato. A política e os
alvos dependem do deployment:

- **Sandbox, produção restrita.** A mesma política da emissão (variável de
  transporte e empresa na lista): consulta de DPS inexistente na Sefin
  restrita e na homologação da IMA, adesão vista pela Sefin restrita e pelo
  ADN restrito e, só com `productionAdhesion: true`, a adesão no ADN de
  produção, a fonte citada na ADR 0004.
- **Produção, no site** (`environment: "producao"`). A empresa com a emissão
  liberada, ou retirada depois de liberada (o probe não emite), sem bloqueio e
  com a chave geral ligada, e só a produção: a consulta de DPS inexistente na
  Sefin de produção, a adesão e os parâmetros municipais no ADN de produção.
  Além do `allowedOrigins`, o probe confere o host contra uma lista fixa no
  código (`PRODUCTION_PROBE_HOSTS`) e recusa outro antes de qualquer chamada.
  O formato do 404 de DPS ausente na Sefin de produção só o probe no site
  revela; os testes usam a Sefin substituída.

Fora da política, a resposta é `ISSUANCE_PROBE_DISABLED`. Empresa de
demonstração e sem A1 ativo e válido são recusadas. Operador e motivo seguem
a regra da [emergência](#liberação-da-emissão-real). A auditoria do
certificado, visível ao cliente, leva uma ação por ambiente, para o cliente
saber contra que ambiente o A1 foi usado, com o ator genérico
`operator:freecorps`.

O `{Id}` consultado é uma DPS que não pode existir: CNPJ do certificado,
município consultado, série 49999 e o maior número. A série precisa estar
dentro da faixa do aplicativo próprio (E0010): uma série fora dela faz a Sefin
restrita responder 400 em vez do 404 de DPS ausente.

| Consulta                                                      | Leitura                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `outcome: "not-found"`, `httpStatus: 404`                     | O fisco aceitou o certificado e a API respondeu com o JSON de ausência. É a prova esperada       |
| `outcome: "uncertain"`, `code: "CONSULT_INCONCLUSIVE"`, 404   | 404 sem o JSON do fisco (rota, proxy): leia `diagnostic`. Não prova a API; não emita             |
| `outcome: "transient"`, `code: "ADN_ACCESS_DENIED"` (401/403) | O gateway recusou o certificado ou o acesso. Não emita                                           |
| `outcome: "transient"`, `code: "TRANSPORT_FAILED"`            | Sem resposta: veja `transportError`                                                              |
| Outro `outcome: "uncertain"` ou `"found"`                     | Resposta fora do esperado. Investigue pelo `diagnostic`                                          |
| `aderenteEmissorNacional: 1`                                  | O município aderiu ao Emissor Nacional. Com `0`, ver [Adesão do município](#adesão-do-município) |

O probe grava em `municipalAdhesions` o que leu, do mesmo jeito que a leitura
automática.

**Parâmetros municipais.** Com o argumento opcional `parameters`, o mesmo
probe lê, na API "Parâmetros Municipais" do ADN, as regras que o fisco aplica
à DPS (por exemplo, a alíquota que gera a rejeição L0006), com o mesmo A1, a
mesma política e a mesma auditoria; nenhuma leitura de parâmetros vai à Sefin
nem à IMA. O ADN exige o código do serviço como `II.SS.DD.CCC` (o `cTribNac`
mais o complemento do código municipal) e a competência em data ISO; o probe
monta os dois e recusa outras grafias antes de abrir o cofre. A fonte dos
caminhos é o Swagger da API nos hosts do ADN listados em
[APIs de produção restrita e produção](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao),
que só abre com certificado de cliente; a rota `/parametros_municipais` da
Sefin, do Swagger dos contribuintes, não é mais servida pela Sefin restrita. O
Guia de Utilização das APIs (v1.2) ainda lista consultas de retenções e
benefícios por CPF/CNPJ que nenhum dos Swaggers tem; o probe não as faz. Uma
leitura cortada não conclui nada, por isso o corpo volta inteiro até um teto
folgado; o corpo não entra em log.

**Histórico do probe.** `issuanceProbeEvents` registra cada execução do
probe, da verificação e da distribuição: ao começar, uma linha `authorized` ou
`denied` (toda recusa deixa linha, para que ninguém sonde uma nota sem
rastro); ao terminar, uma linha que aponta para a primeira, com operador,
motivo, tipo e ambiente vindos dela, nunca de quem fecha. Guarda o resultado
de cada leitura, nunca o corpo. É registro da Freecorps, fora da auditoria
visível ao cliente, só de acréscimo e classe `commercial`
([RETENTION.md](RETENTION.md#histórico-do-probe)). O login do operador só é
confiável quando vem do workflow `nfse-fiscal.yml`, que o lê da API do GitHub
e só aceita quem está em `authorizedActors` de `deploy/issuance-gate.json`.
Chamado pelo painel ou pela CLI do Convex, o operador é o que quem chamou
digitou; por isso o acesso ao painel fica restrito como o do gate.

### Verificação da nota autorizada

`internal.issuanceProbe.verifyIssued` confere, só com leitura, uma emissão
autorizada (ou cancelada) pela Sefin Nacional: consulta a DPS pelo Id e baixa
a NFS-e pela chave gravada, com o A1 da empresa e o transporte só `GET` do
probe, na Sefin que autorizou a nota (produção para `production`, produção
restrita para `sandbox`). Na produção restrita, a consulta da DPS pelo Id é a
mesma que a reconciliação faz depois de um resultado incerto (#244). Não
assina, não envia nem altera a emissão.

A política é a do probe para o ambiente da emissão; fora dela,
`ISSUANCE_PROBE_DISABLED`. Emissão de outra empresa responde `NOT_FOUND`, e
emissão que não foi autorizada ou cancelada pela Sefin por um transporte real
responde `ISSUANCE_NOT_AUTHORIZED`; a emissão simulada nunca é lida. O
encerramento da organização revoga o A1, e os probes dela passam a responder
`CERTIFICATE_UNAVAILABLE`.

`single` é a evidência de "uma única NFS-e para o Id":

- `true` quando a Sefin responde para o Id a chave gravada e a NFS-e dessa
  chave traz o `infDPS` com o mesmo Id;
- `false` só quando a Sefin responde outra coisa: outra chave para o Id, ou
  uma NFS-e sem essa DPS;
- `null` quando não houve resposta assim. Uma leitura sem nenhuma resposta
  termina a execução como `failed`, e o histórico não grava `single`.

Depois, `verifyIssued` lê os eventos da nota na mesma Sefin (item b da API
Eventos no manual dos contribuintes v1.2) e compara com o site (#387).
`cancelled` diz se a Sefin tem um evento que cancela a nota (pelo emitente, o
único que a plataforma registra, por substituição, deferido por análise
fiscal ou por ofício). É `false` só com nenhum evento e a NFS-e da emissão
encontrada na mesma execução, e `null` nos outros casos, porque o 404 de uma
nota ausente tem a mesma forma do de uma nota sem evento; também `null` quando
a chave serve uma NFS-e sem a DPS da emissão. O manual dá o caminho, mas não o
corpo da lista: o adaptador (`consultEvents`) procura o campo
`eventoXmlGZipB64`, o mesmo da resposta do registro do evento, e uma resposta
de outra forma é `uncertain` com `diagnostic`. A leitura dos eventos não muda
`single` nem o resultado da execução.

A consulta da NFS-e pela chave no ADN de produção não é feita: a página
oficial de APIs só lista os índices da documentação, que abrem só com
certificado de cliente, e o caminho não foi confirmado.

### Distribuição do ADN

`internal.issuanceProbe.distribution` (operação `distribution` do
`nfse-fiscal.yml`) é a prova da
[#16](https://github.com/freecorps/freecorpsNFE/issues/16): lê, com o A1 da
empresa, o OpenAPI da API de contribuintes e a fila de DF-e por NSU, em que a
empresa figura como emitente, tomadora ou intermediária. Usa a política, o
histórico e a auditoria do probe de produção. Na empresa arquivada (#1040), só
esta leitura é recusada, com `COMPANY_ARCHIVED` no histórico; a sonda de conexão
e a conferência de nota emitida continuam. Não há sincronização: nada é
gravado além do histórico. Ler não consome a fila: a releitura da primeira
página devolveu os mesmos NSU e XMLs em 18/12/2026
([evidência](../v1.0/evidence/16/2026-12-18/README.md)).

O que a prova precisa saber e o código não mostra:

- **O envelope não está no manual.** As leituras de 18/12/2026 confirmaram os
  nomes que os consumidores da API relatam (`LoteDFe` com `NSU`,
  `ChaveAcesso`, `TipoDocumento`, `ArquivoXml` em gzip+base64 e
  `DataHoraGeracao`, sem fuso). `readDistribution` os lê sem diferenciar
  maiúsculas; resposta de outra forma é `uncertain`, com as chaves do corpo.
  As fixtures `fixtures/adn/distribuicao-*.json` são sintéticas.
- **O OpenAPI fica em `/contribuintes/swagger/v1/swagger.json`** e só abre
  com certificado de cliente. O hash dele mudou entre duas leituras do mesmo
  dia, então ele identifica uma leitura, não uma versão do contrato. O
  `tipoNSU` relatado no fórum NFS-e Brasil não existe no contrato.
- **Sem `cnpjConsulta`, a fila é recusada** com 400 `REJEICAO` e nenhum
  item em `Erros` ou `Alertas`, que não diz o motivo. Toda consulta leva o
  CNPJ do certificado; se for recusada ou tiver outra forma, a execução tenta
  uma vez com `lote=true`.
- **A consulta é exclusiva e pagina em 50.** `/DFe/{NSU}` devolve os NSU
  depois do pedido; por isso a leitura começa em 0, e a página seguinte é
  pedida no último NSU lido, não depois dele: se a consulta o incluir, ele
  volta repetido; pedir o seguinte pularia um registro caso ela o exclua.
- **Fila vazia só pelo código do corpo** (`E2220`/`E2230` ou
  `NENHUM_DOCUMENTO_LOCALIZADO`); um 404 sem ele pode ser rota ou proxy. Fila
  vazia também não prova que a nota não existe: nota de sistema municipal só
  chega se a prefeitura a compartilhou com o ADN.
- **Orçamento fixo de leituras.** Cursor e páginas não são entradas do
  workflow, para que um run público não amplie as leituras.
- **Nota emitida fora do Freecorps** é a que não casa com uma emissão de
  `production` da empresa pelo Id da DPS e pela chave (`issuedHere: false`).
- **O XML real nunca sai da action.** O resultado traz NSU, tipos, SHA-256 e
  tamanho do XML; a chave inteira fica só no recibo selado, e o público
  mostra os 6 últimos dígitos. `Retry-After` não é observável: o transporte
  do probe não devolve cabeçalhos.

### Conferência pelos parâmetros municipais

As regras escritas à mão cobrem só Campinas (ADR 0004); fora dela, o perfil
errado só aparecia na rejeição. A plataforma confere o perfil e o pedido com a
leitura que o probe de parâmetros guardou (#815), em qualquer município e
canal, Campinas inclusive: o validador da IMA também compara `pAliq` com a
regra municipal (L0006) e o `cTribMun` com o que o município parametrizou.
Nenhuma chamada nova vai ao fisco: o probe do operador continua a única
leitura.

- **O que se guarda.** Cada leitura de alíquota grava em
  `nfseMunicipalParameters`, por mundo, município e código completo, as
  alíquotas como texto decimal exato com a vigência. O código é `absent` só
  quando nenhuma resposta trouxe alíquota para ele e a consulta sem
  competência (`historicoaliquotas`) respondeu 404 com o JSON do serviço; um
  404 da consulta por competência fala de uma competência só e não conta.
- **Até quando uma leitura vale.** Um período fechado é histórico e vale
  sempre. Um período aberto e um código `absent` valem até 31/12 do ano da
  leitura (Brasília): o aumento do ISS só vigora no exercício seguinte (CF,
  art. 150, III, "b" e "c"). Depois disso a leitura não conclui nada, e a
  emissão segue sem conferência até o probe ler de novo. Uma redução ou um
  código novo no meio do ano também pedem leitura nova; a mensagem da recusa
  traz a data da leitura usada.
- **Perfil.** Ao salvar, uma atividade com `cTribMun` cujo código completo a
  leitura de produção diz `absent` é recusada (`NFSE_MUNICIPAL_CODE_UNKNOWN`).
  A leitura da produção restrita, de dados de teste, nunca recusa o perfil,
  nem a de produção de um ano anterior. O perfil recusa o código mesmo quando
  a DPS da Sefin não o leva, porque ele vai no canal de Campinas e quando a
  opção for marcada; o aceite confere só o código que a DPS declara.
- **Aceite.** Antes de reservar número, com a leitura do mundo do transporte
  (a de produção também para o sandbox simulado, que ensaia o que a produção
  recusaria):
  - `cTribMun` declarado e `absent`: `NFSE_MUNICIPAL_CODE_UNKNOWN`. Um
    complemento `000` `absent` não recusa, porque a Sefin autorizou DPS sem
    `cTribMun` para códigos que o município só parametrizou com complemento.
  - Alíquota: comparada só quando o pedido a informa sob a regra municipal
    (não optante ou ME/EPP com o ISSQN fora do Simples, sem regime especial) e
    um período da leitura cobre `dCompet`; diferente,
    `ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH`. No Simples com o ISSQN dentro, a
    alíquota da retenção é a do próprio Simples e não se compara.
  - **Regime especial na Sefin.** Mesmo sem leitura, o servidor recusa
    retenção (`ISSUANCE_WITHHOLDING_INVALID`) e alíquota, inclusive se
    coincidir com a ordinária (`ISSUANCE_ISS_RATE_NOT_ALLOWED`), pelas regras
    E0588 e E0604 do
    [Anexo I](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual).
    O canal próprio da IMA mantém sua regra.
  - **As leituras de regime, retenção e benefício não recusam (#874).** As
    leituras de produção (#830) e o
    [Guia do Painel Municipal](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-painel-administrativo-municipal-snnfse-v1.4-20261208.pdf)
    v1.4 não sustentam uma recusa antes do fisco: a chave dos regimes
    especiais não é o código de `regEspTrib`, nenhuma fonte descreve as
    situações nem dá os códigos das configurações, a retenção municipal
    depende do tomador, que a leitura não identifica, e a emissão não envia
    `nBM`. O guia dá a entender que o próprio Sistema Nacional valida o regime
    declarado, e uma recusa local por palpite bloquearia uma nota que o fisco
    aceitaria. Por isso a plataforma não deduz admissão de um 404, proibição
    de uma lista vazia nem código de uma posição, e o probe não guarda essas
    listas. Uma recusa nova só entra com fonte que dê os códigos e casos
    positivos e negativos de cada correspondência.
  - Sem leitura, ou sem período que cubra `dCompet`, o aceite segue como
    antes.
- **REST.** O contrato não muda: os dois códigos internos respondem
  `400 ISSUANCE_ISS_RATE_INVALID` com `field: "issRate"` e
  `409 NFSE_ROUTE_PROFILE_INCOMPLETE` com `missing: ["cTribMun"]`, cada um com
  mensagem própria.

## Códigos de erro

Na API REST, campos do pedido respondem `400`; estado da empresa, do perfil, da
nota ou da numeração, `409`; liberação de produção, `403`. Chave ausente,
inválida ou revogada recebe `401 INVALID_API_KEY` e ambiente negado recebe
`403 ENVIRONMENT_DENIED`. Consulte os demais códigos comuns em
[`publicErrorStatus`](../../packages/contracts/src/errors.ts).
`error.field` acompanha os erros de campo.

| Código                                           | Quando                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCOPE_DENIED`                                   | Chave sem `documents:issue` (emitir) ou `documents:cancel` (cancelar), ou papel sem escrita                                                                                                                                                                                                                                         |
| `NOT_FOUND`                                      | Escopo inexistente, sem concessão, de outra organização/projeto/empresa, ambiente do deployment diferente ou `production` para empresa nunca liberada ou fora do site                                                                                                                                                               |
| `ISSUANCE_PRODUCTION_DISABLED`                   | `production` com a liberação retirada (para emitir), bloqueada ou cortada pela chave geral, só depois de o acesso passar                                                                                                                                                                                                            |
| `ISSUANCE_DEMONSTRATION_DENIED`                  | Empresa de demonstração                                                                                                                                                                                                                                                                                                             |
| `NFSE_PROFILE_REQUIRED`                          | Empresa sem perfil NFS-e                                                                                                                                                                                                                                                                                                            |
| `NFSE_ACTIVITY_NOT_FOUND`                        | `activityCode` fora do perfil vigente                                                                                                                                                                                                                                                                                               |
| `NFSE_ROUTE_UNSUPPORTED`                         | Rota sem canal suportado, ou, em `production`, rota para outro canal que não a Sefin Nacional. Na REST, só código e mensagem; o motivo interno só chega às funções internas. Na REST, também a exportação recusada por `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED` e o CNPJ com letras recusado pelo [leiaute da rota](#cnpj-alfanumérico) |
| `NFSE_ROUTE_PROFILE_INCOMPLETE`                  | Rota `campinas-adn` sem os campos que a IMA exige, ou grupo `IBSCBS` obrigatório sem a classificação da atividade (`missing` lista o que falta). Na REST, também o `cTribMun` que a [leitura dos parâmetros municipais](#conferência-pelos-parâmetros-municipais) diz não parametrizado                                             |
| `ISSUANCE_ISSUER_EMAIL_REQUIRED`                 | Pedido sem `issuerEmail` e perfil sem e-mail do prestador                                                                                                                                                                                                                                                                           |
| `ISSUANCE_FIELD_INVALID`                         | Campo de texto, endereço, IBGE, CEP, país ou e-mail inválido (`field` aponta o campo); em `production`, também `description` com `[simular:`                                                                                                                                                                                        |
| `ISSUANCE_TAKER_DOCUMENT_INVALID`                | CPF ou CNPJ do tomador com dígito inválido                                                                                                                                                                                                                                                                                          |
| `ISSUANCE_TAKER_NIF_INVALID`                     | Tomador estrangeiro sem `nif` e sem `nifAbsence`, ou com ambos                                                                                                                                                                                                                                                                      |
| `ISSUANCE_TAKER_INVALID`                         | Mercado interno com tomador estrangeiro                                                                                                                                                                                                                                                                                             |
| `ISSUANCE_EXPORT_TAKER_REQUIRED`                 | Exportação com tomador nacional                                                                                                                                                                                                                                                                                                     |
| `ISSUANCE_EXPORT_CURRENCY_REQUIRED`              | Exportação em BRL                                                                                                                                                                                                                                                                                                                   |
| `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`             | Só nas funções internas (console, Stripe): exportação com o [grupo IBSCBS](#grupo-ibscbs) obrigatório, em qualquer canal. Na REST, `409 NFSE_ROUTE_UNSUPPORTED` com mensagem própria                                                                                                                                                |
| `ISSUANCE_ISSUER_CNPJ_UNSUPPORTED`               | Só nas funções internas: CNPJ da empresa com letras num [leiaute que só aceita o numérico](#cnpj-alfanumérico). Na REST, `409 NFSE_ROUTE_UNSUPPORTED` com mensagem própria                                                                                                                                                          |
| `ISSUANCE_TAKER_CNPJ_UNSUPPORTED`                | O mesmo para o CNPJ do tomador, com `field: "taker.document"` também na REST                                                                                                                                                                                                                                                        |
| `ISSUANCE_CURRENCY_INVALID`                      | Mercado interno em moeda estrangeira                                                                                                                                                                                                                                                                                                |
| `ISSUANCE_CURRENCY_UNSUPPORTED`                  | Moeda fora das aceitas na exportação                                                                                                                                                                                                                                                                                                |
| `ISSUANCE_AMOUNT_INVALID`                        | Valor não positivo, com mais de 2 casas ou em notação inválida                                                                                                                                                                                                                                                                      |
| `ISSUANCE_ISS_RATE_INVALID`                      | Alíquota fora da faixa ou da escala. Na REST, também a que não confere com a [leitura dos parâmetros municipais](#conferência-pelos-parâmetros-municipais), com `field: "issRate"`                                                                                                                                                  |
| `ISSUANCE_ISS_RATE_REQUIRED`                     | Não optante ou retenção sem alíquota, em qualquer canal                                                                                                                                                                                                                                                                             |
| `ISSUANCE_ISS_RATE_NOT_ALLOWED`                  | Optante do Simples sem retenção com alíquota (E0625; em Campinas, L0006), ou alíquota com regime especial na Sefin                                                                                                                                                                                                                  |
| `ISSUANCE_ISS_NOT_LEVIED`                        | Alíquota na exportação                                                                                                                                                                                                                                                                                                              |
| `ISSUANCE_WITHHOLDING_INVALID`                   | Retenção na exportação, com tomador CPF ou com regime especial na Sefin                                                                                                                                                                                                                                                             |
| `ISSUANCE_COMPETENCE_INVALID`                    | Competência fora de `AAAA-MM`                                                                                                                                                                                                                                                                                                       |
| `ISSUANCE_COMPETENCE_FUTURE`                     | Competência posterior ao mês da emissão                                                                                                                                                                                                                                                                                             |
| `ISSUANCE_DATE_INVALID` / `ISSUANCE_DATE_FUTURE` | `issueDate` ou `invoiceDate` inválida ou futura; `field` diz qual                                                                                                                                                                                                                                                                   |
| `ISSUANCE_INVOICE_DATE_REQUIRED`                 | Exportação sem `invoiceDate` quando a regra de câmbio usa a data da fatura                                                                                                                                                                                                                                                          |
| `ISSUANCE_INVOICE_DATE_NOT_ALLOWED`              | `invoiceDate` no mercado interno ou com a regra pela data da emissão                                                                                                                                                                                                                                                                |
| `CERTIFICATE_UNAVAILABLE`                        | Transporte real sem A1 ativo e válido da empresa                                                                                                                                                                                                                                                                                    |
| `ISSUANCE_PROBE_DISABLED`                        | Probe ou verificação fora da política do deployment                                                                                                                                                                                                                                                                                 |
| `DPS_NUMBER_EXHAUSTED`                           | Série chegou a 15 dígitos                                                                                                                                                                                                                                                                                                           |
| `CANCEL_REASON_INVALID`                          | Motivo com tamanho inválido ou, em `production`, com `[simular:`. Também o motivo 1 em nota de Campinas, com `field` `reasonCode`                                                                                                                                                                                                   |
| `ISSUANCE_NOT_CANCELLABLE`                       | Cancelamento de emissão não autorizada                                                                                                                                                                                                                                                                                              |
| `ISSUANCE_TRANSPORT_CHANGED`                     | Cancelamento com transporte do deployment diferente do que autorizou                                                                                                                                                                                                                                                                |

Os códigos da operação (em `operations.code` e na emissão rejeitada) somam os
da transmissão e da reconciliação descritos acima, os genéricos de
[OPERATIONS.md](OPERATIONS.md) e os locais do pacote (`DPS_FIELD_INVALID`,
`DPS_SCHEMA_INVALID`, `EVENT_FIELD_INVALID`, `EVENT_SCHEMA_INVALID` e outros):
os locais são definitivos e nada é transmitido.

## Divergências com a ADR 0004

- **Webhooks.** A ADR prevê eventos de emissão autorizada, rejeitada, cancelada
  e "em reconciliação". Não há evento de reconciliação: ela é estado da
  operação (`operationState: reconciling`), não transição da nota, e repetiria
  a cada tentativa. Em troca existe `issuance.cancellation_rejected`, porque a
  rejeição de um cancelamento muda o que o integrador pode fazer.
- **Reconciliação do cancelamento.** A ADR prevê consulta da NFS-e. A
  reconciliação reenvia o pedido persistido, cujo Id é determinístico e cuja
  repetição volta como "evento já registrado"; a consulta de eventos só entra
  depois dessa resposta, para buscar o XML do evento.
- **Envio de XML persistido.** O adaptador `nacional` ganhou `submitDps` e
  `submitCancelEvent`, que enviam um XML já montado e assinado. `issue` e
  `cancel` continuam montando, assinando e chamando esses métodos.
- **Produção no site.** A ADR (§8, emendas de 21/10/2026) punha a produção
  num deployment separado. A [ADR 0013](../adr/0013-emissao-fiscal-no-site.md)
  substituiu essa parte: a produção roda no site, liberada por empresa.
- **Produção restrita por empresa.** A ADR (§8) liga a produção restrita
  pelo deployment. A plataforma exige também a empresa em
  `FNFE_NFSE_RESTRICTED_COMPANIES`, porque o deployment hospedado é
  compartilhado; é uma restrição a mais, não muda a decisão.
- **Série por destino.** A ADR fala em série por destino e ambiente. O perfil
  tem uma série para a Sefin Nacional e outra, opcional, para Campinas; o
  ambiente não muda a série, mas a numeração e o número inicial são separados
  por ambiente.
- **Grupo `dest` em Campinas.** A ADR lista `dest` entre as exigências da IMA,
  observadas no homolog antigo. O XSD oficial põe `dest` dentro de `IBSCBS` e
  o Anexo I (E0910) só o admite com `indDest` 1; a plataforma manda `indDest` 0
  e não envia `dest`. Pela mesma fonte, a DPS não leva `cLocIncid` e põe
  `pAliq` depois de `tpRetISSQN`.
- **Exportação com o grupo `IBSCBS` obrigatório (C7).** A ADR põe o Simples na
  Sefin Nacional, desde 01/01/2027, "com grupo IBS/CBS obrigatório", sem
  distinguir a exportação. A plataforma monta o grupo nessas notas, mas recusa
  a exportação com `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED` enquanto o `cIndOp`, o
  CST e o `cClassTrib` da exportação não tiverem fonte oficial (#198, #338); o
  mesmo vale para o não optante desde 01/10/2026 ou 01/03/2027. O Ato Conjunto
  RFB/CGIBS 27/2026, posterior à ADR, adiou o Simples para 01/03/2027 em todos
  os subitens. Para a Freecorps (01.05), isso bloqueia a
  exportação a partir das competências de 03/2027 até a resposta.

## O que não está provado

As notas de teste provaram, com o A1 do cofre: mTLS real na Sefin restrita, na
IMA e na Sefin de produção; uma nota doméstica de Simples sem retenção no
canal de Campinas, com RSA-SHA1, os caminhos da IMA, a reconciliação e a
retomada da operação incerta; exportações do Simples de Campinas na Sefin
restrita no leiaute da NT 009, com e sem NIF, pedidas pelo console e pela REST
hospedada, a última delas emitida e cancelada no 1.02, com letras na chave
([evidência](../v1.0/evidence/6/2026-12-27/README.md)); a consulta da DPS pelo Id na Sefin restrita (`verifyIssued`); a PTAX
real do BCB; os parâmetros municipais e a adesão no ADN restrito e de
produção; o DANFSe de uma NFS-e real; e, em produção, uma exportação de teste
pedida pelo console e outra pela REST, com os webhooks entregues ao receptor de
referência sem efeito repetido no reenvio (#6, #388,
[roteiro](../operacao/emissao-nfse.md#webhook-ao-app-consumidor)). O registro
de cada janela está no runbook e nas issues. O que segue continua sem prova
real:

- A [conferência pelos parâmetros municipais](#conferência-pelos-parâmetros-municipais)
  (#815) só tem prova com leituras fictícias. O formato de `historicoaliquotas`
  e o 404 "sem dados" dele, que marca o código `absent`, não foram vistos numa
  resposta real. Que a Sefin rejeite o que a conferência recusa, e aceite o que
  ela deixa passar, também não está provado fora de Campinas.
- A produção além das notas de teste: nenhuma emissão de produção passou pelo
  SDK fora do receptor de referência; nenhuma nota doméstica, com NIF ou de
  outro município saiu em produção; nenhuma operação real passou pela
  reconciliação depois de um timeout (o prazo do transporte é fixo no código,
  e induzir o timeout no deployment hospedado pediria publicar código ou falhar
  a rede). Os testes cobrem esses casos com A1 sintético e a Sefin
  substituída. Também fica sem prova a leitura do evento de cancelamento por
  outra consulta (#387).
- Adesão do município (#814): a leitura automática do ADN e a recusa do não
  optante antes do número só rodaram com o ADN substituído. Nenhuma DPS de não
  optante de município com `aderenteEmissorNacional` 0 foi à Sefin de produção
  para confirmar que ela rejeita (E0039) depois de 01/11/2026. A Sefin de
  produção autorizou exportações do Simples de Campinas com o flag em 0.
- Exportação na IMA: a DPS de exportação volta com E0187, de causa não
  identificada ([Canal de Campinas](#canal-de-campinas)). A exportação de não
  optante pelo `campinas-adn` não tem prova e provavelmente volta com o mesmo
  E0187.
- Leiaute 1.02 na produção: nenhuma nota nem consulta foi ao `/v2` da Sefin. A
  página de APIs do Portal NFS-e publica só a base; os caminhos abaixo dela são
  os mesmos do endereço antigo por suposição, que o probe de produção confere
  sem emitir ([passar ao `/v2`](../operacao/emissao-nfse.md#passar-a-produção-ao-v2)).
  O endereço antigo não tem data de fim publicada. A distribuição e os parâmetros
  municipais continuam na base antiga do ADN; se as notas em 1.02 só saem em
  `adn.nfse.gov.br/v2`, a captura e a distribuição precisam mudar também.
  O critério do 404 com o JSON do fisco foi visto na Sefin restrita e na IMA;
  falta a Sefin de produção, que só o probe de produção no site consulta.
- A IM nunca vai à Sefin (E0120), na premissa não verificada de que a empresa
  não tem registro complementar no CNC de Campinas; se tiver, a Sefin responde
  E0116 (ou E0084) e o envio da IM precisa mudar. Na IMA, que passou a exigi-la
  em dezembro de 2026 (#970), a DPS com ela depois dessa mudança não foi
  provada.
- IBS/CBS na Sefin: nenhuma DPS com o grupo `IBSCBS` foi enviada à Sefin; os
  testes provam o XSD com o fisco simulado. Os códigos `100501`/`000`/`000001`
  do perfil vêm da homologação de Campinas, e a conferência na calculadora da
  RFB foi inconclusiva
  ([evidência](../v1.0/evidence/244/2026-12-08/README.md#classificação-ibscbs-da-exportação)).
  Não foram conferidos para o não optante. A exportação com o grupo
  obrigatório fica recusada, como **limite com data**: para a Freecorps
  (01.05), a partir das competências de 03/2027. A recusa cai com a resposta
  oficial pedida na #6 ou quando a calculadora correlacionar a NBS a um
  `cIndOp` de exportação.
- O formato de sucesso do envio à IMA: o envio autorizado virou
  `RESPONSE_UNREADABLE` antes de existir o diagnóstico; o `diagnostic` da
  próxima emissão mostrará o formato.
- Outros perfis no canal de Campinas: os códigos IBS/CBS e a exigência de
  valores IBS/CBS de não optante não foram conferidos. A retenção também não
  foi autorizada.
- O XSD é condição necessária, não suficiente: as regras de negócio do Anexo I
  só o fisco aplica. O padrão oficial de `serie` (`TSSerieDPS`) traz `^` e `$`,
  que o XSD trata como caracteres; o catálogo de runtime tira as duas âncoras
  (registro no manifesto). Que o validador do fisco leia o padrão da mesma
  forma é inferência: a DPS real com série 20001 foi autorizada.
- O DANFSe no modelo da NT SE/CGNFS-e nº 008 v1.03.01: cada campo obrigatório foi
  conferido contra a norma com XML sintético, com as divergências registradas
  no [README](../../packages/fiscal-nfse/README.md#danfse). Nenhuma NFS-e real
  passou pelo modelo novo, e o grupo `IBSCBS` da NFS-e devolvido pela Sefin não
  foi conferido no DANFSe.
- O SDK fora do receptor de referência e o download do DANFSe pela REST.
- O gate de produção diante de um chamador com acesso: o teste simula o
  ambiente (substituindo `requirePlatformEnvironment`) para provar que o
  acesso vem antes do gate.
