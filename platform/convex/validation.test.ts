import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { internal } from "./_generated/api";
import { validationTarget } from "../../scripts/lib/validation.mjs";
import { modules } from "../../tests/helpers/convex-modules";

const nonce = "a0b1c2d3-1234-4567-89ab-123456789abc";
beforeEach(() => {
  for (const [name, value] of Object.entries(validationTarget.environment))
    vi.stubEnv(name, value as string);
});
afterEach(() => vi.unstubAllEnvs());

it("preserves the same probe on repeat initialization and isolates separate databases", async () => {
  const a = convexTest(schema, modules);
  const b = convexTest(schema, modules);
  const id = await a.mutation(internal.validation.createProbe, { nonce });
  const before = await a.query(internal.validation.readProbe, {});
  expect(
    await a.mutation(internal.validation.createProbe, {
      nonce: "ffffffff-1234-4567-89ab-123456789abc",
    }),
  ).toBe(id);
  expect(await a.query(internal.validation.readProbe, {})).toEqual(before);
  expect(await b.query(internal.validation.readProbe, {})).toBeNull();
});

it.each(["APP_ENV", "FISCAL_ENV"])(
  "rejects mutations before writing when %s is misconfigured",
  async (variable) => {
    const t = convexTest(schema, modules);
    vi.stubEnv(variable, "production");
    await expect(t.mutation(internal.validation.createProbe, { nonce })).rejects.toThrow(
      "Invalid platform configuration",
    );
    vi.stubEnv(variable, validationTarget.environment[variable]);
    expect(await t.query(internal.validation.readProbe, {})).toBeNull();
  },
);

it("limits the public HTTP interface to health and reports invalid configuration", async () => {
  const t = convexTest(schema, modules);
  const health = await t.fetch("/health");
  expect(health.status).toBe(200);
  // Validation keeps describing itself to the scripts that compare it (`sameRevision`); only the
  // site's own profile hides its switches. Unpublished code must not claim a verified commit.
  expect(await health.json()).toEqual({
    status: "ok",
    appEnv: "validation",
    productEnv: "sandbox",
    fiscalEnv: validationTarget.environment.FISCAL_ENV,
    issuanceFiscal: "disabled",
    issuanceSefinApi: "v1",
    captureFiscal: "disabled",
    manifestFiscal: "disabled",
    nfseCaptureFiscal: "disabled",
    sha: null,
  });
  expect((await t.fetch("/v1/issue", { method: "POST" })).status).toBe(404);
  vi.stubEnv("APP_ENV", "production");
  const broken = await t.fetch("/health");
  expect([broken.status, broken.headers.get("cache-control")]).toEqual([503, "no-store"]);
});

it("registers no jobs even if a cron environment variable is accidentally enabled", async () => {
  vi.stubEnv("FNFE_CRONS", "on");
  const { default: crons } = await import("./crons");
  expect(JSON.parse((crons as unknown as { export(): string }).export())).toEqual({});
});
