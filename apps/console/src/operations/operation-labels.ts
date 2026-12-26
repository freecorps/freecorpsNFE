/**
 * Rótulos em pt-BR para a trilha de `operationalAudit`. O servidor grava códigos estáveis
 * (`operation.TRANSPORT_UNCERTAIN`, `export.requested`); a tela mostra o título e mantém o
 * código bruto em "Detalhes técnicos" e no filtro por ação. O título nunca é o código: uma ação
 * sem título conhecido aparece como "Ação sem título no painel", com o código ao lado, para a
 * lacuna ficar visível. `operation-labels.test.ts` confere que toda ação gravada pelo backend
 * tem título.
 */
import { captureCause } from "../../../../platform/convex/lib/captureMessages";
import { importCodeMessages } from "../imports/import-messages";
import { nfeCodes } from "../issuance/nfe-codes";
import { nfseCodeText } from "../issuance/nfse-codes";
import { attemptText } from "../webhooks/delivery-codes";
import { authorityStatusText, codeLabel, codes } from "./operation-codes";

export { codeLabel };
const actions: Record<string, string> = {
  "organization.created": "Organização criada",
  "organization.updated": "Organização atualizada",
  "organization.closure-requested": "Encerramento da organização solicitado",
  "organization.terms-accepted": "Termos de uso aceitos",
  "organization.kept-active": "Organização mantida ativa",
  "member.role-changed": "Papel de membro alterado",
  "member.removed": "Membro removido",
  "member.joined": "Membro entrou na organização",
  "member.email-changed": "E-mail de membro alterado",
  "invitation.created": "Convite criado",
  "invitation.revoked": "Convite revogado",
  "invitation.sent": "Convite enviado",
  "invitation.delivery-failed": "Falha no envio do convite",
  "company.created": "Empresa cadastrada",
  "company.updated": "Empresa atualizada",
  "company.deleted": "Empresa excluída",
  "company.registry_applied": "Sugestão cadastral confirmada",
  "company.granted": "Acesso à empresa concedido",
  "company.revoked": "Acesso à empresa revogado",
  "company.nfse_profile_created": "Perfil NFS-e criado",
  "company.nfse_profile_updated": "Perfil NFS-e atualizado",
  "company.nfse_dps_start_set": "Numeração inicial da DPS definida",
  "company.nfe_profile_created": "Perfil NF-e cadastrado",
  "company.nfe_profile_updated": "Perfil NF-e alterado",
  "company.nfe_start_set": "Numeração inicial da NF-e definida",
  "company.nfe_logo_updated": "Logomarca do DANFE enviada",
  "company.nfe_logo_removed": "Logomarca do DANFE retirada",
  "company.archived": "Empresa arquivada",
  "company.reactivated": "Empresa reativada",
  "project.created": "Projeto criado",
  "project.updated": "Projeto atualizado",
  "project.company.granted": "Empresa concedida ao projeto",
  "project.company.revoked": "Empresa retirada do projeto",
  "key.created": "Chave de API criada",
  "key.revoked": "Chave de API revogada",
  "key.rotated": "Chave de API rotacionada",
  "stripe.connection_created": "Conexão com o Stripe criada",
  "stripe.connection_updated": "Conexão com o Stripe atualizada",
  "stripe.nif_exception_added": "Dispensa de NIF confirmada no Stripe",
  "stripe.nif_exception_removed": "Dispensa de NIF revogada no Stripe",
  "stripe.connection_disabled": "Conexão com o Stripe desativada",
  "stripe.connection_held": "Conexão com o Stripe à espera de confirmação",
  "stripe.secret_set": "Segredo do Stripe configurado",
  "webhook.created": "Webhook criado",
  "webhook.updated": "Webhook atualizado",
  "webhook.rotated": "Segredo do webhook rotacionado",
  "webhook.deleted": "Webhook excluído",
  "webhook.test": "Teste de webhook enviado",
  "webhook.retried": "Entrega de webhook reenviada",
  "webhook.attempt": "Tentativa de entrega de webhook",
  "monitor.configured": "Monitor configurado",
  "monitor.removed": "Monitor removido",
  "monitor.access_revoked": "Monitor pausado por perda de acesso",
  "alert.open": "Alerta aberto",
  "alert.recovered": "Alerta recuperado",
  "export.requested": "Exportação solicitada",
  "export.assisted_requested": "Exportação assistida solicitada",
  "export.succeeded": "Exportação pronta",
  "export.failed": "Exportação falhou",
  "export.revoked": "Exportação revogada",
  "export.downloaded": "Parte da exportação baixada",
  "issuance.accepted": "Emissão NFS-e aceita",
  "issuance.authorized": "NFS-e autorizada",
  "issuance.rejected": "NFS-e rejeitada",
  "issuance.cancel_requested": "Cancelamento de NFS-e solicitado",
  "issuance.cancelled": "NFS-e cancelada",
  "issuance.cancel_rejected": "Cancelamento de NFS-e recusado",
  "issuance.cancellation_rejected": "Cancelamento de NFS-e recusado",
  "issuance.fiscal_released": "Emissão em produção liberada",
  "issuance.fiscal_withdrawn": "Emissão em produção retirada",
  "issuance.fiscal_unblocked": "Emissão em produção desbloqueada pela Freecorps",
  // Nomes anteriores à #300; registros antigos continuam na trilha.
  "issuance.production_enabled": "Emissão em produção liberada",
  "issuance.production_disabled": "Emissão em produção bloqueada",
  "nfe_issuance.accepted": "Emissão de NF-e aceita",
  "nfe_issuance.authorized": "NF-e autorizada",
  "nfe_issuance.rejected": "NF-e rejeitada",
  "nfe_issuance.denied": "NF-e denegada",
  "nfe_issuance.cancel_requested": "Cancelamento de NF-e solicitado",
  "nfe_issuance.cancelled": "NF-e cancelada",
  "nfe_issuance.cancel_rejected": "Cancelamento de NF-e rejeitado",
  "nfe_issuance.cancel_released": "Cancelamento de NF-e encerrado por decisão",
  "nfe_issuance.cancellation_rejected": "Cancelamento de NF-e rejeitado",
  "nfe_issuance.voided": "Número de NF-e inutilizado",
  "nfe_issuance.voiding_rejected": "Inutilização de NF-e rejeitada",
  "nfe_voiding.requested": "Inutilização de NF-e solicitada",
  "nfe_voiding.registered": "Inutilização de NF-e homologada",
  "nfe_voiding.rejected": "Inutilização de NF-e rejeitada",
  "nfe_voiding.released": "Inutilização de NF-e encerrada por decisão",
  "document.received": "Documento recebido",
  "document.updated": "Documento atualizado",
  "document.event_received": "Evento do documento recebido",
  "import.completed": "Importação concluída",
  "connection.attention_required": "Captura precisa de atenção",
  // Este e `capture.release_withdrawn` valem para a captura de NF-e e para a de NFS-e.
  "connection.release_withdrawn": "Liberação da captura retirada",
  "connection.history_limited": "Perda de um trecho da captura confirmada",
  "proof.sealed": "Prova operacional registrada",
  "http.rateLimited": "Chamada do seu sistema recusada pelo limite por minuto",
  "http.importUpload": "Arquivo de importação enviado pelo seu sistema",
  "http.documentDownload": "Download de documento pelo seu sistema",
  "http.danfeDownload": "Download de DANFE pelo seu sistema",
  "http.exportDownload": "Download da exportação pelo seu sistema",
  "certificate.validation": "Validação do certificado",
  "certificate.rotation": "Certificado substituído",
  "certificate.expiration": "Certificado expirado",
  "certificate.revocation": "Certificado revogado",
  "certificate.upload": "Envio do certificado iniciado",
  "certificate.key_rotation": "Proteção do certificado renovada",
  "certificate.nfse-transport": "Certificado usado na emissão NFS-e em homologação",
  "certificate.nfse-production": "Certificado usado na emissão NFS-e em produção",
  "certificate.transport": "Certificado usado na consulta da captura",
  "certificate.capture-production": "Certificado usado na captura de NF-e em produção",
  "certificate.nfse-capture-production": "Certificado usado na captura de NFS-e em produção",
  "certificate.manifest-production": "Certificado usado na Ciência da Operação em produção",
  "certificate.nfe-transport": "Certificado usado na emissão NF-e em homologação",
  "certificate.nfse-probe": "Certificado testado na homologação da NFS-e",
  "certificate.nfse-probe-production": "Certificado testado na produção da NFS-e",
  "certificate.nfse-adhesion":
    "Certificado usado na leitura da adesão do município, em homologação",
  "certificate.nfse-adhesion-production":
    "Certificado usado na leitura da adesão do município, em produção",
  "capture.activated": "Captura ativada",
  "capture.sync": "Consulta de captura solicitada",
  "capture.pause": "Captura pausada",
  "capture.resume": "Captura retomada",
  "capture.resumed": "Captura retomada",
  "capture.query_started": "Consulta da captura iniciada",
  "capture.reconciliation_started": "Reconciliação da captura iniciada",
  "capture.query_refused": "Consulta da captura recusada",
  "capture.query_deferred": "Consulta da captura adiada",
  "capture.source_postponed": "Consulta adiada a pedido ou por falha do Ambiente Nacional da NFS-e",
  "capture.budget_deferred": "Consulta adiada pelo limite por hora",
  "capture.fiscal_halt_deferred": "Consulta adiada pela parada geral da Freecorps",
  "capture.blocked_cursor_cleared": "Ponto de leitura bloqueado liberado",
  "capture.key_query_started": "Recuperação por chave de acesso iniciada",
  "capture.recovery_deferred": "Recuperação da captura adiada pelo limite por hora",
  "capture.recovery_backoff": "Limite de recuperação da captura reduzido por um dia",
  "capture.release_withdrawn": "Liberação da captura retirada",
  "capture.history_limited": "Perda de um trecho da captura confirmada",
  "capture.checkpoint_committed": "Captura avançou o ponto de leitura",
  "capture.source_retry": "Captura vai repetir a consulta depois de um erro da fonte (código 999)",
  "capture.transfer_authorized": "Transferência da captura autorizada",
  "capture.transfer_received": "Transferência da captura recebida",
  "capture.transfer_released": "Transferência da captura liberada",
  "capture.proof_step_complete": "Etapa da prova de captura concluída",
  "capture.fiscal_released": "Captura de NF-e ativada",
  "capture.fiscal_withdrawn": "Captura de NF-e desativada",
  "capture.fiscal_unblocked": "Captura de NF-e desbloqueada pela Freecorps",
  "capture.fiscal_interval_changed": "Intervalo mínimo da captura de NF-e alterado",
  "capture.fiscal_terms_accepted": "Novos termos da captura de NF-e aceitos",
  "capture.nfse_released": "Captura de NFS-e ativada",
  "capture.nfse_withdrawn": "Captura de NFS-e desativada",
  "capture.nfse_unblocked": "Captura de NFS-e desbloqueada pela Freecorps",
  "capture.terms_deferred": "Consulta adiada até o aceite dos novos termos",
  "manifestation.terms_accepted": "Termos da Ciência da Operação aceitos",
  "manifestation.answered": "Resposta do fisco à Ciência da Operação guardada",
  "capture.interval_postponed": "Próxima consulta adiada pelo novo intervalo",
};
/**
 * Códigos que só a auditoria e a investigação mostram. Ficam fora de `operation-codes.ts`, que a
 * importação carrega em todo o console.
 */
