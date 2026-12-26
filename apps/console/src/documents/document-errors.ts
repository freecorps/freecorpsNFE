import { REFUSED_FALLBACK, messageForError } from "../lib/errors";

/**
 * Recusas das ações sobre os documentos da empresa, pelo código que o servidor devolve. O acesso
 * de uma pessoa (`memberAccess` e `humanAccess` em `platform/convex/lib/operationAccess.ts`)
 * responde `NOT_FOUND` sem acesso à empresa ou ao registro e `SCOPE_DENIED` ao papel que não age.
 * Sessão, organização, limite por minuto e plano vêm da tabela comum de `lib/errors.ts`.
 */
const writers = "Peça a um proprietário, administrador ou operador.";
const documentMessages = {
  /** `documents.rebuild`: dez pedidos por minuto na organização. */
  rebuild: {
    NOT_FOUND: "Empresa ou documento indisponível, ou seu acesso mudou. Recarregue a página.",
    SCOPE_DENIED: `Seu papel não permite reconstruir a situação. ${writers}`,
    RATE_LIMITED:
      "A organização chegou a dez reconstruções por minuto. Aguarde um minuto e tente novamente.",
  },
  /** `documents.reprocess`, que reserva a operação (`operations.reserve`). */
  reprocess: {
    NOT_FOUND: "Empresa ou documento indisponível, ou seu acesso mudou. Recarregue a página.",
    SCOPE_DENIED: `Seu papel não permite reprocessar. ${writers}`,
    OPERATION_CONFLICT:
      "Esta nota não pode ser reprocessada: o lote de NFS-e ABRASF fica só para leitura.",
    IDEMPOTENCY_CONFLICT: "Esta tentativa já foi usada para outro pedido. Recarregue a página.",
  },
} satisfies Record<string, Record<string, string>>;

export type DocumentAction = keyof typeof documentMessages;

/**
 * Mensagem da recusa: a da ação, depois a comum e, para um código que nenhuma tabela conhece, a
 * recusa genérica. `fallback` é a falha sem código, como a resposta perdida.
 */
export function documentError(error: unknown, action: DocumentAction, fallback: string) {
  return messageForError(error, documentMessages[action], fallback, REFUSED_FALLBACK);
}
