import { expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { allocationCustodyPatch, migrations, settingsCustodyPatch } from "./migrations";
import {
  platformTest,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";

const NOW = Date.UTC(2026, 11, 9, 12);
usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-migrations-only",
  now: NOW,
});

function organization(t: PlatformTest, slug: string) {
  return t.run((ctx) =>
    ctx.db.insert("organizations", {
      name: "Organização sintética de migração",
      slug,
      ownerCount: 1,
      memberCount: 1,
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}

function allocation(organizationId: Id<"organizations">, custodyCents?: number) {
  return {
    organizationId,
    tier: "free" as const,
    filesBytes: 64 * 2 ** 20,
    databaseBytes: 8 * 2 ** 20,
    ...(custodyCents === undefined ? {} : { custodyCents }),
    freeMonthlyCents: 1700,
    updatedAt: NOW,
  };
}

/** Rows written before ADR 0014 §7, beside one written after and a receipt with its history. */
async function legacyRows() {
  const t = platformTest();
  const before = await organization(t, "before-custody-retired");
  const after = await organization(t, "after-custody-retired");
  await t.run(async (ctx) => {
    await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 3,
      filesBytes: 4 * 2 ** 30,
      databaseBytes: 512 * 2 ** 20,
      custodyCents: 60_000,
      freeMonthlyCents: 10_000,
      allocatedFilesBytes: 128 * 2 ** 20,
      allocatedDatabaseBytes: 16 * 2 ** 20,
      allocatedCustodyCents: 10_800,
      allocatedFreeMonthlyCents: 3400,
      admissionsUntil: Date.UTC(2027, 0, 1),
      evidence: "synthetic-settings",
      updatedAt: NOW,
    });
    await ctx.db.insert("platformPlanAllocations", allocation(before, 10_800));
    await ctx.db.insert("platformPlanAllocations", allocation(after));
    await ctx.db.insert("platformPlanReceipts", {
      organizationId: before,
      paymentReference: "synthetic-receipt",
      monthlyCents: 2900,
      baseCostCents: 900,
      stressCostCents: 300,
      custodyCents: 10_800,
      planVersion: 3,
      createdAt: NOW,
    });
  });
  return t;
}

function rows(t: PlatformTest) {
  return t.run(async (ctx) => ({
    settings: await ctx.db.query("platformPlanSettings").collect(),
    allocations: await ctx.db.query("platformPlanAllocations").collect(),
    receipts: await ctx.db.query("platformPlanReceipts").collect(),
  }));
}

async function dropCustody(t: PlatformTest, args: { reset?: boolean } = {}) {
  await t.mutation(internal.migrations.dropCustody, args);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

function migrationStates(t: PlatformTest) {
  return t.run(async (ctx) => {
    const status = await migrations.getStatus(ctx, {
      migrations: [
        internal.migrations.dropSettingsCustody,
        internal.migrations.dropAllocationCustody,
      ],
    });
    return status
      .map(({ name, state }) => ({ name, state }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}

it("remove o aporte de custódia de settings e allocations e mantém o resto de cada linha", async () => {
  const t = await legacyRows();
  const before = await rows(t);
  await dropCustody(t);
  const after = await rows(t);

  const { custodyCents, allocatedCustodyCents, ...settingsKept } = before.settings[0]!;
  expect([custodyCents, allocatedCustodyCents]).toEqual([60_000, 10_800]);
  expect(after.settings).toEqual([settingsKept]);
  const [legacy, current] = before.allocations;
  const { custodyCents: reserved, ...legacyKept } = legacy!;
  expect(reserved).toBe(10_800);
  expect(after.allocations).toEqual([legacyKept, current]);
  // Receipts keep the custody they paid as history.
  expect(after.receipts).toEqual(before.receipts);
  expect(after.receipts[0]).toMatchObject({ custodyCents: 10_800 });
  expect(await migrationStates(t)).toEqual([
    { name: "migrations:dropAllocationCustody", state: "success" },
    { name: "migrations:dropSettingsCustody", state: "success" },
  ]);
});

it("repetida, inclusive do início, não altera linhas já limpas", async () => {
  const t = await legacyRows();
  await dropCustody(t);
  const clean = await rows(t);
  await dropCustody(t);
  expect(await rows(t)).toEqual(clean);
  await dropCustody(t, { reset: true });
  expect(await rows(t)).toEqual(clean);
  expect((await migrationStates(t)).map(({ state }) => state)).toEqual(["success", "success"]);
});

it("numa base sem linhas de plano, conclui sem escrever", async () => {
  const t = platformTest();
  await dropCustody(t);
  expect(await rows(t)).toEqual({ settings: [], allocations: [], receipts: [] });
  expect((await migrationStates(t)).map(({ state }) => state)).toEqual(["success", "success"]);
});

it("só escreve numa linha que ainda tem um dos campos; a linha limpa fica sem patch", () => {
  expect(settingsCustodyPatch({})).toBeUndefined();
  const cleared = { custodyCents: undefined, allocatedCustodyCents: undefined };
  expect(settingsCustodyPatch({ custodyCents: 0 })).toEqual(cleared);
  expect(settingsCustodyPatch({ allocatedCustodyCents: 10_800 })).toEqual(cleared);
  expect(settingsCustodyPatch({ custodyCents: 60_000, allocatedCustodyCents: 10_800 })).toEqual(
    cleared,
  );
  expect(allocationCustodyPatch({})).toBeUndefined();
  expect(allocationCustodyPatch({ custodyCents: 0 })).toEqual({ custodyCents: undefined });
});