const auditCodes: Record<string, string> = {
  // Vale para a captura de NF-e e para a de NFS-e, como `capture.release_withdrawn`.
  CAPTURE_RELEASE_WITHDRAWN: "Liberação da captura retirada",
  CAPTURE_FISCAL_DENIED: "Captura sem liberação ou certificado válido",
  CAPTURE_NOT_FOUND: "Captura não encontrada",
  TRANSFERRED: "Captura recebida de outra organização",
  FISCAL_PROOF_DENIED: "Consulta da prova fiscal não autorizada",
  NSU_GAP: "Falta um trecho da sequência de documentos",
  RECONCILING_GAP: "Recuperando um trecho que faltou",
  HISTORY_LIMITED: "A fonte não tem mais uma parte dos registros",
  SOURCE_CONSUMPTION_BLOCKED: "Receita bloqueou as consultas deste CNPJ por excesso",
  SOURCE_CURSOR_UNKNOWN: "A fonte não disse até onde respondeu",
  REPEATED_NSU: "A fonte repetiu documentos já recebidos",
  SOURCE_CURSOR_REGRESSION: "A fonte respondeu a partir de um ponto anterior",
  NSU_CONTENT_CONFLICT: "A fonte mudou o conteúdo de um registro já recebido",
  MANIFESTATION_NOT_FOUND: "Pedido de ciência não encontrado",
  MANIFESTATION_SUPERSEDED: "Pedido de ciência substituído por outro",
  MANIFESTATION_SETTLED: "Ciência já tem resultado",
  MANIFESTATION_TERMS_REQUIRED: "Pedido feito sem os termos em vigor da Ciência da Operação",
  RATE_LIMITED: "Limite por minuto atingido",
  EXPORT_FAILED: "Exportação falhou",
  // Os textos do painel da captura contam o que ela faz depois ou só valem num serviço.
  CAPTURE_COMPANY_UNSUPPORTED: "A fonte não aceita consulta com o cadastro desta empresa",
  SOURCE_KEY_MISMATCH: "A fonte devolveu documento de outra chave de acesso",
  OPERATION_CHANGED: "A operação mudou durante a tentativa",
  LEASE_LOST: "A execução perdeu a vez antes de terminar",
  NOT_FOUND: "Nota não encontrada nesta empresa",
  UNAVAILABLE: "O original guardado não pôde ser lido nesta tentativa",
  DOCUMENT_PENDING: "Evento aguardando a importação de outro documento da mesma consulta",
  DOCUMENT_PAUSED: "Evento parado até alguém retomar outro documento da mesma consulta",
  REGISTRY_BUSY: "Aguardando outra consulta cadastral do mesmo CNPJ",
  REGISTRY_RESTRICTED: "A consulta cadastral deste CNPJ está bloqueada",
  CERTIFICATE_NETWORK_ERROR: "Falha de comunicação com o serviço do fisco",
  CERTIFICATE_HOST_DENIED: "Endereço do serviço do fisco não permitido",
  CERTIFICATE_REDIRECT_DENIED: "O serviço do fisco redirecionou a chamada, o que não é seguido",
  CERTIFICATE_RESPONSE_LIMIT: "Resposta do serviço do fisco acima do tamanho aceito",
  CERTIFICATE_KEY_UNAVAILABLE: "Cofre de certificados indisponível",
  CERTIFICATE_ENVELOPE_INVALID: "Certificado guardado não pôde ser aberto",
  // A ciência grava só o código; se algo saiu antes, a tela da nota diz (`uncertain`).
  MANIFESTATION_CLOSED: "A tentativa terminou sem novo envio da ciência",
  MANIFESTATION_NOT_MARKED: "A ciência não saiu nesta tentativa",
  MANIFESTATION_CALL_FAILED: "A chamada ao fisco falhou sem resposta sobre a ciência",
  MANIFESTATION_ACCESS_KEY_INVALID: "Chave de acesso da nota inválida para a ciência",
  MANIFESTATION_BATCH_INVALID: "Lote da ciência inválido",
  MANIFESTATION_CNPJ_INVALID: "CNPJ da ciência inválido",
  MANIFESTATION_ENVIRONMENT_INVALID: "Ambiente da ciência inválido",
  MANIFESTATION_ENVIRONMENT_MISMATCH: "Ambiente da ciência divergente",
  MANIFESTATION_EVENT_INVALID: "Evento da ciência inválido",
  MANIFESTATION_PROC_INVALID: "Registro da ciência ilegível",
  MANIFESTATION_SCHEMA_INVALID: "Evento da ciência fora do XSD oficial",
  MANIFESTATION_SIGNATURE_FAILED: "Assinatura da ciência não pôde ser feita",
  MANIFESTATION_SIGNATURE_NOT_VERIFIED: "Assinatura da ciência não conferiu",
  MANIFESTATION_TIME_INVALID: "Data da ciência inválida",
};
/** Etapas e desfechos de uma operação; o mesmo código aparece em `row.code`. */
const operationSteps: Record<string, string> = {
  accepted: "Operação aceita",
  continued: "Operação continuada em nova etapa",
  succeeded: "Operação concluída",
  retry_requested: "Retomada solicitada",
  certificate_current: "Operação passou a usar o certificado atual",
};
/**
 * A chamada do seu sistema à REST fica como `http.<rota>`, com a rota de `@freecorps/contracts`,
 * quando dá erro, traz uma operação ou um evento, ou altera algo; a leitura com sucesso só soma
 * no total por minuto (#641). `unmatched` é a chamada autenticada a um caminho sem rota.
 */
