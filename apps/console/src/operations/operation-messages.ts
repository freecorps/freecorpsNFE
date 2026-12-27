import { messageForError } from "../lib/errors";

const access = "Acesso indisponível. Confira organização, empresa e projeto.";
/**
 * Recusas de cada ação da tela, pelo código que o servidor devolve (`controlOperation` em
 * `platform/convex/operations.ts` e `configure`/`remove` em `observability.ts`). Retomar recusa
 * quando nem uma nova tentativa resolveria: cada código diz o que resta fazer.
 */
export const operationMessages: Record<"control" | "monitor" | "remove", Record<string, string>> = {
  control: {
    OPERATION_CONFLICT:
      "A operação mudou de estado enquanto a página estava aberta. Confira o estado atual e tente novamente.",
    ACCESS_REVOKED:
      "O acesso que originou esta operação mudou desde o pedido (papel, concessão da empresa ou certificado A1), e ela não pode ser retomada. Faça um novo pedido com o acesso atual.",
    RECOVERY_BUDGET_EXHAUSTED:
      "Esta operação já usou as 12 retomadas permitidas e não pode ser retomada de novo. Fale com o suporte informando a referência da operação.",
    RECONCILIATION_REQUIRED:
      "O resultado externo é incerto e esta operação não tem como consultar o fisco ou o destino antes de reenviar. Não faça um novo pedido: fale com o suporte informando a referência da operação, para conferir se o efeito aconteceu.",
    ATTEMPTS_EXHAUSTED:
      "A operação esgotou as tentativas, e retomar não concede outras. Corrija a causa da última falha e faça um novo pedido.",
    COMPANY_ARCHIVED: "A empresa está arquivada. Reative a empresa para retomar esta operação.",
    NOT_FOUND: access,
    ACCESS_DENIED: access,
    SCOPE_DENIED:
      "Seu papel não permite pausar ou retomar operações. Peça a um proprietário, administrador ou operador.",
  },
  monitor: {
    OPERATION_CONFLICT:
      "Os dados mudaram. Recarregue a página, confira o monitor e tente novamente.",
    RATE_LIMITED:
      "Limite de monitores atingido: até 20 por organização e 10 alterações por minuto. Aguarde um minuto ou remova um monitor pausado antes de criar outro.",
    INVALID_REQUEST:
      "Confira os limites: leases e fontes até 100, os demais até 365 dias, todos a partir de 1.",
    NOT_FOUND:
      "O projeto não tem acesso a esta empresa neste ambiente, o monitoramento não está disponível nele ou o responsável escolhido não pode mais receber os alertas. Confira a concessão do projeto e escolha outro responsável.",
    ACCESS_DENIED: "Só proprietários e administradores configuram monitores.",
  },
  remove: {
    OPERATION_CONFLICT:
      "O monitor mudou enquanto a página estava aberta. Confira o estado atual e tente novamente.",
    NOT_FOUND: "Este monitor não existe mais. Recarregue a página.",
    ACCESS_DENIED: "Só proprietários e administradores removem monitores.",
  },
};
/**
 * Por que a operação pausada não retoma, pelo código de `observability.operation` ou da recusa do
 * comando. Quando o efeito pode já ter acontecido, a perda do acesso não manda fazer outro pedido:
 * ele poderia repetir a nota.
 */
export function resumeDenialMessage(code: string, effectPossible: boolean) {
  if (effectPossible && code === "ACCESS_REVOKED")
    return "O acesso que originou esta operação mudou desde o pedido, e ela não pode ser retomada. O efeito dela pode já ter acontecido. Não faça um novo pedido: fale com o suporte informando a referência da operação.";
  return Object.hasOwn(operationMessages.control, code)
    ? operationMessages.control[code]!
    : "Esta operação não pode ser retomada. Fale com o suporte informando a referência da operação.";
}
export function operationFailure(error: unknown, action: keyof typeof operationMessages) {
  return messageForError(
    error,
    operationMessages[action],
    "Não foi possível concluir. Confira sua conexão e tente novamente.",
    "O servidor recusou a ação. Recarregue a página para ver o estado atual e tente novamente.",
  );
}
