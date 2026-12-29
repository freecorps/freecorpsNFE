# Monitoramento da produção

Quatro avisos chegam ao dono sem que ninguém abra um painel
([#665](https://github.com/freecorps/freecorpsNFE/issues/665),
[#682](https://github.com/freecorps/freecorpsNFE/issues/682)), e um quinto
chega a quem usa o console:

| Aviso                                       | Quem detecta                                                   | Como chega                                          |
| ------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------- |
| [Erro inesperado](#erro-inesperado)         | O console, o Worker e a REST do Convex, no momento da falha    | E-mail aos endereços de `FNFE_CAPTURE_ALERT_EMAIL`  |
| [Site fora do ar](#site-fora-do-ar)         | O workflow `Uptime monitor`, de fora da Cloudflare e do Convex | Issue com a label `uptime-alert`, atribuída ao dono |
| [Deploy vermelho](#deploy-vermelho)         | O workflow `Deploy alert`, ao fim de cada `Deploy production`  | Issue com a label `deploy-alert`, atribuída ao dono |
| [CI vermelho na main](#ci-vermelho-na-main) | O workflow `CI alert`, ao fim do CI de cada push na `main`     | Issue com a label `ci-alert`, atribuída ao dono     |
| [Aba antiga](#aba-antiga)                   | O próprio console, ao voltar à aba e a cada 15 minutos         | Faixa no rodapé do console, para quem está nele     |

Todos usam só o que já existe: o e-mail de operação dos alertas da captura
([e-mail](email.md#aviso-fora-do-console)), o Convex, o Worker e o GitHub
Actions. Nenhuma conta ou serviço novo. O cliente vê o mesmo monitor na
[página de status](#página-de-status).

## Erro inesperado

### O que é relatado

- **Console.** Uma tela que quebrou (`componentDidCatch` e `defaultOnCatch`
  do router), uma exceção fora do React (`error`) e uma promessa rejeitada sem
  tratamento (`unhandledrejection`). Quando o React recupera a renderização
  e publica o erro #520 com uma exceção em `cause`, o console aplica os
  filtros e o saneamento à exceção original. Uma função do Convex que falhou sem
  resposta do domínio aparece no navegador como `Server Error` e é relatada
  como erro do backend, com o nome da função.
- **Worker.** Uma exceção do próprio Worker de produção
  (`deploy/selfhost/worker.ts`), com a parte que falhou: `api`, `auth`,
  `errors` ou `asset`. No host da API, o cliente recebe 503 `UNAVAILABLE` no
  corpo de erro da API; quem navega no Painel, uma página de erro em português
  com status 500; as outras chamadas do Painel, 500 com
  `{"code":"WORKER_ERROR"}` (#1266). A referência que a pessoa informa ao
  suporte é o `requestId` da linha `worker_exception`, visível só ao vivo: o
  Worker não grava logs. Depois, case o horário e a parte com o e-mail do erro.
- **Convex.** Uma exceção da REST que não é `ConvexError`
  (`lib/externalHttp.ts`), com o nome da rota do contrato, e a varredura da
  camada fria que parou e foi reiniciada (`ColdTierSweepStopped`) ou que não
  roda por configuração inválida do bucket (`ColdTierMisconfigured`,
  [o que fazer](camada-fria.md#varredura-parada)), o
  [pagamento retido](#pagamento-retido) e o
  [expurgo de encerramento atrasado](#expurgo-de-encerramento-atrasado).

Não são relatados: recusa do domínio (`ConvexError`, como `NOT_FOUND` ou
`ACCESS_DENIED`), queda de rede ou da conexão com o Convex, chunk que não
chegou e script de outra origem, como uma extensão do navegador. O Worker de
validação não relata.

### O que o relato leva

Origem, tipo do erro, rota-modelo do console
(`/_authenticated/app/$organizationSlug/documents`, nunca o endereço), função
do Convex ou rota da REST, quadro do bundle (`assets/main-abc.js:1:2345`) e
revisão (o Worker não a conhece: o e-mail dele diz "desconhecida"). A mensagem só vai quando é uma frase conhecida do motor JavaScript
sobre um nome do código, como
`documents.map is not a function` ou
`Cannot read properties of undefined (reading '…')`, sem dígitos e sem a
chave lida ou gravada, que pode ser um valor do momento (`obj[slug]`). Qualquer outra vai sem
mensagem: o motor interpola valores em outras frases
(`Cannot convert <valor> to a BigInt`), e um erro próprio pode ter sido
montado com o nome de uma empresa. O saneamento é o mesmo no navegador, no
Worker e no Convex (`engineMessage` e `parseErrorReport`, em
`platform/error-report.ts`). Nada de corpo, cabeçalho, cookie, IP, CNPJ, XML
ou segredo.

### Caminho

1. O console manda o relato a `/api/errors` do próprio endereço por `fetch`
   com `keepalive` (`apps/console/src/lib/error-report.ts`), no máximo cinco
   por carga da página. Não por `sendBeacon`: sob o `Referrer-Policy:
   no-referrer` do site, o beacon sai com `Origin: null` e o Worker o recusa.
2. O Worker confere a origem e o tamanho (4 KiB), saneia, assina o corpo com o
   segredo do proxy e entrega a `/errors` do Convex depois de responder `204`
   (`apps/console/error-relay.ts`).
3. O Convex aceita só o relato assinado numa instalação com proxy assinado
   (fora dela, `/errors` responde `404`), limita a 10 relatos por minuto por
   cliente e grava uma linha por erro distinto em `platformErrors`
   (`platform/convex/platformErrors.ts`). A REST grava direto, sem passar pelo
   Worker.
4. O primeiro registro de um erro manda um e-mail com o assunto
   `[Freecorps NF-e] Erro inesperado no <console|Worker|backend>: <tipo> em <onde>`.
   Manda de novo quando o erro volta depois de um dia sem ocorrência, ou na
   ocorrência seguinte quando o último e-mail não saiu (teto da hora,
   endereço ausente, recusa do provedor ou entrega que não rodou em uma hora).
   O relato do navegador leva `[navegador]` no assunto: ele não é autenticado
   e qualquer pessoa pode mandá-lo.

Cada linha tem um canal: `browser` (o console, sem autenticação, relatado pelo
Worker) ou `server` (o Worker e o Convex). Cada canal tem os próprios tetos: 50
erros novos por hora (o resto fica só na linha de log `platform_error` com
`dropped`) e 10 e-mails por hora (o resto fica `suppressed`). Qualquer pessoa
pode mandar relatos falsos pelo console e encher os tetos do canal `browser`
por uma hora; os do `server` continuam valendo, e o e-mail diz
"Relatado por: navegador, sem autenticação" nesses casos. Sem
`FNFE_CAPTURE_ALERT_EMAIL`, a linha fica `unconfigured`. Um e-mail sem
resposta do provedor fica `uncertain` e não é reenviado. A linha sai 30 dias
depois da última ocorrência.

### Ao receber o e-mail

1. A revisão diz qual SHA falhou; o quadro do bundle aponta o arquivo e a
   posição no build desse SHA. O tipo e a rota-modelo costumam bastar para
   achar a tela.
2. Para o backend, abra os logs do deployment `prod` no painel do Convex,
   filtrando pela função ou pela rota no horário de "Primeira vez".
3. A tabela `platformErrors` do painel do Convex mostra todas as linhas, com
   `count`, `firstAt` e `lastAt`; ela não tem dado de cliente.
4. Corrija numa PR. O erro que voltar depois de um dia sem ocorrência manda
   outro e-mail, e o mesmo defeito num chunk que a publicação mudou é uma
   linha nova, com novo aviso: o quadro do bundle faz parte da identidade do
   erro.

### Pagamento retido

`HeldPayment`, `ClosedOrganizationHeldPayment` e `HeldPaymentReminder` não são
defeitos: um pagamento recebido espera uma pessoa. No primeiro, a organização está aberta e não
contrata pelo cartão até alguém resolver (#1333). No segundo, o owner a encerrou
com o pagamento retido, ou ele ficou assim depois do encerramento (#1312). O
terceiro é o [lembrete diário](../plataforma/BILLING.md#lembrete-diário) de que
algum continua sem solução há mais de um dia (#1432). Rode
`operatorSummary:heldPayments`, faça o acerto e marque com `billing:resolveReview`
([como](../plataforma/BILLING.md#pagamento-retido-e-encerramento)). Cada
conjunto de pagamentos retidos é um aviso próprio, mesmo no mesmo dia, e o
e-mail que não sai (teto da hora, endereço ausente, recusa do provedor) tem
novas chances nas horas seguintes e, depois, no lembrete de cada dia. A lista
mostra o pagamento mesmo sem e-mail.

### Cobrança que o Stripe não deixa parar ou conferir

`BillingStopFailed` e `BillingConferenceFailed` também não dizem de quem é.
Costumam ser a chave: inválida, ausente ou sem uma
[permissão](../plataforma/BILLING.md#configuração) (`STRIPE_403_…` na lista).
Corrija a chave antes de repetir.

- **`BillingStopFailed`:** as repetições de uma parada acabaram, e o Stripe
  ainda pode cobrar o cliente. O assunto diz qual foi, e nada a repete sozinho.
  Enquanto alguma assinatura seguir sem parar, `BillingStopReminder` lembra uma
  vez por dia, um e-mail só para todas (#1523).
  Rode a lista dela e repita cada linha com `bunx convex run`, os ids da lista e
  `attempt: 0`:

  | No assunto                  | Lista                              | Repetir com                 |
  | --------------------------- | ---------------------------------- | --------------------------- |
  | `billing:stopForClosure`    | `billing:closureStopFailures`      | `billing:stopForClosure`    |
  | `billing:stopTermRenewal`   | `billing:subscriptionStopFailures` | `billing:stopTermRenewal`   |
  | `billing:stopBlockedAnnual` | `billing:subscriptionStopFailures` | `billing:stopBlockedAnnual` |
  | `billing:expireCheckout`    | `billing:checkoutExpiryFailures`   | `billing:expireCheckout`    |

- **`BillingConferenceFailed`:** a conferência de uma organização falha há mais
  de cinco horas, e com ela o que depende dela, como anular a mensalidade
  substituída. `billing:conferenceFailures` lista as organizações e a causa. Ela
  se repete sozinha a cada seis horas; `billing:sync` com `organizationId` a
  adianta. Há um aviso por causa, não por organização: uma chave quebrada falha
  em todas.

### Expurgo de encerramento atrasado

`ClosurePurgeOverdue` diz que o expurgo de uma organização encerrada não
terminou no prazo (`purgeBy`). Quem vê é a
[varredura de recuperação](../plataforma/OPERATIONS.md#varredura-e-alertas-de-operação),
que não faz parte da cadeia do expurgo. O e-mail não diz de quem é, e cada
encerramento tem o próprio aviso, com um e-mail só. A varredura avisa os dez
mais atrasados; numa falha que pare mais de dez, os outros só avisam quando
esses terminam, e a lista completa é a do passo 1. O
vigia não apaga nem retoma nada.

1. `organizationClosure:decisions` lista os encerramentos, com ids, estado e
   prazos. O atrasado está em `closing` ou `purging` com `purgeBy` no passado.
2. `retentionRecovery:inspect` com `{"phase":0,"cursor":null}`, seguindo `next`
   enquanto `phase` for 0: `missing` maior que zero é uma cadeia parada, de um
   expurgo ou da guarda de uma organização já expurgada. Zero em todas as
   páginas é um expurgo ainda em lotes, ou à espera do [arquivo econômico](arquivo-economico.md) em `deleting` ou
   `restoring`.
3. Com a cadeia parada, ache a exceção de `organizationClosure:purge` no painel
   do Convex e corrija a causa numa PR. Só então rode
   `retentionRecovery:recover` com `{"phase":0,"cursor":null}`, que a retoma.
4. O aviso cessa quando o expurgo termina: `closures` de
   `operatorSummary:stopped` (todos os ainda não expurgados, também os no prazo) deixa de contar o encerramento, e a linha de
   `platformErrors` para de somar e sai em 30 dias.

## Site fora do ar

O workflow `Uptime monitor` (`.github/workflows/uptime-monitor.yml`) roda por
`workflow_dispatch` a cada 5 minutos, disparado pelo Cron Trigger do Worker de
produção, e pelo próprio `schedule` de 5 minutos, que fica de reserva. O
agendador do GitHub descarta disparos: em dezembro de 2026, o `schedule`
sozinho rodou 2 vezes em cerca de 34 horas. O `workflow_dispatch` não passa
por esse agendador. Ele lê
`https://api.nfe.freecorps.com.br/health` (espera `status: "ok"` e um SHA),
`https://nfe.freecorps.com.br/build.json` (espera um SHA) e
`https://nfe.freecorps.com.br/api/auth/ok` (espera `ok: true`), os endereços
de `deploy/platform-release.json`, com três tentativas de 15 segundos, 20
segundos uma da outra (`scripts/triage/uptime-monitor.mjs`). O último passa
pelo proxy assinado do Worker e pelo limitador do Convex até o Better Auth,
sem a lógica de sessão: falha só nele, com o `/health` de pé, aponta o proxy
ou a autenticação.

- Algum endereço fora nas três tentativas: abre a issue
  `Alerta: site fora do ar` com a label `uptime-alert`, atribuída ao dono, com
  o status de cada endereço e um comentário HTML com as partes fora, que a
  [página de status](#página-de-status) lê. Com a issue já aberta, não comenta
  de novo.
- Tudo de volta: comenta uma vez e fecha a issue.
- O run termina verde nos dois casos: o aviso é a issue.
- `--dry-run` só lê e imprime, com `GITHUB_TOKEN` e `GITHUB_REPOSITORY` no
  ambiente.

O `/health` responde `ok` só depois de uma leitura no banco
(`platform/convex/health.ts`): uma mutation que lê no máximo uma linha de
`validationProbes`, tabela sem dado de cliente, e não grava nada. Mutation e
não query, porque o resultado de uma query pode vir do cache enquanto a tabela
não muda. Com o banco sem responder, o `/health` devolve `503` com
`{"status":"unavailable"}`; com a configuração inválida,
`{"status":"misconfigured"}`. Nenhum dos dois diz o erro.

### Disparo pelo Worker

O Worker de produção tem o Cron Trigger `*/5 * * * *`
(`releaseWorker` em `scripts/lib/platform-release.mjs`). A cada disparo, ele
pede um run do `Uptime monitor` na `main` do repositório de
`UPTIME_REPOSITORY` (`apps/console/uptime-dispatch.ts`). A sonda continua no
GitHub, de fora da Cloudflare e do Convex; o Worker só agenda.

- O token fica no segredo `UPTIME_DISPATCH_TOKEN` do Worker: um token
  fine-grained com dono do recurso na organização `freecorps` (que pode
  pedir a aprovação do token), só para este repositório, com a permissão
  `Actions: Read and write` e nada mais, criado por quem tem escrita no
  repositório. Um token com dono pessoal recebe `404`. Um token com validade
  vence sem aviso e devolve o monitor ao `schedule`: anote a data de troca. O deploy não o exige nem o apaga.
  Sem ele, o cron não faz nada e só o `schedule` do GitHub roda.
- Para pôr ou trocar o token:
  `bunx wrangler secret put UPTIME_DISPATCH_TOKEN --name <worker de deploy/platform-release.json>`,
  com a conta da Cloudflare da produção.
- Recusa do GitHub aparece no log do Worker (`bunx wrangler tail` ou Real-time
  Logs no painel da Cloudflare; o Worker não grava logs) como
  `uptime_dispatch refused status=<código>` (401: token vencido ou revogado;
  403 ou 404: token sem a permissão). GitHub sem resposta em 15 segundos
  aparece como `uptime_dispatch timeout`, e sem conexão, como
  `uptime_dispatch unreachable`. O log nunca traz o token nem a resposta.
- Com a Cloudflare fora, o cron também para; o `schedule` do GitHub é a
  reserva, no melhor esforço.

### Ao receber a issue

1. Abra os endereços da tabela. `HTTP 5xx` no `/health` com o console de
   pé aponta o Convex (`unavailable`: o banco; `misconfigured`: as variáveis
   do deployment); API e console fora juntos apontam a Cloudflare ou o DNS.
2. Confira o último run de `Deploy production` e o status da Cloudflare e do
   Convex.
3. A issue fecha sozinha na primeira verificação com tudo de volta. Ela é
   pública e aparece na página de status: o diagnóstico vai num comentário
   sem dado de cliente.

## Página de status

`https://nfe.freecorps.com.br/status` mostra a quem avalia ou usa a plataforma
se a API REST, o painel e o login respondem, e os incidentes dos últimos 90
dias (#821). A fonte dessas partes é o `Uptime monitor`: cada issue
`uptime-alert` é um incidente, aberto e encerrado pela sonda, sem passo manual;
o último run verde do workflow na `main` é a "última verificação". Os
autorizadores fiscais têm fonte própria, descrita abaixo (#900).

- **Caminho.** A página lê `/status.json` do Worker de produção
  (`apps/console/status-feed.ts`), que lê as issues e o run na API do GitHub,
  com o `UPTIME_DISPATCH_TOKEN` quando o Worker o tem, e guarda a resposta por
  5 minutos no cache da borda; a falha do GitHub, por 1 minuto. O navegador
  não guarda cópia. Uma queda chega à página até 5 minutos depois de o alerta
  abrir. O cache é por
  local da Cloudflare e o token é o mesmo do disparo: um TTL menor deixaria a
  página gastar o limite de 5.000 leituras por hora de que o disparo precisa.
  Se o limite apertar, dê à página um token próprio, só de leitura. O Convex
  só entra no cartão dos autorizadores: com o backend fora, o cartão diz que
  não conseguiu ler, e o resto da página continua dizendo o que o monitor viu.
  Sem o token, a página depende do `schedule` do GitHub, que roda de horas em
  horas, e quase sempre diz que não há verificação recente; as leituras vão
  sem autenticação e podem esbarrar no limite do GitHub, e então a página diz
  que não conseguiu ler o status.
  Sem `UPTIME_REPOSITORY` (validação, instalação de outro operador), o
  `/status.json` responde `404` e a página diz que a instalação não publica
  status.
- **O que ela afirma.** Alerta aberto é "fora do ar" nas partes que ele lista.
  Sem alerta e com verificação nos últimos 20 minutos, "operando". Sem
  verificação nesse prazo, ela diz que não há verificação recente, em vez de
  afirmar que está tudo no ar. O prazo cobre o ciclo de 5 minutos, a fila do
  runner e a cópia de 5 minutos da borda.
- **Autorizadores fiscais.** O Worker lê `GET /status/authorities` do Convex
  (`BACKEND_SITE_URL`) junto com o GitHub e guarda os dois na mesma cópia da
  borda. A Sefin Nacional (emissão de NFS-e) e a Distribuição DF-e (captura de
  NF-e) se medem pelas chamadas que a própria plataforma faz em produção, nunca
  as de homologação ou do simulador
  (`platform/convex/lib/authorityHealth.ts`). Conta como falha só o que mostra
  o autorizador sem responder: timeout, falha de conexão, HTTP 5xx e, na
  distribuição, cStat 108 ou 109. Recusa da própria plataforma (host, cofre,
  certificado), resposta que o parser não lê e rejeição de nota não contam. A
  contagem é por empresa, para que um A1 recusado ou as retentativas de uma
  empresa não falem pelo autorizador: com menos de duas empresas na última
  hora, a página diz "sem dados". Uma empresa falha quando a maioria das
  chamadas dela nos 15 minutos que terminam na última chamada falhou: respostas
  antigas não escondem a queda, uma resposta nova limpa a falha, e a empresa
  que parou de chamar (a captura espera uma hora depois de um timeout) mantém o
  último veredito em vez de passar por saudável; com duas ou mais falhando e pelo menos metade das que
  chamaram na hora, "instável". A rota devolve só o estado, nunca contagens,
  e o argumento da consulta muda a cada 5 minutos, então o Convex responde do
  cache entre uma chamada gravada e outra. Um autorizador
  instável que pede aviso público continua sendo incidente manual.
- **Incidente publicado à mão.** Para o que a sonda não vê (lentidão, janela
  planejada, autorizador fora), abra uma issue com a label `status-incident`:
  o título aparece na página, com início na abertura e fim no fechamento. Só
  quem tem acesso de triagem aplica label, então issue aberta por outra pessoa
  não chega à página. Não use `uptime-alert` à mão: a sonda fecharia a issue
  na verificação seguinte.
- **Cloudflare fora.** A página é servida pelo mesmo Worker e cai junto; o
  aviso ao dono continua pela issue.

### Meta de disponibilidade e prazo do suporte

Em 18/12/2026 o mantenedor decidiu que a página não publica meta de
disponibilidade nem prazo de primeira resposta do suporte: o monitor tem
poucas semanas de histórico, e o suporte segue "sem prazo garantido"
([e-mail](email.md#caixas)). A decisão volta quando houver 90 dias
de verificações para medir a disponibilidade real.

## Deploy vermelho

O workflow `Deploy alert` (`.github/workflows/deploy-alert.yml`) roda quando
um run de `Deploy production` da `main` termina
(`scripts/triage/deploy-alert.mjs`).

- Run em `failure` ou `timed_out`, ou cancelado durante o passo que publica
  (é como termina o job que estoura `timeout-minutes`): abre a issue
  `Alerta: deploy de produção falhou` com a label `deploy-alert`, atribuída
  ao dono, com o commit e o link do run. Com a issue já aberta, comenta nela:
  cada deploy vermelho é um commit diferente.
- Run verde do topo da `main`, com o job de publicação concluído: comenta e
  fecha a issue aberta. O push que não publica nada repete o smoke da revisão
  servida antes de sair verde. Não fecham: o run verde cujo job foi pulado
  (dispatch com SHA diferente do aprovado) e o run antigo reexecutado, que
  deixa a produção atrás da `main`.
- Run cancelado fora desse passo, como o que um push mais novo tirou da fila,
  não abre nem fecha. O run que nem iniciou (`startup_failure`)
  fica com o [alerta de workflow que não inicia](../desenvolvimento/ci.md#workflow-que-não-inicia).

A issue não traz o log: ele fica no run, para quem tem acesso ao repositório.

### Ao receber a issue

1. Abra o run e veja o passo que falhou. O recibo (artefato
   `platform-release-…`) diz o que chegou a ser publicado: a produção pode ter
   ficado parcial, com o Convex de um commit e o console de outro.
2. Siga [deploy-producao.md](deploy-producao.md) para reexecutar, reverter ou
   corrigir; a decisão é do dono.
3. A issue fecha sozinha quando o deploy do topo da `main` terminar verde.

## CI vermelho na main

O push na `main` publica sem esperar o CI
([produção sem nova validação](../desenvolvimento/ci.md#produção-sem-nova-validação)):
um CI vermelho no push não segura o deploy. O workflow `CI alert`
(`.github/workflows/ci-alert.yml`) roda quando o CI de um push na `main`
termina (`scripts/triage/ci-alert.mjs`).

- CI em `failure` ou `timed_out`: abre a issue `Alerta: CI vermelho na main`
  com a label `ci-alert`, atribuída ao dono, com o commit e o link do run.
  Com a issue já aberta, comenta nela: cada push vermelho é um commit
  diferente.
- CI verde do topo da `main`: comenta e fecha a issue aberta.
- Só conta o run do topo da `main`: o de um commit já superado, atrasado ou
  reexecutado, não abre, não comenta nem fecha. Numa sequência de pushes
  vermelhos, avisa o que for o topo quando o CI dele terminar.
- Run cancelado não abre nem fecha. O run que nem iniciou fica com o
  [alerta de workflow que não inicia](../desenvolvimento/ci.md#workflow-que-não-inicia).
- Uma falha de infraestrutura na primeira tentativa abre a issue e o
  [reenvio](../desenvolvimento/ci.md#reenvio-por-falha-de-infraestrutura)
  verde a fecha.

### Ao receber a issue

1. Abra o run e veja o passo que falhou. O commit já pode estar publicado:
   confira o run de `Deploy production` do mesmo SHA.
2. Corrija numa PR ou reverta ([deploy-producao.md](deploy-producao.md)); a
   decisão é do dono.
3. A issue fecha sozinha quando o CI do topo da `main` terminar verde.

## Aba antiga

Uma aba aberta antes de um deploy segue com o bundle velho contra o backend
novo. O console compara a própria revisão (`VITE_APP_SHA`) com a do
`/build.json` do site ao voltar à aba (`visibilitychange` e `focus`) e a cada
15 minutos com a aba visível, no máximo uma leitura por minuto
(`apps/console/src/lib/new-version.ts`). Revisão diferente mostra no rodapé
"O painel foi atualizado", com o botão de recarregar; quem
fecha o aviso não o vê de novo até recarregar. Um problema de conexão tem
prioridade sobre ele no mesmo lugar. O build local (`bun run dev`), sem
revisão, não lê nada.

## Limites

- **Atraso do agendador.** O GitHub atrasa ou pula execuções agendadas sob
  carga. Com o token no Worker, o prazo de 5 minutos vem do Cron Trigger da
  Cloudflare; sem ele, ou com a Cloudflare fora, o aviso depende do
  `schedule` do GitHub e é o melhor esforço. Um `workflow_dispatch` ainda
  espera um runner livre.
- **`/health` lê o banco, não as filas.** Ele prova que o Worker, o Convex e
  uma transação no banco respondem; funções agendadas e filas paradas
  aparecem em `bunx convex run operatorSummary:stopped`, não no monitor. Cada
  chamada anônima ao `/health` roda essa mutation; o monitor chama a cada 5
  minutos. A rota não tem limite de taxa de propósito: contar a chamada
  gravaria no banco, mais caro que a leitura, e um teto comum deixaria
  qualquer um simular uma queda para o monitor.
- **Funções agendadas e filas.** Uma exceção numa mutation ou action agendada
  (importação, captura, webhooks) não passa pela REST nem pelo navegador e não
  é relatada; aparece no painel do Convex e no estado da operação. O Log
  Stream do Convex por webhook cobriria esse caminho e é uma configuração do
  painel do Convex (Settings → Integrations).
- **REST e Worker agrupam por lugar.** Sem mensagem nem quadro, a exceção da
  REST é uma linha por rota e tipo, e a do Worker por parte, tipo e mensagem
  do motor: um defeito novo do mesmo tipo no mesmo lugar, enquanto o anterior
  se repete todo dia, só soma `count`. O Worker relata o mesmo erro no máximo
  uma vez por minuto por isolate.
- **Convex fora do ar.** Os relatos de erro dependem do Convex; com ele fora,
  o aviso vem do monitor externo.
