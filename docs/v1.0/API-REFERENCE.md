# Referência REST gerada

Gerada por `bun run contracts:generate`. Edite `packages/contracts/src/external.ts`; resumo, descrição e exemplo de cada operação ficam em `packages/contracts/src/operationDocs.ts`.

| Operação SDK                 | Resumo                              | Método do SDK                                    | Método | Rota                                                    | Escopo                                    | Repetição automática |
| ---------------------------- | ----------------------------------- | ------------------------------------------------ | ------ | ------------------------------------------------------- | ----------------------------------------- | -------------------- |
| downloadExportPart           | Baixar parte da exportação          | —                                                | GET    | `/v1/export-download`                                   | ticket privado com acesso revalidado      | never                |
| uploadImport                 | Enviar arquivo                      | —                                                | POST   | `/v1/import-upload`                                     | ticket de upload                          | never                |
| downloadOriginal             | Baixar XML original                 | `client.documents.downloadOriginal`              | GET    | `/v1/document-artifacts/{artifactId}/original`          | documents:read                            | never                |
| downloadDanfe                | Baixar DANFE                        | `client.documents.downloadDanfe`                 | GET    | `/v1/documents/{documentId}/danfe`                      | documents:read                            | never                |
| downloadNfeIssuanceArtifact  | Baixar XML da emissão de NF-e       | `client.nfes.downloadIssuanceArtifact`           | GET    | `/v1/nfe-issuances/{issuanceId}/artifacts/{artifactId}` | nfe:issue ou nfe:cancel                   | never                |
| downloadIssuanceArtifact     | Baixar arquivo da emissão           | `client.issuances.downloadArtifact`              | GET    | `/v1/issuances/{issuanceId}/artifacts/{artifactId}`     | documents:issue ou documents:cancel       | never                |
| createExport                 | Criar exportação                    | `client.exports.create`                          | POST   | `/v1/exports`                                           | documents:read                            | idempotent           |
| getExport                    | Consultar exportação                | `client.exports.get`                             | GET    | `/v1/exports/{exportId}`                                | documents:read                            | read                 |
| exportParts                  | Listar partes da exportação         | `client.exports.parts`                           | GET    | `/v1/exports/{exportId}/parts`                          | documents:read                            | read                 |
| revokeExport                 | Revogar exportação                  | `client.exports.revoke`                          | POST   | `/v1/exports/{exportId}/revoke`                         | documents:read                            | never                |
| exportTicket                 | Gerar ticket de download            | `client.exports.ticket`                          | POST   | `/v1/export-parts/{partId}/ticket`                      | documents:read                            | never                |
| controlCapture               | Controlar captura de NF-e           | `client.connections.controlCapture`              | POST   | `/v1/connections/nfe`                                   | connections:write                         | never                |
| getCapture                   | Consultar captura de NF-e           | `client.connections.getCapture`                  | GET    | `/v1/connections/nfe`                                   | connections:read                          | read                 |
| recoverCapture               | Recuperar NF-e pela chave           | `client.connections.recoverCapture`              | POST   | `/v1/connections/nfe/recover`                           | connections:write                         | idempotent           |
| controlCteCapture            | Controlar captura de CT-e           | `client.connections.controlCteCapture`           | POST   | `/v1/connections/cte`                                   | connections:write                         | never                |
| getCteCapture                | Consultar captura de CT-e           | `client.connections.getCteCapture`               | GET    | `/v1/connections/cte`                                   | connections:read                          | read                 |
| controlNfseCapture           | Controlar captura de NFS-e          | `client.connections.controlNfseCapture`          | POST   | `/v1/connections/nfse`                                  | connections:write                         | never                |
| getNfseCapture               | Consultar captura de NFS-e          | `client.connections.getNfseCapture`              | GET    | `/v1/connections/nfse`                                  | connections:read                          | read                 |
| getRegistry                  | Consultar cadastro de CNPJ          | `client.registry.get`                            | GET    | `/v1/registry/cnpj/{cnpj}`                              | registry:read                             | read                 |
| refreshRegistry              | Atualizar cadastro de CNPJ          | `client.registry.refresh`                        | POST   | `/v1/registry/cnpj/{cnpj}/refresh`                      | registry:read                             | idempotent           |
| listMunicipalities           | Listar municípios                   | `client.references.listMunicipalities`           | GET    | `/v1/references/municipalities`                         | references:read                           | read                 |
| getMunicipality              | Consultar município                 | `client.references.getMunicipality`              | GET    | `/v1/references/municipalities/{code}`                  | references:read                           | read                 |
| listNcm                      | Listar NCM                          | `client.references.listNcm`                      | GET    | `/v1/references/ncm`                                    | references:read                           | read                 |
| getNcm                       | Consultar NCM                       | `client.references.getNcm`                       | GET    | `/v1/references/ncm/{code}`                             | references:read                           | read                 |
| listCfop                     | Listar CFOP                         | `client.references.listCfop`                     | GET    | `/v1/references/cfop`                                   | references:read                           | read                 |
| getCfop                      | Consultar CFOP                      | `client.references.getCfop`                      | GET    | `/v1/references/cfop/{code}`                            | references:read                           | read                 |
| listCstIbsCbs                | Listar CST do IBS e da CBS          | `client.references.listCstIbsCbs`                | GET    | `/v1/references/cst-ibs-cbs`                            | references:read                           | read                 |
| getCstIbsCbs                 | Consultar CST do IBS e da CBS       | `client.references.getCstIbsCbs`                 | GET    | `/v1/references/cst-ibs-cbs/{code}`                     | references:read                           | read                 |
| listCstIbsCbsClassifications | Listar classificações de um CST     | `client.references.listCstIbsCbsClassifications` | GET    | `/v1/references/cst-ibs-cbs/{code}/classifications`     | references:read                           | read                 |
| listCClassTrib               | Listar cClassTrib                   | `client.references.listCClassTrib`               | GET    | `/v1/references/cclasstrib`                             | references:read                           | read                 |
| getCClassTrib                | Consultar cClassTrib                | `client.references.getCClassTrib`                | GET    | `/v1/references/cclasstrib/{code}`                      | references:read                           | read                 |
| listCCredPres                | Listar cCredPres                    | `client.references.listCCredPres`                | GET    | `/v1/references/ccredpres`                              | references:read                           | read                 |
| getCCredPres                 | Consultar cCredPres                 | `client.references.getCCredPres`                 | GET    | `/v1/references/ccredpres/{code}`                       | references:read                           | read                 |
| listCompanies                | Listar empresas                     | `client.companies.list`                          | GET    | `/v1/companies`                                         | companies:read                            | read                 |
| getCompany                   | Consultar empresa                   | `client.companies.get`                           | GET    | `/v1/companies/{companyId}`                             | companies:read                            | read                 |
| reserveImport                | Reservar importação                 | `client.imports.reserve`                         | POST   | `/v1/imports`                                           | documents:import                          | idempotent           |
| getImport                    | Consultar importação                | `client.imports.get`                             | GET    | `/v1/imports/{importId}`                                | documents:import                          | read                 |
| createUpload                 | Criar ticket de envio               | `client.imports.createUpload`                    | POST   | `/v1/imports/{importId}/files/{fileId}/upload`          | documents:import                          | never                |
| confirmImport                | Confirmar arquivo                   | `client.imports.confirm`                         | POST   | `/v1/imports/{importId}/files/{fileId}/confirm`         | documents:import                          | never                |
| reprocessImport              | Reprocessar arquivo                 | `client.imports.reprocess`                       | POST   | `/v1/imports/{importId}/files/{fileId}/reprocess`       | documents:import                          | idempotent           |
| importHistory                | Histórico do arquivo                | `client.imports.history`                         | GET    | `/v1/imports/{importId}/files/{fileId}/history`         | documents:import                          | read                 |
| getOperation                 | Consultar operação                  | `client.operations.get`                          | GET    | `/v1/operations/{operationId}`                          | escopo da operação                        | read                 |
| pauseOperation               | Pausar operação                     | `client.operations.pause`                        | POST   | `/v1/operations/{operationId}/pause`                    | escopo da operação                        | never                |
| retryOperation               | Repetir operação                    | `client.operations.retry`                        | POST   | `/v1/operations/{operationId}/retry`                    | escopo da operação                        | never                |
| listDocuments                | Listar documentos                   | `client.documents.list`                          | GET    | `/v1/documents`                                         | documents:read                            | read                 |
| getDocument                  | Consultar documento                 | `client.documents.get`                           | GET    | `/v1/documents/{documentId}`                            | documents:read                            | read                 |
| documentJson                 | Documento em JSON                   | `client.documents.json`                          | GET    | `/v1/documents/{documentId}/json`                       | documents:read                            | read                 |
| documentItems                | Itens do documento                  | `client.documents.items`                         | GET    | `/v1/documents/{documentId}/items`                      | documents:read                            | read                 |
| documentEvents               | Eventos do documento                | `client.documents.events`                        | GET    | `/v1/documents/{documentId}/events`                     | documents:read                            | read                 |
| documentVersions             | Versões do documento                | `client.documents.versions`                      | GET    | `/v1/documents/{documentId}/versions`                   | documents:read                            | read                 |
| documentFiles                | Arquivos do documento               | `client.documents.files`                         | GET    | `/v1/documents/{documentId}/files`                      | documents:read                            | read                 |
| listArtifacts                | Listar artefatos                    | `client.documents.listArtifacts`                 | GET    | `/v1/document-artifacts`                                | documents:read                            | read                 |
| reprocessDocument            | Reprocessar documento               | `client.documents.reprocess`                     | POST   | `/v1/documents/{documentId}/reprocess`                  | documents:read e documents:import         | idempotent           |
| createIssuance               | Emitir NFS-e                        | `client.issuances.create`                        | POST   | `/v1/issuances`                                         | documents:issue                           | idempotent           |
| listIssuances                | Listar emissões                     | `client.issuances.list`                          | GET    | `/v1/issuances`                                         | documents:issue ou documents:cancel       | read                 |
| getIssuance                  | Consultar emissão                   | `client.issuances.get`                           | GET    | `/v1/issuances/{issuanceId}`                            | documents:issue ou documents:cancel       | read                 |
| getIssuanceReadiness         | Consultar prontidão da emissão      | `client.issuances.getReadiness`                  | GET    | `/v1/issuance-readiness`                                | documents:issue                           | read                 |
| cancelNfeIssuance            | Cancelar NF-e                       | `client.nfes.cancelIssuance`                     | POST   | `/v1/nfe-issuances/{issuanceId}/cancellation`           | nfe:cancel                                | idempotent           |
| voidNfeIssuance              | Inutilizar número de NF-e rejeitada | `client.nfes.voidIssuance`                       | POST   | `/v1/nfe-issuances/{issuanceId}/voiding`                | nfe:cancel                                | idempotent           |
| cancelIssuance               | Cancelar NFS-e                      | `client.issuances.cancel`                        | POST   | `/v1/issuances/{issuanceId}/cancellation`               | documents:cancel                          | idempotent           |
| createNfeIssuance            | Emitir NF-e                         | `client.nfes.createIssuance`                     | POST   | `/v1/nfe-issuances`                                     | nfe:issue                                 | idempotent           |
| listNfeIssuances             | Listar emissões de NF-e             | `client.nfes.listIssuances`                      | GET    | `/v1/nfe-issuances`                                     | nfe:issue ou nfe:cancel                   | read                 |
| getNfeIssuance               | Consultar emissão de NF-e           | `client.nfes.getIssuance`                        | GET    | `/v1/nfe-issuances/{issuanceId}`                        | nfe:issue ou nfe:cancel                   | read                 |
| listWebhookEndpoints         | Listar destinos                     | `client.webhooks.listEndpoints`                  | GET    | `/v1/webhook-endpoints`                                 | webhooks:manage                           | read                 |
| createWebhookEndpoint        | Criar destino                       | `client.webhooks.createEndpoint`                 | POST   | `/v1/webhook-endpoints`                                 | webhooks:manage e o escopo de cada evento | with-key             |
| getWebhookEndpoint           | Consultar destino                   | `client.webhooks.getEndpoint`                    | GET    | `/v1/webhook-endpoints/{endpointId}`                    | webhooks:manage                           | read                 |
| editWebhookEndpoint          | Editar destino                      | `client.webhooks.editEndpoint`                   | PATCH  | `/v1/webhook-endpoints/{endpointId}`                    | webhooks:manage e o escopo de cada evento | never                |
| rotateWebhookSecret          | Rotacionar segredo                  | `client.webhooks.rotateSecret`                   | POST   | `/v1/webhook-endpoints/{endpointId}/rotate-secret`      | webhooks:manage                           | never                |
| deleteWebhookEndpoint        | Excluir destino                     | `client.webhooks.deleteEndpoint`                 | POST   | `/v1/webhook-endpoints/{endpointId}/delete`             | webhooks:manage                           | never                |
| testWebhookEndpoint          | Testar destino                      | `client.webhooks.testEndpoint`                   | POST   | `/v1/webhook-endpoints/{endpointId}/test`               | webhooks:manage                           | idempotent           |
| listWebhookDeliveries        | Listar entregas                     | `client.webhooks.listDeliveries`                 | GET    | `/v1/webhook-deliveries`                                | webhooks:manage                           | read                 |
| retryWebhookDelivery         | Reenviar entrega                    | `client.webhooks.retryDelivery`                  | POST   | `/v1/webhook-deliveries/{deliveryId}/retry`             | webhooks:manage                           | idempotent           |
| getCapabilities              | Consultar capacidades               | `client.capabilities.get`                        | GET    | `/v1/capabilities`                                      | chave válida                              | read                 |

