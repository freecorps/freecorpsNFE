# Páginas do menu pré-carregadas e espera do router (#605)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/605).
> `media.sha256` confere qualquer cópia.

Medição de 11/12/2026 sobre a base `a1efd67` ("antes") e a mesma base com a
mudança da #605 ("depois"), no worktree local, com a conta sintética do
`navigation-bench` (papel `owner`, menu completo).

## O que mudou

- Com a organização aberta, o shell baixa o código das páginas do menu do
  papel com o navegador ocioso, uma por vez e na ordem do menu, 2 s depois de
  a organização abrir (`menu-preload.ts`, `preloadInTurn`). Sem idle
  callback (Safari, iPhone incluído), cada uma segue a anterior sem esperar.
  Só o código (`router.loadRouteChunk`): os `loader`s, que pedem consultas,
  continuam no hover, no foco e na navegação.
- `defaultPendingMinMs` foi de 300 ms a 0: o esqueleto sai quando a página fica
  pronta. Uma página fora do menu (o detalhe de uma empresa, por exemplo) cujo
  código chega logo depois dos 150 ms de `defaultPendingMs` mostra o esqueleto
  por poucos quadros, em vez de segurá-lo 300 ms.
- O aviso "Carregando o painel…" do `console.html` fica até o router mostrar a
  primeira rota (`session/boot-notice.tsx`). Antes, o primeiro render do React
  limpava o `#root` e o router não mostrava nada até o código da página chegar
  ou passarem os 150 ms de `defaultPendingMs`.

## Como foi medido

- Build de produção do console com as URLs do Convex local, servido por
  `serve.mjs` como o Worker serve, com gzip (a Cloudflare entrega com brotli).
  `/api/auth/*` vai ao site Convex local.
- `measure.mjs`: Chromium headless, cache desligado, "Slow 4G" do Lighthouse
  (150 ms de RTT, 1,6 Mbps de descida) e CPU 4x, em 1440×900 e em 390×844 com
  toque. Abre o Início a frio, espera 4 s (a pessoa lendo) e toca em Empresas,
  Documentos e Emissões NFS-e pelo menu (no celular, pela gaveta). Grava o CLS,
  o que a tela mostra a cada quadro, os bytes de script por fase e o
  screencast.
- Três rodadas alternadas de cada build; `report.mjs` tira as medianas e
  `filmstrip.mjs` compõe as tiras da primeira rodada.
- Saídas em `.ci-results/menu-preload/`, fora do Git. Os roteiros rodam da raiz
  do worktree, com `bun run dev` aberto (o login passa pelo dev em 5178).

## Resultado

Mediana de três rodadas, Slow 4G e CPU 4x, com gzip.

| Desktop (1440×900)                 |      Antes |   Depois |
| ---------------------------------- | ---------: | -------: |
| Toque em Empresas, pronta          | 653 ms (E) |   174 ms |
| Toque em Documentos, pronta        | 664 ms (E) |   148 ms |
| Toque em Emissões NFS-e, pronta    | 581 ms (E) |   141 ms |
| Quadro vazio entre aviso e moldura |   1 em 3/3 | 0 em 3/3 |
| FCP (o aviso)                      |     424 ms |   452 ms |
| Início pronto na carga a frio      |   3.400 ms | 3.207 ms |
| CLS da visita inteira              |      0,004 |    0,004 |

| Celular (390×844, toque)           |    Antes |   Depois |
| ---------------------------------- | -------: | -------: |
| Toque em Empresas, pronta          |   892 ms |   389 ms |
| Toque em Documentos, pronta        |   682 ms |   370 ms |
| Toque em Emissões NFS-e, pronta    |   672 ms |   357 ms |
| Quadro vazio entre aviso e moldura | 1 em 3/3 | 0 em 3/3 |
| FCP (o aviso)                      |   460 ms |   436 ms |
| Início pronto na carga a frio      | 2.806 ms | 2.937 ms |
| CLS da visita inteira              |   0,0003 |   0,0001 |

