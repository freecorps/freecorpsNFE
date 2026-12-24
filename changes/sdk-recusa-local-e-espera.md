- SDK 0.4.0, ainda não publicado: a recusa do pedido antes do envio diz a causa em
  `reason` e o campo em `field`, sem repetir o valor recusado (#1147). A chave de
  idempotência ausente ou fora do formato passa do código `IDEMPOTENCY_KEY_REQUIRED`
  para `INVALID_REQUEST` com `reason`, como na API: ajuste quem compara o código. Um
  `Retry-After` que não cabe no prazo devolve na hora o `RATE_LIMITED` com
  `retryAfterMs`, em vez de `TIMEOUT`.
