# Worktrees

Cada linha de trabalho usa um checkout, banco Convex local anônimo e portas
próprios. O setup funciona sem conta Convex e sem deployment de nuvem. O
checkout principal não roda aplicativo local: `bun run dev` só inicia em
worktree. As portas são reservadas sob lock no diretório comum do Git, e uma
porta que qualquer processo segura, inclusive o backend Convex local de outro
projeto, é pulada sem que o dono seja encerrado.

Use a versão do Bun fixada em `package.json`; versões anteriores não instalam
este lockfile com `--frozen-lockfile`. Se o Bun global for outro, use
`bunx bun@1.4.0 run worktree:create feat/minha-tarefa` e, dentro do worktree,
`bunx bun@1.4.0 run dev`; os subprocessos preservam o executável Bun que
iniciou o comando. O runtime Node das actions do Convex é instalado dentro de
cada worktree, porque o backend local só publica actions `"use node"` com Node
22 ou 24.

## Pré-requisitos e primeira execução

Requisitos: Git, Vite+, Bun 1.4.0, Node 22 ou 24 com npm e acesso à internet
para baixar dependências, runtime Node local, backend Convex e Chromium.
Confira `bun --version`, `node --version` e `npm --version` antes de começar.
Nenhuma conta Convex ou chave da Freecorps é exigida para o perfil `platform`.

Para começar sem arquivos privados, clone `main` e instale as dependências do
checkout que executará os scripts:

```powershell
git clone --branch main https://github.com/freecorps/freecorpsNFE.git freecorpsNFE
cd freecorpsNFE
vp install --frozen-lockfile
```

Com outro Bun global, instale com `bunx bun@1.4.0 install --frozen-lockfile`
e use `bunx bun@1.4.0 run` nos comandos; isso preserva a instalação global.

O editor recomenda o pacote de extensões do Vite+ (`.vscode/extensions.json`),
que traz Oxlint e Oxfmt, e desaconselha Biome e Prettier, que formatam
diferente do `vp fmt`. O repositório não versiona `.vscode/settings.json`.

## Devcontainer

O `.devcontainer/` dispensa instalar as ferramentas no host. A imagem traz
Node, Bun, Vite+ e as bibliotecas do sistema que o Chromium exige. Na criação,
o container prepara um worktree com banco Convex local, sem conta Convex nem
credencial.

1. Com Docker e a extensão Dev Containers no VS Code, rode **Dev Containers:
   Clone Repository in Container Volume** com a URL do repositório.
2. Aguarde `.devcontainer/on-create.sh` terminar. Ele cria o worktree
   `devcontainer` a partir do `HEAD`, roda o setup e instala o Chromium do
   Playwright.
3. Abra `/home/node/worktrees/devcontainer` no editor e rode `bun run dev`.

O clone aberto é o checkout principal, onde `bun run dev` recusa; o trabalho
fica no worktree. `FNFE_WORKTREES_DIR` aponta para `/home/node/worktrees`, um
volume que sobrevive ao rebuild, e `bun run worktree:create` no container
também cria ali. Num rebuild com o volume preservado, o script repete o setup
sobre o mesmo worktree e banco. Para começar do zero, remova o container,
apague o volume `freecorpsnfe-worktrees-*` e a branch `devcontainer` do clone;
com a branch, o `worktree:create` religa o worktree a ela e ignora o
`--from HEAD`.

O container encaminha as portas do console e do Convex local nos mesmos
números do host. O login só aceita a origem que o setup gravou, e o console
chama o Convex na porta gravada. Se o editor encaminhar alguma delas para outra
porta porque o host já a ocupa, o login falha ou, pior, o console fala sem
aviso com o Convex local de um worktree do host. Libere as portas no host e
reabra.

O container sobe com o IPv6 desligado
(`net.ipv6.conf.all.disable_ipv6=1`). Com IPv6, o Vite resolve `localhost`
para `::1` e escuta só ali, enquanto o `fetch` dos runners de navegador vai a
`127.0.0.1` e é recusado. Forçar IPv4 só no Node não resolve: o Vite passa a
anunciar `127.0.0.1`, e o `bun run dev` espera ver `localhost` na saída dele.

