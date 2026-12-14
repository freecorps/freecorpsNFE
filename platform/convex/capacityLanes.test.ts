import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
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
import { transactionLedger } from "../../tests/helpers/transactionLedger";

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

it("a new limit or a policy turned off and on voids the allowances set aside before it", async () => {
  const f = await fixture();
  await reserve(f, "seed", 10);
  // The plan drops to 15: units set aside under 100 admit nothing past it.
  await f.t.run((ctx) =>
    ctx.db.patch("usagePlans", f.planId, {
      capacity: { ...PLATFORM_PLANS.free.capacity, filesBytes: 15 },
      version: 2,
    }),
  );
  expect(await settled(Array.from({ length: 6 }, (_, i) => reserve(f, `a:${i}`, 1)))).toEqual({
    admitted: 5,
    refused: ["QUOTA_EXCEEDED"],
  });
  // Back to 100, with allowances under it again; then the policy goes off, stock arrives
  // unchecked, and the policy comes back: the earlier allowances no longer count.
  await f.t.run((ctx) =>
    ctx.db.patch("usagePlans", f.planId, {
      capacity: { ...PLATFORM_PLANS.free.capacity, filesBytes: LIMIT },
      version: 3,
    }),
  );
  await reserve(f, "b", 1);
  const toggle = (enabled: boolean, version: number) =>
    f.t.run((ctx) => ctx.db.patch("platformPlanSettings", f.settingsId, { enabled, version }));
  await toggle(false, 2);
  await measure(f, 80);
  await toggle(true, 3);
  expect(await stock(f)).toEqual({ committed: 80, reserved: 16 });
  expect(await settled(Array.from({ length: 6 }, (_, i) => reserve(f, `c:${i}`, 1)))).toEqual({
    admitted: 4,
    refused: ["QUOTA_EXCEEDED", "QUOTA_EXCEEDED"],
  });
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

it("two reservations in different lanes read and write only their own lane once the limit is spread", async () => {
  const f = await fixture();
  const inLane = (lane: number, key: string) => {
    const random = vi.spyOn(Math, "random").mockReturnValue((lane + 0.5) / CAPACITY_LANES);
    return reserve(f, key, 1).finally(() => random.mockRestore());
  };
  // The first reservation reads every lane and sets a share of the limit aside in each.
  await inLane(0, "seed");
  const ledger = transactionLedger();
  try {
    await inLane(2, "two");
    await inLane(5, "five");
    const [two, five] = (await ledger.finish(f.t)).filter((tx) =>
      tx.writes.some((w) => w.table === "capacityTotals"),
    );
    const totalsRanges = (tx: typeof two) =>
      tx!.ranges.filter((r) => r.table === "capacityTotals").map((r) => [r.index, r.eq[3]]);
    const lane = "by_organizationId_and_period_and_metric_and_lane";
    // One row read and written each, by its own lane; neither reads the whole total.
    expect(totalsRanges(two)).toEqual([
      [lane, 2],
      [lane, 2],
    ]);
    expect(totalsRanges(five)).toEqual([
      [lane, 5],
      [lane, 5],
    ]);
    const written = (tx: typeof two) =>
      tx!.writes.filter((w) => w.table === "capacityTotals").map((w) => w.id);
    expect(written(two)).toHaveLength(1);
    expect(written(five)).toHaveLength(1);
    expect(written(two)[0]).not.toBe(written(five)[0]);
  } finally {
    ledger.stop();
  }
  expect(await stock(f)).toEqual({ committed: 0, reserved: 3 });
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

it("leases without a slot or past a lowered limit still count, as before the slots", async () => {
  const f = await fixture(LIMIT, 3);
  // A lease taken before the slots.
  await f.t.run((ctx) =>
    ctx.db.insert("usageLeases", {
      organizationId: f.organizationId,
      key: "legacy",
      expiresAt: Date.now() + 60_000,
    }),
  );
  expect(await claims(f, ["a", "b", "c"])).toEqual([true, true, false]);
  // The plan drops to 1 with 3 leases active: nothing new until they end.
  await f.t.run((ctx) => ctx.db.patch("usagePlans", f.planId, { concurrency: 1 }));
  expect(await claims(f, ["d"])).toEqual([false]);
  await f.t.run(async (ctx) => {
    for (const key of ["legacy", "a", "b"]) await releaseUsageLease(ctx, f.organizationId, key);
  });
  expect(await claims(f, ["d", "e"])).toEqual([true, false]);
});

it("two claims of one organization read and write different leases", async () => {
  const f = await fixture(LIMIT, 8);
  const ledger = transactionLedger();
  try {
    expect(await claims(f, ["op-a", "op-b"])).toEqual([true, true]);
    const [one, two] = (await ledger.finish(f.t)).filter((tx) =>
      tx.ranges.some((r) => r.table === "usageLeases"),
    );
    const slots = await leases(f);
    const slotOf = (key: string) => slots.find((row) => row.key === key)!.slot;
    expect(slotOf("op-a")).not.toBe(slotOf("op-b"));
    const probed = (tx: typeof one) =>
      tx!.ranges
        .filter((r) => r.index === "by_organizationId_and_slot_and_expiresAt" && r.eq.length === 2)
        .map((r) => r.eq[1]);
    // Neither reads the organization's whole range of leases, nor the slot the other took.
    for (const tx of [one, two])
      expect(tx!.ranges.some((r) => r.index === "by_organizationId_and_expiresAt")).toBe(false);
    expect(probed(two)).not.toContain(slotOf("op-a"));
    expect(two!.writes.map((w) => w.id)).not.toContain(
      slots.find((row) => row.key === "op-a")!._id,
    );
  } finally {
    ledger.stop();
  }
});

it("with the lanes off, the fold leaves one row per total and no lane, allowance or slot, keeping every balance", async () => {
  const f = await fixture(LIMIT, 3);
  const keys = Array.from({ length: 8 }, (_, i) => `k:${i}`);
  await settled(keys.map((key) => reserve(f, key, 5)));
  await claims(f, ["op-1", "op-2"]);
  const before = await stock(f);
  await expect(
    f.t.mutation(internal.capacityLanes.foldLanes, { stage: "totals", cursor: null }),
  ).rejects.toThrow("FNFE_CAPACITY_LANES=off");
  vi.stubEnv("FNFE_CAPACITY_LANES", "off");
  await f.t.mutation(internal.capacityLanes.foldLanes, { stage: "totals", cursor: null });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const rows = await lanes(f);
  expect(rows).toHaveLength(1);
  expect(rows[0]).not.toHaveProperty("lane");
  expect(rows[0]).not.toHaveProperty("allowance");
  expect(rows[0]).not.toHaveProperty("grant");
  expect(await stock(f)).toEqual(before);
  const events = await f.t.run((ctx) => ctx.db.query("capacityEvents").collect());
  expect(events.every((e) => e.lane === undefined)).toBe(true);
  expect((await leases(f)).every((row) => row.slot === undefined)).toBe(true);
  // With the lanes off every write lands in lane 0, and the limit stays exact.
  await Promise.all(
    events.map((e) => f.t.run((ctx) => commitCapacity(ctx, f.organizationId, "filesBytes", e.key))),
  );
  expect(await settled(Array.from({ length: 13 }, (_, i) => reserve(f, `off:${i}`, 5)))).toEqual({
    admitted: 12,
    refused: ["QUOTA_EXCEEDED"],
  });
  expect(await lanes(f)).toHaveLength(1);
  expect(await stock(f)).toEqual({ committed: 40, reserved: 60 });
  expect(await claims(f, ["op-3", "op-4"])).toEqual([true, false]);
});
