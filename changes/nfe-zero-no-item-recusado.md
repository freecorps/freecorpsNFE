- A emissão NF-e 55 recusa zero em `freight`, `insurance`, `discount` e `other`
  do item com `NFE_ISSUE_VALUE_INVALID` e o campo, antes de reservar número
  (#1253). Antes o pedido era aceito com 202, gastava o número e terminava
  rejeitado com `NFE_ISSUE_SELF_CHECK_FAILED`. Sem valor, omita o campo no item;
  os totais continuam em `0.00`. As recusas `NFE_ISSUE_*` de item e de pagamento
  passam a trazer `error.field` (`items.0.discount`), que a REST omitia.
