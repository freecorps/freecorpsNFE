# Tempo da importação de NF-e até a conclusão (#924)

Referência das etapas #925 a #927 do mapa #922. Em notas comuns o custo
dominante são as transações do Convex, não o motor fiscal: num lote de 20 notas
de 20 itens, reler e processar o XML leva 51 ms dos 1.344 ms entre confirmar um
arquivo e a nota ficar publicada.

Medido em 18/12/2026 na revisão `333b7a67` da branch, que tem o mesmo backend e
o mesmo `packages/fiscal-nfe` de `2dea1aea`. Duas execuções completas e seguidas
da mesma revisão, sem falha: [base-1.json](base-1.json) e
[base-2.json](base-2.json), com ambiente, amostras, dispersão (`spreadPct`),
p50, p95, p99, CPU e memória de cada etapa. O perfil está à parte, em
[profile.json](profile.json).

## Como repetir

```bash
bun run worktree:setup     # uma vez no worktree; pare o `bun run dev` antes de medir
bun run bench:import       # cerca de 25 minutos, sem outra carga na máquina
bun run bench:import --profile
```

Para julgar uma candidata, commite-a e rode quatro execuções na ordem base,
candidata, candidata, base, na mesma máquina. `base-1.json` e `base-2.json` são
o agregado e não entram na comparação, que lê o bruto gravado em
`.ci-results/import-bench/`:

```bash
bun run bench:import --compare --base a.json,d.json --candidate b.json,c.json
```

A comparação só vale com a mesma máquina, o mesmo protocolo, árvore limpa,
execuções completas e nenhuma falha. A equivalência fiscal se confere à
parte, com `bun run xml:oracle --candidate <módulo>`.

## Critérios

Fixados em `scripts/lib/import-bench/protocol.ts` antes de existir candidata, a
partir de um piloto da mesma revisão medida duas vezes.

| Critério                                                          | Limite                                         |
| ----------------------------------------------------------------- | ---------------------------------------------- |
| Ganho mínimo: p50 do lote (`batchMs`), notas inéditas             | −10%, e acima da distância entre as duas bases |
| p50 da nota disponível (`availableMs`), em toda carga             | +5%                                            |
| p95 da nota disponível, só na carga `20x20`                       | +15%                                           |
| Pico de memória do backend, do executor e de `processNfe` com 990 | +10%                                           |

`batchMs` vai do pedido do lote à transação que o conclui; `availableMs`, da
confirmação do arquivo à transação que publica a nota. As cargas são `1x20`
(1 arquivo de 20 itens, 40 rodadas), `20x20` (20 arquivos, 10 rodadas) e `1x300`
(1 arquivo de 300 itens, 10 rodadas), cada uma com notas inéditas e depois com
os mesmos bytes repetidos. Duas rodadas de cada carga são descartadas como
aquecimento.

## Resultado

Notas inéditas, as duas execuções juntas, em ms:

| Carga   | Lote p50 | Nota disponível p50 / p95 | Documentos/s | Reler e processar o XML p50 | Parte da nota disponível |
| ------- | -------: | ------------------------: | -----------: | --------------------------: | -----------------------: |
| `1x20`  |    1.256 |               733 / 1.500 |         0,71 |                          37 |                     5,0% |
| `20x20` |   16.271 |             1.344 / 2.250 |         1,23 |                          51 |                     3,8% |
| `1x300` |    2.654 |             1.995 / 4.982 |         0,29 |                         377 |                    18,9% |

- **Onde o tempo vai.** Dentro da operação, que exclui a confirmação e a fila
  contadas na tabela, as transações do Convex levam 69%, 76% e 51% do tempo nas
  três cargas; reler e processar o XML, 10%, 5% e 15%. São somas das duas
  execuções (`mean` × `n` de cada etapa sobre `operation.total`), não p50. Na
  `1x20`, uma única pausa em `base-2` leva a parte do XML de 6% para 10%. Na nota
  de 300 itens, só gravar os itens leva cerca de 700 ms.
