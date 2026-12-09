---
name: full-stop
description: "Levar uma mudança até uma PR verificada e pronta para merge, acompanhar revisão e CI e parar antes do merge. Use para /full-stop, em briefs de subagente que pedem PR pronta, ou quando o dev quer mergear ele mesmo. Para seguir até o merge e o deploy, o dev invoca full-send."
---

# Full stop

Leve o trabalho até uma PR que o dev possa mergear sem reabrir nada, e pare
ali. O merge é do dev: na `main`, ele publica `platform/convex` e
`apps/console` em produção sem outra aprovação
([deploy-producao.md](../../../docs/operacao/deploy-producao.md)). Para ir até
o merge, o dev usa [full-send](../full-send/SKILL.md).

Pedir `full-stop` autoriza commit, push, abrir a PR, responder e resolver
threads dela, e, na issue da tarefa, comentar, aplicar a label
`ready-for-human` e criar as sub-issues e a issue de continuação descritas
abaixo. Não autoriza merge, fechar PR, publicar Convex ou Cloudflare, nem ação
no fisco.

## 1. Enquadre

Quando a tarefa vem de uma issue, confira antes se ela já foi resolvida:

```bash
gh issue view <n> --json state,title,body,comments
gh pr list --state all --search "<n>" --json number,title,state,body
```

A busca por número também devolve PRs que só mencionam o número por acaso;
conta apenas a PR cujo título ou corpo cita `#<n>` como a issue que ela
resolve.

Issue fechada, ou PR mergeada que a resolve, encerra a tarefa: pare e relate
o que encontrou, sem refazer. PR aberta da mesma issue é trabalho a retomar ou
a perguntar ao dev, não a duplicar.

### Issue que depende de pessoa

Com a label `ready-for-human`, ou quando o levantamento mostra que a entrega
depende de algo que só uma pessoa faz (decisão do mantenedor que ADRs e
contratos não resolvem, painel ou conta externa a que você não tem acesso,
teste manual), não implemente. Pare no levantamento e publique na issue um
comentário com as perguntas, cada uma com a sua recomendação, e o material de
apoio: tabelas, evidências, links para o código. O material fica na issue, não
num arquivo temporário nem só no relatório. Aplique `ready-for-human` se
faltar e termine com o relatório do passo 7, apontando o comentário.

### Issue que pede mais de uma PR

Quando a issue pede mais de uma PR, ou uma PR em outro repositório (upstream,
por exemplo), divida-a em sub-issues com [to-tickets](../to-tickets/SKILL.md)
antes de implementar, uma por PR, vinculadas à issue original. A tarefa leva
só a primeira sub-issue sem bloqueador; as demais ficam para outras tarefas.

Escreva em uma ou duas frases o que muda e a lista do que é "pronto". Leia
as seções do `AGENTS.md` e os contratos, ADRs e skills do domínio tocado.
Ambiguidade cara vai ao dev como uma pergunta com sua recomendação; a barata,
você resolve e declara a leitura escolhida.

Trabalhe numa branch a partir de `origin/main`, nunca na `main`. Num worktree,
`git switch main` falha porque a `main` está aberta no checkout principal.
Rode `git fetch origin && vp install --frozen-lockfile` antes de começar.

O passo termina com o critério de pronto escrito.

## 2. Implemente

