import { codeLabel } from "../operations/operation-codes";

export const nfeCodes: Record<string, string> = {};
export const nfeCodeLabel = (code: string) => nfeCodes[code] ?? codeLabel(code);
