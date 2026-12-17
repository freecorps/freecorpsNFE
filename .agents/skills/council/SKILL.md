---
name: council
description: "Só por invocação do dev: revisão por três modelos de provedores diferentes, em rodadas até todos aprovarem, ou um parecer sobre uma decisão cara de reverter."
disable-model-invocation: true
---

# Conselho

Três modelos de topo, de provedores diferentes, revisam a mesma coisa sem se
ver. Os pontos cegos de um modelo raramente são os do outro.

## Antes da auditoria

Responda aos comentários pendentes da PR, corrija os problemas já conhecidos e
rode os checks da área. Não corrija código que a mudança vai substituir.

## Cadeiras

Três delegados só de leitura, em paralelo, em reasoning alto, cada um de um
provedor que a sessão oferece (`orchestrator_capabilities`): hoje Claude Opus
e GPT Sol, mais um terceiro provedor quando habilitado. Sem terceiro provedor,
a terceira cadeira é outro modelo de topo do Codex (hoje GPT Astra). Modelos
nomeados pelo dev prevalecem. O brief não
leva credencial nem dado real de cliente.

Todos recebem o mesmo brief: o diff ou a pergunta, a intenção, as cinco
garantias de "O que o freecorpsNFE não pode perder" do `AGENTS.md` e as ADRs e
contratos que tocam o assunto, com caminho.

## Código: `council` ou `council N`

Peça a cada delegado uma nota de 0 a 10 e os achados com `arquivo:linha`.
Diga que apontem testes redundantes ou de pouco valor e que não descontem
pontos pela falta de teste permanente em correção estreita ou polimento de
UI quando a prova foi apresentada.

- Confira cada achado no código assim que chega, mas não edite nada até todos
  terminarem a rodada.
- Corrija os bugs reais e faça novas rodadas até cada delegado chegar a
  `N/10` (sem `N`, até ficar satisfeito).
- Recuse o aumento de escopo: não acrescente teste ou helper para perseguir
  nit ou nota. Se o diff começar a crescer de forma relevante, pare e consulte
  o dev.

## Decisão: pergunta sem diff

Quando a pergunta é uma decisão arquitetural cara de reverter, cada delegado
devolve a opção recomendada, os três maiores riscos dela com fonte, o que o
faria mudar de ideia e a confiança de 1 a 5. Uma rodada; se divergem, mais uma
em que cada um vê as posições dos outros sem identificação. Confira no código
cada afirmação que pesa. Entregue ao dev a recomendação, a divergência que
restou e as perguntas que só ele responde. O conselho recomenda; o dev decide.
Aceita a recomendação, a ADR sai com `domain-modeling` no fluxo normal de PR.

## Relatório

Relate tudo na conversa. Se há PR aberta, edite a descrição (não comente) e
ponha esta tabela antes da linha de atribuição:

```markdown
## Revisão do conselho

Rodadas: 2

| Delegado | Rodada 1 | Rodada 2 |
| --- | --- | --- |
| Claude Opus | 7/10 | 9/10 |
| GPT Sol | 8/10 | 10/10 |
| GPT Astra | 7/10 | 9/10 |
```

Escreva `sem nota` quando um delegado não der nota; nunca invente uma.