Não abra no container, com **Reopen in Container**, um clone onde você também
usa worktrees no host. Os dois lados registram worktrees no mesmo `.git`, cada
um com caminhos que o outro não enxerga, e o `git worktree prune` que o setup
e o `worktree:cleanup` rodam apaga o registro dos worktrees do outro lado. O
próprio `on-create.sh` roda o setup, então o estrago acontece já na criação do
container.

## Criar e executar

Para a plataforma atual, use `main` como base:

```powershell
bun run worktree:create feat/minha-entrega --from origin/main --app platform
cd ../freecorpsNFE-worktrees/feat-minha-entrega
bun run dev
```

O perfil `platform` usa `platform/convex` e `apps/console`, sem copiar o
`.env.local` do mantenedor. O banco fica em `platform/.convex`; runtime Node,
segredo Better Auth, registro dos processos e locks ficam em `.convex`.
`platform` é o único aplicativo; `--app platform` continua aceito e
`--app legacy` é recusado. Em um clone com outro nome, o diretório irmão de
worktrees também muda; use o caminho impresso por `worktree:create`. Aguarde o
setup terminar e o `dev` imprimir a URL do frontend antes de executar consultas
ou o ensaio de navegador.

O cadastro local está em `/signup`, com e-mail fictício. Depois de cadastrar,
leia o código com `bun run worktree mail seu@development.invalid` em outro
terminal do mesmo worktree, mantendo `bun run dev` aberto, use o código mais
recente em `/verify-email` e entre em `/login`. O coletor recebe a mensagem sem
envio à internet e só atende à credencial administrativa do banco local; não
existe endpoint público para consultar mensagens. Antes de enviar essa
credencial, o `mail` e a espera do backend no `dev` e no setup conferem que
todo ouvinte da porta do backend local é do seu usuário do sistema (no macOS,
todo ouvinte que o `lsof` enxerga sem root); se não for, param sem enviar a
chave. O coletor não executa cron: mensagens expiradas saem no envio seguinte
ou com a remoção do banco descartável. Nenhum código ou senha é colocado em URL
ou gravado pela aplicação em storage.

Um checkout criado pelo editor recebe `platform` no primeiro setup, sem
`--app`. Se uma preparação estiver em andamento, aguarde com
`bun run worktree wait`.

Um worktree preparado para o backoffice legado, aposentado na #345, continua
aparecendo em `worktree list` e sai normalmente por `cleanup`, `remove`,
`prune` e `finish`. Setup, dev e sync o recusam, e o `doctor` reprova o
aplicativo; nenhum desses comandos apaga o banco antigo.

O setup e o dev compilam `packages/fiscal-nfe` antes de publicar as funções.
Depois de editar esse pacote com o dev aberto, execute `bun run packages:build`;
o watcher do Convex detecta a saída compilada.

### Verificar os fluxos no navegador

Com `bun run dev` aberto, instale o navegador em outro terminal do mesmo
worktree e execute o ensaio de cadastro, verificação, sessão, recuperação,
jornadas, logout entre abas, axe e action Node:

```powershell
node apps/console/node_modules/playwright/cli.js install chromium
node --experimental-strip-types apps/console/e2e/foundation.mjs
```

As capturas ficam em `.browser-results/foundation`; `failure-private.png` é
diagnóstico local e não deve ser publicado.

Antes do ensaio, feche as outras abas desse console. O `foundation` e os
runners que usam `local-auth-pacing.mjs` já esperam a janela de autenticação
antes da primeira requisição autenticada. No ambiente local, requisições sem IP
identificado compartilham os limites por rota, então outras abas, programas ou
uma sonda anterior podem consumir o orçamento e causar "Muitas tentativas".
Preserve o recibo da falha e repita após a janela completa, sem aumentar o
limite de autenticação. Outras jornadas e provas de navegador estão em
[navegador.md](desenvolvimento/navegador.md).

O `create` usa `origin/main` por padrão. Use `--from <ref>` para outra base;
`--path <caminho>` escolhe um destino exato, e `--into <diretório>` muda a pasta
que contém os worktrees. `bun run worktree config` mostra a configuração de
local. `--no-setup` só cria o checkout; `--no-install` pressupõe dependências
já instaladas. O Git só leva conteúdo commitado para um checkout novo: a branch
escolhida como base precisa conter os scripts.

