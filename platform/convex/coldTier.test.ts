import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { getFunctionName, type FunctionReference } from "convex/server";
import { v } from "convex/values";
import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type ActionCtx } from "./_generated/server";
import { CLAIM_TTL, HOT_GRACE, SWEEP_INTERVAL_MS, monthsBefore } from "./coldTier";
import { REALERT_AFTER } from "./platformErrors";
import { requestProjection } from "./documentProjection";
import { CHAIN_STALL_GRACE } from "./lib/chainGuard";
import { COLD_DEADLINE_MS, signColdRequest } from "./lib/coldObjects";
import { encodeOriginal } from "./lib/documentOriginalRead";
import { signRequest } from "../../scripts/lib/offsite-backup.mjs";
import {
  COLD_BUCKET,
  COLD_ENDPOINT,
  MONTH,
  XML,
  coldTierSetup,
  enableColdTier,
  useBucket,
} from "../../tests/helpers/coldTier";
import { actor } from "../../tests/helpers/export-fixture";
import { capturePlan, usePlatformEnvironment } from "../../tests/helpers/platform";
import { laneSums } from "../../tests/helpers/capacityLanes";
import { downloadPlan, downloadQuota } from "../../tests/helpers/downloads";

usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-cold-tier",
});

const ENDPOINT = COLD_ENDPOINT;
const BUCKET = COLD_BUCKET;
const gunzip = (bytes: Uint8Array) => new Uint8Array(gunzipSync(bytes));

const bucket = useBucket();
const enable = () => enableColdTier(bucket);
const setup = coldTierSetup;

/**
 * The real passage, whose `runMutation` of a slice's attach throws after the slice committed when
 * `lose()` says so: an answer lost on the way back, which proves nothing about the rollback.
 */
const losingSlice = (lose: () => boolean) => ({
  "../../platform/convex/coldTierWorker.ts": async () => {
    const real = await import("./coldTierWorker");
    const handler = (
      real.move as unknown as { _handler: (ctx: ActionCtx, args: unknown) => Promise<string> }
    )._handler;
    return {
      ...real,
      move: internalAction({
        args: {
          documentId: v.id("fiscalDocuments"),
          claimedAt: v.number(),
          runId: v.optional(v.id("coldArchiveRuns")),
        },
        returns: v.string(),
        handler: (ctx, args) =>
          handler(
            {
              ...ctx,
              runMutation: (async (reference: FunctionReference<"mutation", "internal">, a) => {
                const result: unknown = await ctx.runMutation(reference, a);
                if (getFunctionName(reference) === "coldTier:attachMany" && lose())
                  throw new Error("synthetic lost answer");
                return result;
              }) as ActionCtx["runMutation"],
            },
            args,
          ),
      }),
    };
  },
});

/** The real collection, which dies when it records a deletion, `lose()` permitting. */
const dyingRound = (lose: () => boolean) => ({
  "../../platform/convex/coldTierWorker.ts": async () => {
    const real = await import("./coldTierWorker");
    const handler = (
      real.collect as unknown as { _handler: (ctx: ActionCtx, args: unknown) => Promise<number> }
    )._handler;
    return {
      ...real,
      collect: internalAction({
        args: {},
        returns: v.number(),
        handler: (ctx, args) =>
          handler(
            {
              ...ctx,
              runMutation: (async (reference: FunctionReference<"mutation", "internal">, a) => {
                if (getFunctionName(reference) === "coldTier:deleted" && lose())
                  throw new Error("synthetic death");
                return ctx.runMutation(reference, a);
              }) as ActionCtx["runMutation"],
            },
            args,
          ),
      }),
    };
  },
});

describe("cold tier passage (ADR 0010, phase C1)", () => {
  it("does nothing with the gate off, or without the bucket", async () => {
    const f = await setup();
    expect(await f.sweep(13)).toBe("disabled");
    vi.stubEnv("FNFE_COLD_TIER", "enabled");
    expect(await f.sweep(13)).toBe("disabled");
    expect(await f.sweepRow()).toBeNull();
    expect((await f.note()).coldState).toBeUndefined();
    expect(bucket.calls).toEqual([]);
  });

  it("moves every published version to the bucket and reads it back from there", async () => {
    const f = await setup();
    const before = {
      detail: await f.get(`/v1/documents/${f.doc._id}`),
      items: await f.get(`/v1/documents/${f.doc._id}/items`, {
        versionId: f.doc.publishedVersionId!,
      }),
    };
    expect(before.detail.status).toBe(200);
    const hot = (await f.versions()).filter((version) => version.publishedAt !== undefined);
    expect(hot.length).toBeGreaterThan(0);
    enable();
    expect(await f.sweep(13)).toBe("started");

    const note = await f.note();
    expect(note).toMatchObject({ coldState: "cold" });
    expect(note.coldAt).toBeDefined();
    const cold = (await f.versions()).filter((version) => version.publishedAt !== undefined);
    for (const version of cold) {
      expect(version.contentStorageId).toBeUndefined();
      expect(version.contentObjectKey).toBe(
        `documents/sandbox/${note.organizationId}/${version._id}/content-${version.contentSha256}.gz`,
      );
      const object = bucket.objects.get(version.contentObjectKey!)!;
      expect(version.contentObjectSize).toBe(object.length);
      expect(version.contentObjectSha256).toBe(createHash("sha256").update(object).digest("hex"));
    }
    // The listing reads the residue, which stayed hot; detail and items read the bucket.
    const list = await f.get("/v1/documents");
    expect(list.status).toBe(200);
    // The published v1 contract does not change: no tier in the REST summary.
    expect(JSON.stringify(list.body)).not.toContain("storageTier");
    const detail = await f.get(`/v1/documents/${f.doc._id}`);
    const items = await f.get(`/v1/documents/${f.doc._id}/items`, {
      versionId: f.doc.publishedVersionId!,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data).toEqual(before.detail.body.data);
    expect(items.body.data).toEqual(before.items.body.data);
    expect(bucket.calls.filter((call) => call.startsWith("GET")).length).toBeGreaterThan(0);

    // After the grace, the hot files are gone and nothing holds them.
    for (const version of hot)
      expect(
        await f.t.run((ctx) => ctx.db.system.get("_storage", version.contentStorageId!)),
      ).toBeNull();
    // The next sweep is already scheduled, a day later, and finds nothing more to move.
    expect((await f.sweepRow())!.next).toBeDefined();
    const puts = bucket.calls.filter((call) => call.startsWith("PUT")).length;
    await f.sweep(14);
    expect(bucket.calls.filter((call) => call.startsWith("PUT")).length).toBe(puts);
  });

  it("moves a Production note only under a confirmed lock year, keyed by its guard", async () => {
    const f = await setup();
    enable();
    vi.stubEnv("FNFE_COLD_LOCKED_THROUGH", "");
    await f.t.run((ctx) =>
      ctx.db.patch("fiscalDocuments", f.doc._id, { environment: "production" }),
    );
    // No lock rule confirmed: the action gives the claim back and nothing reaches the bucket.
    await f.sweep(13);
    expect((await f.note()).coldState).toBeUndefined();
    expect(bucket.calls.filter((call) => call.startsWith("PUT"))).toEqual([]);
    vi.stubEnv("FNFE_COLD_LOCKED_THROUGH", "2100");
    await f.sweep(14);
    expect((await f.note()).coldState).toBe("cold");
    for (const version of (await f.versions()).filter((row) => row.publishedAt !== undefined)) {
      // The guard of D01 ends on 31/12 of the fifth year after the issue (Brasília).
      const issued = new Date(Date.parse(version.card!.issuedAt!) - 3 * 3_600_000);
      expect(version.contentObjectKey).toMatch(
        new RegExp(`^documents/production/guard-${issued.getUTCFullYear() + 5}/`),
      );
    }
  });

  it("keeps the note hot inside the window of its plan", async () => {
    const f = await setup();
    enable();
    // No plan counts as 12 months: at 4 months the note stays hot.
    await f.sweep(4);
    expect((await f.note()).coldState).toBeUndefined();
    expect((await f.sweepRow())!.counts).toMatchObject({ hotWindow: 1 });
    // The Free plan keeps it 3 months.
    await capturePlan(f.t, f.doc.organizationId);
    await f.t.run(async (ctx) => {
      const plan = await ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", f.doc.organizationId))
        .unique();
      if (plan) await ctx.db.patch("usagePlans", plan._id, { catalogTier: "free" });
      else throw new Error("plan expected");
    });
    await f.sweep(5);
    expect((await f.note()).coldState).toBe("cold");
  });

  it("does not move an organization under an active legal hold", async () => {
    const f = await setup();
    enable();
    await f.t.run((ctx) =>
      ctx.db.insert("retentionHolds", {
        organizationId: f.doc.organizationId,
        reference: "processo-sintetico",
        reviewAt: Date.UTC(2100, 0, 1),
        createdAt: Date.now(),
      }),
    );
    await f.sweep(13);
    expect((await f.note()).coldState).toBeUndefined();
    expect((await f.sweepRow())!.counts).toMatchObject({ legalHold: 1 });
    expect(bucket.calls).toEqual([]);
  });

  it("released holds never block, and releasing one keeps the notes hot while another is active", async () => {
    const f = await setup();
    enable();
    await f.t.run(async (ctx) => {
      for (let n = 0; n < 120; n++)
        await ctx.db.insert("retentionHolds", {
          organizationId: f.doc.organizationId,
          reference: `liberada-${String(n).padStart(3, "0")}`,
          reviewAt: Date.UTC(2100, 0, 1),
          createdAt: Date.now(),
          releasedAt: Date.now(),
        });
      for (const reference of ["aa-ativa", "zz-ativa"])
        await ctx.db.insert("retentionHolds", {
          organizationId: f.doc.organizationId,
          reference,
          reviewAt: Date.UTC(2100, 0, 1),
          createdAt: Date.now(),
        });
    });
    const release = (reference: string) =>
      f.t.mutation(internal.fiscalGuard.release, {
        organizationId: f.doc.organizationId,
        reference,
      });
    await f.sweep(13);
    expect((await f.note()).coldState).toBeUndefined();
    expect(await release("aa-ativa")).toEqual({ active: 1 });
    await f.sweep(14);
    expect((await f.note()).coldState).toBeUndefined();
    // A released hold taken again counts as active, as a new one does.
    await f.t.mutation(internal.fiscalGuard.hold, {
      organizationId: f.doc.organizationId,
      reference: "aa-ativa",
      responsible: "operacao-sintetica",
      reviewAt: Date.UTC(2100, 0, 1),
    });
    expect(await release("zz-ativa")).toEqual({ active: 1 });
    await f.sweep(15);
    expect((await f.note()).coldState).toBeUndefined();
    expect(bucket.calls).toEqual([]);
    expect(await release("aa-ativa")).toEqual({ active: 0 });
    await f.sweep(16);
    expect((await f.note()).coldState).toBe("cold");
  });

  it("refuses a missing or damaged cold object instead of answering anything", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const [version] = (await f.versions()).filter((row) => row.contentObjectKey);
    const key = version!.contentObjectKey!;
    const original = bucket.objects.get(key)!;
    bucket.objects.set(key, original.slice(0, original.length - 4));
    const damaged = await f.get(`/v1/documents/${f.doc._id}`);
    expect(damaged.status).toBe(503);
    expect(damaged.body.error.code).toBe("UNAVAILABLE");
    bucket.objects.delete(key);
    expect((await f.get(`/v1/documents/${f.doc._id}`)).status).toBe(503);
  });

  it("keeps an organization with a note still moving out of the ADR 0009 archive", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    vi.stubEnv("FNFE_COLD_ARCHIVE", "enabled");
    const notice = () =>
      f.t.mutation(internal.coldArchive.notice, {
        organizationId: f.doc.organizationId,
        key: "aviso-sintetico",
      });
    await f.t.run((ctx) =>
      ctx.db.patch("fiscalDocuments", f.doc._id, { coldState: "moving", coldClaimedAt: 0 }),
    );
    await expect(notice()).rejects.toThrow("ARCHIVE_COLD_TIER_MOVING");
    // A cold note no longer blocks: the package references its objects by hash. Whatever the
    // eligibility answers now, it is not the cold tier's refusal.
    await f.t.run((ctx) => ctx.db.patch("fiscalDocuments", f.doc._id, { coldState: "cold" }));
    await expect(notice()).rejects.not.toThrow("ARCHIVE_COLD_TIER");
  });

  it("gives the claim back when the bucket fails, and moves the note at the next sweep", async () => {
    const f = await setup();
    enable();
    vi.stubEnv("FNFE_COLD_R2_SECRET_ACCESS_KEY", "");
    vi.stubEnv("FNFE_COLD_R2_ACCESS_KEY_ID", "");
    vi.stubEnv("FNFE_COLD_R2_ENDPOINT", "");
    vi.stubEnv("FNFE_COLD_R2_BUCKET", "");
    expect(await f.sweep(13)).toBe("disabled");
    enable();
    vi.stubEnv("FNFE_COLD_R2_ACCESS_KEY_ID", "wrong-key");
    await f.sweep(13);
    expect((await f.note()).coldState).toBeUndefined();
    expect((await f.versions()).every((version) => !version.contentObjectKey)).toBe(true);
    enable();
    await f.sweep(14);
    expect((await f.note()).coldState).toBe("cold");
  });

  it("collects an object whose attach never came, and only that one", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    // A successful passage leaves no intent behind.
    expect(await f.t.run((ctx) => ctx.db.query("coldObjectUploads").collect())).toEqual([]);
    const [held] = (await f.versions()).filter((row) => row.contentObjectKey);
    const orphan = `documents/sandbox/${f.doc.organizationId}/${held!._id}/content-${"0".repeat(64)}.gz`;
    const locked = `documents/production/guard-2099/${f.doc.organizationId}/x/content-${"1".repeat(64)}.gz`;
    for (const key of [orphan, locked]) bucket.objects.set(key, new Uint8Array([1, 2, 3]));
    await f.t.run(async (ctx) => {
      for (const objectKey of [orphan, locked, held!.contentObjectKey!])
        await ctx.db.insert("coldObjectUploads", {
          organizationId: f.doc.organizationId,
          objectKey,
          retryAt: Date.now() - 1,
        });
    });
    await f.t.action(internal.coldTierWorker.collect, {});
    expect(bucket.objects.has(orphan)).toBe(false);
    // Held by a version: the intent goes, the object stays.
    expect(bucket.objects.has(held!.contentObjectKey!)).toBe(true);
    // Under the lock of its guard year: it waits until the lock ends.
    expect(bucket.objects.has(locked)).toBe(true);
    const left = await f.t.run((ctx) => ctx.db.query("coldObjectUploads").collect());
    expect(left.map((row) => [row.objectKey, row.retryAt])).toEqual([
      [locked, Date.UTC(2100, 0, 1, 3)],
    ]);
  });

  it("deletes the objects the fiscal guard queued", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const [version] = (await f.versions()).filter((row) => row.contentObjectKey);
    await f.t.run((ctx) =>
      ctx.db.insert("coldObjectDeletions", {
        organizationId: f.doc.organizationId,
        objectKey: version!.contentObjectKey!,
        // `convex-test` may read the clock a millisecond earlier in the action that follows.
        requestedAt: Date.now() - 1,
      }),
    );
    expect(await f.t.action(internal.coldTierWorker.collect, {})).toBe(1);
    expect(bucket.objects.has(version!.contentObjectKey!)).toBe(false);
    expect(await f.t.run((ctx) => ctx.db.query("coldObjectDeletions").first())).toBeNull();
  });
});

