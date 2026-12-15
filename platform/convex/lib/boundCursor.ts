import { ConvexError } from "convex/values";

/** O Convex recusa o cursor nativo com InvalidCursor; convex-test o lê como JSON. */
export function handleCursorError(cursor: string | null, error: unknown): never {
  if (
    cursor &&
    error instanceof Error &&
    /InvalidCursor|invalid cursor|cursor.*invalid|JSON Parse error|not valid JSON|unexpected end of JSON input/i.test(
      error.message,
    )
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
