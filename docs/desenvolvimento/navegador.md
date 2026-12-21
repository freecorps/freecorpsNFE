# Validação no navegador

As jornadas ficam em `apps/console/e2e/`, uma por área; cada runner diz o que
exercita. Este documento guarda as regras que valem para todas.

## Preparação dos ensaios locais

As jornadas usam o worktree da plataforma, com Convex anônimo local e
`bun run dev` ativo. Confira `bun run worktree status --json`; se o setup ainda
estiver em curso, use `bun run worktree wait --timeout-ms 600000`. O
procedimento está em [worktrees](../worktrees.md). O setup não cria contas; os
ensaios criam explicitamente suas contas e dados sintéticos.

Antes de abrir o navegador ou cadastrar a conta, o preflight exige URLs de
loopback e confere o nome e a credencial administrativa do backend por
consulta somente leitura. Uma sonda servida apenas pelo Vite em desenvolvimento
identifica o diretório do frontend por hash e informa os destinos Convex,
autenticação e API; todos precisam corresponder ao worktree. Um backend
saudável sozinho não comprova que o frontend está pronto. Frontend antigo sem
essa sonda precisa ser reiniciado.

Uma trava `.convex/browser.lock` impede duas jornadas de usarem o mesmo
backend ao mesmo tempo; o benchmark de navegação participa dela no checkout de
`BENCH_ROOT`, e `--report` só lê resultados e dispensa a trava. Não há
recuperação automática por idade: se uma execução for interrompida, confira
que o runner e seus processos encerraram antes de remover a trava à mão. Abas
externas não participam dessa exclusão; feche só as suas abas de teste.

Cada jornada protegida grava `.browser-results/runs/<tentativa>/preflight.json`,
mesmo quando falha antes do lançamento do navegador. Um recibo `running` ou
`incomplete` não é aprovação. Os runners passam por `withLocalBrowser`
(`scripts/lib/local-browser.mjs`): só o retorno explícito `passed`, sem erro,
aprova, e falha de diagnóstico, fechamento ou gravação nunca substitui a causa
inicial (`scripts/lib/browser-finalization.mjs`). Morte forçada pode deixar
trava e recibo incompleto.

O pacer da fundação espera no início e compartilha a cadência entre seus
contextos. Ele registra as respostas 429 com rota, fase e `Retry-After`, sem
repetir cadastro, OTP ou recuperação para esconder falha. As chamadas HTTP dos
roteiros não reenviam efeitos automaticamente.

Conclua builds antes do ensaio: alterações nos arquivos podem provocar HMR
durante a autenticação. As provas locais não equivalem à prova de CSP ou da
assinatura do Worker publicado, não são prova fiscal real e não autorizam
emissão fiscal.

## Jornada de planos

`apps/console/e2e/plans.mjs` liga o catálogo de planos no Convex local. Com o
catálogo ligado, toda organização sem plano é recusada ao cadastrar empresa e
em outras operações, e `plans:configure` não desliga o catálogo. Por isso o
roteiro, com sucesso ou falha, devolve o catálogo ao estado anterior pela
mutação interna `testing/planCatalogProof:restore`, que só roda no perfil
`development`. Se a restauração recusar ou falhar, a jornada inteira é
reprovada.

A restauração não acontece quando o catálogo já estava ligado antes da
jornada, quando outro escritor mudou o catálogo ou os contadores no meio, quando
a chamada falha ou quando o processo morre antes do `finally`. Nesses casos, os
roteiros seguintes criam a organização, mas falham com `PLAN_REQUIRED` ou 403
dentro dela. Para desligar o catálogo, rode `bunx convex dashboard` dentro de
`platform/` no worktree, com `bun run dev` ativo, e em **Data** apague a linha
de `platformPlanSettings` e as linhas de `platformPlanAllocations`.

Uma captura de organização sem plano que consultou com o catálogo ligado pausa
com `PLAN_REQUIRED`. Desligar o catálogo não retoma essa pausa; retome-a pelo
console.

## Jornada da tarefa pelo cadastro

