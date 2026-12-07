import { ConvexError } from "convex/values";

/** Código do `ConvexError` do servidor; "" para outra falha, como rede ou erro inesperado. */
export function errorCode(error: unknown): string {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  return data && typeof data === "object" && "code" in data && typeof data.code === "string"
    ? data.code
    : "";
}

/**
 * Mensagem da área para o código da falha, ou a genérica dela. Cada área tem a sua tabela: o
 * mesmo código pode pedir outra ação em outra tela. Só chaves próprias da tabela contam, para
 * que um código como "toString" não devolva o que o objeto herda.
 */
export function messageForError(
  error: unknown,
  messages: Readonly<Record<string, string>>,
  fallback: string,
): string {
  const code = errorCode(error);
  return Object.hasOwn(messages, code) ? messages[code]! : fallback;
}
