import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { apiDescription } from "./openapi.ts";

type Operation = { operationId: string; description?: string };
const spec = JSON.parse(
  readFileSync(new URL("../../../../docs/v1.0/openapi.json", import.meta.url), "utf8"),
) as { paths: Record<string, Record<string, Operation>> };
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
);

describe("apiDescription", () => {
  it("dá a cada página da referência uma descrição própria, em texto, com no máximo 180 caracteres", () => {
    const descriptions = operations.map(({ path, method, operation }) =>
      apiDescription(operation, method, path),
    );
    expect(new Set(descriptions).size).toBe(operations.length);
    for (const description of descriptions) {
      expect(description).not.toContain("`");
      expect(description).not.toMatch(/^Escopo da chave/);
      expect(description.length).toBeLessThanOrEqual(180);
      expect(description).toMatch(/\.$/);
    }
  });

  it("usa a primeira frase da descrição do contrato, sem as marcas de código", () => {
    expect(
      apiDescription(
        { description: "Devolve a `emissão` com estado. Acompanhe por `getIssuance`." },
        "get",
        "/v1/issuances/{id}",
      ),
    ).toBe("Devolve a emissão com estado.");
  });

  it("sem descrição no contrato, cai na rota", () => {
    expect(apiDescription({}, "post", "/v1/issuances")).toBe("POST /v1/issuances.");
  });
});
