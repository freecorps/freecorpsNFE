# Site e documentação do candidato

A landing em `/` e a documentação em `/docs/` são HTML estático gerado no build
do console. O painel continua em `/console`, `/app` e nas rotas de conta
existentes. São duas páginas HTML do mesmo build, cada uma com o seu módulo
de entrada: `index.html` (`src/entry.ts`) traz a landing e só responde a `/`;
`console.html` (`src/console-entry.ts`) é o HTML curto do painel, que carrega
React, autenticação e Convex. O visitante da landing não baixa código nem
fontes do console, e o painel não baixa a marcação da landing nem
`landing.css` (#165); o shader só carrega em `/`. A leitura da landing e da
documentação não exige sessão nem JavaScript.

## Fontes e construção

A landing é escrita como componentes React em `apps/console/src/site/landing/`.
Como o console é uma SPA sem SSR, `render.tsx` os transforma em HTML estático
com `renderToStaticMarkup`, e `apps/console/site-plugin.ts` injeta o resultado
em `index.html`. A landing não é hidratada.

Os links de criar conta da landing e dos guias usam o endereço de entrada da
tarefa, do destino ou do plano (`taskEntryHref`, `destinationEntryHref` e
`planEntryHref`, em `apps/console/src/console-task.ts`). Cada endereço (`importar`, `emitir`,
`capturar`, `integrar`, `plano`) é permanente depois de publicado, usa só o
`?redirect=` que o login já tinha e nunca leva id de organização ou empresa;
`scripts/console/prove-public-site.mjs` recusa outra query string nos links
para o console.

A documentação é um app próprio, `apps/docs`, feito com Fumadocs sobre React
Router em modo framework, com `ssr: false` e prerender de todas as páginas. A
escolha segue o que o Fumadocs suporta no Vite: React Router gera arquivos
estáticos sem servidor, usa o mesmo Vite+ do repositório e mantém as URLs
`/docs/<página>` sem basename. O conteúdo fica em MDX, em
`apps/docs/content/docs/`, com a ordem da navegação em `meta.json`.

A referência da API é gerada de `docs/v1.0/openapi.json` por
`fumadocs-openapi`, uma página por operação. Título e navegação vêm do
`summary` da operação; operação sem resumo falha o `contracts:generate` e o
build (#661). A coluna de exemplo (`app/components/api-page.tsx`) substitui a
da biblioteca para não baixar o Shiki no navegador; os guias seguem com Shiki
no build. O plugin `freecorps-openapi-substitutes` de `apps/docs/vite.config.ts`
troca os módulos que a página não roda (pipeline remark, playground, callbacks,
Select e Menu do Base UI) por stubs que falham com o nome do que foi chamado e
por elementos nativos (#715). Por isso o build recusa descrição do contrato com
marcação além de parágrafo e `código`, operação com callbacks e operação com
mais de uma forma de autenticação; depois de atualizar a biblioteca, uma regra
de troca que deixa de casar também falha o build. Numa página de referência
aberta direto, o módulo da rota espera o chunk da referência antes de hidratar,
para o React não trocar a página pré-renderizada por um vazio. A busca é
estática (`/docs/search.json`), e o diálogo dela, com o motor, é um chunk que só
baixa quando o leitor alcança a busca (`app/components/search-loader.tsx`,
#1023): importá-lo em outro módulo do site o devolve a toda página.

Os guias também saem em Markdown para agentes de IA (`/docs/llms.txt`,
`/docs/llms-full.txt`, `/docs/<página>.md` e `/docs/api/<operationId>.md`). Os
elementos MDX ficam como marcadores (`markdownElements` em `app/lib/source.ts`)
e `app/lib/markdown.server.ts` os escreve a partir das props: um elemento novo
nos guias entra nessa lista e ganha um renderizador, e elemento listado sem
renderizador falha o build, como uma operação do contrato sem `.md`. O React
Router não tem rota para `<slug>.md`, então o build prerenderiza
`/docs/markdown.json` e `apps/docs/scripts/build.mjs` o separa em arquivos.

`apps/docs/scripts/build.mjs` também transforma `docs/<página>/index.html` em
`docs/<página>.html`, o formato que o Worker e o servidor da instalação própria
resolvem para `/docs/<página>`, recusa travessão nos guias, em `apps/docs/app`
e no OpenAPI, e grava em `apps/docs/dist/files.json` a lista do que produziu.

O build da documentação é a tarefa `ci:docs` do `vite.config.ts` da raiz, uma
etapa própria antes do console; uma falha da documentação para ali, sem
compilar nem publicar o console. O plugin do console não compila a
documentação: recusa o build sem `files.json` e copia só os arquivos listados.
Restaurar a saída do cache não apaga sobras de outro build em
`apps/docs/dist`, e a lista as deixa de fora. A origem pública
(`PUBLIC_SITE_ORIGIN`) só entra nessa composição, e `ci:console` a inclui na
chave do cache. Para editar, `vp run docs:dev` abre o Fumadocs em
`http://localhost:5180/docs`; `vp run docs:build` gera `apps/docs/dist`, que o
servidor de desenvolvimento do console também serve.

Os guias citam operações reais. `apps/docs/app/lib/contract.server.ts` importa
`docs/v1.0/openapi.json` e os componentes de `app/components/contract.tsx`
desenham a partir dele tabelas, erros, eventos e limites; só a página com
`contract: true` no frontmatter recebe os dados. Operação citada que deixe de
existir, ou componente sem a declaração, falha a renderização, e
`entry.server.tsx` transforma erro de renderização em falha do build. O mapa de
erros tem tipo derivado de `publicErrorStatus`: código novo ou status alterado
falha a checagem de tipos até a descrição pública ser revista. A importação de
`external.ts` é só de tipo, para o zod não entrar no build, e o sufixo
`.server` mantém o OpenAPI fora do bundle do navegador. Não copie o diretório
interno de documentação para o site.

Cada regra tem uma página dona: limites gerais e erros em `contrato`,
assinatura e entrega em `webhooks`, disponibilidade do XML em `importar-xml`,
exportação em `exportar-documentos`; as outras páginas ligam para ela.
`importar-pelo-painel` é o guia de quem opera
sem chave e não ensina reserva e ticket como tarefa manual. Os termos fiscais
(#424) são explicações, não tutoriais, com o exemplo sintético de
`/examples/nfe-demonstracao.xml`, e seguem as mesmas regras de texto dos guias.

O tema da documentação é o da landing e segue o do sistema; o leitor escolhe
Claro, Escuro ou Sistema, com a chave `fnfe:console-theme` do painel, que vale
nos dois lugares. Cada token de `app.css` é `light-dark(claro, escuro)`, então
a página segue `prefers-color-scheme` mesmo sem JavaScript. A landing continua
só escura ([DESIGN.md](../../DESIGN.md#cor)). As fontes são as declaradas em
`apps/console/src/ui/fonts.css`, e cada página pede os pesos da Geist com
`preload`: sem isso, num celular lento o texto pulava ao trocar de fonte (#707).

### Endereços ausentes, favicon e cache

Os Workers do console (`deploy/selfhost/worker.ts`, publicado, e
`apps/console/worker.ts`, da validação) servem os assets com
`not_found_handling: "none"`. Arquivo existente sai da camada de assets com os
headers de `public/_headers`; um endereço sem arquivo chega ao Worker. Os
caminhos da API (`/v1/*` e `/health`) respondem 404 no corpo de erro da API,
porque ela atende em outro host (#1266); nos demais,
`apps/console/asset-fallback.ts` decide:

- navegação sob `/docs` recebe `/docs/404` com status 404;
- outra navegação recebe o `console.html` com status 200 e
  `X-Robots-Tag: noindex`, e o roteador do console resolve a rota;
- o resto (script, folha, imagem, `.data`, `/favicon.ico`, JSON) recebe 404 em
  texto curto, com `Cache-Control: no-store`.

Antes, o fallback `single-page-application` da Cloudflare devolvia a landing
com 200 para qualquer endereço ausente, inclusive um chunk em `/assets/` com
cache de um ano (#453). O servidor da instalação própria
(`scripts/lib/selfhost-server.mjs`) e o de desenvolvimento usam a mesma regra
(`apps/console/page-request.mjs`), menos a recusa dos caminhos da API, que é só
dos Workers; `scripts/console/asset-fallback.test.ts`
cobre as decisões, a configuração dos Workers e as regras de cache.

O build retira de `docs/404.html` os scripts e os botões que dependem deles:
hidratada em outro endereço, a rota de guia tentaria carregar dados que não
existem. Fica só o script do `next-themes`, que aplica o tema antes da pintura.
Como `docs/404.html` é um arquivo, `/docs/404` está em `run_worker_first`, e o
Worker responde a ele também com 404.

O ícone segue [DESIGN.md](../../DESIGN.md#ícone-de-aba). O manifest
(#633) abre `/app` com `display: browser`, para os redirecionamentos de
pagamento e de download funcionarem como numa aba comum; o modo `standalone`
pediria tratar as áreas seguras da tela antes. A CSP libera
`manifest-src 'self'`, sem a qual o `default-src 'none'` recusaria o manifest.

Cache (#574):

- `/assets/*` e `/docs/assets/*` são `immutable` por um ano. Todo nome ali traz
  o hash do conteúdo; `apps/docs/scripts/build.mjs` recusa arquivo sem hash, e
  o build do console para se um guia citar em `/assets/` um arquivo que ele não
  emite. O build da documentação, separado, escreve para fontes e folhas o
  mesmo endereço com hash que o console emite, para o site inteiro baixar cada
  peso uma vez.
- A landing e o HTML dos guias têm `no-cache`, posto pelo Worker: o HTML é o
  mesmo para todo visitante e não leva sessão. A regra fica no Worker porque,
  no `_headers`, a regra exata `/` rodou antes de `/*` no Worker publicado (ver
  a indexação, abaixo).
- Os estáticos de nome fixo (`theme.js`, `/fonts/*`, `/landing/*`, favicons,
  ícones e manifest) e o índice da busca (`/docs/search.json`, #1023) têm
  `no-cache`, porque são pedidos pelo nome: sem mudança, custam um 304.
- O resto fica com o `no-store` de `/*`, inclusive o HTML do painel. As páginas
  legais (#711) também, porque o Worker só põe `no-cache` na landing e nos
  guias; não há decisão própria sobre o cache delas, e a #1265 manteve a regra.

### Cabeçalhos de segurança

A camada de assets aplica `public/_headers` só a arquivo existente. O que o
Worker responde (proxy de autenticação, proxy da REST, fallback de endereço
ausente) ou repassa do backend sai por `withSecurityHeaders`, de
`apps/console/security-headers.ts`, nos dois Workers do console:
`Strict-Transport-Security: max-age=31536000`, `X-Content-Type-Options:
nosniff` e `Cross-Origin-Opener-Policy: same-origin`, sobrescrevendo o que o
backend mandar. O `/*` de `_headers` traz os mesmos valores, e
`apps/console/security-headers.test.ts` confere que não divergem. O HSTS
ainda não tem `includeSubDomains`: ele entra quando todo host da zona estiver
confirmado em HTTPS.

`/.well-known/security.txt` (`public/.well-known/security.txt`) aponta os
canais privados do [SECURITY.md](../../SECURITY.md) e vence em `Expires`;
renove a data antes dela, no máximo um ano à frente.

### CSP

A documentação roda sob a mesma CSP de `public/_headers`, sem `unsafe-inline`
para script ou estilo:

```text
script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'sha256-vGQdhYJbTuF+M8iCn1IZCHpdkiICocWHDq4qnQF4Rjw='
```

`'wasm-unsafe-eval'` deixa a página compilar WebAssembly. O único módulo é o
leitor do código de barras da consulta pelo DANFE, servido em `/assets/` do
próprio console ([IMPORTS.md](IMPORTS.md#consulta-pelo-danfe-296)). A diretiva
não libera `eval()` nem `new Function()`.

O `entry.server.tsx` espera todo o conteúdo e desliga o envio progressivo de
blocos grandes do React, que deixaria parte da página escondida até um script
inline a revelar; o build e a prova recusam qualquer fragmento adiado.

O React Router escreve scripts inline no HTML prerenderizado.
`apps/docs/scripts/build.mjs` move cada um para
`/docs/assets/inline/<hash>.js`, na mesma ordem, e troca os atributos `style`
por `data-fd-style` e uma folha `/docs/assets/inline-<hash>.css` sem camada,
que vence o Tailwind como o estilo inline venceria. Depois da hidratação, o
React aplica estilos pelo CSSOM, que a CSP permite. O único `<style>` restante
é o bloco fixo da área de rolagem do Radix; o hash dele está na política, e o
build falha se aparecer um bloco cujo hash não esteja lá. O travamento de
rolagem dos diálogos injetaria um `<style>` com conteúdo variável: o build
troca `react-style-singleton` por um módulo vazio e as mesmas regras ficam em
`app.css`. A política continua única no arquivo, o que o ajuste de
`connect-src` da instalação hospedada exige, e não libera o beacon do Web
Analytics da Cloudflare, cuja injeção está desligada na zona
([deploy-producao.md](../operacao/deploy-producao.md#web-analytics-da-cloudflare)).
A landing também não tem estilo inline, script inline nem travessão, e
`tests/publicSite.test.ts` recusa os três.

### Landing

A landing usa figuras isométricas no estilo iso-glow (MIT,
`LICENSES/iso-glow-MIT.txt`) e sai acesa no estado final, funcionando sem
JavaScript; `landing/client.ts` acrescenta as demos, as interações e, em
desktop com WebGPU, os shaders do pacote `shaders`, carregados sob demanda. O
plugin `apps/console/shaders-plugin.ts` reduz o registro do pacote aos efeitos
que `landing/shader-scenes.ts` cita e falha se a versão instalada não for a
revisada (#456). O shader não é pedido em celular, com economia de dados,
poucos recursos ou movimento reduzido. Só `landing.css` bloqueia a primeira
pintura; `landing-below.css` é ligada depois do hero (#575).

As figuras só animam `transform` e `opacity`, para o compositor rodar a
animação sem recalcular o estilo da página (#695, #884). Armadilhas
encontradas: um filtro num ancestral de uma parte animada devolve a animação à
main thread, então o brilho fica num grupo parado; `vector-effect:
non-scaling-stroke` recalcula o layout a cada quadro, e as partes que se movem
usam a variável `--hair`; uma propriedade herdada gravada na seção
recalcula o estilo de todas as peças (#751). As seções abaixo da dobra usam `content-visibility: auto` com altura
reservada perto da real, para a página não crescer na rolagem (#705). Toda
animação colapsa sob `prefers-reduced-motion`.

O plugin atende desenvolvimento e todos os builds do console, incluindo
instalação própria; a geração não acessa o backend, não lê segredos e não
publica nada.

```powershell
bun run contracts:check --base origin/main
bun run console:build
node scripts/console/prove-public-site.mjs
```

A prova lê os arquivos compilados, sem executar JavaScript, e confere em cada
página da landing e da documentação um `h1`, texto no `main`, ausência de
script inline, atributo `style` e travessão, links locais existentes e nenhum
chunk das telas de `apps/console/src/dev/`, que só existem no servidor de
desenvolvimento.

### Captura de NF-e no site (#427)

Em 26/10/2026 o mantenedor aprovou a formulação pública da captura: "captura
fiscal real por empresa, com ativação pelo dono e sem manifestação". A
landing vende dois serviços, a captura de NF-e e a emissão de NFS-e, e diz em
cada um o que a empresa recebe, do que precisa e o que fica de fora.

A landing e os guias dizem só o que está provado, em tom factual: a captura
real de NF-e existe por empresa, em produção, desde 22/10/2026 (empresa piloto,
sem nome de cliente); quem administra a empresa (os papéis que
`captureRelease.enable` aceita) a ativa no console, com o certificado A1 dela e
o aceite dos termos; a captura só lê a distribuição e não manifesta (a
[Ciência da Operação](CAPTURE.md#ciência-da-operação-590) é um pedido à parte,
indisponível enquanto `FNFE_MANIFEST_FISCAL` estiver desligada). Não há
linguagem de lançamento nem promessa de disponibilidade geral. A captura no
site segue a [ADR 0007](../adr/0007-captura-fiscal-no-site.md), e o guia segue
a decisão da #442: só o Proprietário aceita a perda de uma lacuna, com motivo.

O teste da landing exige que toda frase sobre captura
nomeie a empresa, que "produção" só apareça junto da captura ou da emissão e
que a página diga "sem manifestação"; recusa "disponibilidade geral",
"lançamento", manifestação automática e captura de outros modelos. O teste dos
guias recusa os textos retirados. Uma formulação nova muda este parágrafo, os
textos e o teste juntos.

Em 08/12/2026, depois da primeira NFS-e de produção (#6), o mantenedor
aprovou anunciar a emissão real: landing e guias dizem que a plataforma emite
NFS-e nacional na Sefin Nacional, por empresa que ativa a emissão real no
console, e que o sandbox simula o fisco ([ISSUANCE.md](ISSUANCE.md)). Os dois
testes recusam a emissão de NF-e, NFC-e ou CT-e, a emissão aberta a todos e a
emissão pelos sistemas próprios das prefeituras.

A landing só vende o que funciona na produção hospedada (#702, #708), por
decisão do mantenedor de 27/12/2026. A importação de XML roda só no sandbox
desse perfil, então aparece como limite, e não como produto, até a #1565. Acima
de 10 empresas, a venda é por orçamento, sem plano novo na tabela. Modelo previsto, conexão Stripe e instalação própria ficam nos
guias. Os planos são lidos de `PLATFORM_PLANS`, e cada um abre o cadastro com
ele escolhido ([BILLING.md](BILLING.md)). Os exemplos de código emitem no
sandbox. O exemplo de `x-fnfe-signature` sai de
`signWebhook`, e o teste o passa por `verifyWebhook`.

### Ajuda e condições de acesso (#519)

O mantenedor decidiu que o canal geral de ajuda é
`suporte@nfe.freecorps.com.br` ([email.md](../operacao/email.md)). A página
dona das condições de acesso e do pedido de ajuda é `/docs/ajuda`, fonte
`apps/docs/content/docs/ajuda.mdx`, no grupo Começar. Fora dela, os guias não
citam o endereço: ligam para `/docs/ajuda#planos` ou `/docs/ajuda#pedir-ajuda`.
O painel e o cartão Personalizado da landing usam o endereço de
`apps/console/src/lib/support.ts` (#760).

A página só repete condições registradas (ambientes, termos, planos) e liga
para os preços em `/#planos` sem repeti-los. A primeira resposta é "respondemos
assim que possível, sem prazo garantido", para todas as organizações: não há SLA
nem nível de suporte por plano, e a tabela de planos da landing não cita
suporte. Os limites técnicos ficam em `contrato#limites`.

O pedido de ajuda leva `code`, `requestId`, `Idempotency-Key` quando houver,
ids devolvidos, ambiente e horário, e pede para não enviar XML, certificado,
senhas, chaves de API, segredos de webhook nem dados fiscais. Privacidade
(`privacidade@`) e segurança (`seguranca@`, [SECURITY.md](../../SECURITY.md))
continuam com finalidade própria. O texto do painel em
`developer-quickstart.tsx` continua igual ao da tabela da primeira chamada,
porque o teste de paridade compara o texto sem os links.

### Visualizador de XML de NF-e (#423)

`/docs/visualizar-xml-nfe` atende quem procura um leitor de XML de NF-e e não
tem conta. O componente `<XmlViewer />` lê o arquivo no navegador, e
`apps/docs/app/lib/nfe-viewer.ts` extrai os campos que o parser da plataforma
entrega ao console, conferidos com `decimal` do `fiscal-core` e exibidos com os
helpers de `apps/console/src/lib/format.ts`.

O XML do visitante não sai do navegador: nenhuma requisição, gravação,
registro em log ou analytics. A única requisição do componente é o GET do XML
de exemplo. As mensagens de recusa citam só o nome da tag, nunca o conteúdo. O
leitor repete as recusas de leitura da importação e as checagens de forma do
parser; não valida XSD nem assinatura e não consulta o fisco, e a página diz
isso.

Os testes `visualizador de XML de NF-e` de `tests/publicSite.test.ts`
comparam o resultado com `parseNfeModel` e `normalizeNfe` nas fixtures de NF-e
e conferem que o código não tem rede (além do exemplo), armazenamento nem log.
O app dos guias resolve `@freecorps/fiscal-core` pelo código-fonte
(`apps/docs/vite.config.ts`), porque `ci:docs` não espera o `ci:packages`.

## Indexação e publicação

O site hospedado, `https://nfe.freecorps.com.br`, é indexável por decisão do
mantenedor de 09/12/2026 (#4). O `Deploy production` compila o console com
`PUBLIC_SITE_ORIGIN` igual ao endereço `frontend` aprovado do plano
(`hostedBuildEnvironment` em `scripts/lib/platform-release.mjs`), e uma origem
vinda do runner não chega ao build. O host da API,
`https://api.nfe.freecorps.com.br`, é servido pelo mesmo Worker: nele, um `GET`
ou `HEAD` da landing ou de um guia recebe 301 para o mesmo caminho em
`CONSOLE_ORIGIN` (`deploy/selfhost/worker.ts`), porque a cópia servida ali
aparecia no Search Console como cópia sem canônica. O que a camada de assets
ainda serve nesse host continua `noindex` por uma última regra no `_headers`
(`installationHeaders`). O console de validação nunca recebe origem, e uma
instalação própria só a recebe se o operador definir `PUBLIC_SITE_ORIGIN` no
build.

A raiz sai do `noindex` por uma regra absoluta, na origem pública
(`https://nfe.freecorps.com.br/` com `! X-Robots-Tag`). Com a regra exata `/`,
o Worker publicado manteve o `noindex` da raiz, e a regra `/index.html`
também não resolveu, porque a borda casa o caminho pedido. O teste confere o
texto do `_headers`; a prova de cada deploy é o `X-Robots-Tag` de `/` no
Worker publicado.

Por padrão o candidato conserva `noindex`, `robots.txt` bloqueado e ausência
de sitemap. Para preparar o artefato indexável, o responsável define
`PUBLIC_SITE_ORIGIN` como a origem HTTPS final, sem barra final, caminho,
query, fragmento ou credenciais. Exemplo de build, sem deploy:

```powershell
$env:PUBLIC_SITE_ORIGIN = 'https://fiscal.example'
bun run console:build
Remove-Item Env:PUBLIC_SITE_ORIGIN
```

O build imprime `public site origin:` com a origem usada, ou `none`, e
`dist/build.json` a registra em `publicSiteOrigin`. O Worker de validação
nunca recebe o site indexável: `validation:console:deploy` recusa
`PUBLIC_SITE_ORIGIN` definida, e `console.mjs publish` recusa um `dist` com
origem ou sem esse registro. Depois do exemplo acima, gere o console de novo
sem a variável antes de publicar a validação.

A origem gera canonical, sitemap e exceções de `X-Robots-Tag` só para páginas
públicas. As exceções não crescem com os guias, porque a Cloudflare aceita no
máximo 100 regras no `_headers` (#285): a raiz e `/docs/*` perdem o `noindex`,
e uma regra para `/docs/404` e uma por extensão que não é `.html` sob `/docs`
o devolvem. O build deriva as extensões dos arquivos da documentação e recusa
arquivo sem extensão em `docs/` e guia cujo endereço uma dessas regras
alcançaria. O fallback da SPA entrega o `console.html`, que não tem canonical
e traz o meta `noindex` mesmo no opt-in, além do header. Hospedagens
alternativas precisam preservar os headers e servir o `console.html` às rotas
do painel, como faz o servidor de instalação.

Os textos legais públicos (#711) são rotas do painel, mas não saem do
fallback: todo build grava, a partir do `console.html`, um HTML por endereço
(`termos.html`, `privacidade.html` e um por versão), com título, descrição e o
texto da versão no lugar de "Carregando o painel…". O texto vai no HTML porque
os scripts do painel ficam em `/assets/`, que o `robots.txt` não libera ao
robô. Do painel, ele libera só a folha `main-*.css`, com que essas páginas são
pintadas (#1265); o build para se essa folha faltar ou mudar de nome. A lista
vem de `apps/console/src/terms/legal-pages.ts`. No opt-in, só o endereço
estável, `/termos` e `/privacidade`, entra na busca; os endereços por versão
ficam `noindex` e fora do sitemap, para a busca não mostrar um texto
substituído como o vigente, e o `robots.txt` os libera para o robô ler esse
`noindex`, já que um endereço bloqueado e linkado ainda pode aparecer no
resultado (confirmado pelo mantenedor em 12/12/2026). Robots não é
autorização: dados continuam protegidos pelo backend.

A meta `robots` dos guias é escrita pelo plugin do console, não pelo app de
`apps/docs`. O Googlebot executa o JavaScript, e o React hidrata uma `<meta>`
pelo conteúdo: quando o `root.tsx` dos guias renderizava `noindex`, a
hidratação inseria essa meta ao lado da publicada, e o Search Console recusava
os guias (#420). O build recusa um guia que traga meta `robots` própria. A
prova de cada deploy, além do `X-Robots-Tag`, é a inspeção de um guia no
Search Console, ou a contagem das metas `robots` depois de carregar a página
num navegador. O build de instalação hospedada conserva essas exceções ao
ajustar a CSP.

No opt-in, cada página indexável ganha também a prévia de link (Open Graph e
`twitter:card`, com `public/landing/share-preview.png`, #421) e um bloco
schema.org; todo build recusa página pública sem título ou descrição. O bloco
`application/ld+json` é dado, não script: a CSP não precisa liberá-lo, e
`prove-public-site.mjs` aceita apenas esse tipo inline e confere que o JSON é
válido. O da landing anuncia as ofertas da tabela de planos, tiradas das mesmas
colunas (#1304; prova: `tests/publicSite.test.ts` › "anuncia os planos e ciclos
da tabela, com o mesmo preço, e só os que o Checkout vende"). O Sandbox fica de
fora: uma oferta de preço zero anunciaria como grátis o produto inteiro,
produção incluída.

Conferir no destino real redirects de HTML, headers, canonical, sitemap,
assets, acesso direto ao painel e recuperação de conta antes de liberar
indexação. A configuração não dispara deploy nem autoriza tag, npm ou anúncio.
O plano de publicação permanece em [release.md](../operacao/release.md).

## Promessas e evidências

A página inicial anuncia só capacidades demonstradas, com a cobertura desta
tabela (decisão do responsável em 18/10/2026, #85, que substitui a de
12/10/2026 de descrever o produto completo). Capacidade futura só aparece
marcada como "em construção" ou "previsto", sem números nem prazos. O teste em
`tests/publicSite.test.ts` recusa na landing renderizada as promessas
retiradas.

| Mensagem                                                                                                     | Evidência ou condição                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Importação NF-e 55, NFC-e 65, CT-e 57 e CT-e OS 67 sem certificado, XML → JSON, com itens na NF-e e na NFC-e | Importação, consulta e quickstart; NFC-e desde a #540 e CT-e desde a #560, provados só com XML sintético ([ACCEPTANCE.md](../v1.0/ACCEPTANCE.md)).                                               |
| SDK e receptor independente                                                                                  | Contrato e SDK no npm; o contrato embutido no pacote publicado pode ser mais antigo que o que a API serve.                                                                                       |
| Webhooks assinados com retentativas                                                                          | Entrega e negativos; envio depende da instalação, sem garantia de ordem ou efeito exatamente uma vez.                                                                                            |
| Emissão de NFS-e na Sefin Nacional                                                                           | Com validade fiscal só para a empresa que ativa a emissão real (ADR 0013); duas notas de teste em produção, autorizadas e canceladas: 08/12/2026 pelo console (#6) e 09/12/2026 pela API (#388). |
| Captura de NF-e por empresa, sem manifestação                                                                | Avanço real do NSU (#50) e primeira captura no site, de uma empresa piloto. Formulação aprovada em 26/10/2026.                                                                                   |
| Instalação própria                                                                                           | Ensaio Docker (#115); sem backup fora do host nem custódia (#51).                                                                                                                                |
| Licenças distintas                                                                                           | [Matriz vigente](../../LICENSING.md); #83 conserva bloqueios de distribuição.                                                                                                                    |
| Contas novas e mesmo endereço                                                                                | Corte concluído. Não há migração dos documentos descartados nem das sessões Clerk.                                                                                                               |

Anunciar a emissão de NFS-e com validade fiscal só por empresa que ativa a
emissão real, com o sandbox simulado ao lado. A emissão de NF-e aparece só nos
guias, e a linha que a cita traz "sandbox" ou "sem validade fiscal" (prova: `tests/publicSite.test.ts` › "os guias só citam a emissão de
NF-e como ensaio do sandbox"); a landing não a cita. Não anunciar emissão de
NFC-e, cálculo tributário, captura de NFS-e, importação de lotes NFS-e ABRASF
([IMPORTS.md](IMPORTS.md#lotes-nfs-e-abrasf-retirados)), importação de NFS-e
nacional ou outros leiautes municipais, MDF-e e outros modelos fora desses, XML
garantido, histórico ilimitado, SLA, toda a stack como FOSS, backup como
garantia ou tempo de integração medido por piloto externo. A conexão Stripe,
sem evento real do Stripe, aparece só como em construção. A captura de NF-e
segue a formulação da seção [Captura de NF-e no site](#captura-de-nf-e-no-site-427),
sem prometê-la a toda empresa. Exemplos são sintéticos e usam o sandbox.

O repositório `freecorps/freecorpsNFE` é público desde 03/11/2026, sem o
histórico anterior, e `@freecorps/sdk`, `@freecorps/fiscal-core`,
`@freecorps/fiscal-nfe` e `@freecorps/fiscal-nfse` estão no npm desde
01/11/2026. `@freecorps/contracts` continua privado e fora dos guias. O site
não serve `LICENSE`, `LICENSING.md`, `NOTICE` nem `CONTRIBUICOES.md`, só as
licenças das fontes e os avisos de terceiros gerados no build, e por isso a
página de licenças marca a condição. Quando um artefato for publicado pelo
próprio fluxo, repita sem autenticação a consulta e o comando dele e retire a
condição só desse artefato: publicar um pacote não libera os outros. A
[avaliação por artefato da #83](../licenses/DISTRIBUTION.md) conserva os
bloqueios sem evidência; um aceite isolado do SDK ou core não libera XSDs,
datasets, imagens ou o repositório integral.

## Anúncios de pesquisa (#426)

Plano da primeira campanha de pesquisa no Google Ads, aprovado pelo mantenedor
em 09/12/2026. A campanha só liga com a conversão medida
([#425](https://github.com/freecorps/freecorpsNFE/issues/425)) e o site
indexado ([#420](https://github.com/freecorps/freecorpsNFE/issues/420)).

A plataforma emite NFS-e, mas não emite NF-e modelo 55 com validade fiscal:
oferece integração por API, importação de XML e captura desse modelo, e no
sandbox só ensaia a emissão ([NFE-ISSUANCE.md](NFE-ISSUANCE.md)).
O nicho busca mais "emitir NF-e", e as sugestões automáticas do Google misturam
os dois produtos; por isso a campanha usa correspondência de frase, sem
palavras sugeridas aceitas sem revisão.

| Grupo              | Palavras (correspondência de frase)                | Destino                  |
| ------------------ | -------------------------------------------------- | ------------------------ |
| API de NFS-e       | "api nfs-e", "api nfs-e nacional"                  | `/docs/emitir-nfse`      |
| Integração por API | "api nfe", "api nota fiscal eletrônica", "sdk nfe" | `/docs/primeira-chamada` |
| Importação de XML  | "importar xml nfe", "leitor de xml nfe"            | `/`                      |
| Captura            | "baixar xml nfe pelo cnpj"                         | `/docs/captura-nfe`      |

Nos grupos de NF-e (Integração por API, Importação de XML e Captura),
cadastre cada termo isoladamente como palavra negativa de correspondência
ampla: "emitir", "emissão", "emissor" e "gerar", para bloquear essas buscas em
qualquer ordem, com ou sem hífen. Não aplique esses negativos ao grupo de
NFS-e, que oferece emissão.

Negativos da campanha: "emitir nf-e", "emissor de nf-e", "nota fiscal de
produto", "nfc-e", "gratuito", "grátis", "emissor gratuito", "sefaz login",
"nota fiscal paulista", "segunda via", "cpf", "consulta nfe", "consultar nota
fiscal", "cancelar nota", "danfe online", "mei", "microempreendedor",
"sebrae", "receita federal", "prefeitura" e os nomes de outros órgãos
públicos.

Decisões de 09/12/2026:

- **Público MEI fica fora.** O MEI tem o emissor gratuito do governo, o
  produto é integração por API para quem desenvolve software, e nenhuma nota
  doméstica saiu em produção ([ISSUANCE.md](ISSUANCE.md#o-que-não-está-provado)).
- **Emissão só com termos de API.** "emitir nfs-e" e "emissor nfs-e
  nacional" buscam a emissão doméstica da própria nota, o caminho sem prova
  em produção. Entram quando uma nota doméstica for autorizada em produção.
- **Volumes antes do orçamento.** Quem tem acesso à conta do Google Ads
  confere no Planejador de palavras-chave o volume mensal e a faixa de lance
  de cada palavra e registra aqui a faixa e a data da consulta. O orçamento
  sai disso.

Títulos e descrições seguem [Promessas e evidências](#promessas-e-evidências)
e a formulação da [captura](#captura-de-nf-e-no-site-427): nada de emissão de
NF-e ou NFC-e, cálculo tributário, SLA ou disponibilidade geral da captura. No
grupo de NFS-e, a descrição diz que a emissão real vale para a empresa que a
ativa, pela Sefin Nacional. Títulos de partida, até 30 caracteres:

- "API para importar NF-e", sem "API de NF-e", que sugere emissão
- "Importe XML de NF-e pela API"
- "SDK TypeScript e webhooks"
- "NFS-e pela Sefin Nacional", só no grupo de NFS-e

Palavra, negativo ou texto novo entra nesta seção antes de ir à campanha.

## Conversão dos anúncios (#425)

A conta criada a partir de um clique no Google Ads conta como uma conversão,
informada pelo servidor. A página não carrega a tag do Google: a CSP continua
com `script-src 'self'`, e nenhum cookie guarda o clique.

1. **Página de destino.** O anúncio chega com `?gclid=` na landing ou num
   guia. Esses endereços passam pelo Worker antes da camada de assets
   (`adLandingRoutes` em `apps/console/ad-click-links.ts`), que, com um
   `gclid` válido, acrescenta o parâmetro a cada link para `/signup` ou
   `/login` da página. No endereço da API, essas rotas não são reescritas. Nos
   guias, o `Link` do app (`apps/docs/app/root.tsx`) faz o mesmo nos links que
   o navegador monta depois.
2. **Console.** `/signup` e `/login` repassam o `gclid` entre si e o enviam em
   `?gclid=` no `sign-in/email`, fora do corpo do Better Auth. No cadastro,
   esse login é o que segue a verificação do código.
3. **Registro.** Num login bem-sucedido com `gclid`, `auth.ts` chama
   `adConversions.record` com a conta da resposta. O registro só acontece com
   `FNFE_AD_CONVERSIONS=enabled` (nunca no stack local) e para conta recém
   criada: o login do cadastro segue o código em minutos, e uma conta antiga
   que volta por um anúncio não é cadastro. É um por conta.
4. **Envio.** Uma action informa a conversão à
   [Data Manager API](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events)
   do Google, que o Google exige para integrações novas de conversão offline.
   O evento leva um `transactionId` fixo por conta (hash do id, nunca o id); o
   Google não conta outro evento com o mesmo `transactionId`, então repetir
   depois de um timeout não cria outra conversão. Cada tentativa agenda a
   seguinte antes de chamar o Google, para uma action que trava ou morre
   também ser repetida. Falha transitória repete com espera crescente até
   desistir; outra recusa encerra na hora com o motivo do Google. Sem as
   credenciais, com a chave desligada, com o perfil do deployment inválido ou
   depois de um restore, encerra sem chamar o Google: a recuperação roda antes
   de reaplicar as exclusões de conta. O log registra `adConversion.sent` ou
   `adConversion.refused` com o motivo, sem `gclid` nem conta.

Variáveis do deployment, todas fora do código e dos logs:

| Variável                            | Conteúdo                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `FNFE_AD_CONVERSIONS`               | `enabled` liga o registro; qualquer outro valor não guarda clique        |
| `GOOGLE_ADS_ACCOUNT_ID`             | Conta do Google Ads dona da ação de conversão, 10 dígitos                |
| `GOOGLE_ADS_LOGIN_ACCOUNT_ID`       | Conta pela qual o usuário OAuth acessa, se for gerente; opcional         |
| `GOOGLE_ADS_CONVERSION_ACTION_ID`   | Id numérico da ação de conversão do tipo `UPLOAD_CLICKS`                 |
| `GOOGLE_DATA_MANAGER_CLIENT_ID`     | Cliente OAuth do projeto Google Cloud com a Data Manager API ativa       |
| `GOOGLE_DATA_MANAGER_CLIENT_SECRET` | Segredo desse cliente                                                    |
| `GOOGLE_DATA_MANAGER_REFRESH_TOKEN` | Refresh token com o escopo `https://www.googleapis.com/auth/datamanager` |

A retenção está em
[RETENTION.md](RETENTION.md#inventário-conferido-no-código): o `gclid` sai
quando o Google responde, e a marca da conta, sem ele, sai 90 dias depois do
cadastro ou com a exclusão da conta.

Limites conhecidos: um visitante que sai da página de destino por outro link
perde o clique; um guia aberto por navegação interna depois do primeiro não
o repassa; a página de não encontrado dos guias sai sem a reescrita do Worker;
uma tentativa que já está chamando o Google quando a conta é excluída ainda
chega a ele, numa janela de segundos; só o `gclid` conta, sem `gbraid` e
`wbraid` (cliques de apps iOS); e o evento vai sem os campos de consentimento,
que o Google recomenda para tráfego do Espaço Econômico Europeu. O aceite da
ingestão não prova a atribuição: o resultado aparece depois, no painel do
Google Ads.

**Estado.** Implementado e desligado. Antes de ligar
`FNFE_AD_CONVERSIONS`, o mantenedor publica a nova versão da
[política de privacidade](../termos/README.md) com essa finalidade e cria a
ação de conversão e as credenciais
([#425](https://github.com/freecorps/freecorpsNFE/issues/425)). A prova é
local, com o Google simulado.