describe("the daily chain of sweeps (#1191)", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const HOUR = 60 * 60_000;
  /** Every sweep the scheduler holds, run or not, oldest first. */
  const starts = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((job) => job.name.includes("coldTier") && job.name.endsWith("start"))
        .map((job) => ({ id: job._id, state: job.state.kind })),
    );
  /** Lets `hours` pass, and what falls due in them run to the end. */
  async function pass(f: Fixture, hours: number) {
    for (let n = 0; n < hours * 2; n++) {
      vi.advanceTimersByTime(HOUR / 2);
      await f.t.finishInProgressScheduledFunctions();
    }
  }

  it("a scheduled sweep does not cancel itself, and schedules the next", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const first = (await f.sweepRow())!;
    expect(await starts(f)).toEqual([{ id: first.next, state: "pending" }]);
    // A mutation that cancels itself is a warning here, and an error from convex 1.50 on.
    const warned = vi.spyOn(console, "warn");
    await pass(f, 24);
    expect(warned).not.toHaveBeenCalled();
    const second = (await f.sweepRow())!;
    expect(second).toMatchObject({ generation: first.generation + 1, state: "done" });
    expect(await starts(f)).toEqual([
      { id: first.next, state: "success" },
      { id: second.next, state: "pending" },
    ]);
  });

  it("a sweep started by hand replaces the one scheduled, in a single chain", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const first = (await f.sweepRow())!;
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("started");
    await pass(f, 2);
    const byHand = (await f.sweepRow())!;
    expect(await starts(f)).toEqual([
      { id: first.next, state: "canceled" },
      { id: byHand.next, state: "pending" },
    ]);
    // Past the date of the replaced one, only the new chain ran.
    // An hour more, for its steps to end.
    await pass(f, 25);
    const last = (await f.sweepRow())!;
    expect(last).toMatchObject({ generation: first.generation + 2, state: "done" });
    expect(await starts(f)).toEqual([
      { id: first.next, state: "canceled" },
      { id: byHand.next, state: "success" },
      { id: last.next, state: "pending" },
    ]);
  });
});

