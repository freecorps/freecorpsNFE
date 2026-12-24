- O contrato 10.0.0 declara a `Idempotency-Key` opcional de
  `createWebhookEndpoint`, que a API já aceitava (#1145): o parâmetro aparece no
  OpenAPI, com `x-retry-policy: with-key`. O SDK 0.4.0 repete sozinho o cadastro
  que leva a chave, sem criar outro destino; sem ela, faz uma tentativa só. Chave
  vazia ou fora do formato é recusada antes do envio.
