- SDK 0.4.0, ainda não publicado: a retentativa automática de uma chamada não sai
  mais depois do prazo `timeoutMs` quando a espera volta atrasada; a chamada falha
  com a recusa já recebida, em vez de `TIMEOUT` (#1277). Sempre que o prazo impede
  a retentativa, `detail` e `message` dizem que ela não foi enviada, também quando a
  API não mandou mensagem e `detail` seria `null`; `code`, `status` e
  `retryAfterMs` não mudam. Compare `code`, não o texto.
