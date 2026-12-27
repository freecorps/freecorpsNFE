# Webhooks da plataforma

Implementação em `platform/convex/webhooks.ts`, `webhookRest.ts`,
`webhookDelivery.ts`, `webhookWorker.ts` e `lib/webhook*`. O console usa a
área Webhooks dentro do projeto.

## Eventos e identidade

O contrato editável está em `packages/contracts/src/webhooks.ts`. O payload
contém apenas `eventId`, `type`, `version`, `occurredAt`, `environment`,
`companyId`, `resource: { type, id, version }` e `synthetic`, mais `data` só
em `connection.history_limited` (abaixo), `resource.originalId` só num
recurso que voltou do arquivo econômico ([abaixo](#organização-arquivada)) e
`resource.documentId` só em `issuance.*` e `resource.service` só em
`connection.*` (abaixo). Não contém XML,
dados de destinatários ou credenciais. Consulte o recurso pela API autenticada.

| Evento                    | Momento de criação                                                                                         | Escopo                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `document.received`       | Primeira versão publicada do documento reconhecido, inclusive resumo ou evento recebido antes da nota      | Organização, empresa e ambiente; destinos de projetos com consulta documental concedida |
| `document.updated`        | Publicação que altera o resultado público ou conclusão da projeção que altera a situação fiscal            | Mesmo escopo documental                                                                 |
| `document.event_received` | Primeira evidência fiscal de tipo evento, deduplicada por documento, hash do original e fingerprint fiscal | Mesmo escopo documental                                                                 |
| `import.completed`        | Todos os arquivos originais do lote terminaram com sucesso, falha definitiva ou expiração                  | Somente o projeto da importação                                                         |
| `webhook.test`            | Pedido explícito de teste, idempotente por destino e chave                                                 | Somente o destino solicitado, com `synthetic: true`                                     |

`document.event_received` sai na primeira vez que um evento completo
(`evento` ou `procEventoNFe`, nunca `resEvento`) entra no histórico do
documento, uma vez por hash do original e fingerprint fiscal: importar os
mesmos bytes de novo não o repete. Ele sai também para um evento recusado na
etapa XSD. O webhook chega antes da situação fiscal recalculada: confira o
evento em `fiscalSituation.excluded`, pelo `sha256` da versão do evento,
quando o `summary.projectionState` do documento for `ready`, ou depois do
`document.updated` que a projeção envia ao concluir com a situação alterada.
Enquanto a projeção está `pending`, a API devolve `fiscalSituation: null`.
Um evento que não muda a situação aparece com
`EVENT_DOES_NOT_CHANGE_FISCAL_STATUS`; um recusado no XSD, com
`TECHNICAL_VALIDATION_FAILED`. Um evento 110300 (Vinculação Pagamento) nunca
quer dizer pagamento confirmado
([NFE-SCHEMAS.md](NFE-SCHEMAS.md#vinculação-pagamento-110300)).

Eventos da [emissão NFS-e](ISSUANCE.md#webhooks), com recurso `issuance`
(consulte `GET /v1/issuances/{id}`), restritos ao projeto que pediu a emissão:

| Evento                           | Momento de criação                                                                   | Assinatura exige   |
| -------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| `issuance.authorized`            | Checkpoint que grava a emissão como `authorized`, com a NFS-e preservada             | `documents:issue`  |
| `issuance.rejected`              | Rejeição definitiva gravada (`rejected`), do fisco ou local antes do envio           | `documents:issue`  |
| `issuance.cancelled`             | Checkpoint que registra o evento de cancelamento e grava a emissão como `cancelled`  | `documents:cancel` |
| `issuance.cancellation_rejected` | Rejeição do pedido de cancelamento gravada; a nota segue `authorized`, um por pedido | `documents:cancel` |

Cada um nasce na mesma transação da transição persistida e tem chave lógica
por emissão (e por pedido de cancelamento, na rejeição dele): reprocessar o
checkpoint ou reconciliar não cria outro evento. `resource.version` é a
`version` da emissão naquele momento. Emissão aceita (`processing`) não gera
evento; acompanhe pela consulta. O envelope continua só com identificadores.

`resource.documentId` é o documento da NFS-e emitida e vai se ele já estava
publicado quando o evento nasceu (#1042). `issuance.authorized` em geral nasce
antes, porque a transação que o cria só enfileira a publicação, e o evento não
espera por ela: o receptor não deve depender do campo ali. Para chegar ao
documento da nota autorizada, assine `document.received` ou consulte a
[emissão](ISSUANCE.md#api-rest). O corpo gravado não ganha o campo depois, nem no reenvio. O
envelope continua na versão `1`: `verifyWebhook` recusa com `BODY_INVALID` um
valor que não seja texto ou vazio, e um verificador anterior ignora o campo.

`resource.service` diz qual conexão gerou o evento, com o nome da rota: `nfe`, `cte`
ou `nfse` (`/v1/connections/<service>`, ADR 0018). Sem ele, o receptor não saberia em
que rota ler o `id`. Eventos gravados antes do campo não o ganham, e a lista pode
crescer: `verifyWebhook` só recusa valor vazio ou que não seja texto.

`connection.attention_required` é emitido pela [captura](CAPTURE.md) quando
o stream entra em atenção. Usa recurso `connection` e fica restrito ao
projeto responsável. Assinatura exige `connections:read`, além de
`webhooks:manage`. Está disponível no painel e no contrato/SDK; não contém
CNPJ, XML, motivo fiscal livre ou informações de outro titular.

Eventos da [emissão NF-e](NFE-ISSUANCE.md#emissão-no-sandbox), com recurso
`nfe_issuance` (consulte `GET /v1/nfe-issuances/{id}`), restritos ao projeto
que pediu a emissão e com chave lógica por emissão e tipo; os de
cancelamento e inutilização rejeitados, por pedido, porque cada pedido pode
ser rejeitado uma vez:

| Evento                               | Momento de criação                                                                                          | Assinatura exige |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| `nfe_issuance.authorized`            | Checkpoint que grava a emissão como `authorized`, com o `nfeProc` preservado                                | `nfe:issue`      |
| `nfe_issuance.rejected`              | Rejeição definitiva gravada (`rejected`), do autorizador ou local após a reserva                            | `nfe:issue`      |
| `nfe_issuance.denied`                | Checkpoint que grava a denegação (`denied`), com o `nfeProc` denegado                                       | `nfe:issue`      |
| `nfe_issuance.cancelled`             | Checkpoint que grava a emissão como `cancelled`, com o `procEventoNFe` preservado                           | `nfe:cancel`     |
| `nfe_issuance.cancellation_rejected` | Rejeição gravada de um pedido de cancelamento; a emissão continua `authorized`                              | `nfe:cancel`     |
| `nfe_issuance.voided`                | Checkpoint que grava a emissão como `voided`, com o `ProcInutNFe` preservado                                | `nfe:cancel`     |
| `nfe_issuance.voiding_rejected`      | Rejeição gravada de uma inutilização; a emissão continua `rejected` e o número fica livre para outro pedido | `nfe:cancel`     |

`connection.release_withdrawn` (contrato 6.0.0, #422) é o último evento de
uma captura em `production` no site: sai quando a liberação fiscal da empresa
que estava valendo é retirada, no console ou pela emergência da Freecorps,
com o stream já pausado (`CAPTURE_RELEASE_WITHDRAWN`, ou o código que ele já
tinha se estava pausado). Usa recurso `connection`, `resource.version` é a
versão do stream, que avança também quando o stream já estava pausado; a chave lógica é a do stream mais a versão da liberação
retirada, e fica restrito ao projeto dono do stream, como o evento de
atenção. Ele nasce na transação da retirada, antes de a liberação mudar. A
retirada, quando nenhuma outra liberação da empresa mantém `production`
aberta, tira dela o `webhooks:manage`, e com ele a entrega dos outros
eventos (`ACCESS_REVOKED`), menos os das NFS-e já capturadas (abaixo). Este
continua entregue e retentado depois dela, para o destino ativo que o assinou,
conferido com a leitura que a retirada da captura de origem mantém (`connections:read`), o
`webhooks:manage` da própria concessão e as mesmas épocas de projeto e
concessão (`endpointAllowed`).
Encerrar a organização, revogar a concessão ou desativar o destino continuam
cortando. O corte geral por variável não emite o evento: nenhuma transação
retira a liberação.

Como esse evento ainda sai, o destino continua podendo ser desligado (nome, URL
e eventos iguais) e excluído depois da retirada, no console e na REST, e a
criação repetida com a mesma `Idempotency-Key` ainda responde o destino e o
segredo dele, que o receptor usa para conferir a assinatura (#1040; prova:
`platform/convex/withdrawnReleaseOff.test.ts` › "o console desliga e exclui, sem
renovar épocas nem agendar trabalho"). Só o ambiente é conferido com menos
(`SWITCH_OFF`): papel, projeto, concessão e escopos são os de sempre. A
listagem do Painel também responde nesse estado, para a pessoa achar o destino
que vai desligar ou excluir (prova: `platform/convex/environmentIsolation.test.ts`
› "lista, desliga e exclui, sem criar nem religar (%s)"). Listar e ler pela REST, ler
as entregas, criar, ligar, editar, trocar o segredo, testar e reenviar continuam
`NOT_FOUND` até uma nova liberação.

Retirar a captura de NFS-e não corta os eventos `document.*` das NFS-e já
capturadas, inclusive das que ainda viram documento depois dela
([ADR 0018, §3](../adr/0018-captura-nfse-no-site.md#3-efeito-da-retirada),
#1134; prova: `platform/convex/capturesNfse.test.ts` › "retirada a da NFS-e, os
documentos já capturados ainda chegam e o destino não muda"). A retirada da
captura de NF-e corta os da NF-e: a decisão da ADR 0018 é só da NFS-e. O
destino continua só podendo ser desligado e excluído, como no parágrafo
anterior: a permissão de entregar (`nfse-documents:deliver`) não é a de
administrar.

`connection.history_limited` (contrato 8.0.0, #442) sai quando o Proprietário
aceita no console a perda de um trecho que a Receita não tem mais, numa
captura ativada por uma integração
([lacunas](CAPTURE.md#lacunas-e-histórico-limitado-419)). Nasce na transação
da aceitação, com recurso `connection`, `resource.version` igual à versão
que a aceitação deu ao stream e chave lógica do stream mais essa versão, e
fica restrito ao projeto dono do stream, como os outros `connection.*`;
assinatura exige `connections:read`. Repetir a confirmação não cria outro
evento, e uma aceitação recusada não cria nenhum. A captura do console não o
emite. É o único evento com `data`, porque o intervalo perdido não aparece
em nenhuma leitura da API e não muda depois:

```json
"data": {
  "lost": { "from": "000000000000002", "to": "000000000000040" },
  "decidedBy": "owner"
}
```

`lost` são os NSU, de 15 dígitos, que a captura não vai entregar;
`decidedBy` é o papel de quem decidiu, sempre `owner`. O motivo escrito no
console e a pessoa não saem: o motivo é texto livre que pode citar terceiros,
e o id da membership não serve à integração
([ADR 0008](../adr/0008-perda-fiscal-em-captura-de-integracao.md#evento-da-perda-aceita)).
`verifyWebhook` recusa com `BODY_INVALID` este evento sem `data` válido e
qualquer outro evento com `data`.

A outbox e as entregas nascem na mesma transação da mudança pública. Cada
evento guarda o JSON serializado, que permanece idêntico nas retentativas.
Documento tem sequência monotônica `publicVersion`, exposta como
`summary.resourceVersion` na consulta. Documentos anteriores começam em zero
até sua primeira mudança notificada. Versão do envelope e versão do recurso
são coisas distintas. Uma importação concluída tem versão 1; reprocessamento
de um arquivo não reabre o lote original. Operação pausada ainda não terminou.

O lote confere a operação original de cada arquivo, a da confirmação. Se uma
delas pausou e não pode mais ser retomada, como na troca da chave de API com
arquivos na fila, reprocessar o arquivo publica o documento e emite os eventos
`document.*` cabíveis, mas `import.completed` não sai para aquele lote. O
integrador acompanha o `operationId` do reprocessamento ou
`GET /v1/imports/{id}`, que mostra a operação mais recente (prova:
`platform/convex/imports.test.ts` › "lote reprocessado com a chave nova publica
o documento, mas import.completed não sai (#1519)").

Uma repetição da publicação ou ingestão equivalente não cria outro evento de
documento. Uma nova reserva de importação tem seu próprio evento de conclusão,
mesmo quando contém um documento já conhecido. Alterações técnicas de
indexação sem mudança da situação fiscal não geram `document.updated`.

A data da avaliação (`signature.evaluatedAt`) não conta como mudança:
reprocessar com o mesmo resultado publica outra versão, com `versionId` novo,
sem `document.updated` e sem avançar `resourceVersion`. O que essa data decide
conta, como o certificado que passou da validade, e também uma versão nova do
motor fiscal, mesmo com os dados da nota iguais. A versão publicada antes da
#943 não guarda o hash dessa comparação (`publicHash`): o primeiro
reprocessamento dela ainda notifica, e os seguintes comparam.

`eventId` identifica a mudança lógica. `deliveryId` identifica o par evento e
destino. Tentativas são registros distintos, numerados e protegidos pela
geração e lease. Reenvio preserva os dois IDs. A entrega é pelo menos uma vez,
dentro do orçamento e enquanto o destino continua autorizado. Não há garantia
de ordem ou de exatamente uma vez; falhas esgotadas ficam visíveis para ação.

## Assinatura e verificação

Headers, com nomes tratados sem distinção de caixa pelo HTTP:

```text
Content-Type: application/json
X-Fnfe-Webhook-Version: 1
X-Fnfe-Event-Id: <eventId>
X-Fnfe-Delivery-Id: <deliveryId>
X-Fnfe-Resource-Version: <inteiro decimal>
X-Fnfe-Signature: t=<epoch-ms>;k=<versão-segredo>,v1=<hmac-hex>
```

O HMAC-SHA256 assina a concatenação dos bytes UTF-8 do prefixo abaixo com
os bytes originais do corpo, sem parsear ou serializar o JSON novamente:

```text
<timestamp>.<versão-segredo>.<versão-envelope>.<eventId>.<deliveryId>.<versão-recurso>.
```

O segredo é a string UTF-8 completa, incluindo `whsec_`. O timestamp é gerado
a cada tentativa. Os headers identificadores também ficam autenticados. Na
rotação, o header carrega até duas entradas `k=...,v1=...`, separadas por `;`.
Cada uma inclui sua própria versão no prefixo assinado.
O assinador exige uma ou duas chaves ativas, com versões distintas; conjuntos
fora desse contrato são recusados antes do HMAC.

`verifyWebhook({ body, headers, secrets, now, toleranceMs })` recebe os bytes
do corpo, os headers, segredos com versão e `validUntil` opcional, e o relógio
do consumidor, e devolve um resultado tipado. Não faz rede, consulta Convex nem
controla fila, e usa só Web Crypto e TextEncoder, sem dependência de Node no
contrato.

A tolerância vale para passado **e** futuro, e o consumidor deve manter o
relógio sincronizado. Uma assinatura velha é rejeitada. Uma
retentativa legítima leva timestamp novo e o mesmo evento; depois de verificar
a assinatura, o receptor reconhece o evento e responde 2xx sem repetir o
efeito. Verificação criptográfica não substitui deduplicação.

O exemplo `examples/webhook-receiver.mjs` usa SQLite. Deduplicação, última
versão e o efeito demonstrativo são gravados na mesma transação. O receptor
confirma duplicatas e versões antigas com 204. Para sobreviver a reinício,
forneça um arquivo SQLite persistente; `:memory:` serve apenas ao ensaio.
Efeitos em outros sistemas exigem sua própria transação/outbox ou idempotência.

`examples/cloudflare-webhook-receiver/` faz o mesmo para os eventos
`issuance.*` num Worker Cloudflare com D1, em que um `batch` grava evento e
efeito juntos, e lê a nota por `GET /v1/issuances/{id}` antes de aplicar. Ele
usa o `fetch` padrão: desde a 0.3.0, o SDK roda no
Workers sem adaptador; com a 0.2.0, passe o `fetch` de
[SDK.md](../v1.0/SDK.md#chamar-a-api-pelo-sdk). Publicação e evidência estão em
[emissao-nfse.md](../operacao/emissao-nfse.md#webhook-ao-app-consumidor).

## Destinos, permissões e segredos

Cada destino pertence a organização, projeto, empresa e ambiente imutáveis.
No site, um destino de `production` só é cadastrado para empresa com a
[captura](CAPTURE.md#liberação-fiscal-no-site) de NF-e ou de NFS-e liberada, ou
que já liberou a [emissão NFS-e](ISSUANCE.md) alguma vez, mesmo que a tenha
retirado; importação não roda em `production` no site. A liberação de qualquer
das duas capturas basta para assinar os eventos `connection.*`, mas cada entrega
é conferida pela captura que gerou o evento (`resource.service`): a liberação de
uma não entrega os de outra que a empresa nunca liberou (prova:
`platform/convex/capturesNfse.test.ts` › "cada liberação entrega só os eventos
da própria captura").
Cadastro e gestão exigem `webhooks:manage`. Eventos documentais exigem também
`documents:read`; conclusão de importação exige `documents:import`; eventos
de emissão exigem `documents:issue` ou, para cancelamento, `documents:cancel`
(regra única em `webhookEventScope`, usada pelo servidor e pelo console). Um
destino pode assinar todo o catálogo de eventos. Chaves só
operam dentro das próprias concessões. Humanos usam os helpers vigentes da
plataforma, incluindo concessões de empresa e controle do projeto. Login por
si só não autoriza gestão. Viewer e developer sem projeto concedido são negados.
Quem não é membro da organização do destino, ao chamar pelo id de um destino ou
de uma entrega, recebe `NOT_FOUND`, como para um id inexistente; a chave de
outra organização já recebia `NOT_FOUND`.
Após redução das concessões, a edição remove da seleção os eventos que não
podem mais ser assinados. Desativar exige gestão do webhook, sem exigir a
permissão de receber os eventos antigos quando a seleção permanece igual.
Desativar sem mudar mais nada não atualiza as épocas gravadas; quem as atualiza é
a edição que religa.
Qualquer mudança da seleção, mesmo inativa, e toda reativação conferem as
permissões dos eventos solicitados.

Projetos, empresas, ambientes e épocas de concessão são conferidos novamente
antes de cada envio. Revogar e conceder novamente não ressuscita um destino
antigo automaticamente; a edição autorizada atualiza suas concessões. O
`active` gravado continua `true` nesse intervalo, então a listagem do console
calcula no servidor o estado de entrega (`integrationStateOf`, o mesmo teste
de épocas do envio) e o Painel mostra "Precisa confirmar" com a ação que
salva o destino de novo (#1008). A REST devolve o `active` gravado: expor o
estado ali muda o schema do contrato publicado. Retirar um escopo de uma
concessão ativa não muda a época: o destino segue ativo e só os eventos daquele
escopo são recusados, que a listagem do console traz em `refusedEvents`
(#1059). Um envio já em trânsito não
pode ser recolhido depois de uma revogação.

Para uma [empresa arquivada](OPERATIONS.md#empresa-arquivada) (#1040), destino
novo é recusado com
`COMPANY_ARCHIVED` (409), depois da resposta à criação repetida. Salvar com
`active: true` um destino que não está entregando também é, e isso inclui o que
espera confirmação: o `active` gravado já é `true`, mas salvar é o que o faria
entregar. Assinar mais um evento também é. O resto da edição de um destino que
entrega, desligar, trocar o segredo, testar, reenviar e excluir seguem, porque a integração ainda recebe o fim do trabalho
já aceito. O painel oferece menos que o servidor: na empresa arquivada, só
desativar e excluir.

Há um limite de destinos ativos e outro de destinos não excluídos (ativos ou
desativados) por empresa e ambiente; passar de um deles, no cadastro ou ao
reativar um destino, responde `ENDPOINT_LIMIT` (409). O de ativos é o custo
da entrega: a transação do evento lê só os destinos ativos, pelo índice
`by_companyId_and_environment_and_deletedAt_and_active`, e um destino
desativado não gera entrega nem conta nele. O de não excluídos limita o que a
listagem lê. A métrica de webhook do monitor
([OBSERVABILITY.md](OBSERVABILITY.md)) lê só os destinos ativos do projeto,
os que entregam: um desativado ou excluído não esconde a entrega presa de um
ativo. Excluir um destino libera a vaga nos dois limites. Cadastro, edição,
exclusão, rotação, teste e reenvio usam o rate limiter existente. Não há
contador global por entrega.

### Exclusão

`POST /v1/webhook-endpoints/:id/delete`, com `{ expectedVersion }`, ou
"Excluir destino" no detalhe do console, com confirmação, exclui o destino.
O endereço público não encaminha `DELETE` (`METHOD_NOT_ALLOWED`), e a rota
segue o padrão das outras ações sobre um recurso, como a revogação de
exportação. A exclusão é lógica: o registro fica, com `deletedAt`, porque
entregas, tentativas e auditoria apontam para ele e o encerramento da
organização os expurga a partir dele (classe `closure` de
[RETENTION.md](RETENTION.md)). Na mesma transação o destino é desativado, o
segredo e o de uma coexistência em curso são apagados e a versão avança. Daí
em diante:

- nenhuma entrega pendente sai: a reivindicação pausa a entrega com
  `ACCESS_REVOKED` antes da rede, e a conferência imediatamente antes do envio
  recusa a tentativa já em andamento, cuja versão do destino ficou para trás, e a
  pausa com o mesmo código;
- eventos novos não criam entrega para ele;
- a listagem não o mostra, e a leitura, a edição, a rotação e o teste
  respondem `NOT_FOUND`;
- o histórico de entregas continua em `GET /v1/webhook-deliveries?endpointId=...`
  para quem gere o projeto; o reenvio responde `OPERATION_CONFLICT`;
- a auditoria registra `webhook.deleted`.

Repetir a exclusão de um destino já excluído devolve o mesmo destino
(`active: false`), sem erro, mesmo com a versão lida antes. Outra versão de um
destino ainda não excluído responde `ENDPOINT_CHANGED`. A exclusão exige
`webhooks:manage` como a edição; outra organização, outro projeto ou empresa
fora da concessão recebem `NOT_FOUND`. Em custódia fria ela responde
`ORGANIZATION_ARCHIVED`.

Segredos aleatórios aparecem somente na resposta de criação ou rotação. O
banco guarda AES-GCM, com ID do destino e versão como dados autenticados.
`FNFE_WEBHOOK_MASTER_KEY` é uma chave do deployment, diferente do segredo de
autenticação. O setup gera uma chave local exclusiva; operações remotas
precisam configurar a chave no cofre/env. Trocar essa chave sem recifrar os
registros torna os segredos indisponíveis.

Rotação permite uma coexistência limitada. Outra rotação é recusada
enquanto houver coexistência. Após o prazo, a chave antiga não assina, e uma
mutation agendada remove seu ciphertext. No receptor, copie o
`previousUntil` da resposta para `validUntil`; conservar um segredo antigo sem
prazo amplia sua confiança. O painel descarta o segredo ao fechar ou trocar de contexto.

## Transporte e recuperação

A URL do destino é escolhida pelo cliente, e a plataforma faz a requisição de
dentro da própria rede: sem defesa, um destino apontado para um endereço
interno ou de metadata da nuvem viraria um SSRF. Por isso o cadastro aceita só
HTTPS para um nome DNS público, sem IP literal, nomes locais, credenciais,
query string nem fragmento (as regras ficam em `lib/webhookNetwork.ts`); a
recusa responde `400 INVALID_REQUEST` com `error.field` igual a `url` (#314).
O cadastro valida só a sintaxe, porque o DNS pode mudar depois: cada conexão
resolve o nome de novo e recusa qualquer resposta privada, reservada,
loopback, link-local ou metadata, em IPv4 e IPv6, e o endereço aprovado é
fixado no `lookup` do socket. Sem essa fixação, um DNS que responde um IP
público na conferência e um interno na conexão (DNS rebinding) passaria. SNI e
validação TLS permanecem ativos, não há pool de sockets reutilizados nem
redirect seguido, e o teste sintético percorre exatamente esse transporte.

DNS e requisição compartilham um prazo. Corpo remoto nunca é persistido: o
histórico conserva HTTP, duração e uma mensagem fixa. Isso evita guardar XML,
segredos ou dados pessoais devolvidos por terceiros.

| Resultado                                  | Decisão                                          |
| ------------------------------------------ | ------------------------------------------------ |
| 2xx                                        | Entrega confirmada                               |
| 3xx e 4xx, exceto 429                      | Falha definitiva; corrigir destino e reenviar    |
| 429, 5xx e falha de rede                   | Retry limitado                                   |
| DNS/IP recusado ou assinatura indisponível | Falha visível, sem retry automático              |
| Envio desativado ou concessão revogada     | Pausa visível antes da rede                      |
| Lease vencida ou resposta perdida          | Nova tentativa do mesmo evento, com geração nova |
| Envio interrompido antes da requisição     | Pausa ou nova tentativa, sem incerteza           |

O backoff dobra a cada tentativa, com jitter e teto, e um ciclo dura cerca de
um dia, o que cobre um deploy longo ou uma queda de horas sem reenvio manual
(os números estão em `lib/webhook*` e no roteiro abaixo). `Retry-After` é
respeitado, com teto, e a data futura é persistida, sem action dormindo.
Resultado tardio de geração antiga ou lease vencida não altera a entrega
atual. A recuperação de fila também tem orçamento: um número pequeno de
respostas perdidas ou leases vencidas encerra a entrega com
`DELIVERY_UNCERTAIN`. A entrega que só espera vaga no Workpool não conta: a
recuperação pergunta ao Workpool pelo trabalho, e enquanto ele está pendente
ou rodando apenas confere de novo depois, sem limite de vezes (#802). Só o
trabalho que terminou sem reivindicar a entrega conta como perdido e volta a
ser agendado.

Só o worker que reivindicou a geração pode enviá-la. Quando a conferência
imediatamente antes do envio recusa, ele mesmo registra a tentativa como
`NOT_SENT`: nada chegou ao receptor, então não há incerteza nem recuperação a
contar (#1262). Se o destino não pode mais receber, a entrega pausa com o código
da reivindicação; se ele só mudou (qualquer edição avança a versão), ela volta à
fila na hora, sem gastar a tentativa do ciclo (prova:
`platform/convex/webhooks.test.ts` › "destino editado: diz que não saiu, libera a vaga, não gasta tentativa e sai uma vez em seguida").
A lease vencida antes do envio também é `NOT_SENT`, mas gasta a tentativa e
espera o backoff, para um worker sempre lento não repetir sem fim. Se a
recuperação chegou antes do aviso do worker, a tentativa fica
`DELIVERY_UNCERTAIN`: a geração já avançou e o aviso não a altera. Falha durante
a requisição, inclusive timeout, nunca é `NOT_SENT` (prova:
`platform/convex/webhooks.test.ts` › "falha durante a requisição continua falha de rede e gasta a tentativa, nunca NOT_SENT").

O Workpool tem poucas vagas no deployment, e cada destino cadastrado tem um
teto próprio de entregas com reserva, contando as que ainda aguardam no
Workpool (#810): um destino lento não ocupa todas as vagas. As demais esperam
fora do Workpool, sem consumir tentativa nem recuperação, e entra primeiro a
entrega pronta há mais tempo. O teto vale por cadastro, inclusive quando
vários apontam para a mesma URL; não há reserva por organização, então dois
destinos lentos da mesma organização podem ocupar as vagas globais.

Os reenvios manuais são poucos, cada um auditado e idempotente pela chave e
geração esperada. Podem reenviar inclusive uma entrega confirmada, avisando
ao operador que o efeito no consumidor precisa ser deduplicado.

`WEBHOOK_MODE=disabled` continua sendo o padrão dos worktrees e da validação.
Habilitar `https` é uma decisão operacional explícita para aquele deployment;
o publicador hospedado exige `https` nas atualizações (`release`) e `disabled`
somente no `bootstrap` ([deploy-producao.md](../operacao/deploy-producao.md)).
O runner da entrega de webhooks habilita apenas seu banco local sintético, usa
receptor temporário e restaura `disabled` no `finally`. Não altera os gates
fiscais. Um teste com transporte desativado fica pausado com
`DELIVERY_DISABLED`; não comprova entrega.

### Destino fora por dias

Roteiro para quando o receptor do cliente fica fora do ar por horas ou dias
(#693). O ponto de partida: depois de cerca de um dia sem resposta, **nenhuma
entrega volta sozinha** quando o destino é corrigido.

**O que acontece com as entregas.** Com o destino sem resposta (falha de
rede, 5xx ou 429 sem `Retry-After`), o ciclo de 16 tentativas espera 5, 10,
20, 40 segundos e assim por diante, dobrando até o teto de seis horas, mais o
jitter e a duração de cada tentativa, e acaba em cerca de um dia. Um destino
que volta nesse prazo recebe as entregas pendentes sozinho, na próxima
tentativa agendada de cada uma: até seis horas, mais o jitter, depois de voltar.
Se o receptor já voltou, o Painel, a REST e o SDK permitem reenviar em
`retry_wait`, além de `failed`, `paused` e `delivered`. O reenvio consome um
dos três reenvios da entrega e inicia um ciclo agora, mesmo antes do prazo de
`Retry-After`. O reenvio pede o cancelamento do trabalho pendente no Workpool
e volta a disputar a vaga. A nova geração invalida a tentativa anterior mesmo
se o trabalho já tiver saído da fila. Se a tentativa
automática já começou, o reenvio retorna `OPERATION_CONFLICT`.
Esgotadas as tentativas automáticas, a
entrega fica `failed` com o código da última tentativa
(`NETWORK_ERROR`, `HTTP_5xx`, `HTTP_429`, `DELIVERY_UNCERTAIN` ou, raro, `NOT_SENT`); um 3xx ou
4xx (exceto 429) falha já na primeira tentativa, com `HTTP_<status>`. Cada
evento novo do período cria a sua entrega, que falha do mesmo jeito. `paused` não é
este caso: pausa é envio desativado, concessão revogada ou limite de uso.

**Antes de uma parada prevista.** Se o receptor ainda responde (página de
manutenção, proxy), responda `503` ou `429` com `Retry-After`: cada tentativa
espera até 24 horas, e as 16 tentativas cobrem até cerca de 15 dias sem
reenvio manual. Não desative o destino para a parada: com o destino desligado
os eventos novos não criam entrega para ele, e nada do período poderá ser
reenviado.

**O que o cliente faz, com o destino de volta.**

1. Confirme que o receptor responde 2xx e verifica a assinatura com o teste
   sintético (`POST /v1/webhook-endpoints/:id/test`, ou "Enviar teste sintético" no
   detalhe do destino no console).
2. Liste as entregas do destino, da mais nova para a mais antiga:
   `GET /v1/webhook-deliveries?endpointId=...&limit=50&cursor=...`
   (`client.webhooks.listDeliveries`), ou o histórico do destino em
   `/app/:organizacao/developer/webhooks/:projeto?company=...&endpoint=...`.
   Pare ao passar do começo da parada (`createdAt`).
3. Para cada item com `state` `failed` e `canRetry` verdadeiro, reenvie com
   `POST /v1/webhook-deliveries/:id/retry`, corpo
   `{ "expectedGeneration": <generation do item> }` e `Idempotency-Key`
   estável para aquele item e geração, como `resend-<id>-<generation>`
   (`client.webhooks.retryDelivery`). No console é o botão "Reenviar entrega".
   Uma resposta perdida se repete com a mesma chave e devolve a mesma entrega,
   sem outro reenvio. O teto é de cinco reenvios por minuto por destino
   (`RATE_LIMITED`): espere o minuto e siga.
4. Uma entrega com os três reenvios gastos (`canRetry` falso, `resends` 3) não
   volta mais pelo webhook. Leia o estado atual pela API, como
   `GET /v1/documents/{id}` ou `GET /v1/issuances/{id}`, ou liste os
   documentos do período.

**Por que o reenvio não duplica efeito no receptor.** O reenvio é da mesma
entrega: mesmo `eventId` (`X-Fnfe-Event-Id`), mesmo `deliveryId` e os mesmos
bytes do corpo; só o timestamp e a assinatura são novos (prova:
`platform/convex/webhooks.test.ts` › "retries a failed attempt with the same
event bytes and identity, verifiable by the receiver"). O receptor que grava o
`eventId` junto com o efeito, como `examples/webhook-receiver.mjs`, responde
2xx a um evento já visto sem repetir o efeito. A ordem não é garantida: o
reenvio de um evento antigo pode chegar depois de um novo do mesmo recurso, e
o receptor descarta o que tiver `X-Fnfe-Resource-Version` menor que a versão
que já guardou.

**O que a Freecorps faz.** `bunx convex run operatorSummary:stopped` traz em
`webhooks.failed` as últimas 200 entregas com falha contadas por código, com a
data em que a mais recente teve a última tentativa agendada; uma onda de
`NETWORK_ERROR` ou `HTTP_5xx` é sinal de destino fora. A consulta não diz de
qual organização é, por desenho ([OPERATIONS.md](OPERATIONS.md#varredura-e-alertas-de-operação)). O cliente
fica sabendo pelo monitor de webhook em `/app/:organizacao/operations`, que
mede a idade da entrega pendente mais antiga, inclusive `failed` e `paused`
([OBSERVABILITY.md](OBSERVABILITY.md)), ou pelo próprio receptor. A Freecorps
não reenvia nem edita entregas pelo cliente: o reenvio é uma ação auditada do
projeto. No suporte, o cliente informa a referência de suporte da entrega
(`deliveryId`), que o console mostra em cada item do histórico.

## REST e painel

As rotas estão na [referência REST](../v1.0/API-REFERENCE.md). Todas exigem
`Authorization: Bearer ...` e `X-Environment` igual ao ambiente da chave
(`sandbox` ou `production`); outro valor responde `ENVIRONMENT_DENIED`. O
destino nasce no ambiente da chave.

Teste e reenvio exigem `Idempotency-Key`. O cadastro aceita a chave como
opcional, no mesmo formato, para não quebrar quem já cadastra sem ela; a
chave fora do formato, antes ignorada, recusa o cadastro com 400
`INVALID_REQUEST` (`IDEMPOTENCY_KEY_INVALID`), e o cabeçalho vazio vale como
ausente. O SDK
não a exige e, desde a 0.4.0, só repete sozinho o cadastro que a leva. Com a
chave, única por projeto, um cadastro repetido com o mesmo pedido (empresa, ambiente, nome, URL e eventos,
em qualquer ordem) devolve o mesmo destino e o segredo daquele cadastro,
decifrado do registro, sem criar outro destino nem outro segredo; a
repetição confere o acesso atual antes de responder. Outro pedido com a
mesma chave responde `IDEMPOTENCY_CONFLICT`. Depois de rotacionar ou excluir
o destino, a repetição responde `ENDPOINT_CHANGED`: o segredo de uma rotação
só aparece na resposta dela. A mesma chave em outro projeto cria o destino
daquele projeto. Sem a chave, cada cadastro cria um destino; se a resposta
se perder, confira os destinos existentes antes de cadastrar outro. A
chave está declarada no OpenAPI desde o 10.0.0; o 9.0.0 publicado não a cita
([SDK.md](../v1.0/SDK.md#versionamento)). Edição, exclusão e rotação usam
versão esperada, portanto uma resposta perdida requer consultar metadados
antes de nova ação; o segredo da rotação não pode ser recuperado. Teste e
reenvio mantêm a identidade quando repetidos. Alterar a URL muda as próximas
conexões. A seleção de eventos vale para novos eventos; entregas existentes preservam o corpo e o destino lógico
escolhido ao criar a outbox. Desativar o destino pausa entregas pendentes.

No console, `/app/:organizacao/developer/webhooks/:projeto` guarda empresa,
ambiente e destino na URL (`?company=...&env=...&endpoint=...`). IDs inválidos
ou de outro contexto mostram indisponibilidade. As queries são assinaturas
Convex; o histórico muda quando o servidor persiste tentativa, backoff, pausa
ou confirmação. O formulário conserva a versão do destino no momento em que a
edição começa: se outra pessoa alterar o destino, salvar o rascunho antigo
retorna conflito.

### Organização arquivada

Com a organização em custódia fria, do congelamento ao fim da reidratação
([ADR 0009, §§2-3](../adr/0009-custodia-fria-de-organizacoes-abertas.md#3-estado-arquivado-e-recusa-de-admissões)),
a chave e o console mantêm três ações: listar os destinos
(`GET /v1/webhook-endpoints?companyId=...`, cobrada em `restReads`),
desligar um destino (`PATCH /v1/webhook-endpoints/:id` com `active: false` e
`name`, `url` e `events` iguais aos atuais) e rotacionar o segredo. Elas
passam por um caminho próprio (`keptWebhookAccess` e `keptEndpointAccess`, em
`lib/webhookAccess.ts`), que confere chave ou membro, projeto ativo, empresa
e a concessão com `webhooks:manage` no ambiente, sem a recusa do arquivo e
sem ler dado fiscal. O `PATCH` que liga o destino ou muda outro campo, a
leitura de um destino (`GET /v1/webhook-endpoints/:id`), a exclusão, o teste,
as entregas e o reenvio respondem `ORGANIZATION_ARCHIVED` (409). As demais rotas da API
continuam recusadas por `companyScopeAccess`, que não perde a recusa: uma
repetição idempotente responde o arquivo antes de ler o registro. Uma chave de
outra organização não alcança esse caminho e recebe `NOT_FOUND`.

A reidratação da organização aberta (ADR 0009, §5) não enfileira eventos:
nada do histórico é entregue de novo, e a integração lê o estado atual pela
API. Os eventos já registrados no outbox continuam com os IDs anteriores.

Depois da reativação, um evento novo de documento, importação ou emissão que
voltou do arquivo traz em `resource.id` o ID atual e em `resource.originalId`
o primeiro ID do recurso (ADR 0009, §6), para o receptor que deduplica pelo ID
reconhecer o recurso que já conhece. Um recurso nunca arquivado e as conexões
de captura, que mantêm o ID, não têm o campo. O envelope continua na versão
`1`: `verifyWebhook` aceita `originalId` ausente ou um texto não vazio e
diferente de `resource.id`, recusa com `BODY_INVALID` um valor vazio ou igual
a `resource.id`, e um verificador anterior ignora o campo.

## Verificar

```powershell
bun run -- vp test run platform/convex/webhooks.test.ts packages/contracts/webhooks.test.ts platform/convex/lib/webhookNetwork.test.ts
node --experimental-strip-types scripts/contracts/prove-webhook-contract.mjs
node --experimental-strip-types scripts/proofs/prove-webhooks.mjs
```

O último comando exige o worktree `--app platform` em execução e Chromium do
Playwright. Defina `FNFE_PROOF_CLOUDFLARED` com o caminho do binário oficial
`cloudflared`, ou coloque-o em `.ci-results/73/cloudflared.exe`. O runner abre
um [Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)
somente para o receptor sintético. Não publica o console ou o backend. O
receptor recusa assinaturas inválidas e não serve arquivos locais.

Os vetores sintéticos versionados de produtor/consumidor estão em
`packages/contracts/fixtures/webhooks.json`. O runner do receptor também
confere a persistência da deduplicação após reabrir o SQLite; o receptor de
referência requer `node:sqlite`. O SDK exporta o mesmo verificador
([SDK.md](../v1.0/SDK.md)), e `examples/sdk-webhook-receiver.mjs` acrescenta
consulta documental autenticada antes de persistir o efeito e guarda o
intervalo de `connection.history_limited`.