Em um worktree novo do editor, o primeiro `bun run dev` prepara o ambiente.
Para antecipar a preparação, execute `bun run worktree:setup` dentro dele; o
setup recusa o checkout principal. Um comando Convex executado diretamente fora
dos scripts precisa de conferência própria do alvo.

O setup instala dependências próprias, cria o deployment local, configura o
ambiente e publica schema e funções. `bun run worktree sync` reaplica
ambiente, schema e funções no Convex local sem inserir nem apagar dados; recusa
o checkout principal e um worktree com dev rodando. Não há seed: contas, API
keys, empresas ou emitentes fictícios não são criados automaticamente.
`bun run worktree seed vazio` e `--seed vazio` continuam aceitos como nomes
antigos do mesmo comportamento; outro perfil é recusado.

O push do setup, do sync e do dev também regenera `platform/convex/_generated/`.
É esse o fluxo de codegen: `convex codegen` avulso exige um deployment, porque
a análise dos componentes e das variáveis de `convex.config.ts` roda no
backend. Se o worktree aparecer com `_generated/` alterado logo após o setup,
a `main` estava desatualizada; commite a regeneração na PR que mudou a fonte.
Não edite `_generated/` à mão para contornar um push que falhou.
`platform/convex/generated.test.ts` falha quando o tipo `Env` de `server.d.ts`
diverge das variáveis declaradas em `convex.config.ts` e quando `api.d.ts` não
lista exatamente os módulos de `platform/convex/`.

