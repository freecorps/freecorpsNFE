# Site e documentação do candidato

A landing em `/` e a documentação em `/docs/` são HTML estático gerado no build
do console. O painel continua em `/console`, `/app` e nas rotas de conta
existentes. São duas páginas HTML do mesmo build, cada uma com o seu módulo
de entrada: `index.html` (`src/entry.ts`) traz a landing e só responde a `/`;
`console.html` (`src/console-entry.ts`) é o HTML curto do painel, que carrega
React, autenticação e Convex. O visitante da landing não baixa código nem
fontes do console, e, desde a #165, o painel também não baixa a marcação da
landing nem `landing.css`; o shader só carrega em `/`. A leitura da landing e da documentação não exige sessão nem
JavaScript.

## Fontes e construção

O aviso específico de dados cadastrais está em `/docs/privacidade-cnpj`,
fonte `apps/docs/content/docs/privacidade-cnpj.mdx`. É acessível sem login,
consta da navegação de documentos e do rodapé da landing. Informa consulta
via OpenCNPJ, papéis, campos, retenção e canal de direitos; não substitui a
revisão geral de D06. A publicação acompanha o deploy normal do console.

A landing é escrita como componentes React em `apps/console/src/site/landing/`.
Como o console é uma SPA sem SSR, `render.tsx` transforma esses componentes em
HTML estático com `renderToStaticMarkup`, e o plugin em
`apps/console/site-plugin.ts` injeta o resultado em `index.html`. A landing não
é hidratada.