const restRoutes: Record<string, string> = {
  createExport: "Exportação solicitada pelo seu sistema",
  getExport: "Consulta de exportação pelo seu sistema",
  exportParts: "Consulta das partes da exportação pelo seu sistema",
  revokeExport: "Revogação de exportação pedida pelo seu sistema",
  exportTicket: "Link de download da exportação pedido pelo seu sistema",
  controlCapture: "Captura controlada pelo seu sistema",
  recoverCapture: "Recuperação por chave de acesso pedida pelo seu sistema",
  getCapture: "Consulta da captura pelo seu sistema",
  controlCteCapture: "Captura de CT-e controlada pelo seu sistema",
  getCteCapture: "Consulta da captura de CT-e pelo seu sistema",
  controlNfseCapture: "Captura de NFS-e controlada pelo seu sistema",
  getNfseCapture: "Consulta da captura de NFS-e pelo seu sistema",
  getRegistry: "Consulta cadastral da empresa pelo seu sistema",
  refreshRegistry: "Atualização cadastral da empresa pedida pelo seu sistema",
  listMunicipalities: "Consulta de municípios pelo seu sistema",
  getMunicipality: "Consulta de município pelo seu sistema",
  listNcm: "Consulta de NCM pelo seu sistema",
  getNcm: "Consulta de NCM pelo seu sistema",
  listCfop: "Consulta de CFOP pelo seu sistema",
  getCfop: "Consulta de CFOP pelo seu sistema",
  listCstIbsCbs: "Consulta de CST do IBS e da CBS pelo seu sistema",
  getCstIbsCbs: "Consulta de CST do IBS e da CBS pelo seu sistema",
  listCstIbsCbsClassifications: "Consulta de classificações do IBS e da CBS pelo seu sistema",
  listCClassTrib: "Consulta de classificação tributária pelo seu sistema",
  getCClassTrib: "Consulta de classificação tributária pelo seu sistema",
  listCCredPres: "Consulta de crédito presumido pelo seu sistema",
  getCCredPres: "Consulta de crédito presumido pelo seu sistema",
  listCompanies: "Consulta de empresas pelo seu sistema",
  getCompany: "Consulta de empresa pelo seu sistema",
  reserveImport: "Importação reservada pelo seu sistema",
  getImport: "Consulta de importação pelo seu sistema",
  createUpload: "Envio de arquivo autorizado ao seu sistema",
  confirmImport: "Importação confirmada pelo seu sistema",
  reprocessImport: "Reprocessamento de importação pedido pelo seu sistema",
  importHistory: "Consulta do histórico de importações pelo seu sistema",
  getOperation: "Consulta de operação pelo seu sistema",
  pauseOperation: "Operação pausada pelo seu sistema",
  retryOperation: "Operação retomada pelo seu sistema",
  listDocuments: "Consulta de documentos pelo seu sistema",
  getDocument: "Consulta de documento pelo seu sistema",
  documentJson: "Consulta do documento em JSON pelo seu sistema",
  documentItems: "Consulta dos itens do documento pelo seu sistema",
  documentEvents: "Consulta dos eventos do documento pelo seu sistema",
  documentVersions: "Consulta das versões do documento pelo seu sistema",
  documentFiles: "Consulta dos arquivos do documento pelo seu sistema",
  listArtifacts: "Consulta de arquivos sem classificação pelo seu sistema",
  reprocessDocument: "Reprocessamento de documento pedido pelo seu sistema",
  createIssuance: "Emissão NFS-e pedida pelo seu sistema",
  listIssuances: "Consulta de emissões NFS-e pelo seu sistema",
  getIssuance: "Consulta de emissão NFS-e pelo seu sistema",
  getIssuanceReadiness: "Consulta de prontidão da emissão NFS-e pelo seu sistema",
  cancelIssuance: "Cancelamento de NFS-e pedido pelo seu sistema",
  createNfeIssuance: "Emissão NF-e pedida pelo seu sistema",
  listNfeIssuances: "Consulta de emissões NF-e pelo seu sistema",
  getNfeIssuance: "Consulta de emissão NF-e pelo seu sistema",
  cancelNfeIssuance: "Cancelamento de NF-e pedido pelo seu sistema",
  voidNfeIssuance: "Inutilização de número de NF-e pedida pelo seu sistema",
  listWebhookEndpoints: "Consulta de webhooks pelo seu sistema",
  getWebhookEndpoint: "Consulta de webhook pelo seu sistema",
  createWebhookEndpoint: "Webhook criado pelo seu sistema",
  editWebhookEndpoint: "Webhook alterado pelo seu sistema",
  rotateWebhookSecret: "Segredo do webhook rotacionado pelo seu sistema",
  deleteWebhookEndpoint: "Webhook excluído pelo seu sistema",
  testWebhookEndpoint: "Teste de webhook pedido pelo seu sistema",
  listWebhookDeliveries: "Consulta de entregas de webhook pelo seu sistema",
  retryWebhookDelivery: "Entrega de webhook reenviada pelo seu sistema",
  getCapabilities: "Consulta de recursos disponíveis pelo seu sistema",
  unmatched: "Chamada do seu sistema a um endereço sem rota",
};
/** Título de quem gravou um código em maiúsculas: `operation.<código>` e `capture.<código>`. */
const isCode = (value: string) => /^[A-Z0-9_]+$/.test(value);
/** O título da ação, ou `undefined` quando o painel ainda não conhece a ação. */
export function actionTitle(action: string): string | undefined {
  const known = actions[action];
  if (known) return known;
  const dot = action.indexOf(".");
  if (dot < 0) return undefined;
  const family = action.slice(0, dot),
    rest = action.slice(dot + 1);
  if (family === "http") return restRoutes[rest];
  // O motivo aparece ao lado na linha: o da operação sai da própria ação (`stepCode`), e o
  // da atenção da captura, do campo `code`.
  if (family === "operation")
    return (
      operationSteps[rest] ??
      auditCodes[rest] ??
      codes[rest] ??
      (isCode(rest) ? "Operação mudou de estado" : undefined)
    );
  if (family === "capture" && isCode(rest)) return "Captura precisa de atenção";
  return undefined;
}
export const UNTITLED_ACTION = "Ação sem título no painel";
export function actionLabel(action: string) {
  return actionTitle(action) ?? UNTITLED_ACTION;
}
/** Rótulo genérico do ator quando o servidor não resolve o nome nesta organização. */
export function actorFallback(actor: string) {
  if (actor === "system") return "Sistema (automático)";
  if (actor === "redacted") return "Não registrado";
  if (actor === "upload-ticket") return "Envio autorizado por ticket";
  if (actor.startsWith("key:")) return "Chave de API";
  if (actor.startsWith("operator:")) return "Equipe Freecorps";
  // Membros aparecem como `membership:`, `member:`, `user:` ou o id puro do Convex/Better Auth.
  if (/^(membership|member|user):/.test(actor) || /^[a-z0-9]{31,37}$/.test(actor))
    return "Membro da organização";
  return actor;
}
export function actorLabel(actor: string, name: string | undefined) {
  if (!name) return actorFallback(actor);
  return actor.startsWith("key:") ? `Chave de API “${name}”` : name;
}
/** A medida de um monitor, no cartão dele e no alerta que ela abre. */
export const metricLabels = {
  queue: "Atraso da fila",
  lease: "Execuções interrompidas",
  cursor: "Tempo desde a última captura",
  source: "Falhas na última hora",
  webhook: "Webhook pendente",
  certificate: "Validade do certificado",
};
/**
 * O resultado gravado com cada `certificate.*`. O que só repete o título da ação tem o mesmo
 * texto dele, e a linha não o mostra duas vezes.
 */
