import { expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  SYNTHETIC_ISSUER_CNPJ,
  person,
  platformTest,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../../tests/helpers/platform";

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-plan-catalog-proof",
});

type Settings = Omit<Doc<"platformPlanSettings">, "_id" | "_creationTime">;
const JOURNEY = "synthetic-journey-run";

const organization = (t: PlatformTest) =>
  t.run((ctx) =>
    ctx.db.insert("organizations", {
      name: "Organização sintética",
      slug: crypto.randomUUID(),
      ownerCount: 1,
      memberCount: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );

async function fixture() {
  const t = platformTest();
  const organizationId = await organization(t);
  const owner = await person(t, organizationId, "owner");
  const settings = () =>
    t.run(async (ctx) => {
      const row = await ctx.db.query("platformPlanSettings").unique();
      if (!row) return null;
      const { _id, _creationTime, ...fields } = row;
      return fields as Settings;
    });
  const configure = (expectedVersion: number, enabled = true, evidence = JOURNEY) =>
    t.mutation(internal.plans.configure, {
      enabled,
      expectedVersion,
      filesBytes: 1000 * 2 ** 30,
      databaseBytes: 100 * 2 ** 30,
      custodyCents: 1_000_000,
      freeMonthlyCents: 100_000,
      admissionsUntil: Date.now() + 86400000,
      evidence,
    });
  const restore = (prior: Settings | null, evidence = JOURNEY) =>
    t.mutation(internal.testing.planCatalogProof.restore, { prior, evidence, organizationId });
  /** The free plan through the same mutation the console's "Ativar gratuito" calls. */
  const claimFree = (id: Id<"organizations"> = organizationId, who = owner) =>
    who.mutation(api.plans.claimFree, { organizationId: id });
  // An organization another journey creates afterwards, which never gets a plan.
  const planless = await organization(t);
  const planlessOwner = await person(t, planless, "owner");
  const createCompany = () =>
    planlessOwner.mutation(api.companies.create, {
      organizationId: planless,
      cnpj: SYNTHETIC_ISSUER_CNPJ,
      name: "Empresa sintética",
      address: {
        street: "Rua sintética",
        number: "1",
        complement: "",
        district: "Centro",
        city: "Cidade sintética",
        state: "SP",
        postalCode: "01000-000",
      },
    });
  /** The settings counters against the sum of the allocations left. */
  const bookkeeping = () =>
    t.run(async (ctx) => {
      const row = await ctx.db.query("platformPlanSettings").unique();
      const allocations = await ctx.db.query("platformPlanAllocations").collect();
      const sum = (field: "filesBytes" | "databaseBytes" | "custodyCents" | "freeMonthlyCents") =>
        allocations.reduce((total, a) => total + a[field], 0);
      return {
        counters: [
          row?.allocatedFilesBytes ?? 0,
          row?.allocatedDatabaseBytes ?? 0,
          row?.allocatedCustodyCents ?? 0,
          row?.allocatedFreeMonthlyCents ?? 0,
        ],
        allocations: [
          sum("filesBytes"),
          sum("databaseBytes"),
          sum("custodyCents"),
          sum("freeMonthlyCents"),
        ],
      };
    });
  return { t, organizationId, settings, configure, restore, claimFree, createCompany, bookkeeping };
}

it("undoes the journey: catalog off, its allocation gone and organizations without a plan work", async () => {
  const f = await fixture();
  await f.configure(0);
  await f.claimFree();
  await expect(f.createCompany()).rejects.toThrow("PLAN_REQUIRED");
  const during = await f.bookkeeping();
  expect(during.counters).toEqual(during.allocations);
  expect(during.allocations.some((n) => n > 0)).toBe(true);
  expect(await f.restore(null)).toBe("restored");
  expect(await f.settings()).toBeNull();
  expect(await f.bookkeeping()).toEqual({ counters: [0, 0, 0, 0], allocations: [0, 0, 0, 0] });
  await expect(f.createCompany()).resolves.toBeTruthy();
  // A retry after the restore changes nothing.
  expect(await f.restore(null)).toBe("unchanged");
});

it("puts back a disabled catalog row exactly and leaves an untouched catalog alone", async () => {
  const f = await fixture();
  await f.configure(0, false, "previous-operator");
  const prior = (await f.settings())!;
  // The journey's write failed before committing: nothing to undo.
  expect(await f.restore(prior)).toBe("unchanged");
  await f.configure(prior.version);
  await f.claimFree();
  await expect(f.createCompany()).rejects.toThrow("PLAN_REQUIRED");
  expect(await f.restore(prior)).toBe("restored");
  expect(await f.settings()).toEqual(prior);
  const after = await f.bookkeeping();
  expect(after.counters).toEqual(after.allocations);
  await expect(f.createCompany()).resolves.toBeTruthy();
});

it("refuses an enabled prior and a catalog changed since the journey", async () => {
  const f = await fixture();
  await f.configure(0);
  const enabled = (await f.settings())!;
  await expect(f.restore(enabled)).rejects.toThrow("OPERATION_CONFLICT");
  // Another organization got its plan on the journey's catalog: the counters are not the
  // journey's alone.
  const other = await organization(f.t);
  await f.claimFree(other, await person(f.t, other, "owner"));
  await expect(f.restore(null)).rejects.toThrow("OPERATION_CONFLICT");
  // Someone reconfigured the catalog after the journey's write.
  await f.configure(1, true, "another-operator");
  await expect(f.restore(null)).rejects.toThrow("OPERATION_CONFLICT");
  expect(await f.settings()).toMatchObject({ enabled: true, version: 2 });
});

it("refuses a catalog written again after the journey, even with its evidence and counters", async () => {
  const f = await fixture();
  await f.configure(0);
  await f.t.mutation(internal.plans.configureAnnual, {
    enabled: true,
    expectedVersion: 1,
    evidence: "annual-operator",
  });
  await expect(f.restore(null)).rejects.toThrow("OPERATION_CONFLICT");
  expect(await f.settings()).toMatchObject({ enabled: true, version: 2, evidence: JOURNEY });
});

it("never undoes a write over a catalog that was already on", async () => {
  const f = await fixture();
  await f.configure(0, true, "previous-operator");
  const enabled = (await f.settings())!;
  await f.configure(1);
  const journey = await f.settings();
  await expect(f.restore(enabled)).rejects.toThrow("OPERATION_CONFLICT");
  expect(await f.settings()).toEqual(journey);
});

it("never takes another writer's catalog for the journey's", async () => {
  const f = await fixture();
  // Another writer took version 1 first; the journey's configure then fails.
  await f.configure(0, true, "another-operator");
  await expect(f.configure(0)).rejects.toThrow("OPERATION_CONFLICT");
  await expect(f.restore(null)).rejects.toThrow("OPERATION_CONFLICT");
  expect(await f.settings()).toMatchObject({
    enabled: true,
    version: 1,
    evidence: "another-operator",
  });
});

it("is refused outside the local development deployment", async () => {
  const f = await fixture();
  await f.configure(0);
  // The default profile (`APP_ENV` unset or unknown) is the controlled validation deployment.
  vi.stubEnv("APP_ENV", "validation");
  vi.stubEnv("SITE_URL", "https://freecorpsnfe-validation.freecorps.workers.dev");
  vi.stubEnv("EMAIL_MODE", "disabled");
  vi.stubEnv("AUTH_PROXY_MODE", "signed");
  vi.stubEnv("AUTH_PROXY_SECRET", "a".repeat(64));
  await expect(f.restore(null)).rejects.toThrow("Local synthetic proof only");
  vi.stubEnv("APP_ENV", "installation");
  vi.stubEnv("SITE_URL", "https://synthetic.invalid");
  vi.stubEnv("CONVEX_SITE_URL", "https://synthetic-deployment.convex.site");
  vi.stubEnv("API_URL", "https://api.synthetic.invalid");
  await expect(f.restore(null)).rejects.toThrow("Local synthetic proof only");
  expect(await f.settings()).toMatchObject({ enabled: true, version: 1 });
});
