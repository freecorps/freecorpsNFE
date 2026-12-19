# Publicação da plataforma

A decisão de transição substitui o backend/backoffice
legado por `platform/convex` e `apps/console`, com Better Auth e banco vazio.
O destino continua sendo `elated-possum-295` e o Worker
`freecorpsnfe-backoffice`, em `https://nfe.freecorps.com.br`; o mesmo Worker
atende a API em `https://api.nfe.freecorps.com.br`.

A configuração publicada é gerada por `releaseWorker`
(`scripts/lib/platform-release.mjs`), com `deploy/selfhost/worker.ts`. Os
assets usam `not_found_handling: "none"`: o Worker responde aos endereços sem
arquivo pelas regras de `apps/console/asset-fallback.ts` (rotas do painel,
não encontrado da documentação e 404 sem cache), descritas em
[PUBLIC.md](../plataforma/PUBLIC.md#endereços-ausentes-favicon-e-cache). O
backoffice legado e seu Worker de dry-run saíram do repositório na #345. As caixas
de e-mail ficam no [Ember Mail](email.md), fora deste repositório. A
[emissão NFS-e real](#emissão-nfs-e-real) roda neste mesmo deployment.
`bun run build` compila a plataforma e o console.

O workflow `Deploy production` publica uma atualização a cada push na `main`.
A validação é o `Validate` da PR; o push não roda o CI de novo
([CI](../desenvolvimento/ci.md#produção-sem-nova-validação)). O CI do push
na `main` não segura o deploy; quando ele termina vermelho, o
[alerta de CI](monitoramento.md#ci-vermelho-na-main) abre uma issue. Backend e
frontend recebem o mesmo SHA.
A limpeza inicial não faz parte do deploy e nunca se repete em um retry.

Um push que não muda nada do que é publicado termina depois do preflight,
sem build e sem escrita, com recibo `state: "unchanged"` e `publishedSha`. A
comparação parte da revisão que backend (`/health`), frontend (`/build.json`)
e API dizem servir, não do commit anterior: pushes pulados em sequência se
acumulam. Só pulam os caminhos de `undeployedPaths`
(`scripts/lib/platform-unchanged.mjs`): testes, CI, agentes, `docs/` fora de
`docs/v1.0/` e os Markdown de colaboração da raiz. Mover um arquivo publicado
para um deles também publica, porque os dois lados da renomeação contam. Na
dúvida, publica: serviços com SHAs diferentes, revisão publicada que não é
ancestral do commit, histórico ausente, mais de 300 arquivos ou
`/health` sem resposta. O preflight continua conferindo o ambiente de
produção a cada push. Só o `release` automático de push pula; um
`workflow_dispatch`, o `--operator` e o `bootstrap` sempre publicam. O
environment `production` do GitHub registra o job como sucesso mesmo quando
pula; o SHA servido é o de `publishedSha`. O pipeline continua sequencial
(build, backend, frontend): a publicação inteira leva cerca de 30 s, e
rodar o build ao lado do push do Convex trocaria uma falha sem efeito por um
estado parcial para ganhar poucos segundos.

## Sem gate humano

Desde 03/11/2026, por decisão do dono do projeto, a publicação não tem gate
humano: o merge na `main` publica sozinho, como nos outros projetos da
Freecorps. Até então, o preflight do `release` e do `bootstrap` exigia,
para cada commit que tocasse um caminho do `.github/CODEOWNERS`, a
aprovação de outro dono por PR ou o `workflow_dispatch` do dono
(`scripts/lib/owner-review.mjs`), a compensação escolhida na #424 (ADR 0007,
decisões de 26/10/2026). Com um dono só, autor dos commits, nenhum push
passava, e toda publicação dependia do dispatch manual. A nota de 03/11/2026
da ADR 0007 registra a retirada e o que ela deixa de cobrir.

O `CODEOWNERS` continua pedindo a revisão do dono nas PRs, sem impedir o
merge nem a publicação. O ruleset da `main` exige PR, os checks `Validate` e
`Public scan` e conversas resolvidas, com 0 aprovações.

O que o publicador importa, os scripts que ele e esses módulos rodam com
`node` e as tarefas `vp run` que eles chamam, com o `vite.config.ts` e os
imports de cada um, têm dono no `CODEOWNERS`. Isso inclui o build da
documentação (`apps/docs/scripts/build.mjs`, a tarefa `ci:docs`). Um teste de
`scripts/deploy/platform-release.test.ts` percorre esse grafo a partir do
publicador e reprova arquivo sem dono, import de pacote do workspace e import
com caminho calculado. As configurações e o código das aplicações que o Vite
e o React Router carregam dentro dos builds do console e da documentação
ficam fora dessas regras.

## Configuração

| Tipo     | Nome                    | Uso                                       |
| -------- | ----------------------- | ----------------------------------------- |
| Secret   | `CONVEX_DEPLOY_KEY`     | Chave do backend `prod:elated-possum-295` |
| Secret   | `CLOUDFLARE_API_TOKEN`  | Publicação do Worker na conta aprovada    |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | Conta já registrada no plano              |

As credenciais existentes podem ser reutilizadas. A variável
`VITE_CLERK_PUBLISHABLE_KEY`, do legado, saiu do repositório em 03/11/2026,
e o build do console a recusa (`consoleEnvironment`). Better Auth, proxy assinado e e-mail são
configurados no backend e no Worker conforme [instalacao-propria.md](instalacao-propria.md).
O segredo `AUTH_PROXY_SECRET` precisa ser igual nos dois serviços.
O Worker de produção também tem o Cron Trigger de 5 minutos que dispara o
`Uptime monitor`, com a variável `UPTIME_REPOSITORY` e o segredo opcional
`UPTIME_DISPATCH_TOKEN`, que o deploy não exige nem apaga
([monitoramento.md](monitoramento.md#disparo-pelo-worker)); os dois também
alimentam o `/status.json` da página pública de status, que lê ainda os
autorizadores fiscais do Convex por `BACKEND_SITE_URL`
([monitoramento.md](monitoramento.md#página-de-status)). Os "crons
desligados" abaixo são os do Convex.
O workflow não cria contas humanas nem configura secrets. A operação
`bootstrap` cria somente a sonda sintética de persistência, de forma idempotente,
e, como o `release`, chama o aviso dos termos de uso descrito abaixo.

O perfil hospedado é sandbox com transporte fiscal desativado e crons
desligados. A exceção é a captura de NF-e das empresas que a ligaram no
console (ADR 0007): com `FNFE_CAPTURE_FISCAL=enabled` e
`FNFE_CAPTURE_TRANSPORT=sefaz` no deployment, ela consulta a produção fiscal,
agendada por stream e sem cron; o preflight aceita `FNFE_CAPTURE_TRANSPORT`
vazio, `disabled` ou `sefaz` e não grava nenhuma das duas. Ligar, desligar e
conferir estão em [captura-fiscal.md](captura-fiscal.md). O corte foi
publicado com webhooks desativados; a ativação posterior está registrada
abaixo. O tipo `prod` do Convex não altera o ambiente sandbox do produto.

Atualização operacional de 07/10/2026: por autorização do mantenedor,
`WEBHOOK_MODE` foi alterado para `https` em `elated-possum-295`, para continuar
o piloto acompanhado. Fiscal permanece desativado e crons permanecem desligados.
O recibo identifica
o SHA publicado e a releitura das variáveis. O mantenedor confirmou HTTP 204
no piloto e a leitura do receptor
confirmou eventos e conteúdo documental persistidos. A
conferência posterior comprovou
o reenvio duplicado sem novo efeito no receptor e a publicação `79f2d08`
com `WEBHOOK_MODE=https`, recibo validado e sonda de persistência preservada.
Na mesma data, o mantenedor autorizou o merge da PR #168 mantendo os webhooks
ativados. O preflight de `scripts/deploy/deploy-platform.mjs` exige `https` na operação
`release` e conserva `disabled` somente no `bootstrap`. Ele verifica a configuração
existente, sem alterar variáveis do backend. As atualizações preservam esse envio;
fiscal desativado, sandbox e crons desligados continuam obrigatórios. Após publicar,
conferir `WEBHOOK_MODE=https` no deployment e os SHAs dos dois serviços.

A prova da emissão NFS-e em produção restrita (fase 3, #197) abre, por janela
autorizada pelo mantenedor, `FNFE_NFSE_SANDBOX_TRANSPORT=producao-restrita` e
`FNFE_NFSE_RESTRICTED_COMPANIES` só com a empresa da prova, sem tocar
`FISCAL_ENV`, `PRODUCT_ENV` nem crons. O preflight não confere essas duas
variáveis: publicações durante a janela as preservam. Passos, evidência e
reversão no [runbook](emissao-nfse.md).
Até a janela ser aberta e registrada, as duas ficam ausentes.

A homologação da SEFAZ para a emissão NF-e 55 (#594) segue o mesmo molde, com
variáveis próprias: `FNFE_NFE_SANDBOX_TRANSPORT=sefaz-homologacao` e
`FNFE_NFE_HOMOLOGATION_COMPANIES` só com a empresa autorizada pelo mantenedor.
Só `tpAmb` 2, sem tocar `FISCAL_ENV`, `PRODUCT_ENV`, crons nem
`FNFE_ISSUANCE_FISCAL`. O preflight também não as confere; passos e reversão
em [emissao-nfe-homologacao.md](emissao-nfe-homologacao.md).

O preflight também recusa `FNFE_ISSUANCE_ENV` e
`FNFE_NFSE_PRODUCTION_COMPANIES`, marcas do deployment de produção fiscal que
saiu (ADR 0013), e `FNFE_FISCAL_PROOF`, com qualquer valor, e
aceita `FNFE_CAPTURE_TRANSPORT` só ausente, `disabled` ou `sefaz`, o adaptador
da [captura fiscal no site](../plataforma/CAPTURE.md#liberação-fiscal-no-site).
Publicar preserva `FNFE_CAPTURE_FISCAL`, `FNFE_CAPTURE_TRANSPORT`,
`FNFE_MANIFEST_FISCAL` ([ciência](captura-fiscal.md#ciência-da-operação)) e
`FNFE_CAPTURE_ALERT_EMAIL`, o endereço dos
[alertas da captura](../plataforma/CAPTURE.md#supervisão-e-alertas-422) e dos
[erros inesperados](monitoramento.md#erro-inesperado). A
emissão NFS-e real roda neste deployment, liberada por empresa, com
`FNFE_ISSUANCE_FISCAL=enabled` como chave geral
([ISSUANCE.md](../plataforma/ISSUANCE.md#chave-geral-do-site), ADR 0013).

A [conversão dos anúncios](../plataforma/PUBLIC.md#conversão-dos-anúncios-425)
fica desligada sem `FNFE_AD_CONVERSIONS=enabled`; as credenciais
`GOOGLE_ADS_*` e `GOOGLE_DATA_MANAGER_*` entram no deployment pelo painel do
Convex, como os outros segredos, e a publicação as preserva. O Worker de
produção passa `/`, `/docs` e `/docs/*` (menos `/docs/assets/*`) pelo código
antes dos assets, para levar o clique do anúncio aos links de cadastro.

### Perfil e chaves fiscais do site

O `/health` do site, no `convex.site` e na API, responde a qualquer um só
`status` e `sha`. Perfil e chaves ficam com quem tem a deploy key:

```sh
cd platform
export CONVEX_DEPLOY_KEY='prod:elated-possum-295|…'   # colar, sem gravar em arquivo
bunx convex run operatorSummary:deployment
```

A resposta traz `appEnv` (`installation`), `productEnv` (`sandbox`),
`fiscalEnv` (`disabled`), `issuanceFiscal` (`enabled` com a chave geral da
emissão ligada), `captureFiscal` (`enabled`, `halted` com a parada geral, ou
`disabled`), `manifestFiscal` (a chave da
[ciência](captura-fiscal.md#ciência-da-operação), com os mesmos três valores) e
`sha`. O smoke da publicação lê o mesmo resumo e recusa o que
não for o site, inclusive `issuanceFiscal` fora de `enabled` ou `disabled`;
os workflows da captura e da emissão o leem antes de agir. Validação e
desenvolvimento local, que nunca abrem emissão nem captura reais, continuam
descrevendo o perfil no próprio `/health`.

## Atualizações automáticas

O merge de uma PR na `main` dispara o workflow, e o job `publish` publica o
checkout exato do push, sem rodar o CI de novo nem esperar aprovação: a
validação foi o `Validate` da PR. O plano é `deploy/platform-release.json` daquele
commit, com SHA-256 calculado no runner e recibos conferidos pelo publicador.
Cada publicação inclui todos os merges que pertencem ao commit publicado.
Não é preciso publicar PRs antigas uma por uma.

O plano separa o destino, conferido em toda publicação, do bloco
`installation`, o registro imutável da primeira instalação: estratégia
`replace-legacy-empty`, decisões do corte e recibos `legacyReset`,
`consumerTransition` e `authBootstrap`, com caminho e SHA-256. Esse bloco é
história; uma atualização não o altera nem acrescenta aceites a ele. A única
exceção é um novo reset (#525): o commit que o registra tira o recibo
`authBootstrap` e troca `legacyReset` e `consumerTransition` pelos recibos
versionados do novo corte. Só então o `bootstrap` volta a valer.

Em 03/11/2026 o bloco passou a apontar cópias sanitizadas dos três recibos,
em `docs/v1.0/evidence/84/publico/`, as únicas da pasta de recibos que vão
para o repositório público (decisão 6 do [registro de 26–29/10](../v1.0/EVIDENCE.md#decisões-do-mantenedor-de-2629102026)).
Cada cópia registra em `sanitizedFrom` o SHA-256 do original, que continua no
repositório arquivado, e o gate da pausa do app consumidor passou a se chamar
`consumerTransition`. Os resultados registrados não mudaram.

Push aceita somente a operação `release` (`releasePreconditions`): exige a
instalação concluída, com os três recibos íntegros, e a sonda persistente;
preserva dados e não cria contas. A cada atualização valem destino,
credenciais, SHA aprovado, hash do plano, ambiente do backend,
concorrência, sonda antes e depois e smoke. `bootstrap`
(`bootstrapPreconditions`) exige os dois recibos do corte, recusa a
instalação concluída, com `authBootstrap`, e continua exclusivamente manual
(#525). As credenciais e o environment `production` são os
mesmos do fluxo manual; uma proteção de aprovação configurada no GitHub ainda
pode exigir liberação do mantenedor.

O grupo `production` permite um publicador por vez e não cancela uma atualização
em andamento. Antes da primeira escrita, o script verifica se o SHA ainda é a
ponta da `main`; um candidato ultrapassado termina como `obsolete`, sem publicar.
Depois de iniciar, termina backend, frontend e verificações do mesmo SHA.
Conferir o recibo: CI verde isolado não significa publicação concluída.

Para verificar, comparar `sha` em `https://nfe.freecorps.com.br/build.json`,
`https://api.nfe.freecorps.com.br/health` e
`https://elated-possum-295.convex.site/health` com o commit do workflow. O recibo
`platform-release-<run>-<attempt>` deve registrar `state: validated` e a mesma
sonda antes/depois. Não basta o merge: o workflow precisa terminar com sucesso.

Depois que a revisão serve, inclusive sem mudança publicada e no bootstrap, o
publicador chama `termsOfUseNotice:start`, o aviso por e-mail de versão nova
dos termos de uso e da política de privacidade
([ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#termos-de-uso)),
e grava o desfecho em `termsOfUseNotice` no recibo (`none`, `disabled`,
`started`, `resumed`, `done` ou `failed`), com o da política em
`termsOfUseNotice.privacyPolicy`. `failed` não reprova a publicação
nem a desfaz: a próxima publicação chama de novo, e a chamada é idempotente.

O smoke da plataforma consulta backend, frontend e API até seis vezes, com três
segundos entre leituras, somente quando uma revisão válida ainda difere do
SHA esperado. Não repete o deploy. HTTP inválido, timeout, ambiente incorreto,
HTML/CSP inválidos e falha na leitura de crons interrompem a verificação.
O recibo parcial identifica fase, serviço, código, status HTTP e revisões
quando disponíveis, sem copiar respostas remotas ou credenciais. A leitura
final da sonda pertence à fase `persistence`, inclusive no bootstrap.

Em caso de `partial`, conferir o diagnóstico e os dois SHAs públicos antes
de reexecutar. `SHA_MISMATCH` após as seis leituras continua sendo falha;
`UNKNOWN` não é aprovação nem evidência de perda de dados. A recuperação da
falha da #51 está em evidence/51-publication.
O smoke do workflow verifica publicação e sonda; login e consultas com a
sessão humana precisam de evidência própria após publicar.
Passos manuais pós-publicação de uma entrega ficam no roteiro do domínio.

### Domínio novo do Worker

Um domínio acrescentado às `routes` de `releaseWorker` só passa a existir
durante o próprio deploy. O runner self-hosted usado anteriormente podia guardar a resposta
NXDOMAIN de uma consulta anterior à criação por até 1800 s, o TTL negativo da
zona `freecorps.com.br`. Como o smoke não repete falhas de transporte, o
primeiro deploy termina `partial` com `phase: "revision"`, o serviço do domínio
e `code: "UNAVAILABLE"` sem `httpStatus`. Foi o que ocorreu com
`api.nfe.freecorps.com.br` na #171.

Para evitar a falha, crie o domínio personalizado no Worker pelo painel da
Cloudflare antes do merge e confirme no runner que o nome resolve
(`getent hosts <domínio>`). Se a falha já ocorreu, confira o `sha` do domínio
por outra rede e reexecute o job com `gh run rerun <run> --failed` depois de
30 minutos.

### Web Analytics da Cloudflare

A coleta de métricas da Cloudflare não é necessária neste ambiente (decisão
do mantenedor, #454). A injeção automática do Web Analytics está desligada
desde 24/10/2026 no site `freecorps.com.br` do painel, que cobre a zona
inteira, `nfe.freecorps.com.br` incluído: Web Analytics, **Manage site** e,
em automatic setup, **Disable**. O site não foi apagado. A CSP de
`public/_headers` não libera `static.cloudflareinsights.com` nem
`cloudflareinsights.com` e não deve ser afrouxada para isso: se a injeção for
religada, o navegador bloqueia o beacon e registra erro de CSP em cada
página. Para conferir, buscar `/`, `/login`, `/signup` e `/docs/` com user
agent de navegador e `Accept: text/html`; o HTML não pode conter
`cloudflareinsights`. O token OAuth do Wrangler não tem acesso à API
`rum/site_info`, que exige `Account Settings`; a mudança é feita no painel.

### Versão mínima de TLS

Desde 12/12/2026 a zona `freecorps.com.br` aceita só TLS 1.2 e 1.3, inclusive
em `nfe.freecorps.com.br`. A configuração fica no painel da Cloudflare, em
SSL/TLS, **Edge Certificates**, **Minimum TLS Version** = **TLS 1.2**, e vale
para a zona inteira. Para conferir,
`curl --tlsv1.1 --tls-max 1.1 https://nfe.freecorps.com.br/` deve falhar na
negociação, e `curl --tlsv1.2 --tls-max 1.2 https://nfe.freecorps.com.br/`
deve responder 200.

## Backup externo

O workflow `Offsite backup` lê a produção, mas não publica nada. Dispara de
hora em hora e, quando a cópia mais nova tem 11 horas, uma VM do GitHub
exporta `elated-possum-295` com uma chave de deploy própria, guardada no
environment `offsite-backup`, e envia a cópia cifrada ao R2. Outra VM do
GitHub confere a cópia logo depois. Ele usa o grupo de concorrência
`offsite-backup`, nunca `production`, para não cancelar uma publicação
pendente. Um snapshot que coincide com uma publicação falha e é repetido no
disparo seguinte, uma hora depois. Configuração, alerta e recuperação estão
em [Backup externo](backup.md).

## Primeira instalação e reexecução manual

1. Executar o corte descrito em transicao-legado.md.
   A limpeza e a pausa do app consumidor estão registradas nos recibos da #84.
   O bloco `installation` de `deploy/platform-release.json` guarda seus hashes
   e o recibo da prova de login executada no endereço definitivo.
2. Registrar `legacyReset` e `consumerTransition` em `installation.receipts`,
   com caminho e hash dos recibos.
   Configurar ambiente e secrets Better Auth/proxy/e-mail. Para a primeira
   instalação, escolher operação `bootstrap`: ela publica os dois serviços e
   cria a sonda, sem exigir login ou funções da plataforma antes de publicá-las.
   O recibo termina em `awaiting-auth-proof`. Após provar o login no endereço
   final, registrar `authBootstrap`; as publicações seguintes usam `release`,
   exigindo os três recibos e a sonda prévia. Com `authBootstrap` registrado,
   o `bootstrap` é recusado antes do build; um novo reset exige antes um novo
   registro de instalação, sem `authBootstrap` e com os recibos do novo
   corte.
3. Abrir `Deploy production` no GitHub Actions, escolher `main` e informar
   a operação, seu SHA completo e o SHA-256 do plano versionado. O workflow usa o
   environment `production`, que pode receber as proteções do mantenedor.
4. O script confere destino, credenciais, ambiente,
   evidências e elegibilidade; compila pacotes e console e faz dry-run do Worker.
5. Publica backend e console em sequência, no grupo `production`, sem
   cancelar uma publicação em andamento. Confere `/health`, `/build.json`,
   HTML, política CSP para o backend da instalação e preservação da sonda.
   O recibo identifica sucesso ou fase parcial.
6. Conferir login e autorização no endereço definitivo e o comportamento
   combinado com o app consumidor. Health/SHA não substitui essa jornada humana.

PRs continuam executando CI sem credenciais de produção. O workflow separado
`Deploy validation` publica o ambiente de validação só por disparo manual na
`main` ([deploy-validacao.md](deploy-validacao.md)); ele não é uma etapa da atualização
automática do endereço definitivo.
Os limites de runner estão em [runners e custo](../desenvolvimento/ci.md#runners-e-custo).

## Histórico do corte antes do merge principal

O mantenedor autorizou concluir a #84 com emissão indisponível e deixou a
escolha da branch de publicação ao executor. Enquanto a #54 estava em rascunho,
o corte usou um candidato integrado em `feat/fiscal-platform-v1`. O procedimento
abaixo registra essa transição; não deve ser repetido em atualizações da `main`.

Para essa exceção operacional, desabilitar o workflow `Deploy production`
no GitHub e conferir que não existe execução antiga em andamento. Ele deve
permanecer desabilitado enquanto a `main` ainda contiver o publicador legado.
Só reativar depois que a configuração nova estiver integrada na `main`.

Usar Node 24.22.1, a mesma versão do CI.
`node scripts/deploy/deploy-platform.mjs --operator` exige checkout limpo, SHA atual
da integração, `Deploy validation` aprovado para esse SHA, workflow antigo
desabilitado, plano com recibos e credenciais dos destinos fixos. Recebe
`RELEASE_APPROVED_SHA`, `RELEASE_PLAN_HASH` e `RELEASE_OPERATION` por ambiente,
junto das credenciais privadas. Executa o mesmo bootstrap/release e grava
no recibo a origem e o run conferidos. Não usar variáveis GitHub fictícias.

A limpeza foi separada e já terminou. `scripts/publish-maintenance.mjs`
publicou a aplicação temporária de manutenção de `deploy/cutover`, sem crons,
autenticação ou endpoints de negócio, e `scripts/reset-legacy.mjs` limpou o
backend antigo em lotes, com segredo descartável, manifesto de tabelas e
recibo `reset.json` emitido só com tabelas, storage e jobs vazios. Esses
executores, a aplicação de manutenção, `scripts/prove-cutover.mjs`,
`scripts/inventory-legacy.mjs` e a prova `tests/convex.cutover.test.ts` saíram
do repositório na #345 e ficam no histórico do Git. Os recibos `legacyReset`,
`consumerTransition` e `authBootstrap` continuam versionados e exigidos pelo
release.

Cada recibo integrado altera o candidato: repetir o CI do novo SHA antes do
bootstrap e, após a prova de login, antes do release. A manutenção termina
com o bootstrap; a emissão permanece desativada durante e após a prova de login.
Não restaurar o backend legado nesse intervalo.

## Emissão NFS-e real

Não há segundo alvo de publicação. Desde a
[ADR 0013](../adr/0013-emissao-fiscal-no-site.md), a emissão real da NFS-e
acontece no próprio site, o deployment que o `Deploy production` publica, e o
dono ou administrador de cada empresa a libera no console. O deployment
separado de produção fiscal nunca foi criado. Seu plano
(`deploy/issuance-production.json`), o workflow de publicação, o backup e os
cinco environments do GitHub que só ele usava saíram na fase 3 da ADR
([lista](emissao-nfse.md#proteções-do-github)). A chave geral `FNFE_ISSUANCE_FISCAL` e as operações da Freecorps
estão em [emissao-nfse.md](emissao-nfse.md).

## Falhas de publicação

Falha de validação, evidência ou build impede o início da publicação. Se o
backend já foi publicado e o Worker falhar, conferir os dois serviços e
reexecutar o candidato vigente após corrigir a causa. O recibo não declara
sucesso para uma publicação parcial.

Quando um comando do provedor falha (`convex deploy`, `wrangler deploy` ou um
build), o log do job mostra as últimas 40 linhas do stderr e do stdout dele,
com credenciais mascaradas, logo antes do erro. O recibo e a mensagem final
guardam só `failure`: `kind`, `script`, `status` e `signal`
(`scripts/lib/publication-subprocess.mjs`). `exit` é qualquer código de saída
diferente de zero, seja recusa de schema, autenticação ou rede: o motivo só
está no log. `timeout` são os 5 minutos esgotados, `output-limit` é saída
acima de 20 MB, `signal` é processo encerrado de fora e `spawn` é comando que
nem iniciou.

`state: "partial"` com `phase: "backend"` significa que o push do Convex
falhou e o Worker não foi tocado. Compare o `sha` do `/health` da API com o
do `/build.json`: os dois na versão anterior, nada foi publicado; o `/health`
no SHA novo e o `/build.json` no anterior, o backend entrou e falta o Worker. Leia a causa no log do passo "Publish the
approved replacement platform". Recusa de schema ou de função pede correção
para frente; falha de rede, autenticação ou `timeout` admite reexecutar o run
uma vez, porque o publicador republica o candidato inteiro.

O deploy não limpa dados. Após a abertura, preservar os registros novos e
ensaiar mudanças incompatíveis antes de publicar. Reverter código não restaura
o banco descartado no corte nem desfaz efeitos externos. Enquanto a emissão
legada estiver desativada, o app consumidor precisa mostrar essa indisponibilidade.

## Reverter uma publicação

O `Deploy production` só publica a ponta da `main`. Antes da primeira escrita,
o script confere que o SHA do run ainda é a ponta; um SHA antigo termina como
`obsolete`, com o job verde e nada publicado. Reexecutar o run da última
versão boa, portanto, não volta nada. Voltar uma publicação com defeito é
publicar um commit novo que desfaz o anterior, pelo caminho de qualquer
mudança: PR, `Validate`, merge e publicação automática. O ruleset da `main`
não tem exceção: a PR do revert espera `Validate` e `Public scan` e todas as
conversas resolvidas.

1. Conferir se o commit alargou o schema do Convex: campo, valor ou tabela
   nova em `platform/convex/schema.ts`, nos `platform/convex/lib/*Schema.ts`,
   nos validadores que eles importam (como `platform/convex/lib/*Values.ts`)
   ou no schema de um componente (`packages/convex-rate-limiter`,
   `patches/`). Esse alargamento fica. O push do Convex recusa um schema que
   não aceita os documentos já gravados, e a produção pode ter gravado no
   formato novo.

2. Numa branch a partir de `origin/main`, reverter sem commitar. Um merge
   commit pede o pai da `main` com `-m 1`. Uma PR que entrou por rebase deixa
   vários commits: listá-los no mesmo comando, do mais novo para o mais
   antigo.

   ```bash
   git fetch origin
   git switch -c revert-<pr> origin/main
   git revert --no-commit <sha>          # squash ou rebase
   git revert --no-commit -m 1 <sha>     # merge commit
   ```

   Se o passo 1 achou alargamento, devolver os arquivos dele antes do commit
   e conferir que o código revertido compila com o schema mantido:

   ```bash
   git checkout HEAD -- <arquivos do alargamento>
   bun run platform:check
   ```

   Commitar com mensagem em pt-BR, por exemplo
   `git commit -m "Reverte <título da PR> (#<pr>)"`.

3. Abrir a PR, mergear e acompanhar o run de `Deploy production` do commit
   que chegou à `main`. Conferir os três SHAs e o recibo como em
   [Atualizações automáticas](#atualizações-automáticas). Um run com
   `state: "partial"` e `phase: "backend"` significa que o push do Convex
   falhou; a causa está no log do job, como em
   [Falhas de publicação](#falhas-de-publicação). O frontend não foi
   publicado. Comparar o `sha` do `/health` do Convex com o do `/build.json`
   e, se a causa não for recusa do provedor, reexecutar o run uma vez. Se a
   causa é recusa do schema, ou se o commit revertido mexia no schema e a
   falha se repete, corrigir
   para frente em vez de reverter: alargar o schema, migrar os dados e só
   depois estreitar, como nas fases B3 em diante da
   [ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md#fases) e
   em [migracoes.md](migracoes.md).

Um revert que só toca `undeployedPaths` normalmente termina com
`state: "unchanged"`, nas condições do início deste documento: não há nada a
republicar. A exceção é `.github/`: um workflow alterado vale desde o push,
e o merge do revert é o que o desfaz.

O revert devolve o código, não o estado. [Falhas de publicação](#falhas-de-publicação)
já avisa que reverter não restaura o banco do corte nem desfaz efeitos
externos. Também continuam os registros gravados pela versão com defeito, os
webhooks entregues, os e-mails enviados e as consultas da captura ao fisco.
Variáveis alteradas à mão no deployment também ficam, e o preflight do
código revertido pode recusá-las e terminar em `failed-before-publication`.
