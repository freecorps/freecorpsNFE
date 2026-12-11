import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { convexTest } from "convex-test";
import schema from "./schema";
import { healthResponse } from "./health";
import { modules } from "../../tests/helpers/convex-modules";

beforeEach(() => {
  for (const [name, value] of Object.entries({
    APP_ENV: "installation",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    WEBHOOK_MODE: "disabled",
    EMAIL_MODE: "disabled",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: "b".repeat(64),
    SITE_URL: "https://console.operator.invalid",
    CONVEX_SITE_URL: "https://api.operator.invalid",
    API_URL: "https://rest.operator.invalid",
  }))
    vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The context of an HTTP action whose database refuses every transaction. */
function databaseDown() {
  const failure = new Error("persistence unreachable at db-internal.invalid:5432");
  return {
    runMutation: () => Promise.reject(failure),
    runQuery: () => Promise.reject(failure),
  } as unknown as Parameters<typeof healthResponse>[0];
}

it("answers ok after reading the database, with the status and revision only", async () => {
  const t = convexTest(schema, modules);
  // A probe row of the validation run exists: the anonymous answer still says nothing of it.
  await t.run((ctx) =>
    ctx.db.insert("validationProbes", {
      key: "persistence-v1",
      nonce: "00000000-0000-4000-8000-000000000000",
      createdAt: 0,
    }),
  );
  const health = await t.fetch("/health");
  expect(health.status).toBe(200);
  expect(health.headers.get("cache-control")).toBe("no-store");
  expect(await health.json()).toEqual({ status: "ok", sha: null });
});

it("turns red when the database does not answer, without saying why", async () => {
  const health = await healthResponse(databaseDown());
  expect(health.status).toBe(503);
  expect(health.headers.get("cache-control")).toBe("no-store");
  // Only the status: the error's host, message or stack never reach an anonymous caller.
  expect(await health.text()).toBe(JSON.stringify({ status: "unavailable" }));
});

it("reports an invalid profile as misconfigured before reading the database", async () => {
  vi.stubEnv("SITE_URL", "not a url");
  const health = await healthResponse(databaseDown());
  expect(health.status).toBe(503);
  expect(await health.json()).toEqual({ status: "misconfigured" });
});
