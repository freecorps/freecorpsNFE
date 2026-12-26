import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { platformTest } from "../../tests/helpers/platform";
import { ARCHIVE_DAY, assertOrganizationHot } from "./lib/coldArchiveCore";
import { archivedIdEntry } from "./lib/coldArchiveIdMap";
import {
  MAP_SIDE_LIMIT,
  ORPHAN_SCAN_PAGE,
  ORPHAN_SCAN_TIES,
  UPLOAD_PENDING_LIMIT,
  UPLOAD_REJECTED_LIMIT,
  orphanScanStep,
} from "./lib/coldArchiveRehydration";
import { collectOrphans } from "../../scripts/lib/cold-archive.mjs";
import {
  type Source,
  type T,
  adapter,
  XML_A,
  openOrganization,
  archive,
  uploader,
  rehydrateWith,
  run,
  newIdOf,
  count,
  snapshot,
} from "../../tests/helpers/coldArchiveRehydration";

/**
 * Rehydration's bookkeeping: receipts and registry calls, orphan collection and the orphan
 * scan's window, the canonical check and plan admission.
 * Setup as in coldArchiveRehydration.test.ts: `Date` and `setTimeout` are faked, and the
 * executor's streams run on the real event loop.
 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(Date.UTC(2026, 9, 30, 12));
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5198",
    CONVEX_SITE_URL: "http://127.0.0.1:3253",
    BETTER_AUTH_SECRET: "synthetic-cold-rehydration",
    FNFE_COLD_ARCHIVE: "enabled",
  }))
    vi.stubEnv(key, value);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("rewrites every receipt and registry call of an operation, and stops above the bound", async () => {
  const t = platformTest();
  const org = await openOrganization(t);
  const extra = (count: number, operationId: Id<"operations">) =>
    t.run(async (ctx) => {
      const ids: { receipts: Id<"operationReceipts">[]; calls: Id<"registryCalls">[] } = {
        receipts: [],
        calls: [],
      };
      for (let i = 0; i < count; i++) {
        ids.receipts.push(
          await ctx.db.insert("operationReceipts", {
            operationId,
            organizationId: org.organizationId,
            projectId: org.projectId,
            kind: i % 2 ? "usage" : "result",
            createdAt: Date.now(),
          }),
        );
        ids.calls.push(
          await ctx.db.insert("registryCalls", {
            operationId,
            organizationId: org.organizationId,
            provider: "opencnpj",
            startedAt: Date.now(),
            state: "responded",
            costMinor: 0,
          }),
        );
      }
      return ids;
    });
  // More than the 10 the first version read: every one points to the new operation.
  const ids = await extra(12, org.operationId);
  const archived = await archive(t, org);
  await rehydrateWith(t, org, archived);
  const operationId = await newIdOf(t, org, org.operationId);
  const rows = await t.run(async (ctx) => [
    ...(await Promise.all(ids.receipts.map((id) => ctx.db.get("operationReceipts", id)))),
    ...(await Promise.all(ids.calls.map((id) => ctx.db.get("registryCalls", id)))),
  ]);
  expect(rows).toHaveLength(24);
  expect(rows.every((row) => row?.operationId === operationId)).toBe(true);
  // Past the bound, the rehydration stops instead of leaving rows with the previous ID.
  const other = await openOrganization(t);
  await extra(MAP_SIDE_LIMIT + 1, other.operationId);
  const stopped = await archive(t, other);
  await expect(rehydrateWith(t, other, stopped)).rejects.toThrow("ARCHIVE_REFERENCE_SCAN_LIMIT");
  expect((await run(t, other))?.state).toBe("restoring");
});

it("collects the orphan of an upload interrupted before its intent was completed", async () => {
  const t = platformTest();
  const org = await openOrganization(t);
  const other = await openOrganization(t);
  const archived = await archive(t, org);
  // The first upload stores the blob and dies before `recordUpload`: an orphan.
  const store = uploader(t);
  let uploads = 0;
  const crashing = async (args: { path: string }) => {
    const id = await store(args);
    if (++uploads === 1) throw new Error("synthetic crash after the upload");
    return id;
  };
  await expect(rehydrateWith(t, org, archived, { upload: crashing })).rejects.toThrow(
    "synthetic crash",
  );
  const orphan = await t.run(
    async (ctx) => (await ctx.db.system.query("_storage").order("desc").first())!,
  );
  // Inside the window, the same bytes held by another organization's row, and the same bytes
  // created outside any attempt: neither is touched.
  const sibling = await t.run(async (ctx) => {
    const id = await ctx.storage.store(new Blob([XML_A], { type: "application/xml" }));
    await ctx.db.insert("documentArtifacts", {
      organizationId: other.organizationId,
      companyId: other.companyId,
      projectId: other.projectId,
      environment: "production",
      storageId: id,
      sha256: "synthetic",
      size: XML_A.length,
      source: "imported-xml",
      importedAt: Date.now(),
    });
    return id;
  });
  // `_storage` is global: other uploads in the same window fill more than one page of the
  // collection, and a second orphan with the original's bytes sits after them.
  const fillers = await t.run(async (ctx) => {
    const ids = [];
    for (let i = 0; i < ORPHAN_SCAN_PAGE + 44; i++)
      ids.push(await ctx.storage.store(new Blob([`<outro>${i}</outro>`])));
    return ids;
  });
  const lateOrphan = await t.run((ctx) =>
    ctx.storage.store(new Blob([XML_A], { type: "application/xml" })),
  );
  const result = await rehydrateWith(t, org, archived, { upload: crashing });
  // Too recent to judge: another flow could still be about to record a blob like it.
  expect(result).toMatchObject({ orphansDeleted: 0, orphansPending: 1 });
  expect(await t.run((ctx) => ctx.db.system.get("_storage", orphan._id))).not.toBeNull();
  const intents = await t.run((ctx) => ctx.db.query("coldArchiveUploads").collect());
  expect(intents.filter((intent) => intent.attempt === 2)).toHaveLength(1);
  vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
  const late = await t.run(async (ctx) => {
    const id = await ctx.storage.store(new Blob([XML_A], { type: "application/xml" }));
    return id;
  });
  let calls = 0;
  const counting: Source = {
    query: archived.source.query,
    mutation: (path, args) => {
      if (path === "coldArchiveRehydration:collectUploadOrphans") calls++;
      return archived.source.mutation(path, args);
    },
  };
  expect(await collectOrphans({ source: counting, runId: org.runId })).toEqual({
    orphansDeleted: 2,
    orphansPending: 0,
  });
  // The only attempt left took two calls, one page of its window each; nothing was refused for
  // the window's size.
  expect(calls).toBe(2);
  for (const id of [orphan._id, lateOrphan])
    expect(await t.run((ctx) => ctx.db.system.get("_storage", id))).toBeNull();
  for (const id of [...fillers, sibling, late, await newIdOf(t, org, org.storageId)])
    expect(
      await t.run((ctx) => ctx.db.system.get("_storage", id as Id<"_storage">)),
    ).not.toBeNull();
  // Collecting again changes nothing.
  expect(await collectOrphans({ source: archived.source, runId: org.runId })).toEqual({
    orphansDeleted: 0,
    orphansPending: 0,
  });
});

/** `XML_A`, the first original sent, as a broken path delivers it: one property differs each time. */
const DIVERGENT = {
  hash: new Blob([XML_A.replace("A", "B")], { type: "application/xml" }),
  size: new Blob([XML_A.slice(0, -1)], { type: "application/xml" }),
  contentType: new Blob([XML_A], { type: "text/plain" }),
};
/**
 * Rehydration of one organization whose upload can be cut before or after the file is stored, or
 * arrive with other bytes.
 */
