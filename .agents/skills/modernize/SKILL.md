---
name: modernize
description: "Atualizar uma PR antiga e decidir se ela ainda deve existir. Use quando o dev pedir rebase de uma PR ou 'modernize'."
---

# Modernize

Modernize a ideia, não só a branch. Um rebase limpo não prova que a PR ainda
cabe.

## Limites

- Use um worktree descartável (`bun run worktree`) se o checkout ativo tem
  alterações ou está em uso.
- Modernizar autoriza rebase e push com `--force-with-lease` contra o SHA do
  head anterior ao rebase, só na branch da PR. Nunca mergeia, fecha,
  troca a base nem comenta sem pedido (com pedido, use
  [leaving-pr-comments](../leaving-pr-comments/SKILL.md)).

## Intenção e deriva

Busque a `origin/main` e o head da PR, anote o SHA do head e leia o objetivo,
as revisões e o diff inteiro. Olhe os commits e PRs da `main` desde a
divergência atrás de conflito de conceito:

- o problema já foi resolvido ou substituído?
- mudaram APIs, tipos, schema do Convex, contratos REST ou helpers de acesso?
- o código tocado foi apagado, movido ou simplificado de propósito?
- uma ADR nova em `docs/adr/` decidiu diferente?
- o merge traria de volta um comportamento antigo ou dois jeitos de fazer a
  mesma coisa?

## Escolha o destino antes do push

- **MODERNIZE:** objetivo e forma continuam valendo. Rebase sobre a
  `origin/main`, resolva conflitos preservando a intenção e as invariantes
  novas (se um conflito revela choque de arquitetura, reavalie), confira
  `git range-diff` e o diff final, rode `bun run check:changed` e faça push
  com `--force-with-lease`.
- **REWORK:** o objetivo vale, mas o rebase mecânico manteria o desenho
  errado. Explique a menor reescrita e pare antes do push, salvo se o rework
  foi pedido.
- **CLOSE:** substituída, obsoleta ou não vale o custo. Cite a evidência e
  pare; não faça rebase nem feche sem permissão.

## Relatório

Comece por `MODERNIZE`, `REWORK` ou `CLOSE` e o motivo. Inclua o link da PR,
as mudanças relevantes da `main` ou conflitos de conceito, o resultado do
rebase, do push e dos checks, e a decisão ou lacuna que resta.