Uma preocupação por PR; se a descrição precisa de "também", divida. Inclua
na mesma mudança os testes do comportamento alterado, o caso negado e o
isolamento entre organizações, projetos e empresas quando houver acesso, e a
documentação descritiva que o código altera. Percorra "Cubra todos os
caminhos" e siga "[Como você trabalha](../../../AGENTS.md#como-você-trabalha)"
do `AGENTS.md`.

## 3. Revise o próprio diff

Revise `git diff origin/main...HEAD` com [code-review](../code-review/SKILL.md).
Quando a sessão permite subagentes, um revisor independente lê o diff e o
critério de pronto, sem o seu raciocínio, na medida da régua abaixo.

### Régua de revisão

O revisor custa caro e acha defeito real em código de risco; em diff pequeno
ou só de texto, a leitura final e os bots bastam. Conte as linhas alteradas
sem os arquivos gerados e o `bun.lock`.

| O diff | Subagente revisor |
| --- | --- |
| Só documentação, ou até cerca de 50 linhas que não tocam código fiscal, de acesso, `platform/convex/`, o Worker nem o que o usuário vê | Nenhum: ficam os bots da PR e a sua leitura final |
| Caso comum | Até duas rodadas |
| Fiscal, Convex de produção ou Worker de produção | Até três rodadas |

Em toda faixa, a rodada seguinte só existe depois de outra que achou defeito
bloqueador, já corrigido; a rodada limpa encerra a revisão.

Escolha o modelo pelo papel:

- o mais capaz implementa e revisa código de risco;
- um intermediário revisa documentação, pesquisa e acompanha o CI;
- o mais leve tria comentários de bot.

Some a lente do domínio:

| O diff toca | Carregue |
| --- | --- |
| XML, valores, chaves, emissão, captura, eventos ou guarda fiscal | [fiscal-review](../fiscal-review/SKILL.md) |
| Algo que o usuário vê no console ou no site | [ui-review](../ui-review/SKILL.md) |
| Código em `platform/convex/` | `convex-reviewer` e `platform/convex/_generated/ai/guidelines.md` |

Leia o código por trás de cada achado. Corrija os reais; registre o motivo
dos descartados. O passo termina quando a sua leitura nova não traz achado
real e as rodadas da régua se esgotaram ou voltaram limpas.

## 4. Verifique

Siga [test-and-verify](../test-and-verify/SKILL.md) e produza o bloco de
verificação. Ele entra no corpo da PR e no relatório final.

## 5. Abra a PR

Commit com mensagem em pt-BR por arquivo (`git commit -F`), push e PR com
[file-pr](../file-pr/SKILL.md). A PR que resolve a issue inteira traz
`Closes #<n>` no corpo; o GitHub não reconhece "Fecha #<n>". Quando o host T3
oferecer `link_pull_request`, vincule a PR logo depois de criá-la.

PR que resolve só parte da issue traz `Relacionado a #<n>` e abre a issue de
continuação com o que falta, no formato de ticket de
[to-tickets](../to-tickets/SKILL.md) e como sub-issue da original. O corpo da
PR e o relatório apontam essa issue; o resto não fica só no corpo da PR.

## 6. Acompanhe

Use [babysit-pr](../babysit-pr/SKILL.md) até os checks obrigatórios ficarem
verdes no último commit e todo achado ter resposta. Correções da revisão
passam de novo pelos passos 3 e 4 antes do push.

**Subagente delegado** não registra watch nem faz polling de PR: termine
depois do push e de responder ao que já chegou, e devolva ao pai o estado
pendente.

## 7. Pare

O fim é o relatório, não o merge. Em pt-BR:

- link e título da PR, SHA do head;
- estado dos checks e das revisões, achados aplicados e descartados com motivo;
- o bloco de verificação, com o que ficou não comprovado;
- se a PR toca um caminho de `.github/CODEOWNERS`;
- o que falta para o merge, ou "pronta para merge".

Um subagente termina com a linha:
`PR <URL completa>, head <SHA>, checks e revisões <estado>`.

## Pare e pergunte

Uma pergunta concisa com recomendação, seguindo no que não depende dela
([entrega parcial](../../../AGENTS.md#como-você-trabalha)):

- comando Convex que publica funções, altera variáveis ou escreve fora do
  deployment local do worktree; recurso Cloudflare além do desenvolvimento;
- qualquer coisa da produção fiscal: liberação da emissão ou da captura,
  `FNFE_ISSUANCE_FISCAL`, workflows `nfse-fiscal.yml` e `capture-fiscal.yml`
  ou chamada real ao fisco;
- credencial, certificado A1, CSC ou serviço pago;
- decisão que ADRs e contratos não resolvem e é cara de reverter
  (considere `council`);
- a mesma falha depois de duas tentativas honestas.