describe("a sweep that stopped (#1261)", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const MINUTE = 60_000;
  /** Past this, counted from the start of the sweep that stopped, the watch starts another. */
  const WAIT = SWEEP_INTERVAL_MS + CHAIN_STALL_GRACE;

  /** The real sweep, whose `step` throws while `broken()` says so. */
  const brokenStep = (broken: () => boolean) => ({
    "../../platform/convex/coldTier.ts": async () => {
      const real = await import("./coldTier");
      return {
        ...real,
        step: internalMutation({
          args: {
            generation: v.number(),
            phase: v.number(),
            cursor: v.union(v.string(), v.null()),
          },
          returns: v.null(),
          handler: async (ctx, args): Promise<null> => {
            if (broken()) throw new Error("synthetic broken step");
            const step = real.step as unknown as {
              _handler: (ctx: unknown, args: unknown) => Promise<null>;
            };
            return step._handler(ctx, args);
          },
        }),
      };
    },
  });
  /** Every run of the chain still to come: a step or the next sweep. */
  const ahead = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((job) => /coldTier:(start|step)$/.test(job.name) && job.state.kind === "pending")
        .map((job) => job.name),
    );
  const watch = (f: Fixture) => f.t.mutation(internal.coldTier.watch, {});
  const summary = (f: Fixture) => f.t.query(internal.operatorSummary.coldTier, {});
  const reports = (f: Fixture) => f.t.run((ctx) => ctx.db.query("platformErrors").collect());
  /** Lets `minutes` pass in steps of five, with what falls due in them. */
  async function pass(f: Fixture, minutes: number) {
    for (let n = 0; n < minutes / 5; n++) {
      vi.advanceTimersByTime(5 * MINUTE);
      await f.t.finishInProgressScheduledFunctions();
    }
  }
  /** `count` copies of the note, each a minute older than the one before, with `fields` over them. */
  const olderNotes = (f: Fixture, count: number, fields: Partial<Doc<"fiscalDocuments">> = {}) =>
    f.t.run(async (ctx) => {
      const { _id, _creationTime, ...note } = (await ctx.db.get("fiscalDocuments", f.doc._id))!;
      const ids: Id<"fiscalDocuments">[] = [];
      for (let n = 0; n < count; n++)
        ids.push(
          await ctx.db.insert("fiscalDocuments", {
            ...note,
            createdAt: note.createdAt - (n + 1) * 60_000,
            ...fields,
          }),
        );
      return ids;
    });
  /** The first `start`, whose first step runs, and fails when the fixture says so. */
  async function started(f: Fixture) {
    enable();
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("started");
    const at = (await f.sweepRow())!.startedAt;
    vi.advanceTimersByTime(1);
    await f.t.finishInProgressScheduledFunctions();
    return at;
  }

  it("reads every page of a sweep under the bound of its start", async () => {
    const f = await setup();
    enable();
    // More than a page of older notes, still in the 12-month window, and the note turning three
    // months old between it and the second. Convex refuses the cursor of a query whose bounds changed
    // (`InvalidCursor`), which `convex-test` does not: the bound shows in what the page reads.
    await olderNotes(f, 17);
    const day = new Date(f.doc.createdAt);
    const turns = day.setUTCMonth(day.getUTCMonth() + 3);
    vi.setSystemTime(turns - 30_000);
    await f.t.mutation(internal.coldTier.start, {});
    // The start, the empty phase 0 and the first page: the second is ahead, and seen as such.
    await pass(f, 10);
    expect(await summary(f)).toMatchObject({
      chain: "scheduled",
      lastSweep: { state: "running", phase: 1 },
    });
    await pass(f, 5);
    expect(Date.now()).toBeGreaterThan(turns);
    const row = (await f.sweepRow())!;
    expect([row.state, row.counts]).toEqual(["done", { hotWindow: 17 }]);
  });

  it("goes over no emitted note: the received one behind a page of them moves in the first", async () => {
    const f = await setup();
    enable();
    const emitted = await olderNotes(f, 17, { direction: "emitted" });
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    await f.t.mutation(internal.coldTier.start, {});
    // Two steps: the empty phase 0 and the only page of phase 1.
    vi.advanceTimersByTime(1);
    await f.t.finishInProgressScheduledFunctions();
    vi.advanceTimersByTime(MINUTE);
    await f.t.finishInProgressScheduledFunctions();
    expect(await f.sweepRow()).toMatchObject({ state: "done", counts: { claimed: 1 } });
    await pass(f, 10);
    expect((await f.note()).coldState).toBe("cold");
    const states = await f.t.run((ctx) =>
      Promise.all(
        emitted.map(async (id) => (await ctx.db.get("fiscalDocuments", id))!.coldState ?? "hot"),
      ),
    );
    expect(states).toEqual(emitted.map(() => "hot"));
  });

  it("a hold registered between two pages keeps hot the notes claimed and those still ahead", async () => {
    const f = await setup();
    enable();
    await olderNotes(f, 15);
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    const [behind] = await olderNotes(f, 1, { createdAt: f.doc.createdAt + 60_000 });
    await f.t.mutation(internal.coldTier.start, {});
    const step = async () => {
      const { generation, phase, cursor } = (await f.sweepRow())!;
      await f.t.mutation(internal.coldTier.step, { generation, phase, cursor });
    };
    await step();
    await step();
    // The first page claimed the note, whose passage has not run; one more note is ahead.
    expect((await f.note()).coldState).toBe("moving");
    expect((await f.sweepRow())!.cursor).not.toBeNull();
    await f.t.mutation(internal.fiscalGuard.hold, {
      organizationId: f.doc.organizationId,
      reference: "processo-sintetico",
      responsible: "operacao-sintetica",
      reviewAt: Date.UTC(2100, 0, 1),
    });
    await pass(f, 30);
    expect(await f.sweepRow()).toMatchObject({
      state: "done",
      counts: { claimed: 16, legalHold: 1 },
    });
    expect((await f.note()).coldState).toBeUndefined();
    expect(
      (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", behind!)))!.coldState,
    ).toBeUndefined();
    expect(bucket.calls).toEqual([]);
  });

  it("reads the phase again from its first page when a release changed the index of its cursor", async () => {
    const f = await setup();
    enable();
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    await f.t.mutation(internal.coldTier.start, {});
    // The cursor of the release before: Convex refuses it on another index (`InvalidCursor`).
    const { _id, generation } = (await f.sweepRow())!;
    const old = { phase: 1, cursor: "cursor-of-another-index" };
    await f.t.run((ctx) => ctx.db.patch("coldTierSweeps", _id, old));
    await f.t.mutation(internal.coldTier.step, { generation, ...old });
    expect(await f.sweepRow()).toMatchObject({ state: "done", counts: { claimed: 1 } });
    await pass(f, 10);
    expect((await f.note()).coldState).toBe("cold");
  });

  it("starts again once a day a sweep whose step fails for good, telling the operator, until it passes", async () => {
    let broken = true;
    const f = await setup({ modules: brokenStep(() => broken) });
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rearmed = () =>
      warned.mock.calls.filter(([line]) => String(line).includes('"chain":"cold_tier"')).length;
    const at = await started(f);
    // Seen by the operator at once, and left alone until the next sweep would be due.
    expect(await summary(f)).toMatchObject({
      chain: "stopped",
      lastSweep: { state: "running", generation: 1, startedAt: at, updatedAt: at },
    });
    await pass(f, 23 * 60);
    expect((await f.sweepRow())!.generation).toBe(1);
    expect(await reports(f)).toEqual([]);
    // Nobody calls the watch here: the recovery sweep that `start` armed does.
    await pass(f, 80);
    expect((await f.sweepRow())!.generation).toBe(2);
    expect(rearmed()).toBe(1);
    expect(await reports(f)).toEqual([
      expect.objectContaining({ kind: "ColdTierSweepStopped", where: "coldTier:watch", count: 1 }),
    ]);
    // It fails again: one more try a day later, not a loop.
    await pass(f, 23 * 60);
    expect((await f.sweepRow())!.generation).toBe(2);
    broken = false;
    await pass(f, 4 * 60);
    expect(rearmed()).toBe(2);
    expect(await f.sweepRow()).toMatchObject({ generation: 3, state: "done" });
    expect((await f.note()).coldState).toBe("cold");
    expect(await ahead(f)).toEqual(["coldTier:start"]);
    const [report, ...others] = await reports(f);
    expect(others).toEqual([]);
    expect(report!.count).toBe(2);
    // Past the silence after which the same error e-mails again.
    expect(report!.lastAt - report!.firstAt).toBeGreaterThanOrEqual(REALERT_AFTER);
  });

  it("keeps a single chain when it starts one again, and a late step of the old one does nothing", async () => {
    let broken = true;
    const f = await setup({ modules: brokenStep(() => broken) });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const at = await started(f);
    broken = false;
    // Stopped late in its day: the wait still counts from its start.
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("coldTierSweeps").first())!;
      await ctx.db.patch("coldTierSweeps", row._id, { updatedAt: at + SWEEP_INTERVAL_MS - 1000 });
    });
    vi.setSystemTime(at + WAIT + 1000);
    expect(await watch(f)).toBe(true);
    expect(await watch(f)).toBe(false);
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("running");
    expect(await ahead(f)).toEqual(["coldTier:step"]);
    const before = await f.sweepRow();
    await f.t.mutation(internal.coldTier.step, { generation: 1, phase: 0, cursor: null });
    expect(await f.sweepRow()).toEqual(before);
    expect(await ahead(f)).toEqual(["coldTier:step"]);
    // The same step twice, in the new chain: only the first one counts.
    const again = { generation: 2, phase: 0, cursor: null };
    await f.t.mutation(internal.coldTier.step, again);
    const once = await f.sweepRow();
    await f.t.mutation(internal.coldTier.step, again);
    expect(await f.sweepRow()).toEqual(once);
  });

  it("starts again a chain whose next sweep is gone, only once it is overdue", async () => {
    const f = await setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    enable();
    await f.sweep(13);
    const done = (await f.sweepRow())!;
    await f.t.run((ctx) => ctx.scheduler.cancel(done.next!));
    expect(await summary(f)).toMatchObject({ chain: "stopped", lastSweep: { state: "done" } });
    vi.setSystemTime(done.updatedAt + WAIT - MINUTE);
    expect(await watch(f)).toBe(false);
    vi.setSystemTime(done.updatedAt + WAIT + MINUTE);
    expect(await watch(f)).toBe(true);
    expect(await f.sweepRow()).toMatchObject({ generation: done.generation + 1, state: "running" });
  });

  it("leaves alone a sweep never started, one just started and one whose next run is late", async () => {
    const f = await setup();
    enable();
    expect(await watch(f)).toBe(false);
    expect(await summary(f)).toEqual({ chain: "never_started", lastSweep: null });
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    await f.t.mutation(internal.coldTier.start, {});
    const row = (await f.sweepRow())!;
    expect(await watch(f)).toBe(false);
    // The scheduler is behind for days, with the step still to run: late, not stopped.
    vi.setSystemTime(row.startedAt + 3 * SWEEP_INTERVAL_MS);
    expect(await watch(f)).toBe(false);
    expect(await f.sweepRow()).toEqual(row);
    expect((await summary(f)).chain).toBe("scheduled");
    expect(await reports(f)).toEqual([]);
  });

  it("with the gate off, starts nothing and lets the recovery sweep end; on again, the watch starts it", async () => {
    const f = await setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    enable();
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    await f.t.mutation(internal.coldTier.start, {});
    // Off between the start and its first step, which finds the gate closed.
    vi.stubEnv("FNFE_COLD_TIER", "disabled");
    const row = (await f.sweepRow())!;
    await pass(f, 26 * 60);
    expect(await watch(f)).toBe(false);
    expect(await f.sweepRow()).toEqual(row);
    expect(await ahead(f)).toEqual([]);
    expect(await reports(f)).toEqual([]);
    expect(await summary(f)).toMatchObject({ chain: "off" });
    const recovery = await f.t.run((ctx) => ctx.db.query("operationRecovery").unique());
    expect(recovery!.scheduledId).toBeUndefined();
    vi.stubEnv("FNFE_COLD_TIER", "enabled");
    expect(await watch(f)).toBe(true);
    expect(await ahead(f)).toEqual(["coldTier:step"]);
  });

  it("starts again by hand, at once, the sweep the gate stopped halfway", async () => {
    const f = await setup();
    enable();
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    await f.t.mutation(internal.coldTier.start, {});
    vi.stubEnv("FNFE_COLD_TIER", "disabled");
    await pass(f, 30);
    vi.stubEnv("FNFE_COLD_TIER", "enabled");
    expect((await summary(f)).chain).toBe("stopped");
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("started");
    expect(await ahead(f)).toEqual(["coldTier:step"]);
    await pass(f, 30);
    expect(await f.sweepRow()).toMatchObject({ generation: 2, state: "done" });
  });

  it("a row from before the step ahead was kept is judged by its age", async () => {
    const f = await setup();
    enable();
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    await f.t.mutation(internal.coldTier.start, {});
    const row = (await f.sweepRow())!;
    await f.t.run((ctx) => ctx.db.patch("coldTierSweeps", row._id, { next: undefined }));
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("running");
    vi.setSystemTime(row.updatedAt + CLAIM_TTL);
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("started");
  });

  it("tells the operator of an invalid bucket configuration, and goes on once it is fixed", async () => {
    const f = await setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    enable();
    await f.sweep(13);
    const done = (await f.sweepRow())!;
    vi.stubEnv("FNFE_COLD_R2_SECRET_ACCESS_KEY", "");
    // The scheduled sweep fails for good meanwhile.
    await pass(f, 25 * 60);
    expect(await reports(f)).toEqual([expect.objectContaining({ kind: "ColdTierMisconfigured" })]);
    expect(await summary(f)).toMatchObject({
      chain: "misconfigured",
      lastSweep: { state: "done", generation: done.generation },
    });
    vi.stubEnv("FNFE_COLD_R2_SECRET_ACCESS_KEY", "test-secret");
    await pass(f, 60);
    expect(await f.sweepRow()).toMatchObject({ generation: done.generation + 1, state: "done" });
  });
});

describe("retries of the bucket's deletions (#1143)", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const down = () => new Response(null, { status: 503 });
  const deletes = () => bucket.calls.filter((call) => call.startsWith("DELETE")).length;
  /** The tier on and one sweep done, whose next one is cancelled: nothing else runs the collection. */
  async function idle(options: Parameters<typeof setup>[0] = {}) {
    const f = await setup(options);
    enable();
    await f.sweep(13);
    await f.t.run(async (ctx) => {
      await ctx.scheduler.cancel((await ctx.db.query("coldTierSweeps").first())!.next!);
    });
    expect(deletes()).toBe(0);
    return f;
  }
  const sandboxKey = (n: number) => `documents/sandbox/org/v${n}/content-${"0".repeat(64)}.gz`;
  const lockedKey = (n: number) =>
    `documents/production/guard-2099/org/v${n}/content-${"1".repeat(64)}.gz`;
  /** Queues the deletion of these objects, each in the bucket, in this order. */
  const queue = (f: Fixture, keys: string[], requestedAt = Date.now()) =>
    f.t.run(async (ctx) => {
      for (const objectKey of keys) {
        bucket.objects.set(objectKey, new Uint8Array([1, 2, 3]));
        await ctx.db.insert("coldObjectDeletions", {
          organizationId: f.doc.organizationId,
          objectKey,
          requestedAt,
        });
      }
    });
  const queued = (f: Fixture) => f.t.run((ctx) => ctx.db.query("coldObjectDeletions").collect());
  const collect = (f: Fixture) => f.t.action(internal.coldTierWorker.collect, {});
  /** When each collection still scheduled runs. */
  const wakes = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((job) => job.state.kind === "pending" && /coldTierWorker.*collect/.test(job.name))
        .map((job) => job.scheduledTime),
    );
  /** Whole minutes from now: a transaction's clock may be some milliseconds ahead of the test's. */
  const minutesTo = (at: number) => Math.round((at - Date.now()) / MINUTE);
  /** Moves the clock to the only collection scheduled, runs it, and returns the minutes it took. */
  async function wake(f: Fixture) {
    const [at, ...others] = await wakes(f);
    expect(others).toEqual([]);
    expect(at).toBeDefined();
    const minutes = minutesTo(at!);
    vi.advanceTimersByTime(at! - Date.now());
    await f.t.finishInProgressScheduledFunctions();
    return minutes;
  }

  it("tries a refused deletion only from the time recorded, and one due behind 32 is not stuck", async () => {
    const f = await idle();
    const locked = Array.from({ length: 32 }, (_, n) => lockedKey(n));
    await queue(f, locked);
    await queue(f, [sandboxKey(0)], Date.now() + 1);
    vi.advanceTimersByTime(1);
    expect(await collect(f)).toBe(0);
    expect(deletes()).toBe(32);
    // The one that was behind the 32 goes a minute later, alone.
    expect(await wake(f)).toBe(1);
    expect(deletes()).toBe(33);
    expect(bucket.objects.has(sandboxKey(0))).toBe(false);
    // The 32 wait for the end of their lock: no round of the next hours tries them.
    expect((await queued(f)).map((row) => row.requestedAt)).toEqual(
      locked.map(() => Date.UTC(2100, 0, 1, 3)),
    );
    for (let n = 0; n < 12; n++) {
      vi.advanceTimersByTime(HOUR);
      await f.t.finishInProgressScheduledFunctions();
    }
    // Nor does a sweep, which starts with 32 rows queued and none due, nor a round by hand.
    await f.sweep(14);
    await collect(f);
    expect(deletes()).toBe(33);
    expect(await wakes(f)).toHaveLength(1);
    for (const key of locked) expect(bucket.objects.has(key)).toBe(true);
  });

  it("comes back by itself when the next deletion is due, and stops with the queue empty", async () => {
    const f = await idle();
    await queue(f, [sandboxKey(1)]);
    bucket.stepInto(({ method, n }) => (method === "DELETE" && n === 1 ? down() : undefined));
    expect(await collect(f)).toBe(0);
    vi.advanceTimersByTime(14 * MINUTE);
    await f.t.finishInProgressScheduledFunctions();
    expect(deletes()).toBe(1);
    expect(await wake(f)).toBe(1);
    expect(bucket.objects.has(sandboxKey(1))).toBe(false);
    expect(await queued(f)).toEqual([]);
    expect(await wakes(f)).toEqual([]);
  });

  it("waits longer after each refusal, up to a day", async () => {
    const f = await idle();
    await queue(f, [sandboxKey(2)]);
    bucket.stepInto(({ method }) => (method === "DELETE" ? down() : undefined));
    await collect(f);
    const waits = [];
    for (let n = 0; n < 9; n++) waits.push((await wake(f)) / 60);
    expect(waits).toEqual([0.25, 0.5, 1, 2, 4, 8, 16, 24, 24]);
    expect(deletes()).toBe(10);
    // The bucket is back: the row leaves at its next time.
    bucket.stepInto(null);
    await wake(f);
    expect(await queued(f)).toEqual([]);
  });

  it.each([
    ["refused by both", true],
    ["deleted by the other", false],
  ])("two rounds over the same row count once: %s", async (_, refused) => {
    const f = await idle();
    await queue(f, [sandboxKey(3)]);
    // The other round reads, tries and settles the row while this one waits for the bucket.
    bucket.stepInto(async ({ method, n }) => {
      if (method !== "DELETE") return;
      if (n === 1) {
        await collect(f);
        return down();
      }
      if (refused) return down();
    });
    expect(await collect(f)).toBe(0);
    expect(deletes()).toBe(2);
    expect((await queued(f)).map((row) => minutesTo(row.requestedAt))).toEqual(refused ? [15] : []);
    expect((await wakes(f)).map(minutesTo)).toEqual(refused ? [15] : []);
  });

  it("with the tier off, a scheduled round does nothing; the next sweep takes the queue back", async () => {
    const f = await idle();
    await queue(f, [sandboxKey(4)]);
    bucket.stepInto(({ method, n }) => (method === "DELETE" && n === 1 ? down() : undefined));
    await collect(f);
    vi.stubEnv("FNFE_COLD_TIER", "");
    await wake(f);
    expect(deletes()).toBe(1);
    expect(await wakes(f)).toEqual([]);
    vi.stubEnv("FNFE_COLD_TIER", "enabled");
    await f.sweep(14);
    expect(deletes()).toBe(2);
    expect(await queued(f)).toEqual([]);
  });

  it("a sweep schedules the round of a deletion not due yet, once", async () => {
    const f = await idle();
    const due = f.doc.createdAt + 14 * MONTH + 5 * HOUR;
    await queue(f, [sandboxKey(5)], due);
    await f.sweep(14);
    expect(deletes()).toBe(0);
    expect(await wakes(f)).toEqual([due]);
    // Another sweep before it, started by hand, keeps the same round.
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("started");
    expect(await wakes(f)).toEqual([due]);
    // One due sooner brings the round forward.
    await queue(f, [sandboxKey(6)]);
    // The sweep started by hand ends first.
    for (let n = 0; n < 6; n++) {
      vi.advanceTimersByTime(10 * MINUTE);
      await f.t.finishInProgressScheduledFunctions();
    }
    expect(deletes()).toBe(0);
    expect(await f.t.mutation(internal.coldTier.start, {})).toBe("started");
    vi.advanceTimersByTime(MINUTE);
    await f.t.finishInProgressScheduledFunctions();
    expect(deletes()).toBe(1);
    expect(bucket.objects.has(sandboxKey(6))).toBe(false);
  });

  it("a round that dies halfway is taken up again without a sweep", async () => {
    let deaths = 0;
    const f = await idle({ modules: dyingRound(() => ++deaths === 1) });
    await queue(f, [sandboxKey(8), sandboxKey(9)]);
    await expect(collect(f)).rejects.toThrow("synthetic death");
    expect(await queued(f)).toHaveLength(2);
    expect(await wake(f)).toBe(15);
    expect(await queued(f)).toEqual([]);
    expect(await wakes(f)).toEqual([]);
  });

  it("an orphan due when the round ends has its round, without a sweep", async () => {
    const f = await idle();
    await queue(f, [sandboxKey(10)]);
    bucket.objects.set(sandboxKey(11), new Uint8Array([1, 2, 3]));
    // The orphan falls due after the round took its page.
    bucket.stepInto(async ({ method, n }) => {
      if (method !== "DELETE" || n !== 1) return;
      await f.t.run((ctx) =>
        ctx.db.insert("coldObjectUploads", {
          organizationId: f.doc.organizationId,
          objectKey: sandboxKey(11),
          retryAt: Date.now() - MINUTE,
        }),
      );
    });
    await collect(f);
    expect(await wake(f)).toBe(1);
    expect(bucket.objects.has(sandboxKey(11))).toBe(false);
    expect(await wakes(f)).toEqual([]);
  });

  it("a sweep leaves the next round to the one in progress", async () => {
    const f = await idle();
    await queue(f, [sandboxKey(7)]);
    let during: { started: string; ahead: number[] } | null = null;
    bucket.stepInto(async ({ method }) => {
      if (method !== "DELETE") return;
      const started = await f.t.mutation(internal.coldTier.start, {});
      during = { started, ahead: (await wakes(f)).map(minutesTo) };
      return down();
    });
    await f.t.mutation(internal.coldTier.start, {});
    // The first sweep of the pair, done: the second one starts while the round waits.
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("coldTierSweeps").first())!;
      await ctx.db.patch("coldTierSweeps", row._id, { state: "done" });
    });
    vi.advanceTimersByTime(1000);
    await f.t.finishInProgressScheduledFunctions();
    // Only the safety round is ahead: the sweep did not bring another one to now.
    expect(during).toEqual({ started: "started", ahead: [15] });
    expect(deletes()).toBe(1);
    expect((await wakes(f)).map(minutesTo)).toEqual([15]);
  });
});

