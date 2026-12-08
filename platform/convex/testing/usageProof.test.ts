import { expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import { requirePlatformEnvironment } from "../environment";
import { environmentServed } from "../lib/environmentAccess";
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
  const { state, served } = await t.run(async (ctx) => {
    const company = (await ctx.db.get("companies", scope.companyId))!;
    return {
      state: await issuanceReleaseState(ctx, company),
      served: await environmentServed(ctx, company, "production", "documents:issue"),
    };
  });
  expect(state).toBe("cut");
  // And the access check serves no production to a demonstration company at all.
  expect(served).toBe(false);
});

it("refuses a company of another organization and a declared company", async () => {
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
  await t.run((ctx) => ctx.db.patch("companies", scope.companyId, { kind: "declared" }));
  await expect(
    t.mutation(internal.testing.usageProof.offerProduction, {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
    }),
  ).rejects.toThrow("Demonstration company only");
  expect(await gates()).toEqual([]);
});

/** The row the helper itself writes; each case below changes it where a real row differs. */
const offeredRow = {
  production: false,
  releasedBefore: true,
  blocked: false,
  actor: "native-proof",
  event: false,
};
it.each([
  // Real rows as the product writes them, each with its history event.
  ["a real release", { production: true, actor: "member:x", event: true }],
  [
    "a Freecorps block of a company never released",
    { releasedBefore: false, blocked: true, actor: "operator:freecorps", event: true },
  ],
  ["a real withdrawn release", { actor: "member:x", event: true }],
  // One difference at a time from the helper's own row, so each check of the guard counts alone.
  ["only a history event", { event: true }],
  ["only another actor", { actor: "member:x" }],
  ["only production open", { production: true }],
  ["only never released", { releasedBefore: false }],
  ["only blocked", { blocked: true }],
] as const)("refuses a company with %s", async (_name, change) => {
  const { t, scope, gates } = await fixture();
  const { event, ...row } = { ...offeredRow, ...change };
  await t.run(async (ctx) => {
    const eventId = event
      ? await ctx.db.insert("issuanceGateEvents", {
          organizationId: scope.organizationId,
          companyId: scope.companyId,
          version: 1,
          kind: "console_withdraw",
          production: row.production,
          blocked: row.blocked,
          reason: "Linha real",
          revokedKeys: 0,
          buildSha: "synthetic",
          deployment: "",
          createdAt: 0,
        })
      : undefined;
    await ctx.db.insert("issuanceGates", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      ...row,
      reason: "Linha real",
      version: 1,
      updatedAt: 0,
      ...(eventId ? { eventId } : {}),
    });
  });
  const before = await gates();
  await expect(
    t.mutation(internal.testing.usageProof.offerProduction, {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
    }),
  ).rejects.toThrow("Company has a release of its own");
  expect(await gates()).toEqual(before);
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
