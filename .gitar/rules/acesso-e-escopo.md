---
title: "Acesso e escopo no servidor"
description: "Confere que cada função Convex nova ou alterada checa acesso no servidor e não vaza dado de outra organização, projeto ou empresa"
type: check
when: "PRs que adicionam ou mudam query, mutation, action ou rota HTTP em platform/convex/, ou mudam platform/convex/lib/*Access.ts, platform/convex/keys.ts, platform/convex/http.ts, platform/convex/rest.ts, platform/convex/*Rest.ts ou apps/console/auth-proxy.ts"
actions: "Reprovar quando uma função pública lê ou escreve dado antes de um helper de acesso, aceita id do cliente como prova de acesso ou pode devolver dado fora da concessão; citar caminho:linha e o chamador que explora"
---

# Acesso e escopo no servidor

Aplique as seções 1 e 4 do `AGENTS.md` ("O servidor manda" e "Pessoas,
projetos e empresas têm escopos distintos") ao diff. Para cada função pública
nova ou alterada (query, mutation, action, rota REST), confira:

1. **Helper antes do dado.** Um helper de `platform/convex/lib/*Access.ts`
   roda antes do primeiro `ctx.db`, `ctx.storage` ou `ctx.run*`. Função
   interna (`internal*`) só é exceção quando todo chamador já checou.
2. **Seletor não é prova.** `organizationId`, `projectId`, `companyId` e ids
   de documento vindos do cliente só selecionam. O servidor carrega o registro
   e confere que ele pertence ao escopo de quem chama.
3. **API key.** Respeita escopo, ambiente e concessão ativa da empresa,
   inclusive em download, resposta deduplicada, listagem paginada e webhook.
   Uma redução de concessão vale para chaves já emitidas.
4. **Recusa sem revelar.** Recurso de outra organização ou empresa responde
   como inexistente, sem diferença de corpo ou cabeçalho que revele que existe.
5. **Papel.** `viewer` e `operator` não ganham escrita por um caminho novo;
   login sem membership não acessa nada.
6. **Prova.** Para acesso novo, aponte o teste do caso negado e do isolamento
   entre organizações, projetos e empresas. Uma rota REST nova precisa entrar
   em `platform/convex/restIsolation.test.ts`, e uma função pública nova em
   `platform/convex/publicSurface.test.ts`.

Use a skill `convex-authz` como checklist complementar. Não rode comandos.

## Exceções

Passe sem comentário em PRs só de teste, documentação ou console sem mudança
de função Convex.
