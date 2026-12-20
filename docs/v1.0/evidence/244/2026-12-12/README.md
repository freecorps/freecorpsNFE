# Ato Conjunto 7/2026 e documentação RTC da NFS-e

Pesquisa documental de 12/12/2026, feita para a #782. Só fontes públicas,
lidas por HTTP às 22:10Z. Nada foi emitido e nenhum ambiente do fisco ou da
plataforma foi consultado. Ela atualiza a
[pesquisa de 08/12/2026](../2026-12-08/README.md#classificação-ibscbs-da-exportação).

## Ato Conjunto RFB/CGIBS nº 7/2026

- Fonte: [PDF no site do CGIBS](https://cgibs.gov.br/upload/arquivos/202611/13061456-ato-conjunto-7-rfb-cgibs-alteracao-ato-4.pdf),
  3 páginas, `sha256`
  `6a8c6a2605435333685af3112744eb78b6cd50e3afc10a8005db2699b72484b6`.
  A [notícia da CGNFS-e](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-informa-ato-conjunto-rfb-cgibs-no-7-2026-atualiza-o-cronograma-de-obrigatoriedade-de-emissao-da-nfs-e-para-ibs-e-cbs)
  dá a publicação no DOU de 13/11/2026.
- Ato de 11/11/2026. Ele altera o art. 1º do Ato Conjunto RFB/CGIBS nº 4/2026
  nos pontos que valem para a NFS-e:
  - inciso III, alíneas "a" (plataformas digitais), "b" (subitens 1.03, 1.05
    e 1.09) e "c" (subitem 16.01): 1º de março de 2027;
  - inciso III, alíneas "e" a "h": 1º de janeiro de 2027;
  - a alínea "d" não muda e continua em 1º de outubro de 2026;
  - § 1º, Simples Nacional: "I - 1º de janeiro de 2027, em relação às
    hipóteses de que tratam as alíneas "d" a "h" do inciso III do caput; e
    II - 1º de março de 2027, em relação às demais hipóteses previstas no
    caput."
- Para a Freecorps (Simples, 01.05), a obrigação do grupo IBSCBS passa de
  01/01/2027 para os fatos geradores desde 01/03/2027.

## Documentação RTC do Portal NFS-e

A [página RTC](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc)
listava estas versões mais recentes de cada anexo, as mesmas de 08/12/2026:

- Anexo VIII, correlação item × NBS × `cIndOp` × `cClassTrib`:
  `anexo_viii-tabela-correlacao-v01-02-00-20261026.xlsx` (v1.02.00);
- Anexo VII, `cIndOp`: `anexovii-indop_ibscbs_v1-03-00-nt009.xlsx` (v1.03.00);
- Anexo VI, leiautes e regras RTC: `anexovi-leiautesrn_rtc_ibscbs-v1-04-02-nt009.xlsx`
  (v1.04.02);
- NT 009: `nt-009-se-cgnfse-v1-02.pdf` (v1.02).

As notícias do Portal publicadas de 13/11 a 08/12/2026 tratam do Ato 7, das
regras de preenchimento e das releases 1 a 3 da NT 009, que entraram em
produção em 08/12/2026. Nenhuma traz a classificação da exportação de
serviço.

## Conclusão

Nas fontes lidas nesta pesquisa (a página RTC e as notícias do Portal NFS-e
de 13/11 a 08/12/2026) e nas da
[pesquisa de 08/12/2026](../2026-12-08/README.md#classificação-ibscbs-da-exportação)
(Anexo VIII e calculadora da RFB), nenhuma classifica o `cIndOp`, o CST e o
`cClassTrib` da exportação do 01.05. Outros canais oficiais, como respostas
de consulta ou orientações da Prefeitura, não foram consultados aqui. A
recusa (`ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`) continua e, para a Freecorps,
passa a valer nas competências a partir de 03/2027
([#783](https://github.com/freecorps/freecorpsNFE/issues/783)).
