# Emissão de NF-e 55

A plataforma ainda não emite NF-e. Este documento acompanha as fatias da
[ADR 0016](../adr/0016-primeira-emissao-nfe-55.md); por enquanto existe só o
núcleo puro da fatia 2 (#592), em `@freecorps/fiscal-nfe/issuance`: pedido
conferido, `NFe` 4.00 montado, chave de acesso, assinatura e a mesma validação
da importação antes de qualquer envio. Nenhuma nota montada aqui foi enviada ao
fisco; a emissão no sandbox simulado é a #593.

## Versões conferidas em 18/12/2026

A ADR 0016 deixou para esta fatia a conferência do MOC e das NTs no
[Portal da NF-e](https://www.nfe.fazenda.gov.br/portal/). Lidas em 18/12/2026:

| Documento                                 | Versão vigente                                    | Efeito na montagem                                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MOC, Anexo I (leiaute e regras)           | 7.0                                               | Regras de chave, `cNF` (897), nome do destinatário em homologação (598), totais (531 a 610) e a tolerância de R$ 0,01 nas multiplicações                                                                  |
| NT 2025.002 (RTC)                         | v1.61, 09/12/2026                                 | Grupo `IBSCBS` e `IBSCBSTot` como a importação os lê. `vItem` e `vNFTot` passam a ser exigidos em 29/03/2027 (homologação) e 26/04/2027 (produção): ficam fora da montagem até lá                         |
| NT 2026.004 (CNPJ alfanumérico)           | v1.01, 08/06/2026                                 | Nenhum: `accessKeyDigit` já segue o cálculo, e o teste emite com o CNPJ alfanumérico do manual da RFB                                                                                                     |
| NT 2026.007 (contribuintes só de IBS/CBS) | v1.11, 30/10/2026                                 | Nenhum: trata de quem não é contribuinte do ICMS, fora do CRT 3                                                                                                                                           |
| Esquemas XML                              | PL 010i v1.02, 07/12/2026 (e PL 010h, 13/11/2026) | A montagem valida pelo PL 010g fixado, como a importação. O 010h e o 010i só acrescentam elementos opcionais fora do recorte; o XML do corpus também passou no XSD do 010i, conferido fora do repositório |

Nenhuma divergência muda o recorte da ADR 0016. Trazer o PL 010i ao catálogo
é decisão de [NFE-SCHEMAS.md](NFE-SCHEMAS.md), porque muda também a validação
da importação.

## Pedido e numeração

O pedido (`NfeIssueRequest`) é o que o integrador informa; a numeração
(`NfeAssignment`: ambiente, série, número, `cNF`, instante e `verProc`) é da
plataforma. `checkNfeRequest` confere só o pedido, para rodar antes de reservar
número; `buildNfe` confere os dois. A mesma entrada dá os mesmos bytes, mas a
plataforma guarda o XML assinado e nunca remonta o de um número reservado
(ADR 0016, §4).

`dhEmi` sai em hora de Brasília (`-03:00` fixo), e o ano e mês da chave saem
dele: um instante de 01/12 às 02h30 UTC é 30/11 na chave. Em homologação, o
`tpAmb` é 2 e o nome do destinatário é trocado pelo literal da regra 598; o
pedido não precisa saber disso. O núcleo também monta `tpAmb` 1: quem recusa
a produção nesta entrega é a plataforma (ADR 0016, §7), antes de chamá-lo.

## Grupos aceitos

O conjunto fechado do CRT 3 nesta entrega (`ACCEPTED` no código). Grupo fora
dele é recusado com `NFE_ISSUE_GROUP_UNSUPPORTED`; operação fora do recorte,
com `NFE_ISSUE_OPERATION_UNSUPPORTED`.

| Grupo         | Aceito                                                                               | Fica de fora                                                                 |
| ------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| ICMS          | `ICMS00` e `ICMS20` com `modBC` 3; `ICMS40` com CST 40 e 41                          | ST (10, 30, 60, 70), suspensão (50), diferimento (51), 90, FCP e desoneração |
| PIS e COFINS  | Alíquota (CST 01, 02) e não tributado (04, 06, 07, 08, 09)                           | ST (05), por quantidade, `Outr` (49 a 99)                                    |
| IBS e CBS     | CST 000, `cClassTrib` 000001, sem diferimento, devolução nem redução                 | Os demais CST e classificações                                               |
| IPI e II      | —                                                                                    | Os grupos inteiros; `vIPI` e `vII` saem zerados                              |
| Transporte    | `modFrete` 0 (por conta do emitente) e 9 (sem frete), sem transportadora nem volumes | Frete do destinatário e de terceiros                                         |
| Pagamento     | `tPag` 01, 02, 05, 15 e 16, soma igual a `vNF`                                       | Cartão e PIX (pedem o grupo `card`), 90, 99 e troco                          |
| Intermediador | `indIntermed` 0                                                                      | `infIntermed`                                                                |

## Coerência

Nada é calculado: o pedido traz cada valor e os totais, e a conferência só os
compara, com os helpers decimais de `fiscal-core`.

- **Multiplicações** (`vProd` contra `qCom × vUnCom`, `vICMS`, `vPIS`,
  `vCOFINS`, `vIBSUF`, `vIBSMun` e `vCBS` contra base × alíquota): produto
  arredondado a duas casas, com tolerância de R$ 0,01 para mais ou para menos,
  como pedem o MOC (nota \*4) e a NT 2025.002. Fora dela:
  `NFE_ISSUE_ITEM_TOTAL_MISMATCH` ou `NFE_ISSUE_TAX_AMOUNT_MISMATCH`.
- **Somas** (`vIBS` do item; cada campo do `ICMSTot` e do `IBSCBSTot`; `vNF`;
  pagamentos): exatas, sem tolerância, como as regras de totais.
  `vNF = vProd − vDesc + vFrete + vSeg + vOutro`, porque o recorte não tem ST,
  IPI, II nem serviço.
- A base do IBS/CBS não é comparada com o `vProd`: a NT 2026.008 retirou a
  regra UB16-10.

A recusa é um `NfeError` com `code` e `field` (o caminho no pedido, como
`items[0].icms.amount`). Os códigos são `NFE_ISSUE_*`; os de forma são
`NFE_ISSUE_FIELD_INVALID`, `NFE_ISSUE_VALUE_INVALID` e
`NFE_ISSUE_TEXT_INVALID` (texto fora do Latin-1 ou com espaço nas pontas, que
o `TString` do XSD recusaria).

## Assinatura e validação

`signNfe` assina o `infNFe` com o perfil que `verifyNfeSignature` aceita
(C14N, RSA-SHA1, SHA-1). `prepareNfe` monta, assina e passa o resultado por
`processNfe`: XSD, identidade da chave, assinatura e normalização têm de passar,
e o documento lido de volta tem de ter a chave, o emitente e o ambiente do
pedido; senão, `NFE_ISSUE_SELF_CHECK_FAILED` com a etapa. A assinatura é
conferida só contra o certificado embutido: cadeia ICP-Brasil e o CNPJ do A1
ficam com a plataforma (#593).

Assinatura válida, aceite local, autorização em homologação e autorização em
produção são provas diferentes (ADR 0016, §9). Esta fatia prova só as duas
primeiras, com corpus e certificado sintéticos (`packages/fiscal-nfe/issuance.test.ts`).
