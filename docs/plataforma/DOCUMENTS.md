# Consulta documental

A consulta usa os documentos persistidos pela [importação XML](IMPORTS.md). Backend em `platform/convex`, painel em `apps/console`.
O contrato externo canônico está em `packages/contracts/src/external.ts`.
`documents.ts` projeta o modelo fiscal e deriva os tipos desse contrato. A integração pelo SDK
gera OpenAPI, tipos do SDK e referência; veja [SDK.md](../v1.0/SDK.md).

## API e autorização

As rotas, parâmetros e respostas estão na
[referência REST](../v1.0/API-REFERENCE.md). Todas exigem chave Bearer de
projeto, `X-Environment` igual ao ambiente da chave (outro valor responde
`ENVIRONMENT_DENIED`), `companyId` na query e concessão vigente
`documents:read`; o reprocessamento exige também `documents:import`. No site,
`production` atende só a empresa com a captura de NF-e
([liberação fiscal](CAPTURE.md#liberação-fiscal-no-site)), a captura de NFS-e
([ADR 0018](CAPTURE.md#liberação-da-captura-nfs-e-adr-0018)) ou a emissão real
([ISSUANCE.md](ISSUANCE.md#liberação-da-emissão-real)) liberada, ou já
desativada, para ler o que ficou guardado; outra empresa
responde `NOT_FOUND`. Importação não roda em `production` no site, então o
reprocessamento pela API também não. Pelo console, owner, admin e operator
reprocessam ali o documento cujo original veio da captura, com a liberação em
vigor ou já retirada: a operação `documents.reprocess_captured` só relê o XML
guardado, como a [continuação da captura](CAPTURE.md#liberação-fiscal-no-site),
e o painel pergunta a `documents.canReprocess` antes de oferecer a ação. A
identidade do projeto vem da chave. Os IDs públicos identificam documento,
versão, artefato e operação; não são IDs internos de storage nem concedem
acesso por si mesmos. O painel usa sessão Better Auth, vínculo ativo, acesso à
empresa e papel, sem projeto nem concessão
([ADR 0005](../adr/0005-console-sem-projeto.md)). Owner/admin/operator
consultam e reprocessam; viewer consulta; developer lê pelas integrações, não
pelo painel.

Datas `from`/`to` da listagem são da primeira importação, não da emissão. O
cursor vincula a consulta, e o acesso é revalidado mesmo ao continuar uma
página. O campo `indexing` da listagem é sempre `false` e permanece pelo
contrato publicado. Uma mutation pequena confere chave, projeto e expiração a
cada leitura HTTP, para que o cache da query não prorrogue acesso.

O download nunca retorna uma URL privada de storage. A API usa proxy; a UI
emite um ticket curto, guarda apenas seu hash no banco e envia o token em
`X-Download-Token`. O endpoint aceita somente a origem do console e confere
membro, acesso à empresa e versões antes e depois de ler o arquivo. A
autorização do ticket é mutation para reavaliar o relógio a cada requisição,
inclusive com query cache aquecido. Respostas usam `no-store`, `nosniff` e
attachment. Antes de servir um original quente, a REST e o ticket conferem o
SHA-256 e o tamanho do arquivo em `_storage` contra os gravados no artefato;
divergência responde `ORIGINAL_UNAVAILABLE` (404). O objeto frio ausente,
divergente ou fora de alcance responde `UNAVAILABLE` (503, repetível). Nenhuma
das duas falhas conta na cota de downloads
([USAGE.md](USAGE.md#estoque-e-tráfego)). Fora da reidratação (ADR 0009) e da
exclusão por retenção, só `lib/originalStore.ts` escreve `documentArtifacts`;
`insertFiscal` e `patchFiscal` recusam a tabela (#110).

Nas rotas de ticket (`/v1/document-download`, `/v1/export-download` e
`/v1/import-upload`), cada ticket desconhecido ou expirado conta para o
endereço de origem assinado pelo Worker (/64 no IPv6); esgotado o orçamento, o
endereço recebe 429 `RATE_LIMITED` antes de qualquer busca. Outras recusas não
contam aqui; o envio recusado tem limite por emissor do ticket
([USAGE.md](USAGE.md#proteção-das-requisições-rest)). Fora da instalação, chamada direta não tem endereço confiável e não
entra nesse limite: um balde único deixaria qualquer um travar todos.

A chave de API que não existe segue a mesma regra, com orçamento próprio, em
toda a REST (#1047). Chave revogada ou vencida não conta: um sistema que ainda
a usa travaria os vizinhos do mesmo endereço. Esgotado o orçamento, a chave
válida daquele endereço também espera a janela seguinte, porque distingui-la
exigiria a busca que o limite evita.

No painel, as cinco leituras de conteúdo (detalhe, itens e versões do documento;
resultado e histórico da importação) dividem um limite por minuto de cada
membro em cada organização (#1268). O acesso é conferido antes: quem não o tem
recebe a mesma recusa de sempre e não gasta nada. A REST não usa esse limite;
ela tem a admissão e a cota de leituras ([USAGE.md](USAGE.md)).

Depois da reativação de uma organização do arquivo econômico, as rotas de
documento aceitam o ID anterior do documento, da versão (`versionId`) e do
original, e respondem o recurso atual com o `id` novo
([SDK.md](../v1.0/SDK.md#ids-depois-da-reativação)). O reprocessamento
compara a chave de idempotência pelo ID como foi enviado.

## DANFE

O DANFE é a representação auxiliar da NF-e; o documento continua sendo o XML,
preservado e baixado como antes ([DANFE.md](DANFE.md)). A rota
`GET /v1/documents/{id}/danfe` e o botão "Baixar DANFE (PDF)" seguem as regras
dos downloads acima, com o mesmo ticket no console
(`documentDownloads.danfeTicket`), e o download é auditado como
`http.danfeDownload` ([OBSERVABILITY.md](OBSERVABILITY.md)). Só a NF-e modelo
55 cuja versão publicada tem o XML completo tem DANFE; NFC-e, CT-e, CT-e OS,
resumo, evento sem nota, NFS-e e XML recusado pelo gerador respondem
`DANFE_UNAVAILABLE`, e o DACTE não existe na plataforma. Original ou evento
cujo arquivo não está mais guardado responde `ORIGINAL_UNAVAILABLE` antes de
gerar: um DANFE sem o cancelamento guardado mostraria a nota como válida.

A geração lê o XML original da versão publicada e os `procEventoNFe` de
cancelamento ligados ao documento na mesma organização, empresa e ambiente,
confere o hash de cada arquivo e chama `renderDanfe` numa action Node
(`danfeWorker.render`). Com cancelamento, a origem impressa é "evento de
cancelamento preservado na plataforma, sem consulta ao fisco". O XML não é
alterado.

O PDF fica em `documentDanfes`, um por documento, reutilizado enquanto a
versão, o hash do XML e o hash do conjunto de eventos forem os mesmos. Na NF-e
emitida pela plataforma, a logo da empresa (#1129) entra nesse conjunto só
quando existe: trocar a logo refaz o PDF, e retirá-la volta à chave e ao PDF
de antes da logo. Ao
gravar, a plataforma recalcula a chave atual: uma geração lenta de uma chave
que já mudou é descartada e não substitui a linha mais nova. Uma recusa do
gerador também é gravada, para não gerar de novo. O worker recusa gerar se a
versão do pacote diferir da cópia da plataforma. A tabela é da classe
`closure`: um cache que sai no expurgo da organização, porque o PDF é refeito
do original, que segue na guarda fiscal ([RETENTION.md](RETENTION.md)).

A primeira chamada gera o PDF dentro da própria requisição, sem operação
assíncrona ([DANFE.md](DANFE.md#prova)). Se a evidência mudar durante a
geração ou a leitura, a resposta é `UNAVAILABLE` (503, repetível), nunca o PDF
antigo. A geração tem limite próprio por organização, e servir um PDF já
gerado ou uma recusa gravada não conta. Os PDFs não entram no estoque de
arquivos da organização ([USAGE.md](USAGE.md#estoque-e-tráfego)); o download
conta como o do original. Não há evento de uso próprio, porque a geração não é
uma operação fiscal.

## Campos projetados e omitidos

A projeção é uma lista explícita: o envelope comum carrega IDs públicos,
modelo, identidade, datas, completude, processamento e situação fiscal, e
`payload.kind` discrimina a representação (nota completa, resumo, evento, NFS-e,
CT-e). Os campos de cada representação estão no contrato
(`packages/contracts/src/external.ts`) e no OpenAPI. São omitidos objetos
internos de parsing e normalização, coeficientes auxiliares, storage IDs, URLs
de storage, credenciais, assinatura e certificado brutos e tudo fora da lista.
A omissão do DTO não altera o modelo fiscal nem os bytes preservados. Itens têm
paginação própria e não entram no cabeçalho. XML é exibido com nó de texto
React, sem interpretar HTML.

Critérios que valem para todo campo:

- **Declarado, não calculado.** Valores monetários, quantidades, alíquotas e
  tributos preservam a string declarada, conferida contra coeficiente e escala
  com os helpers de `@freecorps/fiscal-core`. Não há conversão por `Number`,
  soma nem cálculo tributário. Códigos, CNPJs e GTIN ficam como texto, com os
  zeros à esquerda. Um campo opcional que o XML omite é `null`, nunca zero nem
  um valor derivado.
- **O parser confere o formato do XSD, nem mais nem menos.** Valor fora do
  formato recusa a importação (`XML_FIELD_INVALID`, `XML_DECIMAL_INVALID`,
  `XML_LIMIT_EXCEEDED`); o que só o XSD confere fica com a etapa XSD. As regras
  de validação que a SEFAZ aplica na autorização não são avaliadas, salvo onde
  este documento diz.
- **Rótulo derivado na projeção.** A descrição de um código vem da fonte
  oficial citada e é derivada na projeção, não gravada: uma tabela nova não
  exige reprocessar. Código fora da tabela continua como declarado, com rótulo
  `null`.
- **Campo novo fica fora do fingerprint da evidência fiscal.** `purpose`,
  `nt2026008`, `nt2026006`, `payment` e `gtin` não entram nele. Sem isso,
  reprocessar um original já importado criaria um segundo fingerprint para os
  mesmos bytes, e a reconstrução marcaria `PROCESSING_DISAGREEMENT` em todo
  documento antigo. Divergência em `total`, nos itens ou nas etapas técnicas
  continua gerando conflito.
- **Versão anterior ao parser fica `null`.** Uma versão processada antes do
  parser que lê o campo o traz como `null`, e o console diz que ele não foi
  extraído. O reprocessamento pelo console, por
  `POST /v1/documents/{documentId}/reprocess` ou pelo SDK cria uma versão nova
  a partir do XML original; as antigas continuam no histórico. Reprocessar um
  original que o parser novo recusa grava uma versão recusada, que não
  substitui a publicada.

O `number` do envelope é o `nNF` da NF-e completa e o número da NFS-e. Resumo
e evento não trazem `nNF`: o número vem da chave de acesso, sem os zeros à
esquerda, o mesmo que a nota completa mostra quando chega depois. Sem chave
válida de modelo 55, `number` fica nulo, e o console nomeia a nota pelo
emitente e pela data. Num CT-e, `total` é o `vTPrest` e a situação fiscal usa a
regra `cte-status/1` ([IMPORTS.md](IMPORTS.md#ct-e-modelo-57-e-ct-e-os-modelo-67));
a NFC-e entra só como nota completa ([IMPORTS.md](IMPORTS.md#nfc-e-modelo-65)).
As NFS-e importadas de lotes ABRASF antes da
[retirada](IMPORTS.md#lotes-nfs-e-abrasf-retirados) ficam só para leitura, sem
itens nem eventos, com situação fiscal desconhecida; o download preserva o XML
completo do lote.

A NFS-e nacional emitida pelo site ([ISSUANCE.md](ISSUANCE.md#documento-emitido-artefatos-uso-e-auditoria))
tem o mesmo `payload.kind: "service-invoice"`, com a chave de 50 posições em
`key` e `verificationCode: null`, porque o leiaute nacional não tem código de
verificação. O emitente é o grupo `emit` da NFS-e, o município é o `cLocEmi` da
DPS e o total é o `vServ` declarado. Tomador no exterior, identificado por NIF,
sai como `recipient: null` e fica no XML original. O mesmo vale para o destinatário
da NF-e com `idEstrangeiro` (#1384), que o DANFE imprime. O resumo e o envelope ganham
`companyRole` (`issuer`, `taker` ou `intermediary`), lido do XML e ausente nos
demais documentos para que a forma deles não mude. O leitor aceita o CNPJ
alfanumérico nas posições que o `TSIdNFSe` da NT 009 define e, na chave do
leiaute 1.02, as letras do código aleatório (posições 46 a 49),
em qualquer ambiente: a leitura não depende do leiaute que a emissão usa
([ISSUANCE.md](ISSUANCE.md#cnpj-alfanumérico)). O dígito verificador do CNPJ
com letras é conferido; o da chave não, como na numérica.

Os eventos registrados da NFS-e nacional são versões
`payload.kind: "service-invoice-event"` do mesmo documento, e a situação fiscal
segue a regra `nfse-status/1` (`packages/fiscal-nfse/src/status.ts`): a NFS-e
preservada autoriza, porque o leiaute nacional só gera a nota autorizada, e um
evento de cancelamento (101101, 105102, 105104 ou 305101) cancela. Diferente de
`nfe-status/*` e `cte-status/1`, a regra não confere a assinatura: o XML
nacional só entra pelo transporte do próprio servidor com o ADN, e a
importação manual de NFS-e continua fechada. Quem abrir uma porta de entrada
de XML nacional enviado por terceiros precisa trazer a conferência junto. As
evidências ficam em `documentFiscalEvidence` sob a mesma chave
`ruleVersion: "nfe-status/1"` das NF-e e dos CT-e, que é só o nome da tabela.

O leitor da NFS-e nacional recusa o XML que teria mais de uma leitura: malformado,
campo repetido, elemento dentro de valor, data ou hora que não existe e decimal
além do limite exato (#1373). O que um leitor anterior aceitou continua publicado
como estava. Reprocessar grava uma versão recusada, que não substitui a
publicada; reconstruir a situação conferindo o original mostra `conflict`, com
`PROCESSING_DISAGREEMENT`, porque os mesmos bytes têm duas leituras (prova:
`platform/convex/capturesNfse.test.ts` › "a nota aceita por um leitor anterior e
recusada pelo de hoje continua publicada (#1373)").

O resumo ganha `cancellationUnread: true` quando o fisco confirmou o
cancelamento da NFS-e emitida pelo site sem devolver um XML do evento que o
leitor aceite
([ISSUANCE.md](ISSUANCE.md#documento-emitido-artefatos-uso-e-auditoria)).
`fiscalStatus` continua `authorized`, também no filtro por situação, porque a
regra só lê XML preservado; quem consome deve tratar a nota como cancelada. O
campo sai quando o evento é lido.

### Totais e finalidade da NF-e

`total` é o `ICMSTot/vNF` declarado, na NF-e completa, e o `vNF` do resumo
`resNFe`, também na listagem; nunca passa a ser `vNFTot`. A reforma tributária
acrescentou `total/vNFTot` ao leiaute. Para que o integrador saiba qual valor
recebe, a NF-e completa traz os dois em `declaredTotals`, cada um com a
descrição oficial do campo (XSD fixado e NT 2025.002, grupo W03). A plataforma
não deduz a composição de um valor pelo nome do campo; a nota técnica define o
que cada valor contém. `vNFTot` ausente é `null`, e um declarado como `0.00`
aparece como `"0.00"`. A projeção lê `vNFTot` da coleção `totals` que o parser
sempre gravou, então documentos antigos já expõem os dois sem reprocessar.

`purpose` traz a finalidade (`finNFe`) e os tipos de nota de crédito e de
débito, com os códigos como declarados e a descrição do PL_010i fixado. A
finalidade é separada da natureza da operação e da situação fiscal: uma nota
de crédito não indica cancelamento. `purpose.inconsistencies` lista as quatro
regras de combinação B25.1 e B25.2 da NT 2025.002 que o XML descumpre; o XSD
aceita essas combinações e a SEFAZ as rejeita na autorização. A plataforma não
avalia nenhuma outra regra da NT, preserva o documento e não muda a situação
fiscal.

### Campos da NT 2026.008

A NT 2026.008 acrescentou quatro campos (`vUnComLiq`, `vProdLiq`,
`vICMSPrevisto` e `vProdLiqTot`), que a projeção entrega em `nt2026008`, com a
descrição da NT resumida no console sem mudar o sentido. Uma escala maior que a
da NT falha na normalização, sem arredondar. `vICMSPrevisto` igual a zero, que
a NT manda informar quando não haverá ICMS, aparece como `"0.00"`.

No XSD, `ICMSPrevistoPagtoAntecip` é uma das alternativas do grupo `ICMS`: o
item informa esse grupo no lugar de `ICMS00` a `ICMSSN900`, nunca ao lado de
um deles. Um XML com os dois grupos tem a etapa XSD recusada, é publicado com o
original preservado, e a evidência fica fora da situação fiscal.

Um documento com os campos novos importado enquanto o PL_010f estava fixado
tem a etapa XSD recusada e a situação `unknown`. Reprocessá-lo ou reconstruir
sua situação grava a interpretação do catálogo atual, que passa no XSD; a
seção [Catálogo de schemas mais novo](#catálogo-de-schemas-mais-novo) define
quando ela substitui a anterior.

### Informações de pagamento (`pag`)

A projeção entrega o grupo `infNFe/pag` da NF-e e da NFC-e em `payment`, com
um item por `detPag` na ordem do XML e o `vTroco`. A NT 2026.006 diz que o
grupo de vinculação do split payment não exclui o preenchimento do `pag`; ler
o `pag` é a base sobre a qual o vínculo e uma futura conferência se apoiam.

O formato exato do decimal (`TDec_1302`) fica com a etapa XSD, como em `vNF`:
um `vPag` de `1.5` é lido e a nota sai com `XSD_INVALID`. A anotação do XSD
diz que `vPag` "poderá ser omitida quando a tag tPag=90", mas o elemento não
tem `minOccurs="0"`; o parser segue o schema e recusa o `detPag` sem `vPag`.

#### Forma de pagamento (`tPag`)

`tPagLabel` traz a descrição do código na
[Tabela de Meios de pagamento](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=uekMIW1ydFM%3D)
nacional (`nfePaymentTypeLabels`, com a fonte em `nfePaymentTypeLabelsSource`,
de `packages/contracts/src/documents.ts`). É a mesma tabela que traz códigos
do `tpMeioPgto`, mas o `gPgtoVinc` usa as descrições do IT DFe 2026.001
([abaixo](#meio-de-pagamento-tpmeiopgto)); as duas listas de rótulos ficam
separadas porque vêm de fontes diferentes.

**O que a plataforma não avalia.** O grupo descreve o pagamento declarado
pelo emitente. A plataforma não confere `vPag` com `vNF` nem com o troco,
não aplica as regras de validação do MOC sobre o grupo (por exemplo, `xPag`
exigido para `tPag` 99, ou `card` para cartões) e não confirma pagamento,
liquidação financeira ou recolhimento de IBS e CBS. O grupo não muda a
situação fiscal e, como `nt2026006`, fica fora do fingerprint da evidência
fiscal: reprocessar um original antigo não cria `PROCESSING_DISAGREEMENT`.

### Vinculação com a transação de pagamento (NT 2026.006)

O grupo opcional `infNFe/gPgtoVinc` (NT 2026.006, tipo `TPgtoVinc` de
`DFeTiposBasicos_v1.00.xsd`) sai em `nt2026006.gPgtoVinc`, um item por `gPgto`
na ordem do XML; XML sem o grupo dá `{ "gPgtoVinc": null }`. O contrato REST
usa os mesmos formatos do parser, então um valor aceito pelo parser nunca
falha na validação da resposta.

#### Meio de pagamento (`tpMeioPgto`)

O XSD confere só os dois dígitos de `tpMeioPgto`. A descrição,
`tpMeioPgtoLabel`, vem do Informe Técnico DFe 2026.001 publicado no
[Portal da NF-e](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=vZg2QuZtVg0%3D),
a fonte do grupo `gPgtoVinc`, e fica em `nfePaymentMeansLabels`, com a versão
do IT em `nfePaymentMeansLabelsSource`. O IT diz que códigos novos entram por
atualizações dele; um código novo entra no contrato com a versão nova do IT.

O IT marca 23 e 24 com asterisco ("Novos códigos que serão atualizados na
tabela nacional"). O rótulo não leva o asterisco porque a tabela nacional já
os traz desde o IT 2024.002 v1.11; os rótulos seguem as descrições do IT
2026.001, não as da tabela nacional.

O rótulo fica num campo irmão, e não no formato `{ code, label }` de
`purpose`: `tpMeioPgto` continua o texto com o nome da tag XML, como saiu na
#530, e a descrição vem de um Informe Técnico, não do schema fixado.

Um código fora da tabela não é recusado nem reescrito. O console mostra que
ele está fora da tabela do IT e avisa que o IT prevê a rejeição na
autorização, sem afirmá-la: a NF-e pode trazer um protocolo de autorização, e
uma versão nova do IT pode incluir o código. Os dois documentos oficiais
divergem no código da rejeição (1003 no IT DFe 2026.001, 1273 na regra YC05-10
da NT 2026.006); a plataforma não escolhe entre elas e não cita um código de
rejeição no console.

**O que a plataforma não avalia.** O que está acima é o leiaute: o que a
plataforma lê e expõe. As regras de validação da NT 2026.006, que a SEFAZ
aplica ao grupo na autorização, não são avaliadas. A plataforma também não
confere o pagamento com a transação financeira, o recebedor ou a instituição,
e o grupo não muda a situação fiscal. Desde o PL_010i, um `nPag` ou
`idTransacao` repetido no grupo recusa a etapa XSD; a plataforma lê os dois
pagamentos como declarados.

O emitente também pode vincular a NF-e a uma transação de pagamento depois da
autorização, pelo evento 110300 (Vinculação Pagamento). Ele entra no histórico
de eventos da NF-e, com os campos do pagamento só no XML original; ele não
altera `nt2026006`, não confirma pagamento e não muda a situação fiscal
([NFE-SCHEMAS.md](NFE-SCHEMAS.md#vinculação-pagamento-110300)). O motivo de a
plataforma não reavaliar o grupo nem afirmar liquidação está na
[ADR 0019](../adr/0019-split-payment-so-leitura.md).

### GTIN dos itens

A projeção entrega `prod/cEAN` e `prod/cEANTrib` de cada item em
`gtin.commercial` e `gtin.tributary`, como texto declarado: `"SEM GTIN"`,
elemento vazio (`""`, que o XSD admite) e ausente (`null`) ficam distintos.

O parser não confere o padrão nem o dígito verificador: recusar o código no
parser faria um original já aceito virar recusa ao ser reprocessado, e as
regras de GTIN da NT 2021.003 têm cronograma por grupo de mercadoria, que não
vale como bloqueio de importação histórica. O XSD continua recusando o que está
fora do padrão, com o efeito de sempre sobre a situação fiscal. A plataforma
não consulta o Cadastro Centralizado de GTIN (CCG): `gtin` é o que o emitente
declarou, nunca um resultado de verificação cadastral.

## Paginação e situação fiscal

Listagem usa quatro entradas por documento no índice
empresa/ambiente/filtro/data, e a busca por chave usa a identidade documental
indexada; as duas conferem escopo, versão completa e sucesso da operação na
linha que o índice devolve. Há limites de linhas e bytes por chamada, que podem
produzir página parcial com cursor. Listagem não percorre histórico nem busca a
base inteira no navegador.

### Total e página por posição (#39)

O console conhece o total da lista e abre qualquer página sem percorrer as
anteriores. A contagem é do componente `@convex-dev/aggregate`
(`lib/listingCount.ts`), com uma árvore por empresa, ambiente e `filterKey`, o
mesmo prefixo do índice da listagem, e a data como chave. `documents.list`
recebe `page` e devolve `position: { total, page }`. A página por posição
conta a partir do documento mais recente, então um documento que chega
enquanto alguém navega empurra os demais uma posição; o cursor não tem esse
deslocamento. A REST continua só por cursor e não recebe `position`.

Cada escrita em `documentListings` enfileira a mudança da contagem na mesma
mutation (#670, `lib/countQueue.ts`): o componente roda no modo em fila, e o
worker dele aplica a fila na ordem dos commits. Nenhum escritor grava os nós da
árvore. Antes, numa empresa pequena a árvore inteira cabia numa folha, e a
publicação de duas notas simultâneas sempre colidia ali, a ponto de esgotar as
retentativas. Enquanto a fila tem escrita, o componente recusa leitura e
escrita síncronas (`PENDING_OPERATIONS`), então todo escritor passa
`{ async: true }` e todo leitor `stale: true`.
`platform/convex/lib/listingCount.test.ts` lista os escritores e reprova um
novo que não passe por `countListing` ou `countRowWrite`; um `db.*` cujo
primeiro argumento não seja o nome literal da tabela (como
`ctx.db.delete(row._id)`) também precisa constar da lista. Uma empresa com
listagens não pode ser removida, então a remoção de empresa não toca a
contagem.

Se a contagem divergir da tabela, a lista não quebra: a página sai com menos
linhas e o log registra `document_listing_drift`. Um documento removido há
instantes, cuja saída ainda está na fila, também cai nesse caso; só um registro
que persiste indica divergência. O reparo é `documentListingRepair:rebuild` com
`{"companyId":…,"environment":…,"cursor":null}`: ele esvazia as árvores da
empresa nesse ambiente e insere de novo cada linha, uma página agendando a
próxima (log `document_listing_rebuild` até `isDone: true`). O esvaziamento
espera a fila da contagem ficar vazia (log `waiting: "count_queue"`); se ela
não drenar em 5 minutos, para com `waiting: "count_queue_exhausted"`, sinal de
worker parado (veja o `kick` abaixo). Repetir é seguro.

O filtro "Conteúdo" (`completeness: "summary"`) fica sem contagem e pagina por
cursor, com `position` nulo: contá-lo exigiria outra árvore mantida por todo
escritor de `fiscalDocuments`, para um filtro de poucas notas.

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
`metadata.versions.schema.catalogSha256`. A ordem dos catálogos é a lista
`SCHEMA_CATALOGS` de `packages/fiscal-nfe`, por esse hash, e nunca a data de
processamento. Um catálogo fora da lista não é mais novo nem mais antigo que
outro. Cada entrada nova da lista declara os campos de `totals`/`taxes` que
passou a tipar como decimal.

Quando um original tem mais de uma variante, a reconstrução o reabre, o
processa com o código atual e calcula o fingerprint exato que o catálogo mais
antigo teria produzido se recusasse os bytes no XSD. A variante gravada só é
substituída se o fingerprint dela for esse; assim, total, itens, as outras
etapas técnicas e as declarações entram inteiros na comparação. Continuam em
`conflict`, com `PROCESSING_DISAGREEMENT`:

- diferença em total, itens ou qualquer etapa técnica além do XSD;
- duas interpretações com XSD aprovado que diferem;
- catálogo mais novo que recusa o que um mais antigo aceitou;
- catálogo não registrado, ou as duas interpretações do mesmo catálogo.

A tabela continua com a chave `ruleVersion: "nfe-status/1"`, porque o
fingerprint das variantes não mudou; só a resolução entre variantes do mesmo
original é nova. `deriveFiscalSituation(evidências, "nfe-status/1")` reproduz
o resultado anterior.

Checkpoint conserva o resultado provisório na operação. O sucesso da operação,
a classificação de duplicidade/conflito e a troca da versão publicada acontecem
na mesma transação; leitores continuam vendo a versão anterior durante o
processamento. A identidade idempotente do reprocessamento usa o documento
lógico, e a execução fixa o artefato escolhido na reserva: repetir a mesma
chave recupera essa operação mesmo após o documento evoluir de resumo para
completo. Reprocessamento por outro projeto autorizado não muda o ponteiro do
resumo da importação do projeto original.

A reconstrução tem um limite de variantes; acima dele informa
`limit-exceeded`. Pendência, limite ou original indisponível nunca publicam o
estado anterior como atual: o status indexado fica `unknown`,
`fiscalSituation` fica nulo e o último resultado permanece em
`previousFiscalSituation`, que a interface identifica como histórico.

O reducer da validação XML resolve cancelamento, eventos tardios ou repetidos e
conflitos, com referências às evidências. Cada publicação incrementa a geração;
jobs antigos não podem finalizar sobre uma geração posterior. A conferência
manual reabre os originais, verifica seu SHA-256 e usa o instante de avaliação
preservado no processamento, sem consulta fiscal externa; exige permissão de
importação e tem limite por organização. Uma publicação automática concorrente
conserva o pedido de conferir os originais até que a geração atual termine.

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

Campos novos nas tabelas existentes são opcionais. Uma
publicação sem snapshot fiscal o recupera dos originais ao reconstruir a
situação; resultados e hashes de saída anteriores não são reescritos (prova:
`platform/convex/documents.test.ts` › "rebuilds missing evidence from original
bytes without rewriting the versions"). Se faltar um original necessário, a
reconstrução permanece incompleta até sua restauração. Evidências parciais não
podem publicar um estado atual pronto.

Antes de publicar, num ambiente já populado, um índice ou campo que dependa de
dados anteriores, siga [migracoes.md](../operacao/migracoes.md). Para volume
que exija staged indexes, publique primeiro somente os índices, aguarde a
construção e então o código leitor.

## Painel e evidências

`/app/{organizationSlug}/documents` conserva seletores, filtros, página e aba do
documento na URL. A chave de acesso pode ser colada em grupos ou com pontuação;
a identidade da NFS-e ABRASF vai como foi digitada, porque pontuação e minúsculas
fazem parte dela. O
período "Recebido" conta dias inteiros de Brasília, em qualquer fuso do
navegador. A aba JSON mostra o mesmo corpo de `GET /v1/documents/{id}/json`.
Concessões e vínculo são dependências reativas; revogação remove o conteúdo
privado aquecido, e mudanças de contexto cancelam a leitura de XML. Resumo
oferece o seu próprio original, sem afirmar conter XML completo da nota;
arquivo não reconhecido conserva diagnóstico e original e fica em "Arquivos
recusados", na página de importação. A contagem desses arquivos
(`documents.unclassifiedCount`) roda em toda página do console e por isso lê
só o índice dos artefatos sem documento, com teto, sem abrir arquivo,
operação ou versão (#44). Um lote NFS-e ABRASF aceito antes da retirada também
fica sem documento próprio, mas não é recusa: ele leva `nfseBatch` e fica fora
desse índice.

A lista mostra o ambiente escolhido no seletor da lateral, e todo link de
dentro dela leva `env=`. Se a empresa tem Produção é o servidor que diz
(`documents.served`, a mesma regra de `environmentServed` que toda leitura
aplica): basta uma das duas capturas ou a emissão real ter sido liberada uma
vez, também depois de retirada. A tela não refaz essa conta (#1131). Num
ambiente que a página de importação não lê (Produção do site), os arquivos
recusados das duas capturas ficam na aba Captura da empresa, fora dos cartões
delas.

`documents.summaryCount` conta as notas que chegaram como resumo para o painel
da captura, sem as que a lista esconde. O total vem de uma árvore por
organização, empresa e ambiente (`lib/summaryCount.ts`, #618), no mesmo
componente e na mesma fila da contagem da lista. Toda escrita de
`fiscalDocuments` passa por `insertFiscal`, `patchFiscal`, `deleteFiscal` ou
`countRowWrite`, que enfileiram a entrada ou a saída do documento da árvore; a
entrada é o id do documento e a escrita é idempotente, então a retentativa de
um worker ou uma segunda entrega da mesma nota não contam duas vezes. A query
lê um número fixo de linhas, qualquer que seja o número de resumos (prova:
`platform/convex/consoleSubscriptions.benchmark.test.ts` › "o resumo da Captura lê
linhas com teto, com poucos ou muitos resumos (#618)").

### Recuperar as contagens

- **Restauração.** O backup incremental leva as tabelas do componente
  (`documentListingCount` em `COMPONENT_PATHS`), então a restauração traz
  tabela e contagem juntas. Uma importação que traga só as tabelas do app
  deixa a contagem incoerente; refaça-a com `documentListingRepair:rebuild`
  para cada empresa e `summaryCountRepair:rebuild` com
  `{"organizationId":…,"companyId":…,"environment":…,"cursor":null}` (log
  `summary_count_rebuild`; o esvaziamento também espera a fila vazia).
- **Fila parada.** `pendingOperations` guarda o que ainda não foi aplicado; uma
  operação que o worker não consegue aplicar vai para `deadLetterOperations`,
  e o log do componente registra `[aggregate] dead-lettering`. As escritas
  daqui são idempotentes e não deveriam chegar lá; uma que chegue deixa a
  contagem divergente, e o reparo é o `rebuild` da empresa. Se a fila parar de
  drenar (o worker sem loop agendado, por exemplo depois de uma importação de
  snapshot), o
  [`kick` do batch worker](https://github.com/get-convex/batch-worker) reinicia
  o loop, conferindo o alvo antes, como todo comando que escreve:
  `bunx convex run --component documentListingCount/batchWorker lib:kick '{"name":"ops"}'`.
- **Reverter o modo em fila.** Voltar a escritas síncronas não pede migração:
  as árvores são as mesmas. Enquanto a fila tiver escrita, porém, o código
  síncrono recebe `PENDING_OPERATIONS` em toda leitura e escrita da contagem.
  Antes de reverter, espere a fila esvaziar (tabela `pendingOperations` do
  componente `documentListingCount` vazia no painel do Convex) e publique o
  código anterior fora de um lote de importação ou captura.
- **Provas locais.** As provas de `platform/convex/testing/` escrevem
  `fiscalDocuments` por nome, fora da contagem: num deployment do worktree,
  elas podem deixar a contagem diferente da tabela, e o `rebuild` repara; a
  lista delas está em `platform/convex/lib/listingCount.test.ts`.
