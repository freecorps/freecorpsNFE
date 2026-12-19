---
name: full-stop
description: "Levar uma mudança até uma PR provada, revisada e pronta para merge, e parar antes do merge. Use quando o dev disser 'full stop' (mesmo como um 'Full stop.' de ênfase), em briefs de subagente que pedem PR pronta, ou quando o dev quer mergear ele mesmo."
---

# Full stop

Leve a tarefa até uma PR que o dev possa mergear sem reabrir nada, e pare ali.
O merge é do dev: na `main`, ele publica `platform/convex` e `apps/console` em
produção ([deploy-producao.md](../../../docs/operacao/deploy-producao.md)).
Para ir até o merge, o dev invoca [full-send](../full-send/SKILL.md).

## Permissões e limites

- Pode commitar, fazer push, rebase e `--force-with-lease` na branch desta
  tarefa.
- Pode rodar a prova que a mudança pede sem perguntar antes (navegador,
  console local, dev server).
- Na issue da tarefa, pode comentar, aplicar `ready-for-human` e criar as
  sub-issues e a issue de continuação descritas abaixo.
- **Nunca mergeia**, liga auto-merge, entra em fila de merge, faz push na
  `main` ou delega o merge. Também não publica Convex ou Cloudflare nem age no
  fisco.

## 1. Enquadre

Quando a tarefa vem de uma issue, confira se ela ainda existe como problema:

```bash
gh issue view <n> --json state,title,body,comments,labels
gh pr list --state all --search "<n>" --json number,title,state,body
```

Conta só a PR cujo título ou corpo cita `#<n>` como a issue que resolve.
Issue fechada ou PR mergeada que a resolve encerra a tarefa: relate e pare.
PR aberta da mesma issue é trabalho a retomar com [takeover](../takeover/SKILL.md),
não a duplicar.

### Issue que depende de pessoa

Com a label `ready-for-human`, ou quando a entrega depende de algo que só uma
pessoa faz (decisão que ADRs e contratos não resolvem, conta externa, teste
manual), não implemente. Publique na issue um comentário com as perguntas,
cada uma com a sua recomendação, e o material de apoio (tabelas, evidência,
links para o código), via [leaving-pr-comments](../leaving-pr-comments/SKILL.md).
Aplique `ready-for-human` se faltar e termine com o relatório do passo 6.

### Issue de bug

Com a label `bug`, a PR parte do defeito reproduzido:

1. Antes de corrigir, reproduza com um teste que falha: `convex-test` no
   backend, a jornada de `apps/console/e2e/` ou
   [verify-console](../verify-console/SKILL.md) na tela, teste unitário no
   pacote. Sem um laço de reprodução óbvio, use
   [diagnosing-bugs](../diagnosing-bugs/SKILL.md).
2. Não reproduziu com os passos da issue: não corrija às cegas. Comente na
   issue o que tentou (comando, ambiente, resultado), aplique
   `needs-more-info` e termine com o relatório do passo 6.
3. A PR leva o teste, a correção e o bloco de
   [test-and-verify](../test-and-verify/SKILL.md) com a execução vermelha e a
   verde, e responde à seção "Correção repetida" do modelo de PR.
