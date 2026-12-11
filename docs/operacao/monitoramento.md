# Monitoramento da produção

Dois avisos chegam ao dono sem que ninguém abra um painel
([#665](https://github.com/freecorps/freecorpsNFE/issues/665)):

| Aviso                               | Quem detecta                                                   | Como chega                                          |
| ----------------------------------- | -------------------------------------------------------------- | --------------------------------------------------- |
| [Erro inesperado](#erro-inesperado) | O console, o Worker e a REST do Convex, no momento da falha    | E-mail aos endereços de `FNFE_CAPTURE_ALERT_EMAIL`  |
| [Site fora do ar](#site-fora-do-ar) | O workflow `Uptime monitor`, de fora da Cloudflare e do Convex | Issue com a label `uptime-alert`, atribuída ao dono |

Os dois usam só o que já existe: o e-mail de operação dos alertas da captura
([operacao-email.md](operacao-email.md)), o Convex, o Worker e o GitHub
Actions. Nenhuma conta ou serviço novo.

## Erro inesperado

### O que é relatado

- **Console.** Uma tela que quebrou (`componentDidCatch` e `defaultOnCatch`
  do router), uma exceção fora do React (`error`) e uma promessa rejeitada sem
  tratamento (`unhandledrejection`). Uma função do Convex que falhou sem
  resposta do domínio aparece no navegador como `Server Error` e é relatada
  como erro do backend, com o nome da função.
- **Worker.** Uma exceção do próprio Worker de produção
  (`deploy/selfhost/worker.ts`), com a parte que falhou: `api`, `auth`,
  `errors` ou `asset`. O cliente recebe `500` com `{"code":"WORKER_ERROR"}`.
- **Convex.** Uma exceção da REST que não é `ConvexError`
  (`lib/externalHttp.ts`), com o nome da rota do contrato.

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
Worker) ou `server` (o Worker e a REST). Cada canal tem os próprios tetos: 50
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

## Site fora do ar

O workflow `Uptime monitor` (`.github/workflows/uptime-monitor.yml`) roda a
cada 5 minutos e por `workflow_dispatch`. Ele lê
`https://api.nfe.freecorps.com.br/health` (espera `status: "ok"` e um SHA) e
`https://nfe.freecorps.com.br/build.json` (espera um SHA), os endereços de
`deploy/platform-release.json`, com três tentativas de 15 segundos, 20
segundos uma da outra (`scripts/triage/uptime-monitor.mjs`).

- Algum endereço fora nas três tentativas: abre a issue
  `Alerta: site fora do ar` com a label `uptime-alert`, atribuída ao dono, com
  o status de cada endereço. Com a issue já aberta, não comenta de novo.
- Tudo de volta: comenta uma vez e fecha a issue.
- O run termina verde nos dois casos: o aviso é a issue.
- `--dry-run` só lê e imprime, com `GITHUB_TOKEN` e `GITHUB_REPOSITORY` no
  ambiente.

### Ao receber a issue

1. Abra os dois endereços da tabela. `HTTP 5xx` no `/health` com o console de
   pé aponta o Convex; os dois fora apontam a Cloudflare ou o DNS.
2. Confira o último run de `Deploy production` e o status da Cloudflare e do
   Convex.
3. A issue fecha sozinha na primeira verificação com tudo de volta.

## Limites

- **Atraso do agendador.** O GitHub atrasa ou pula execuções agendadas sob
  carga; o aviso de site fora do ar é o melhor esforço, não uma garantia de 5
  minutos. Uma sonda de outro provedor (Cloudflare Health Checks, que pede o
  plano Pro na zona, ou um serviço externo de uptime) daria um prazo
  garantido: é uma decisão de conta e custo do dono.
- **`/health` não lê o banco.** Ele prova que o Worker e o Convex respondem,
  não que o banco e as filas funcionam.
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
