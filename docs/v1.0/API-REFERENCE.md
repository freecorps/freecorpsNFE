# Referência REST gerada

Gerada por `bun run contracts:generate`. Edite `packages/contracts/src/external.ts`.

| Operação SDK                 | Método do SDK                                    | Método | Rota                                                | Escopo                               | Retry automático |
| ---------------------------- | ------------------------------------------------ | ------ | --------------------------------------------------- | ------------------------------------ | ---------------- |
| downloadExportPart           | —                                                | GET    | `/v1/export-download`                               | ticket privado com acesso revalidado | never            |
| uploadImport                 | —                                                | POST   | `/v1/import-upload`                                 | ticket de upload                     | never            |
| downloadOriginal             | `client.documents.downloadOriginal`              | GET    | `/v1/document-artifacts/{artifactId}/original`      | documents:read                       | never            |
| downloadDanfe                | `client.documents.downloadDanfe`                 | GET    | `/v1/documents/{documentId}/danfe`                  | documents:read                       | never            |
| downloadIssuanceArtifact     | `client.issuances.downloadArtifact`              | GET    | `/v1/issuances/{issuanceId}/artifacts/{artifactId}` | documents:issue ou documents:cancel  | never            |
| createExport                 | `client.exports.create`                          | POST   | `/v1/exports`                                       | documents:read                       | idempotent       |
| getExport                    | `client.exports.get`                             | GET    | `/v1/exports/{exportId}`                            | documents:read                       | read             |
| exportParts                  | `client.exports.parts`                           | GET    | `/v1/exports/{exportId}/parts`                      | documents:read                       | read             |
| revokeExport                 | `client.exports.revoke`                          | POST   | `/v1/exports/{exportId}/revoke`                     | documents:read                       | never            |
| exportTicket                 | `client.exports.ticket`                          | POST   | `/v1/export-parts/{partId}/ticket`                  | documents:read                       | never            |
| controlCapture               | `client.connections.controlCapture`              | POST   | `/v1/connections/nfe`                               | connections:write                    | never            |
| getCapture                   | `client.connections.getCapture`                  | GET    | `/v1/connections/nfe`                               | connections:read                     | read             |
| recoverCapture               | `client.connections.recoverCapture`              | POST   | `/v1/connections/nfe/recover`                       | connections:write                    | idempotent       |
| getRegistry                  | `client.registry.get`                            | GET    | `/v1/registry/cnpj/{cnpj}`                          | registry:read                        | read             |
| refreshRegistry              | `client.registry.refresh`                        | POST   | `/v1/registry/cnpj/{cnpj}/refresh`                  | registry:read                        | idempotent       |
| listMunicipalities           | `client.references.listMunicipalities`           | GET    | `/v1/references/municipalities`                     | references:read                      | read             |
| getMunicipality              | `client.references.getMunicipality`              | GET    | `/v1/references/municipalities/{code}`              | references:read                      | read             |
| listNcm                      | `client.references.listNcm`                      | GET    | `/v1/references/ncm`                                | references:read                      | read             |
| getNcm                       | `client.references.getNcm`                       | GET    | `/v1/references/ncm/{code}`                         | references:read                      | read             |
| listCfop                     | `client.references.listCfop`                     | GET    | `/v1/references/cfop`                               | references:read                      | read             |
| getCfop                      | `client.references.getCfop`                      | GET    | `/v1/references/cfop/{code}`                        | references:read                      | read             |
| listCstIbsCbs                | `client.references.listCstIbsCbs`                | GET    | `/v1/references/cst-ibs-cbs`                        | references:read                      | read             |
| getCstIbsCbs                 | `client.references.getCstIbsCbs`                 | GET    | `/v1/references/cst-ibs-cbs/{code}`                 | references:read                      | read             |
| listCstIbsCbsClassifications | `client.references.listCstIbsCbsClassifications` | GET    | `/v1/references/cst-ibs-cbs/{code}/classifications` | references:read                      | read             |
| listCClassTrib               | `client.references.listCClassTrib`               | GET    | `/v1/references/cclasstrib`                         | references:read                      | read             |
| getCClassTrib                | `client.references.getCClassTrib`                | GET    | `/v1/references/cclasstrib/{code}`                  | references:read                      | read             |
| listCCredPres                | `client.references.listCCredPres`                | GET    | `/v1/references/ccredpres`                          | references:read                      | read             |
| getCCredPres                 | `client.references.getCCredPres`                 | GET    | `/v1/references/ccredpres/{code}`                   | references:read                      | read             |
| listCompanies                | `client.companies.list`                          | GET    | `/v1/companies`                                     | companies:read                       | read             |
| getCompany                   | `client.companies.get`                           | GET    | `/v1/companies/{companyId}`                         | companies:read                       | read             |
| reserveImport                | `client.imports.reserve`                         | POST   | `/v1/imports`                                       | documents:import                     | idempotent       |
| getImport                    | `client.imports.get`                             | GET    | `/v1/imports/{importId}`                            | documents:import                     | read             |
| createUpload                 | `client.imports.createUpload`                    | POST   | `/v1/imports/{importId}/files/{fileId}/upload`      | documents:import                     | never            |
| confirmImport                | `client.imports.confirm`                         | POST   | `/v1/imports/{importId}/files/{fileId}/confirm`     | documents:import                     | never            |
| reprocessImport              | `client.imports.reprocess`                       | POST   | `/v1/imports/{importId}/files/{fileId}/reprocess`   | documents:import                     | idempotent       |
| importHistory                | `client.imports.history`                         | GET    | `/v1/imports/{importId}/files/{fileId}/history`     | documents:import                     | read             |
| getOperation                 | `client.operations.get`                          | GET    | `/v1/operations/{operationId}`                      | escopo da operação                   | read             |
| pauseOperation               | `client.operations.pause`                        | POST   | `/v1/operations/{operationId}/pause`                | escopo da operação                   | never            |
| retryOperation               | `client.operations.retry`                        | POST   | `/v1/operations/{operationId}/retry`                | escopo da operação                   | never            |
| listDocuments                | `client.documents.list`                          | GET    | `/v1/documents`                                     | documents:read                       | read             |
| getDocument                  | `client.documents.get`                           | GET    | `/v1/documents/{documentId}`                        | documents:read                       | read             |
| documentJson                 | `client.documents.json`                          | GET    | `/v1/documents/{documentId}/json`                   | documents:read                       | read             |
| documentItems                | `client.documents.items`                         | GET    | `/v1/documents/{documentId}/items`                  | documents:read                       | read             |
| documentEvents               | `client.documents.events`                        | GET    | `/v1/documents/{documentId}/events`                 | documents:read                       | read             |
| documentVersions             | `client.documents.versions`                      | GET    | `/v1/documents/{documentId}/versions`               | documents:read                       | read             |
| documentFiles                | `client.documents.files`                         | GET    | `/v1/documents/{documentId}/files`                  | documents:read                       | read             |
| listArtifacts                | `client.documents.listArtifacts`                 | GET    | `/v1/document-artifacts`                            | documents:read                       | read             |
| reprocessDocument            | `client.documents.reprocess`                     | POST   | `/v1/documents/{documentId}/reprocess`              | documents:import                     | idempotent       |
| createIssuance               | `client.issuances.create`                        | POST   | `/v1/issuances`                                     | documents:issue                      | idempotent       |
| listIssuances                | `client.issuances.list`                          | GET    | `/v1/issuances`                                     | documents:issue ou documents:cancel  | read             |
| getIssuance                  | `client.issuances.get`                           | GET    | `/v1/issuances/{issuanceId}`                        | documents:issue ou documents:cancel  | read             |
| cancelIssuance               | `client.issuances.cancel`                        | POST   | `/v1/issuances/{issuanceId}/cancellation`           | documents:cancel                     | idempotent       |
| listWebhookEndpoints         | `client.webhooks.listEndpoints`                  | GET    | `/v1/webhook-endpoints`                             | webhooks:manage                      | read             |
| createWebhookEndpoint        | `client.webhooks.createEndpoint`                 | POST   | `/v1/webhook-endpoints`                             | webhooks:manage                      | never            |
| getWebhookEndpoint           | `client.webhooks.getEndpoint`                    | GET    | `/v1/webhook-endpoints/{endpointId}`                | webhooks:manage                      | read             |
| editWebhookEndpoint          | `client.webhooks.editEndpoint`                   | PATCH  | `/v1/webhook-endpoints/{endpointId}`                | webhooks:manage                      | never            |
| rotateWebhookSecret          | `client.webhooks.rotateSecret`                   | POST   | `/v1/webhook-endpoints/{endpointId}/rotate-secret`  | webhooks:manage                      | never            |
| testWebhookEndpoint          | `client.webhooks.testEndpoint`                   | POST   | `/v1/webhook-endpoints/{endpointId}/test`           | webhooks:manage                      | idempotent       |
| listWebhookDeliveries        | `client.webhooks.listDeliveries`                 | GET    | `/v1/webhook-deliveries`                            | webhooks:manage                      | read             |
| retryWebhookDelivery         | `client.webhooks.retryDelivery`                  | POST   | `/v1/webhook-deliveries/{deliveryId}/retry`         | webhooks:manage                      | idempotent       |
| getCapabilities              | `client.capabilities.get`                        | GET    | `/v1/capabilities`                                  | chave válida                         | read             |

Schemas completos, opcionais, limites e respostas estão em [openapi.json](openapi.json).