describe("cold XML originals (ADR 0010, decision 8)", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  /** A console member of the note's organization, with a download ticket for the original. */
  async function consoleDownload(f: Fixture) {
    return (await consoleTicket(f))();
  }
  async function consoleTicket(f: Fixture) {
    const member = await actor({
      t: f.t,
      scope: { organizationId: f.doc.organizationId },
    } as unknown as Parameters<typeof actor>[0]);
    const ticket = await member.client.mutation(api.documentDownloads.ticket, {
      organizationId: f.doc.organizationId,
      companyId: f.company._id,
      environment: "sandbox",
      artifactId: (await f.artifact())._id,
    });
    return () =>
      f.t.fetch("/v1/document-download", {
        headers: { Origin: "http://localhost:5190", "X-Download-Token": ticket.token },
      });
  }
  /** Another row holding the original's file, as the batch file of an NFS-e batch does. */
  async function shareFile(f: Fixture) {
    return f.t.run(async (ctx) => {
      const {
        _id,
        _creationTime,
        documentId: _document,
        fileId: _file,
        ...rest
      } = (await ctx.db
        .query("documentArtifacts")
        .withIndex("by_documentId", (q) => q.eq("documentId", f.doc._id))
        .unique())!;
      return ctx.db.insert("documentArtifacts", rest);
    });
  }

  it("moves the original with the note, as the gzip of the raw XML, and drops the hot file", async () => {
    const f = await setup();
    const hot = await f.artifact();
    expect(hot.storageId).toBeDefined();
    enable();
    await f.sweep(13);

    expect((await f.note()).coldState).toBe("cold");
    const cold = await f.artifact();
    expect(cold.storageId).toBeUndefined();
    expect(cold.objectKey).toBe(
      `documents/sandbox/${f.doc.organizationId}/${cold._id}/original-${hot.sha256}.gz`,
    );
    const object = bucket.objects.get(cold.objectKey!)!;
    expect(cold.objectSize).toBe(object.length);
    expect(cold.objectSha256).toBe(createHash("sha256").update(object).digest("hex"));
    expect(gunzip(object)).toEqual(new Uint8Array(XML));
    // The raw hash and size keep describing the XML itself.
    expect(cold).toMatchObject({ sha256: hot.sha256, size: hot.size });
    await f.t.run(async (ctx) => {
      // The import file let go of the same stored file, which is gone after the grace.
      expect((await ctx.db.get("importFiles", hot.fileId!))!.storageId).toBeUndefined();
      expect(await ctx.db.system.get("_storage", hot.storageId!)).toBeNull();
      expect(await ctx.db.query("coldObjectUploads").collect()).toEqual([]);
    });
    // The console lists it as available.
    const files = await f.get(`/v1/documents/${f.doc._id}/files`);
    expect(files.body.data.page[0].originalAvailable).toBe(true);
  });

  it("serves the same bytes by REST and by a console ticket, and charges the raw size", async () => {
    const f = await setup();
    const before = await f.request(await f.originalPath());
    expect(before.status).toBe(200);
    const hotBytes = new Uint8Array(await before.arrayBuffer());
    expect(hotBytes).toEqual(new Uint8Array(XML));
    const headers = Object.fromEntries(
      ["Content-Type", "Content-Disposition", "Cache-Control"].map((name) => [
        name,
        before.headers.get(name),
      ]),
    );
    enable();
    await f.sweep(13);
    expect((await f.artifact()).objectKey).toBeDefined();

    const rest = await f.request(await f.originalPath());
    expect(rest.status).toBe(200);
    expect(new Uint8Array(await rest.arrayBuffer())).toEqual(hotBytes);
    for (const [name, value] of Object.entries(headers)) expect(rest.headers.get(name)).toBe(value);
    const consoleResponse = await consoleDownload(f);
    expect(consoleResponse.status).toBe(200);
    expect(new Uint8Array(await consoleResponse.arrayBuffer())).toEqual(hotBytes);
    expect(consoleResponse.headers.get("Content-Disposition")).toBe(headers["Content-Disposition"]);
    // Each download counts the raw XML, as when it was hot.
    const committed = await f.t.run(async (ctx) =>
      (
        await ctx.db
          .query("capacityEvents")
          .withIndex("by_organizationId_and_updatedAt", (q) =>
            q.eq("organizationId", f.doc.organizationId),
          )
          .collect()
      )
        .filter((event) => event.metric === "downloadsBytes")
        .map((event) => [event.quantity, event.state]),
    );
    expect(committed).toEqual(Array(3).fill([XML.length, "committed"]));
  });

  it("refuses a damaged or missing cold original instead of serving anything", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const key = (await f.artifact()).objectKey!;
    const object = bucket.objects.get(key)!;
    // A valid gzip of other bytes: the object hash already refuses it.
    bucket.objects.set(key, new Uint8Array(object.slice(0, object.length - 1)));
    for (const response of [await f.request(await f.originalPath()), await consoleDownload(f)]) {
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe("UNAVAILABLE");
    }
    bucket.objects.delete(key);
    expect((await f.request(await f.originalPath())).status).toBe(503);
  });

  describe.each(["rest", "console"] as const)("download quota by %s (#1410)", (route) => {
    /** A cold original and how this route downloads it, with the quota it leaves. */
    async function cold() {
      const f = await setup();
      enable();
      await f.sweep(13);
      const key = (await f.artifact()).objectKey!;
      const path = await f.originalPath();
      return {
        f,
        key,
        download: route === "rest" ? () => f.request(path) : await consoleTicket(f),
        quota: () => downloadQuota(f.t, f.doc.organizationId),
        plan: (bytes: number) => downloadPlan(f.t, f.doc.organizationId, bytes),
        reads: () => bucket.calls.filter((call) => call === `GET ${key}`).length,
      };
    }
    const untouched = { charges: [], committed: 0, reserved: 0 };
    const once = { charges: [[XML.length, "committed"]], committed: XML.length, reserved: 0 };

    it("a missing, damaged or unreachable object charges nothing, and the retry charges once", async () => {
      const { key, download, quota } = await cold();
      const object = bucket.objects.get(key)!;
      const fails = async () => {
        const response = await download();
        expect(response.status).toBe(503);
        expect((await response.json()).error.code).toBe("UNAVAILABLE");
        expect(await quota()).toEqual(untouched);
      };
      bucket.objects.delete(key);
      await fails();
      bucket.objects.set(key, new Uint8Array(object.slice(0, -1)));
      await fails();
      bucket.objects.set(key, object);
      bucket.stepInto(() => new Response(null, { status: 503 }));
      await fails();
      bucket.stepInto(() => {
        throw new TypeError("synthetic network failure");
      });
      await fails();
      bucket.stepInto(null);
      const served = await download();
      expect(served.status).toBe(200);
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(XML));
      expect(await quota()).toEqual(once);
    });

    it("an exhausted quota refuses before the bucket is read", async () => {
      const { download, quota, plan, reads } = await cold();
      await plan(XML.length - 1);
      const before = reads();
      const refused = await download();
      expect(refused.status).toBe(429);
      expect(reads()).toBe(before);
      expect(await quota()).toEqual(untouched);
    });

    it("downloads that read at the same time never pass the limit together", async () => {
      const { download, quota, plan } = await cold();
      await plan(XML.length);
      // The second download starts and ends while the first one waits for the bucket.
      let inner: Response | undefined;
      bucket.stepInto(async () => {
        bucket.stepInto(null);
        inner = await download();
      });
      const outer = await download();
      expect(inner!.status).toBe(200);
      // Read, but refused: no byte leaves without being charged.
      expect(outer.status).toBe(429);
      expect((await outer.json()).error.code).toBe("RATE_LIMITED");
      expect(await quota()).toEqual(once);
    });

    it("holds nothing while the bucket is read, so a run that dies there leaves nothing", async () => {
      const { download, quota } = await cold();
      let during: unknown;
      bucket.stepInto(async () => {
        during = await quota();
      });
      expect((await download()).status).toBe(200);
      expect(during).toEqual(untouched);
      expect(await quota()).toEqual(once);
    });

    it("access lost while the bucket is read serves and charges nothing", async () => {
      const { f, download, quota } = await cold();
      bucket.stepInto(async () => {
        await f.t.run(async (ctx) => {
          if (route === "rest")
            for (const grant of await ctx.db.query("projectCompanies").collect())
              await ctx.db.patch("projectCompanies", grant._id, { scopes: [] });
          else
            for (const row of await ctx.db.query("memberships").collect())
              await ctx.db.patch("memberships", row._id, { state: "removed" });
        });
      });
      expect((await download()).status).toBe(404);
      expect(await quota()).toEqual(untouched);
    });
  });

  it("keeps a shared original hot without blocking the note", async () => {
    const f = await setup();
    await shareFile(f);
    enable();
    await f.sweep(13);
    expect((await f.note()).coldState).toBe("cold");
    const original = await f.artifact();
    expect(original.objectKey).toBeUndefined();
    expect(
      await f.t.run((ctx) => ctx.db.system.get("_storage", original.storageId!)),
    ).not.toBeNull();
    expect([...bucket.objects.keys()].some((key) => key.includes("/original-"))).toBe(false);
    expect((await f.request(await f.originalPath())).status).toBe(200);
  });

  it("keeps an entry of an NFS-e batch hot, as its batch file", async () => {
    const f = await setup();
    const parent = await shareFile(f);
    await f.t.run(async (ctx) => {
      const original = (await ctx.db
        .query("documentArtifacts")
        .withIndex("by_documentId", (q) => q.eq("documentId", f.doc._id))
        .unique())!;
      await ctx.db.patch("documentArtifacts", original._id, { parentArtifactId: parent });
    });
    enable();
    await f.sweep(13);
    expect((await f.note()).coldState).toBe("cold");
    expect((await f.artifact()).objectKey).toBeUndefined();
    expect(
      (await f.t.run((ctx) => ctx.db.get("documentArtifacts", parent)))!.storageId,
    ).toBeDefined();
  });

  it("waits for the original's lock year, and only then makes the note cold", async () => {
    const f = await setup();
    // The note's versions go cold first while its original is shared, as a note moved before
    // decision 8 would be.
    const sharer = await shareFile(f);
    enable();
    await f.sweep(13);
    expect((await f.artifact()).objectKey).toBeUndefined();
    await f.t.run(async (ctx) => {
      await ctx.db.delete("documentArtifacts", sharer);
      await ctx.db.patch("fiscalDocuments", f.doc._id, {
        environment: "production",
        coldState: "moving",
        coldClaimedAt: 0,
      });
    });
    vi.stubEnv("FNFE_COLD_LOCKED_THROUGH", "");
    await f.sweep(14);
    // No lock rule for its year: the original stays hot, and the note stays `moving`.
    expect((await f.artifact()).objectKey).toBeUndefined();
    expect((await f.note()).coldState).toBe("moving");
    expect(bucket.calls.some((call) => call.startsWith("PUT") && call.includes("/original-"))).toBe(
      false,
    );
    vi.stubEnv("FNFE_COLD_LOCKED_THROUGH", "2100");
    await f.sweep(15);
    expect((await f.note()).coldState).toBe("cold");
    // The guard of D01 ends on 31/12 of the fifth year after the issue (Brasília).
    const [version] = await f.versions();
    const issued = new Date(Date.parse(version!.card!.issuedAt!) - 3 * 3_600_000);
    const year = issued.getUTCFullYear() + 5;
    expect((await f.artifact()).objectKey).toMatch(
      new RegExp(`^documents/production/guard-${year}/.+/original-[a-f0-9]{64}\\.gz$`),
    );
  });

  it("drops the DANFE cache when the note turns cold, and renders it again from the bucket", async () => {
    const f = await setup();
    const danfePath = `/v1/documents/${f.doc._id}/danfe?companyId=${f.company._id}`;
    const first = await f.request(danfePath);
    expect(first.status).toBe(200);
    const cached = (await f.t.run((ctx) => ctx.db.query("documentDanfes").unique()))!;
    expect(cached.storageId).toBeDefined();
    enable();
    await f.sweep(13);
    expect((await f.note()).coldState).toBe("cold");
    await f.t.run(async (ctx) => {
      expect(await ctx.db.query("documentDanfes").collect()).toEqual([]);
      expect(await ctx.db.system.get("_storage", cached.storageId!)).toBeNull();
    });
    const again = await f.request(danfePath);
    expect(again.status).toBe(200);
    expect(again.headers.get("Content-Type")).toBe("application/pdf");
    const rendered = (await f.t.run((ctx) => ctx.db.query("documentDanfes").unique()))!;
    expect(rendered.sourceSha256).toBe(cached.sourceSha256);
  });

  it("exports a cold note with its original", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    expect((await f.artifact()).objectKey).toBeDefined();
    const created = await f.request("/v1/exports", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "export-cold" },
      body: JSON.stringify({ companyId: f.company._id, documentId: f.doc._id }),
    });
    expect(created.status).toBe(200);
    const { id } = (await created.json()).data;
    for (let n = 0; n < 30; n++) {
      const job = (await f.t.run((ctx) => ctx.db.get("documentExports", id)))!;
      if (job.state !== "running") break;
      await f.t.action(internal.exportWorker.run, { exportId: id, sequence: job.sequence });
    }
    expect((await f.t.run((ctx) => ctx.db.get("documentExports", id)))!.state).toBe("succeeded");
    const part = (await (await f.request(`/v1/exports/${id}/parts`)).json()).data.page[0];
    const token = (
      await (
        await f.request(`/v1/export-parts/${part.id}/ticket`, {
          method: "POST",
          headers: { "Idempotency-Key": "export-cold-ticket" },
        })
      ).json()
    ).data.token;
    const download = await f.t.fetch("/v1/export-download", {
      headers: { "X-Download-Token": token },
    });
    expect(download.status).toBe(200);
    const records = new TextDecoder()
      .decode(gunzip(new Uint8Array(await download.arrayBuffer())))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const original = records.find((record) => record.type === "original");
    expect(original.artifactId).toBe((await f.artifact())._id);
    expect(Buffer.from(original.content, "base64")).toEqual(XML);
  });

  it("reprocesses and projects a cold note from its cold original", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    expect((await f.artifact()).objectKey).toBeDefined();
    const generation = (await f.note()).projectionGeneration!;
    await f.t.action(internal.documentProjectionWorker.rebuild, {
      documentId: f.doc._id,
      generation,
      originals: true,
    });
    expect((await f.note()).projectionState).toBe("ready");

    const reprocess = await f.request(
      `/v1/documents/${f.doc._id}/reprocess?companyId=${f.company._id}`,
      { method: "POST", headers: { "Idempotency-Key": "reprocess-cold" } },
    );
    expect(reprocess.status).toBe(202);
    const { operationId } = (await reprocess.json()).data;
    await f.t.action(internal.operationWorker.run, { operationId, generation: 1 });
    // The publication's work (content blob, projection), well short of the next sweep.
    for (let n = 0; n < 10; n++) {
      vi.advanceTimersByTime(60_000);
      await f.t.finishInProgressScheduledFunctions();
    }
    const operation = (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
    expect(operation).toMatchObject({ state: "succeeded" });
    // The original stays cold; the new version takes the note back to the sweep.
    expect((await f.artifact()).objectKey).toBeDefined();
    expect((await f.note()).coldState).toBe("moving");
    // Also when the site had issued it and the document only then became emitted (#1346): the
    // passage ends, instead of holding the organization out of the archive.
    await f.t.run((ctx) => ctx.db.patch("fiscalDocuments", f.doc._id, { direction: "emitted" }));
    await f.sweep(14);
    expect((await f.note()).coldState).toBe("cold");
  });

  it("queues the original's deletion when the fiscal guard purges the note", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const key = (await f.artifact()).objectKey!;
    const closureId = await f.t.run(async (ctx) => {
      await ctx.db.delete("organizations", f.doc.organizationId);
      return ctx.db.insert("organizationClosures", {
        organizationId: f.doc.organizationId,
        state: "purged",
        requestedAt: Date.now(),
        exportUntil: Date.now(),
        purgeBy: Date.now(),
        purgedAt: Date.now(),
        generation: 1,
        sandboxOnly: true,
      });
    });
    for (let n = 0; n < 20; n++) {
      const result = await f.t.mutation(internal.fiscalGuard.early, { closureId });
      if (result.done) break;
    }
    expect(await f.t.run((ctx) => ctx.db.get("fiscalDocuments", f.doc._id))).toBeNull();
    const queued = await f.t.run((ctx) => ctx.db.query("coldObjectDeletions").collect());
    expect(queued.map((row) => row.objectKey)).toContain(key);
    vi.advanceTimersByTime(1000);
    await f.t.action(internal.coldTierWorker.collect, {});
    expect(bucket.objects.has(key)).toBe(false);
  });

  it("collects an orphan original, but never one an artifact holds", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const held = (await f.artifact()).objectKey!;
    const orphan = held.replace(/original-[a-f0-9]{64}/, `original-${"2".repeat(64)}`);
    bucket.objects.set(orphan, new Uint8Array([1, 2, 3]));
    await f.t.run(async (ctx) => {
      for (const objectKey of [held, orphan])
        await ctx.db.insert("coldObjectUploads", {
          organizationId: f.doc.organizationId,
          objectKey,
          retryAt: Date.now() - 1,
        });
    });
    await f.t.action(internal.coldTierWorker.collect, {});
    expect(bucket.objects.has(held)).toBe(true);
    expect(bucket.objects.has(orphan)).toBe(false);
    expect(await f.t.run((ctx) => ctx.db.query("coldObjectUploads").collect())).toEqual([]);
  });
});

