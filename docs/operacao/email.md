# E-mail pelo Ember Mail

O envio e as caixas de e-mail da plataforma passam pelo Ember Mail
([freecorps/mail](https://github.com/freecorps/mail)). É o serviço de e-mail
da Freecorps, sobre o Cloudflare Email Service. O
backend chama a API do serviço com `@freecorps/mail-sdk`. As caixas são lidas
e respondidas no próprio Ember Mail (`mail.freecorps.com.br` e o aplicativo),
não no console. A caixa anterior (o Worker `freecorpsnfe-privacy-mail` e as
tabelas `privacy*`) saiu do código; a história dela fica no Git.

## Envio

| O que                                                                      | Por onde                                                  |
| -------------------------------------------------------------------------- | --------------------------------------------------------- |
| Códigos de conta, convites, aviso dos termos, do arquivo e do encerramento | `sendAccountMail` em `platform/convex/lib/accountMail.ts` |
| Alertas da captura e o teste do alerta                                     | `deliverMail`, pela mesma biblioteca                      |

O remetente fica em `ACCOUNT_EMAIL_FROM` e não recebe resposta: uma resposta
volta ao remetente. A [allowlist](#destinatários-e-respostas-uniformes), o
[proxy assinado e os limites](#proxy-assinado-e-limites) valem para os dois
provedores.

O nome do serviço e o endereço de suporte dos e-mails aos clientes são os da
Freecorps, salvo numa [instalação própria](instalacao-propria.md#convex-cloud-e-servidor-próprio-hospedado)
com `ACCOUNT_EMAIL_NAME` e `ACCOUNT_EMAIL_SUPPORT`. O hospedado não define
nenhuma das duas.

Quem opera escolhe o provedor em `EMAIL_MODE`. Só as variáveis do provedor
escolhido contam; as do outro são ignoradas, e `disabled` não aceita nenhuma.
Modos parciais, credenciais remanescentes com envio desligado e provedores
desconhecidos falham, no runtime e no preflight da publicação.

| `EMAIL_MODE` | Provedor                                                                  | Variáveis                                                                                                        |
| ------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `mail`       | um Ember Mail, que cuida da fila, dos eventos de entrega e das supressões | `MAIL_API_URL` (HTTPS) e `MAIL_API_KEY`, uma chave `sending_access` restrita ao domínio do remetente             |
| `cloudflare` | o Email Sending de uma conta Cloudflare, chamado direto pela API REST     | `CLOUDFLARE_EMAIL_API_TOKEN` (Email Sending → Edit) e `CLOUDFLARE_EMAIL_ACCOUNT_ID`; sem a conta, a da Freecorps |
| `disabled`   | nenhum                                                                    | nenhuma                                                                                                          |

A Freecorps usa `mail`, com `MAIL_API_URL=https://mail-api.freecorps.com.br`.
Cada deployment tem a sua chave, mantida no cofre:

- **Instalação** (`prod:elated-possum-295`): projeto `nfe`, domínio
  `nfe.freecorps.com.br`, remetente `acesso@nfe.freecorps.com.br`. Desde a
  #428, os clientes não recebem e-mail de um domínio de validação.
- **Validação:** projeto `nfe-validacao`, domínio
  `validacao.fiscal.freecorps.com.br`, remetente
  `acesso@validacao.fiscal.freecorps.com.br`. O GitHub environment `validation`
  guarda cópias exclusivas (`VALIDATION_MAIL_API_KEY`,
  `VALIDATION_ACCOUNT_EMAIL_FROM`, `VALIDATION_ACCOUNT_EMAIL_RECIPIENTS` e
  `VALIDATION_AUTH_PROXY_SECRET`), que o CI de PR não recebe.

Uma chave de um domínio não envia de outro. A chave fica no backend e não vai
para o bundle, `VITE_*`, logs, fixtures nem recibos. Não use a chave de outro
projeto nem a credencial de publicação do Worker para enviar e-mail.

O desfecho de um envio:

- **Aceito:** no Ember Mail, a mensagem está na fila, com um id, e a entrega,
  os bounces e as supressões ficam no serviço (`GET /emails/:id`). No Email
  Sending, cada destinatário voltou em `queued` ou `delivered`. Aceitação não
  prova leitura nem entrega final.
- **Recusado (4xx, ou bounce permanente no Email Sending):** nada saiu.
- **Sem resposta, timeout ou 5xx:** incerto. Pode ter sido aceito.

O conteúdo da resposta do provedor nunca vai ao cliente nem ao log; a falha
fica registrada só como `ACCOUNT_EMAIL_UNAVAILABLE`. Os códigos de conta e os
avisos não têm retentativa nem outbox: a pessoa pede outro código, e uma
chamada interrompida pode ter sido aceita. Os alertas não têm retentativa e
levam a chave de idempotência `capture-alert/<id>` (o teste,
`capture-alert-test/<run>/<tentativa>`), para que uma repetição da mesma
chamada não vire um segundo e-mail no serviço.

Para suspender o envio, aplique `EMAIL_MODE=disabled` e remova credencial,
remetente e destinatários na mesma operação, mantendo o proxy assinado e a
verificação de login.

## Destinatários e respostas uniformes

`ACCOUNT_EMAIL_RECIPIENTS` guarda, privadamente, de 1 a 10 endereços
autorizados. Só no perfil `installation`, `*` tira a allowlist: cadastro,
recuperação, convite, troca de e-mail e aviso dos termos escrevem a qualquer
endereço, sob os mesmos limites, e o cadastro fica aberto a quem verificar o
e-mail; o acesso aos dados continua dependendo de organização e papel. O perfil
`validation` recusa `*`. O mantenedor decidiu em 29/10/2026 (#428) tirar a
allowlist da instalação antes da publicação dos termos, para o aviso de 30
dias chegar a todos os proprietários e administradores. Gravar `*` é ação do
operador.

Cadastro, reenvio e recuperação hospedados respondem sempre HTTP 202 com
`{requestAccepted:true,delivery:"unconfirmed"}`, inclusive para destinatário
não autorizado, conta ausente, falha do provedor e limite por destinatário.
Endereço não autorizado não cria conta nem recebe e-mail. A tela mostra o mesmo
texto em todos os casos, sem afirmar criação da conta nem envio. A duração
ainda pode variar com o hash da senha e a chamada ao provedor: não alegue
resistência a inferência por tempo.

A troca de e-mail em Minha conta manda o código só ao novo endereço; endereço
de outra conta tem a mesma resposta e não recebe código
([Atendimento a direitos](../plataforma/RIGHTS.md#correção)). Sem e-mail de
contas, `account.capabilities.emailChange` é `false` e o console não oferece a
troca.

As contas sintéticas `@validation.invalid` são verificadas só por operação
interna do mantenedor (`provision:verifySyntheticAccount`, que recusa endereços
reais). Nos worktrees, `EMAIL_MODE=local`, sem segredos remotos, e o coletor
`mail:inbox` recusa ambientes hospedados.

## Proxy assinado e limites

No build hospedado, o cliente chama `/api/auth/*` na origem do console. O
Worker exige a origem do painel para escrita, lê `CF-Connecting-IP`, substitui
os cabeçalhos de encaminhamento e assinatura fornecidos pelo cliente e assina
com HMAC método, caminho, origem, IP, instante e hash do corpo. Sem metadados da
borda, responde 503. Com `AUTH_PROXY_MODE=signed`, o backend recusa chamada sem
assinatura válida; só JWKS e a descoberta OpenID ficam públicos. O proxy não
segue redirects e só aceita o destino Convex fixo. O Worker recebe somente
`AUTH_PROXY_SECRET`. A rotação desse segredo não é atômica entre os dois
provedores: faça em janela controlada.

O `@freecorps/convex-rate-limiter` limita por IP e rota (IPv6 por /64; clientes
atrás do mesmo NAT dividem o limite). O login por senha tem também um limite por
conta e faixa de IP, para que um endereço sozinho esgote só a própria cota e o
dono entre de outra rede, e um teto por conta somando todos os IPs; conta
existente ou não recebem o mesmo 429. Cadastro, reenvio, recuperação e troca de
e-mail têm um limite por destinatário, somando IPs e rotas, aplicado antes de
consultar conta ou allowlist. O convite tem um teto diário próprio por
destinatário, somando as organizações
([Ciclo do convite](../plataforma/ORGANIZATIONS.md#ciclo-do-convite)). As chaves do limitador usam hash, sem IP nem
e-mail em texto aberto. JWKS fica fora de qualquer limite, porque é o próprio
backend que o busca para validar os JWTs (#272).

Com o proxy desligado, o backend ignora IPs recebidos e usa um grupo
compartilhado por rota. Esse modo não habilita cadastro hospedado.

A sessão do Better Auth fica em `localStorage` (plugin crossDomain), acessível
a JavaScript; o proxy não a torna HttpOnly. Logout e revogação negam na hora;
uma query com a sessão vencida ainda responde até o JWT terminar, porque não lê
o relógio (#43).

## Caixas

| Endereço                           | Caixa no Ember Mail | Nome mostrado                  |
| ---------------------------------- | ------------------- | ------------------------------ |
| `privacidade@nfe.freecorps.com.br` | `nfe-privacidade`   | Freecorps Fiscal · Privacidade |
| `seguranca@nfe.freecorps.com.br`   | `nfe-seguranca`     | Freecorps Fiscal · Segurança   |
| `suporte@nfe.freecorps.com.br`     | `nfe-suporte`       | Freecorps Fiscal · Suporte     |
| `operacao@nfe.freecorps.com.br`    | `nfe-operacao`      | Freecorps Fiscal · Operação    |

São caixas compartilhadas do Ember Mail. Uma conta do serviço lê uma caixa
quando um admin a concede, e os admins leem todas. Papéis nas organizações do
console não dão acesso. O responsável e o substituto de D02 são os admins do
serviço. Quem mais receber uma caixa fica registrado no próprio serviço
(`GET /inbox/members`).

Cada conversa tem número, status (aberta, aguardando, encerrada, spam),
responsável e notas internas. As notas não vão ao remetente e são o
[registro restrito](../plataforma/RIGHTS.md#registro-restrito) do
atendimento. A resposta sai do endereço da caixa, com os cabeçalhos de
conversa, e a réplica volta para a mesma conversa. O remetente não é
considerado verificado. Conferir a identidade segue
[Atendimento a direitos](../plataforma/RIGHTS.md).

Relatos de segurança e chamados de suporte podem trazer anexos maliciosos e
dados de clientes: abra o original só em ambiente isolado, e não peça senhas,
certificados nem chaves de API.

**Prazos de resposta.** A segurança responde em até 5 dias úteis, como diz o
`SECURITY.md`. O suporte não tem prazo, por decisão do mantenedor de
27/10/2026: o texto público diz "respondemos assim que possível, sem prazo
garantido", e a página de status também não publica prazo
([monitoramento](monitoramento.md#meta-de-disponibilidade-e-prazo-do-suporte)).
Com o catálogo de planos ligado ([BILLING.md](../plataforma/BILLING.md)), o plano
se contrata no painel; o suporte, aberto a todas as organizações, recebe os
pedidos do Personalizado.

**Guarda:** as quatro caixas apagam as conversas encerradas e as de spam
1.826 dias (cinco anos) depois da última mudança de status ou mensagem.
Uma rotina diária, às 04:00 UTC, remove a conversa, as mensagens, os
originais `.eml` e os anexos. Reabrir ou escrever reinicia o prazo. O prazo é
definido por caixa no serviço (`retention: { closed_days: 1826, spam_days:
1826 }`). Os cinco anos do suporte foram confirmados pelo mantenedor em
27/10/2026; nenhuma regra de [RETENTION.md](../plataforma/RETENTION.md) trata
de chamados, e um prazo diferente exige mudar essa configuração.

### Aviso fora do console

Os alertas da captura (`FNFE_CAPTURE_ALERT_EMAIL`) vão para `operacao@` e para
um endereço de plantão, separados por vírgula, até cinco endereços, por decisão
da [#126](https://github.com/freecorps/freecorpsNFE/issues/126). O plantão é
escolhido pelo mantenedor e não fica registrado no repositório nem nas issues.

- Cada alerta sai num único e-mail para todos os endereços.
- O e-mail traz tipo, código e ids, sem CNPJ nem nome, e por isso pode ir a uma
  caixa fora de `nfe.freecorps.com.br`. Confira a empresa pela
  [lista](captura-fiscal.md#listar-as-empresas-liberadas) antes de agir.
- Ninguém responde ao alerta: trate-o pelo
  [runbook](captura-fiscal.md#alertas-da-captura), registre o que foi feito
  numa nota interna da conversa em `operacao@` e encerre a conversa.
- Trocar o plantão é trocar a variável no deployment e repetir o
  [teste do e-mail](captura-fiscal.md#testar-o-e-mail-dos-alertas).
- Um alerta que não chega continua no log do Convex (`capture_alert`) e na
  lista da captura; a caixa não é a única fonte.

A alternativa de um workflow que lê a caixa e abre issue para alerta não lido
não foi adotada: exigiria uma credencial nova de leitura da caixa.

Os e-mails de erro inesperado da plataforma vão aos mesmos endereços, com o
assunto `[Freecorps NF-e] Erro inesperado`, e seguem o
[roteiro deles](monitoramento.md#erro-inesperado).
