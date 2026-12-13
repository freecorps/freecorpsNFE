import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import {
  fieldRows,
  headingAnchor,
  operationMarkdown,
  type OperationInput,
} from "./api-markdown.ts";

type Spec = {
  security: OperationInput["security"];
  components: {
    securitySchemes: OperationInput["securitySchemes"];
    schemas: OperationInput["schemas"];
  };
  paths: Record<string, Record<string, OperationInput["operation"] & { operationId: string }>>;
};
const spec = JSON.parse(
  readFileSync(new URL("../../../../docs/v1.0/openapi.json", import.meta.url), "utf8"),
) as Spec;
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
);
const markdownOf = ({ path, method, operation }: (typeof operations)[number]) =>
  operationMarkdown({
    title: `Título de ${operation.operationId}`,
    operationId: operation.operationId,
    method,
    path,
    server: "https://api.nfe.freecorps.com.br",
    operation,
    security: spec.security,
    securitySchemes: spec.components.securitySchemes,
    schemas: spec.components.schemas,
  });

describe("operationMarkdown", () => {
  it("descreve cada operação do contrato: rota, autenticação, parâmetros, corpo, respostas e schemas", () => {
    expect(operations.length).toBeGreaterThanOrEqual(61);
    for (const item of operations) {
      const md = markdownOf(item);
      const { operation } = item;
      expect(md).toMatch(new RegExp(`^# Título de ${operation.operationId}\n`));
      expect(md).toContain(`\`${item.method.toUpperCase()} ${item.path}\``);
      expect(md).toContain(`Operação \`${operation.operationId}\``);
      expect(md).toMatch(/Autenticação: |Sem autenticação\./);
      for (const parameter of operation.parameters ?? [])
        expect(md, operation.operationId).toContain(`| \`${parameter.name}\` | ${parameter.in} |`);
      for (const media of Object.values(operation.requestBody?.content ?? {})) {
        const properties = media.schema?.properties;
        if (properties && typeof properties === "object")
          for (const name of Object.keys(properties))
            expect(md, operation.operationId).toContain(`| \`${name}\` |`);
      }
      for (const status of Object.keys(operation.responses))
        expect(md, operation.operationId).toMatch(
          new RegExp(`^### ${status === "default" ? "Demais status" : status}`, "m"),
        );
      // Every schema the text links to has its own section on the page.
      const anchors = new Set(
        [...md.matchAll(/^### (.+)$/gm)].map(([, heading]) => headingAnchor(heading!)),
      );
      for (const [, target] of md.matchAll(/\]\(#([^)]+)\)/g))
        expect(anchors, `${operation.operationId} #${target}`).toContain(target);
      expect(md).not.toMatch(/undefined|\[object Object\]/);
    }
  });

  it("gera a âncora do título como o GitHub: mantém - e _, tira o resto da pontuação", () => {
    expect(headingAnchor("listCfopResponse")).toBe("listcfopresponse");
    expect(headingAnchor("Error_Response.v2")).toBe("error_responsev2");
    expect(headingAnchor("Demais status (default)")).toBe("demais-status-default");
  });

  it("nomeia os campos aninhados pelo caminho, as variantes pelo número e os itens com []", () => {
    const rows = fieldRows({
      type: "object",
      required: ["taker"],
      properties: {
        taker: {
          oneOf: [
            { type: "object", properties: { kind: { const: "national" } } },
            { type: "object", properties: { kind: { const: "foreign" } } },
          ],
        },
        items: {
          type: "array",
          items: { type: "object", properties: { id: { type: "string", maxLength: 8 } } },
        },
        note: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    });
    expect(rows.map((row) => row[0])).toEqual([
      "`taker`",
      "`taker (variante 1).kind`",
      "`taker (variante 2).kind`",
      "`items`",
      "`items[].id`",
      "`note`",
    ]);
    expect(rows[0]![2]).toBe("sim");
    expect(rows[3]![1]).toBe("array<object>");
    expect(rows[4]![3]).toBe("Máximo de caracteres: 8.");
    expect(rows[5]![1]).toBe("string | null");
  });

  it("leva as restrições das variantes escalares e numera uma união de uniões como uma lista só", () => {
    const object = (kind: string) => ({ type: "object", properties: { kind: { const: kind } } });
    const rows = fieldRows({
      type: "object",
      properties: {
        key: {
          oneOf: [
            { type: "string", pattern: "^a$" },
            { type: "string", pattern: "^b$" },
          ],
        },
        role: { anyOf: [{ type: "string", enum: ["x", "y"] }, { type: "null" }] },
        payload: { oneOf: [{ oneOf: [object("a"), object("b")] }, object("c")] },
      },
    });
    const byName = new Map(rows.map((row) => [row[0], row]));
    expect(byName.get("`key`")![3]).toBe(
      "Variante 1: Expressão regular `^a$`. Variante 2: Expressão regular `^b$`.",
    );
    expect(byName.get("`role`")![3]).toBe('Um de: `"x"`, `"y"`.');
    expect(byName.get("`payload`")![1]).toBe("object | object | object");
    expect(rows.map((row) => row[0]).filter((name) => name?.startsWith("`payload ("))).toEqual([
      "`payload (variante 1).kind`",
      "`payload (variante 2).kind`",
      "`payload (variante 3).kind`",
    ]);
  });
});