4. A PR cita a issue com `Relacionado a #<n>`, sem `Closes`: o fechamento no
   merge pula a conferência da publicação. Quem confere, pelo
   [full-send](../full-send/SKILL.md#confira-a-publicação), comenta o
   resultado na issue e a fecha. No `full-stop`, quem mergeia é o dev: o
   relatório lembra que essa conferência falta.

### Issue que pede mais de uma PR

Divida-a em sub-issues com [to-tickets](../to-tickets/SKILL.md), uma por PR,
vinculadas à original. Esta tarefa leva só a primeira sem bloqueador.

Escreva em uma ou duas frases o que muda e o que é "pronto". Ambiguidade cara
vai ao dev numa pergunta com recomendação; a barata, você resolve e declara.
Trabalhe numa branch a partir de `origin/main` e rode
`git fetch origin && vp install --frozen-lockfile` antes de começar.

## 2. Implemente

A menor mudança que resolve o objetivo, uma preocupação por PR. Inclua os
testes do comportamento alterado (com o caso negado e o isolamento quando há
acesso) e a documentação que a mudança torna errada. Percorra "Cubra todos os
caminhos" do `AGENTS.md`.

## 3. Prove

Prove cada mudança diretamente com [test-and-verify](../test-and-verify/SKILL.md):
repro antes e depois, checks do repositório e, para o que o usuário vê,
[ui-review](../ui-review/SKILL.md) na interface rodando. Apague testes
temporários que não passam na régua de [testes.md](../../../docs/desenvolvimento/testes.md).
O bloco de verificação entra no corpo da PR e no relatório.

## 4. Revise

### Régua de revisão

Conte as linhas alteradas sem os gerados e o `bun.lock`.

| O diff | Revisão |
| --- | --- |
| Só documentação, ou até cerca de 50 linhas sem código fiscal, de acesso, `platform/convex/`, Worker ou tela | Sua leitura do diff inteiro; os bots da PR completam |
| Caso comum | [sol-loop](../sol-loop/SKILL.md), até 3 rodadas |
| Fiscal, acesso, idempotência, concorrência, Convex ou Worker de produção | [sol-loop](../sol-loop/SKILL.md), até 5 rodadas |

Ponha no brief do revisor a lente do domínio tocado:
[fiscal-review](../fiscal-review/SKILL.md) para XML, valores, chaves,
emissão, captura, eventos ou guarda; `platform/convex/_generated/ai/guidelines.md`
e `convex-reviewer` para `platform/convex/`. Correção vinda da revisão passa
de novo pelo passo 3.

## 5. Abra a PR e acompanhe

Commit em pt-BR por arquivo (`git commit -F`), rebase sobre a `origin/main` e
PR pronta (não draft) com [file-pr](../file-pr/SKILL.md). A PR que resolve a
issue inteira traz `Closes #<n>`, menos a [issue de bug](#issue-de-bug); a
parcial traz `Relacionado a #<n>` e abre a issue de continuação no formato de
[to-tickets](../to-tickets/SKILL.md).

Acompanhe com [babysit-pr](../babysit-pr/SKILL.md) (`watch_pull_request` no
T3). Prove cada correção antes do push. **Subagente delegado** não registra
watch: termina depois do push e de responder ao que já chegou.

## 6. Pare no gate

Confira no GitHub ao vivo: PR aberta, atualizada com a `main` e mergeável,
sem draft nem `WIP:`, auto-merge desligado, checks obrigatórios (`Validate`)
verdes no último commit e todo achado de bot ou pessoa respondido. Pare o
watch e relate, em pt-BR:

- link e título da PR, SHA do head, estado (pronta, esperando pessoa ou
  bloqueada);
- o bloco de verificação, com o que ficou sem prova;
- a revisão: rodadas, achados aplicados e recusados com motivo;
- se toca caminho de `.github/CODEOWNERS`;
- confirmação de que a PR está aberta, não mergeada, e se está em draft.

Um subagente termina com a linha
`PR <URL completa>, head <SHA>, checks e revisões <estado>`.

## WIP quando o dev contesta

Se a PR está aberta e o dev contesta de qualquer forma (discorda, pede
mudança, questiona o diff), antes de investigar ou editar:

1. Converta em draft (`gh pr ready --undo`) e prefixe o título com `WIP:`.
2. Confirme que o auto-merge está desligado. Se já foi mergeada ou fechada,
   pare e relate.
3. Itere em draft. Resolvido e enviado, tire o `WIP:`, marque pronta
   (`gh pr ready`) para CI e bots rodarem e volte ao passo 6.

## Pare e pergunte

Uma pergunta com a recomendação primeiro, seguindo no que não depende dela:

- comando Convex que publica, altera variáveis ou escreve fora do deployment
  local; recurso Cloudflare além do desenvolvimento;
- produção fiscal: liberação da emissão ou da captura, `FNFE_ISSUANCE_FISCAL`,
  workflows `nfse-fiscal.yml` e `capture-fiscal.yml`, chamada real ao fisco;
- credencial, certificado A1, CSC ou serviço pago;
- decisão cara de reverter que ADRs e contratos não resolvem (sugira
  [council](../council/SKILL.md));
- PR que cresce de forma relevante por causa da revisão;
- a mesma falha depois de duas tentativas honestas.
