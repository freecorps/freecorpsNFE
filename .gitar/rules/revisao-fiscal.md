---
title: "Revisão fiscal"
description: "Aplica a skill fiscal-review a PRs que tocam valores, documentos, emissão NFS-e, captura, certificados ou guarda"
type: check
when: "PRs que mudam código executável em packages/fiscal-core/src/, packages/fiscal-nfe/src/, packages/fiscal-nfse/src/, platform/convex/issuance*, platform/convex/lib/issuance*, platform/convex/capture*, platform/convex/lib/siteCapture*, platform/convex/certificate*, platform/convex/imports*, platform/convex/documents*, platform/convex/retention*, platform/convex/cold*, platform/convex/lib/originalStore.ts ou platform/convex/lib/retentionClasses.ts"
actions: "Carregar e seguir a skill fiscal-review sem rodar comandos; reprovar só com achado da classe Bloqueia ou Corrigir, com caminho:linha e cenário"
---

# Revisão fiscal

1. Carregue e siga a skill `fiscal-review` (`.agents/skills/fiscal-review/`),
   lendo `regras-por-area.md` para cada área que o diff toca. Não rode
   comandos: onde a skill pede uma prova, aponte o teste que a daria.
2. Pule diffs só de comentário ou formatação.
3. Reprove só com achado das classes **Bloqueia** ou **Corrigir** da skill,
   cada um com `caminho:linha`, a regra e a fonte (`AGENTS.md`, contrato em
   `docs/plataforma/` ou ADR) e o cenário que produz o erro fiscal.
   **Observação** não reprova.
4. Diga também o que o diff afirma e só a evidência real do fisco provaria:
   transporte simulado prova o comportamento local, não a autorização.
