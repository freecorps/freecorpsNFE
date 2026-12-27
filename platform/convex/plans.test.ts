import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { platformTest, person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import { assertEntityCapacity, requireEntitySlot } from "./lib/planCore";
import { planFor } from "./lib/usageCore";
import type { Id } from "./_generated/dataModel";
import { consoleProjectFor } from "../../tests/helpers/console";

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-plans-only",
  now: Date.UTC(2026, 9, 31, 12),
});
async function fixture() {
  const t = platformTest();
  const organizationId = await t.run((ctx) =>
    ctx.db.insert("organizations", {
      name: "Organização sintética",
      slug: crypto.randomUUID(),
      ownerCount: 1,
      memberCount: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const owner = await person(t, organizationId, "owner");
  const configure = async (freeMonthlyCents = 10000) =>
    t.mutation(internal.plans.configure, {
      enabled: true,
      expectedVersion: 0,
      filesBytes: 10 * 2 ** 30,
      databaseBytes: 2 ** 30,
      freeMonthlyCents,
      admissionsUntil: Date.now() + 86400000,
      evidence: "synthetic-local-proof",
    });
  return { t, organizationId, owner, configure };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const declaredCompany = {
  name: "Empresa sintética",
  address: {
    street: "Rua Exemplo",
    number: "100",
    complement: "",
    district: "Centro",
    city: "São Paulo",
    state: "SP",
    postalCode: "01001000",
  },
};

/**
 * A month of Intermediário from now, granted as a paid card invoice grants it (`applyInvoice`):
 * the catalog plan over the version in force, anchored at the payment.
 */

it("denies enrollment without rollout, unauthorized roles and cross-organization access", async () => {
  const f = await fixture();
  await expect(
    f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId }),
  ).rejects.toThrow("PLANS_DISABLED");
  await f.configure();
  const viewer = await person(f.t, f.organizationId, "viewer");
  await expect(
    viewer.query(api.plans.overview, {
      asOf: Date.now(),
      organizationId: f.organizationId,
      contextKey: "test",
    }),
  ).rejects.toThrow("ACCESS_DENIED");
  await expect(
    f.t.mutation(api.plans.claimFree, { organizationId: f.organizationId }),
  ).rejects.toThrow("UNAUTHENTICATED");
  const otherId = await f.t.run((ctx) =>
    ctx.db.insert("organizations", {
      name: "Outra organização",
      slug: "other-org",
      ownerCount: 1,
      memberCount: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  await expect(
    f.owner.query(api.plans.overview, {
      asOf: Date.now(),
      organizationId: otherId,
      contextKey: "other",
    }),
  ).rejects.toThrow("ACCESS_DENIED");
});

it("says OWNER_ONLY to an administrator while the Sandbox is open to the organization (#1444)", async () => {
  const f = await fixture();
  const admin = await person(f.t, f.organizationId, "admin");
  const availability = async (who: typeof admin, asOf = Date.now()) =>
    (
      await who.query(api.plans.overview, {
        asOf,
        organizationId: f.organizationId,
        contextKey: "test",
      })
    ).availability;
  const other = { canClaimFree: false, reason: expect.stringContaining("elegibilidade") };
  expect(await availability(admin)).toEqual(other);
  await f.configure();
  expect(await availability(f.owner)).toEqual({ canClaimFree: true, reason: null });
  expect(await availability(admin)).toEqual({ canClaimFree: false, reason: "OWNER_ONLY" });
  await expect(
    admin.mutation(api.plans.claimFree, { organizationId: f.organizationId }),
  ).rejects.toThrow("ACCESS_DENIED");
  // The admissions window closed, and then the organization with a plan.
  expect(await availability(admin, Date.now() + 2 * 86400000)).toEqual(other);
  await f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId });
  expect(await availability(admin)).toEqual(other);
});

it("claims permanent free once and reserves capacity exactly once", async () => {
  const f = await fixture();
  await f.configure();
  await f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId });
  await f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId });
  const result = await f.owner.query(api.plans.overview, {
    asOf: Date.now(),
    organizationId: f.organizationId,
    contextKey: "test",
  });
  expect(result.subscription).toMatchObject({ tier: "free", endsAt: null, version: 1 });
  expect(await f.t.run((ctx) => ctx.db.query("platformPlanSettings").unique())).toMatchObject({
    allocatedFreeMonthlyCents: 1700,
    allocatedFilesBytes: 384 * 2 ** 20,
  });
  const second = await f.owner.mutation(api.organizations.create, {
    name: "Segunda organização",
    slug: "second-synthetic",
  });
  await expect(
    f.owner.mutation(api.plans.claimFree, { organizationId: second.organizationId }),
  ).rejects.toThrow("FREE_PLAN_UNAVAILABLE");
});

