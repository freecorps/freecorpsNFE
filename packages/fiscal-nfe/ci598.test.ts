import { expect, it } from "vite-plus/test";

// Descartável (#598): prova no CI que um teste novo executa a área.
it("teste descartável da #598", () => {
  expect(1 + 1).toBe(2);
});
