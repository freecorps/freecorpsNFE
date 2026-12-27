import { ConvexError } from "convex/values";
import { usageMessages } from "../billing/usage-messages";

function errorData(error: unknown, key: "code" | "field"): string {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const value = data && typeof data === "object" ? (data as Record<string, unknown>)[key] : "";
  return typeof value === "string" ? value : "";
}
/** Código do `ConvexError` do servidor; "" para outra falha, como rede ou erro inesperado. */
export const errorCode = (error: unknown) => errorData(error, "code");
/** O campo do pedido que a recusa do servidor nomeou (`field: "url"`, #314), ou "". */
export const errorField = (error: unknown) => errorData(error, "field");

/** A data que o servidor deu na recusa (`availableAt`), ou `null` quando ele não tem uma certa. */
export function errorAvailableAt(error: unknown): number | null {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const value = data && typeof data === "object" && "availableAt" in data ? data.availableAt : null;
  return typeof value === "number" ? value : null;
}

/** What a form shows when the person closes the password dialog of `useRecentLogin` unconfirmed. */
export const RECENT_LOGIN_MESSAGE = "Confirme a senha da sua conta para concluir esta ação.";

/**
 * Recusas que valem igual em qualquer tela: sessão (`requireUser`), situação da organização
 * (`requireMembership`), limite por minuto (`limitOrganizationAction`) e plano
 * (`usage-messages.ts`, no texto neutro). A tabela da área vem antes e troca qualquer uma delas
 * quando a tela tem uma ação mais precisa.
 */
export const commonMessages: Readonly<Record<string, string>> = {
  ...usageMessages,
  UNAUTHENTICATED: "Sua sessão terminou. Entre novamente para continuar.",
  RECENT_LOGIN_REQUIRED: RECENT_LOGIN_MESSAGE,
  EMAIL_UNVERIFIED: "Verifique seu e-mail antes de continuar.",
  ACCESS_DENIED: "Seu acesso mudou ou esta ação não está disponível para seu papel.",
  ORGANIZATION_ARCHIVED:
    "A organização está em arquivo econômico: novas operações ficam paradas até a reativação. O aviso no alto da página diz o que fazer.",
  COMPANY_ARCHIVED:
    "Esta empresa está arquivada e não recebe operações novas. O histórico continua disponível.",
  ORGANIZATION_CLOSED:
    "Esta organização foi encerrada. Só a exportação dos dados continua disponível.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
};

/** Texto de uma recusa com código que nenhuma tabela conhece: não é falha de conexão. */
export const REFUSED_FALLBACK =
  "O servidor recusou a ação. Recarregue a página para ver a situação atual e tente novamente.";

/**
 * Mensagem para o código da falha: a tabela da área, depois a comum e, sem código conhecido, a
 * genérica da área. Cada área tem a sua tabela: o mesmo código pode pedir outra ação em outra
 * tela. `refused` é o texto de um código que nenhuma tabela conhece, quando a genérica da área
 * fala de conexão e não serve a uma recusa do servidor. Só chaves próprias das tabelas contam,
 * para que um código como "toString" não devolva o que o objeto herda.
 */
export function messageForError(
  error: unknown,
  messages: Readonly<Record<string, string>>,
  fallback: string,
  refused: string = fallback,
): string {
  const code = errorCode(error);
  if (Object.hasOwn(messages, code)) return messages[code]!;
  if (Object.hasOwn(commonMessages, code)) return commonMessages[code]!;
  return code ? refused : fallback;
}
