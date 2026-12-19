# Consulta documental

A consulta usa os documentos persistidos pela [importação XML](IMPORTS.md). Backend em `platform/convex`, painel em `apps/console`.
O contrato externo canônico está em `packages/contracts/src/external.ts`.
`documents.ts` projeta o modelo fiscal e deriva os tipos desse contrato. A integração pelo SDK
gera OpenAPI, tipos do SDK e referência; veja [SDK.md](../v1.0/SDK.md).

## API e autorização

Todas as rotas exigem chave Bearer de projeto, `X-Environment` igual ao
ambiente da chave (outro valor responde `ENVIRONMENT_DENIED`), `companyId` na
query e concessão vigente `documents:read`; o reprocessamento exige também
`documents:import`. No site, `production` atende só a empresa com a captura
fiscal liberada, ou já desativada, para ler o que foi capturado
([liberação fiscal](CAPTURE.md#liberação-fiscal-no-site)); outra empresa
responde `NOT_FOUND`. Importação não roda em `production` no site, então o
reprocessamento também não, nem pela API nem pelo console. A identidade do
projeto vem da chave. Os IDs públicos identificam documento, versão, artefato
e operação; não são IDs internos de storage nem concedem acesso por si mesmos.
O painel usa sessão Better Auth, vínculo ativo, acesso à empresa e papel, sem
projeto nem concessão ([ADR 0005](../adr/0005-console-sem-projeto.md)).
Owner/admin/operator consultam e reprocessam; viewer consulta; developer lê
pelas integrações, não pelo painel.

| Método e caminho                           | Conteúdo                                                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/documents`                        | `page`, `nextCursor`, `indexing`; filtros `status`, `source`, `from`, `to`, `key`, `limit`, `cursor`                   |
| `GET /v1/documents/{id}`                   | Envelope documental `documents/1`, `model` `55`, `57`, `65`, `67` ou `nfse`, resumo, payload, versão e situação fiscal |
| `GET /v1/documents/{id}/json`              | O mesmo DTO público do detalhe; aceita `versionId` histórico                                                           |
| `GET /v1/documents/{id}/items`             | Itens da `versionId` obrigatória, com cursor e valores exatos                                                          |
| `GET /v1/documents/{id}/events`            | Histórico paginado de `kind=event` (padrão) ou `event-summary`                                                         |
| `GET /v1/documents/{id}/versions`          | Versões publicadas, origem e payload, incluindo resultados anteriores                                                  |
| `GET /v1/documents/{id}/files`             | Artefatos originais distintos com nome, tamanho, SHA-256 e disponibilidade                                             |
| `GET /v1/document-artifacts`               | Originais sem documento reconhecido e respectivo diagnóstico                                                           |
| `GET /v1/document-artifacts/{id}/original` | Bytes originais como attachment, autorização revalidada antes de responder                                             |
| `GET /v1/documents/{id}/danfe`             | PDF do DANFE da NF-e 55 como attachment, gerado na primeira chamada ([DANFE](#danfe))                                  |
| `POST /v1/documents/{id}/reprocess`        | JSON vazio e `Idempotency-Key`; HTTP 202 com `operationId`, `reused` e `Location` da operação                          |

JSON usa `{ data, requestId }`; erros usam `{ error, requestId }`. Campos de
query desconhecidos ou duplicados são rejeitados. Datas `from`/`to` são
milissegundos UTC inclusivos da primeira importação, não da emissão. A UI
converte datas de calendário para esse intervalo. `key` aceita os 44 caracteres da chave NF-e ou a identidade `nfse:...`; `source` aceita `imported-xml` ou `distribution-xml` (captura). Status: `unknown`,
`authorized`, `cancelled`, `denied`, `conflict`. O cursor vincula a consulta;
acesso é revalidado mesmo ao continuar uma página.
Na listagem, o escopo é autorizado uma vez por consulta e cada documento é
conferido no banco antes da resposta. Quando todos já estão indexados, o REST
dispensa a mutation de inicialização. No detalhe e nas subrotas de leitura JSON,
a consulta que confere o índice já seleciona a resposta. Uma lacuna aciona o
backfill limitado e uma nova consulta autorizada. A leitura de conteúdo em
blob mantém a reconferência da seleção. Uma mutation pequena ainda confere chave, projeto e
expiração a cada leitura HTTP, para que o cache da query não prorrogue acesso.
A comparação hospedada preservou
resposta e cursor com menos leituras por página.

O download nunca retorna uma URL privada de storage. A API usa proxy; a UI
emite ticket de 60 segundos, guarda apenas seu hash no banco e envia o token
em `X-Download-Token`. O endpoint aceita somente a origem do console. Confere
membro, acesso à empresa e suas versões antes e depois de ler o arquivo; o
ticket pertence ao projeto do console. A autorização do ticket é mutation para reavaliar o relógio a cada
requisição, inclusive com query cache aquecido. Respostas usam `no-store`,
`nosniff` e attachment. Retenção do original é independente da projeção.
Antes de servir um original quente, a REST e o ticket conferem o SHA-256 e o
tamanho do arquivo em `_storage` contra os gravados no artefato; divergência
responde `ORIGINAL_UNAVAILABLE` (404) sem cobrar o download, como o objeto
frio divergente responde `UNAVAILABLE`. Fora da reidratação (ADR 0009) e da
exclusão por retenção, só `lib/originalStore.ts` escreve `documentArtifacts`:
grava o hash conferido contra o arquivo e depois só muda vínculos ou a
passagem para a camada fria; `insertFiscal` e `patchFiscal` recusam a tabela
(#110).
A emissão de tickets é limitada a 60 por minuto por organização e membro.
Nas rotas de ticket (`/v1/document-download`, `/v1/export-download` e
`/v1/import-upload`), cada ticket desconhecido ou expirado (404, ou 409
`UPLOAD_EXPIRED`) conta para o endereço de origem assinado pelo Worker (/64 no
IPv6): 30 por minuto (`TICKET_MISSES_PER_MINUTE`). Esgotado o orçamento, o
endereço recebe 429 `RATE_LIMITED` com `Retry-After` antes de qualquer busca,
até a janela virar. Outras recusas (capacidade, arquivo, acesso revogado) não
contam. Fora da instalação, chamada direta não tem endereço confiável e não
entra nesse limite: um balde único deixaria qualquer um travar todos.
Os metadados de `importFiles` aceitos são preservados junto da procedência;
não há política de exclusão dessa linha nesta entrega.

Depois da reativação de uma organização do arquivo econômico, as rotas de
documento aceitam o ID anterior do documento, da versão (`versionId`) e do
original, e respondem o recurso atual com o `id` novo. `summary`, `version`
e os arquivos que voltaram trazem `originalId`, o primeiro ID
([SDK.md](../v1.0/SDK.md#ids-depois-da-reativação)). O reprocessamento
compara a chave de idempotência pelo ID como foi enviado.

## DANFE

O DANFE é a representação auxiliar da NF-e; o documento continua sendo o XML,
preservado e baixado como antes ([DANFE.md](DANFE.md)). A rota
`GET /v1/documents/{id}/danfe` e o botão "Baixar DANFE (PDF)" do console
seguem as regras dos downloads acima: `documents:read`, concessão,
`X-Environment`, `companyId`, isolamento por organização, empresa e ambiente
e autorização conferida antes e depois de ler o arquivo. Os testes cobrem
chave sem escopo, revogada, concessão sem `documents:read`, outra organização,
outra empresa da mesma organização, `X-Environment` errado e Produção no
sandbox sem liberação; no console, login sem vínculo e `viewer` sem e com
concessão da empresa. O console usa o mesmo
ticket de 60 segundos (`documentDownloads.danfeTicket`), resgatado em
`/v1/document-download`. A resposta é `application/pdf`, com
`Content-Disposition: attachment; filename="danfe-<chave>.pdf"`, `no-store` e
`nosniff`. O download do DANFE é auditado como `http.danfeDownload`, com o
documento como alvo ([OBSERVABILITY.md](OBSERVABILITY.md)). O botão só aparece
na versão atual de uma NF-e 55 completa cujo original está disponível.

Só a NF-e modelo 55 cuja versão publicada tem o XML completo tem DANFE; a
NFC-e 65, o CT-e 57 e o CT-e OS 67 respondem `DANFE_UNAVAILABLE`, e o console
não oferece o botão; o DACTE não existe na plataforma.
Resumo, evento sem nota, NFS-e e XML recusado pelo gerador respondem
`DANFE_UNAVAILABLE` (409). Um histórico com mais de 100 versões de evento ou
mais de 20 cancelamentos distintos responde o mesmo código, com mensagem
própria sobre o excesso de eventos. Original ou evento cujo arquivo não está
mais guardado responde `ORIGINAL_UNAVAILABLE` (404) antes de gerar: um DANFE
sem o cancelamento guardado mostraria a nota como válida.

A geração lê o XML original da versão publicada e os `procEventoNFe` de
cancelamento ligados ao documento na mesma organização, empresa e ambiente,
deduplicados por SHA-256, confere o hash
de cada arquivo e chama `renderDanfe` numa action Node
(`danfeWorker.render`). Evento sem retorno da SEFAZ e resumo de evento não
entram. Com cancelamento, a origem impressa é "evento de cancelamento
preservado na plataforma, sem consulta ao fisco". O XML não é alterado.

O PDF fica em `documentDanfes`, um por documento, com versão do gerador,
SHA-256 do XML, SHA-256 do conjunto ordenado de eventos com a origem, número
de eventos, origem, SHA-256 e tamanho do PDF e instante da geração. A próxima
chamada reutiliza o arquivo enquanto a versão e os dois hashes forem os
mesmos. Um cancelamento importado depois ou outra versão do gerador produzem
um PDF novo, que substitui o anterior (linha e arquivo). Ao gravar, a
plataforma recalcula a chave atual do documento: uma geração lenta de uma
chave que já mudou é descartada com seu arquivo e não substitui a linha mais
nova. Uma recusa do gerador também é gravada para a chave, sem arquivo, e a
nova tentativa responde `DANFE_UNAVAILABLE` sem gerar de novo. O worker recusa
gerar se a versão do pacote diferir da cópia da plataforma. A tabela é da classe
`closure`: um cache que sai no expurgo da organização, porque o PDF é refeito
do original, que segue na guarda fiscal. No arquivo econômico a linha fica
quente, o documento é reescrito na reativação e o PDF não entra no pacote
([RETENTION.md](RETENTION.md)).

A primeira chamada gera o PDF dentro da própria requisição: a HTTP action
chama a action Node com `ctx.runAction` e espera o resultado, sem operação
assíncrona; a geração leva poucos segundos ([DANFE.md](DANFE.md#prova)). Se a
evidência mudar durante a geração ou durante a leitura do arquivo, a resposta é
`UNAVAILABLE` (503, repetível), nunca o PDF antigo. Cada organização gera no
máximo 20 DANFEs por minuto (`organization-danfe-render`), além do limite REST
de cada chamada; uma requisição consome no máximo uma geração, e servir um PDF
já gerado ou uma recusa gravada não conta. Os PDFs não entram no estoque de
arquivos da organização ([USAGE.md](USAGE.md#estoque-e-tráfego)). O download conta em `downloadsBytes`, como o do
original, e a chamada REST em `restReads` quando o plano mede leituras. Não há
evento de uso próprio, porque a geração não é uma operação fiscal.

## Campos projetados e omitidos

O envelope comum carrega IDs públicos, modelo `55`, `65` (NFC-e, só nota
completa, [IMPORTS.md](IMPORTS.md#nfc-e-modelo-65)), `57` e `67` (CT-e e CT-e
OS, [IMPORTS.md](IMPORTS.md#ct-e-modelo-57-e-ct-e-os-modelo-67)) ou `nfse`,
identidade, datas, completude, processamento e situação fiscal. `payload.kind`
discrimina `invoice`, `summary`, `event`, `event-summary`, `service-invoice`,
`transport` e `transport-event`. O `total` do envelope de um CT-e é o
`vTPrest`; o `number`, o `nCT`, e um CT-e conhecido só pelos eventos lê o
número da chave, como a NF-e. `GET /v1/documents/{id}/events` traz, num CT-e,
os eventos `transport-event` com o filtro padrão `kind=event`;
`event-summary` só existe na NF-e. A situação fiscal do CT-e usa a regra
`cte-status/1`.
O `number` do envelope é o `nNF` da NF-e completa e o número da NFS-e. Resumo
e evento não trazem `nNF`: nesses casos, o número vem da chave de acesso,
posições 26 a 34, sem os zeros à esquerda, que o leiaute não permite no `nNF`.
É o mesmo número que a nota completa mostra quando chega depois. Sem chave
válida de modelo 55, `number` fica nulo, e o console nomeia a nota pelo
emitente e pela data. A série (posições 23 a 25) não entra no nome.
As NFS-e importadas de lotes ABRASF antes da
[retirada](IMPORTS.md#lotes-nfs-e-abrasf-retirados) dessa importação, em
02/11/2026, ficam só para leitura. Sua projeção contém número, município emissor,
inscrição municipal, código de verificação, emissão, competência,
prestador/tomador, serviço e valores declarados. Não contém itens de mercadoria
nem eventos NF-e. Sua situação fiscal permanece desconhecida. A aba de arquivos
informa que o download preserva o XML original completo, incluindo todas as
NFS-e do lote.

| Representação    | Projeção explícita                                                                                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NF-e completa    | chave, ambiente fiscal declarado, número, série, emissão, natureza da operação, finalidade, emitente/destinatário, total, `vNF`/`vNFTot`, totais declarados e protocolo                                                                                 |
| Resumo           | chave, emitente, emissão, total, status declarado, número de protocolo e recebimento                                                                                                                                                                    |
| Evento           | chave, autor, tipo, sequência, ocorrência, descrição, ambiente, cancelamento, correção, manifestação e recibo                                                                                                                                           |
| Resumo de evento | chave, autor, tipo, sequência, ocorrência, descrição, protocolo e registro                                                                                                                                                                              |
| CT-e             | chave, ambiente, número, série, emissão, CFOP, natureza, `tpCTe`, modal, serviço, início/fim, emitente, remetente, expedidor, recebedor, destinatário, tomador, `vPrest`, `imp`, resumo de IBS/CBS, `vTotDFe`, chaves de NF-e transportadas e protocolo |
| Evento de CT-e   | chave, ambiente, autor, tipo, sequência, ocorrência, descrição, cancelamento, correção, desacordo, cancelamento do desacordo e recibo                                                                                                                   |
| Item             | número, código, GTIN comercial/tributável, descrição, NCM, CFOP, CEST, pedido/item do pedido, unidades comercial/tributária, quantidades, preços, total e tributos declarados                                                                           |
| Versão           | IDs públicos de versão/operação/artefato, SHA-256, origem, importação/publicação, parser, normalizador, processador, schema, diagnóstico e quantidade de itens                                                                                          |

Valores monetários, quantidades, alíquotas e tributos decimais preservam a string
declarada e são conferidos contra coeficiente/escala antes da projeção. Não há
conversão por `Number` nem cálculo tributário. Tributos conservam caminho,
representação, valor e `basis: declared`. Texto tem limite de 6.000 caracteres;
chave 44, tipo de evento 6, sequência 8, decimal 64, coleção de tributos 400.
O parser e a importação também aplicam seus próprios limites.

### Totais e finalidade da NF-e

`total` é o `ICMSTot/vNF` declarado, na NF-e completa, e o `vNF` do resumo
`resNFe`. Esse significado não mudou. O valor da listagem (`summary.total`) é o
mesmo e nunca passa a ser `vNFTot`. A reforma tributária acrescentou
`total/vNFTot` ao leiaute. Para que o integrador saiba qual valor recebe, a
NF-e completa traz os dois em `declaredTotals`, cada um com a descrição oficial
do campo:

| Campo                   | Origem no XML  | Descrição oficial                        | Fonte                                                   | Ausente no XML |
| ----------------------- | -------------- | ---------------------------------------- | ------------------------------------------------------- | -------------- |
| `declaredTotals.vNF`    | `ICMSTot/vNF`  | "Valor Total da NF-e"                    | XSD PL_010f e PL_010g, `leiauteNFe_v4.00.xsd`, `vNF`    | não ocorre     |
| `declaredTotals.vNFTot` | `total/vNFTot` | "Valor total da NF-e com IBS / CBS / IS" | NT 2025.002 v1.52, seção 6, grupo W03, campo W60, p. 30 | `null`         |

A plataforma não deduz a composição de um valor pelo nome do campo; o console
usa essas descrições, e a nota técnica define o que cada valor contém.

Os dois são texto decimal exato, iguais ao declarado. A plataforma não soma
nem recalcula: `vNFTot` ausente é `null`, nunca zero nem um valor derivado de
`vNF`. Um `vNFTot` declarado como `0.00` aparece como `"0.00"`. A projeção lê
`vNFTot` da coleção `totals` que o parser sempre gravou. Por isso, documentos
importados antes desta mudança já expõem os dois campos, sem reprocessar e sem
tocar no XML original ou no histórico. O resumo `resNFe` não tem `vNFTot` e
continua sem `declaredTotals`.

`purpose` traz a finalidade (`finNFe`) e os tipos de nota de crédito
(`tpNFCredito`) e de débito (`tpNFDebito`). Os códigos ficam como foram
declarados, em texto, ao lado da descrição em português do PL_010g fixado
(`TFinNFe`, `TTpNFCredito` e `TTpNFDebito`, iguais aos do PL_010f). Um código
que esse schema não admite chega com `label: null`, e a etapa XSD do documento
registra a recusa. A finalidade é separada da natureza da operação (`operation`, o
`natOp`) e da situação fiscal. Uma nota de crédito não indica cancelamento.

| Valor                                           | Significado                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------- |
| `purpose: null`                                 | Versão processada antes do parser `nfe-parser/3`. Reprocesse o documento. |
| `purpose.code: null`                            | O XML não informa `finNFe`; o XSD já o recusa.                            |
| `creditNoteType: null` ou `debitNoteType: null` | O XML não informa o tipo.                                                 |

`purpose.inconsistencies` lista as regras de combinação que o XML declarado
descumpre. São quatro regras da NT 2025.002 v1.52, seção 7 (Regras de
Validação), grupo B, p. 32, com a redação oficial:

| Regra    | Texto oficial                                                                                               | Rejeição da SEFAZ                                       |
| -------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| B25.1-10 | "Se informado tipo de nota de débito (tag: tpNFDebito) - Finalidade <> 6-Nota de débito (tag:finNFe)"       | 1139, "Tipo de nota de débito informado indevidamente"  |
| B25.1-20 | "Se finalidade = 6-Nota de débito (tag:finNFe) - Não informado tipo de nota de débito (tag: tpNFDebito)"    | 1009, "Não informado tipo de nota de débito"            |
| B25.2-10 | "Se informado tipo de nota de crédito (tag: tpNFCredito) - Finalidade <> 5-Nota de crédito (tag:finNFe)"    | 1163, "Tipo de nota de crédito informado indevidamente" |
| B25.2-20 | "Se finalidade = 5-Nota de crédito (tag:finNFe) - Não informado tipo de nota de crédito (tag: tpNFCredito)" | 1164, "Não informado tipo de nota de crédito"           |

Um `tpNFDebito` com `finNFe` ausente também conta como B25.1-10, porque a
finalidade não é 6; o XSD já recusa esse XML. O XSD aceita as quatro
combinações; a SEFAZ as rejeita na autorização. A plataforma não avalia
nenhuma outra regra da NT. A importação preserva o documento e mostra a lista.
O console explica o problema em português e não muda a situação fiscal. Um código sem o formato de código (`finNFe` com um dígito, tipos com
dois) recusa a importação com `XML_FIELD_INVALID`.

Documentos persistidos antes do `nfe-parser/3` não têm a finalidade gravada.
Para lê-la, reprocesse o documento pelo console, por
`POST /v1/documents/{documentId}/reprocess` ou pelo SDK. O reprocessamento
cria uma versão nova a partir do XML original preservado, com a chave de
idempotência e os escopos de sempre. As versões antigas continuam no histórico
com `purpose: null`.

O fingerprint da evidência fiscal ignora `purpose`. Sem isso, reprocessar um
original já importado criaria um segundo fingerprint para os mesmos bytes, e a
reconstrução marcaria `PROCESSING_DISAGREEMENT` em todo documento antigo. Os
testes fixam os fingerprints que o `nfe-parser/2` gravou para o corpus
sintético. Divergência em `total`, nos itens ou nas etapas técnicas continua
gerando conflito.

### Campos da NT 2026.008

A NT 2026.008 v1.00 acrescentou quatro campos ao leiaute. O pacote oficial que
os contém, o PL_010g v1.03 (NT 2026.006 v1.00 e NT 2026.008 v1.00), foi
publicado no portal em 26/10/2026 e é o pacote de NF-e fixado desde então. O
parser `nfe-parser/4` lê esses campos, e a projeção os entrega em
`nt2026008`. A descrição de cada um é a da NT, seção 2 (Leiaute da NF-e), p. 6,
e o console a mostra resumida sem mudar o sentido:

| Campo           | Onde                                         | Descrição oficial                                                             | No console                                                  | Ausente no XML |
| --------------- | -------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------- |
| `vUnComLiq`     | Item, `prod` (I11b)                          | "Valor Líquido Unitário do Produto ou Serviço (sem tributos)"                 | Valor líquido unitário (sem tributos)                       | `null`         |
| `vProdLiq`      | Item, `prod` (I11c)                          | "Valor Líquido do Produto ou Serviço (sem tributos)"                          | Valor líquido (sem tributos)                                | `null`         |
| `vICMSPrevisto` | Item, `ICMS/ICMSPrevistoPagtoAntecip` (NB02) | "Valor do ICMS Previsto", no "Grupo do ICMS Previsto no Pagamento Antecipado" | Valor do ICMS previsto                                      | `null`         |
| `vProdLiqTot`   | NF-e, `total` (W01a)                         | "Valor Total Líquido dos Produtos ou Serviços (sem tributos)"                 | Valor total líquido dos produtos ou serviços (sem tributos) | `null`         |

Uma versão processada antes do `nfe-parser/4` tem `nt2026008: null` na NF-e e
nos itens (`/items` e exportação); o reprocessamento extrai os campos do
original.

São decimais exatos, iguais ao declarado. A escala segue a NT: `vUnComLiq`
até 10 casas, os outros até 2. Um valor que não é decimal recusa a importação
com `XML_DECIMAL_INVALID`; uma escala maior falha na normalização, sem
arredondar; o XSD também recusa essa escala. `vICMSPrevisto` igual a zero, que
a NT manda informar quando não haverá ICMS, aparece como `"0.00"`. Nas coleções
genéricas `totals` e `taxes`, `vProdLiqTot` e `vICMSPrevisto` aparecem como
`decimal`, pela política gerada do PL_010g.

No PL_010g, `ICMSPrevistoPagtoAntecip` é uma das alternativas do grupo `ICMS`:
o item informa esse grupo no lugar de `ICMS00` a `ICMSSN900`, nunca ao lado de
um deles. Um XML com os dois grupos no mesmo item tem a etapa XSD recusada
(`XSD_INVALID`), é publicado com o original preservado, e a evidência fica
excluída da situação fiscal por `TECHNICAL_VALIDATION_FAILED`. O XSD descreve
`vICMSPrevisto` como "Valor do ICMS que incidirá no momento do fornecimento
futuro".

Documentos no leiaute anterior continuam passando no XSD: para a NF-e 55, o
PL_010g só acrescenta elementos opcionais (os quatro campos e `gPgtoVinc`, da
NT 2026.006, [descrito abaixo](#vinculação-com-a-transação-de-pagamento-nt-2026006)). O
fingerprint da evidência dos documentos sem os campos novos não muda com o
catálogo novo.

Um documento com os campos novos importado enquanto o PL_010f estava fixado
tem a etapa XSD recusada e a situação `unknown`. Reprocessá-lo ou reconstruir
sua situação pelos originais grava a interpretação do PL_010g, que passa no
XSD. A regra `nfe-status/2`, decidida pelo mantenedor em 26/10/2026, deixa
essa interpretação substituir a anterior; a seção
[Catálogo de schemas mais novo](#catálogo-de-schemas-mais-novo) define quando.
A evidência da #395 registra a
reprodução por etapa e a substituição; o
registro de 25/10 traz o calendário do
leiaute e das regras de 2027, que a plataforma não avalia.

Como `purpose`, os campos de `nt2026008` ficam fora do fingerprint da evidência
fiscal; reprocessar um original antigo não cria divergência por causa deles.

### Informações de pagamento (`pag`)

Desde o `nfe-parser/9` (#13), o parser lê o grupo `infNFe/pag` da NF-e e da
NFC-e (grupo YA do MOC), e a projeção o entrega em `payment`: um item por
`detPag`, até 100, na ordem do XML, e o `vTroco`. A NT 2026.006 v1.00, página
3, diz que o grupo de vinculação do split payment "não exclui a obrigação de
preenchimento dos campos dos grupos 'YA. Informações de Pagamento'"; ler o
`pag` é a base sobre a qual o vínculo e uma futura conferência se apoiam. As
descrições são as do XSD do PL_010g:

| Campo              | Descrição no XSD                                                                              | No console                            |
| ------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------- |
| `indPag`           | "Indicador da Forma de Pagamento: 0-Pagamento à Vista; 1-Pagamento à Prazo"                   | À vista ou A prazo                    |
| `tPag`             | "Forma de Pagamento"                                                                          | Descrição da tabela nacional e código |
| `xPag`             | "Descrição do Meio de Pagamento"                                                              | Texto declarado                       |
| `vPag`             | "Valor do Pagamento"                                                                          | Valor em reais                        |
| `dPag`             | "Data do Pagamento"                                                                           | Data, sem fuso                        |
| `CNPJPag`, `UFPag` | "CNPJ transacional do pagamento" e a UF desse CNPJ                                            | CNPJ com a pontuação e UF             |
| `card/tpIntegra`   | "Tipo de Integração do processo de pagamento com o sistema de automação"                      | Integrado ou não integrado            |
| `card/CNPJ`        | "CNPJ da instituição de pagamento"                                                            | CNPJ com a pontuação                  |
| `card/tBand`       | "Bandeira da operadora de cartão"                                                             | Código                                |
| `card/cAut`        | "Número de autorização da operação com cartões, PIX, boletos e outros pagamentos eletrônicos" | Texto declarado                       |
| `card/CNPJReceb`   | "CNPJ do beneficiário do pagamento"                                                           | CNPJ com a pontuação                  |
| `card/idTermPag`   | "Identificador do terminal de pagamento"                                                      | Texto declarado                       |
| `vTroco`           | "Valor do Troco"                                                                              | Valor em reais                        |

`vPag` e `vTroco` são decimais exatos (`TDec_1302`), lidos e normalizados
pelos helpers de `@freecorps/fiscal-core`: o texto declarado e a escala
passam inteiros para a REST, sem ponto flutuante nem arredondamento. Códigos e
CNPJs ficam como texto, com os zeros à esquerda. Um campo opcional que o XML
omite é `null`, nunca zero.

| Situação                                         | `payment`                          |
| ------------------------------------------------ | ---------------------------------- |
| Grupo com pagamentos                             | `{ "detPag": [ … ], "vTroco": … }` |
| Grupo ausente ou sem `detPag`, recusado pelo XSD | `{ "detPag": [], "vTroco": … }`    |
| Versão processada antes do `nfe-parser/9`        | `null`; reprocesse o documento     |

O parser confere os formatos do PL_010g, nem mais nem menos: `tPag` e `tBand`
com dois dígitos; `indPag` 0 ou 1; `tpIntegra` 1 ou 2; `dPag` como data do
calendário dos anos 2000 (`TData`); `CNPJPag`, `card/CNPJ` e
`card/CNPJReceb` com 14 posições; `UFPag` como uma das 27 UFs, só junto do
`CNPJPag`; `xPag` (2 a 60), `cAut` (1 a 128) e `idTermPag` (1 a 40) como
`TString`. Um valor fora desses formatos recusa a importação com
`XML_FIELD_INVALID`, um `vPag` ou `vTroco` que não é decimal não negativo com
`XML_DECIMAL_INVALID`; mais de duas casas decimais falham a etapa de normalização (`NORMALIZATION_INVALID` em `checks.normalization`)
e mais de 100 `detPag` com `XML_LIMIT_EXCEEDED`. Reprocessar um documento cujo
original tem o grupo nesse estado grava uma versão recusada, que não
substitui a publicada. O formato exato do decimal (`TDec_1302`: até 13
dígitos inteiros, duas casas, sem zero à esquerda) fica com a etapa XSD, como em
`vNF`: um `vPag` de `1.5` é lido e a nota sai com `XSD_INVALID`. A anotação do
XSD diz que `vPag` "poderá ser omitida quando a tag tPag=90", mas o elemento
não tem `minOccurs="0"`; o parser segue o schema e recusa o `detPag` sem
`vPag`.

#### Forma de pagamento (`tPag`)

O XSD confere só os dois dígitos de `tPag`. `tPagLabel` traz a descrição do
código na
[Tabela de Meios de pagamento](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=uekMIW1ydFM%3D)
nacional publicada em 06/03/2026 (XLSX com SHA-256
`f85d4a6d50390f824921703d166d3f2f4ec637b7244fa922248ef14e782d8a2d`), coluna
"Descrição", sem os espaços finais de 05 e 24. A tabela fica em
`packages/contracts/src/documents.ts` (`nfePaymentTypeLabels`, com
`nfePaymentTypeLabelsSource`). É a mesma tabela que traz os códigos 15, 17,
18, 20, 23 e 24 do `tpMeioPgto`, mas o `gPgtoVinc` usa as descrições do IT
DFe 2026.001 ([abaixo](#meio-de-pagamento-tpmeiopgto)); as duas listas de
rótulos ficam separadas porque vêm de fontes diferentes.

Um código fora da tabela continua como declarado, com `tPagLabel: null`, e o
console mostra "Fora da Tabela de Meios de Pagamento de 06/03/2026" com o
código. O rótulo é derivado na projeção, não gravado: uma versão nova da
tabela não exige reprocessar.

**O que a plataforma não avalia.** O grupo descreve o pagamento declarado
pelo emitente. A plataforma não confere `vPag` com `vNF` nem com o troco,
não aplica as regras de validação do MOC sobre o grupo (por exemplo, `xPag`
exigido para `tPag` 99, ou `card` para cartões) e não confirma pagamento,
liquidação financeira ou recolhimento de IBS e CBS. O grupo não muda a
situação fiscal e, como `nt2026006`, fica fora do fingerprint da evidência
fiscal: reprocessar um original antigo não cria `PROCESSING_DISAGREEMENT`.

No console, o cartão "Informações de pagamento" aparece na aba Dados de toda
NF-e completa lida pelo `nfe-parser/9`; numa versão anterior, a aba diz que o
grupo não foi extraído e pede o reprocessamento.

### Vinculação com a transação de pagamento (NT 2026.006)

O PL_010g traz também o grupo opcional `infNFe/gPgtoVinc`, "Informações da
Vinculação com a Transação de Pagamento" (NT 2026.006 v1.00), depois de
`infIntermed`, com o tipo `TPgtoVinc` de `DFeTiposBasicos_v1.00.xsd`. O parser
`nfe-parser/6` o lê, e a projeção o entrega em `nt2026006.gPgtoVinc`: um item
por `gPgto`, até 99, na ordem do XML. As descrições são as do XSD:

| Campo                    | Descrição no XSD                                                                | No console                            |
| ------------------------ | ------------------------------------------------------------------------------- | ------------------------------------- |
| `nPag` (atributo)        | "Número sequencial do pagamento"                                                | Título "Pagamento N"                  |
| `idTransacao` (atributo) | "Identificador da transação financeira, de acordo com a transação de pagamento" | Identificador da transação financeira |
| `tpMeioPgto`             | "Código do meio de pagamento (ver IT DFe 2026.001)"                             | Meio de pagamento: descrição e código |
| `CNPJReceb`              | "CNPJ do recebedor do pagamento"                                                | CNPJ com a pontuação                  |
| `CNPJBasePSP`            | "CNPJ base da instituição financeira ou de pagamento"                           | Oito posições, como `12.345.678`      |

Todos são texto, como declarados: códigos e CNPJs mantêm os zeros à esquerda
e nunca viram número. Cada item traz também `tpMeioPgtoLabel`, a descrição do
código na tabela abaixo, derivada na projeção e não declarada no XML.

| Situação                                  | `nt2026006`                    |
| ----------------------------------------- | ------------------------------ |
| XML sem o grupo                           | `{ "gPgtoVinc": null }`        |
| Grupo com pagamentos                      | `{ "gPgtoVinc": [ … ] }`       |
| Grupo sem `gPgto`, recusado pelo XSD      | `{ "gPgtoVinc": [] }`          |
| Versão processada antes do `nfe-parser/6` | `null`; reprocesse o documento |

O parser confere os formatos do XSD, nem mais nem menos: `nPag` de 1 a 990, sem
zero à esquerda; `idTransacao` do tipo `TStringRTC`, com 2 a 35 caracteres
entre U+0020 e U+00FF e sem espaço no início ou no fim; `tpMeioPgto` com dois
dígitos; `CNPJReceb` com 14 posições e `CNPJBasePSP` com 8. Como um
`vProdLiqTot` que não é decimal, um valor fora desses formatos recusa a
importação inteira com `XML_FIELD_INVALID`, e mais de 99 `gPgto` com
`XML_LIMIT_EXCEEDED`. Reprocessar um documento já importado cujo original tem
o grupo nesse estado grava uma versão recusada, que não substitui a versão
publicada. O contrato REST usa os mesmos formatos, então um valor aceito pelo
parser nunca falha na validação da resposta.

No console, a seção "Vinculação com a transação de pagamento" aparece na aba
Dados quando o XML declara o grupo. Numa versão processada antes do
`nfe-parser/6`, a seção diz que o grupo não foi extraído e pede o
reprocessamento; num XML sem o grupo, ela não aparece.

#### Meio de pagamento (`tpMeioPgto`)

O PL_010g não descreve os códigos de `tpMeioPgto`; o XSD confere só os dois
dígitos (`[0-9]{2}`). A tabela é a do "Informe Técnico 2026.001, Versão 1.01"
(título da capa), sobre meios de pagamento, publicado em 25/08/2026 no
[Portal da NF-e](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=vZg2QuZtVg0%3D)
(PDF com SHA-256
`1e58913755c4e617f30619448909dd9ef82b0c772bcd44dc85774e77bcd28900`), página 3:
"O grupo de informação da vinculação da transação de pagamento utilizará os
seguintes códigos estabelecidos nesta tabela". As descrições são as do IT,
sem o asterisco de 23 e 24 (abaixo, por quê):

| `tpMeioPgto` | `tpMeioPgtoLabel`            |
| ------------ | ---------------------------- |
| `15`         | Boleto                       |
| `17`         | Pix QRCode                   |
| `18`         | TED                          |
| `20`         | PIX chave ou QRCode estático |
| `23`         | Pix automático               |
| `24`         | TEF / booktransfer           |

O IT marca 23 e 24 com asterisco: "Novos códigos que serão atualizados na
tabela nacional". O rótulo não leva o asterisco porque a
[Tabela de Meios de pagamento](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=uekMIW1ydFM%3D)
nacional, publicada em 06/03/2026 (XLSX com SHA-256
`f85d4a6d50390f824921703d166d3f2f4ec637b7244fa922248ef14e782d8a2d`), já traz
23, "Pagamento Instantâneo (PIX) - Automático", e 24, `TEF - "Book Transfer"`,
válidos desde 04/05/2026 pelo
[IT 2024.002 v1.11](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=6KiYymMwdyQ%3D)
(PDF com SHA-256
`19953feb5695e728cf15a91be144b7115b3079a31be5ba0fa6eb46af58db1172`). Os rótulos
seguem as descrições do IT 2026.001, a fonte do grupo `gPgtoVinc`, e não as da
tabela nacional.

O rótulo fica num campo irmão, `tpMeioPgtoLabel`, e não no formato
`{ code, label }` de `purpose`: `tpMeioPgto` continua o texto com o nome da tag
XML, como saiu na #530, e a descrição vem de um Informe Técnico, não do schema
fixado, de onde vêm os rótulos de `purpose`.

A tabela fica em `packages/contracts/src/documents.ts`
(`nfePaymentMeansLabels`), com a versão do IT ao lado
(`nfePaymentMeansLabelsSource`). O IT diz que a inclusão de códigos válidos
será feita por atualizações dele; um código novo entra no contrato com a
versão nova do IT.

Um código fora da tabela não é recusado nem reescrito: `tpMeioPgto` continua
como declarado e `tpMeioPgtoLabel` é `null`. O console mostra "Fora da tabela
do IT DFe 2026.001 v1.01" com o código e avisa, no cartão, que o IT prevê a
rejeição, na autorização, de um meio de pagamento fora da tabela, e que a
plataforma não avalia essa regra. O aviso atribui a regra ao IT e não afirma a
rejeição: a NF-e pode trazer um protocolo de autorização (o do corpus
sintético com o código `03` é fictício), e uma versão nova do IT pode incluir o
código. O schema só confere o formato, e a plataforma não avalia a lista: o
documento segue as mesmas etapas e a situação fiscal não muda.

Os dois documentos oficiais divergem no código da rejeição. O IT DFe 2026.001
v1.01 diz que "A utilização de um código diferente dos relacionados acima
causará a rejeição 1003 – Tipo de Pagamento inválido"; a NT 2026.006 v1.00,
regra YC05-10, cita a rejeição 1273, "Meio de pagamento inválido", para a
mesma conferência. A plataforma não escolhe entre elas e não cita um código de
rejeição no console.

O rótulo não é gravado: a projeção o deriva do código, como os de `purpose`.
Ele não entra no resultado do parser nem no fingerprint da evidência fiscal,
do qual `nt2026006` inteiro já fica fora; documentos já importados com o
`nfe-parser/6` ganham o rótulo sem reprocessar, e uma versão nova da tabela
não cria divergência.

**O que a plataforma não avalia.** O que está acima é o leiaute: o que a
plataforma lê e expõe. As regras de validação da NT 2026.006, que a SEFAZ
aplica ao grupo na autorização, não são avaliadas. A plataforma também não
confere o pagamento com a transação financeira, o recebedor ou a instituição,
e o grupo não muda a situação fiscal. O XSD declara `nPag` e `idTransacao`
únicos no grupo (`xs:unique`), mas o seletor `gPgto`, sem prefixo, não alcança
os elementos do namespace da NF-e (`elementFormDefault="qualified"`, XSD 1.0):
a etapa XSD aceita a repetição, e a plataforma lê os dois pagamentos como
declarados. Um teste de `packages/fiscal-nfe` fixa esse comportamento.

O emitente também pode vincular a NF-e a uma transação de pagamento depois da
autorização, pelo evento 110300 (Vinculação Pagamento). Desde o
`nfe-parser/7` ele entra no histórico de eventos da NF-e, com os campos do
pagamento só no XML original; ele não altera `nt2026006`, não confirma
pagamento e não muda a situação fiscal
([NFE-SCHEMAS.md](NFE-SCHEMAS.md#vinculação-pagamento-110300)).

Uma versão processada antes do `nfe-parser/6` tem `nt2026006: null`. O
reprocessamento pelo console, por `POST /v1/documents/{documentId}/reprocess`
ou pelo SDK extrai o grupo do XML original numa versão nova; as versões
antigas continuam no histórico com `null`. Como `purpose` e `nt2026008`,
`nt2026006` fica fora do fingerprint da evidência fiscal: reprocessar um
original antigo não cria `PROCESSING_DISAGREEMENT`.

Cabeçalho não embute itens; estes têm paginação própria. São omitidos objetos
internos de parsing/normalização, coeficientes auxiliares, storage IDs, URLs de
storage, credenciais, assinatura/certificado bruto e campos fora da lista
explícita. A omissão do DTO não altera o modelo fiscal nem os bytes preservados.
XML é exibido com nó de texto React, sem interpretar HTML.

### GTIN dos itens

O parser `nfe-parser/10` lê `prod/cEAN` e `prod/cEANTrib` de cada item, e a
projeção os entrega em `gtin.commercial` e `gtin.tributary`, nos itens
(`/items` e exportação). O XSD do PL_010g descreve `cEAN` como "GTIN (Global
Trade Item Number) do produto, antigo código EAN ou código de barras" e
`cEANTrib` como "GTIN (Global Trade Item Number) da unidade tributável, antigo
código EAN ou código de barras", com o padrão
`SEM GTIN|[0-9]{0}|[0-9]{8}|[0-9]{12,14}`.

| No XML                                     | `gtin.commercial` / `gtin.tributary`                  | No console                                                                      |
| ------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| Código de 8, 12, 13 ou 14 dígitos          | O texto declarado, com os zeros à esquerda            | O código, em fonte monoespaçada                                                 |
| `SEM GTIN`                                 | `"SEM GTIN"`                                          | `SEM GTIN`                                                                      |
| Elemento vazio, que o XSD admite           | `""`                                                  | Vazio no XML                                                                    |
| Elemento ausente, que o XSD recusa         | `null`                                                | Não informado no XML                                                            |
| Valor fora do padrão (letras, 7 dígitos)   | O texto declarado; a etapa XSD registra `XSD_INVALID` | O texto declarado                                                               |
| Versão processada antes do `nfe-parser/10` | `gtin: null` no item                                  | "Não extraído nesta versão. Reprocesse o documento para lê-lo do XML original." |

O código nunca vira número. O parser não confere o padrão nem o dígito
verificador: recusar o código no parser faria um original já aceito virar
recusa ao ser reprocessado, e as regras de GTIN da NT 2021.003 têm cronograma
por grupo de mercadoria, que não vale como bloqueio de importação histórica. O
XSD continua recusando o que está fora do padrão, com o efeito de sempre sobre
a situação fiscal. Como em todo campo declarado, um elemento dentro de `cEAN` ou `cEANTrib`, ou um
texto acima de 10.000 caracteres, recusa a importação com `XML_FIELD_INVALID`;
o XSD também recusa esses XML, e reprocessar um original assim, aceito antes
do `nfe-parser/10`, dá uma versão recusada, com a anterior preservada no
histórico. A plataforma não consulta o Cadastro Centralizado de GTIN
(CCG): `gtin` é o que o emitente declarou, nunca um resultado de verificação
cadastral.

Uma versão processada antes do `nfe-parser/10` tem `gtin: null`. O
reprocessamento pelo console, por `POST /v1/documents/{documentId}/reprocess`
ou pelo SDK extrai os códigos do XML original numa versão nova; as versões
antigas continuam no histórico com `null`. Como `purpose`, `nt2026008` e
`nt2026006`, `gtin` fica fora do fingerprint da evidência fiscal: reprocessar
um original antigo não cria `PROCESSING_DISAGREEMENT` nem outro
`document.event_received`.

## Paginação e situação fiscal

Listagem usa quatro entradas por documento no índice empresa/ambiente/filtro/
data. A busca por chave usa a identidade documental indexada. Tanto ela quanto
o filtro de resumos usam a linha que o índice devolve na transação autorizada
e conferem escopo, versão completa e sucesso da operação. Página de lista
aceita até 50 resultados; itens 25; eventos, versões e arquivos 20. Há limites
adicionais de linhas e bytes por chamada, podendo produzir página parcial com
cursor. Listagem não percorre histórico nem busca a base inteira no navegador.

### Total e página por posição (#39)

O console conhece o total da lista e abre qualquer página, a última inclusive,
sem percorrer as anteriores. A contagem é do componente
`@convex-dev/aggregate` (`lib/listingCount.ts`), com uma árvore por empresa,
ambiente e `filterKey`, o mesmo prefixo do índice
`by_companyId_environment_filterKey_date`; dentro dela a chave é a data da
listagem e o item é o documento, do mais recente para o mais antigo, como a
lista. `documents.list` recebe `page` (de 1, sem cursor) e devolve
`position: { total, page }`; uma página além da última serve a última. A
página por posição conta a partir do documento mais recente, então um
documento que chega enquanto alguém navega empurra os demais uma posição: a
página 3 pedida depois mostra o último documento que estava na página 2. O
cursor não tem esse deslocamento, porque continua da última chave lida. Total e
página passam pelo mesmo acesso da lista (organização, empresa, ambiente e
concessão) antes de qualquer leitura. A REST continua só por cursor e não
recebe `position`.

Cada escrita em `documentListings` enfileira a mudança da contagem na mesma
mutation (#670, `lib/countQueue.ts`): o componente roda no modo em fila do
`@convex-dev/aggregate`, e o worker dele aplica a fila na ordem dos commits.
Nenhum escritor grava os nós da árvore. Antes, numa empresa com menos de 16
notas a árvore inteira cabia numa folha, e a publicação e a projeção de duas
notas simultâneas sempre colidiam ali; a publicação, a transação mais longa do
processamento, chegava a esgotar as retentativas. A árvore segue cada escrita
confirmada da tabela assim que a fila drena, em milissegundos: total e página
por posição mostram o que o worker já aplicou e se atualizam pela assinatura,
e a REST, que lê a tabela, não espera. Enquanto a fila tem escrita, o
componente recusa leitura e escrita síncronas (`PENDING_OPERATIONS`), então
todo escritor passa `{ async: true }` e todo leitor `stale: true`. Os
escritores são a
inserção, a reescrita e a remoção de `lib/capacityCore.ts` (importação,
captura, reprocessamento, reconstrução da projeção), a purga de
`lib/purge.ts` (encerramento da organização, guarda fiscal, planos), a remoção
das linhas quentes do arquivo econômico e as linhas recriadas ou reescritas
pela reidratação. `platform/convex/lib/listingCount.test.ts` lista esses
escritores e reprova um novo que não passe por `countListing` ou
`countRowWrite`; um `db.insert`, `db.patch`, `db.replace` ou `db.delete` cujo
primeiro argumento não seja o nome literal da tabela (como
`ctx.db.delete(row._id)`) também precisa constar da lista. Uma empresa com
listagens não pode ser removida (`companyHistory`), então a remoção de empresa
não toca a contagem. A reprojeção de um documento só reescreve as listagens
que mudaram (`updateListings` em `lib/documentCore.ts`): reprojetar sem mudar
situação, origem nem data não escreve na tabela nem na árvore, e uma mudança
de situação troca só as duas chaves da situação.

Se a contagem divergir da tabela, a lista não quebra: um documento da árvore
que não existe mais no escopo fica fora da página, que sai com menos linhas, e
o log registra `document_listing_drift` com empresa, ambiente, `filterKey` e
documento. Um documento removido há instantes, cuja saída da árvore ainda está
na fila, também cai nesse caso até a fila drenar; só um registro que persiste
indica divergência. O reparo é `documentListingBackfill:rebuild` com
`{"companyId":…,"environment":…,"cursor":null}`: ele esvazia as árvores da
empresa nesse ambiente e insere de novo cada linha de `documentListings`, 100
por página, cada página agendando a próxima (log `document_listing_rebuild` até
`isDone: true`). O esvaziamento da primeira página espera a fila da contagem
ficar vazia: enquanto houver escrita na fila, a chamada se reagenda um segundo
depois, devolve `cursor: null` e o log mostra `waiting: "count_queue"`. Até a
última página, total e páginas dessa empresa contam só o que já voltou.
Repetir é seguro, e escritas concorrentes enfileiram a própria contagem.

Dois caminhos ficam sem contagem e paginam por cursor, com `position` nulo; o
console mostra só "Página anterior"/"Próxima página" com as páginas já
percorridas:

- o filtro "Conteúdo" (`completeness: "summary"`), que lê o índice de
  completude do documento e filtra as linhas lidas: contá-lo exigiria outra
  árvore mantida por todo escritor de `fiscalDocuments`, para um filtro de
  poucas notas;
- toda a lista enquanto o backfill não termina no deployment (abaixo).

A busca por chave lê no máximo um documento, então o total é a própria página.

A medição `platform/convex/documentsList.benchmark.test.ts` (600 documentos,
20 por página) compara a primeira página por cursor com as páginas por
posição: a primeira lê 80 documentos contra 85 pelo cursor (bytes +5%), a do
meio 90 e a última 87, contra 1.275 documentos lidos ao percorrer o cursor até
o meio. Com período (`from`/`to`), a contagem compara chaves nas bordas: a
primeira página lê 97 documentos (+14%) e 12% mais bytes que pelo cursor. Os
tetos estão em `budget.json` (`benchmarks.documentsList`).

As escritas são síncronas, na transação de quem escreve. Como a chave é a data,
os documentos novos de uma empresa entram no mesmo canto da árvore e se
serializam nela, como já fazem no índice; o modo assíncrono do componente
evitaria isso ao custo de uma contagem atrasada, e não é usado. Hoje isso não
cria um gargalo novo, porque essas escritas se serializavam por organização
em `capacityTotals`. Desde que a #579 dividiu esses totais em faixas, a borda
direita da árvore passa a ser o ponto de serialização de cada empresa; se a
contenção aparecer, o modo assíncrono do componente é a alternativa.

`documentFiscalEvidence` materializa cada variante de `nfe-status/1` por
SHA-256 original e fingerprint da interpretação canônica do próprio pacote
fiscal. Reimportar ou reprocessar a mesma interpretação não amplia esse
conjunto. O fingerprint completo preserva divergências mesmo em campos
omitidos do snapshot fiscal compacto. O histórico de versões não é deduplicado.

### Catálogo de schemas mais novo

A situação fiscal usa a regra `nfe-status/2` desde a #395. Ela repete a
`nfe-status/1`, com uma diferença decidida pelo mantenedor em 26/10/2026:
quando um catálogo de schemas mais antigo recusou os bytes só na etapa XSD e um
catálogo mais novo os aceita, a interpretação nova substitui a anterior na
situação fiscal. As duas continuam em `documentFiscalEvidence` e no histórico
de versões, e o XML original não muda.

Cada interpretação grava seu catálogo em
`metadata.versions.schema.catalogSha256`, desde a primeira validação XML. A
ordem dos catálogos é a lista `SCHEMA_CATALOGS` de `packages/fiscal-nfe`, por
esse hash, e nunca a data de processamento: PL_010f (`1e871b…`), PL_010f
com os eventos da #389 (`de9e38…`, mesma política decimal), PL_010g com
esses eventos (`0122a6…`) e PL_010g com o detalhe do evento 110300 (`4ffaa6…`,
mesma política decimal, #405). Um catálogo fora da lista não é mais novo nem mais antigo
que outro. Cada entrada nova da lista declara os campos de `totals`/`taxes`
que passou a tipar como decimal.

Quando um original tem mais de uma variante, a reconstrução reabre esse
original e o processa com o código atual. Dessa interpretação completa, ela calcula o fingerprint exato que o catálogo mais
antigo teria produzido se recusasse os bytes no XSD: etapa XSD e evidência
fiscal recusadas, e os campos tipados depois sem a representação decimal. A
variante gravada só é substituída se o fingerprint dela for esse. Assim, total,
itens, as outras etapas técnicas e as declarações entram inteiros na
comparação. Continuam em `conflict`, com `PROCESSING_DISAGREEMENT`:

- diferença em total, itens ou qualquer etapa técnica além do XSD;
- duas interpretações com XSD aprovado que diferem;
- catálogo mais novo que recusa o que um mais antigo aceitou;
- catálogo não registrado, ou as duas interpretações do mesmo catálogo.

A tabela continua com a chave `ruleVersion: "nfe-status/1"`, porque o
fingerprint das variantes não mudou; só a resolução entre variantes do mesmo
original é nova. Uma situação gravada antes continua marcada com
`nfe-status/1` até a próxima reconstrução do documento, e
`deriveFiscalSituation(evidências, "nfe-status/1")` reproduz o resultado
anterior. Reprocessar ou reconstruir de novo os mesmos originais dá a mesma
situação.

Checkpoint conserva o resultado provisório na operação. O sucesso da operação,
a classificação de duplicidade/conflito e a troca da versão publicada acontecem
na mesma transação. Leitores continuam vendo a versão anterior durante o
processamento. A identidade idempotente do reprocessamento usa o documento
lógico; a execução fixa o artefato escolhido na reserva. Repetir a mesma chave
recupera essa operação mesmo após o documento evoluir de resumo para completo.
No mesmo projeto, o resumo da importação acompanha a operação mais recente.
Reprocessamento por outro projeto autorizado não muda o ponteiro desse lote.

A reconstrução lê no máximo 257 variantes, em páginas de até dez. Até 256 são
suportadas nesta versão; a 257ª informa `limit-exceeded`. Pendência, limite ou
original indisponível nunca publicam o estado anterior como atual: o status
indexado fica `unknown`, `fiscalSituation` fica nulo e o último resultado
permanece em `previousFiscalSituation`. A interface o identifica como histórico.
Completude e processamento do documento permanecem independentes.

O reducer da validação XML resolve cancelamento, eventos tardios/repetidos e conflitos,
com referências às evidências. Cada publicação incrementa a geração; jobs
antigos não podem finalizar sobre uma geração posterior. Conferência manual
reabre os originais, verifica seu SHA-256 e usa o instante de avaliação
preservado no processamento. Não realiza consulta fiscal externa. A reconstrução
manual exige permissão de importação e tem limite de dez pedidos/minuto/org.
O pedido de conferir os originais permanece na projeção durante indexação e
backfill. Uma publicação automática concorrente conserva essa intenção até
que a geração atual termine, inclusive quando os snapshots já estão salvos.

O Convex não repete uma action agendada que morreu. Por isso cada etapa da
projeção agenda, na mesma transação e sem depender de cron, uma conferência de
si mesma, que olha o estado do job registrado pelo Convex, nunca o tempo
decorrido: uma action espera vaga já como `inProgress`. Etapa na fila ou rodando
só está demorando; etapa morta recomeça a projeção uma única vez. Se a repetição também morrer, o
documento fica `unavailable` até um novo pedido ou publicação (prova:
`platform/convex/documentProjection.test.ts` › "a %s that always dies ends as
unavailable after one retry, and a person can rebuild"). O painel aceita um novo
pedido também em `pending`, a saída de documentos parados antes dessa
conferência existir: a geração nova invalida a anterior.

## Dados anteriores e implantação

Campos novos nas tabelas existentes são opcionais. A primeira leitura
autorizada inicializa uma manutenção idempotente da empresa: até 20 documentos
por mutation, dez versões por job. Esse reparo de leitura não concede novas
permissões nem executa processamento fiscal externo. Publicações antigas ganham
índice de histórico e snapshots recuperados dos originais; resultados e hashes
de saída anteriores não são reescritos. Operações antigas que terminarem após
a atualização também entram nesse caminho. A UI informa indexação pendente.
Cada continuação da indexação verifica sua geração antes de escrever; uma
solicitação nova invalida a cadeia anterior e agenda sua substituta. Se faltar
um original necessário ao backfill, a reconstrução permanece incompleta até
sua restauração. Evidências parciais não podem publicar um estado atual pronto.

A worktree prova as funções e índices no Convex anônimo local. Antes de uma
publicação em ambiente já populado, o responsável Backend/Operações deve
inventariar documentos/versões/bytes, ensaiar o backfill em cópia descartável e
conferir conclusão dos índices antes de ativar as consultas. Para volume que
exija staged indexes, publicar primeiro somente os índices, aguardar o backfill
e então o código leitor. Não remover índices anteriores nem estreitar campos
nesta etapa. A prova local não é medição de custo ou carga de produção.

## Painel e evidências

`/app/{organizationSlug}/documents` conserva seletores e filtros na URL. O
período "Recebido" conta dias inteiros de Brasília, em qualquer fuso do
navegador.
Detalhe e versão histórica usam `document`/`version`. O detalhe é a página do
documento: no lugar do título da lista, das etapas e do seletor de empresa,
"Voltar à lista de documentos" (que conserva os filtros) e o h1 do documento.
Aberto a partir da lista, o detalhe a deixa montada e oculta: ao voltar, a
lista está na mesma página e na mesma rolagem. Mudar um filtro volta à
primeira página; outra empresa, outro documento ou outra versão começam do
zero. A
aba JSON mostra o DTO público, o mesmo corpo de `GET /v1/documents/{id}/json`
(`documents.detail` devolve o `PublicDocument`), com copiar e baixar. Itens,
eventos, histórico e arquivos sem documento paginam com "Página
anterior"/"Próxima página", com as páginas já percorridas numeradas. A lista
de documentos, que conhece o total, mostra a primeira, a última, a atual em
destaque e as vizinhas dela, e abre qualquer uma num clique; sem contagem
(filtro "Conteúdo" ou backfill em curso) ela volta ao anterior/próxima
([Total e página por posição](#total-e-página-por-posição-39)). Na lista, a
barra fica presa ao pé da janela e oferece 20 ou 50 por página (`perPage` na
URL). Os arquivos sem documento reconhecido ficam em "Arquivos
recusados", na página de importação, com o motivo em palavras, o código e o
original; a lista de documentos só mostra um aviso com o link quando
`documents.unclassifiedCount` conta algum (até 20, depois "20+"). A contagem
roda em toda página do console e lê só o índice dos artefatos sem documento,
no máximo 21, sem abrir arquivo, operação ou versão (#44). Um lote NFS-e
ABRASF aceito antes da retirada também fica sem documento próprio, mas não é
recusa: ele leva `nfseBatch` e fica fora desse índice, da contagem e da lista.
A marca segue a operação atual do arquivo: reprocessar uma nota do lote a
tira enquanto o lote é relido, e o arquivo volta a contar como o que a nova
operação disser. Os lotes importados antes da marca precisam de
`unclassifiedMigration:markNfseBatches` com `{"cursor":null}` em cada
deployment com dados, conferindo o alvo por
[deploy-producao.md](../operacao/deploy-producao.md); o log mostra
`nfse_batch_mark` até `isDone: true`. A migração pula as organizações sob
custódia do arquivo econômico (`skipped`), e uma organização restaurada de um
pacote anterior à marca volta sem ela: rode a migração de novo depois de cada
restauração. Até lá, um lote sem marca entra na contagem, mas não na lista.
A contagem da lista de documentos (#39) também precisa de backfill: depois da
publicação, rode `documentListingBackfill:run` com `{"cursor":null}` uma vez
em cada deployment com dados, conferindo o alvo pelo mesmo documento; o log
mostra `document_listing_backfill` até `isDone: true`, e só a última página
marca a contagem como pronta. Até lá, a lista mostra anterior/próxima sem
total, como antes. Repetir é seguro: a migração só insere o que falta, e
desde a publicação cada escritor enfileira a mudança da contagem, que aparece
quando a fila drena. Um deployment novo, sem
listagens, também precisa da execução, que termina na primeira página. O
backup incremental leva as tabelas do componente (`documentListingCount` em
`COMPONENT_PATHS`), então a restauração dele traz tabela e contagem juntas.
Uma importação que traga só as tabelas do app deixa a contagem incoerente com
a tabela; nesse caso refaça a contagem de cada empresa com
`documentListingBackfill:rebuild`
([Total e página por posição](#total-e-página-por-posição-39)).
Reverter o modo em fila (#670) para escritas síncronas não pede migração: as
árvores são as mesmas. Enquanto a fila tiver escrita, porém, o código síncrono
recebe `PENDING_OPERATIONS` em toda leitura e escrita da contagem: a
publicação, as ações do painel que reescrevem listagens, `documents.list` com
`page` e `documents.summaryCount`. Antes de reverter, espere a fila esvaziar
(tabela `pendingOperations` do componente `documentListingCount` vazia no
painel do Convex) e publique o código anterior fora de um lote de importação
ou captura.

A fila fica no próprio componente. `pendingOperations` guarda o que ainda não
foi aplicado; uma operação que o worker não consegue aplicar vai para
`deadLetterOperations`, com o erro, e o log do componente registra
`[aggregate] dead-lettering`. As escritas daqui são idempotentes
(`insertIfDoesNotExist`, `deleteIfExists`) e não deveriam chegar lá; uma que
chegue deixa a contagem divergente, e o reparo é o `rebuild` da empresa. Se a
fila parar de drenar (o worker sem loop agendado, por exemplo depois de uma
importação de snapshot), o
[`kick` do batch worker](https://github.com/get-convex/batch-worker) reinicia
o loop: `bunx convex run --component documentListingCount/batchWorker lib:kick
'{"name":"ops"}'`, conferindo o alvo antes, como todo comando que escreve. O
`rebuild` que espera a fila tenta por até 5 minutos e então para com
`waiting: "count_queue_exhausted"` no log.
A contagem dos resumos da captura (#618) segue o mesmo rito: depois da
publicação, rode `summaryCountBackfill:run` com `{"cursor":null}` uma vez em
cada deployment com dados, conferindo o alvo; ela percorre `fiscalDocuments`
100 linhas por página, o log mostra `summary_count_backfill` até
`isDone: true`, e só a última página marca a contagem como pronta; a marca
entra na fila depois das inserções da página, então só aparece quando elas já
foram aplicadas. Até lá, `documents.summaryCount` lê o índice como antes. Repetir é seguro, e um
deployment novo também precisa da execução. Se a contagem de uma empresa
divergir da tabela (uma escrita fora dos escritores, uma importação só das
tabelas do app), refaça-a com `summaryCountBackfill:rebuild` e
`{"organizationId":…,"companyId":…,"environment":…,"cursor":null}` (log
`summary_count_rebuild`; como o da lista, o esvaziamento espera a fila
vazia). As provas locais de `platform/convex/testing/`
escrevem `fiscalDocuments` por nome, fora da contagem: num deployment do
worktree já com backfill, elas podem deixar a contagem diferente da tabela,
e o `rebuild` repara; a lista delas está em
`platform/convex/lib/listingCount.test.ts`.
Num ambiente que a página de importação não lê (Produção da captura liberada), a seção fica
na aba Captura da empresa, e o aviso de Documentos aponta para lá; quem tem papel
de desenvolvedor, sem essa aba, a vê no fim da própria lista. Abas consultam itens,
eventos e histórico sob demanda. Mudanças de contexto desmontam componentes e
cancelam leitura de XML. Concessões e vínculo são dependências reativas;
revogação remove o conteúdo privado aquecido. Teclado navega pelas abas com
setas, Home e End. Resumo oferece o seu próprio original, sem afirmar conter
XML completo da nota; arquivo não reconhecido conserva diagnóstico e original.

A lista mostra o ambiente escolhido no seletor da lateral; os documentos de
uma empresa com a captura fiscal liberada ficam em Produção
([CAPTURE.md](CAPTURE.md#liberação-fiscal-no-site)). O eyebrow da lista e o
do detalhe dizem o ambiente ("Documentos / Produção"), e todo link de dentro
da lista leva `env=`. O filtro "Conteúdo" lista só as notas que chegaram como
resumo, sem itens (`completeness: "summary"` em `documents.list`, só no
console): o servidor lê o índice de completude do documento, do mais recente
para o mais antigo, e aplica os outros filtros a cada linha lida, então uma
página pode vir menor que o limite e ainda ter a seguinte.
`documents.summaryCount` conta essas notas até 100 para o painel da captura,
sem as que a lista esconde (ainda não publicadas, emitidas). O total vem de
uma árvore do `@convex-dev/aggregate` por organização, empresa e ambiente
(`lib/summaryCount.ts`, #618), no mesmo componente da contagem da lista, que
guarda cada documento que é resumo, está publicado e não foi emitido. Toda
escrita de `fiscalDocuments` passa por `insertFiscal`, `patchFiscal`,
`deleteFiscal` ou `countRowWrite`, que enfileiram, na mesma mutation, a
entrada ou a saída do documento da árvore (a mesma fila da contagem da lista,
#670): a publicação, a chegada do XML completo, a
remoção pela purga e a passagem pelo arquivo frio. A entrada é o id do documento e a
escrita é idempotente, então a retentativa de um worker ou uma segunda entrega
da mesma nota não contam duas vezes. A query lê no máximo 27 linhas, qualquer
que seja o número de resumos (prova:
`platform/convex/consoleSubscriptions.benchmark.test.ts` › "o resumo da Captura lê
linhas com teto, com poucos ou muitos resumos (#618)"). Enquanto o
backfill não termina no deployment, ela lê o índice como antes: pula as notas
escondidas sem que ocupem o lugar das outras, lê no máximo 1.000 linhas e,
passando disso, diz que pode haver mais.
A API REST não muda.

Provas de backend, navegador e critérios de aceite: evidence/72.
A integração desta entrega, publicação remota e aceite final são estados separados.