(E): o esqueleto "Carregando a página…" apareceu nas três rodadas. Depois,
nenhum toque mostrou esqueleto. No celular, antes, a página anterior ficava na
tela até a nova chegar (`filmstrip-toque-celular.png`); o restante do tempo do
toque, depois, é a gaveta fechando e os dados da página.

A carga a frio não piorou: os scripts baixados até o Início ficar pronto são os
mesmos (221 KB gzip), e as diferenças do Início pronto e do FCP ficam no ruído
das rodadas.

**Custo de dados.** Para o `owner`, a pré-carga baixa 243 KB gzip em 16 pedidos
depois da carga a frio (221 KB), uma vez por visita e com cache imutável. Os
outros papéis têm menos páginas no menu e baixam menos.

**Ordem da pré-carga.** Uma primeira versão pedia todos os chunks juntos assim
que o navegador ficava ocioso. Sem compressão, a rajada disputou a banda com o
Início e atrasou a página pronta em cerca de 1 s no desktop. Uma por vez e 2 s
depois, a carga a frio fica igual.

## Fontes sem `preload`

A #565 e a #605 propunham `preload` de Geist 400 e 500 no `console.html`. Foi
medido no mesmo roteiro, com os mesmos dois builds e um terceiro igual ao
"depois" mais o `preload`:

| Mediana, 3 rodadas | Sem `preload` | Com `preload` |
| ------------------ | ------------: | ------------: |
| FCP, desktop       |        452 ms |        532 ms |
| FCP, celular       |        436 ms |        548 ms |
| Moldura, desktop   |      2.488 ms |      2.531 ms |
| Moldura, celular   |      2.209 ms |      2.448 ms |

As fontes disputam a banda com o `theme.js` e o código da entrada, e o aviso
pinta de 80 a 110 ms depois. A troca de fonte não desloca nada (CLS da visita
0,004 no desktop, da lateral, e 0,0001 no celular), então não havia salto a
tirar. O `preload` ficou de fora. No `/login`, o LCP é o texto do cartão, que
pinta depois do JS.

## Capturas

- `filmstrip-toque-celular.png` e `filmstrip-toque-desktop.png`: o primeiro
  toque em Empresas, de 150 em 150 ms a partir do toque.
- `filmstrip-frio-celular.png` e `filmstrip-frio-desktop.png`: o canto do aviso
  de 50 em 50 ms até a moldura; antes, 150 a 200 ms de tela vazia.

## Navegação no `navigation-bench`

`apps/console/e2e/navigation-bench.mjs`, 5 execuções por perfil, mediana em
ms, sem limite de banda e sem compressão. O roteiro clica no menu logo depois
da carga a frio, antes dos 2 s da pré-carga: mede quem toca antes de ela
começar, e o ganho ali vem do fim do mínimo de 300 ms.

| Navegação                        | 120 ms antes | 120 ms depois | 120 ms + CPU 4× antes | 120 ms + CPU 4× depois |
| -------------------------------- | -----------: | ------------: | --------------------: | ---------------------: |
| Carga a frio do Início           |        1.372 |           975 |                 1.743 |                  1.244 |
| Clique sem hover, Empresas       |          164 |           150 |                   247 |                    184 |
| Clique sem hover, Empresas (p90) |          487 |           152 |                   556 |                    190 |
| Clique sem hover, Operação       |          357 |           249 |                   401 |                    295 |
| Clique sem hover, Uso e plano    |          364 |           233 |                   344 |                    267 |
| Clique depois de hover, Operação |          169 |            66 |                   226 |                    110 |
| Clique depois de hover, Uso      |          148 |            51 |                   133 |                     59 |

Revisitas continuam instantâneas e a lateral não remonta em nenhuma
navegação, nas duas revisões.

## O que não foi medido

- Rede real e a produção.
- "Operação e suporte" e "Uso e plano" abrem de uma a três assinaturas só
  depois do clique; a pré-carga é só de código e não muda isso.
