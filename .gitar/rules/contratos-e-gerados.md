---
title: "Contratos, arquivos gerados e documentação"
description: "Confere que arquivos gerados mudam só pela fonte e que contrato, fluxo ou operação alterados atualizam a documentação na mesma PR"
type: check
when: "PRs que mudam platform/convex/_generated/, docs/v1.0/openapi.json, docs/v1.0/API-REFERENCE.md, packages/sdk/src/resources.ts, packages/contracts/src/, platform/convex/schema.ts, validators de funções públicas, rotas REST, eventos de webhook, comandos de package.json ou tarefas de vite.config.ts"
actions: "Reprovar quando um arquivo gerado muda sem a fonte correspondente, quando o contrato público quebra sem versão maior, ou quando um nome, comando ou fluxo renomeado ou removido continua citado em docs, e2e ou runbooks"
---

# Contratos, arquivos gerados e documentação

Siga "As três formas de se machucar" (item 2) e "Cubra todos os caminhos" do
`AGENTS.md`.

1. **Gerado muda pela fonte.** `platform/convex/_generated/` sai do Convex;
   `docs/v1.0/openapi.json`, `docs/v1.0/API-REFERENCE.md` e
   `packages/sdk/src/resources.ts` saem de `packages/contracts` por
   `bun run contracts:generate`. Um desses arquivos mudar sem a fonte mudar é
   edição à mão.
2. **Contrato público.** Código de erro público novo, valor novo de enum de
   webhook, campo removido ou entrada que passa a aceitar tipo mais largo
   exigem versão maior do contrato e do SDK. Confira serializers, telas,
   webhooks, SDK e exemplos (`examples/`).
3. **Documento na mesma PR.** Mudou contrato, fluxo ou operação: o documento
   em `docs/plataforma/`, `docs/operacao/` ou `docs/desenvolvimento/` muda na
   mesma PR.
4. **Renomear ou remover propaga.** Quando um rótulo do console, comando de
   `package.json`, tarefa de `vite.config.ts` ou título de seção muda ou sai,
   procure o nome antigo em `apps/console/e2e/`, `apps/docs/content/`,
   `docs/` e nos runbooks. Citação que sobrou é achado.
5. **Marcador de prova.** Um `(prova: arquivo › "título")` novo ou alterado em
   documento precisa citar um teste que afirma a regra da frase, não só um
   teste que existe.

## Exceções

Passe sem comentário em refatoração interna, correção que restaura
comportamento já documentado e PRs só de teste.
