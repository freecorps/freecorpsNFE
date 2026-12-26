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
  NOT_SENT: "Envio interrompido antes de sair",
  SOURCE_RESULT_UNCERTAIN: "Resultado da fonte incerto; será reconciliado",
  REGISTRY_RESULT_UNKNOWN: "Resultado da consulta cadastral incerto",
  RECONCILIATION_REQUIRED: "Pausada: precisa de reconciliação",
  RECONCILIATION_UNAVAILABLE: "Reconciliação indisponível no momento",
  RECONCILIATION_INCOMPLETE: "Reconciliação incompleta",
  ATTEMPTS_EXHAUSTED: "Pausada: tentativas esgotadas",
  RECOVERY_BUDGET_EXHAUSTED: "Pausada: recuperações esgotadas",
  NFE_HOLD_RELEASED: "Encerrada por decisão no painel, sem envio ao autorizador",
  EXECUTION_LOST: "Execução interrompida; será recuperada",
  ACCESS_REVOKED: "Interrompida por perda de acesso",
  FISCAL_TRANSPORT_DISABLED: "Transporte fiscal desligado neste ambiente",
  ISSUANCE_TRANSPORT_DISABLED: "Transporte de emissão desligado neste ambiente",
  CERTIFICATE_UNAVAILABLE: "Certificado indisponível",
  CERTIFICATE_CHANGED: "Certificado renovado; nova tentativa em instantes",
  CERTIFICATE_TIMEOUT: "Serviço do fisco sem resposta a tempo",
  SOURCE_HTTP_ERROR: "A fonte respondeu com erro",
  SOURCE_RESPONSE_INVALID: "A fonte respondeu em formato inválido",
  SOURCE_COOLDOWN: "Aguardando a janela da fonte",
  MANIFESTATION_DISABLED: "Ciência da Operação desligada",
  MANIFESTATION_ATTEMPTS_EXHAUSTED: "Envios da ciência esgotados",
  MANIFESTATION_DEADLINE_PASSED: "Prazo da ciência terminou",
  MANIFESTATION_DEADLINE_UNKNOWN: "Prazo da ciência não pôde ser conferido",
  MANIFESTATION_STATUS_PENDING: "Situação da nota em conferência",
  MANIFESTATION_NOT_AUTHORIZED: "Nota sem autorização vigente para a ciência",
  MANIFESTATION_NOT_ELIGIBLE: "Nota não aceita a ciência pelo painel",
  MANIFESTATION_XML_AVAILABLE: "XML completo já disponível",
  MANIFESTATION_ORIGINAL_UNAVAILABLE: "Resumo original da nota indisponível",
  MANIFESTATION_ANSWER_UNREAD: "Resposta do fisco ainda não lida",
  MANIFESTATION_RESPONSE_INVALID: "Resposta do fisco ilegível",
  MANIFESTATION_CHECKED: "Resultado da ciência já conferido",
  // A parada geral de cada captura usa o mesmo código; o novo aceite só existe na de NF-e.
  CAPTURE_FISCAL_HALTED: "Captura parada pela Freecorps",
  CAPTURE_TERMS_PENDING: "Captura de NF-e aguardando o aceite dos novos termos",
  RESPONSE_TOO_LARGE: "Resposta acima do tamanho aceito",
  QUOTA_EXCEEDED: "Limite do plano atingido",
  PLAN_INACTIVE: "Plano fora da vigência",
  PLAN_REQUIRED: "Operação sem plano com cotas atribuídas",
  TERMS_OF_USE_REQUIRED: "Termos de uso em vigor ainda não aceitos",
  CAPACITY_INVENTORY_REQUIRED: "Inventário de capacidade pendente",
  ORGANIZATION_ARCHIVED: "Organização em arquivo econômico",
  COMPANY_ARCHIVED: "Empresa arquivada",
  TASK_FAILED: "Falha definitiva da tarefa",
  INVALID_FILE: "Arquivo inválido",
  DUPLICATE: "Documento já importado",
  NO_DOCUMENTS: "Nenhum documento novo na última consulta",
  CORRELATION_INCOMPLETE: "Evento sem operação vinculada",
  SWEEP_CONTINUES: "Aguardando o início dos reprocessamentos da página para ler a próxima",
};
/** A resposta que o fisco deu por número (`cStat`), para o número que nenhum texto explica. */
export const authorityStatusText = (code: string) =>
  /^\d{3}$/.test(code) ? `O fisco respondeu com o código ${code}` : undefined;
/** Rótulo de um código de erro/estado, ou o próprio código quando não há tradução. */
export function codeLabel(code: string) {
  return codes[code] ?? code;
}