Se o push recusar com `DeploymentNotConfiguredForNodeActions` ("Node.js v22 or
24 is not installed"), o `node --version` do terminal não importa: o CLI e o
backend local rodam com o Node isolado do worktree, posto à frente no `PATH`
do processo. O setup reinstala o runtime quando a versão difere da fixada em
`scripts/lib/worktree/paths.mjs`; `bun run worktree doctor` mostra a versão
em uso.

## Ciclo de uma tarefa

Consultas e revisões somente leitura usam o checkout disponível. Preparar uma
entrega com alterações segue este ciclo:

1. **Início.** O editor (T3 Code, Codex) cria o worktree na ponta da base.
   Use uma branch própria a partir de `origin/main`, preservando a branch da
   tarefa quando ela já existir. No T3, a criação já instala as dependências
   (`bun run worktree install`); fora dele, ou para reinstalar, rode o mesmo
   comando. Código, testes, typecheck e build não usam o Convex local. O
   primeiro Dev faz o setup. Para sync ou e2e sem passar pelo Dev, prepare
   antes com `bun run worktree:setup`.
2. **Entrega.** Valide as alterações com `bun run ci:local`. Commit, PR e merge
   seguem o escopo pedido pelo dev. `bun run ci:prove` prova um candidato já
   commitado, sem autorizar o commit por si só.
3. **Conclusão.** Depois do merge, `bun run worktree:finish` no próprio
   worktree. Ele atualiza `origin`, confere que a branch está integrada, para
   os processos registrados e os backends órfãos, libera a porta do frontend e
   roda o `prune` sobre os demais worktrees. O par do Convex continua reservado
   enquanto o checkout existir: o banco local dele nomeia essas portas, e
   entregá-las a outro worktree faria os dois colidirem. Branch não integrada, alteração não
   commitada ou worktree destacado fazem o comando recusar sem remover nada.
   No T3, use `bun run worktree:finish --no-sweep` para concluir só o próprio
   worktree e deixar os demais sob controle do editor. `--no-fetch` aceita o
   estado local. O diretório atual não se apaga de dentro, porque o shell e o
   editor o usam; ele sai na conclusão da próxima tarefa ou num `prune` feito
   de outro checkout.

Sem a conclusão, nada nesta máquina observa o merge feito no servidor, e os
worktrees se acumulam com `node_modules`, banco local e portas reservadas.

## Configuração local

O perfil `platform` usa Better Auth, segredos próprios e coletor de e-mail
local. Nada do `.env.local` do checkout principal é copiado: o setup reescreve
o `.env.local` do worktree para as URLs locais. Chaves de deploy e seletores
self-hosted herdados do processo são descartados nos comandos locais.

O backend usa `.convex/worktree.env`. Os segredos são aleatórios por worktree.
O setup mantém apenas a allowlist definida em
`scripts/lib/worktree/env-file.mjs` e força crons, transporte fiscal, e-mail
e webhooks a permanecerem desligados. Não copia certificados A1, senhas,
chaves de e-mail ou credenciais de serviços fiscais. Certificados usados em
worktree continuam exclusivamente sintéticos, e as chaves do cofre e dos
webhooks, exclusivas deste banco local, não devem ser reutilizadas em outro
deployment. O ensaio controlado da entrega de webhooks habilita HTTPS
temporariamente, só para o seu receptor sintético, e restaura o gate ao
terminar ([WEBHOOKS.md](plataforma/WEBHOOKS.md)).

O setup grava estas variáveis, e só estas. Não há `.env.example`: os dois
arquivos são gerados e regravados a cada setup, e um `.env` escrito à mão na
raiz entraria no ambiente de todo `bun run`, porque o Bun carrega esse arquivo
sozinho.

| Variável                  | Arquivo                | Valor                                                     |
| ------------------------- | ---------------------- | --------------------------------------------------------- |
| `CONVEX_DEPLOYMENT`       | `.env.local`           | `local:` ou `anonymous:` seguido do deployment local      |
| `VITE_CONVEX_URL`         | `.env.local`           | backend local, `http://127.0.0.1:<porta cloud>`           |
| `VITE_CONVEX_SITE_URL`    | `.env.local`           | HTTP actions locais, `http://127.0.0.1:<porta site>`      |
| `VITE_API_URL`            | `.env.local`           | base da REST, a mesma das HTTP actions                    |
| `VITE_SITE_URL`           | `.env.local`           | origem do console, `http://localhost:<porta do frontend>` |
| `VITE_APP_SHA`            | `.env.local`           | `local`                                                   |
| `VITE_APP_ENV`            | `.env.local`           | `development`                                             |
| `APP_ENV`                 | `.convex/worktree.env` | `development`                                             |
| `PRODUCT_ENV`             | `.convex/worktree.env` | `sandbox`                                                 |
| `FISCAL_ENV`              | `.convex/worktree.env` | `disabled`                                                |
| `FNFE_CRONS`              | `.convex/worktree.env` | `off`                                                     |
| `EMAIL_MODE`              | `.convex/worktree.env` | `local`                                                   |
| `WEBHOOK_MODE`            | `.convex/worktree.env` | `disabled`                                                |
| `FNFE_WEBHOOK_MASTER_KEY` | `.convex/worktree.env` | aleatória, cifra os segredos dos destinos de webhook      |
| `FNFE_PLATFORM_CERT_KEYS` | `.convex/worktree.env` | aleatória, chave do cofre de certificados                 |
| `SITE_URL`                | `.convex/worktree.env` | a mesma origem de `VITE_SITE_URL`                         |
| `BETTER_AUTH_SECRET`      | `.convex/worktree.env` | aleatório, assina as sessões                              |

`tests/worktreeSafety.test.ts` › "a tabela de docs/worktrees.md lista as
variáveis que o setup grava" falha quando a tabela e o setup divergem no
nome ou no arquivo de uma variável.

As variáveis do backend ficam no deployment Convex; as `VITE_*` do frontend
entram no bundle durante o build. O runtime Node das actions do Convex não é o
runtime que serve os assets estáticos na Cloudflare.

## Crons, filas e previews

Previews Convex continuam executando crons mesmo sem tráfego: num outro
projeto do mantenedor, dezenas de previews esquecidos somavam mais de um milhão
de chamadas agendadas por mês. Por isso o setup desliga crons nos ambientes
efêmeros e exige limpeza dos previews sem uso.

O setup e cada início de dev local seguem esta ordem:

1. Iniciar o backend com `--skip-push`, nas portas reservadas.
2. Remover variáveis fora da allowlist e gravar `FNFE_CRONS=off` no backend.
3. Publicar funções e schema com a seleção local explícita em `.env.local`.

`env set` sem novo push não reconcilia os crons. Definir `FNFE_CRONS=off`
somente no PowerShell, CI ou processo do CLI também não substitui a variável
do deployment. Depois de um push, confira os jobs registrados no backend.

Desligar crons não cancela funções já agendadas por `ctx.scheduler.runAfter`
ou `runAt`, nem impede actions chamadas diretamente. Este fluxo começa com
banco vazio e não importa snapshots de produção. Use fixtures sintéticas e
mocks dos testes existentes para emissão, webhooks e e-mail. Não coloque
certificados reais ou URLs de consumidores reais nesse banco local.
Ao parar o backend, nada roda nele; ao reiniciá-lo, tarefas pendentes podem
retomar. Para descartar também essas tarefas, remova o worktree e seu banco.

A publicação na nuvem segue [DEPLOY](operacao/deploy-producao.md). Os scripts
de worktree não criam previews de nuvem nem alteram defaults remotos. Se
previews forem introduzidos, configure **antes do primeiro preview** o default
de projeto `FNFE_CRONS=off` para o tipo `preview`, confira o primeiro push e
preveja sua remoção no fechamento da PR. O default só atende novos
deployments; previews existentes precisam de tratamento próprio. Nunca
aplique esse default ao tipo `prod` para resolver consumo de previews.

## Diagnosticar e limpar

### Estado e espera da preparação

```powershell
bun run worktree status --json
bun run worktree wait --timeout-ms 600000 --json
```

Os comandos funcionam sem subir serviços. `status` separa a operação atual, o
resultado do último setup e a presença de configuração, sem credenciais,
variáveis de ambiente nem linhas de comando. `configuration: present` significa
apenas que o descritor local existe.

`wait` aguarda a preparação observada ou a primeira que aparecer. Sucesso sai
com código 0; falha, interrupção ou estado indeterminado, com 1; timeout, com 2. O timeout encerra somente a espera: não repete instalação, não apaga locks e
não para o processo de setup.

Um setup novo em andamento prevalece sobre o resultado anterior. Ambientes
antigos sem recibo aparecem como `unobserved`; continuam utilizáveis pelo
`dev`, sem afirmar um sucesso histórico.

`bun run dev` aguarda um setup que já esteja em execução e adquire a exclusão
antes de iniciar os serviços. Só prepara automaticamente quando não há recibo
nem configuração. Após falha, corrija a causa e rode `bun run worktree:setup`
explicitamente.

Os locks identificam a execução e o processo. Um arquivo incompleto ou uma
identidade que não pôde ser conferida é indeterminado. Um dono morto deixa uma
execução interrompida; nenhum comando recupera o lock por conta própria, pois
apagar depois de ler poderia remover o lock de outro processo concorrente.

Um `dev` encerrado à força (no Windows, `taskkill /F` ou o terminal fechado)
deixa o lock assim. `bun run worktree:cleanup` encerra os filhos que esse dev
registrou, pela identidade, e apaga o registro. Depois encerra o backend do
banco deste worktree e os executores Node, que podem não estar no registro, e
libera o lock, só se ele ainda for o mesmo e o dono continuar morto. Um filho
registrado ou um backend que não para mantém o lock. Um dono vivo ou de identidade ilegível
mantém o lock. Para outra operação interrompida, confira os processos e os
terminais do worktree, interrompa qualquer reinício automático e remova
somente `.convex/worktree-operation.lock` deste checkout depois de confirmar
que nenhum executor da operação continua vivo. Preserve `worktree-setup.json`
como diagnóstico; o próximo setup substitui seu resultado.

### Formatador e linter num worktree dentro do checkout principal

Um worktree criado dentro de outro checkout, como os de `.claude/worktrees/`,
recebia de `vp fmt --check` um resultado diferente do CI para o mesmo commit
(#570). O vite-plus procura `oxfmt` e `oxlint` a partir do
diretório atual, o Node sobe pelos diretórios pais, e o linker isolado do Bun
só põe na raiz o que o manifest declara: a busca saía do worktree e encontrava
a ferramenta do checkout de fora, de outra versão. Por isso `package.json`
declara as duas na versão exata que o vite-plus exige, e
`tests/ci.toolchain.test.ts` falha quando elas divergem. Ao atualizar o
vite-plus, atualize as duas junto.

Um worktree com o `node_modules` desatualizado ou sem instalação continua
sujeito a resolver ferramentas de fora. Se o formatador local discordar do
`Validate` da PR, rode `vp install --frozen-lockfile` e confira de novo; não
reformate um arquivo que você não alterou só para agradar o formatador local.

### Configuração e processos

```powershell
bun run worktree list
bun run worktree doctor
bun run worktree:cleanup
```

Um worktree cujo registro de aplicativo (`.convex/worktree-app.json`) não pode
ser lido aparece como `ilegível` no `list`, com o caminho do arquivo. O `prune`
e a limpeza automática o mantêm, dizem o motivo e seguem com os outros;
`remove`, inclusive com `--force`, o recusa. Confira o arquivo e apague só ele:
o aplicativo volta a ser deduzido pelo banco local.

`doctor` confere deployment, URLs, runtime, configuração local de segurança e
arquivos ignorados. Ele examina os arquivos locais, não substitui a inspeção
dos crons registrados no backend. `cleanup` confere a identidade do processo
(criação e comando) antes de encerrar os PIDs da sessão e os executores Node
do caminho exclusivo daquele worktree. Nunca encerre processos por nome
genérico ou pela porta de outro checkout.

O backend local do Convex pode sobreviver ao comando que o iniciou:
`convex dev --once --skip-push` sai com sucesso e o deixa vivo, e um dev morto
sem limpeza deixa o backend órfão na porta reservada. Por isso setup, sync, dev
e cleanup encerram os `convex-local-backend` cujo `--local-storage` fica dentro
do banco deste worktree; backends de outros worktrees ou projetos não casam com
esse diretório e ficam intactos. O cleanup não faz essa varredura enquanto um
setup ou sync do mesmo worktree está em andamento.

`bun run dev` repassa SIGINT, SIGTERM e SIGHUP à sessão. Em Linux e macOS,
parar só o processo de topo ou fechar o terminal também encerra Convex e Vite e
solta o lock, inclusive enquanto eles sobem; a sincronização que abre o dev
termina antes. O primeiro setup, que o dev faz sozinho, fica fora disso:
interrompido, deixa o lock para conferência manual. No Windows, encerrar o
processo de topo derruba a sessão sem limpeza, e o `worktree:cleanup` recupera.

Em Linux e macOS, setup, cleanup, a remoção de um worktree e `bun run worktree
reap` também encerram a sessão de dev que um worktree apagado deixou rodando, e
dizem quais processos pararam: o backend com `--local-storage` naquele
worktree, os executores Node do Convex, o que roda com o Node privado de
`.convex/runtime` e o Vite de `vp dev`. O diretório atual num worktree apagado
não basta: shell, editor e agente parados ali ficam vivos, assim como todo
processo que a coleta não reconhece. Apagado é o worktree sem `.git` nem
`package.json`: o Vite que sobrou recria pastas de cache nele. No Windows essa
busca não roda.

Os comandos locais de ambiente do Convex (`env list`, `env set`,
`env remove`) têm limite de tempo; se o backend sair durante o bootstrap, a
espera termina com erro. Espere o comando terminar antes de repetir `dev`:
timeout não comprova que uma escrita anterior deixou de ser aplicada.

De outro checkout, remova com `bun run worktree remove <nome>`. Setup, sync ou
dev ativos impedem a remoção, inclusive com `--force`. Execute
`worktree:cleanup` e aguarde o terminal de dev terminar antes de remover.
O cleanup recusa encerrar um PID cuja identidade não consegue confirmar.
Alterações pendentes impedem a remoção; `--force` as descarta e só deve ser
usado quando esse descarte for desejado. A branch fica, salvo
`--delete-branch`. O comando recusa junções/symlinks em `node_modules` e
`.convex`; desfaça a ligação sem seguir o destino antes de remover um checkout
antigo desse tipo.

Use diretórios sob controle do seu usuário, sem escrita por terceiros não
confiáveis. A cópia de includes rejeita links que escapam do worktree, mas não
é uma sandbox contra outro processo que troca diretórios durante a cópia.
Os scripts e a instalação de dependências também executam código desse checkout.

Para limpeza em lote, comece com `bun run worktree prune --dry-run`.
O prune atualiza `origin` com `fetch --prune` e aborta se o fetch falhar;
`--no-fetch` aceita o estado local de propósito. Preserva worktrees sujos,
com operação ativa, destacados, da branch base ou do próprio comando.
Se os commits são ancestrais da base, pode apagar a branch junto. No merge
squash, a prova é uma PR da branch mergeada na base cujo head contém o commit
local, consultada com `gh pr list`; sem `gh`, sem login, sem rede ou com o head
da PR fora do clone, essa prova não existe. Se apenas o upstream sumiu, remove
o ambiente e mantém a branch com seus commits. `--keep-branch` conserva todas
as branches; não há `--force` no prune.

Worktrees sem commits próprios também contam como integrados, exceto num
prazo inicial sem branch publicada: o editor cria o worktree na ponta da base,
e até o primeiro commit uma tarefa recém-começada é indistinguível de uma
integrada. Ter a própria base como upstream, como faz `git worktree add -b x
origin/main`, não conta como publicar. O `finish` aplica as mesmas regras ao
próprio checkout, mas não o prazo: quem o roda declara a tarefa encerrada,
então um worktree limpo e sem commits próprios conclui na hora. Ele deixa a
marca `freecorps-finished` no git dir do worktree, e o `prune` seguinte também
deixa de contar o prazo para ele enquanto o checkout estiver nessa branch.

### Propriedade e encerramento dos processos

O registro de dev (`worktree-dev-process.json`) guarda PID e identidade
(criação e comando) de cada filho, além de uma geração (`recordId`). O dev
grava o backend assim que o cria e acrescenta o frontend antes de esperar a
prontidão dele, para que uma parada que falhe no startup possa ser repetida por
um `cleanup` posterior. O registro só sai depois que todos os filhos
registrados terminam. Quem remove compara a geração e preserva um registro
substituto, mesmo que ele reutilize o PID.

Em Linux e macOS, setup e sync (backend temporário), o Convex do dev e o
frontend nascem sob um supervisor Node privado (`posix-group-owner.mjs`), que
lidera a própria sessão e grupo
([`detached`](https://nodejs.org/api/child_process.html#optionsdetached)).
Quando recebe um sinal ou o CLI sai, o supervisor manda TERM ao próprio grupo
e, se ele não esvaziar, KILL. Por continuar vivo até o último sinal, o PGID não
pode ter sido reciclado, e um CLI que sai deixando um descendente que ignora
TERM não deixa mais a porta presa. A parada externa revalida a identidade e
manda TERM só ao líder; nunca sinaliza um PGID guardado. Um grupo que continua
com processos ativos, ou que nenhuma sonda conseguiu ler, gera erro e preserva
o registro. No Windows o Node privado inicia diretamente o CLI do Vite+, para
que o registro guarde o PID do CLI, e a parada confere a identidade antes de
usar `taskkill /T`. O `taskkill` pode falhar ou deixar um filho vivo, então a
árvore é listada antes e o registro só sai depois que ela inteira terminou; quem
sobrevive entra no registro para a próxima tentativa. Se o CLI saiu sozinho
antes da parada, só o backend é procurado, pelo diretório do banco.

Limites. Um descendente que crie a própria sessão escapa do grupo; isto não é um
gerenciador geral de processos. Um SIGKILL externo no supervisor pode exigir
limpeza manual, e o cleanup não adota grupos antigos nem procura processos só
pelo nome. O comportamento POSIX foi provado só em Linux; macOS usa o mesmo
contrato de `ps -g` e de grupos, sem execução real registrada.
`tests/worktreeProcesses.test.ts` prova a porta liberada com um CLI sintético;
no Windows os casos POSIX são pulados, e num Linux ou macOS preparado rode
`VITEST_MAX_WORKERS=2 vp test run tests/worktreeProcesses.test.ts`.

O backend temporário de setup e sync carrega o preload privado
`bootstrap-parent.mjs`. O entrypoint do CLI do Convex chama `process.exit()` ao
concluir `--skip-push`, o que no Windows derrubou o backend logo depois de ele
responder. O preload anula só a saída com sucesso desse subprocesso e recusa
carregar sem `--skip-push`. Ao atualizar o Convex, confira se o entrypoint
ainda precisa dele.

## T3 Code

Importe as ações de `t3.json` nas configurações do projeto e reimporte depois
de atualizar o catálogo. `Validar alterações` chama `ci:local`; `Provar commit`
chama `ci:prove`. `Estado do worktree` consulta a preparação e `Aguardar setup`
espera seu resultado com prazo.

O T3 cria a branch e o checkout e dispara `Instalar dependências`
(`bun run worktree install`), o único gatilho de criação. Ele instala as
dependências sem banco Convex e depois verifica os checkouts encerrados na mesma pasta pai.
A instalação segura o lock do worktree; setup e sync recusam enquanto ela roda,
e o Dev a aguarda. O `preinstall` da raiz (`scripts/worktree/install-guard.mjs`)
recusa `bun install` e `vp install` manuais enquanto ela ou um setup instalam:
duas instalações no mesmo `node_modules` se corrompem. Uma instalação
interrompida barra o Dev até `worktree:cleanup` parar o `bun install` filho que
tenha sobrevivido (no Windows, matar o pai não mata o filho) e liberar o lock;
depois, rode a ação de novo. Remova o gatilho de criação de qualquer ação
antiga de setup ao reimportar. Para iniciar a plataforma, use `Dev`, que
prepara o Convex local na primeira vez, e a URL impressa por ele, pois cada
checkout tem portas próprias.

Ao encerrar a thread, `stopOnSettle` para o terminal da ação Dev e
`runOnSettle` chama `bun run worktree settle`. Esse comando recupera o lock de
Dev interrompido, limpa processos locais e libera a porta do frontend sem varrer
outros checkouts, apagar o banco ou exigir merge. Se houver operação ativa, confira
`worktree status` e repita `Encerrar e marcar para limpeza` após a parada. Se o estado do lock
for indeterminado, a limpeza preserva processos e reservas. Um Dev iniciado
fora da ação pode continuar ativo.

`Concluir worktree` confere o merge com `worktree:finish --no-sweep`.
O `settle` registra a branch e o commit para a próxima instalação em outro
worktree. Isso também vale para a ação manual de encerramento. O `install`
confere a integração após atualizar o remoto, mantém a branch e só remove o
checkout marcado se continuar na mesma revisão, limpo, sem bloqueio e sem
operação ou Dev ativo. A ausência do upstream sozinha não basta. Falha de
rede adia a limpeza. Instalar, preparar, sincronizar ou iniciar Dev no
checkout invalida a marca. A marca do `finish` também habilita a coleta, mas só
depois de um prazo, porque a sessão que o rodou ainda usa o checkout. Sessões
antigas sem nenhuma das marcas ficam fora da coleta.

O T3 guarda uma cópia das ações e não acompanha o `t3.json`. Sem reimportar,
a criação pode continuar numa instalação antiga (`vp install`), que não coleta
nada, e os worktrees voltam a se acumular.

**A remoção inclui os arquivos ignorados pelo Git, como o banco local.**
Para conservar um checkout, use `git worktree lock <caminho>` antes de
encerrar e `git worktree unlock <caminho>` quando puder liberá-lo.
A opção Settings → Worktrees → Cleanup do T3 é independente dessa rotina.
No Windows, se o Git desregistrar o checkout e deixar arquivos, o script
tenta remover a mesma pasta enquanto ela ainda tem a identidade original
e não contém outro `.git`. Ele não varre diretórios sem registro.

## Origem e validação

Os scripts foram adaptados de outro projeto do mantenedor; as regras de
isolamento são locais:

- Um checkout, banco Convex local, conjunto de portas e dependências por trabalho.
- Crons desligados em ambientes efêmeros; remover previews sem uso.
- Prune distingue código integrado de uma branch remota apenas apagada.
- Nenhum seed; `sync` só publica funções.
- Credenciais locais geradas, sem senha fixa no código.
- Aguardar qualquer setup em andamento antes de iniciar outra operação.

Antes de alterar o ciclo de vida, rode os testes de worktree e valide também
com dois worktrees descartáveis reais: setup, dev simultâneo, URLs e bancos
distintos, zero crons, cleanup de um preservando o outro, remoção e liberação
das reservas.