async function interruptible() {
  const t = platformTest();
  const org = await openOrganization(t);
  const before = count(await snapshot(t, org));
  const archived = await archive(t, org);
  const store = uploader(t);
  const control = {
    cut: null as null | "before" | "after",
    diverge: null as null | keyof typeof DIVERGENT,
    sent: 0,
  };
  const upload = async (args: { path: string; contentType?: string }) => {
    control.sent++;
    if (control.cut === "before") throw new Error("synthetic interruption");
    const id = control.diverge
      ? await t.run((ctx) => ctx.storage.store(DIVERGENT[control.diverge!]))
      : await store(args);
    if (control.cut === "after") throw new Error("synthetic interruption");
    return id;
  };
  const blobs = () =>
    t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length);
  /** Back to hot with every row and original once, and admissions open again. */
  const settled = async () => {
    expect((await run(t, org))?.state).toBe("hot");
    await t.run((ctx) => assertOrganizationHot(ctx, org.organizationId));
    expect(count(await snapshot(t, org))).toEqual(before);
    const intents = await t.run((ctx) => ctx.db.query("coldArchiveUploads").collect());
    expect(intents.filter((intent) => intent.storageId)).toHaveLength(archived.manifest.files);
    const text = await t.run(async (ctx) => {
      const id = await archivedIdEntry(ctx, org.organizationId, String(org.storageId));
      return (await ctx.storage.get(id!.newId as Id<"_storage">))!.text();
    });
    expect(text).toBe(XML_A);
  };
  return {
    t,
    org,
    archived,
    control,
    blobs,
    settled,
    upload,
    rehydrate: () => rehydrateWith(t, org, archived, { upload }),
  };
}

