---
name: orchestrate
description: "Coordenar mudanças de comportamento no freecorpsNFE, escolher entre solo, par, equipe e revisão crítica e reunir as provas. Use também para pedidos explícitos de segunda opinião ou trabalho paralelo."
---

# Coordenação no freecorpsNFE

Só o agente principal coordena. Subagentes entregam o encargo em pt-BR e
param. Aplique as regras do [AGENTS.md](../../../AGENTS.md) e da sessão.
O pedido do dev define o limite da entrega, inclusive para commit, push,
PR, merge, deploy e acesso a ambientes. Uma revisão não autoriza publicação.

## Escolha o modo

Respeite a escolha do dev, inclusive de modelo. Aceite pedidos em linguagem
natural ou com o nome da skill, como `/orchestrate par`. Sem indicação,
use o menor modo que cubra o risco.

| Pedido | Modo | Trabalho |
| --- | --- | --- |
| Pergunta, erro de digitação, documentação simples ou pedido solo | Solo | Resolva e confira diretamente. |
| Bug ou funcionalidade que muda comportamento | Par | Um revisor do plano antes da edição. Depois aplique a régua de revisão do resultado. |
| Duas ou mais entregas independentes | Equipe | Combine o contrato, revise o plano e divida a execução entre até três implementadores. Integre e teste o conjunto. |
| Fiscal, dinheiro, acesso, isolamento, idempotência, credenciais ou produção | Crítico | Priorize sobre equipe e par. Revise o plano buscando um contraexemplo e confira o resultado com as provas do domínio. |

Em solo mantenha as verificações de domínio. Em modo crítico só paralelize
escritas com contratos definidos e responsabilidade exclusiva por arquivo.
Na investigação, distribua hipóteses distintas se houver incerteza real.
Para simplificar, peça ao revisor que identifique o que pode sair e qual
teste preserva o comportamento. Uma segunda opinião termina no parecer.

## Respeite o fluxo em andamento

- Se o dev chamou `council` ou `arena`, siga a skill escolhida com suas
  próprias etapas e quantidade de agentes. O conselho recomenda e o dev
  decide. A arena compara candidatos. Preserve as invocações explícitas.
- `manager`, `full-stop` e `full-send` governam a entrega quando aplicáveis,
  sem perguntar o modo ao dev: `manager` revisa pela
  [régua de revisão](#régua-de-revisão), e `full-stop` e `full-send` deixam
  a revisão ao bot da PR. Não os inicie por escolher equipe ou crítico. Aproveite revisões já
  previstas para o mesmo objeto. Em `code-review`, preserve os dois eixos
  e a opção de revisão direta. Um pedido de análise não dispara edições.

## Delegue com contexto suficiente

1. Registre objetivo, limites, contratos, alternativa mais simples, riscos
   e critérios de aceitação. Para o plano, peça objeções com evidência e
   uma alternativa. Para propostas independentes, envie só o problema e
   as restrições. Não mostre a resposta de um agente ao outro.
2. Mantenha o modelo da conversa na coordenação. No T3 consulte
   `orchestrator_capabilities` antes da primeira delegação entre provedores.
   Com Codex, prefira Opus para o plano e Fable para o resultado. Com Claude,
   prefira GPT Astra em sessões separadas. Use o catálogo da sessão e
   `delegate_task` para outro provedor. Para o mesmo provedor, siga a
   ferramenta indicada pela sessão. Um modelo específico pedido pelo dev
   prevalece. Use um modelo intermediário para pesquisa delimitada.
3. Identifique cada encargo como tarefa de subagente, inclusive em outro
   checkout. Envie só contexto permitido, com caminhos, escopo de leitura ou escrita,
   provas esperadas e proibição de redelegar. Não repasse credenciais, dados
   reais ou conteúdo restrito a outro provedor. Para revisar mudanças locais,
   use o checkout atual em leitura. Para implementações paralelas de código,
   use worktrees isolados pelo T3 e siga [worktrees](../../../docs/worktrees.md).
   Verifique a base, pois alterações locais não vão para o novo checkout.
   Se as frentes dependem delas, serialize as edições.
4. Confira objeções no código e nos testes. Incorpore as válidas, explique
   rejeições relevantes e teste premissas incertas. Faça no máximo uma
   réplica ao plano se restar um bloqueio técnico. Leve ao dev decisões
   de produto em aberto. Implemente apenas o escopo autorizado.
5. Para o resultado aplique a [régua de revisão](#régua-de-revisão),
   inclusive dispensas, limites de rodadas e lentes de domínio, sem iniciar
   o fluxo de PR. Use um revisor novo com requisitos, diff completo e
   critérios, sem a justificativa do autor. Se houver dispensa, confira
   diretamente. Verifique pessoalmente os artefatos e as provas da integração.

Se faltar ferramenta, cota ou modelo, diga qual etapa falhou. Não troque
de provedor ou modelo por conta própria. Continue o trabalho independente
permitido, marcando a revisão própria como tal. Se o dev condicionou uma
ação à revisão externa, aguarde essa revisão antes da ação. Entregue uma
síntese das decisões, divergências relevantes, testes e lacunas.

## Régua de revisão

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
de novo pela prova.
