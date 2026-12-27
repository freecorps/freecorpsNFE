# DANFE da NF-e

O DANFE é a representação auxiliar da NF-e modelo 55. Ele não é a nota e não
a substitui: o documento fiscal é o XML assinado e autorizado, que a
plataforma continua preservando como original ([DOCUMENTS.md](DOCUMENTS.md),
[RETENTION.md](RETENTION.md)). O gerador lê esse XML e produz um PDF; não
altera nem regrava o original.

Este documento descreve o gerador de `@freecorps/fiscal-nfe/danfe` (#402) e
sua entrega: `GET /v1/documents/{id}/danfe`, `client.downloadDanfe(...)` no
SDK e o botão "Baixar DANFE (PDF)" no documento do console
([Entrega](#entrega)).

## Uso

```ts
import { DANFE_GENERATOR_VERSION, renderDanfe } from "@freecorps/fiscal-nfe/danfe";

const pdf: Uint8Array = await renderDanfe(xmlOriginal, {
  // Opcional: procEventoNFe preservados para a mesma chave, como recebidos.
  events: [procEventoCancelamento],
  // Obrigatório com eventos e recusado sem eles: de onde vieram.
  origin: "evento preservado pela plataforma, sem consulta ao fisco",
  // Opcional: PNG ou JPEG da logomarca do emitente (#1129).
  logo: pngDaEmpresa,
});
```

`xmlOriginal` é o XML preservado, `NFe` ou `nfeProc`, como texto ou como os
bytes guardados; com bytes, é exatamente o que a verificação recebe. A autorização só vem
do `protNFe` dentro do `nfeProc`: o pacote não lê protocolo avulso, e a
importação também não lê.

O subpath `./danfe` é separado da entrada principal para que quem só faz
parsing não carregue o `pdf-lib`, na mesma versão do `fiscal-nfse`.

A função é pura e determinística. O mesmo XML, os mesmos eventos e a mesma
logo produzem os mesmos bytes: o PDF não tem data de criação nem produtor, e o
gerador não consulta o relógio. `DANFE_GENERATOR_VERSION` muda sempre que o
mesmo conjunto de entradas passar a produzir outro PDF, porque a chave de
cache da entrega combina essa versão com o hash do XML, dos eventos, da origem
e da logo. Fixar um XSD que passa a aceitar nota antes recusada também a muda,
porque a marca depende dele. A logo entrou sem trocar a versão: sem ela, o PDF é byte a byte o
de antes. Entrada recusada lança `NfeError` (`DANFE_MODEL_UNSUPPORTED`,
`DANFE_XML_INVALID`, `DANFE_EVIDENCE_INVALID`, `DANFE_LAYOUT_OVERFLOW`,
`DANFE_LOGO_INVALID` ou `DANFE_LOGO_TOO_LARGE`, além dos erros de
`decodeXml`), com o campo em `field` quando há um. O XML é conferido antes da
logo.

### Logomarca

A logo é opcional e fica à esquerda do quadro de identificação do emitente,
em todas as folhas, com a proporção mantida; nome e endereço ocupam o que
sobra à direita e podem diminuir de corpo ou terminar em "…" mais cedo do que
sem logo. O formato, PNG ou JPEG, vem da assinatura dos bytes, nunca do nome.
O PDF regrava os pixels sem os filtros do PNG, e uma imagem pequena em bytes pode
gerar um PDF enorme; por isso há um limite de pixels além do de bytes.

Quem guarda uma logo para usar depois confere antes com `checkDanfeLogo`. Conferir
só o cabeçalho não basta: o `pdf-lib` recusa imagens de cabeçalho correto, como o
PNG animado, e a recusa deixaria todas as NF-e emitidas da empresa sem DANFE.
Também não basta passar pelo `pdf-lib` (#1257): o JPEG entra no PDF sem ser
decodificado, e o PNG cortado prende o decodificador num laço sem fim. Por isso o
arquivo cortado é recusado antes, com `DANFE_LOGO_INCOMPLETE`: o JPEG é percorrido
até o marcador de fim, e o PNG até o último bloco, com os dados descomprimidos
pelo zlib do Node. O JPEG não é decodificado: um dado trocado no meio, sem corte,
passa. `renderDanfe` não faz essa conferência, de propósito: a logo cortada que
alguém gravou antes dela continua saindo no DANFE até ser trocada. Quem usa o
pacote sem `checkDanfeLogo` não deve passar PNG de origem desconhecida a
`renderDanfe`.

O PNG entrelaçado (Adam7) é desentrelaçado antes de chegar ao `pdf-lib` (#1343),
cujo decodificador recusa ou estraga o que é pequeno ou tem poucos bits por pixel.
Isso vale também para a logo já guardada; se ela está cortada, segue como veio. O
PNG sem entrelaçamento e o JPEG não passam por esse passo. A orientação EXIF
do JPEG não é aplicada. O DANFSe não tem logo: o leiaute nacional
fixa o quadro.

## Entrega

A plataforma gera o DANFE de uma NF-e 55 que ela guarda na primeira vez que
alguém o pede e guarda o PDF como cache. A logo da empresa só entra no DANFE
da NF-e que a plataforma emitiu para ela (original `issued-xml`): a nota
importada ou capturada é de um fornecedor e nunca recebe a logo de quem a
guarda. Acesso, cache, origem e limites estão
em [DOCUMENTS.md](DOCUMENTS.md#danfe). A cópia da versão do gerador em
`platform/convex/lib/danfeValues.ts` é presa ao pacote por teste; o original
não muda, e o PDF é refeito dele quando a chave do cache muda. A prova da
entrega, inclusive as recusas de acesso e as corridas que respondem 503, está
em `platform/convex/danfe.test.ts`.

## Leiaute atendido

Um único leiaute: A4 retrato do modelo de referência da NT 2026.010 v1.10
("DANFE - Modelo55 - Vertical", p. 11, igual ao da v1.00), que mantém os quadros
do MOC e acrescenta os campos da Reforma Tributária. Os quadros e as colunas são
os da NT; os campos que dependem do XML só são preenchidos quando a tag existe,
como a NT determina no item 4.6. Data, hora e emissão saem como estão no XML,
sem conversão de fuso. O campo reservado ao tipo de regime de apuração do IBS e
da CBS sai vazio, porque a NT ainda não definiu a tag.

O código de situação tributária do ICMS sai com o nome da tag do item: `CSOSN`
nos grupos do Simples, `CST` nos demais, seja qual for o CRT. São os dois campos
que o MOC 7.0, Anexo II, item 3.2, deixa dividir a coluna com o CFOP; o modelo da
NT 2026.010 só mostra o exemplo com `CST`. O título da coluna é `CSOSN/CFOP`
quando todos os itens têm CSOSN e, nos outros casos, o `CST / CFOP` do modelo. A
nota mista existe: a NT 2023.001, regra N12-20, deixa o emitente do Simples usar
CST 02, 15, 53 e 61 no combustível monofásico.

Quando o item tem `gRed`, as alíquotas de IBS UF, IBS Município e CBS
impressas são a `pAliqEfet`; sem `gRed`, a alíquota vigente (`pIBSUF`,
`pIBSMun`, `pCBS`). O IS usa `pIS`. É a regra do item 4.3 da NT.

### Regras da NT 2026.010 v1.10

Valem para a nota com `dhEmi` a partir de 01/01/2027, na data escrita no XML. A
NT dá só o prazo de produção, "Até 01/2027" (p. 3), e não diz o que fazer com a
nota já emitida. Por isso a data de emissão escolhe a regra, e não a de geração:
a nota de 2026 refeita depois mantém o conteúdo que tinha (prova:
`packages/fiscal-nfe/danfe.test.ts` › "nota emitida até 31/12/2026 mantém o
conteúdo de antes, mesmo gerada depois"). O corte é o dia 1º porque nele a regra
nova já é permitida, e assim nenhuma nota passa do prazo com a antiga.

- **Monofásico (4.4, p. 6).** O item com `gIBSCBSMono` troca as faixas de CBS,
  IBS UF e IBS MUN pelas parcelas do grupo. "QTD" marca a base em quantidade, e
  "AD REM", a alíquota em valor por unidade, sem "%". O grupo não informa a
  unidade de medida, então o DANFE não a imprime. "RETIDA ANTES" é o `gMonoRet`,
  que é informativo e não entra no total do item. "DIF. BIOCOMB." é o
  `gpBioDiferenca`: valor a recolher no cClassTrib 620004 e a ressarcir no 620005
  (NT 2025.002 v1.62, UB94b, p. 30). O XML não traz sinal, e quem distingue é o
  cClassTrib impresso no item.
- **IS por unidade (4.5, p. 6).** Com `adRemIS`, o item ganha uma segunda faixa
  com `qTrib`, `uTrib` e a alíquota por unidade. O `vIS` aparece uma vez, na
  primeira faixa, porque é o total das duas parcelas. O leitor aceita também o
  grupo `gIS` da NT 2026.013. A alíquota percentual é sempre `pIS`, mesmo com a
  redução que a NT 2026.013 criou para o IS: é o que manda o item 4.3 (p. 5).
- **Valor total da nota (4.11, p. 9).** É o `vNFTot`, quando o XML o informa.
  Se ele difere do `vNF`, os dados adicionais dizem de onde veio o valor e
  mostram o `vNF`. O `total` da API continua a ser o `vNF`
  ([DOCUMENTS.md](DOCUMENTS.md#totais-e-finalidade-da-nf-e)). Até 28/02/2027 o
  IBS e a CBS não devem compor o valor a pagar (NT 2025.002 v1.62, p. 7,
  Observação 2). Se o emitente os somar ao `vNFTot` nesse período, o DANFE imprime
  o que foi declarado, com o `vNF` ao lado.
- **Preço comercial (4.8 a 4.11, p. 7 a 9).** Saem os valores finais que o XML
  declara nos campos da NT 2026.012 v1.00 (itens 5.1 e 5.2, p. 8 e 9):
  `vUnComFinal`, `vProdFinal` e os totais `v*FinalTot`. É tudo ou nada: se falta
  o valor final de um item, de um frete ou de um total, a nota inteira sai com
  `vUnCom`, `vProd` e os demais campos de sempre, porque uma coluna misturada
  não diria ao leitor o que está vendo. O gerador nunca calcula preço. Se só
  falta o `vNFTot`, os preços finais saem, o total é o `vNF` e os dados
  adicionais avisam.

As folhas seguintes repetem o cabeçalho e a tabela de produtos, com FOLHA N/M.
Um item não é dividido entre folhas, salvo se for maior que uma folha inteira.
Os quadros variáveis da folha 1 (duplicatas e volumes) têm limite; o título do
quadro diz quantos foram mostrados e onde estão os demais, e depois do último
item seguem as continuações de duplicatas, volumes e dados adicionais.
Nenhum dado desses grupos é descartado.

### Valores e textos

Valores saem do texto decimal do XML, conferidos por `decimal` do
`fiscal-core`, com todas as casas declaradas: `50.0000000001` vira
`50,0000000001`, sem arredondamento e sem ponto flutuante. Alíquotas saem por
`formatRate`, a mesma regra do DANFSe e do console: zeros à direita saem até
sobrarem duas casas, e casa significativa fica (`18.0000` vira `18,00%`,
`2.0125` vira `2,0125%`). Datas e horas são recortadas do texto do XML; data
fora do calendário sai como está.

CNPJ alfanumérico aparece formatado e entra na chave e no código de barras. O
`idEstrangeiro` do destinatário sai como veio, no lugar do CNPJ / CPF e com o rótulo
`ID. ESTRANGEIRO`: com 14 caracteres ou 11 dígitos, a máscara o faria passar por
documento brasileiro. As
fontes são Helvetica e Helvetica Bold do PDF; um caractere fora do WinAnsi vira
"?". Campos de quadro, nome e endereço do emitente e o canhoto têm espaço fixo
e podem diminuir de corpo e terminar em "…"; com os tamanhos máximos do XSD, o
emitente cabe sem corte. Descrição, `infAdProd`, fatura, duplicatas, volumes e
dados adicionais não são cortados, até os 60 caracteres que o leiaute admite nos
campos de fatura, duplicata e volume: a linha de duplicatas ou de volumes cresce
para o texto longo e, se tirar o espaço dos itens na folha 1, vai para a
continuação.

Quantidade, valor unitário e valor total do item saem sempre numa linha, porque
um número partido se lê como dois (#1404). Eles diminuem de corpo como os campos
de quadro. O maior valor unitário do leiaute não cabe na coluna do modelo nem no
corpo mínimo: na nota que traz um assim, a coluna alarga e a descrição estreita,
em todas as folhas. Rótulo também não passa do mínimo: o campo que precisa de
mais largura a recebe dos vizinhos da linha.

### Código de barras

CODE-128 desenhado em retângulos vetoriais. A chave numérica sai inteira no
conjunto C. A chave com CNPJ alfanumérico segue o modelo híbrido da NT
Conjunta 2025.001, seção 6: começa em C, troca para A antes das letras e volta
para C em sequências de quatro dígitos ou mais; o teste reproduz o exemplo da
NT. As larguras dos símbolos seguem a tabela padrão do CODE-128: a tabela
impressa na NT 2025.001 tem larguras trocadas e não foi usada.

## Situação e marcas

O DANFE não apresenta como autorizado um XML sem autorização comprovada. A
nota e os eventos passam por `processNfe`, o mesmo processamento da
importação, e a situação vem de `deriveFiscalSituation`. O gerador acrescenta
só as três regras de vínculo descritas adiante. Para a nota contar como
autorizada, tudo isto precisa passar:

- o XSD do pacote;
- a identidade: chave, protocolo da mesma chave e do mesmo ambiente, `nProt`,
  `dhRecbto` e `digVal` presentes num protocolo 100 ou 150, um único
  `DigestValue` e `digVal` igual a ele, com espaços ignorados;
- a assinatura XML, conferida com o certificado embutido. Um XML editado
  depois de autorizado falha aqui, mesmo que mantenha o `DigestValue`.

A cadeia ICP-Brasil do certificado e a validade na data não são conferidas,
como na importação. O gerador não consulta o fisco.

Os eventos seguem as mesmas regras: só conta o cancelamento 110111 com retorno
135 ou 155, com tipo, sequência, `Id`, `nProt` e `dhRegEvento` conferidos e
assinatura válida. Retorno 136, evento rejeitado ou de outro tipo não muda a
situação.

Regras de vínculo do próprio DANFE. Elas existem porque a nota não comprovada
fica fora de `deriveFiscalSituation` e, sem elas, não ancoraria chave nem
ambiente. A chave e o ambiente da nota são lidos do XML mesmo quando ela não
foi comprovada.

1. Evento de outra chave é recusado com `DANFE_EVIDENCE_INVALID`: é evidência
   de outra nota e não pode marcar esta como cancelada.
2. Evento que contaria na derivação (todas as verificações aprovadas e retorno
   135 ou 155, como na importação) e é de outro ambiente gera o conflito
   `ENVIRONMENT_MISMATCH`, com a nota comprovada ou não. Os demais códigos de
   conflito da derivação aparecem junto. Evento de outro ambiente que não
   contaria (rejeitado, 136, assinatura inválida) é ignorado, como os do mesmo
   ambiente.
3. Com mais de um cancelamento registrado, em sequências diferentes, o
   impresso é o de menor `nSeqEvento`, depois `dhRegEvento` e `nProt`; a
   ordem dos eventos na chamada não muda o PDF.

| Situação                                                                                                       | O que o PDF mostra                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Autorizada                                                                                                     | Número e data do protocolo, sem marca                                                                                                                                         |
| Sem protocolo, verificação reprovada ou `cStat` que não autoriza                                               | "SEM VALOR FISCAL - documento não autorizado: motivo", com o código da verificação; marca "SEM VALOR FISCAL"; "NÃO AUTORIZADA - SEM PROTOCOLO VÁLIDO"                         |
| Denegada (110, 301, 302 ou 303)                                                                                | "NF-e DENEGADA - uso denegado pelo fisco (cStat ...). SEM VALOR FISCAL."; marca "NF-e DENEGADA"; "DENEGADA - protocolo" no campo do protocolo                                 |
| Cancelamento registrado sobre autorização comprovada                                                           | "NF-e CANCELADA - evento ... protocolo ... em data. Origem da informação: texto do chamador."; marca "NF-e CANCELADA"                                                         |
| Cancelamento registrado sem autorização comprovada                                                             | A linha de cancelamento e "SEM VALOR FISCAL - autorização da NF-e não comprovada: motivo"                                                                                     |
| Conflito: evento registrado de outro ambiente (regra 2), outro protocolo no cancelamento, denegada e cancelada | "SEM VALOR FISCAL - evidências fiscais em conflito: códigos de `deriveFiscalSituation` e, pela regra 2, `ENVIRONMENT_MISMATCH`"; "SITUAÇÃO EM CONFLITO" no campo do protocolo |
| `tpAmb` 2                                                                                                      | "SEM VALOR FISCAL - NF-e emitida em ambiente de homologação."; marca diagonal; o mesmo aviso nos dados adicionais                                                             |
| `tpEmis` diferente de 1                                                                                        | "Emitida em contingência ..." nos dados adicionais                                                                                                                            |

As marcas aparecem em todas as folhas.

## Não atendido

- DANFE paisagem (`tpImp` 2), o leiaute alternativo da NT 2026.010.
- DANFE Simplificado, inclusive o Tipo 2 da NT 2026.002, e a etiqueta.
- DANFE NFC-e (modelo 65): o gerador recusa com `DANFE_MODEL_UNSUPPORTED`, e
  a NFC-e importada (#540) responde `DANFE_UNAVAILABLE` (409), sem botão no
  console.
- Regras próprias de contingência além da indicação nos dados adicionais: o
  segundo código de barras do FS-DA e os textos de EPEC do MOC.
- Preço comercial quando o XML não traz os campos da NT 2026.012. A NT 2026.010
  pede o preço "efetivamente anunciado ou pactuado" (4.8, p. 7), que esse XML
  não informa. A regra transitória do item 4.6 (p. 7) admite valor derivado
  "das informações da operação", mas nenhum item diz como. Calcular exigiria
  ratear frete e desconto, arredondar uma divisão e saber se o tributo já está no
  preço, como no Simples (NT 2026.012, 4.3, p. 6). Por decisão do dono do projeto
  (#1344), o DANFE mantém `vUnCom` e `vProd`. Os campos passam a ser obrigatórios
  em 05/04/2027 (NT 2026.012, regra I11d-30, p. 9).
- Valor total cobrado quando o XML não traz o `vNFTot`: a NT 2026.010 pede o
  valor final (4.11, p. 9), e o DANFE imprime o `vNF`, pelo mesmo motivo. O
  `vNFTot` passa a ser obrigatório, com o grupo `IBSCBSTot`, em 26/04/2027
  (NT 2025.002 v1.62, regra W60-05, p. 90). O aviso nos dados adicionais só sai
  quando os itens têm preço final: sem ele, itens e total já estão na mesma base.
- Nota com os campos das NT 2026.012 (produção em 15/03/2027) e 2026.013
  (02/02/2027) sai como não autorizada: o portal ainda não publicou o XSD deles
  ([NFE-SCHEMAS.md](NFE-SCHEMAS.md#o-que-o-pl-010i-v103-muda-e-o-que-ele-não-traz)).
  O leitor do DANFE já os imprime.
- QR Code do grupo `infNFeSupl`: a NT 2026.010, item 4.7 (p. 7), deixa a regra
  para uma NT futura. O quadro não é impresso.
- Campos que a NT 2026.010 não lista no quadro de totais, como valor do II e
  valor aproximado dos tributos.
- Valor unitário tributável (`vUnTrib`) quando difere do comercial: o MOC 7.0,
  Anexo II, item 3.1.7 (p. 11), manda mostrar os dois.
- Tipografia do MOC 7.0, Anexo II, item 3.7 (p. 15 e 16), e impressora de
  impacto: veja a conferência abaixo.

## Fontes e suposições

Fontes oficiais lidas na íntegra em 25/12/2026, baixadas do Portal da NF-e e do
Confaz:

- NT 2026.010 v1.10 (07/12/2026), que substitui a v1.00.
- NT 2026.012 v1.00 (23/12/2026), valor final do produto, e NT 2026.013 v1.00
  (18/12/2026), Imposto Seletivo.
- NT 2025.002 v1.62, campos e regras do IBS, da CBS e do IS no XML.
- [MOC 7.0, Anexo II](https://www.confaz.fazenda.gov.br/legislacao/arquivo-manuais/moc7-anexo-ii-manual-especificacoes-tecnicas-danfe-codigo-barras.pdf),
  Manual de Especificações Técnicas do DANFE e Código de Barras.

Da NT Conjunta 2025.001 v1.00 (CNPJ alfanumérico), a seção 6 foi conferida em
31/10/2026.

### Conferência com o Anexo II do MOC 7.0

| Ponto                                                     | Anexo II                                                                                                     | Situação                                                                                                                                                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Largura do código de barras, 8,1 cm com as margens claras | 6 cm para laser e jato de tinta; 11,5 cm só para impressora de impacto (item 2, p. 7)                        | Atende em laser e jato de tinta. Não atende em impacto: o quadro do modelo não comporta 11,5 cm                                                                                                                                          |
| Módulo de 0,021 a 0,027 cm e barra de 1,1 cm              | Módulo de 0,02 cm e altura de 0,8 cm (item 2, p. 7)                                                          | Atende                                                                                                                                                                                                                                   |
| Margem de 14 pt (0,49 cm)                                 | De 0,2 a 0,8 cm (3.6.2, p. 15)                                                                               | Atende                                                                                                                                                                                                                                   |
| "SEM VALOR FISCAL" em homologação                         | Nas informações complementares ou em marca d'água (item 3, p. 8)                                             | Atende, nos dois lugares. O texto das demais marcas é escolha nossa, sem regra no Anexo                                                                                                                                                  |
| Cabeçalho repetido nas folhas seguintes                   | Obrigatório (3.5, p. 14)                                                                                     | Atende                                                                                                                                                                                                                                   |
| `infAdFisco` nas informações complementares               | Obrigatório, com o `infCpl` (3.1.8, p. 11)                                                                   | Atende; o prefixo "Inf. ao fisco:" e as frases "Nota do DANFE:" são nossos                                                                                                                                                               |
| "Reservado ao fisco" em branco                            | O contribuinte não preenche (3.1.9, p. 12)                                                                   | Atende                                                                                                                                                                                                                                   |
| Dados adicionais continuam depois do último item          | Na folha seguinte, no mesmo quadro ou no de produtos (3.1.8, p. 12)                                          | Atende                                                                                                                                                                                                                                   |
| Duplicatas e volumes continuam em outra folha             | A folha adicional recebe só itens e informações complementares (3.5, p. 14)                                  | Não atende. A nota com mais de seis duplicatas ou dois volumes, ou com textos longos neles, pode não caber na folha 1, e cortar perderia dado do XML                                                                                     |
| Fonte Helvetica                                           | Times New Roman ou Courier New (3.7, p. 15)                                                                  | Não atende. O modelo da NT 2026.010, mais novo, também usa fonte sem serifa                                                                                                                                                              |
| Corpos de 4,5 a 14 pt                                     | Mínimos de 6 pt nos rótulos, 10 pt no conteúdo, 12 pt no nome do emitente e 8 pt no endereço (3.7.3 a 3.7.9) | Não atende nesses campos, nem em número, série e folha (10 pt), nem em "DOCUMENTO AUXILIAR…", "ENTRADA" e "SAÍDA" (8 pt). O endereço do emitente sai sem o negrito do 3.7.6. Os quadros da reforma não cabem na folha com esses tamanhos |

O conteúdo dos itens e das informações complementares (6,5 pt) atende ao mínimo
de 6 pt.

## Prova

`packages/fiscal-nfe/danfe.test.ts` gera PDFs a partir de NF-e sintéticas
(`packages/fiscal-nfe/tests/danfeFixtures.ts`), válidas no XSD e assinadas com
a chave sintética do corpus, que não é ICP-Brasil, e os lê com o pdf.js. O
teste confere texto, número de folhas, valores exatos, marcas, determinismo
por SHA-256, a situação para cada evidência, a sequência CODE-128 e a leitura
das barras desenhadas de volta para a chave. Cada texto precisa caber na folha
e nenhum texto pode se sobrepor a outro ou ao rodapé. Com
`DANFE_PNG_DIR=<pasta>`, o teste grava cada PDF e cada folha em PNG para a
conferência visual:

```sh
DANFE_PNG_DIR="$TEMP/danfe-png" vp test run packages/fiscal-nfe/danfe.test.ts
```

O teste não mede tempo: no CI, sob carga, o leiaute de um XML grande já levou
vários segundos, mais que uma quebra de linha quadrática leva na máquina de
desenvolvimento. Em vez disso, ele conta os caracteres que a quebra de linha
(`breakLines`) pede para medir e exige um teto linear por caractere do texto.
Na máquina de desenvolvimento, a geração leva poucos segundos mesmo nos casos
extremos. Nenhum desses XMLs foi autorizado; a leitura por scanner do código
de barras impresso não foi testada.
