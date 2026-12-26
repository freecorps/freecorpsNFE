# Distribuição de NF-e

A captura lê a distribuição de DF-e do Ambiente Nacional para uma empresa
declarada, com o A1 ativo dela. Em `sandbox`, o site não consulta a fonte: a
captura para com `FISCAL_TRANSPORT_DISABLED`, sem gastar cota nem reservar a
janela da fonte. Em `production`, o site lê
a distribuição real só para a empresa que ligou a captura de NF-e
([liberação fiscal no site](#liberação-fiscal-no-site), ADR 0007). A prova
manual da #50 consultou a fonte real em homologação e em produção, com avanço
real do NSU; a nota indicada pela empresa veio pela captura no site,
conferência que o mantenedor aceitou em 26/10/2026 no lugar de uma nova
rodada.

O painel da empresa oferece ativação, pausa, retomada e sincronização nos
dois ambientes, sem projeto ([ADR 0005](../adr/0005-console-sem-projeto.md)):
pessoas com acesso à empresa veem a captura dela qualquer que seja o projeto
dono, e controlam só a do projeto do console (escrita para
owner/admin/operator; transferência só para gestores); a captura ativada por
uma integração responde `INTEGRATION_RECORD` no console e é gerida pela API
dela. A chave de uma integração não enxerga a captura do console nem ativa
outra para o mesmo CNPJ (`STREAM_CONFLICT`); os documentos capturados
continuam disponíveis a chaves com `documents:read`. A API
(`/v1/connections/nfe`) exige `connections:read` para ler e
`connections:write`, ambiente e empresa concedidos para os comandos, e não
recebe NSU. A única ação que move o checkpoint sem um documento recebido é
"Aceitar a perda e continuar", só no console, só para o Proprietário e com
motivo, também numa captura de integração (#442); é a única escrita do
console nela ([lacunas](#lacunas-e-histórico-limitado-419)).

## Fonte e cobertura

Conferência em 23/09/2026: [NT 2014.002 v1.40, julho de 2026](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=uWO2d%2FgTuWg%3D),
SHA-256 `156dcb170e205c076a6da86aedf56a04afcec3aef8e373dd7fbf7ccb068da029`.
O [pacote de distribuição 1.04](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=IzuP2y0G6hk%3D)
conserva o SHA-256 do manifesto em `packages/fiscal-nfe/schemas/manifest.json`.
Os layouts de requisição/resposta são 1.01; a versão do pacote não é a versão
do XML.

As relações oficiais de [homologação](https://hom.nfe.fazenda.gov.br/portal/webServices.aspx)
e [produção](https://www.nfe.fazenda.gov.br/portal/webServices.aspx) fixam
`hom1.nfe.fazenda.gov.br` e `www1.nfe.fazenda.gov.br`. O transporte envia
SOAP por POST com mTLS, valida host/cadeia, recusa redirect e IP privado e
limita tempo e resposta. Destinos não vêm do usuário.

A identidade de consumo é CNPJ completo de 14 posições + ambiente + serviço,
mesmo quando a fonte autentica pela raiz do CNPJ. O cofre só usa certificado
da mesma empresa cadastrada. Existe um único responsável interno pelo stream,
inclusive entre organizações e projetos. Isso não impede outro software de
consultar o CNPJ diretamente: um 656 evidencia conflito de consumo, sem
provar quem o causou.

A fonte fornece resumos, NF-e processada e eventos de interesse do ator,
sem garantir XML completo ou todo o histórico. A disponibilidade retroativa
é limitada a 90 dias; a geração de NSU começa conforme a utilização e pode
ser suspensa após 60 dias sem consulta. Nenhuma consulta manifesta; a
[Ciência da Operação](#ciência-da-operação-590) é outra operação, pedida por uma
pessoa.
NFC-e, NFS-e e CT-e não são adicionados por este conector; o CT-e tem
conector e stream próprios, só no sandbox
([captura de CT-e](#captura-de-ct-e-no-sandbox-542)).

Um evento capturado entra no histórico da NF-e quando o tipo é aceito; os
outros ficam com `XML_EVENT_UNSUPPORTED`, com o envelope preservado e fora do
documento. A lista e os motivos estão em
[NFE-SCHEMAS.md](NFE-SCHEMAS.md#eventos-aceitos). Contar os tipos recebidos
(`eventType` do envelope) é o que define o próximo evento a aceitar.

## Fronteira do pacote

`@freecorps/fiscal-nfe/distribution` monta, interpreta e executa
`distribute` com transporte e credencial opaca injetados, sem carregar a
verificação de assinatura nem a normalização. Não lê Convex, cofre, relógio,
ambiente global ou cursor persistido; não agenda nem autoriza. Repetir as
mesmas entradas produz o mesmo resultado. O conector monta e lê também
`consChNFe` (#547): como a resposta fica fora da fila, não limita o NSU dos
envelopes pelo `ultNSU` dela nem confere a chave dos envelopes, que fica com o
chamador (`envelopeAccessKey`, `null` quando não consegue confirmar). A
plataforma envia `consChNFe` só na
[recuperação por chave](#recuperação-de-uma-nf-e-pela-chave-548).
`ci:boundaries` impede dependências da plataforma nos pacotes independentes;
`xml:prove` testa a distribuição a partir dos tarballs, fora do monorepo.

O pacote limita tamanho, número e expansão dos envelopes e confere Base64,
gzip, namespace, ambiente, ordem e NSU; DTD/entidades são recusadas. O XSD
fixado exige `ultNSU`/`maxNSU`, mas o Ambiente Nacional omite os dois numa
recusa: um `consChNFe` real em Produção recebeu um 217 sem nenhum deles
(#550). Sem os dois, o XSD confere o resto da resposta, que segue pelo `cStat`
sem cursor. Um 137 ou 138 sem eles, ou uma resposta com só um, continua
recusado e fica em atenção sem inferir cursor.

**Distribuição do CT-e** (#688). O subcaminho
`@freecorps/fiscal-nfe/cte-distribution` é o conector do serviço
`CTeDistribuicaoDFe`, com a mesma fronteira: monta `distNSU` e `consNSU`
(com `cUFAutor`), interpreta a resposta pelo XSD oficial do CT-e e executa
`distributeCte` com transporte e credencial injetados, sem cursor, relógio nem
Convex. A leitura dos envelopes e os limites acima são os mesmos, num módulo
compartilhado com o conector de NF-e. Fonte, diferenças e o que falta
conferir na primeira rodada real estão em
[CTE-SCHEMAS.md](CTE-SCHEMAS.md#distribuição-df-e-do-ct-e-688).

### Captura de CT-e no sandbox (#542)

O CT-e e o CT-e OS em que a empresa é tomadora ou outra parte chegam por um
stream próprio (`service: "cte-distribution"`), separado do stream de NF-e da
mesma empresa e ambiente: cursor, recibo por rodada, `consNSU`, supervisão,
cota `captures` e pausa são os mesmos, mas um não move o outro. Painel e REST
(`GET` e `POST /v1/connections/cte`) usam as permissões e escopos da captura de NF-e. Ficam
de fora a recuperação por chave (`consChNFe` é só NF-e) e a transferência.

Só o sandbox existe. Ativar em produção responde `ENVIRONMENT_DENIED` com a
captura de NF-e da empresa liberada e `NOT_FOUND` sem ela, porque o acesso à
empresa é conferido antes; a consulta responde `NOT_FOUND` só a quem nunca a
liberou. Um stream de CT-e em produção que apareça por outro caminho não é
reivindicado, publicado nem retomado (`captureServiceOpen`). Sem transporte sintético
local, a rodada para com `FISCAL_TRANSPORT_DISABLED` antes da cota, do cofre e
da prova fiscal: o perfil hospedado nunca chega ao fisco pelo CT-e, mesmo com
a captura de NF-e liberada. A liberação em produção, com termos próprios, é a
#690.

O `cUFAutor` sai da UF do endereço da empresa, e o XSD só aceita CNPJ
numérico; sem os dois, a ativação recusa com `CAPTURE_COMPANY_UNSUPPORTED`.
Os envelopes `procCTe`, `procCTeOS` e `procEventoCTe` passam pela importação
da #560 com a mesma conferência de parte: um CT-e em que a empresa só aparece
em `autXML` fica recusado, porque a distribuição também atende terceiros
autorizados. Como a rodada admite os envelopes juntos, o cancelamento do
emitente pode chegar à importação antes do CT-e que cancela: ele espera,
sem gastar tentativa, enquanto um documento da mesma rodada ainda importa, e
depois passa pela mesma conferência. Se o que falta importar está pausado, o
evento também para, com `DOCUMENT_PAUSED`, e volta sozinho quando o documento
é retomado (#1358). Se o CT-e chegar por outro caminho, como a importação do
XML, uma pessoa retoma o evento; é a saída também quando o documento perdeu o
acesso (`ACCESS_REVOKED`), que continua contando como pausado. Um documento pausado que não pode mais ser
retomado (tentativas ou recuperações esgotadas) conta como ausente: o evento
sai com `COMPANY_MISMATCH`, e o XML dele se reenvia depois que o CT-e aparecer
em Documentos. A NF-e e a NFS-e capturadas não esperam: o evento delas é aceito
sem a nota. Um stream de CT-e fora do sandbox (de um
backup restaurado, por exemplo) só aceita pausa: retomar, sincronizar e aceitar
perda respondem `ENVIRONMENT_DENIED`. Sem a captura de NF-e liberada, todo
comando responde `NOT_FOUND`, inclusive a pausa; a consulta segue a regra acima.
Uma NF-e dentro de um envelope do CT-e fica recusada com
`XML_NAMESPACE_UNSUPPORTED`, com o original guardado.

## Coordenação e recuperação

`captureStreams` guarda titularidade, versão, checkpoint, cursor conhecido da
fonte e próxima consulta. `operations` fornece lease, fencing, autorização e
retomada; `captureBatches` guarda bruto/hash e `captureEnvelopes` guarda
NSU/schema/hash/artefato. Depois de todos os envelopes persistidos, a
transação de checkpoint agenda processamento documental e registra auditoria.
Resumo, XML e evento conservam bytes e origem `distribution-xml`, e a
deduplicação e os webhooks são os de documentos.

**Envelopes em fatias** (#163). O worker grava os envelopes de uma resposta em
fatias, cada uma numa transação, para não abrir uma transação (com leitura e
escrita da capacidade) por envelope. Posição já gravada é repetição, NSU já
guardado com o mesmo conteúdo é reaproveitado, e a fatia que grava o último
envelope fecha a capacidade. Quando a fatia não termina:

- **Claim trocada** (lease vencida, stream pausado, transferido ou em atenção):
  nada da fatia é gravado; o worker apaga os arquivos dela e responde
  `uncertain` com `CAPTURE_CHANGED`. As fatias anteriores ficam.
- **Mesmo NSU com outro conteúdo**: os envelopes antes dele ficam gravados, na
  mesma transação da atenção `NSU_CONTENT_CONFLICT`.
- **Recusa** (`INVALID_FILE`, `OPERATION_CONFLICT`): a fatia inteira volta
  atrás, e o worker apaga os arquivos dela antes de propagar o erro, porque a
  varredura de arquivos sem dono (`importUpload.cleanup`) não recolhe o
  `application/xml` da captura. Um erro que não é recusa pode vir depois do
  commit; o watchdog repete a operação, que retoma do `saved` do lote.

Antes do IO, reserva-se uma hora no stream. Respostas 137/656, indisponibilidade
e resultado desconhecido mantêm a janela. Uma resposta 138 sequencial com
`ultNSU < maxNSU` permite próxima consulta após um segundo; fim da fila exige
uma hora; uma resposta `consNSU` 137/138 de uma recuperação libera a próxima
após um segundo, dentro do orçamento de `consNSU` por hora (#419). Sync,
pausa/retomada e retry genérico não limpam essa janela, que o
worker confere novamente, inclusive após troca de certificado.

**Espera não é falha** (#421). Quando nada foi enviado e a fonte, ou um gate
antes dela, pede para voltar depois (a janela da fonte, o teto por hora do
site, a parada geral da Freecorps), o worker responde `wait` com o instante
permitido. A operação fica em `retry_wait` (ou `reconciling`, se já estava
incerta) com `SOURCE_COOLDOWN`, sem falha operacional, sem gastar recuperação
e devolvendo a tentativa que o `claim` contou: nenhuma espera, por mais longa
ou repetida, esgota a operação.

**Recusa antes do envio** (#421). `transportWithCertificate` lança
`RefusedBeforeSend` só antes de decifrar o A1 e de fazer a requisição, a única
chamada de rede: esse erro prova que nada saiu, e qualquer outro erro continua
incerto. Com ele, `captureProcessing.refusedBeforeSend` desfaz, no site, o que
o `prepare` reservou para a tentativa (a cota de uma consulta incerta
anterior, que pode ter chegado à fonte, fica) e faz a operação esperar ou
pausar com o código, sem torná-la incerta nem reconciliar. A prova da #50
mantém a janela conservadora.

| Situação                                                                                            | Comportamento                                                                                    |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Lease antiga ou acesso/certificado revogado                                                         | Recusa persistência/checkpoint; operação para (em produção no site, com atenção)                 |
| Recusa do cofre antes do envio                                                                      | Espera ou pausa com o código, sem incerteza nem reconciliação; janela e cota devolvidas no site  |
| Crash após IO antes do bruto                                                                        | Resultado incerto; após a janela consulta `consNSU` do próximo NSU                               |
| Crash com bruto persistido                                                                          | Reinterpreta o mesmo hash sem nova consulta                                                      |
| Crash entre envelopes                                                                               | Retoma por posição e deduplica stream/NSU/hash                                                   |
| Crash após checkpoint                                                                               | Recibos impedem republicação lógica                                                              |
| Lacuna após checkpoint conhecido                                                                    | Persiste lote, avança só prefixo contínuo e recupera NSU faltante em lote                        |
| `consNSU` 137 numa lacuna                                                                           | Localiza o limite do trecho perdido; atenção até o Proprietário aceitar a perda                  |
| Primeira consulta com histórico limitado                                                            | Começa no primeiro NSU disponível e informa `HISTORY_LIMITED`                                    |
| NSU repetido sem progresso ou cursor regressivo                                                     | Atenção; cursor e janela preservados                                                             |
| Mesmo NSU com conteúdo diferente                                                                    | Atenção por integridade; bruto e original anterior preservados                                   |
| 656                                                                                                 | Atenção; checkpoint, cursor e modo preservados; espera uma hora                                  |
| 589 em `consNSU` do checkpoint + 1, `ultNSU` e `maxNSU` zero ou no checkpoint, sem lacuna conhecida | Atenção com rejeição preservada; retomada após a janela usa `distNSU` no mesmo checkpoint        |
| `consNSU` ausente/incompatível                                                                      | Atenção; não pula documento indisponível                                                         |
| 108/109                                                                                             | Nova operação depois de pelo menos uma hora                                                      |
| 999 (erro não catalogado)                                                                           | Nova operação depois de uma hora e do intervalo da empresa; o terceiro seguido dá atenção (#195) |
| Bruto ausente/adulterado ou XML inválido                                                            | Atenção operacional; retomar não descarta lote nem contorna erro                                 |

Se o cursor remoto é conhecido, a recuperação recupera até alcançá-lo antes de
voltar a `distNSU`. Se a resposta perdida deixou esse cursor desconhecido, um
documento recuperado não basta para inferi-lo: sinaliza
`SOURCE_CURSOR_UNKNOWN`. Nunca copia o cursor remoto para o checkpoint local
sem envelopes.

**656 e `ultNSU`** (#421). A NT 2014.002 v1.40 (§3.11.4.1, "Observação")
diz que, numa consulta `distNSU` rejeitada com 656, `ultNSU` traz "o número da
última consulta realizada para o CNPJ de 14 dígitos". É a posição da última
consulta ao CNPJ, que pode ser de outro sistema do mesmo ator, e não um limite
do que este stream recebeu nem de uma lacuna nele. Por isso o 656 não muda
`sourceCursor`, modo nem checkpoint: tomá-lo como cursor transformava o resto
da fila numa recuperação `consNSU` lenta, e pular o checkpoint até ele
perderia documentos. Em produção esse 656 traz `maxNSU` zerado, abaixo do
`ultNSU`, então as conferências de cursor ficam só nas respostas 137 e 138;
aplicadas ao 656, deixavam a captura em atenção errada em vez de esperar a
hora. O stream só respeita a hora que a NT manda esperar ("Se retomar a
consulta antes de completar 1 (uma) hora, o tempo é zerado"), contada da
chegada da resposta (`createdAt` do lote), não de uma retomada posterior. A
retomada lê a fila com `distNSU` a partir do checkpoint; um novo 656 depois
dela aponta um conflito com outro consumidor, que a empresa precisa resolver.

Um resultado incerto não prova que exista o NSU seguinte. Se a consulta pontual
do NSU seguinte ao checkpoint recebe 589, a própria recusa mostra que o maior
NSU da fonte não passa do checkpoint. Com `ultNSU` e `maxNSU` iguais ao
checkpoint ou zerados (em produção a Receita devolve zeros nesse 589) e sem
cursor remoto anterior acima do checkpoint, a próxima retomada usa
distribuição normal. O registro continua em atenção com `SOURCE_589` e espera
pelo menos uma hora; não há nova consulta automática, avanço do cursor nem
descarte de documentos. Resposta regressiva, limite incompatível ou lacuna
conhecida mantém a recuperação. O console e o e-mail de alerta reconhecem o
mesmo caso (`sourceEnd`, de `lib/captureCore.ts`, #274); qualquer outro 589
vai ao suporte
([runbook](../operacao/captura-fiscal.md#589-consulta-além-do-último-documento)).

Falha de integridade exige investigação dos hashes, storage e versão do
parser, seguida de correção/restauração comprovada. Não há comando para
abandonar evidência, apagar histórico ou editar cursor. Repetir retomadas
enquanto a causa persiste não libera a captura. A exceção, desde a #419, é
uma só e controlada: aceitar a perda do trecho de uma lacuna que a fonte
respondeu não ter mais (abaixo). Ela não apaga nada, não vale para
integridade e fica registrada com a pessoa, o intervalo e o motivo.

### Lacunas e histórico limitado (#419)

Conferido na NT 2014.002 v1.40 (mesmo SHA-256 acima) em 23/10/2026:

- §3 e §3.5: os documentos ficam disponíveis "por até 90 dias após sua
  recepção pelo Ambiente Nacional"; o NSU segue a "ordem cronológica de
  recepção"; um `distNSU` abaixo do primeiro NSU disponível devolve a partir
  do mais antigo ainda disponível. Uma captura parada mais de 90 dias, ao
  voltar, recebe NSU acima de `checkpoint+1`: a lacuna é o que saiu da fonte.
- §3.6: o `consNSU` serve para "consultar pontualmente os NSU identificados
  como faltantes"; o 137 indica "que o Ambiente Nacional não gerou o NSU e o
  interessado deve desconsiderá-lo", e depois de 90 dias "não será possível
  recuperar a NF-e".
- §3.11.4.2 (e o aviso do Portal NF-e de 04/03/2022): `consNSU` e
  `consChNFe` somados têm limite de "20 consultas por hora"; acima disso, 656
  e bloqueio do **CNPJ** por uma hora. `distNSU` tem regras próprias e não
  entra nele. A espera de uma hora vale depois de um 137 ou do fim da fila em
  `distNSU` e depois de um 656; nada na NT espaça um `consNSU` do seguinte.
  A NT não diz se a contagem é por CNPJ de 14 dígitos, pela raiz ou pelo
  ator, nem se a hora é cheia ou deslizante, e não recomenda ritmo.

**Recuperação em lote** (`lib/captureGap.ts`). Uma resposta `distNSU` com
lacuna grava em `captureStreams.recovery` quando ela apareceu, a última
consulta respondida antes (o período sem consulta) e se a fila ainda estava
pendente. Os `consNSU` saem um segundo depois do outro, até 6 em qualquer
hora deslizante (`RECOVERY_HOURLY_LIMIT`); toda reserva de `consNSU` conta,
respondida ou não, e esgotado o orçamento o `prepare` adia (`wait`, sem
tentativa gasta), qualquer que seja a origem da consulta. Antes da #419 era
um `consNSU` por hora, uma regra do código e não da fonte.

Por que 6: a leitura segura do âmbito é a mais larga, e todos os sistemas do
mesmo CNPJ (ERP, contador) somam a mesma cota e são bloqueados juntos; um
terço de 20 deixa 14 por hora para eles, e a hora deslizante nunca põe mais
de 6 em nenhuma hora do relógio. **Recuo depois de um 656**: qualquer 656 do
stream grava `recovery_backoff` em `captureAudit`, e nas 24 h seguintes o
teto cai à metade (`RECOVERY_BACKOFF_LIMIT`), porque um 656 indica que alguém
mais gasta a cota do CNPJ. O teto do site e a parada geral continuam valendo
antes dele. Fechada a lacuna, a captura volta a `distNSU` no cursor: logo, se
a fila estava pendente; senão, depois da espera de fim de fila contada de
quando a lacuna apareceu.

**Trecho perdido.** Um `consNSU` 137 dentro da lacuna não para a captura. Os
NSU mais antigos saem primeiro (§3.5), então a parte perdida é o começo da
lacuna. A recuperação pergunta o topo da lacuna (o caso comum, uma captura
parada mais de 90 dias, se resolve com duas consultas) e, se o topo ainda
existe, divide o intervalo ao meio até achar o limite; os NSU achados no
caminho ficam guardados. Achado o limite, o stream fica em atenção com
`RECONCILIATION_UNAVAILABLE`, com `connection.attention_required`, e o console
mostra o período sem consulta e o trecho perdido. O 137 também cobre NSU nunca
gerado, então o console fala em "até N notas ou eventos". Essas notas e
eventos não entram em Produção: no site a importação de XML fica no Sandbox
(ADR 0007, §3). Um NSU abaixo do limite que ainda existisse entraria no
trecho; a NT não oferece como distinguir sem consultar cada NSU.

**"Aceitar a perda e continuar"** (`captures.acceptGap`). Só no console, só o
Proprietário (decisão do dono em 26/10/2026,
[ADR 0008](../adr/0008-perda-fiscal-em-captura-de-integracao.md#decisões-do-dono-em-26102026);
os outros papéis, login sem membership e outra organização recebem
`ACCESS_DENIED`), só com um motivo escrito (`GAP_REASON_INVALID`) e só com o
limite localizado (`GAP_NOT_ACCEPTABLE`). A confirmação repete o intervalo
que o diálogo mostrou e a versão do stream que ele leu: outro intervalo dá
`GAP_CONFIRMATION_MISMATCH`, e uma mudança no meio dá `OPERATION_CONFLICT`. O
checkpoint vai para o último NSU perdido, os NSU já recuperados acima entram
em sequência, e o stream segue. A perda fica em `captureAudit` como
`history_limited`, com o intervalo, a pessoa, a versão confirmada, o motivo e
a hora; o console a mostra depois. O log operacional registra
`capture.history_limited` com a pessoa, sem o motivo: ele nunca guarda texto
livre. Repetir a última confirmação aceita devolve o stream como está, sem
segundo efeito, mesmo com outro motivo; vale o da primeira. A repetição responde
também depois de retirada a liberação (#1040); uma perda nova, não.

A API e o SDK não expõem a ação nem as lacunas: aceitar perda fiscal é
decisão de uma pessoa com papel, auditável a ela, e uma chave de API não tem
nem uma coisa nem outra; expor a ação deixaria uma integração pular perdas
sozinha. `GET /v1/connections/nfe` mostra `attention` com
`RECONCILIATION_UNAVAILABLE` e, depois da aceitação, o checkpoint novo e
`HISTORY_LIMITED` até a próxima resposta.

**Captura de integração (#442).** Retomar pela API pergunta de novo o
primeiro NSU da lacuna e volta à atenção, então o Proprietário aceita a perda
no console, pela mesma regra, e a captura continua da integração: a consulta
seguinte continua a operação parada (`continueOperation`) no projeto, com a
chave e sob os webhooks da integração, com o A1 atual da empresa. O console
não ganha pausar, retomar nem transferir essa captura. Antes de gravar, a
ação confere a origem da operação parada (`executionAllowed`); sem acesso da
integração, `INTEGRATION_ACCESS_REVOKED`, e nada muda. É a segunda exceção à
[ADR 0005](../adr/0005-console-sem-projeto.md#situação-em-26102026), §1,
depois de cancelar NFS-e, aceita com a
[ADR 0008](../adr/0008-perda-fiscal-em-captura-de-integracao.md).

**Evento `connection.history_limited` (#442).** A mesma transação que grava
a perda numa captura de integração emite, pela outbox, um evento para os
destinos do projeto dono do stream que o assinaram, com a chave lógica do
stream mais a versão que a aceitação lhe deu. É o único evento com `data`: o
intervalo perdido e `decidedBy: "owner"`, sem o motivo nem a pessoa. A
captura do console não emite: o projeto do console não tem webhooks. O porquê
de cada campo está na
[ADR 0008](../adr/0008-perda-fiscal-em-captura-de-integracao.md#evento-da-perda-aceita).

**Streams antigos em `consNSU` por um 656.** Antes da #421, um 656 punha o
`ultNSU` dele como cursor e o stream em `consNSU`. O `prepare` reconhece esse
cursor (nenhum envelope acima do checkpoint, cursor igual ao `ultNSU` de um
656 do stream e de nenhuma resposta `distNSU`, sem `recovery`) e volta a
`distNSU` a partir do checkpoint, com a auditoria `blocked_cursor_cleared`.

### Recuperação de uma NF-e pela chave (#548)

Uma NF-e que a fila ainda não trouxe, ou que chegou só como resumo, pode ser
pedida pela chave de acesso: `POST /v1/connections/nfe/recover`, com
`Idempotency-Key` obrigatória e escopo `connections:write`
(`client.connections.recoverCapture` no SDK), ou no console, na aba Captura
(#549), com a regra das outras ações da captura: escrita para Proprietário,
Administrador e Operador, só na captura do projeto do console. A resposta é a
operação `connections.recover`, e o desfecho fica em `result` dela.

A recuperação pertence à captura da empresa no ambiente, em qualquer estado:
sem captura do CNPJ, `NOT_FOUND`. A chave passa por `validateAccessKey` antes
de reservar a operação. A mesma `Idempotency-Key` com outra chave dá
`IDEMPOTENCY_CONFLICT`, mesmo que o A1, o plano ou a captura tenham mudado.
A operação usa o certificado, o cofre, o transporte, a liberação fiscal do
site, o teto do site e a parada geral, como uma consulta do stream: no
Sandbox do site termina em `FISCAL_TRANSPORT_DISABLED` antes de cobrar, e em
Produção só sai para a empresa liberada.

**Sem cursor.** `ultNSU` e `maxNSU` da resposta `consChNFe` não são cursor da
fila. A recuperação não grava checkpoint, cursor, modo nem `recovery` do
stream, e os envelopes recebidos não entram em `captureEnvelopes` (o índice
que a recuperação de lacunas lê). O lote fica em `captureBatches` com
`mode: "consChNFe"`. O único campo do stream que ela toca é a janela da fonte
depois de um 656.

**Chave conferida.** Um envelope de outra chave, ou sem chave legível, faz a
operação falhar com `SOURCE_KEY_MISMATCH`, sem criar original nem documento;
o bruto fica guardado no lote.

**Mesmo documento.** Cada envelope vira original `distribution-xml` e a
operação `documents.capture` dele, que deduplica como qualquer outra cópia da
NF-e. Um envelope que o stream já guarda sob o mesmo NSU, com o mesmo
conteúdo, não vira outro original (`reused`). Se a organização já tem a NF-e
completa da empresa no ambiente, a operação termina sem consultar nem cobrar
(`already_captured`).

| `outcome`          | Quando                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| `document`         | 138 com a NF-e processada (`procNFe`)                                                                    |
| `summary`          | 138 só com o resumo (`resNFe`): o XML completo depende da [ciência](#ciência-da-operação-590) da empresa |
| `events`           | 138 só com eventos da nota                                                                               |
| `not_found`        | 137: a fonte não tem documento dessa chave para o CNPJ                                                   |
| `blocked`          | 656: o CNPJ ficou bloqueado por uma hora                                                                 |
| `unavailable`      | Outra rejeição da fonte, com o `status` dela                                                             |
| `already_captured` | A NF-e completa já estava guardada (`documentId`); nenhuma consulta saiu                                 |

**Orçamento e 656.** A NT soma `consNSU` e `consChNFe` no limite de 20 por
hora do CNPJ, então a recuperação por chave conta no mesmo orçamento da
recuperação de lacunas (`recoverySlot`, auditoria `key_query_started`).
Esgotado, a operação espera em `retry_wait` com `SOURCE_COOLDOWN`. Um 656 da
chave grava `recovery_backoff`, registra a falha da fonte e segura a próxima
consulta do stream por uma hora, sem pôr a captura em atenção.

**Incerteza.** Erro de transporte, HTTP diferente de 200 ou uma tentativa
perdida depois de cobrada deixam a operação incerta, e a reconciliação só
repete a consulta uma hora depois do início da última consulta da operação,
sob a mesma cobrança. Uma resposta já guardada é relida sem nova consulta.
Cada resposta guarda os próprios originais: pedir a mesma nota duas vezes
deixa dois originais do mesmo documento lógico.

**Cotas.** Cada consulta cobra uma captura e reserva bytes como uma consulta
do stream; os documentos recebidos contam como notas novas no Essencial, na
Produção. Uma consulta recusada pelo cofre antes do envio devolve o que cobrou.

## Transferência e ambiente

Segunda ativação de outro responsável retorna `STREAM_CONFLICT`, sem
identidade do titular. Um gestor atual pode pausar e gerar código de
transferência, exibido uma vez e guardado como hash por 15 minutos. Outro
gestor da empresa com mesmo CNPJ e certificado válido recebe o stream
pausado. Checkpoint, cursor, janela e o fim da fila na fonte
(`sourceMaxNsu`) permanecem, porque descrevem o mesmo CNPJ na fonte;
documentos/lotes antigos continuam privados da organização anterior. Chaves
não transferem. IO incerto e lote não concluído impedem liberação. Pausa não
desfaz consulta enviada. Código errado ou vencido, com o stream de outra
organização, também dá `STREAM_CONFLICT`. Um código sem stream de outra
organização para receber dá `TRANSFER_NOT_FOUND` (#461), também para o código
vazio: a ativação com código não cria, não retoma nem devolve stream. Só a
ativação sem código liga a captura. A API REST não recebe código de
transferência.

**Painel da captura** (#432, #433). O texto de cada código vem de
`platform/convex/lib/captureMessages.ts`, o mesmo catálogo do
[e-mail de alerta](#supervisão-e-alertas-422), sem cursor, stream ou NSU. Cada
código também diz o que resolve a causa (`CaptureAction`), e é isso que
escolhe a ação principal: quando retomar faria a captura parar de novo (a
causa está com a Freecorps, no plano ou num ambiente sem fonte), "Retomar
captura" fica secundário; sem A1 utilizável, o painel leva ao certificado; no
656, o botão espera o horário. Pausar, transferir e desativar pedem
confirmação, e o console só muda de estado depois da resposta do servidor.
"Últimas consultas" (`captures.history`) lê `captureAudit` do stream da mais
recente para trás e para na décima consulta, até 200 linhas (#571), e na
primeira linha de outra organização: uma captura recebida por transferência
não mostra as consultas da organização de origem. A contagem de notas só com
resumo vem de um agregado que cada escrita do documento mantém (#618,
[DOCUMENTS.md](DOCUMENTS.md)).

**Selos das capturas (#433, #1133).** A lista de empresas e o cabeçalho de cada
empresa mostram a situação em Produção de cada captura, a fiscal (NF-e) e a de
NFS-e, com as palavras do painel (`captureSituation`). São dois selos, e não o
pior estado das duas, porque cada captura se libera, para e se resolve à parte:
um selo único em atenção não diria qual delas abrir. Captura retirada pela
empresa, suspensa pela Freecorps ou sob o corte por variável não tem selo, como
não tem pendência no Início; a aba Captura diz o motivo. O valor vem de
`companies.list` e `companies.get`, no mesmo escopo de acesso dessas leituras e
só para os papéis que leem a captura (o Desenvolvedor recebe `null`); o custo
por empresa está medido em `platform/convex/companiesList.benchmark.test.ts`.

O padrão continua `FISCAL_ENV=disabled`. Para a prova autorizada da validação
fiscal real em homologação, o deployment usa `FISCAL_ENV=homologation`,
`FNFE_CAPTURE_TRANSPORT=sefaz` e `PRODUCT_ENV=sandbox`; a autenticação aceita
somente essa combinação explícita.

Produção fiscal fora do site existe só no alvo dedicado da #50 marcado com
`FNFE_PROOF_FISCAL_ENV=production`, para ler a distribuição de NF-e já
recebidas. Nesse alvo, `PRODUCT_ENV=production` desde a publicação, para que
stream, operações e documentos fiquem no ambiente `production` e a consulta
use `www1` com `tpAmb=1`. O transporte só abre com
`FISCAL_ENV=production` e uma política cujo `fiscalEnvironment` também seja
`production`. A marca fora de `APP_ENV=validation`, a política de
homologação no alvo de produção e o inverso são recusados. Emissão NFS-e
continua presa ao sandbox pela política do cofre, e a
[ciência](#ciência-da-operação-590) não abre nesse alvo. A instalação
hospedada continua com `FISCAL_ENV=disabled`; ela captura em produção só para
as empresas da [liberação fiscal no site](#liberação-fiscal-no-site), por uma
política própria.

`testing/captureProof` só opera em development/loopback com fiscal disabled;
não é rota pública. `allowNow` exige fixture local e altera somente o relógio
do stream sintético para a prova. Homologação/remoto são recusados.

## Liberação fiscal no site

A [ADR 0007](../adr/0007-captura-fiscal-no-site.md) abre `production` no site
hospedado, empresa por empresa, e a emenda de 22/10/2026 deixa a própria
empresa ligar. O procedimento do operador (ligar, desligar, emergência,
parada geral, lista e alertas) está no
[runbook](../operacao/captura-fiscal.md); aqui fica o contrato.

**Transporte real no site** (`lib/siteCapture.ts`). Um stream de
`production` de empresa liberada consulta `www1` com `tpAmb=1` sem a política
da #50. `FISCAL_ENV` continua `disabled` no site: ele nomeia o modo fiscal do
deployment inteiro da prova da #50. O site usa duas chaves próprias, e
nenhuma abre nada sem empresa liberada:

- `FNFE_CAPTURE_FISCAL=enabled`: empresas podem ligar a captura;
- `FNFE_CAPTURE_TRANSPORT=sefaz`: o adaptador real responde por elas.

O resumo do deployment
([`operatorSummary:deployment`](../operacao/deploy-producao.md#perfil-e-chaves-fiscais-do-site))
informa `captureFiscal: "enabled"` só com as duas. Cada consulta é
autorizada de novo em `captureProcessing.prepare`, antes de reservar janela
ou cota, e em `certificateUse.authorize`, antes de abrir o cofre: empresa
declarada de organização aberta, liberação ativa, stream da própria empresa
em `production` e A1 da própria empresa válido. Sem a chave de transporte, a
operação pausa com `FISCAL_TRANSPORT_DISABLED`; sem a liberação ou o A1, com
`CAPTURE_FISCAL_DENIED`, sem gastar a janela. O cofre audita essas consultas
como `capture-production`, separado do orçamento da #50, com um teto de
consultas autorizadas por empresa em qualquer hora; no teto, a consulta é
adiada, sem cota nem janela gastas
([recusa antes do envio](#coordenação-e-recuperação)). Streams de `sandbox`
no site continuam sem transporte fiscal: ativar, retomar ou chegar a vez de
uma consulta agendada para em atenção antes da cota e da janela (#1357), nas
três capturas, porque sem consulta não há o que cobrar nem o que espaçar. O
site recusa `FNFE_FISCAL_PROOF` e qualquer `FNFE_CAPTURE_TRANSPORT` diferente
de vazio, `disabled` ou `sefaz`.

**Agenda no site.** A próxima consulta é agendada pelo próprio stream, sem
cron. Com fila pendente, um segundo; no fim da fila, o intervalo mínimo da
empresa, de 1 a 24 horas; 108/109 e 656 mantêm a janela de uma hora; um 999
espera a hora e o intervalo da empresa e só o terceiro seguido põe o stream
em atenção (#195); a recuperação segue o orçamento das
[lacunas](#lacunas-e-histórico-limitado-419). Um 656 deixa o stream em
atenção, avisa por `connection.attention_required` e não tenta de novo; a
retomada é recusada com `SOURCE_COOLDOWN` até a janela vencer (pela API, 409
com `nextAllowedAt`). Uma retomada de outro motivo dentro da janela espera
por ela, sem falha. O monitor de cursor de `production` usa como limiar pelo
menos o intervalo mínimo da empresa mais uma hora
([OBSERVABILITY.md](OBSERVABILITY.md#monitores-e-alertas)).

**Plano e cota.** Cada consulta exige plano vigente com cotas finitas de
capturas (ou de notas, no Essencial) e bytes; o plano Sandbox não inclui
Produção (#708). Sem plano, `PLAN_REQUIRED`; fora da vigência,
`PLAN_INACTIVE`. A cota de Produção é separada da do sandbox
([USAGE.md](USAGE.md#ambientes)); no Essencial vale a
[cota de notas novas](USAGE.md#cota-de-notas-do-essencial). Esgotada, a
captura entra em atenção com `QUOTA_EXCEEDED` e volta sozinha no período
seguinte.

**Estado.** `captureReleases` guarda, por empresa, se está liberada, se já
foi liberada alguma vez, o bloqueio da Freecorps, o intervalo mínimo e a
versão. `captureReleaseEvents` guarda o histórico: a pessoa, a versão e o
SHA-256 dos termos nas mudanças do console; os logins, o run e a tentativa
nas da Freecorps. Retenção em
[RETENTION.md](RETENTION.md#histórico-da-liberação-da-captura-de-nf-e).

**Efeito** (`lib/environmentAccess.ts` e `lib/fiscalCaptureRelease.ts`):

| Estado da empresa                                | `production` no site                                                                                                                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Nunca liberada (mesmo se bloqueada)              | Não existe                                                                                                                                                                                                         |
| Liberada                                         | Captura, documentos, exportações, webhooks e monitores                                                                                                                                                             |
| Desligada, retirada ou sem a chave do deployment | Só leitura: empresa, documentos, exportação e consulta da captura; o que já foi recebido ainda vira documento; nada novo é capturado. Webhook e monitor que já existem só podem ser desligados e excluídos (#1040) |

A tabela trata só desta liberação: a emissão real de NFS-e
([ISSUANCE.md](ISSUANCE.md#liberação-da-emissão-real)) e a captura de NFS-e
([ADR 0018](#liberação-da-captura-nfs-e-adr-0018)) abrem `production` pelas
próprias liberações. Importação, emissão de NF-e, cadastro, referências,
certificados e alteração da empresa nunca rodam em `production` no site. Empresa de demonstração nunca é
liberada.

**Ligar e desligar (empresa).** O Proprietário ou Administrador com acesso à
empresa ativa ou desativa no console. `captureRelease.enable` exige
`FNFE_CAPTURE_FISCAL=enabled`, empresa declarada de organização fora de
encerramento, A1 ativo da própria empresa com o mesmo CNPJ e dentro da
validade, o aceite da versão atual dos termos e nenhum bloqueio da Freecorps.
O texto de cada versão dos termos fica em
[`docs/termos/arquivo/`](../termos/README.md), com o SHA-256 em
`CAPTURE_TERMS_ARCHIVE`, e um teste falha se texto e hash divergirem; o
console mostra o aceite em vigor
([termos](../termos/README.md#o-que-o-servidor-registra-no-aceite)).

Ligar **revoga as chaves de API de produção** que alcançam a empresa: uma
chave criada antes não passa a funcionar sozinha, e a integração emite chaves
novas depois. Operador e Leitura veem a situação, sem ligar nem desligar.

Ligar libera; a consulta começa quando quem opera documentos (Operador,
Administrador ou Proprietário) clica em "Iniciar captura de NF-e". O console
não inicia sozinho depois de ligar: iniciar dispara consultas reais à
Receita, é um comando de outro papel (o Operador inicia, só o gestor liga) e
uma integração que já captura o CNPJ não entra em conflito com a liberação.

**Intervalo sem desativar (#432).** `captureRelease.updateInterval` muda o
intervalo de uma liberação que vale, com as regras de papel e limite de
`disable` e as de `enable` que cabem. A mudança é um evento próprio do
histórico e da auditoria, e a liberação **mantém a versão**: as consultas já
agendadas fixam essa versão (`releaseAccessVersion`), e uma versão nova as
cortaria como uma retirada. Nenhuma consulta é antecipada: um intervalo menor
vale a partir do próximo fim de fila; um maior adia a próxima consulta
automática de um stream ativo já no fim da fila para a última consulta
respondida mais o novo intervalo (`interval_postponed`). Fila pendente,
recuperação e janelas da fonte mantêm os próprios horários.

**Novos termos para quem já liberou (#428).** Uma versão nova dos termos
vale de imediato para novas ativações. A empresa liberada sob uma versão
anterior tem `CAPTURE_TERMS_REACCEPT_DAYS` dias, contados da data da versão
nova (`since`, meia-noite de Brasília), para aceitá-la (`termsStanding`).
Passado o prazo, o gate **adia** cada consulta como na parada geral, com
`CAPTURE_TERMS_PENDING`, sem cota, janela, tentativa, atenção ou webhook; a
liberação, as chaves de produção e a leitura continuam.
`captureRelease.acceptTerms` grava o aceite (`console_terms`, com a pessoa, a
versão e o SHA-256) e mantém a versão da liberação, como o intervalo.

**Ambiente nos outros caminhos.** A nota exporta no ambiente dela, e a
exportação da organização oferece Produção quando alguma empresa está
liberada ou já esteve; em Produção, o pacote reúne só as empresas que o
ambiente atende. Chave nova de produção, e Produção acrescentada a uma
concessão, exigem uma liberação da empresa em vigor, desta captura, da de NFS-e
ou da emissão real; sem nenhuma, o servidor recusa com `ENVIRONMENT_DENIED`
([PROJECTS.md](PROJECTS.md#projetos-no-painel)). A liberação desta captura abre
para a chave documentos, captura e webhooks; emitir e cancelar NFS-e dependem
da [liberação da emissão](ISSUANCE.md#liberação-da-emissão-real), e a
importação fica de fora. `GET /v1/capabilities` devolve só o que a Produção
atende ([SDK.md](../v1.0/SDK.md)).

**Emergência e desbloqueio (Freecorps).** Operações do workflow
`capture-fiscal.yml`, sem aprovação, para quem está em `authorizedActors` de
`deploy/issuance-gate.json`, a mesma lista do gate da NFS-e:

- `emergency_withdraw` retira a captura e bloqueia a empresa de ligar de
  novo; os documentos já capturados continuam legíveis e exportáveis;
  repetir numa empresa já bloqueada grava outra linha no histórico, mas não
  pausa de novo nem emite outro evento;
- `unblock` desfaz o bloqueio, sem ligar nem desligar nada, e é recusado
  para empresa que não está bloqueada (`CAPTURE_RELEASE_NOT_BLOCKED`), então
  nunca retira uma captura ativa (#424). Depois dele, o stream continua
  pausado até a empresa ativar de novo e alguém retomar a captura, que parte
  do checkpoint ([continuidade](#continuidade-da-captura-em-produção)).

Os dois recebem só o id da empresa, porque os inputs de um run são públicos e
o executor recusa um CNPJ. `captureRelease:set` ainda resolve um CNPJ no
servidor e recusa com `CAPTURE_RELEASE_COMPANY_AMBIGUOUS` um CNPJ presente em
mais de uma organização, mas nenhum workflow o envia.

Toda mudança que deixa a empresa sem liberação, no console ou pela
Freecorps, pausa o stream de produção e a operação na mesma transação, com
`CAPTURE_RELEASE_WITHDRAWN`. Quando a liberação estava valendo, o stream
emite ali o último evento, `connection.release_withdrawn`, entregue mesmo
depois da retirada ([evento final](#supervisão-e-alertas-422)).

**Parada geral (Freecorps, #424).** A operação `halt` grava em
`captureFiscalHalts` uma parada do deployment inteiro, sem editar variável.
Ela não libera nem retira empresa e não pede nada ao cliente:
`certificateUse.authorize` recusa abrir o cofre, e `captureProcessing.prepare`
**adia** cada consulta, depois das recusas da própria empresa, com
`CAPTURE_FISCAL_HALTED` e nova checagem em uma hora. O stream continua
`active`, sem atenção nem webhook, e nem cota nem janela são gastas; como toda
espera, o adiamento não gasta tentativa, e uma parada longa nunca esgota a
operação numa pausa que o cliente teria de retomar. `resume` desfaz a parada,
sem aprovação, e não reagenda: a próxima checagem de cada stream consulta.

**Corte por variável.** É outra coisa, e o gate o confere antes da parada
geral. Sem `FNFE_CAPTURE_TRANSPORT`, a consulta que chega à vez pausa com
`FISCAL_TRANSPORT_DISABLED`; sem `FNFE_CAPTURE_FISCAL`, nenhuma empresa liga,
a liberação vale como retirada, Produção deixa de ser servida para a consulta
(`environmentServed`) e a operação pausa com `ACCESS_REVOKED`. Nos dois casos
o stream entra em atenção, com `connection.attention_required` e alerta,
mesmo com a parada geral valendo. Gravar as variáveis de novo não retoma
esses streams: a retomada automática não cobre esses códigos, e cada um
espera "Retomar captura"
([runbook](../operacao/captura-fiscal.md#depois-do-corte-por-variável)).

Ao entrar em atenção, o stream grava `freecorpsCut` quando o código veio do
corte (#601). Com as duas variáveis de volta, o console diz que a Freecorps
pausou a captura e que basta retomar; numa captura de integração, que quem
retoma é a integração (#607). A marca não entra na conexão REST nem no
webhook: a integração continua vendo só o `code`. Uma revogação real durante
o corte também recebe a marca, sem dano: a retomada confere tudo de novo e
para com o código da revogação, já sem a marca. A marca é decidida na mesma
leitura das variáveis que gerou o código (no worker, ao recusar o transporte,
ou no cofre, ao recusar o A1) e segue por funções internas até a gravação da
atenção; regravar as variáveis no meio não a apaga. Uma consulta já enviada
termina e grava a resposta sem o transporte; sem `FNFE_CAPTURE_FISCAL`, a
resposta é descartada como incerta e a retomada reconcilia primeiro.

**Runner.** `scripts/deploy/capture-release.mjs` lê do GitHub quem disparou,
confere o resumo do deployment e chama `captureRelease:set`,
`captureRelease:setHalt` ou, na lista, `captureSupervisor:survey`. A
emergência e a parada geral seguem com aviso quando o resumo não confirma o
site; o desbloqueio e a retomada recusam
([runbook](../operacao/captura-fiscal.md#resumo-do-deployment-sem-confirmação)).
Nada dentro do Convex prova que a chamada veio do workflow: quem tem a deploy
key ou o painel do deployment consegue chamar a função interna. O controle é
operacional.

### Liberação da captura NFS-e (ADR 0018)

A captura NFS-e do ADN tem liberação própria
([ADR 0018, §2](../adr/0018-captura-nfse-no-site.md#2-liberação-própria-pela-empresa-no-console)),
em `nfseCaptureRelease.ts`, com registro, histórico, corte geral
(`FNFE_CAPTURE_NFSE_FISCAL`) e parada (`nfseCaptureFiscalHalts`) separados dos
da NF-e. O que um mantenedor precisa saber e o código não mostra:

- **Nenhuma liberação lê a outra.** Captura de NF-e, emissão NFS-e e captura
  NFS-e têm três tabelas e três variáveis, e nenhuma função de uma escreve nas
  outras (prova: `platform/convex/nfseCaptureRelease.test.ts` › "ligar,
  retirar, bloquear e cortar uma não liga nem retira as outras"). Não junte
  as três num campo `service`: o corte de uma precisa continuar sem efeito nas
  outras.
- **Ligar não revoga chave de API**, ao contrário da NF-e: revogar quebraria a
  integração de emissão NFS-e da empresa.
- **Termos próprios.** `enable` só aceita a versão vigente da família
  [`captura-nfse`](../termos/README.md#termos-da-captura-de-nfs-e). Com
  `NFSE_CAPTURE_TERMS_VERSION` em `null`, ninguém ativa.
- **O intervalo só muda desativando e ativando de novo**, com novo aceite: o
  cursor fica guardado, então nada se perde.
- **Liberar não basta para consultar.** A consulta sai só com
  `FNFE_CAPTURE_NFSE_TRANSPORT=adn` além do corte, sob as mesmas portas da
  NF-e (`lib/siteCapture.ts`), com finalidade do cofre e teto por hora
  próprios.
- **Retirar não corta os webhooks das notas já capturadas**, ao contrário da
  NF-e ([WEBHOOKS.md](WEBHOOKS.md#eventos-e-identidade)).

A emergência, o desbloqueio e a parada saem do mesmo workflow da NF-e, nas
operações `nfse_*` ([runbook](../operacao/captura-fiscal.md#captura-nfs-e)).

### Fila do ADN (ADR 0018, §4)

O stream NFS-e (`service: "nfse-distribution"`) usa a tabela, as operações e o
uso da captura de NF-e, com tarefa, worker e checkpoint próprios
(`nfseCaptureWorker.ts`, `nfseCaptureProcessing.ts`). As diferenças vêm da
fonte, e nenhuma regra da NF-e vale por analogia:

- **Ler não consome a fila.** Por isso não há `consNSU`: um desfecho incerto
  relê a mesma página, e duas organizações com o mesmo CNPJ têm streams
  separados, cada uma com o seu A1, sem `STREAM_CONFLICT` nem transferência.
- **O cursor nunca pula.** Salto de NSU (`NSU_GAP`), registro sem XML legível
  (`ADN_XML_UNREADABLE`) e resposta fora da forma conhecida param em atenção no
  último registro contíguo; retomar pede a mesma página. A perda aceita da
  ADR 0008 não se aplica (prova: `platform/convex/capturesNfse.test.ts` ›
  "salto entre páginas e página repetida também param sem avançar"). O primeiro
  registro de um stream novo é o início do histórico, não um salto.
- **401, 403, 429 e 5xx não são resposta da fila.** A consulta espera
  `Retry-After`, ou 15 minutos, sem gastar tentativa nem outra unidade de
  `captures`. O terceiro 401 ou 403 seguido para em atenção
  (`ADN_ACCESS_DENIED`).
- **A fila autentica a empresa.** Um registro capturado vira documento mesmo
  quando o CNPJ dela não aparece no XML; o papel (`companyRole`) só sai quando o
  XML o diz. O `tpAmb` precisa ser o do ambiente do stream.
- **Recusa do leitor não segura a fila.** O cursor avança quando o original é
  guardado, antes da leitura. DTD (`XML_UNSAFE`), excesso de profundidade ou de
  elementos (`XML_LIMIT_EXCEEDED`), XML malformado (`XML_INVALID`) e campo
  ausente, repetido ou inválido (`NFSE_INVALID`, `NFSE_EVENT_INVALID`) viram
  "Arquivos recusados", e só um leitor posterior reabre o original, por
  [Reprocessar recusas técnicas](IMPORTS.md#recusas-técnicas-de-um-leitor-anterior)
  (prova: `platform/convex/capturesNfse.test.ts` › "XML que o leitor recusa não
  trava a fila: original guardado, listado e reprocessável (#1151)" e "os casos
  de #1373 são recusas com o original guardado, e a fila segue").
- **A nota emitida no site e depois capturada** é o mesmo documento. O XML do
  ADN entra como mais um original, e outra serialização da mesma nota é
  `DUPLICATE`, não `ARTIFACT_CONFLICT`. Na ordem contrária, a nota que a fila
  entrega enquanto a emissão espera (timeout ou pausa) nasce como recebida e passa
  a emitida quando a emissão conclui, se for comprovadamente a mesma
  ([ISSUANCE.md](ISSUANCE.md#documento-emitido-artefatos-uso-e-auditoria)).

No painel, o cartão próprio fica na aba Captura, e a rota é
`/v1/connections/nfse`, sem recuperação pela chave. O ADN não informa o último NSU:
`sourceMaxNsu` fica `null`, e só `NO_DOCUMENTS` diz que a fila acabou. O Início avisa
da captura em atenção, mas não de 30 dias sem consulta, porque a suspensão por
inatividade é regra da Receita, nem de termos vencidos, porque os dela ainda não têm
prazo de novo aceite. A supervisão
periódica e a página de status ainda só acompanham a NF-e.

### Ciência da Operação (#590)

Uma nota recebida que está só com o resumo pode ganhar a Ciência da Operação
(evento 210210), pedida por um Proprietário ou Administrador, nota a nota, em
`manifestations.ts` ([ADR 0007, emenda de 10/12/2026](../adr/0007-captura-fiscal-no-site.md#emenda-de-10122026-ciência-da-operação-pelo-console-14)).
Não há rota REST, lote nem envio automático. O evento é real, irreversível e
visível ao emitente, e disso saem as decisões abaixo.

**Dois cortes e nenhum atalho.** O envio exige as duas variáveis da captura,
`FNFE_MANIFEST_FISCAL=enabled`, a liberação da empresa, o A1 do CNPJ dela,
nenhuma parada geral e os
[termos próprios](../termos/README.md#termos-da-ciência-da-operação). Tudo isso é
conferido de novo em cada envio, na transação que o marca e antes de abrir o
cofre. Um corte depois da marca não recolhe aquela chamada: ela pode já ter
saído. O reenvio de um evento incerto vale pelos termos do pedido que o criou. No Sandbox do site a ação não existe, porque não há nota real por trás;
a simulação fica no perfil local e nos testes.

**A nota guarda fatos, não um estado.** Cada envio vira uma linha de
`nfeManifestationSends` antes da rede, com os bytes assinados, e `outcomeOf`
(`lib/manifestationValues.ts`) deriva o desfecho de todas elas. Copiar o
desfecho para outro lugar criaria um valor capaz de discordar dos envios.

- `135` ou `136` em qualquer envio registra a ciência; `573` diz que ela já
  existia, sem protocolo.
- Enquanto algum envio não tiver resposta legível nem prova de que não saiu, o
  resultado é **incerto**, mesmo que um envio posterior seja rejeitado: a
  recusa do segundo não prova nada sobre o primeiro.
- Só uma rejeição do evento, sem incerteza, fecha a nota. Um lote que o serviço
  não processou (`cStat` do lote, sem `retEvento`) não registrou nada e admite
  novo pedido.

**O retorno pertence ao envio.** Marcar exige o claim e todos os gates; guardar
a resposta exige só o envio. Uma pessoa que perde o acesso, um A1 renovado, uma
pausa ou uma lease vencida durante a chamada não apagam o que o fisco
respondeu. Guardar agenda a leitura e uma vigia, porque o Convex não repete uma
action que caiu; esgotada a vigia, a Freecorps recebe um alerta e os bytes
ficam.

**Durante a incerteza, os bytes congelam.** Todo reenvio leva o mesmo evento
assinado, e o A1 atual serve só ao mTLS: um evento diferente poderia ser um
segundo evento. Limite conhecido: se o fisco recusar a assinatura antiga nesse
período, a incerteza não fecha. Sem incerteza, cada tentativa assina de novo.

**A operação nunca fica parada.** Em `nfe.manifest`, toda pausa encerra
(`endManifestOperation`): a incerteza mora na nota, e uma operação incerta ou
pausada travaria o arquivo econômico. "Conferir resultado" e um novo pedido são
operações novas. Conferir dispensa plano ativo e termos de uso, porque termina
um comando já aceito, e por isso a empresa arquivada ainda confere (#1040); a
liberação e o A1 continuam exigidos. Uma resposta guardada e não lida é só lida,
sem envio, e se oferece mesmo com a captura retirada.

**Esperas e limite do serviço.** A NT 2018.002, §2.2, bloqueia com `656`, por
até uma hora, o CNPJ que passa de 20 rejeições iguais do mesmo evento, e
insistir renova o bloqueio. Por isso `108`, `109` e `656` do lote esperam uma
hora, valem para todas as ciências da empresa, e um pedido tem teto de envios
e de duração. Sem resposta, o mesmo evento vai de novo com espera crescente,
até um teto de envios. Qualquer outra resposta encerra na hora.

**Prazo.** O fisco registra a ciência em até 10 dias da autorização (Ajuste
SINIEF 07/05, cláusula décima quinta-C, § 4º; `596` depois deles). O worker lê
a data no resumo original (`dhRecbto`, nunca a emissão) antes de cada evento
novo, e sem ela não envia. Conferir um resultado incerto não tem prazo. Quem
registra a ciência fica obrigado a uma manifestação conclusiva (§ 5º), que a
plataforma não envia; os termos dizem isso.

**XML completo.** Registrada a ciência, a mesma transação abre uma
[recuperação por chave](#recuperação-de-uma-nf-e-pela-chave-548), uma por nota,
em subtransação: se ela não puder abrir, a ciência continua registrada e a nota
oferece a busca, salvo com a empresa arquivada ou a captura retirada, que não
recebem consulta nova. Na captura de uma integração a busca não abre, e o XML depende
da próxima consulta dela.

**TLS do host.** `www.nfe.fazenda.gov.br` não envia um elo da própria cadeia, e
o worker o acrescenta às raízes do Node (`lib/nfePortalTrust.ts`).
`bun run xml:portal` acrescenta o mesmo elo e lê a página pública desse host: é
uma sondagem local da cadeia, sem o certificado A1 e fora do Convex hospedado.
Uma cadeia nova que não feche falha com o código do TLS; uma que feche passa sem
aviso. O primeiro evento real é a #591.

### Empresa arquivada

[Arquivar a empresa](COMPANIES.md#arquivar-e-reativar) (#1040) retira as
liberações de captura e pausa todos os streams dela, inclusive os de sandbox, de
CT-e e os iniciados por uma integração. Reativar não libera nem retoma: a pessoa
libera de novo, com os termos vigentes, e retoma do checkpoint. Três
consequências, que o diálogo avisa quando se aplicam:

- **Lacuna.** Valem os limites da [fonte](#fonte-e-cobertura): 90 dias de guarda
  e a suspensão possível após 60 dias sem consulta. A retirada também encerra os
  alertas de captura parada, então o aviso do arquivamento é o único.
- **Chaves.** Liberar a captura de NF-e de novo revoga toda chave de produção que
  inclui a empresa, mesmo a que atende outras.
- **Transferência.** Com a liberação retirada, a origem não autoriza mais a
  [transferência](#transferência-e-ambiente) de produção. Conclua-a antes de
  arquivar; um código já emitido vale até vencer. Se já arquivou: reative,
  libere, pause, autorize, conclua no destino e arquive de novo.

### Continuidade da captura em Produção

Uma captura de produção no site não para em silêncio (#418).

**Toda pausa vira atenção.** Quando a operação de uma captura de produção do
site pausa por qualquer motivo que não seja decisão de alguém (a pausa
pedida no console, `PAUSED_BY_USER`, a retirada da liberação,
`CAPTURE_RELEASE_WITHDRAWN`, ou a empresa arquivada, `COMPANY_ARCHIVED`, que
deixam o stream pausado), o stream que ela
executa vai para `attention` com o código da pausa e emite um
`connection.attention_required` pela outbox, em qualquer etapa. A transição é
única por versão do stream: um dispatch atrasado ou o watchdog da tentativa
pausada não emitem outro evento. Só a operação que o stream está executando,
e só com o stream ativo, muda o stream. No sandbox e no alvo da #50 nada
muda: o painel já deriva a atenção da operação pausada. No Sandbox do site,
a falta de transporte não é pausa: a operação falha com
`FISCAL_TRANSPORT_DISABLED`, e o stream entra em atenção e emite o evento. Numa captura
iniciada no console, que não tem destinos de webhook, o evento fica na
outbox e o aviso chega pelo painel.

**Quem autoriza as consultas seguintes.** A primeira consulta de uma captura
iniciada no console roda com o acesso de quem clicou em "Iniciar captura
de NF-e" (ou "Retomar captura"). Dali em diante, as consultas que o stream
agenda sozinho, e o processamento dos documentos delas, rodam sob a
**liberação da empresa** (ADR 0007, §4: com a empresa liberada e o
certificado ativo, a captura roda sem ação manual). A operação guarda
`sourceCaptureReleaseId` e a versão da liberação (`release:<versão>`), e não
herda a pessoa. Assim:

- trocar o papel ou tirar da organização quem iniciou não para a captura;
- desligar a captura no console ou a emergência da Freecorps cortam toda
  consulta na fila; liberar de novo muda a versão e **não** ressuscita a
  consulta antiga: alguém com acesso inicia ou retoma de novo;
- o corte geral (`FNFE_CAPTURE_FISCAL`) também corta, mas, como a versão da
  liberação não muda, uma consulta ainda agendada quando a variável volta
  segue normalmente. Durante o corte, o gestor ainda pode desativar no painel,
  e então a captura não volta com a variável;
- projeto do console, encerramento da organização, ambiente servido e
  `siteCaptureDecision` continuam conferidos em cada etapa;
- capturas iniciadas por chave de API (ou conexão Stripe) seguem com a
  própria origem: revogar a chave para a captura dela, com atenção.

**O que já foi recebido continua disponível** (#420). O checkpoint só avança
depois que a resposta e cada envelope estão guardados, e cria na mesma
transação uma operação `documents.capture` por envelope; os NSU dela ficam
atrás do checkpoint, e nenhuma consulta seguinte os traz de novo. Por isso o
processamento desses envelopes não é cortado pela retirada, pela emergência,
pelo corte geral nem pela parada geral: a nota aparece em Documentos e na
exportação mesmo que a captura tenha sido desligada logo depois da consulta.
A alternativa, retomar essas operações na próxima liberação, deixaria notas
já recebidas invisíveis por tempo indeterminado, contra o contrato da
retirada. A ADR 0007 registra essa divergência com o §2.

Essa autorização é só de processamento local:

- a tarefa (`captureProcessingTask`) só lê o XML guardado e publica o
  documento. Ela nasce sem certificado, e com certificado deixa de valer como
  processamento; nunca passa por `siteCaptureDecision`,
  `certificateUse.authorize` nem pelo transporte;
- o ambiente é conferido para o propósito `capture-processing`
  (`environmentPurpose`), que a liberação retirada ainda atende, como a
  leitura; uma empresa nunca liberada continua sem produção;
- continuam cortando: encerramento da organização, empresa fora da
  organização, projeto inativo ou com outra época, concessão revogada ou de
  outra época, chave revogada (captura de chave), pessoa sem acesso (filhas
  antigas com a pessoa como origem) e liberação expurgada;
- o reprocessamento de recusas técnicas (`documents.reprocess_refusals`,
  #499, [IMPORTS.md](IMPORTS.md#recusas-técnicas-de-um-leitor-anterior)) e o
  de um documento publicado cujo original veio da captura
  (`documents.reprocess_captured`, #962) são pedidos de uma pessoa (owner,
  admin ou operator) conferidos para `capture-processing`: valem com a
  liberação em vigor e depois de retirada, nunca numa empresa que nunca foi
  liberada. `operations.reserve` recusa essas tarefas vindas de chave ou de
  conexão Stripe, porque elas abririam produção sem a permissão de
  importação.

As operações pausadas com `ACCESS_REVOKED` antes da #420 voltam por
`captures.resumeStoredDocuments`, uma chamada operacional com a deploy key
que só retenta `documents.capture` de produção pausada cuja origem
`executionAllowed` admite agora; repetir não duplica documento.
`captures.pausedStoredDocuments` lista, só lendo, as que continuam pausadas.

**Certificado atual.** Cada tentativa de uma captura de produção do site fixa
no `claim` o A1 ativo da empresa naquele momento, se for da própria empresa e
utilizável no cofre. Renovar o A1 entre duas consultas não exige nada: a
seguinte usa o novo. Um A1 de outro CNPJ, vencido ou ausente não passa; a
operação pausa com `CERTIFICATE_UNAVAILABLE`. Dentro de uma tentativa o
certificado continua fixo: renovado entre o `claim` e o cofre, nada é enviado
e a tentativa seguinte fixa o novo (`CERTIFICATE_CHANGED`); mudado depois da
requisição, a resposta é descartada como incerta e a operação para com
`ACCESS_REVOKED`.

**Retomada automática** (`captureProcessing.resumeEligible`). O servidor
retoma sozinho, sem cron, um stream de Produção em atenção por causa que
passou (no Sandbox, alguém retoma):

| Código                        | Quando é conferido de novo                                                       |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `QUOTA_EXCEEDED`              | Início do período de uso seguinte (mês UTC) e a cada novo plano atribuído        |
| `PLAN_INACTIVE`               | Início da vigência de um plano futuro e a cada novo plano atribuído              |
| `PLAN_REQUIRED`               | A cada novo plano atribuído com cotas finitas de capturas e bytes                |
| `CAPACITY_INVENTORY_REQUIRED` | Quando o inventário termina (`capacity:inventory`) e a cada novo plano atribuído |
| `CERTIFICATE_UNAVAILABLE`     | Quando o cofre ativa um certificado da empresa (`certificates.finish`)           |

A conferência é agendada pelo próprio stream para a versão atual dele: se
alguém retomou, pausou ou transferiu nesse meio-tempo, ela não faz nada. Ela
exige o A1 próprio atual e o acesso da origem da consulta pausada; sem isso,
fica a atenção para alguém retomar. A nova consulta continua a pausada, como
"Retomar captura": mesmo checkpoint, reconciliação primeiro se a anterior
ficou incerta, e a janela da fonte preservada. Os demais códigos
(`ACCESS_REVOKED`, `FISCAL_TRANSPORT_DISABLED`, falhas de integridade e de
tentativas) esperam uma pessoa.

### Supervisão e alertas (#422)

Sem a supervisão, a Freecorps não ficava sabendo quando a captura de um
cliente parava: só o webhook do projeto dono do stream e os monitores do
cliente recebiam isso. A supervisão (`lib/captureSupervision.ts`,
`captureSupervisor.ts`) transforma em **alerta da Freecorps** cada atenção de
um stream de produção do site e o que uma verificação periódica de cada
empresa liberada encontra.

**O que vira alerta.** Cada alerta é uma linha de `captureAlerts`, única por
chave: repetir a verificação, reentregar a mesma execução ou refazer a
transação não cria outro.

| Tipo          | Quando                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `attention`   | O stream de produção entrou em atenção, com o código                                                        |
| `stalled`     | Stream `active` cuja operação não avança                                                                    |
| `quiet`       | 30 e 50 dias sem consulta respondida, em qualquer estado, inclusive **pausado**, antes dos 60 dias da fonte |
| `gap`         | Lacuna aberta perto dos 90 dias em que a fonte guarda cada documento                                        |
| `certificate` | A1 próprio ativo a 30 e a 7 dias do vencimento; `0` quando vencido ou sem A1 próprio ativo                  |
| `supervisor`  | A própria verificação falhou ao avaliar a empresa (`SUPERVISION_FAILED`)                                    |

Só o limite mais grave de cada tipo é registrado numa verificação. Sandbox e
o alvo da #50 não geram estes alertas: lá não há liberação. A mesma tabela
guarda também os alertas de operação `operation_paused` e
`operation_stalled`, de qualquer ambiente
([OPERATIONS.md](OPERATIONS.md#varredura-e-alertas-de-operação)).

**Verificação por empresa, sem cron.** A liberação arma
`captureSupervisor.check` para a empresa. Cada execução consome a sua
geração, registra o que encontrou e agenda a seguinte; uma execução atrasada
ou duplicada encontra outra geração e não faz nada. Com a liberação retirada,
a empresa bloqueada, a organização encerrada ou fora do site, a verificação
para sozinha. O corte por `FNFE_CAPTURE_FISCAL` e a parada geral não param a
verificação: uma captura parada por eles também chega aos 60 dias. A
verificação só lê; nunca consulta a fonte, nunca abre o cofre, não muda
stream nem operação e não emite webhook. Cada transição auditada do stream
rearma a verificação quando não há execução agendada, e
`captureSupervisor.survey` arma a que faltar.

**A cadeia não para em silêncio.** A avaliação de cada execução roda como
subtransação, com limites próprios. Se ela lançar, só ela é desfeita: a
execução agenda a seguinte do mesmo jeito, registra a linha
`capture_supervisor_error` (com dígitos em forma de CNPJ mascarados) e um
alerta `supervisor` por sequência de falhas.

A ADR 0007 (§4) proíbe cron para as consultas e mantém `FNFE_CRONS=off`; ela
não trata de uma agenda interna que só lê. A verificação segue o mesmo modelo
dos monitores operacionais ([OBSERVABILITY.md](OBSERVABILITY.md#monitores-e-alertas)):
agendamento explícito por registro, com geração, fora de `crons.ts`, que
continua vazio, e que `FNFE_CRONS` não desliga. Só existe com uma empresa
liberada, e liberar exige `FNFE_CAPTURE_FISCAL=enabled`; worktrees, previews e
a validação não têm nada agendado. Uma agenda geral do site continua
dependendo da decisão própria que a ADR pede. A
[varredura de recuperação das operações](OPERATIONS.md#varredura-e-alertas-de-operação)
é uma agenda do deployment inteiro, registrada lá como exceção à ADR.

**Sinal para a Freecorps.** Cada alerta gera, na mesma transação, uma linha de
log `capture_alert` em JSON, com ids e nunca CNPJ nem nome da empresa. A
métrica é a própria tabela `captureAlerts`: `survey` devolve a contagem dos
últimos 30 dias por tipo e código.

O destino do alerta é o **e-mail operacional** da Freecorps, um e-mail por
alerta, pelo [Ember Mail](../operacao/email.md), o mesmo das contas:
`FNFE_CAPTURE_ALERT_EMAIL` (de um a cinco endereços; no site, a
[caixa de operação](../operacao/email.md#caixas) e um endereço de plantão,
#126), mais o provedor e o remetente já exigidos pelo e-mail das contas, só no
perfil `installation`. Sem algum deles, o alerta fica `unconfigured`:
registrado, no log e na lista. Um `failed` do Ember Mail, cuja recusa garante
que nada saiu, ganha uma nova tentativa, uma só, uma hora depois, com outra
chave de idempotência (#693). No Email Sending da Cloudflare, `failed` pode
vir depois de outro endereço ter recebido, e não há nova tentativa. Um `sent`
e um `uncertain` nunca são reenviados: o provedor pode ter aceitado o e-mail
sem resposta (prova: `platform/convex/captureSupervisor.test.ts` › "4xx falha
e é reenviado uma vez uma hora depois, com outra chave, e para aí (#693)").
Um alerta que fica em `sending` vale como `uncertain`. Acima de um teto de
e-mails por hora, os alertas seguintes ficam `suppressed`, para que um evento
em massa (o transporte removido para todas as empresas, por exemplo) não
inunde a caixa; eles ficam só no log e na lista, sem resumo por e-mail.

O e-mail (`captureSupervisor.alertMail`, #274) usa as palavras que o console
mostra para o mesmo código (`lib/captureMessages.ts`), diz quem age e a
partir de quando, no horário de Brasília, e leva o link da seção do
[runbook](../operacao/captura-fiscal.md#alertas-da-captura) para o código.
Sem CNPJ nem nome da empresa. Não leva link para o console da empresa: o
endereço da organização usa o slug que o cliente escolhe, muitas vezes o
próprio nome.

**Teste do destino (#463).** `captureSupervisor.sendTestAlert`, pela operação
`alert_test`, manda um e-mail de teste aos mesmos endereços pela mesma
chamada ao provedor, para provar o destino sem esperar nem provocar o alerta
de uma empresa. Não lê nem grava registro, não conta no teto por hora e não é
reenviado.

Escolhemos o e-mail por ser o menor mecanismo que chega a uma pessoa sem
segredo novo no Convex: o site já tem o provedor e o remetente. Uma issue do
GitHub pediria um token do GitHub no deployment ou um workflow agendado com a
deploy key do site.

**Visão interna.** `captureSupervisor.survey`, pela operação `list`, lista
cada empresa com registro de liberação, com a situação do stream, o
certificado, a supervisão e os alertas recentes. A lista tem teto, e `truncated`
avisa quando há mais empresas do que ela traz. Um registro inesperado de uma
empresa não derruba a lista: o que não pôde ser lido fica vazio e `error`
traz o motivo. O log do run traz ids e estados; o nome da empresa fica só no
recibo cifrado; o CNPJ não sai do Convex. É uma mutation só porque arma a
supervisão que faltar; não muda liberação, stream nem dado do cliente.

**Aviso ao cliente.** O Início do console lista, para quem lê a empresa, a
"Captura de NF-e (Produção)" em atenção, a que espera o aceite dos novos termos
depois do prazo (#1188) e a sem consulta respondida há 30 dias ou mais,
enquanto a liberação vale
([frontend](../desenvolvimento/frontend.md#início)). A captura de NFS-e só entra
quando está em atenção. Os itens levam à aba Captura no ambiente em que o painel
está, sem trocá-lo: no Sandbox, a aba avisa da captura de Produção e oferece
"Trocar para Produção" (#1210).

**Evento final.** Retirar uma liberação que estava valendo, no console ou pela
emergência da Freecorps, emite `connection.release_withdrawn` do stream de
produção, mesmo pausado, com a chave `connection:<stream>:release_withdrawn:<versão
da liberação>`. Ele é emitido antes de a liberação mudar e é o único evento
cuja entrega sobrevive à retirada da captura de NF-e
([WEBHOOKS.md](WEBHOOKS.md#eventos-e-identidade)).
Bloquear uma empresa nunca liberada não emite nada.

**Monitores.** Um monitor de `production` de empresa que ficou sem captura
liberada, de NF-e ou de NFS-e, e nunca liberou a emissão para na avaliação
seguinte, e o painel diz por quê
([OBSERVABILITY.md](OBSERVABILITY.md#monitores-e-alertas)).

## Execução fiscal manual da #50

A prova da #50 é o único caminho de produção ou homologação fiscal fora do
site: `scripts/fiscal/fiscal-proof.mjs`, rodado à mão em Windows, com uma
pasta privada fora dos checkouts. O roteiro do operador está no
[runbook](../operacao/captura-fiscal.md#rodada-fiscal-manual-da-50); aqui
ficam as travas.

**Fora do CI.** O runner recusa `CI`, `GITHUB_ACTIONS` e `RUNNER_NAME`, e
nenhum workflow o chama nem recebe a política, o PFX ou a deploy key;
`scripts/fiscal/fiscal-proof-plan.test.ts` falha se um workflow passar a
mencioná-los. O deployment deve ser `dev`, exclusivo da prova, com referência
`dev/issue-50-fiscal-proof` ou essa referência com um sufixo da rodada;
produção, validação persistente e desenvolvimento pessoal são recusados pelo
nome. Todo comando falha com um código fixo em JSON, sem payload remoto, e
saída não zero.

**Plano e checkout.** O `plan.json` não tem valores padrão, e campo ausente
ou inválido falha antes de qualquer rede. `publish`, `provision` e `step`
recusam HEAD diferente do SHA aprovado ou árvore suja, exigem autorização
vigente e usam um lock na pasta privada. `publish` grava no alvo o perfil de
validação (fiscal desligado, transporte desligado, crons, e-mail e webhooks
desligados), publica o SHA aprovado e confere `/health` e zero crons; um alvo
já publicado mantém o ambiente fiscal da primeira publicação
(`TARGET_FISCAL_ENVIRONMENT_MISMATCH`).

**Conta e projeto.** `provision` usa uma conta operacional reservada
`@validation.invalid`, sem e-mail, e as funções autenticadas normais. Resposta
perdida em criação exige reconciliação, não uma escrita repetida; o servidor
reutiliza o projeto pela referência externa `issue-50`. A senha e o acesso da
conta usam DPAPI do usuário Windows, por Windows PowerShell 5.1; não são
argumentos do shell. A captura ativada pelo console pertence ao projeto
Console da organização ([ADR 0005](../adr/0005-console-sem-projeto.md)), que
`step` obtém por `captureProcessing:proofConsoleProject`, só pela deploy key e
só em `APP_ENV=validation`. Num alvo com `PRODUCT_ENV=production`, a política
de plano da #429 vale também na prova, e o runner não concede plano.

**Política e orçamento.** `step` configura `FISCAL_ENV` com o ambiente do plano
e `FNFE_FISCAL_PROOF`, cujo JSON fixa ambiente fiscal, deployment, SHA,
organização, projeto, empresa, CNPJ, certificado, janela e o limite de até
duas chamadas. O servidor confere a política antes da reserva e de novo antes
de abrir o cofre. A contagem usa as autorizações persistidas em
`certificateAudit`, na mesma transação da nova: falha ou timeout consome o
limite, e alterar a janela não zera o histórico do certificado. Retry HTTP,
manual e agendado usam o mesmo gate, e desligar o transporte impede a
autorização de uma action antiga. Actions Node leem o opt-in a cada execução,
pois o executor pode substituir o `process.env` entre chamadas. Na prova, a
reserva conservadora de uma hora permanece mesmo quando uma tentativa para
antes do transporte, e uma recusa do cofre pausa com `FISCAL_PROOF_DENIED`,
sem incerteza.

**Uma consulta por passo.** Depois de um lote concluído, a captura pausa, sem
agendar a próxima consulta nem mudar checkpoint ou janela, e o comando
desliga o transporte. O runner encerra a espera quando a operação entra em
reconciliação/retentativa e renova o JWT (15 minutos) antes de pausar. Em
`pause` e `stop`, desligar, pausar e (em `stop`) revogar o certificado são
tentados independentemente; cada falha tem código próprio, e o comando não
declara encerramento completo.

**PFX legado.** O transporte extrai chave e cadeia do PFX autenticado só em
memória, com o parser limitado da validação, e cria o contexto TLS nativo a
partir delas: um PFX com cifra legada funciona sem habilitar o provider
legado do OpenSSL nem reduzir a validação de host, cadeia ou TLS. Os buffers
temporários são zerados depois.

**Recibos.** Os recibos privados contêm a identidade do stream e IDs; só
`public-receipt.json`, gerado de uma lista fechada de campos e recusado com
`RECEIPT_NOT_SANITIZED` se um valor proibido aparecer, sai da pasta privada.
Um recibo sem status da fonte não comprova resposta fiscal, e uma resposta
vazia comprova só a consulta feita.

Os desfechos que a prova real não deve provocar de propósito (crash antes e
depois do bruto, lease antiga, fatias, lacuna, 656, 589, transferência durante
IO incerto, política divergente) estão cobertos com transporte controlado nos
testes de `platform/convex/`, que não são evidência fiscal.
