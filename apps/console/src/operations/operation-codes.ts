/**
 * Rótulos em pt-BR dos códigos de erro e estado de uma operação. Fica fora de
 * `operation-labels.ts` para a importação usar o rótulo sem levar o catálogo de ações da
 * auditoria ao chunk comum do console.
 */
export const codes: Record<string, string> = {
  PAUSED_BY_USER: "Pausada por uma pessoa",
  MANUAL_RETRY: "Nova tentativa após retomada manual",
  MANUAL_RECONCILE: "Reconciliação após retomada manual",
  CAPTURE_DOCUMENT_RESUMED: "Processamento do documento recebido retomado",
  TRANSPORT_UNCERTAIN: "Resultado do envio incerto; será reconciliado",
  DELIVERY_UNCERTAIN: "Entrega incerta; será reconciliada",
  SOURCE_RESULT_UNCERTAIN: "Resultado da fonte incerto; será reconciliado",
  REGISTRY_RESULT_UNKNOWN: "Resultado da consulta cadastral incerto",
  RECONCILIATION_REQUIRED: "Pausada: precisa de reconciliação",
  RECONCILIATION_UNAVAILABLE: "Reconciliação indisponível no momento",
  RECONCILIATION_INCOMPLETE: "Reconciliação incompleta",
  ATTEMPTS_EXHAUSTED: "Pausada: tentativas esgotadas",
  RECOVERY_BUDGET_EXHAUSTED: "Pausada: recuperações esgotadas",
  EXECUTION_LOST: "Execução interrompida; será recuperada",
  ACCESS_REVOKED: "Interrompida por perda de acesso",
  FISCAL_TRANSPORT_DISABLED: "Transporte fiscal desligado neste ambiente",
  ISSUANCE_TRANSPORT_DISABLED: "Transporte de emissão desligado neste ambiente",
  CERTIFICATE_UNAVAILABLE: "Certificado indisponível",
  CERTIFICATE_CHANGED: "Certificado renovado; nova tentativa em instantes",
  CERTIFICATE_TIMEOUT: "Certificado sem resposta a tempo",
  SOURCE_HTTP_ERROR: "A fonte respondeu com erro",
  SOURCE_RESPONSE_INVALID: "A fonte respondeu em formato inválido",
  SOURCE_COOLDOWN: "Aguardando a janela da fonte",
  CAPTURE_FISCAL_HALTED: "Captura fiscal parada pela Freecorps",
  CAPTURE_TERMS_PENDING: "Captura fiscal aguardando o aceite dos novos termos",
  QUOTA_EXCEEDED: "Limite do plano atingido",
  PLAN_INACTIVE: "Plano fora da vigência",
  PLAN_REQUIRED: "Operação sem plano com cotas atribuídas",
  TERMS_OF_USE_REQUIRED: "Termos de uso em vigor ainda não aceitos",
  CAPACITY_INVENTORY_REQUIRED: "Inventário de capacidade pendente",
  ORGANIZATION_ARCHIVED: "Organização em arquivo econômico",
  TASK_FAILED: "Falha definitiva da tarefa",
  INVALID_FILE: "Arquivo inválido",
  DUPLICATE: "Documento já importado",
  NO_DOCUMENTS: "Nenhum documento no arquivo",
  CORRELATION_INCOMPLETE: "Evento sem operação vinculada",
  SWEEP_CONTINUES: "Aguardando o início dos reprocessamentos da página para ler a próxima",
};
/** Rótulo de um código de erro/estado, ou o próprio código quando não há tradução. */
export function codeLabel(code: string) {
  return codes[code] ?? code;
}