it.each([
  { cut: "before" as const, orphans: 0 },
  { cut: "after" as const, orphans: 10 },
])(
  "ends the rehydration after ten uploads of the same original cut $cut the file is stored (#1439)",
  async ({ cut, orphans }) => {
    const f = await interruptible();
    f.control.cut = cut;
    for (let i = 1; i <= 10; i++) {
      await expect(f.rehydrate()).rejects.toThrow("synthetic interruption");
      // One upload per execution: a send that keeps failing stops it at once.
      expect(f.control.sent).toBe(i);
    }
    await expect(
      f.t.run((ctx) => assertOrganizationHot(ctx, f.org.organizationId)),
    ).rejects.toThrow("ORGANIZATION_ARCHIVED");
    const stuck = await f.blobs();
    f.control.cut = null;
    expect(await f.rehydrate()).toMatchObject({ orphansDeleted: 0, orphansPending: 10 });
    await f.settled();
    expect(await f.blobs()).toBe(stuck + f.archived.manifest.files);
    // Once old enough, only the orphans leave; the originals in use stay.
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
    expect(await collectOrphans({ source: f.archived.source, runId: f.org.runId })).toEqual({
      orphansDeleted: orphans,
      orphansPending: 0,
    });
    expect(await f.blobs()).toBe(stuck - orphans + f.archived.manifest.files);
    await f.settled();
  },
);

it("two executions resuming at once after ten interrupted uploads bring each original back once (#1439)", async () => {
  const f = await interruptible();
  f.control.cut = "after";
  for (let i = 0; i < 10; i++) await expect(f.rehydrate()).rejects.toThrow("synthetic");
  const stuck = await f.blobs();
  f.control.cut = null;
  // One may lose the fence to the other; what matters is that the rehydration ends, once.
  const ended = await Promise.allSettled([f.rehydrate(), f.rehydrate()]);
  expect(ended.map((result) => result.status)).toContain("fulfilled");
  await f.settled();
  // The loser may leave an orphan too; the collection takes them all and only them.
  vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
  await collectOrphans({ source: f.archived.source, runId: f.org.runId });
  expect(await f.blobs()).toBe(stuck - 10 + f.archived.manifest.files);
  await f.settled();
});

it("stops sending an original while too many uploads may hide an orphan, and frees itself (#1439)", async () => {
  const f = await interruptible();
  f.control.cut = "after";
  const minute = 60_000;
  const first = Date.now();
  const empty = await f.blobs();
  // A script repeating the command every minute, with the upload always failing.
  for (let i = 0; i < UPLOAD_PENDING_LIMIT; i++) {
    vi.setSystemTime(first + i * minute);
    await expect(f.rehydrate()).rejects.toThrow("synthetic interruption");
  }
  const refused = () => f.rehydrate().catch((error: { data?: unknown }) => error.data);
  vi.setSystemTime(first + UPLOAD_PENDING_LIMIT * minute);
  const refusal = (await refused()) as { code: string; retryAt: number };
  expect(refusal.code).toBe("ARCHIVE_UPLOAD_ATTEMPTS");
  // The first attempt's window (70 minutes) and the grace (one hour) after it.
  // The frozen clock moves a millisecond per call (`tick`), so the instant is not exact.
  const { retryAt } = refusal;
  expect(retryAt).toBeGreaterThanOrEqual(first + 130 * minute);
  expect(retryAt).toBeLessThan(first + 130 * minute + 1_000);
  vi.setSystemTime(retryAt - minute / 2);
  expect(await refused()).toEqual(refusal);
  expect(f.control.sent).toBe(UPLOAD_PENDING_LIMIT);
  expect(await f.blobs()).toBe(empty + UPLOAD_PENDING_LIMIT);
  // One place freed, one upload: the orphans never pass the limit.
  vi.setSystemTime(retryAt);
  await expect(f.rehydrate()).rejects.toThrow("synthetic interruption");
  expect(await refused()).toMatchObject({ code: "ARCHIVE_UPLOAD_ATTEMPTS" });
  expect(f.control.sent).toBe(UPLOAD_PENDING_LIMIT + 1);
  // The first window reaches the other orphans too, all older than the grace: only the new one left.
  expect(await f.blobs()).toBe(empty + 1);
  // With the upload back, the next place freed ends the rehydration.
  vi.setSystemTime(retryAt + minute);
  f.control.cut = null;
  await f.rehydrate();
  await f.settled();
  vi.setSystemTime(Date.now() + 3 * 60 * minute);
  await collectOrphans({ source: f.archived.source, runId: f.org.runId });
  expect(await f.blobs()).toBe(empty + f.archived.manifest.files);
  await f.settled();
});

