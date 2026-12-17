# Carga a frio do painel em estados estáveis (#565)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/565).
> `media.sha256` confere qualquer cópia.

Medição de 10/12/2026 sobre a base `35ca283` ("antes") e a mesma base com a
mudança da #565 ("depois"), no worktree local, com a conta e as organizações
sintéticas de `verify-console` (`seed-account.mjs`).

## Como foi medido

- Build de produção do console (`vp build` com as URLs do Convex local),
  servido por `serve.mjs` como o Worker serve: `/assets` imutável, as demais
  rotas recebem `console.html`, `/api/auth/*` vai ao site Convex local. Sem
  compressão, então as durações absolutas são maiores que na produção; a
  comparação vale entre as duas rodadas.
- `measure.mjs`: Chromium headless, cache desligado, rede "Slow 4G" do
  Lighthouse (150 ms de RTT, 1,6 Mbps de descida, 750 Kbps de subida) e CPU 4x.
  Sessão guardada no navegador (o caso do painel aberto direto num endereço).
  Grava o CLS (maior janela de sessão de `layout-shift`), a sequência do que a
  página mostra a cada quadro (texto do `#root`, moldura, título, esqueletos e
  anúncios `role="status"`), os quadros do screencast e o vídeo.
- `filmstrip.mjs` compõe as tiras antes/depois num intervalo fixo; `held.mjs`
  captura a espera retida (o Convex conecta e nenhuma resposta chega).
- Os roteiros rodam desta pasta e gravam em `.ci-results/carga-fria/`, com `serve.mjs` em 5199
  (antes) e 5198 (depois) e o dev do worktree em 5176 para o login.

## Resultado

| Página (1440×900, salvo indicado) | CLS antes | CLS depois | FCP antes | FCP depois |
| --------------------------------- | --------: | ---------: | --------: | ---------: |
| Início                            |     0,004 |      0,004 |    436 ms |     436 ms |
| Documentos                        |     0,004 |      0,008 |    424 ms |     432 ms |
| Empresas                          |     0,005 |      0,004 |    440 ms |     436 ms |
| Início no celular (390×844)       | **0,332** | **0,0003** |    412 ms |     428 ms |

Os números completos, com cada deslocamento e sua origem, estão em
`antes.json` e `depois.json`. Em Documentos nenhum deslocamento novo
apareceu: os dois que já existiam (a lateral, 0,004, e o placeholder de
"Carregando empresas disponíveis…", 0,004) caíram, com a carga mais rápida,
na mesma janela de sessão de 1 s e somaram.

**Celular.** O salto do Início no celular vinha da grade da casca: abaixo de
960 px, `.app-shell` tinha `min-height: 100dvh` e esticava as duas linhas. Com
o conteúdo curto da espera, a barra do topo crescia até o meio da tela e
voltava quando o dado chegava (0,051 e 0,281, origem `main.app-main` e
`span.app-topbar__title`). Com `align-content: start`, a barra fica no topo
desde o primeiro quadro (`filmstrip-inicio-celular.png`).

**Sequência de placeholders.** Antes, a carga mostrava o texto cru "Carregando
o painel…", uma tela vazia, a moldura com três barras finas da sessão, três
barras de "Carregando a página…" e o esqueleto próprio da página, cada um com
outra forma. Depois:

1. o aviso "Carregando o painel…" do `console.html` enquanto o código baixa,
   que é a primeira pintura (FCP); seguido de um quadro vazio de 0,1 a 0,2 s
   no primeiro render do router, que já existia antes e ficou para a #605;
2. a moldura com `PageSkeleton` (cabeçalho e cartão), igual na conferência da
   sessão, da organização e na chegada do código da página; o anúncio muda
   para o leitor de tela, a tela não;
3. a página, com o título no lugar do esqueleto do cabeçalho; no Início, o
   cartão de "Carregando o resumo…" tem a mesma geometria do cartão do
   esqueleto.

Os esqueletos pulsam em opacidade numa fase comum, contada do início da
página: o que substitui outro continua o pulso. O CLS de desktop já ficava
abaixo de 0,1 antes e continua.

## Capturas

- `filmstrip-inicio-celular.png`, `filmstrip-inicio.png`,
  `filmstrip-documentos.png`, `filmstrip-empresas.png`: antes em cima, depois
  embaixo, mesmo intervalo de tempo.
- `espera-escuro.png` (desktop, tema escuro) e `espera-celular.png` (390 px,
  tema claro): a espera retida depois da mudança.

Uma primeira versão tirou o aviso do `console.html` para começar pelo fundo
vazio; na rodada lenta o FCP foi de cerca de 0,4 s para cerca de 6 s, com a
tela vazia até o painel pintar. O aviso voltou, e a tabela é a rodada com ele.

## O que não foi medido

- Rede real e a produção; as durações aqui servem só à comparação.
- A troca de página dentro do painel (pré-carga ociosa dos chunks,
  `defaultPendingMinMs`), o `preload` das fontes e o quadro vazio do primeiro
  render do router, que ficaram para a #605.
- A espera do token acima de 500 ms: o Convex local responde antes do código
  chegar, então o caminho em que o provider pede o token não aparece na
  medição; ele é o mesmo da carga sem `initialToken`.