const certificateResults: Record<string, string> = {
  authorized: "Uso autorizado",
  denied: "Uso recusado",
  success: "Uso concluído",
  failed: "Uso falhou",
  stale: "Uso terminou depois de a operação, o acesso ou o certificado mudar",
  registered: "Ciência registrada pelo fisco",
  reserved: "Aguardando o arquivo",
  active: "Certificado ativo",
  replaced: "Certificado substituído",
  expired: "Certificado expirado",
  revoked: "Certificado revogado",
  rewrapped: "Proteção do certificado renovada",
  CERTIFICATE_INVALID: "Arquivo ou senha não abriu o certificado",
  CERTIFICATE_IDENTITY: "Certificado sem o CNPJ desta empresa",
  CERTIFICATE_PURPOSE: "Certificado sem o uso ou a chave exigidos",
  CERTIFICATE_EXPIRED: "Certificado fora da validade",
  CERTIFICATE_NOT_YET_VALID: "Validade do certificado ainda não começou",
  CERTIFICATE_SUPERSEDED: "Substituído por um envio mais recente",
  CERTIFICATE_UPLOAD_FAILED: "Envio não concluído",
  CERTIFICATE_UPLOAD_TIMEOUT: "Envio não terminou a tempo",
  CERTIFICATE_SIZE: "Arquivo do certificado vazio ou acima do tamanho aceito",
};
/** Os códigos em minúsculas só têm sentido dentro da família da ação. */
const familyCodes: Record<string, Record<string, string>> = {
  certificate: certificateResults,
  alert: metricLabels,
};
/** O que a tela diz de um código que nenhuma tabela conhece; o código aparece ao lado. */
export const UNDESCRIBED = "Motivo ainda sem descrição no painel";
/** O texto do código ao lado do título da ação. */
export function auditCodeLabel(action: string, code: string) {
  const family = action.slice(0, action.indexOf("."));
  return (
    (family === "webhook" ? attemptText(code) : familyCodes[family]?.[code]) ??
    operationCodeLabel(code) ??
    `${UNDESCRIBED} (código ${code})`
  );
}
const STEP = "operation.";
/**
 * Os códigos que cada passo da captura pode ter. As linhas gravadas antes da #1449 trazem em
 * `code` o motivo anterior da captura, que aqui não aparece; o que elas não provam fica sem código.
 */
