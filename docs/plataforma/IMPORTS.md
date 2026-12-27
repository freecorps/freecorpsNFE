# Importação privada de XML

Contrato da importação XML em `platform/convex` e `apps/console`. Não exige
certificado do usuário.

## Reserva, envio e confirmação

A API exige chave de projeto, `X-Environment: sandbox` e concessão vigente
`documents:import` para a empresa. O painel usa a sessão Better Auth, o acesso
à empresa e o papel, sem projeto ([ADR 0005](../adr/0005-console-sem-projeto.md)):
o lote e suas operações pertencem ao projeto do console, e a lista do painel
mostra os lotes da empresa de todos os projetos. Owner/admin/operator podem
importar; viewer consulta. Developer não importa pelo painel. A chave de uma
integração não enxerga lotes criados pelo painel, e o painel lê mas não altera
lotes de integração (envio, confirmação, cancelamento, reprocessamento e
retomada respondem `INTEGRATION_RECORD`).

O protocolo tem três passos: reservar o lote (`POST /v1/imports`, com
`Idempotency-Key` e nome, tamanho e SHA-256 de cada arquivo), enviar os bytes
de cada arquivo com um ticket (`/upload` e `POST /v1/import-upload`) e
confirmar (`/confirm`), que aceita uma operação assíncrona. Rotas, corpos e
limites estão na [referência REST](../v1.0/API-REFERENCE.md). Reserva
divergente com a mesma chave recebe 409. O envio confere tamanho e SHA-256
antes de armazenar e revalida o acesso ao vincular. O ticket desconhecido ou
expirado conta no limite por endereço das rotas de ticket
([DOCUMENTS.md](DOCUMENTS.md)); o corpo recusado, no limite de quem emitiu o
ticket ([USAGE.md](USAGE.md#proteção-das-requisições-rest)).

Perder a resposta de qualquer passo não duplica efeito, e o estado persistido
decide o próximo: perder a resposta do upload permite recuperar `uploaded` e
confirmar sem reenviar bytes, e repetir a confirmação recupera a operação
aceita na primeira vez. Nenhum cliente escolhe um `storageId`. Tokens são
armazenados como hash, consumidos ao vincular e revalidados contra revogação e
expiração. Cada ticket novo substitui o anterior do mesmo arquivo: um envio
atrasado com o token antigo é recusado e não deixa blob.

No painel, interrompido, recusado ou sem conexão, o envio consulta o estado
persistido do arquivo antes de decidir: `uploaded` é confirmado na hora, sem
novo envio; `reserved` não é reenviado na mesma execução, e "Retomar esta
importação" só pede outro ticket para o que continua `reserved`. O envio dos
bytes tem dois prazos: enquanto o navegador entrega, conta-se o silêncio sem
progresso, não a duração, para uma conexão lenta continuar; depois do último
byte, o progresso não diz mais nada, porque os bytes podem estar parados no
socket enquanto um link lento os escoa, e a resposta ganha um prazo
proporcional ao tamanho, dentro da validade do ticket. Ticket, confirmação e
consulta passam pelo cliente Convex, que guarda as chamadas na fila sem
conexão; o painel não lhes dá prazo. O navegador não guarda XML nem token:
depois de recarregar, o arquivo reservado precisa ser escolhido de novo e só é
enviado se nome e SHA-256 conferirem com a reserva.

Empresa arquivada (#1040) recusa lote novo com `COMPANY_ARCHIVED`. O lote
reservado antes responde à repetição e termina: envio, confirmação e
processamento não conferem o arquivamento
([OPERATIONS.md](OPERATIONS.md#empresa-arquivada)).

Cancelar um envio pendente expira a reserva e remove seu blob. Cancelar um
arquivo já aceito recebe `ALREADY_ACCEPTED`; não desfaz processamento. No
painel, "Cancelar envios pendentes" encerra a sequência antes de ouvir o
servidor, e o aviso conta só o que o servidor confirmou; enquanto houver
cancelamento sem resposta, nada novo começa. Um coletor compartilhado varre o
storage em janelas incrementais, preserva blobs vinculados e remove órfãos do
MIME exclusivo da importação e do MIME do conteúdo das versões, descrito
abaixo. Reservas ativas mantêm o coletor agendado, independentemente dos crons
fiscais.

Depois da reativação de uma organização do arquivo econômico, as rotas de
importação aceitam o ID anterior do lote e do arquivo e respondem o lote
atual; o lote e os arquivos que voltaram trazem `originalId`, o primeiro ID
([SDK.md](../v1.0/SDK.md#ids-depois-da-reativação)). O reprocessamento de um
arquivo compara o artefato pelo primeiro ID, então a repetição com a mesma
chave devolve a mesma operação.

## Original, identidade e publicação

O painel acompanha `imports.selected` e `imports.get` com
`includeResults: false`, que mantém estados, códigos e links reativos e deixa
`files[].result` nulo; o detalhe de um arquivo assina `imports.detail` só
enquanto está aberto. A REST continua devolvendo os resultados completos.

`documentArtifacts` registra origem, data, tamanho e SHA-256 dos bytes
imutáveis, com vínculo privado ao storage e à solicitação. Cada importação
preserva sua procedência, mesmo que os bytes sejam iguais. Schema, versões do
parser e normalizador, diagnóstico e resultado pertencem a `documentVersions`.

Pela [ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md), cada
versão publicada, de importação ou de captura, guarda resultado, evidência,
itens e snapshot num blob `document-content/1`
(`application/vnd.freecorps.document-content+gzip`) e um cartão com os campos
da listagem; a cópia em linha só fica na versão sem blob. A REST, a exportação,
a projeção fiscal e o console leem o blob por uma action Node, e a listagem lê
o cartão. O blob conta na cota de arquivos pelo tamanho comprimido, sem recusa
por cota. Conteúdo acima do teto do blob, ou com itens fora de posição, fica só
em linha, e a importação não muda de resultado.

A identidade lógica é organização + empresa + ambiente + modelo + chave
fiscal. Solicitações diferentes podem convergir para essa identidade. Hash
de bytes identifica artefatos, sem deduplicação global entre clientes.
Resumo pode evoluir para NF-e completa. Bytes idênticos recebem `DUPLICATE`;
outro XML completo da mesma identidade recebe `ARTIFACT_CONFLICT`, preserva
ambos os artefatos e mantém a versão publicada anterior para conferência.
A NF-e, NFC-e ou CT-e com protocolo de rejeição não é a nota: o resumo ou o XML
autorizado da mesma chave toma o lugar dela, e ela nunca toma o deles (#1381).
Um documento cuja versão publicada é uma rejeição importada antes dessa regra
se corrige ao reprocessar o arquivo rejeitado e depois o autorizado.

NF-e completa aceita emitente ou destinatário como empresa participante.
Resumo exige o emitente conhecido; evento aceita autor ou emitente da chave.
Não inferimos acesso pelo destinatário ausente de um resumo. Schema desconhecido,
identidade inválida e empresa incompatível preservam diagnóstico e original,
sem criar documento lógico. Checagens técnicas e assinatura não equivalem a
autorização fiscal e continuam identificadas separadamente no resultado.

Itens são gravados em lotes, com limite de bytes por lote e por item. A versão
fica em staging até o checkpoint transacional confirmar todos os itens.
Consultas públicas exigem versão completa e operação bem-sucedida. Retomada usa
o cursor persistido e a posse vigente da operação. Resultado divergente durante
retomada falha com `PROCESSING_CHANGED`, evitando combinar saídas de revisões
diferentes. O hash de saída cobre cabeçalho e sequência completa de itens,
inclusive o prefixo já gravado; staging sem esse hash não pode retomar.
Revogação interrompe também a aceitação do resultado e pausa a operação.

O lote termina (`completedAt` e `import.completed`, uma vez) numa transação
própria, `imports.complete`, que a publicação ou a falha definitiva de cada
arquivo agenda (#652). A publicação de um arquivo lê só a própria linha de
`importFiles`: o ticket, o upload e a confirmação dos arquivos seguintes, que o
cliente envia enquanto os anteriores processam, não a invalidam. Antes, cada um
deles reiniciava a publicação, que esgotava as retentativas. O teste
`platform/convex/importBatchContention.test.ts` prova o conjunto de leitura num
lote de 15; `bun scripts/proofs/prove-import-batch.mjs`, com `bun run dev`
ativo, envia o mesmo lote ao Convex local e falha se qualquer transação
esgotar as retentativas, se o estoque somado das faixas divergir de
`capacityFiles` e `capacityRecords` ou se o stream de logs não trouxer as
conferências do lote. O erro de retentativas esgotadas cita só a tabela da
última tentativa; o roteiro resume os conflitos retentados por tabela e função.
Os conflitos retentados nas faixas de `capacityTotals` seguem na #671.

O histórico usa o índice `by_artifactId_and_publishedAt`. A operação marca
`publishedAt` por callback interno na mesma transação que confirma seu
sucesso; tentativas em staging ou sem sucesso não ocultam versões anteriores.
A estratégia para dados anteriores está em [DOCUMENTS.md](DOCUMENTS.md). Dados
sintéticos de worktree não comprovam migração de dados de clientes.

O processamento atual é `xml-import/3`; a situação gravada na importação usa
`nfe-status/2` ([DOCUMENTS.md](DOCUMENTS.md#catálogo-de-schemas-mais-novo)).
O helper que inicia v1 exige ambiente local de prova; a entrada pública sempre
seleciona v3. Reprocessar preserva o resultado anterior e o original, e só
publica a nova versão após completá-la.

## Lotes NFS-e ABRASF (retirados)

A importação de lotes NFS-e ABRASF (#141) foi retirada em 02/11/2026, com os
sistemas municipais migrando para a NFS-e nacional (#199); hoje um XML ABRASF é
recusado com `XML_NAMESPACE_UNSUPPORTED`. As notas já importadas ficam só para
leitura (`model: nfse`, situação `unknown`), e reprocessar um arquivo ABRASF
antigo ou uma nota dele responde `OPERATION_CONFLICT` (409), porque o parser não
existe mais.

## Modelos além da NF-e 55

A importação aceita NF-e modelo 55 (nota completa, resumo ou evento), NFC-e
modelo 65 e CT-e modelo 57 e CT-e OS modelo 67, com os eventos deles. A emissão
NFS-e cria documentos `service-invoice` por outro caminho
([ISSUANCE.md](ISSUANCE.md)).

### NFC-e modelo 65

Desde a #540, a importação aceita a NFC-e modelo 65 completa pelo console,
pela REST e pelo SDK. A NFC-e usa o leiaute 4.00 da NF-e, passa pelas mesmas
etapas e sai com `model: "65"` e o mesmo `payload.kind: "invoice"`. O grupo
`infNFeSupl`, com o QR code do cupom, fica no XML original e aparece em
`unsupportedFields`, sem recusar a nota.

O modelo da chave de acesso tem de bater com o `mod`; a divergência é recusada
com `XML_FIELD_INVALID` antes de existir documento. A deduplicação usa o mesmo
índice da NF-e; como a chave carrega o modelo, uma NF-e 55 e uma NFC-e 65 com a
mesma UF, emitente, série e número são duas notas. Uma NFC-e recusada antes da
#540 não volta por "Reprocessar recusas técnicas": reenvie o XML.

Ficam fora: resumo e evento de NFC-e (um evento de modelo 65 chega como
`IDENTITY_INVALID`), captura e recuperação pela chave, que a distribuição DF-e
só faz para a NF-e 55, o DANFE NFC-e ([DANFE.md](DANFE.md#não-atendido)), a
leitura do QR code para busca e a emissão.

### CT-e modelo 57 e CT-e OS modelo 67

Desde a #560, a importação aceita o CT-e e o CT-e OS do leiaute 4.00, com ou
sem protocolo, e os eventos de cancelamento, carta de correção, prestação em
desacordo e cancelamento do desacordo. Um XML fora do namespace da NF-e vai ao
leitor do CT-e ([CTE-SCHEMAS.md](CTE-SCHEMAS.md)). O documento sai com
`payload.kind: "transport"`, e um evento como `transport-event` no mesmo
documento, pela chave do CT-e. A deduplicação segue a mesma identidade.

A empresa precisa aparecer no CT-e: emitente, remetente, expedidor,
recebedor, destinatário ou tomador; no CT-e OS, emitente ou tomador. Fora
disso, `COMPANY_MISMATCH`. Um evento é da empresa quando ela é o autor ou o
emitente da chave, ou quando ela já guarda o CT-e daquela chave no mesmo
ambiente: o tomador importa o cancelamento do emitente depois do CT-e. O
cancelamento processado antes de o CT-e ser publicado é recusado com
`COMPANY_MISMATCH`, inclusive no mesmo lote, em que cada arquivo é uma
operação própria e a ordem não é garantida; "Reprocessar recusas técnicas"
não o pega. Reenvie o XML do evento depois que o CT-e aparecer em Documentos.

A situação fiscal segue a regra `cte-status/1`: o protocolo 100 ou 150
autoriza, 110 ou 301 denega, e o cancelamento 110111 com recibo 135 cancela.
Carta de correção, desacordo e recibo 136 (registrado sem vínculo) ficam no
histórico sem mudar a situação. Divergências entre evidências viram
`conflict`, como na NF-e. Nada consulta a SEFAZ.

Ficam fora o DACTE ([ADR 0015](../adr/0015-documentos-fiscais-alem-da-nfe-55.md),
decisão 4), a captura do tomador em produção
([#542](https://github.com/freecorps/freecorpsNFE/issues/542); no sandbox, ver
[CAPTURE.md](CAPTURE.md#captura-de-ct-e-no-sandbox-542)), a recuperação pela
chave e a emissão.

## Painel e fronteiras de escopo

`/app/{organizationSlug}/imports` guarda empresa, projeto e lote na URL. O
servidor normaliza os seletores textuais antes de usá-los como IDs, devolve
seleção vazia para URL inválida ou obsoleta e revalida o escopo em cada
consulta. A lista recente lê os arquivos e suas operações atuais e só busca a
versão quando a operação teve sucesso.

O desfecho de cada arquivo é uma regra pura,
`platform/convex/lib/importOutcome.ts`, que o console e o Início
(`consoleHome.alerts`) usam (#507): um lote nunca aparece como concluído com
arquivo recusado ou pausado, e um lote com recusa, falha ou pausa é uma
pendência do Início, uma vez por lote. A regra lê o resultado da operação
apontada por `importFiles.processingOperationId`. Um reprocessamento só tira
uma recusa das pendências e da tela se mover esse ponteiro para a sua
operação, o que acontece em `reprocessArtifact`, `reprocessDocument` e no
reprocessamento de recusas técnicas quando a operação é do projeto do lote; um
reprocessamento em outro projeto, ou sem arquivo de importação, deixa a recusa
anterior visível. Quem move o ponteiro usa `moveFileOperation`, que apaga a
marca `importFiles.refused`, por onde o sino acha a recusa sem ler a operação
(#1015). O sino chega aos lotes pela recusa e pela operação parada (#1356), e só
os arquivos de lotes com `imports.marksRefusals: "company"` levam a empresa e o
ambiente que esse índice usa. Dos lotes do mês sem esses campos, o sino lê
os últimos um a um, por um índice que os separa dos novos, e diz que a conferência foi parcial se não
alcançar todos; não houve preenchimento dos antigos. Lote sem a marca é anterior
a ela, e o sino lê as operações dele. Um lote ABRASF antigo é um arquivo e um desfecho
(`NFSE_BATCH_IMPORTED`), mesmo quando todas as notas voltaram `DUPLICATE`.

"Retomar processamento" só aparece no arquivo pausado que o servidor aceitaria
retomar: `imports.selected` responde `resumable` pela mesma regra que
`operations.control` aplica (`resumeDenial`), e o painel não a repete. O pausado
que não retoma oferece "Reprocessar", que abre outra operação com o original
guardado e deixa a anterior pausada no histórico; o `import.completed` do lote
não sai nesse caminho ([WEBHOOKS.md](WEBHOOKS.md)). Fora disso, "Reprocessar" só
aparece para um arquivo importado ou recusado por um processador anterior: uma
recusa do conteúdo com o processador atual repetiria o resultado. Uma recusa do leitor (`XML_EVENT_UNSUPPORTED`,
`XML_SCHEMA_UNSUPPORTED`) também não oferece o botão, porque o processador não
muda quando o parser muda; para ela existe
[Reprocessar recusas técnicas](#recusas-técnicas-de-um-leitor-anterior).

Cada conjunto de arquivos enviado para reserva guarda sua intenção
(`Idempotency-Key`) até a "Nova importação": se a resposta de uma reserva se
perder, reenviar os mesmos arquivos recupera o mesmo lote, e outros arquivos
vão sob uma intenção nova em vez de receber `IDEMPOTENCY_CONFLICT`. Um lote
reservado cuja resposta se perdeu continua reservado, e conta no uso, até
vencer ou ser cancelado. Na empresa de demonstração, "Importar o XML de
exemplo" (#510) busca `/examples/nfe-demonstracao.xml` e o importa pelo mesmo
caminho de um arquivo escolhido, sem função nova no servidor.

### Consulta pelo DANFE (#296)

`/app/{organizationSlug}/imports/danfe` confere uma chave de acesso digitada,
colada ou lida da foto do DANFE e leva à consulta no Portal da NF-e. A tela
não é uma importação: não reserva lote, não cria documento, operação ou
evento, não lê nem grava dados fiscais. Por isso qualquer membro a abre. A
chave vive só no estado do componente: não entra na URL do console, em
`localStorage`, `sessionStorage`, logs nem analytics. Nenhum caractere é
completado ou trocado.

A conferência usa `validateAccessKey` de `packages/fiscal-core`, a mesma regra
de chave que `validateIdentity` aplica a um XML importado. Quando as 14
posições do emitente valem como CNPJ e também como `000` seguido de um CPF, a
chave não diz qual é, e a tela mostra as duas leituras. O dígito conferir não
prova que a nota exista ou esteja autorizada. O link para o portal preenche a
chave pelo parâmetro `nfe`, o que foi observado num ensaio manual (#296);
"Copiar chave" cobre o portal que deixar de preenchê-la. O CAPTCHA e o
resultado ficam no portal: nada volta ao console.

"Ler a chave pela foto" lê o CODE-128 que o DANFE imprime acima da chave, com
o zxing-cpp em WebAssembly (`zxing-wasm`), carregado só na primeira imagem e
servido de `/assets/` do próprio console. `apps/console/zxing-plugin.ts` tira
do bundle o endereço de CDN que a biblioteca usaria por padrão e falha o build
se um chunk citar uma CDN; a CSP ganhou `'wasm-unsafe-eval'` para compilar esse
módulo ([PUBLIC.md](PUBLIC.md#csp)). Antes de decodificar, `image-size.ts` lê
as dimensões no cabeçalho do arquivo e recusa imagem grande demais, para que
um arquivo pequeno com uma imagem enorme não esgote a memória. A imagem não sai
da aba: nada a envia, grava, registra ou põe na URL.

O resultado segue `danfe-barcode.ts`: um texto lido só conta como chave com 44
posições, sem corte nem complemento, e passa pela mesma conferência da
digitada. O QR code só serve para reconhecer o cupom NFC-e, sem preencher a
chave. Se a pessoa mexe no campo enquanto a foto é lida, o resultado não o
substitui. A prova usa imagens sintéticas (`danfe-photo.test.ts`); barras
inclinadas além de poucos graus não leem, e fotos reais de câmera de celular
não foram ensaiadas. O servidor da instalação própria serve o `.wasm` como
`application/wasm`.

## Recusas técnicas de um leitor anterior

Um evento de tipo ainda não aceito (`XML_EVENT_UNSUPPORTED`) ou um leiaute
fora do catálogo (`XML_SCHEMA_UNSUPPORTED`) fica sem documento, com o
original preservado. Quando o parser passa a aceitá-lo, vale a regra decidida
em 26/10/2026 na #395: a interpretação nova substitui a recusa técnica, e as
duas ficam no histórico do artefato (#499). Na NFS-e nacional, que ninguém
reenvia porque a importação manual está fechada, também contam como recusa
técnica `XML_UNSAFE`, `XML_LIMIT_EXCEEDED` (#1151), `XML_INVALID`,
`NFSE_INVALID` e `NFSE_EVENT_INVALID` (#1373).

O gatilho é uma pessoa, por empresa e ambiente: na página de importação
(em Produção do site, na aba Captura da empresa), "Arquivos recusados" oferece "Reprocessar recusas técnicas" a owner, admin e
operator com acesso à empresa. O console pergunta a `refusalReprocess.canRequest`,
que faz a mesma verificação de `refusalReprocess.request`. Viewer, developer,
quem não é membro e outra organização são recusados no servidor. Quem lê os
documentos da empresa (viewer incluído) acompanha o andamento
(`refusalReprocess.canRead`); só quem pode pedir vê o botão. Não há endpoint
REST nem mudança no SDK.

O ambiente é conferido para o propósito `capture-processing`, o mesmo do
processamento do que a captura já recebeu (#420): a tarefa só lê originais
guardados e transforma o que já foi recebido em documento. No sandbox, vale
sempre; em Produção do site, enquanto a liberação da captura da empresa vale e
depois de retirada, nunca numa empresa que nunca foi liberada (a divergência
com a ADR 0007 está registrada nela). A importação não existe em Produção do
site, então lá os originais são capturados. O acompanhamento
(`refusalReprocess.status`) usa `documents:read` e também continua depois da
retirada.

O pedido vira a operação `documents.reprocess_refusals` no projeto do console.
Enquanto a execução da empresa e ambiente está viva, pedir de novo devolve a
mesma execução; senão, o pedido abre uma nova. Viva quer dizer não terminal:
na fila, rodando, aguardando nova tentativa ou reconciliação, ou pausada
enquanto uma pessoa ainda pode retomá-la em Operação e suporte. A execução cuja
busca terminou continua viva enquanto alguma das filhas lidas pela tela está
pendente. Concluída sem filha pendente, falha ou pausada sem volta (acesso
revogado, tentativas esgotadas) não é viva. Um registro por empresa e ambiente
(`current:<empresa>:<ambiente>`) aponta a execução mais recente; o pedido o lê
e o reescreve na mesma transação, então dois pedidos simultâneos não abrem duas
execuções.

Cada execução percorre o que, naquele momento, ainda é recusa de um parser
anterior, em páginas pelo índice
`by_companyId_environment_documentId_importedAt`, e guarda o cursor na própria
operação (`refusalSweep`) na mesma transação das filhas; uma tentativa perdida
retoma do cursor. É candidato o artefato cuja versão publicada mais recente tem
um desses códigos e foi produzida por outro parser, desde que nenhuma operação
viva já cuide dele: a filha mais recente de qualquer execução, a operação
apontada pelo artefato ou pelo arquivo do lote, ou a de uma versão ainda não
publicada. Uma versão que sobrou de operação encerrada não segura o original.
Assim, uma nova execução só pega o que sobrou, e uma execução antiga retomada à
mão não cria filha para um original que a mais nova já processa.

Cada candidato vira uma operação filha, registrada em `idempotencyRecords`
como `<execução>:<artefato>` (uma página repetida não processa o original duas
vezes) e como `latest:<artefato>` (a filha mais recente, que as outras
execuções conferem). O original importado é reprocessado como
`documents.reprocess`; o capturado, como `documents.capture`
([CAPTURE.md](CAPTURE.md)), sem certificado. Num arquivo do lote do console, o
ponteiro `processingOperationId` passa à filha. As filhas começam espaçadas
([OPERATIONS.md](OPERATIONS.md)).

A filha usa o mesmo pipeline da importação: a versão nova, aceita, liga o
evento à NF-e pela chave e cria o documento se ele ainda não existe;
`document.event_received` sai uma vez por original e fingerprint
([WEBHOOKS.md](WEBHOOKS.md)). A versão recusada continua no histórico do
artefato. A tela mostra o estado persistido e só diz "Concluído" com a execução
concluída e nenhuma filha pendente; acima do teto de filhas que ela lê, o
resultado aparece como parcial, nunca como concluído.

Limites: a recusa do leitor registra o parser e não o catálogo
(`schema: null`), então a decisão usa só a versão do leitor, e uma troca de
catálogo sem novo parser não reabre essas recusas. Um XML de raiz
desconhecida, recusado com `XML_SCHEMA_UNSUPPORTED`, continua recusado com o
parser novo, mas, se reprocessado, ganha uma versão a mais a cada troca de
parser. No deploy de um parser novo, uma operação que começou com o parser
anterior e ainda não gravou versão não é vista; no pior caso o original ganha
uma versão a mais, e o webhook continua deduplicado por original e
fingerprint.

## Troca de lote e diagnósticos armazenados

Enquanto a navegação para outra importação estiver pendente, o console bloqueia
seleção, envio e controles do lote. Uma URL com lote ainda carregando ou
indisponível não permite criar outra importação implicitamente. Ao sair da
tela, uploads em andamento são abortados; respostas tardias de reserva ou
ticket não iniciam outro envio ou confirmação.

Resultados armazenados com JSON inválido, inclusive texto vazio, aparecem como
diagnóstico textual sem derrubar a página. Conteúdo semelhante a HTML continua
sendo texto. O estado de processamento permanece o que o servidor informou.
