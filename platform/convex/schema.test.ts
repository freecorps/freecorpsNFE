import { expect, it } from "vite-plus/test";
import schema from "./schema";

/**
 * Convex refuses the whole push of a schema with an identifier longer than 64 characters, and
 * `convex-test` accepts it: #289 reached `main` that way and blocked the deploy.
 */
it("mantém cada nome de índice dentro do limite de 64 caracteres do Convex", () => {
  const tooLong = Object.entries(schema.tables).flatMap(([table, definition]) =>
    definition[" indexes"]()
      .map((index) => index.indexDescriptor)
      .filter((name) => name.length > 64)
      .map((name) => `${table}.${name} (${name.length})`),
  );
  expect(tooLong).toEqual([]);
});
