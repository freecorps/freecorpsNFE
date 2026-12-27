# Operação, auditoria e suporte

A interface fica em `/app/:organizationSlug/operations`. Proprietários e
administradores da organização consultam a auditoria e configuram monitores.
O servidor confirma identidade e associação ativa em cada chamada. Operadores,
desenvolvedores, viewers e chaves de integração não recebem acesso à auditoria
geral. Ações fiscais continuam nos controles autorizados dos respectivos domínios.

Os filtros da auditoria ficam na URL (`actor`, `action`, `from` e `until`, em
dias de Brasília), ao lado da referência investigada (`ref`): recarregar ou
compartilhar o link mantém período, ator e ação. Sem período na URL, ou com um
que a auditoria recusa, a tela usa um período padrão.

## Referências e conteúdo permitido

O wrapper REST gera `requestId` antes da validação e substitui qualquer valor
recebido em `X-Request-Id`. Resposta JSON e header usam a mesma referência.
Os registros HTTP contêm nome da rota do contrato, status e duração; nunca
URL completa, corpo, cookie, API key ou mensagem de exceção.

Uma chave válida vincula a ocorrência ao seu projeto. A chave é a que a
admissão resolveu: depois da rota, uma única transação grava o registro de
acesso do IP assinado e a telemetria da requisição, conferindo a chave pelo id,
sem nova busca pelo hash (#568). A telemetria só sai enquanto a chave vale:
revogada durante a chamada, ou com a organização arquivada ou em
encerramento, a chamada fica só no registro de acesso. Referências de operações
em respostas autorizadas são conferidas no banco antes da associação.

### Linha por chamada e total das leituras (#641)

Decisão do dono de 13/12/2026, registrada na
[#641](https://github.com/freecorps/freecorpsNFE/issues/641): a chamada REST
com chave ganha uma linha própria `http.<rota>` em `operationalAudit` quando
termina em erro (status >= 400), quando a resposta carrega `operationId` ou
`eventId` (as que a investigação correlaciona) e quando não é leitura (todo
método além de `GET`, para que uma alteração sem referência continue com o
seu `requestId` na trilha). Uma referência fora do escopo da chave não é
associada, mas a linha sai do mesmo jeito.

A leitura (`GET`) com sucesso e sem referência não tem linha: soma-se em
`restReadTotals`, um total por chave, rota e minuto. O escopo (organização,
projeto e ambiente) vem da chave, nunca da chamada. Cada chave, rota e minuto
se espalha por alguns documentos (`lane` sorteada), para que leituras
simultâneas da mesma chave quase nunca escrevam o mesmo
(`platform/convex/lib/restReadTotals.ts`). A soma lê e grava o documento na
transação de `recordRequest`: um conflito faz o Convex repetir a transação
inteira, então uma repetição não conta a chamada duas vezes. Uma nova
tentativa do seu sistema é outra chamada, com outro `requestId`, e conta outra
leitura.

Por isso o `requestId` de uma leitura bem-sucedida não abre nada na
investigação, e a tela diz onde ela aparece. O registro de acesso
(`accessRecords`, Marco Civil) não muda: continua por chave, IP e hora em toda
chamada admitida, sem amostragem. Quando a transação de `recordRequest` falha,
a chamada perde o total (ou a linha) e o log registra `telemetry_unavailable`;
o registro de acesso, que caiu com ela, é gravado de novo numa transação
própria (`accessRecords.recordActor`), e só falta se essa também falhar
(`access_record_unavailable`). A prova está em
`platform/convex/restTransport.test.ts` › "conflito persistente no total não
apaga o registro de acesso".

No painel, o cartão "Leituras da API" soma os totais até o início da hora
atual: parar na hora cheia mantém fora da assinatura o minuto que as leituras
estão gravando, e a tela não roda a query de novo a cada leitura da API. A
query `observability.readTotals` lê um número limitado de documentos; quando
há mais, a tela avisa que os totais são um mínimo, e os totais por minuto não
são consolidados por hora ou dia.

Upload e download privados registram status e duração sem ler o corpo na
instrumentação. A conclusão autorizada grava a referência na auditoria do
escopo do ticket. Erros sem escopo autorizado ficam somente nos logs. Falhas
de autenticação não geram auditoria persistida. Se a gravação da telemetria
falhar após um comando, a resposta do comando é preservada e o log registra
`telemetry_unavailable` com a referência.

O [limitador REST](USAGE.md#proteção-das-requisições-rest) atua antes do domínio
e da instrumentação. Recusas não geram log/recibo por chamada; um diagnóstico
`http.rateLimited` amostrado por organização conserva requestId, ator e status
429 sem corpo, URL ou segredo, e não mede o total de recusas. Transferências
por ticket auditam o escopo do ticket; um header Bearer adicional não produz
auditoria de chave. O download de um original pelo console grava
`http.documentDownload` com o artefato como alvo; o do DANFE (#402), pela REST
ou pelo console, grava `http.danfeDownload` com o documento como alvo, só
quando o PDF lido ainda é o atual.

Operações, certificados, captura, organizações, empresas, projetos, eventos e
tentativas de webhook alimentam `operationalAudit` na mesma transação da
auditoria do domínio. `operationId` identifica a execução lógica; `eventId`
identifica o evento público. Uma tentativa de webhook não cria outro evento.
Uma referência de correlação inexistente ou fora do escopo é ignorada, sem
cancelar a alteração do domínio nem vincular dados de outro cliente; se nenhum
vínculo for válido, o evento conserva auditoria sem operationId e com código
CORRELATION_INCOMPLETE, e o log contém apenas o eventId, sem a referência
inválida. Na linha `operation.<passo>`, `code` é o do próprio passo; a gravada
antes da #1335 traz o do passo anterior e não foi reescrita, então leia o passo
na ação. As auditorias anteriores à consulta unificada continuam nos módulos
de origem, sem backfill implícito.

A busca aceita requestId, operationId, eventId ou alvo, sempre dentro da
organização atual, com tetos de leitura por índice e por consulta. A consulta
de operação usada pelo suporte omite `result`; XML e documentos não são
anexados nem carregados automaticamente. Para investigar um histórico maior,
use a auditoria paginada.

### Investigação por link e leitura da trilha no console

A investigação abre pela URL `/app/:organizationSlug/operations?ref=<referência>`,
com requestId, operationId, eventId ou alvo. Outras telas podem linkar para
ela; o parâmetro é só um seletor, e a mesma query `investigate` confere o
gestor e a organização.

Ações e códigos aparecem em pt-BR pelo mapa central de
`apps/console/src/operations/operation-labels.ts`. O título de cada registro é
sempre uma frase, nunca o código, e uma ação ainda sem título aparece como
"Ação sem título no painel", com o código ao lado, sem sumir. O teste
`operation-labels.test.ts` lê as ações nas chamadas das funções que gravam a
trilha em `platform/convex`, as rotas do contrato e os eventos de webhook, e
falha quando alguma fica sem título, também a que chega por constante, função
ou tipo, ou quando não consegue ler o nome da ação. Ele lê do mesmo jeito os
códigos: os da trilha, os do estado da operação e da captura e os que um worker
devolve ou lança. Código novo sem texto falha, e o que a leitura não resolve
também, salvo as expressões listadas no teste com o motivo.

O texto do código vem da tela que já o explica (captura, emissão, webhook,
importação), sem segunda versão. Ele conta só o que o código prova, sem dizer se
a operação parou ou volta sozinha: o mesmo código pode adiar ou encerrar, e
quem sabe é o estado. As famílias com número (`SOURCE_<cStat>`, `HTTP_<status>`
e a resposta do fisco) mostram o número. Um código que nenhuma tabela conhece
aparece como "Motivo ainda sem descrição no painel", com o código ao lado.

A trilha gravada não muda: a ação, o ator e a referência aparecem crus em
"Detalhes técnicos" de cada registro, com o código do próprio passo, e o filtro
usa a ação. As linhas antigas da operação (até a #1335) e da captura (até a
#1449) guardam em `code` o motivo do passo anterior; o painel não o mostra.

Nomes vêm de `observability.names`, query de gestor que devolve só os atores,
empresas e projetos que pertencem à organização pedida. Referência de outra
organização ou inexistente fica fora da resposta, e a tela usa um rótulo
genérico. O isolamento está em `platform/convex/observability.test.ts`.

## Monitores e alertas

Cada monitor pertence a organização, projeto, empresa e ambiente, com um só
monitor por combinação e um número limitado por organização; o responsável
deve ser owner/admin ativo da mesma organização. A tela mostra e configura os
monitores do ambiente escolhido na lateral; as notificações, a investigação e a
auditoria cobrem os dois e dizem o de cada linha, salvo a notificação de monitor removido e o registro sem ambiente gravado. Editar exige o id do monitor,
e projeto, empresa e ambiente vêm dele, não do pedido: a mesma empresa pode ter
um monitor em cada ambiente com a mesma geração (#1508). Configuração usa
geração esperada para recusar edição concorrente. Monitores pausados podem ser
removidos por owner/admin, liberando a cota; a auditoria e as notificações
anteriores conservam seu prazo de retenção.

A ativação agenda uma avaliação imediata e, depois, uma por minuto. A cadeia
fica em `operationalMonitorRuns`, à parte do monitor (#571): cada avaliação
consome o `tick` com que foi agendada e agenda a seguinte com o próximo, de modo
que uma avaliação repetida ou antiga não faz nada e uma chamada sem `tick`
assume a cadeia cancelando o agendamento pendente. O monitor e seus alertas,
que o painel de Operações assina, só são regravados quando a métrica muda: as
métricas de tempo guardam em `anchor` o instante de que contam, o console conta
a partir dele com o próprio relógio, e `checkedAt` do monitor passa a ser a
última mudança; a hora da última avaliação fica no `checkedAt` da cadeia.
Assim `observability.overview` não roda de novo a cada avaliação. Pausar
cancela o próximo agendamento e apaga a cadeia. A avaliação roda numa
subtransação (`observability.evaluateMonitor`) e o próximo minuto é agendado
fora dela: uma exceção desfaz só aquela avaliação, gera uma linha
`chain_error` e a cadeia segue; uma cadeia que parou mesmo assim é armada de
novo pela varredura de recuperação (#679,
[OPERATIONS.md](OPERATIONS.md#varredura-e-alertas-de-operação)).

Reverter a #571 em produção deixa as avaliações pendentes com `tick`, que o
validador antigo recusa: cada monitor ativo para sem aviso e precisa ser salvo
de novo no console (ou pausado e reativado) depois da reversão. Revogar o
responsável, projeto ou concessão desativa o monitor, e o painel diz por quê
(#422): a avaliação grava em `stopped` o código e a hora,
`COMPANY_ARCHIVED` quando a empresa está arquivada (#1040; o próprio
arquivamento para o monitor, sem esperar a avaliação, e o código vem antes dos
outros, porque ele também retira a captura), `CAPTURE_RELEASE_WITHDRAWN` quando um
monitor de `production` parou porque a empresa ficou sem captura liberada, de
NF-e ou de NFS-e, e nunca liberou a emissão, e `ACCESS_REVOKED` nas demais
perdas de acesso. Com a emissão liberada ao menos uma vez, Produção continua
servida e a retirada da captura não para o monitor nem vira o motivo (#1244). Se
a captura foi retirada e o acesso também se perdeu, prevalece a captura: sem
Produção servida ninguém consegue religar o monitor. O monitor não
volta sozinho; salvar a configuração de novo limpa o aviso, e em `production`
isso exige uma das duas capturas liberada ou a emissão liberada ao menos uma
vez. Sem elas, só dá para pausar um monitor sem mudar responsável, aviso nem
limiar, e remover o pausado (#1040). O da empresa arquivada nem religa enquanto
ela estiver assim: o formulário trava a caixa "Monitor ativo". Crons da
plataforma continuam vazios; agendamentos explícitos de um monitor ativo são
trabalho persistido e retomam quando o backend local reinicia.

| Sinal       | Medição                                                                                                        | Responsável funcional      |
| ----------- | -------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Fila        | Maior atraso sobre a próxima tentativa de queued/retry_wait/reconciling                                        | Backend/operação           |
| Lease       | Operações running com lease vencida                                                                            | Backend/operação           |
| Cursor      | Tempo desde último sucesso, ou ativação quando ainda não houve sucesso                                         | Backend/fiscal             |
| Fonte       | Tentativas encerradas com falha na última hora, por NF-e, OpenCNPJ, emissão NFS-e, processamento XML ou outros | Backend/integrações        |
| Webhook     | Idade da entrega pendente mais antiga dos destinos ativos, inclusive failed/paused                             | Integrações/app consumidor |
| Certificado | Tempo até expiração do certificado ativo                                                                       | Administrador da empresa   |

O monitor lê o registro mais antigo pelos índices, e as contagens só até o
limiar mais um; por isso o limiar de quantidade tem teto, para que a contagem
limitada baste para decidir a abertura. Contagens truncadas aparecem como
limite inferior. Observação incompleta ou ausente não comprova recuperação.
As fontes vêm de uma lista só, `OPERATION_SOURCES` em
`platform/convex/lib/operationSources.ts`, que valida a gravação em
`operationalFailures` e define as fontes lidas. Esperas antes do envio (janela
da fonte, teto por hora, parada geral) não são falhas da fonte
([CAPTURE.md](CAPTURE.md#coordenação-e-recuperação)).

Em `production` de empresa com captura de NF-e liberada, o cursor é avaliado
com pelo menos o intervalo mínimo da liberação mais uma hora: no fim da fila a
captura espera esse intervalo entre dois sucessos, e a hora a mais é a mesma
folga do limiar padrão sobre o intervalo padrão, o bastante para o agendamento
e uma janela perdida antes do alerta. Um 999 da Receita (#195) espera o
intervalo inteiro antes de repetir a consulta, então numa empresa com
intervalo longo o cursor alerta já no primeiro 999: é o aviso de que a captura
está sem resposta, mesmo com ela ainda tentando. Um limiar configurado maior
continua valendo; o alerta registra o limiar efetivo.

Alertas conservam uma ocorrência atual por monitor/sinal e registram mudanças
de estado na auditoria. A preferência controla notificações no painel; não há
envio automático de e-mail ao cliente. Os alertas da Freecorps sobre a captura
no site são outro canal, com e-mail operacional próprio
([supervisão](CAPTURE.md#supervisão-e-alertas-422)). O alerta continua visível
com notificações desativadas, e a reabertura tem intervalo mínimo para nova
notificação; a configuração não altera a fila fiscal.

## Runbooks

1. Fila/lease: copie a referência, abra a investigação e confira estado, código
   e incerteza. Pause pelo controle da operação. Retomada usa geração, orçamento
   e permissões existentes. Se houver efeito externo incerto, reconcilie; não
   substitua documento, número ou chave de idempotência.
2. Cursor/fonte: abra a empresa e confira captura, certificado e próxima janela.
   Pausar/retomar preserva checkpoint e cooldown. Não editar NSU nem assumir que
   ausência de resposta significa ausência de efeito no fisco.
3. Webhook: abra projeto e destino, confira código e tentativa. Corrija a
   configuração autorizada e use o reenvio existente
   ([destino fora por dias](WEBHOOKS.md#destino-fora-por-dias)). O consumidor
   deduplica pelo evento; uma nova tentativa não promete entrega exatamente uma
   vez.
4. Certificado: abra a empresa, envie versão sintética no ensaio ou a versão
   autorizada no ambiente próprio, aguarde validação e confira versão ativa.
   Não compartilhar PFX, senha ou XML para identificar o incidente.
5. Autenticação: verificar avisos de consulta sem índice e leitura da limpeza
   `rateLimit.lastRequest`. O componente `@convex-dev/better-auth` declara
   esse índice, ao lado do índice por chave.
6. Publicação com defeito: não tem monitor próprio. Reverta pelo procedimento
   de [Reverter uma publicação](../operacao/deploy-producao.md#reverter-uma-publicação).

Após a ação, aguarde nova avaliação. O alerta só recupera com observação abaixo
do limiar. Registre responsável, referência e resultado no acompanhamento. Os
erros inesperados, o site fora do ar e o deploy vermelho têm roteiro próprio
em [monitoramento.md](../operacao/monitoramento.md).

## Retenção e revisão antes da operação pública

Os prazos conferidos no código, os responsáveis e as decisões estão em
[RETENTION.md](RETENTION.md), que distingue expiração de cache, expurgo do
banco vivo e conservação em backups. A aprovação da revisão do serviço
hospedado não é inferida de teste, merge ou publicação.

| Classe                                              | Política desta implementação                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| Rastros HTTP persistidos                            | 30 dias, somente campos permitidos; leituras com sucesso só no total por minuto |
| Recibos REST de empresas                            | Compactação em totais por projeto/ambiente/rota, conforme USAGE.md              |
| Notificações no painel                              | 30 dias                                                                         |
| Amostras de falha por fonte                         | 7 dias; janela de alerta de uma hora                                            |
| Projeção de auditoria operacional                   | 365 dias; auditorias originais preservadas                                      |
| Registros de acesso do console e da API REST        | 184 dias em `accessRecords`, conforme RETENTION.md                              |
| Logs do runtime Convex                              | Retenção do provedor ([Logs dos provedores](#logs-dos-provedores-d03))          |
| Cache cadastral                                     | Mantém expurgo e prazo definidos em REGISTRY.md                                 |
| Tentativas de operação/webhook e auditoria original | Conservadas; após o encerramento, guarda fiscal e expurgo conforme RETENTION.md |
| XML, lotes brutos, versões e identidade fiscal      | Conservados; após o encerramento, guarda fiscal e expurgo conforme RETENTION.md |
| PFX/senhas                                          | Ciclo de vida do cofre em CERTIFICATES.md; nunca copiados para telemetria       |

O primeiro registro arma a próxima expiração por organização. A limpeza usa
índices organização+expiresAt, em lotes, e continua em outra transação se
necessário; sem dados pendentes, não mantém tarefa recorrente. Esse expurgo
não altera documentos, tentativas, idempotência, cursor nem eventos da outbox.
Recibos REST são agregados e excluídos na mesma transação
([USAGE.md](USAGE.md#conferência-da-limpeza)).

## Logs dos provedores, D03

D03, aprovada em 06/10, usa a retenção nativa de cada provedor, sem criar
destino novo de exportação contínua. Cópias pontuais para diagnóstico ficam em
acesso restrito por até 30 dias, salvo incidente com exceção e data de revisão
registradas. A [decisão](RETENTION.md#proposta-operacional-de-06102026) exige
inventariar os destinos existentes. Esta seção diz o que a aplicação escreve,
onde pode chegar e o que cada destino guarda; o recibo da última conferência é
[`d03-provider-logs`](../v1.0/evidence/d03-provider-logs/2026-12-09/inventory.json)
([#129](https://github.com/freecorps/freecorpsNFE/issues/129)).

### O que a aplicação escreve

O backend escreve linhas JSON com ids internos, rota, estado e duração:
`http`, `operational` (os campos de `auditFields`), `organization.purged`,
`access_record_unavailable`, `telemetry_unavailable` e
`telemetry_correlation_incomplete`, `capture_alert` e `capture_alert_delivery`
([#422](CAPTURE.md#supervisão-e-alertas-422)), além dos avisos
`ACCESS_RECORD_UNAVAILABLE` e `ACCOUNT_EMAIL_UNAVAILABLE`. Nenhuma delas leva
corpo, headers, XML, IP, e-mail, API key ou PFX. Isso vale para o que o código
escreve; os provedores acrescentam metadados próprios, como URL, IP do cliente
e user agent nos logs de invocação do Worker, e erros não tratados do runtime
podem trazer stack.

Desde a [#665](../operacao/monitoramento.md#erro-inesperado), o backend
escreve também `platform_error`, `platform_error_delivery` e
`platform_error_unavailable`. Os erros inesperados do console, do Worker de
produção e da REST ficam na tabela `platformErrors` por até 30 dias depois da
última ocorrência, e o primeiro de cada um vai por e-mail à caixa de operação
do Ember Mail. O relato passa pelo saneamento de `platform/error-report.ts` no
navegador, no Worker e no Convex. A tabela e o e-mail são destinos novos desde
o inventário de 09/12 e entram na próxima conferência.

### Destinos conferidos

Conferência de 09/12/2026, feita pelo mantenedor nos painéis da Cloudflare,
do Convex e do Ember Mail e pelo agente na API do GitHub e no `wrangler`.
Nenhum destino guarda por mais tempo que o aprovado, e não há exportação
contínua.

| Destino                                                     | Existe e plano                                                                                                                                                                                            | Retenção e saída                                                                                                                                  | Acesso                                                                       |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Logs de funções do Convex, `prod:elated-possum-295`         | Sim; time no plano Professional                                                                                                                                                                           | Histórico curto do painel, sem prazo publicado pela Convex; o provedor apaga sozinho ([logs](https://docs.convex.dev/dashboard/deployments/logs)) | 2 membros do time, os sócios                                                 |
| Log streams e Exception Reporting do Convex                 | Nenhuma integração em Settings → Integrations (o plano permitiria)                                                                                                                                        | —                                                                                                                                                 | —                                                                            |
| Workers Logs do `freecorpsnfe-backoffice`                   | Desligado: Logs, Traces e Issues em off, sem Exports nem Logpush do Worker; conta em Workers Paid                                                                                                         | Nenhum rastro de invocação no provedor                                                                                                            | —                                                                            |
| Workers Logs do `freecorpsnfe-webhook-receiver` (#388)      | Ligado só para `console.*`, com `invocation_logs: false`, pelo `wrangler.example.json` publicado ([roteiro](../operacao/emissao-nfse.md#webhook-ao-app-consumidor)); o painel deste Worker não foi aberto | Linhas de status e código, sem cabeçalho nem corpo; sete dias no Workers Paid                                                                     | 2 Super Admin da conta                                                       |
| Logpush e Tail Workers                                      | Nenhum job na conta (0 GB exportados no mês); Logpush da zona não assinado; nenhum Tail Worker no `freecorpsnfe-backoffice`                                                                               | —                                                                                                                                                 | —                                                                            |
| Logs HTTP da zona `freecorps.com.br` (Observability → Logs) | Ativo, com a assinatura Observability da conta; zona no plano Free. Cobre `nfe.freecorps.com.br` e `api.nfe.freecorps.com.br`                                                                             | 30 dias de IP de origem, host, path, status e país; o provedor apaga ao fim do prazo                                                              | 2 Super Admin da conta                                                       |
| Worker `freecorpsnfe-privacy-mail`                          | Removido da conta (o `wrangler` responde que o Worker não existe)                                                                                                                                         | Os logs dele saíram com o Worker                                                                                                                  | —                                                                            |
| Ember Mail                                                  | Quatro caixas e histórico de envio                                                                                                                                                                        | Configuração padrão de criação, não alterada: 1.826 dias para conversas encerradas e spam ([caixas](../operacao/email.md#caixas))                 | Só o mantenedor, pelo relato dele; o substituto não lê as caixas (ver notas) |
| GitHub Actions, logs e artefatos                            | Repositório público, organização no plano Free                                                                                                                                                            | 30 dias para logs de runs e artefatos (eram 90 até 09/12); artefatos com `retention-days` de 30, 14 ou 7 nos workflows                            | Público para leitura; os dois membros da organização são admins              |
| Runners antigos                                             | VPS: limpo em 21/10/2026; repositório com 0 runners próprios. Blacksmith: nenhum workflow usa desde 09/11, app ainda instalado na organização                                                             | Sem diretório de trabalho do freecorpsNFE no VPS desde 21/10                                                                                      | —                                                                            |
| Cópias de diagnóstico                                       | Nenhuma aberta                                                                                                                                                                                            | —                                                                                                                                                 | —                                                                            |

Notas:

- **GitHub Actions.** Qualquer pessoa lê os logs de todos os workflows,
  inclusive os de publicação e backup, e qualquer conta do GitHub baixa os
  artefatos enquanto eles existem: o conteúdo fica protegido só pela
  sanitização da saída e dos recibos e pelo mascaramento de segredos do
  GitHub. A política publicada diz 30 dias desde 19/10/2026, mas este
  repositório guardou 90 dias até 09/12; o recibo registra a divergência como
  exceção, e corrigir o texto ou avisar é decisão do responsável.
- **Ember Mail.** O acesso veio do relato do mantenedor e diverge do
  [e-mail](../operacao/email.md#caixas) e de
  [D02](RETENTION.md#canal-de-atendimento-d02), que dão aos dois admins do
  serviço a leitura de todas as caixas. Acesso menor não excede o aprovado,
  mas deixa D02 sem substituto na caixa.
- **Exceções do recibo.** Ficam no recibo, com data de revisão, os pontos não
  vistos no provedor (o painel do `freecorpsnfe-webhook-receiver`, o VPS e os
  membros das caixas do Ember Mail) e a divergência do Actions.

O backup externo de D04 e a exportação de clientes têm retenção própria em
[Backup externo](../operacao/backup.md) e [Exportação](EXPORTS.md); não são logs.

### Como conferir e registrar

1. Conferir o alvo pelo [plano de publicação](../../deploy/platform-release.json)
   e por [deploy-producao.md](../operacao/deploy-producao.md). Só leitura: não habilitar, desabilitar nem
   alterar destinos durante o inventário.
2. Para cada linha de [Destinos conferidos](#destinos-conferidos), anotar se o destino existe, plano, região,
   retenção efetiva, quem tem acesso e como o dado sai ao fim do prazo.
   Captura de tela só sem token, IP ou e-mail visível.
3. Destino que guarde por mais tempo que o aprovado, ou exportação contínua
   não prevista, vira decisão do responsável: desligar, reduzir ou registrar
   exceção com motivo e data de revisão. A decisão pode ser aplicada na
   mesma conferência, depois de anotado o estado encontrado; o recibo
   registra o antes, a decisão e o depois. Destino que não pôde ser visto no
   provedor também entra como exceção, com motivo e data de revisão.
4. Guardar o recibo sanitizado em
   `docs/v1.0/evidence/d03-provider-logs/<AAAA-MM-DD>/inventory.json`,
   com data, alvo e quem conferiu, e citar a conclusão em
   [Retenção](RETENTION.md). Os registros de acesso do Marco Civil ficam em
   `accessRecords` por 184 dias e não dependem desses logs. Atualize a
   entrada `d03-provider-logs` de `deploy/receipts.json`
   ([Recibos](../operacao/recibos.md#registrar-um-recibo)).
5. Repetir a conferência quando mudar plano, Worker, deployment ou destino de
   log, e antes de publicar a política de D06.

Cópias de diagnóstico: exportar só o trecho necessário, guardar em local
restrito, registrar a referência e a data de descarte no registro restrito de
[atendimento a direitos](RETENTION.md#canal-de-atendimento-d02) e apagar em até
30 dias. Um incidente que precise de mais tempo registra a exceção e a data de
revisão no mesmo lugar.
