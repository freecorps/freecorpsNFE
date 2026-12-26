import type { PaginationOptions, PaginationResult } from "convex/server";
import { ConvexError } from "convex/values";

/** Só a falha de leitura do cursor é erro do cliente. */
export function handleCursorError(cursor: string | null, error: unknown): never {
  if (
    cursor !== null &&
    error instanceof Error &&
    // O Convex diz `InvalidCursor` só do cursor de outra consulta; do adulterado, a outra frase.
    (/InvalidCursor|invalid cursor|cursor.*invalid|failed to parse cursor/i.test(error.message) ||
      // O erro de JSON do convex-test precisa identificar o próprio cursor.
      error.message.endsWith(`"${cursor}" is not valid JSON`))
  )
    throw new ConvexError({ code: "INVALID_CURSOR" });
  throw error;
}

/**
 * Cursor de página amarrado à consulta que o gerou (#577). `binding` descreve o escopo e os
 * filtros da lista; um cursor emitido para outro escopo, outro filtro ou outro índice é recusado
 * com `INVALID_CURSOR` em vez de retomar outra lista. O cursor nativo do Convex vai dentro, opaco.
 */
export function encodeBoundCursor(binding: string, cursor: string): string {
  return btoa(JSON.stringify({ binding, cursor }));
}

/**
 * O cursor nativo de `encodeBoundCursor`, ou `null` sem cursor. Recusa com `INVALID_CURSOR`
 * (o mesmo erro de `deny`) o texto que não decodifica, outro `binding` ou um cursor que
 * `accept` não aceita. Sem importar `organizationAccess`: o renderizador também usa este módulo.
 */
export function decodeBoundCursor(
  value: string | null | undefined,
  binding: string,
  accept: (cursor: string) => boolean = () => true,
): string | null {
  if (!value) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(atob(value));
  } catch {
    decoded = null;
  }
  if (
    decoded &&
    typeof decoded === "object" &&
    "binding" in decoded &&
    "cursor" in decoded &&
    decoded.binding === binding &&
    typeof decoded.cursor === "string" &&
    accept(decoded.cursor)
  )
    return decoded.cursor;
  throw new ConvexError({ code: "INVALID_CURSOR" });
}

/** O `nextCursor` de uma página: `null` no fim, ou o cursor seguinte amarrado a `binding`. */
export function nextBoundCursor(
  binding: string,
  batch: { isDone: boolean; continueCursor: string },
): string | null {
  return batch.isDone ? null : encodeBoundCursor(binding, batch.continueCursor);
}

/**
 * Uma página de `query` com o cursor amarrado a `binding`: lê o cursor do chamador, pagina e
 * devolve o seguinte. Toda lista da API ou do console com cursor amarrado passa por aqui, para que
 * o cursor que o Convex não aceita responda `INVALID_CURSOR`, e não uma falha repetível (#1411).
 */
export async function paginateBound<Row>(
  query: { paginate: (options: PaginationOptions) => Promise<PaginationResult<Row>> },
  binding: string,
  value: string | null,
  options: Omit<PaginationOptions, "cursor">,
): Promise<{ page: Row[]; nextCursor: string | null }> {
  // Uma continuação vazia reiniciaria a lista em vez de avançar.
  const cursor = decodeBoundCursor(value, binding, (native) => native !== "");
  const batch = await query
    .paginate({ ...options, cursor })
    .catch((error: unknown) => handleCursorError(cursor, error));
  return { page: batch.page, nextCursor: nextBoundCursor(binding, batch) };
}
