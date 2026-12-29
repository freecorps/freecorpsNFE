# Retenção e expurgo

Prazos de guarda e expurgo de cada classe de dados da plataforma e as
decisões que os fixaram. O texto oferecido aos clientes está na
[política de privacidade](../v1.0/PRIVACY-DRAFT.md); os prazos daqui são
decisões de operação, não parecer jurídico nem prazo legal de guarda fiscal.

- **Organização ativa.** Nada fiscal é apagado. A
  [ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md) guarda as
  notas em duas camadas: quente no banco por 3 meses no Sandbox (antigo
  Gratuito) e 12 meses nos planos pagos, e fria depois, até completar no
  mínimo cinco anos, com o conteúdo derivado do XML em blobs imutáveis
  conferidos por hash. Até cada fase dela ser publicada, organizações abertas
  conservam todos os registros quentes.
  [Arquivar uma empresa](COMPANIES.md#arquivar-e-reativar) não muda prazo nem
  lugar de guarda.
- **Encerramento pedido desde 08/01/2027.** Os documentos fiscais saem ao fim
  da janela de exportação, sem guarda
  ([ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md),
  [encerramento sem guarda](#encerramento-sem-guarda-adr-0014)).
- **Encerramento pedido antes.** Segue a
  [guarda D01](#guarda-após-o-encerramento-d01) até o
  [expurgo dos encerrados sob D01](#expurgo-dos-encerrados-sob-d01).
- **Custódia fria de organização aberta**
  ([ADR 0009](../adr/0009-custodia-fria-de-organizacoes-abertas.md)): não
  recebe organização nova desde a ADR 0014; o que resta está no
  [arquivo econômico](../operacao/arquivo-economico.md).

## Inventário conferido no código

| Classe e finalidade                                                                       | Prazo e destino implementados                                                                                                                                                                                                                                                                                                                                                                           | Fonte                                                                                                        |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Auditoria HTTP, diagnóstico de requisições                                                | 30 dias desde a gravação, com remoção por organização. Apenas campos permitidos; sem corpo, headers ou XML. A leitura REST com sucesso e sem referência fica só no total por chave, rota e minuto (`restReadTotals`), que sai 30 dias depois do minuto.                                                                                                                                                 | `platform/convex/lib/operationalAudit.ts`, `platform/convex/lib/restReadTotals.ts`                           |
| Projeção operacional, investigação e suporte                                              | 365 dias desde a gravação. A remoção da projeção não apaga a auditoria original do domínio.                                                                                                                                                                                                                                                                                                             | `platform/convex/lib/operationalAudit.ts`                                                                    |
| Notificações no painel                                                                    | 30 dias desde a criação. O prazo não define o ciclo de vida do alerta atual.                                                                                                                                                                                                                                                                                                                            | `platform/convex/observability.ts`                                                                           |
| Amostras de falha por fonte                                                               | 7 dias; o monitor consulta uma janela de uma hora.                                                                                                                                                                                                                                                                                                                                                      | `platform/convex/lib/operationCore.ts`                                                                       |
| Recibos REST de consultas de empresas                                                     | Até 00:00 UTC do dia da chamada mais 31 dias. Compactação e remoção na mesma transação, preservando contagem e primeira/última data por organização, projeto, ambiente e rota.                                                                                                                                                                                                                          | `platform/convex/lib/apiUsageRetention.ts`, [consumo](USAGE.md#retenção)                                     |
| Totais REST, eventos comerciais de uso, reservas e planos                                 | Sem TTL enquanto a organização existe. Preservam reconciliação, totais e identidade comercial; não apagar chaves idempotentes para liberar cota. Após o encerramento, mesma guarda dos documentos.                                                                                                                                                                                                      | [Consumo](USAGE.md#retenção), [guarda](#guarda-implementada-d01)                                             |
| Cache cadastral CNPJ                                                                      | Validade de 24 horas para encontrado e uma hora para ausente; retenção de até 30 dias desde o resultado bem-sucedido. Erro não renova a retenção anterior. Durante uma chamada, o expurgo pode conservar só a reserva até terminar a lease.                                                                                                                                                             | `platform/convex/lib/registryValues.ts`, `platform/convex/registryStore.ts`                                  |
| Restrição de consulta CNPJ (`registryRestrictions`)                                       | Controle global, separado do cache: não expira com ele nem com uma organização. Guarda só CNPJ, estado, referência do pedido, executor, versão e data; é reaplicada antes de reabrir acesso após restore.                                                                                                                                                                                               | [Direitos sobre CNPJ](../operacao/cnpj-direitos.md)                                                          |
| Cadastro confirmado e seu histórico                                                       | Conservados com a empresa; não são apagados pelo expurgo do cache. O histórico confirmado sai por empresa mediante decisão do cliente controlador.                                                                                                                                                                                                                                                      | [Consulta cadastral](REGISTRY.md#confirmação)                                                                |
| Adesão do município ao Emissor Nacional, lida no ADN                                      | Uma linha por mundo fiscal e município, substituída a cada leitura com resposta. Parâmetro público, sem organização: não sai com o encerramento de uma organização.                                                                                                                                                                                                                                     | [Emissão](ISSUANCE.md#adesão-do-município)                                                                   |
| Alíquotas municipais da NFS-e, lidas no ADN pelo probe                                    | Uma linha por mundo fiscal, município e código de serviço, substituída a cada leitura do probe do operador. Parâmetro público, sem organização: não sai com o encerramento de uma organização.                                                                                                                                                                                                          | [Emissão](ISSUANCE.md#conferência-pelos-parâmetros-municipais)                                               |
| XML NF-e/NFS-e, lotes, versões, identidade fiscal, tentativas e auditorias originais      | Sem exclusão enquanto a organização existe. Encerramento pedido desde 08/01/2027: saem logo depois do expurgo da organização, salvo retenção legal ([sem guarda](#encerramento-sem-guarda-adr-0014)). Pedido antes: [guarda até 31/12 do quinto ano seguinte ao encerramento](#guarda-implementada-d01), salvo retenção legal, até o [expurgo dos encerrados sob D01](#expurgo-dos-encerrados-sob-d01). | [Documentos](DOCUMENTS.md), [observabilidade](OBSERVABILITY.md#retenção-e-revisão-antes-da-operação-pública) |
| Certificados e senhas                                                                     | Ciclo de vida próprio do cofre. Revogação não remove cópias em backups; versões mestras continuam necessárias enquanto houver envelopes ou backups dependentes.                                                                                                                                                                                                                                         | [Certificados](CERTIFICATES.md#chaves-auditoria-e-recuperação)                                               |
| Conversão dos anúncios (#425), medir cadastros vindos do Google Ads                       | `gclid` até o Google responder ao envio, até cerca de 55 horas de tentativas; a marca da conta, sem o `gclid`, até 90 dias depois do cadastro. Sai antes com a exclusão da conta. Só existe com `FNFE_AD_CONVERSIONS=enabled`.                                                                                                                                                                          | `platform/convex/adConversions.ts`, [Conversão dos anúncios](PUBLIC.md#conversão-dos-anúncios-425)           |
| Organização, cadastro, membros, convites, credenciais, certificados, chaves e integrações | Excluídos pelo [encerramento da organização](#encerramento-implementado-d01): 30 dias de exportação e expurgo em lotes, com prazo de 7 dias. Contas de usuário e sessões são globais e não saem com a organização; saem quando o titular [exclui a conta](RIGHTS.md#exclusão-de-conta).                                                                                                                 | `platform/convex/organizationClosure.ts`, [Organizações](ORGANIZATIONS.md#encerramento)                      |
| Dados do atendimento a direitos                                                           | Registro restrito fora do produto, conforme D02. Cinco anos a partir do encerramento do pedido.                                                                                                                                                                                                                                                                                                         | [Atendimento a direitos](RIGHTS.md)                                                                          |
| Logs de runtime, logs do Worker e destinos de exportação                                  | Retenção efetiva depende de configuração e provedor; não é o TTL de `operationalAudit`. Conferida por destino em D03.                                                                                                                                                                                                                                                                                   | [Logs dos provedores](OBSERVABILITY.md#logs-dos-provedores-d03)                                              |
| Backups e exportações administrativas                                                     | Cópia externa cifrada a cada 12 horas, retida por 14 dias em R2. Expurgo do banco vivo não apaga snapshots anteriores. As cópias têm NF-e reais da captura no site.                                                                                                                                                                                                                                     | [Backup externo](../operacao/backup.md), [Restauração](../operacao/restauracao.md)                           |

O expurgo da telemetria usa lotes pequenos por classe e continua pelo
scheduler. Prazo vencido torna o registro elegível; uma falha ou atraso do
scheduler pode adiar sua remoção. A política pública distingue esse prazo de
uma garantia de apagamento instantâneo de todas as cópias.

## Metadados de limitação de requisições

O componente `@freecorps/convex-rate-limiter` guarda, na instância
`rateLimiter`, o layout de cada orçamento (`partitions`) e o saldo dividido em
partições (`rateLimits`). Esses registros controlam concorrência e cotas
técnicas; não contêm corpo de requisição, XML, dado fiscal nem segredo da API
key. A chave do orçamento pode vinculá-lo a um ator ou organização: sem corpo
nem segredo, os identificadores ainda não são anônimos.

Não há TTL nem expurgo agendado para essa classe. `resetRateLimit` remove as
linhas do orçamento e seu layout: é reinicialização do limite, não política de
retenção. Apagar só o layout ou parte do saldo pode invalidar o orçamento, e
resetar um orçamento ativo pode devolver capacidade antes do prazo. A remoção
preserva a aplicação das cotas e não substitui o tratamento dos eventos
comerciais idempotentes em `usageEvents`.

## Limites desta política

- Os TTLs de engenharia não demonstram por si só o atendimento à
  [LGPD, arts. 15, 16 e 18](https://planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm),
  nem estabelecem um prazo universal de guarda fiscal.
- Não ampliar o TTL documental nem introduzir exclusão fiscal para fazer a
  carga passar. Reduzir uso comercial ou auditoria original exige projeto
  próprio que preserve deduplicação, exportação autorizada e histórico.
- O snapshot do Convex não inclui funções agendadas, código nem variáveis de
  ambiente; restaurar as tabelas de controle não recria seus jobs
  ([backup e restore do Convex](https://docs.convex.dev/database/backup-restore)).
  O painel de logs do Convex não define prazo contratual numérico; um prazo
  público exige registrar antes a configuração real
  ([logs do Convex](https://docs.convex.dev/dashboard/deployments/logs)).
- Bloqueio de plano ou revogação de chave não equivale a exclusão. Exclusões
  fora do [encerramento](#encerramento-implementado-d01) e da conta exigem
  implementação e prova próprias; o atendimento segue
  [Atendimento a direitos](RIGHTS.md). Uma restauração reaplica as decisões de
  exclusão antes de liberar acesso, sem perder a identidade fiscal nem
  permitir nova cobrança da mesma intenção.
- O aceite de uma versão da política identifica versão ou hash, instalação,
  revisores, data, decisões, evidências e exceções com prazo (#80). Aprovar
  um prazo não prova que sua aplicação, o backup ou o atendimento já
  funcionam.

## Proposta operacional de 06/10/2026

O mantenedor aprovou os prazos D01 a D06 em 06/10/2026
([#80](https://github.com/freecorps/freecorpsNFE-arquivo/issues/80)) e
responde por operação, atendimento a direitos e fiscal/privacidade; o
[substituto](#substituto-d02-e-d04) foi designado em 07/10. São decisões de
operação, não prazos legais de guarda fiscal nem garantias oferecidas aos
clientes.

O perfil `sandbox` do hospedado não quer dizer banco sem dado fiscal real.
O site captura NF-e reais das empresas que liberaram a captura de NF-e
([ADR 0007](../adr/0007-captura-fiscal-no-site.md)). O banco, e portanto cada
cópia do [backup externo](../operacao/backup.md), guarda XML e resumos de NF-e
de produção, os documentos normalizados, a liberação e o checkpoint da
captura e o A1 dessas empresas, cifrado no cofre. Cada tabela segue a classe
dela na [guarda implementada](#guarda-implementada-d01). Um deployment
restaurado sobe sem as variáveis da captura
([restauração](../operacao/backup.md#recuperação-após-perda-do-host)).

| Decisão                     | Regra                                                                                                                                                                                                                                                            | Condição e estado                                                                                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D01, encerramento           | Bloquear novas operações e revogar integrações no encerramento; oferecer 30 dias para exportação assistida por pessoa autorizada. Depois, executar a exclusão das classes elegíveis em até 7 dias corridos.                                                      | A janela permite retirar os dados antes da exclusão; não é prazo de guarda de XML, identidade fiscal, auditoria original ou registros comerciais. [Implementado](#encerramento-implementado-d01), com a guarda por classe de 07/10 e, desde 08/01/2027, sem guarda. |
| D02, atendimento a direitos | Atendimento manual por canal dedicado e registro restrito. Conferir identidade e escopo; meta interna de triagem em até 2 dias úteis, sem adiar atendimento imediato nem prazos legais aplicáveis.                                                               | Registrar pedido, responsável, decisão por classe, motivo de eventual conservação, prazo e comprovante da execução. Não anexar PFX, senha ou XML em issues públicas. [Canal](#canal-de-atendimento-d02) e [procedimento](RIGHTS.md).                                |
| D03, logs dos provedores    | Usar retenção nativa documentada, sem criar novo destino de exportação contínua. Cópias pontuais de diagnóstico ficam em acesso restrito por até 30 dias, salvo incidente com exceção e data de revisão registradas.                                             | Um TTL da aplicação não apaga logs ou cópias nos provedores. Vigora pelo inventário de 09/12/2026, com exceções a rever (abaixo).                                                                                                                                   |
| D04, backups                | Manter cópia de banco e storage fora do host de origem a cada 12 horas, cifrada e retida por 14 dias; backups nativos diários, quando contratados, seguem a retenção do provedor. Custodiar configuração e todas as versões de chaves necessárias separadamente. | Metas internas: RPO de 24 horas e RTO de 24 horas, não SLA contratado. Medir idade do último backup íntegro, alertar falhas e agir antes de violar o RPO ([backup externo](../operacao/backup.md)).                                                                 |
| D05, restauração            | Manter acesso e transportes suspensos até reconciliar expirações e reaplicar exclusões deferidas. Manter o registro mínimo dessas decisões fora do snapshot restaurado.                                                                                          | Só reabrir com recibo e liberação do operador responsável, pelo [roteiro](#prova-de-d05).                                                                                                                                                                           |
| D06, divulgação             | Publicar política e termos para o serviço disponível, com provas, revisão fiscal por classe e limites da instalação identificada.                                                                                                                                | A [política de privacidade](../v1.0/PRIVACY-DRAFT.md) foi publicada em 01/11/2026 (#428), em `/privacidade`, com versão e SHA-256. Aceite técnico do perfil privado não aprova política pública.                                                                    |

Para D01, a decisão fiscal/privacidade relaciona finalidade, papel da
Freecorps, fundamento, prazo e destino de cada classe conservada, na
[guarda após o encerramento](#guarda-após-o-encerramento-d01). Os 30 dias são
uma janela de exportação, não um prazo universal de guarda nem autorização
para conservar tudo indefinidamente.

Na D02, confirmação da existência e acesso têm regras próprias no art. 19
da LGPD, incluindo resposta simplificada imediata ou declaração completa
em até 15 dias. A triagem interna de dois dias não substitui esses deveres
nem estende esse prazo a todos os direitos. Conservação e exceções são
avaliadas por classe conforme os arts. 15, 16 e 18
([texto oficial](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm)).

Para D03, o inventário de 09/12/2026
([#129](https://github.com/freecorps/freecorpsNFE/issues/129);
[recibo](../v1.0/evidence/d03-provider-logs/2026-12-09/inventory.json))
conferiu que nenhum destino visto guarda por mais tempo que o aprovado nem
exporta continuamente. Ficaram quatro exceções a rever até 09/01/2027: três
destinos que não foram vistos no provedor (o painel do receptor de webhook, o
VPS e os membros das caixas do Ember Mail) e a política publicada, que já
dizia 30 dias para o GitHub Actions antes de a retenção dele cair de 90 para
30 dias. As caixas do Ember Mail são lidas só pelo mantenedor, segundo o
relato dele, o que diverge do substituto previsto em D02. A tabela por
destino, o que a aplicação escreve e o roteiro da próxima conferência estão em
[Logs dos provedores](OBSERVABILITY.md#logs-dos-provedores-d03).

Para D04 e D05, o backup Convex pode incluir storage, mas não inclui código,
variáveis de ambiente ou funções agendadas, e restaurar não remove arquivos
já existentes no destino. Por isso a prova de expurgo após restore usa
destino vazio e confere também os arquivos, além das tabelas e das tarefas
recriadas.

### Prova de D05

Roteiro do ensaio de expurgo após restore. Rodou em ambiente local com massa
sintética e sobre o backup real da instalação; o recibo de cada execução fica
na evidência de D05.

1. Em ambiente descartável, preparar dados sintéticos atuais e expirados das
   classes já suportadas pelo expurgo, recibos REST e suas agregações, um
   documento fiscal a conservar e um registro cuja exclusão seja deferida
   depois do snapshot. Guardar a decisão de exclusão fora dele.
2. Restaurar banco e storage em destino vazio, com transportes desligados e
   sem acesso de usuários. Conferir código, schema, configuração e chaves.
3. Recriar os agendamentos necessários por mecanismo idempotente; não confiar
   em IDs de tarefas preservados nas tabelas de controle. Conferir execução
   e continuação dos lotes até não restarem registros elegíveis.
4. Reaplicar a exclusão deferida conforme a implementação autorizada para
   aquela classe. Conferir ausência nas tabelas, storage, índices e consultas;
   manter as exceções fiscais e comerciais explicitamente conservadas.
5. Conferir hashes, relações, acesso negado, totais REST e identidade comercial.
   Repetir o processamento de retenção e conferir que não altera saldo,
   contagem nem dados atuais. Não resetar orçamentos ativos para limpar dados.
6. Emitir recibo sanitizado com SHA, alvo, relógio, contagens antes/depois,
   hashes, tarefas recriadas e resultado. Só então o operador pode liberar
   o acesso ao destino. Recusa ou falha mantém o destino isolado.

O ensaio (`scripts/backup/prove-closure-restore.mjs`) cobre também o
[encerramento sem guarda](#encerramento-sem-guarda-adr-0014). A remoção
antecipada da [organização sem Produção](#organização-sem-produção-decidido-em-27102026)
só tem prova em `convex-test`.

## Decisões de 07/10/2026

O mantenedor decidiu em 07/10/2026 a guarda por classe para D01, o canal de
D02 e o substituto de D02 e D04. São decisões de operação, não parecer
jurídico.

### Guarda após o encerramento, D01

> A [ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md) substituiu a guarda
> dos documentos fiscais depois do encerramento: todo encerramento pedido a
> partir de 08/01/2027, vigência dos termos 1.5, é
> [sem guarda](#encerramento-sem-guarda-adr-0014). As classes da própria
> Freecorps (comercial, `decision`, acesso e atendimento) mantêm os prazos
> abaixo. Esta seção vale para o encerramento pedido antes dessa data, até o
> [expurgo dos encerrados sob D01](#expurgo-dos-encerrados-sob-d01), que só
> roda com o "vai" do mantenedor.

O contribuinte, cliente da Freecorps, é quem tem a obrigação de guardar os
documentos fiscais. A Freecorps atua como operadora. A conservação após o
encerramento segue o prazo decadencial do
[CTN, art. 173, I](https://www.planalto.gov.br/ccivil_03/leis/l5172compilado.htm):
cinco anos contados de 1º de janeiro do ano seguinte ao fato. Para uma nota
emitida em 2026, a guarda termina em 31/12/2031. A janela de 30 dias e a
execução em até 7 dias continuam valendo para as classes excluídas.

| Classe                                                                                                                                                           | Guarda após o encerramento                                    | Finalidade e fundamento                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| XML NF-e e NFS-e, eventos, protocolos e recibos das autoridades                                                                                                  | Até 31/12 do quinto ano seguinte ao da emissão ou do evento   | Guarda em favor do contribuinte, por conta da obrigação dele. LGPD art. 16, I. Exige cláusula contratual de operadora e exportação a pedido. |
| Auditoria original das operações fiscais                                                                                                                         | Mesmo prazo do documento a que se refere                      | Demonstra a origem e a integridade do documento conservado.                                                                                  |
| Registros comerciais, cobrança e eventos idempotentes                                                                                                            | Cinco anos a partir de 1º de janeiro do ano seguinte ao fato  | Obrigações da própria Freecorps, que atua como controladora (CTN art. 173 e Código Civil art. 1.194). Preserva a deduplicação.               |
| Históricos do gate e do probe NFS-e (`issuanceGateEvents`, `issuanceProbeEvents`) e da liberação da captura (`captureReleaseEvents`, `nfseCaptureReleaseEvents`) | Mesmo prazo dos documentos fiscais que justifica              | Defesa da própria Freecorps, controladora (LGPD art. 7º, VI). Não é obrigação legal; [revisão fiscal/privacidade]. Ver abaixo.               |
| Registros de acesso à aplicação (data, hora e IP)                                                                                                                | Seis meses                                                    | [Marco Civil, art. 15](https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l12965.htm). Console e API REST, ver abaixo.             |
| Cadastro, contas, membros, credenciais, PFX e chaves de API                                                                                                      | Excluídos após 30 dias de exportação e até 7 dias de execução | Sem fundamento de conservação depois do encerramento. Revogar as credenciais no início da janela.                                            |
| Registros de atendimento a direitos                                                                                                                              | Cinco anos a partir do encerramento do pedido                 | Comprova o atendimento (LGPD art. 16, I e II). Conservar o mínimo, sem anexos sensíveis.                                                     |

Quando houver fiscalização, processo ou pedido formal da autoridade, o
documento é conservado além do prazo. A exceção registra a referência, o
responsável e a data de revisão. Com o prazo vencido, as classes conservadas
entram no expurgo. Exceção e expurgo estão em
[guarda implementada](#guarda-implementada-d01). A organização que nunca teve
dados de Produção não tem essa guarda
([organização sem Produção](#organização-sem-produção-decidido-em-27102026)).

Os registros de acesso por seis meses não cabem na D03: a retenção nativa
dos provedores, de poucos dias, não atende a esse prazo. A tabela
`accessRecords` guarda usuário, IP e data/hora de cada acesso autenticado ao
console, na primeira ocorrência por usuário, IP e hora, depois de login ou
emissão de token do Convex bem-sucedidos; abas abertas ao mesmo tempo
convergem para um registro. O IP é o que o Worker assina; um IP enviado pelo
chamador nunca é aceito, e o modo local não grava. Cada registro expira em
184 dias, o máximo de seis meses consecutivos, por uma tarefa própria. A
tabela não tem consulta pública: o acesso é pelo painel do deployment,
restrito a quem opera a instalação. Encerrar a conta não apaga esses
registros antes do prazo. Falha na gravação não bloqueia o login; gera o aviso
`ACCESS_RECORD_UNAVAILABLE` no log.
A recuperação de senha concluída também grava, e o login consulta esses
registros quando o teto da conta se esgota
([limites de login](ORGANIZATIONS.md#limites-de-login)).

A API REST tem endereço público próprio, `https://api.nfe.freecorps.com.br`.
O Worker repassa a chamada ao `convex.site` com o IP de borda assinado pelo
`AUTH_PROXY_SECRET`; a assinatura cobre método, caminho, IP e horário, não o
corpo, para que uploads e downloads passem direto, e a chave de API continua
autenticando a chamada. Depois da admissão, o Convex grava `key:<id>` ou
`member:<id>`, IP e hora em `accessRecords`, com a mesma deduplicação e o
mesmo prazo do console, na mesma transação que a telemetria da requisição;
num ticket de download ou numa recusa por limite de chamadas, logo na
admissão. Se essa gravação falhar, a telemetria daquela chamada se perde
(`telemetry_unavailable`) e o registro de acesso é gravado de novo numa
transação própria, que só o perde se também falhar
(`access_record_unavailable`). Uma assinatura forjada, vencida ou recebida sem
proxy configurado é recusada com `INVALID_REQUEST`. Na instalação
(`APP_ENV=installation`), o backend também recusa qualquer chamada REST
direta ao `convex.site` sem assinatura, inclusive downloads e uploads, para
que nenhum acesso REST escape do registro; `/health` continua aberto para o
monitoramento.

### Encerramento implementado, D01

Só o owner encerra a organização, digitando o endereço dela para confirmar,
com [login recente](ORGANIZATIONS.md).
O encerramento grava `organizationClosures` e vale na mesma transação: o
console recusa as funções da organização com `ORGANIZATION_CLOSED`, as chaves
de API passam a receber `INVALID_API_KEY` e as operações em andamento perdem
o acesso. Em seguida, uma tarefa em lotes desativa projetos, revoga as chaves,
desativa webhooks e monitores, revoga convites abertos e revoga os
certificados, com o envelope cifrado apagado na hora
([CERTIFICATES.md](CERTIFICATES.md#acesso-e-estados)). Antes dessa tarefa,
a conferência e o aceite de convite já recusam com `INVITATION_UNAVAILABLE`.
O encerramento não tem volta, então nada disso é refeito. Uma emissão ou um
cancelamento ainda incerto no fisco para no próprio encerramento, com o
resultado incerto registrado, e não na revogação do A1 (prova:
`platform/convex/issuanceRestricted.test.ts` › "%s incerta para no encerramento da organização, com o A1 ainda ativo; revogá-lo depois não muda nada (#1364)").
A organização cuja tarefa terminou antes da #1364 fica com o envelope, sem uso
possível, até o expurgo dela.

Quando ninguém consegue entrar para encerrar (sobras sintéticas de teste de
carga, organizações de teste), a Freecorps usa a função interna
`organizationClosure:closeByOperator`, só pelo CLI do Convex, com
`organizationId`, `actor` (login do GitHub) e `reason`. Ela segue o mesmo
fluxo, janelas e expurgo do encerramento pelo owner, grava `requestedBy` como
`operator:<login>`, registra `operator:freecorps` na auditoria da organização
e o motivo só no log `organization.closure-by-operator` e na issue ou PR do
pedido. Recusa a organização com plano pago ou pedido de plano em aberto
(`PAID_PLAN`), com qualquer dado ou liberação de Produção
(`PRODUCTION_DATA`), grande demais para o operador
(`OPERATOR_CLOSURE_LIMIT`), já encerrada ou inexistente. Se o
Stripe não foi lido há pouco, responde `{"waiting":"PAYMENT_UNCONFIRMED"}`, ou
`CHECKOUT_UNCONFIRMED` com um Checkout vencido, não encerra e agenda a
conferência: repita o comando alguns minutos depois
([prazo e limite](BILLING.md#pagamento-sem-leitura-e-encerramento)). Se um pagamento espera
uma pessoa, responde `{"waiting":"HELD_PAYMENT"}` com o que resolver
([como](BILLING.md#pagamento-retido-e-encerramento)). Essas checagens
evitam encerrar o id errado; não provam que não há cliente por trás, e o
operador confere a organização antes.

A Freecorps também encerra, sem pedido do owner, a organização aberta que só
teve Sandbox e ficou 90 dias sem atividade, depois de um aviso de 30 dias por
e-mail e no console em que owners e admins podem mantê-la ativa (ADR 0009,
decisão 2 de 29/10/2026). O encerramento é o mesmo, com `requestedBy`
`freecorps:sandbox-inactive`, e o aviso (`sandboxClosureNotices`, classe
`closure`) sai com o expurgo. Procedimento em
[arquivo econômico](../operacao/arquivo-economico.md#encerramento-de-organização-só-com-sandbox).

Durante 30 dias, proprietários e administradores podem pedir e baixar a
[exportação da organização](EXPORTS.md). Exportações por documento dependem
de projeto ativo e deixam de funcionar. Ao fim da janela, o expurgo remove em
lotes as classes `closure` da [guarda implementada](#guarda-implementada-d01),
até a própria organização, em até 7 dias. Se o prazo passa sem o expurgo
terminar, o operador recebe um
[aviso](../operacao/monitoramento.md#expurgo-de-encerramento-atrasado); a
retomada é dele, e o vigia não apaga nem retoma nada.

Ficam conservadas as classes `fiscal`, `commercial` e `access`, cada uma com a
guarda da tabela acima, salvo numa
[organização sem Produção](#organização-sem-produção-decidido-em-27102026) e
no [encerramento sem guarda](#encerramento-sem-guarda-adr-0014), que desde
08/01/2027 é o de todo encerramento novo. Contas de usuário e sessões são
globais; a pessoa pode participar de outras organizações.

`organizationClosures` guarda só ids, datas, estado e contagem; sobrevive ao
expurgo e segue a [classe `decision`](#prazo-da-classe-decision-decidido-em-19102026).
Ao concluir, o expurgo registra no log uma linha `organization.purged`, com
a contagem. O operador copia `organizationClosure:decisions` para
o registro restrito de D02 a cada encerramento e a cada expurgo; é a decisão
que um restore precisa reaplicar.

Depois de um restore, antes de liberar o acesso:

1. Para cada retenção legal ativa do registro restrito, `fiscalGuard:hold`
   com os valores registrados. Vem primeiro porque o passo seguinte pode
   expurgar na hora uma guarda vencida.
2. `retentionRecovery:recover` com `{"phase":0,"cursor":null}` reagenda os
   prazos de encerramento, guarda, classe `decision`, telemetria, registros
   de acesso, conversões de anúncio, convites de contas excluídas, cache e
   consultas cadastrais, exportações, tíquetes de download, erros da
   plataforma, segredo anterior de webhook, reserva de importação não concluída e
   [vencimento dos certificados](CERTIFICATES.md#chaves-auditoria-e-recuperação)
   cujo job não voltou com o snapshot. O certificado que venceu entre o backup
   e o restore passa a `expired` na hora. A conversão de
   anúncio pendente encerra sem envio ao Google, com o `gclid` apagado, porque
   a recuperação roda antes de reaplicar as exclusões de conta. A função
   continua sozinha até o fim.
3. `retentionRecovery:inspect`, página a página, precisa terminar com
   `missing` igual a zero. Fora de um restore, um certificado, um erro da
   plataforma, um segredo anterior, uma consulta cadastral ou uma importação
   aberta gravados antes da #1365 contam como `missing` até o primeiro
   `recover`, e um tíquete recém-emitido, pelo minuto que ele dura.
4. Para cada decisão do registro restrito, `organizationClosure:reapply` com
   `organizationId`, `requestedAt` e `exportUntil` originais e
   `withoutGuard: true` quando a decisão o traz
   ([encerramento sem guarda](#encerramento-sem-guarda-adr-0014)). Sem
   `exportUntil`, a janela é a do tipo da decisão antes da #499: nenhuma sem
   guarda, 30 dias no D01; um `exportUntil` antes do pedido ou depois dos 30
   dias recusa com `CLOSURE_EXPORT_UNTIL_INVALID`. Prazo vencido expurga na hora;
   repetir não muda nada. A inadimplência ainda aberta no snapshot não é
   reagendada por `retentionRecovery`: `delinquency:overdue` lista as vencidas,
   e o operador roda `delinquency:check` com a `generation` atual de cada uma.
   O início de um [termo anual agendado](BILLING.md#termo-agendado) também é
   manual: `plans:activateScheduledTerm` para cada termo `scheduled` cujo
   início passou, depois de conferir no Stripe que ele não foi rescindido.
   O vencimento de um plano pago também não volta, porque abre a inadimplência,
   que termina em encerramento: primeiro `billing:sync` com
   `organizationId`, que lê no Stripe a renovação posterior ao backup; para o
   plano que continua vencido, também o que venceu nas seis horas antes do
   backup, `plans:refreshExpiry` com `organizationId` e a `version` atual. Rode
   no próprio vencimento: o prazo de encerramento conta dele, não da execução,
   e um comando muito atrasado deixa a organização quase sem aviso. Nesse caso,
   leve ao dono antes.
   Uma decisão cujo próprio prazo já venceu responde
   `absent` e não volta ao banco.
5. Para cada `account.deleted` do registro restrito, `account:reapplyDeletion`
   com o `authUserId`, conforme
   [Atendimento a direitos](RIGHTS.md#depois-de-um-restore).

A limpeza de uploads órfãos e os monitores não entram nessa recuperação. Uma
cadeia deles que o restore deixar com a data vencida e sem execução agendada é
armada de novo pela varredura de recuperação; a limpeza e a retenção, também
pelo próximo pedido
([OPERATIONS.md](OPERATIONS.md#varredura-e-alertas-de-operação)).

### Guarda implementada, D01

Cada tabela da plataforma tem uma classe de retenção em
`platform/convex/lib/retentionClasses.ts`. O typecheck recusa uma tabela nova
sem classe, e o teste do expurgo usa essa lista para conferir que nenhuma
linha da organização sobra.

| Classe       | Tabelas                                                                                                                                             | Destino                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `closure`    | Organização, membros, convites, empresas, perfis e gates de emissão NFS-e, projetos, chaves, certificados, webhooks, exportações, DANFE, telemetria | Expurgo ao fim da janela de 30 dias, em até 7 dias                                                                             |
| `fiscal`     | Documentos, artefatos e originais, versões, itens, importações, captura, emissões NFS-e e sua numeração, operações, tentativas e auditorias         | Guarda após o encerramento, depois expurgo                                                                                     |
| `commercial` | Uso, totais, planos e sua auditoria, recibos de operação e REST, idempotência, chamadas cadastrais, históricos do gate e do probe de produção NFS-e | Mesma guarda, por obrigação da própria Freecorps                                                                               |
| `access`     | `accessRecords`                                                                                                                                     | 184 dias pelo job próprio, com ou sem encerramento                                                                             |
| `decision`   | `organizationClosures`, `retentionHolds`                                                                                                            | Fim da guarda fiscal mais um ano, só com ids e datas, depois expurgo ([prazo](#prazo-da-classe-decision-decidido-em-19102026)) |
| Demais       | Cache cadastral, controle de jobs, tabelas de referência pública e tabelas locais/de validação                                                      | Ciclo próprio, sem dado da organização                                                                                         |

Algumas tabelas pedem atenção:

- Um destino de webhook excluído pelo projeto continua na tabela, desativado,
  com `deletedAt` e sem segredo, porque as entregas, as tentativas e a
  auditoria apontam para ele; sai com eles no expurgo do encerramento
  ([WEBHOOKS.md](WEBHOOKS.md#exclusão)).
- O mapa de IDs antigos do arquivo econômico (`coldArchiveIdMap`, ADR 0009,
  §6) é `fiscal`: acompanha a organização enquanto ela e a guarda existirem.
  As intenções de upload da reidratação (`coldArchiveUploads`) são `control`,
  como o run: guardam só IDs de storage, hashes e tamanhos.
- A restauração isolada de uma organização arquivada (ADR 0009, §7) só lê o
  pacote e o catálogo, sem mudar o `retainUntil` do run, o lock no R2 nem a
  guarda. Quem os muda é a renovação do operador, só para frente
  ([arquivo econômico](../operacao/arquivo-economico.md#prazo-do-pacote-e-lock-no-r2)).
  O destino descartável e a exportação entregue são cópias a mais dos dados
  fiscais: o destino é descartado depois da entrega, e a entrega segue
  [RIGHTS.md](RIGHTS.md).
- Os pedidos de exportação assistida (`assistedExports`, ADR 0009, §7) são
  `closure`: guardam a conta e o membro que pediram, a base do pedido e a
  data, que conta o limite de um pedido do Proprietário a cada 30 dias. A
  exportação entregue segue o prazo de 24 horas das demais.

Quando o expurgo do encerramento termina, uma tarefa passa a esperar o fim da
guarda: `fiscalGuardUntil`, 1º de janeiro do sexto ano seguinte ao
encerramento, 00:00 de Brasília. A tarefa é revista periodicamente, sem ficar
agendada por anos. Vencido o prazo, `fiscalGuard:expire` remove em lotes
todas as linhas das classes `fiscal` e `commercial` da organização e seus
arquivos no storage, e registra `expiredAt` em `organizationClosures`. O log
recebe `organization.guard-expired`, com a contagem e o prazo da classe
`decision`, que o operador copia para o registro restrito de D02. Repetir não
muda nada. Um encerramento sem a tarefa é contado como `missing` por
`retentionRecovery:inspect`, e `recover` a cria.

O prazo conta do ano do encerramento, não de cada fato. O encerramento
bloqueia novas operações na mesma transação, então nenhum fato conservado é
posterior a ele e nenhuma linha sai antes da própria guarda. Separar por
documento exigiria dividir originais, lotes e operações compartilhados entre
documentos. O mantenedor aceitou essa regra em 19/10/2026: ela nunca apaga
antes do prazo, ao custo de conservar fatos antigos por mais tempo do que a
tabela acima exige.

Uma retenção legal (fiscalização, processo ou pedido formal da autoridade)
usa as mutations internas, executadas pelo operador no painel do deployment:

- `fiscalGuard:hold` com `organizationId`, `reference` (a referência do
  registro restrito, sem nome de titular ou documento), `responsible` e
  `reviewAt` futuro. A mesma referência só atualiza a revisão. Vale para
  organização ativa ou encerrada, e para toda a parte conservada dela.
- Enquanto houver retenção ativa, o expurgo não roda. Passada a data de
  revisão sem liberação, a verificação seguinte da organização encerrada, em
  até 7 dias, grava no log `retention.hold-review-due`, mesmo com a guarda
  ainda longe do fim. É uma linha por data de revisão: depois de rever, chame
  `fiscalGuard:hold` com a próxima data, que gera outro aviso. A retenção não
  vence sozinha (prova: `platform/convex/closureEarlyRemoval.test.ts` › "avisa
  uma vez a revisão vencida com a guarda ainda longe, sem mudar a agenda nem o que fica guardado (#1365)").
- `fiscalGuard:release` com `organizationId` e `reference` encerra a
  retenção. Sem outra ativa e com o prazo vencido, o expurgo começa na hora.
- `fiscalGuard:holds` exporta as retenções para o registro restrito; um
  restore precisa reaplicá-las antes da recuperação.

Uma retenção registrada depois de o expurgo começar não devolve o que já
saiu; registre-a antes do fim da guarda. Os registros de acesso não entram
nesse expurgo e seguem os 184 dias.

### Organização sem Produção, decidido em 27/10/2026

Em 27/10/2026, o mantenedor decidiu que uma organização que nunca teve dados
de Produção não precisa da guarda: nada do que ela guardaria tem validade
fiscal. Uma organização com qualquer dado de Produção segue a guarda inteira,
inclusive para os dados do Sandbox.

Em 04/11/2026, na #108, o mantenedor precisou a regra: o Sandbox tira a
validade fiscal da emissão, que é simulada, mas não de uma NF-e real
importada. Por isso uma nota recebida conta como Produção quando o próprio
XML não declara homologação (`tpAmb` 2), seja qual for o ambiente em que está
guardada. Os termos de uso desde a 1.3 dizem o mesmo; até o aceite de cada
organização, vale a versão que ela aceitou, e o código guarda mais do que
essa versão promete, nunca menos.

- **Regra.** Ao fim da janela de 30 dias, o expurgo do encerramento arma a
  guarda para o mesmo instante. Se a organização nunca teve Produção e não há
  retenção ativa, a verificação da guarda remove na hora as linhas das
  classes `fiscal` e `commercial` dela e seus arquivos, com o mesmo código do
  expurgo do prazo (`fiscalGuard:early`), inclusive as linhas sem ambiente
  próprio. Ficam até o prazo os registros da própria Freecorps sobre planos,
  pagamentos, capacidade e aceite dos termos de uso, que servem às obrigações
  dela e não dependem do ambiente. A linha de encerramento e as retenções
  seguem a classe `decision`, contada do prazo nominal da guarda. Cada lote
  registra `organization.sandbox-purged` no log, que o operador copia para o
  registro restrito.
- **Decidido uma vez.** O expurgo do encerramento decide antes do primeiro
  lote, com os dados ainda no lugar, e grava `sandboxOnly` no registro do
  encerramento. Conta como Produção qualquer linha com ambiente `production`
  nas tabelas de `PRODUCTION_TABLES`, nota recebida com `tpAmb` 1 ou sem a
  marca, original importado sem documento que possa ser nota real, liberação
  da captura, gate da emissão em produção, probe em `producao` e arquivo frio
  (`coldArchiveRuns`), que tira linhas das tabelas conferidas. Passar dos
  limites de leitura da decisão também conta como Produção. Antes de cada
  lote, `early` confere de novo o arquivo frio e as notas; se achar um ou
  outra, grava `sandboxOnly` falso, registra `organization.sandbox-purge-stopped`
  e deixa o resto para o prazo. `fiscalGuard.test.ts` reprova uma tabela com
  `environment` fora de `PRODUCTION_TABLES` sem exceção com motivo, e uma com
  `tpAmb` que a decisão não lê.
- **A marca da nota.** `fiscalDocuments.tpAmb` guarda o `tpAmb` que o XML
  declara; "1" nunca é trocado. Sem a marca ficam o resumo (`resNFe`), a
  NFS-e ABRASF importada e as notas publicadas antes da #108, e nenhuma dessas
  é dada como homologação. Não há preenchimento retroativo: a organização com
  nota antiga só perde o expurgo antecipado. A nota emitida aqui fica fora
  da conferência: no Sandbox ela sai do simulador ou da homologação, e em
  Produção já tem linha de Produção.
- **O original recusado.** Um arquivo importado e recusado sem documento não
  tem `fiscalDocuments.tpAmb`; a importação grava em `documentArtifacts.tpAmb`
  o `tpAmb` que ele declara. Conta como Produção o que não se sabe ser teste:
  o resumo, a recusa de antes da marca, o arquivo que o parser não conseguiu
  ler e o original cuja importação não gravou versão. Não conta o arquivo
  cuja raiz o parser leu fora do namespace da NF-e, inclusive a NFS-e ABRASF
  recusada, nem o lote NFS-e aceito, cujas notas têm documento.
- **Retenção legal.** Com retenção ativa, nada sai antes do prazo. Depois da
  liberação, a remoção vem na verificação seguinte.
- **Encerramentos anteriores.** Um encerramento expurgado sem `sandboxOnly`
  decide na verificação seguinte da guarda, com a mesma regra, e só então age.
- **Falha.** Cada lote roda como subtransação, com folga para que a
  verificação que o chama ainda rearme a guarda. Um erro desfaz o lote, o log
  recebe `organization.sandbox-purge-failed`, e a guarda é rearmada para o
  prazo. Uma falha da verificação inteira não grava nem o rearme; o job falho
  aparece como `missing` em `retentionRecovery:inspect`, e `recover` o recria.
- **Arquivos compartilhados.** Antes de apagar um arquivo, o expurgo da
  guarda, no prazo ou antes dele, lê quem mais o guarda
  (`lib/storageHolders.ts`). Se alguma linha for de outra organização, ou se
  houver guardiões demais para ler, o arquivo fica e o log recebe
  `organization.file-kept`; a linha sai mesmo assim. Se o dono de uma delas
  não puder ser lido, a remoção antecipada desfaz o lote e tenta de novo; no
  expurgo do prazo, o arquivo fica e a linha sai, para que a guarda nunca
  pare.

### Encerramento sem guarda (ADR 0014)

Pela [ADR 0014, §4](../adr/0014-guarda-so-com-a-conta-ativa.md#4-encerramento-sem-guarda-dos-documentos-fiscais),
o encerramento apaga os documentos fiscais ao fim da janela de exportação,
sem a guarda D01. Dois caminhos chegam ao fim de uma janela que já correu e
encerram sem janela nova: o
[Gratuito parado](ORGANIZATIONS.md#gratuito-parado) (hoje a organização sem
plano pago) e a [inadimplência](ORGANIZATIONS.md#inadimplência), no 70º dia
depois do vencimento de um plano pago. Desde 08/01/2027, vigência dos termos
de uso 1.5 e da política de privacidade 1.2, os outros três também encerram
sem guarda e mantêm os 30 dias para exportar: o pedido do Proprietário, o da
Freecorps pelo operador e o da organização só com Sandbox. A data de corte é
`UNGUARDED_CLOSURE_FROM`, em `platform/convex/lib/unguardedClosure.ts`, e vale
pelo instante do pedido: um encerramento pedido antes dela continua no D01
até o [expurgo dos encerrados sob D01](#expurgo-dos-encerrados-sob-d01).

- **Marca.** O encerramento grava `withoutGuard: true` no registro. No
  Gratuito parado e na inadimplência, `exportUntil` é o próprio `requestedAt`
  e o expurgo começa na hora; nos outros três, `exportUntil` fica 30 dias
  depois do pedido, como no D01.
- **Documentos fiscais.** Depois do expurgo, a primeira verificação da guarda
  remove só a classe `fiscal` e seus arquivos, com Produção ou não. Numa
  organização que nunca teve Produção, a remoção é a mais larga da
  [organização sem Produção](#organização-sem-produção-decidido-em-27102026).
  Cada lote registra `organization.unguarded-purged` no log.
- **O que fica.** A classe `commercial` é registro da própria Freecorps
  (ADR 0014, §4) e fica até o prazo nominal da guarda, quando sai como no
  D01. Recibos e consultas cadastrais ficam sem a operação e são achados no
  prazo pela organização. O inventário de capacidade segue o que ele mede e
  sai junto das linhas e arquivos fiscais removidos.
- **Retenção legal.** Uma retenção ativa segura tudo, como no D01, até ser
  liberada.
- **Registro.** A linha de encerramento e as retenções seguem a classe
  `decision`, contada do prazo nominal da guarda.
  `organizationClosure:decisions` exporta `withoutGuard`, e
  `organizationClosure:reapply` o recebe de volta, para que um restore
  reaplique a mesma decisão.
- **Arquivo econômico.** Um encerramento sem guarda nunca vai ao pacote frio
  (`ARCHIVE_CLOSURE_NOT_ELIGIBLE`). A organização que já tem um run de
  arquivo frio, de antes da ADR 0014, não perde as linhas quentes da classe
  `fiscal` antes do prazo: o pacote no R2 guarda as notas fora do banco e
  espera uma decisão própria, como no
  [expurgo dos encerrados sob D01](#expurgo-dos-encerrados-sob-d01).

### Expurgo dos encerrados sob D01

A ADR 0014, §5 aplica a regra também aos encerramentos pedidos antes de
08/01/2027, que estão sob a guarda D01. `legacyClosures:unguard` marca cada
um `withoutGuard`, em páginas que continuam sozinhas pelo scheduler. O
encerrado já expurgado tem a guarda verificada na hora, e a classe `fiscal`
sai pelos lotes acima; o que ainda está na janela de exportação a mantém
inteira, e a classe `fiscal` sai logo depois do expurgo dele. Ficam a classe
`commercial`, a `decision`, os registros de acesso e os pedidos de titulares,
cada um no próprio prazo; uma retenção legal ativa segura tudo.

Fica de fora, e é contado à parte, o encerramento com guarda já vencida
(`expired`) e o que tem run de arquivo frio (`archived`): o pacote no R2
guarda as notas fora do banco e espera uma decisão própria. Repetir não marca
nada de novo. Antes de 08/01/2027 a função recusa com
`LEGACY_UNGUARD_NOT_IN_EFFECT`. `legacyClosures:summary` devolve, página a
página, só contagens e prazos. Nada chama essas funções sozinho: o expurgo só
roda com o "vai" do mantenedor, pelo
[runbook](../operacao/expurgo-encerrados.md).

### Histórico da liberação da captura de NF-e

`captureReleaseEvents` registra cada liberação e retirada da
[captura de NF-e no site](CAPTURE.md#liberação-fiscal-no-site): a pessoa da
organização e a versão e o SHA-256 dos termos aceitos
([termos arquivados](../termos/README.md)), ou, nas mudanças da Freecorps
(emergência e desbloqueio), os logins GitHub, o run e a tentativa, como o
histórico do gate abaixo. Segue a classe `commercial` e a base legal proposta
do gate da NFS-e: documenta quem autorizou ler, em produção, os documentos
fiscais de uma empresa. O estado corrente, `captureReleases`, é da classe
`closure` e sai no expurgo da organização.

A liberação da [captura NFS-e](CAPTURE.md#liberação-da-captura-nfs-e-adr-0018)
tem tabelas próprias com as mesmas classes: `nfseCaptureReleaseEvents`
(`commercial`), `nfseCaptureReleases` (`closure`) e `nfseCaptureFiscalHalts`
(`control`, como `captureFiscalHalts`).

### Ciência da Operação

`nfeManifestations` e `nfeManifestationSends` guardam quem pediu a
[ciência](CAPTURE.md#ciência-da-operação-590) de cada nota e, por envio, o
evento assinado e a resposta do fisco em bytes. São eventos e protocolos
fiscais: classe `fiscal`, com a guarda do documento, e vão para o arquivo
econômico. `nfeManifestationTerms`, o aceite dos termos próprios, segue a classe
`commercial`, como `captureReleaseEvents`.

### Aceite dos termos de uso

`termsOfUseAcceptances` registra cada aceite dos
[termos de uso](../termos/README.md#termos-de-uso) por um proprietário (#586):
organização, membership de quem aceitou, versão, SHA-256 do texto e horário.
É o registro do contrato da própria Freecorps com a organização, e segue a
classe `commercial` com os planos e pagamentos: fica até o fim da guarda,
inclusive na organização que nunca teve Produção, e sai no expurgo do prazo
(`fiscalGuard`). O membership de quem aceitou sai no expurgo da organização;
o id fica na linha.

`termsOfUseNotices` registra o aviso por e-mail de cada versão nova dos termos
de uso e da política de privacidade a uma organização, com contagens e
horários, sem endereço. É da classe `closure` e sai no expurgo da
organização. `termsOfUseNoticeRuns`, o cursor da varredura de cada versão, é
`control`.

`captureFiscalHalts` guarda a parada geral da captura no site (#424): tipo,
logins GitHub, motivo, run e tentativa de cada parada e retomada. Não tem
organização nem dado de cliente e fica na classe `control`, com ciclo
próprio; nenhum job a apaga.

`authorityCalls` soma as chamadas de produção aos autorizadores fiscais para a
página de status (#900), com um resumo truncado do id da empresa, sem
organização, CNPJ nem nota, na classe `control`. As somas de mais de 24 horas
saem quando uma nova é gravada, porque o perfil hospedado roda sem crons; sem
nenhuma chamada de produção, as últimas ficam até a próxima.

### Histórico do gate de produção

`issuanceGateEvents` registra cada troca da
[liberação da emissão NFS-e real](ISSUANCE.md#liberação-da-emissão-real):
empresa, versão, tipo, motivo, revisão publicada, URL do deployment e hora.
Uma troca no console leva a pessoa da organização (`membershipId`) e, ao
liberar, a versão e o SHA-256 dos termos aceitos; uma troca da Freecorps leva
run e tentativa do GitHub Actions e os logins GitHub de quem disparou e de
quem iniciou o run. Os logins são de colaboradores da Freecorps, não de
usuários do cliente.

- **Papel.** A Freecorps é controladora desse registro: ele prova quem
  liberou a emissão com validade fiscal para uma empresa, com que termos, e
  quem da equipe a retirou ou bloqueou numa emergência (ADR 0013).
- **Finalidade e base legal proposta.** Comprovar quem autorizou cada nota
  real e defender essa decisão diante do cliente, do fisco ou de um processo:
  exercício regular de direitos (LGPD, art. 7º, VI), com legítimo interesse
  (art. 7º, IX) para o uso durante a vigência. Nenhuma lei obriga a guardar
  este registro; o prazo vem da finalidade de defesa, que dura enquanto a
  nota pode ser questionada. [Confirmar na revisão fiscal/privacidade, com a
  mesma revisão das demais classes.]
- **Classe `commercial`.** É registro da própria Freecorps, como os de uso,
  cobrança e idempotência, mas com outro fundamento: aqueles seguem obrigações
  legais da Freecorps, este segue a defesa. Tem o mesmo prazo das notas que
  justifica e sai no expurgo de `fiscalGuard`. A classe `fiscal` guarda dados
  do cliente, tratados pela Freecorps como operadora, e não descreve este
  registro. A classe `decision`, mais longa, reduz o conteúdo a ids e datas
  ao fim da guarda: apagaria justamente quem ligou e por quê, e duraria mais
  que as notas.
- **Exportação.** O histórico não entra na exportação a pedido do cliente: a
  exportação reúne os dados que a Freecorps trata como operadora, e este é
  registro dela como controladora. Um colaborador que peça os próprios dados
  segue o [canal de atendimento](#canal-de-atendimento-d02).

### Histórico do probe

`issuanceProbeEvents` registra cada uso do certificado A1 do cliente numa
leitura de operador (o probe de mTLS, adesão e parâmetros, e a verificação de
uma nota autorizada): o login GitHub de quem executou, o motivo, a empresa, a
emissão conferida, o ambiente, o resultado de cada leitura (sem corpo), as
recusas com o código, revisão e hora.

- **Papel.** A Freecorps é controladora desse registro: ele documenta o uso,
  por colaboradores da Freecorps, de um certificado que o cliente confiou ao
  cofre.
- **Finalidade e base legal proposta.** Documentar cada uso do A1 do cliente
  fora de uma emissão e responder por ele diante do cliente, do fisco ou de um
  processo: exercício regular de direitos (LGPD, art. 7º, VI), com legítimo
  interesse (art. 7º, IX) para o uso durante a vigência. [Confirmar na revisão
  fiscal/privacidade.]
- **Classe `commercial`.** Pelo mesmo motivo do histórico do gate: registro da
  própria Freecorps, com o prazo das notas e do certificado que ele explica, e
  o mesmo expurgo ao fim da guarda.
- **Exportação.** Não entra na exportação a pedido do cliente. O cliente vê na
  auditoria do certificado quando o A1 foi usado (`nfse-probe` ou
  `nfse-probe-production`), com o ator genérico, e a leitura automática da
  adesão do município (`nfse-adhesion` ou `nfse-adhesion-production`), com o
  ator `system`.

### Prazo da classe `decision`, decidido em 19/10/2026

O mantenedor escolheu conservar os registros de encerramento e de retenção
legal até o fim da guarda fiscal mais um ano, com o conteúdo limitado a ids e
datas. Esses registros comprovam que o expurgo aconteceu e precisam
sobreviver à guarda dos documentos. Se a guarda fiscal termina em 31/12/2031,
eles ficam até 31/12/2032: o ano adicional conta do fim da guarda fiscal, não
da criação do registro.

Enquanto encerramento, guarda e retenção estão em curso, as linhas mantêm os
campos de que esses fluxos dependem: quem pediu, revogação, contagens e, na
retenção ativa, `reference` e `responsible`. Quando `fiscalGuard:expire`
conclui, a linha de encerramento e as retenções perdem esses campos e ficam
só com ids, datas e o controle do próprio job. As contagens saem antes no log,
e a referência já está no registro restrito; por isso `decisions` e `holds`
exportam esses campos nulos depois da guarda. `decisionGuardUntil`, em
`retentionClasses.ts`, calcula o prazo em anos civis de Brasília, e a data
fica em `decisionUntil`.

Uma retenção legal que segura a guarda além do prazo nominal adia também a
classe `decision`. O fim da guarda passa a ser a liberação da última retenção
posterior ao prazo nominal, e o ano conta daí até o fim do ano civil seguinte:
liberada em 14/03/2034, a decisão fica até 31/12/2035, nunca menos de um ano
completo. Um atraso de outra causa, como um job perdido no restore, não muda
o prazo: a decisão pode sair logo depois do expurgo fiscal, nunca antes.

`fiscalGuard:forget` aplica o prazo. Antes de `expiredAt`, não faz nada,
qualquer que seja a data. Com retenção ativa, espera como a guarda. Vencido o
prazo, remove as retenções da organização e, por último, a linha de
encerramento, e registra `organization.decision-expired` no log, que o
operador copia para o registro restrito. Repetir não muda nada; depois disso,
`fiscalGuard:hold` responde `NOT_FOUND` e `organizationClosure:reapply`
responde `absent`. Uma decisão sem a tarefa é contada como `missing` por
`retentionRecovery:inspect`, e `recover` a cria.

### Canal de atendimento, D02

O canal dedicado é `privacidade@nfe.freecorps.com.br`, escolhido em 21/10/2026
em substituição ao alias do domínio principal. A caixa fica no
[Ember Mail](../operacao/email.md#caixas), o serviço de e-mail da Freecorps,
fora do Convex e das organizações clientes. Só as contas do serviço com acesso
à caixa a leem: os admins, que são o responsável e o substituto. Conversas,
mensagens, originais, anexos e notas ficam no serviço. A caixa apaga a
conversa encerrada, com mensagens, originais e anexos, cinco anos (1.826 dias)
depois da última mudança de status ou mensagem; reabrir ou escrever reinicia
o prazo. As caixas de segurança, suporte e operação seguem o mesmo ciclo
([e-mail](../operacao/email.md)).

O canal é publicado junto com a identificação do encarregado
([LGPD, art. 41](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm)).
Issues públicas continuam vedadas para os pedidos. O procedimento de
atendimento, os campos do registro restrito e o que o produto permite
executar hoje estão em [Atendimento a direitos](RIGHTS.md); correção e
exclusão de conta são feitas pelo
[próprio titular](RIGHTS.md#correção-e-exclusão-de-conta).

### Substituto, D02 e D04

O substituto do mantenedor é o outro sócio. Ele cobre a custódia dos backups,
da configuração e das chaves e o atendimento a direitos, e aceitou a função
em 19/10/2026. Como segundo custodiante de D04, executou a recuperação e
destruiu a identidade offline de teste dele em 02/11/2026 (#178). O
atendimento pelo substituto segue na #692. O
[roteiro do backup externo](../operacao/backup.md#configuração-única) define
esses acessos: identidade age própria, token R2 de leitura e cofre de chaves.
