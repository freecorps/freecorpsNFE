---
name: full-send
description: "Só por invocação do dev: levar a tarefa sem supervisão até a PR mergeada e publicada, conferindo o deploy. Para parar antes do merge, use full-stop."
disable-model-invocation: true
---

# Full send

Leve a tarefa de onde está até uma PR mergeada, sem ninguém olhando. Merge na
`main` é deploy em produção de `platform/convex` e `apps/console`
([deploy-producao.md](../../../docs/operacao/deploy-producao.md)).

Só o comando `/full-send` exato dá essa autonomia. Um nome parecido
(`/full-sen`, `/fullsend`) não autoriza merge: pergunte se o dev quis
`full-send` ou `full-stop`.

## Permissões

Tudo que o [full-stop](../full-stop/SKILL.md#permissões-e-limites) permite,
mais o merge da PR desta tarefa, aberta por você, quando o gate abaixo passa.
Não mergeia PR de outra pessoa, não aprova PR (`gh` roda com a conta do dono)
e não dispara `Deploy production` à mão.

## Passos

1. **Entregue a PR:** faça os passos 1 a 4 do [full-stop](../full-stop/SKILL.md).
   A revisão é a do bot da PR, como lá.
2. **Confira o gate**, abaixo, no último commit.
3. **Mergeie:** `gh pr merge <n> --squash`, nunca `--admin`. Depois de
   timeout ou resposta ambígua, leia `gh pr view <n> --json state,mergeCommit`
   antes de repetir.
4. **Confira a publicação** (seção abaixo).
5. **Feche a issue e o worktree** (seção abaixo).
6. **Relate.**

## Gate de merge

Tudo verdadeiro no último commit:

- a prova cobre cada mudança do diff;
- checks obrigatórios (`Validate`) verdes; job que não rodou não é aprovação;
- bots terminaram e cada achado foi corrigido ou recusado com motivo;
- nenhuma pessoa pede mudança;
- a branch está atualizada com a `main` e mergeável (`BEHIND` ou `DIRTY`:
  rebase e prove de novo).

Se a PR toca a produção fiscal (liberação da emissão NFS-e, da
captura de NF-e ou da captura de NFS-e, `FNFE_ISSUANCE_FISCAL`,
`FNFE_CAPTURE_*`, `FNFE_MANIFEST_FISCAL`, `nfse-fiscal.yml`,
`capture-fiscal.yml`), pare e pergunte mesmo com tudo verde: o merge publica
esse efeito.

## Confira a publicação

Acompanhe em primeiro plano o run de `Deploy production` do commit de merge,
com prazo de 20 minutos:

```bash
gh run list --workflow deploy.yml --commit <sha do merge> --json databaseId,status,conclusion,url
gh run watch <id> --exit-status
```

Não termine a vez esperando o deploy em segundo plano. Se o prazo acabar,
relate o run e o passo em que está. Um merge que só toca `undeployedPaths`
termina com recibo `state: "unchanged"`, o resultado esperado. Quando houve
publicação, confira que `https://nfe.freecorps.com.br/build.json` e
`https://api.nfe.freecorps.com.br/health` servem o SHA do merge.

Run verde não prova a funcionalidade. Quando a mudança tem efeito observável
no hospedado (rota, tela, contrato), confira-o no ar sem escrever dados reais.
Deploy vermelho é incidente: reporte ao dev no mesmo turno, com o run e o
passo que falhou; revert ou reexecução dependem dele.

PR de [issue de bug](../full-stop/SKILL.md#issue-de-bug): confira também que
nenhuma issue aberta com label `deploy-alert`, `ci-alert` ou `uptime-alert`
([monitoramento.md](../../../docs/operacao/monitoramento.md)) nasceu ou foi
comentada depois do merge. Sem alerta, comente na issue do bug a PR, o run de
deploy, o SHA servido (ou o recibo `unchanged`, quando nada foi publicado) e a
ausência de alerta, e feche-a. Se houver alerta, deixe a issue aberta
(reabra-a se já fechou), com o link dele, e relate.

## Issue e worktree

A issue de bug segue só a regra da seção anterior. Nas outras, quando a PR
resolve a issue inteira, confira que ela fechou
(`gh issue view <n> --json state`). Se continua aberta, feche com um
comentário que aponta a PR. PR parcial não fecha a issue: comente o que entrou
e aponte a issue de continuação.

Depois, `bun run worktree:finish` no worktree concluído (no T3,
`--no-sweep`). Se recusar, relate o motivo em vez de apagar à mão.

## Relate

Sempre, também quando o deploy ainda roda ou falhou: link da PR, SHA do merge,
prova, revisão, run de deploy e conclusão, o que foi conferido no ar e o que
não foi, o estado da issue, se tocou `.github/CODEOWNERS` e as decisões que
você tomou sozinho.

## Quando perguntar

Bloqueado (não consegue provar, o gate não passa, objetivo ambíguo, PR
obsoleta, ação fora do escopo como produção fiscal ou apagar dados): pare o
watch e pergunte com a ferramenta de pergunta, com o link da PR, o bloqueio e
as opções, recomendação primeiro. Todo o resto você decide e lista no
relatório.
