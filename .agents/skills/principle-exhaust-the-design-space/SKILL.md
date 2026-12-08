---
name: principle-exhaust-the-design-space
description: "Diante de uma interação de interface ou decisão de arquitetura sem precedente no projeto, construir duas ou três alternativas concorrentes e compará-las lado a lado antes de escolher. Use quando a primeira ideia seria a única considerada."
---

# Explorar o espaço de design

A primeira solução que vem à cabeça raramente é a melhor, e só dá para saber
comparando. Quando a decisão não tem precedente no projeto, construa duas ou
três alternativas de verdade antes de se comprometer com uma. Origem e
adaptações estão em
[EXTERNAS.md](../EXTERNAS.md#sincronização-de-skills-em-08122026).

## Quando aplicar

- Interação nova no console, sem componente ou padrão equivalente em
  `apps/console/src/ui/` ou em [DESIGN.md](../../../DESIGN.md).
- Decisão de produto em que a experiência depende da sensação de uso, não só
  da lógica: ritmo de um fluxo, densidade de uma tabela, como um estado
  aparece.
- Interface de módulo ou contrato público difícil de mudar depois.

Quando já existe precedente, siga o precedente. Variar o que já está decidido
só cria inconsistência.

## Como fazer

1. Escreva em uma frase a pergunta que as alternativas respondem.
2. Construa as alternativas de modo que difiram no ponto em disputa, não em
   detalhes. Para interface, use [prototype](../prototype/SKILL.md); para
   interface de módulo, o roteiro de
   [codebase-design](../codebase-design/DESIGN-IT-TWICE.md).
3. Compare lado a lado com os mesmos dados, larguras e estados. Dados reais
   não entram: use dados sintéticos com o formato real.
4. Escolha, registre por que as outras perderam e descarte os protótipos.

Se a decisão for cara de reverter e envolver arquitetura, considere
[council](../council/SKILL.md), que só o dev invoca.
