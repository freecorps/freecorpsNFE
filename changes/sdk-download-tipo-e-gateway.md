- SDK 0.4.0, ainda não publicado: um download que recebe 200 com outro
  `Content-Type`, como a página HTML de um proxy, falha com `INVALID_RESPONSE` em
  vez de devolver os bytes como arquivo fiscal (#1259). O 429, 502, 503 ou 504 sem
  JSON num download passa a trazer `retryable: true` e `retryAfterMs`, e um ID
  formado só por pontos é recusado antes do envio. Um teste que simula o download
  com `new Response("<xml/>")` precisa declarar
  `Content-Type: application/octet-stream`.
