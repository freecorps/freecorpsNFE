# Custo das transações da importação (#947)

Metade do tempo das transações curtas da importação era carregar código que elas
não usam. Tirar o Better Auth e o zod desse caminho reduziu o p50 do lote em 35%,
22% e 27% nas três cargas da [#924](../924/README.md), sem juntar, remover nem
adiar transação.

Medido em 19/12/2026, na ordem base, candidata, candidata, base, sem falha:
[base-1.json](base-1.json), [candidate-1.json](candidate-1.json),
[candidate-2.json](candidate-2.json) e [base-2.json](base-2.json). A base é
`7d8118dc`. A candidata, `a481f972`, é o commit desta mudança antes do rebase sobre a
#948, que não foi medido.

## Resultado

p50 em ms das duas execuções de cada lado juntas, em notas inéditas:

| Carga   | Lote antes → depois |  Ganho | Distância entre as bases | Nota disponível antes → depois |
| ------- | ------------------: | -----: | -----------------------: | -----------------------------: |
| `1x20`  |         1.342 → 871 | −35,1% |                     6,9% |             781 → 499 (−36,1%) |
| `20x20` |     17.439 → 13.690 | −21,5% |                     3,4% |         1.436 → 1.143 (−20,5%) |
| `1x300` |       2.754 → 2.003 | −27,3% |                     1,4% |         2.161 → 1.620 (−25,1%) |

Todos os critérios da #924 passaram. Os conflitos na `20x20` ficaram na mesma ordem de
grandeza.

**A primeira base rodou com ruído.** Outros processos da máquina chegaram a 95% de CPU em
algumas rodadas de `base-1` (`otherCpuPct`, p95 de 39% a 46% em notas inéditas, contra até 5%
nas outras três execuções), o que favorece a candidata. Contra a `base-2` sozinha, o p50 do
lote cai 34%, 21% e 26%, e o da nota disponível, 34%, 19% e 24%: o ganho se mantém. A CPU do
backend por documento, também só contra a `base-2`, cai cerca de 40% na `1x20` e 44% na
`20x20`. O p95 da nota disponível na `20x20` passa no critério, mas varia demais entre
execuções iguais para contar como ganho.

Entre 11:44 e 11:47, no começo da `candidate-1`, outro worktree tinha um servidor de
desenvolvimento e um navegador abertos. A execução foi mantida.

## Diagnóstico

O Convex avalia os imports do arquivo a cada query ou mutation. Uma transação que lê um
documento levava cerca de 40 ms, quase todos antes do primeiro acesso ao banco; as dos
componentes, sem esses imports, levam cerca de 2 ms. Cada função da importação carregava
perto de 2 MB de código, a maior parte de zod e Better Auth. Depois da mudança são de 375 a
608 KB, e a transação curta leva de 13 a 15 ms.

Documentos e KB por nota de 20 itens (`1x20`), lidos e gravados:

| Transação                   | Documentos |       KB |
| --------------------------- | ---------: | -------: |
| `claim`                     |     12 / 5 |    6 / 4 |
| `beginEffect`               |      6 / 1 |    4 / 2 |
| `load`                      |      7 / 0 |    4 / 0 |
| `stage`                     |     20 / 7 |  17 / 16 |
| `items`                     |   130 / 42 | 285 / 45 |
| `recordOutcome`             |      6 / 1 |    4 / 2 |
| `checkpoint`                |     16 / 4 |  38 / 14 |
| `publish`                   |   126 / 33 | 108 / 35 |
| `complete`                  |     13 / 4 |    7 / 4 |
| Depois: `attachContent`     |     41 / 7 |        — |
| Depois: `verifiedContent`   |   112 / 45 |        — |
| Depois: `finish` (projeção) |    58 / 14 |        — |

O consumidor espera pela nota até `publish`; as três últimas e o webhook rodam depois. Na
`1x300`, `items` roda 12 vezes, lê 1.918 documentos e 12 MB e leva 887 ms. Conflitos
aparecem quase só na `20x20`, sobretudo em `complete`, `importRest:dispatch` e
`attachContent`.

## Reduções descartadas

- **Juntar transações** (`beginEffect` com `load`; `recordOutcome`, `checkpoint` e
  `publish`; `stage` com o primeiro `items`). Cada junção pouparia cerca de 40 ms antes desta
  mudança e 13 ms depois, perto de 1% do lote, e mexeria na fronteira que sustenta lease e
  retomada.
- **Ler menos em `items`.** `fiscalOwner` relê a versão a cada item, como na #940. Só a nota
  grande ganharia; não foi feito nem medido.

## O que a medição não cobre

Os limites são os da [#924](../924/README.md#o-que-a-medição-não-cobre). O ganho no ambiente
hospedado não foi medido. As rotas HTTP ainda carregam zod e Better Auth, porque `http.ts`
reúne todas elas.
