# #778: aviso de carregamento do painel no meio da tela

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/778).
> `media.sha256` confere qualquer cópia.

Capturas do `console.html` publicado (`bun run build`), com o CSS de
`apps/console/dist` e os scripts do painel bloqueados, exceto `theme.js`: a tela
que quem abre o painel vê enquanto o código baixa. O roteiro é
[capture.mjs](capture.mjs) (Playwright, Chromium, indicador sem animação, num ângulo fixo, para a
captura sair igual a cada execução). O roteiro também mede a rolagem horizontal
(`scrollWidth - clientWidth`) de cada tela e falha se ela existir; nas seis
deu zero.

| Captura                                               | O que mostra                                                          |
| ----------------------------------------------------- | --------------------------------------------------------------------- |
| `antes-light-desktop.png`, `antes-dark-desktop.png`   | O `#root` de antes: texto cru no canto superior esquerdo, sem estilo. |
| `depois-light-desktop.png`, `depois-dark-desktop.png` | Indicador e texto no meio da tela, nas cores do tema de `theme.js`.   |
| `depois-light-celular.png`, `depois-dark-celular.png` | O mesmo aviso em 390 × 844, centralizado, sem rolagem horizontal.     |

Conclusão: com o código do painel ainda baixando, o aviso aparece centralizado
nos dois temas e nas duas larguras. A passagem para o React (mesmo aviso, mesmo
ângulo) e a falha de carga estão provadas em
`apps/console/src/session/boot-notice.test.tsx`, não nestas capturas.