O login fica a um toque em qualquer largura (#452): no cabeçalho da landing,
"Entrar" fica ao lado de "Criar conta" também no telefone (abaixo de 440 px a
marca perde a palavra "fiscal" para os dois e o menu caberem, e abaixo de
360 px fica só o símbolo); o rodapé repete
"Entrar"; nos guias, o botão da barra do topo dá lugar, abaixo de 1024 px, a
um item "Entrar" no menu lateral
(antes e depois).

O cabeçalho leva a Demonstração, Cobertura, Desenvolvedores, Planos (a seção
de preços, #757) e Docs. Abaixo de 960 px, esses links vão para um menu
`details`/`summary`, que abre sem JavaScript; o script da landing só o fecha
depois de um link, no Escape ou num toque fora (#705). No telefone, os links do
rodapé têm 44 px de altura.

"Criar conta", "Experimentar com dados fictícios" e "Começar pelo painel" levam a
`/signup?redirect=%2Fconsole%3Ftarefa%3Dimportar` (#510), montado por
`taskEntryHref` em `apps/console/src/console-task.ts`: depois do cadastro e da
verificação (ou direto, com a sessão aberta), o console abre o Início com a
tarefa "Importar XML". "Começar pela API" leva a `taskEntryHref("integrar")`,
que abre o Início em "Integrar meu sistema" (#33). "Criar conta e escolher o
plano", da seção de preços, leva a `destinationEntryHref("plano")`
(`/signup?redirect=%2Fconsole%3Fdestino%3Dplano`, #758), que termina o
cadastro em Uso e plano da organização. O próprio cadastro oferece os planos:
o pago escolhido abre a etapa de contratação, com o caminho para o Stripe, logo
depois da criação da primeira organização. O endereço de entrada de cada tarefa
(`importar`, `emitir`, `capturar`, `integrar`) e de cada destino (`plano`) é
permanente depois de publicado e usa só o `?redirect=` que o login já tinha; nunca leva id de
organização ou empresa. `scripts/console/prove-public-site.mjs` aceita as telas do
console também com consulta.

A documentação é um app próprio, `apps/docs`, feito com Fumadocs sobre React
Router 8 em modo framework, com `ssr: false` e prerender de todas as páginas.
A escolha segue o que o Fumadocs suporta no Vite: React Router gera arquivos
estáticos sem servidor, usa o mesmo Vite+ do repositório e mantém as URLs
`/docs/<página>` sem basename. O conteúdo fica em MDX, em
`apps/docs/content/docs/`, com a ordem da navegação em `meta.json`. A
referência da API é gerada de `docs/v1.0/openapi.json` por `fumadocs-openapi`,
uma página por operação em `/docs/api/<operationId>`, sem playground. Cada
página recebe só o trecho do OpenAPI que a operação usa. Título e item da
navegação são o resumo (`summary`) da operação no contrato, em português, com
"Operação: `operationId`" sob o título; operação sem resumo falha o
`contracts:generate` e o build (#661).
O corpo mostra a descrição da operação no contrato e o escopo da chave; a
descrição da página (busca e prévia de link) é a primeira frase dessa
descrição, distinta em cada operação (#706). A coluna de exemplo
(`app/components/api-page.tsx`) troca a da biblioteca: seletores nativos com
nome para leitor de tela, rótulos em português e o código colorido por
`app/lib/example-highlight.ts`, um tokenizador de curl, fetch e JSON que roda
igual no prerender e no navegador, sem baixar o Shiki (cerca de 65 KB
comprimidos em sete requisições). Os guias seguem com Shiki no build. O
interruptor "Schema" do cartão de resposta saiu, porque o schema já está no
corpo da página, e a linguagem escolhida vale para as páginas seguintes da
mesma visita, não mais entre visitas.
O chunk da referência leva só o que a página roda (#715): o
`fumadocs-openapi` importa no topo dos módulos o pipeline remark, o
playground, o diálogo de callbacks e o Select e o Menu do Base UI, e o plugin
`freecorps-openapi-substitutes` de `apps/docs/vite.config.ts` troca esses
imports, no prerender e no navegador, por `app/lib/openapi-unused.ts` (stubs
que falham com o nome do que foi chamado) e por elementos nativos
(`app/components/native-controls.tsx`): um `<select>` para a variante de um
tipo união e um botão com popover para o "…" das migalhas do schema. As
descrições do contrato saem de
`app/components/description-markdown.tsx`, que gera o mesmo HTML do remark
para parágrafos e `código`; o build recusa descrição do contrato com outra
marcação (link, ênfase, lista, entidade), operação com callbacks e operação
com mais de uma forma de autenticação, e uma regra
de troca que deixa de casar, depois de atualizar a biblioteca, também falha o
build. O chunk caiu de 146 KB para 57 KB comprimidos.
A interface da referência é um chunk à parte, que as páginas de guia não
baixam; numa página de referência aberta direto, o módulo da rota espera esse
chunk antes de hidratar, para o React não trocar a página pré-renderizada por
um vazio no meio da carga. A busca é estática:
o build grava `/docs/search.json` e o navegador busca localmente, sem servidor.
Cada página da referência entra no índice também com o `operationId` e a rota
(`app/lib/search-index.ts`): `listDocuments` ou `POST /v1/issuances` levam à
página da operação (#707).

O fim de cada página mostra a data do último commit que mudou o guia, no fuso
de Brasília (`app/lib/updated.server.ts`, lida do Git no build; fora de um
checkout Git ou num clone raso a data some), e os links para a página anterior e a próxima do
menu, num `<nav>` com nome e `rel="prev"` e `rel="next"`
(`app/components/page-nav.tsx`). As páginas da referência têm só os links.

Os guias seguem cinco grupos na navegação: Começar (visão geral, primeira
chamada, conceitos, ajuda e condições de acesso), Guias (importação pelo
painel, consulta pelo DANFE, visualizador de XML de NF-e, importação pela
API, webhooks, emissão NFS-e, captura), Referência (contrato, referência da
API, SDK, agentes de IA), Termos
fiscais (chave de acesso, DANFE, XML da NF-e modelo 55, diferença entre NF-e e
NFS-e, cronograma da Reforma Tributária) e Produto (instalação, licenças, privacidade da consulta CNPJ).
A página inicial começa pela escolha da tarefa
(#515): importar XML pelo painel, integrar pela API, capturar NF-e ou
emitir NFS-e, com os ambientes separados; a tabela de
cobertura e as regras da API vêm depois. `importar-pelo-painel` é o guia de
quem opera sem chave: pré-requisitos, rótulos reais da tela, resultado
esperado, onde a nota e o original ficam e como recuperar (recusa,
interrupção, duplicidade, cancelamento), sem ensinar reserva e ticket como
tarefa manual; `importar-xml`, "Importar XML pela API", mantém a rota e
descreve o protocolo. Os links de criar conta dos guias usam o endereço de
entrada da tarefa (`taskEntryHref`): `importar` na página inicial e no guia
do painel, `integrar` na primeira chamada; `scripts/console/prove-public-site.mjs`
recusa outra query string nos links para o console. Cada regra tem uma página
dona: limites gerais e erros em `contrato`, assinatura e entrega em
`webhooks`, disponibilidade do XML em `importar-xml`. Rótulos do painel
(botões, abas, menus) entram como `<Ui>Rótulo</Ui>`, desenhados como as
pílulas do próprio painel.

Os termos fiscais (#424) atendem quem pesquisa o conceito antes de procurar
uma ferramenta. Cada página é uma explicação, não um tutorial: definição,
exemplo com a nota sintética de `/examples/nfe-demonstracao.xml` (a mesma
chave, com dígito válido), onde o termo aparece na plataforma e o link de
criar conta com a tarefa `importar`, além de um guia do produto. Elas entram
no sitemap e na indexação como os demais guias. O teste `explica os termos
pesquisados com exemplo fictício e caminho para o produto` de
`tests/publicSite.test.ts` confere o grupo, título, descrição, os links e que
toda chave mostrada é a do XML de exemplo; as regras de cópia dos guias
(travessão, emissão de NF-e, captura) valem para elas.

Os guias também saem em Markdown para agentes de IA: `/docs/llms.txt`
(índice), `/docs/llms-full.txt` (todos os guias) e `/docs/<página>.md`.
Cada operação da referência sai em `/docs/api/<operationId>.md`, escrito por
`app/lib/api-markdown.ts` do mesmo documento por operação que a página HTML
usa: rota, autenticação, parâmetros, corpo, respostas com cabeçalhos e
exemplos, e uma seção por schema citado. O `llms.txt` lista as operações sob
a referência, e o build falha se uma operação do contrato fica sem `.md`.
`includeProcessedMarkdown` do fumadocs-mdx guarda o Markdown de cada página
com os elementos de `markdownElements` (`app/lib/source.ts`) como marcadores,
e `app/lib/markdown.server.ts` os escreve a partir das props, com as tabelas
do contrato lidas do mesmo OpenAPI das páginas HTML. Um elemento novo nos
guias entra nessa lista e ganha um renderizador; elemento listado sem
renderizador falha o build. Links entre guias, e deles para uma operação,
apontam para o `.md`. O
React Router não tem rota para `<slug>.md`, então o build prerenderiza
`/docs/markdown.json` e `apps/docs/scripts/build.mjs` o separa em arquivos.

`apps/docs/scripts/build.mjs` roda o build do React Router e prepara a saída
para o console: `docs/<página>/index.html` vira `docs/<página>.html`, o mesmo
formato que o Worker e o servidor da instalação própria já resolvem para
`/docs/<página>`. Endereços antigos com `.html` continuam respondendo. O script
termina gravando em `apps/docs/dist/files.json` a lista do que produziu.
Antes do build, ele recusa travessão nos guias MDX, nos textos de
`apps/docs/app` e em `docs/v1.0/openapi.json`, indicando arquivo, linha e
coluna. Na saída, confere páginas, dados e índice de busca, sem regravar o
JavaScript das dependências, que traz esses caracteres como dados.

O build da documentação é a tarefa `ci:docs` do `vite.config.ts` da raiz, uma
etapa própria antes do console. O Vite Task registra o que ela lê, inclusive o
MDX, o OpenAPI de `docs/v1.0` e a CSP de `public/_headers`, e reaproveita a
saída enquanto nada disso muda. `bun run build`, `bun run console:build`,
`ci:console`, o deploy de validação e o build da instalação própria executam
`ci:docs` antes do build do console; uma falha da documentação para ali, sem
compilar nem publicar o console. O plugin do console não compila a
documentação: no início de todo `vite build` ele confere `files.json` e recusa
o build sem ele, e no fim copia para a raiz da saída só os arquivos listados
(`docs/**` e `docs.data`, lido na navegação para `/docs`). Restaurar a saída
do cache não apaga sobras de outro build em `apps/docs/dist`, e a lista as
deixa de fora. A origem pública (`PUBLIC_SITE_ORIGIN`) só entra nessa
composição, e `ci:console` a inclui na chave do cache.

Para editar, `vp run docs:dev` abre o servidor do Fumadocs em
`http://localhost:5180/docs` com recarga a cada mudança no MDX. `vp run
docs:build` gera `apps/docs/dist`, que o servidor de desenvolvimento do
console também serve em `/docs`.

Os guias citam operações reais. `apps/docs/app/lib/contract.server.ts` importa
`docs/v1.0/openapi.json`, gerado de `packages/contracts/src/external.ts`, e os
componentes MDX de `app/components/contract.tsx` desenham a partir dele a
tabela REST, com o limite de página de cada rota, os ambientes, os códigos de
erro, os eventos de webhook, a tolerância da assinatura e a versão do contrato.
`<Op id="..." />` escreve método e caminho de uma operação pelo `operationId`.
Uma página que usa esses componentes declara `contract: true` no frontmatter;
só ela recebe os dados, no loader executado durante o build. Operação citada
que deixe de existir, ou componente sem a declaração, falha a renderização, e o
`entry.server.tsx` do app transforma qualquer erro de renderização em falha do
build. O mapa de erros tem tipo derivado de `publicErrorStatus`: código novo ou
status alterado falha a checagem de tipos até a descrição pública ser revista.
A importação de `external.ts` é só de tipo, para o schema zod não entrar no
build da documentação; o sufixo `.server` mantém o OpenAPI fora do bundle do
navegador. Os downloads vêm do gerador existente de contratos e exemplos. Não
copie o diretório interno de documentação inteiro para o site.

O tema da documentação é o da landing: fundo noturno com neutros esverdeados,
um único acento (fósforo), pílulas nos controles, painéis de 16px e blocos de
código de 12px. Desde a #707 a documentação segue o tema do sistema, com a
paleta clara do painel, e o leitor escolhe Claro, Escuro ou Sistema no topo
(no menu lateral do celular). A escolha usa a chave `fnfe:console-theme` do
painel: vale nos dois lugares. Cada token de `app.css` é
`light-dark(claro, escuro)`, então a página segue `prefers-color-scheme` mesmo
sem JavaScript; as classes `light` e `dark` que o `next-themes` põe no `<html>`
antes da primeira pintura fixam a escolha, e a cor da barra do navegador
(`theme-color`) acompanha a escolha explícita. O fósforo como texto ou linha fina
usa `--accent`, mais escuro no claro, para manter o contraste. A landing
continua só escura ([DESIGN.md](../../DESIGN.md#cor)). Os tokens de
`landing/landing.css` estão mapeados nas
variáveis `--color-fd-*` do Fumadocs em `apps/docs/app/app.css`, com Geist e
Geist Mono declaradas em `apps/console/src/ui/fonts.css`, as mesmas da landing
e do painel; os arquivos ficam em `apps/console/public/fonts/` (licença OFL ao
lado) e o build os serve com hash em `/assets/`. O `<head>` de cada página pede
os pesos 400, 500 e 600 da Geist com `preload`, junto da folha de estilo: sem
isso, num celular lento a fonte chegava depois da primeira pintura e o texto
pulava ao trocar de fonte (CLS de 0,2 em `/docs/primeira-chamada` a 375 px,
0,02 depois; #707). O
realce de código usa um tema Shiki próprio (`app/lib/code-theme.ts`) que troca
as cores inline por classes. O texto corrido fica um tom abaixo do texto
principal, para que títulos, negrito e links se destaquem; código inline usa o
verde do tema de código; os passos (`<Steps>`) têm marcadores numerados em
fósforo mono. A figura da página inicial da documentação é a
`intake` da landing, sem animação; o CSS dela vem de `landing.css` e de
`figures/intake.css` no build, sem cópia.

### Endereços ausentes, favicon e cache

Os Workers do console (`deploy/selfhost/worker.ts`, publicado por
`releaseWorker` e `issuanceReleaseWorker`, e `apps/console/worker.ts`, da
validação) servem os assets com `not_found_handling: "none"`. Arquivo
existente sai da camada de assets com os headers de `public/_headers`; um
endereço sem arquivo chega ao Worker, e `apps/console/asset-fallback.ts`
decide a resposta:

- navegação (GET ou HEAD, `Accept` que admite HTML, o que inclui `*/*` e
  ausência do header, e último segmento sem extensão ou terminado em
  `.html`) sob `/docs` recebe `/docs/404`, a página de não encontrado da
  documentação, com status 404 e link para `/docs/`;
- outra navegação recebe o `console.html` (lido em `/console`) com status
  200, e o roteador do console resolve a rota: acesso direto e recarga
  continuam funcionando. O Worker grava `X-Robots-Tag: noindex` nessa
  resposta, além do `noindex` que a regra `/*` já dá a `/console`;
- o resto (script, folha, imagem, `.data`, `/favicon.ico` ou pedido de JSON)
  recebe 404 em texto curto, com `Cache-Control: no-store`, sem o HTML da
  landing e sem o cache imutável de `/assets/*`.

Antes, o fallback `single-page-application` da Cloudflare devolvia a landing
com 200 para qualquer endereço ausente, inclusive um chunk em `/assets/` com
cache de um ano (#453). Cada navegação para uma rota do painel agora passa
pelo Worker, que faz duas leituras internas da camada de assets.

`/docs/404` é a rota `docs/404` do app da documentação (`not-found.tsx`),
prerenderizada em `docs/404.html`. O build retira dela os scripts: hidratada
em outro endereço, a rota de guia do React Router tentaria carregar dados que
não existem. Fica só o script do `next-themes`, que aplica o tema escolhido
antes da pintura. Saem também os botões do layout (busca, menu do celular e
escolha de tema), que sem JavaScript não fariam nada. A página é HTML estático com os estilos e a
navegação em links, fica fora do sitemap, mantém `X-Robots-Tag: noindex`, e
a prova do site confere o link de volta e a ausência de módulo e botão.
Como `docs/404.html` é um arquivo, o próprio `/docs/404` está em
`run_worker_first` (coberto por `/docs/*` desde a #425), e o Worker responde a
ele também com 404.
Capturas em evidence/453.

O ícone usa o símbolo angular da Freecorps em fósforo sobre fundo noite,
conforme [DESIGN.md](../../DESIGN.md#ícone-de-aba). O `index.html` e o
`console.html` do console e o layout da documentação declaram os mesmos arquivos por `<link rel="icon">`:
`public/favicon.png`, de 48 × 48 pixels, e `public/favicon.ico`, com versões
de 16, 32 e 48 pixels. A landing, o console e os guias recebem esses arquivos
da raiz do mesmo site.

Para a tela inicial do celular (#633), o `index.html`, o `console.html` e o
layout da documentação declaram também `apple-touch-icon.png` (180 × 180),
`manifest.webmanifest`, com os ícones de 192 e 512 pixels em `public/icons/`,
e `apple-mobile-web-app-title`, que dá ao iOS o mesmo nome curto do manifest
em vez do `<title>` da página
([DESIGN.md](../../DESIGN.md#ícone-de-aba)). O manifest abre `/app` com
`display: browser`: o atalho abre o painel no navegador, com barra de endereço,
voltar e os redirecionamentos de pagamento e de download como numa aba comum;
o modo `standalone` pediria tratar as áreas seguras da tela antes. A CSP libera
`manifest-src 'self'`, sem a qual o `default-src 'none'` recusaria o manifest.

Cache (#574), por tipo de arquivo:

- `/assets/*` (console) e `/docs/assets/*` (documentação) têm
  `public, max-age=31536000, immutable`. Em `/assets/` ficam também as folhas da
  landing (`landing-<hash>.css` e `landing-below-<hash>.css`) e as cópias com hash das fontes
  (`geist-*-<hash>.woff2`) e do poster do hero (`hero-field-<hash>.png`):
  `apps/console/site-assets.ts` deriva o hash só dos bytes, e o build da
  documentação, separado, escreve o mesmo endereço que o console emite. Uma
  declaração só, `apps/console/src/ui/fonts.css`, serve à landing, aos guias e
  ao painel, que baixam cada peso uma vez para o site todo. O build do console
  para se um guia citar em `/assets/` um arquivo que ele não emite.
- A landing (`/`) e as páginas HTML dos guias têm `no-cache`, posto pelo Worker
  (`asset-fallback.ts`): o HTML é o mesmo para todo visitante e não leva
  sessão, então a visita repetida custa um 304 pelo ETag e uma versão nova
  aparece na visita seguinte. A regra fica no Worker porque, no `_headers`, a
  regra exata `/` rodou antes de `/*` no Worker publicado (ver a indexação,
  abaixo).
- Os estáticos de nome fixo, `theme.js`, `/fonts/*`, `/landing/*`,
  `favicon.png`, `favicon.ico`, `apple-touch-icon.png`, `manifest.webmanifest`
  e `/icons/*`, têm `no-cache`, que revalida pelo ETag a cada
  uso. `theme.js` é o script clássico do `console.html` (a landing não o
  carrega), `/fonts/` guarda as licenças ao lado das fontes, `/landing/` a
  imagem de prévia que os links pedem pelo nome, e os favicons, os ícones da
  tela inicial e o manifest são pedidos pelo nome.
- O resto fica com o `no-store` da regra `/*`, inclusive o HTML do painel
  (`console.html`, também a resposta das rotas internas), `docs.data` e os
  `.data` das páginas, `search.json`, `llms*.txt`, os `.md`, `robots.txt` e os
  exemplos para baixar.

Medição no `wrangler dev` sobre o build publicado, no Chromium, antes e depois
da #574: a segunda visita à landing passou de 9 requisições à rede (HTML
inteiro, 72 KB, e 8 revalidações) para 2 (o HTML em 304 e o favicon), e ir da
landing ao painel ou aos guias deixou de baixar as 4 fontes de novo. O
Chromium já restaurava a landing do bfcache com `no-store`; o efeito em outros
navegadores não foi medido. Todo nome
em `/docs/assets` traz o hash do conteúdo: os do Vite, os scripts
`inline/<hash>.js` e a folha `inline-<hash>.css` do build da documentação.
`apps/docs/scripts/build.mjs` recusa um arquivo ali sem hash, que ficaria
imutável com conteúdo mutável. Um arquivo ausente nesses diretórios nunca
recebe o cache longo, porque a resposta vem do Worker.

`wrangler dev` sobre o build real e a configuração gerada por `releaseWorker`
reproduz esse roteamento sem publicar; o teste
`scripts/console/asset-fallback.test.ts` cobre as decisões do Worker, a configuração
dos Workers e as regras de cache de `_headers`. O servidor da instalação
própria (`scripts/lib/selfhost-server.mjs`) e o servidor de desenvolvimento
do console usam a mesma regra (`apps/console/page-request.mjs`) e também
respondem `docs/404.html` com status 404 para uma página ausente sob `/docs`,
inclusive com `.html`; sem esse arquivo, o 404 é curto.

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

O React Router escreve scripts inline no HTML prerenderizado (contexto,
dados do loader, restauração de rolagem e o módulo de entrada).
`apps/docs/scripts/build.mjs` move cada um para
`/docs/assets/inline/<hash>.js`, na mesma ordem, e troca os atributos `style`
do HTML por `data-fd-style` e uma folha `/docs/assets/inline-<hash>.css` sem
camada, que vence o Tailwind como o estilo inline venceria. Depois da
hidratação, o React aplica estilos pelo CSSOM, que a CSP permite. O único
`<style>` restante é o bloco fixo da área de rolagem do Radix; o hash dele
está na política, e o build falha se aparecer um bloco cujo hash não esteja
lá. O travamento de rolagem dos diálogos injetaria
um `<style>` com conteúdo variável: o build troca `react-style-singleton` por
um módulo vazio e as mesmas regras ficam em `app.css`. O `connect-src 'self'`
cobre o índice de busca. A política continua única no arquivo, o que o ajuste
de `connect-src` da instalação hospedada exige. A política não libera o beacon
do Web Analytics da Cloudflare, cuja injeção está desligada na zona
([deploy-producao.md](../operacao/deploy-producao.md#web-analytics-da-cloudflare)).

A página inicial segue a primeira tarefa (#33, decisão do mantenedor de
reorganizar sem capturas de antes e depois): o resultado disponível em
linguagem comum, sem contrato de API; uma demonstração curta em três passos,
com os rótulos do console, dados fictícios e sem certificado, e o XML de
exemplo para baixar; como funciona; cobertura com o que cada caminho pede e o
estado ao lado de cada capacidade (disponível, simulada, prevista, só
consulta), incluindo que a captura depende de um plano ativo, escolhido no
painel em Uso e plano, e que parte das NF-e capturadas chega só como resumo,
com a captura e a emissão ligadas aos guias `/docs/captura-nfe` e
`/docs/emitir-nfse`; e os
dois caminhos de começar, painel ou API. Stripe, Reforma Tributária e
instalação própria ficam depois, num grupo "Em construção e outros caminhos"
(`#em-construcao`) em escala menor, com as ilustrações preservadas e acesso
pela cobertura e pelo rodapé. A reorganização não mediu conversão. A seção
da Reforma Tributária é o resumo do guia `/docs/reforma-tributaria` (#422),
página indexável com o cronograma ano a ano, quanto resta de ICMS e ISS, o
que a plataforma faz com os campos da reforma e as fontes legais (EC 132/2023,
LC 214/2025, Ato Conjunto RFB/CGIBS nº 4/2026); nem a seção nem o guia
prometem cálculo de IBS, CBS, ICMS ou ISS.

A página inicial anuncia só capacidades demonstradas, com a cobertura aceita
da [tabela de promessas](#promessas-e-evidências) (decisão do responsável em
18/10/2026, #85). Capacidade futura só aparece marcada como "em construção" ou
"previsto", sem números nem prazos. Essa decisão substitui a de 12/10/2026,
pela qual a página descrevia o produto completo, incluindo capacidades ainda em
construção; a versão das PRs #236 e #237 seguia a decisão anterior. O teste em
`tests/publicSite.test.ts` recusa na landing renderizada as promessas
retiradas: o MDF-e fora da célula marcada como prevista ou de uma frase que o
diz previsto, contagens de
cobertura nacional, nota autorizada, ambiente `production` e emissão nos
exemplos, captura anunciada a todos, backup e SLA, entre outras.

### Captura fiscal no site (#427)

Em 26/10/2026 o mantenedor aprovou a formulação pública da captura: "captura
fiscal real por empresa, com ativação pelo dono e sem manifestação". Na
landing, a lista "Na nuvem da Freecorps" diz "Captura de NF-e em produção para
a empresa que a ativa" e, desde 08/12/2026, "Emissão de NFS-e em produção
para a empresa que a ativa".

A landing e os guias dizem só o que está provado, em tom factual: a captura
fiscal real de NF-e existe por empresa, em produção; quem administra a empresa
(Proprietário ou Administrador, os papéis que `captureRelease.enable` aceita)
a ativa no console, com o certificado A1 dela e o aceite dos termos; a
plataforma só lê a distribuição e não manifesta; a primeira captura real no
site foi de uma empresa piloto, em 22/10/2026
(evidência), sem nome de cliente.
Não há linguagem de lançamento nem promessa de disponibilidade geral, preço ou
plano. A captura no site segue a [ADR 0007](../adr/0007-captura-fiscal-no-site.md).
O guia da captura segue a decisão de 26/10/2026 da #442: só o Proprietário
aceita a perda de uma lacuna, com motivo, também na captura de integração.

O teste da landing exige os dois itens aprovados, que toda frase que fala de
captura nomeie a empresa, que "produção" só apareça junto da captura, que a
página diga "sem manifestação" e cite a empresa piloto, e recusa "disponível
para todas as empresas", "disponibilidade geral", "lançamento", manifestação
automática e captura de outros modelos. O teste dos guias recusa os textos
retirados ("ainda não capturou", "transporte fiscal desligado", a captura "Em
construção" na tabela da página inicial, a lacuna "em decisão") e confere que
`/docs/captura-nfe` cobre os códigos que a captura em produção mostra e a
decisão do Proprietário sobre a perda. Uma formulação nova muda este
parágrafo, os textos e o teste juntos.

Em 08/12/2026, depois da primeira NFS-e de produção (#6), o mantenedor
aprovou anunciar a emissão real: landing e guias dizem que a plataforma emite
NFS-e nacional na Sefin Nacional, por empresa que ativa a emissão real no
console, e que o sandbox simula o fisco ([ISSUANCE.md](ISSUANCE.md)). A
landing cita as duas notas de teste de produção, a de 08/12/2026, pedida pelo
painel, e a de 09/12/2026, pela API ([ACCEPTANCE.md](../v1.0/ACCEPTANCE.md)). Os
dois testes recusam a emissão de NF-e, NFC-e ou CT-e, a emissão aberta a
todos, a emissão pelos sistemas próprios das prefeituras e as frases antigas
de emissão só no sandbox ou desligada.

Em 11/12/2026 (#702) a landing passou a seguir o que vale na produção: a
importação de NF-e 55, NFC-e 65, CT-e 57 e CT-e OS 67 ([IMPORTS.md](IMPORTS.md)),
com o MDF-e como único modelo previsto; a contratação dos planos pelo painel,
em Uso e plano, com o catálogo e o anual ligados desde 09/12/2026
([BILLING.md](BILLING.md)) e uma chamada para criar a conta; no Gratuito, a
importação conta no sandbox e a produção, pelas 100 notas novas do mês
([USAGE.md](USAGE.md#cota-de-notas-do-essencial)); e o exemplo de
`x-fnfe-signature` no formato de `signWebhook`, que o teste passa por
`verifyWebhook`. A página usa "painel", como os guias, explica o sandbox na
primeira ocorrência e descreve as quatro estações sem identificadores de
código, que ficam na seção de desenvolvedores.

Em 11/12/2026 (#708) a seção de preços passou a mostrar Essencial (R$ 50 por
mês), Intermediário e Grande, lidos de `PLATFORM_PLANS`; o Sandbox, o antigo
Gratuito, deixou de ser coluna e aparece no texto da seção como o teste sem
custo e sem cartão, que não inclui a Produção. A frase da #702 sobre o
Gratuito, acima, descreve o que valia até então. Desde a #720, a coluna do
Essencial mostra também o anual, "ou R$ 500 por ano", como as outras
([BILLING.md](BILLING.md#plano-anual)).

A página tem tema escuro único e figuras isométricas no estilo iso-glow (MIT, `LICENSES/iso-glow-MIT.txt`),
uma por módulo em `landing/figures/`, cada uma com o próprio CSS e, quando
reage a clique ou hover, um `.client.ts`. O plugin monta duas folhas (#575),
servidas em `/<nome>.css` no `vp dev` e em `/assets/<nome>-<hash>.css` no build.
`landing.css`, a única que bloqueia a primeira pintura, junta `src/ui/fonts.css`,
`landing/landing.css` (tokens, cabeçalho, vocabulário das figuras e hero) e
`landing/figures/plant.css`, a figura do hero. `landing-below.css` junta
`landing/below.css`, `landing/sections/*.css` e as demais figuras; o HTML a liga
logo depois do hero, então o Chrome pinta o hero sem esperá-la e segura só o
que vem depois do link (medido no Chrome; Firefox e Safari não foram medidos). O `index.html` pré-carrega o poster do hero e a Geist
400 e 600, e o build troca esses endereços pelas cópias com hash que a folha
cita. O HTML
sai aceso no estado final e funciona sem JavaScript. `landing/client.ts`
acrescenta as demos, as interações das figuras e, em desktop com WebGPU, os
shaders do pacote `shaders`, carregados sob demanda, sem telemetria e em meia
resolução. As cenas ficam em `landing/shader-scenes.ts`; o plugin
`apps/console/shaders-plugin.ts` reduz o registro interno do pacote aos efeitos
que elas citam, no build e no `vp dev`, e falha se a versão instalada não for a
revisada (#456, medições em `docs/v1.0/evidence/456/`). O módulo não é pedido
em celular, com economia de dados, poucos recursos ou movimento reduzido.
Cada cena nasce quando o canvas chega a uma tela de distância e só roda
enquanto está na tela com a aba visível; fora disso guarda o último quadro
(#608). Os `.client.ts` das figuras vão dentro do script da landing, sem um
pedido por figura. O pipeline fixado anda por animações de rolagem que só
mexem em `transform`, `opacity` e `filter`, rodadas pelo compositor sem
recalcular o estilo da página a cada quadro; o brilho, a borda acesa e os
números apagados são camadas que aparecem por opacidade. As figuras do
pipeline e da grade de documentos também só animam `transform` e `opacity`
(#695): a cor acesa é uma cópia que aparece por opacidade, e o traço que
corre ou se desenha desliza sob um recorte fixo (`run` em
`landing/figures/kit.ts`). Partes que se movem trocam o
`vector-effect: non-scaling-stroke`, que recalcula o layout a cada quadro,
pela variável `--hair`, um pixel de tela em unidades da figura, que o script
da landing mede ao redimensionar.
A troca de estação só mexe na estação que sai, na que entra e no trilho: a
contagem de estações alcançadas (`--reached`) fica no trilho, porque gravada
na seção, como propriedade herdada, recalculava o estilo de todas as peças das
figuras (#751). Com o pipeline fixado, a grade de documentos, logo depois da
caminhada, é desenhada por um quadro no ocioso depois do carregamento
(`.documents.is-drawing`) e volta a ser pulada: o navegador guarda o estilo e
o layout dela, e a página não a pinta a cada quadro da caminhada. Sem isso, o
fim da caminhada estilizava e diagramava a grade inteira pela primeira vez
num quadro só da rolagem.
Antes do shader, o hero mostra `public/landing/hero-field.png`, o
primeiro quadro do mesmo shader. A figura do hero roda três ciclos de 7 s
(um no celular e em tela de toque) e para no último quadro. Animações de figura pausam fora da tela e as
seções abaixo da dobra usam `content-visibility: auto`, com uma altura
reservada perto da real (`contain-intrinsic-size: auto`); abaixo de 640 px,
a reserva é a altura medida a 375 px, para a página não crescer na rolagem e
as âncoras do rodapé pararem no título (#705). O mapa de cobertura
usa contornos do Natural Earth (domínio público).
A CSP em `public/_headers` não permite estilo inline, e o teste em
`tests/publicSite.test.ts` recusa na landing atributos `style`, scripts e
travessões.
Toda animação colapsa sob `prefers-reduced-motion`.

O plugin atende desenvolvimento e todos os builds do console, incluindo
instalação própria. A geração não acessa o backend, não lê segredos e não
publica nada. O servidor local da instalação própria também resolve as
páginas da documentação sem extensão.

```powershell
bun run contracts:check --base origin/main
bun run console:build
node scripts/console/prove-public-site.mjs
```

A prova lê os arquivos compilados, sem executar JavaScript, confere em cada
página da landing e da documentação um `h1`, texto no `main`, ausência de
script inline, atributo `style` e travessão, links locais existentes e
nenhum chunk das telas de `apps/console/src/dev/`, como o protótipo e a
referência de componentes. Essas telas só existem no servidor de
desenvolvimento; o build recusa a apresentação fictícia mesmo por URL direta.
As jornadas reais do painel não foram substituídas por demos.

### Ajuda e condições de acesso (#519)

O mantenedor decidiu que o canal geral de ajuda é
`suporte@nfe.freecorps.com.br`, a caixa de
[suporte-email.md](../operacao/suporte-email.md). A página dona das condições
de acesso e do pedido de ajuda é `/docs/ajuda`, fonte
`apps/docs/content/docs/ajuda.mdx`, no grupo Começar: quem chega pela entrada
procura ali o que pode usar antes da primeira tarefa. A página inicial dos
guias a cita numa linha, e o rodapé da landing a lista na coluna Condições,
ao lado de licenças e da privacidade da consulta CNPJ.

A página só repete condições registradas: conta e organização abertas pelo
cadastro; importação só no sandbox; a emissão de NFS-e simulada no sandbox e,
em produção, para a empresa cujo Proprietário ou Administrador ativa a emissão real; a
captura de NF-e em produção, por empresa, quando a Freecorps a oferece no
ambiente e o Proprietário ou o Administrador a ativa, com consulta, exportação e webhooks dos
documentos capturados e plano vigente
([USAGE.md](USAGE.md#ambientes)); termos de uso e política de privacidade
publicados em 01/11/2026, em `/termos` e `/privacidade`, ligados no rodapé
([termos](../termos/README.md)); e os planos. O catálogo está ligado na
produção desde 09/12/2026 ([BILLING.md](BILLING.md)): a seção `#planos` diz
que um Proprietário ou Administrador ativa o plano em "Uso e plano", o
Sandbox na hora e os pagos (Essencial, Intermediário e Grande) por cartão, e liga para os preços na landing
(`/#planos`), sem repeti-los. O Personalizado continua pelo canal de ajuda:
o cartão Personalizado da landing e as mensagens de "Uso e plano" que mandam
falar com a Freecorps nomeiam `suporte@` como link `mailto:`, com o endereço
de `apps/console/src/lib/support.ts` (#760).
Até 09/12/2026 o catálogo ficou desligado e, por decisão do mantenedor de
27/10/2026, os pedidos de plano iam ao canal geral de ajuda; a #704 tirou
esse texto dos guias. Os níveis de suporte por plano da proposta (Gratuito com
documentação e comunidade, e-mail a partir do Intermediário) estavam
condicionados à liberação do catálogo (#549); a página continua tratando
`suporte@` como canal geral, sem nível por plano. Fora de `ajuda.mdx`, os guias não citam o endereço: o
`PLAN_REQUIRED` de `captura-nfe` e a cota atingida de `contrato#limites`
ligam para `/docs/ajuda#planos`. A
primeira resposta segue a decisão de 27/10/2026 em
[suporte-email.md](../operacao/suporte-email.md): "respondemos assim que
possível, sem prazo garantido". Não há SLA. Os limites técnicos não são
repetidos: o dono deles é `contrato#limites`.

O pedido de ajuda leva `code`, `requestId`, `Idempotency-Key` quando houver,
ids devolvidos, ambiente e horário, e pede para não enviar XML, certificado,
senhas, chaves de API, segredos de webhook nem dados fiscais. Privacidade
(`privacidade@`) e segurança (`seguranca@`, [SECURITY.md](../../SECURITY.md))
continuam com finalidade própria, listadas lado a lado com o suporte. As
orientações de erro de `contrato`, `primeira-chamada` e
`importar-pelo-painel` apontam para `/docs/ajuda#pedir-ajuda`; o texto do
painel em `developer-quickstart.tsx` continua igual ao da tabela da primeira
chamada, porque o teste de paridade compara o texto sem os links. O teste
`publica ajuda e condições de acesso só com o que foi decidido` de
`tests/publicSite.test.ts` exige os três endereços e os links de entrada e
recusa preço, prazo de resposta e gratuidade permanente na página, além do
texto de catálogo desligado ou de plano atribuído pela Freecorps em qualquer
guia. A página
cita o endereço de suporte e entrou na `main` depois do ensaio da caixa em
27/10/2026 (passo 4 de
[suporte-email.md](../operacao/suporte-email.md#estado-em-27102026)).

### Visualizador de XML de NF-e (#423)

`/docs/visualizar-xml-nfe` atende quem procura "visualizar XML NF-e" ou
"leitor de XML NF-e" e não tem conta. É um guia como os outros (indexável no
opt-in, no sitemap, com `.md` para agentes), com o componente `<XmlViewer />`
(`apps/docs/app/components/xml-viewer.tsx`), que só funciona depois da
hidratação. O visitante escolhe ou arrasta o XML; o navegador lê o arquivo
com `File.arrayBuffer` e o `DOMParser` nativo, e
`apps/docs/app/lib/nfe-viewer.ts` extrai chave, número, série, emissão,
natureza, ambiente, emitente, destinatário, itens, os totais do `ICMSTot`, o
`vNFTot` e o protocolo que vier no `nfeProc`.

O XML do visitante não sai do navegador: nenhuma requisição, gravação,
registro em log ou analytics. A única requisição do componente é o GET do XML
de exemplo (`/examples/nfe-demonstracao.xml`) em "Usar a nota de
exemplo". As mensagens de recusa citam só o nome da tag, nunca o conteúdo.

Os campos são os que o parser da plataforma entrega ao console, lidos como
texto e conferidos com `decimal` do `fiscal-core`, e a exibição usa os
helpers do console (`apps/console/src/lib/format.ts`: `formatBRL`,
`formatBRLExact`, `formatDecimal`, `formatIsoDate`, `groupKey`). O leitor
repete as recusas de leitura da importação (2 MiB, UTF-8, DOCTYPE e
entidades) e as checagens de forma do parser: data de emissão no calendário,
`nNF`, `serie` e `nItem`, item repetido, até 990 itens, dígito da chave,
exatamente um entre CNPJ e CPF e versão 4.00 da nota e do `nfeProc`. Resumo,
evento e NFC-e são recusados com o motivo. Um protocolo de outra chave ou de
outro ambiente não tem a situação mostrada. Todo campo do `ICMSTot` aparece,
inclusive DIFAL e monofásico (quantidades sem "R$"), e o `vNFTot` aparece
como no console, com "Não informado no XML" quando falta. Do cartão do
console ficam de fora a finalidade (`finNFe`), a tag ao lado de cada rótulo
e os campos da NT 2026.006 e 2026.008. O visualizador não valida XSD nem assinatura e não consulta o fisco, e a
página diz isso. O fim da página leva ao cadastro com a tarefa `importar`, e
a demonstração da landing tem o link "Ver um XML sem criar conta".

Os testes `visualizador de XML de NF-e` de `tests/publicSite.test.ts`
comparam o resultado com `parseNfeModel` e `normalizeNfe` em todo XML de NF-e
completa de `tests/fixtures/nfe/4.00` e no exemplo, conferem os formatos do
console, as recusas e que o código do visualizador não tem rede (além do
exemplo), armazenamento nem log. O app dos guias resolve
`@freecorps/fiscal-core` pelo código-fonte (`apps/docs/vite.config.ts`),
porque `ci:docs` não espera o `ci:packages`.

## Indexação e publicação

O site hospedado, `https://nfe.freecorps.com.br`, é indexável por decisão do
mantenedor de 09/12/2026 (#4). O `Deploy production` compila o console com
`PUBLIC_SITE_ORIGIN` igual ao endereço `frontend` aprovado do plano
(`hostedBuildEnvironment` em `scripts/lib/platform-release.mjs`), e uma origem
vinda do runner não chega ao build. O host da API,
`https://api.nfe.freecorps.com.br`, é servido pelo mesmo Worker. Nele, um
`GET` ou `HEAD` da landing ou de um guia (`/`, `/docs`, `/docs/*`) recebe
301 para o mesmo caminho e consulta em `CONSOLE_ORIGIN`
(`deploy/selfhost/worker.ts`): antes, o host respondia uma cópia da landing
que o Search Console listava como cópia sem canônica. O que a camada de
assets ainda serve nesse host continua `noindex`: no build indexável,
`installationHeaders` (`scripts/lib/installation-headers.mjs`) põe uma última
regra no `_headers` que devolve o `X-Robots-Tag` a todo arquivo desse host.
O `sitemap.xml` traz `<lastmod>` nos guias com a data que a página mostra
(último commit do guia); a referência da API, a landing e os textos legais
saem sem data. O
console de validação nunca recebe origem. O `selfhost.mjs build-hosted` de uma
instalação própria só recebe se o operador definir `PUBLIC_SITE_ORIGIN` no
ambiente do build.

A raiz sai do `noindex` por uma regra absoluta, na origem pública
(`https://nfe.freecorps.com.br/` com `! X-Robots-Tag`). Com a regra exata `/`,
o Worker publicado e o `wrangler dev` 4.172.1 mantiveram o `noindex` da raiz,
como se ela rodasse antes de `/*`; o 4.152.0 do projeto a aplicava. A regra
`/index.html`, tentada antes, também não resolveu, porque a borda casa o
caminho pedido. No `wrangler dev` das duas versões, a regra absoluta tirou o
`noindex` da raiz, e o host da API seguiu `noindex`. O teste confere o texto do `_headers`; a prova
de cada deploy é o `X-Robots-Tag` de `/` no Worker publicado.

Por padrão o candidato conserva `noindex`, `robots.txt` bloqueado e ausência
de sitemap. Para preparar o artefato indexável depois do aceite, o responsável
define `PUBLIC_SITE_ORIGIN` como a origem HTTPS final, sem barra final,
caminho, query, fragmento ou credenciais. Exemplo de build, sem deploy:

```powershell
$env:PUBLIC_SITE_ORIGIN = 'https://fiscal.example'
bun run console:build
Remove-Item Env:PUBLIC_SITE_ORIGIN
```

Antes de compilar, o build imprime a linha `public site origin:` seguida da
origem usada, ou de `none` quando a variável falta ou está vazia.
`consoleEnvironment` (`scripts/lib/console.mjs`) repassa essa variável ao build
e filtra as demais. O `dist/build.json` registra a origem em
`publicSiteOrigin` (`null` sem ela). O Worker de validação nunca recebe o site
indexável: `validation:console:deploy` recusa `PUBLIC_SITE_ORIGIN` definida
antes de compilar, e `console.mjs publish` recusa um `dist` com origem ou sem
esse registro. Depois do exemplo acima, gere o console de novo sem a variável
antes de publicar a validação.

A origem gera canonical, sitemap e exceções de `X-Robots-Tag` somente para
páginas públicas. As exceções não crescem com os guias, porque a Cloudflare
aceita no máximo 100 regras no `_headers` (#285): a raiz, pela origem
pública, e `/docs/*` perdem o `noindex`, e uma regra para `/docs/404` e uma por extensão que não é `.html`
sob `/docs` (`/docs/*.js`, `/docs/*.md` e as demais) o devolvem. O build
deriva as extensões dos arquivos da documentação e recusa arquivo sem
extensão em `docs/` e guia cujo endereço uma dessas regras alcançaria. Rotas de painel, login e arquivos não entram no sitemap.
O header geral `noindex` continua protegendo da indexação as rotas da SPA.
O fallback da SPA no Worker entrega o `console.html`, que não tem canonical e
traz o meta `noindex` mesmo no opt-in: o plugin do site só ajusta os metadados
do `index.html`. Nessas respostas o Worker grava também
`X-Robots-Tag: noindex`. Hospedagens alternativas precisam preservar os
headers e servir o `console.html` às rotas do painel, como faz o servidor de
instalação.

Os textos legais públicos (#711) são rotas do painel, mas não saem do
fallback: todo build grava, a partir do `console.html` compilado, um HTML por
endereço (`termos.html`, `privacidade.html`, `termos/uso/<versão>.html` e
`privacidade/<versão>.html`), com o título que a aba mostra (#657), a meta
description e o texto da versão no lugar de "Carregando o painel…". O texto
vai no HTML porque os scripts do painel ficam em `/assets/`, que o
`robots.txt` não libera ao robô; o painel o substitui pela página completa ao
carregar. Nessas páginas a folha do painel, que o `console.html` só
pré-carrega, entra como `stylesheet`, para a primeira pintura do texto já
sair com o tema. A lista, os títulos e as descrições vêm de
`apps/console/src/terms/legal-pages.ts`, e a camada de assets serve cada
arquivo antes do Worker. No opt-in, só o endereço estável, `/termos` e
`/privacidade`, que mostra a versão publicada mais recente e diz desde quando
ela vale, entra na busca: meta `index, follow`, canonical,
prévia de link, sitemap, `Allow` exato no `robots.txt` e uma regra absoluta na
origem pública que tira o `X-Robots-Tag`, como a da raiz. Os endereços por
versão, inclusive o da versão atual, ficam `noindex` e fora do sitemap, para
a busca não mostrar um texto substituído como o vigente; o `robots.txt` libera
`/termos/uso/` e `/privacidade/` para o robô ler esse `noindex`, já que um
endereço bloqueado e linkado ainda pode aparecer no resultado. Essa divisão é a
recomendação da #711, confirmada pelo mantenedor em 12/12/2026. No `wrangler dev`
sobre o build com origem, `/termos` e `/privacidade` responderam sem
`X-Robots-Tag` no host público e com ele em outro host; as versões, um
endereço de versão inexistente e `/termos/captura-fiscal/<versão>` seguiram
`noindex`. O servidor de instalação (`scripts/lib/selfhost-server.mjs`) faz o mesmo que a
camada de assets: um endereço sem extensão nem barra final recebe o
`<endereço>.html` que o build gravou, e o resto do painel, o `console.html`.
Robots não é autorização: dados continuam protegidos pelo backend.

A meta `robots` dos guias é escrita pelo plugin do console, não pelo app de
`apps/docs`. Todo guia sai com `noindex`; no opt-in, a landing e os guias,
menos `/docs/404`, passam a `index, follow`. O Googlebot executa o JavaScript,
e o React hidrata uma `<meta>` pelo conteúdo: quando o `root.tsx` dos guias
renderizava `noindex`, a hidratação inseria essa meta ao lado da publicada, e
o Search Console recusava os guias por "noindex" (#420). O build recusa um
guia que traga meta `robots` própria. A prova de cada deploy, além do
`X-Robots-Tag`, é a inspeção de um guia no Search Console, ou a contagem das
metas `robots` depois de carregar a página num navegador.

O build de instalação hospedada conserva essas exceções ao ajustar a CSP.

No opt-in, cada página indexável (a landing e os guias, menos o `/docs/404`)
ganha também a prévia de link: `og:type`, `og:site_name`, `og:locale`,
`og:url` igual ao canonical, `og:title` e `og:description` copiados do
`<title>` e da meta description do `<head>` da própria página, a imagem
`og:image` com endereço absoluto, tipo, largura, altura e texto alternativo, e
`twitter:card` `summary_large_image`. A imagem é uma só para a landing e os
guias: `public/landing/share-preview.png`, PNG de 1200 × 630 abaixo de 300 KB
com o nome e a oferta sobre o campo do hero, servida de `/landing/`, que o
`robots.txt` libera (#421). Todo build, com ou sem origem, recusa página
pública sem título ou descrição. A landing leva um bloco schema.org
(`application/ld+json`) com `Organization`, `WebSite` e `SoftwareApplication`,
sem `Offer` enquanto o catálogo de planos está desligado. Cada guia e página da
referência leva `TechArticle` (título, descrição, endereço, `dateModified` da
data no fim da página) e `BreadcrumbList` até `/docs/` (#707). O bloco é dado, não script: o navegador não
o executa e a CSP não precisa liberá-lo, e `prove-public-site.mjs` aceita
apenas esse tipo inline e confere que o JSON é válido. O candidato sem origem
não leva nenhuma dessas tags.

Conferir no destino real redirects de HTML, headers, canonical, sitemap,
assets, acesso direto ao painel e recuperação de conta antes de liberar
indexação. A configuração não dispara deploy nem autoriza tag, npm ou anúncio.
O plano de publicação permanece em [release.md](../operacao/release.md).

## Promessas e evidências

| Mensagem                                                                                                     | Evidência ou condição                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Importação NF-e 55, NFC-e 65, CT-e 57 e CT-e OS 67 sem certificado, XML → JSON, com itens na NF-e e na NFC-e | Importação, consulta e quickstart; NFC-e desde a #540 e CT-e desde a #560, provados só com XML sintético ([ACCEPTANCE.md](../v1.0/ACCEPTANCE.md)).                                               |
| SDK e receptor independente                                                                                  | Contrato e SDK; no npm desde 01/11/2026 (recibo), na 0.2.0 desde 08/12/2026 (#149), com tag e release de 09/12/2026. A 0.2.0 embute o contrato 8.0.0; a API já serve o 9.0.0.                    |
| Webhooks assinados com retentativas                                                                          | Entrega e negativos e ativação hospedada de 07/10; envio depende da instalação, sem garantia de ordem ou efeito exatamente uma vez.                                                              |
| Emissão de NFS-e na Sefin Nacional                                                                           | Com validade fiscal só para a empresa que ativa a emissão real (ADR 0013); duas notas de teste em produção, autorizadas e canceladas: 08/12/2026 pelo console (#6) e 09/12/2026 pela API (#388). |
| Captura fiscal de NF-e por empresa, sem manifestação                                                         | Rodada de produção da #50 com avanço real do NSU e primeira captura no site, de uma empresa piloto, com recibo de lotes e hashes lido do deployment. Formulação aprovada em 26/10/2026.          |
| Instalação própria                                                                                           | Ensaio Docker, integrado pela #115; #82 encerrada em 05/10/2026 no escopo técnico local, sem backup fora do host nem custódia (#51). O repositório é público desde 03/11/2026.                   |
| Licenças distintas                                                                                           | [Matriz vigente](../../LICENSING.md), integrada pela #116; #83 conserva bloqueios de distribuição.                                                                                               |
| Contas novas e mesmo endereço                                                                                | Corte concluído. Não há migração dos documentos descartados nem das sessões Clerk.                                                                                                               |

Anunciar a emissão de NFS-e com validade fiscal só por empresa que ativa a
emissão real, com o sandbox simulado ao lado. Não anunciar emissão de NF-e ou
NFC-e, cálculo tributário,
captura de NFS-e, importação de lotes NFS-e ABRASF (retirada em 02/11/2026,
[IMPORTS.md](IMPORTS.md#lotes-nfs-e-abrasf-retirados)), importação de NFS-e
nacional ou outros leiautes municipais,
MDF-e e outros modelos fora desses, XML garantido, histórico ilimitado, SLA, toda a stack como
FOSS, backup como garantia ou tempo de integração medido por piloto externo.
A conexão Stripe, sem evento real do Stripe, aparece só como em construção.
A captura de NF-e segue a formulação da seção [Captura fiscal no
site](#captura-fiscal-no-site-427), sem prometê-la a toda empresa. Exemplos são sintéticos e usam a importação no
sandbox. O nome comercial Freecorps Fiscal foi decidido em 18/10/2026.

Em 22/10/2026 o mantenedor decidiu escrever a documentação em `/docs` para a
1.0, com o repositório público e os pacotes no npm: os guias usavam
`npm install @freecorps/sdk` e apontavam para o GitHub sem a marca de privado.
A landing continuava identificando o GitHub e o SDK como privados até a
publicação, e o teste da landing conservava essa regra. Enquanto repositório e
pacotes não fossem publicados, essas instruções dos guias não funcionavam para
quem não tinha acesso. Essa apresentação foi substituída pela revisão abaixo.

Em 26/10/2026 o mantenedor revisou essa decisão de apresentação (#518). Os
comandos continuam nos guias, mas cada `npm install @freecorps/...`, o
`git clone` e os links para o repositório vêm depois de um `Callout` que diz,
na mesma seção, que o artefato continua privado ou não está no npm e que só
passa a valer quando for publicado pelo fluxo de distribuição próprio
(#83/#267). O caminho que funciona hoje sem acesso é a
[primeira chamada](../../apps/docs/content/docs/primeira-chamada.mdx), com o
XML sintético e `quickstart-curl.mjs` contra a API hospedada. A seção
`#disponibilidade` de `instalacao.mdx` resume o estado por artefato; landing,
SDK, webhooks, licenças e o link do GitHub no menu dos guias dizem o mesmo.
O teste `condiciona nos guias cada instalação, clone e link de artefato privado`
de `tests/publicSite.test.ts` conserva a regra. Os pacotes não estão em nenhum
registry: os comandos não funcionam para ninguém até a publicação. Os avisos
do SDK e dos webhooks apontam, de propósito, para o caminho do tarball que já
existia em `/developer/SDK.md`, gerado de `docs/v1.0/SDK.md`, para quem já
recebeu o tarball. Esta revisão não cria canal novo; o canal geral de ajuda e
acesso foi decidido na #519 ([Ajuda e condições de acesso](#ajuda-e-condições-de-acesso-519)).
Esta revisão é editorial e não autoriza publicar repositório nem pacote.

Consultas anônimas com curl, sem credenciais, em 27/10/2026 às 01:03 UTC
(26/10/2026, 22h03 em Brasília) para os artefatos privados e às 01:45 UTC
(22h45 em Brasília) para o caminho público. Os três arquivos do caminho público
responderam com o próprio tipo (`text/javascript`, `application/xml`,
`text/markdown`), não com o HTML da SPA:

| URL                                                           | Resultado |
| ------------------------------------------------------------- | --------- |
| `https://registry.npmjs.org/@freecorps%2fsdk`                 | 404       |
| `https://registry.npmjs.org/@freecorps%2fcontracts`           | 404       |
| `https://registry.npmjs.org/@freecorps%2ffiscal-core`         | 404       |
| `https://registry.npmjs.org/@freecorps%2ffiscal-nfe`          | 404       |
| `https://github.com/freecorps/freecorpsNFE`                   | 404       |
| `https://api.github.com/repos/freecorps/freecorpsNFE`         | 404       |
| `https://github.com/freecorps/freecorpsNFE/blob/main/LICENSE` | 404       |
| `https://nfe.freecorps.com.br/developer/quickstart-curl.mjs`  | 200       |
| `https://nfe.freecorps.com.br/examples/nfe-demonstracao.xml`  | 200       |
| `https://nfe.freecorps.com.br/developer/SDK.md`               | 200       |

Os textos completos de `LICENSE`, `LICENSING.md`, `NOTICE` e
`CONTRIBUICOES.md` não são servidos pelo site; só as licenças das fontes, em
`/fonts/`, e os avisos de terceiros gerados no build, em `/third-party-notices.txt`
e `/docs/third-party-notices.txt`. Por isso a página de licenças também marca a condição. Quando um
artefato for publicado pelo próprio fluxo, repetir sem autenticação a consulta
e o comando dele e retirar a condição só desse artefato. Publicar um pacote não
libera os outros nem o repositório.

Em 01/11/2026 `@freecorps/sdk`, `@freecorps/fiscal-core`, `@freecorps/fiscal-nfe`
e `@freecorps/fiscal-nfse` 0.1.0 foram publicados no npm (#83,
recibo). Consultas anônimas às 20:27
UTC: os quatro responderam 200 em `https://registry.npmjs.org/@freecorps%2f<nome>`;
`@freecorps/contracts` e o repositório continuaram em 404. Por isso os guias e a
landing deixaram de condicionar os comandos desses pacotes, e o tarball privado
saiu do roteiro do SDK. O teste passou a se chamar
`condiciona nos guias cada clone e link do repositório privado`: conserva o
`Callout` "Repositório ainda privado" e recusa nos guias a frase de que um
pacote ainda não está no npm.

Em 03/11/2026 o código passou ao repositório público
`freecorps/freecorpsNFE`, sem o histórico anterior, que fica num repositório
arquivado e privado (#267, decisão 6 do [registro de 26–29/10](../v1.0/EVIDENCE.md#decisões-do-mantenedor-de-2629102026)).
Consultas anônimas às 19:53 UTC (16h53 em Brasília):
`https://github.com/freecorps/freecorpsNFE`,
`https://api.github.com/repos/freecorps/freecorpsNFE` e
`https://github.com/freecorps/freecorpsNFE/blob/main/LICENSE` responderam
200, e `git clone` sem credencial funcionou; `@freecorps/contracts` continuou
em 404 no npm. Por isso os guias e a landing deixaram de condicionar o
repositório. Os `Callout` "Repositório ainda privado" de `instalacao.mdx` e
`licencas.mdx` saíram, o `git clone` e os links para o GitHub aparecem como
comandos e links que funcionam, e o link do GitHub no menu dos guias, no
rodapé e na seção de infraestrutura da landing não leva mais a marca
"(privado)". O teste passou a se chamar
`apresenta nos guias o repositório público, sem condição de acesso`: recusa
nos guias e na landing a frase de que o repositório é privado, um `Callout`
de acesso privado e a de que um pacote publicado não está no npm, e confere
que o guia de instalação mantém o clone e o link. `@freecorps/contracts`
continua privado no npm; isso é um pacote, não o repositório, e continua fora
dos guias.

## Anúncios de pesquisa (#426)

Plano da primeira campanha de pesquisa no Google Ads, aprovado pelo mantenedor
em 09/12/2026. A campanha só liga com a conversão medida
([#425](https://github.com/freecorps/freecorpsNFE/issues/425)) e o site
indexado ([#420](https://github.com/freecorps/freecorpsNFE/issues/420)).

A plataforma emite NFS-e, mas não emite NF-e modelo 55: oferece integração
por API, importação de XML e captura desse modelo ([ISSUANCE.md](ISSUANCE.md)).
O nicho busca mais "emitir NF-e", e as sugestões automáticas do Google misturam
os dois produtos; por isso a campanha usa correspondência de frase, sem
palavras sugeridas aceitas sem revisão.

| Grupo              | Palavras (correspondência de frase)                | Destino                  |
| ------------------ | -------------------------------------------------- | ------------------------ |
| API de NFS-e       | "api nfs-e", "api nfs-e nacional"                  | `/docs/emitir-nfse`      |
| Integração por API | "api nfe", "api nota fiscal eletrônica", "sdk nfe" | `/docs/primeira-chamada` |
| Importação de XML  | "importar xml nfe", "leitor de xml nfe"            | `/`                      |
| Captura            | "baixar xml nfe pelo cnpj"                         | `/docs/captura-nfe`      |

Nos grupos de NF-e — Integração por API, Importação de XML e Captura —
cadastre cada termo isoladamente como palavra negativa de correspondência
ampla: "emitir", "emissão", "emissor" e "gerar". Assim, buscas com esses
termos são bloqueadas em qualquer ordem, com ou sem hífen, como "api nfe
emissão" ou "emissão de nfe api". Não aplique esses negativos ao grupo de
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
  em produção. Entram quando uma nota doméstica for autorizada em produção. A
  única rota provada, a exportação do Simples, recebe
  `NFSE_ROUTE_UNSUPPORTED` no 01.05 com competência a partir de 03/2027.
- **Volumes antes do orçamento.** Quem tem acesso à conta do Google Ads
  confere no Planejador de palavras-chave o volume mensal e a faixa de lance
  de cada palavra e registra aqui a faixa e a data da consulta. O orçamento
  sai disso.

Títulos e descrições seguem [Promessas e evidências](#promessas-e-evidências)
e a formulação da [captura](#captura-fiscal-no-site-427): nada de emissão de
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

1. **Página de destino.** O anúncio chega com `?gclid=` na landing (`/`) ou
   num guia (`/docs/*`). Esses endereços passam pelo Worker antes da camada de
   assets (`adLandingRoutes` em `apps/console/ad-click-links.ts`, menos
   `/docs/assets/*`). Com um `gclid` válido (letras, dígitos, `-` e `_`, até
   512 caracteres), o Worker acrescenta o parâmetro a cada link para `/signup`
   ou `/login` da página; os demais links e as páginas sem `gclid` saem como
   estão. No endereço da API, essas rotas continuam servindo os arquivos, sem
   reescrita. Nos guias, o `Link` do app (`apps/docs/app/root.tsx`) faz o
   mesmo nos links que o navegador monta depois, como o menu do celular.
2. **Console.** `/signup` e `/login` aceitam `gclid` na busca, repassam-no
   entre si (Criar conta, Voltar ao login, Entrar) e o enviam em
   `?gclid=` no `sign-in/email`, fora do corpo do Better Auth. No cadastro,
   esse login é o que segue a verificação do código.
3. **Registro.** Num login bem-sucedido com `gclid`, `auth.ts` chama
   `adConversions.record` com a conta da resposta. O registro só acontece com
   `FNFE_AD_CONVERSIONS=enabled` (nunca no stack local) e para conta criada há
   no máximo 24 horas: o login do cadastro segue o código em minutos, e uma
   conta mais antiga que volta por um anúncio não é cadastro. É um por conta,
   e outro login, com o mesmo clique ou outro, não muda nada.
4. **Envio.** Uma action informa a conversão à
   [Data Manager API](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events)
   do Google (`events:ingest`), que o Google exige para integrações novas de
   conversão offline desde 15/06/2026. O evento leva o `gclid`, o instante de
   criação da conta, `eventSource: WEB` e um `transactionId` fixo por conta
   (hash do id, nunca o id). O Google usa o primeiro evento que recebe com um
   `transactionId` na ação de conversão e não conta outro para ele: repetir
   depois de um timeout não cria outra conversão. Cada tentativa agenda a
   seguinte antes de chamar o Google, com 20 segundos de limite por chamada,
   então uma action que trava ou morre também é repetida. Falha 429, 5xx, de
   rede ou de prazo repete após 1 minuto, 10 minutos, 1 hora, 6 horas e 1
   dia; um dia depois da sexta tentativa, desiste (`RETRIES_EXHAUSTED`).
   Outra recusa encerra na hora com o motivo do Google. Sem as credenciais
   completas, encerra como `GOOGLE_ADS_NOT_CONFIGURED`, sem chamar o Google;
   com a chave desligada no meio das tentativas, encerra como
   `AD_CONVERSIONS_DISABLED`, e com o perfil do deployment inválido, como
   `ENVIRONMENT_INVALID`. Um restore encerra os envios pendentes como
   `RESTORE_INTERRUPTED`, sem chamar o Google: a recuperação roda antes de
   reaplicar as exclusões de conta. O log registra
   `adConversion.sent` ou `adConversion.refused` com o motivo, sem `gclid` nem
   conta.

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
o repassa; a página de não encontrado dos guias (status 404) sai sem a
reescrita do Worker; uma tentativa que já está chamando o Google quando a
conta é excluída ainda chega a ele, numa janela de segundos; só o `gclid` conta, sem `gbraid` e `wbraid` (cliques de apps iOS);
e o evento vai sem os campos de consentimento, que o Google recomenda para
tráfego do Espaço Econômico Europeu. O aceite da ingestão não prova a
atribuição: o Google processa o evento depois, e o resultado aparece no painel
do Google Ads.

**Estado.** Implementado e desligado. Antes de ligar
`FNFE_AD_CONVERSIONS`, o mantenedor publica a nova versão da
[política de privacidade](../termos/README.md) com essa finalidade e cria a
ação de conversão e as credenciais
([#425](https://github.com/freecorps/freecorpsNFE/issues/425)). A prova é
local, com o Google simulado: `platform/convex/adConversions.test.ts`,
`apps/console/ad-click-links.test.ts`, `apps/console/src/session/login.test.tsx`
e o `HTMLRewriter` em workerd por
`scripts/proofs/prove-auth-worker.mjs`.

## Aceites restantes

A [avaliação por artefato da #83](../licenses/DISTRIBUTION.md) conserva os
bloqueios sem evidência. Um futuro aceite isolado do SDK ou core não libera
XSDs, datasets, imagens ou o repositório integral. Atualizar a disponibilidade
anunciada somente para os artefatos efetivamente aprovados e publicados.

#74 concluída; #82 encerrada no escopo técnico local em 05/10/2026; #83 tem
código integrado, sem presumir encerramento do seu aceite. A #49 foi encerrada no escopo assistido aprovado pelo mantenedor,
com revisão humana e pendências técnicas concluídas;
o participante externo foi dispensado expressamente. #50 conserva prova
fiscal real. Desde 31/10, a [ADR 0011](../adr/0011-entregas-graduais.md)
define aceite na issue de cada entrega; a #51 conserva os registros
históricos. O merge não comprova publicação ou habilitação. A #85, migrada para a #4 em
03/11/2026, preparou o material; a #4 foi encerrada em 09/12/2026 com o
registro do escopo divulgado. [Material de lançamento](../v1.0/LAUNCH.md), com roteiro de demonstração
e checklist de divulgação, [rascunho das notas da versão](../v1.0/RELEASE-NOTES.md) e
evidências desta entrega.
