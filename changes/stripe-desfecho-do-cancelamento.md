- Conexão Stripe: o evento de reembolso ou disputa mostra o que aconteceu com o
  cancelamento da nota (#1351): pedido, em reconciliação, confirmado, rejeitado
  com o motivo, não enviado, parado ou sem desfecho, com o próximo passo. Antes
  a linha dizia "Cancelamento pedido" para sempre, também nos eventos antigos,
  que se corrigem sozinhos. Um segundo reembolso ou disputa com o cancelamento
  já pedido não troca mais "pedido" por "falhou".
