# Contenção do total de leituras REST (#641)

Medição de 13/12/2026 no Convex local do worktree. A #641 troca a linha por
leitura REST com sucesso em `operationalAudit` por um total por chave, rota e
minuto em `restReadTotals`. Um total é um documento que várias chamadas
atualizam; a medição responde quantos documentos por minuto evitam que
leituras simultâneas da mesma chave se percam por conflito.

## Como foi medido

Com o dev do worktree rodando (`bun run dev`):

```bash
node docs/v1.0/evidence/641/measure.mjs <rótulo> [rodadas] [simultâneas]
```

Cada rodada cria uma chave sintética nova (organização própria), dispara 50
chamadas `GET /v1/capabilities` ao mesmo tempo, abaixo do limite de 60 por
minuto da chave, e conta as linhas `http.*` da chave, os documentos de total e
a soma deles. Entre as variantes, só `READ_TOTAL_LANES` de
`platform/convex/lib/restReadTotals.ts` mudou (o dev publicou de novo a cada
troca); a variante `linha` desligou o total por um instante para gravar uma
linha por chamada, como a `main` fazia. O log do dev contou os
`telemetry_unavailable` de cada variante. Chamadas diretas ao backend local
não trazem IP assinado, então o registro de acesso não entra aqui; ele está
provado em `platform/convex/restTransport.test.ts`.

## Resultado

| Variante (arquivo)                  | Leituras | Perdidas | Documentos por rodada | Mediana por rodada (ms) |
| ----------------------------------- | -------: | -------: | --------------------: | ----------------------: |
| 1 documento (`r1-lanes1.json`)      |      250 |        9 |                     1 |             1.776–2.052 |
| 4 documentos (`r1-lanes4.json`)     |      250 |        0 |                     4 |             1.346–1.531 |
| 4 documentos (`r2-lanes4.json`)     |      500 |        1 |                     4 |             1.187–2.243 |
| 8 documentos (`r2-lanes8.json`)     |      500 |        0 |               8 (16)¹ |               911–1.192 |
| 8 documentos (`r3-lanes8.json`)     |      500 |        0 |                     8 |               865–1.937 |
| Linha por chamada (`r2-linha.json`) |      500 |        0 |   50 linhas, 0 totais |               801–1.907 |

¹ Uma rodada atravessou a virada do minuto e ocupou dois minutos.

Com um documento só, o Convex esgota as retentativas de conflito ("Documents
read from or written to the restReadTotals table changed while this mutation
was being run and on every subsequent retry"), e a chamada fica sem total e
com `telemetry_unavailable` no log. Com quatro documentos ainda houve uma
perda em 750, somando as duas rodadas. Com oito, nenhuma em 1.000, e por isso `READ_TOTAL_LANES` é 8.

As latências são do backend local, com 50 chamadas disputando o mesmo
processo, e variam muito entre rodadas da mesma variante (a linha por
chamada foi de 801 a 1.907 ms de mediana). Não sustentam diferença de
latência entre as variantes; o que a medição sustenta é a contagem de perdas.
O hospedado não foi medido.