const attemptsOf = (t: T, previousId: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("coldArchiveUploads").collect()).filter(
      (intent) => intent.previousId === previousId,
    ),
  );

it.each(["hash", "size", "contentType"] as const)(
  "stops at an original that arrives with another %s, and the next execution ends (#1447)",
  async (diverge) => {
    const f = await interruptible();
    const empty = await f.blobs();
    f.control.diverge = diverge;
    await expect(f.rehydrate()).rejects.toThrow("ARCHIVE_UPLOAD_MISMATCH");
    // One upload, already gone, and never the original in use: nothing maps to it.
    expect(f.control.sent).toBe(1);
    expect(await f.blobs()).toBe(empty);
    const [{ previousId, ...rejected }] = (await f.t.run((ctx) =>
      ctx.db.query("coldArchiveUploads").collect(),
    )) as [Doc<"coldArchiveUploads">];
    expect(rejected).toMatchObject({ attempt: 1, rejected: true });
    expect(rejected).not.toHaveProperty("storageId");
    expect(
      await f.t.run((ctx) => archivedIdEntry(ctx, f.org.organizationId, previousId)),
    ).toBeNull();
    await expect(
      f.t.run((ctx) => assertOrganizationHot(ctx, f.org.organizationId)),
    ).rejects.toThrow("ORGANIZATION_ARCHIVED");
    f.control.diverge = null;
    expect(await f.rehydrate()).toMatchObject({ orphansDeleted: 0, orphansPending: 0 });
    await f.settled();
    expect(await f.blobs()).toBe(empty + f.archived.manifest.files);
    // What diverged stays recorded beside the attempt that ended.
    expect(await attemptsOf(f.t, previousId)).toMatchObject([
      { attempt: 1, rejected: true },
      { attempt: 2, storageId: expect.any(String) },
    ]);
  },
);

it("resumes a run stopped long ago by a rejected upload, as the previous version left it (#1447)", async () => {
  const f = await interruptible();
  f.control.cut = "before";
  await expect(f.rehydrate()).rejects.toThrow("synthetic interruption");
  await f.t.run(async (ctx) => {
    const intent = (await ctx.db.query("coldArchiveUploads").first())!;
    await ctx.db.patch("coldArchiveUploads", intent._id, {
      rejected: true,
      collectedAt: Date.now(),
    });
  });
  vi.setSystemTime(Date.now() + 30 * ARCHIVE_DAY);
  f.control.cut = null;
  await f.rehydrate();
  await f.settled();
});

