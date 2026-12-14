# Operação, auditoria e suporte

Implementação da observabilidade, B09/F08, sobre as entregas gestão de operações, entrega de webhooks e captura NF-e.
A interface fica em `/app/:organizationSlug/operations`. Proprietários e
administradores da organização consultam a auditoria e configuram monitores.
O servidor confirma identidade e associação ativa em cada chamada. Operadores,
desenvolvedores, viewers e chaves de integração não recebem acesso à auditoria
geral. Ações fiscais continuam nos controles autorizados dos respectivos domínios.

Os filtros da auditoria ficam na URL (`actor`, `action`, `from` e `until`, em
dias de Brasília), ao lado da referência investigada (`ref`): recarregar ou
compartilhar o link mantém período, ator e ação. Sem período na URL, ou com um
que a auditoria recusa (fim antes do início, mais de 366 dias), a tela usa os
últimos 7 dias.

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
`restReadTotals`, um total por chave, rota e minuto com a contagem, a soma e o
maior valor das durações. O escopo (organização, projeto e ambiente) vem da
chave, nunca da chamada. Cada chave, rota e minuto se espalha por até oito
documentos (`lane` sorteada), para que leituras simultâneas da mesma chave
quase nunca escrevam o mesmo. O limitador da chave é um balde de 60 com
reposição contínua, então um minuto de relógio pode somar até cerca de 120
leituras de uma chave, dentro das 120 da organização. A soma lê e grava o
documento na transação de `recordRequest`: um conflito faz o Convex repetir a
transação inteira, então uma repetição não conta a chamada duas vezes, e duas
primeiras leituras do mesmo documento não criam dois. Uma nova tentativa do
seu sistema é outra chamada, com outro `requestId`, e conta outra leitura. O
total sai 30 dias depois do minuto, pela mesma limpeza da telemetria HTTP, e
com a organização no encerramento.

Por isso o `requestId` de uma leitura bem-sucedida não abre nada na
investigação, e a tela diz onde ela aparece. O registro de acesso
(`accessRecords`, Marco Civil) não muda: continua por chave, IP e hora em toda
chamada admitida, sem amostragem.

Na medição da contenção, com 50 leituras simultâneas da mesma chave no Convex
local, um documento só perdia leituras por conflito esgotado (9 em 250),
quatro perderam 1 em 750 e oito nenhuma em 1.000
([evidence/641](../v1.0/evidence/641/README.md)). Quando a transação de
`recordRequest` falha assim, ou por qualquer outro motivo, a chamada perde o
total (ou a linha) e o log registra `telemetry_unavailable`; o registro de
acesso, que caiu com ela, é gravado de novo numa transação própria
(`accessRecords.recordActor`), e só falta se essa também falhar
(`access_record_unavailable`). A prova está em
`platform/convex/restTransport.test.ts` › "conflito persistente no total não
apaga o registro de acesso".

No painel, o cartão "Leituras da API" da tela de Operações soma os totais por
chave e rota no período do filtro da auditoria, até o início da hora atual
(os filtros de ator e ação não se aplicam), com chamadas, duração média e o
último minuto. Um período que começa na hora atual ainda não tem hora fechada
para somar, e o cartão diz isso. Parar na hora cheia mantém fora da assinatura o minuto que as
leituras estão gravando: a tela não roda a query de novo a cada leitura da
API. A query `observability.readTotals`, de gestor, lê até 1.000 documentos
mais recentes do período dentro da organização pedida, cada um de uma chave,
rota, minuto e faixa; quando há mais, a tela avisa que os totais são um
mínimo. Com o período padrão de 7 dias, uma integração que lê toda hora passa
desse teto: uma rota lida a cada minuto cobre cerca das últimas 17 horas. Os
totais por minuto não são consolidados por hora ou dia; para ver a soma
completa, diminua o período. Upload e download privados registram status e duração sem ler o corpo na
instrumentação. A conclusão autorizada grava a referência na auditoria do
escopo do ticket. Erros sem escopo autorizado ficam somente nos logs. Falhas
de autenticação não geram auditoria persistida. Chaves inválidas identificadas
na admissão REST recebem 401 antes da instrumentação por chamada.
Se a gravação da telemetria falhar após um comando, a resposta do comando é
preservada e o log registra `telemetry_unavailable` com a referência.