const captureStepCodes: Readonly<Record<string, readonly string[]>> = {
  "capture.pause": ["PAUSED_BY_USER", "COMPANY_ARCHIVED"],
  "capture.release_withdrawn": ["CAPTURE_RELEASE_WITHDRAWN"],
  "capture.proof_step_complete": ["FISCAL_PROOF_STEP_COMPLETE"],
  "capture.transfer_received": ["TRANSFERRED"],
  ...Object.fromEntries(
    [
      "resume",
      "sync",
      "transfer_released",
      "transfer_authorized",
      "blocked_cursor_cleared",
      "query_started",
      "reconciliation_started",
      "query_refused",
      "query_deferred",
      "recovery_deferred",
      "recovery_backoff",
      "budget_deferred",
      "fiscal_halt_deferred",
      "terms_deferred",
      "interval_postponed",
      "history_limited",
    ].map((step) => [`capture.${step}`, []]),
  ),
};
/**
 * O código do próprio passo da operação, que está no nome dele. As linhas gravadas antes da #1335
 * trazem em `code` o do passo anterior, então o campo só vale na conclusão da Ciência, que guarda
 * ali a resposta do fisco (`cStat`). As outras ações usam o campo como está.
 */
export function stepCode(action: string, code: string | undefined) {
  if (Object.hasOwn(captureStepCodes, action))
    return code && captureStepCodes[action]!.includes(code) ? code : undefined;
  if (!action.startsWith(STEP)) return code;
  const step = action.slice(STEP.length);
  if (isCode(step)) return step;
  return step === "succeeded" && /^\d{3}$/.test(code ?? "") ? code : undefined;
}
/**
 * O código que a linha explica em texto. A liberação de uma retenção da NF-e guarda o código da
 * retenção que ela encerrou, que não descreve a linha.
 */
export function auditedCode(action: string, code: string | undefined) {
  return code?.startsWith("NFE_") && action.endsWith("released")
    ? undefined
    : stepCode(action, code);
}
const own = (table: Readonly<Record<string, string>>, code: string) =>
  Object.hasOwn(table, code) ? table[code] : undefined;
/**
 * O texto do código em que a operação está, da tabela da tela que já o explica; `undefined` no
 * código que nenhuma conhece.
 */
export const operationCodeLabel = (code: string): string | undefined =>
  own(auditCodes, code) ??
  own(codes, code) ??
  own(nfeCodes, code) ??
  nfseCodeText(code) ??
  own(importCodeMessages, code) ??
  attemptText(code) ??
  captureCause(code) ??
  authorityStatusText(code);
