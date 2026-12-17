# Lateral do Sandbox sem rolagem horizontal (#740)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/740).
> `media.sha256` confere qualquer cópia.

Medição de 11/12/2026 no worktree local, sem Convex: o HTML da lateral saiu do
`AppShell` renderizado no jsdom (o teste de `app-shell.test.tsx`, com a
organização sintética "Equipe Ipê", papel dono, Sandbox e Produção
disponíveis), gravado num arquivo por um teste temporário que não foi
versionado. O roteiro [capture.mjs](capture.mjs) monta a página com o CSS
global do console e a fonte Geist e abre no Chromium headless do Playwright com
as barras de rolagem clássicas visíveis (sem `--hide-scrollbars`), como no
Windows. A rodada "antes" reinjeta a coluna `auto` das grids do menu; a
"depois" usa o CSS da PR.

## O que foi exercitado

Ambiente Sandbox, janela com 700 px de altura, larguras de 1280, 1366, 1440,
1536 e 1920 px e escalas de tela 1, 1,1, 1,25, 1,5 e 1,75. Em cada combinação,
a largura do conteúdo (`scrollWidth`) e a visível (`clientWidth`) de
`.app-sidebar__scroll` e a largura do primeiro item do menu.

## Resultado

| Rodada | Combinações com transbordo horizontal | Conteúdo / visível | Item   |
| ------ | ------------------------------------- | ------------------ | ------ |
| Antes  | 25 de 25                              | 235 / 232 px       | 223 px |
| Depois | 0 de 25                               | 232 / 232 px       | 208 px |

Os valores por combinação estão em [result.json](result.json). A faixa do
Sandbox tira 28 px de altura, a lista rola na vertical e a barra vertical tira
15 px de largura; com a coluna `auto`, o item não encolhia abaixo de
"Tabelas de referência" inteiro (223 px). Depois, o nome corta com "…".

![antes](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/740/antes-sandbox-1280x700.png) ![depois](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/740/depois-sandbox-1280x700.png)

Conferido à parte, sem captura: a lateral recolhida mede o mesmo antes e
depois, e a gaveta do telefone (390 px) fica sem transbordo.

## Não comprovado

O console rodando com Convex e dados de conta; a página aqui é o HTML do
`AppShell` com o CSS real, sem o restante da aplicação.
