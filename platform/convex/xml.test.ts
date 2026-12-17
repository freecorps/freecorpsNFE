import { convexTest } from "convex-test";
import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { internal } from "./_generated/api";
import { validationTarget } from "../../scripts/lib/validation.mjs";
import { processNfe } from "../../packages/fiscal-nfe/src/index";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import { modules } from "../../tests/helpers/convex-modules";
beforeEach(() => {
  for (const [name, value] of Object.entries(validationTarget.environment))
    vi.stubEnv(name, value as string);
});
afterEach(() => vi.unstubAllEnvs());
// O pipeline confere o corpus completo contra o manifesto. Aqui interessa a passagem
// de bytes e JSON pela action para cada formato, inclusive a rejeição de tamanho abaixo.
it.each(["invoice-authorized", "event-110111"])(
  "adaptador Node preserva o resultado de %s",
  async (id) => {
    const bytes = new Uint8Array(fixture(id));
    const result = await convexTest(schema, modules).action(internal.xml.validate, {
      bytes: bytes.buffer,
      evaluatedAt: corpus.evaluatedAt,
    });
    expect(JSON.parse(result.json)).toEqual(
      processNfe(bytes, { source: "synthetic", evaluatedAt: corpus.evaluatedAt }),
    );
  },
);
it("refuses the proof action in a fiscal production environment", async () => {
  vi.stubEnv("FISCAL_ENV", "production");
  await expect(
    convexTest(schema, modules).action(internal.xml.validate, {
      bytes: new Uint8Array(fixture("invoice-signed")).buffer,
      evaluatedAt: corpus.evaluatedAt,
    }),
  ).rejects.toThrow("Invalid platform configuration");
});