describe("cold tier passage in slices (#163)", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  /** The note with 63 published versions and its original: 64 objects, two slices of 32. */
  async function bigNote(options: Parameters<typeof setup>[0] = {}) {
    const f = await setup(options);
    const published = (await f.versions()).filter((v) => v.publishedAt !== undefined);
    await f.addVersions(63 - published.length);
    // In the order of the passage: the versions as the plan lists them, then the original.
    const hot = (await f.versions()).map((v) => ({ id: v._id, storageId: v.contentStorageId! }));
    expect(hot).toHaveLength(63);
    return { f, hot, original: await f.artifact() };
  }
  /** What the passage left: rows that point at the bucket, intents, files and capacity. */
  const passage = (f: Fixture, hot: Array<{ storageId: Id<"_storage"> }>) =>
    f.t.run(async (ctx) => {
      const versions = await ctx.db
        .query("documentVersions")
        .withIndex("by_documentId", (q) => q.eq("documentId", f.doc._id))
        .collect();
      const artifact = (await ctx.db
        .query("documentArtifacts")
        .withIndex("by_documentId", (q) => q.eq("documentId", f.doc._id))
        .unique())!;
      const records = await ctx.db.query("capacityRecords").collect();
      const files = await ctx.db.query("capacityFiles").collect();
      const total = async (metric: "databaseBytes" | "filesBytes") =>
        laneSums(await ctx.db.query("capacityTotals").collect()).find(
          (row) => row.metric === metric && row.period === "stock",
        )?.committed ?? 0;
      const sum = (rows: Array<{ size: number }>) => rows.reduce((n, row) => n + row.size, 0);
      const hotLeft = [];
      for (const { storageId } of hot)
        if (await ctx.db.system.get("_storage", storageId)) hotLeft.push(storageId);
      return {
        state: (await ctx.db.get("fiscalDocuments", f.doc._id))!.coldState,
        versionsCold: versions.filter((v) => v.contentObjectKey !== undefined).length,
        originalCold: artifact.objectKey !== undefined,
        intents: (await ctx.db.query("coldObjectUploads").collect()).length,
        hotLeft: hotLeft.length,
        // Each row counted once, and the totals equal the rows they sum.
        recordKeysUnique: new Set(records.map((r) => r.key)).size === records.length,
        fileRowsUnique: new Set(files.map((r) => r.storageId)).size === files.length,
        databaseBytesBalanced: (await total("databaseBytes")) === sum(records),
        filesBytesBalanced:
          (await total("filesBytes")) === sum(files.filter((r) => r.kind !== "temporary")),
      };
    });
  /** Every row that points at the bucket finds its object there, with its hash and size. */
  const objectsMatch = (f: Fixture) =>
    f.t.run(async (ctx) => {
      const rows = [
        ...(
          await ctx.db
            .query("documentVersions")
            .withIndex("by_documentId", (q) => q.eq("documentId", f.doc._id))
            .collect()
        ).map((v) => [v.contentObjectKey, v.contentObjectSha256, v.contentObjectSize] as const),
        ...(
          await ctx.db
            .query("documentArtifacts")
            .withIndex("by_documentId", (q) => q.eq("documentId", f.doc._id))
            .collect()
        ).map((a) => [a.objectKey, a.objectSha256, a.objectSize] as const),
      ].filter(([key]) => key !== undefined);
      return rows.every(([key, sha256, size]) => {
        const object = bucket.objects.get(key!);
        return (
          object !== undefined &&
          object.length === size &&
          createHash("sha256").update(object).digest("hex") === sha256
        );
      });
    });
  const byText = (a: string, b: string) => a.localeCompare(b);
  const puts = () => bucket.calls.filter((call) => call.startsWith("PUT")).length;
  const converged = {
    state: "cold",
    versionsCold: 63,
    originalCold: true,
    intents: 0,
    hotLeft: 0,
    recordKeysUnique: true,
    fileRowsUnique: true,
    databaseBytesBalanced: true,
    filesBytesBalanced: true,
  };

  it("moves a note of 64 objects in two slices, with its hot files and capacity released", async () => {
    const { f, hot, original } = await bigNote();
    expect(await passage(f, hot)).toMatchObject({
      databaseBytesBalanced: true,
      filesBytesBalanced: true,
    });
    enable();
    await f.sweep(13);
    expect(await passage(f, [...hot, { storageId: original.storageId! }])).toEqual(converged);
    expect(await objectsMatch(f)).toBe(true);
    expect(bucket.objects.size).toBe(64);
    expect(puts()).toBe(64);
    // Read back from the bucket, as any cold note.
    expect((await f.get(`/v1/documents/${f.doc._id}`)).status).toBe(200);
    expect((await f.request(await f.originalPath())).status).toBe(200);
  });

  it("a claim changed inside a slice attaches nothing of it; its objects are orphans", async () => {
    const { f, hot } = await bigNote();
    enable();
    // The 8th object of the second slice: another claim takes the note before it is written.
    bucket.stepInto(async ({ method, n }) => {
      if (method !== "PUT" || n !== 40) return;
      await f.t.run((ctx) =>
        ctx.db.patch("fiscalDocuments", f.doc._id, { coldClaimedAt: Date.now() + 1 }),
      );
    });
    await f.sweep(13);
    bucket.stepInto(null);
    // The first slice stays attached; the second was written but nothing points at it.
    expect(await passage(f, hot)).toMatchObject({
      state: "moving",
      versionsCold: 32,
      originalCold: false,
      intents: 32,
      hotLeft: 31,
      recordKeysUnique: true,
      databaseBytesBalanced: true,
      filesBytesBalanced: true,
    });
    expect(bucket.objects.size).toBe(64);
    // A day later the orphan collection deletes the second slice's objects, and only them.
    // The clock moves without running the next sweep, already scheduled.
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    await f.t.action(internal.coldTierWorker.collect, {});
    expect(bucket.objects.size).toBe(32);
    expect(await objectsMatch(f)).toBe(true);
    // The other claim went stale: the next sweep moves the rest.
    await f.sweep(14);
    expect(await passage(f, hot)).toEqual(converged);
    expect(await objectsMatch(f)).toBe(true);
    expect(bucket.objects.size).toBe(64);
  });

  it("a write that fails inside a slice attaches the objects before it, and the retry converges", async () => {
    const { f, hot, original } = await bigNote();
    enable();
    bucket.stepInto(({ method, n }) =>
      method === "PUT" && n === 40 ? new Response(null, { status: 500 }) : undefined,
    );
    await f.sweep(13);
    bucket.stepInto(null);
    // 32 of the first slice and 7 of the second are attached; the 40th object on keep only
    // their intents, and the note waits for the next sweep, partly cold.
    expect(await passage(f, hot)).toMatchObject({
      state: "moving",
      versionsCold: 39,
      originalCold: false,
      intents: 25,
      hotLeft: 24,
      recordKeysUnique: true,
      databaseBytesBalanced: true,
      filesBytesBalanced: true,
    });
    expect((await f.note()).coldClaimedAt).toBe(0);
    expect(bucket.objects.size).toBe(39);
    expect(await objectsMatch(f)).toBe(true);
    // The clock moves without running the next sweep, already scheduled.
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    await f.t.action(internal.coldTierWorker.collect, {});
    await f.sweep(14);
    expect(await passage(f, [...hot, { storageId: original.storageId! }])).toEqual(converged);
    expect(await objectsMatch(f)).toBe(true);
    // Each object written once, besides the failed write retried.
    expect(bucket.objects.size).toBe(64);
    expect(puts()).toBe(65);
  });

  it("an error after a slice committed keeps what it attached, and the next sweep converges", async () => {
    let lost = 0;
    const { f, hot, original } = await bigNote({
      modules: losingSlice(() => ++lost === 1),
    });
    enable();
    await f.sweep(13);
    // The first slice committed: its rows point at the bucket, its intents are settled and the
    // objects stay. The second slice never started.
    expect(await passage(f, hot)).toMatchObject({
      state: "moving",
      versionsCold: 32,
      originalCold: false,
      intents: 0,
      hotLeft: 31,
      recordKeysUnique: true,
      databaseBytesBalanced: true,
      filesBytesBalanced: true,
    });
    expect(await objectsMatch(f)).toBe(true);
    expect(bucket.objects.size).toBe(32);
    await f.sweep(14);
    expect(await passage(f, [...hot, { storageId: original.storageId! }])).toEqual(converged);
    expect(await objectsMatch(f)).toBe(true);
    // The retry writes only the objects the first passage did not attach.
    expect(puts()).toBe(64);
  });

  /** The note claimed at month 13, and the slice the passage would attach for it. */
  async function claimedSlice(f: Fixture) {
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    const claim = { documentId: f.doc._id, claimedAt: Date.now() };
    await f.t.run((ctx) =>
      ctx.db.patch("fiscalDocuments", f.doc._id, {
        coldState: "moving",
        coldClaimedAt: claim.claimedAt,
      }),
    );
    const plan = await f.t.query(internal.coldTier.movePlan, claim);
    if (plan.state !== "ready") throw new Error(`plan: ${plan.reason}`);
    const read = (storageId: Id<"_storage">) =>
      f.t
        .run(async (ctx) => (await ctx.storage.get(storageId))!.arrayBuffer())
        .then((buffer) => new Uint8Array(buffer));
    const items = [];
    for (const version of plan.versions) {
      const bytes = await read(version.storageId);
      bucket.objects.set(version.objectKey, bytes);
      items.push({
        kind: "version" as const,
        versionId: version.versionId,
        storageId: version.storageId,
        objectKey: version.objectKey,
        objectSha256: createHash("sha256").update(bytes).digest("hex"),
        objectSize: bytes.length,
      });
    }
    for (const original of plan.originals) {
      const object = await encodeOriginal(await read(original.storageId));
      bucket.objects.set(original.objectKey, object.bytes);
      items.push({
        kind: "original" as const,
        artifactId: original.artifactId,
        storageId: original.storageId,
        objectKey: original.objectKey,
        objectSha256: object.objectSha256,
        objectSize: object.objectSize,
      });
    }
    return { claim, items };
  }

  it("a repeated slice writes nothing more: no second intent, attach, drop or capacity row", async () => {
    const f = await setup();
    enable();
    const { claim, items } = await claimedSlice(f);
    const keys = items.map((item) => item.objectKey);
    const rows = () =>
      f.t.run(async (ctx) => ({
        intents: (await ctx.db.query("coldObjectUploads").collect())
          .map((r) => r.objectKey)
          .sort(byText),
        records: (await ctx.db.query("capacityRecords").collect())
          .map((r) => `${r.key}=${r.size}`)
          .sort(byText),
        totals: laneSums(await ctx.db.query("capacityTotals").collect())
          .map((r) => `${r.metric}/${r.period}=${r.committed}+${r.reserved}`)
          .sort(byText),
        drops: (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) =>
          job.name.includes("dropHot"),
        ).length,
        versions: (await ctx.db.query("documentVersions").collect()).map(
          (v) => v.contentObjectKey ?? null,
        ),
        artifacts: (await ctx.db.query("documentArtifacts").collect()).map(
          (a) => a.objectKey ?? null,
        ),
      }));
    const drops = (await rows()).drops;
    // A key sent twice in one slice records one intent.
    expect(
      await f.t.mutation(internal.coldTier.intendMany, {
        ...claim,
        objectKeys: [...keys, keys[0]!],
      }),
    ).toBe(true);
    expect((await rows()).intents).toEqual([...keys].sort(byText));
    expect(await f.t.mutation(internal.coldTier.attachMany, { ...claim, items })).toBe(
      items.length,
    );
    const once = await rows();
    expect(once.intents).toEqual([]);
    expect(once.drops).toBe(drops + 1);
    // The same slice again, intents then attach: the rows already point at these objects.
    expect(await f.t.mutation(internal.coldTier.intendMany, { ...claim, objectKeys: keys })).toBe(
      true,
    );
    expect(await f.t.mutation(internal.coldTier.attachMany, { ...claim, items })).toBe(
      items.length,
    );
    expect(await rows()).toEqual(once);
    expect(await f.t.mutation(internal.coldTier.finish, claim)).toBe("cold");
    expect((await f.get(`/v1/documents/${f.doc._id}`)).status).toBe(200);
  });

  it("a slice with a key being collected records no intent at all", async () => {
    const f = await setup();
    enable();
    const { claim, items } = await claimedSlice(f);
    const keys = items.map((item) => item.objectKey);
    await f.t.run((ctx) =>
      ctx.db.insert("coldObjectUploads", {
        organizationId: f.doc.organizationId,
        objectKey: keys.at(-1)!,
        retryAt: Date.now(),
        collecting: true,
      }),
    );
    const intents = () =>
      f.t.run(async (ctx) =>
        (await ctx.db.query("coldObjectUploads").collect()).map((r) => r.objectKey),
      );
    expect(await f.t.mutation(internal.coldTier.intendMany, { ...claim, objectKeys: keys })).toBe(
      false,
    );
    expect(await intents()).toEqual([keys.at(-1)]);
    // Without that key, the slice is recorded.
    expect(
      await f.t.mutation(internal.coldTier.intendMany, { ...claim, objectKeys: keys.slice(0, -1) }),
    ).toBe(true);
    expect((await intents()).sort(byText)).toEqual([...keys].sort(byText));
  });

  /** The note as a Production one: its keys fall under the lock of their guard year. */
  const production = (f: Fixture) =>
    f.t.run((ctx) => ctx.db.patch("fiscalDocuments", f.doc._id, { environment: "production" }));

  it("on Production, a refused object leaves the rest of the slice locked in place, and the next sweep attaches it without writing it again", async () => {
    const { f, hot } = await bigNote();
    await production(f);
    enable();
    // Before the 10th write, the 5th version gets another hot file of the same content: its
    // attach is refused, and the 27 objects written after it stay unattached under the lock.
    const refused = hot[4]!;
    bucket.stepInto(async ({ method, n }) => {
      if (method !== "PUT" || n !== 10) return;
      await f.t.run(async (ctx) => {
        const copy = await ctx.storage.store((await ctx.storage.get(refused.storageId))!);
        await ctx.db.patch("documentVersions", refused.id, { contentStorageId: copy });
      });
    });
    await f.sweep(13);
    bucket.stepInto(null);
    const others = hot.filter((row) => row !== refused);
    expect(await passage(f, others)).toMatchObject({
      state: "moving",
      versionsCold: 4,
      intents: 28,
    });
    expect(bucket.objects.size).toBe(32);
    await f.sweep(14);
    expect(await passage(f, others)).toEqual(converged);
    expect(await objectsMatch(f)).toBe(true);
    // Each object written once: the locked ones were found in place, never written again.
    expect(bucket.objects.size).toBe(64);
    expect(puts()).toBe(64);
  });

  /** Answers the read-back of the first object whose key matches with other bytes. */
  const damagedReadBack = (pattern: RegExp) =>
    bucket.stepInto(({ method, key }) =>
      method === "GET" && pattern.test(key) && bucket.objects.has(key)
        ? new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        : undefined,
    );
  const coldness = async (f: Fixture) => ({
    state: (await f.note()).coldState,
    version: (await f.versions()).every((v) => v.contentObjectKey !== undefined),
    original: (await f.artifact()).objectKey !== undefined,
  });

  it("a version whose read-back differs is not attached", async () => {
    const f = await setup();
    enable();
    damagedReadBack(/\/content-/);
    await f.sweep(13);
    expect(await coldness(f)).toEqual({ state: undefined, version: false, original: false });
  });

  it("an original whose read-back differs is not attached", async () => {
    const f = await setup();
    enable();
    damagedReadBack(/\/original-/);
    await f.sweep(13);
    expect(await coldness(f)).toEqual({ state: "moving", version: true, original: false });
  });

  it.each([
    ["size", (a: { size: number; sha256: string }) => ({ size: a.size + 1 })],
    ["hash", () => ({ sha256: "0".repeat(64) })],
  ])("an original whose hot file differs from its %s is not written", async (_, change) => {
    const f = await setup();
    const artifact = await f.artifact();
    await f.t.run((ctx) => ctx.db.patch("documentArtifacts", artifact._id, change(artifact)));
    enable();
    await f.sweep(13);
    expect(await coldness(f)).toEqual({ state: "moving", version: true, original: false });
    expect(bucket.calls.some((call) => call.startsWith("PUT") && call.includes("/original-"))).toBe(
      false,
    );
  });

  it("a version whose hot blob does not decode is not written", async () => {
    const f = await setup();
    await f.t.run(async (ctx) => {
      const damaged = await ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])]));
      await ctx.db.patch("documentVersions", f.doc.publishedVersionId!, {
        contentStorageId: damaged,
      });
    });
    enable();
    await f.sweep(13);
    expect(await coldness(f)).toEqual({ state: undefined, version: false, original: false });
    expect(bucket.calls.some((call) => call.startsWith("PUT") && call.includes("/content-"))).toBe(
      false,
    );
  });

  it("an original whose lock year is withdrawn during the slice is not attached", async () => {
    const f = await setup();
    await production(f);
    enable();
    bucket.stepInto(({ method, key }) => {
      if (method === "PUT" && key.includes("/original-"))
        vi.stubEnv("FNFE_COLD_LOCKED_THROUGH", "");
    });
    await f.sweep(13);
    expect(await coldness(f)).toEqual({ state: "moving", version: true, original: false });
  });

  it("the hot files of a slice leave only after the grace", async () => {
    const f = await setup();
    enable();
    const { claim, items } = await claimedSlice(f);
    expect(await f.t.mutation(internal.coldTier.attachMany, { ...claim, items })).toBe(
      items.length,
    );
    const hotFiles = () =>
      f.t.run(async (ctx) => {
        let left = 0;
        for (const item of items) if (await ctx.db.system.get("_storage", item.storageId)) left++;
        return left;
      });
    vi.advanceTimersByTime(HOT_GRACE - 60_000);
    await f.t.finishInProgressScheduledFunctions();
    expect(await hotFiles()).toBe(items.length);
    vi.advanceTimersByTime(120_000);
    await f.t.finishInProgressScheduledFunctions();
    expect(await hotFiles()).toBe(0);
  });

  it("a refused object stops the slice: nothing after it is attached", async () => {
    const f = await setup();
    enable();
    const { claim, items } = await claimedSlice(f);
    const [version, original] = items;
    expect(version!.kind).toBe("version");
    const wrongKey = version!.objectKey.replace(
      /content-[a-f0-9]{64}/,
      `content-${"0".repeat(64)}`,
    );
    expect(
      await f.t.mutation(internal.coldTier.attachMany, {
        ...claim,
        items: [{ ...version!, objectKey: wrongKey }, original!],
      }),
    ).toBe(0);
    expect(await coldness(f)).toMatchObject({ version: false, original: false });
  });

  it("an object counts as already attached only with the same key, hash and size", async () => {
    const f = await setup();
    enable();
    const { claim, items } = await claimedSlice(f);
    expect(await f.t.mutation(internal.coldTier.attachMany, { ...claim, items })).toBe(
      items.length,
    );
    const [version] = items;
    for (const other of [
      { ...version!, objectSha256: "f".repeat(64) },
      { ...version!, objectSize: version!.objectSize + 1 },
    ])
      expect(await f.t.mutation(internal.coldTier.attachMany, { ...claim, items: [other] })).toBe(
        0,
      );
    const row = (await f.versions()).find((v) => v._id === version!.versionId)!;
    expect(row).toMatchObject({
      contentObjectSha256: version!.objectSha256,
      contentObjectSize: version!.objectSize,
    });
  });

  /** Puts other bytes under the first version key the passage reads, before it reads it. */
  const foreignObject = new Uint8Array([9, 9, 9]);
  const occupyVersionKey = () => {
    let occupied: string | null = null;
    bucket.stepInto(({ method, key }) => {
      if (occupied === null && method === "GET" && key.includes("/content-")) {
        occupied = key;
        bucket.objects.set(key, foreignObject);
      }
    });
    return () => occupied;
  };

  it("a different object already at the key is overwritten on Sandbox, and the passage completes", async () => {
    const f = await setup();
    enable();
    const occupied = occupyVersionKey();
    await f.sweep(13);
    expect(await coldness(f)).toEqual({ state: "cold", version: true, original: true });
    expect(bucket.objects.get(occupied()!)).not.toEqual(foreignObject);
    expect(await objectsMatch(f)).toBe(true);
  });

  it("a different object already at a Production key is never overwritten, and the note does not attach it", async () => {
    const f = await setup();
    await production(f);
    enable();
    const occupied = occupyVersionKey();
    await f.sweep(13);
    expect(await coldness(f)).toEqual({ state: undefined, version: false, original: false });
    expect(bucket.objects.get(occupied()!)).toEqual(foreignObject);
    expect(bucket.calls).toContain(`PUT ${occupied()}`);
  });

  /** An ADR 0009 run of the note's organization, in `state`. */
  const archiveRun = (f: Fixture, state: "hot" | "frozen") =>
    f.t.run((ctx) =>
      ctx.db.insert("coldArchiveRuns", {
        organizationId: f.doc.organizationId,
        key: `synthetic-${state}`,
        version: 1,
        state,
        reason: "free_inactive",
        noticeAt: 0,
        eligibleAt: 0,
        retainUntil: Date.now() + 86_400_000,
        createdAt: 0,
        updatedAt: 0,
        phase: 0,
        cursor: null,
        rows: 0,
        files: 0,
        bytes: 0,
        digest: "",
      }),
    );

  it.each([
    ["an archive run", (f: Fixture) => archiveRun(f, "frozen")],
    [
      "a legal hold",
      (f: Fixture) =>
        f.t.run((ctx) =>
          ctx.db.insert("retentionHolds", {
            organizationId: f.doc.organizationId,
            reference: "processo-sintetico",
            reviewAt: Date.UTC(2100, 0, 1),
            createdAt: Date.now(),
          }),
        ),
    ],
  ])("a slice attaches nothing once %s blocks the organization", async (_, block) => {
    const f = await setup();
    enable();
    const { claim, items } = await claimedSlice(f);
    await block(f);
    expect(await f.t.mutation(internal.coldTier.attachMany, { ...claim, items })).toBe(0);
    expect(await coldness(f)).toMatchObject({ version: false, original: false });
  });

  it.each(["version", "original"] as const)(
    "a rehydration slice attaches no %s without the run's upload intent",
    async (kind) => {
      const f = await setup();
      enable();
      const { claim, items } = await claimedSlice(f);
      const runId = await archiveRun(f, "hot");
      expect(
        await f.t.mutation(internal.coldTier.attachMany, {
          ...claim,
          runId,
          items: items.filter((item) => item.kind === kind),
        }),
      ).toBe(0);
      expect(await coldness(f)).toMatchObject({ version: false, original: false });
    },
  );
});

