# Ambiente persistente de validação

O backend persistente e o painel hospedado compartilham este ambiente. Ele
publica a `main` somente quando o mantenedor dispara o workflow
`Deploy validation` manualmente; não há gatilho de push. A produção usa outro
workflow, `deploy.yml`, que publica a cada push na `main`
([deploy-producao.md](deploy-producao.md)). O ambiente não expira ao fechar um
PR ou remover uma worktree.

## Identidade e acesso

O arquivo [platform/validation.json](../../platform/validation.json) registra os
metadados usados pelos comandos. Não contém credenciais.

| Uso             | Deployment          | Referência                          | Tipo            | Região          |
| --------------- | ------------------- | ----------------------------------- | --------------- | --------------- |
| Validação 1.0   | `modest-seal-118`   | `dev/fiscal-platform-v1-validation` | dev, não padrão | `aws-us-east-1` |
| Produção da 1.0 | `elated-possum-295` | `production`                        | prod, padrão    | `aws-us-east-1` |

- Time e responsável operacional: `freecorps`.
- Projeto: `freecorpsnfe`, ID `2892159`.
- ID do deployment novo: `5403587`.
- Backend: <https://modest-seal-118.convex.cloud>.
- HTTP: <https://modest-seal-118.convex.site>.
- Saúde pública: <https://modest-seal-118.convex.site/health>.
- [Dashboard de validação](https://dashboard.convex.dev/t/freecorps/freecorpsnfe/modest-seal-118).
- Expiração: criado com `--expiration none`; não é preview temporário.
- Painel: <https://freecorpsnfe-validation.freecorps.workers.dev/login>, no
  Worker `freecorpsnfe-validation` da conta `ceccd1846b474bb179054a3c2c4a6185`.
- Versão pública do painel: `/build.json`; o mesmo SHA aparece na faixa superior.

Uso e armazenamento consomem a franquia compartilhada do time; este ambiente
não tem cobrança ou limite de consumo isolados.

## Código publicado e isolamento

`platform/` é um workspace Bun que resolve as versões pelo lockfile da raiz, e
seu `convex.json` seleciona somente `platform/convex/`. As consultas públicas
exigem sessão e concessão de acesso; o cadastro de contas de teste é interno.
Não há conector fiscal, certificado ou cron, e o storage pertence ao deployment
de validação.

As variáveis abaixo existem no backend e são exigidas pelos comandos e pelas
funções. Ausência ou valor diferente faz a operação falhar. A conferência remota
também recusa variáveis extras, sem imprimir seus valores. O e-mail de contas e
o proxy assinado acrescentam as suas ([e-mail](email.md)).

| Variável             | Valor inicial                                                 |
| -------------------- | ------------------------------------------------------------- |
| `APP_ENV`            | `validation`                                                  |
| `PRODUCT_ENV`        | `sandbox`                                                     |
| `FISCAL_ENV`         | `disabled`                                                    |
| `FNFE_CRONS`         | `off`                                                         |
| `EMAIL_MODE`         | `disabled`                                                    |
| `WEBHOOK_MODE`       | `disabled`                                                    |
| `SITE_URL`           | `https://freecorpsnfe-validation.freecorps.workers.dev`       |
| `BETTER_AUTH_SECRET` | Segredo exclusivo, pelo menos 32 caracteres, nunca versionado |

Não reutilize segredo Better Auth, chaves de API, de criptografia ou de
assinatura de outro ambiente. Uma variável de ambiente não torna um conector
seguro por si só: cada operação externa valida o modo permitido antes do envio.
Integração fiscal real é uma entrega separada, com autorização e evidências
próprias; a chave geral da emissão real nunca liga aqui (ADR 0013).

## GitHub e credenciais

O environment GitHub `validation` permite somente a `main`; outra branch faz o
GitHub recusar o job de publicação.

| Tipo     | Nome                              | Finalidade                                              |
| -------- | --------------------------------- | ------------------------------------------------------- |
| Secret   | `VALIDATION_CONVEX_DEPLOY_KEY`    | Chave `dev` restrita a `modest-seal-118`                |
| Secret   | `VALIDATION_CLOUDFLARE_API_TOKEN` | Token dedicado, Workers Scripts Edit na conta indicada  |
| Secret   | `VALIDATION_SMOKE_EMAIL`          | Conta sintética `@validation.invalid` com perfil viewer |
| Secret   | `VALIDATION_SMOKE_PASSWORD`       | Senha da conta sintética já provisionada                |
| Variable | `VALIDATION_CONVEX_DEPLOYMENT`    | `modest-seal-118`                                       |
| Variable | `VALIDATION_CONVEX_URL`           | URL cloud acima                                         |
| Variable | `VALIDATION_CONVEX_SITE_URL`      | URL HTTP acima                                          |
| Variable | `APP_ENV`                         | `validation`                                            |
| Variable | `PRODUCT_ENV`                     | `sandbox`                                               |
| Variable | `FISCAL_ENV`                      | `disabled`                                              |

A chave Convex permite administração do deployment de validação: as guardas
dos scripts evitam acidentes, mas não substituem a proteção dessa credencial.

O token Cloudflare não precisa de DNS, rotas, KV, D1 ou R2. A permissão Workers
Scripts é da conta e não isola por nome de Worker: a guarda do script recusa
outro Worker, conta, rota ou binding, mas isolamento real entre Workers exige
outra conta ou outra fronteira de publicação. Não copie o OAuth pessoal do
Wrangler nem reutilize o token de produção no CI.

As credenciais ficam somente no step de publicação. O build usa o ambiente
reduzido de `subprocess-environment.mjs`: credenciais Cloudflare e Convex não
chegam ao TypeScript, ao Vite nem ao build dos pacotes; o CLI Convex recebe só a
chave e o Wrangler só o token.

Rotação: criar outra chave restrita ao mesmo deployment no dashboard, substituir
o secret em `validation`, executar a conferência e revogar a chave anterior.
Não imprimir o valor, registrá-lo em issues ou copiá-lo para `.env.local` de
worktrees. Para manutenção manual, o operador usa uma credencial temporária
do mesmo alvo, carregada em `VALIDATION_CONVEX_DEPLOY_KEY`, e a revoga ao terminar.

## Publicação

`deploy-validation.yml` só tem `workflow_dispatch`, com o input `target`
restrito a `validation`, e os jobs exigem `github.ref == 'refs/heads/main'`. O
workflow chama o CI reutilizável sem segredos; falha no CI impede o deploy. O
job `Publish validation` faz checkout de `tested_sha`, exige igualdade com
`github.sha`, e o script repete a verificação do SHA, do resultado do CI, do
evento, da branch e do repositório.

A concorrência `validation-publication`, com `cancel-in-progress: false`, mantém
um único escritor para backend e frontend do mesmo commit. Não coloque os dois
provedores em jobs independentes. A
[validação no navegador](../desenvolvimento/navegador.md#execução-e-identidade)
roda depois do smoke, no mesmo job.

Já dentro do grupo de concorrência, imediatamente antes da primeira
publicação, o script confere pela comparação de commits do GitHub que:

- a revisão testada continua na `main` (é o topo ou um ancestral dele): a `main`
  pode avançar durante o CI e a publicação sem recusar o run (#383);
- a revisão não é anterior à que o backend serve no `/health`. O backend é
  publicado primeiro; depois de uma publicação parcial, ele está à frente do
  Worker, que por isso não serve de referência. Se o `/health` não responde, o
  run falha sem publicar, porque uma revisão mais nova poderia estar no ar. Um
  backend sem SHA, ou com um SHA que o GitHub não conhece, não recusa.

Se uma das duas falhar, registra `obsolete`, não escreve e reprova o job. Não há
garantia de ordem FIFO da fila do GitHub; a elegibilidade recusa uma revisão
antiga que chegue depois de uma nova já publicada. Não cancele manualmente um
job entre provedores; cancelamento forçado, timeout ou queda do runner exigem
conferir os dois SHAs antes de retomar.

O SHA completo entra em `platform/convex/buildInfo.ts` só durante o
empacotamento do backend, como parte do bundle executável e não de uma variável
remota; o fonte normal retorna `null`. `/health` o retorna com `no-store`, e o
console o incorpora no bundle e em `/build.json`. O console é preparado antes e
publicado por `node scripts/console/console.mjs publish`, que exige
`dist/build.json` com o mesmo SHA, ambiente `validation` e `publicSiteOrigin`
nulo (o site da validação nunca é indexável;
[PUBLIC.md](../plataforma/PUBLIC.md#indexação-e-publicação)).

Backend e frontend são duas publicações, sem transação atômica. Alterações
seguem expansão, migração e contração: primeiro backend compatível com frontend
antigo, depois frontend novo, e só numa entrega posterior a remoção de
contratos antigos. Rollback de código não desfaz schema nem dados.

O smoke confere os SHAs, os ambientes (`issuanceFiscal: disabled` no `/health`),
as rotas da SPA, login, JWT, consulta autenticada como viewer, logout e recusa
do JWT revogado, e compara a sonda persistente antes e depois por hash. As
leituras públicas dos SHAs se repetem por alguns segundos para esperar a
propagação dos assets; login e consulta autenticada não são repetidos. Uma falha
traz um `diagnostic` de vocabulário fechado (fase, serviço, código, status e
requestId), sem mensagem nem corpo remoto (`scripts/lib/validation-smoke.mjs`;
ensaio local em `node scripts/validation/prove-smoke-diagnostics.mjs`). O de
produção usa o mesmo vocabulário ([deploy-producao.md](deploy-producao.md)).

Depois que a revisão serve, a publicação chama `termsOfUseNotice:start`, o aviso
por e-mail de versão nova dos termos e da política de privacidade, e grava o
desfecho no recibo. Na validação, só as contas de `ACCOUNT_EMAIL_RECIPIENTS`
recebem. `failed` não reprova a publicação; a próxima chama de novo, sem repetir
envios.

### Falha parcial e recuperação

`.validation-results/deployment.json` registra as fases (`backend`, `frontend`,
`smoke`, `persistence`) antes de cada chamada que pode publicar. `validated` só
aparece depois do smoke e da persistência. Erro após o início da publicação gera
`partial`, mesmo quando o resultado remoto de uma chamada interrompida é
incerto: ausência de resposta não prova que nada mudou. O artifact
`validation-<run>-<tentativa>` guarda SHA, fases, estado e hashes, sem respostas
de autenticação nem dados da sonda. Não há rollback automático.

1. Conferir `/health` e `/build.json`, o último run e a fase registrada.
2. Escolher a correção compatível na revisão atual da `main`. Não resetar
   a base nem restaurar snapshot como parte de recuperação de publicação.
3. Reexecutar **todos os jobs** do run elegível, incluindo CI, ou integrar a
   correção na `main` por PR e disparar o workflow de novo. Um run de SHA
   anterior ao publicado será recusado.
4. Conferir smoke, hashes da sonda e estado `validated` antes de anunciar sucesso.

Para publicar: Actions → Deploy validation → Run workflow, com a branch `main`
e o target `validation`. Para repetir a mesma revisão: run elegível → Re-run
all jobs.

### Ensaio do operador

`node scripts/validation/deploy-validation.mjs --rehearsal` roda o mesmo script
em checkout commitado e testado, com credenciais locais autorizadas, no modo
`operator-rehearsal`, que não é publicação aprovada. Ele recusa o GitHub Actions
e, como `deploy-validation.yml` está na `main`, exige o pipeline: a exceção fica
fechada, porque um ensaio local concorreria com um disparo manual que não passa
pelo lock local. `--fail-after-backend` só provoca a falha parcial; nunca
permite ignorar checks. Se o operador for interrompido, confira o processo antes
de remover o diretório `validation-rehearsal.lock` no Git comum; locks não
expiram sozinhos.

## Comandos e prova de persistência

Execute na raiz do worktree, com a chave de validação no ambiente do processo.
As variáveis de identificação do GitHub são opcionais localmente, mas, se
fornecidas, precisam coincidir com o manifesto. Os comandos não usam login
pessoal para escolher o destino.

```powershell
bun run validation:check
bun run validation:probe:read
```

`validation:deploy` exige o pipeline disparado manualmente na `main`. A única
exceção de operador é `--bootstrap`, recusada dentro do GitHub Actions. Nenhum
comando recebe flags arbitrárias do Convex, como `--prod`, `--url`,
`--preview-create` ou `--preview-run`. Uma chave genérica `CONVEX_DEPLOY_KEY` ou
configuração self-hosted presente faz o comando falhar; o CLI recebe um arquivo
temporário só com a chave restrita, apagado ao terminar.

A prova de persistência insere a sonda somente se ela não existe, publica,
confere zero crons e compara o documento inteiro após o deploy. Uma sonda já
existente nunca é sobrescrita.

```powershell
# Pipeline manual da main
bun run validation:verify-persistence

# Ensaio inicial explícito do operador, sem outro escritor ativo
bun run validation:verify-persistence --bootstrap
```

O deploy normal não cria sonda, executa seed, importa snapshot ou apaga dados.
A prova negativa roda o comando real com chaves sintéticas de produção, outro
dev, projeto e preview; nunca use uma chave real de produção nesse teste.

```powershell
bun run -- vp test run tests/validationTarget.test.ts platform/convex/validation.test.ts
```

`bun run dev` não publica neste ambiente. Não aponte um servidor de
desenvolvimento de uma feature para este banco compartilhado.

## Retenção, backup e reset

Responsável: mantenedores do time `freecorps`. Conservar a sonda para comparar
deploys. Não há expurgo automático. Fixtures devem ter retenção explícita no
módulo que as criar, sem usar dados de produção.

Fazer um snapshot antes de migrações/reset e semanalmente enquanto houver trabalho
de validação que precise ser preservado. Esta é uma rotina manual, sem
agendamento. Conservar os quatro últimos snapshots e os snapshots associados a
marcos aprovados. O objetivo operacional é perder no máximo uma semana de dados
sintéticos; a recuperação ainda não foi ensaiada, portanto não é garantia
medida.

O comando inclui file storage, usa o mesmo alvo fixo e exige diretório absoluto.
Antes de criar a pasta ou acessar o backend, resolve symlinks/junctions e recusa
destinos dentro do checkout atual, inclusive pastas ainda inexistentes. Essa
verificação não inventaria outras worktrees: escolha uma pasta durável fora
delas. Não versione ZIPs nem anexe seu conteúdo a issues. Copie os backups
necessários para armazenamento privado da equipe, com data, SHA-256 e commit
que produziu o schema.

```powershell
$env:VALIDATION_BACKUP_DIR = Join-Path $env:USERPROFILE '.freecorpsnfe/validation-backups'
bun run validation:backup
```

Reset não faz parte dos scripts de deploy. Para um reset deliberado:

1. Registrar motivo, alvo, tabelas afetadas e autorização do responsável no registro operacional;
   impedir novas publicações durante a operação.
2. Conferir o dashboard `modest-seal-118` e exportar banco e storage.
3. Verificar que o ZIP abre e contém as tabelas esperadas. Isso não substitui
   um ensaio de restauração.
4. Executar a remoção/importação explicitamente pelo dashboard do alvo conferido.
   Começar pelo menor conjunto de fixtures necessário, sem remover o deployment.
5. Recriar a sonda se ela foi removida, executar saúde/persistência, registrar
   evidências e liberar o escritor do pipeline.

Antes de alterações incompatíveis, ensaie a restauração em outro deployment
descartável. Não teste restore em produção nem sobrescreva a validação
compartilhada para conferir um ZIP.

## Observabilidade e previews

`/health` mostra disponibilidade e configuração; não prova login, importação
ou integração SEFAZ. O dashboard de validação mostra logs, falhas, histórico de
deploy e consumo. O ambiente tem zero crons; qualquer job registrado exige
investigar o código publicado antes de continuar. Não há alerta automático nem
monitor externo; os da produção estão em [monitoramento.md](monitoramento.md).
Deployments `dev` podem mostrar detalhes de erros aos clientes, por isso este
ambiente recebe apenas dados sintéticos.

Previews por PR não estão configurados. Se introduzidos, precisam de chave restrita,
`FNFE_CRONS=off` antes do primeiro push, TTL e limpeza no encerramento do PR.
Não substitua o deployment persistente por preview nem aplique defaults de
preview ao tipo `prod`.

## Painel e autenticação

Os assets do Worker usam `not_found_handling: "none"`: um endereço sem arquivo
chega ao Worker, que entrega o `console.html` às rotas internas, a página de não
encontrado da documentação sob `/docs` e 404 sem cache aos arquivos ausentes
([PUBLIC.md](../plataforma/PUBLIC.md#endereços-ausentes-favicon-e-cache)). Os
headers incluem CSP restrita aos hosts de validação, HTTPS, `no-store`,
proteção contra iframe e `noindex`. Só os arquivos com o hash do conteúdo no
nome (`/assets/*` e `/docs/assets/*`) ficam `immutable`; os de nome fixo e o HTML
da landing e dos guias usam `no-cache`, e o HTML do painel e os dados de `/docs`
continuam `no-store`. Assets são públicos; dados exigem autenticação e
autorização no backend. `noindex` não é controle de acesso.

O build fixa as URLs cloud/site em `platform/validation.json`, recusa variáveis
`VITE_*` conflitantes e grava o commit completo em `/build.json`. Não configure
domínio de produção neste Worker.

```powershell
bun run console:build
node scripts/console/console.mjs package
# Publicação manual inicial, após commit e verificação do backend correspondente:
bun run validation:console:deploy --bootstrap
```

Better Auth e `@convex-dev/better-auth` estão fixados no lockfile, sem patch.
`baseURL` usa `https://modest-seal-118.convex.site`; `trustedOrigins`, CORS e
callbacks relativos aceitam apenas o painel. localhost não faz parte das origens
confiáveis: para testar autenticação remota, use a URL de validação. Contas de
teste usam `@validation.invalid`, domínio reservado que não entrega mensagens;
o e-mail de contas só escreve à allowlist do ambiente ([e-mail](email.md)).

O plugin `crossDomainClient` transporta a sessão no header `Better-Auth-Cookie`,
com `credentials: omit`, e mantém seu estado em localStorage da origem do
painel. Isso evita depender de cookies de terceiros, mas **não é uma sessão
protegida por cookie HttpOnly no host do painel**. A CSP e a ausência de scripts
externos reduzem a exposição a scripts injetados; não adicione HTML arbitrário
nem scripts de terceiros ao console. As funções protegidas conferem a sessão
atual no banco com `sessionUser`, então um JWT ainda válido não autoriza sessão
revogada. Sessão vencida é recusada em mutations e nas actions que conferem a
sessão por conta própria; uma query não lê o relógio e a aceita até o JWT
terminar (#43). Os limites de autenticação estão em [e-mail](email.md).

## Contas de teste

O responsável cria um conjunto de contas usando a chave temporária de validação
carregada em `VALIDATION_CONVEX_DEPLOY_KEY`, após conferir o alvo:

```powershell
bun run validation:accounts --bootstrap
```

O comando salva senhas aleatórias em
`~/.freecorpsnfe/validation-access/accounts-<identificador>.json`, fora do Git.
É possível escolher outra pasta privada absoluta com `VALIDATION_ACCESS_DIR`;
o comando recusa destinos dentro do checkout, inclusive links. No Windows,
mantenha as permissões privadas da pasta do usuário; `mode: 0600` sozinho não
substitui ACLs. O arquivo registra quais contas foram criadas caso haja falha
parcial. Não anexe esse arquivo a issue, PR, screenshot ou artefato de CI.
Distribua cada acesso pelo gerenciador de senhas da equipe.

| Perfil     | Permissão                                       |
| ---------- | ----------------------------------------------- |
| `operator` | Visão geral e diagnóstico de persistência       |
| `viewer`   | Visão geral; diagnóstico recusado pelo servidor |
| `none`     | Login aceito, consulta e painel negados         |

Concessões usam o ID retornado pelo Better Auth deste deployment, nunca um ID
ou perfil fornecido pelo navegador. Podem ser removidas da tabela
`validationAccess` no dashboard de validação; revogue também as sessões do
componente ao retirar uma conta. Não reutilize estas contas fora deste
ambiente. Se uma senha for perdida, retire o acesso anterior e gere um conjunto
novo, sem reset improvisado.

O [runner da validação no navegador](../desenvolvimento/navegador.md) usa essas
contas em revisão manual e um viewer no job de publicação. A prova manual
anterior, com a expiração antecipada opcional, é separada do CI:

```powershell
# Carregar o caminho do arquivo privado, nunca colar sua senha no comando.
$env:VALIDATION_ACCESS_FILE = 'C:/caminho/privado/accounts-identificador.json'
node apps/console/e2e/validation.mjs
```

Se `VALIDATION_CONVEX_DEPLOY_KEY` estiver presente, o teste antecipa a
expiração **somente da sessão sintética criada nessa execução** e confere a
recusa com o JWT anterior. Isso modifica o ambiente compartilhado e exige
execução explícita do operador; o script recusa GitHub Actions e, sem a chave,
informa que o passo foi omitido. Screenshots ficam em
`~/.freecorpsnfe/validation-evidence` e não incluem o formulário preenchido.
Não ative trace/HAR com credenciais reais.
