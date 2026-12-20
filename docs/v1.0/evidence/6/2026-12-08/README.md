# Nota real da Freecorps comparada com a DPS do site

Comparação de 08/12/2026, para a pendência 1 da
[#6](https://github.com/freecorps/freecorpsNFE/issues/6): os parâmetros
fiscais da nota que a Freecorps já emite com o contador (Contabilizei) contra
o perfil NFS-e do site e a DPS que `platform/convex/lib/issuanceDps.ts` monta
para a produção (`tpAmb` 1, leiaute v1.01-20260209).

A fonte é o XML de uma NFS-e de exportação autorizada, entregue pelo
mantenedor na sessão. Ele não está no repositório. Também não estão aqui a
chave de acesso, o número da DPS, os dados do tomador, o número da fatura e os
valores da nota.

## A nota

| Campo            | Valor                                                    |
| ---------------- | -------------------------------------------------------- |
| Emissor          | Emissor Nacional web (`verAplic` `EmissorWeb_1.6.0.0`)   |
| Gerada por       | Sefin Nacional (`ambGer` 2), produção (`tpAmb` 1)        |
| Situação         | Autorizada (`cStat` 100) em 29/11/2026                   |
| Local de emissão | Campinas (`cLocEmi` 3509502)                             |
| Série            | 70000, fora da faixa do aplicativo próprio (1 a 49999)   |
| Competência      | 28/11/2026 (`dCompet`), um dia antes da emissão          |
| Serviço          | Fatura de 28/11/2026 de um app consumidor da Freecorps   |
| Tomador          | No exterior, sem NIF (`cNaoNIF` 2), endereço em `endExt` |
| Grupo `IBSCBS`   | Ausente                                                  |

A fatura de 28/11/2026 é a que a fase 4 previa como primeira nota do site.
Ela já tem NFS-e. Emiti-la de novo pelo site seria uma segunda nota para o
mesmo serviço.

## O que confere

| Campo            | Nota real             | Site                             |
| ---------------- | --------------------- | -------------------------------- |
| `opSimpNac`      | 3                     | 3, do perfil                     |
| `regApTribSN`    | 1                     | 1, do perfil                     |
| `regEspTrib`     | 0                     | 0, do perfil                     |
| `pAliq`          | Ausente               | Ausente no Simples (E0625)       |
| `cTribNac`       | 010501                | 010501, da atividade             |
| `cNBS`           | 111032200             | 111032200, da atividade          |
| `tribISSQN`      | 3, exportação         | 3 no mercado exportação          |
| `tpRetISSQN`     | 1, sem retenção       | 1 sem retenção                   |
| `comExt`         | 1, 0, 01, 01, 1, 0    | `COM_EXT_DEFAULTS`, os mesmos    |
| `tpMoeda`        | Código BACEN da moeda | `BACEN_CURRENCY`, o mesmo        |
| Tomador sem NIF  | `cNaoNIF` 2           | `nifAbsence`, do pedido (2 aqui) |
| `IBSCBS` em 2026 | Ausente               | Ausente na Sefin antes de 2027   |

O canal do Simples de Campinas fica respondido na prática: a Sefin Nacional
de produção autorizou a nota, e o ADN de produção dava
`aderenteEmissorNacional` 0 para Campinas em 16/11 e em 07/12/2026. A nota saiu pelo emissor web, não pela
API; as duas usam a mesma Sefin, mas uma DPS enviada por API à produção
ainda não foi provada.

## O que diverge

Nenhuma divergência foi corrigida nesta comparação. Cada uma pede a
confirmação do contador antes da primeira nota do site, e a mudança de
código, quando houver, vai numa PR própria.

1. **Câmbio.** A nota converte pela PTAX **de compra** do dia útil anterior à
   data da fatura, e o valor em reais foi truncado em 2 casas. O site usa a
   PTAX **de venda** do dia útil anterior a `issueDate`
   (`ptaxSaleForIssue`) e arredonda half-up. A base em reais muda com a
   cotação; nesta nota, o arredondamento mudaria 1 centavo.
2. **Local da prestação.** A nota informa o país do tomador
   (`cPaisPrestacao`). O site informa o município do prestador
   (`cLocPrestacao` 3509502). As duas formas passam no XSD; a do site foi
   autorizada na produção restrita.
3. **País do resultado.** A nota não leva `cPaisResult`. O site o envia com o
   país do tomador sempre que `tribISSQN` é 3. O campo é opcional no XSD.
4. **Tributos aproximados.** A nota traz `vTotTribFed` de cerca de 3% do
   serviço e o grupo `tribFed` com PIS/COFINS CST 00, sem retenção. O site
   envia `vTotTribFed` 0.00 e nenhum `tribFed`.
5. **Competência.** A nota usa a data da fatura como `dCompet`. O site usa a
   mais cedo entre o último dia do mês da competência e `issueDate`. Com
   `issueDate` igual à data da fatura, o resultado é o mesmo da nota.
6. **Código municipal.** A nota leva `cTribMun` 001 à Sefin. O site só o
   envia à IMA de Campinas. O campo é opcional na Sefin.
7. **Detalhes do tomador e do prestador.** A nota leva o complemento do
   endereço (`xCpl`), que o site não tem, e o bairro "NAO INFORMADO". A nota
   não leva o e-mail do prestador, que o site envia.

A descrição da nota registra a moeda e o valor de origem, a PTAX usada e a
data dela, o período do serviço e a fatura. No site, a descrição vem do
pedido.

## O que não está provado

- Que a PTAX de compra é a regra para esta receita: é a prática do contador,
  sem a norma citada. A confirmação escrita do contador continua pendente.
- Que a Sefin de produção aceita a DPS do site como ela é hoje: nenhuma DPS
  da plataforma foi enviada à produção.
