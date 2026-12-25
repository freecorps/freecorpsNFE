- SDK 0.4.0, ainda não publicado: `client.paginate` retomado de um cursor não lê a
  mesma página duas vezes se a API o repete, `client.waitForOperation` não consulta
  a operação depois do prazo quando o intervalo volta atrasado, e
  `client.importXml` recusa o lote inválido ou cancelado antes de calcular os
  SHA-256 (#1258). A 0.3.0 não tem esses métodos.