it("makes an original that keeps diverging wait, at any pace, and never leaves it stuck (#1447)", async () => {
  const f = await interruptible();
  const minute = 60_000;
  const first = Date.now();
  const empty = await f.blobs();
  f.control.diverge = "hash";
  const stopped = () => f.rehydrate().catch((error: { refusal?: unknown }) => error.refusal);
  // Hours apart: the pace of the operator does not hide that the cause stays.
  for (let i = 1; i < UPLOAD_REJECTED_LIMIT; i++) {
    expect(await stopped()).toEqual({ code: "ARCHIVE_UPLOAD_MISMATCH" });
    expect(f.control.sent).toBe(i);
    vi.setSystemTime(first + i * 120 * minute);
  }
  // The last one allowed already says from when to try again.
  const last = Date.now();
  const told = await stopped();
  const refused = () => f.rehydrate().catch((error: { data?: unknown }) => error.data);
  const refusal = (await refused()) as { code: string; retryAt: number };
  expect(refusal.code).toBe("ARCHIVE_UPLOAD_MISMATCH");
  expect(told).toEqual(refusal);
  // An hour after it; the frozen clock moves a millisecond per call (`tick`).
  expect(refusal.retryAt).toBeGreaterThanOrEqual(last + 60 * minute);
  expect(refusal.retryAt).toBeLessThan(last + 60 * minute + 1_000);
  vi.setSystemTime(refusal.retryAt - minute / 2);
  expect(await refused()).toEqual(refusal);
  expect(f.control.sent).toBe(UPLOAD_REJECTED_LIMIT);
  // From `retryAt` on, one more; still diverging, it stops and waits again.
  vi.setSystemTime(refusal.retryAt);
  const again = (await stopped()) as { retryAt: number };
  expect(again.retryAt).toBeGreaterThanOrEqual(refusal.retryAt + 60 * minute);
  expect(await refused()).toEqual({ code: "ARCHIVE_UPLOAD_MISMATCH", retryAt: again.retryAt });
  expect(f.control.sent).toBe(UPLOAD_REJECTED_LIMIT + 1);
  expect(await f.blobs()).toBe(empty);
  vi.setSystemTime(again.retryAt);
  f.control.diverge = null;
  await f.rehydrate();
  await f.settled();
  expect(await f.blobs()).toBe(empty + f.archived.manifest.files);
});

it("still refuses a package that does not match its manifest before sending, after a divergence (#1447)", async () => {
  const f = await interruptible();
  f.control.diverge = "hash";
  await expect(f.rehydrate()).rejects.toThrow("ARCHIVE_UPLOAD_MISMATCH");
  f.control.diverge = null;
  const { objects } = f.archived.store;
  const key = f.archived.manifest.objectKey;
  const sealed = objects.get(key)!;
  const broken = Buffer.from(sealed);
  broken[broken.length >> 1]! ^= 1;
  objects.set(key, broken);
  await expect(f.rehydrate()).rejects.toThrow("Cifra corrompida");
  expect(f.control.sent).toBe(1);
  expect((await run(f.t, f.org))?.state).toBe("restoring");
  objects.set(key, sealed);
  await f.rehydrate();
  await f.settled();
});

it.each([
  { other: "cut after its upload", ends: false },
  { other: "that ends the rehydration", ends: true },
])(
  "deletes the divergent upload of an execution overtaken by another $other (#1447)",
  async ({ ends }) => {
    const f = await interruptible();
    const empty = await f.blobs();
    // The first execution's file arrives different, and the other one runs before it is recorded.
    let overtaken = false;
    const slow = async (args: { path: string; contentType?: string }) => {
      expect(overtaken).toBe(false);
      overtaken = true;
      f.control.diverge = "hash";
      const id = await f.upload(args);
      f.control.diverge = null;
      f.control.cut = ends ? null : "after";
      if (ends) await f.rehydrate();
      else await expect(f.rehydrate()).rejects.toThrow("synthetic interruption");
      return id;
    };
    await expect(rehydrateWith(f.t, f.org, f.archived, { upload: slow })).rejects.toThrow(
      "ARCHIVE_UPLOAD_MISMATCH",
    );
    // Only what the other execution stored is left: its originals, or its own orphan.
    expect(await f.blobs()).toBe(empty + (ends ? f.archived.manifest.files : 1));
    f.control.cut = null;
    if (!ends) await f.rehydrate();
    await f.settled();
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
    await collectOrphans({ source: f.archived.source, runId: f.org.runId });
    expect(await f.blobs()).toBe(empty + f.archived.manifest.files);
    await f.settled();
  },
);