`apps/console/e2e/task-entry.mjs` (#510, #758) parte da landing e confere que o
destino pedido no cadastro (`?redirect=/console?tarefa=importar` ou
`?destino=plano`) sobrevive à verificação e à criação da primeira organização.

## Rede e servidor fora

`apps/console/e2e/connection.mjs` (#664, #673) exercita o console sem rede e
sem servidor. O "servidor fora" bloqueia no navegador o HTTP e o WebSocket das
portas do Convex local; o backend continua no ar. A rede cortada é a emulação
do Playwright (`context.setOffline`). As capturas e o `report.json` ficam em
`.browser-results/connection`.

A jornada de referências exige a coleta prévia com
`scripts/fiscal/fetch-references.ts`.

## Execução e identidade

`bun run validation:browser` usa Chromium e o backend real de validação.
O alvo é fixo em `scripts/lib/browser-validation.mjs`; não aceita URL de produção,
deployment key, reset de banco ou credenciais fiscais. Cada contexto tem sua
própria sessão. Logout revoga apenas essa sessão; consultas verificam a negação
com o JWT anterior. As contas sintéticas são reaproveitadas, sem alterar concessões.

No workflow da publicação de validação, a etapa de navegador roda depois do smoke de publicação e
dentro do mesmo job e grupo `validation-publication`. O próximo deploy aguarda
essa etapa terminar. Recebe somente e-mail e senha do viewer, sem chaves dos
provedores. PRs continuam sem acesso aos secrets. A guarda exige repositório,
branch, evento, checkout, SHA aprovado e recibo de publicação correspondentes.
Publicação obsoleta registra `obsolete` e não faz login. Falha de navegador deixa
o job vermelho; o recibo de publicação registra o smoke de API já realizado, e o
relatório de navegador registra separadamente o aceite funcional.

No computador do operador:

```powershell
# SHA completo em /build.json, também presente no /health do backend.
$env:VALIDATION_E2E_SHA = '<sha-publicado-de-40-caracteres>'
# Somente o caminho do arquivo privado criado conforme VALIDATION.md.
$env:VALIDATION_ACCESS_FILE = 'C:/caminho/privado/accounts-identificador.json'
node apps/console/node_modules/playwright/cli.js install chromium
bun run validation:browser
```

O arquivo deve conter os três perfis provisionados, com `created: true`, URL
correta e e-mails `@validation.invalid`. O runner registra separadamente o commit
do teste, alterações locais e SHA publicado, conferido antes e depois das jornadas.
Não interpreta código local aprovado como código já publicado.

A conta sem concessão (`none`) é um usuário comum do produto: `/console` a
leva à lista de organizações em `/app`. Ela precisa ficar sem nenhuma
organização ou com duas ou mais; com exatamente uma, `/console` abre essa
organização e a revisão falha esperando a lista. No celular, a jornada só abre
a gaveta depois que a página chegou ao destino: navegar fecha a gaveta.

Entre sessões, há uma pausa sem respostas de autenticação para respeitar a
janela do rate limit, com o navegador numa página vazia. Uma recusa de
autenticação falha o cenário; o runner não repete senhas nem aumenta limites.
Execuções manuais devem evitar coincidir com outra revisão ou publicação; se a
versão mudar, o resultado não aprova o ambiente.

Para ensaiar exclusivamente uma correção de CSS antes da publicação:

```powershell
$env:VALIDATION_E2E_CANDIDATE_CSS = '1'
bun run validation:browser
Remove-Item Env:VALIDATION_E2E_CANDIDATE_CSS
```

Esse modo acrescenta o CSS do worktree à resposta somente dentro do navegador
do teste; backend e JavaScript continuam os publicados. O relatório marca
`review-candidate-css` e o SHA-256 do CSS, o que não comprova que a correção
está hospedada. O CI recusa qualquer override. Outras mudanças de frontend
exigem publicação de validação ou o ambiente local completo.

Violações de acessibilidade sérias ou críticas bloqueiam o resultado; achados
menores e verificações inconclusivas aparecem no relatório e exigem revisão. As
jornadas funcionais terminam antes dessa barreira, para preservar a evidência
de acesso mesmo com uma cor incorreta. A automação de teclado confere controles
alcançáveis e ativação; não comprova leitor de tela, ordem de leitura, foco
visual em todos os estados nem zoom nativo.

`apps/console/e2e/validation.mjs` continua disponível para a expiração
antecipada da própria sessão, conforme [validacao.md](../operacao/validacao.md).
Ele exige operação manual e credencial de administração separada, não integra
o smoke e não fica aprovado quando omitido.

`apps/console/e2e/dataset.json` versiona o contrato de contas, sem senhas nem
dados fiscais. Nenhum seed ou limpeza global roda no pipeline.

## Evidências

Cada execução cria `.browser-results/<UUID>/report.json` e `summary.md`. O
relatório não grava mensagem de exceção, HTML, seletores, e-mail, senha, JWT,
cookie nem corpo de resposta. Em falha, tenta capturar somente a tela pública
de login em contexto novo e sem sessão, mascarando campos; essa captura não é a
tela autenticada que falhou. Os runners não gravam segredo nem captura do
formulário que o exibe.

Trace, HAR, vídeo e storageState ficam desativados: podem conter credenciais,
XML e PFX. Uma captura de sessão exige sanitização comprovada antes de ativar
upload. O CI retém os relatórios por 14 dias; arquivos locais são ignorados pelo
Git e devem ser removidos pelo operador após a revisão. Não anexe a pasta
privada de contas nem logs brutos.

Nenhum resultado do implementador substitui o aceite humano do mantenedor, e
nada se marca como aprovado por mock ou teste legado. Na revisão humana, o alvo
é WCAG 2.2 AA; axe é prova automática parcial, e um scan sem violações não apaga
achado humano. Zoom é o nativo do navegador, nunca CSS zoom ou escala da
captura, e emulação desktop não comprova celular físico.

## Medições

No build do candidato, rode `node scripts/console/measure-console-bundle.mjs`
depois de `bun run console:build`. O recibo soma JS e CSS comprimidos por
arquivo com gzip nível 9, inclusive chunks carregados sob demanda. Se essa soma
couber em 250 KiB, ela dá um limite superior para a entrada; se exceder, meça o
grafo inicial antes de declarar falha. Fontes, HTML e downloads ficam fora
desse orçamento.

No navegador, meça antes de injetar axe e registre rota, hardware, navegador,
largura CSS, cache, perfil de rede e CPU, número de amostras e SHA. Distinga
bytes do build de transferência HTTP. As medições das jornadas (Resource Timing,
contextos sem cache, rede e borda não controladas) são amostras de laboratório,
não Core Web Vitals de campo: não atribua INP de campo a uma única interação nem
calcule p75 sem amostra. No modo de CSS candidato, o tamanho inclui a alteração
aplicada no navegador.

Referências: [Playwright e acessibilidade](https://playwright.dev/docs/accessibility-testing),
[capturas e máscaras](https://playwright.dev/docs/screenshots).
