- Conexão Stripe: o reembolso de um só dos pagamentos de uma fatura não cancela
  mais a nota da fatura inteira (#1349). O cancelamento automático espera os
  pagamentos devolvidos somarem o valor pago da fatura, na mesma moeda, em
  qualquer ordem. Quando não dá para saber se tudo voltou, a conexão sugere o
  cancelamento e pede para conferir no Stripe. O reembolso do segundo pagamento
  de uma fatura também passa a achar a nota.
