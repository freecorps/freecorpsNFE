import { readFileSync } from "node:fs";
import { publicErrorStatus } from "../../packages/contracts/src/external";
import {
  errorCodes,
  type OperationId,
  type PublicErrorCode,
} from "../../packages/contracts/src/operationErrors";

/**
 * Confere uma recusa real contra os erros que o contrato declara para a operação (#661): o código
 * está na lista da operação e o status tem a sua resposta no OpenAPI. Os testes REST chamam isto em
 * cada resposta de erro, para que a lista acompanhe o que as rotas lançam.
 */
type Operation = {
  operationId: OperationId;
  parameters?: { name: string; in: string }[];
  requestBody?: { content: Record<string, { schema?: { properties?: Record<string, unknown> } }> };
  responses: Record<string, unknown>;
};
const contract = JSON.parse(
  readFileSync(new URL("../../docs/v1.0/openapi.json", import.meta.url), "utf8"),
) as { paths: Record<string, Record<string, Operation>> };
const templates = Object.entries(contract.paths).map(([path, methods]) => ({
  pattern: new RegExp(`^${path.replace(/\{\w+\}/g, "[^/]+")}$`),
  methods,
}));

/** A operação do contrato num método e caminho concretos, ou `null` fora do contrato. */
export function contractOperation(method: string, pathname: string) {
  const verb = method.toLowerCase();
  return templates.find((t) => t.pattern.test(pathname) && t.methods[verb])?.methods[verb] ?? null;
}

/**
 * O problema de uma resposta de erro que o contrato não declara, ou `null`. Fora do contrato
 * (caminho desconhecido) não há o que conferir.
 */
export function undeclaredError(
  method: string,
  pathname: string,
  status: number,
  code: unknown,
): string | null {
  const operation = contractOperation(method, pathname);
  if (!operation || status < 400) return null;
  const id = operation.operationId;
  if (typeof code !== "string" || !Object.hasOwn(publicErrorStatus, code))
    return `${id}: ${status} sem código do vocabulário`;
  const body = Object.keys(
    operation.requestBody?.content["application/json"]?.schema?.properties ?? {},
  ).map((name) => ({ name, in: "body" }));
  if (!errorCodes(id, [...(operation.parameters ?? []), ...body]).includes(code as PublicErrorCode))
    return `${id}: ${code} não declarado`;
  if (publicErrorStatus[code as PublicErrorCode] !== status)
    return `${id}: ${code} com status ${status}, não ${publicErrorStatus[code as PublicErrorCode]}`;
  if (!operation.responses[String(status)]) return `${id}: status ${status} sem resposta declarada`;
  return null;
}
