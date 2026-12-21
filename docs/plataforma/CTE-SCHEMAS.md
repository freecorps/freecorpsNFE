# Esquemas XML e leitura do CT-e

Catálogo dos esquemas do Portal Nacional do CT-e que o pacote fiscal usa, a
decisão sobre cada pacote publicado e o que a leitura do CT-e (modelo 57) e do
CT-e OS (modelo 67) entrega. A leitura vive no subcaminho
`@freecorps/fiscal-nfe/cte`
([README do pacote](../../packages/fiscal-nfe/README.md#ct-e-e-ct-e-os)) e
valida offline contra um catálogo em memória gerado deste manifesto; nada é
baixado em tempo de execução.

Desde a [#560](https://github.com/freecorps/freecorpsNFE/issues/560), a
importação da plataforma usa esta leitura pelo console, pela REST e pelo SDK
([IMPORTS.md](IMPORTS.md#ct-e-modelo-57-e-ct-e-os-modelo-67);
[ADR 0015](../adr/0015-documentos-fiscais-alem-da-nfe-55.md)).

| Arquivo                                          | O que guarda                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------------- |
| `packages/fiscal-nfe/schemas/cte/manifest.json`  | URL, SHA-256 do ZIP, caminho no ZIP, SHA-256 e encoding de cada XSD fixado   |
| `packages/fiscal-nfe/src/cte/schemas.json`       | Catálogo em memória, separado do catálogo da NF-e                            |
| `packages/fiscal-nfe/src/cte/schema-policy.json` | Escala de cada campo decimal de `vPrest` e `imp`, lida dos XSDs              |
| `scripts/fiscal/sync-cte-schemas.py`             | Única entrada de XSD do CT-e: baixa os pacotes revisados e recusa outro hash |

O catálogo tem `catalogSha256` próprio. O da NF-e não muda quando o do CT-e
muda, e a regra `nfe-status/2`, que compara catálogos da NF-e
([NFE-SCHEMAS.md](NFE-SCHEMAS.md)), não vê o do CT-e.

## Levantamento de 10/12/2026

Fonte: [lista de esquemas XML](https://www.cte.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=0xlG1bdBass=)
do portal do CT-e, lida em 10/12/2026. A lista mistura CT-e, BP-e e MDF-e e
não separa versões em uso das anteriores. Cada pacote de liberação do CT-e é
cumulativo: traz o leiaute inteiro do CT-e, do CT-e OS, da GTV-e e do CT-e
simplificado, com os eventos.

| Pacote do portal                                                                                                                    | Decisão | Motivo                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NT 2026.005 RTC SN v1.00, republicado em 11/11/2026                                                                                 | Fixar   | Pacote mais recente, como `cte-4.00-nt2026005`. Contém o da NT 2026.004 v1.01 e só acrescenta grupos opcionais do Simples Nacional (`gTribSN`, `tpRegimeIBSCBS`) e dois eventos. |
| NT 2026.004 RTC v1.01, republicado em 11/11/2026                                                                                    | Excluir | Mesmos arquivos do fixado, sem os acréscimos do Simples Nacional; nenhum elemento obrigatório a mais.                                                                            |
| NT 2026.004 v1.00, NT 2026.002 v1.00 e v1.01, NT 2026.001 VincPgto v1.01c, NT 2025.001 1.14a e pacotes de liberação 4.00 anteriores | Excluir | Versões anteriores do mesmo leiaute 4.00.                                                                                                                                        |
| Pacotes de liberação 3.00, 2.00 e anteriores                                                                                        | Excluir | Leiaute anterior ao 4.00; recusado com `XML_SCHEMA_UNSUPPORTED`.                                                                                                                 |
| Distribuição de DF-e de interesse dos atores do CT-e                                                                                | Fixar   | Em 11/12/2026, como `cte-distribution-1.00`, com catálogo próprio ([distribuição](#distribuição-df-e-do-ct-e-688)).                                                              |

As NT 2026.004 v1.02 e NT 2026.005 v1.01, publicadas em 03/12/2026, ainda não
têm pacote de esquemas no portal. Quando ele sair, um levantamento novo decide
se substitui o fixado.

Do ZIP fixado (hashes no manifesto) entram só o CT-e, o CT-e OS, os modais, o
envelope de eventos e o detalhe dos eventos aceitos. GTV-e, CT-e simplificado,
mensagens de web service e os demais eventos ficam de fora.

## Distribuição DF-e do CT-e (#688)

O conector `@freecorps/fiscal-nfe/cte-distribution` lê a distribuição DF-e
de interesse dos atores do CT-e e tem catálogo próprio, fora do catálogo do
leiaute: o `catalogSha256` que os CT-e importados registram não muda com ele.

| Arquivo                                                      | O que guarda                                          |
| ------------------------------------------------------------ | ----------------------------------------------------- |
| `packages/fiscal-nfe/schemas/cte-distribution/manifest.json` | URL, SHA-256 do ZIP e de cada XSD fixado              |
| `packages/fiscal-nfe/src/cte-distribution/schemas.json`      | Catálogo em memória de `distDFeInt` e `retDistDFeInt` |

Fonte conferida em 11/12/2026: o pacote "Schemas XML - Web Service
Distribuição de DF-e de Interesse dos Atores do CT-e (ZIP)", `PL_CTeDistDFe_100`,
SHA-256 `f546a5792e2b70af28a825a944a34e0e91a78722d014be021d86318217f3b7b6`;
dele entram `distDFeInt_v1.00.xsd`, `retDistDFeInt_v1.00.xsd` e
`tiposDistDFe_v1.00.xsd` (a cópia do XMLDSig não é incluída por eles). A
[NT 2015.002 v1.05](https://www.cte.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=/VPENnM7j8s=),
publicada em 13/11/2024 (o PDF traz "Versão 1.04 – Junho de 2024" na capa),
SHA-256 `3265da5b6cf7d37c9951bb606263198b100f01846ba7cd945c81ec42d611984e`, diz:

- o serviço `CTeDistribuicaoDFe`, método `cteDistDFeInteresse`, atende CT-e,
  CT-e OS e GTV-e a emitente, remetente, destinatário, expedidor, recebedor,
  tomador (`toma4`) e terceiros de `autXML`, por até três meses depois da
  recepção no Ambiente Nacional; a tabela do §2 diz, por tipo de evento,
  quais atores recebem cada um, e a contagem dos tipos recebidos pelo tomador
  fica para a primeira rodada real;
- documentos emitidos pela própria empresa não são distribuídos a ela, e a
  PJ autentica pela raiz do CNPJ do certificado (593 quando difere);
- só `distNSU` e `consNSU`, sem consulta pela chave; lotes de até 50
  documentos em ordem crescente de NSU, cada um em `docZip` com gzip;
- 137, 138, 108, 109, 589 e 656 têm o sentido da distribuição de NF-e, com
  espera mínima de uma hora quando `ultNSU` alcança `maxNSU`.

Os endereços vêm da "Relação de Serviços Web" dos portais, lida em
11/12/2026: `https://hom1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx`
em homologação e `https://www1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx`
em produção. O WSDL só abre com mTLS; o `SOAPAction` e o namespace
`http://www.portalfiscal.inf.br/cte/wsdl/CTeDistribuicaoDFe` seguem o desenho
do serviço de NF-e e ficam para a primeira rodada real conferir
([#690](https://github.com/freecorps/freecorpsNFE/issues/690)).

Diferenças do conector de NF-e, todas do XSD: namespace do CT-e, versão 1.00,
`cUFAutor` obrigatório (código IBGE da UF, conferido pela enumeração do XSD),
CNPJ só numérico (`TCnpj` `[0-9]{14}`; um CNPJ alfanumérico falha com
`DISTRIBUTION_CNPJ_INVALID` antes do envio) e `dhResp` sem fuso. A leitura dos
`docZip` (limites, base64, gzip, NSU repetido, fora de ordem ou acima do
`ultNSU`) é a mesma, num módulo compartilhado. O tipo do evento sai de
`procEventoCTe/eventoCTe/infEvento/tpEvento`. A plataforma usa o conector só
na [captura de CT-e no sandbox](CAPTURE.md#captura-de-ct-e-no-sandbox-542);
nenhuma rodada real o exercitou.

## O que a leitura entrega

`processCte` faz as mesmas etapas de `processNfe`, independentes entre si:
leitura protegida do XML, XSD, identidade, assinatura e normalização, sem
consulta ao fisco. Os códigos de recusa são os da NF-e, mais os de identidade
próprios (`CTE_*`).

Ficam aceitas as raízes `CTe`, `CTeOS`, `eventoCTe` e seus `proc`, na versão
4.00; outra versão ou raiz (GTV-e, CT-e simplificado) dá
`XML_SCHEMA_UNSUPPORTED`, um `ide/mod` que não bate com a raiz dá
`XML_MODEL_UNSUPPORTED`, e evento fora da lista aceita, `XML_EVENT_UNSUPPORTED`.

O leiaute deixa `infModal` e `detEvento` abertos (`xs:any`). Como no manual, o
elemento do modal é o que `ide/modal` declara para o modelo e é validado contra
o seu `cteModal*`; o detalhe do evento, contra o XSD do tipo. Elemento errado
ou repetido dá `XSD_INVALID`. Armadilha: o pacote fixado só traz o esquema
rodoviário do CT-e OS, então o `infModal` dos modais aéreo, aquaviário e
ferroviário do CT-e OS fica sem validação, e o resto do documento segue
validado.

### Documento

O payload normalizado (`kind: "transport"`) segue o critério da NF-e
([DOCUMENTS.md](DOCUMENTS.md#campos-projetados-e-omitidos)): campos tipados
para identificação, partes, `vPrest`, chaves de NF-e referenciadas e
complementadas e protocolo; o que não tem campo tipado (nota em papel, outros
documentos, DC-e) fica no XML e em `unsupportedFields`. O tomador do CT-e vem
de `toma3` (aponta uma das partes) ou de `toma4` (dados próprios); no CT-e OS,
o grupo `toma` é o tomador.

Os impostos ficam em `taxes`, cada folha de `imp` pelo caminho, e num resumo
de IBS e CBS do documento (`ibsCbs`, `null` sem o grupo `IBSCBS`). Todo valor
decimal sai como `ExactDecimal` de `@freecorps/fiscal-core`, com o texto
declarado e a escala do XSD; valor com mais casas que o XSD admite falha no XSD
e na normalização (`NORMALIZATION_INVALID`).

### Identidade

A chave tem o desenho da NF-e com modelo 57 ou 67 e os `tpEmis` do XSD fixado.
A etapa confere a chave contra os campos do documento e o protocolo (mesma
chave, mesmo ambiente, `digVal` igual ao `DigestValue` da assinatura do
documento). A assinatura procurada é a do `CTe`/`CTeOS`; a do fisco no
`protCTe` não entra na conta.

### Eventos aceitos

| Tipo   | Evento                                 | Autor    | Campos lidos                   |
| ------ | -------------------------------------- | -------- | ------------------------------ |
| 110111 | Cancelamento                           | Emitente | `nProt`, `xJust`               |
| 110110 | Carta de Correção                      | Emitente | cada `infCorrecao`, `xCondUso` |
| 610110 | Prestação do Serviço em Desacordo      | Tomador  | `xObs`                         |
| 610111 | Cancelamento da Prestação em Desacordo | Tomador  | `nProtEvPrestDes`              |

Cancelamento e carta de correção registrados (135, 136) ou sem recibo, com
autor diferente do emitente da chave, falham com
`CTE_EVENT_AUTHOR_NOT_ISSUER`. O `Id` do evento é conferido com tipo, chave e
sequência de três posições. Recibo de registro (135, 136) traz chave, tipo,
sequência, protocolo e data, iguais aos do evento; faltando algum, a etapa
falha com `CTE_EVENT_RECEIPT_INCOMPLETE`. Os demais tipos do pacote (EPEC, comprovante e
insucesso de entrega, multimodal, GTV, vinculação de pagamento, eventos do
Simples Nacional e de crédito presumido) seguem `XML_EVENT_UNSUPPORTED`.

## Limites

- A situação fiscal vem de `deriveCteSituation`, regra `cte-status/1`: protocolo
  100 ou 150 autoriza, 110 ou 301 denega, cancelamento 110111 com recibo 135
  cancela; os outros eventos e o recibo 136 não mudam a situação. Com um só
  catálogo fixado, nenhuma interpretação substitui outra.
- Sem DACTE.
- O leiaute 4.00 é validado só contra o pacote fixado; leiautes anteriores
  seguem `XML_SCHEMA_UNSUPPORTED`.
- A cadeia do certificado não é conferida, como na NF-e
  (`CERTIFICATE_CHAIN_NOT_CHECKED`).

## Atualizar o pacote

1. Leia a lista do portal e decida cada pacote novo nesta página.
2. Troque `CODE`, `PINNED`, `FOLDER` e `RETRIEVED_AT` em
   `scripts/fiscal/sync-cte-schemas.py` e rode
   `python -I scripts/fiscal/sync-cte-schemas.py --download`.
3. Rode `vp test run packages/fiscal-nfe`. Um tipo decimal novo para a
   geração com `Unreviewed decimal type`; revise a escala antes de aceitar.
4. Suba `CTE_PARSER_VERSION` quando o modelo lido mudar.
