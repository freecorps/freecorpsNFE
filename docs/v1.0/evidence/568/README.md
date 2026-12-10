# Escritas fora do caminho de leitura REST (#568)

Medição de 10/12/2026 no Convex local do worktree, sobre a base `a003f2e8`
("antes") e a branch da #568 ("depois"), com o mesmo backend e a mesma
máquina. Os números absolutos são do backend local, sem a rede até a nuvem;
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
| `getOperation`        |           196,7 |            127,1 |       260,3 |        151,7 |
| `getCapabilities`     |           135,5 |            132,5 |       145,2 |        143,2 |
| `listDocuments (404)` |           187,3 |            177,7 |       214,5 |        192,3 |

`getOperation` deixa de rodar como mutation e cai cerca de 35%. Nas outras
rotas a diferença local é a telemetria sem a segunda autenticação da chave;
no hospedado soma-se a mutation de registro de acesso que deixou de existir.
O máximo de 2174,7 ms de `listDocuments` no "depois" é uma amostra isolada
(p90 de 192,3 ms).

## Transações por chamada

| Chamada GET com chave e IP assinado | Antes                                                | Depois                                                 |
| ----------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| Mutations além da rota              | rate limit, `recordActor`, `recordRequest`           | rate limit, `recordRequest`                            |
| `GET /v1/operations/{id}`           | `operationRest.access` (mutation)                    | `operationRest.read` (query)                           |
| Detalhe de documento                | `documentRest.initialize` (mutation) em toda chamada | query `documentRest.pending`; a mutation só com lacuna |
| Busca da chave pelo hash            | admissão, rota e telemetria                          | admissão e rota; a telemetria confere a chave pelo id  |

Com a política de capacidade ligada, um GET continua debitando `restReads`
(`usage.chargeRestRead`) antes da rota, como antes: é o limite de uso.
