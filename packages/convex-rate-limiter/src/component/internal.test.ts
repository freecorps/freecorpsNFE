import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { checkRateLimitOrThrow, MIN_CHOOSE_TWO } from "./internal.js";
import component from "../test.js";
import { api } from "./_generated/api.js";

const { schema, modules } = component;
const Second = 1_000;
const Minute = 60 * Second;

describe.each([2] as const)("sharding: %s", (shards) => {
  const kind = "token bucket" as const;
  const name = "simple";
  const config = {
    kind,
    rate: 1,
    period: Second,
    shards,
    capacity: 10 * shards,
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("success when all shards have enough", async () => {
    const t = convexTest(schema, modules);
    const ts = Date.now();
    await t.run(async (ctx) => {
      for (let shard = 0; shard < shards; shard++) {
        await ctx.db.insert("rateLimits", { name, shard, ts, value: 1 });
      }
      const { status, updates } = await checkRateLimitOrThrow(ctx.db, {
        name,
        config,
      });
      expect(status.ok).toBe(true);
      expect(status.retryAfter).toBe(undefined);
      expect(updates).toHaveLength(1);
    });
  });

  test("failure when no shards have enough", async () => {
    const t = convexTest(schema, modules);
    const ts = Date.now();
    await expect(() =>
      t.run(async (ctx) => {
        for (let shard = 0; shard < shards; shard++) {
          await ctx.db.insert("rateLimits", { name, shard, ts, value: 0 });
        }
        await checkRateLimitOrThrow(ctx.db, {
          name,
          config,
          throws: true,
        });
      }),
    ).rejects.toThrowError(ConvexError);
  });

  test("reservations fail when maxed out", async () => {
    const t = convexTest(schema, modules);
    const ts = Date.now();
    await t.run(async (ctx) => {
      for (let shard = 0; shard < shards; shard++) {
        await ctx.db.insert("rateLimits", { name, shard, ts, value: 1 });
      }
      const { status, updates } = await checkRateLimitOrThrow(ctx.db, {
        name,
        config: { ...config, maxReserved: 1 },
        count: 4,
        reserve: true,
      });
      expect(status.ok).toBe(false);
      expect(status.retryAfter).toBeGreaterThanOrEqual(Second);
      expect(updates).toHaveLength(0);
    });
  });

  if (shards >= MIN_CHOOSE_TWO) {
  }
});

describe("throws with reserve", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a reservation succeeds instead of throwing", async () => {
    const t = convexTest(schema, modules);
    const config = { kind: "token bucket" as const, rate: 1, period: Minute };
    const args = { name: "reserved", config, reserve: true, throws: true };
    await t.run(async (ctx) => {
      const first = await checkRateLimitOrThrow(ctx.db, args);
      expect(first.status).toEqual({ ok: true, retryAfter: undefined });
      for (const { value, ts, shard } of first.updates)
        await ctx.db.insert("rateLimits", { name: "reserved", value, ts, shard });
      // No token left: the call reserves the next one and says when to run.
      const second = await checkRateLimitOrThrow(ctx.db, args);
      expect(second.status.ok).toBe(true);
      expect(second.status.retryAfter).toBe(Minute);
    });
  });

  test("a refusal beyond maxReserved still throws", async () => {
    const t = convexTest(schema, modules);
    const config = { kind: "token bucket" as const, rate: 1, period: Minute, maxReserved: 1 };
    await t.run(async (ctx) => {
      await ctx.db.insert("rateLimits", { name: "full", value: -1, ts: Date.now(), shard: 0 });
      await expect(
        checkRateLimitOrThrow(ctx.db, { name: "full", config, reserve: true, throws: true }),
      ).rejects.toThrowError(ConvexError);
    });
  });
});

describe.each(["token bucket", "fixed window"] as const)("count above one shard: %s", (kind) => {
  const name = "combined";
  const base = { kind, rate: 8, period: Second, capacity: 8 };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    { shards: 2, count: 5 },
    { shards: 2, count: 8 },
    { shards: 4, count: 3 },
    { shards: 4, count: 4 },
  ])("$count of 8 fits in $shards unused shards", async ({ shards, count }) => {
    const t = convexTest(schema, modules);
    const args = { name, config: { ...base, shards }, count };
    expect(await t.mutation(api.lib.rateLimit, args)).toEqual({ ok: true });
    const rows = await t.run((ctx) => ctx.db.query("rateLimits").collect());
    const left = (2 * 8) / shards - count;
    expect(rows.map((row) => row.value)).toEqual([left / 2, left / 2]);
  });

  test("the wait returned with a drained and an unused shard is enough", async () => {
    const t = convexTest(schema, modules);
    const args = { name, config: { ...base, shards: 2 }, count: 5 };
    await t.run((ctx) => ctx.db.insert("rateLimits", { name, shard: 0, ts: Date.now(), value: 0 }));
    const refused = await t.mutation(api.lib.rateLimit, args);
    // The unused shard is full: only the drained one refills, 4 tokens a second.
    expect(refused).toEqual({ ok: false, retryAfter: kind === "token bucket" ? 250 : Second });
    vi.advanceTimersByTime(refused.retryAfter!);
    expect((await t.mutation(api.lib.rateLimit, args)).ok).toBe(true);
  });
});