O [limitador REST](USAGE.md#proteção-das-requisições-rest) atua antes do domínio
e da instrumentação. Recusas não geram log/recibo por chamada. Um diagnóstico
`http.rateLimited` por organização por minuto, no máximo, conserva requestId,
ator e status 429 sem corpo, URL ou segredo. A amostragem não mede o total de
recusas. Transferências por ticket auditam o escopo do ticket; um header Bearer
adicional não produz auditoria de chave. O download de um original pelo
console grava `http.documentDownload` com o artefato como alvo; o do DANFE
(#402), pela REST ou pelo console, grava `http.danfeDownload` com o documento
como alvo e a chave (`key:<id>`) ou o membro como ator, só quando o PDF lido
ainda é o atual.

Operações, certificados, captura, organizações, empresas, projetos, eventos e
tentativas de webhook alimentam `operationalAudit` na mesma transação da
auditoria do domínio. `operationId` identifica a execução lógica; `eventId`
identifica o evento público. Uma tentativa de webhook não cria outro evento.
A correlação opcional da outbox confere até 20 operações. Uma referência
inexistente ou fora do escopo é ignorada, sem cancelar a alteração do domínio
nem vincular dados de outro cliente. Se nenhum vínculo for válido, o evento
conserva auditoria sem operationId e com código CORRELATION_INCOMPLETE. O log
de diagnóstico contém apenas o eventId, sem a referência inválida.
As auditorias anteriores continuam armazenadas nos módulos de origem. A
consulta unificada começa nesta versão; não há backfill implícito.

A busca aceita requestId, operationId, eventId ou alvo, sempre dentro da
organização atual. Cada índice retorna no máximo 25 ou 50 registros; a resposta
consolidada limita-se a 100. A auditoria aceita ator, ação e intervalo de até
366 dias, com páginas de até 50, teto de 100 linhas lidas e 1 MiB por consulta.
Referências são copiadas por ação explícita. A consulta de operação usada
pelo suporte omite `result`; XML e documentos não são anexados nem carregados
automaticamente. Para investigar um histórico maior, use a auditoria paginada.

### Investigação por link e leitura da trilha no console

A investigação abre pela URL `/app/:organizationSlug/operations?ref=<referência>`,
com requestId, operationId, eventId ou alvo. Outras telas podem linkar para
ela; o parâmetro é só um seletor, e a mesma query `investigate` confere o
gestor e a organização. Buscar pelo formulário grava o `ref` na URL, e
"Limpar investigação" o remove. Cada registro da trilha, alerta e resultado
tem "Investigar esta referência".

Ações e códigos aparecem em pt-BR pelo mapa central de
`apps/console/src/operations/operation-labels.ts`. O título de cada registro é
sempre uma frase, nunca o código: as chamadas REST (`http.<rota>`) dizem o que
o seu sistema fez ("Importação confirmada pelo seu sistema"), e uma ação ainda
sem título aparece como "Ação sem título no painel", com o código ao lado, sem
sumir. O teste `operation-labels.test.ts` lê as ações nas chamadas das funções
que gravam a trilha em `platform/convex`, as rotas do contrato e os eventos de
webhook, e falha quando alguma fica sem título; sufixos que chegam por
constante ficam numa lista no próprio teste. A trilha gravada não muda: o
código bruto, o ator e a referência continuam em "Detalhes técnicos" de cada
registro e no filtro por ação.

Registros iguais seguidos da mesma operação ou alvo (mesma ação, ator, código e status) aparecem agrupados, com a
contagem e o intervalo; eventos de outras operações no meio não separam o
grupo, e uma etapa diferente da mesma operação separa.

Nomes vêm de `observability.names`, query de gestor que recebe até 100
atores, empresas e projetos e devolve só os que pertencem à organização
pedida: membro (`membership:`, `member:`, id puro), usuário (`user:`, pela
associação na organização) e chave (`key:`). Referência de outra organização
ou inexistente fica fora da resposta, e a tela usa um rótulo genérico ("Membro
da organização", "Chave de API", "Sistema (automático)"). O isolamento está
em `platform/convex/observability.test.ts`. Monitores mostram empresa, projeto
e responsável pelo nome; os ids ficam em "Referências para suporte".

## Monitores e alertas

Cada monitor pertence a organização, projeto, empresa e ambiente. Até 20
escopos por organização; responsável deve ser owner/admin ativo da mesma
organização. Configuração usa geração esperada para recusar edição concorrente.
Monitores pausados podem ser removidos por owner/admin, liberando a cota;
a auditoria e as notificações anteriores conservam seu prazo de retenção.
Somente um monitor existe para a mesma combinação de projeto/empresa/ambiente.

A ativação agenda uma avaliação imediata e, depois, uma por minuto. A cadeia
fica em `operationalMonitorRuns`, à parte do monitor (#571): cada avaliação
consome o `tick` com que foi agendada e agenda a seguinte com o próximo, de modo
que uma avaliação repetida ou antiga não faz nada e uma chamada sem `tick` (as
agendadas antes da #571, ou à mão) assume a cadeia cancelando o agendamento
pendente. O monitor e seus alertas, que o painel de Operações assina, só são
regravados quando a métrica muda: as métricas de tempo (fila, cursor, webhook e
certificado) guardam em `anchor` o instante de que contam, o console conta a
partir dele com o próprio relógio, e `checkedAt` do monitor passa a ser a última
mudança; a hora da última avaliação fica no `checkedAt` da cadeia. Com 20
monitores e métricas estáveis, `observability.overview` deixa de rodar de novo a
cada avaliação (benchmark `consoleSubscriptions`). Pausar cancela o próximo
agendamento e apaga a cadeia. A avaliação roda numa subtransação
(`observability.evaluateMonitor`) e o próximo minuto é agendado fora dela: uma
exceção desfaz só aquela avaliação, gera uma linha `chain_error` e a cadeia
segue; uma cadeia que parou mesmo assim é armada de novo pela varredura de
recuperação (#679, [OPERATIONS.md](OPERATIONS.md#varredura-e-alertas-de-operação)).

Sem `checkedAt` regravado a cada minuto, o painel não mostra que a cadeia está
viva: mostra a última mudança nas métricas e conta as idades a partir da
âncora. Reverter a #571 em produção deixa as avaliações pendentes com `tick`,
que o validador antigo recusa: cada monitor ativo para sem aviso e precisa ser
salvo de novo no console (ou pausado e reativado) depois da reversão. Revogar o responsável, projeto ou concessão desativa o
monitor, e o painel diz por quê (#422): a avaliação grava em `stopped` o
código e a hora, `CAPTURE_RELEASE_WITHDRAWN` quando um monitor de `production`
parou porque a captura fiscal da empresa foi retirada (no console, pela
emergência ou pelo corte `FNFE_CAPTURE_FISCAL`) e `ACCESS_REVOKED` nas demais
perdas de acesso. O monitor não volta sozinho; salvar a configuração de novo
limpa o aviso, e em `production` isso exige a captura liberada outra vez.
Crons da plataforma continuam vazios; agendamentos explícitos de um
monitor ativo são trabalho persistido e retomam quando o backend local reinicia.

| Sinal       | Medição                                                                                                        | Limiar inicial | Responsável funcional      |
| ----------- | -------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------- |
| Fila        | Maior atraso sobre a próxima tentativa de queued/retry_wait/reconciling                                        | 5 minutos      | Backend/operação           |
| Lease       | Operações running com lease vencida                                                                            | 1              | Backend/operação           |
| Cursor      | Tempo desde último sucesso, ou ativação quando ainda não houve sucesso                                         | 120 minutos    | Backend/fiscal             |
| Fonte       | Tentativas encerradas com falha na última hora, por NF-e, OpenCNPJ, emissão NFS-e, processamento XML ou outros | 3 por fonte    | Backend/integrações        |
| Webhook     | Idade da entrega pendente mais antiga dos destinos ativos, inclusive failed/paused                             | 15 minutos     | Integrações/app consumidor |
| Certificado | Tempo até expiração do certificado ativo                                                                       | 30 dias        | Administrador da empresa   |

O monitor lê o registro mais antigo pelos índices, até limiar mais um para
leases e falhas por fonte, com teto de 101, e o limite existente de destinos
de webhook. As fontes vêm de uma lista só, `OPERATION_SOURCES` em
`platform/convex/lib/operationSources.ts`, que valida a gravação em
`operationalFailures` e define as fontes lidas. Nos limiares iniciais são até
2 leases e 4 falhas por fonte. Contagens truncadas aparecem como limite
inferior. Observação incompleta ou ausente não comprova recuperação.
Cursor sem captura e certificado sem versão ativa aparecem como sem medição.
Esperas antes do envio (janela da fonte, teto por hora, parada geral) não são
falhas da fonte ([CAPTURE.md](CAPTURE.md#coordenação-e-recuperação)).
Em `production` de empresa com captura fiscal liberada, o cursor é avaliado
com pelo menos o intervalo mínimo da liberação (1 a 24 h) mais uma hora: no
fim da fila a captura espera esse intervalo entre dois sucessos, e a hora a
mais é a mesma folga que os 120 minutos dão sobre o intervalo padrão de uma
hora, o bastante para o agendamento e uma janela perdida (108/109 ou o teto
por hora) antes do alerta. Um 999 da Receita (#195) espera o intervalo
inteiro antes de repetir a consulta, então numa empresa com intervalo de 2 h
ou mais o cursor alerta já no primeiro 999: é o aviso de que a captura está
sem resposta, mesmo com ela ainda tentando. Um limiar configurado maior
continua valendo; o alerta registra o limiar efetivo.
O limiar de quantidade não pode superar 100, para que a contagem limitada seja
suficiente para decidir abertura. Tempo e certificado usam milissegundos no
backend; o formulário apresenta minutos/dias.

Alertas conservam uma ocorrência atual por monitor/sinal e registram mudanças
de estado na auditoria. A preferência controla notificações no painel. O canal
desta entrega é o produto; não há envio automático de e-mail ao cliente. Os
alertas da Freecorps sobre a captura no site são outro canal, com e-mail
operacional próprio ([supervisão](CAPTURE.md#supervisão-e-alertas-422)). O alerta continua
visível com notificações desativadas. A reabertura tem intervalo mínimo de uma
hora para nova notificação; a configuração não altera a fila fiscal.

## Runbooks

1. Fila/lease: copie a referência, abra a investigação e confira estado, código
   e incerteza. Pause pelo controle da operação. Retomada usa geração, orçamento
   e permissões existentes. Se houver efeito externo incerto, reconcilie; não
   substitua documento, número ou chave de idempotência.
2. Cursor/fonte: abra a empresa e confira captura, certificado e próxima janela.
   Pausar/retomar preserva checkpoint e cooldown. Não editar NSU nem assumir que
   ausência de resposta significa ausência de efeito no fisco.
3. Webhook: abra projeto e destino, confira código e tentativa. Corrija a
   configuração autorizada e use o reenvio existente. O consumidor deduplica
   pelo evento; uma nova tentativa não promete entrega exatamente uma vez.
4. Certificado: abra a empresa, envie versão sintética no ensaio ou a versão
   autorizada no ambiente próprio, aguarde validação e confira versão ativa.
   Não compartilhar PFX, senha ou XML para identificar o incidente.
5. Autenticação: verificar avisos de consulta sem índice e leitura da limpeza
   `rateLimit.lastRequest`. O componente `@convex-dev/better-auth` declara
   esse índice (0.13.1 no lockfile), ao lado do índice por chave.
6. Publicação com defeito: não tem monitor próprio. Reverta pelo procedimento
   de [Reverter uma publicação](../operacao/deploy-producao.md#reverter-uma-publicação):
   o revert entra por PR, mantém o schema do Convex que a produção já usa e
   não desfaz dados gravados nem efeitos externos.

Após a ação, aguarde nova avaliação. O alerta só recupera com observação abaixo
do limiar. Registre responsável, referência e resultado no acompanhamento.
O ensaio local, comandos, massa e limites estão em evidence/80.
O ensaio hospedado conjunto cobre 20 monitores,
deduplicação, controle de operação incerta e recuperação dos seis sinais após
reparo simulado. Não comprova transporte fiscal, rotação real de PFX ou entrega
de webhook. O orçamento proposto é US$ 20/mês por organização com 20 monitores
nos limiares iniciais, antes de franquias, para chamadas e IO das avaliações.
Limiar 100 conserva a leitura anterior; reservar até US$ 80/mês nesse cenário.
Reavaliar ao mudar frequência, volume de destinos ou preços do provedor.

A rodada de 05/10, no SHA `4192e63`,
repetiu os oito cenários operacionais e a capacidade de 20 monitores. Na janela
completa, 27 avaliações terminaram sem erro, com p95 de execução de 236 ms;
o monitor mais antigo tinha sido conferido havia 18,3 segundos, dentro da meta
de 90 segundos. O custo marginal projetado foi US$ 14,88/mês para chamadas e
IO das avaliações, abaixo do orçamento de US$ 20. A rodada leu quatro fontes;
desde a #111 o monitor lê cinco, uma consulta de índice a mais por avaliação,
ainda não medida no hospedado. A rodada também ensaiou pausa
de cursor com preservação de checkpoint/cooldown, recusa de retomada com
certificado apenas de metadados e retry idempotente de webhook com transporte
desativado. Recuperação de fonte e certificado permaneceu simulada.

O aceite técnico consolidado em 06/10
considera esses ensaios atendidos. Os prazos operacionais foram aprovados em
06/10, com o mantenedor responsável por operação e fiscal/privacidade.
O próximo trabalho da #80 é implementar e comprovar as decisões. Os ensaios
de monitores e expurgo no banco ativo permanecem aceitos. O expurgo após
restauração exige a prova específica descrita no
[registro de retenção aprovado para implementação](RETENTION.md#proposta-operacional-de-06102026).

## Retenção e revisão antes da operação pública

A [revisão da política pública](RETENTION.md) reúne os prazos conferidos no
código, os responsáveis e as decisões que faltam para o aceite. Distingue
expiração de cache, expurgo do banco vivo e conservação em backups.

Estes são prazos técnicos do ambiente de validação, não uma declaração de
prazo legal de guarda fiscal. A revisão do serviço hospedado cabe ao mantenedor,
operação e responsável fiscal/privacidade, acompanhada na avaliação de prontidão antes do piloto
público. Deve cobrir finalidade, contratos, jurisdição, atendimento a direitos,
backup, restauração e custódia de certificados. Aprovação dessa revisão
não é inferida de teste, merge ou publicação.

O inventário por classe, os responsáveis e as evidências ainda necessárias
estão em [RETENTION.md](RETENTION.md). Inclui os metadados de limitação de
requisições, que não têm TTL e cujo reset altera o saldo disponível.

| Classe                                              | Política desta implementação                                                           |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Rastros HTTP persistidos                            | 30 dias, somente campos permitidos; leituras com sucesso só no total por minuto (#641) |
| Recibos REST de empresas                            | 30 dias completos; compactação em totais por projeto/ambiente/rota, conforme USAGE.md  |
| Notificações no painel                              | 30 dias                                                                                |
| Amostras de falha por fonte                         | 7 dias; janela de alerta de uma hora                                                   |
| Projeção de auditoria operacional                   | 365 dias; auditorias originais preservadas                                             |
| Registros de acesso do console e da API REST        | 184 dias em `accessRecords`, conforme RETENTION.md                                     |
| Logs do runtime Convex                              | Retenção do provedor; revisar configuração e eventual exportação antes do público      |
| Cache cadastral                                     | Mantém expurgo e prazo definidos em REGISTRY.md                                        |
| Tentativas de operação/webhook e auditoria original | Conservadas; após o encerramento, guarda fiscal e expurgo conforme RETENTION.md        |
| XML, lotes brutos, versões e identidade fiscal      | Conservados; após o encerramento, guarda fiscal e expurgo conforme RETENTION.md        |
| PFX/senhas                                          | Ciclo de vida do cofre em CERTIFICATES.md; nunca copiados para telemetria              |

O primeiro registro arma a próxima expiração por organização. A limpeza usa
índices organização+expiresAt, remove até 50 itens por classe e continua em outra
transação se necessário. Sem dados pendentes, não mantém tarefa recorrente.
Esse expurgo não altera documentos, tentativas, idempotência, cursor nem eventos
da outbox. Recibos REST usam o índice organização+dia+partição, em lotes de 50,
com agregação e exclusão na mesma transação. O backfill de agendamentos para
registros antigos está em [USAGE.md](USAGE.md#ativação-para-os-recibos-existentes).

## Logs dos provedores, D03

D03, aprovada em 06/10, usa a retenção nativa de cada provedor no piloto, sem
criar destino novo de exportação contínua. Cópias pontuais para diagnóstico
ficam em acesso restrito por até 30 dias, salvo incidente com exceção e data
de revisão registradas. A [decisão](RETENTION.md#proposta-operacional-de-06102026)
exige inventariar os destinos já existentes antes de vigorar. Esta seção diz o
que a aplicação escreve, onde pode chegar e o que cada destino guarda. O
inventário foi conferido em 09/12/2026
([#129](https://github.com/freecorps/freecorpsNFE/issues/129); recibo em
[`d03-provider-logs`](../v1.0/evidence/d03-provider-logs/2026-12-09/inventory.json)).
A conferência de 18 e 19/10, resumida em
[Retenção](RETENTION.md#proposta-operacional-de-06102026), foi feita no
repositório hoje arquivado e não tem recibo neste.

### O que a aplicação escreve

O backend escreve linhas JSON com ids internos, rota, estado e duração:
`http`, `operational` (os campos de `auditFields`), `organization.purged`,
`access_record_unavailable`, `telemetry_unavailable` e
`telemetry_correlation_incomplete`, `capture_alert` e `capture_alert_delivery`
(alertas da captura no site e o envio do e-mail deles,
[#422](CAPTURE.md#supervisão-e-alertas-422)), além dos avisos
`ACCESS_RECORD_UNAVAILABLE` e `ACCOUNT_EMAIL_UNAVAILABLE`. Nenhuma delas leva corpo, headers, XML, IP,
e-mail, API key ou PFX. Isso vale para o que o código escreve; os provedores
acrescentam metadados próprios, como URL, IP do cliente e user agent nos logs
de invocação do Worker, e erros não tratados do runtime podem trazer stack.

Desde a [#665](../operacao/monitoramento.md#erro-inesperado), o backend
escreve também `platform_error` (origem, tipo, lugar e o começo do
fingerprint), `platform_error_delivery` e `platform_error_unavailable`. Os
erros inesperados do console, do Worker de produção e da REST ficam na tabela
`platformErrors` por até 30 dias depois da última ocorrência, e o primeiro de
cada um vai por e-mail aos endereços de `FNFE_CAPTURE_ALERT_EMAIL`, a caixa
de operação do Ember Mail, que guarda pela configuração dela (tabela abaixo).
O relato passa pelo saneamento de `platform/error-report.ts` no navegador, no
Worker e no Convex: rota-modelo, tipo, quadro do bundle, revisão e a
mensagem só quando é uma frase conhecida do motor JavaScript sobre um nome do
código, sem dígitos. A tabela e o e-mail são destinos novos desde
o inventário de 09/12 e entram na próxima conferência.

### Destinos conferidos

Conferência de 09/12/2026, com a `main` em `3c6593a`, feita pelo mantenedor
nos painéis da Cloudflare, do Convex e do Ember Mail e pelo agente na API do
GitHub e no `wrangler`. Durante o inventário só a retenção do Actions mudou,
por decisão do responsável (passo 3 do roteiro). Nenhum destino guarda por
mais tempo que o aprovado, e não há exportação contínua.

| Destino                                                     | Existe e plano                                                                                                                                                                                                   | Retenção e saída                                                                                                                                  | Acesso                                                                       |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Logs de funções do Convex, `prod:elated-possum-295`         | Sim; time no plano Professional                                                                                                                                                                                  | Histórico curto do painel, sem prazo publicado pela Convex; o provedor apaga sozinho ([logs](https://docs.convex.dev/dashboard/deployments/logs)) | 2 membros do time, os sócios                                                 |
| Log streams e Exception Reporting do Convex                 | Nenhuma integração em Settings → Integrations (o plano permitiria)                                                                                                                                               | —                                                                                                                                                 | —                                                                            |
| Workers Logs do `freecorpsnfe-backoffice`                   | Desligado: Logs, Traces e Issues em off, sem Exports nem Logpush do Worker; conta em Workers Paid                                                                                                                | Nenhum rastro de invocação no provedor                                                                                                            | —                                                                            |
| Workers Logs do `freecorpsnfe-webhook-receiver` (#388)      | Ligado só para `console.*`, com `invocation_logs: false`, pelo `wrangler.example.json` publicado ([roteiro](../operacao/emissao-nfse.md#webhook-ao-app-consumidor)); o painel deste Worker não foi aberto        | Linhas de status e código, sem cabeçalho nem corpo; sete dias no Workers Paid                                                                     | 2 Super Admin da conta                                                       |
| Logpush e Tail Workers                                      | Nenhum job na conta (0 GB exportados no mês); Logpush da zona não assinado; nenhum Tail Worker no `freecorpsnfe-backoffice`                                                                                      | —                                                                                                                                                 | —                                                                            |
| Logs HTTP da zona `freecorps.com.br` (Observability → Logs) | Ativo, com a assinatura Observability da conta; zona no plano Free. Cobre `nfe.freecorps.com.br` e `api.nfe.freecorps.com.br`                                                                                    | 30 dias de IP de origem, host, path, status e país; o provedor apaga ao fim do prazo                                                              | 2 Super Admin da conta                                                       |
| Worker `freecorpsnfe-privacy-mail`                          | Removido da conta (o `wrangler` responde que o Worker não existe)                                                                                                                                                | Os logs dele saíram com o Worker                                                                                                                  | —                                                                            |
| Ember Mail                                                  | Quatro caixas e histórico de envio                                                                                                                                                                               | Configuração padrão de criação, não alterada: 1.826 dias para conversas encerradas e spam ([caixas](../operacao/email.md#caixas))                 | Só o mantenedor, pelo relato dele; o substituto não lê as caixas (ver notas) |
| GitHub Actions, logs e artefatos                            | Repositório público, organização no plano Free                                                                                                                                                                   | 30 dias para logs de runs e artefatos (eram 90 até 09/12); artefatos com `retention-days` de 30, 14 ou 7 nos workflows                            | Público para leitura; os dois membros da organização são admins              |
| Runners antigos                                             | VPS: limpo em 21/10/2026 ([ci.md](../desenvolvimento/ci.md#infraestrutura-anterior-no-vps)); repositório com 0 runners próprios. Blacksmith: nenhum workflow usa desde 09/11, app ainda instalado na organização | Sem diretório de trabalho do freecorpsNFE no VPS desde 21/10                                                                                      | —                                                                            |
| Cópias de diagnóstico                                       | Nenhuma aberta                                                                                                                                                                                                   | —                                                                                                                                                 | —                                                                            |

Notas:

- **GitHub Actions.** Conferido pela API
  (`GET /repos/freecorps/freecorpsNFE/actions/permissions/artifact-and-log-retention`)
  e pelos workflows versionados. A retenção caiu de 90 para 30 dias em
  09/12/2026, como no repositório arquivado: logs públicos não precisam durar
  mais que o ciclo de revisão. A mudança vale para os runs novos; pela
  documentação do GitHub, logs e artefatos já gravados mantêm o prazo de 90
  dias e saem até 09/03/2027. O GitHub apaga logs e artefatos ao fim do
  prazo, e um admin pode apagar um run antes. Qualquer pessoa lê os logs de
  todos os workflows, inclusive os de publicação e backup, e qualquer conta do
  GitHub baixa os artefatos enquanto eles existem. O conteúdo fica protegido
  só pela sanitização da saída e dos recibos e pelo mascaramento de segredos
  do GitHub. A política publicada (versões de 01/11 e 09/11, seção 5) diz 30
  dias desde 19/10/2026, com os logs anteriores saindo até 17/01/2027. A
  redução de 19/10 foi no repositório arquivado; este guardou 90 dias até
  09/12 ([conferência de 08/12](https://github.com/freecorps/freecorpsNFE/pull/377)).
  O texto publicado não muda aqui: corrigi-lo ou avisar é decisão do
  responsável, e o recibo registra a divergência como exceção.
- **VPS.** A conferência de 09/12 não teve acesso ao host. Vale o registro da
  limpeza de 21/10, quando o container, o volume, `_work/`, `_diag/` e a
  configuração do agente do freecorpsNFE foram apagados. Os runners de outros
  projetos no mesmo host não são destino deste repositório.
- **Convex.** O painel mostra só o histórico recente e não é visão completa;
  sem log stream, nada sai do provedor.
- **Ember Mail.** O acesso veio do relato do mantenedor, sem
  `GET /inbox/members`. Diverge do [e-mail](../operacao/email.md#caixas) e de
  [D02](RETENTION.md#canal-de-atendimento-d02), que dão aos dois admins do
  serviço, o responsável e o substituto, a leitura de todas as caixas. Acesso
  menor não excede o aprovado, mas deixa D02 sem substituto na caixa.
- **Exceções do recibo.** Ficam no recibo, com revisão até 09/01/2027, três
  pontos não vistos no provedor nesta conferência: o painel do
  `freecorpsnfe-webhook-receiver` (a configuração e o prazo de sete dias vêm
  do `wrangler.example.json` publicado e da documentação), o VPS (vale a
  limpeza de 21/10) e os membros das caixas do Ember Mail. A quarta exceção é
  a divergência entre o prazo do Actions e a política publicada.
- **Mudança durante o inventário.** O responsável decidiu reduzir a
  retenção do Actions em 09/12/2026, na própria conferência, depois de ver o
  prazo de 90 dias, como prevê o passo 3. A mudança foi aplicada pela API e
  relida (`{"days":30}`); é a única alteração, e o recibo a registra em
  `changes`.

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
