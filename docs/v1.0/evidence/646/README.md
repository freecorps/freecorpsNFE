# Espaço entre os cartões de Minha conta (#646)

Revisão visual de 11/12/2026 no worktree local (`bun run dev`, Convex local),
com a conta sintética de `verify-console` (`seed-account.mjs`, e-mail em
`@development.invalid`). Chromium headless do Playwright, roteiro em
[capture.mjs](capture.mjs). A rodada "antes" usou a árvore sem a correção, no
mesmo commit base; a "depois", com a correção.

## O que foi exercitado

Em 1440 px e 375 px, nos temas Claro e Escuro, abrir `/account` direto pela
URL, esperar o cartão "Excluir conta" e medir a distância entre a borda de
baixo de cada cartão e a de cima do seguinte.

## Resultado

| Combinação   | Antes (px) | Depois (px) |
| ------------ | ---------- | ----------- |
| Claro, 1440  | 0, 0, 0    | 32, 32, 32  |
| Escuro, 1440 | 0, 0, 0    | 32, 32, 32  |
| Claro, 375   | 0, 0, 0    | 32, 32, 32  |
| Escuro, 375  | 0, 0, 0    | 32, 32, 32  |

São quatro cartões (Nome, E-mail de acesso, Verificação em duas etapas e
Excluir conta), logo três intervalos. Os 32 px são `--space-8`, o mesmo `gap`
que `Page` (`.ui-page`) dá aos cartões de Configurações da organização, que
ficam direto dentro dele.

## Não visto

- Configurações da organização não foi medida no navegador nesta rodada; a
  paridade vem da leitura do CSS (`.ui-page { gap: var(--space-8) }`).
- "E-mail atual" com rótulo ao lado do valor em 1440 px e "Salvar nome" ativo
  sem alteração, os dois pontos menores da issue, ficaram fora desta mudança.

## Arquivos

- `antes-<largura>-<tema>.png` e `depois-<largura>-<tema>.png`: as oito
  capturas de página inteira.
- `media.sha256`: hash das oito capturas.
