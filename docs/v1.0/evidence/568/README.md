# Escritas fora do caminho de leitura REST (#568)

Medição de 10/12/2026 no Convex local do worktree: as funções da `main`
("antes") e as da branch da #568 ("depois"), publicadas em sequência no mesmo
backend, uma rodada logo após a outra, para a carga da máquina pesar igual nas
duas. Os números absolutos são do backend local, sem a rede até a nuvem;
servem para comparar as duas revisões, não para prever a latência do
hospedado.

## Como foi medido

Com o dev do worktree rodando (`bun run dev`):

```bash
node docs/v1.0/evidence/568/measure.mjs antes   # na base
node docs/v1.0/evidence/568/measure.mjs depois  # na branch
```

O roteiro cria uma chave sintética por rota com
`testing/operationProof:prepare` (organização própria, para o limite de 60
chamadas por minuto da chave não entrar na conta), faz uma chamada de
aquecimento e 40 chamadas sequenciais, e revoga as chaves no fim. Os
resultados estão em `antes.json` e `depois.json`.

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

## Resultado (mediana e p90, ms)

| Rota                  | Antes (mediana) | Depois (mediana) | Antes (p90) | Depois (p90) |
| --------------------- | --------------: | ---------------: | ----------: | -----------: |
| `getOperation`        |           153,9 |             79,6 |       167,4 |        103,4 |
| `getCapabilities`     |            80,7 |             79,0 |       112,7 |        104,0 |
| `listDocuments (404)` |           113,2 |            112,2 |       144,4 |        138,3 |

`getOperation` deixa de rodar como mutation e cai quase pela metade. Nas
outras rotas a diferença local fica no ruído: localmente a telemetria custa o
mesmo, e a mutation de registro de acesso que deixou de existir só roda no
hospedado, com IP assinado. Uma rodada anterior, com a máquina mais carregada,
deu a mesma direção (`getOperation` de 196,7 para 127,1 ms de mediana; as
outras rotas a menos de 10 ms uma da outra).

## Transações por chamada

| Chamada GET com chave e IP assinado | Antes                                                | Depois                                                 |
| ----------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| Mutations além da rota              | rate limit, `recordActor`, `recordRequest`           | rate limit, `recordRequest`                            |
| `GET /v1/operations/{id}`           | `operationRest.access` (mutation)                    | `operationRest.read` (query)                           |
| Detalhe de documento                | `documentRest.initialize` (mutation) em toda chamada | query `documentRest.pending`; a mutation só com lacuna |
| Busca da chave pelo hash            | admissão, rota e telemetria                          | admissão e rota; a telemetria confere a chave pelo id  |

Com a política de capacidade ligada, um GET continua debitando `restReads`
(`usage.chargeRestRead`) antes da rota, como antes: é o limite de uso.
