---
name: file-pr
description: "Abrir uma PR concisa, que começa pelo problema e não por um inventário de mudanças, ou redigir a descrição dela. Use quando o dev pedir para abrir, criar ou descrever uma PR."
---

# File PR

Redigir a descrição não autoriza abrir a PR, fazer push ou editar uma PR
existente; siga o escopo já autorizado na sessão.

## Antes de abrir

- Confira se a branch já tem PR (`gh pr view --json number,url,state`). Só
  reaproveite a `OPEN`; falha de acesso não prova que não existe.
- Revise o diff contra a base (`origin/main`, ou a base da PR existente) e
  confira que ele bate com o objetivo: um problema por PR, sem limpeza alheia.

## Título

O título vira mensagem de commit no squash. Aqui: pt-BR, descritivo, sem
prefixo de conventional commit, dizendo por que a mudança importa e não o
mecanismo:

> ❌ `Negocia permessage-deflate no WebSocket`
>
> ✅ `Reduz em 70% o tamanho dos frames do WebSocket com compressão`

## Descrição

Abra pelo problema, numa explicação simples a partir do pedido original do
dev, e depois diga em poucas linhas a solução. Não abra com um inventário:

> ❌ "Remove a herança implícita de workspace de todas as entradas de nova
> thread (atalhos, botões da barra lateral, paleta de comandos). Apaga
> `buildContextualThreadOptions` e o seed de contexto da barra lateral."
>
> ✅ "A preferência 'novo worktree' era ignorada ao abrir threads em
> worktrees existentes. Agora ela sempre vale."

Abaixo da abertura, só o que um revisor precisa:

- **Verificação:** como você provou a mudança (saída do repro, teste
  temporário antes de apagar, capturas antes e depois), com o bloco de
  [test-and-verify](../test-and-verify/SKILL.md) quando houver. Sem teste
  permanente, escreva `Testes mantidos: nenhum` e mostre a prova. Nunca
  invente um "antes" nem chame de verde um CI que não rodou.
- **Visual:** mudança na tela leva captura; movimento ou tempo, um vídeo
  curto. Mudança não óbvia ganha o menor visual que a explica (diff curto,
  árvore, Mermaid).
- **Risco de merge**, quando existe: consumidores, contratos ou dados
  persistidos afetados e se o rollback é barato. Alegação de desempenho segue
  [performance-analysis](../performance-analysis/SKILL.md).
- **Correção repetida**, quando a PR corrige uma classe de defeito que outra
  PR já corrigiu: cite a anterior e a proteção mecânica que entra junto, ou
  por que não cabe (a seção de mesmo nome do modelo de PR).
- **Issue:** `Closes #123` para cada issue resolvida por inteiro; o GitHub
  não reconhece `Fecha #123`. Trabalho parcial usa `Relacionado a #123`, e
  também a issue com label `bug`, que só fecha
  [depois da publicação](../full-stop/SKILL.md#issue-de-bug).

Termine com o modelo e o harness que fizeram a mudança, por exemplo
`Criado com Claude Opus 5.5 no Claude Code.`, incluindo modelos de subagentes
que escreveram parte dela. Use o nome legível que o harness informa, mesmo que
seja mais novo que o seu corte de treino; sem modelo exposto, só o harness.

## Formato e varredura

- Corpo num arquivo UTF-8, passado por `--body-file`, um parágrafo por linha,
  sem quebra manual: o GitHub transforma cada quebra em `<br>`.
- Título e corpo passam por
  `node scripts/public-copy/scan-public-text.mjs <arquivo-título> <arquivo-corpo>`
  antes de abrir ou editar. Reescreva cada achado com dado sintético e releia
  procurando nomes de cliente e de pessoa, que o script não pega.

## Abrir

Abra uma PR pronta, não draft, para os bots rodarem, salvo pedido ou entrega
incompleta. No T3, use `pull_request_create`, que já vincula a PR à thread;
fora dele:

```bash
gh pr create --base main --title "<título>" --body-file <arquivo>
```

Se o `gh pr create` falhar por cota do GraphQL, abra pela REST:
`gh api repos/<dono>/<repo>/pulls -f title=... -f head=... -f base=main -F body=@<arquivo>`.

Se o dev também pediu acompanhamento, siga com [babysit-pr](../babysit-pr/SKILL.md).
Não comente na PR sem necessidade; quando precisar, use
[leaving-pr-comments](../leaving-pr-comments/SKILL.md).
