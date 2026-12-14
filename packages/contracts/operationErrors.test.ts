import { describe, expect, it } from "vite-plus/test";
import { publicErrorStatus, routes, transferPaths } from "./src/external";
import {
  errorCodes,
  errorsByStatus,
  operationErrors,
  transportErrors,
  undeclaredErrors,
  type PublicErrorCode,
} from "./src/operationErrors";

const sorted = (values: Iterable<string>) => [...values].sort((a, b) => a.localeCompare(b));
const transferIds = Object.values(transferPaths).flatMap((methods) =>
  Object.values(methods).map((operation) => operation.operationId),
);
/** Path, query and body names of each JSON route, as the generation reads them. */
const routeParameters = (name: keyof typeof routes) => {
  const { shape } = routes[name].input;
  const body: unknown = shape.body;
  const bodyKeys =
    body &&
    typeof body === "object" &&
    "shape" in body &&
    body.shape &&
    typeof body.shape === "object"
      ? Object.keys(body.shape)
      : [];
  return [
    ...Object.keys(shape.path.shape).map((key) => ({ name: key, in: "path" })),
    ...Object.keys(shape.query.shape).map((key) => ({ name: key, in: "query" })),
    ...bodyKeys.map((key) => ({ name: key, in: "body" })),
  ];
};

describe("erros por operação (#661)", () => {
  it("declara os erros de exatamente as operações do contrato", () => {
    expect(sorted(Object.keys(operationErrors))).toEqual(
      sorted([...Object.keys(routes), ...transferIds]),
    );
  });

  it("todo código do vocabulário é declarado por alguma operação ou diz por que não é", () => {
    const declared = new Set<PublicErrorCode>();
    for (const name of Object.keys(routes) as (keyof typeof routes)[])
      for (const code of errorCodes(name, routeParameters(name))) declared.add(code);
    for (const methods of Object.values(transferPaths))
      for (const operation of Object.values(methods))
        for (const code of errorCodes(operation.operationId, operation.parameters))
          declared.add(code);
    const vocabulary = Object.keys(publicErrorStatus) as PublicErrorCode[];
    expect(sorted(vocabulary.filter((code) => !declared.has(code)))).toEqual(
      sorted(Object.keys(undeclaredErrors)),
    );
  });

  it("acrescenta só códigos além do transporte e omite só o que o transporte daria", () => {
    for (const [name, spec] of Object.entries(operationErrors)) {
      for (const code of spec.add ?? [])
        expect(transportErrors as readonly string[], `${name} ${code}`).not.toContain(code);
      for (const code of spec.omit ?? [])
        expect([...transportErrors, "NOT_FOUND"], `${name} ${code}`).toContain(code);
      expect(new Set(spec.add).size, name).toBe(spec.add?.length ?? 0);
    }
  });

  it("deriva NOT_FOUND do recurso selecionado e respeita a custódia fria", () => {
    expect(errorCodes("getExport", routeParameters("getExport"))).toContain("NOT_FOUND");
    expect(errorCodes("listDocuments", routeParameters("listDocuments"))).toContain("NOT_FOUND");
    expect(errorCodes("createExport", routeParameters("createExport"))).toContain("NOT_FOUND");
    expect(errorCodes("listCompanies", routeParameters("listCompanies"))).not.toContain(
      "NOT_FOUND",
    );
    expect(errorCodes("getCapabilities", [])).toEqual([
      "INVALID_API_KEY",
      "SCOPE_DENIED",
      "ENVIRONMENT_DENIED",
      "INVALID_REQUEST",
      "RATE_LIMITED",
      "UNAVAILABLE",
    ]);
  });

  it("agrupa os códigos pelo status do vocabulário, em ordem crescente", () => {
    expect(
      errorsByStatus(["UNAVAILABLE", "NOT_FOUND", "INVALID_REQUEST", "IDEMPOTENCY_CONFLICT"]),
    ).toEqual([
      [400, ["INVALID_REQUEST"]],
      [404, ["NOT_FOUND"]],
      [409, ["IDEMPOTENCY_CONFLICT"]],
      [503, ["UNAVAILABLE"]],
    ]);
  });
});