it.each([
  { other: "recorded it and stopped", ends: false },
  { other: "ended the rehydration", ends: true },
])(
  "collects the late upload of an original after another execution $other (#1448)",
  async ({ ends }) => {
    const f = await interruptible();
    const empty = await f.blobs();
    const minute = 60_000;
    let late: Id<"_storage"> | undefined;
    // The first execution sends slowly: its file is stored minutes after the other one's.
    const slow = async (args: { path: string; contentType?: string }) => {
      const other = async (sent: { path: string; contentType?: string }) => {
        if (!ends && f.control.sent === 1) f.control.cut = "before";
        return f.upload(sent);
      };
      const running = rehydrateWith(f.t, f.org, f.archived, { upload: other });
      if (ends) await running;
      else await expect(running).rejects.toThrow("synthetic interruption");
      f.control.cut = null;
      vi.setSystemTime(Date.now() + 10 * minute);
      return (late = await f.upload(args));
    };
    await expect(rehydrateWith(f.t, f.org, f.archived, { upload: slow })).rejects.toThrow(
      ends ? "ARCHIVE_STALE_FENCE" : "ARCHIVE_UPLOAD_FENCE",
    );
    const collect = () => collectOrphans({ source: f.archived.source, runId: f.org.runId });
    // Another flow could still record a blob like it: nothing is judged before the grace.
    expect(await collect()).toMatchObject({ orphansDeleted: 0 });
    vi.setSystemTime(Date.now() + 3 * 60 * minute);
    // The original in use has the same bytes, and before the second pass only its intent and its
    // inventory hold it: the collection takes the late copy alone.
    expect(await collect()).toEqual({ orphansDeleted: 1, orphansPending: 0 });
    expect(await f.t.run((ctx) => ctx.db.system.get("_storage", late!))).toBeNull();
    if (!ends) await f.rehydrate();
    await f.settled();
    expect(await f.blobs()).toBe(empty + f.archived.manifest.files);
  },
);

it("answers the same to a rejection whose response was lost (#1447)", async () => {
  const f = await interruptible();
  f.control.diverge = "hash";
  let lost = 0;
  const source: Source = {
    query: f.archived.source.query,
    mutation: async (path, args) => {
      const result = await f.archived.source.mutation(path, args);
      if (path === "coldArchiveRehydration:recordUpload" && !lost++)
        throw new Error("synthetic lost response");
      return result;
    },
  };
  await expect(rehydrateWith(f.t, f.org, f.archived, { source, upload: f.upload })).rejects.toThrow(
    "ARCHIVE_UPLOAD_MISMATCH",
  );
});

it("counts the uploads that may hide an orphan behind any number of rejected ones (#1447)", async () => {
  const f = await interruptible();
  f.control.cut = "before";
  await expect(f.rehydrate()).rejects.toThrow("synthetic interruption");
  const first = (await f.t.run((ctx) => ctx.db.query("coldArchiveUploads").first()))!;
  const { _id, _creationTime, attempt: _attempt, ...intent } = first;
  await f.t.run(async (ctx) => {
    for (let i = 2; i <= 2 * UPLOAD_PENDING_LIMIT; i++)
      await ctx.db.insert("coldArchiveUploads", {
        ...intent,
        attempt: i,
        ...(i > UPLOAD_PENDING_LIMIT ? { rejected: true, collectedAt: intent.startedAt } : {}),
      });
  });
  vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
  await expect(
    f.t.mutation(internal.coldArchiveRehydration.beginUpload, {
      runId: f.org.runId,
      version: 1,
      metadata: {
        _id: intent.previousId,
        _creationTime: intent.previousCreationTime,
        sha256: intent.sha256,
        size: intent.size,
        contentType: intent.contentType,
      },
    }),
  ).rejects.toThrow("ARCHIVE_UPLOAD_ATTEMPTS");
  // The executor collects them, old enough by now, and goes on.
  f.control.cut = null;
  await f.rehydrate();
  await f.settled();
});

it("stops the canonical check when a rehydrated row differs from the package", async () => {
  const t = platformTest();
  const org = await openOrganization(t);
  const archived = await archive(t, org);
  const source = adapter(t);
  // Something changes a rehydrated row between the second pass and the check.
  const tampering: Source = {
    query: source.query,
    mutation: async (path, args) => {
      if (path === "coldArchiveRehydration:check") {
        const id = await newIdOf(t, org, org.artifactId);
        await t.run((ctx) =>
          ctx.db.patch("documentArtifacts", id as Id<"documentArtifacts">, { size: 999 }),
        );
      }
      return source.mutation(path, args);
    },
  };
  await expect(rehydrateWith(t, org, archived, { source: tampering })).rejects.toThrow(
    "ARCHIVE_CHECK_MISMATCH",
  );
  expect((await run(t, org))?.state).toBe("restoring");
  await expect(t.run((ctx) => assertOrganizationHot(ctx, org.organizationId))).rejects.toThrow(
    "ORGANIZATION_ARCHIVED",
  );
});

