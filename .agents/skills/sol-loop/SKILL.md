---
name: sol-loop
description: "Revisar uma mudança com um segundo modelo, em rodadas, até os dois concordarem. Use quando o dev disser 'sol loop' ou quando a régua de revisão do orchestrate pedir."
---

# Sol loop

Um segundo modelo revisa o seu diff em rodadas, antes ou depois de abrir a PR.
Satisfaça o revisor com a menor mudança possível e recuse o aumento de escopo.

## Revisor

O GPT Sol mais recente do catálogo (hoje `gpt-6.2-sol`, reasoning `high`), por
`delegate_task` com `role: "review"` no T3, ou um subagente Sol nativo fora
dele, salvo se o dev nomear outro modelo. Um revisor por vez, que não inicia
subagentes. Se o modelo ou a ferramenta faltar, diga qual e pare: não troque
de modelo por conta própria nem declare a revisão feita.

O brief não leva credencial, dado real de cliente nem conteúdo restrito
(`AGENTS.md`, "Credenciais e dados reais").

## Orçamento

- Até 3 rodadas; até 5 para fiscal, acesso, idempotência, concorrência ou
  perda de dados, ou quando o dev pedir.
- Pare antes se uma rodada só traz nits, ou se as suas edições foram só
  documentação, comentário, formatação ou remoção de teste redundante.

## 1. Escopo

Rode `git status --short` e deixe mudanças alheias fora (pare e pergunte se
elas se sobrepõem). Base: `git merge-base HEAD origin/main` depois de
`git fetch origin`, ou `HEAD` para trabalho só não commitado. Rode os checks
da área antes de mandar para revisão.

## 2. Brief

Na rodada 1, envie:

```
Só revisão. Não edite, não commite, não faça push, não comente em PR, não inicie subagentes.
Repositório: <caminho absoluto>
Base: <sha> (diff com `git diff <base> [-- <caminhos>]`, mais os não rastreados de `git status --short`)
Intenção: <1-2 frases>
Fora do escopo: <escopo>
Checks: <resultados; diga o que falta ou já falhava>
Lentes: AGENTS.md ("O que o freecorpsNFE não pode perder") e <fiscal-review, guidelines do Convex ou ui-review, conforme o diff>

Leia o código ao redor. Procure bugs reais, chamadores quebrados e divergência com a intenção.
Ignore estilo, salvo quando esconde bug. Prefira a menor mudança.
Aponte código, guarda ou teste desnecessário (diga se apaga, enxuga ou funde).
Não peça teste para caso raro, polimento de UI ou nit. Só peça teste nomeando a regressão realista e por que os checks atuais não a pegam.

Severidade: blocker (a intenção quebra), should (bug real que chamadores vão encontrar), nit (o resto).
Responda em pt-BR, neste formato:
VEREDITO: APROVA ou MUDANÇAS
S1 [blocker|should|nit] <arquivo>:<linha> <problema>. Correção: <sugestão>
```

## 3. Trate os achados

Confira cada achado e a severidade no código. Caso raro, outro caminho ou
"adicione um teste" sem regressão nomeada é nit, qualquer que seja o rótulo.

- **Concorda:** a menor correção (prefira apagar ou estreitar código a
  acrescentar helper, cache ou opção) e prove que funciona. Teste permanente
  só se passa na régua de [testes.md](../../../docs/desenvolvimento/testes.md).
- **Discorda:** responda com evidência concreta (`arquivo:linha`, teste ou
  saída).
- **Nit ou fora do escopo:** recuse em uma linha e anote como continuação.

Rode os checks de novo e `git diff --shortstat <base>`. Se o diff cresceu de
forma relevante por causa da revisão, pare e consulte o dev.

## 4. Rodadas seguintes

Só há outra rodada se resta um blocker ou `should` aberto, ou se código de
comportamento mudou depois da última revisão. Envie uma tarefa nova (ou siga
o mesmo subagente) com o brief original, o que você corrigiu ou contestou
(com evidência) e o diff desde a última rodada. Peça que o revisor olhe só os
achados abertos e o código alterado, marcando cada ID antigo como `resolvido`
ou `ainda aberto: <motivo>`.

## 5. Termine

- **Aprovado:** nenhum blocker ou `should` aberto no diff atual.
- **Travado ou sem rodadas:** resuma os dois lados em 2 ou 3 linhas cada e
  deixe o dev decidir. Esgotar as rodadas não é aprovação.

Não faça push durante o loop. Chamado pelo `manager`, o push segue o fluxo
dele; fora disso, só com pedido. Ao atualizar uma PR, acrescente ao corpo,
antes da linha de atribuição:

`Revisado com sol-loop: <N> rodadas com <nome do modelo>. Veredito: aprovado.`

Resuma: rodadas, modelo, tamanho do diff antes e depois, o que mudou, achados
recusados e se houve push.
