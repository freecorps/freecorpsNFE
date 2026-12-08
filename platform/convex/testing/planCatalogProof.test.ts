import { expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import {
  SYNTHETIC_ISSUER_CNPJ,
  person,
  platformTest,
  usePlatformEnvironment,
} from "../../../tests/helpers/platform";

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-plan-catalog-proof",
});

type Settings = Omit<Doc<"platformPlanSettings">, "_id" | "_creationTime">;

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
  const settings = () =>
    t.run(async (ctx) => {
      const row = await ctx.db.query("platformPlanSettings").unique();
      if (!row) return null;
      const { _id, _creationTime, ...fields } = row;
      return fields as Settings;
    });
  const configure = (expectedVersion: number, enabled = true) =>
    t.mutation(internal.plans.configure, {
      enabled,
      expectedVersion,
      filesBytes: 10 * 2 ** 30,
      databaseBytes: 2 ** 30,
      custodyCents: 100000,
      freeMonthlyCents: 10000,
      admissionsUntil: Date.now() + 86400000,
      evidence: "synthetic-local-proof",
    });
  const restore = (prior: Settings | null, configuredVersion = (prior?.version ?? 0) + 1) =>
    t.mutation(internal.testing.planCatalogProof.restore, { prior, configuredVersion });
  const createCompany = () =>
    owner.mutation(api.companies.create, {
      organizationId,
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
  return { t, settings, configure, restore, createCompany };
}

it("turns off the catalog the journey turned on, so organizations without a plan work again", async () => {
  const f = await fixture();
  await f.configure(0);
  await expect(f.createCompany()).rejects.toThrow("PLAN_REQUIRED");
  expect(await f.restore(null)).toBe("restored");
  expect(await f.settings()).toBeNull();
  await expect(f.createCompany()).resolves.toBeTruthy();
  // A retry after the restore changes nothing.
  expect(await f.restore(null)).toBe("unchanged");
});

it("puts back a disabled catalog row exactly and leaves an untouched catalog alone", async () => {
  const f = await fixture();
  await f.configure(0, false);
  const prior = (await f.settings())!;
  // The journey's write failed before committing: nothing to undo.
  expect(await f.restore(prior)).toBe("unchanged");
  await f.configure(prior.version);
  expect(await f.restore(prior)).toBe("restored");
  expect(await f.settings()).toEqual(prior);
});

it("refuses an enabled prior, a catalog changed since the journey and a mismatched version", async () => {
  const f = await fixture();
  await f.configure(0);
  const enabled = (await f.settings())!;
  await expect(f.restore(enabled)).rejects.toThrow("OPERATION_CONFLICT");
  await expect(f.restore(null, 2)).rejects.toThrow("INVALID_REQUEST");
  // Someone reconfigured the catalog after the journey's write: it is not the journey's to undo.
  await f.configure(1);
  await expect(f.restore(null)).rejects.toThrow("OPERATION_CONFLICT");
  expect(await f.settings()).toMatchObject({ enabled: true, version: 2 });
});

it("is refused by the hosted installation", async () => {
  const f = await fixture();
  await f.configure(0);
  vi.stubEnv("APP_ENV", "installation");
  vi.stubEnv("SITE_URL", "https://synthetic.invalid");
  vi.stubEnv("CONVEX_SITE_URL", "https://synthetic-deployment.convex.site");
  vi.stubEnv("API_URL", "https://api.synthetic.invalid");
  vi.stubEnv("AUTH_PROXY_MODE", "signed");
  vi.stubEnv("AUTH_PROXY_SECRET", "a".repeat(64));
  vi.stubEnv("EMAIL_MODE", "disabled");
  await expect(f.restore(null)).rejects.toThrow("Local synthetic proof only");
  expect(await f.settings()).toMatchObject({ enabled: true, version: 1 });
});
