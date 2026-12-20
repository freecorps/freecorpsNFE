# Etapa da NF-e em WebAssembly: dispensada (#926)

Nenhum protótipo foi escrito e o motor não mudou. Se todas as etapas do `processNfe` fora
da assinatura custassem zero, o p50 do lote cairia no máximo 3,2% nas cargas da
[#924](../924/README.md#critérios) e 4,0% numa nota de 990 itens, o limite do leiaute. O
ganho mínimo é 10%. Uma etapa só, como a issue propõe, ganha menos ainda.

## A conta

Queda do p50 de `batchMs`, em notas inéditas. A segunda coluna foi recalculada dos JSONs da
#924 e da [#925](../925/README.md#fração-para-a-926), e confere com a da #925. As demais vêm de
medição nova, em [in-action.json](in-action.json), com as etapas cronometradas dentro da action
Node do Convex local.

| Carga   | Estimativa da #925 | Medido na action | Pior caso | Só a segunda leitura |
| ------- | -----------------: | ---------------: | --------: | -------------------: |
| `1x20`  |               0,7% |             0,4% |      0,8% |                 0,2% |
| `20x20` |               1,5% |             0,9% |      1,6% |                 0,4% |
| `1x300` |               3,2% |             3,0% |      4,5% |                 1,3% |
| `1x990` |                  — |         **4,0%** |      4,9% |                 1,6% |

"Pior caso" divide a amostra mais lenta dessas etapas pelo lote mais rápido. A `20x20` supõe os
20 arquivos em série, o que favorece o motor.

## Por que uma etapa só ganha menos

- **XSD:** já roda em WebAssembly, pela `libxml2-wasm`.
- **Primeira leitura:** devolve a árvore DOM que a identidade e o XSD do detalhe do evento usam.
  Trocá-la mantém o DOM ou repete a divergência do protótipo descartado no #922.
- **Segunda leitura, da referência assinada:** é a única etapa cara cuja árvore não sai da
  função. É a última coluna da tabela, ainda sem descontar as cópias entre JavaScript e Wasm.
- **Identidade e normalização:** somam 16 ms dos 8.185 ms do lote com 990 itens.

## Limites deixados pela #925

- **Acima de 300 itens.** Com 990, o lote leva 8.185 ms e reler e processar o XML, 1.643 ms
  (20%). Desses, 1.268 ms são a assinatura, que a issue mantém intacta, e 329 ms, todo o resto. A
  fração cresce com a nota, mas o leiaute para em 990.
- **Reprojeção.** O motor leva 94% dos 1.689 ms de uma nota de 990 itens, mas a maior parte é
  assinatura. Zerar o resto economizaria 19% (329 ms) com 990 itens, 16% (96 ms) com 300 e 4%
  (6 ms) com 20; só a segunda leitura, 8%, 7% e 2%. A reprojeção roda em segundo plano, depois de
  a nota estar publicada, e não entra no critério de ganho. Não paga um segundo parser fiscal.

## Como foi medido

Em 18/12/2026, sobre `bc2f9b0f`, na máquina e no Node da #924: duas rodadas de aquecimento e dez
medidas por carga, sem falha nas cargas comuns. `processNfe` recebeu marcas de tempo entre as
etapas, impressas no log da action, e uma cópia do harness da #924 as leu. Nada disso foi
versionado, e o protocolo não mudou.

- A `1x990` rodou separada e aceitou o erro então conhecido de `verifiedContent`
  ([#924](../924/README.md#defeito-encontrado), corrigido na #940), que ocorria na gravação do conteúdo. As novas
  tentativas dele podem cair dentro do lote e alongá-lo.
- A máquina estava mais lenta que na #924: o p50 do lote ficou de 10% a 27% acima. Estes tempos
  servem para a proporção entre as etapas e o lote, não para comparar revisões.

## O que fica para a #927

Nenhuma candidata viável em WebAssembly ou TypeScript. Os únicos custos grandes do motor estão na
assinatura, dentro do `xml-crypto`. Pela divisão da #925, as buscas `xpath` e a cópia da árvore
somariam cerca de 11% do lote com 990 itens, mas essa não é uma carga do protocolo, e cortá-las
pede mexer na verificação da assinatura. Vale refazer a conta se as transações do Convex, que
dominam o lote, ficarem bem mais rápidas.
