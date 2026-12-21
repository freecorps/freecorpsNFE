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
`@freecorps/fiscal-nfse` ([README](../../packages/fiscal-nfse/README.md)).

> [!WARNING]
> Os testes usam o provedor simulado do sandbox ou um transporte substituído,
> com dados e certificado sintéticos, e não comprovam autorização no fisco. A
> prova real vem das notas de teste pelo
> [runbook](../operacao/emissao-nfse.md): em 09/10/2026, uma nota doméstica
> autorizada e cancelada na homologação da IMA de Campinas; em 02/11 e
> 16/11/2026, exportações autorizadas e canceladas na Sefin Nacional de
> produção restrita; em 08/12/2026, a primeira NFS-e de produção, uma
> exportação de teste autorizada e cancelada pela Sefin Nacional (#6). O resto
> está em [O que não está provado](#o-que-não-está-provado).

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

`FNFE_NFSE_RESTRICTED_COMPANIES` lista ids de `companies` separados por
vírgula. O perfil hospedado atende várias organizações: só a variável de
transporte mandaria ao fisco toda empresa com A1 no cofre. Uma lista vazia ou
malformada vale como nenhuma empresa. O console mostra, por empresa, o
transporte que o deployment usaria (`issuanceConsole.context`).

No transporte real, a action Node abre o A1 do cofre uma vez por tentativa
(`withCertificate` em `lib/certificateRuntime.ts`): o mesmo material assina a
DPS ou o evento e autentica o mTLS, somente para a origem do alvo resolvido
pelo pacote (`sefin.producaorestrita.nfse.gov.br` ou
`preprod-nfseapi.ima.sp.gov.br` na produção restrita, `sefin.nfse.gov.br` na
produção; `allowedOrigins` do transporte, sem redirects). Em produção, o
executor ainda confere a origem contra uma lista fixa no código
(`PRODUCTION_ORIGINS` em `issuanceWorker.ts`, só `https://sefin.nfse.gov.br`),
qualquer que seja o alvo resolvido, antes da tentativa e de novo antes do
cofre. Outra origem recusa a tentativa sem nada sair (`ISSUANCE_TARGET_INVALID`),
e o banco decide o desfecho (`issuanceProcessing.stopIfClosed`): rejeitada de
vez se nada foi enviado, em reconciliação se algo foi. O ADN de produção (`adn.nfse.gov.br`) só
recebe os `GET` da [verificação](#verificação-de-mtls-e-adesão). A chave não é
persistida, retornada nem registrada em log. A PTAX real vem da API pública
Olinda do Banco Central (`olinda.bcb.gov.br`), por HTTPS comum, sem
certificado; o executor recusa outro host. O Convex não tem allowlist de
saída: as origens permitidas são essas, fixadas no código.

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
validação a chave nunca liga, qualquer que seja o valor. Qualquer outro valor, inclusive ausente, é o corte geral:
nenhuma empresa libera, e toda empresa liberada fica cortada, inclusive para
cancelar e reconciliar. Só a leitura do que foi emitido continua. A validação
nunca liga a chave. O resumo do deployment
([`operatorSummary:deployment`](../operacao/deploy-producao.md#perfil-e-chaves-fiscais-do-site),
com a deploy key) informa `issuanceFiscal` (`enabled` ou `disabled`); o
`/health` público do site só diz `status` e `sha`. O campo antigo
`issuanceEnv` saiu na fase 3 da ADR 0013, e os smokes leem `issuanceFiscal`.

Uma única resposta decide se uma emissão (ou cancelamento) `production` pode
sair: `productionTransportAllowed` (`lib/issuanceCore.ts`). Ela exige a emissão
em `production`, congelada com transporte `producao` para `sefin-nacional`, no
site, e o estado da liberação da empresa (`issuanceReleaseState` em
`lib/issuanceRelease.ts`). O executor a lê antes de cada tentativa e o cofre a
lê ao entregar o A1, então os dois nunca discordam. Se ela fecha antes de uma
tentativa que não enviou nada, a emissão termina rejeitada com
`ISSUANCE_TRANSPORT_DISABLED`, de vez e sem reconciliação.

| Estado da liberação | Nota nova | Cancelamento | Reconciliação sem reenvio | Reenvio após 404 | Leitura |
| ------------------- | --------- | ------------ | ------------------------- | ---------------- | ------- |
| `none`              | Não       | Não          | Não                       | Não              | Não     |
| `released`          | Sim       | Sim          | Sim                       | Sim              | Sim     |
| `withdrawn`         | Não       | Sim          | Sim                       | Não              | Sim     |
| `cut`               | Não       | Não          | Não                       | Não              | Sim     |

`cut` vale para a empresa bloqueada pela Freecorps e para toda empresa
liberada antes quando a chave geral está desligada.

- **Primeiro envio.** Exige a liberação valendo (`released`).
- **Cancelamento de nota autorizada.** Vale também depois que a empresa
  retira a liberação: cancelar não cria nota nova. Bloqueio ou corte geral
  recusam o pedido (`ISSUANCE_PRODUCTION_DISABLED`), e um cancelamento já
  aceito para de vez sem enviar.
- **Reconciliação de emissão já enviada** (`submissions` maior que zero). Segue
  a regra do cancelamento: com a liberação retirada, a tentativa consulta a
  DPS pelo Id e, se a nota existe, autoriza sem reenviar. Reenviar depois de
  um 404 é um novo envio e exige a liberação valendo, conferida na mesma
  transação que marca o envio (`issuanceProcessing.markSubmitted`): sem ela,
  nada é reenviado e a operação fica em `reconciling` com
  `ISSUANCE_RESEND_BLOCKED`, consultando de novo a cada tentativa. Esgotadas
  as tentativas, ela pausa com `RECONCILIATION_REQUIRED` e só anda de novo por
  retomada manual ([Retomada](#transmissão-e-reconciliação)). Sem a DPS
  gravada, uma emissão já enviada nunca recebe DPS nova: fica incerta com
  `DPS_UNAVAILABLE`.
- **Corte.** Bloqueio ou chave geral desligada param tudo, inclusive
  cancelamento e consulta: a emissão já enviada fica em reconciliação sem
  nada sair (`ISSUANCE_TRANSPORT_DISABLED`).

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
  simulador também lê e que iria para o evento real (`CANCEL_REASON_INVALID`).
  Os códigos são os do contrato atual: um código novo exigiria uma versão
  major da API.

### Política do cofre na emissão

`certificateUse.authorize` trata a emissão como finalidade própria, separada
da captura. Para `documents.issue` e `documents.cancel`, entrega o certificado
só quando a emissão da operação tem transporte congelado `producao-restrita`,
está no `sandbox` e a empresa continua liberada pelas duas variáveis acima.
Em `production`, entrega só para operação e emissão em `production`, com
transporte congelado `producao` para `sefin-nacional`, quando
`productionTransportAllowed` responde sim, a mesma resposta que o executor lê
([Chave geral do site](#chave-geral-do-site)). O alvo da #50 nunca recebe o
A1 da emissão: lá a base é `production`, e a emissão real só roda no site. Se o
cofre recusa o A1, uma única mutation
(`issuanceProcessing.stopIfClosed`) decide o desfecho na mesma transação, sob
o claim da tentativa e pelo que está gravado. Se algo já foi enviado antes
(`submissions` maior que zero na emissão ou no cancelamento), a operação segue
em reconciliação e nada é rejeitado. Se a política continua aberta, a recusa é
do próprio certificado (revogado, trocado, vencido) e a tentativa espera. Só
sem nenhum envio e com a política fechada (variável, lista, gate ou perfil
mudaram durante a tentativa) a emissão ou o cancelamento termina de vez com
`ISSUANCE_TRANSPORT_DISABLED`; um cancelamento rejeitado assim deixa a nota
autorizada. Claim perdido não grava nada. A decisão não depende
de `FISCAL_ENV`, que pertence à captura e fica `disabled` no perfil hospedado
(`APP_ENV=installation` exige isso).

A leitura da [adesão do município](#adesão-do-município) usa o A1 sem
operação, sob a mesma política por ambiente, e tem ações próprias
(`nfse-adhesion` e `nfse-adhesion-production`).

Cada uso entra em `certificateAudit` com a ação `nfse-transport` na produção
restrita ou `nfse-production` na produção (resultado `authorized`,
`denied`, `success`, `failed` ou `stale`), e na auditoria operacional como
`certificate.nfse-transport` ou `certificate.nfse-production`. O ator é a
origem da operação (a chave, a conexão Stripe ou o membro do cliente), nunca
um login da equipe da Freecorps. A captura continua usando
`transport` e a política `FNFE_FISCAL_PROOF`, inalteradas; como as ações são
distintas, emitir não consome o orçamento da prova de captura e a política de
captura não libera a emissão.

### Liberação da emissão real

A empresa libera e retira a própria emissão real no console
([ADR 0013](../adr/0013-emissao-fiscal-no-site.md)), como a
[captura fiscal](CAPTURE.md#liberação-fiscal-no-site). As funções ficam em
`issuanceFiscal.ts`; o estado, em `issuanceGates`, e o histórico, em
`issuanceGateEvents`.

- **Liberar** (`issuanceFiscal.enable`): só proprietário ou administrador
  (`SCOPE_DENIED`), com login por senha nos últimos 15 minutos
  (`RECENT_LOGIN_REQUIRED`, [Organizações](ORGANIZATIONS.md)), com a chave geral ligada no site
  (`ISSUANCE_RELEASE_UNAVAILABLE`), empresa declarada
  (`ISSUANCE_DEMONSTRATION_DENIED`), os termos atuais
  (`ISSUANCE_RELEASE_TERMS_REQUIRED`, [termos](../termos/README.md#termos-da-emissão-fiscal)),
  organização aberta (`ORGANIZATION_CLOSED`), sem bloqueio
  (`ISSUANCE_RELEASE_BLOCKED`), ainda não liberada
  (`ISSUANCE_RELEASE_ALREADY_RELEASED`), A1 ativo e próprio da empresa
  (`ISSUANCE_RELEASE_CERTIFICATE_REQUIRED`), perfil NFS-e
  (`NFSE_PROFILE_REQUIRED`) e plano ativo, quando houver (`PLAN_INACTIVE`).
  Revoga as chaves de API de produção da organização que alcançam a empresa
  com `documents:issue` ou `documents:cancel`: uma chave criada antes da
  liberação nunca passa a emitir por ela. As demais, como as da captura,
  continuam.
- **Retirar** (`issuanceFiscal.disable`): só proprietário ou administrador.
  Nada novo sai; as notas emitidas continuam legíveis e canceláveis, e um
  envio incerto continua reconciliado.
- **Emergência da Freecorps** (`internal.issuanceFiscal.set`): `emergency_withdraw`
  retira e bloqueia, o que para também cancelamento e reenvio; `unblock` tira
  o bloqueio sem liberar nada e é recusado para empresa sem bloqueio
  (`ISSUANCE_RELEASE_NOT_BLOCKED`). A empresa vem pelo id ou pelo CNPJ (um
  CNPJ em mais de uma organização exige a organização). Operador, motivo, run
  e tentativa seguem a validação de `lib/issuanceGate.ts`, a mesma da emergência da captura:
  login do GitHub e motivo de 10 a 500 caracteres sem controles C0, C1 ou
  bidirecionais (`INVALID_REQUEST`). O workflow `nfse-fiscal.yml` chama as
  duas operações só pelo id da empresa e da organização
  ([emissao-nfse.md](../operacao/emissao-nfse.md#o-que-já-existe-na-main)).

Cada troca acrescenta uma linha a `issuanceGateEvents` (versão, tipo, estado,
bloqueio, a pessoa do console com a versão e o SHA-256 dos termos, ou o
operador do workflow com run e tentativa, chaves revogadas, motivo,
`buildSha`, URL do deployment e hora), regrava `issuanceGates` com o id desse
evento e grava `issuance.fiscal_released`, `issuance.fiscal_withdrawn` ou
`issuance.fiscal_unblocked` na auditoria operacional, tudo na mesma transação.
O estado e a auditoria, que o cliente vê, levam `member:<id>` ou o ator
genérico `operator:freecorps`; os logins da equipe ficam só no histórico. A
versão sai do maior número entre o último evento e o estado, mais um. O
histórico só recebe acréscimos
([Retenção](#documento-emitido-artefatos-uso-e-auditoria)).
A única linha de `issuanceGates` sem evento, fora as do deployment aposentado,
vem da prova local `testing/usageProof:offerProduction`: só no perfil local,
para a empresa de demonstração da jornada de uso, retirada e sem produção,
com ator `native-proof`; o produto nunca grava esse estado, porque a
liberação recusa empresa de demonstração (`ISSUANCE_DEMONSTRATION_DENIED`).
Localmente a chave de emissão nunca está ligada, então essa empresa lê como
cortada (`cut`): não emite, não cancela nem consulta.
`issuanceFiscal.status` mostra a qualquer membro com acesso à empresa a
disponibilidade, o estado, o bloqueio, o que falta para liberar e o aceite
dos termos; o nome de quem aceitou só para proprietários e administradores.

Emitir e cancelar em `production` conferem, nesta ordem: o acesso do chamador
(organização, projeto, empresa, concessão, escopo e ambiente, em
`issuanceAccess`), que só serve `production` à empresa liberada ao menos uma
vez; a base do deployment (`NOT_FOUND` fora do site); e o estado da
liberação (`ISSUANCE_PRODUCTION_DISABLED`). Emitir confere ainda o marcador do
simulador na descrição e o canal; cancelar, o marcador no motivo. Tudo
acontece antes de reservar número. Quem não tem acesso recebe a mesma
resposta (`NOT_FOUND`, `SCOPE_DENIED` etc.) com a liberação valendo, retirada
ou cortada; `ISSUANCE_PRODUCTION_DISABLED` só chega a quem poderia emitir ou
cancelar na empresa. Antes da primeira liberação, `production` não existe
para a emissão da empresa, e toda chave recebe `NOT_FOUND`.

Criar ou reativar uma conexão Stripe em `production` exige a liberação
valendo (`ISSUANCE_PRODUCTION_DISABLED`): ligada com a liberação retirada ou
bloqueada, ela começaria a emitir na liberação seguinte. Reativar é salvar
com `active: true` uma conexão desativada ou parada por concessão revogada ou
projeto desativado; salvar uma que segue ligada é edição e não confere a
liberação.

## Acesso e escopos

Todas as entradas conferem o acesso do chamador no servidor; organização,
projeto e empresa são seletores. `documents:issue` autoriza emitir e
`documents:cancel`, cancelar; ler uma emissão (consulta, lista, XML) aceita
qualquer um dos dois. A regra está em `issuanceAccess` (`lib/issuanceCore.ts`):

- **Chave de API** (`keyAccess`): chave vigente do projeto, com o escopo, no
  ambiente pedido, com a empresa entre as suas e a época da concessão em dia; a
  concessão ativa do projeto para a empresa precisa incluir o escopo e o
  ambiente. `operations.reserve` confere a chave de novo e a grava como origem
  da operação, revalidada a cada tentativa.
- **Membro** (`memberAccess`, [ADR 0005](../adr/0005-console-sem-projeto.md)):
  sem projeto nem concessão; exige acesso à empresa. Ler aceita `owner`,
  `admin`, `operator` e `viewer`; pedir e cancelar exigem `owner`, `admin` ou
  `operator`. `developer` não usa a emissão pelo console. O pedido de uma
  pessoa pertence ao projeto do console da organização, e a chave de
  idempotência fica no namespace dele.
- **Conexão Stripe** (`connectionAccess`,
  [ADR 0006](../adr/0006-conexao-stripe.md)): pede emissão e cancelamento,
  nunca lê, para o próprio projeto, empresa e ambiente, sob a concessão ativa
  do projeto com o escopo e com as épocas gravadas ao salvar a conexão.
  `operations.reserve` a grava como origem (`sourceStripeConnectionId`), e o
  executor revalida a conexão a cada tentativa. O fluxo está em
  [STRIPE.md](STRIPE.md).

`documents:import` não autoriza emissão. Só owner/admin concedem os escopos
novos ([PROJECTS.md](PROJECTS.md#emissão-nfs-e)).

As operações `documents.issue` e `documents.cancel` são conferidas pelo escopo
que vem do nome da tarefa (`documents:issue` ou `documents:cancel`, em
`requiredScope` de `lib/operationAccess.ts`), nunca pelo `task.scope` gravado.
Isso vale para `/v1/operations/{id}` (consulta, pausa e retentativa) e para a
revalidação do executor a cada tentativa. Antes da #206 o console gravava
`documents:import` nessas operações. Não há migração automática: um projeto
cuja concessão tem só `documents:import` precisa receber `documents:issue` e
`documents:cancel` para que suas chaves continuem emitindo e vendo as emissões
e operações feitas antes da #206; no console, pessoas com acesso à empresa as
veem sem concessão. Uma operação antiga ainda
na fila de um projeto sem o escopo para com `ACCESS_REVOKED` antes de
transmitir. A conferência se repete na transação que marca o envio
(`markSubmitted` e `markCancelSubmitted` em `issuanceProcessing.ts`): chave
revogada, concessão retirada, membro rebaixado ou A1 inutilizável depois da
preparação pausam a operação com `ACCESS_REVOKED`, sem marcar nem transmitir,
mesmo com o certificado já aberto pela tentativa; sem envio anterior, ela não
fica incerta. Editar os escopos da concessão não muda a época dela, então a
retentativa manual retoma a mesma operação depois da concessão.

## API REST

Rotas em `platform/convex/issuanceRest.ts`, contrato em
`packages/contracts/src/external.ts` ([referência gerada](../v1.0/API-REFERENCE.md)).
Headers `Authorization: Bearer fnfe_…` e `X-Environment` como nas demais rotas;
a admissão REST (60 chamadas por chave e 120 por organização por minuto) e a
telemetria por requisição valem aqui. O pedido aceito ainda passa pelo plano
ativo e pela taxa de operações de `operations.reserve`.

| Operação                                                          | Escopo                                  | Resposta                                                     |
| ----------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------ |
| `POST /v1/issuances` (`Idempotency-Key` obrigatório)              | `documents:issue`                       | `202` `{ reused, issuance }`, `Location: /v1/issuances/{id}` |
| `GET /v1/issuances?companyId=&state=&limit=&cursor=`              | `documents:issue` ou `documents:cancel` | `{ page, nextCursor }`, mais nova primeiro, até 50           |
| `GET /v1/issuances/{id}?companyId=`                               | `documents:issue` ou `documents:cancel` | `Issuance`                                                   |
| `POST /v1/issuances/{id}/cancellation` (`Idempotency-Key` obrig.) | `documents:cancel`                      | `202` `{ reused, issuance }`                                 |
| `GET /v1/issuances/{id}/artifacts/{artifactId}?companyId=`        | `documents:issue` ou `documents:cancel` | XML ou PDF do DANFSe preservado, `application/octet-stream`  |
| `GET /v1/issuance-readiness?companyId=`                           | `documents:issue`                       | [prontidão](#prontidão-da-emissão) e atividades do perfil    |

O corpo de `POST /v1/issuances` é `companyId` mais o
[`IssuanceInput`](#issuanceinput); o de cancelamento é
`{ companyId, reasonCode, reason }`. `issuerEmail` é opcional quando o perfil
NFS-e tem o e-mail do prestador. Valor (até 2 casas) e alíquota (até 4 casas,
a 3ª e a 4ª só zero) são texto decimal; um número JSON ou uma escala maior é recusado na borda com
`INVALID_REQUEST`, nunca arredondado. A borda confere tipos, escalas e
tamanhos; as regras fiscais respondem com o código específico da tabela de
[erros](#códigos-de-erro) e, quando há, `error.field` com o caminho do campo.
`NFSE_ROUTE_PROFILE_INCOMPLETE` traz `error.missing` com os campos do perfil que
faltam para o canal ou para o [grupo IBSCBS](#grupo-ibscbs) (por exemplo
`cTribMun`, `ibsCbs`).

`202` quer dizer **aceito**, não autorizado: a resposta reflete o estado
persistido, em geral `processing`. Acompanhe `state` pela consulta, pelos
webhooks ou por `GET /v1/operations/{operationId}`. A mesma chave de
idempotência com o mesmo pedido devolve a emissão original (`reused: true`),
sem reservar outro número; com outro pedido, `409 IDEMPOTENCY_CONFLICT`. No
cancelamento, um pedido em andamento ou já registrado também volta como
`reused`.

O DTO público é o [`IssuanceView`](#issuanceview) sem `organizationId` e sem
`documentId` (o documento emitido ainda não está em `documents/1`). A lista
filtra por `state` dentro da leitura limitada, então uma página pode vir com
menos itens e ainda ter cursor; o cursor é ligado ao escopo e ao filtro. O
download aceita os ids de `issuance.artifacts`: confere acesso, a emissão no
escopo da chave e o artefato daquela emissão, e confere de novo depois de ler
os bytes. Outra emissão, empresa, projeto ou organização responde `404`.

Depois da reativação de uma organização do arquivo econômico, a consulta, o
cancelamento e o download aceitam o ID anterior da emissão e do artefato e
respondem a emissão atual; ela e seus artefatos trazem `originalId`, o
primeiro ID ([SDK.md](../v1.0/SDK.md#ids-depois-da-reativação)). O
cancelamento compara a chave de idempotência pelo ID como foi enviado.

No SDK, as operações são `client.issuances.create`, `list`, `get`,
`getReadiness` e `cancel` (ou `createIssuance`, `listIssuances`, `getIssuance`,
`getIssuanceReadiness` e `cancelIssuance` por `client.call`; `getReadiness`
está no SDK 0.4.0, ainda não publicado), e
`client.issuances.downloadArtifact` para o XML e o PDF do DANFSe (`danfse`, `filename="danfse.pdf"`) ([SDK.md](../v1.0/SDK.md#emissão-nfs-e-em-sandbox),
[exemplo](../../examples/nfse-issuance.ts)).

### Prontidão da emissão

`GET /v1/issuance-readiness?companyId=` diz ao sistema integrador, antes do
pedido, se a empresa pode emitir no ambiente da chave e com quais atividades.
O acesso é o do `POST /v1/issuances`: `documents:issue` na chave e na
concessão do projeto, a empresa na chave e o `X-Environment` da chave. Quem
não tem acesso recebe a mesma recusa do pedido, e `production` de empresa
nunca liberada responde `404` como ele.

| Campo            | O que diz                                                                                                                                                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transport`      | `simulated`, `producao-restrita` ou `producao`, o transporte que o pedido usaria                                                                                                  |
| `fiscalValidity` | `true` só com `producao`; no sandbox a nota é simulada ou vai à homologação do fisco, sem validade fiscal                                                                         |
| `ready`          | `true` quando nenhuma verificação que não depende do pedido o recusaria                                                                                                           |
| `blockers`       | `{ code, cause, message }` na ordem em que o pedido recusa; `code` é o erro público que o `POST` responderia                                                                      |
| `profile`        | `null` sem perfil; senão `version`, `issuerEmailRequired`, `issRate` (`always` ou `when-withheld`), `invoiceDate` (`required-on-export` ou `not-allowed`) e `activities` (até 50) |

Cada atividade traz `code` (o `activityCode` do pedido), `label`, `cnae`,
`lc116Item`, `cTribNac`, `nbs` e `description`. Nada do cofre, do
certificado, do CNPJ ou da classificação IBS/CBS sai nessa leitura.
`invoiceDate` sai da regra de câmbio do perfil (`invoiceDateRule`): com a
PTAX da data da fatura, a exportação em moeda estrangeira exige
`invoiceDate`; com a da emissão, o pedido que a envia é recusado.

| `cause`                       | `code`                          | Quando                                                                                                                                                                                            |
| ----------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PRODUCTION_NOT_RELEASED`     | `ISSUANCE_PRODUCTION_DISABLED`  | `production` com a liberação retirada pela empresa                                                                                                                                                |
| `PRODUCTION_BLOCKED`          | `ISSUANCE_PRODUCTION_DISABLED`  | `production` bloqueada pela Freecorps                                                                                                                                                             |
| `FISCAL_ISSUANCE_DISABLED`    | `ISSUANCE_PRODUCTION_DISABLED`  | `production` com a [chave geral](#chave-geral-do-site) desligada                                                                                                                                  |
| `PLAN_REQUIRED`               | `SCOPE_DENIED`                  | Política de capacidade ligada e organização sem plano (ADR 0012); pela REST, a chamada inteira já é recusada com `SCOPE_DENIED` e a causa não chega                                               |
| `PLAN_INACTIVE`               | `SCOPE_DENIED`                  | Plano fora da vigência, em qualquer ambiente                                                                                                                                                      |
| `CAPACITY_INVENTORY_REQUIRED` | `SCOPE_DENIED`                  | Política de capacidade ligada e inventário da organização pendente                                                                                                                                |
| `PLAN_WITHOUT_PRODUCTION`     | `SCOPE_DENIED`                  | `production` no plano Sandbox (#708)                                                                                                                                                              |
| `DEMONSTRATION_COMPANY`       | `ISSUANCE_DEMONSTRATION_DENIED` | Empresa de demonstração                                                                                                                                                                           |
| `PROFILE_MISSING`             | `NFSE_PROFILE_REQUIRED`         | Empresa sem perfil NFS-e                                                                                                                                                                          |
| `MUNICIPALITY_NOT_ADHERENT`   | `NFSE_ROUTE_UNSUPPORTED`        | Não optante do Simples cujas atividades vão todas à Sefin Nacional hoje e cujo município, na leitura do ADN das últimas 24 horas, não aderiu ao Emissor Nacional ([adesão](#adesão-do-município)) |
| `CERTIFICATE_MISSING`         | `CERTIFICATE_UNAVAILABLE`       | Transporte real sem A1 ativo da empresa                                                                                                                                                           |
| `CERTIFICATE_EXPIRED`         | `CERTIFICATE_UNAVAILABLE`       | Transporte real com o A1 ativo vencido no instante da leitura                                                                                                                                     |
| `CERTIFICATE_UNUSABLE`        | `CERTIFICATE_UNAVAILABLE`       | Transporte real com o A1 revogado, sem envelope no cofre ou que ainda não começou a valer; vencido e também assim, continua aqui                                                                  |
| `TERMS_OF_USE_REQUIRED`       | `SCOPE_DENIED`                  | Versão dos termos de uso em vigor sem o aceite da organização                                                                                                                                     |

`code` é o código público: o `POST` responde `SCOPE_DENIED` às recusas de
plano, inventário e termos, e a `cause` distingue. Os motivos saem dos mesmos
predicados que o pedido chama (`productionRequestRefusal`, `issuerRefusals`
e `issuanceCertificate` em `platform/convex/lib/issuanceCore.ts`,
`municipalAdhesionRefusal` em `municipalAdhesion.ts`,
`capacityAdmission` em `capacityCore.ts`, `productionPlanMissing` e
`activePlanRefusal` em `usageCore.ts` e `termsOfUseRefusal` em
`termsOfUse.ts`), e `issuanceReadiness.test.ts` confere, estado a estado, que
o primeiro motivo é o código que o `POST` responde. Sem plano sob a política
de capacidade, ou com a organização arquivada, a própria leitura é recusada,
como toda chamada REST da organização.

`ready: true` não garante o aceite: atividade, rota e canal (inclusive
Campinas em `production`), grupo IBSCBS, e-mail, datas, valores e a conferência da alíquota e do
`cTribMun` com os parâmetros municipais (#815, que usa a atividade, a
competência e o `issRate` do pedido) dependem do pedido, e o estoque de capacidade, as cotas do plano e a taxa de operações
dependem do volume e do instante; só o `POST` confere. A adesão do município
só aparece quando todas as atividades do perfil vão à Sefin Nacional na data
de hoje (em Campinas a rota depende do subitem); sem leitura recente do ADN,
a leitura não diz nada, a consulta ao ADN é agendada pelo pedido e a Sefin
decide. A recusa do não optante de [São Paulo](#são-paulo-capital) é da rota,
então só o `POST` a responde. A numeração não aparece como motivo porque a série é obrigatória no
perfil.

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
que pediu a emissão, na mesma empresa e ambiente, recebem. O envelope tem
`resource: { type: "issuance", id, version }`, com a `version` da emissão, e
nenhum XML, tomador, motivo ou segredo. Veja [WEBHOOKS.md](WEBHOOKS.md).

## API interna

| Função                                | Tipo             | Argumentos                                                                                                                                                                      | Retorno                                                    |
| ------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `internal.issuance.request`           | internalMutation | `organizationId`, `projectId`, `companyId`, `environment`, `keyHash?`, `idempotencyKey`, `input` (`IssuanceInput`)                                                              | `{ reused, issuance: IssuanceView }`                       |
| `internal.issuance.cancel`            | internalMutation | escopo, `keyHash?`, `idempotencyKey`, `issuanceId`, `reasonCode` (`"1"` erro na emissão, `"2"` serviço não prestado, `"9"` outros), `reason` (15 a 255)                         | `{ reused, issuance: IssuanceView }`                       |
| `internal.issuance.get`               | internalQuery    | escopo, `keyHash?`, `issuanceId`                                                                                                                                                | `IssuanceView`                                             |
| `internal.issuance.list`              | internalQuery    | escopo, `keyHash?`, `paginationOpts`                                                                                                                                            | página de `IssuanceView`, mais nova primeiro               |
| `internal.issuanceProbe.verify`       | internalAction   | `organizationId`, `companyId`, `operator`, `reason`, `environment?` (`producao-restrita`, padrão, ou `producao`), `municipalityCode?` (padrão `3509502`), `productionAdhesion?` | ver [Verificação](#verificação-de-mtls-e-adesão)           |
| `internal.issuanceProbe.verifyIssued` | internalAction   | `organizationId`, `companyId`, `issuanceId`, `operator`, `reason`                                                                                                               | ver [Verificação da nota](#verificação-da-nota-autorizada) |

Os mesmos fluxos estão exportados como helpers para uma mutation pública ou
HTTP action reaproveitar a transação: `requestIssuance(ctx, scope, key, input, keyHash?)`
e `requestCancellation(ctx, scope, key, { issuanceId, reasonCode, reason }, keyHash?)`;
a lista REST usa `listIssuancePage`. Com `keyHash`, a chave é conferida e
repassada a `operations.reserve`; sem ele, a sessão do membro.
Validators: `issuanceInput`, `issuanceView`, `cancelReason` em
`lib/issuanceValues.ts`. A chave de idempotência segue `operations.reserve`
(ASCII imprimível, até 128 caracteres) e vale por projeto e por tarefa.

### `IssuanceInput`

| Campo          | Regra                                                                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activityCode` | `code` de uma atividade do [perfil NFS-e](COMPANIES.md) vigente (sem diferenciar caixa)                                                                                                                                                           |
| `competence`   | `AAAA-MM`. Não pode ser posterior ao mês da emissão. `dCompet` é o último dia do mês ou a data de emissão, o que vier antes (E0015)                                                                                                               |
| `issueDate?`   | `AAAA-MM-DD` em Brasília; padrão hoje. Não pode ser futura. É a data de referência da PTAX, salvo quando a [regra de câmbio](#regra-de-câmbio) usa a da fatura. Data passada usa `T12:00:00-03:00` em `dhEmi`                                     |
| `invoiceDate?` | `AAAA-MM-DD`, data da fatura da exportação; não pode ser futura. Exigida quando a [regra de câmbio](#regra-de-câmbio) usa a data da fatura (`ISSUANCE_INVOICE_DATE_REQUIRED`) e recusada nos demais pedidos (`ISSUANCE_INVOICE_DATE_NOT_ALLOWED`) |
| `issuerEmail?` | E-mail do prestador na DPS (`prest/email`). Opcional se o perfil tem e-mail, que então é usado; o do pedido prevalece                                                                                                                             |
| `market`       | `domestic` ou `export`                                                                                                                                                                                                                            |
| `taker`        | `national` (CPF/CNPJ com dígitos válidos, IBGE, CEP, logradouro, número, complemento opcional, bairro) ou `foreign` (`nif` ou `nifAbsence` 1/2, país ISO2 diferente de BR e o endereço completo, abaixo)                                          |
| `description`  | 1 a 2000 caracteres, sem caracteres de controle                                                                                                                                                                                                   |
| `amount`       | `{ currency, value }`, valor positivo em texto com até 2 casas. `BRL` no mercado interno; `USD`, `CAD`, `EUR` ou `GBP` na exportação                                                                                                              |
| `issRate?`     | Alíquota de ISS da competência em %, texto, maior que 0 e até 5. Até 4 casas, a 3ª e a 4ª só zero: a DPS leva 2 (`TSDec1V2`) e o valor nunca é arredondado                                                                                        |
| `issWithheld`  | ISS retido pelo tomador (`tpRetISSQN` 2). Exige tomador com CNPJ                                                                                                                                                                                  |

O `taker.document` nacional aceita máscara (pontos, barra, hífen e espaços),
mas a API pública é estrita quanto à caixa: as letras do CNPJ alfanumérico vão
em maiúsculas, e `12.abc.345/01de-35` responde `ISSUANCE_TAKER_DOCUMENT_INVALID`.
O pedido de uma integração é dado de máquina, e a forma canônica é uma só. As
entradas em que uma pessoa ou o Stripe escrevem o documento, o formulário do
console e a emissão automática do [Stripe](STRIPE.md), passam as letras para
maiúsculas antes de montar o pedido (`takerDocumentOf`, em
`platform/convex/lib/nfseProfileRules.ts`); a validação do servidor é a mesma.

O tomador no exterior tem todo o endereço obrigatório, porque o XSD da DPS
exige `endExt` completo e o fim de `TCEndereco` (`xLgr`, `nro`, `xBairro`) também
fora do país. Vazio ou longo demais responde `ISSUANCE_FIELD_INVALID` com
`field` no campo; sem a chave no JSON, a borda REST responde `INVALID_REQUEST`.

| Campo de `taker.address` | DPS           | Tamanho |
| ------------------------ | ------------- | ------- |
| `country`                | `cPais`       | 2       |
| `city`                   | `xCidade`     | 60      |
| `postalCode`             | `cEndPost`    | 11      |
| `state`                  | `xEstProvReg` | 60      |
| `street`                 | `xLgr`        | 255     |
| `number`                 | `nro`         | 60      |
| `complement` (opcional)  | `xCpl`        | 156     |
| `district`               | `xBairro`     | 60      |

Sem bairro no endereço do exterior, informe a região, o distrito ou `N/A`: o
tipo do XSD (`TSBairro`) aceita qualquer texto de 1 a 60 caracteres, sem
espaço nas pontas.

O complemento (`taker.address.complement`) é opcional nos dois mercados e vai
em `xCpl`, entre `nro` e `xBairro` (#473). De 157 a 320 caracteres responde
`ISSUANCE_FIELD_INVALID` com `field` `taker.address.complement`, antes de
reservar número; acima de 320, a borda REST responde `INVALID_REQUEST`, como
nos demais campos de texto, cujo limite na borda é folgado. Em branco, conta
como ausente. Sem ele, o pedido normalizado,
a comparação da chave de idempotência e a DPS ficam como antes do campo.

No mercado interno, somente no destino `sefin-nacional`, a Sefin
Nacional recusa alíquota (E0604) e retenção
(E0588) com regime especial (`regEspTrib` diferente de zero). Nesse caso,
omita `issRate` e envie `issWithheld: false`. A prontidão de um perfil
com destino Sefin indica `when-withheld`, mas o regime não permite reter.

No [canal de Campinas](#canal-de-campinas) (`campinas-adn`, IMA), inclusive
com regime especial, e na Sefin sem regime especial, o não optante
(`opSimpNac` 1) informa a alíquota. O optante do Simples sem retenção não
informa (E0625). A retenção exige alíquota.
Exportação não tem ISS (`tribISSQN` 3, LC 116/2003, art. 2º, I),
nem alíquota, nem retenção. O ISS da DPS (`vTotTribMun`) é valor × alíquota,
exato, arredondado em 2 casas half-up. Nenhum valor passa por ponto flutuante.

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
exportação traz `invoiceDate` (não futura); sem ela, o pedido é recusado com
`ISSUANCE_INVOICE_DATE_REQUIRED` antes de reservar número. Fora dessa regra,
`invoiceDate` é recusada com `ISSUANCE_INVOICE_DATE_NOT_ALLOWED`: no mercado
interno já na normalização, e na exportação pela data da emissão ao conferir
o perfil. A data da fatura só não pode ser futura: pode ser anterior ou
posterior à `issueDate`, porque a issue #381 pede só essa restrição e a
prática do contador não define outra.

Na aceitação, `buildSnapshot` congela a regra em `snapshot.exchangeRule`, com
as três escolhas, e a data da fatura em `snapshot.invoiceDate`; a tentativa
converte pela regra e pela data congeladas (`ptaxReferenceDate`, em
`lib/issuanceExchange.ts`), e mudar o perfil depois não altera a emissão. Um
snapshot congelado antes da #369 não tem `exchangeRule`, e um de antes da #381
não tem `reference`: os dois convertem pela regra de então, a data da emissão
(`exchangeRuleOf`), e o reenvio monta a mesma DPS. Serviço em reais não tem
regra.

O detalhe do console e a REST (desde o contrato 9.0.0) mostram a regra
congelada (`exchangeRule`) e a data da fatura (`invoiceDate`). Na REST os dois
campos só aparecem onde se aplicam, como `originalId`: a regra, em moeda
estrangeira; a data, quando a regra a usa. Assim uma emissão em reais continua
legível pelo SDK 0.2.0, cujos objetos de resposta são estritos; `exchange.rate` e `exchange.quoteDate` trazem a taxa e o boletim
usados. A [emissão automática do Stripe](STRIPE.md#data-da-fatura) manda a data
da fatura só quando a regra a usa.

A Freecorps emitiu com o contador pela PTAX de compra do dia útil anterior à
data da fatura, com o valor em reais truncado
([comparação](../v1.0/evidence/6/2026-12-08/README.md#o-que-diverge)). A
prática não cita a norma; por isso a escolha é configurável e o padrão não
mudou. O [ADR 0004](../adr/0004-motor-de-emissao-nfse.md) fixou a conversão
pela PTAX de venda; ela segue como padrão, e a de compra é uma escolha da
empresa, não uma revisão da decisão. Do mesmo modo, a data da emissão segue
como referência padrão, e a da fatura é uma escolha da empresa (#381).

### `IssuanceView`

`id`, `originalId` (só numa emissão que voltou do arquivo econômico), escopo,
`operationId`, `operationState` (estado da operação de emissão),
`state`, `transport`, `target` (`sefin-nacional` ou `campinas-adn`), `series`, `number`, `dpsId`,
`issueDate`, `competence`, `market`, `amount` (como pedido), `serviceBrl`,
`exchangeRule` (`quote`, `rounding` e `reference`, a
[regra de câmbio](#regra-de-câmbio) congelada no aceite; `null` em reais),
`invoiceDate` (a data da fatura congelada quando a regra a usa; senão `null`),
`exchange` (`currency`, `amount`, `rate`, `quoteDate`, `brlAmount`, `source`,
`frozenAt`), `accessKey`, `nfseNumber`, `documentId`, `code`, `rejections`
(`{ code, message }`, até 20), `artifacts` (`dps`, `nfse`, `danfse`,
`cancel-request`, `cancel-event`, com `sha256`, `size`, `signed`), `cancellation` (estado,
`sequence`, ordem do pedido na nota, motivo, código, rejeições, `alreadyRegistered`),
`version`, `createdAt`, `updatedAt`.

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
  `issuances` é o livro do número: cada número reservado pertence a uma emissão
  e registra o que aconteceu com ele (`authorized`, `rejected`, `cancelled`).
- **Política de rejeição.** Número rejeitado nunca volta ao estoque: a lacuna
  fica, como o padrão nacional aceita (ADR 0004, §7). Uma nova tentativa é um
  novo pedido, com nova chave de idempotência e novo número.
- **Série por canal.** A Sefin Nacional usa `dpsSeries` do perfil; Campinas usa
  `campinasDpsSeries` ou, sem ela, `dpsSeries` se estiver entre 10001 e 49999.
  A numeração é por empresa, ambiente e série, então dois canais com a mesma
  série nunca repetem número.
- **Número inicial.** Se a empresa já emitiu DPS com a série fora daqui, o Id
  coincidiria e a reconciliação acharia a nota alheia. Owner ou admin define
  o primeiro número da série no ambiente (`nfseProfiles.setDpsStart`, em
  [COMPANIES.md](COMPANIES.md#número-inicial-da-dps)) antes da primeira
  emissão; a primeira reserva trava a configuração (`DPS_START_LOCKED`). A
  plataforma não consulta o fisco para descobrir o último número usado: o
  número informado é responsabilidade de quem configura.
- **Snapshot.** Na aceitação, o pedido normalizado, o perfil vigente (versão,
  município, regime, série, atividade), a rota (`ruleId`, fonte), a decisão
  sobre o grupo `IBSCBS` (`ibsCbsGroup`, veja [Grupo IBSCBS](#grupo-ibscbs)),
  a leitura dos parâmetros municipais usada (`municipalParameters`: mundo,
  código, situação, data da leitura, SHA-256 e alíquota vigente, só quando
  havia leitura), o transporte, `dhEmi`, `dCompet`, número e `dpsId` são congelados em
  `issuances.snapshot` (JSON com SHA-256). Mudar o perfil depois não altera a
  emissão; repetir o pedido com a mesma chave devolve a emissão original sem
  consultar o perfil.
- **PTAX.** Para moeda estrangeira, a primeira tentativa busca a PTAX do dia
  útil anterior à data de referência (`issueDate` ou `invoiceDate`), na cotação
  da [regra de câmbio](#regra-de-câmbio) congelada no snapshot (boletim de fechamento, recuo de até 10 dias, taxa em
  6 casas), e a congela em `issuances.exchange` antes de montar a DPS. No
  sandbox simulado, a cotação é fixa por moeda e por lado (venda ou compra) e
  o dia útil anterior pula sábado e domingo. Sem cotação, a tentativa é
  transitória (`PTAX_UNAVAILABLE`) e nenhuma DPS é montada.
- **Rota.** `resolveRoute` com município do perfil, regime (Simples ou não),
  subitem da atividade e data da emissão, antes de reservar número. Sem canal
  suportado: `NFSE_ROUTE_UNSUPPORTED` (com `reason` `ROUTE_ABRASF`,
  `ROUTE_MUNICIPAL_ISSUER` ou `ROUTE_NO_RULE` e a mensagem da regra).
- **Adesão do município.** Não optante do Simples com rota para a Sefin
  Nacional cujo município, na leitura do ADN das últimas 24 horas, não aderiu
  ao Emissor Nacional: `NFSE_ROUTE_UNSUPPORTED` com `reason`
  `ROUTE_NO_ADHESION`, também antes de reservar número (veja
  [Adesão do município](#adesão-do-município)).
- **Parâmetros municipais.** A [conferência](#conferência-pelos-parâmetros-municipais)
  da alíquota e do `cTribMun` contra a leitura guardada, também antes de
  reservar número; sem leitura, nada muda.
- **IBS/CBS.** `ibsCbsRequirement` com regime, subitem e `dCompet`, também
  antes de reservar número. Exportação com o grupo obrigatório:
  `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`; grupo obrigatório sem a classificação
  da atividade: `NFSE_ROUTE_PROFILE_INCOMPLETE` com `missing: ["ibsCbs"]`.

## Adesão do município

Desde 01/01/2026 o município escolhe entre autorizar a emissão no ambiente
nacional e manter emissor próprio, só compartilhando as notas com o ADN. A
rota (`resolveRoute`) manda todo município sem regra própria à Sefin Nacional, e a Sefin rejeita a DPS do município sem adesão (E0039, ADR
0004). O optante do Simples emite pelo Emissor Nacional desde 01/11/2026
(Resolução CGSN 191/2026); o não optante continua no emissor do município que
não aderiu, que a plataforma não opera (#814).

A plataforma guarda em `municipalAdhesions`, por mundo fiscal (`producao` ou
`producao-restrita`) e município, o `aderenteEmissorNacional` e o
`aderenteAmbienteNacional` da última resposta do ADN que trouxe o flag, a data
dessa leitura (`readAt`) e o desfecho da última tentativa (`attemptedAt`,
`outcome`). São parâmetros públicos do município, sem organização: a leitura
usa o A1 da empresa que a disparou, mas a resposta vale para todos.

Na aceitação, depois da rota e antes do número
(`requireMunicipalAdhesion` em `lib/municipalAdhesion.ts`):

| Situação                                                 | Resultado                                                                                                |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Rota fora da Sefin Nacional, ou prestador do Simples     | A adesão não é consultada                                                                                |
| Leitura de até 24 horas com `aderenteEmissorNacional: 0` | `NFSE_ROUTE_UNSUPPORTED`, `reason` `ROUTE_NO_ADHESION`, com município e data da leitura na mensagem      |
| Leitura de até 24 horas com `aderenteEmissorNacional: 1` | Segue                                                                                                    |
| Sem leitura, leitura mais velha ou ADN sem resposta      | Segue: a plataforma não supõe nada e a resposta da Sefin decide; com transporte real, agenda uma leitura |

O mundo da leitura é o do transporte: `producao-restrita` para a produção
restrita e `producao` para a produção e para o simulador, que imita a
produção. O simulador nunca lê o ADN; usa a leitura de produção que outra
empresa ou o probe deixaram no deployment.

A leitura automática (`municipalAdhesionRead.read`) é um `GET
/parametrizacao/{IBGE}/convenio` com o A1 da empresa, só para o host fixo no
código (`ADHESION_HOSTS`: `adn.nfse.gov.br` ou
`adn.producaorestrita.nfse.gov.br`, `allowedOrigins` sem redirects). Nada é
assinado nem enviado ao fisco. Ela é agendada pela aceitação sem leitura
recente e pelo salvamento do perfil NFS-e (salvar de novo, mesmo sem
mudança, pede outra leitura), e `municipalAdhesion.authorizeRead` decide na
própria transação se roda: a mesma política do transporte do ambiente
(produção só para a empresa com a emissão liberada no site, produção restrita
só para a empresa da lista, nunca o simulador), A1 ativo e utilizável e no
máximo uma tentativa por hora por mundo e município. Uma falha só grava o
desfecho: a leitura boa anterior continua, e nada repete a tentativa antes da
próxima aceitação ou do próximo salvamento. O uso do A1 entra em
`certificateAudit` como `nfse-adhesion` (produção restrita) ou
`nfse-adhesion-production`, com o ator `system`; uma leitura que a política
pula não abre o A1 nem deixa auditoria. O resultado `success` diz que o ADN
respondeu, qualquer que seja o status HTTP (um 403 que recusa o certificado
também); o status fica em `outcome`.

A recusa não agenda leitura: a mutation que recusa desfaz tudo o que fez. Por
isso, depois de 24 horas sem leitura nova, a próxima aceitação do não optante
segue, a DPS vai à Sefin e a leitura é agendada; enquanto o município não
aderir, isso custa no máximo um número por dia e por mundo, o mesmo que a
rejeição custava antes. No sentido inverso, um município que aderiu continua
recusado até a leitura vencer, ou até alguém salvar o perfil NFS-e de novo.

O [probe do operador](#verificação-de-mtls-e-adesão) grava do mesmo jeito o
que leu no ADN restrito e no de produção.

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
mesma classificação da medição. Para atualizar, baixe a planilha como descrito
abaixo, preserve o nome oficial com a data e rode na raiz, trocando a data
pela do arquivo novo:

```sh
bun scripts/fiscal/municipal-coverage.ts --sheet "$TEMP/municipios-aderentes-20261124.xlsx" --site
vp fmt apps/docs/app/lib/coverage.json
vp test run municipal-coverage municipalAdhesion
```

Revise e versione o JSON na PR. O modo `--site` usa apenas IBGE e planilha,
recusa o arquivo de empresas e exige uma linha por município. Confira grafias
novas antes de ajustar os apelidos. O resultado é uma previsão, sem consulta
ao ADN pelo visitante. A [medição de demanda da #817](https://github.com/freecorps/freecorpsNFE/issues/817)
fica separada da base pública. Em Campinas, a regra própria leva o Simples
à Sefin desde 01/11/2026. Para não optantes, o alvo é `campinas-adn`, que
a plataforma ainda recusa em produção (`PRODUCTION_TARGET`, ADR 0004).

A adesão de cada município também sai, para todos de uma vez, na planilha
oficial de [Monitoramento das Adesões à
NFS-e](https://www.gov.br/nfse/pt-br/municipios/monitoramento-adesoes)
(`municipios-aderentes-AAAAMMDD.xlsx`, aba `Plan1`). A planilha não traz código
IBGE: identifica o município por UF e nome, com os indicadores
`AderenteAmbienteNacional` e `AderenteEmissorNacional` (`Sim` ou `Não`). Para
saber quantas empresas cadastradas caem em município que a emissão não atende
por inteiro, o operador baixa a planilha (o link do arquivo na página, com
`/@@download/file` no fim; sem o sufixo, o portal devolve HTML) e a cruza com o
município das empresas (#817):

```sh
cd platform
export CONVEX_DEPLOY_KEY='prod:…'   # colar, sem gravar em arquivo
bunx convex run operatorSummary:companyMunicipalities > "$TEMP/empresas-municipios.json"
cd ..
bun scripts/fiscal/municipal-coverage.ts --sheet "$TEMP/municipios-aderentes.xlsx" --companies "$TEMP/empresas-municipios.json"
rm "$TEMP/empresas-municipios.json"
```

`operatorSummary:companyMunicipalities` conta as empresas declaradas (as de
demonstração ficam fora, só contadas) pelo município do perfil NFS-e, que é o
da emissão, ou, sem perfil, pela cidade e UF do endereço. Devolve só códigos,
cidades e contagens, sem organização, CNPJ ou linha de endereço, e lê no
máximo 4.000 empresas (`capped` diz se parou no limite). O script
(`scripts/lib/municipal-coverage.ts`) resolve planilha e endereços para IBGE
pela lista de municípios do IBGE (a mesma fonte das
[referências](REFERENCES.md)), sem acento, caixa ou pontuação, e pelos
apelidos de `NAME_ALIASES` para os 13 nomes que a planilha de 24/11/2026
escreve diferente do IBGE. A saída tem só códigos IBGE e contagens:

| Campo               | Conteúdo                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| `sheet.unmatched`   | Linhas da planilha (UF e nome do município) que não casaram com o IBGE; uma nova grafia vira apelido      |
| `municipalities`    | Municípios do IBGE por classe                                                                             |
| `sheet.rows`        | Linhas lidas da planilha                                                                                  |
| `companies`         | `read`, `capped` e `demonstration` da query; `unresolved`, endereços cuja cidade não casou                |
| `companies.byClass` | Empresas por classe                                                                                       |
| `priority`          | Municípios `simples-only` e `outside` com empresas, das mais às menos empresas, com quantas já têm perfil |

A classe prevê o desfecho da emissão pela rota, pela
[adesão](#adesão-do-município) e pelo fisco:

| Classe         | Município                                                                   | Emissão                                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `own-route`    | Com regra própria na rota (Campinas, ADR 0004)                              | Pelo alvo da regra                                                                                                                                              |
| `sefin`        | `AderenteEmissorNacional` `Sim`                                             | Todo regime pela Sefin Nacional                                                                                                                                 |
| `simples-only` | No Ambiente Nacional, `AderenteEmissorNacional` `Não`, ou São Paulo capital | Só o Simples Nacional; o não optante é recusado: `ROUTE_NO_ADHESION` com leitura do ADN de até 24 horas, senão a Sefin; em São Paulo, sempre pela regra da rota |
| `outside`      | `AderenteAmbienteNacional` `Não`, ou ausente da planilha                    | Nenhuma: a plataforma transmite e a Sefin recusa (E0039)                                                                                                        |

Na planilha de 24/11/2026, dos 5.571 municípios, 3.549 são `sefin`, 1.995
`simples-only` (com São Paulo, pela regra da rota), 26 `outside` e Campinas
`own-route`. Das 27 capitais, 16
aderiram ao Emissor Nacional, entre elas Brasília, São Paulo, Rio de Janeiro,
Belo Horizonte, Curitiba e Recife; Salvador, Fortaleza, Belém, Maceió, Aracaju, João Pessoa,
Teresina, Campo Grande, Macapá, Porto Velho e Palmas estão no Ambiente
Nacional sem o Emissor Nacional (`simples-only`). A planilha é um retrato do
dia; na aceitação vale a leitura do ADN.

## Grupo IBSCBS

O grupo `IBSCBS` da DPS 1.01 tem ocorrência 0-1 no leiaute. A obrigação de
informá-lo na NFS-e vem do
[Ato Conjunto RFB/CGIBS nº 4, de 30/07/2026](https://www.cgibs.gov.br/upload/arquivos/202607/31091735-20260730-16h30-ato-conjunto-rfb-cgibs-na-c2-ba-4-260731-090909.pdf),
art. 1º, III e § 1º, "em relação aos fatos geradores que vierem a ocorrer a
partir" de cada data, na redação do
[Ato Conjunto RFB/CGIBS nº 7, de 11/11/2026](https://cgibs.gov.br/upload/arquivos/202611/13061456-ato-conjunto-7-rfb-cgibs-alteracao-ato-4.pdf) (DOU de 13/11/2026). O Ato 7 adiou as alíneas "a" a "c" de
01/12/2026 para 01/03/2027 e as "e" a "h" para 01/01/2027, e dividiu o Simples
Nacional: 01/01/2027 nas alíneas "d" a "h", 01/03/2027 nas demais. A
[orientação da CGNFS-e de 07/08/2026](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-orienta-sobre-os-prazos-para%20destaque-de-ibs-cbs-nas-notas-fiscais-de-servico)
repete os prazos e diz que, até 31/12/2026, a ausência das informações de
IBS/CBS não gera rejeição no sistema nacional, mas deixa o documento em
desconformidade, sujeito às sanções do Ato. A plataforma trata a obrigação
como existente mesmo sem rejeição.

A regra é pura, em `packages/fiscal-nfse/src/ibsCbs.ts` (`IBSCBS_RULES`,
`ibsCbsRequirement`), no formato de `ROUTE_RULES`: a primeira regra que casa
regime e subitem dá o início da obrigação, com fonte.

| `ruleId`          | Regime                         | Subitem da LC 116        | Grupo obrigatório desde | Fonte (Ato Conjunto 4/2026, redação do 7/2026) |
| ----------------- | ------------------------------ | ------------------------ | ----------------------- | ---------------------------------------------- |
| `ato4-simples-ii` | Simples Nacional, MEI incluído | 1.03, 1.05, 1.09 e 16.01 | 01/03/2027              | art. 1º, § 1º, II, e III, "b" e "c"            |
| `ato4-simples`    | Simples Nacional, MEI incluído | todos os outros          | 01/01/2027              | art. 1º, § 1º, I                               |
| `ato4-iii-b`      | não optante                    | 1.03, 1.05 e 1.09        | 01/03/2027              | art. 1º, III, "b"                              |
| `ato4-iii-c`      | não optante                    | 16.01                    | 01/03/2027              | art. 1º, III, "c"                              |
| `ato4-iii-d`      | não optante                    | todos os outros          | 01/10/2026              | art. 1º, III, "d"                              |

Os ids são os da primeira versão da tabela, porque a emissão congela o
`ruleId`; a data e a fonte seguem a redação vigente. Uma emissão aceita entre
01/12/2026 e a publicação desta regra, de não optante nos subitens das alíneas
"b" e "c", congelou o grupo obrigatório e o levou; mandá-lo antes da obrigação
não é rejeitado.

- _Data de referência._ O Ato conta pelo fato gerador, e a DPS o declara em
  `dCompet`: a regra usa `dCompet` (o último dia da competência ou a data da
  emissão, a anterior das duas), não a data da emissão. Uma nota de setembro
  emitida em 01/10/2026 sai sem o grupo; uma de outubro, com ele. A rota
  continua pela data da emissão, como o guia de Campinas. A regra E0850 do
  Anexo I, sobre o grupo, também vale a partir de uma competência (#338).
- _Escolha conservadora._ As plataformas digitais e os serviços que elas
  intermedeiam (alínea "a", 01/03/2027) e os fornecimentos fora da lista da
  LC 116 (alíneas "e" a "h", 01/01/2027) não se reconhecem pelo subitem; a
  NFS-e daqui sempre tem um subitem da lista. Todo subitem fora das alíneas
  "b" e "c" segue a data mais cedo do regime: 01/10/2026 para o não optante e
  01/01/2027 para o Simples. Mandar o grupo
  antes da obrigação não é rejeitado (0-1 no leiaute); omiti-lo depois é
  desconformidade.
- _Perfil._ Com o grupo obrigatório, a atividade precisa da classificação
  IBS/CBS (`cIndOp`, CST e `cClassTrib`) em qualquer canal. Sem ela, o pedido
  é recusado antes de reservar número com `NFSE_ROUTE_PROFILE_INCOMPLETE` e
  `missing: ["ibsCbs"]`. O perfil continua salvando sem ela; a proteção é a
  aceitação da emissão.
- _Exportação._ Com o grupo obrigatório pelo Ato, o tomador no exterior não pode levar
  a classificação da atividade nacional: o `cIndOp` 100501 localiza a operação
  no endereço do tomador no País (Anexo VII), e o `cIndOp`, o CST e o
  `cClassTrib` da exportação imune ainda não têm fonte oficial (veja
  [Exportação e E0187](#canal-de-campinas) e a
  [#198](https://github.com/freecorps/freecorpsNFE-arquivo/issues/198)). O pedido é
  recusado antes de reservar número com `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`,
  em qualquer canal, inclusive o de Campinas. Esse é o código das funções
  internas (console e Stripe). A API REST responde `409 NFSE_ROUTE_UNSUPPORTED`
  com mensagem própria, como os outros motivos internos de rota: o enum público
  de erros não muda sem versão major do contrato. O optante do Simples exporta sem
  o grupo até 31/12/2026 nos subitens gerais e até 28/02/2027 nos subitens
  1.03, 1.05, 1.09 e 16.01, como a Freecorps (01.05) pela Sefin; a partir
  dessas datas, a exportação dele também é recusada até a classificação
  oficial existir. Em 08/12/2026, nem o Anexo VIII v1.02.00 nem a calculadora
  da RFB a traziam para o 01.05
  ([evidência](../v1.0/evidence/244/2026-12-08/README.md#classificação-ibscbs-da-exportação)).
  Em 12/12/2026, a página RTC do Portal NFS-e ainda listava o Anexo VIII
  v1.02.00, o Anexo VII v1.03.00 e o Anexo VI v1.04.02, os mesmos de 08/12
  ([evidência](../v1.0/evidence/244/2026-12-12/README.md)).
  A exportação do Simples pela IMA até 31/10/2026, que leva o grupo só pelo
  validador de Campinas, segue como antes.
- _Canal de Campinas._ O validador da IMA exige o grupo de todos, antes do Ato
  (L9999). Nesse canal ele vai sempre; quando é só pelo validador, o
  `ruleId` congelado é `campinas-ima`.
- _Snapshot._ A decisão fica em `ibsCbsGroup` (`required` e `ruleId`) e a DPS
  é montada por ela, não pelo destino. Uma emissão aceita antes desta regra
  não tem o campo e segue a regra da época, com o grupo só em Campinas: uma
  retentativa que ainda precise montar a DPS a monta como antes, e uma DPS já
  persistida nunca é remontada.
- _Conteúdo._ A plataforma modela só a classificação por atividade, sem
  cálculo nem valores de IBS/CBS, com `finNFSe` 0 e `indDest` 0. O leiaute
  segue o 1.01; a migração para a NT 009 é outro trabalho.

## Campos configuráveis da DPS

A DPS sai de `platform/convex/lib/issuanceDps.ts`. A #370 tornou parte dos
seus campos configurável, no perfil NFS-e (por atividade, quando o campo
depende do serviço) ou no pedido (só dado da nota, sem mudar a tributação), e
registra os demais em [Campos que seguem fixos](#campos-que-seguem-fixos),
com o motivo. O padrão de cada campo
continua o de antes, e o snapshot congelado no aceite guarda a atividade
inteira: uma emissão aceita antes de uma opção existir, ou antes de a empresa
marcá-la, monta a mesma DPS.

| Campo                                               | Onde se configura                                   | Padrão                        |
| --------------------------------------------------- | --------------------------------------------------- | ----------------------------- |
| `cTribMun` na Sefin Nacional                        | Atividade do perfil (`cTribMunAtSefin`)             | Só o canal de Campinas recebe |
| `xCpl` do tomador                                   | Pedido (`taker.address.complement`)                 | Ausente                       |
| Local da prestação no país do tomador               | Atividade do perfil (`cPaisPrestacaoFromTaker`)     | Município do prestador        |
| `cPaisResult` omitido                               | Atividade do perfil (`cPaisResultOmitted`)          | Enviado com o país do tomador |
| Tributos aproximados (`vTotTribFed`, `vTotTribEst`) | Atividade do perfil (`approxTaxRates`, percentuais) | 0.00                          |
| Grupo `comExt` (exportação)                         | Atividade do perfil (`comExt`)                      | `COM_EXT_DEFAULTS`            |
| `tribFed/piscofins`                                 | Atividade do perfil (`pisCofins`)                   | Sem `tribFed`                 |

A nota de exportação do contador comparada em 08/12/2026
([evidência](../v1.0/evidence/6/2026-12-08/README.md#o-que-diverge)) leva
`cTribMun` 001 à Sefin; o campo é opcional no XSD de produção e no da
produção restrita. A DPS com ele não foi enviada à Sefin por esta plataforma:
um código que o município não parametrizou para o `cTribNac` pode ser
recusado, e a escolha é da contabilidade.

As duas opções de exportação (#474) valem só para pedidos com `market`
`export`; a DPS nacional as ignora. Com `cPaisPrestacaoFromTaker`, o local da
prestação vai como `cPaisPrestacao` com o país do tomador, em vez de
`cLocPrestacao` com o município do prestador; o `TCLocPrest` dos dois XSD é a
escolha entre os dois. Com `cPaisResultOmitted`, a DPS sai sem `cPaisResult`,
que é `minOccurs="0"` nos dois XSD; o pacote `fiscal-nfse` não o exige mais
com `tribISSQN` 3. Nenhuma das duas muda o ISS (`tribISSQN` 3, sem alíquota).
A nota do contador autorizada na produção em 29/11/2026 leva as duas formas;
a DPS do site com elas passa no XSD de produção e no da produção restrita, mas
não foi enviada à Sefin por esta plataforma. As opções valem em qualquer
canal: o validador de Campinas segue o mesmo XSD 1.01, mas nenhuma DPS com
elas chegou a ele, e a nota do contador saiu pela Sefin. Se a omissão do `cPaisResult`
nessa nota é a regra ou acaso ainda depende da confirmação da contabilidade;
por isso a opção começa desligada.

Os tributos aproximados da Lei 12.741/2012 (#476) saem dos percentuais
federal e estadual da atividade: `vTotTribFed` e `vTotTribEst` são o
percentual de `vServ` (em reais, depois do câmbio na exportação), exato e
arredondado em 2 casas half-up, a regra do ISS. Valem na nacional e na
exportação, nos dois canais (Sefin Nacional e Campinas), no grupo
`vTotTrib`, ao lado de `vTotTribMun`; a plataforma não envia `pTotTrib`,
`pTotTribSN` nem `indTotTrib`. Sem percentuais, os dois saem 0.00, como
antes. A nota de exportação do contador de 29/11/2026 traz `vTotTribFed` de
cerca de 3%; o percentual de cada serviço é da contabilidade (tabela do IBPT,
por exemplo). A DPS com valores diferentes de zero passa nos dois XSD, mas
não foi enviada à Sefin nem à IMA por esta plataforma.

O grupo `comExt` da exportação leva os seis códigos da atividade congelada:
`mdPrestacao`, `vincPrest`, `mecAFComexP`, `mecAFComexT`, `movTempBens` e
`mdic`; `tpMoeda` e o valor na moeda continuam saindo do pedido. A DPS
nacional não tem o grupo. O perfil só aceita códigos presentes nas
enumerações do XSD de produção e no da produção restrita, sem os de
"desconhecido" (`mdPrestacao` 0, `vincPrest` 9, `mecAFComexP` e `mecAFComexT`
00, `movTempBens` 0), reservados ao compartilhamento de nota pelo município
com o ADN, e sem o `mdPrestacao` 5 (consumo no Brasil e no exterior), que só
a produção restrita conhece e pede uma segunda nota para a parcela nacional
(`COM_EXT_CHOICES` em `platform/convex/lib/nfseProfileRules.ts`). O teste monta
a DPS com cada código aceito nos dois XSD. A plataforma não envia o número da
declaração (`nDI` e `nRE` no XSD de produção, `nDUIMP` e `nDUE` no da
produção restrita), opcional nos dois, mesmo com `movTempBens` 2 ou 3; uma DPS assim
não foi enviada ao fisco, e a Sefin pode exigir o número. A nota do contador
de 08/12/2026 usa os padrões.

A mesma nota leva `tribFed` com PIS/COFINS CST 00, sem retenção. Com o
`pisCofins` da atividade, a DPS nacional e a de exportação levam
`tribFed/piscofins` só com `CST` e, quando informado, `tpRetPisCofins`, entre
`tribMun` e `totTrib` (#477). O tipo de retenção aceita só `0`
(PIS/COFINS/CSLL não retidos) e `2` (PIS/COFINS não retidos). Bases,
alíquotas e valores de PIS/COFINS (`vBCPisCofins`, `pAliqPis`,
`pAliqCofins`, `vPis`, `vCofins`) e as retenções federais (`vRetCP`,
`vRetIRRF`, `vRetCSLL`) ficam fora: só fazem sentido com retenção, que exige
valores por nota que a plataforma não declara. O canal de Campinas também
recebe o grupo, antes do `IBSCBS`. As duas formas passam no XSD de produção e
no da produção restrita; nenhuma DPS com o grupo foi enviada à Sefin nem à IMA
por esta plataforma, e se um CST tributável sem base é aceito pelo fisco não
está provado: a escolha é da contabilidade.

O câmbio da exportação segue a [regra de câmbio](#regra-de-câmbio) do perfil
(#369).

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
observou na homologação em 29/08/2026 e, desde dezembro de 2026, a inscrição
municipal. Na aceitação, faltando qualquer item, o pedido é recusado antes de
reservar número com `NFSE_ROUTE_PROFILE_INCOMPLETE`, `missing` (lista dos
campos) e mensagem em pt-BR:

| Exigência                   | Origem no perfil ou no pedido                         | `missing`               |
| --------------------------- | ----------------------------------------------------- | ----------------------- |
| `IM` (E0116)                | `municipalRegistration`                               | `municipalRegistration` |
| `cTribMun` (L0017/E0314)    | `cTribMun` da atividade, três dígitos                 | `cTribMun`              |
| `cNBS` (E0316)              | `nbs` da atividade                                    | `nbs`                   |
| Grupo `IBSCBS` (L9999)      | `ibsCbs` da atividade (`cIndOp`, `CST`, `cClassTrib`) | `ibsCbs`                |
| Série 10001 a 49999 (L0022) | `campinasDpsSeries`, ou `dpsSeries` na faixa          | `campinasDpsSeries`     |

**Cancelamento.** Campinas só registra os motivos 2 e 9 (L5 no 1, pelo art. 21
da IN DRM/SMF 02/2025, que prevê o 9 só para emissão em duplicidade). O pedido
com o motivo 1 é recusado com `CANCEL_REASON_INVALID` e `field`
`reasonCode`, sem reservar operação. O cancelamento automático do Stripe usa o
9 com a referência do reembolso; se a Prefeitura o aceita para esse caso não
está verificado.

O endpoint novo da IMA valida o XSD nacional v1.01-20260209, o mesmo que a
plataforma incorpora: a primeira DPS real (09/10/2026) voltou com L9999
"Arquivo em desacordo com o XML Schema" e os nomes de tipo desse pacote. A DPS
de Campinas leva o grupo `IBSCBS` como último filho de `infDPS`, com
`finNFSe` 0, `indDest` 0 e `gIBSCBS` com `CST` e `cClassTrib`, sem valores, e,
quando há alíquota, `pAliq` depois de `tpRetISSQN`, com 2 casas. Não leva `dest`: no XSD ele é
filho de `IBSCBS` e o Anexo I só o admite com `indDest` 1 (E0910), quando o
destinatário difere do tomador. Não leva `cLocIncid`, que não existe na DPS
1.01 (o fisco calcula o local de incidência). O legado mandava `dest` depois do
tomador, `cLocIncid` e `pAliq` antes de `tpRetISSQN`, com 4 casas, e teve nota
autorizada no homolog antigo da IMA, que não validava o esquema. A Sefin
Nacional só recebe `cTribMun` da atividade marcada para isso
([Campos configuráveis da DPS](#campos-configuráveis-da-dps)) e recebe
`IBSCBS` só quando o Ato Conjunto 4/2026 o exige
([Grupo IBSCBS](#grupo-ibscbs)).

**Caminhos.** A base da IMA é `/notafiscal-ws/nfse` (guia de 18/09/2026, ADR
0004 §6): envio em `POST {base}`, consulta por DPS em `GET {base}/dps/{id}`,
NFS-e em `GET {base}/{chave}` e cancelamento em `POST {base}/{chave}/eventos`.
Na Sefin, a base é `/SefinNacional`, com `POST /nfse`, `GET /dps/{id}`,
`GET /nfse/{chave}` e `POST /nfse/{chave}/eventos`. Na Sefin, o `{id}` da
consulta por DPS são os 42 dígitos, sem o prefixo "DPS" (`dpsIdForm`): com
o prefixo, a Sefin restrita responde 400 com E2400 ("O ID da DPS deve conter
42 números"), visto em 07/12/2026; em 16/11/2026 o prefixo ainda respondia 404. Na IMA, o `{id}` continua o Id inteiro, como provado em 09/10/2026. Os caminhos são
explícitos por alvo no pacote (`submitUrl`, `dpsUrl`, `nfseUrl`,
`eventsUrl`). Até 09/10/2026 a IMA usava a base `/notafiscal-ws` com os
caminhos da Sefin, e a consulta por DPS ia a `/notafiscal-ws/dps/{id}`, rota
inexistente (veja [Transmissão e reconciliação](#transmissão-e-reconciliação)).

**Inscrição municipal.** Em Campinas, a DPS leva `<IM>` em `prest`, entre
`CNPJ` e `email`, da `municipalRegistration` que o perfil precisa ter. A Sefin
Nacional nunca a recebe, mesmo com o perfil preenchido: pela regra E0120 do Anexo I, a IM não é informada quando o
contribuinte não tem cadastro complementar no CNC do município emissor, e
pela E0116 ela é obrigatória quando tem. Omitir a IM na Sefin parte da
premissa, não verificada, de que a empresa não tem esse registro no CNC de
Campinas; uma rejeição E0116 (ou E0084, que confere `cLocEmi`, CNPJ e IM no
CNC) a desmente e pede mudança no código. A IMA é o cadastro mobiliário de
Campinas, onde o prestador tem IM. A IM vem do snapshot congelado no aceite: emissões aceitas sem ela
continuam sem `<IM>`, sem migração.

**Alíquota.** Campinas segue a regra nacional: não optante e retenção informam
`issRate`; optante do Simples sem retenção não informa (E0625), e a DPS sai sem
`pAliq` e com `vTotTribMun` 0.00. Pedido de Simples sem retenção com alíquota
é recusado com `ISSUANCE_ISS_RATE_NOT_ALLOWED`; não optante ou retenção sem
alíquota, com `ISSUANCE_ISS_RATE_REQUIRED`. A prova é a homologação da IMA em
09/10/2026 (fase 3, #197), com prestador Simples ME/EPP (`opSimpNac` 3,
`regApTribSN` 1), `cTribNac` 010501, `cTribMun` 001 e tomador de Campinas, sem
substituição tributária:

| DPS                                         | Resposta da IMA                                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pAliq` 2.00 (e 2.10), sem retenção         | L0006 "Alíquota ISS informada não confere com a alíquota identificada na regra de tributação municipal", com e sem `<IM>`                              |
| `pAliq` 2.00, com retenção (`tpRetISSQN` 2) | L0009 "A retenção do ISSQN foi informada na DPS, porém a regra tributária municipal da prestação determina que o serviço não está sujeito à retenção." |

Os parâmetros municipais do ADN dão 2,00% para 01.05.01.001, com incidência,
e a tabela de atividades da IMA também: o valor não era o problema. A IMA
valida o XSD 1.01 e as regras nacionais e, no Simples sem retenção, espera a
DPS sem `pAliq`: a mesma nota sem `pAliq` (nDPS 100007) foi autorizada e
cancelada na homologação da IMA no mesmo dia
(evidência). A regra anterior da plataforma
(alíquota em toda nota doméstica de Campinas) vinha da resposta "alíquota
0,0000% fora dos limites" do endpoint antigo da IMA, que não vale mais.

**Exportação e E0187.** Na mesma homologação, a DPS de exportação (tomador
estrangeiro, com ou sem NIF) passou no XSD e voltou com E0187; a mensagem cita
o `cIndOp` 100501. A causa não foi identificada. A DPS atende à regra 234 do
Anexo I, mas o `cIndOp` que ela leva contraria o Anexo VII.

- _Regra 234._ No Anexo I v1.01-20260209 (aba "RN DPS_NFS-e", regra 234, nível
  2), o E0187 diz que, com `cIndOp` 030102, 050102, 100101, 100301, 100501,
  030103, 050103, 100102, 100201, 100302, 100401, 100502 ou 100601, "o grupo
  toma deve ser informado". A DPS levava `toma` com `NIF` ou `cNaoNIF`, nome e
  `end/endExt` completo (E0223, E0234, E0242), no cenário 58 da aba
  "EXPORTACAO_EMISSÃO_NFS-e" (NBS, `cPaisResult` e `comExt`). Isso vale só
  para a regra 234.
- _O que foi enviado._ Na revisão `e66cdcc`, `issuanceDps.ts` copiava o
  `ibsCbs` da atividade do perfil para o `IBSCBS` de qualquer DPS de Campinas,
  sem distinguir mercado: a exportação levou a mesma classificação da nota
  doméstica. O `cIndOp` 100501 está na mensagem; o CST e o `cClassTrib`
  enviados não estão na evidência (só o `sha256` da DPS), e o perfil sugere
  `000`/`000001` ([COMPANIES.md](COMPANIES.md)).
- _Hipótese aberta principal: o `cIndOp` 100501 não serve ao adquirente no
  exterior._ No Anexo VII IndOp IBS/CBS v1.03.00 (NT 009,
  `anexovii-indop_ibscbs_v1-03-00-nt009.xlsx`, aba "cIndOp Public", linha
  34), o 100501 ("Demais bens, em operações onerosas") tem como local "Local
  do domicílio principal do adquirente residente ou domiciliado no País. Nas
  aquisições indicadas no art. 11, §4º, II, considera-se domicílio principal
  do adquirente o estabelecimento matriz" (LC 214/2025, art. 11, X, "a", 1 e
  §4º, II), com `NFSeLocIncidIBS` "Endereço do Tomador/Adquirente". Com
  tomador no exterior, não há domicílio no País para localizar a operação: a
  DPS contraria o Anexo VII, e o defeito pode ser da plataforma, que manda à
  exportação o `cIndOp` da nota doméstica. O Anexo VIII v1.01.00
  (`anexoviii-correlacaoitemnbsindopcclasstrib_ibscbs_v1-01-00.xlsx`, aba
  "tabela geral", linhas 32 e 33) correlaciona o 01.05 e a NBS 1.1103.22.00
  ao 100501 e ao `cClassTrib` 000001 só com "ADQ EXTERIOR?" = N; a tabela
  não tem linha de adquirente no exterior.
- _Hipótese contraditória: `cIndOp` 100502._ A aba "REGRA inc. X" do Anexo
  VIII manda a operação onerosa com "ADQ EXTERIOR" = SIM para 100102, 100302
  ou 100502. Mas o Anexo VII (linha 35) define o 100502 como "Local do
  domicílio principal do destinatário residente ou domiciliado no País, caso
  o adquirente não seja residente ou domiciliado no País", com
  `NFSeLocIncidIBS` "Endereço do Destinatário": pede um destinatário no País,
  informado em `dest` com `indDest` 1. Isso conflita com a decisão de não
  enviar `dest` (`indDest` 0, E0910; `issuanceDps.ts`) e não descreve a
  exportação da Freecorps, cujo destinatário é o próprio tomador no
  exterior. O Anexo C v1.01 (`anexo-c-indop-ibscbs-snnfse-v1-01.xlsx`, da
  documentação atual do Portal NFS-e, nota 5) traz a mesma restrição.
- _Hipótese aberta: classificação IBS/CBS._ CST `000` com `cClassTrib`
  `000001` é tributação integral; a exportação é imune (LC 214/2025, art.
  8º). Uma réplica de terceiros da tabela de classificação
  (buscadorncm.com.br, não oficial) dá CST `410` com `cClassTrib` `410004`
  para exportações; não conferimos na tabela oficial nem se o código é
  aceito em NFS-e, e o Anexo VIII não o lista para o 01.05.
- _Hipótese aberta: validador da IMA._ A IMA pode exigir tomador com
  endereço nacional para localizar a operação de 100501. A única nota aceita
  até aqui tinha tomador com CNPJ sintético.

A plataforma não muda a DPS sem resposta oficial: a pergunta sobre o
`cIndOp`, o CST e o `cClassTrib` da exportação imune do 1.05 está na consulta
à Prefeitura e à contadora da
[#198](https://github.com/freecorps/freecorpsNFE-arquivo/issues/198). Para a
Freecorps, isso vale até 31/10/2026: a partir de 01/11, o Simples exporta
pela Sefin, sem o grupo `IBSCBS` (o Ato só o exige do Simples em 2027) e,
portanto, sem `cIndOp`. A exportação do Simples pela IMA, até 31/10, segue
como antes, com a classificação da atividade, porque o validador exige o
grupo de todos. A do não optante de Campinas, quando o Ato já exige o grupo
(01/10/2026, ou 01/03/2027 nos subitens 1.03, 1.05, 1.09 e 16.01), é recusada
na aceitação com `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`, sem reservar número,
em vez de ir com a classificação doméstica que provavelmente volta com o
mesmo E0187. Antes dessas datas, ela vai como antes.

**IBS/CBS.** As datas da obrigação e o tratamento da exportação estão em
[Grupo IBSCBS](#grupo-ibscbs). O validador da IMA exige o grupo de todos,
antes do Ato. Esta seção dizia, pela pesquisa de 29/08/2026, que o grupo era obrigatório com
rejeição desde 03/08/2026 para o regime regular. Essa data vale para NF-e e
NFC-e (Ato Conjunto 4/2026, art. 1º, I e II), não para a NFS-e, e a
CGNFS-e informou que a ausência não gera rejeição na NFS-e até 31/12/2026.
A plataforma modela só a classificação por atividade, sem cálculo nem
valores: é o mínimo que o legado provou aceito, numa nota de optante do
Simples. Se o validador novo de Campinas exigir valores de IBS/CBS para não
optantes, a modelagem cresce na fase 3. A assinatura segue a política do alvo
(RSA-SHA1 em Campinas), já aplicada pelo executor; a IMA nova aceitou a DPS e o
pedido de cancelamento assinados assim em 09/10/2026.

## Transmissão e reconciliação

**XSD oficial antes de assinar.** O pacote `@freecorps/fiscal-nfse` incorpora
os esquemas da NFS-e nacional (pacote v1.01-20260209 do Portal NFS-e e o da
produção restrita de 24/11/2026, com manifesto e hashes em
`packages/fiscal-nfse/schemas/`) e confere cada DPS e
cada pedido de cancelamento montados contra eles, com `libxml2-wasm`, na action
Node, antes de assinar. Desvio do esquema rejeita a emissão (ou o
cancelamento) localmente com `DPS_SCHEMA_INVALID` (`EVENT_SCHEMA_INVALID`),
definitivo e sem transmitir; a rejeição traz o elemento e a regra que
falharam. O número da DPS fica consumido, como em qualquer rejeição. O
pedido de cancelamento não leva `nPedRegEvento`, que não existe no XSD nem no
Anexo II; `sequence` é só a ordem interna.

**Leiaute por ambiente.** A DPS para a Sefin Nacional com `tpAmb` 2
(produção restrita e o sandbox simulado) segue o leiaute da NT 009, do pacote
da produção restrita de 24/11/2026: `finNFSe` em `infDPS`; `indDest`
(obrigatório, 0 sem o grupo `IBSCBS`) e `dest` depois de `toma`; `xDescServ`
depois de `cNBS`; `vFatura` no lugar de `vServMoeda` no `comExt`; e, no grupo
`IBSCBS`, `CST` e `cClassTrib` direto em `trib`. Em 02/11/2026 a Sefin
restrita recusou a DPS do leiaute anterior com E1235. O pacote de 24/11
substituiu o de 20/10, que o Portal não publica mais; uma DPS de restrita
congelada antes da troca e ainda não montada sai no leiaute novo; uma já
montada no leiaute de 20/10 é reenviada como está e deve ser recusada com
E1235. A
DPS de produção (`tpAmb` 1) e a da IMA seguem o v1.01-20260209: a página
Documentação Atual do Portal ainda o publica, e a IMA aceitou esse leiaute em
09/10/2026. O leiaute sai do snapshot congelado (destino e `tpAmb`), então
uma nova tentativa monta os mesmos bytes.

O executor limita cada XML a 8 MiB em UTF-8. Uma DPS ou um pedido de
cancelamento montado acima desse teto termina com `NFSE_XML_LIMIT`, sem
gravar o artefato, transmitir ou agendar outra tentativa. Se o XML excedido
for uma resposta de autorização ou cancelamento, o desfecho permanece
incerto e segue para reconciliação: a recusa local de armazenamento não
prova rejeição pelo fisco. O pedido já persistido fica preservado. O
transporte também limita a descompressão das respostas a 8 MiB.

`issuanceWorker.ts` (Node) executa as duas tarefas, sob o claim e o fencing de
`operations`:

1. Monta a DPS a partir do snapshot congelado (`lib/issuanceDps.ts`), assina
   quando o transporte é real e **persiste** o XML (`issuanceArtifacts`, tipo
   `dps`) antes do primeiro envio. Tentativas seguintes enviam o texto
   persistido, nunca uma DPS remontada.
2. Incrementa `submissions` antes de cada transmissão.
3. Envia por `nacional.submitDps` (DPS já assinada) e classifica:
   `success` grava a NFS-e e publica no checkpoint; `definitive` marca a
   emissão como rejeitada; `transient` volta a tentar; `uncertain` (timeout,
   conexão interrompida, resposta ilegível, "DPS já existe") leva a operação a
   `reconciling`.
4. Sempre que `submissions > 0`, a tentativa seguinte, inclusive a do
   reconciliador, **consulta a DPS pelo Id** (`consultByDps`) antes de
   qualquer outra coisa. Encontrada: baixa a NFS-e pela chave
   (`consultByAccessKey`), confere que ela contém o `infDPS` com o Id
   consultado e autoriza sem reenviar (`recoveredByConsult`). NFS-e de outra
   DPS mantém a reconciliação com `NFSE_DPS_MISMATCH`, sem autorizar nem
   reenviar: a biblioteca `4success/nfse-campinas` registrou, em 29/07/2026, a
   IMA devolvendo para uma DPS a chave de uma nota de outra. Só um 404 com o
   JSON do fisco libera o reenvio do mesmo XML, com o mesmo número e Id.
   Consulta inconclusiva mantém a reconciliação.

**Critério do 404.** Um 404 na consulta só confirma ausência quando o corpo é
o JSON do fisco: um objeto com o envelope do padrão nacional (`tipoAmbiente`,
`versaoAplicativo` ou `dataHoraProcessamento`, que a IMA devolve até no 404 de
DPS ausente) ou com lista de `erros`, `erro` ou `alertas`. 404 vazio, HTML,
texto ou outro JSON, como o erro de rota do servidor de aplicação
(`timestamp`, `status`, `error`, `path`), pode ser uma rota inexistente ou um
proxy e vira `CONSULT_INCONCLUSIVE`: a operação continua em `reconciling` e
nada é reenviado. O simulador responde à DPS ausente com o envelope, e a uma
rota desconhecida com 404 vazio. Se a Sefin responder ao 404 de DPS ausente
sem esse JSON, a reconciliação dela para em `CONSULT_INCONCLUSIVE` em vez de
reenviar; o probe mostra o formato antes da emissão.

**Diagnóstico de respostas ilegíveis.** Quando o desfecho é incerto e houve
resposta (`RESPONSE_UNREADABLE`, `HTTP_UNEXPECTED`, `DPS_ALREADY_EXISTS`,
`CONSULT_INCONCLUSIVE`, `NFSE_DOWNLOAD_PENDING`), a tentativa em
`operationAttempts` guarda `diagnostic`: `httpStatus`, `contentType` (tipo de
mídia sem parâmetros), `body` (`empty`, `json-object`, `json-other`, `html`,
`xml` ou `text`) e `keys`, até 20 nomes das chaves de topo do JSON. Nunca
valores nem o corpo, e nada vai a log. É assim que se descobre o formato de
sucesso de um fisco sem expor a nota.

**Prova de 09/10/2026 (fase 3, #197).** Na homologação da IMA, o envio
voltou 2xx fora do formato da Sefin (`RESPONSE_UNREADABLE`), e a consulta da
época, numa rota inexistente, levou a reenvios respondidos com "DPS já existe".
Daí vieram a consulta em `{base}/dps/{id}`, o critério do 404 e o diagnóstico
acima; com eles, a consulta achou a nota e a emissão foi autorizada sem reenvio
(evidência). `DPS_ALREADY_EXISTS` continua
incerto: leva a reconciliar, nunca a rejeitar. O formato de sucesso do envio à
IMA segue desconhecido, e cada emissão em Campinas pode passar pela
reconciliação, que resolve o desfecho.

**Retomada de emissão incerta.** Uma emissão cuja operação esgotou as
tentativas ainda incerta pausa com `RECONCILIATION_REQUIRED`. "Retomar
operação" (ou `POST /v1/operations/{id}/retry`) concede uma reconciliação além
do limite, dentro do orçamento de recuperação
([OPERATIONS.md](OPERATIONS.md#recuperação-e-limites)). Ela executa
`reconcileIssue`: consulta a DPS pelo Id e só reenvia o mesmo XML assinado
depois de um 404 com o JSON do fisco. Se continuar incerta, pausa de novo e
pode ser retomada outra vez. Foi essa retomada que autorizou a emissão de
09/10/2026.

No cancelamento, o pedido de evento assinado também é persistido antes do
envio. O Id do evento é determinístico (`PRE` + chave + `101101`) e o fisco
responde a um evento repetido com "evento já registrado", que o adaptador
trata como sucesso. Por isso a reconciliação do cancelamento reenvia o mesmo
pedido em vez de consultar.

## Documento emitido, artefatos, uso e auditoria

- **Documento.** Ao autorizar, o checkpoint cria um `fiscalDocuments` com
  `model: "nfse"`, `direction: "emitted"` e `fiscalKey` = chave de acesso de 50
  dígitos, ligado por `issuances.documentId`, e publica o XML autorizado em
  `documents/1` pelo mesmo caminho da NF-e emitida (ADR 0018, §5): o XML vira
  um original `issued-xml` que divide o arquivo com o artefato `nfse` da
  emissão, e uma continuação da operação (`documents.issue_document`, escopo
  `documents:issue`, sem certificado) o processa pela importação. O
  processamento recusa, sem perder o original, o XML cujo `emit` não é a
  empresa ou cuja DPS declara outro `tpAmb` que o do transporte. O documento
  aparece na lista, no detalhe, nos downloads e no `document.received` da
  empresa, com `companyRole: "issuer"` e situação `unknown` até a
  [#986](https://github.com/freecorps/freecorpsNFE/issues/986). Não conta
  nota ([USAGE.md](USAGE.md)) nem a tarefa de primeira importação do Início.
  Emissões autorizadas antes desta publicação, ou cuja continuação terminou
  sem versão, ganham a versão pela
  [#985](https://github.com/freecorps/freecorpsNFE/issues/985). O DTO da
  emissão ainda não leva `documentId`; a nota se acha pela chave em
  `GET /v1/documents?key=`.
- **Artefatos.** `issuanceArtifacts`: `dps` (DPS assinada; no simulado, sem
  assinatura, `signed: false`), `nfse` (XML autorizado), `danfse` (PDF),
  `cancel-request` (pedido de evento) e `cancel-event` (XML do evento
  devolvido, quando houver). Cada um com SHA-256 e tamanho, baixável por
  `GET /v1/issuances/{id}/artifacts/{artifactId}`. O download conta em
  `downloadsBytes` antes de entregar o arquivo, como o do original de documento
  ([USAGE.md](USAGE.md#estoque-e-tráfego)); com a cota esgotada, a resposta é a
  recusa de cota e nenhum byte sai.
- **DANFSe.** Gerado na mesma tentativa que recebe a NFS-e autorizada (envio
  ou recuperação por consulta), a partir do XML que será preservado, por
  `renderDanfse` de `@freecorps/fiscal-nfse/danfse`
  ([README](../../packages/fiscal-nfse/README.md#danfse)), no modelo da NT
  SE/CGNFS-e nº 008 v1.02 (14/07/2026), e gravado com
  `recordAuthorization`, junto do XML. `producao-restrita` sai com "NFS-e SEM
  VALIDADE JURÍDICA" no cabeçalho (que o pacote também impõe a todo `tpAmb`
  2); `simulated`, com a mesma expressão e a marca d'água "SIMULADA"; só
  `producao` sai sem elas. O PDF é melhor esforço: se a geração falhar, a
  autorização segue, o evento `danfse_failed` registra o código e não há nova
  tentativa automática. Uma chamada repetida mantém o primeiro PDF. O PDF não
  é regenerado quando o cancelamento é registrado; o estado vigente é o da
  emissão.

  Por que na autorização, e não sob demanda: o DANFSe é artefato preservado
  pela ADR 0004 (§7), com hash, como o XML; gerado uma vez, o PDF entregue não
  muda se o renderizador mudar depois, e a leitura não precisa de uma action
  Node por download. A geração é pura sobre o XML, então uma falha não deixa
  estado parcial: só a ausência do artefato, registrada.

- **Uso.** Uma unidade `issuances` por emissão autorizada, com chave
  `issuance:{id}`, gravada no checkpoint. É só medida, sem limite de plano, e
  aparece em Uso e plano como "NFS-e emitidas".
- **Histórico e auditoria.** `issuanceEvents` registra `accepted`,
  `exchange_frozen`, `dps_saved`, `submitted`, `danfse_saved`,
  `danfse_failed`, `authorized`, `rejected`,
  `cancel_requested`, `cancel_submitted`, `cancelled` e `cancel_rejected`. A
  auditoria operacional recebe `issuance.accepted`, `issuance.authorized`,
  `issuance.rejected`, `issuance.cancel_requested`, `issuance.cancelled`,
  `issuance.cancel_rejected` e as trocas de gate, além dos eventos da operação.
  Falhas de tentativa entram em `operationalFailures` com origem `nfse-issuance`.
- **Retenção.** `issuances`, `dpsSequences`, `issuanceCancellations`,
  `issuanceArtifacts` (com os arquivos), `issuanceEvents` e
  `issuanceSimulations` são classe `fiscal`: ficam até o fim da guarda e saem
  no expurgo de `fiscalGuard`. `issuanceGateEvents`, o histórico da
  liberação, é classe `commercial`: registro da própria Freecorps, como
  controladora, de quem liberou, retirou ou bloqueou a produção de cada
  empresa, com os termos aceitos, com o mesmo prazo e o
  mesmo expurgo das notas que justifica ([RETENTION.md](RETENTION.md#histórico-do-gate-de-produção)).
  `issuanceGates`, o estado atual, é classe `closure`.

## Console

`/app/:slug/issuances` (menu "Emissões NFS-e") usa as funções públicas de
`platform/convex/issuanceConsole.ts`, que só ligam a sessão aos helpers
`requestIssuance` e `requestCancellation`; as regras continuam neles.

| Função                           | Tipo     | Quem                         | O que faz                                                                                                                                                       |
| -------------------------------- | -------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issuanceConsole.context`        | query    | membro                       | Resolve a empresa da URL e do ambiente pedido, `canIssue`, o transporte e, em produção no site, a liberação da empresa para `owner` e `admin`                   |
| `issuanceConsole.list`           | query    | leitura                      | Página de `IssuanceView` da empresa, de todos os projetos, mais nova primeiro, com o tomador e a origem; filtros opcionais `state`, `from` e `to` (`createdAt`) |
| `issuanceConsole.detail`         | query    | leitura                      | `IssuanceView`, dados do snapshot (prestador, atividade, tomador, ISS), histórico, `canCancel`, origem                                                          |
| `issuanceConsole.resubmission`   | query    | leitura                      | O pedido congelado de uma emissão no formato de `IssuanceInput`, sem `issueDate` e com a `invoiceDate` congelada, para corrigir e pedir de novo                 |
| `issuanceConsole.recentTakers`   | query    | leitura                      | Tomadores das 50 últimas emissões da empresa, um por documento, até oito                                                                                        |
| `issuanceConsole.request`        | mutation | `owner`, `admin`, `operator` | `requestIssuance` com a chave de idempotência gerada pelo console                                                                                               |
| `issuanceConsole.cancel`         | mutation | `owner`, `admin`, `operator` | `requestCancellation` com motivo                                                                                                                                |
| `issuanceConsole.artifactTicket` | mutation | leitura                      | Ticket de um minuto para baixar um XML ou o DANFSe da emissão                                                                                                   |

Na lista, "Exportar XMLs da competência" pede o lote dos XMLs das NFS-e da
empresa e do ambiente numa competência (`AAAA-MM`), para o fechamento contábil
(#746). Qualquer papel de leitura da empresa o pede; o pedido é uma exportação
(`exports.create` com `selection.kind: "nfse-competence"`), gerada em segundo
plano e baixada em Exportações, com ZIP dos XMLs preservados e relatório de
conferência. Formato, acesso e limites em
[EXPORTS.md](EXPORTS.md#lote-de-xmls-das-nfs-e-por-competência).

Permissões: as de membro em [Acesso e escopos](#acesso-e-escopos), conferidas
pelo `issuanceAccess`, sem projeto ([ADR 0005](../adr/0005-console-sem-projeto.md)).
A tela escolhe só a empresa (`company-context.tsx`); leitura exige acesso a ela
(concessão por empresa abaixo de admin) e papel de leitura; `developer` não lê
pelo console. Emitir e cancelar seguem `operateDocuments`, os mesmos papéis que
importam XML: `canIssue` e `canCancel` refletem o papel. A lista e o detalhe
mostram todas as emissões da empresa, inclusive as pedidas por integrações, e
o console pode cancelar qualquer uma delas: é a exceção à regra de que o
console só altera o que criou. O que o console pede pertence ao
projeto do console, sem webhooks: os eventos de uma emissão feita no console
não vão a endpoints de integração; o cancelamento de uma emissão de
integração notifica o projeto dono dela. O ticket de download confere a mesma
regra de leitura quando é usado. Empresa de demonstração não emite
(`ISSUANCE_DEMONSTRATION_DENIED`). O ambiente do console é o do deployment
(`deployment.current`, ver [frontend.md](../desenvolvimento/frontend.md)):
o `PRODUCT_ENV` do deployment, lido por `requirePlatformEnvironment`, ou, no
site, o ambiente escolhido no seletor da lateral. Num deployment de base
`production` (o alvo da #50), `context.canIssue` é falso e a tela não oferece
emitir. No site, Emissão NFS-e em Produção (ADR 0013) mostra primeiro a
liberação da empresa (`issuance-release.tsx`, ver
[Liberação](#liberação-da-emissão-real)); a lista e o formulário só aparecem
depois que a empresa teve a emissão real ativada, e um `production` forjado
numa empresa nunca liberada esbarra no acesso (`NOT_FOUND`).

- **Idempotência.** O formulário gera uma chave por tentativa de envio
  (`console-<uuid>`). Clique duplo ou reenvio dos mesmos dados depois de uma
  resposta perdida reaproveitam a chave e recebem a mesma emissão; mudar os
  dados gera outra chave. O cancelamento faz o mesmo.
- **Tomador no exterior.** Código postal, estado/província/região,
  logradouro, número e bairro são obrigatórios, com os tamanhos do XSD; a
  ajuda do bairro sugere a região, o distrito ou `N/A` quando o endereço não
  tem bairro.
- **Destino.** Antes do pedido, o bloco "Para onde a nota vai" mostra o
  transporte que o deployment usaria para a empresa (`context.transport`) e o
  canal previsto, calculado no navegador pela mesma tabela de rotas
  (`resolveRoute` de `packages/fiscal-nfse/src/route.ts`) com município e
  regime do perfil, atividade e data da emissão. É uma previsão: o servidor
  resolve de novo na aceitação, pela regra vigente na data da emissão, e
  congela canal e transporte no snapshot. O detalhe mostra o destino ("Sefin
  Nacional (ADN)" ou "Campinas (IMA, padrão nacional)") e o transporte
  registrados. Em produção restrita, a página avisa que as DPS vão ao fisco de
  verdade, sem validade fiscal.
- **NIF do tomador.** "O tomador tem NIF?" pede a escolha explícita: "Tem
  NIF" mostra só o número; "Não tem NIF", só o motivo (dispensado ou não
  exigência). Trocar a escolha apaga o outro valor; o pedido leva `nif` ou
  `nifAbsence`, nunca os dois.
- **Valor.** Sob o campo, "Valor na nota" mostra o valor formatado na moeda
  ("USD 1.000,00"), para 1000 não ser lido como 1,00. Em moeda estrangeira,
  a ajuda junto ao campo descreve a [regra de câmbio](#regra-de-câmbio) do
  perfil (cotação de venda ou de compra do dia útil anterior à data da
  emissão ou da fatura, valor arredondado ou truncado) e diz que a cotação
  fica congelada na primeira tentativa de envio. Com a regra pela data da
  fatura, a exportação ganha o campo obrigatório "Data da fatura", e a
  correção de uma emissão rejeitada o traz preenchido, ao contrário da data da
  emissão, que volta para hoje. O detalhe mostra a regra congelada no pedido,
  a data da fatura e a PTAX usada, com o lado do boletim, também na cotação
  simulada.
- **Descrição.** Obrigatória no servidor (`normalizeIssuanceInput`) e no
  formulário: vai na DPS como descrição do serviço (`xDescServ`). Com uma
  única atividade, vem preenchida com a descrição da atividade no perfil, e a
  ajuda pede revisão.
- **Validação.** O formulário espelha `normalizeIssuanceInput` e as regras de
  ISS do perfil (sem alíquota ou retenção com regime especial na Sefin,
  nos demais casos alíquota obrigatória para não optante e na retenção, ausente
  no Simples sem retenção, também em Campinas, retenção só com CNPJ,
  exportação sem ISS e em moeda estrangeira), deixa
  o e-mail do prestador opcional quando o perfil tem um, aceita valores com vírgula e converte para texto decimal sem
  ponto flutuante. O servidor confere tudo de novo. Se o pedido não sai, o
  motivo fica junto ao botão "Pedir emissão" (os campos a conferir, ou a
  recusa do servidor com o nome do campo) e o foco vai ao primeiro campo
  inválido ou ao campo apontado pelo erro (`field`); sem campo visível, ao
  próprio motivo. Enquanto o servidor não responde, o botão fica desabilitado
  e diz por quê.
- **Estados.** "Autorizada" só depois da resposta registrada. Antes disso a
  tela diz "Aceita, na fila", "Transmitindo", "Aguardando nova tentativa",
  "Em reconciliação" (sem sugerir reenvio), "Pausada" ou "Sem desfecho",
  conforme `operationState`. Cancelamento em andamento mantém a nota
  autorizada e o aviso correspondente. O detalhe abre com o bloco "Situação":
  estado, código e mensagens da rejeição (quebram linha, mesmo as de XSD),
  ação disponível (cancelar só a nota autorizada, para quem tem papel de
  escrita; nas demais, o motivo de não haver ação), destino e transporte,
  seguido do índice das seções. A lista mostra o canal, o código da rejeição
  e o transporte em cada linha. As telas assinam as queries; não há polling.
- **Datas e valores.** Data da emissão e competência são datas civis de
  Brasília (`todayInBrasilia`), exibidas sem conversão de fuso; a
  competência aparece por extenso no formulário e no detalhe ("outubro de
  2026"); valores,
  alíquota e PTAX vêm como texto e são formatados por `format.ts`. O
  histórico do detalhe mostra o horário de cada evento com segundos, no fuso
  do navegador, para que eventos do mesmo minuto fiquem em ordem legível.
- **Downloads.** `artifactTicket` grava o ticket em `documentDownloads`, no
  projeto do console, cujo `artifactId` aceita `issuanceArtifacts`. O resgate
  em `/v1/document-download` confere de novo membro, acesso à empresa e sua
  versão, e que a emissão do artefato pertence à organização, empresa e
  ambiente do ticket.
- **Sandbox.** Com transporte `simulated`, a tela avisa que o simulador
  responde no lugar do fisco e que a nota não tem validade fiscal.
- **Produção.** Com Produção escolhida na lateral (transporte `producao`;
  `issuance-production.tsx`), o indicador de ambiente diz "Produção · Notas
  reais, com validade fiscal", e a tela de emissão avisa, em tom de atenção,
  que as DPS vão à Sefin Nacional, assinadas com o A1 da empresa, com
  validade fiscal.
- **Liberação na tela.** Acima da lista, `issuance-release.tsx` mostra o
  estado de `issuanceFiscal.status` para qualquer membro que lê a empresa:
  "Emissão real ativa desde dd/mm/aaaa hh:mm", com a data dos termos
  aceitos; "Emissão real desativada"; "Emissão real suspensa pela
  Freecorps" (bloqueio); ou "Emissão real interrompida neste site" (chave
  geral desligada). Antes da primeira ativação, Proprietário e Administrador
  veem o que falta (empresa declarada, certificado A1 ativo, perfil NFS-e),
  os termos vigentes, a caixa "Li e aceito os termos da emissão fiscal" e
  "Ativar emissão real"; outros papéis leem que só Proprietário ou
  Administrador ativa. "Desativar" pede confirmação. Com a emissão real fora
  do ar, "Nova emissão" e "Pedir emissão" dizem junto do botão que novos
  pedidos serão recusados. Desativada pela empresa, as notas já emitidas
  continuam canceláveis; suspensa ou interrompida, `detail.canCancel` é falso
  e nenhum cancelamento sai, como em `requireProductionGate`. As consultas
  continuam nos três casos.
- **Confirmação em produção.** O botão do formulário vira "Revisar pedido" e
  abre "Emitir NFS-e em produção?", que confirma com "Pedir emissão"; a nota
  abaixo dos botões diz que nada é enviado antes da confirmação. No
  cancelamento, o botão vira "Revisar cancelamento" e abre "Cancelar esta
  NFS-e em produção?", que confirma com "Confirmar cancelamento". O resumo, com
  o termo sobre o valor, traz:
  - a nota (NFS-e e DPS, no cancelamento);
  - o tomador, com o nome, que pode quebrar, e o documento (CPF/CNPJ formatado
    ou NIF), que nunca quebra (`fiscal-num`), e o nome do país no exterior;
  - o valor na moeda;
  - o destino "em produção";
  - no cancelamento, o motivo.

  O foco abre em "Revisar"; só a confirmação envia, com a mesma chave de
  idempotência da tentativa. Nos primeiros 350 ms depois de abrir, e para
  cliques repetidos (`detail > 1`), o fundo e os botões não respondem: o
  segundo clique ou toque de quem abriu não fecha nem confirma
  (`ConfirmDialog` com `settleMs`). No sandbox e em produção restrita, os
  dois botões seguem sem passo a mais e com os rótulos de sempre.

- **Transporte e DANFSe.** O transporte aparece como "Produção" e o DANFSe
  sai sem "NFS-e SEM VALIDADE JURÍDICA" (`DanfseMark` nulo só em `producao`,
  no worker).
- **Página da emissão.** Com `?issuance=`, o detalhe ocupa a tela: "Voltar à
  lista de emissões" (a lista fica montada sob o detalhe aberto a partir dela,
  com filtros, páginas carregadas e rolagem), h1 da DPS ou NFS-e,
  seções em h2, a origem ("Console" ou "Integração X", `recordOrigin`) e a
  referência da operação com copiar e link para Operação e suporte
  (`/operations?ref=`).
- **Corrigir e emitir de novo.** Numa emissão rejeitada, quem emite vê o botão,
  de qualquer origem. Ele abre o formulário preenchido por
  `issuanceConsole.resubmission`, com a data de hoje; o pedido é novo, com nova
  chave de idempotência e outro número de DPS, e a rejeitada não muda.
- **Tomador.** O formulário busca o município do tomador pelo começo do nome,
  com filtro de UF, na tabela de municípios (`references.search`); escolher
  preenche o código IBGE, e o código digitado mostra o nome do município. Não há
  base de CEP. "Tomador de emissões anteriores" sugere os tomadores da mesma
  empresa (`recentTakers`). O botão que sai do formulário é "Descartar", para
  não se confundir com "Cancelar NFS-e".
- **Sem perfil NFS-e.** A lista avisa antes de "Nova emissão", que fica
  desabilitado com o motivo, e aponta a aba Fiscal da empresa
  (`/companies/:id?aba=fiscal`).
- **Lista.** Filtros por situação e período do pedido (dias de Brasília), na
  URL (`state`, `from`, `to`): recarregar, compartilhar o link ou voltar de
  uma emissão ou do formulário mantém os filtros. Em
  telas de até 760 px, as emissões viram cartões com situação e valor, e os
  filtros ficam recolhidos enquanto não estão em uso.
- **Downloads no console.** "Baixar XML/PDF" mostra "Preparando…" e
  "Baixando…", desiste com mensagem depois de 20 s sem ticket ou 45 s sem os
  bytes e oferece "Tentar novamente", com um ticket novo. O link temporário fica
  na página e a URL do blob dura 60 s, para o navegador não perder o download.

Prova no navegador: `node --experimental-strip-types
apps/console/e2e/issuances.mjs` no worktree com `bun run dev` aberto. Evidência
em evidence/issuance-console; a
reorganização da tela tem antes e depois em
evidence/console-ui-emissao, e o
fluxo de página, correção, filtros e cartões em
evidence/console-fluxo-dados.
O console ciente do ambiente (sandbox idêntico, estados de produção fiscal) tem
antes e depois em
evidence/console-ambiente-producao.

## Provedor simulado do sandbox

`issuanceSimulator.exchange` responde ao mesmo contrato ADN, pelo mesmo
adaptador `nacional`, com estado por empresa e ambiente e sem rede. A NFS-e
simulada traz `xOutInf` "sem validade fiscal", chave sintética de 50 dígitos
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
`[simular:timeout]` registra o evento e perde a resposta.

## Verificação de mTLS e adesão

`internal.issuanceProbe.verify` prova o caminho real antes de qualquer nota:
abre o A1 ativo da empresa no cofre e faz só `GET`, sem corpo, para origens
fixas (o transporte do probe recusa qualquer outro método, `PROBE_GET_ONLY`).
Não assina nada, não reserva número, não cria operação nem grava artefato. A
política e os alvos dependem do deployment:

- **Sandbox, produção restrita.** A mesma política da emissão (variável de
  transporte e empresa em `FNFE_NFSE_RESTRICTED_COMPANIES`) e os alvos da
  tabela abaixo.
- **Produção, no site** (`environment: "producao"`). A empresa com a emissão
  liberada, ou retirada depois de liberada (o probe não emite), sem bloqueio e
  com a chave geral ligada, e só a produção: a consulta de DPS inexistente na Sefin de produção
  (`sefin.nfse.gov.br`), a adesão e os parâmetros municipais no ADN de
  produção (`adn.nfse.gov.br`). A barreira de rede é o `allowedOrigins` do
  `certificateRequest`, fixado na origem de cada leitura; além dela, o probe
  confere o host contra uma lista fixa no código (`PRODUCTION_PROBE_HOSTS`) e
  recusa outro antes de qualquer chamada (`PROBE_HOST_DENIED`). `productionAdhesion` e
  `parameters.production` não mudam nada ali: toda leitura já é de produção.
  O formato do 404 de DPS ausente na Sefin de produção só o probe no
  site revela; os testes usam a Sefin substituída.

Fora da política, a resposta é `ISSUANCE_PROBE_DISABLED`. Empresa de
demonstração e sem A1 ativo e válido são recusadas. Operador e motivo seguem
a mesma regra da [emergência](#liberação-da-emissão-real) (`operatorAndReason`
em `lib/issuanceGate.ts`): login do GitHub e texto sem controles nem
caracteres bidirecionais, ou `INVALID_REQUEST`. Cada chamada grava
`nfse-probe` em `certificateAudit` (`authorized` ou `denied`, depois
`success`, `failed` ou `stale`), ou `nfse-probe-production` quando as leituras
vão à produção, para o cliente saber contra que ambiente o A1 foi usado, com
o ator genérico `operator:freecorps`: a auditoria do certificado é visível ao
cliente. Quem executou fica no [histórico do probe](#histórico-do-probe), da
Freecorps.

| Chamada                                                                                      | O que responde                                        |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `GET sefin.producaorestrita.nfse.gov.br/SefinNacional/dps/{Id}`                              | mTLS na Sefin de produção restrita                    |
| `GET preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse/dps/{Id}`                              | mTLS na homologação da IMA (Campinas)                 |
| `GET sefin.producaorestrita.nfse.gov.br/SefinNacional/parametros_municipais/{IBGE}/convenio` | Adesão do município, vista pela Sefin restrita        |
| `GET adn.producaorestrita.nfse.gov.br/parametrizacao/{IBGE}/convenio`                        | Adesão do município, vista pelo ADN restrito          |
| `GET adn.nfse.gov.br/parametrizacao/{IBGE}/convenio`, só com `productionAdhesion: true`      | Adesão no ADN de produção, a fonte citada na ADR 0004 |

O `{Id}` é uma DPS que não pode existir: CNPJ do certificado, município
consultado, série 49999 (dentro da faixa de 1 a 49999 do aplicativo próprio, E0010) e
número 999999999999999. A leitura no ADN de produção
é de parâmetros públicos do município, nunca de documento, e só acontece se o
operador pedir; nenhuma chamada vai à Sefin de produção nem à produção da IMA.

Resultado: `certificate` (`id`, `version`), `dpsId`, `consultations` (por
alvo: `outcome`, `code`, `httpStatus`, `transportError` e `diagnostic`, o
mesmo da emissão, quando o desfecho é `uncertain`) e `adhesion` (por
fonte: `httpStatus`, `aderenteAmbienteNacional`, `aderenteEmissorNacional`,
`code`) e `parameters` (vazio sem o argumento; veja
[Parâmetros municipais](#parâmetros-municipais)). Como ler:

| Consulta                                                      | Leitura                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `outcome: "not-found"`, `httpStatus: 404`                     | O fisco aceitou o certificado e a API respondeu com o JSON de ausência. É a prova esperada       |
| `outcome: "uncertain"`, `code: "CONSULT_INCONCLUSIVE"`, 404   | 404 sem o JSON do fisco (rota, proxy): leia `diagnostic`. Não prova a API; não emita             |
| `outcome: "transient"`, `code: "ADN_ACCESS_DENIED"` (401/403) | O gateway recusou o certificado ou o acesso. Não emita                                           |
| `outcome: "transient"`, `code: "TRANSPORT_FAILED"`            | Sem resposta: veja `transportError` (`CERTIFICATE_TIMEOUT`, `CERTIFICATE_NETWORK_ERROR`, ...)    |
| Outro `outcome: "uncertain"` ou `"found"`                     | Resposta fora do esperado. Investigue pelo `diagnostic`                                          |
| `aderenteEmissorNacional: 1`                                  | O município aderiu ao Emissor Nacional. Com `0`, ver [Adesão do município](#adesão-do-município) |

### Verificação da nota autorizada

`internal.issuanceProbe.verifyIssued` confere, só com leitura, uma emissão
autorizada (ou cancelada) pela Sefin Nacional: consulta a DPS pelo Id
(`GET {sefin}/SefinNacional/dps/{Id}`) e baixa a NFS-e pela chave gravada
(`GET .../nfse/{chave}`), com o A1 da empresa e o mesmo transporte só `GET` do
probe, na Sefin que autorizou a nota: `sefin.nfse.gov.br` para uma emissão de
`production` e `sefin.producaorestrita.nfse.gov.br` para uma de `sandbox` que
saiu pela produção restrita. Na produção restrita, a consulta da DPS pelo Id é
a mesma que a reconciliação faz depois de um resultado incerto (#244). `single` é verdadeiro quando a Sefin responde para o Id a chave
gravada e a NFS-e dessa chave traz o `infDPS` com o mesmo Id: é a evidência de
"uma única NFS-e para o Id" da fase 4. Não assina, não envia nem altera a
emissão.

Para uma emissão de `production`, exige o site e a empresa com a emissão
liberada, ou retirada depois de liberada, sem bloqueio nem corte; para uma de
`sandbox`, a janela da fase 3 aberta para a empresa
(`FNFE_NFSE_SANDBOX_TRANSPORT=producao-restrita` e a empresa em
`FNFE_NFSE_RESTRICTED_COMPANIES`), como o probe. Fora disso,
`ISSUANCE_PROBE_DISABLED`. Emissão de outra empresa responde `NOT_FOUND`, e
emissão que não esteja autorizada ou cancelada pela `sefin-nacional`, com
chave, em `production` com `producao` ou em `sandbox` com
`producao-restrita`, responde `ISSUANCE_NOT_AUTHORIZED`; a emissão simulada
nunca é lida. Argumentos: `organizationId`,
`companyId`, `issuanceId`, `operator`, `reason`. Resultado: `dpsId`,
`accessKey`, `dps` (`outcome`, `httpStatus`, a chave respondida,
`transportError`), `nfse` (`outcome`, `httpStatus`, `dpsMatches`,
`transportError`) e `single`:

- `true` quando a Sefin responde para o Id a chave gravada e a NFS-e dessa
  chave traz o `infDPS` com o mesmo Id;
- `false` só quando a Sefin responde outra coisa: outra chave para o Id, ou
  uma NFS-e sem essa DPS;
- `null` quando não houve resposta assim (ausente, transitória, ilegível ou
  sem resposta).

Uma leitura sem nenhuma resposta (falha de transporte) termina a execução como
`failed`, e o histórico não grava `single` nela.

Depois da DPS e da NFS-e, `verifyIssued` lê os eventos da nota na mesma Sefin
(`GET .../nfse/{chave}/eventos`, item b da API Eventos no manual dos
contribuintes v1.2, de out/2025) e devolve `events` (#387):

- `outcome`: `found`, com os eventos; `none`, quando a Sefin responde que a
  nota não tem evento (404 com o JSON do fisco ou `eventos` vazio);
  `transient` ou `uncertain`, com `code`, `transportError` e `diagnostic`,
  como nas outras consultas;
- `items`: tipo (`101101` é o cancelamento), `nSeqEvento` e `dhProc` de cada
  evento, lidos do XML `evento`. Nunca o XML; um `dhProc` fora do formato de
  data e hora torna o evento ilegível;
- `cancelled`: a Sefin tem um evento que cancela a nota: `101101` (pelo
  emitente, o único que a plataforma registra), `105102` (substituição),
  `105104` (deferido por análise fiscal) ou `305101` (por ofício). `false`
  com `none` e a NFS-e da emissão encontrada na mesma execução (`dpsMatches`);
  `null` nos outros casos, porque o 404 de uma nota ausente tem a mesma forma
  do de uma nota sem evento. Também `null` quando a chave serve uma NFS-e sem a
  DPS da emissão: os eventos são de outra nota;
- `siteCancelled`: a emissão está `cancelled` no site;
- `matches`: `cancelled` igual a `siteCancelled`; `null` com `cancelled`
  `null`.

O manual dá o caminho, mas não o corpo da lista: o adaptador
(`consultEvents`) procura o campo `eventoXmlGZipB64`, o mesmo da resposta do
registro do evento. Uma resposta 2xx sem esse campo e sem `eventos` vazio é
`uncertain` com `diagnostic`, que traz os nomes das chaves para ajustar a
leitura. Um evento ilegível ou de outra chave torna a resposta `uncertain`.

A leitura dos eventos não muda `single` nem o resultado da execução: uma falha
nela aparece só em `events` e na leitura `sefin-eventos` do histórico. O
detalhe da emissão no console continua mostrando o estado gravado no site.

A consulta da NFS-e pela chave no ADN de produção não é feita: a página
oficial de APIs (gov.br, "APIs de produção restrita e produção") só lista os
índices da documentação (`adn.nfse.gov.br/contribuintes/docs/index.html`), que
abrem só com certificado de cliente, e o caminho não foi confirmado.

### Distribuição do ADN

`internal.issuanceProbe.distribution` (operação `distribution` do
`nfse-fiscal.yml`) é a prova da
[#16](https://github.com/freecorps/freecorpsNFE/issues/16): lê, com o A1 da
empresa, o OpenAPI da API de contribuintes e a fila de DF-e por NSU
(`GET adn.nfse.gov.br/contribuintes/DFe/{NSU}`), em que a empresa figura como
emitente, tomadora ou intermediária. Usa a política do probe de produção
(empresa com a emissão liberada ou retirada no site), o mesmo histórico e a
mesma auditoria `nfse-probe-production`. Não há sincronização: nada é
gravado além do histórico. Ler não consome a fila: a releitura da primeira
página devolveu os mesmos NSU e XMLs em 18/12/2026
([evidência](../v1.0/evidence/16/2026-12-18/README.md)).

O que a prova precisa saber e o código não mostra:

- **O envelope não está no manual.** As leituras de 18/12/2026 confirmaram os
  nomes que os consumidores da API relatam: `LoteDFe` com `NSU`,
  `ChaveAcesso`, `TipoDocumento` (`NFSE`, `EVENTO`), `TipoEvento`
  (`CANCELAMENTO`), `ArquivoXml` em gzip+base64 e `DataHoraGeracao`, sem
  fuso. `readDistribution` em
  `packages/fiscal-nfse` os lê sem diferenciar maiúsculas; resposta de outra
  forma é `uncertain`, com as chaves do corpo, e 4xx com esse envelope é
  `rejected`, com os códigos e os nomes dos campos dos erros, nunca os
  textos. Toda consulta leva o CNPJ do certificado em `cnpjConsulta`; se for
  recusada ou tiver outra forma, a execução tenta uma vez com `lote=true`.
  As fixtures `fixtures/adn/distribuicao-*.json` são sintéticas.
- **O OpenAPI fica em `/contribuintes/swagger/v1/swagger.json`** e só abre
  com certificado de cliente. Em 18/12/2026 eram 145.073 bytes (SHA-256
  `32c9dc2bf849fd800ff96c394cc9b52aa2fb165f57b090df8acd3968c8e8be43`), "API
  NFS-e - ADN Contribuinte" v1, com três rotas: `GET /DFe/{NSU}`,
  `GET /NFSe/{ChaveAcesso}/Eventos` e `GET /DFe/PrimeiroNSU/{data}`. A
  última não é usada aqui. O hash mudou na leitura seguinte, no mesmo dia,
  então ele identifica uma leitura, não uma versão do contrato. O resultado
  traz os `servers` e os parâmetros de cada rota (`in:nome`, `*` quando
  obrigatório). Em 18/12/2026, `GET /DFe/{NSU}` aceitava `cnpjConsulta`,
  `cpfConsulta` e `lote`, todos opcionais; o `tipoNSU` relatado no fórum
  NFS-e Brasil não existe no contrato.
- **Sem `cnpjConsulta`, a fila é recusada** com 400 `REJEICAO` e nenhum
  item em `Erros` ou `Alertas`, que não diz o motivo (produção, 18/12/2026).
- **A consulta é exclusiva e pagina em 50.** `/DFe/{NSU}` devolve os NSU
  depois do pedido, até 50 por página; por isso a leitura começa em 0, e
  pedir no último NSU lido avança sem pular nem repetir. O fim da fila é
  404 com `E2220` e `NENHUM_DOCUMENTO_LOCALIZADO`.
- **Fila vazia só pelo código do corpo** (`E2220`/`E2230` ou
  `NENHUM_DOCUMENTO_LOCALIZADO`); um 404 sem ele pode ser rota ou proxy. Fila
  vazia também não prova que a nota não existe: nota de sistema municipal só
  chega se a prefeitura a compartilhou com o ADN.
- **Orçamento fixo:** um GET do OpenAPI e no máximo seis da fila (as páginas
  seguindo o cursor e a primeira página de novo, para ver a repetição; um
  começo em 0 lê também o 1, para comparar). A página
  seguinte é pedida no último NSU lido, não depois dele: se a consulta o
  incluir, ele volta repetido (`inclusive`); pedir o seguinte pularia um
  registro caso ela o exclua. Cursor e
  páginas não são entradas do workflow, para que um run público não amplie
  as leituras.
- **Nota emitida fora do Freecorps** é a que não casa com uma emissão de
  `production` da empresa pelo Id da DPS e pela chave (`issuedHere: false`).
  `roles` diz em que grupo do XML o CNPJ da empresa aparece.
- **O XML real nunca sai da action.** O resultado traz NSU, tipos, SHA-256 e
  tamanho do XML; a chave inteira fica só no recibo selado, e o público
  mostra os 6 últimos dígitos. `Retry-After` não é observável: o transporte
  do probe não devolve cabeçalhos.

### Histórico do probe

`issuanceProbeEvents` registra cada execução do probe e da verificação, desde
que operador e motivo sejam válidos:

- **Ao começar**, uma linha `authorized` ou `denied`. Toda recusa deixa linha
  `denied` com o código: organização, empresa ou emissão de outra, empresa de
  demonstração, emissão que não pode ser conferida, certificado indisponível e
  fora da política. Assim ninguém sonda uma nota sem rastro.
- **Ao terminar**, uma linha `success`, `failed` ou `stale` que aponta para a
  primeira (`startedId`). Só uma linha `authorized` da mesma empresa e
  certificado é fechada, e só uma vez. Operador, motivo, tipo e ambiente vêm
  da linha inicial, nunca de quem fecha.

Cada linha guarda o login GitHub do operador, o motivo, o tipo (`probe` ou
`verify-issued`), o ambiente (`producao-restrita` ou `producao`), a emissão
conferida, o código da recusa, o resultado de cada leitura (alvo, host,
desfecho e status HTTP, nunca corpo), `single` na verificação concluída,
`buildSha`, URL do deployment e hora. É registro da Freecorps, fora da
auditoria visível ao cliente, só de acréscimo e classe `commercial`
([RETENTION.md](RETENTION.md#histórico-do-probe)).

O login só é confiável quando vem do workflow do GitHub. O
`nfse-fiscal.yml` (operações `probe`, `distribution` e `verify_issued`)
chama `verify`, com `environment: "producao"`, `distribution` e
`verifyIssued` com o
`triggering_actor` lido da API do GitHub, e só para quem está em
`authorizedActors` de `deploy/issuance-gate.json`. Chamado pelo painel ou pela
CLI do Convex, o operador é o que quem chamou digitou; por isso o acesso ao
painel fica restrito como o do gate.

### Parâmetros municipais

Com o argumento opcional `parameters`, o mesmo probe lê as regras que o fisco
aplica à DPS (por exemplo, a alíquota que gera a rejeição L0006), na API
"Parâmetros Municipais" do ADN. São só `GET`, sem corpo, com o mesmo A1, a
mesma política e a mesma auditoria. Na produção restrita, o ADN de produção
restrita sempre e o de produção (`adn.nfse.gov.br`) só com `production: true`;
com `environment: "producao"`, só o ADN de produção. Nenhuma leitura de
parâmetros vai à Sefin nem à IMA.

| Argumento       | Formato                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------- |
| `serviceCode`   | `cTribNac` (6 dígitos, complemento `000`) ou código completo com o complemento municipal (9) |
| `competence`    | `AAAA-MM` (vira o dia 1) ou `AAAA-MM-DD`                                                     |
| `benefitNumber` | Opcional: número do benefício municipal (`nBM`), até 14 dígitos                              |
| `production`    | Opcional: repete as leituras no ADN de produção                                              |

O ADN exige o código do serviço como `II.SS.DD.CCC` (o `cTribNac` mais o
complemento do código municipal) e a competência em data ISO; o probe monta os
dois e recusa outras grafias com `INVALID_REQUEST` antes de abrir o cofre.
Caminhos, todos sob `https://<host>/parametrizacao/{IBGE}`:

| Consulta (`query`)   | Caminho                                      |
| -------------------- | -------------------------------------------- |
| `aliquota`           | `/{serviço}/{competência}/aliquota`          |
| `historicoaliquotas` | `/{serviço}/historicoaliquotas`              |
| `regimes_especiais`  | `/{serviço}/{competência}/regimes_especiais` |
| `retencoes`          | `/{competência}/retencoes`                   |
| `beneficio`          | `/{benefitNumber}/{competência}/beneficio`   |

Fonte: o Swagger da API, `/parametrizacao/docs/index.html` (contrato em
`/parametrizacao/swagger/v1/swagger.json`) nos hosts do ADN listados em
[APIs de produção restrita e produção](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao).
A página só abre com certificado de cliente; o Swagger dos contribuintes da
Sefin traz os mesmos caminhos sob `/parametros_municipais`, rota que a Sefin
restrita não serve mais (404 no convênio). O Guia de Utilização das APIs dos
contribuintes (v1.2, out/2025) ainda lista consultas de retenções e benefícios
por CPF/CNPJ; nenhum dos dois Swaggers as tem, e o probe não as faz.

Cada leitura volta em `parameters` com `source`, `query`, `host`, `path`,
`httpStatus`, `bytes`, `code` (erro de transporte saneado) e o corpo: `json`
quando cabe em 128 KiB e é um valor válido no Convex, senão `text` com até
128 KiB e `truncated`. Com 8 KiB, as retenções de Londrina (45.487 bytes no
ADN de produção, #830) voltavam cortadas, e leitura cortada não conclui nada;
acima de 256 KiB o transporte recusa a resposta. O corpo não entra em log.
Recusas do serviço também vêm com corpo, com o motivo em `mensagem` (400 para
formato, 404 sem dados). `Aliq` vem em percentual, numa lista por código completo com `DtIni`/`DtFim` de vigência.

### Conferência pelos parâmetros municipais

As regras escritas à mão cobrem só Campinas (ADR 0004); fora dela, o perfil
errado só aparecia na rejeição. A plataforma confere o perfil e o pedido com a
leitura que o probe de parâmetros guardou (#815), em qualquer município e
canal, Campinas inclusive: o validador da IMA também compara `pAliq` com a
regra municipal (L0006) e o `cTribMun` com o que o município parametrizou.
Nenhuma chamada nova vai ao fisco: o probe do operador continua a única
leitura, com a política e a auditoria acima.

- **O que se guarda.** Cada leitura de `aliquota` e `historicoaliquotas`
  grava em `nfseMunicipalParameters`, por mundo (`producao`, do ADN de
  produção; `producao-restrita`, do ADN restrito), município e código
  completo (`II.SS.DD.CCC`), as alíquotas como texto decimal exato com a
  vigência (`DtIni`/`DtFim`), a data da leitura, o operador e o SHA-256 das
  respostas. Uma leitura nova substitui a anterior do mesmo código. O código é
  `absent` só quando nenhuma resposta trouxe alíquota para ele e o
  `historicoaliquotas`, a consulta sem competência, respondeu 404 com o JSON
  do serviço (`mensagem`); um 404 de `aliquota` fala de uma competência só e
  não conta. Um corpo em outro formato não grava nada.
- **Até quando uma leitura vale.** Um período fechado (`DtFim`) é histórico e
  vale sempre. Um período aberto e um código `absent` valem até 31/12 do ano
  da leitura (Brasília): o aumento do ISS só vigora no exercício seguinte
  (CF, art. 150, III, "b" e "c"). Depois disso a leitura não conclui nada, e a
  emissão segue sem conferência até o probe ler de novo. Uma redução ou um
  código novo no meio do ano também pedem leitura nova; a mensagem da recusa
  traz a data da leitura usada.
- **Perfil.** Ao salvar, uma atividade com `cTribMun` cujo código completo a
  leitura de produção diz `absent` é recusada com
  `NFSE_MUNICIPAL_CODE_UNKNOWN`, que aponta a atividade e o campo e diz o
  código e a data da leitura. A leitura da produção restrita, de dados de
  teste, nunca recusa o perfil, nem a de produção feita num ano anterior ao
  do salvamento (veja acima até quando uma leitura vale). O perfil recusa o código mesmo quando a DPS
  da Sefin não o leva (sem `cTribMunAtSefin`), porque ele vai no canal de
  Campinas e quando a opção for marcada; o aceite confere só o código que a
  DPS declara.
- **Aceite.** Antes de reservar número, com a leitura do mundo do transporte:
  a da produção restrita para `producao-restrita`; a de produção para
  `producao` e para o sandbox simulado, que ensaia o que a produção recusaria.
  O código conferido é o que a DPS declara: com o `cTribMun` no canal de
  Campinas ou com `cTribMunAtSefin`; sem ele, com o complemento `000`.
  - `cTribMun` declarado e `absent`: `NFSE_MUNICIPAL_CODE_UNKNOWN`. Um `000`
    `absent` não recusa, porque a Sefin autorizou DPS sem `cTribMun` para
    códigos que o município só parametrizou com complemento.
  - Alíquota: comparada só quando o pedido a informa sob a regra municipal,
    isto é, não optante ou ME/EPP com o ISSQN fora do Simples (`regApTribSN`
    2 ou 3), sem regime especial (`regEspTrib` 0), e só quando um período da
    leitura cobre `dCompet`. Diferente:
    `ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH`, com o campo `issRate` e as duas
    alíquotas na mensagem. No Simples com o ISSQN dentro, a alíquota da
    retenção é a do próprio Simples e não se compara.
  - **Regime especial na Sefin.** Mesmo sem leitura, antes da reserva,
    o servidor recusa retenção com `ISSUANCE_WITHHOLDING_INVALID` e
    alíquota, inclusive se coincidir com a ordinária, com
    `ISSUANCE_ISS_RATE_NOT_ALLOWED`. As regras E0588 e E0604 constam na
    aba RN DPS_NFS-e do [Anexo I da documentação de produção](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual)
    nas versões 1.01 e 1.02. O canal próprio da IMA mantém sua regra.
  - **As leituras de regime, retenção e benefício não recusam (#874).** As leituras de
    produção de Campinas e Londrina (#830) e o
    [Guia do Painel Municipal](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-painel-administrativo-municipal-snnfse-v1.4-20261208.pdf)
    v1.4, seções 3.7 e 3.8, não sustentam uma recusa antes do fisco:
    - Em `regimesEspeciais`, na leitura de Londrina, a chave sob o serviço
      não era o código de `regEspTrib` (`"6"`); o guia dá a cada regra um
      identificador próprio, de 14 dígitos. Nenhuma das fontes consultadas
      descreve `situacao` 1, 2 e 3. O guia lista
      três configurações por regime (não admite, informado na DPS sem
      verificação, só para contribuintes ou serviços vinculados), mas sem
      os códigos; deduzi-los pela ordem da tela é palpite.
    - As retenções municipais dizem quando o tomador ou o intermediário
      devem reter, com serviços e responsáveis vinculados. A consulta
      por competência não traz esses responsáveis, e o guia não prevê
      regra que vede a retenção. `tiposRetencao` 2 (Campinas) coincide
      com o `tpRetISSQN` "retido pelo tomador", mas a regra depende do
      tomador, que a leitura não identifica.
    - A emissão não envia `nBM`.

    O guia (3.7) dá a entender que o próprio Sistema Nacional valida o
    regime declarado, salvo na configuração "informado na DPS sem
    verificação". Uma recusa
    local por palpite bloquearia uma nota que o fisco aceitaria. Por isso a
    plataforma não deduz admissão de um 404, proibição de uma lista vazia
    nem código de uma posição, e o probe não guarda essas listas nem
    inscrições de beneficiários. Uma recusa nova só entra com fonte que dê
    os códigos e casos positivos e negativos de cada correspondência.

  - Sem leitura, ou sem período que cubra `dCompet`, o aceite segue como
    antes. Uma leitura de ano anterior ao de `dCompet` só confere pelo
    período fechado que cobre `dCompet`; o período aberto e o código
    `absent` dela não concluem nada.
- **REST.** O contrato 9.0.0 não muda: os dois códigos internos respondem
  `400 ISSUANCE_ISS_RATE_INVALID` com `field: "issRate"` e
  `409 NFSE_ROUTE_PROFILE_INCOMPLETE` com `missing: ["cTribMun"]`, cada um com
  mensagem própria. O console mostra o detalhe com as alíquotas, o código e a
  data da leitura.
- **Snapshot.** A emissão congela a leitura usada em `municipalParameters`.

## Runbook

O procedimento do operador está em
[emissao-nfse.md](../operacao/emissao-nfse.md). A
[fase 3](../operacao/emissao-nfse.md#fase-3-produção-restrita) cobre a primeira
emissão em produção restrita. A
[fase 4](../operacao/emissao-nfse.md#fase-4-produção-fiscal) registra a
ordem até a primeira nota real no site (ADR 0013).

## Códigos de erro

Na API REST, campos do pedido respondem `400`; estado da empresa, do perfil, da
nota ou da numeração, `409`; liberação de produção, `403`. O status de cada código
está em `publicErrorStatus` (`packages/contracts/src/errors.ts`), e
`error.field` acompanha os erros de campo.

| Código                                           | Quando                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_API_KEY`                                | Chave ausente, revogada, expirada ou de projeto desativado (`401`)                                                                                                                                                                                                                                                                                                                                                                           |
| `ENVIRONMENT_DENIED`                             | `X-Environment` diferente do ambiente da chave                                                                                                                                                                                                                                                                                                                                                                                               |
| `SCOPE_DENIED`                                   | Chave sem `documents:issue` (emitir) ou `documents:cancel` (cancelar), ou papel sem escrita                                                                                                                                                                                                                                                                                                                                                  |
| `NOT_FOUND`                                      | Escopo inexistente, sem concessão, de outra organização/projeto/empresa, ambiente do deployment diferente ou `production` para empresa nunca liberada ou fora do site                                                                                                                                                                                                                                                                        |
| `ISSUANCE_PRODUCTION_DISABLED`                   | `production` com a liberação retirada (para emitir), bloqueada ou cortada pela chave geral, só depois de o acesso passar                                                                                                                                                                                                                                                                                                                     |
| `ISSUANCE_DEMONSTRATION_DENIED`                  | Empresa de demonstração                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `NFSE_PROFILE_REQUIRED`                          | Empresa sem perfil NFS-e                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `NFSE_ACTIVITY_NOT_FOUND`                        | `activityCode` fora do perfil vigente                                                                                                                                                                                                                                                                                                                                                                                                        |
| `NFSE_ROUTE_UNSUPPORTED`                         | Rota sem canal suportado, ou, em `production`, rota para outro canal que não a Sefin Nacional. Na REST, só código e mensagem; o motivo interno (`ROUTE_ABRASF`, `ROUTE_NO_RULE`, `ROUTE_PRODUCTION`, `ROUTE_NO_ADHESION`) só chega às funções internas. Na REST, também a exportação recusada por `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`, com mensagem própria                                                                                 |
| `NFSE_ROUTE_PROFILE_INCOMPLETE`                  | Rota `campinas-adn` sem `IM`, `cTribMun`, NBS, IBS/CBS ou a série na faixa, ou grupo `IBSCBS` obrigatório pelo Ato Conjunto 4/2026 sem a classificação da atividade, em qualquer canal (`missing` lista o que falta). Também o `cTribMun` da DPS que a [leitura dos parâmetros municipais](#conferência-pelos-parâmetros-municipais) diz não parametrizado (`NFSE_MUNICIPAL_CODE_UNKNOWN` nas funções internas, com `missing: ["cTribMun"]`) |
| `ISSUANCE_ISSUER_EMAIL_REQUIRED`                 | Pedido sem `issuerEmail` e perfil sem e-mail do prestador                                                                                                                                                                                                                                                                                                                                                                                    |
| `ISSUANCE_FIELD_INVALID`                         | Campo de texto, endereço (inclusive o do exterior, todo obrigatório), IBGE, CEP, país ou e-mail inválido (`field` aponta o campo); em `production`, também `description` com `[simular:`                                                                                                                                                                                                                                                     |
| `ISSUANCE_TAKER_DOCUMENT_INVALID`                | CPF ou CNPJ do tomador com dígito inválido                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ISSUANCE_TAKER_NIF_INVALID`                     | Tomador estrangeiro sem `nif` e sem `nifAbsence`, ou com ambos                                                                                                                                                                                                                                                                                                                                                                               |
| `ISSUANCE_TAKER_INVALID`                         | Mercado interno com tomador estrangeiro                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ISSUANCE_EXPORT_TAKER_REQUIRED`                 | Exportação com tomador nacional                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ISSUANCE_EXPORT_CURRENCY_REQUIRED`              | Exportação em BRL                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`             | Só nas funções internas (console, Stripe): exportação com o grupo `IBSCBS` obrigatório pelo Ato Conjunto 4/2026 (não optante desde 01/10/2026, ou 01/03/2027 nos subitens 1.03, 1.05, 1.09 e 16.01; Simples desde 01/01/2027, ou 01/03/2027 nesses subitens; redação do Ato Conjunto 7/2026), em qualquer canal; a classificação da exportação ainda não tem fonte oficial. Na REST, `409 NFSE_ROUTE_UNSUPPORTED` com mensagem própria       |
| `ISSUANCE_CURRENCY_INVALID`                      | Mercado interno em moeda estrangeira                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ISSUANCE_CURRENCY_UNSUPPORTED`                  | Moeda fora de BRL, USD, CAD, EUR e GBP                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ISSUANCE_AMOUNT_INVALID`                        | Valor não positivo, com mais de 2 casas ou em notação inválida                                                                                                                                                                                                                                                                                                                                                                               |
| `ISSUANCE_ISS_RATE_INVALID`                      | Alíquota fora de (0, 5], com mais de 4 casas ou com 3ª/4ª casa diferente de zero. Também a alíquota que não confere com a da [leitura dos parâmetros municipais](#conferência-pelos-parâmetros-municipais) vigente em `dCompet` (`ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH` nas funções internas, com `field: "issRate"`)                                                                                                                        |
| `ISSUANCE_ISS_RATE_REQUIRED`                     | Não optante ou retenção sem alíquota, em qualquer canal                                                                                                                                                                                                                                                                                                                                                                                      |
| `ISSUANCE_ISS_RATE_NOT_ALLOWED`                  | Optante do Simples sem retenção com alíquota (E0625; em Campinas, L0006 em 09/10/2026)                                                                                                                                                                                                                                                                                                                                                       |
| `ISSUANCE_ISS_NOT_LEVIED`                        | Alíquota na exportação                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ISSUANCE_WITHHOLDING_INVALID`                   | Retenção na exportação ou com tomador CPF                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ISSUANCE_COMPETENCE_INVALID`                    | Competência fora de `AAAA-MM`                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ISSUANCE_COMPETENCE_FUTURE`                     | Competência posterior ao mês da emissão                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ISSUANCE_DATE_INVALID` / `ISSUANCE_DATE_FUTURE` | `issueDate` ou `invoiceDate` inválida ou futura; `field` diz qual                                                                                                                                                                                                                                                                                                                                                                            |
| `ISSUANCE_INVOICE_DATE_REQUIRED`                 | Exportação sem `invoiceDate` quando a regra de câmbio usa a data da fatura                                                                                                                                                                                                                                                                                                                                                                   |
| `ISSUANCE_INVOICE_DATE_NOT_ALLOWED`              | `invoiceDate` no mercado interno ou com a regra pela data da emissão                                                                                                                                                                                                                                                                                                                                                                         |
| `CERTIFICATE_UNAVAILABLE`                        | Transporte real sem A1 ativo e válido da empresa                                                                                                                                                                                                                                                                                                                                                                                             |
| `ISSUANCE_PROBE_DISABLED`                        | `issuanceProbe.verify` ou `verifyIssued` fora da política do deployment (produção restrita no sandbox; empresa liberada ou retirada, no site, para `producao`)                                                                                                                                                                                                                                                                               |
| `IDEMPOTENCY_CONFLICT`                           | Mesma chave com outro pedido                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `DPS_NUMBER_EXHAUSTED`                           | Série chegou a 15 dígitos                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `CANCEL_REASON_INVALID`                          | Motivo com menos de 15 ou mais de 255 caracteres ou, em `production`, com `[simular:`. Também o motivo 1 em nota de Campinas, com `field` `reasonCode` (`CANCEL_REASON_NOT_ACCEPTED` nas funções internas)                                                                                                                                                                                                                                   |
| `ISSUANCE_NOT_CANCELLABLE`                       | Cancelamento de emissão não autorizada                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ISSUANCE_TRANSPORT_CHANGED`                     | Cancelamento com transporte do deployment diferente do que autorizou                                                                                                                                                                                                                                                                                                                                                                         |

Códigos da operação (em `operations.code` e na emissão rejeitada):
`ADN_REJECTED`, `ADN_UNAVAILABLE`, `ADN_RATE_LIMITED`, `ADN_ACCESS_DENIED`,
`TRANSPORT_UNCERTAIN`, `RESPONSE_UNREADABLE`, `HTTP_UNEXPECTED`,
`DPS_ALREADY_EXISTS`, `CONSULT_INCONCLUSIVE`, `TRANSPORT_FAILED`,
`NFSE_DOWNLOAD_PENDING`, `NFSE_DPS_MISMATCH`, `PTAX_UNAVAILABLE`,
`ISSUANCE_TRANSPORT_DISABLED`, `ISSUANCE_RESEND_BLOCKED` (reenvio em produção
com o gate desligado), `ISSUANCE_TARGET_INVALID` (origem fora da lista fixa de
produção),
`ISSUANCE_CHANGED`, códigos locais do pacote (`DPS_FIELD_INVALID`,
`DPS_SCHEMA_INVALID`, `EVENT_FIELD_INVALID`, `EVENT_SCHEMA_INVALID`,
`DPS_ID_MISMATCH`, `ENVIRONMENT_MISMATCH`...) e os genéricos de
[OPERATIONS.md](OPERATIONS.md). Os locais são definitivos e nada é
transmitido:

| Código                 | Quando                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `DPS_FIELD_INVALID`    | Campo da DPS vazio, longo ou fora do formato, como `verAplic` acima de 20 ou endereço do exterior incompleto (snapshot anterior à regra) |
| `DPS_SCHEMA_INVALID`   | DPS montada em desacordo com o XSD oficial; a rejeição traz o elemento e a regra                                                         |
| `EVENT_FIELD_INVALID`  | Campo do pedido de cancelamento inválido                                                                                                 |
| `EVENT_SCHEMA_INVALID` | Pedido de cancelamento em desacordo com o XSD oficial                                                                                    |

## Divergências com a ADR 0004

- **Webhooks.** A ADR prevê eventos de emissão autorizada, rejeitada, cancelada
  e "em reconciliação". Não há evento de reconciliação: ela é estado da
  operação (`operationState: reconciling`), não transição da nota, e repetiria
  a cada tentativa. Em troca existe `issuance.cancellation_rejected`, porque a
  rejeição de um cancelamento muda o que o integrador pode fazer.
- **Reconciliação do cancelamento.** A ADR prevê consulta da NFS-e. O pacote não
  tem consulta de eventos; a reconciliação reenvia o pedido persistido, cujo Id
  é determinístico e cuja repetição volta como "evento já registrado".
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
  RFB/CGIBS 7/2026, posterior à ADR, adiou o Simples para 01/03/2027 nos
  subitens 1.03, 1.05, 1.09 e 16.01. Para a Freecorps (01.05), isso bloqueia a
  exportação a partir das competências de 03/2027 até a resposta.

## O que não está provado

Em 02/11/2026, a fase 3 provou a exportação na Sefin Nacional: uma NFS-e de
exportação do Simples de Campinas (C6), com tomador sem NIF, foi autorizada e
cancelada na produção restrita, com a DPS no leiaute da NT 009
(evidência). Em 16/11/2026, outra, com tomador com NIF (`toma/NIF`), também
foi autorizada e cancelada ali, pedida pela REST hospedada, e o probe leu o
404 de DPS ausente com o JSON de ausência na Sefin restrita e na IMA
([evidência](../v1.0/evidence/244/2026-11-16/README.md)). Antes, em 09/10/2026,
a fase 3 provou uma nota doméstica de Simples sem retenção no
canal de Campinas, autorizada e cancelada na homologação da IMA com o A1 do
cofre (evidência): mTLS real na Sefin restrita e na
IMA, RSA-SHA1 na DPS e no evento, os caminhos `{base}`, `{base}/dps/{id}`,
`{base}/{chave}` com a chave de 50 dígitos e `{base}/{chave}/eventos` da IMA,
a reconciliação e a retomada da operação incerta, a PTAX real do BCB, os
parâmetros municipais e a adesão no ADN restrito e de produção e o DANFSe
gerado de uma NFS-e real. O que segue continua sem prova real:

- A [conferência pelos parâmetros municipais](#conferência-pelos-parâmetros-municipais)
  (#815) só tem prova com leituras fictícias. O formato de `aliquota` vem de
  uma resposta real do ADN restrito; o de `historicoaliquotas` e o 404 "sem
  dados" dele, que marca o código `absent`, não foram vistos numa resposta
  real. Que a Sefin rejeite a alíquota ou o código que a conferência recusa,
  e aceite o que ela deixa passar, também não está provado fora de Campinas.
- A produção além de uma nota: em 08/12/2026, uma NFS-e de teste de
  exportação do Simples de Campinas, com tomador sem NIF, foi autorizada pela
  Sefin Nacional de produção pelo site, achada única pelo `verify_issued` e
  cancelada (#6). Ela foi pedida pelo console. Em 09/12/2026, outra igual foi
  pedida e cancelada pela REST hospedada, com a chave de um projeto de API, e
  os webhooks `issuance.authorized` e `issuance.cancelled` chegaram ao
  receptor de referência, que conferiu a assinatura, leu a nota pela REST e
  não repetiu o efeito no reenvio (#388,
  [roteiro](../operacao/emissao-nfse.md#webhook-ao-app-consumidor)). Nenhuma
  emissão de produção passou pelo SDK fora desse receptor. Nenhuma nota
  doméstica, com NIF ou de outro município saiu em produção, e nenhuma
  operação real passou pela reconciliação depois de um timeout; os testes
  cobrem esses casos com A1 sintético e a Sefin substituída. Também fica sem
  prova a leitura do evento de cancelamento por outra consulta (#387).
- Adesão do município (#814): a leitura automática do ADN e a recusa do não
  optante antes do número só rodaram com o ADN substituído e A1 sintético.
  Nenhuma leitura automática foi ao ADN real, e nenhuma DPS de não optante de
  município com `aderenteEmissorNacional` 0 foi à Sefin de produção para
  confirmar que ela rejeita (E0039) depois de 01/11/2026.
- Exportação na IMA: a DPS de exportação passa no XSD e volta com E0187, com
  ou sem NIF. Ela atende à regra 234, mas o `cIndOp` 100501 contraria o
  Anexo VII v1.03.00 para adquirente no exterior; a causa não foi
  identificada (veja [Canal de Campinas](#canal-de-campinas)). Nenhuma
  exportação foi autorizada. A exportação de não optante pelo `campinas-adn`,
  que continua nesse canal depois de 01/11 (C2 a C4), não tem prova e
  provavelmente volta com o mesmo E0187.
- Sefin Nacional de produção: só a DPS de teste de 08/12/2026 foi a ela, no
  pacote v1.01-20260209. Na produção restrita, a
  primeira DPS (02/11/2026, série 2 nº 100000) voltou com E1235 porque seguia
  o pacote de produção v1.01-20260209; com o leiaute da NT 009
  ([XSD oficial antes de assinar](#transmissão-e-reconciliação)), a seguinte
  foi autorizada e cancelada; em 16/11/2026, a exportação com tomador com NIF
  também. Em 08/12/2026, a consulta que a reconciliação faz, a da DPS pelo
  Id, achou na Sefin restrita as três DPS da série 2 já canceladas, com a
  chave gravada e a NFS-e com o mesmo Id (`verifyIssued`,
  [evidência](../v1.0/evidence/244/2026-12-08/README.md)). Fica sem prova o
  timeout real na Sefin: o prazo do transporte é fixo no código, e induzir o
  timeout no deployment hospedado pediria publicar código ou falhar a rede.
  As operações reais terminaram na primeira tentativa, sem passar pela
  reconciliação. A Sefin de produção (`tpAmb` 1)
  continua no pacote v1.01-20260209, o da Documentação Atual; se ela adotar a
  NT 009 antes da fase 4, a DPS de produção também precisa trocar de leiaute
  (pré-condição 6 do
  [runbook](../operacao/emissao-nfse.md#pré-condições-para-a-primeira-liberação)).
  Em 02/11 e em 16/11/2026, o ADN de produção dava
  `aderenteEmissorNacional` 0 para Campinas, como em 09/10; uma notícia do Portal NFS-e de
  28/09/2026 indica, como hipótese sem prova, que a partir de 01/11/2026 o
  Simples pode usar os emissores nacionais independentemente da opção do
  município. O flag e o E0039 depois de 01/11/2026 são dados a colher
  ([adesão e E0039](../operacao/emissao-nfse.md#8-prova-da-exportação-na-sefin-a-partir-de-01112026)),
  e a pré-condição de adesão da fase 4 não muda. Os testes cobrem a Sefin com
  A1 sintético e transporte substituído, inclusive a exportação do Simples de
  Campinas desde 01/11 com NIF e `cNaoNIF` 1 e 2, no XSD oficial; o roteiro da
  prova real está em
  [emissao-nfse.md](../operacao/emissao-nfse.md#8-prova-da-exportação-na-sefin-a-partir-de-01112026).
  A IM nunca vai à Sefin (E0120), na premissa não verificada de que a empresa
  não tem registro complementar no CNC de Campinas; se tiver, a Sefin
  responde E0116 (ou E0084) e o envio da IM precisa mudar.
- IBS/CBS na Sefin: a DPS leva o grupo `IBSCBS` pelas datas do Ato Conjunto
  4/2026 ([Grupo IBSCBS](#grupo-ibscbs)), mas nenhuma DPS com o grupo foi
  enviada à Sefin: os testes provam o XSD com o fisco simulado. Os códigos
  `100501`/`000`/`000001` do perfil vêm da homologação de Campinas. Em
  08/12/2026, as consultas de correlação da calculadora da RFB, que a Sefin
  consulta, deram esses códigos para a NBS 1.1103.22.00 com fato gerador em
  2027, mas a validação de `cIndOp` da mesma calculadora recusou o par com
  `cTribNac` 010501: a conferência é inconclusiva até uma DPS com o grupo ir
  à Sefin. Não foram conferidos para o não optante. A exportação com o grupo obrigatório fica recusada, como **limite
  com data**: para a Freecorps (01.05), a partir das competências de 03/2027,
  pelo Ato Conjunto RFB/CGIBS 7/2026. A
  mesma calculadora só correlaciona essa NBS ao `cIndOp` 100501, de adquirente
  no País, e à classificação 000001; o Anexo VIII v1.02.00 (26/10/2026) também
  não traz linha de adquirente no exterior
  ([evidência](../v1.0/evidence/244/2026-12-08/README.md#classificação-ibscbs-da-exportação)).
  A recusa cai com a resposta oficial pedida na #6 ou quando a calculadora
  correlacionar a NBS a um `cIndOp` de exportação.
- O formato de sucesso do envio à IMA: o envio autorizado virou
  `RESPONSE_UNREADABLE` antes de existir o diagnóstico, e a tentativa não tem
  `diagnostic`. A reconciliação resolve o desfecho; o `diagnostic` da próxima
  emissão mostrará o formato.
- O critério do 404 na Sefin de produção: em 16/11/2026, a Sefin restrita e a
  IMA responderam ao probe 404 com o JSON de ausência (`not-found`); falta a
  Sefin de produção, que só o probe de produção no site consulta.
- Outros perfis no canal de Campinas: os códigos IBS/CBS e a exigência de
  valores IBS/CBS de não optante não foram conferidos. A retenção também não
  foi autorizada: para 01.05.01.001, a L0009 diz que o serviço não está
  sujeito a ela.
- A `<IM>` não resolveu a L0006 (a mesma rejeição veio com e sem ela) e foi na
  nota autorizada. Desde dezembro de 2026 a IMA a exige (E0116), segundo a
  equipe da Prefeitura, e a plataforma a pede no perfil (#970). Que a IMA aceite
  a DPS com ela depois dessa mudança não foi provado.
- O XSD é condição necessária, não suficiente: as regras de negócio do Anexo I
  (E0xxx) só o fisco aplica. O padrão oficial de `serie` (`TSSerieDPS`) traz
  `^` e `$`, que o XSD trata como caracteres; o catálogo de runtime tira as
  duas âncoras (registro no manifesto). Que o validador do fisco leia o padrão
  da mesma forma é inferência: a DPS real com série 20001 foi autorizada.
- O DANFSe no modelo da NT SE/CGNFS-e nº 008 v1.02 (14/07/2026): cada campo
  obrigatório foi conferido contra a tabela da norma; o rótulo é provado pelo
  texto do PDF e o valor pela leitura do XML, ambos de XML sintético
  (`packages/fiscal-nfse/danfse.test.ts`), com as divergências registradas no
  [README](../../packages/fiscal-nfse/README.md#danfse) (fontes, logomarca,
  margem, tamanho do QR, nome de município fora do XML, canhoto e marca de
  cancelada). Nenhuma NFS-e real passou pelo modelo novo: os PDFs das notas
  reais já geradas são do leiaute anterior, e o grupo `IBSCBS` da NFS-e
  devolvido pela Sefin não foi conferido no DANFSe. O rótulo e o nome do
  arquivo do download pelo console têm só teste de componente.
- REST, SDK e webhooks de emissão, inclusive o download do DANFSe pela REST e
  pelo SDK, foram provados com `convex-test`, transporte simulado e destinos
  sintéticos (`platform/convex/issuanceRest.test.ts`, `packages/sdk/index.test.ts`).
  Em 16/11/2026, a REST hospedada criou, consultou e cancelou uma emissão na
  produção restrita e baixou o XML da DPS e da NFS-e. Em 09/12/2026, a
  entrega de webhook de emissão a um receptor real foi provada em produção
  (#388). O SDK fora do receptor de referência e o download do DANFSe pela
  REST continuam sem prova.
- O gate de produção diante de um chamador com acesso: nenhum deployment é
  `production`, e o teste simula um (substituindo
  `requirePlatformEnvironment`) para provar que o acesso vem antes do gate.
