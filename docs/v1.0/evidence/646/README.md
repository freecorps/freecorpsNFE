# Espaço entre os cartões de Minha conta (#646)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/646).
> `media.sha256` confere qualquer cópia.

Revisão visual de 11/12/2026 no worktree local (`bun run dev`, Convex local),
com a conta sintética de `verify-console` (`seed-account.mjs`, e-mail em
`@development.invalid`). Chromium headless do Playwright, roteiro em
[capture.mjs](capture.mjs). A rodada "antes" usou a árvore sem a correção, no
mesmo commit base; a "depois", com a correção.

## O que foi exercitado

Em 1440 px e 375 px, nos temas Claro e Escuro:

1. Abrir `/account` direto pela URL, esperar o cartão "Excluir conta" e medir
   a distância entre a borda de baixo de cada cartão e a de cima do seguinte.
2. Abrir Configurações da organização (`settings/organization`) e medir o
   mesmo entre os cartões filhos de `Page`, com o `row-gap` calculado de
   `.ui-page`.

## Resultado

| Combinação   | Minha conta, antes (px) | Minha conta, depois (px) | Configurações (px) |
| ------------ | ----------------------- | ------------------------ | ------------------ |
| Claro, 1440  | 0, 0, 0                 | 32, 32, 32               | 32, 32             |
| Escuro, 1440 | 0, 0, 0                 | 32, 32, 32               | 32, 32             |
| Claro, 375   | 0, 0, 0                 | 24, 24, 24               | 24, 24             |
| Escuro, 375  | 0, 0, 0                 | 24, 24, 24               | 24, 24             |

São quatro cartões em Minha conta (Nome, E-mail de acesso, Verificação em
duas etapas e Excluir conta), logo três intervalos. A coluna herda o `gap` de
`.ui-page`: `--space-8` (32 px) e, até 640 px, `--space-6` (24 px), a regra
de `organizations/organization-home.css`.

## Não visto

- "E-mail atual" com rótulo ao lado do valor em 1440 px e "Salvar nome" ativo
  sem alteração, os dois pontos menores da issue, seguem na #730.

## Arquivos

- `antes-<largura>-<tema>.png` e `depois-<largura>-<tema>.png`: as oito
  capturas de página inteira de Minha conta.
- `media.sha256`: hash das oito capturas.
