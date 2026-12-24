- A documentação ganhou o guia [Exportar documentos pela API](https://nfe.freecorps.com.br/docs/exportar-documentos),
  com e sem o SDK, e o contrato passou a listar os limites de exportação: duas
  novas por minuto e duas em andamento por organização (#1146).
- A recusa por duas exportações em andamento continua `RATE_LIMITED` (429), mas a
  mensagem agora diz que é preciso esperar uma delas terminar (#1146).
- SDK 0.4.0, ainda não publicado: um 429 sem `Retry-After` falha na primeira
  tentativa, em vez de ser repetido duas vezes em menos de um segundo (#1146).
