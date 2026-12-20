---
title: "Higiene da PR"
description: "Confere que a PR não enfraquece verificações, não traz dado real nem segredo e diz o que foi provado"
type: check
when: "Todas as pull requests"
actions: "Reprovar quando o diff enfraquece teste ou verificação, traz dado fiscal real ou segredo, inclui arquivo solto, ou quando a PR muda código executável sem dizer na seção Prova o que foi testado"
---

# Higiene da PR

1. **Nenhuma verificação enfraquecida.** Reprove `it.skip`, `describe.skip`,
   `test.skip` ou `.only` novos; asserção exata trocada por parcial
   (`toEqual` → `toMatchObject`, contagem exata → `toBeGreaterThan`); timeout
   aumentado para esconder lentidão; regra de `tooling/oxlint-plugin-freecorps/`
   relaxada; teto de `budget.json` aumentado sem o rótulo `budget-increase`;
   exceção nova em `knip.jsonc` ou na varredura pública sem motivo escrito; job
   de CI desligado. Teste novo não usa relógio real nem polling.
2. **Teste que prova o que diz.** Um teste novo de guarda precisa falhar se a
   guarda sumir. Confira se o oráculo cobre o caso que motivou o teste: regex
   que pula elementos (`.*`), comparação `undefined === undefined`, busca que
   não acha a forma `process.env["X"]`, slug que não normaliza acentos.
3. **Dado real e segredo.** Nenhum XML de nota real, CNPJ ou CPF de cliente,
   chave de acesso completa, valor de nota real, certificado, senha, CSC ou
   API key em código, fixture, teste, log, documento ou no texto da PR. Exemplo
   usa os sintéticos de `tests/fixtures/`.
4. **Arquivo solto.** Arquivo sem referência e sem função (rascunho de editor,
   `Untitled`, saída de teste) não entra, principalmente em `.agents/skills/`,
   que é copiado e tem hash em `skills-lock.json`.
5. **Prova.** PR que muda código executável diz na seção "Prova" os comandos e
   testes rodados e o que ficou sem prova. Mudança visual traz captura. PR só
   de documentação ou configuração dispensa números.
