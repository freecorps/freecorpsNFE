---
name: takeover
description: "Assumir trabalho existente e terminá-lo preservando o crédito de quem começou. Use quando o dev pedir para assumir uma PR, branch ou thread de agente, ou pedir um takeover."
---

# Takeover

Você passa a responder por terminar o objetivo original, preservando o crédito
de quem contribuiu. Não defenda uma implementação só porque outro agente já a
construiu.

## Leia a herança

Leia a PR, a branch ou a thread de origem (no T3, `t3_thread_read`), com os
achados de revisão e as correções posteriores do dev. Chegue ao código real e
ao head atual, e conte o trabalho não commitado. A passagem é contexto, não
prova.

## Continue

Para uma PR substituta, traga os commits originais para uma branch nova a
partir de `origin/main` e acrescente as suas correções em commits separados.
Se o dev pediu continuar na mesma PR ou empilhar, faça isso. Não sobrescreva
trabalho alheio nem altere a PR original sem autorização.

Use [modernize](../modernize/SKILL.md) para atualizar a continuação contra a
`main` e a arquitetura atual. Refaça só o necessário para o mesmo objetivo,
simplifique sem perder comportamento ou superfície pretendidos e confira de
novo a PR de origem: ela pode ter avançado enquanto você trabalhava.

## Crédito

Preserve a autoria Git e os `Co-Authored-By` existentes. Credite os
contribuidores no corpo da PR e aponte a PR original. No squash, mantenha o
crédito humano na mensagem de merge, com identidades verificadas (nunca
e-mail adivinhado). Atribuição de modelo não substitui crédito de pessoa.

## Prove e entregue

Verifique a falha original e os fluxos reais com
[test-and-verify](../test-and-verify/SKILL.md); teste com mock verde não prova
a experiência do usuário. Diga o que ficou sem prova.

Quando a entrega inclui PR, siga o [full-stop](../full-stop/SKILL.md) a partir
do passo 3 (abrindo com [file-pr](../file-pr/SKILL.md) e acompanhando com
[babysit-pr](../babysit-pr/SKILL.md)). Respostas no GitHub vão com
[leaving-pr-comments](../leaving-pr-comments/SKILL.md). Mergeie ou feche a PR
original só com autorização.

Relate o que herdou, o que mudou, como verificou, como preservou o crédito e a
decisão que resta.
