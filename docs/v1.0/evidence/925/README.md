# Otimização TypeScript da importação: dispensada (#925)

Nenhuma candidata foi escrita e o motor não mudou. Nas cargas de notas comuns, nem
um motor de custo zero alcança o ganho mínimo de 10% fixado na
[#924](../924/README.md#critérios). Na nota de 300 itens, o maior custo isolado do
`processNfe` vale cerca de 5% do lote, e está dentro do `xml-crypto`, não em
`xml.ts`, `schema.ts` ou `process.ts`.

Os tempos até a persistência e a dispersão são os da #924
([base-1.json](../924/base-1.json) e [base-2.json](../924/base-2.json)); não houve
execução nova de `bench:import`, porque não há candidata a comparar. Daqui é só a
divisão da assinatura, em [signature-split.json](signature-split.json), medida em
18/12/2026 sobre `d116609d`.

## Teto do motor inteiro

Quanto cairia o p50 de `batchMs`, em notas inéditas, se reler e processar o XML
(`worker.readAndProcess`) custasse zero. Cada linha usa a execução da #924 mais
favorável ao motor.

| Carga   |  Lote p50 | Reler e processar p50 |  Teto | Ganho mínimo |
| ------- | --------: | --------------------: | ----: | -----------: |
| `1x20`  |  1.254 ms |                 37 ms |  2,9% |          10% |
| `20x20` | 15.964 ms |     50 ms por arquivo |  6,3% |          10% |
| `1x300` |  2.523 ms |                376 ms | 14,9% |          10% |

Na `20x20`, 6,3% supõe os 20 arquivos em série. Como o processamento corre durante o
envio dos seguintes, o efeito esperado é o de um arquivo só, 0,3%.

Só a `1x300` passa de 10%, e ali o ganho também precisa superar a distância entre as
duas bases, que na #924 foi de 14%.

## Teto de cada custo na nota de 300 itens

`processNfe` isolado leva 280 ms; dentro da action, reler e processar leva 376 ms. A
coluna "direto" desconta do lote o tempo isolado. A "com folga" aumenta cada parte na
proporção 376/280, como se toda a diferença fosse do motor.

| Custo eliminado por completo                                         | Isolado | Direto | Com folga |
| -------------------------------------------------------------------- | ------: | -----: | --------: |
| Buscas `xpath` na nota inteira (`xml-crypto`)                        |  102 ms |   4,0% |      5,4% |
| Cópia da árvore antes da C14N (`xml-crypto`)                         |   59 ms |   2,3% |      3,1% |
| As duas juntas                                                       |  161 ms |   6,4% |      8,5% |
| Montar as árvores da assinatura                                      |   41 ms |   1,6% |      2,2% |
| Tudo fora da assinatura (dois parses, XSD, identidade, normalização) |   61 ms |   2,4% |      3,2% |
| Assinatura inteira                                                   |  220 ms |   8,7% |     11,7% |

Só a última linha, e só com folga, passa de 10%, e ela exigiria não verificar a
assinatura. Mesmo pondo os 96 ms da diferença inteiros nas buscas `xpath`, elas
chegariam a 7,8%; as duas primeiras juntas, a 10,2%, ainda abaixo dos 14% de ruído.

As duas primeiras estão no `xml-crypto`: cortá-las pede patch na biblioteca ou
verificação própria, um risco fiscal que o ganho não paga. As árvores independentes do
original e da referência autenticada ficam como estão.

## Custo residual

É o da #924, sem mudança. Média por nota das duas execuções, dentro da operação:

| Etapa                                   |      `1x20` |     `20x20` |       `1x300` |
| --------------------------------------- | ----------: | ----------: | ------------: |
| Operação inteira                        |      653 ms |    1.002 ms |      2.449 ms |
| Transações do Convex                    | 448 ms, 69% | 765 ms, 76% | 1.260 ms, 51% |
| — gravar os itens (`worker.items`)      |       66 ms |      142 ms |        923 ms |
| — publicar a nota (`operation.publish`) |      120 ms |      210 ms |        105 ms |
| Reler e processar o XML                 |  63 ms, 10% |   53 ms, 5% |   376 ms, 15% |

O custo dominante são as transações, fora do motor e desta issue.

## Fração para a #926

A #926 mantém a assinatura e o DOM dos eventos. O ganho máximo de uma etapa pura é,
portanto, a parte do `processNfe` fora da assinatura: 23% dele com 20 itens e 22%
com 300. Sobre o p50 do lote, com folga:

| Carga   | Motor inteiro | Sem a assinatura | Limite estrito |
| ------- | ------------: | ---------------: | -------------: |
| `1x20`  |          2,9% |         **0,7%** |           1,7% |
| `20x20` |          6,3% |         **1,5%** |           4,3% |
| `1x300` |         14,9% |         **3,2%** |           6,2% |

A conta usa a coluna em negrito. O limite estrito supõe que todo o tempo a mais da
action em relação ao `processNfe` isolado, inclusive ler o arquivo, sumiria junto;
também fica abaixo de 10%.

## Como a assinatura foi dividida

Com notas de 20, 300 e 990 itens, três rodadas no Node 24.22.1 das actions, cada uma em
processo novo, alternando uma execução instrumentada e outra não. Depois do aquecimento,
são 300 amostras por rodada com 20 itens e 100 com 300 e 990. A instrumentada troca `select`, `cloneNode`, `parseFromString` e as demais funções
de `xpath`, `@xmldom/xmldom` e `xml-crypto` por versões cronometradas que descontam o
tempo das chamadas internas. Ela mudou o p50 da assinatura em até 3%. As tabelas usam
a mediana das três rodadas; o JSON traz o p50 e a dispersão de cada uma.

O resultado concorda com o perfil da #924, que não depende dessa instrumentação:
`xpath` é 32% do `processNfe` com 20 e com 990 itens lá, e 33% e 34% aqui.

## Limites

- Notas acima de 300 itens não têm tempo medido até a persistência. O peso do motor
  cresce com o número de itens, então o teto delas é maior que o da `1x300`.
- A reprojeção a partir dos originais também roda o motor e não entra no critério de
  ganho. Ler e calcular (`projection.compute`) leva cerca de 35 dos 106 ms de uma nota de
  20 itens e 380 dos 458 ms de uma de 300: ali, ao contrário da importação, o motor domina
  a nota grande.
- Vale reabrir a conta se as transações ficarem bem mais rápidas, se o `xml-crypto`
  mudar essas buscas, ou se notas de centenas de itens virarem a carga comum.