describe("the bucket's own deadline (#1142)", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  type Method = keyof typeof COLD_DEADLINE_MS;
  const never = <T>() => new Promise<T>(() => {});
  /** The bucket does not answer: the call's deadline passes and the answer never comes. */
  const silent = (method: Method) => {
    vi.advanceTimersByTime(COLD_DEADLINE_MS[method]);
    return never<Response>();
  };
  /** The answer starts, and its body stops halfway. */
  const stalledBody = () => {
    let sent = false;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (sent) {
            vi.advanceTimersByTime(COLD_DEADLINE_MS.GET);
            return never<void>();
          }
          sent = true;
          controller.enqueue(new Uint8Array([0x1f, 0x8b]));
        },
      }),
    );
  };
  /** A body of 1 MiB, far past any row here, and how many of its 1 KiB chunks were read. */
  const oversized = () => {
    const read = { chunks: 0, cancelled: false };
    const response = new Response(
      new ReadableStream(
        {
          pull(controller) {
            if (++read.chunks > 1024) controller.close();
            else controller.enqueue(new Uint8Array(1024));
          },
          cancel() {
            read.cancelled = true;
          },
        },
        { highWaterMark: 0 },
      ),
    );
    return { read, response };
  };
  const uploads = (f: Fixture) => f.t.run((ctx) => ctx.db.query("coldObjectUploads").collect());
  const cold = (f: Fixture) =>
    f.versions().then((rows) => rows.filter((row) => row.contentObjectKey));

  it.each([
    ["does not answer", () => silent("GET")],
    ["stops in the middle of the body", stalledBody],
  ])("a REST read and a download answer 503 when the bucket %s", async (_, answer) => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const aborted: (() => boolean)[] = [];
    bucket.stepInto(({ signal }) => {
      aborted.push(() => signal!.aborted);
      return answer();
    });
    const detail = await f.get(`/v1/documents/${f.doc._id}`);
    expect(detail).toMatchObject({ status: 503, body: { error: { code: "UNAVAILABLE" } } });
    expect((await f.request(await f.originalPath())).status).toBe(503);
    // Each call lets go of its connection.
    expect(aborted.map((call) => call())).toEqual([true, true]);
    // The bucket is back: the same requests read the same note.
    bucket.stepInto(null);
    expect((await f.get(`/v1/documents/${f.doc._id}`)).status).toBe(200);
    const original = await f.request(await f.originalPath());
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(new Uint8Array(XML));
  });

  it("a read stops at the size the row records, and answers 503", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const bodies: ReturnType<typeof oversized>[] = [];
    bucket.stepInto(() => {
      bodies.push(oversized());
      return bodies.at(-1)!.response;
    });
    expect((await f.get(`/v1/documents/${f.doc._id}`)).status).toBe(503);
    expect((await f.request(await f.originalPath())).status).toBe(503);
    const [version] = await cold(f);
    const sizes = [version!.contentObjectSize!, (await f.artifact()).objectSize!];
    expect(bodies.map(({ read }) => read)).toEqual(
      sizes.map((size) => ({ chunks: Math.floor(size / 1024) + 1, cancelled: true })),
    );
  });

  it("a write without an answer keeps the note hot, and the next passage attaches the object stored", async () => {
    const f = await setup();
    enable();
    const hot = (await f.versions()).find((row) => row.publishedAt !== undefined)!;
    // The bucket stores the object, and its answer never arrives.
    bucket.stepInto(({ method, key, n, body }) => {
      if (method !== "PUT" || n !== 1) return;
      bucket.objects.set(key, body!);
      return silent("PUT");
    });
    await f.sweep(13);
    expect((await f.note()).coldState).toBeUndefined();
    expect(await cold(f)).toEqual([]);
    expect(
      await f.t.run((ctx) => ctx.db.system.get("_storage", hot.contentStorageId!)),
    ).not.toBeNull();
    const [stored] = [...bucket.objects.keys()];
    expect((await uploads(f)).map((row) => row.objectKey)).toContain(stored);
    // Hours later, before the object counts as an orphan (`ORPHAN_AFTER`).
    await f.sweep(13.02);
    expect((await f.note()).coldState).toBe("cold");
    expect((await cold(f)).map((row) => row.contentObjectKey)).toContain(stored);
    // Found in place: never written again.
    expect(bucket.calls.filter((call) => call === `PUT ${stored}`)).toHaveLength(1);
    expect((await f.get(`/v1/documents/${f.doc._id}`)).status).toBe(200);
  });

  it("a read-back without an answer attaches nothing", async () => {
    const f = await setup();
    enable();
    // The first GET looks for the object; the second one reads it back.
    bucket.stepInto(({ method, n }) => (method === "GET" && n === 2 ? silent("GET") : undefined));
    await f.sweep(13);
    expect((await f.note()).coldState).toBeUndefined();
    expect(await cold(f)).toEqual([]);
    await f.sweep(14);
    expect((await f.note()).coldState).toBe("cold");
  });

  it("a queued deletion without an answer waits as a refusal, and the round goes on", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const keys = [1, 2].map((n) => `documents/sandbox/org/v${n}/content-${"0".repeat(64)}.gz`);
    await f.t.run(async (ctx) => {
      for (const objectKey of keys) {
        bucket.objects.set(objectKey, new Uint8Array([1]));
        await ctx.db.insert("coldObjectDeletions", {
          organizationId: f.doc.organizationId,
          objectKey,
          // As above: due already for the action that follows.
          requestedAt: Date.now() - 1,
        });
      }
    });
    // The first object goes, and the answer never arrives.
    bucket.stepInto(({ method, key, n }) => {
      if (method !== "DELETE" || n !== 1) return;
      bucket.objects.delete(key);
      return silent("DELETE");
    });
    expect(await f.t.action(internal.coldTierWorker.collect, {})).toBe(1);
    expect(keys.map((key) => bucket.objects.has(key))).toEqual([false, false]);
    const [left, ...others] = await f.t.run((ctx) => ctx.db.query("coldObjectDeletions").collect());
    expect(others).toEqual([]);
    expect(left).toMatchObject({ objectKey: keys[0], refusals: 1 });
    expect(Math.round((left!.requestedAt - Date.now()) / 60_000)).toBe(15);
    // The next try finds nothing under the key, which is a deletion done.
    vi.advanceTimersByTime(left!.requestedAt - Date.now());
    await f.t.finishInProgressScheduledFunctions();
    expect(await f.t.run((ctx) => ctx.db.query("coldObjectDeletions").collect())).toEqual([]);
  });

  it("a projection the bucket interrupts starts over, and never publishes a false conflict", async () => {
    const f = await setup();
    enable();
    await f.sweep(13);
    const situation = (await f.note()).fiscalSituation!;
    // Another interpretation of the same original: only the original says which one stands.
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db
        .query("documentFiscalEvidence")
        .withIndex("by_documentId_ruleVersion", (q) => q.eq("documentId", f.doc._id))
        .first())!;
      const version = (await ctx.db.get("documentVersions", row.versionId))!;
      const content = bucket.objects.get(version.contentObjectKey!)!;
      const { snapshot } = JSON.parse(Buffer.from(gunzip(content)).toString()) as {
        snapshot: string;
      };
      await ctx.db.insert("documentFiscalEvidence", { ...row, snapshot, fingerprint: "outra" });
      await requestProjection(ctx, f.doc._id);
    });
    const reads: string[] = [];
    bucket.stepInto(({ key }) => {
      if (!key.includes("/original-")) return;
      reads.push(key);
      return silent("GET");
    });
    /** Steps and their checks (`recover`, 5 minutes later). */
    const run = async (minutes: number) => {
      for (let n = 0; n < minutes; n++) {
        vi.advanceTimersByTime(60_000);
        await f.t.finishInProgressScheduledFunctions();
      }
    };
    await run(1);
    expect(reads).toHaveLength(1);
    expect(await f.note()).toMatchObject({
      projectionState: "pending",
      fiscalSituation: situation,
    });
    await run(12);
    // Started over once; the second silence leaves it unavailable, with the situation it had.
    expect(reads).toHaveLength(2);
    expect(await f.note()).toMatchObject({
      projectionState: "unavailable",
      fiscalSituation: situation,
    });
  });

  it.each([
    ["without an answer", () => silent("DELETE")],
    ["answered with a 5xx", () => new Response(null, { status: 503 })],
  ])("an orphan's deletion %s keeps the key fenced until one is settled", async (_, answer) => {
    const f = await setup();
    enable();
    // A passage that wrote the object and lost its claim leaves its intent behind.
    await f.sweep(13);
    const [version] = await cold(f);
    const objectKey = `${version!.contentObjectKey!.replace(/content-.*/, "")}content-${"0".repeat(64)}.gz`;
    bucket.objects.set(objectKey, new Uint8Array([1]));
    const claimedAt = Date.now();
    await f.t.run(async (ctx) => {
      await ctx.db.insert("coldObjectUploads", {
        organizationId: f.doc.organizationId,
        objectKey,
        retryAt: Date.now() - 1,
      });
      await ctx.db.patch("fiscalDocuments", f.doc._id, {
        coldState: "moving",
        coldClaimedAt: claimedAt,
      });
    });
    const intend = () =>
      f.t.mutation(internal.coldTier.intendMany, {
        documentId: f.doc._id,
        claimedAt,
        objectKeys: [objectKey],
      });
    const collect = () => f.t.action(internal.coldTierWorker.collect, {});
    bucket.stepInto(({ method }) => (method === "DELETE" ? answer() : undefined));
    expect(await collect()).toBe(0);
    // The deletion may still land: a passage must not write the key under it.
    expect(await intend()).toBe(false);
    bucket.stepInto(null);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(await collect()).toBe(1);
    expect(bucket.objects.has(objectKey)).toBe(false);
    expect(await intend()).toBe(true);
  });
});

