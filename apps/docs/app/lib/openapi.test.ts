import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { apiDescription, apiSidebar, type Spec } from "./openapi.ts";

type Operation = { operationId: string; description?: string; tags?: string[] };
const spec = JSON.parse(
  readFileSync(new URL("../../../../docs/v1.0/openapi.json", import.meta.url), "utf8"),
) as Spec & { paths: Record<string, Record<string, Operation>> };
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

  it("sem descrição no contrato, cai na rota", () => {
    expect(apiDescription({}, "post", "/v1/issuances")).toBe("POST /v1/issuances.");
  });
});

describe("apiSidebar", () => {
  it("agrupa cada operação uma vez, pela tag do contrato e na ordem das tags", () => {
    const pages = apiSidebar(spec);
    const separators = pages.filter((page) => page.startsWith("---"));
    expect(separators).toEqual(spec.tags!.map(({ name }) => `---${name}---`));
    expect(pages.filter((page) => !page.startsWith("---")).sort()).toEqual(
      operations.map(({ operation }) => operation.operationId.toLowerCase()).sort(),
    );
    // A prontidão da emissão fica com a emissão, não num grupo do segmento da rota.
    const issuance = pages.indexOf("---Emissão NFS-e---");
    expect(pages.slice(issuance, pages.indexOf("---Webhooks---"))).toContain(
      "getissuancereadiness",
    );
  });

  it("para o build quando uma operação não tem tag do contrato", () => {
    const untagged: Spec = {
      tags: [{ name: "Capacidades" }],
      paths: { "/v1/capabilities": { get: { operationId: "getCapabilities" } } },
    };
    expect(() => apiSidebar(untagged)).toThrow(
      "Operação sem tag do contrato: GET /v1/capabilities",
    );
  });
});
