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
- O código fica numa pasta por domínio em `apps/console/src` (#144), com `lib/`
  para o que vários domínios usam, `ui/` para o sistema visual, `dev/` para
  telas só de desenvolvimento e `site/` para o site público. Na raiz ficam só
  as entradas, `console-task.ts`, que o site também importa, e o CSS
  compartilhado entre domínios. Cada teste fica ao lado do arquivo que testa.
  Importe por caminhos relativos e pelos pacotes `@freecorps/*`.
- A dependência entre as entradas segue um sentido só: `main.tsx` →
  `routes.tsx` → layouts e páginas; nenhum deles importa `main.tsx` ou
  `routes.tsx`.
- Cada rota baixa só o próprio código (#566): layouts e páginas são chunks
  preguiçosos, cada um com o seu `lazyRouteComponent`, e o que não é
  necessário na primeira pintura (texto dos termos, paleta de comandos, ajuda
  de atalhos) baixa só quando usado ou com o navegador ocioso. Um import
  estático novo entre esses módulos junta os chunks de novo: confira com a
  medição por rota de [docs/v1.0/evidence/566](../v1.0/evidence/566/README.md).

### React Compiler

O build e os testes compilam `apps/console/src` com o React Compiler
(configurado em `apps/console/react-compiler.ts`). Ele memoriza componentes e
hooks: código novo não escreve `useMemo`, `useCallback` nem `memo` à mão para
desempenho. Os existentes ficam até serem revistos (#166). Arquivos `*.test.*`
e o Worker ficam fora.

Uma função que o compilador não entende fica como está, sem memorização, e o
build segue: sintaxe que o compilador ainda não trata (`Todo`), `eslint-disable`
de `react-hooks/*` (`Suppression`) ou leitura de `ref.current` durante o render
(`Refs`). Para listar o que ficou de fora, passe um `logger` a `consoleReact()`
e registre os eventos `CompileError`.

O compilador guarda o que o render calcula e só calcula de novo quando muda
uma prop, um estado ou o retorno de um hook. Um valor de fora do React lido
durante o render fica guardado como estava: o relógio, a URL
(`window.location`), o armazenamento e variáveis de módulo. Leia esses valores
por um hook: `useNow(prazo)`, `useMinute()` ou `useTodayInBrasilia()`
(`product-components.tsx`) para o relógio, `useLocation` ou `useRouterState`
para a URL, e estado ou `useSyncExternalStore` para o armazenamento. Uma função
auxiliar que lê o relógio por dentro não resolve sozinha: o compilador guarda a
chamada pelos argumentos, então ela precisa receber um argumento que muda com o
tempo. Ler esses valores num handler, num efeito ou no inicializador de
`useState` continua certo.

Quando uma PR tira de uma função o motivo que fazia o compilador pulá-la,
confira as leituras de relógio, URL e armazenamento no render dela: algumas
funções do console só estão certas hoje porque são puladas (registre
`CompileError` para achá-las).

Com o compilador, um pai que renderiza de novo com as mesmas props devolve os
filhos memorizados. Num teste, um mock que lê dados de uma variável durante o
render não faz a tela renderizar: troque uma prop no `rerender`, como o
`useQuery` real faz pela assinatura.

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
gerada. Todas as páginas autenticadas ficam sob um layout sem caminho, que
confere a sessão e desenha o shell uma vez; navegar troca apenas a página
dentro dele.

No prefixo `/app/:organizationSlug`, o slug serve à navegação; o backend
resolve e valida a identidade. A URL nunca prova autorização. Não adicione
menus vazios para capacidades sem backend.

O layout da organização (`OrganizationLayout`) mostra a organização autorizada
uma vez por endereço e por conexão e entrega `org` e `contextKey` à página.
Cada página tem seu chunk, carregado pelo router junto com o layout, sem
esperar `organizations.context`; passar o mouse ou o foco num link baixa o
chunk (`defaultPreload: "intent"`), e no toque o shell baixa com o navegador
ocioso as páginas do menu do papel, sem rodar os `loader`s, que pedem consultas
(#605). Os módulos pequenos usados por mais de uma página saem num chunk só,
`console-shared`. Uma seção que só parte das pessoas abre pode ter seu próprio
chunk com `pageSection` (`lib/route-component.ts`, #1022), dentro de um
`Suspense` local: a página pede o código junto com a primeira consulta, sem
esperar a resposta, e o das outras seções com o navegador ocioso. Só vale onde
a medição por rota do orçamento paga o arquivo a mais
([ci.md](ci.md#orçamento-de-bundle-e-benchmarks)). As fontes não têm `preload`: em 4G lento, ele atrasou a
primeira pintura sem tirar deslocamento
([evidência](../v1.0/evidence/605/README.md)).

As esperas da sessão, da organização e do código da página usam o mesmo
`PageSkeleton`, com a geometria de `PageHeader` e de um `Card`, numa fase
comum: a carga passa de uma etapa à outra sem mudar nada na tela (#565). Dentro
da página, o que espera dado reserva o tamanho do que vai chegar (#645): um
formulário que depende de uma resposta do servidor aparece de imediato no
tamanho final e só o envio espera; um texto que promete algo ainda não
confirmado guarda o lugar invisível (`ui-reserve`); a primeira página de uma
tabela espera com `DataTable loading`. A Geist Mono tem um fallback com as
métricas dela em `ui/tokens.css`, porque no Windows a pilha cai numa fonte mais
estreita e o CNPJ mudava a quebra de linha quando a fonte chegava.

Cada rota que mostra uma página declara o nome da tela em `staticData.title`,
que a aba do navegador mostra (`lib/screen.tsx`, #657); rota nova sem título
quebra `navigation.test.tsx`. O detalhe cujo registro chega com os dados
(empresa, documento, emissão) o nomeia com `useRecordTitle`, que antepõe o nome
ao da tela; passe o nome do cabeçalho, nunca chave de acesso, CNPJ ou valor,
porque o título fica no histórico do navegador. Depois de uma navegação para outro caminho, o
foco vai ao `h1` da página nova, como o leitor de tela leria uma página
carregada. O foco fica onde está na carga a frio (para o primeiro Tab ainda
chegar a "Pular para o conteúdo"), numa troca só de parâmetros de busca e
quando já está num controle da página ou a pessoa o levou a outro lugar
enquanto esperava.

### Casa e redirecionamento

O login, a marca e "Voltar ao painel" abrem a última organização usada neste
navegador: só o endereço público fica em `localStorage`, o layout o confere no
servidor e o esquece quando ele não abre mais. Sem organização lembrada, vão a
`/console`, que pergunta a `organizations.landing` pela única organização da
pessoa. Sair esquece a organização lembrada.

O login volta ao destino de `?redirect=`. `safeRedirect` (`session-handoff.ts`)
só aceita caminhos de `/app`, `/console` e `/accept-invitation` formados por
letras, números, `-` e `_` entre barras simples, com consulta restrita a
caracteres seguros e sem caracteres de controle, mesmo codificados; recusa
fragmento, `//`, `\`, `..`, esquemas e codificações de barra. O resto cai na
casa.

A tarefa (#510), o destino (#758) e o plano escolhidos antes da conta seguem o
mesmo `?redirect=` até `/console`, que aceita só valores de lista fechada
(`taskSearch`, `entrySearch`, `planSearch`; o resto da consulta, inclusive
outro `redirect`, cai). O valor nunca é um caminho nem leva id de organização
ou empresa: a organização é autorizada pelo servidor quando a página carrega,
e a página de destino confere o papel. O convite continua com prioridade, e
quem vai a caminho de um convite não recebe a oferta de planos. Escolher um
plano não compra nada; `billing.checkout` confere papel, catálogo, admissão e
preço, e a etapa de contratação só abre Uso e plano quando a assinatura de
`billing.overview` confirma o plano pago.

Quando o transporte ainda tem um token que o servidor não reconhece
(`access.session` nulo), a tela oferece "Sair e entrar novamente" em vez de
mandar ao login, que devolveria a pessoa ao mesmo ponto. Com a página aberta, a
recusa espera antes um instante (`SESSION_REPLACE_MS`): ativar ou desativar as
duas etapas troca a sessão, e o servidor avisa que a antiga acabou antes de o
navegador receber a nova (#1195). Nessa espera a página dá lugar ao esqueleto,
porque as consultas dela também são recusadas. As duas saídas
recarregam a página com `location.replace`, que fecha todas as assinaturas de
uma vez e não deixa o Voltar reabrir a página protegida.

### Shell, paleta e menu

O console autenticado vive num shell único (`app-shell.tsx`), com lateral,
busca e paleta de comandos, menu da organização e menu da conta. As telas não
repetem ambiente nem nome da organização. As telas de conta usam
`auth-layout.tsx`, sem selo nem outro texto fiscal: antes da sessão não há dado
na tela, e o que vale fiscalmente depende do deployment e da empresa.

O indicador de ambiente (`environment-stamp.tsx`, só no shell) vem do
deployment, pela query pública `deployment.current`. O texto diz o ambiente; a
cor do selo só acompanha. No Sandbox, o texto fala da emissão simulada, não das
notas: uma NF-e real importada no Sandbox continua valendo (#108). Nunca "Sem
validade fiscal" sobre notas reais. Enquanto a query não responde, o selo usa o
ambiente que o build espera, para a primeira pintura não mudar, mas a validade
fiscal nunca vem do build e nenhuma query com escopo fiscal parte dessa dica:
até `deployment.current` responder (`confirmed` de `useScreenEnvironment`), o seletor
de empresa não entrega o escopo e as telas que dependem dele esperam.

No deployment do site, que guarda também as capturas de NF-e e de NFS-e e a
emissão real (ADR 0007, §1; ADR 0013; ADR 0018), o seletor de ambiente da
lateral (`product-environment.tsx`) vale para o console inteiro: cada tela mostra e
opera só o ambiente escolhido, e o servidor confere o ambiente contra a empresa
em toda função. Produção aparece para uma organização com alguma empresa que já
teve a captura de NF-e, a captura de NFS-e ou a emissão real liberada
(`deployment.environments`) e, antes disso, só para Proprietário e
Administrador enquanto o deployment oferece uma das três, porque elas se
liberam dentro de Produção; sem nada disso, o seletor não aparece e tudo é
Sandbox. O escopo de `CompanyContext` e `useScreenEnvironment` já trazem o
ambiente escolhido; o do deployment se pede por nome, `useBaseEnvironment`, e só
na tela listada no lint ([lint.md](lint.md#ambiente-base-nas-telas)). Nenhum
formulário escolhe o ambiente por conta própria: o outro
ambiente exige trocar na lateral. A escolha vale por organização, na aba do
navegador (`sessionStorage`): outra aba ou o console reaberto começa no
Sandbox. Trocar leva ao início da seção aberta (`sectionRoot`), porque o
registro, o filtro e o formulário abertos pertencem ao ambiente anterior. O
endereço que já é do ambiente escolhido (`env=`) fica, com os filtros. Toda
troca feita pelo usuário abre um aviso modal que só "Entendi" fecha. Com
Produção escolhida, a casca inteira leva uma faixa de destaque, e as páginas
dizem o ambiente pelo nome (`environmentNames`), inclusive no telefone, onde o
selo fica na gaveta. Um deployment de produção (#50) só serve Produção, sem
seletor.

O rótulo do perfil técnico do build (`deploymentLabel` em `environment.ts`)
nunca afirma disponibilidade fiscal. O perfil `installation` não tem rótulo,
porque compila tanto o serviço hospedado quanto a instalação hospedada de um
operador, e nada no build distingue os dois além da origem pública
([PUBLIC.md](../plataforma/PUBLIC.md#indexação-e-publicação)). A visão de
validação de `/console` e o registro de persistência do Diagnóstico só existem
no console de validação.

O que depende de e-mail de conta segue `account.capabilities`: sem
`invitationEmail`, "Aceitar convite" sai da lateral, do menu e da paleta, e o
convite em Membros troca o formulário por um aviso (a rota
`/accept-invitation` continua aberta para convites já enviados); sem
`emailChange`, Minha conta mostra o e-mail atual sem os formulários da troca, e
sem `emailRecovery`, a seção Senha diz que o painel não a troca;
sem `registration`, o login diz que o painel não aceita novas contas nem
recupera a senha por e-mail; só com `openRegistration` falso o login e o
cadastro falam em e-mail autorizado ([email.md](../operacao/email.md)).

O sino, o Início e, no Sandbox, a aba Captura assinam `consoleHome.alerts` com
os mesmos argumentos (`alertsArgs`), para manter uma assinatura só (#569). O sino
e o Início mostram os mesmos itens (`pending-items.tsx`); a aba avisa dos que são
capturas de Produção da empresa (`ProductionPendings`, #1210). O relógio
(`useHourClock`) é um só, arredondado à hora, porque a lateral fica montada por
horas.

O menu da organização e a paleta seguem o papel pela mesma lista
(`organizationDestinations` em `organization-navigation.tsx`). Esconder o item
é orientação: a rota direta mostra a mensagem de papel e o servidor continua
negando. A organização vem da rota: o shell abre a entrada do endereço
(`organization-entry.tsx`), assina `organizations.context` e a entrega ao
layout da organização, e os dois desenham a mesma resposta no mesmo render, sem
efeito que a empurre de volta. Os avisos acima das páginas (termos, custódia,
encerramento por inatividade e plano vencido sem pagamento) vêm nessa resposta, sem assinatura por página,
para aparecer no primeiro desenho e não empurrar o conteúdo depois (#621).
Enquanto o servidor não autorizou, e ao trocar, sair ou perder a conexão, o
seletor e o menu somem junto com o conteúdo.

### Erros de página

Um erro de página fica no lugar da página, com o shell em volta. Só as recusas
de sessão e acesso (`UNAUTHENTICATED`, `EMAIL_UNVERIFIED`, `ACCESS_DENIED`)
mostram "Não foi possível confirmar o acesso" com "Verificar sessão
novamente"; `NOT_FOUND` (registro removido ou fora das organizações da
pessoa, que o servidor não distingue) mostra "Registro não encontrado" com o
caminho de volta à lista, sem nova tentativa; os demais mostram "Não foi
possível carregar esta página" com "Tentar novamente". Mudar de endereço ou de
sessão esquece o erro (`route-errors.tsx`). Um registro aberto pela consulta da
URL (`document`, `issuance`) trata o `NOT_FOUND` na própria tela, porque só ela
sabe voltar à lista com a empresa, o ambiente e os filtros.

### Sem conexão ou servidor fora

O console lê a conexão por dois sinais que já chegam como eventos, sem
consultar o servidor de novo nem trocar assinatura por polling
(`lib/connection.ts`, #664): o `online`/`offline` do navegador e o estado do
WebSocket do Convex. Sem rede, o problema é `offline`; com rede e o WebSocket
fechado por um tempo seguido, é `unreachable`. Uma reconexão curta não mostra
nada.

- **Carga inicial.** Uma sessão que o Better Auth não conseguiu pedir (erro de
  rede, não 401) é servidor fora, e não "Entre para continuar": sem resposta
  não há prova de que a sessão terminou. A sessão é pedida de novo quando o
  navegador volta a ficar online e a cada nova conexão do Convex.
- **No meio do uso.** Uma faixa no rodapé (`ConnectionBanner`) diz o mesmo sem
  tirar a página do lugar e conta as mutations que o cliente Convex segura e
  reenvia quando a conexão volta. As actions sem resposta aparecem à parte, sem
  prometer envio: a que já tinha saído quando a conexão caiu é recusada pelo
  cliente, não reenviada. Só a resposta do servidor confirma cada uma. Quando a
  página já diz o problema no lugar dela, a faixa some
  (`useClaimConnectionMessage`).
- **Navegação.** O `lazyRouteComponent` recarrega o documento quando o código
  de uma rota não baixa, o que resolve um deploy que trocou o chunk, mas sem
  rede termina na página de erro do navegador. Por isso as rotas usam
  `routeComponent`, que, offline ou logo depois do evento `online` (que costuma
  vir antes de o DNS responder), troca essa falha por `PageOfflineError` e
  baixa o código sozinho quando a conexão volta.
- **Ação.** Sem rede não há botão de recarregar, que terminaria na página de
  erro do navegador; com o servidor fora, "Recarregar a página" fica ao lado do
  aviso.

O layout da organização continua desmontando formulários e consultas
privadas quando o WebSocket cai ([Entrada de contexto](#entrada-de-contexto)).
Abrir o console sem rede nenhuma não chega ao código do painel, porque o
console não tem service worker. Num portal cativo o navegador se diz online, e
o aviso é o de servidor fora. Um token do Convex que venceu sem rede continua
levando a "Entre para continuar" depois que a sessão do Better Auth responde.

### Padrões de página

Um ajuste de configuração usa `Card` com `className="ui-card--split"`: título e
descrição à esquerda, o controle à direita em tela larga. Um vazio dentro de um
cartão é uma linha, não um bloco centralizado. Listas longas ficam em linhas de
duas linhas de texto, com ações e detalhes no fim da segunda; os detalhes abrem
abaixo da linha por um botão com `aria-expanded`.

### Início

O Início (`organization-home.tsx`) lê duas queries: `consoleHome.summary`, com
as contagens do mês e a prontidão das tarefas, e `consoleHome.alerts`, a do
sino (#569). `summary` não lê arquivo de importação, operação nem captura em
atenção. `alerts` procura as operações pelo estado parado, e nunca lê a que
está andando: uma leitura por id faria o sino rodar de novo a cada etapa
(#1015). A exceção é a captura com o prazo dos novos termos vencido (#1188), cuja
operação só é adiada, de hora em hora. As importações partem do problema (arquivo
recusado, operação parada) e chegam ao lote, não o contrário: um lote bom não
custa leitura nem esconde o que falhou antes dele (#1356). `consoleHome.invalidation.benchmark.test.ts` conta
quantas vezes cada uma roda de novo durante uma importação. A consulta é
limitada em empresas e registros para caber numa transação Convex (#285); ao
atingir um limite, a contagem aparece com "+", e sem pendência na lista o Início
e o sino dizem que a conferência foi parcial, nunca "Tudo em dia" (#1356). Uma importação com falha segue a
mesma regra da tela de importação (`importFileOutcome`, #507): processamento
concluído com `XML_SCHEMA_UNSUPPORTED` é XML recusado, não documento
importado. Os totais do mês contam só o ambiente da lateral e o nomeiam, como a
lista para onde cada cartão leva (#1511), e o mês é o de Brasília, como o filtro de dia das listas; em Produção, o servidor soma só as
empresas que a têm. As pendências não seguem a lateral: as emissões reais que
pedem ação entram nelas sempre, com o ambiente no título, e as importações com
falha são as do ambiente do deployment, o único que importa. O cartão de recebidos soma as empresas e
não conta as NFS-e emitidas aqui; a lista para onde ele leva é de uma empresa e
as inclui, e o cartão diz isso. O developer vê só a tarefa de
integração, sem dados fiscais.

Marcar uma pendência como vista, no sino ou no Início, é preferência da pessoa
(`alertsSeen`, por membership): nada muda na emissão, na importação ou na
captura, nem para os outros membros. A marca guarda a versão da ocorrência, e uma
ocorrência mais nova devolve o item à lista; por isso o lote de importação tem a
versão do último problema, não a data dele. Os totais do mês e o aviso da aba
Captura ignoram a marca. O Início lista as vistas ainda vigentes para mostrá-las
de novo e, com elas, não diz "Tudo em dia". "Limpar todas" manda as referências
que a resposta trouxe (`pending` e `rest`), para não marcar um alerta que a
pessoa não viu chegar.

A tarefa (#510) é uma lista fechada em `console-task.ts`. Vale `?tarefa=`, a
última escolha deste navegador ou o padrão do papel. É só preferência de tela,
nunca acesso: a prontidão (`tasks`) vem do servidor, calculada nas mesmas
empresas e papéis (`lib/consoleTasks.ts`), e cada função confere o acesso de
novo. A tela mostra o primeiro `todo`; `blocked` diz por quê (papel, falta de
empresa, bloqueio da Freecorps, captura pausada de uma integração, plano sem
Produção ou etapa anterior) e `unavailable` diz que o deployment não oferece a
tarefa. A etapa da chave de API segue a regra da REST (`keyReachesCompany`,
#1011), não os campos gravados: uma chave sem concessão vigente de empresa, de
uma época anterior do projeto ou vencida não a conclui. Uma tarefa concluída sai
do Início, e a escolha oferece só as que ainda têm etapa, para que escolher uma
nunca esconda o cartão. Quando a escolhida termina, o cartão passa para a
próxima que a pessoa pode avançar e só sai quando não resta nenhuma (#1154); a
que depende só de outra pessoa não o segura. A emissão aparece sempre como
sandbox simulado, sem validade fiscal.
Autorizar e iniciar a captura só se concluem em Produção, então o atalho leva
`env=production`: no Sandbox, a aba Captura diz isso e oferece a troca, em vez da
captura de teste, que não conclui a etapa (#1510).

Limites conhecidos da tarefa de captura: como em `captureRelease.status`, a
organização encerrada não aparece em autorizar nem em iniciar, e a parada geral
da captura (`captureFiscalHalts`, #424) não aparece em iniciar; e iniciar é
recusado com `STREAM_CONFLICT` quando o CNPJ já é capturado por outra
organização. Sem plano, a etapa fica bloqueada mesmo quando a captura pausada tem
uma consulta incerta, que a aba Captura ainda deixa retomar. A tarefa de
integração fica sempre incompleta para operator e viewer, por desenho.

### Carga a frio

Abrir o console direto num endereço recebe o `console.html`, o HTML do painel,
e não o `index.html` da landing com a folha dela, que o painel baixava só para
esconder (#165). As fontes vêm de uma declaração só, `src/ui/fonts.css`, para
que quem vai da landing ao cadastro não as baixe de novo (#574).
`public/theme.js` aplica o tema antes da pintura. O cache por tipo de arquivo
está em
[PUBLIC.md](../plataforma/PUBLIC.md#endereços-ausentes-favicon-e-cache).

Quando o navegador guarda uma sessão Better Auth (`session-hint.ts`), o
`console-entry.ts` pede o token Convex e o `get-session` em paralelo enquanto
o código baixa, e o `main` os espera por pouco tempo antes do primeiro render;
sem resposta, renderiza sem eles. Nas páginas atrás do login, o
`console-entry.ts` pede junto do `main` os chunks do layout e da primeira
página. `access.session`, `account.profile` e, numa organização,
`organizations.context` são assinados juntos, logo depois do token, mas as
respostas só contam depois que o servidor confirma o token, e o layout só
mostra a organização depois da conferência da sessão. Sem sessão guardada,
nada é assinado antes de o transporte confirmar a sessão. A dica não autoriza
nada, e nenhuma resposta de consulta vai para o armazenamento do navegador.
Com economia de dados ativa (`saveData`), o painel dispensa as antecipações
ociosas das próximas telas.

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
  `organizationDraftScope`: só o membership, e o id do registro quando há um,
  para que o rascunho de um projeto não apareça no de outro.
- **Quando volta.** Só quando o formulário monta de novo, e ele só monta
  depois de `organizations.context` e `companies.get` responderem autorizados
  com a chave nova. Durante a queda e a revalidação não há formulário nem
  botão de salvar. O formulário abre já em edição, sem tirar o foco, com o
  aviso de que as alterações foram recuperadas e a opção de descartá-las.
  Salvar ou cancelar apaga o rascunho.
- **Quando vai embora.** Sair da conta ou a sessão terminar com resposta que o
  diga: o servidor recusar a sessão sem que outra a substitua, ou o Better Auth
  responder sem sessão. O Convex sozinho dar a conexão como não autenticada não
  basta: isso também acontece quando a renovação do token falha sem rede, a
  queda que o rascunho atravessa. Também vai embora ao escolher outra organização, a organização ou
  a empresa deixar de abrir e outro membership ou versão confirmado pelo
  layout (`claimDrafts`, `discardCompanyDrafts`). Cada descarte avança uma
  geração: um formulário aberto antes dele, ou já desmontado, não escreve mais,
  então um evento ou resposta atrasada não traz o rascunho de volta.
- **Conflito.** O formulário guarda a versão de origem e salva com
  `expectedVersion` igual a ela. Uma versão nova vinda de outra sessão só
  atualiza os campos quando não há alteração local. Com alteração local, salvar
  fica bloqueado até a pessoa escolher entre comparar, manter as suas ou usar a
  versão salva, e nada é sobrescrito de nenhum lado. Um salvamento marca o
  rascunho como em envio, e a resposta o encerra mesmo que a queda tenha
  desmontado o formulário: a versão criada por ele é da própria pessoa, sem
  conflito, ainda que o servidor tenha normalizado os campos. Um descarte
  durante o envio vence a resposta tardia. O servidor continua recusando a
  versão vencida (`COMPANY_CHANGED`, `NFSE_PROFILE_CHANGED`).

Os formulários cobertos são os que chamam `draftAllowlists`: o cadastro da
empresa, o perfil de emissão NFS-e e, desde a #673, os formulários curtos da
organização (criar projeto, nome do projeto e nome da organização). Nos
formulários curtos valem as mesmas regras, com três particularidades:

- **Criar não tem versão.** O rascunho parte do formulário vazio e nunca entra
  em conflito. Reenviar não duplica: `projects.create` devolve o projeto
  existente quando referência e nome coincidem (`reused`), e o cliente Convex
  reenvia, depois da reconexão, a mutation que a queda interrompeu. Enquanto
  esse envio não tem resposta, o formulário recuperado não aceita outro envio.
- **Nomes seguem o texto salvo.** O servidor não guarda versão do nome da
  organização, e a do projeto também muda ao desativá-lo. A versão do
  rascunho é o próprio nome salvo (`textVersion`).
- **O sucesso espera a resposta.** Uma recusa depois da reconexão devolve o
  rascunho com o aviso de recuperado e o motivo.

Os demais ficam de fora:

| Formulário                                                | Por quê                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Certificado A1, API keys, webhooks, Stripe, login e conta | Carregam senha, PFX, chave ou segredo                                                                   |
| Cadastro de empresa nova (`company-create.tsx`)           | A consulta CNPJ tem estado próprio no servidor; elegível, fica para uma mudança que religue a consulta  |
| Pedido de emissão NFS-e (`issuance-form.tsx`)             | Pedido fiscal com confirmação de produção; recuperá-lo pede regra própria para não reenviar sem revisão |
| Convite, papel e concessões                               | Uma escolha ou o e-mail de terceiros com listas de acesso; o convite é uma action, que a queda recusa   |
| Número inicial da DPS (`dps-numbering.tsx`)               | Um número que trava na primeira emissão; o servidor confere a série e a versão                          |

A concessão de projeto (`project-grants.tsx`) não sobrevive à queda, mas segue a
mesma regra de conflito. A edição fica em `ProjectContext`, acima do detalhe do
projeto, porque qualquer concessão salva no projeto muda o `accessVersion` e
remonta o que está abaixo.

O pedido de emissão e o cadastro de empresa nova, que não guardam rascunho,
pedem confirmação antes de sair quando a pessoa alterou algo (#1026,
`lib/leave-guard.tsx`). O bloqueio do router só vê a navegação: uma saída que
muda algo antes de navegar (trocar de organização ou de ambiente, sair da
conta, "Descartar") passa por `leaveForm`, ou o formulário some antes da
pergunta.

Uploads não entram no rascunho: a importação retoma pelo estado persistido do
lote, e só quando a pessoa pede ([IMPORTS.md](../plataforma/IMPORTS.md)). A
jornada `apps/console/e2e/connection.mjs` prova a queda no navegador
([navegador.md](navegador.md#rede-e-servidor-fora)).

### Contexto de empresa

As telas fiscais usam `company-context.tsx`. A escolha fica na URL
(`?company=`) quando a rota a tem e é lembrada por organização em
`localStorage`, só o id opaco, nunca nomes, documentos ou segredos. A página da
empresa também a lembra. A empresa de demonstração não emite: nas telas de
Emissões (`issuer`), a única declarada vence a lembrada, e só a URL abre a
demonstração. Com uma
única empresa disponível, ela já vem selecionada: `consoleCompany.sole`
responde a única empresa que o membro abre, com a mesma verificação de acesso
(`findCompany`) de `consoleCompany.context`. Uma empresa lembrada que deixou de
ser acessível é esquecida. `consoleCompany.context` resolve o seletor no
servidor e devolve `canRead`, `canWrite` e `canManage`, que orientam a tela;
cada função confere o acesso de novo. `contextKey` entra nos argumentos sem ser
lido, para que cada contexto abra uma assinatura nova.

O campo da empresa é um `Combobox` (`ui/combobox.tsx`): sem texto, lista a
página carregada de `companies.list`; com texto, mostra
`companies.searchReachable`, por nome ou início do CNPJ, só entre as empresas
que o membro alcança. Para gestor, a busca usa os índices da organização; para
os demais papéis, a query lê até 200 concessões vivas e compara na memória,
porque o índice de texto da organização devolveria empresas fora da concessão
e cortaria a resposta antes de achar as dele. O CNPJ inteiro vai também ao
índice, conferido por `findCompany`, e alcança a empresa além da 200ª
concessão. `more` diz que a resposta parou no limite de 20 (o campo pede para
refinar); `partial`, que a varredura não leu todas as concessões (o campo diz
isso em vez de "nenhuma encontrada"). Só se escolhe a resposta que a
assinatura do texto atual deu; a anterior fica só à vista. `companies.search` continua só de gestor, para o convite.

Listas, buscas e `sole` respondem só as empresas ativas; `archived: true` em
`companies.list` e `companies.searchReachable` responde só as arquivadas
([OPERATIONS.md](../plataforma/OPERATIONS.md#empresa-arquivada)). Quem não é
gestor lista pelas concessões, que não guardam o arquivamento: uma página pode
vir vazia com mais por carregar, e a tela só pode dizer que não há empresa
depois da última. `useFilledPage` (`lib/load-more.tsx`) cuida disso: passe por
ele toda assinatura de `companies.list` que tenha estado vazio na tela. Cada
página lida assim é mais uma assinatura; a aba que não está aberta lê só a
primeira. Pelo mesmo
motivo, `sole` fica assinado até a lista terminar, enquanto nada foi escolhido.

Arquivar e reativar ficam na aba Resumo da empresa
([COMPANIES.md](../plataforma/COMPANIES.md#arquivar-e-reativar)). A arquivada
abre pela URL, com `archived` na resposta e um aviso
acima da tela, mas não é lembrada nem vira a padrão, e a lembrada que foi
arquivada é esquecida. A tela deixa de oferecer o que o servidor recusa com
`COMPANY_ARCHIVED`; uma ação nova sobre a empresa decide também esse caso. Nos
webhooks ela oferece menos que o servidor: só desativar e excluir
([WEBHOOKS.md](../plataforma/WEBHOOKS.md)).
Cancelar, inutilizar, exportar, revogar e desligar continuam oferecidos.

As mensagens dizem o que falta: nenhuma empresa liberada, empresa da URL sem
acesso ou papel sem permissão, com o papel necessário. Registros criados pela
API de um projeto mostram a origem (`recordOrigin`), e a tela não oferece as
escritas que o servidor recusaria (`INTEGRATION_RECORD`); cancelar NFS-e vale
para qualquer origem, e aceitar a perda de uma lacuna da captura também (#442),
só para o Proprietário e com motivo. Mensagens de cota seguem o papel
(`usageAudience`). Importação, consulta e emissão não pedem projeto.

O XML de exemplo da empresa de demonstração passa pelo mesmo `submit` de um
arquivo escolhido, sem atalho no servidor ([IMPORTS.md](../plataforma/IMPORTS.md)).

Documentos, Emissões NFS-e, Webhooks e a aba Captura da empresa mostram o
ambiente escolhido na lateral. Todo endereço que as três primeiras gravam
(filtro, página, registro, empresa) leva `env=`; um endereço com o outro
ambiente não troca o console sozinho: diz de qual ambiente é e oferece a troca
(`useOtherEnvironment` e `OtherEnvironment`). O link para o registro de outra
tela sai de `scopeSearch`, com a empresa e o ambiente. O servidor confere o
ambiente em cada consulta. O link para uma emissão segue a mesma regra (#1353):
sem `env=`, a DPS de produção não abre numa aba nova, que começa no Sandbox. As
pendências do sino e do Início levam o ambiente do item, que
`consoleHome.alerts` devolve (#1356). "Recentes", no Início, segue o ambiente da
lateral, como Documentos; as importações só aparecem no ambiente do deployment,
o único em que existem.

Um registro aberto pela URL (`?document=`, `?issuance=`) ocupa a página, com
`CompanyContext` em `picker={false}`, que mantém as verificações. Os
componentes compartilhados de `product-components.tsx` são os únicos de cada
padrão: `CopyButton` para cópia, `CursorPager` para paginação por cursor,
`useTicketDownload` para download por ticket e `useNow` para liberar um botão
no horário informado pelo servidor.

## Dados reativos

### Conteúdo das versões

O conteúdo de uma versão de documento fica num blob que uma query não lê (ADR
0010, B6). O console lê esse conteúdo com `useContent` (`content.ts`), passando
a query de token e a action de leitura. O token é reativo e muda com o acesso,
a versão e a página, e a action roda de novo a cada mudança. O retorno segue o
contrato de `useQuery`: `undefined` enquanto carrega e erro lançado para o
error boundary. O servidor limita essas leituras por membro: envolva em
`ReadLimit` (`read-limit.tsx`) o trecho que chama `useContent`, para a recusa
ficar no lugar do conteúdo sem derrubar a página, e guarde fora dele a página
e o filtro escolhidos. Uma resposta já lida fica num cache limitado em memória, pela
chave de argumentos e token, e não vai para o armazenamento do navegador. Não
leia conteúdo de versão por `useQuery` nem por polling.

### Cache de consultas

As páginas da organização leem consultas por `convex-query.tsx` (`useQuery` e
`usePaginatedQuery` de `convex-helpers/react/cache`), sob o
`OrganizationQueryCache` que o layout monta dentro da entrada autorizada e da
versão do membership. Uma página que sai deixa suas assinaturas abertas por um
tempo, com um teto de assinaturas ociosas; voltar nesse tempo desenha a
resposta atual no primeiro quadro, porque a assinatura continua viva enquanto
espera. Uma lista paginada volta à primeira página. O cache é só memória.
Trocar de organização, perder ou mudar o membership, desconectar ou sair
desmonta o cache e fecha todas as assinaturas na hora.

Uma consulta que falha sai do cache na hora da falha (`DropFailures`), e
"Tentar novamente" pergunta de novo ao servidor. Fechar no clique não bastaria:
o cliente Convex guarda a última resposta até o servidor confirmar que ninguém
assina a consulta. O clique também leva o foco ao título anterior
quando o botão some (`keepPlace`, no `ErrorBoundary` e no `RouteError`).

O shell, a lista de organizações, a conta, `organizations.context` e a busca
do seletor de empresa ficam fora dele, em `convex/react`: o cache devolveria a
resposta guardada de um texto já buscado como se fosse a atual. Mutations e actions não passam pelo cache; segredos de
API key e de webhook chegam só na resposta da action ou mutation que os gera,
nunca numa consulta, então o cache não guarda segredo. Um padrão que depende do
relógio (como o período da auditoria) anda por hora, para a mesma consulta
servir à volta. Com a página aberta, o da auditoria só anda quando deixa de
alcançar a hora atual, para a lista não perder as páginas carregadas. O
fechamento imediato lê o registro interno de
`convex-helpers`; o que ele usa e como conferir uma atualização estão em
[patches/README.md](../../patches/README.md#cache-do-console).

### Consultas antecipadas

O `loader` da rota (na navegação e ao passar o mouse ou focar o link) pede as
primeiras consultas da página com `convex.prewarmQuery` junto com o chunk. O
loader só pede dentro da organização que o layout mostra, com o escopo
autorizado e a mesma `contextKey` (`shownOrganizationScope`, só memória). Os
argumentos saem de `page-queries.ts`, usado pela página e pelo loader, porque o
cliente Convex distingue assinaturas pelos argumentos serializados, ordem das
chaves incluída; o perfil NFS-e, por exemplo, usa os mesmos argumentos em
todas as telas que o leem (`nfseProfileArgs`), para que ir de uma a outra
encontre a assinatura no cache. Uma assinatura pedida e não usada fecha logo,
fora do cache da organização. Uma lista que depende da empresa é pedida
enquanto o servidor confirma a empresa; uma empresa sem acesso responde só à
confirmação, e a lista nunca aparece para ela. Pedir antes não autoriza nada:
cada consulta confere o acesso no servidor. `page-queries.browser.test.tsx`
conta as idas ao servidor até a tela preencher (`FakeConvex({ roundTrips:
true })`).

### Assinaturas que dependem do relógio

Uma query não lê o relógio (#45): a tela envia `asOf`. Para a assinatura não
mudar a cada minuto, `plans.overview` e `billing.overview` devolvem
`changesAt`, o primeiro instante depois de `asOf` em que a resposta muda só
pelo tempo. `useServerClock` começa na hora cheia, a mesma que o loader de Uso
e plano pede, e só avança para `changesAt` quando ele chega; o que muda nos
dados continua chegando pela assinatura. Com a tela aberta, cada consulta fica
com uma assinatura e uma execução até o próximo marco, em vez de uma nova por
minuto com a anterior viva no cache.

## Sessão, convite e formulários de conta

O e-mail do convite traz `/accept-invitation#code=…`. O console lê o
fragmento uma vez, na abertura, para a memória (`session-handoff.ts`) e o tira
do endereço antes de qualquer outra coisa; o fragmento não vai a servidores nem
no Referer. Sem sessão, "Ir para o login" usa `?redirect=/accept-invitation`, e
cadastro e verificação mantêm esse destino. A pessoa confere organização e
papel antes de confirmar. O código fica só em memória, sem URL, analytics,
localStorage ou sessionStorage, e uma recarga o perde. A reconexão remonta a
tela de propósito: a prévia é pedida de novo ao servidor com o código guardado.
O aceite já respondido não tem como ser pedido de novo, então o resultado volta
da memória, só para a conta que o recebeu e até a pessoa sair da tela
(prova: `apps/console/src/organizations/accept-invitation.browser.test.tsx` ›
"reconectar depois do aceite mantém as empresas e a entrada, só para a mesma conta"). Revogar convite e
remover membro pedem confirmação em diálogo. A caixa de e-mail local é
ferramenta interna do operador, nunca rota do painel.

Cadastro, verificação, recuperação e login usam `noValidate` com mensagens
pt-BR por campo, `aria-invalid` e foco no primeiro erro. O e-mail passa entre
as telas em memória ou por `?email=`. As mensagens de envio não confirmam nem
negam a existência da conta ([email.md](../operacao/email.md)).

## Sistema visual

Superfícies elevadas sobre fundo chapado: conteúdo em cartões que flutuam
pouco, botões que sobem 1 px no hover. Controles compactos com ponteiro fino e
44 px em toque ou em tela estreita.

**Tokens** (`ui/tokens.css`). Componentes novos usam só as variáveis de cor
semântica, elevação, raio, espaço, tipo e movimento de lá; nenhuma cor solta.
No escuro, a elevação vem da cor da superfície e do anel. Há um foco só,
contorno em `--color-focus`. Transições não usam duração fora dos tokens (os
laços de carregamento têm o próprio ritmo) e zeram com
`prefers-reduced-motion`. Diálogo, menu e paleta de comandos entram e saem:
`ui/presence.ts` mantém a camada montada, inerte, com `data-state="closed"`
até a animação terminar, mostrando o conteúdo que tinha aberta
(`useOpenSnapshot`).

**Toque.** Com `pointer: coarse`, todo controle mede pelo menos 44 px, também
quando uma regra mais específica o encolhe com mouse. As classes compartilhadas
têm prova (`apps/console/src/ui/touch-targets.browser.test.tsx` › "no toque, os
controles medem pelo menos 44 px e o texto do campo não passa sob a seta"). Na
documentação, têm prova o seletor de linguagem, o filtro e o "TypeScript" da
referência, os downloads e a alternativa recolhida
(`apps/console/src/site/docs-touch.browser.test.tsx` › "no toque, os controles
da documentação medem pelo menos 44 px"). Nos outros controles do Fumadocs e nos
de classe própria é convenção, sem verificação: meça no navegador. Link de ação
avulso reserva essa altura no fluxo, sem sobrepor ações vizinhas: ao lado de
botões (`.ui-actions`) ou sozinho numa célula de tabela, pelo contêiner; nos
outros lugares, com `ui-link--action`. Links em texto corrido acompanham a
linha. Na documentação, os controles do Fumadocs ganham a altura no fim de
`apps/docs/app/app.css`.
Realce de `:hover` fica dentro de `@media (hover: hover) and (pointer: fine)`,
para não ficar preso depois do toque. Gaveta, diálogo e paleta travam a
rolagem da página (`lockDocumentScroll` em `ui/focus.ts`), e as áreas roláveis
deles usam `overscroll-behavior: contain`. No telefone, tabelas viram cartões;
em tela média, a lateral vira gaveta.

**Tema.** Claro, Escuro ou Sistema, por pessoa neste navegador.
`public/theme.js` aplica `data-theme` e `color-scheme` antes da primeira
pintura, porque a CSP `script-src 'self'` não aceita script inline;
`ui/theme.ts` reaplica quando a pessoa troca, quando o sistema muda em
"Sistema" e quando outra aba troca. O escuro usa a noite da landing
([DESIGN.md](../../DESIGN.md#cor)), com o fósforo como único acento.

**Camadas.** Todo o CSS do console fica na camada `ui`, declarada por
`ui/tokens.css`. O início de `ui/ui.css` traz a base dos elementos sem classe e
a escala densa da área da organização; os componentes a sobrepõem pela classe.
Tela nova compõe os componentes de `ui/` e os arranjos de `ui/patterns.css`
antes de criar classes; só quando precisa de arranjo próprio usa um arquivo de
tela com tokens, na camada `ui`, com o prefixo de origem nos nomes. Listas com
colunas usam `DataTable` dentro de `Card flush`.

**Componentes** (`ui/`, exportados por `ui/index.ts`). O índice é a lista; a
referência interna fica em `/console/componentes`, só no desenvolvimento, com
os dois temas e o seletor "Dados de exemplo / Pior caso". Os estilos dela
entram só sob `import.meta.env.DEV` e ficam fora do `main.css` publicado.
`StatusBadge` sempre tem texto; `Callout` leva `role` só quando responde a uma
ação; `ConfirmDialog` foca "Cancelar", prende o Tab, deixa o resto da página
`inert` e devolve o foco; `DisabledReason` põe o motivo ao lado do botão por
`aria-describedby`, e uma cópia perto de outro controle vai com `aria-hidden`.

Regras de uso: uma ação primária por área; ações destrutivas pedem
`ConfirmDialog`; o botão que espera o servidor diz o verbo da ação
(`busyLabel` obrigatório no `ConfirmDialog`, `loadingLabel` no `Button`:
"Salvando…", "Abrindo o Stripe…"), nunca "Aguarde…"; título de página, cartão,
aviso, estado vazio e diálogo não leva ponto final (a pergunta mantém "?", o
andamento mantém "…"), e a descrição é frase, com ponto; quando o título
também vira aviso lido em voz alta, a frase lida ganha o ponto; contagem usa
`plural`, nunca "(s)"; estado não depende só de cor; texto do usuário quebra
(`overflow-wrap: anywhere`); números em `tabular-nums`; nada de hover que mexa
layout em toque.

## Telas por área

O que cada tela mostra está no JSX e no documento do domínio (por exemplo,
[ISSUANCE.md](../plataforma/ISSUANCE.md#console),
[PROJECTS.md](../plataforma/PROJECTS.md#projetos-no-painel),
[EXPORTS.md](../plataforma/EXPORTS.md#console) e
[OBSERVABILITY.md](../plataforma/OBSERVABILITY.md#investigação-por-link-e-leitura-da-trilha-no-console)).
Ficam aqui as regras que a tela não deixa ver:

- **Abas na URL.** As abas de uma página (`?aba=` na empresa e no documento)
  mostram só as que o papel enxerga, e uma aba desconhecida ou oculta abre a
  primeira. Só o painel ativo é montado. Trocar de aba substitui a entrada do
  histórico; trocar a versão do documento mantém a aba.
- **Página da lista na URL.** Documentos guarda o número da página (`?page=`),
  nunca o cursor, que envelhece e pertence a um filtro. Onde o servidor não
  conta a lista, a tela refaz o caminho a partir da primeira página. A página
  que não existe volta à primeira.
- **Botões com janela do servidor.** Ações que o servidor libera num horário
  (sincronizar a captura, atualizar a consulta CNPJ) ficam desabilitadas até
  `nextAllowedAt` ou `refreshAfter`, com motivo e horário; o botão não
  contorna o limite.
- **Captura.** Nada de Produção se ativa a partir do Sandbox. Os textos de
  cada código vêm de `platform/convex/lib/captureMessages.ts`, o mesmo
  catálogo do e-mail de alerta, e a ação que resolve a causa
  (`CaptureAction`) decide o botão principal. Uma só região `role="status"`
  anuncia a mudança de situação. Os selos das capturas na lista e no
  cabeçalho da empresa, um por captura, usam as palavras e o tom do painel
  (`captureSituation`).
- **Cadastro de empresa e consulta CNPJ.** O estado da consulta vem ao vivo de
  `registry.lookupStatus`, sem polling, e todo aviso oferece a saída manual. A
  consulta apagada responde `ACCESS_DENIED`, que não se distingue de uma
  permissão perdida, e a tela diz que ela não está mais disponível. Cada campo
  mostra o valor consultado, enquanto marcado e a consulta vale, ou o que a
  pessoa digitou; a consulta nunca marca um campo já digitado nem um endereço
  que falha na validação do cadastro. Quando a consulta deixa de valer, os
  campos marcados voltam ao digitado, com o motivo. Assim, texto da fonte nunca
  é salvo como `declared` sem ter sido editado. Só letras e dígitos contam como
  troca de CNPJ. Repetir a consulta depois de uma resposta perdida reusa a
  chave de idempotência; uma consulta nova usa outra. Os dados consultados
  ficam só no estado do componente.
- **Consulta pelo DANFE.** Só cliente: confere a chave com `validateAccessKey`
  de `packages/fiscal-core`. A chave não entra na URL nem no armazenamento do
  navegador ([IMPORTS.md](../plataforma/IMPORTS.md#consulta-pelo-danfe-296)). O
  leitor da foto (`danfe-photo.ts`, com `zxing-wasm`) entra por `import()` só
  na primeira imagem; uma chave lida passa pela mesma conferência, com o pedido
  de comparação com a impressa, e várias chaves viram botões para a pessoa
  escolher, nunca escolhidas pela tela. Os testes de componente substituem
  `danfe-photo.ts`; `danfe-photo.test.ts` roda o leitor de verdade sobre
  imagens sintéticas.
- **Cancelar e inutilizar NF-e (#1030).** O formulário na página coleta e
  valida; só o `ConfirmDialog` envia, também no Sandbox, porque o evento não se
  desfaz. A recusa fecha o diálogo e volta ao formulário: a de um campo o marca
  e recebe o foco, e as demais ficam no resumo, que recebe o foco. Fechar o
  diálogo preserva o que foi digitado, inclusive quando o navegador avança para
  uma emissão e esconde a lista com a confirmação da faixa aberta.
- **Recusa sem diálogo.** A recusa de uma ação sem diálogo aparece junto dos
  botões e recebe o foco (`ActionFailure`); se o botão sumiu com a ação, o foco
  vai ao item anterior.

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
DANFE. O console não completa casas em quantidade, e `formatBRL` arredonda
totais para centavos de propósito. `formatDateTime` e as demais funções de
epoch são para instantes do sistema, no fuso do navegador; prazo contratado,
que o servidor calcula em UTC (vigência do plano, período de cota), sai por
`formatBrasiliaInstant` no horário de Brasília, igual em qualquer fuso; a tela
diz uma vez que é esse o horário e não fala em UTC. Tamanho de arquivo sai em
KB e MB, múltiplos de 1.024 (`formatBytes`), sem KiB nem MiB. A forma da
palavra para uma contagem sai de `plural`, com 0 no plural, e o número inteiro
de uma contagem ou limite sai de `formatInteger`.

Mensagens de erro por código do servidor passam por `messageForError`
(`errors.ts`), com a tabela de cada área sobre a tabela comum
(`commonMessages`). Um código que nenhuma tabela conhece é uma recusa do
servidor, não falha de conexão: a tela diz isso (`refused`) e reserva "confira
sua conexão" para a falha sem resposta. Recusa que outra tentativa não muda não
oferece "Tentar novamente". CNPJ alfanumérico aceita letras e não usa teclado
exclusivamente numérico.

### Ações assíncronas

Formulários e botões que chamam o servidor usam `useAsyncAction`
(`async-action.ts`): a falha sempre libera o estado ocupado e deixa o motivo
para nova tentativa, e uma resposta que chega depois de a tela sair, de outra
organização entrar ou de uma execução mais nova não muda a tela. A mensagem de
cada erro e o efeito do sucesso ficam com a tela. Segredo de exibição única
passa por `useSecretOnce`, que o descarta ao fechar, desmontar ou sair da
página. Uma leitura que pode falhar sem derrubar a página fica num
`ErrorBoundary` de `route-errors.tsx`, com o `fallback` da tela e, quando outra
consulta deve esquecer a falha, um `resetKey`.

## Acessibilidade, desempenho e segurança

- Teclado e foco: diálogos prendem e devolvem o foco; abas usam setas, Home e
  End; erros de formulário são associados ao campo; status usa texto além de
  cor; movimento respeita `prefers-reduced-motion`.
- Foco depois de navegar e de enviar (#657): trocar de tela o leva ao `h1`
  ([Árvore de rotas](#árvore-de-rotas)). Abrir um registro de uma lista leva o
  foco ao nome dele, e voltar o devolve à linha de origem; aplicar ou limpar
  filtros o mantém no controle usado. Formulários podem desabilitar campos ou
  um `fieldset` inteiro enquanto enviam: o `FocusKeeper` de
  `lib/focus-keeper.tsx` devolve o foco ao controle quando ele volta a ficar
  ativo e o foco ainda está no `body`. Trocar de página em Documentos o leva,
  quando a página chega, ao número dela no paginador, que o leitor de tela lê
  uma vez (#1033).
- Etapa que troca sem trocar de endereço (#1138), como a senha pelo código no
  login: `useStepFocus` leva o foco ao campo ou ao título da etapa nova, e é
  essa leitura que anuncia o desfecho. Dê uma `key` a cada etapa: sem ela o
  React reaproveita o botão da anterior, e o clique em curso pode enviar o
  formulário novo.
- Formulário que um botão abre junto de uma lista (#1363): `useOpenForm`, de
  `lib/open-form.ts`, leva o foco ao primeiro campo e, ao fechar, o devolve ao
  botão ou, se ele saiu ou ficou desabilitado, ao lugar que a tela indicar.
  Quem já passou a outro controle fica nele. O segredo mostrado uma vez recebe
  o foco ao aparecer (`OneTimeSecret`), para ninguém passar por ele sem ler.
- Página atual (#658): o `Link` do TanStack Router põe `aria-current="page"`
  em todo link cujo destino é prefixo da rota aberta, e o valor passado à mão
  não vence. Link para uma rota acima da tela leva
  `activeOptions={{ exact: true }}`; a lateral decide pelo `current` de cada
  destino. `navigation.test.tsx` confere que cada tela marca só o próprio
  destino.
- Nomes repetidos (#658): ação que se repete por linha leva a linha no nome
  acessível, começando pelo texto visível ("Revogar <chave>"). Quando o nome da
  linha pode se repetir, entra o que a distingue: o e-mail do membro, o evento
  da entrega.
- "Carregar mais" diz a lista no nome acessível, e o `More` de
  `lib/load-more.tsx` anuncia com quantos itens a lista ficou, não quantos
  chegaram: ela é reativa e muda durante a espera (#1027). Não o monte só
  enquanto há mais páginas: o aviso da última sairia junto com o botão.
  Onde o filtro ou o escopo muda sem remontar a tela, passe-o em `key`: uma
  consulta em cache volta sem `LoadingFirstPage` e herdaria o aviso da outra.
- Linha com a versão do registro na `key` remonta quando a ação dá certo: o
  aviso e a devolução do foco ficam no componente da lista, não na linha, como
  a troca de papel em Membros (#1027).
- Formulário envia e aponta o que falta, sem botão desabilitado sem motivo
  (#658). Sem o balão do navegador, que segue o idioma dele: `useFieldErrors` e
  `invalidFields` de `ui/form.tsx` leem as regras do próprio controle
  (`required`, `min`), põem a mensagem no campo e levam o foco ao primeiro. A
  recusa do servidor sobre um campo vai para o campo, com o foco só se a pessoa
  não passou a outro formulário; as outras ficam no aviso geral. A tela não recusa o que o servidor aceita: `type="email"` é mais
  rígido que ele, e o e-mail passa pela regra do domínio (#1028).
- Cores forçadas (alto contraste do Windows) apagam `box-shadow` e fundos: o
  botão ganha borda `ButtonText`, e o item e a aba atuais ganham
  `Highlight`/`HighlightText`.
- XML, JSON e texto de terceiros são renderizados como texto (`CodeBlock`),
  nunca como HTML executável.
- Redirecionamentos internos passam por `safeRedirect`; a CSP não aceita script
  nem estilo inline.
- Token, senha, API key, código de convite e PFX nunca vão para URL,
  analytics ou armazenamento persistente do navegador, nem para os rascunhos
  em memória ([Rascunhos recuperáveis](#rascunhos-recuperáveis)). O
  `localStorage` guarda só preferências e seletores opacos: endereço da
  organização, id da empresa, tema, a última aba de Documentos de cada empresa
  e a tarefa do Início.
- Nenhuma lista busca todos os documentos, membros ou entregas para filtrar no
  navegador; a paginação é do servidor (cursor).
- Downloads usam ticket com autorização vigente; trocar de organização
  desmonta o que pertencia à anterior.

Metas de bundle, Web Vitals e WCAG 2.2 AA continuam como alvos, não como
resultados medidos.

## Testes

- Componentes e fluxos: `apps/console/src/**/*.test.ts(x)`, projeto `console` do
  Vitest (`vp run test:console`), com Testing Library.
- Foco, layout e eventos reais: `apps/console/src/**/*.browser.test.tsx`, projeto
  `console-browser` (`vp run test:console-browser`), no Chromium headless, com
  `render` de `apps/console/test/render.tsx`
  ([testes.md](testes.md#jsdom-ou-navegador)).
- Jornadas no navegador: `apps/console/e2e/` com Playwright e
  `@axe-core/playwright`; roteiros e recibos em
  [navegador.md](navegador.md).
- Mocks servem para estados; a integração se prova com backend real de teste.
