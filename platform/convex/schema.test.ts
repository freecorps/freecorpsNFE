import { expect, it } from "vite-plus/test";
import schema from "./schema";

type Index = { indexDescriptor: string; fields: string[] };

/**
 * Índices de cada tabela, inclusive os em construção (`staged: true`), que `" indexes"()` omite
 * e o Convex também recusa no push quando o nome passa do limite.
 */
const indexes = Object.entries(schema.tables).flatMap(([table, definition]) => {
  const { stagedDbIndexes } = definition as unknown as { stagedDbIndexes: Index[] };
  return [...definition[" indexes"](), ...stagedDbIndexes].map(
    ({ indexDescriptor: name, fields }) => ({ table, name, fields }),
  );
});

/**
 * Convex refuses the whole push of a schema with an identifier longer than 64 characters, and
 * `convex-test` accepts it: #289 reached `main` that way and blocked the deploy.
 */
it("mantém cada nome de índice dentro do limite de 64 caracteres do Convex", () => {
  const tooLong = indexes
    .filter(({ name }) => name.length > 64)
    .map(({ table, name }) => `${table}.${name} (${name.length})`);
  expect(tooLong).toEqual([]);
});

/**
 * Índices cujo nome não lista os campos, cada um com o motivo. Uma exceção que some do schema
 * também reprova: renomeado o índice, ela sai daqui.
 */
const unnamedFields: Record<string, string> = {
  "documentFiscalEvidence.by_variant":
    "nome anterior à regra; renomear reconstrói o índice no deploy e muda as leituras que o usam",
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * As guidelines do Convex pedem que o nome do índice liste os campos na ordem. O separador
 * `_and_` é o das guidelines; o `_` sozinho vem de índices anteriores a elas e diz o mesmo. Um
 * campo aninhado (`noticeMail.state`) aparece com `_` no lugar do ponto.
 */
it("nomeia em ordem todos os campos de cada índice", () => {
  const unnamed = indexes
    .filter(({ name, fields }) => {
      const pattern = fields.map((field) => escape(field.replaceAll(".", "_"))).join("(?:_and_|_)");
      return !new RegExp(`^by_${pattern}$`).test(name);
    })
    .map(({ table, name }) => `${table}.${name}`);
  expect(unnamed.sort()).toEqual(Object.keys(unnamedFields).sort());
});