## Paginação

Toda lista responde `data.page` com `data.nextCursor`, exceto quatro anteriores à regra, que mantêm o formato com que foram publicadas: mudá-las quebraria quem já integra, e elas só mudam numa versão major que precise quebrar por outro motivo (#887). As paginadas recebem `cursor` e `limit` (de 1 a 50, ou o máximo menor da rota) e devolvem o cursor `null` na última página. Uma página pode trazer menos itens que `limit`, até nenhum, e ainda ter a seguinte: o fim é só o cursor `null`.

### `data.page` e `data.nextCursor`

A página fica em `data.page` e o cursor da próxima em `data.nextCursor`.

```json
{ "data": { "page": [ ... ], "nextCursor": "..." }, "requestId": "..." }
```

`exportParts`, `listMunicipalities`, `listNcm`, `listCfop`, `listCstIbsCbs`, `listCstIbsCbsClassifications`, `listCClassTrib`, `listCCredPres`, `listDocuments`, `documentItems`, `documentEvents`, `documentVersions`, `documentFiles`, `listArtifacts`, `listIssuances`, `listNfeIssuances`.

### `data` como lista e `nextCursor` ao lado de `data`

`data` é a própria lista e o cursor fica na raiz da resposta, fora de `data`.

```json
{ "data": [ ... ], "nextCursor": "...", "requestId": "..." }
```

`listCompanies`.

### `data.items` e `data.nextCursor`

A página fica em `data.items`, não em `data.page`; o cursor, em `data.nextCursor`.

```json
{ "data": { "items": [ ... ], "nextCursor": "..." }, "requestId": "..." }
```

`listWebhookDeliveries`.

### `data` como lista, sem cursor

A resposta traz a lista inteira em `data`, sem `cursor` nem `limit`.

```json
{ "data": [ ... ], "requestId": "..." }
```

`importHistory`, `listWebhookEndpoints`.

Schemas completos, opcionais, limites, descrições, exemplos e respostas estão em [openapi.json](openapi.json).
