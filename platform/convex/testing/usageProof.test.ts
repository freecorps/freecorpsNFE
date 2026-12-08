import { expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import { requirePlatformEnvironment } from "../environment";
import { issuanceReleaseState } from "../lib/issuanceRelease";
import { person, platformTest, usePlatformEnvironment } from "../../../tests/helpers/platform";

usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-usage-proof",
});

async function fixture() {
  const t = platformTest();
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "a".repeat(64),
    suffix: crypto.randomUUID(),
  });
  const viewer = await person(t, scope.organizationId, "viewer");
  const offered = () =>
    viewer.query(api.deployment.environments, { organizationId: scope.organizationId });
  const gates = () => t.run((ctx) => ctx.db.query("issuanceGates").collect());
  return { t, scope, offered, gates };
}

it("offers Produção to the synthetic organization without opening any fiscal path", async () => {
  const { t, scope, offered, gates } = await fixture();
  expect(await offered()).toEqual(["sandbox"]);
  const args = { organizationId: scope.organizationId, companyId: scope.companyId };
  await t.mutation(internal.testing.usageProof.offerProduction, args);
  // Repeating it keeps the single row.
  await t.mutation(internal.testing.usageProof.offerProduction, args);
  expect(await offered()).toEqual(["sandbox", "production"]);
  expect(await gates()).toEqual([
    expect.objectContaining({ production: false, releasedBefore: true, blocked: false }),
  ]);
  // Locally the issuance switch is always off and nothing reaches a fiscal source: the company
  // reads as cut, so it can neither issue, nor cancel, nor reconcile.
  expect(requirePlatformEnvironment()).toMatchObject({
    fiscalEnv: "disabled",
    issuanceFiscal: "disabled",
    captureFiscal: "disabled",
  });
  const state = await t.run(async (ctx) =>
    issuanceReleaseState(ctx, (await ctx.db.get("companies", scope.companyId))!),
  );
  expect(state).toBe("cut");
});

it("refuses a company of another organization and a company with a real release", async () => {
  const { t, scope, gates } = await fixture();
  const other = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "b".repeat(64),
    suffix: crypto.randomUUID(),
  });
  await expect(
    t.mutation(internal.testing.usageProof.offerProduction, {
      organizationId: scope.organizationId,
      companyId: other.companyId,
    }),
  ).rejects.toThrow("Synthetic company outside the organization");
  expect(await gates()).toEqual([]);
  await t.run((ctx) =>
    ctx.db.insert("issuanceGates", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      production: true,
      releasedBefore: true,
      actor: "member:synthetic",
      reason: "Liberação real",
      version: 1,
      updatedAt: Date.now(),
    }),
  );
  await expect(
    t.mutation(internal.testing.usageProof.offerProduction, {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
    }),
  ).rejects.toThrow("Company has a real release");
});

it.each([
  [
    "validation",
    {
      APP_ENV: "validation",
      PRODUCT_ENV: "production",
      FNFE_PROOF_FISCAL_ENV: "production",
      EMAIL_MODE: "disabled",
      SITE_URL: "https://freecorpsnfe-validation.freecorps.workers.dev",
    },
  ],
  [
    "installation",
    {
      APP_ENV: "installation",
      EMAIL_MODE: "disabled",
      AUTH_PROXY_MODE: "signed",
      AUTH_PROXY_SECRET: "b".repeat(64),
      SITE_URL: "https://console.operator.invalid",
      CONVEX_SITE_URL: "https://api.operator.invalid",
      API_URL: "https://rest.operator.invalid",
    },
  ],
])("refuses the hosted %s profile", async (profile, env) => {
  const { t, scope, gates } = await fixture();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  expect(requirePlatformEnvironment()).toMatchObject({ profile, local: false });
  await expect(
    t.mutation(internal.testing.usageProof.offerProduction, {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
    }),
  ).rejects.toThrow("Local synthetic proof only");
  expect(await gates()).toEqual([]);
});