it("admits only an active paid plan and a package that fits the plan's capacity", async () => {
  const t = platformTest();
  const org = await openOrganization(t);
  const archived = await archive(t, org);
  const args = { runId: org.runId, version: 1, databaseBytes: 50 * 2 ** 20, fileBytes: 10 };
  await t.run(async (ctx) => {
    await ctx.db.patch("usagePlans", org.planId, {
      catalogTier: "intermediate",
      endsAt: Date.now() - ARCHIVE_DAY,
    });
  });
  await expect(t.mutation(internal.coldArchiveRehydration.begin, args)).rejects.toThrow(
    "PLAN_INACTIVE",
  );
  await t.run(async (ctx) => {
    await ctx.db.patch("usagePlans", org.planId, {
      catalogTier: "free",
      endsAt: null,
      capacity: {
        filesBytes: 128 * 2 ** 20,
        databaseBytes: 32 * 2 ** 20,
        companies: 1,
        members: 2,
        projects: 1,
        downloadsBytes: 1,
        exportsCount: 1,
        exportsBytes: 1,
        restReads: 1,
      },
    });
    await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 1,
      filesBytes: 0,
      databaseBytes: 0,
      freeMonthlyCents: 0,
      allocatedFilesBytes: 0,
      allocatedDatabaseBytes: 0,
      allocatedFreeMonthlyCents: 0,
      admissionsUntil: 0,
      evidence: "synthetic",
      updatedAt: Date.now(),
    });
  });
  const refused = await t
    .mutation(internal.coldArchiveRehydration.begin, args)
    .catch((error: { data?: unknown }) => error.data);
  expect(refused).toMatchObject({
    code: "QUOTA_EXCEEDED",
    metric: "databaseBytes",
    plan: "intermediate",
  });
  expect((await run(t, org))?.state).toBe("archived");
  // A closed organization never reopens.
  await t.run((ctx) =>
    ctx.db.insert("organizationClosures", {
      organizationId: org.organizationId,
      state: "closing",
      requestedAt: Date.now(),
      exportUntil: Date.now() + 30 * ARCHIVE_DAY,
      purgeBy: Date.now() + 37 * ARCHIVE_DAY,
      generation: 1,
    }),
  );
  await expect(
    t.mutation(internal.coldArchiveRehydration.begin, { ...args, databaseBytes: 0 }),
  ).rejects.toThrow("ARCHIVE_CLOSED_NOT_REACTIVATABLE");
  await expect(rehydrateWith(t, org, archived)).rejects.toThrow("ARCHIVE_CLOSED_NOT_REACTIVATABLE");
  expect((await run(t, org))?.state).toBe("archived");
});

it("walks a window whose page ends among blobs of the same instant, without losing or repeating one", () => {
  // `_storage` in index order: three at 10, then five at 20, then one at 30.
  const store = [
    ...["a", "b", "c"].map((id) => ({ _id: id, _creationTime: 10 })),
    ...["d", "e", "f", "g", "h"].map((id) => ({ _id: id, _creationTime: 20 })),
    { _id: "i", _creationTime: 30 },
  ];
  // What the collection reads: from `through` on (gte), `page + seen` blobs.
  const read = (cursor: { through: number; seenAtThrough: string[] } | undefined, page: number) =>
    store
      .filter((blob) => blob._creationTime >= (cursor?.through ?? 0))
      .slice(0, page + (cursor?.seenAtThrough.length ?? 0));
  for (const page of [1, 2, 3, 4, 8, 9, 20]) {
    const judged: string[] = [];
    let cursor: { through: number; seenAtThrough: string[] } | undefined;
    for (let call = 0; ; call++) {
      expect(call, `page ${page}`).toBeLessThan(20);
      const step = orphanScanStep(read(cursor, page), cursor, page);
      judged.push(...step.judge.map((blob) => blob._id));
      if (!step.next) break;
      cursor = step.next;
    }
    expect(judged, `page ${page}`).toEqual(store.map((blob) => blob._id));
  }
  // A page cut inside the run at 20 keeps the instant and the IDs already judged there.
  const first = orphanScanStep(read(undefined, 5), undefined, 5);
  expect(first.next).toEqual({ through: 20, seenAtThrough: ["d", "e"] });
  // More equal instants than the cursor may hold stops instead of looping.
  const ties = Array.from({ length: ORPHAN_SCAN_TIES + 2 }, (_, i) => ({
    _id: `t${i}`,
    _creationTime: 5,
  }));
  expect(() => orphanScanStep(ties, undefined, ORPHAN_SCAN_TIES + 1)).toThrow(
    "ARCHIVE_ORPHAN_SCAN_TIE",
  );
});