it("admits a plan without custody budget and writes no custody field (ADR 0014 §7)", async () => {
  const f = await fixture();
  await f.configure();
  await f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId });
  const settings = await f.t.run((ctx) => ctx.db.query("platformPlanSettings").unique());
  expect(settings).toMatchObject({ allocatedFreeMonthlyCents: 1700 });
  expect(settings).not.toHaveProperty("custodyCents");
  expect(settings).not.toHaveProperty("allocatedCustodyCents");
  const allocation = await f.t.run((ctx) => ctx.db.query("platformPlanAllocations").unique());
  expect(allocation).toMatchObject({ tier: "free", freeMonthlyCents: 1700 });
  expect(allocation).not.toHaveProperty("custodyCents");
});

it("refuses enrollment without prefunded company cash and rolls back every reservation", async () => {
  const f = await fixture();
  await f.configure(1699);
  await expect(
    f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId }),
  ).rejects.toThrow("PLAN_UNAVAILABLE");
  expect(await f.t.run((ctx) => ctx.db.query("usagePlans").collect())).toEqual([]);
  expect(await f.t.run((ctx) => ctx.db.query("platformPlanAllocations").collect())).toEqual([]);
});

it("starts the owner's first organization in the Sandbox, and only that one", async () => {
  const f = await fixture();
  const create = (slug: string) =>
    f.owner.mutation(api.organizations.create, { name: "Organização nova", slug });
  const plan = (organizationId: Id<"organizations">) =>
    f.t.run((ctx) => planFor(ctx, organizationId));
  // The catalog off: the organization exists, with no plan.
  const early = await create("antes-do-catalogo");
  expect(await plan(early.organizationId)).toBeNull();
  await f.configure();
  const first = await create("primeira");
  expect(await plan(first.organizationId)).toMatchObject({ catalogTier: "free", endsAt: null });
  // The button of Uso e plano, pressed anyway, reserves nothing more.
  await f.owner.mutation(api.plans.claimFree, { organizationId: first.organizationId });
  const second = await create("segunda");
  expect(await plan(second.organizationId)).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.query("platformFreeClaims").collect())).toHaveLength(1);
  expect(await f.t.run((ctx) => ctx.db.query("platformPlanSettings").unique())).toMatchObject({
    allocatedFreeMonthlyCents: 1700,
  });
});

it("creates the organization without a plan when the Sandbox budget ran out", async () => {
  const f = await fixture();
  await f.configure(1699);
  const { organizationId } = await f.owner.mutation(api.organizations.create, {
    name: "Organização nova",
    slug: "sem-orcamento",
  });
  expect(await f.t.run((ctx) => planFor(ctx, organizationId))).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.query("platformFreeClaims").collect())).toEqual([]);
  expect(await f.t.run((ctx) => ctx.db.query("platformPlanAllocations").collect())).toEqual([]);
});