describe("one collection at a time per orphan (#1200)", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const MINUTE = 60_000;
  /** Past the time a collection holds the orphans it took. */
  const HELD = 31 * MINUTE;
  const collect = (f: Fixture) => f.t.action(internal.coldTierWorker.collect, {});
  const deletes = () => bucket.calls.filter((call) => call.startsWith("DELETE")).length;
  /**
   * A hot note whose passage wrote its content and never attached it: the object is an orphan due,
   * under the very key the next passage takes. `row` adds fields to its intent.
   */
  async function orphaned(row: { collecting?: boolean } = {}) {
    const f = await setup();
    enable();
    vi.setSystemTime(f.doc.createdAt + 13 * MONTH);
    const claimedAt = Date.now();
    const claim = { documentId: f.doc._id, claimedAt };
    const held = (coldState: "moving" | undefined) =>
      f.t.run((ctx) =>
        ctx.db.patch("fiscalDocuments", f.doc._id, {
          coldState,
          coldClaimedAt: coldState && claimedAt,
        }),
      );
    await held("moving");
    const plan = await f.t.query(internal.coldTier.movePlan, claim);
    if (plan.state !== "ready") throw new Error(plan.reason);
    await held(undefined);
    const { objectKey } = plan.versions[0]!;
    bucket.objects.set(objectKey, new Uint8Array([1]));
    await f.t.run((ctx) =>
      ctx.db.insert("coldObjectUploads", {
        organizationId: f.doc.organizationId,
        objectKey,
        retryAt: Date.now() - 1,
        ...row,
      }),
    );
    const intent = () => f.t.run((ctx) => ctx.db.query("coldObjectUploads").first());
    return { f, objectKey, intent };
  }

  it("a second collection's deletion, landing late, never reaches the object written again", async () => {
    const { f, objectKey } = await orphaned();
    let land: (() => void) | null = null;
    let asked = () => {};
    let second: Promise<number> | undefined;
    bucket.stepInto(async ({ method, key, n }) => {
      if (method !== "DELETE") return;
      expect(key).toBe(objectKey);
      if (n === 1) {
        // The first deletion is on its way when another collection starts and asks for its own.
        vi.advanceTimersByTime(1000);
        await new Promise<void>((resolve) => {
          asked = resolve;
          second = collect(f).finally(resolve);
        });
        return;
      }
      land = () => bucket.objects.delete(key);
      asked();
      return new Promise<Response>(() => {});
    });
    expect(await collect(f)).toBe(1);
    expect(bucket.objects.has(objectKey)).toBe(false);
    // The next passage writes the same key again and attaches it.
    await f.sweep(13);
    expect((await f.note()).coldState).toBe("cold");
    expect((await f.versions()).map((row) => row.contentObjectKey)).toContain(objectKey);
    // The second collection's deletion lands only now.
    (land as (() => void) | null)?.();
    await second;
    expect(bucket.objects.has(objectKey)).toBe(true);
    expect((await f.get(`/v1/documents/${f.doc._id}`)).status).toBe(200);
  });

  it("an orphan whose collection died is taken again, and the dead one's answer settles nothing", async () => {
    const { f, objectKey, intent } = await orphaned();
    // A collection takes the orphan and dies before any outcome.
    const [taken, ...others] = await f.t.mutation(internal.coldTier.orphans, {});
    expect(others).toEqual([]);
    expect(taken).toMatchObject({ objectKey });
    vi.advanceTimersByTime(15 * MINUTE);
    expect(await collect(f)).toBe(0);
    expect(deletes()).toBe(0);
    vi.advanceTimersByTime(HELD - 15 * MINUTE);
    const late = { id: taken!.id, collectingUntil: taken!.collectingUntil };
    const during: unknown[] = [];
    bucket.stepInto(async ({ method }) => {
      if (method !== "DELETE") return;
      for (const deleted of [true, false]) {
        await f.t.mutation(internal.coldTier.orphanDone, { ...late, deleted });
        during.push((await intent())?.collecting);
      }
    });
    expect(await collect(f)).toBe(1);
    // The key stayed fenced while the second deletion was on its way.
    expect(during).toEqual([true, true]);
    expect(await intent()).toBeNull();
    expect(bucket.objects.has(objectKey)).toBe(false);
  });

  it("an orphan left in collection by the previous code waits before it is taken", async () => {
    const { f, objectKey, intent } = await orphaned({ collecting: true });
    expect(await collect(f)).toBe(0);
    expect(deletes()).toBe(0);
    expect((await intent())?.collecting).toBe(true);
    vi.advanceTimersByTime(HELD);
    expect(await collect(f)).toBe(1);
    expect(bucket.objects.has(objectKey)).toBe(false);
    expect(await intent()).toBeNull();
  });
});

