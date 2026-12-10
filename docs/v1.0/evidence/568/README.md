# Escritas fora do caminho de leitura REST (#568)

Medição de 10/12/2026 no Convex local do worktree, em três pares
intercalados: as funções da `main` ("antes") e as da branch da #568
("depois") publicadas alternadamente no mesmo backend (antes, depois, antes,
depois, antes, depois). Os números absolutos são do backend local, sem a rede
até a nuvem; servem para comparar as duas revisões, não para prever a
latência do hospedado.

## Como foi medido

Com o dev do worktree rodando (`bun run dev`):

```bash
node docs/v1.0/evidence/568/measure.mjs r1-antes   # funções da base publicadas
node docs/v1.0/evidence/568/measure.mjs r1-depois  # funções da branch publicadas
# e assim por diante, r2 e r3
```

O roteiro cria uma chave sintética por rota com
`testing/operationProof:prepare` (organização própria, para o limite de 60
chamadas por minuto da chave não entrar na conta), faz uma chamada de
aquecimento e 40 chamadas sequenciais, e revoga as chaves no fim. Os
resultados de cada rodada estão em `r<n>-antes.json` e `r<n>-depois.json`.

- `getOperation`: `GET /v1/operations/{id}`, a rota de polling.
- `getCapabilities`: `GET /v1/capabilities`, leitura autorizada sem empresa.
- `listDocuments (404)`: `GET /v1/documents` com uma chave sem
  `documents:read`, recusa que percorre a cadeia inteira.

Chamadas diretas ao backend local não trazem IP assinado pelo Worker, então
o registro de acesso (`accessRecords`) não roda em nenhuma das duas
revisões: a economia da mutation `recordActor`, que o hospedado tem, fica fora
desta medição. A contagem de transações por chamada, com IP assinado, está no
teste `platform/convex/restTransport.test.ts` › "uma leitura autenticada
escreve só o rate limit e a telemetria, e a consulta de operação não
escreve".

## Resultado (mediana de cada rodada, ms)

| Rota                  | Par 1 antes → depois | Par 2 antes → depois | Par 3 antes → depois |
| --------------------- | -------------------: | -------------------: | -------------------: |
| `getOperation`        |        124,3 → 110,9 |        161,0 → 100,8 |        112,3 → 100,6 |
| `getCapabilities`     |         110,7 → 87,6 |          77,6 → 93,3 |         78,4 → 104,4 |
| `listDocuments (404)` |        114,3 → 127,2 |        111,2 → 109,2 |        138,1 → 126,9 |

`getOperation` tem mediana menor nos três pares (cerca de 13, 60 e 12 ms a
menos), sinal compatível com a rota ter deixado de ser mutation. A cauda não é
consistente: no par 1 o p90 subiu de 160,8 para 212,5 ms e o máximo de 174,8
para 278,0 ms; nos pares 2 e 3 o p90 caiu (176,1 para 128,1 ms e 152,1 para
114,0 ms). Com esse ruído, a medição local não permite afirmar ganho de
latência. A diferença típica de mediana, de 12 a 13 ms, está na mesma ordem
do ruído local: `getCapabilities`,
cujo caminho local não mudou, varia até 26 ms para cima ou para baixo entre
rodadas. Nas outras rotas não há diferença local distinguível do ruído: a
mutation de registro de acesso que deixou de existir só roda no hospedado,
com IP assinado. O ganho que a mudança garante está na contagem de
transações abaixo, provada em teste; a latência no hospedado não foi medida.

## Transações por chamada

| Chamada GET com chave e IP assinado | Antes                                                | Depois                                                 |
| ----------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| Mutations além da rota              | rate limit, `recordActor`, `recordRequest`           | rate limit, `recordRequest`                            |
| `GET /v1/operations/{id}`           | `operationRest.access` (mutation)                    | `operationRest.read` (query)                           |
| Detalhe de documento                | `documentRest.initialize` (mutation) em toda chamada | query `documentRest.pending`; a mutation só com lacuna |
| Busca da chave pelo hash            | admissão, rota e telemetria                          | admissão e rota; a telemetria confere a chave pelo id  |

Com a política de capacidade ligada, um GET continua debitando `restReads`
(`usage.chargeRestRead`) antes da rota, como antes: é o limite de uso.
