import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import {
  CAPACITY_LANES,
  capacityTotal,
  commitCapacity,
  ensureCapacityReady,
  releaseCapacity,
  releaseStoredFile,
  reserveCapacity,
  trackStoredFile,
} from "./lib/capacityCore";
import { acquireUsageLease, releaseUsageLease } from "./lib/usageCore";
import { platformTest } from "../../tests/helpers/platform";

/**
 * #579: the capacity totals are split in lanes and the concurrency leases in numbered slots, so
 * concurrent writers of one organization stop rewriting one document. These tests prove the
 * lanes and slots keep every limit exact and every retry idempotent.
 *
 * convex-test runs one mutation at a time, so each `Promise.all` batch below checks the
 * accounting under the orders it produces, with a lane drawn per transaction, not real
 * interleaving. Under real concurrency exactness rests on Convex serializability over each path's
 * read set: the plan, the policy and the transaction's own lane (fast path), or every lane of the
 * total (wide path); a lease claim reads the organization's leases without a slot, those at or
 * above the limit, and each slot it probes.
 */
const LIMIT = 100;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-10T12:00:00Z"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function fixture(filesBytes = LIMIT, concurrency = 3) {
  const t = platformTest();
  const ids = await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: "Empresa fictícia",
      slug: crypto.randomUUID(),
      ownerCount: 1,
      memberCount: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ensureCapacityReady(ctx, organizationId);
    const planId = await ctx.db.insert("usagePlans", {
      organizationId,
      catalogTier: "free",
      name: "Prova sintética",
      startsAt: 0,
      endsAt: null,
      limits: { imports: 100, captures: 100, registry: 100, bytes: 1e9, deliveries: 100 },
      capacity: { ...PLATFORM_PLANS.free.capacity, filesBytes },
      concurrency,
      version: 1,
      updatedAt: Date.now(),
    });
    const settingsId = await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 1,
      filesBytes: 1e12,
      databaseBytes: 1e12,
      freeMonthlyCents: 1e9,
      allocatedFilesBytes: 0,
      allocatedDatabaseBytes: 0,
      allocatedFreeMonthlyCents: 0,
      admissionsUntil: Date.now() + 86_400_000,
      evidence: "synthetic-capacity-lanes",
      updatedAt: Date.now(),
    });
    return { organizationId, planId, settingsId };
  });
  return { t, ...ids };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const lanes = (f: Fixture) =>
  f.t.run(async (ctx) =>
    (await ctx.db.query("capacityTotals").collect()).filter(
      (row) => row.organizationId === f.organizationId && row.metric === "filesBytes",
    ),
  );
const stock = (f: Fixture) =>
  f.t.run((ctx) => capacityTotal(ctx, f.organizationId, "filesBytes", Date.now()));
/** Counted units plus the allowances valid under `grant`, over every lane. */
const committedTo = (rows: Doc<"capacityTotals">[], grant: string | undefined) =>
  rows.reduce(
    (sum, row) =>
      sum + row.committed + row.reserved + (row.grant === grant ? (row.allowance ?? 0) : 0),
    0,
  );
const reserve = (f: Fixture, key: string, quantity: number) =>
  f.t.run((ctx) => reserveCapacity(ctx, f.organizationId, "filesBytes", key, quantity));
const code = (error: unknown) =>
  error instanceof ConvexError ? (error.data as { code: string }).code : String(error);
async function settled(promises: Promise<unknown>[]) {
  const results = await Promise.allSettled(promises);
  return {
    admitted: results.filter((r) => r.status === "fulfilled").length,
    refused: results.flatMap((r) => (r.status === "rejected" ? [code(r.reason)] : [])),
  };
}
/** A stored file of `size` bytes, measured without a reservation. */
const measure = (f: Fixture, size: number) =>
  f.t.run(async (ctx) => {
    const blob = await ctx.storage.store(new Blob(["x".repeat(size)]));
    await trackStoredFile(ctx, f.organizationId, blob);
    return blob;
  });

