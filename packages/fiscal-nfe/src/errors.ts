/**
 * Erro e limites do pacote, sem dependência de parser: o que `issuance-request` usa fora do Node
 * (mutations do Convex). `xml.ts` reexporta os mesmos nomes.
 */
export const LIMITS = { bytes: 2 * 1024 * 1024, depth: 64, nodes: 50_000, items: 990 } as const;
export class NfeError extends Error {
  readonly code: string;
  readonly field: string | null;
  constructor(code: string, field: string | null = null) {
    super(code);
    this.name = "NfeError";
    this.code = code;
    this.field = field;
  }
}
export function fail(code: string, field: string | null = null): never {
  throw new NfeError(code, field);
}
