---
name: full-send
description: "Só por invocação do dev: levar uma mudança até a PR mergeada e publicada, conferindo o deploy. Para parar antes do merge, use full-stop."
disable-model-invocation: true
---

# Full send

Faça todo o [full-stop](../full-stop/SKILL.md), passos 1 a 6, e depois mergeie
e confira a publicação. Só o dev dispara esta skill: invocá-la é o pedido
explícito de merge da PR desta tarefa, e merge na `main` é deploy em produção
de `platform/convex` e `apps/console`
([deploy-producao.md](../../../docs/operacao/deploy-producao.md)).

A autorização cobre uma PR, a desta tarefa, aberta por você. Não mergeia PR
de outra pessoa, não aprova PR (`gh` roda com a conta do dono) e não dispara
`Deploy production` à mão.

Só o comando `/full-send` exato é esse pedido. Um nome parecido (`/full-sen`,
`/fullsend`) não autoriza merge: pergunte se o dev quis `full-send` ou
`full-stop` antes de começar.

## 1. Gate de merge

Antes do merge, releia o estado atual e confira o gate do passo 8 de
[manager](../manager/SKILL.md#the-loop-for-every-unit-of-work):

- `Validate` verde no último commit; job que não rodou não é aprovação;
- todo achado respondido e toda thread resolvida;
- sua leitura final do diff inteiro passa, incluindo
  [ui-review](../ui-review/SKILL.md) quando há mudança visual e
  [fiscal-review](../fiscal-review/SKILL.md) quando o diff é fiscal;
- a PR ainda corresponde ao título e a uma preocupação só;
- a branch está atualizada com a `main` ou o merge não traz conflito.

Se um item falhar, volte ao full-stop. Se a PR toca a produção fiscal (liberação
da emissão, `FNFE_ISSUANCE_FISCAL`, captura, workflows `nfse-fiscal.yml` ou
`capture-fiscal.yml`), pare e pergunte mesmo
com tudo verde: o merge publica esse efeito.

## 2. Merge

```bash
gh pr merge <n> --squash
```

Nunca `--admin` nem outro desvio de proteção. Depois de timeout ou resposta
ambígua, leia o estado (`gh pr view <n> --json state,mergeCommit`) antes de
repetir.

## 3. Confira a publicação

Encontre o run de `Deploy production` do commit de merge e acompanhe em
primeiro plano, com prazo de 20 minutos (o timeout da chamada):

```bash
gh run list --workflow deploy.yml --commit <sha do merge> --json databaseId,status,conclusion,url
gh run watch <id> --exit-status
```

Nunca termine a vez esperando o deploy, um monitor ou outro evento em segundo
plano: a notificação pode não voltar, e a tarefa fica sem relatório. Se o
prazo acabar com o run em andamento, siga para o passo 4 e relate o run, o
passo em que está e o que ficou sem conferir.

Um merge que só toca `undeployedPaths` termina com recibo
`state: "unchanged"`: é o resultado esperado, não falha. Quando houve
publicação, confira que `https://nfe.freecorps.com.br/build.json` e
`https://api.nfe.freecorps.com.br/health` servem o SHA do merge.

Run verde não prova a funcionalidade. Quando a mudança tem efeito observável
no hospedado (rota, tela, contrato), confira-o no ar sem escrever dados reais
e registre o que viu no bloco de [test-and-verify](../test-and-verify/SKILL.md).
Deploy vermelho é incidente: reporte ao dev no mesmo turno, com o run e o
passo que falhou. Revert, reexecução ou correção dependem do dev.

## 4. Confira a issue

Quando a PR resolve a issue inteira, confira que ela fechou:

```bash
gh issue view <n> --json state
```

Se continua aberta (o corpo não trazia `Closes #<n>`, por exemplo), feche-a
com um comentário que aponta a PR:

```bash
gh issue close <n> --comment "Resolvida por #<pr>."
```

PR que resolve só parte da issue não a fecha; comente o que entrou e aponte a
issue de continuação aberta no passo 5 do full-stop. Issue que depende de
pessoa não chega ao merge: o full-stop para no comentário com as perguntas.

Depois, `bun run worktree:finish` no worktree concluído. Vale para qualquer
worktree linked, inclusive o criado pelo T3 Code, pelo Codex ou por
`git worktree add`; só o checkout principal fica de fora, e o comando recusa
sozinho. Tarefa que termina sem PR (só verificação, issue já resolvida)
também roda o `finish`: sem commits próprios nem alteração, ele conclui na
hora. Se recusar, relate o motivo em vez de apagar o worktree à mão.

## 5. Relate

A tarefa sempre termina com este relatório, também quando o deploy ainda
roda ou falhou. O relatório do full-stop, mais: SHA do merge, run de deploy e
conclusão (ou o estado em que estava), o que foi conferido no ar e o que não
foi, o estado da issue e se tocou caminho de `.github/CODEOWNERS`.
