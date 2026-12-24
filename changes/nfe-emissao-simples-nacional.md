- A emissão NF-e 55 aceita o emitente do Simples Nacional (#915): o perfil NF-e
  ganha o CRT 1, e o pedido traz o CSOSN 102, 103, 300 ou 400 no campo
  `icms.cst`, PIS e COFINS também com CST 49 e 99 por alíquota e os itens sem
  `ibsCbs`, com os totais de IBS/CBS em `0.00`, até a obrigatoriedade do grupo
  para o Simples em 01/03/2027. CST de ICMS no Simples, CSOSN no regime normal
  e `ibsCbs` no Simples são recusados com `NFE_ISSUE_GROUP_UNSUPPORTED` antes
  de reservar número. O regime normal não muda.
