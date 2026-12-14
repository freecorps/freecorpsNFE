# Detalhe REST inline sem action Node (#640)

Medição de 11/12/2026 no Convex local do worktree, em seis pares
intercalados: as funções da `main` ("antes") e as da branch da #640
("depois") publicadas alternadamente no mesmo backend pelo `bun run dev`.
Os números absolutos são do backend local, sem a rede até a nuvem; servem
para comparar as duas revisões, não para prever a latência do hospedado.

## Como foi medido

Com o dev do worktree rodando (`bun run dev`):

```bash
bun docs/v1.0/evidence/640/measure.mjs r1-antes   # funções da base publicadas
bun docs/v1.0/evidence/640/measure.mjs r1-depois  # funções da branch publicadas
# e assim por diante, até r6
```

O roteiro cria, por rota, uma organização sintética (`closure05-`, que
concede `documents:read`), importa uma NF-e sintética pela REST e espera a
versão publicada ter o conteúdo só no blob (B4 gravado, B8 limpou a cópia em
linha). Faz uma chamada de aquecimento e 40 chamadas sequenciais e revoga as
chaves no fim. Os resultados estão em `r<n>-antes.json` e `r<n>-depois.json`.

- `documentEvents`: `GET /v1/documents/{id}/events` de uma nota sem eventos.
  A página não pede conteúdo, então o plano é todo inline: antes passava pela
  action Node, depois responde da query.
- `getDocument`: `GET /v1/documents/{id}`, conteúdo no blob. Continua na
  action Node nas duas revisões; depois, a rota roda a seleção antes da
  action.
- `getImport`: `GET /v1/imports/{id}`, `result` do arquivo no blob. Mesmo
  caso do detalhe.

No Convex local, toda versão publicada vai para o blob em segundos, então o
detalhe com conteúdo em linha (versão anterior à B4 ou cujo blob ainda não
foi gravado) não tem como ser medido aqui sem preparar dado à mão. O caso
`documentEvents` percorre o mesmo caminho da rota: seleção inline, resposta
da query.

## Resultado (mediana de cada rodada, ms, antes → depois)

| Rota             |         Par 1 |         Par 2 |         Par 3 |         Par 4 |         Par 5 |         Par 6 |
| ---------------- | ------------: | ------------: | ------------: | ------------: | ------------: | ------------: |
| `documentEvents` | 143,7 → 109,0 | 115,0 → 114,6 | 127,4 → 265,8 | 153,5 → 147,8 | 125,9 → 139,6 |  112,6 → 95,3 |
| `getDocument`    | 146,5 → 118,4 | 123,5 → 158,1 | 128,8 → 266,4 | 157,6 → 142,6 | 118,2 → 121,3 | 124,4 → 124,8 |
| `getImport`      | 162,5 → 120,6 | 115,2 → 214,8 | 145,1 → 216,2 | 162,6 → 125,0 | 116,5 → 118,2 | 122,0 → 115,5 |

A medição local não distingue as revisões. O par 3 dobrou nas três rotas
depois da troca, inclusive nas de blob, cujo caminho é o mesmo nas duas
revisões; nos outros pares, as medianas de uma mesma rota variam de 95 a
160 ms sem padrão. A action Node local roda na mesma máquina, sem o custo de
isolamento e rede que ela tem no hospedado, onde a latência não foi medida.

O ganho que a mudança garante está no teste
`platform/convex/documentRest.test.ts` › "conteúdo inline responde da query,
sem a action Node; o mesmo conteúdo em blob passa por ela e responde igual":
com conteúdo em linha, detalhe, `json`, `items`, `versions`, `events`,
resumo e histórico de importação respondem sem chamar a action (antes, sete
chamadas); com o mesmo conteúdo no blob, as seis rotas com conteúdo passam
pela action e devolvem a mesma resposta.

## Chamadas por leitura

| Leitura REST                             | Antes                  | Depois                          |
| ---------------------------------------- | ---------------------- | ------------------------------- |
| Conteúdo em linha ou página sem conteúdo | action Node, 2 queries | 1 query                         |
| Conteúdo no blob                         | action Node, 2 queries | 1 query, action Node, 2 queries |

O detalhe de documento roda antes, nas duas revisões, a query de lacuna
(`documentRest.pending`, #568). No blob, a seleção que a rota roda antes da
action tem os mesmos argumentos da primeira seleção da action, que o cache de
query do Convex pode servir quando nada mudou; esse custo extra cabe no ruído
da tabela acima.
