import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { checkRateLimitOrThrow, MIN_CHOOSE_TWO } from "./internal.js";
import component from "../test.js";

const { schema, modules } = component;
const Second = 1_000;
const Minute = 60 * Second;

describe.each([1, 2, 4] as const)("sharding: %s", (shards) => {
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

  test("unbounded reservations work with shards", async () => {
    const t = convexTest(schema, modules);
    const ts = Date.now();
    await t.run(async (ctx) => {
      for (let shard = 0; shard < shards; shard++) {
        await ctx.db.insert("rateLimits", { name, shard, ts, value: 0 });
      }
      const { status, updates } = await checkRateLimitOrThrow(ctx.db, {
        name,
        config,
        reserve: true,
      });
      expect(status.ok).toBe(true);
      expect(status.retryAfter).toBeGreaterThanOrEqual(Second);
      expect(updates).toHaveLength(1);
      expect(updates[0]?.value).toBe(-1);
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

  test("success when at least one of the two shards has enough", async () => {
    const t = convexTest(schema, modules);
    const ts = Date.now();
    await t.run(async (ctx) => {
      for (let shard = 0; shard < shards; shard++) {
        await ctx.db.insert("rateLimits", {
          name,
          shard,
          ts,
          // The third shard doesn't have enough
          value: shard === 2 ? -1 : 1,
        });
      }
      const { status, updates } = await checkRateLimitOrThrow(ctx.db, {
        name,
        config,
      });
      expect(status.ok).toBe(true);
      expect(updates).toHaveLength(1);
      expect(status.retryAfter).toBe(undefined);
    });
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
        count: 3,
        reserve: true,
      });
      expect(status.ok).toBe(false);
      expect(status.retryAfter).toBeGreaterThanOrEqual(Second);
      expect(updates).toHaveLength(0);
    });
  });

  test("reservations work if one of the shards has capacity", async () => {
    const t = convexTest(schema, modules);
    const ts = Date.now();
    await t.run(async (ctx) => {
      for (let shard = 0; shard < shards; shard++) {
        await ctx.db.insert("rateLimits", {
          name,
          shard,
          ts,
          value: shard === 2 ? -1 : 1,
        });
      }
      const { status, updates } = await checkRateLimitOrThrow(ctx.db, {
        name,
        config: { ...config, maxReserved: shards, rate: shards },
        count: 2,
        reserve: true,
      });
      console.log(status);
      expect(status.ok).toBe(true);
      expect(status.retryAfter).toBe(Second);
      expect(updates).toHaveLength(1);
    });
  });

  if (shards >= MIN_CHOOSE_TWO) {
    test("success when shards have enough put together", async () => {
      const t = convexTest(schema, modules);
      const ts = Date.now();
      await t.run(async (ctx) => {
        for (let shard = 0; shard < shards; shard++) {
          await ctx.db.insert("rateLimits", { name, shard, ts, value: 0.5 });
        }
        const { status, updates } = await checkRateLimitOrThrow(ctx.db, {
          name,
          config,
        });
        expect(status.ok).toBe(true);
        expect(status.retryAfter).toBe(undefined);
        expect(updates).toHaveLength(2);
      });
    });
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
