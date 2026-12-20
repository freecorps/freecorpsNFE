import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { convexTest } from "convex-test";
import schema from "./schema";
import { internal } from "./_generated/api";
import { requirePlatformEnvironment } from "./environment";
import { signApiRequest } from "../auth-transport";
import { modules } from "../../tests/helpers/convex-modules";

const origin = "https://console.operator.invalid";
const site = "https://api.operator.invalid";
const secret = "b".repeat(64);
beforeEach(() => {
  for (const [name, value] of Object.entries({
    APP_ENV: "installation",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    WEBHOOK_MODE: "disabled",
    EMAIL_MODE: "disabled",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: secret,
    SITE_URL: origin,
    CONVEX_SITE_URL: site,
    API_URL: "https://rest.operator.invalid",
  }))
    vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("accepts an operator origin and reports it without enabling fiscal or collector access", async () => {
  const t = convexTest(schema, modules);
  expect(requirePlatformEnvironment()).toMatchObject({
    profile: "installation",
    local: false,
    appEnv: "installation",
    siteUrl: origin,
    apiUrl: "https://rest.operator.invalid",
    fiscalEnv: "disabled",
  });
  expect(await (await t.fetch("/health")).json()).toEqual({ status: "ok", sha: null });
  expect(await t.query(internal.operatorSummary.deployment, {})).toMatchObject({
    appEnv: "installation",
    productEnv: "sandbox",
    fiscalEnv: "disabled",
  });
  await expect(
    t.query(internal.mail.inbox, { email: "synthetic@operator.invalid" }),
  ).rejects.toThrow("Local mailbox unavailable");
  await expect(t.query(internal.testing.restoreProof.assertEmpty, {})).rejects.toThrow(
    "Local synthetic proof only",
  );
});
it("refuses direct REST calls and admits only those signed by the Worker", async () => {
  const t = convexTest(schema, modules);
  const direct = await t.fetch("/v1/companies");
  expect(direct.status).toBe(400);
  expect((await direct.json()).error.code).toBe("INVALID_REQUEST");
  const headers = await signApiRequest(
    { method: "GET", url: `${site}/v1/companies` },
    "203.0.113.4",
    secret,
  );
  const proxied = await t.fetch("/v1/companies", { headers });
  expect(proxied.status).toBe(401);
  expect((await proxied.json()).error.code).toBe("INVALID_API_KEY");
  expect((await t.fetch("/health")).status).toBe(200);
});
it.each([
  ["SITE_URL", "http://console.operator.invalid"],
  ["FISCAL_ENV", "production"],
  ["FNFE_CRONS", "on"],
  ["PRODUCT_ENV", "production"],
])("refuses unsafe installation setting %s=%s", (name, value) => {
  vi.stubEnv(name, value);
  expect(() => requirePlatformEnvironment()).toThrow();
});
it("refuses the retired NFS-e fiscal production mark on any deployment", async () => {
  const t = convexTest(schema, modules);
  // The fiscal production deployment is gone; only FNFE_ISSUANCE_FISCAL on the site issues for
  // real (ADR 0013), so the old mark is refused even empty.
  for (const url of [
    "https://elated-possum-295.convex.cloud",
    "https://modest-seal-118.convex.cloud",
    "https://brave-otter-123.convex.cloud",
    undefined,
  ])
    for (const mark of ["production", "", "disabled"]) {
      vi.stubEnv("CONVEX_CLOUD_URL", url);
      vi.stubEnv("FNFE_ISSUANCE_ENV", mark);
      expect(() => requirePlatformEnvironment()).toThrow(
        "Invalid platform configuration: FNFE_ISSUANCE_ENV",
      );
      vi.stubEnv("PRODUCT_ENV", "production");
      expect(() => requirePlatformEnvironment()).toThrow(
        "Invalid platform configuration: FNFE_ISSUANCE_ENV",
      );
      expect((await t.fetch("/health")).status).toBe(503);
      vi.stubEnv("PRODUCT_ENV", "sandbox");
    }
  vi.stubEnv("FNFE_ISSUANCE_ENV", undefined);
  expect(await t.query(internal.operatorSummary.deployment, {})).toMatchObject({
    productEnv: "sandbox",
    issuanceFiscal: "disabled",
  });
});
