- Conexão Stripe: o reembolso total que chega antes da ligação da fatura com o
  pagamento segue a política que valia na chegada dele (#1347). Recebido com a
  conexão desligada, sem permissão para cancelar, com a Produção bloqueada ou em
  "só avisar", ele só sugere o cancelamento, mesmo que isso mude antes da
  ligação. Recebido com o cancelamento automático valendo, cancela mesmo que a
  política mude depois; se a ligação chega com a conexão desligada, só sugere.
  Os reembolsos que já esperavam a ligação também só sugerem.