it("concurrent reservations of one organization admit exactly the limit, once per key, over several lanes", async () => {
  const f = await fixture();
  const keys = Array.from({ length: 30 }, (_, i) => `import:${i}`);
  const first = await settled(keys.map((key) => reserve(f, key, 7)));
  expect(first.admitted).toBe(Math.floor(LIMIT / 7));
  expect(new Set(first.refused)).toEqual(new Set(["QUOTA_EXCEEDED"]));
  // A retry of every key admits nothing new and counts nothing twice.
  const retry = await settled(keys.map((key) => reserve(f, key, 7)));
  expect(retry.admitted).toBe(first.admitted);
  expect(await stock(f)).toEqual({ committed: 0, reserved: 98 });
  const events = await f.t.run((ctx) => ctx.db.query("capacityEvents").collect());
  expect(events).toHaveLength(14);
  // The reservations spread: several transactions wrote different lanes of the same total.
  expect(new Set(events.map((e) => e.lane ?? 0)).size).toBeGreaterThan(1);
  const rows = await lanes(f);
  expect(rows.length).toBeGreaterThan(1);
  const grant = rows.find((row) => row.grant)?.grant;
  expect(committedTo(rows, grant)).toBeLessThanOrEqual(LIMIT);
  // Each lane settles its own events: commits of less than reserved and releases, at once.
  await Promise.all(
    events.map((event, i) =>
      f.t.run((ctx) =>
        i % 2
          ? releaseCapacity(ctx, f.organizationId, "filesBytes", event.key)
          : commitCapacity(ctx, f.organizationId, "filesBytes", event.key, 5),
      ),
    ),
  );
  expect(await stock(f)).toEqual({ committed: 35, reserved: 0 });
  // What is left of the limit is admitted to the unit, and not one more.
  const rest = await settled(Array.from({ length: 13 }, (_, i) => reserve(f, `rest:${i}`, 5)));
  expect(rest).toEqual({ admitted: 13, refused: [] });
  expect(await settled([reserve(f, "over", 1)])).toEqual({
    admitted: 0,
    refused: ["QUOTA_EXCEEDED"],
  });
  expect(await stock(f)).toEqual({ committed: 35, reserved: 65 });
});

it("allowances set aside when the total had 8 lanes keep the limit exact once it has more (#671)", async () => {
  const f = await fixture();
  await reserve(f, "seed", 10);
  // The rows as the 8-lane code left them: lanes 0..7, each with an eighth of the limit set
  // aside under the same grant, and the seed's units in lane 0.
  await f.t.run(async (ctx) => {
    const rows = await ctx.db.query("capacityTotals").collect();
    const own = rows.filter(
      (row) => row.organizationId === f.organizationId && row.metric === "filesBytes",
    );
    const { grant, period, updatedAt } = own.find((row) => row.grant)!;
    for (const row of own) await ctx.db.delete("capacityTotals", row._id);
    for (let lane = 0; lane < 8; lane++)
      await ctx.db.insert("capacityTotals", {
        organizationId: f.organizationId,
        period,
        metric: "filesBytes",
        ...(lane ? { lane } : {}),
        committed: 0,
        reserved: lane ? 0 : 10,
        allowance: lane ? Math.floor(LIMIT / 8) : 0,
        grant,
        updatedAt,
      });
  });
  expect(CAPACITY_LANES).toBeGreaterThan(8);
  // Every lane drawn in turn, the ones the 8-lane code never had included.
  let draw = 0;
  const random = vi
    .spyOn(Math, "random")
    .mockImplementation(() => ((draw++ % CAPACITY_LANES) + 0.5) / CAPACITY_LANES);
  try {
    const rest = await settled(Array.from({ length: 120 }, (_, i) => reserve(f, `late:${i}`, 1)));
    expect(rest.admitted).toBe(LIMIT - 10);
    expect(new Set(rest.refused)).toEqual(new Set(["QUOTA_EXCEEDED"]));
    expect(await stock(f)).toEqual({ committed: 0, reserved: LIMIT });
    const rows = await lanes(f);
    expect(new Set(rows.map((row) => row.lane ?? 0))).toEqual(
      new Set(Array.from({ length: CAPACITY_LANES }, (_, i) => i)),
    );
    expect(committedTo(rows, rows.find((row) => row.grant)?.grant)).toBeLessThanOrEqual(LIMIT);
    // The seed, whose units the 8-lane rows keep in lane 0, and a reservation of a lane past 7
    // settle from their lanes, and what they free is admitted again, to the unit.
    const events = await f.t.run((ctx) => ctx.db.query("capacityEvents").collect());
    const high = events.find(
      (event) => event.key !== "seed" && event.state === "reserved" && (event.lane ?? 0) >= 8,
    )!;
    await f.t.run(async (ctx) => {
      await releaseCapacity(ctx, f.organizationId, "filesBytes", "seed");
      await commitCapacity(ctx, f.organizationId, "filesBytes", high.key, 0);
    });
    expect(await stock(f)).toEqual({ committed: 0, reserved: LIMIT - 11 });
    const again = await settled(Array.from({ length: 12 }, (_, i) => reserve(f, `again:${i}`, 1)));
    expect(again.admitted).toBe(11);
    expect(await stock(f)).toEqual({ committed: 0, reserved: LIMIT });
  } finally {
    random.mockRestore();
  }
});

