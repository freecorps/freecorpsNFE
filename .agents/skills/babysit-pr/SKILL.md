---
name: babysit-pr
description: "Acompanhar uma PR pela revisão e pelo CI até ficar pronta, corrigindo os achados reais. Use quando o dev pedir para acompanhar, vigiar ou fazer babysit de uma PR."
---

# Babysit PR

Fique com a PR até os checks obrigatórios estarem verdes no último commit e
todo achado que chegou ter resposta. Sem argumento, a PR é a da branch atual
(`gh pr view --json number,url`); sem PR, diga e pare.

## Esperar

Nunca escreva o seu próprio laço de polling ou `sleep`. Um watcher por PR:

- **No T3:** trate os checks e comentários atuais, chame `watch_pull_request`
  e termine a vez. Chame `unwatch_pull_request` antes de entregar, bloquear ou
  perguntar algo ao dev.
- **Fora do T3:** rode `gh pr checks <n> --watch --required` em segundo plano
  (Monitor ou `run_in_background`) e releia os comentários quando ele terminar.

Um despertar que não pede ação termina a vez em silêncio, sem "ainda
esperando". Não aja sobre: resumo de bot ainda em andamento, placeholder de
"revisando", check ainda na fila, check opcional que passou. Aja sobre: revisão
concluída, achado inline novo, resposta numa thread sua, check obrigatório que
terminou, qualquer check que falhou, conflito, `main` que andou sobre arquivos
da PR e qualquer pergunta ou pedido.

Se o watch falhar por cota do GitHub, veja
`gh api rate_limit --jq .resources.graphql` e use a REST
(`gh api repos/<dono>/<repo>/pulls/<n>` e `.../commits/<sha>/check-runs`).

## Revisões

Quem comentou, menos você, é a revisão: não espere um revisor por nome, e um
bot que não aparece não é evento. Leia os três fluxos inteiros, paginados:

```bash
gh api repos/<dono>/<repo>/pulls/<n>/comments --paginate --jq '.[] | {id, user: .user.login, path, line, commit_id, body}'
gh api repos/<dono>/<repo>/pulls/<n>/reviews --paginate --jq '.[] | {id, user: .user.login, state, commit_id, body}'
gh api repos/<dono>/<repo>/issues/<n>/comments --paginate --jq '.[] | {id, user: .user.login, updated_at, body}'
```

- Aja só sobre o que é mais novo que o último push. Achado antigo sobre código
  que o push não tocou continua valendo; confira antes de descartar.
- Confira cada achado no código antes de mudar qualquer coisa: bots inventam
  contexto e citam regras que o repositório não aplica.
- Recuse falso positivo ou pedido de pouco valor com motivo escrito e
  evidência, e resolva a thread.
- Responda onde o achado está (thread inline ou comentário da PR), sempre com
  [leaving-pr-comments](../leaving-pr-comments/SKILL.md). Releia a thread
  antes de escrever para não responder duas vezes.
- Mantenha a PR pequena: prove cada correção antes do push, prefira apagar ou
  estreitar código, e teste permanente só se passa na régua de
  [testes.md](../../../docs/desenvolvimento/testes.md). Sugestão que melhora
  algo que a PR não se propôs a tocar vira continuação. Se as correções
  começarem a aumentar a PR de forma relevante, pare e consulte o dev.

## CI

- **Nosso:** compilação, lint, tipos, teste ou snapshot apontando para código
  da branch. Corrija.
- **Infraestrutura:** runner, rede, registro, cota, indisponibilidade do
  Actions. Rode de novo; não mexa em teste nem em configuração de CI. Se
  falhar igual depois de uma ou duas tentativas, pare e relate.

Na dúvida, diagnostique uma vez com `gh run view <id> --log-failed`.

## Base e merge

- Antes de chamar a PR de pronta, rode `git fetch` e olhe a `main`: o watch
  avisa de conflito, não de `BEHIND`. Faça rebase se `BEHIND`, `DIRTY` ou se
  commits novos da `main` tocam arquivos da PR.
- Se outra PR tornou esta obsoleta, pare o watch, relate e pergunte antes de
  fechar.
- Mergeie só com pedido explícito (por exemplo `full-send`). Senão, pare o
  watch e relate: SHA do head, checks, quem revisou, achados aplicados e
  recusados com motivo e o que ficou aberto.
