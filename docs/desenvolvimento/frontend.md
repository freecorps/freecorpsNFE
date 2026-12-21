# Frontend do console

Regras em vigor do console em `apps/console/src/`: stack, rotas, contexto,
dados reativos, sessão, sistema visual, estados de tela e testes. A estética
(cor, tipo, luz, movimento e voz) está em [DESIGN.md](../../DESIGN.md); este
documento cobre a implementação do console.

## Stack e propriedade de estado

- SPA React com Vite+, TypeScript estrito e TanStack Router. As consultas usam
  o provider reativo do Convex (`ConvexBetterAuthProvider`); o console não
  instala TanStack Query nem mantém um segundo cache de dados privados.
- Better Auth para sessão. Consultas protegidas esperam o token Convex estar
  pronto, seguindo o estado autenticado da integração.
- CSS próprio, sem Tailwind no console: tokens em `ui/tokens.css`, componentes
  base em `ui/` ([Sistema visual](#sistema-visual)).
- Estado remoto pertence ao backend. Filtros e paginação compartilháveis ficam
  na URL; estado temporário de formulário fica no formulário.
- Não usar duas assinaturas ou caches independentes para o mesmo recurso. Para
  dados vivos, use as assinaturas Convex; polling manual não as substitui.
- Regras de negócio, limites e permissões não são reimplementados só em
  componentes. O backend informa capacidades e erros; a validação antecipada
  orienta, mas a tela sempre trata a rejeição do servidor.
- O painel usa funções Convex autenticadas; o integrador usa REST e SDK. Ambos
  seguem as mesmas permissões e regras de domínio, sem expor mutation interna.
- O código fica numa pasta por domínio em `apps/console/src` (#144):
  `session/` (login, conta, sessão e `/console`), `organizations/` (lista,
  shell e início da organização), `companies/`, `documents/`, `imports/`
  (importação, recusas e consulta pelo DANFE), `captures/`, `issuance/`
  (emissão e perfil NFS-e), `terms/` (termos e política), `operations/`,
  `exports/`, `billing/` (planos, uso e limites), `projects/` (projetos,
  chaves, concessões e conexão do sistema), `webhooks/`, `stripe/`
  (integração Stripe do projeto), `lib/` (cliente e cache Convex, ambiente,
  formatação, erros, rascunhos e componentes de produto), `ui/` (sistema
  visual), `dev/` (telas só de desenvolvimento) e `site/` (site público). Na
  raiz ficam só as entradas (`main.tsx`, `console-entry.ts`, `entry.ts`,
  `routes.tsx`), `console-task.ts`, que o site também importa, e o CSS
  compartilhado entre domínios (`gestao.css`, `fiscal.css`). Cada teste fica
  ao lado do arquivo que testa. Importe por caminhos relativos e pelos pacotes
  `@freecorps/*`.
- A entrada do console se divide por responsabilidade: `main.tsx` só
  inicializa (CSS, tema, link de convite, token antecipado e render);
  `convex-client.ts` cria o cliente Convex; `routes.tsx` compõe a árvore de
  rotas, os loaders de consulta antecipada e o router; `session-layout.tsx`
  tem o quadro raiz, o erro de rota e as telas de sessão;
  `protected-layout.tsx` tem o layout protegido, com o shell; `login.tsx` e
  `console-home.tsx` têm o login e as páginas de `/console`. A dependência
  segue em um sentido só: `main.tsx` → `routes.tsx` → layouts e páginas; nenhum
  deles importa `main.tsx` ou `routes.tsx`.
- Cada rota baixa só o próprio código (#566). O `main` leva React, o router, o
  login e as telas de sessão; o layout protegido (shell, lateral e conferência
  da sessão), as páginas de `/console`, a lista de organizações
  (`organization-list.tsx`), o layout da organização
  (`organization-layout.tsx`), o Início (`organization-home.tsx`), Membros e
  Configurações (`organization-settings.tsx`), o aceite de convite
  (`accept-invitation.tsx`) e cada página são chunks preguiçosos, cada um com o
  seu `lazyRouteComponent`. `organizations.tsx` guarda só o tipo
  `Organization` e o endereço sugerido. O texto dos termos de uso só baixa
  quando o servidor aponta uma versão: o aviso de aceite pendente no layout e
  o aceite no formulário de criação da lista são `lazy`. A paleta de comandos e a ajuda de atalhos
  (`shell-palette.tsx`, `shortcuts-help.tsx`) baixam com o navegador ocioso ou
  no primeiro uso. Um import estático novo entre esses módulos junta os chunks
  de novo: confira com a medição por rota de
  [docs/v1.0/evidence/566](../v1.0/evidence/566/README.md).

### React Compiler

O build e os testes compilam `apps/console/src` com o React Compiler
(`babel-plugin-react-compiler`, configurado em `apps/console/react-compiler.ts`
e usado pelo `vite.config.ts` do console e pelo da raiz). Ele memoriza
componentes e hooks: código novo não escreve `useMemo`, `useCallback` nem
`memo` à mão para desempenho. Os existentes ficam até serem revistos (#166).
Arquivos `*.test.*` e o Worker ficam fora.

Uma função que o compilador não entende fica como está, sem memorização, e o
build segue. Os motivos de hoje:

- sintaxe que o compilador 1.0 ainda não trata (`Todo`): `try` com `finally`
  ou sem `catch`, `throw` dentro de `try`, condicional, `&&`/`||` ou `?.`
  dentro de `try`/`catch`, `??=`, `import()`, função chamada antes da sua
  declaração, `new` num valor padrão de parâmetro e `as` numa chave calculada
  de objeto;
- `eslint-disable` de `react-hooks/*` na função (`Suppression`);
- leitura de `ref.current` durante o render (`Refs`).

Para listar o que ficou de fora, passe um `logger` a `consoleReact()` e
registre os eventos `CompileError`.

O compilador guarda o que o render calcula e só calcula de novo quando muda
uma prop, um estado ou o retorno de um hook. Um valor de fora do React lido
durante o render fica guardado como estava: o relógio (`Date.now()`,
`new Date()`), a URL (`window.location`), o armazenamento (`localStorage`,
`sessionStorage`) e variáveis de módulo. Leia esses valores por um hook:
`useNow(prazo)`, `useMinute()` ou `useTodayInBrasilia()`
(`product-components.tsx`) para o relógio, `useLocation` ou `useRouterState` do
TanStack Router para a URL, e estado ou `useSyncExternalStore` para o
armazenamento (`subscribeRememberedOrganization` em `session-handoff.ts`).

Uma função auxiliar fora do componente que lê o relógio por dentro não resolve
sozinha: o compilador guarda a chamada pelos argumentos e só chama de novo
quando um deles muda. Ela serve quando um argumento muda com o tempo (o valor de
`useNow`, de `useMinute` ou de um estado que um timer atualiza): `outOfForce` em
`usage.tsx` recebe o `clock` que avança a cada 30 s. Sem isso, leia o relógio
por um hook, como `referenceScope` em `municipality.tsx` passou a receber o dia
de `useTodayInBrasilia()`. Ler esses valores num handler, num efeito ou no
inicializador de `useState` continua certo.

Quando uma PR tira de uma função o motivo que fazia o compilador pulá-la,
confira as leituras de relógio, URL e armazenamento no render dela: hoje
`todayInBrasilia()` em `DraftForm` (`issuance-form.tsx`) e em `ProfileForm`
(`nfse-profile.tsx`), `Date.now()` em `PlanCatalog` (`plans.tsx`) e
`window.location`, `browserSessionHint()` e `hasPendingInvitation()` em
`ProtectedLayout` (`protected-layout.tsx`) só estão certos porque essas funções
são puladas.

Com o compilador, um pai que renderiza de novo com as mesmas props devolve os
filhos memorizados. Num teste, um mock que lê dados de uma variável durante o
render não faz a tela renderizar: troque uma prop (uma organização nova, por
exemplo) no `rerender`, como o `useQuery` real faz pela assinatura.

### Efeitos

Um `useEffect` sincroniza com algo de fora do React: DOM e foco, timer,
assinatura, armazenamento, URL ou servidor. Os outros dois usos têm caminho
próprio:

- copiar prop ou consulta para o estado vira cálculo no render; quando o valor
  anterior importa, guarde-o no estado e ajuste durante o render
  (`if (anterior !== atual) { setAnterior(atual); ... }`, como `useSettled` em
  `product-components.tsx`);
- reagir a uma mudança de estado que o próprio console causou vai para o
  handler do evento que a causou.

`freecorps/no-unreasoned-state-sync` reprova o efeito que só grava estado sem
`// sync: <motivo>` acima ([lint.md](lint.md#no-unreasoned-state-sync)).

## Rotas e navegação

### Árvore de rotas

As rotas são escritas à mão em `routes.tsx`, numa árvore só; não há árvore
gerada. Todas as páginas autenticadas (`/console/*`, `/app/*`,
`/accept-invitation` e `/account`) ficam sob um layout sem caminho, que confere
a sessão e desenha o shell uma vez; navegar troca apenas a página dentro dele.

| Rota                                                                        | Conteúdo                                                                |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `/`                                                                         | Site público                                                            |
| `/login`, `/signup`, `/verify-email`, `/forgot-password`, `/reset-password` | Entrada e recuperação de sessão                                         |
| `/accept-invitation`                                                        | Código do convite e confirmação após autenticação                       |
| `/account`                                                                  | Nome, e-mail e exclusão da conta                                        |
| `/console`                                                                  | Redirecionamento compatível; página própria do acesso de validação M0   |
| `/console/diagnostico`, `/console/componentes`, `/console/prototipo/:tela`  | Ferramentas internas; componentes e protótipo só no desenvolvimento     |
| `/app`                                                                      | Lista de organizações, criação e link para aceitar convite              |
| `/app/:organizationSlug`                                                    | Início da organização, com a tarefa em `?tarefa=`                       |
| `…/settings/members`, `…/settings/organization`                             | Membros e convites; nome, atividade e encerramento                      |
| `…/onboarding`                                                              | Primeiros passos, destino da etapa "Escolher a empresa" da importação   |
| `…/companies` e `…/companies/:companyId`                                    | Empresas; abas de cadastro, fiscal, certificado, CNPJ, captura e acesso |
| `…/documents`                                                               | Lista, filtros, detalhe e versão por parâmetros de busca                |
| `…/imports`                                                                 | Importação de XML                                                       |
| `…/imports/danfe`                                                           | Consulta de NF-e pelo DANFE no portal oficial, sem importar             |
| `…/issuances`                                                               | Emissão NFS-e, detalhe e filtros (`state`, `from`, `to`) na URL         |
| `…/exports`                                                                 | Exportações                                                             |
| `…/references`                                                              | Tabelas de referência (municípios, NCM, CFOP e IBS/CBS)                 |
| `…/usage`                                                                   | Uso e plano                                                             |
| `…/operations`                                                              | Operação e suporte, `?ref=` e filtros da auditoria na URL               |
| `…/developer/:secao` e `…/developer/:secao/:projectId`                      | Projetos: `projects`, `keys`, `webhooks`, `stripe` e `quickstart`       |
| `…/developer/connect` e `…/developer/connect/:projectId`                    | Conectar meu sistema: projeto, concessões e chave em um percurso        |

Prefixo organizacional `/app/:organizationSlug`: o slug serve à navegação; o
backend resolve e valida a identidade. A URL nunca prova autorização. Não
adicione menus vazios para capacidades sem backend.

`/app/$organizationSlug` é o layout da organização (`OrganizationLayout`):
mostra a organização autorizada uma vez por endereço e por conexão e entrega
`org` e `contextKey` à página abaixo. Cada página tem seu chunk, carregado pelo router
(`lazyRouteComponent`) junto com o layout, sem esperar
`organizations.context`. Passar o mouse ou o foco num link baixa o chunk
(`defaultPreload: "intent"`); os dados continuam nas assinaturas Convex. No
toque não há hover: com a organização aberta, o shell baixa o código das
páginas do menu do papel com o navegador ocioso, uma por vez e na ordem do
menu (`menu-preload.ts`), sem rodar os `loader`s, que pedem consultas (#605).
Os módulos pequenos usados por mais de uma página (controles de `ui/`,
formatação, seletor de empresa, componentes de produto) saem num chunk só,
`console-shared`, definido em `apps/console/vite.config.ts`. Enquanto o código
chega, a página anterior fica por 150 ms e depois dá lugar a "Carregando a
página…" dentro do shell, até a página ficar pronta, sem tempo mínimo
(`defaultPendingMs` e `defaultPendingMinMs: 0`). Na carga a frio, o aviso
"Carregando o painel…" do `console.html`, no meio da tela com um indicador
girando (`session/boot-loading.css`, a única folha bloqueante do painel, com
as cores do tema que `public/theme.js` aplica), continua até o router mostrar
a primeira rota (`session/boot-notice.tsx`), sem quadro vazio entre os dois;
o React o redesenha igual, com o indicador no mesmo ângulo.
As fontes não têm `preload`: medido em 4G lento, ele atrasou a primeira
pintura sem tirar deslocamento ([evidência](../v1.0/evidence/605/README.md)).
"Verificando sua sessão…" aparece só enquanto a sessão é conferida. As
esperas da sessão, da organização e do código da página usam o mesmo
`PageSkeleton` (`ui/layout.tsx`), com a geometria de `PageHeader` e de um
`Card`, e os esqueletos pulsam numa fase comum: a carga passa de uma etapa à
outra sem mudar nada na tela, e o Início chega com o cabeçalho e o cartão no
mesmo lugar (#565). Voltar e avançar restauram a rolagem.

Cada rota que mostra uma página declara o nome da tela em `staticData.title`
(texto, ou função dos parâmetros para as seções de `settings` e `developer`),
e a aba do navegador mostra "<tela> · Freecorps Fiscal" (`lib/screen.tsx`,
#657). Rota nova sem título quebra o teste que percorre a árvore em
`navigation.test.tsx`. Depois de uma navegação para outro caminho, o foco vai
ao `h1` da página nova, que o leitor de tela lê como leria uma página
carregada; a página cujo título chega com os dados recebe o foco quando ele
aparece. O foco fica onde está na carga a frio e nos redirecionamentos dela
(nada move o foco antes de a pessoa usar o teclado ou o ponteiro, para o
primeiro Tab ainda chegar a "Pular para o conteúdo"), numa troca só de
parâmetros de busca e quando já está num controle da página (as abas de `TabNav` de um
projeto, por exemplo) ou a pessoa o levou a outro lugar enquanto esperava.

Dentro da página, o que espera dado reserva o tamanho do que vai chegar
(#645). Um formulário que depende de uma resposta do servidor
(`account.capabilities` no cadastro, na verificação, na recuperação e no
convite de Membros) aparece de imediato no tamanho final e só o envio espera,
desabilitado e anunciado; um texto que promete algo ainda não confirmado
guarda o lugar invisível (`ui-reserve`). Num painel sem e-mail de contas o
cartão ainda troca uma vez, pelo aviso de indisponível, e o cadastro de quem
provavelmente já tem sessão (`session-hint.ts`) espera com o esqueleto, porque
segue para o console. A primeira página de uma tabela espera com
`DataTable loading`, que mantém o cabeçalho e desenha linhas de esqueleto com
o `placeholder` de cada coluna, nas classes da célula de verdade. A Geist Mono
tem um fallback com as métricas dela (`Geist Mono Fallback` em
`ui/tokens.css`): no Windows a pilha cai na Consolas, mais estreita, e o CNPJ
mudava a quebra de linha quando a fonte chegava.

### Casa e redirecionamento

O login, a marca e "Voltar ao painel" abrem a última organização usada neste
navegador direto em `/app/<endereço>`: só o endereço público fica em
`localStorage["fnfe:console-organization"]`, o layout o confere no servidor e o
esquece quando ele não abre mais. Sem organização lembrada, vão a `/console`,
que pergunta a `organizations.landing` pela única organização da pessoa. `/app`
é o destino quando não há nenhuma ou há várias sem uma lembrada. Sair esquece a
organização lembrada.

O login volta ao destino de `?redirect=`, preenchido pela tela de sessão com o
endereço aberto, consulta incluída. `safeRedirect` (`session-handoff.ts`) só
aceita caminhos de `/app`, `/console` e `/accept-invitation` formados por
letras, números, `-` e `_` entre barras simples, com consulta restrita a
caracteres seguros e sem caracteres de controle, mesmo codificados; recusa
fragmento, `//`, `\`, `..`, esquemas e codificações de barra. O resto cai na
casa. Com a sessão já aberta, o cadastro vai direto a esse destino, como o
login.

A tarefa escolhida antes da conta (#510) usa o mesmo `?redirect=`:
`taskEntryHref(tarefa)` (`console-task.ts`) monta
`/signup?redirect=%2Fconsole%3Ftarefa%3Dimportar`, e o cadastro, a
verificação e o login devolvem a `/console?tarefa=importar`. `/console` e
`/app` aceitam só uma tarefa conhecida (`taskSearch`; o resto da consulta,
inclusive outro `redirect`, cai); a casa a leva a `/app/<endereço>?tarefa=…`
da organização que `organizations.landing` abre, ou a `/app?tarefa=…`, cuja
lista e cuja criação da primeira organização abrem o Início com ela. O
destino (#758) segue o mesmo caminho: `destinationEntryHref("plano")` monta
`/signup?redirect=%2Fconsole%3Fdestino%3Dplano`, `/console` e `/app` aceitam
só um `destino` conhecido (`entrySearch`), e `organizationEntry` abre
`/app/<endereço>/usage` (Uso e plano) em vez do Início, pela casa, pela lista
ou pela criação da primeira organização. Só quem gerencia a organização
(proprietário ou administrador) vai a Uso e plano: a casa lê
`manageOrganization` de `organizations.landing`, e a lista, o papel de cada
organização; os outros papéis abrem o Início com a tarefa. O destino é um nome
de lista fechada, nunca um caminho, e a página confere o papel no servidor. O valor nunca leva
id de organização ou empresa: a organização é autorizada pelo
servidor quando o Início carrega. O convite (`?redirect=/accept-invitation`)
continua com prioridade, e os endereços diretos `/app/<endereço>/…` não mudam.

O cadastro também oferece os planos (`session/signup-plan.tsx`). O plano pago
escolhido entra no retorno pelo mesmo caminho, com `redirectWithPlan` (no
mesmo módulo, fora do bundle principal): `plano` (`essencial`, `intermediario`, `grande`) e `ciclo` (`mensal`,
`anual`), de lista fechada (`planSearch`). O Sandbox não tem valor, porque é
onde toda organização começa, e o retorno a caminho de um convite não oferece
planos (`plansAtSignup`). Com plano pago, `organizationEntry` abre a etapa de
contratação (`/app/<slug>/contratar?plano=&ciclo=`, `billing/hire.tsx`): o
plano, o preço de hoje e o da renovação, "Pagar com cartão no Stripe" e
"Continuar no Sandbox por enquanto". Ela chama `billing.checkout` com
`back: "contratar"`, e o Stripe volta para ela com `cobranca=retorno` ou
`cancelado`; na volta, a etapa pede uma conferência, espera a confirmação pela
assinatura de `billing.overview` e abre Uso e plano quando o plano pago entra
em vigor. A escolha não compra nada; `billing.checkout` confere papel,
catálogo, admissão e preço.

Quando o transporte ainda tem um token que o servidor não reconhece
(`access.session` nulo), a tela oferece "Sair e entrar novamente" em vez de
mandar ao login, que devolveria a pessoa ao mesmo ponto; esse botão encerra o
token e abre o login com o endereço em `?redirect=`. O "Sair" do menu da conta
encerra a sessão e vai à landing (`/`). As duas saídas recarregam a página com
`location.replace`, que fecha todas as assinaturas de uma vez e não deixa o
Voltar reabrir a página protegida.

### Shell, paleta e menu

O console autenticado vive num shell único (`app-shell.tsx`): lateral com o
seletor de organização (nome e papel; troca e "Todas as organizações"; a lista
`organizations.listMine` só é assinada com o menu aberto ou com o ponteiro ou o
foco no botão, e por mais um minuto depois, para que reabrir logo em seguida
mostre as páginas já carregadas; o nome atual vem do contexto), a busca
"Buscar ou ir para…" (⌘K / Ctrl+K), a navegação, o indicador único do ambiente
(com o perfil do build, quando há um, e a versão no título) e, no rodapé,
o menu da conta: tema, "Todas as organizações", "Aceitar convite" e "Sair".
Fora de uma organização, a lateral mostra a marca e os destinos gerais
(Organizações, Aceitar convite e, para operadores da plataforma, Diagnóstico).
"Aceitar convite" sai da lateral, do menu e da paleta quando
`account.capabilities.invitationEmail` é `false`. Pela mesma regra, a página
Organizações (`/app`) tira o botão "Aceitar um convite" e deixa de citar
convites no estado vazio e no cartão de criar organização. A rota
`/accept-invitation` continua aberta para os links de convites já enviados.
As telas não repetem ambiente nem nome da organização. Login, cadastro,
verificação e recuperação usam `auth-layout.tsx`: marca, perfil do build
quando há um, tema e um cartão central, com a versão no rodapé.

O indicador de ambiente (`environment-stamp.tsx`, só no shell do console)
vem do deployment, pela query pública `deployment.current`. O texto diz o
ambiente; a cor do selo só acompanha:

- "Sandbox · Emissão sem validade fiscal", em atenção (`warning`). O texto
  fala da emissão simulada, não das notas: uma NF-e real importada no Sandbox
  continua valendo (#108).
- "Produção · Sem emissão de NFS-e", neutro, num deployment de produção, como
  o alvo da #50.
- "Produção", neutro e sem complemento, num build de produção enquanto o
  servidor não respondeu.
- No deployment do site, que guarda também a captura fiscal e a emissão real
  (ADR 0007, §1; ADR 0013), o selo fica abaixo do seletor de ambiente, dois
  botões "Sandbox" e "Produção". O selo diz o ambiente escolhido: "Produção ·
  Notas reais, com validade fiscal", em destaque (`info`, a marcação permanente do modo
  fiscal), ou o Sandbox de sempre. Com Produção escolhida, a casca inteira
  leva uma faixa `info` no topo (`data-environment` em `.app-shell`). O selo
  só muda depois de `deployment.current` responder. Nunca "Sem validade
  fiscal" sobre notas reais.

O seletor (`product-environment.tsx`) vale para o console inteiro: cada tela
mostra e opera só o ambiente escolhido, e o servidor confere o ambiente contra
a empresa em toda função. Produção aparece para uma organização com alguma
empresa que já teve a captura fiscal liberada ou a emissão real ativada
(`deployment.environments`) e, antes disso, só para Proprietário e
Administrador enquanto o deployment oferece a captura fiscal ou a emissão
real, porque as duas se liberam dentro de Produção; sem
nada disso, o seletor não aparece e tudo é Sandbox. Nenhum formulário escolhe
o ambiente por conta própria: a chave nova, o passo a passo de "Conectar meu
sistema", os webhooks e o pacote de exportação usam o da lateral, e o outro
ambiente exige trocar na lateral, o que leva ao início da seção. Um deployment de produção
(#50) só serve Produção, sem seletor. A escolha vale por organização,
na aba do navegador (`sessionStorage`): outra aba ou o console reaberto
começa no Sandbox. Trocar de ambiente leva ao início da seção aberta
(`sectionRoot`), porque o registro, o filtro e o formulário abertos pertencem
ao ambiente anterior. Toda troca feita pelo usuário, na lateral ou num botão
"Trocar para…", abre um aviso modal (`NoticeDialog`) com o nome do ambiente
novo e o que ele significa para as notas. Só o botão "Entendi" o fecha; clique
fora e Esc não fazem nada. Abrir o console não avisa. Importar XML existe só no Sandbox deste
deployment; em Produção, diz isso e oferece a volta (`sandbox-only.tsx`).
Emissão NFS-e serve os dois: em Produção, mostra antes a liberação da
empresa ([ISSUANCE.md](../plataforma/ISSUANCE.md#liberação-da-emissão-real)). Exportações e a auditoria de Operação listam pedidos e
linhas dos dois ambientes, cada um com o seu; o pacote novo é do ambiente
escolhido. O Início conta os dois ambientes.

Enquanto a query não responde, o selo usa o ambiente que o build espera
(`VITE_PRODUCT_ENV=production` só no build de um console de produção; sem
ela, sandbox), para a primeira pintura do sandbox não mudar. A validade fiscal
nunca vem do build. Nenhuma query com escopo fiscal parte da dica: até
`deployment.current` responder (`confirmed` de `useDeployment`), o seletor de
empresa (`company-context.tsx`) mostra o carregamento e não entrega o escopo,
e a pré-carga de Documentos, a lista de Webhooks e o salvar de monitores em
Operação esperam. Depois, o ambiente confirmado dá o escopo das telas fiscais
(`companyScope`), de Operação e de Webhooks, e o título das páginas
("Emissões / Produção", "Documentos / Produção", o selo "Produção" em
Webhooks). No site, Produção existe por empresa, para a captura fiscal
liberada (ADR 0007): as abas de Documentos, o painel da captura, Exportações e
Webhooks dizem o ambiente pelo nome (`environmentNames`); no telefone, onde o
selo fica na gaveta, o título e as abas da página dizem o ambiente. Antes e
depois em
console-ambiente-producao
e 433.

Depois do texto do selo vem o rótulo do perfil técnico do build
(`deploymentLabel` em `environment.ts`, de `VITE_APP_ENV`): "Desenvolvimento
local" no worktree, "Instalação própria local" no servidor de
`scripts/selfhost.mjs up` e "Ambiente de validação" no console de validação,
que compila sem `VITE_APP_ENV`. O perfil `installation` não tem rótulo:
`selfhost.mjs build-hosted` compila com ele tanto o serviço hospedado da
Freecorps quanto a instalação hospedada de um operador, e nada no build
distingue os dois além da origem pública: só o `Deploy production` passa
`PUBLIC_SITE_ORIGIN`, que torna o site indexável
([PUBLIC.md](../plataforma/PUBLIC.md#indexação-e-publicação)). O rótulo nunca afirma disponibilidade fiscal.

As telas de conta (`auth-layout.tsx`) não mostram o selo nem outro texto
fiscal: antes da sessão não há dado na tela, e a importação em sandbox, a
emissão simulada e a captura fiscal liberada por empresa (ADR 0007) dependem
do deployment e da empresa. O cabeçalho mostra só o rótulo do perfil, quando
há um, com a versão no título. O texto fiscal fica no shell, onde cada página
declara os dados que mostra (`useShownEnvironment`).

O login fala da entrada no painel. Com `account.capabilities.registration`, ele
oferece criar conta, verificar e-mail e recuperar senha, e diz que o cadastro
vale para e-mails autorizados no painel: o hospedado só atende os de
`ACCOUNT_EMAIL_RECIPIENTS` ([ACCOUNT-EMAIL.md](../plataforma/ACCOUNT-EMAIL.md)).
Sem cadastro, o
servidor não envia e-mails de conta, nem convites, e não há troca de senha
pelo administrador: o login e as telas de conta dizem que o painel não aceita
novas contas nem recupera a senha por e-mail e pedem uma conta existente.
Convite só aparece quando a pessoa chega por `/accept-invitation`.
O código do convite só chega à pessoa por e-mail, então, com
`account.capabilities.invitationEmail` em `false`, o cartão "Convidar uma
pessoa" em Membros troca o formulário pelo aviso de que o painel não envia
e-mails de conta e pede que a pessoa solicite a quem administra o painel que
ative esse envio. Enquanto a resposta não chega, o cartão mostra só o
carregamento. A lista de convites continua, com o estado vazio "Nenhum
convite nesta organização.", e o cartão "E-mail de acesso" de Minha conta
deixa de dizer que o endereço recebe os convites. O código da troca de
e-mail também só chega por e-mail: com `account.capabilities.emailChange` em
`false`, esse cartão continua mostrando o e-mail atual, mas tira os
formulários da troca e o texto sobre o código e mostra o aviso "Este painel
não troca o e-mail de acesso.", que pede a quem administra o painel que
ative o envio de e-mails de conta. Enquanto a resposta não chega, o
formulário fica como estava. A visão
de validação do início (`console-home.tsx`) só existe no console de
validação, compilado sem `VITE_APP_ENV`; nos outros perfis, `/console` leva
operadores da plataforma ao trabalho como qualquer conta. Do mesmo modo, a
página Diagnóstico só se chama "Validação" e só declara as integrações fiscais
no console de validação. O registro de persistência também só aparece lá: é
uma sonda da validação, que fora dela só o serviço hospedado cria, uma vez,
na primeira instalação, e os outros builds nem têm; então, fora da validação, a
página mostra apenas a versão do painel.

A paleta de comandos tem os destinos da lateral, com o atalho de cada um e a
tela aberta marcada como "Aberta", as ações "Nova emissão NFS-e" e "Importar
XML" (só para quem opera documentos), as outras organizações da pessoa (a lista
só é pedida com a paleta aberta), as telas gerais, a lateral, os atalhos e o
tema. Com a busca vazia, os quatro comandos usados por último neste navegador
abrem o grupo "Recentes", fora do grupo de origem; na busca, quem começa pelo
termo digitado vem antes.

Abaixo da busca fica "Novo", e o sino fica no topo, ao lado do seletor de
organização (`sidebar-tools.tsx`). "Novo" abre, pelo
papel, Emitir NFS-e e Importar XML (quem opera documentos), Consultar DANFE
(todos) e Convidar pessoa (quem administra membros); com uma ação só, o botão
some. O sino mostra as pendências da organização pela query
`consoleHome.alerts`, a mesma que o Início assina, com os mesmos argumentos
(`alertsArgs`), então o console mantém uma assinatura só para os dois (#569):
os mesmos itens, na mesma ordem e com os mesmos textos (`pending-items.tsx`).
Por não ler documentos fiscais, nota nova não a refaz. O número (até "9+") ganha a cor de atenção quando há certificado
ou captura entre as pendências; cada item leva à emissão, à importação ou à aba
da empresa, e o último, ao Início. Como o Início lista as mesmas 10 primeiras,
o sino diz quantas mostra ("aqui as 10 mais urgentes") em vez de prometer
outras lá. O relógio do sino e do Início (`useHourClock`, arredondado à hora,
um só para todos) é refeito a cada minuto, porque a lateral fica montada por
horas. Some para quem não lê o trabalho fiscal
no console.

Atalhos de teclado (`ui/shortcuts.ts`) valem fora de campos de texto e de
camadas modais: `/` também abre a paleta, `G` depois uma letra leva a um
destino da organização (a letra fica em `organizationDestinations`, aparece ao
passar o mouse no item e na paleta), `[` recolhe a lateral e `?` abre a lista
dos atalhos do papel. Recolhida, a lateral de tela larga mostra só os ícones,
com o nome num balão ao passar o mouse ou focar e o ambiente como uma sigla
(SBX ou PRD) que expande a lateral para trocar; a escolha fica neste navegador.
Abaixo de 960 px, `[` abre a gaveta. A
organização vem da rota: o shell abre a entrada do endereço
(`organization-entry.tsx`, pelo `$organizationSlug` e pela conexão), assina
`organizations.context` e a entrega ao layout da organização, e os dois
desenham a mesma resposta no mesmo render, sem efeito que a empurre de volta.
Os avisos acima das páginas (termos de uso, custódia do arquivo e encerramento
por inatividade) vêm nessa resposta (`termsOfUse`, `custody` e `idleClosure`),
sem assinatura por página: aparecem no primeiro desenho do layout e não
empurram o conteúdo depois (#621).
O item marcado vem do `staticData` da página. Navegar na mesma organização só
atualiza o item marcado; enquanto o servidor não autorizou, e ao trocar, sair
ou perder a conexão, o seletor e o menu somem junto com o conteúdo.

O menu da organização segue o papel (`organizationDestinations` em
`organization-navigation.tsx`, a mesma lista da paleta), na ordem do uso
diário. Primeiro o trabalho, sem rótulo: Início, Documentos, Importar XML
(para quem opera documentos), Emissões NFS-e e Empresas, que sobe porque
certificado vencido ou captura parada travam o resto. Depois Consultas, para
qualquer membro: Consultar DANFE e Tabelas de referência. Por fim Organização, o que
se ajusta de vez em quando: Projetos, Membros, Uso e plano, Exportações
(para quem lê documentos; a exportação de uma nota fica no próprio documento),
Operação e suporte e Configurações, conforme as capacidades. O developer não vê
o trabalho fiscal, que lê só pela API dos projetos
([ADR 0005](../adr/0005-console-sem-projeto.md)); para ele, Projetos sobe
para o grupo do trabalho.
Esconder o item é orientação: a rota direta mostra a mensagem de papel e o
servidor continua negando. Até 960 px, a lateral vira uma gaveta aberta por
"Abrir menu", com o foco preso enquanto aberta; Esc, tocar fora ou navegar
fecham. O item atual fica marcado, inclusive nas subseções de projetos e, para
Início, em `/onboarding`. A lateral fica ancorada à esquerda, com rolagem
própria quando a altura é pequena.

### Erros de página

Um erro de página fica no lugar da página, com o shell em volta. Só as recusas
de sessão e acesso (`UNAUTHENTICATED`, `EMAIL_UNVERIFIED`, `ACCESS_DENIED`)
mostram "Não foi possível confirmar o acesso" com "Verificar sessão
novamente"; `NOT_FOUND` (registro removido ou fora das organizações da
pessoa, que o servidor não distingue) mostra "Registro não encontrado"; os
demais mostram "Não foi possível carregar esta página". Os dois últimos têm
"Tentar novamente", que refaz a página sem sair dela. Mudar de endereço ou de
sessão esquece o erro (`route-errors.tsx`).

### Sem conexão ou servidor fora

O console lê a conexão por dois sinais que já chegam como eventos, sem
consultar o servidor de novo nem trocar assinatura por polling
(`lib/connection.ts`, #664): o `online`/`offline` do navegador, que sabe na
hora que a rede caiu, e o estado do WebSocket do Convex, que percebe o
servidor que parou de responder. Sem rede, o problema é `offline`; com rede e
o WebSocket fechado por 5 s seguidos (`UNREACHABLE_MS`), é `unreachable`. Uma
reconexão mais curta não mostra nada.

- **Carga inicial.** No lugar de "Verificando sua sessão…", a espera mostra
  "Sem conexão com a internet" ou "Não conseguimos falar com o servidor".
  Uma sessão que o Better Auth não conseguiu pedir (erro de rede, não 401)
  também é servidor fora, e não "Entre para continuar": sem resposta não há
  prova de que a sessão terminou. O Better Auth pede a sessão de novo quando o
  navegador volta a ficar online, e o layout protegido pede de novo a cada
  nova conexão do Convex, que marca a volta do servidor; enquanto pede, o
  aviso fica (o Better Auth limpa o erro durante o novo pedido).
- **No meio do uso.** Uma faixa no rodapé de toda tela (`ConnectionBanner`,
  `role="status"`) diz o mesmo sem tirar a página do lugar, e conta as
  mutations que o cliente Convex segura e reenvia quando a conexão volta ("1
  alteração aguarda a conexão para ser enviada e ainda não foi confirmada.").
  As actions sem resposta aparecem à parte ("1 pedido ainda não teve resposta
  do servidor e não foi confirmado."), sem prometer envio: a que já tinha
  saído quando a conexão caiu é recusada pelo cliente, não reenviada. Enquanto a faixa está à vista, o fim
  da página ganha espaço embaixo dela; a faixa fica acima da gaveta do
  celular e abaixo de diálogos e menus. Só a
  resposta do servidor confirma cada uma; a tela de sucesso vem depois dela.
  Quando a página já diz o problema no lugar dela, a faixa some
  (`useClaimConnectionMessage`), para não repetir a mensagem.
- **Navegação.** O `lazyRouteComponent` do roteador recarrega o documento
  quando o código de uma rota não baixa, o que resolve um deploy que trocou o
  chunk, mas sem rede termina na página de erro do navegador, fora do console.
  As rotas usam `routeComponent` (`routes.tsx`), que, com o navegador
  offline ou nos 10 s depois do evento `online` (`RECONNECT_GRACE_MS`; o
  evento costuma vir antes de o DNS responder), troca essa falha por
  `PageOfflineError`: a rota mostra "Esta página não carregou: sem conexão
  com a internet." com "Tentar novamente" e baixa o código sozinha no evento
  `online` e a cada nova conexão do Convex. Fora disso, a recarga do deploy
  continua.
- **Ação.** Sem rede, a ação é conferir a conexão, e não há botão de
  recarregar, que terminaria na página de erro do navegador. Com o servidor
  fora, "Recarregar a página" fica ao lado do aviso. Nos dois casos as
  assinaturas voltam sozinhas quando o WebSocket reconecta.

O layout da organização continua desmontando formulários e consultas
privadas quando o WebSocket cai ([Entrada de contexto](#entrada-de-contexto)).
Abrir o console sem rede nenhuma não chega ao código do painel: o navegador
mostra a própria página de erro, porque o console não tem service worker. Numa
rede sem internet de fato (portal cativo), o navegador se diz online: o aviso
é o de servidor fora, e recarregar ali também termina na página de erro do
navegador. Um token do Convex que venceu sem rede e não foi renovado continua
levando a "Entre para continuar" depois que a sessão do Better Auth responde.

### Padrões de página

Um ajuste de configuração usa `Card` com `className="ui-card--split"`: o
título e a descrição à esquerda, o controle à direita (a partir de 900px;
abaixo, empilhados). Configurações, Membros (convite) e Operação (investigar)
usam esse padrão. Um vazio dentro de um cartão é uma linha (ícone ao lado do
texto), não um bloco centralizado. Listas longas ficam em linhas de duas
linhas de texto, com ações e detalhes no fim da segunda; os detalhes abrem
abaixo da linha por um botão com `aria-expanded` (auditoria, "Como conta" do
uso). Em Operação, monitoramento e notificações ficam lado a lado enquanto o
formulário do monitor está fechado.

### Início

O Início (`organization-home.tsx`) lê duas queries: `consoleHome.summary`, com
as contagens do mês e a prontidão das tarefas, e `consoleHome.alerts`, a do
sino, com as pendências e as importações com falha do mês (#569). `summary` não
lê arquivo de importação, operação nem captura em atenção: os arquivos de uma
importação em curso mudam a cada passo e só `alerts` precisa deles. A rota
pede as duas na mesma ida (o developer, que não lê o trabalho fiscal, só
`summary`); as duas e o sino seguem o mesmo relógio (`useHourClock`) e a mesma
chave de contexto (`pageContextKey`). Por empresa, `alerts` consulta em paralelo
as operações das emissões em processamento e verifica até cinco lotes de
importação em paralelo. Em cada lote, para no primeiro arquivo com pendência.
O Início mostra, nas empresas
que o membro acessa: a tarefa escolhida e suas etapas (abaixo); as pendências
(certificado vencido ou vencendo em até 30 dias,
"Captura fiscal (Produção)" em atenção ou sem consulta respondida há 30 dias
ou mais, pausada ou não, enquanto a liberação fiscal vale (#422), com o
motivo da atenção nas palavras do painel da captura (#432), emissões rejeitadas,
em reconciliação ou pausadas no mês, importações com falha), cada uma com link
para o registro (a captura abre `?aba=captura`); e as contagens do mês. Uma
importação com falha é um lote com algum arquivo recusado, com falha ou pausado,
contado uma vez, pela mesma regra da tela de importação (`importFileOutcome`,
#507): processamento concluído com `XML_SCHEMA_UNSUPPORTED` é XML recusado,
não documento importado. Importado, duplicado, com ressalva, não enviado e em
andamento não são pendência; um lote com recusa e outro arquivo em andamento é. Quando
alguma empresa que o membro lê tem Produção, liberada ou retirada, os
documentos recebidos aparecem separados em sandbox e Produção. Não há etapa
de projeto ou concessão. A consulta é limitada a 10 empresas, aos 100 registros
mais recentes de cada uma no mês, em cada ambiente, e às 5 importações mais recentes; ao atingir
um limite, a contagem aparece com "+". No limite, cada consulta cabe com folga
nos limites de uma transação Convex (medição da #285); os tetos de
`consoleHome` em `budget.json` são a leitura medida na #569 mais 10%, e
`consoleHome.invalidation.benchmark.test.ts` conta quantas vezes cada uma
roda de novo durante uma importação. O mês e o relógio vêm do
navegador. O developer vê só a tarefa de integração, sem dados fiscais.
Cada tela tem título próprio e direto.

A ordem responde três perguntas: algo precisa de mim, como está o mês e o que
chegou por último. Primeiro as pendências, com um ícone de alerta para
certificado e captura (param o trabalho) e um neutro para emissões e
importações; sem pendência, uma linha "Tudo em dia" com o que foi conferido num
detalhe fechado. Depois a tarefa, se ainda não acabou. "Neste mês" tem três
painéis do mesmo tamanho (Documentos, Emissões NFS-e, Importações), cada um com
um número grande que responde ao painel, os detalhes abaixo em linhas de nome e
número e o link para a lista; zero fica esmaecido e rejeição ou falha acima de
zero, em vermelho. Em seguida os recentes. A tarefa concluída sai do Início.

A tarefa (#510) é uma lista fechada em `console-task.ts`, com o valor de URL em
português: `importar`, `emitir`, `capturar`, `integrar`. Vale `?tarefa=` na URL
do Início; sem ele, a última escolha deste navegador
(`localStorage["fnfe:console-task:<endereço da organização>"]`); sem ela, o
padrão do papel: `integrar` para o developer, `importar` para os demais. Valor
desconhecido é ignorado, e uma tarefa que chega pela URL passa a ser a lembrada.
Não há questionário: o Início mostra a escolha como grupo de rádios, com o
estado de cada tarefa ("Concluída", "Falta 1 etapa", "Depende de outro papel"
quando tudo o que falta está bloqueado por papel, "Indisponível neste
ambiente"), e trocar grava a escolha (e a URL, quando ela trazia `?tarefa=`). O
mesmo estado aparece como selo ao lado do título da tarefa e de cada etapa,
fora do elemento do título, para que o nome acessível seja só o título. O
developer, que só tem `integrar`, não vê a escolha. É só preferência de tela,
nunca acesso: as etapas vêm do servidor e cada função confere o acesso de novo.
O cabeçalho do Início não tem ação: a próxima etapa da tarefa, logo abaixo,
já é a ação, e repeti-la no cabeçalho a mostrava duas vezes. A tarefa mostra cada
etapa: concluída com ✓; o primeiro `todo` como "Próxima etapa", com link para
onde se faz (o primeiro documento da empresa de demonstração vai à importação,
com "Importar o XML de exemplo"; certificado e perfil às abas
`?aba=certificado` e `?aba=fiscal`; autorizar e iniciar a captura, etapas
distintas, ao painel `?aba=captura`; projeto e chave às integrações); bloqueada
dizendo quem pode (papel), que falta empresa liberada ou que a Freecorps
bloqueou a captura (fale com o suporte); aguardando, esmaecida, quando depende
de outra; e a tarefa indisponível no deployment com o motivo. Concluída, a
tarefa sai do Início, e a escolha oferece só as tarefas que ainda têm etapa,
para que escolher uma nunca esconda o cartão. Com mais de 10 empresas,
uma nota diz que as etapas consideram só as 10 primeiras. A emissão aparece
sempre como sandbox simulado, sem validade fiscal, na própria tarefa.

A mesma consulta devolve `tasks`, a prontidão por tarefa, calculada no
servidor e nas mesmas empresas e papéis (`lib/consoleTasks.ts`). Cada tarefa
traz `complete` e `steps`, e cada etapa traz `key`,
`state`, `companyId` e, quando bloqueada ou indisponível, `reason`. `todo` é
o que falta e o membro pode fazer agora; a tela mostra o primeiro `todo`.
`blocked` traz o motivo: `role` (o papel não cumpre a etapa), `no-company` (o
membro não alcança empresa para ela e não pode cadastrar uma), `freecorps` (a
Freecorps bloqueou a liberação da captura da empresa) ou `previous` (uma etapa
anterior de que esta depende não terminou). `unavailable` traz `deployment` (o
deployment não oferece a tarefa). Cada etapa depende das anteriores, exceto
certificado e perfil da emissão, que dependem só da empresa. A tarefa termina
quando todas as etapas terminam, menos `permission`, que diz respeito ao
membro: o viewer vê concluída a tarefa que a organização já cumpriu, com essa
etapa bloqueada por `role`. Emissão e captura escolhem uma empresa
declarada: a pronta primeiro, depois a com menos etapas bloqueadas pela
Freecorps, depois a com menos etapas abertas, e no empate a primeira.

- `import`: empresa alcançada → papel que importa (owner, admin, operator) →
  primeiro documento publicado (`completeness` a partir de 0) no ambiente base
  do deployment (o sandbox, no perfil hospedado); a NFS-e emitida pela
  plataforma (`direction: "emitted"`), publicada ou não, e o documento de
  Produção não contam.
  Traz `demonstrationCompanyId`, só num
  deployment sandbox e quando o membro alcança a empresa de demonstração; fora
  do sandbox, ela não conta para a tarefa. Sem certificado, perfil ou projeto:
  a empresa de demonstração conclui a tarefa com um documento.
- `issue` (emissão sandbox simulada): empresa declarada → papel que emite →
  certificado A1 próprio e válido, só quando o transporte da empresa não é o
  simulador (`transportModeFor`) → perfil NFS-e. Certificado e perfil são de
  owner e admin. Num deployment de ambiente base produção, inclusive o da
  emissão fiscal, a tarefa vem `unavailable` com `deployment`.
- `capture`: empresa declarada → certificado A1 próprio e válido → autorizar
  (liberação da captura, owner e admin; `blocked` com `freecorps` para
  qualquer papel quando a Freecorps bloqueou a empresa) → iniciar (stream de
  Produção da organização que não está pausado; owner, admin e operator).
  Indisponível fora de um deployment sandbox com `FNFE_CAPTURE_FISCAL=enabled`,
  a mesma resposta de `captureRelease.status`. Limites conhecidos: como nessa
  consulta, a organização encerrada não aparece em `authorize` nem em `start`,
  e a parada geral da captura (`captureFiscalHalts`, #424) não aparece em
  `start`. Um stream pausado que uma integração da mesma organização iniciou
  para a empresa deixa `start` em `todo`, mas retomá-lo pelo console é recusado
  com `INTEGRATION_RECORD`; e iniciar é recusado com `STREAM_CONFLICT` quando o
  CNPJ já é capturado por outra organização.
- `integrate`: projeto ativo que o membro administra → chave válida nele;
  bloqueada por papel para operator e viewer, para quem `complete` fica sempre
  `false`, por desenho.

O developer recebe só `integrate`; as outras tarefas vêm `null`.

### Carga a frio

Abrir o console direto num endereço recebe o `console.html`, o HTML do painel
(cerca de 0,5 KB gzip), e não o `index.html` da landing (62 KB gzip)
com a folha dela (26 KB gzip), que o painel baixava antes só para esconder
(#165). Os dois HTML são entradas do `vite.config.ts` com módulos próprios:
`src/entry.ts` só importa o cliente da landing (e o shader, preguiçoso), e
`src/console-entry.ts` só o painel. As fontes vêm de uma declaração só,
`src/ui/fonts.css` (`font-display: swap`), que o painel importa, a folha da
landing começa por ela e os guias importam; no build, os três citam as mesmas
cópias com hash em `/assets/`, e quem vai da landing ao cadastro não baixa as
fontes de novo (#574). O navegador só pede os pesos que a página usa.
`public/theme.js` aplica o tema do painel antes da pintura; a landing não o
carrega. O cache por tipo de arquivo está em
[PUBLIC.md](../plataforma/PUBLIC.md#endereços-ausentes-favicon-e-cache). Quando o navegador guarda uma
sessão Better Auth (o cookie que o plugin cross-domain mantém em
`localStorage["better-auth_cookie"]`, com `session_token` não vencido;
`session-hint.ts`), o `console-entry.ts` carrega `session-boot.ts` junto do `main`, e o
token Convex e o `get-session` são pedidos em paralelo enquanto o código baixa.
O `main` espera essas respostas por até 500 ms depois de carregar
(`earlyAuthWaitMs`) antes do primeiro render e entrega o token ao provider como
`initialToken`; sem resposta nesse prazo, renderiza sem ele e o provider pede o
token. Até o primeiro render, o `console.html` mostra o aviso "Carregando o
painel…" no fundo do tema. Com sessão guardada, o render seguinte já é a
moldura com o esqueleto da página; sem ela, o mesmo esqueleto aparece sem a
moldura até a tela de sessão. Com economia de dados ativa (`saveData`), o
Painel dispensa as antecipações ociosas das próximas telas e mantém as da
rota atual. Nas páginas atrás do login (`/console`, `/app`,
`/account`, `/accept-invitation`,
`/termos/captura-fiscal` e `/termos/ciencia-operacao`), o
`console-entry.ts` pede junto do `main` o chunk do layout protegido; em
`/app`, também o da lista de organizações, e em `/app/<endereço>` o do layout
da organização, com o do Início na raiz dela. `/console` pede as próprias
páginas, o layout e o Início da organização, para onde redireciona. No build, o `console.html` declara
`modulepreload` do `main` e dos chunks que ele importa, `preload` do
`main.css` (preload, e não folha, para não atrasar o aviso) e `preconnect` à
origem do Convex (`console-preload.ts`), que adianta ao menos a resolução do
nome antes do WebSocket. O login pré-carrega, com o navegador ocioso, o layout
protegido, as páginas de `/console` e o layout e o Início da organização,
para onde a entrada leva; a lista de organizações pré-carrega os dois últimos. O cliente Convex abre a conexão
na avaliação do `main` e reutiliza o primeiro token até perto do vencimento
(`initialAuthTokenReuse`).

`access.session`, `account.profile` e, em `/app/<endereço>`,
`organizations.context` são assinados juntos, logo depois do token. A consulta
da organização usa a chave da primeira entrada do layout
(`organization-prewarm.ts`). As respostas só contam depois que o servidor
confirma o token, e o layout só mostra a organização depois da conferência da
sessão. Com sessão guardada, a espera acontece dentro da moldura do shell, sem
conta, organização ou outro dado privado; sem sessão guardada, a espera é em
tela cheia e nada é assinado antes de o transporte confirmar a sessão. A dica
não autoriza nada, e nenhuma resposta de consulta vai para o armazenamento do
navegador. Medida em
console-navegacao.

## Contexto de organização e de empresa

### Entrada de contexto

Cada entrada de contexto usa uma chave de consulta nova (`contextKey`) e exige
a resposta autorizada do servidor. A entrada é aberta pelo shell
(`organization-entry.tsx`) e mostrada pelo layout da organização: uma por
endereço e por conexão. Trocar de página, seção, empresa, projeto ou filtro na
mesma organização não gera chave nova nem desmonta o layout; cada tela zera por
estado o que depende do parâmetro. Trocar de organização, perder o membership
ou desconectar desmonta formulários e consultas privadas; reconectar exige uma
consulta nova. Alterar a versão do membership desmonta as telas
administrativas. O que a pessoa digitou nos formulários elegíveis volta depois
dessa revalidação, pelas regras de [Rascunhos recuperáveis](#rascunhos-recuperáveis).

### Rascunhos recuperáveis

A desmontagem na queda de conexão continua: é ela que obriga a revalidar o
acesso. Para não perder o trabalho, `form-drafts.ts` guarda as alterações não
salvas de alguns formulários **só na memória da aba**, nunca em
localStorage, sessionStorage, IndexedDB, URL ou servidor; recarregar a página
as perde.

- **O que entra.** Cada formulário elegível declara em `draftAllowlists` os
  campos que podem ser guardados, um a um e com o tipo. Valores com outro
  campo não compilam, e `sanitize` descarta em tempo de execução o que a lista
  não nomeia. Senha, certificado/PFX, API key, segredo de webhook, token e
  qualquer outro segredo ficam fora por construção; um teste reprova nomes
  assim na lista.
- **De quem é.** A chave junta o membership (pessoa e organização) e sua
  versão, a organização, a empresa e sua `accessVersion`, e o formulário.
  Papel ou concessão alterados deixam o rascunho anterior inalcançável. Os
  formulários da própria organização, fora de empresa, usam
  `organizationDraftScope`: só o membership, e o id do registro quando há um
  (o projeto renomeado), para que o rascunho de um projeto não apareça no de
  outro.
- **Quando volta.** Só quando o formulário monta de novo, e ele só monta
  depois de `organizations.context` e `companies.get` responderem autorizados
  com a chave nova. Durante a queda e a revalidação não há formulário nem
  botão de salvar; a tela de reconexão avisa que as alterações ficam
  guardadas. O formulário abre já em edição, sem tirar o foco, com
  "Recuperamos as alterações que você ainda não salvou" e a opção de
  descartá-las. Sair para outra aba da empresa e voltar recupera do mesmo
  jeito; salvar ou cancelar apaga o rascunho.
- **Quando vai embora.** Sair da conta ou a sessão terminar de outro jeito,
  com resposta que o diga: o servidor recusar a sessão, ou o Better Auth
  responder sem sessão (expirada, encerrada em outra aba, 401). O Convex
  sozinho dar a conexão como não autenticada não basta: isso também acontece
  quando a renovação do token falha sem rede, a queda que o rascunho atravessa.
  Também vai embora ao escolher outra
  organização (ou
  "Todas as organizações"), a organização deixar de abrir, outro membership ou
  versão confirmado pelo layout (`claimDrafts`) e a empresa deixar de abrir
  (`discardCompanyDrafts`). Cada descarte avança uma geração: um formulário
  aberto antes dele, ou já desmontado, não escreve mais, então um evento ou
  resposta atrasada não traz o rascunho de volta.
- **Conflito.** O formulário guarda a versão de origem e salva com
  `expectedVersion` igual a ela. Uma versão nova vinda de outra sessão só
  atualiza os campos quando não há alteração local (ou quando a alteração é
  igual a ela). Com alteração local, aparece "Outra sessão salvou … enquanto
  você editava.", salvar fica bloqueado até a pessoa escolher, e nada é
  sobrescrito de nenhum lado: "Comparar as versões" lista campo, versão salva
  e alteração; "Manter minhas alterações" passa a esperar a versão nova;
  "Descartar as minhas e usar a versão salva" adota a do servidor. Um
  salvamento marca o rascunho como em envio, e a resposta o encerra mesmo que
  a queda tenha desmontado o formulário: a versão criada por ele é da própria
  pessoa, sem conflito, ainda que o servidor tenha normalizado os campos.
  Enquanto a resposta não chega, o formulário recuperado fica bloqueado; o
  sucesso tira o aviso de recuperado mesmo sem versão nova. Um descarte durante
  o envio vence a resposta tardia. O servidor
  continua recusando a versão vencida (`COMPANY_CHANGED`,
  `NFSE_PROFILE_CHANGED`).

Formulários cobertos: edição do cadastro da empresa (`companies.tsx`,
`company-registration`), perfil de emissão NFS-e (`nfse-profile.tsx`,
`nfse-profile`) e, desde a #673, os formulários curtos da organização: "Criar
projeto" (`projects.tsx`, `project-create`), "Criar projeto e continuar" do
percurso guiado (`connect-system.tsx`, `connect-project`), nome do projeto
(`project-name`) e nome da organização (`organization-settings.tsx`,
`organization-name`).

Nos formulários curtos valem as mesmas regras, com três particularidades:

- **Criar não tem versão.** O rascunho parte do formulário vazio e nunca entra
  em conflito. Reenviar não duplica: `projects.create` devolve o projeto
  existente quando referência e nome coincidem (`reused`), e o cliente Convex
  reenvia, depois da reconexão, a mutation que a queda interrompeu. Enquanto
  esse envio não tem resposta, o formulário recuperado mostra "Aguardando o
  servidor confirmar a criação do projeto." e não aceita outro envio. Com a
  resposta, o projeto abre se a pessoa continua na mesma página; senão, ele
  só aparece na lista.
- **Nomes seguem o texto salvo.** O servidor não guarda versão do nome da
  organização, e a do projeto também muda ao desativá-lo. A versão do
  rascunho é o próprio nome salvo (`textVersion`): outra sessão que troque o
  nome durante a edição gera o conflito descrito acima, e desativar o projeto
  não. O nome do projeto continua salvo com `expectedVersion`.
- **O sucesso espera a resposta.** "Nome da organização atualizado." e a
  abertura do projeto só acontecem com a resposta do servidor; uma recusa
  depois da reconexão devolve o rascunho com o aviso de recuperado e o motivo
  ("O envio feito antes da queda foi recusado"), que some quando a pessoa
  edita. A mensagem de sucesso da tela desmontada não reaparece: o campo já
  mostra o nome salvo.

Os demais ficam de fora:

| Formulário                                                | Por quê                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Certificado A1, API keys, webhooks, Stripe, login e conta | Carregam senha, PFX, chave ou segredo                                                                   |
| Cadastro de empresa nova (`company-create.tsx`)           | A consulta CNPJ tem estado próprio no servidor; elegível, fica para uma mudança que religue a consulta  |
| Pedido de emissão NFS-e (`issuance-form.tsx`)             | Pedido fiscal com confirmação de produção; recuperá-lo pede regra própria para não reenviar sem revisão |
| Convite, papel e concessões                               | Uma escolha ou o e-mail de terceiros com listas de acesso; o convite é uma action, que a queda recusa   |
| Número inicial da DPS (`dps-numbering.tsx`)               | Um número que trava na primeira emissão; o servidor confere a série e a versão                          |

Uploads não entram no rascunho: a importação retoma pelo estado persistido do
lote, e só quando a pessoa pede "Retomar esta importação"
([IMPORTS.md](../plataforma/IMPORTS.md)). Provas em `form-drafts.test.tsx`,
`form-drafts-frame.test.tsx`, `short-form-drafts-frame.test.tsx` (queda
durante o envio de "Criar projeto" e do nome da organização),
`companies.test.tsx`, `nfse-profile.test.tsx`, `session-guard.test.tsx`,
`imports-review.test.tsx` e na jornada `apps/console/e2e/connection.mjs`
([navegador.md](navegador.md#rede-e-servidor-fora)).

### Contexto de empresa

As telas fiscais (importação, documentos, emissão NFS-e, tabelas de referência)
usam `company-context.tsx`. A escolha fica na URL (`?company=`) quando a rota a
tem e é lembrada por organização em
`localStorage["fnfe:console-company:<organização>"]`, só o id opaco, nunca
nomes, documentos ou segredos. Com uma única empresa disponível, ela já vem
selecionada: `consoleCompany.sole` responde a única empresa que o membro abre
na mesma ida e volta da lista, com a verificação de acesso (`findCompany`) de
`consoleCompany.context`. Uma empresa lembrada que deixou de ser acessível é
esquecida. `consoleCompany.context` resolve o seletor no servidor e devolve
`canRead`, `canWrite` e `canManage`, que orientam a tela; cada função confere o
acesso de novo. `contextKey` entra nos argumentos sem ser lido, para que cada
contexto abra uma assinatura nova.

As mensagens dizem o que falta: nenhuma empresa liberada (gestor vê os
primeiros passos; os demais, que o acesso é dado por pessoa em Empresas),
empresa da URL sem acesso ("Empresa indisponível") ou papel sem permissão, com
o papel necessário (leitura: Leitura, Operador, Administrador ou Proprietário;
escrita: Operador, Administrador ou Proprietário). Desenvolvedores são
orientados aos projetos. Registros criados pela API de um projeto mostram a
origem ("Origem: Painel" ou "Projeto X", de `recordOrigin`), e a tela não
oferece as escritas que o servidor recusaria (`INTEGRATION_RECORD`);
cancelar NFS-e vale para qualquer origem, e aceitar a perda de uma lacuna da
captura também (#442), só para o Proprietário e com motivo. Mensagens de cota seguem o papel
(`usageAudience`). Importação, consulta e emissão não pedem projeto; a etapa
da empresa conta como feita com a empresa em uso, venha da URL, da memória ou
por ser a única.

Na importação, a empresa de demonstração (`kind: "demonstration"`) oferece a
quem tem `canWrite` "Importar o XML de exemplo": `imports.tsx` busca o XML
sintético público (até 15 s, até 2 MiB e começando como XML) e o entrega ao
mesmo `submit` de um arquivo escolhido, sem atalho no servidor
([IMPORTS.md](../plataforma/IMPORTS.md)). A ação fica desabilitada, com o
motivo, enquanto há um lote aberto ou arquivos escolhidos. Nos primeiros
passos, a etapa do documento de uma demonstração mostra "Ir para a importação
do exemplo", que leva a `imports?company=<id>`, para quem opera documentos.

Documentos lista o ambiente escolhido na lateral. Todo link de dentro da lista
(filtros, página, documento, voltar) leva `env=`; um endereço com o outro
ambiente não troca o console sozinho: diz de qual ambiente é e oferece a
troca. Em Produção, uma empresa que nunca teve a captura fiscal diz que não
tem documentos ali. O servidor confere o ambiente em cada consulta.

Um registro aberto pela URL (`?document=`, `?issuance=`) ocupa a página:
"Voltar à lista" no lugar do título, das etapas e do seletor
(`CompanyContext` com `picker={false}` mantém as verificações), h1 do registro
e seções em h2. Componentes compartilhados de `product-components.tsx`:
`CopyButton` é o único controle de cópia, `CursorPager` o único padrão de
paginação por cursor, `useTicketDownload` o download por ticket com
"Preparando…", limite de tempo, erro por causa e nova tentativa, e `useNow`
libera um botão no horário informado pelo servidor. Evidências em
console-fluxo-dados.

## Dados reativos

### Conteúdo das versões

O conteúdo de uma versão de documento fica num blob que uma query não lê (ADR
0010, B6). O console lê esse conteúdo com `useContent` (`content.ts`), passando
a query de token e a action de `contentRead.ts` e `documentContentNode.ts`. O
token é reativo e muda com o acesso, a versão e a página, e a action roda de
novo a cada mudança. O retorno segue o contrato de `useQuery`: `undefined`
enquanto carrega e erro lançado para o error boundary. Uma resposta já lida fica
em memória pela chave de argumentos e token, até 64 entradas, e não vai para o
armazenamento do navegador. Não leia conteúdo de versão por `useQuery` nem por
polling.

### Cache de consultas

As páginas da organização leem consultas por `convex-query.tsx` (`useQuery` e
`usePaginatedQuery` de `convex-helpers/react/cache`), sob o
`OrganizationQueryCache` que o layout monta dentro da entrada autorizada e da
versão do membership. Uma página que sai deixa suas assinaturas abertas por
60 s (`QUERY_CACHE_EXPIRATION_MS`; no máximo 64 ociosas,
`QUERY_CACHE_MAX_IDLE`); voltar nesse tempo desenha a resposta atual no
primeiro quadro. A assinatura continua viva enquanto espera, então o que volta
é o estado atual do servidor. Uma lista paginada volta à primeira página, já
carregada. O cache é só memória: nada vai para localStorage, sessionStorage
ou IndexedDB. Trocar de organização, perder ou mudar o membership,
desconectar ou sair desmonta o cache e fecha todas as assinaturas na hora.

O shell, a lista de organizações, a conta e `organizations.context` ficam fora
dele, em `convex/react`. Mutations e actions não passam pelo cache; segredos de
API key e de webhook chegam só na resposta da action ou mutation que os gera,
nunca numa consulta, então o cache não guarda segredo. O padrão da auditoria
(últimos 7 dias) anda por hora, para a mesma consulta servir à volta. Prova em
`query-cache.test.tsx`. O fechamento imediato lê o registro interno de
`convex-helpers`; o que ele usa e como conferir uma atualização estão em
[patches/README.md](../../patches/README.md#cache-do-console).

### Consultas antecipadas

O `loader` da rota (na navegação e, com `defaultPreload: "intent"`, ao passar o
mouse ou focar o link) pede as primeiras consultas com `convex.prewarmQuery`
junto com o chunk: resumo do Início, lista de empresas e empresa aberta,
membros (Configurações › Membros), primeiros passos, Exportações, projetos e
projeto aberto da área do desenvolvedor, Uso e plano (consumo, planos e
cobrança, na mesma hora cheia), panorama e auditoria de
Operação e suporte e, no Início e nas telas fiscais, a lista de empresas e a
confirmação da empresa da URL ou lembrada (ou `sole`). O loader só pede
dentro da organização que o layout mostra, com o escopo autorizado e a mesma
`contextKey` (`shownOrganizationScope`, só memória, limpo ao sair, trocar de
organização ou membership e desconectar). Os argumentos saem de
`page-queries.ts`, usado pela página e pelo loader, porque o cliente Convex
distingue assinaturas pelos argumentos serializados, ordem das chaves
incluída. Uma assinatura pedida e não usada fecha em 5 s, fora do cache da
organização. Documentos pede a primeira página da lista (`usePrewarm`)
enquanto o servidor confirma a empresa; uma empresa sem acesso responde só à
confirmação, e a lista nunca aparece para ela. Emissões faz o mesmo com o
contexto da emissão, o perfil NFS-e, a liberação de Produção e a primeira
página da lista. O perfil NFS-e usa os mesmos argumentos em Emissões, no
formulário, em Empresa › Fiscal e no Stripe (`nfseProfileArgs`, com a
`contextKey` da organização): ir de uma tela a outra encontra a assinatura no
cache. O Início pede, junto do resumo, os documentos e as
importações de "Recentes" da empresa lembrada (ou, uma ida depois, da única
empresa, `sole`), em vez de esperar o resumo para montar a seção. Em
`/console`, `organizations.landing` sai junto de `access.session`, e o chunk
de organizações baixa junto do `main` (`console-entry.ts`). Pedir antes não
autoriza nada: cada consulta confere o acesso no servidor. Prova em
`query-cache.test.tsx`, `navigation.test.tsx` e `console-home.test.tsx`; `page-queries.browser.test.tsx`
conta as idas ao servidor até a tela preencher (`FakeConvex({ roundTrips:
true })`): Início com empresa lembrada e Emissões em uma ida, Início sem
empresa lembrada em duas; e confere que o perfil NFS-e é uma assinatura só de
Emissões para Empresa › Fiscal.

### Assinaturas que dependem do relógio

Uma query não lê o relógio (#45): a tela envia `asOf`. Para a assinatura não
mudar a cada minuto, `plans.overview` e `billing.overview` devolvem
`changesAt`, o primeiro instante depois de `asOf` em que a resposta muda só
pelo tempo (início ou fim do plano, fim de termo ou do mês do termo,
fechamento do upgrade, expiração do Checkout, fim do período de cota, fim da
janela do Sandbox). `useServerClock` começa na hora cheia, a mesma que o
loader de Uso e plano pede, e só avança para `changesAt` quando ele chega; o
que muda nos dados continua chegando pela assinatura. Com a tela aberta, cada
consulta fica com uma assinatura e uma execução até o próximo marco, em vez de
uma nova por minuto com a anterior viva no cache. Prova em
`plans-subscriptions.test.tsx`, com o cache real contando assinaturas, e nos
testes de `changesAt` em `planTerms.test.ts` e `billingMonthly.test.ts`.

## Sessão, convite e formulários de conta

O e-mail do convite traz `/accept-invitation#code=…`. O console lê o
fragmento uma vez, na abertura, para a memória (`session-handoff.ts`) e o tira
do endereço antes de qualquer outra coisa; o fragmento não vai a servidores nem
no Referer. Sem sessão, "Ir para o login" usa `?redirect=/accept-invitation`, e
cadastro e verificação mantêm esse destino. O campo "Código do convite" é de
texto visível, aceita colar com espaços e explica o formato. A pessoa confere
organização e papel antes de confirmar. O código fica só em memória, sem URL,
analytics, localStorage ou sessionStorage, e uma recarga o perde. Revogar
convite e remover membro pedem confirmação em diálogo. A caixa de e-mail local
é ferramenta interna do operador, nunca rota do painel.

Cadastro, verificação, recuperação e login usam `noValidate` com mensagens
pt-BR por campo, `aria-invalid` e foco no primeiro erro. O cadastro continua no
mesmo cartão com o código e entra sozinho depois de verificar; o e-mail passa
entre as telas em memória ou por `?email=`. As mensagens de envio não
confirmam nem negam a existência da conta
([ACCOUNT-EMAIL.md](../plataforma/ACCOUNT-EMAIL.md)). Evidência em
console-fluxo-shell.

## Sistema visual

Superfícies elevadas sobre fundo chapado: conteúdo em cartões que flutuam
pouco (anel de 1 px feito com sombra e sombra curta), botões com brilho
interno no topo que sobem 1 px no hover. Controles de 36 px com ponteiro fino e
44 px em toque ou até 640 px. Evidências e contrastes em
console-design-fundacoes.

**Tokens** (`ui/tokens.css`). Componentes novos usam só estas variáveis;
nenhuma cor solta.

- Cor semântica, em claro e escuro: `--color-bg`, `--color-surface-1`
  (cartões), `--color-surface-2` (áreas sutis), `--color-surface-float`
  (menus, diálogos), `--color-surface-hover`, `--color-surface-selected`,
  `--color-text`, `--color-text-muted`, `--color-primary-text`,
  `--color-border`, `--color-border-subtle`, `--color-border-strong` (borda de
  controle, 3:1), `--color-primary`, `--color-primary-hover`,
  `--color-on-primary`, `--color-focus` e os estados `success`, `warning`,
  `danger` e `info`, cada um com `-bg` e `-dot`; botão de perigo em
  `--color-danger-solid`.
- Elevação em três níveis: `--elevation-0` (só o anel), `--elevation-1`
  (cartão) e `--elevation-2` (flutuante). No escuro, a elevação vem da cor da
  superfície e do anel.
- Raios `--radius-sm` 8, `--radius-md` 12 e `--radius-lg` 16. Espaço
  `--space-1/2/3/4/6/8/12` (4 a 48 px). Geist 400/500/600 em seis tamanhos
  (`--text-xs` 12, `sm` 13, `md` 14, `lg` 16, `xl` 20, `2xl` 28) e Geist Mono
  (`--font-mono`, classe `ui-mono`) para chaves, CNPJ e códigos.
- Um foco: contorno de 2 px em `--color-focus`, afastado 2 px. Movimento de 120
  a 180 ms (`--duration-fast`, `--duration`, `--ease-out`), zerado com
  `prefers-reduced-motion`; transições não usam duração fora dos tokens (os
  laços de carregamento, spinner e skeleton, têm o próprio ritmo).
  Diálogo, menu e paleta de comandos entram e saem: a saída usa
  `--duration-fast`, e `ui/presence.ts` mantém a camada montada, inerte, com
  `data-state="closed"` até a animação terminar, mostrando o conteúdo que tinha
  aberta (`useOpenSnapshot`).
- Toque: com `pointer: coarse`, todo controle da lateral (na gaveta e na
  lateral aberta em tela larga), das abas e dos menus mede pelo menos 44 px; na
  lateral recolhida, os itens de navegação e a busca mantêm 36 px de altura. Realce de `:hover` fica dentro de
  `@media (hover: hover) and (pointer: fine)`, como nos botões, para não ficar
  preso depois do toque. Em toque, os controles compactos usam a mesma altura
  mínima de 44 px dos demais botões. Links de ação avulsos também reservam
  essa altura no fluxo, sem sobrepor ações vizinhas. Links em texto corrido
  acompanham a linha. Gaveta, diálogo e paleta travam a rolagem da página
  (`lockDocumentScroll` em `ui/focus.ts`), e as áreas roláveis deles usam
  `overscroll-behavior: contain`.
- Breakpoints: 640 px (telefone: uma coluna, tabelas viram cartões), 960 px
  (a lateral vira gaveta) e 1280 px (conteúdo limitado a `--content-width`).

**Tema.** Claro, Escuro ou Sistema, por pessoa neste navegador
(`localStorage["fnfe:console-theme"]`). `public/theme.js` aplica `data-theme` e
`color-scheme` antes da primeira pintura (a CSP `script-src 'self'` não aceita
script inline); `ui/theme.ts` reaplica quando a pessoa troca, quando o sistema
muda em "Sistema" e quando outra aba troca. O escuro usa a noite da landing
([DESIGN.md](../../DESIGN.md#cor)): fundo `#09100d`, lateral `#0c1511`, cartões
`#0f1915`, texto `#e6eee8`, e o fósforo `#d4f36e` como único acento, no botão
principal, no foco e no passo ativo.

**Camadas.** Todo o CSS do console fica na camada `ui`, declarada por
`ui/tokens.css`. O início de `ui/ui.css` traz a base dos elementos sem classe
(`box-sizing`, margens de `body`, `p` e títulos, fonte herdada dos controles,
sublinhado dos links) e a escala densa da área da organização (`.app-content`,
13 px de corpo); os componentes a sobrepõem pela classe. Tela nova compõe os
componentes de `ui/` e os arranjos de `ui/patterns.css` (pilha, lista em cartão,
linha, rodapé, grupo de campos, grade de opções, referência, nota secundária,
motivo de recusa, lista num aviso, liberação e termos da captura) antes de criar
classes; só quando precisa de arranjo próprio usa um arquivo de tela com tokens.

**Componentes** (`ui/`, exportados por `ui/index.ts`):
`Button`/`IconButton`/`buttonClass` (primary, secondary, ghost, danger e link;
sm/md/lg; `loading` desabilita e diz o que aguarda), `Card`, `Page`,
`PageHeader` (um h1 por tela), `DescriptionList`, `DataTable` (vira cartões no
telefone, com `role` explícitos), `StatusBadge` (sempre com texto), `Callout`
(info, success, warning, danger; `role` só quando responde a uma ação;
`headingLevel` quando ocupa o lugar de uma seção), `EmptyState`,
`FormField`/`Input`/`Select`/`Textarea`/`Checkbox` (com `controlProps` de
`field.tsx`), `RadioCard` (num `role="radiogroup"` com `ui-choice-group`),
`ConfirmDialog` (foco em "Cancelar", Tab preso, Esc, resto da página `inert`,
foco devolvido), `CopyButton`, `Tabs` (setas, Home e End), `TabNav` (abas como
links de rota, com `aria-current="page"`), `CursorPager`, `DisabledReason`
(motivo ao lado do botão, por `aria-describedby`; uma cópia perto de outro
controle vai com `aria-hidden` e o controle aponta o original), `Skeleton` e `SkeletonText`,
`Disclosure` (`details` nativo, controlável para só consultar ao abrir),
`CodeBlock` (JSON e XML como texto, focável), `Progress`, `Menu` (menu button WAI-ARIA,
`MenuItem`, `MenuRadioItem`, `MenuGroup`) e `CommandPalette`. "Carregar mais"
das assinaturas paginadas é `More` (`load-more.tsx`).

Regras de uso: uma ação primária por área; ações destrutivas pedem
`ConfirmDialog`, inclusive remover membro e remover monitor; o botão que
espera o servidor diz o verbo da ação (`busyLabel` obrigatório no
`ConfirmDialog`, `loadingLabel` no `Button`: "Salvando…", "Abrindo o
Stripe…"), nunca "Aguarde…"; título de página, cartão, aviso, estado vazio e
diálogo não leva ponto final (a pergunta mantém "?", o andamento mantém "…"),
e a descrição é frase, com ponto; quando o título também vira aviso lido em
voz alta, a frase lida ganha o ponto; contagem usa `plural`, nunca "(s)";
estado não depende só de cor; texto do usuário quebra (`overflow-wrap: anywhere`); números
em `tabular-nums`; nada de hover que mexa layout em toque. A referência interna
fica em `/console/componentes`, só no desenvolvimento, com os dois temas e o
seletor "Dados de exemplo / Pior caso". Os estilos dela (`dev/component-reference.css`)
entram por `main.tsx` só sob `import.meta.env.DEV` e ficam fora do `main.css` publicado.

Arranjos próprios ficam na camada `ui`, só com tokens: a moldura da organização
(lateral, busca, seletor de ambiente, gaveta) em `app-shell.css`, o início da
organização em `organization-home.css`, conta, textos públicos e o seletor de
plano do cadastro em `auth-layout.css`, os arranjos que várias telas compõem (pilha, texto de apoio, lista em cartão,
linha com título e metadados, rodapé de cartão, grupo de campos, grade de opções,
referência copiável, nota secundária, motivo de recusa focável, lista dentro de um `Callout`
e a liberação e o texto dos termos da captura; os nomes mantêm o prefixo de origem,
`gestao-`, `fiscal-`, `ui-` ou `capture-`) em `ui/patterns.css`, logo antes
das telas de gestão em `gestao.css` (prefixo `gestao-`), telas fiscais em `fiscal.css` (prefixo
`fiscal-`) e empresas em `companies.css`. Listas com colunas usam `DataTable`
dentro de `Card flush`. Evidências em
console-design-telas-gestao,
console-design-telas-fiscais
e
console-design-telas-cadastro.

## Telas por área

**Empresa.** Abas acessíveis (`role="tablist"`, setas, Home e End), com a aba
na URL (`?aba=fiscal`): Resumo, Fiscal, Certificado, Consulta CNPJ, Captura,
Acesso e Histórico, só as que o papel enxerga; aba desconhecida ou oculta abre
o Resumo. Só o painel ativo é montado. O Resumo traz a "Situação" (consulta
cadastral do cache, certificado, perfil NFS-e e emissão real, de `issuanceFiscal.status`) e o
cadastro em modo leitura; "Editar cadastro" abre o formulário e "Cancelar"
devolve o foco. Na aba Fiscal, o perfil NFS-e abre em resumo, seguido de
"Numeração da DPS". O código IBGE mostra o nome do município e pode ser
preenchido pela busca por nome, filtrada pela UF; sem a tabela, continua
editável. Os formulários usam `noValidate`, mensagem por campo
(`aria-invalid`, `aria-describedby`) e, no cadastro e no perfil, um resumo no
topo que recebe o foco. Ações destrutivas usam `ConfirmDialog`; se o botão
sumiu com a ação, o foco vai ao item anterior. Captura e consulta CNPJ ficam na
página da empresa, sem projeto; "Sincronizar" e "Atualizar consulta" ficam
desabilitados até `nextAllowedAt` e `refreshAfter`, com motivo e horário. Na
captura (#432), cada parte é um cartão do ambiente escolhido: em Produção,
"Captura fiscal (Produção)", com a liberação numa linha de resumo e o
intervalo editável no lugar, onde a captura fiscal também se libera; no
Sandbox, só "Captura de teste (Sandbox)" e, para o gestor de uma empresa que
nunca usou Produção, um aviso com "Trocar para Produção". Nada de Produção se
ativa a partir do Sandbox. O painel tem os grupos Situação, Agenda, Volume e Certificado
(`role="group"`), os textos de cada código vêm de
`platform/convex/lib/captureMessages.ts`, o mesmo catálogo do e-mail de alerta
da Freecorps, com o que resolve a causa (`CaptureAction`), que decide se "Retomar captura" é o
botão principal, um secundário ou dá lugar a "Ver certificado"; há um botão
principal por tela, e com o editor de intervalo aberto "Salvar intervalo"
toma esse lugar; uma só região `role="status"` anuncia a mudança de situação
(antes e depois). Com a captura fiscal
desligada (desativada, suspensa pela Freecorps ou indisponível no ambiente),
só a linha da liberação explica o motivo e diz que os documentos já
recebidos continuam em Documentos › Produção; a suspensão é um único aviso
em atenção, com o que fazer. O painel abaixo mantém o selo e os dados, sem
aviso próprio (#424). O grupo Volume leva a
Documentos ("Ver documentos em Produção" e, quando há, "Ver notas só com resumo
(N)"), e "Últimas consultas", abaixo dos grupos, mostra até 10 consultas com
hora, resultado e documentos recebidos (`captures.history`); carregando, a
tabela não abre outra região de status. O cabeçalho da empresa e a lista de
Empresas mostram o selo da captura fiscal com as palavras e o tom do painel
(`captureSituation`), vindo de `companies.list` e `companies.get` (#433,
antes e depois). Pausar, transferir e
desativar a captura fiscal pedem `ConfirmDialog`;
as ações raras (transferir, receber uma transferência, detalhes técnicos)
ficam em `Disclosure` no fim; a recusa de uma ação sem diálogo aparece junto dos
botões e recebe o foco (`ActionFailure` de `product-components.tsx`), que a lê
sem um `role="alert"` a mais.
Evidências em console-fluxo-empresa.

**Cadastro de empresa.** Só owner e admin veem "Cadastrar empresa". O
formulário (`company-create.tsx`) começa pelo CNPJ, com "Consultar CNPJ" e
"Preencher manualmente"; os campos de nome e endereço aparecem pelo segundo
botão ou quando a consulta encontra o cadastro. O estado vem ao vivo de
`registry.lookupStatus`, sem polling, e cada um tem seu aviso com a saída
manual: consultando, não encontrado, fonte indisponível (que cobre a
restrição, sem revelá-la), formato não suportado, cota do plano, vencido,
limite de tentativas e resposta perdida. Há um só "Preencher manualmente" por
vez: o do aviso, quando há aviso. A consulta apagada depois de 24 horas faz a
query falhar com `ACCESS_DENIED`, que não se distingue de uma permissão
perdida; um `ErrorBoundary` mostra "Esta consulta não está mais disponível", e
outra falha só oferece nova consulta. Encontrado, o bloco "Dados consultados"
mostra razão social, situação, endereço e "Fonte: OpenCNPJ, consultado em …",
com "Usar nome" e "Usar endereço".

Cada campo mostra o valor consultado, enquanto seu campo está marcado e a
consulta vale, ou o que a pessoa digitou, mesmo vazio; não há terceiro estado.
A consulta marca só os campos sem nada digitado e nunca um endereço que falha
na validação do cadastro, caso em que anuncia que a fonte devolveu endereço
incompleto e desabilita "Usar endereço" com o motivo. Editar um campo marcado
torna o texto editado o valor digitado e o desmarca; desmarcar volta ao
digitado. Editar um subcampo do endereço consultado copia os demais, que ficam
marcados como copiados até a pessoa editá-los. Quando a consulta deixa de valer
(CNPJ trocado, consulta vencida ou apagada, outro resultado numa nova consulta,
nova consulta recusada ou sem resposta, `REGISTRY_CHANGED` ou `ACCESS_DENIED`
ao salvar), os campos marcados voltam ao digitado, com um aviso visível do
motivo e "Consultar novamente"; os subcampos copiados e não editados voltam ao
que a pessoa tinha digitado antes. Assim, texto da fonte nunca é salvo como
`declared` sem ter sido editado. Só letras e dígitos contam como troca de CNPJ:
pontuação não desfaz a consulta. O cadastro envia `registry` com os campos
marcados e a `cacheVersion` revisada. A resposta de uma consulta de outro CNPJ
é ignorada, e uma consulta descartada que volta a ser encontrada não é
anunciada nem revisada de novo. Enter no CNPJ sempre consulta; "Consultar
CNPJ" e "Consultar novamente" levam o foco ao CNPJ antes de o botão ficar
indisponível ou o aviso sair, e o foco num campo da revisão vai ao CNPJ quando
ela sai. Repetir a consulta depois de uma resposta
perdida reusa a chave de idempotência; uma consulta nova, depois de uma
resposta, usa outra. CNPJ já cadastrado mostra o link para a empresa e nenhum
botão de salvar, anunciado pela região de status; quando isso vem do salvar, o
foco vai ao link. Os dados
consultados ficam só no estado do componente, fora da URL e do armazenamento
do navegador. Uma região `role="status"` anuncia cada estado.

**Projetos.** O projeto tem abas próprias (Empresas e acesso, Chaves de API,
Webhooks, Primeira chamada), escopos agrupados por intenção e confirmação modal
para ações destrutivas ([PROJECTS.md](../plataforma/PROJECTS.md#projetos-no-painel)).
"Salvar concessão" indica por que está indisponível, a única empresa vem
pré-selecionada e "Editar acesso" abre a concessão existente. Webhooks ficam
em `…/developer/webhooks/:projeto` ([WEBHOOKS.md](../plataforma/WEBHOOKS.md)).
Evidências em console-ui-empresa-projetos.

**Emissão NFS-e.** O formulário abre com "Para onde a nota vai", explicita a
escolha do NIF do tomador estrangeiro, lê o valor na moeda e mostra junto ao
botão por que o pedido não saiu; o detalhe abre com "Situação" e o índice das
seções ([ISSUANCE.md](../plataforma/ISSUANCE.md#console),
console-ui-emissao).

**Consulta pelo DANFE.** `danfe-lookup.tsx`, aberta por "Consultar pelo DANFE"
nos cabeçalhos de Importar XML e Documentos e por "Consultar DANFE", item do
grupo Consultas da lateral e da paleta, para qualquer papel. O link de volta
leva a Importar XML para quem importa, a Documentos para quem só lê e ao Início
para o developer. Só cliente:
confere a chave com `validateAccessKey` de `packages/fiscal-core`, importado
pelo caminho relativo, mostra a chave em grupos de quatro no próprio campo e
uma mensagem por recusa (`aria-invalid`, `aria-describedby`), repetida numa
região `role="status"` a cada conferência, inclusive pelo Enter com o foco já
no campo. Com a chave válida, o título "Lido da chave" recebe o foco, com
"Copiar chave" e o link do portal oficial em nova aba
(`rel="noopener noreferrer"`). A chave não entra na
URL nem no armazenamento do navegador; a rota não tem parâmetros de busca
([IMPORTS.md](../plataforma/IMPORTS.md#consulta-pelo-danfe-296)). "Ler a
chave pela foto" é a área de arrastar de Importar XML (`fiscal-dropzone`) com
`accept="image/*"` e sem `capture`; enquanto lê, o rótulo diz "Lendo a
imagem…", o input fica `aria-disabled` e mantém o foco. O leitor
(`danfe-photo.ts`, com `zxing-wasm` e o `.wasm` em `/assets/`) entra por
`import()` só na primeira imagem; o resultado sai de `danfe-barcode.ts`, e
cada desfecho é anunciado na mesma região de status. Uma chave lida vai ao
campo e passa por "Conferir chave" com o pedido de comparação com a impressa;
várias chaves viram botões para a pessoa escolher, nunca escolhidas pela tela.
Os testes de componente substituem `danfe-photo.ts`; `danfe-photo.test.ts`
roda o leitor de verdade em Node sobre imagens sintéticas.

**Operação, uso e exportações.** Operação e suporte mostra ações em pt-BR,
nomes de ator, empresa e projeto resolvidos pelo servidor, repetições
agrupadas e referências que abrem a investigação; outras telas linkam para
`…/operations?ref=<referência>`
([OBSERVABILITY.md](../plataforma/OBSERVABILITY.md#investigação-por-link-e-leitura-da-trilha-no-console)).
Exportações confirmam exportar e revogar e acompanham o pedido até o download
([EXPORTS.md](../plataforma/EXPORTS.md#console)), com Produção já escolhida
quando a organização a tem; na auditoria, uma linha de Produção diz "Ambiente:
Produção"; a orientação de cota depende
do papel ([USAGE.md](../plataforma/USAGE.md)). Evidência em
console-fluxo-operacao.

## Estados de interface e linguagem

Toda tela de dados trata carregando, vazia, filtrada sem resultado, parcial,
sucesso, erro recuperável, erro definitivo, sem permissão, sessão expirada e
recurso removido ou revogado. Diferencie ausência de documentos de ausência de
acesso, sem revelar dados de outra organização. A consulta permite limpar
filtros mantendo a empresa na URL e distingue lista vazia de busca sem
resultados.

| Situação                      | Apresentação                                  | Ação possível                                     |
| ----------------------------- | --------------------------------------------- | ------------------------------------------------- |
| Filtro sem resultado          | Manter filtros visíveis                       | Limpar filtros                                    |
| Importação aceita             | Mostrar operação persistida e progresso       | Sair e voltar sem perder acompanhamento           |
| XML inválido                  | Identificar arquivo e erro técnico seguro     | Corrigir ou substituir o arquivo                  |
| Schema não suportado          | Informar versão encontrada e cobertura        | Consultar cobertura; baixar original se permitido |
| Apenas resumo disponível      | Mostrar dados recebidos e motivo da limitação | Aguardar ou seguir fluxo autorizado aplicável     |
| Fonte indisponível            | Preservar último resultado com data e estado  | Aguardar próxima tentativa                        |
| Janela de consulta fiscal     | Mostrar próxima consulta permitida            | Aguardar; o botão não contorna o limite           |
| Certificado inválido/expirado | Explicar motivo e impacto                     | Substituir certificado, com permissão             |
| Limite de plano               | Mostrar consumo e operação afetada            | Ajustar plano de forma assistida                  |
| Webhook falhou                | Status, horário, tentativas e erro sanitizado | Corrigir destino, testar ou reenviar              |
| Acesso revogado               | Encerrar acesso ao contexto                   | Selecionar outra organização permitida            |

"Importado", "válido no schema", "assinatura verificada" e "autorizado pelo
fisco" são informações diferentes. Mostre a origem da situação fiscal e a data
observada; não use um único selo verde para as quatro. A UI mostra o que
aconteceu com o documento e a ação disponível, sem sugerir sucesso enquanto a
operação ou o fisco não responderam.

Datas e dinheiro seguem `format.ts`: datas fiscais não mudam com o fuso do
navegador, e valores decimais exatos chegam como texto e não viram `number`
antes de cálculos. `formatDecimal`, `formatRate`, `formatBRLExact` e
`formatIsoDate` delegam a `packages/fiscal-core/src/display.ts`, que também
formata o DANFE e o DANFSe: separadores, sinal, casas declaradas sem
arredondar, texto inválido devolvido como veio e data ISO recortada sem fuso
seguem as mesmas regras, e o preço unitário sai com todas as casas, como no
DANFE. A alíquota sai por `formatRate`, como no DANFE e no DANFSe (`2.5000`
vira `2,50%`); o console não completa casas em quantidade, e `formatBRL`
arredonda totais para centavos de propósito. `formatDateTime` e as demais
funções de epoch são para instantes do sistema, no fuso do navegador; prazo
contratado, que o servidor calcula em UTC (vigência do plano, período de
cota), sai por `formatBrasiliaInstant` no horário de Brasília, igual em
qualquer fuso; a tela diz uma vez que é esse o horário e não fala em UTC.
Tamanho de arquivo sai em KB e MB, múltiplos de 1.024 (`formatBytes`), sem
KiB nem MiB. A forma da palavra para uma contagem sai de `plural`, com 0 no
plural ("0 arquivos"), e o número inteiro de uma contagem ou limite sai de
`formatInteger` ("3.945"). Mensagens de erro por código do servidor passam
por `messageForError` (`errors.ts`), com
a tabela de cada área. Sessão, situação da organização, limite por minuto e
plano vêm da tabela comum (`commonMessages`), que a da área substitui quando
a tela tem uma ação mais precisa. Um código que nenhuma tabela conhece é uma
recusa do servidor, não falha de conexão: a tela diz isso (`refused`) e
reserva "confira sua conexão" para a falha sem resposta. Recusa que outra
tentativa não muda (documento sem DANFE, XML original indisponível) não
oferece "Tentar novamente". CNPJ alfanumérico aceita letras e não usa teclado
exclusivamente numérico.

### Ações assíncronas

Formulários e botões que chamam o servidor usam `useAsyncAction`
(`async-action.ts`): a falha sempre libera o estado ocupado e deixa o motivo
para nova tentativa, e uma resposta que chega depois de a tela sair, de outra
organização entrar (o layout remonta as páginas por organização e versão da
membership) ou de uma execução mais nova não muda a tela. A mensagem de cada
erro e o efeito do sucesso ficam com a tela. Segredo de exibição única passa
por `useSecretOnce`, que o descarta ao fechar, desmontar ou sair da página.
Uma leitura que pode falhar sem derrubar a página fica num `ErrorBoundary` de
`route-errors.tsx`, com o `fallback` da tela e, quando outra consulta deve
esquecer a falha, um `resetKey`.

## Acessibilidade, desempenho e segurança

- Teclado e foco: diálogos prendem e devolvem o foco; abas usam setas, Home e
  End; erros de formulário são associados ao campo; status usa texto além de
  cor; movimento respeita `prefers-reduced-motion`.
- Foco depois de navegar e de enviar (#657): trocar de tela o leva ao `h1`
  ([Árvore de rotas](#árvore-de-rotas)). Em Documentos, abrir um documento o
  leva ao nome dele e voltar o devolve à linha de origem, ou ao título da
  lista quando a linha não está na página; aplicar ou limpar filtros e trocar
  o tamanho da página o mantêm no controle usado, ou no primeiro campo quando
  esse controle saiu da tela (inclusive dentro de "Mais filtros" fechado).
  Formulários podem desabilitar campos, botões ou um `fieldset` inteiro
  enquanto enviam: o `FocusKeeper` de `lib/focus-keeper.tsx`, montado no
  `Frame`, devolve o foco ao controle quando ele volta a ficar ativo e o foco
  ainda está no `body`; um clique ou o foco em outro lugar no meio do caminho
  cancela a devolução. A paginação de Documentos ainda não devolve o foco.
- Página atual (#658): o `Link` do TanStack Router põe `aria-current="page"`
  em todo link cujo destino é prefixo da rota aberta, e o valor passado à mão
  não vence. Link para uma rota acima da tela (voltar à lista, "Importar XML"
  dentro de Consultar DANFE, "Voltar à organização") leva
  `activeOptions={{ exact: true }}`; a lateral decide pelo `current` de cada
  destino. `navigation.test.tsx` confere que cada tela marca só o próprio
  destino.
- Nomes repetidos (#658): ação que se repete por linha leva a linha no nome
  acessível, começando pelo texto visível ("Revogar <chave>", "Detalhes
  técnicos: <ação>, <hora>", "Como conta: <unidade>").
- Formulário envia e aponta o que falta, sem botão desabilitado sem motivo:
  "Criar organização" leva o foco ao primeiro campo pendente, inclusive o
  aceite dos termos (#658).
- Cores forçadas (alto contraste do Windows) apagam `box-shadow` e fundos: o
  botão ganha borda `ButtonText`, e o item atual da lateral e a aba atual
  ganham `Highlight`/`HighlightText` (`ui.css` e `app-shell.css`).
- XML, JSON e texto de terceiros são renderizados como texto (`CodeBlock`),
  nunca como HTML executável.
- Redirecionamentos internos passam por `safeRedirect`; a CSP não aceita script
  nem estilo inline.
- Token, senha, API key, código de convite e PFX nunca vão para URL,
  analytics ou armazenamento persistente do navegador, nem para os rascunhos
  em memória ([Rascunhos recuperáveis](#rascunhos-recuperáveis)). O `localStorage` guarda
  só endereço da organização, id opaco da empresa, tema, a última aba de
  Documentos de cada empresa (`fnfe:console-documents-env:<organização>:<empresa>`,
  ids opacos e o nome do ambiente) e a tarefa do Início de cada organização
  (`fnfe:console-task:<endereço da organização>`, um dos quatro valores).
- Nenhuma lista busca todos os documentos, membros ou entregas para filtrar no
  navegador; a paginação é do servidor (cursor).
- Downloads usam ticket com autorização vigente; trocar de organização
  desmonta o que pertencia à anterior.

Metas de bundle, Web Vitals e WCAG 2.2 AA continuam como alvos do plano
histórico, não como resultados medidos.

## Testes

- Componentes e fluxos: `apps/console/src/**/*.test.ts(x)`, projeto `console` do
  Vitest (`vp run test:console`), com Testing Library. Cache e consultas
  antecipadas em `query-cache.test.tsx` e `navigation.test.tsx`.
- Foco, layout e eventos reais: `apps/console/src/**/*.browser.test.tsx`, projeto
  `console-browser` (`vp run test:console-browser`), no Chromium headless, com
  `render` de `apps/console/test/render.tsx`
  ([testes.md](testes.md#jsdom-ou-navegador)).
- Jornadas no navegador: `apps/console/e2e/` com Playwright e
  `@axe-core/playwright`; roteiros e recibos em
  [navegador.md](navegador.md).
- Mocks servem para estados; a integração se prova com backend real de teste.