describe("cold tier helpers", () => {
  it("signs as the backup's SigV4 does", async () => {
    const now = new Date(Date.UTC(2026, 10, 2, 12));
    const payload = createHash("sha256").update("conteudo").digest("hex");
    const config = {
      endpoint: ENDPOINT,
      bucket: BUCKET,
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
    };
    const key = "documents/org/version/content-abc.gz";
    const ours = await signColdRequest(
      config,
      "PUT",
      key,
      payload,
      { "content-type": "application/octet-stream" },
      now,
    );
    const theirs = signRequest({
      method: "PUT",
      url: `${ENDPOINT}/${BUCKET}/${key}`,
      headers: { "content-type": "application/octet-stream" },
      payloadHash: payload,
      credentials: { accessKeyId: "test-key", secretAccessKey: "test-secret" },
      region: "auto",
      now,
    }) as Record<string, string>;
    expect(ours.headers.authorization).toBe(theirs.authorization);
  });

  it("counts calendar months in UTC, capping the day at the month's end", () => {
    expect(new Date(monthsBefore(Date.UTC(2026, 4, 31, 10), 3)).toISOString()).toBe(
      "2026-02-28T10:00:00.000Z",
    );
    expect(new Date(monthsBefore(Date.UTC(2027, 0, 15), 12)).toISOString()).toBe(
      "2026-01-15T00:00:00.000Z",
    );
  });
});
