- A logomarca em JPEG ou PNG cortada é recusada no envio, com o aviso de que o
  arquivo está incompleto ou danificado (#1257). Antes, o JPEG cortado entrava em
  todo DANFE da empresa, e o PNG cortado deixava o envio sem resposta. Quem já tem
  uma logo cortada continua emitindo e baixando o DANFE, e pode trocá-la.
- O DANFE do Simples Nacional mostra o CSOSN com o rótulo "CSOSN", não mais "CST",
  como prevê o MOC 7.0, Anexo II, item 3.2 (#1257). O item de combustível
  monofásico, que usa CST também no Simples, continua com "CST".
  `DANFE_GENERATOR_VERSION` passa a `"6"`, então os PDFs em cache são refeitos no
  próximo pedido.