it("keeps the plan's company slot for a real company after the demonstration one", async () => {
  const f = await fixture();
  await f.configure();
  const { organizationId } = await f.owner.mutation(api.organizations.create, {
    name: "Organização nova",
    slug: "com-demonstracao",
  });
  const demonstration = () =>
    f.owner.mutation(api.onboarding.start, {
      organizationId,
      mode: "demonstration",
      expectedVersion: 0,
    });
  const declare = (cnpj: string) =>
    f.owner.mutation(api.companies.create, { organizationId, ...declaredCompany, cnpj });
  await demonstration();
  await declare("11222333000181");
  await expect(declare("11444777000161")).rejects.toThrow("QUOTA_EXCEEDED");
  // The same count decides whether the organization fits a plan of one company.
  await f.t.run((ctx) =>
    assertEntityCapacity(ctx, organizationId, PLATFORM_PLANS.essential.capacity),
  );
});

it("adds the demonstration company with the plan's only slot taken, but not without a plan", async () => {
  const f = await fixture();
  await f.configure();
  const start = (expectedVersion: number) =>
    f.owner.mutation(api.onboarding.start, {
      organizationId: f.organizationId,
      mode: "demonstration",
      expectedVersion,
    });
  await expect(start(0)).rejects.toThrow("PLAN_REQUIRED");
  await f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId });
  await f.owner.mutation(api.companies.create, {
    organizationId: f.organizationId,
    ...declaredCompany,
    cnpj: "11222333000181",
  });
  // Declaring the company chose the manual path, at version 1.
  expect((await start(1)).companyId).not.toBeNull();
});

it("enforces entity capacity and cannot disable enforcement to evade quotas", async () => {
  const f = await fixture();
  await f.configure();
  await f.owner.mutation(api.plans.claimFree, { organizationId: f.organizationId });
  await consoleProjectFor(f.t, f.organizationId);
  await f.owner.mutation(api.projects.create, {
    organizationId: f.organizationId,
    name: "Projeto",
    externalReference: "first",
  });
  await expect(
    f.owner.mutation(api.projects.create, {
      organizationId: f.organizationId,
      name: "Segundo",
      externalReference: "second",
    }),
  ).rejects.toThrow("QUOTA_EXCEEDED");
  await f.t.run((ctx) =>
    ctx.db.patch("organizations", f.organizationId, {
      memberCount: PLATFORM_PLANS.free.capacity.members,
    }),
  );
  await expect(
    f.t.run((ctx) => requireEntitySlot(ctx, f.organizationId, "members")),
  ).rejects.toThrow("QUOTA_EXCEEDED");
  const settings = (await f.t.run((ctx) => ctx.db.query("platformPlanSettings").unique()))!;
  await expect(
    f.t.mutation(internal.plans.configure, {
      enabled: false,
      expectedVersion: settings.version,
      filesBytes: settings.filesBytes,
      databaseBytes: settings.databaseBytes,
      freeMonthlyCents: settings.freeMonthlyCents,
      admissionsUntil: 0,
      evidence: "synthetic-disable",
    }),
  ).rejects.toThrow("OPERATION_CONFLICT");
});

describe("annual switch", () => {
  const annual = (f: Fixture, enabled: boolean, expectedVersion: number, evidence = "fase-e-ok") =>
    f.t.mutation(internal.plans.configureAnnual, { enabled, expectedVersion, evidence });
  const settings = (f: Fixture) => f.t.run((ctx) => ctx.db.query("platformPlanSettings").unique());

  it("refuses a stale version, short or long evidence and a misconfigured environment", async () => {
    const f = await fixture();
    await f.configure();
    await expect(annual(f, true, 0)).rejects.toThrow("OPERATION_CONFLICT");
    await expect(annual(f, true, 1, "curta")).rejects.toThrow("INVALID_REQUEST");
    await expect(annual(f, true, 1, "x".repeat(501))).rejects.toThrow("INVALID_REQUEST");
    vi.stubEnv("APP_ENV", "installation");
    await expect(annual(f, true, 1)).rejects.toThrow("Installation requires");
    vi.stubEnv("APP_ENV", "development");
    expect(await settings(f)).toMatchObject({ version: 1 });
    expect((await settings(f))?.annual).toBeUndefined();
  });
});