- **CPU.** Na `20x20`, o backend do Convex gasta 3.248 ms por documento e o
  executor Node, onde o motor roda, 46 ms. O número do backend inclui os laços
  dos componentes, que seguem acordados durante a janela.
- **Memória.** Pico de 1.157 MiB no backend, 326 MiB no executor e 746 MiB em
  `processNfe` isolado com 990 itens.
- **Lote de 20.** O cliente da medição envia um arquivo depois do outro, e esse
  envio ocupa 93% de `batchMs`. O motor quase não aparece ali.
- **`processNfe` isolado.** p50 de 4,3 ms (1 item), 20 ms (20), 92 ms (100),
  280 ms (300) e 965 ms (990). A assinatura leva cerca de 80% com 20 itens e 77%
  com 990; XSD e normalização, menos de 4% juntos a partir de 20 itens. No perfil, `@xmldom/xmldom` e
  `xpath` somam 77% do tempo.
- **Partida fria.** A primeira nota depois de subir o backend fica disponível em
  3.059 ms, contra 734 ms aquecida. Num processo Node novo, carregar o pacote
  leva 74 ms e a primeira nota de 20 itens, 80 ms.
- **Reprojeção a partir dos originais.** 106 ms por nota de 20 itens e 458 ms
  com 300.

O teto do motor sai da tabela: eliminar por completo a releitura e o
processamento reduziria o p50 do lote em 3% na `1x20`, 0,3% na `20x20` e 14% na
`1x300`. Só a nota grande permite alcançar o ganho mínimo, e quase todo o
`processNfe` teria de sumir.

## Ruído entre as duas execuções

O p50 de `availableMs` variou até 1,6% e a memória, até 3%. O p50 de `batchMs`
variou até 3,1% nas cargas `1x20` e `20x20`, mas 15% na `1x300`: algumas rodadas
têm uma pausa de cerca de 2 s do backend local, de causa não apurada. Nessa
carga a comparação exige ganho maior que a distância entre as bases, então pode
não reconhecer um ganho real perto de 10%.

## Defeito encontrado

Na nota de 400 itens ou mais, `importProcessing.verifiedContent` estoura os
16 MiB de leitura por função do Convex (passou com 350, falhou com 400, 450, 500
e 990). `clearInlineContent` apagava os itens um a um e, para achar o dono de cada
um, `fiscalOwner` relia a versão inteira, que ainda carrega o conteúdo inline. A
importação concluía e nada se perdia, mas a cópia inline não era removida, e o
gravador falhava nas 3 tentativas. É por isso que a carga grande tem 300 itens, e
não os 990 do leiaute.

Corrigido depois desta medição, na #940: o dono é lido uma vez por versão, e a nota
de 990 itens termina verificada e sem a cópia, com 3,4 MiB lidos no Convex local. As
versões que ficaram presas antes disso são reparadas pelo
[procedimento](../../../operacao/compactacao-documentos.md#encontrar-e-reparar).

## O que a medição não cobre

- O ambiente hospedado: rede, CPU e isolamento são outros, e os tempos daqui só
  comparam revisões na mesma máquina.
- Entrega de webhook pela rede (`WEBHOOK_MODE=disabled`) e eventos `document.*`.
- Captura, importação pelo painel, eventos de NF-e, notas recusadas e falhas
  provocadas. Conflitos de transação repetidos pelo Convex são contados em
  `conflictsRetried`.
- Várias organizações importando ao mesmo tempo e banco com muitos documentos.
- Notas acima de 300 itens até a persistência; só `processNfe` vai a 990.
- As etapas de `processNfe` são chamadas da referência, medidas fora dele: uma
  candidata que funda etapas se julga pelo total e pelo perfil.
- Com menos de 100 amostras, p99 é o próprio máximo (veja `n`).
- O custo do stream de logs, igual nos dois lados. CPU e memória do Convex só
  são lidas no Windows.
