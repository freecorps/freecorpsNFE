- NF-e para destinatário do exterior, com `idEstrangeiro` no lugar de CNPJ ou CPF, passa
  a ser importada e a abrir no visualizador de XML (#1384). Antes, era recusada com
  `XML_FIELD_INVALID`; quem teve a recusa reenvia o XML. Na API, `recipient` vem `null`,
  e o identificador fica no XML original.
- O DANFE imprime o identificador do destinatário estrangeiro como veio no XML, com o
  rótulo "ID. ESTRANGEIRO", sem máscara de CNPJ ou CPF (#1384). O telefone de
  destinatário no exterior sai sem a máscara de DDD. `DANFE_GENERATOR_VERSION` passa a `"11"`,
  então os PDFs em cache são refeitos no próximo pedido.
- `buildNfe`, do pacote `@freecorps/fiscal-nfe`, recusa `issuedAt` com dia fora do
  calendário ou hora 24 (`NFE_ISSUE_ISSUED_AT_INVALID`), em vez de passar para o dia
  seguinte (#1384). A leitura do XML também recusa a hora 24, que o XSD não aceita.