it("measured units past the limit spend every allowance, so no lane admits more", async () => {
  const f = await fixture();
  await reserve(f, "seed", 10);
  expect((await lanes(f)).some((row) => (row.allowance ?? 0) > 0)).toBe(true);
  // A fiscal response already admitted is stored whatever the limit: 10 + 95 > 100.
  await measure(f, 95);
  expect(await stock(f)).toEqual({ committed: 95, reserved: 10 });
  const after = await settled(Array.from({ length: 12 }, (_, i) => reserve(f, `late:${i}`, 1)));
  expect(after.admitted).toBe(0);
  expect((await lanes(f)).reduce((sum, row) => sum + (row.allowance ?? 0), 0)).toBe(0);
});

it("stock that leaves is taken from any lane, the sum stays exact, and a repeated release is a no-op", async () => {
  const f = await fixture(1e6);
  const blobs = [];
  for (let i = 0; i < 6; i++) blobs.push(await measure(f, 10 + i));
  expect(await stock(f)).toEqual({ committed: 75, reserved: 0 });
  await Promise.all(
    blobs.map((blob) =>
      f.t.run(async (ctx) => {
        await ctx.storage.delete(blob);
        await releaseStoredFile(ctx, f.organizationId, blob);
        await releaseStoredFile(ctx, f.organizationId, blob);
      }),
    ),
  );
  expect(await stock(f)).toEqual({ committed: 0, reserved: 0 });
  // One lane may have given more than it received; none is left holding a reservation.
  for (const row of await lanes(f)) expect(row.reserved).toBe(0);
});

async function claims(f: Fixture, keys: string[]) {
  return Promise.all(
    keys.map((key) =>
      f.t.run((ctx) => acquireUsageLease(ctx, f.organizationId, key, Date.now() + 60_000)),
    ),
  );
}
const leases = (f: Fixture) =>
  f.t.run(async (ctx) =>
    (await ctx.db.query("usageLeases").collect()).filter(
      (row) => row.organizationId === f.organizationId,
    ),
  );

it("concurrent claims take at most the plan's concurrency, one slot each, and a retry renews its own", async () => {
  const f = await fixture(LIMIT, 3);
  const keys = Array.from({ length: 10 }, (_, i) => `op-${i}`);
  const taken = await claims(f, keys);
  expect(taken.filter(Boolean)).toHaveLength(3);
  expect((await leases(f)).map((row) => row.slot!).sort((a, b) => a - b)).toEqual([0, 1, 2]);
  const admitted = keys.filter((_, i) => taken[i]);
  // A retry of an admitted claim renews its lease; a refused one stays refused.
  expect(await claims(f, admitted)).toEqual([true, true, true]);
  expect(await claims(f, keys.filter((_, i) => !taken[i]).slice(0, 2))).toEqual([false, false]);
  expect(await leases(f)).toHaveLength(3);
  // A release frees its slot for the next claim.
  await f.t.run((ctx) => releaseUsageLease(ctx, f.organizationId, admitted[0]!));
  const waiting = keys.find((_, i) => !taken[i])!;
  expect(await claims(f, [waiting, "op-late"])).toEqual([true, false]);
  // An expired lease frees its slot too.
  vi.setSystemTime(Date.now() + 61_000);
  expect(await claims(f, ["op-x", "op-y", "op-z", "op-w"])).toEqual([true, true, true, false]);
  expect((await leases(f)).map((row) => row.slot!).sort((a, b) => a - b)).toEqual([0, 1, 2]);
});
