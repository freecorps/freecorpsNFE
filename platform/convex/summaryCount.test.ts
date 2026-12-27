import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { distributionXml } from "../../tests/helpers/distribution";
import { person, stubBuildSha } from "../../tests/helpers/platform";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { fixture, claim, persist } from "../../tests/helpers/captures";
import type { Claim } from "./lib/operationCore";
import { patchFiscal } from "./lib/capacityCore";
import { countedSummary, summaryNamespace, summaryTotal } from "./lib/summaryCount";
import { drainCountQueue, rebuildSummaryCount } from "../../tests/helpers/listingCount";

/**
 * #618: the capture panel's summary count (`documents.summaryCount`) reads the aggregate of
 * `lib/summaryCount.ts`, queued by every writer of `fiscalDocuments` in the same mutation
 * (`lib/countQueue.ts`). These tests hold it, once its queue drained, against the table itself: after the real capture (publication, retry, a second
 * delivery of the same note, the full XML), after the generic writer (emission, transfer), and
 * through the repair of rows written outside the writers.
 */
stubBuildSha("a".repeat(40));
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5198",
    CONVEX_SITE_URL: "http://127.0.0.1:3255",
    BETTER_AUTH_SECRET: "synthetic-capture",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
const companyScope = (f: Fixture) => ({
  organizationId: f.scope.organizationId,
  companyId: f.scope.companyId,
  environment: "sandbox" as const,
});
async function publishAll(f: Fixture, token: Claim) {
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  await runEnvelopes(f);
}
/** Runs the worker of every envelope's operation; a second call is a retry of the same work. */
async function runEnvelopes(f: Fixture) {
  const envelopes = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
  await Promise.all(
    envelopes.flatMap((e) =>
      e.operationId
        ? [f.t.action(internal.operationWorker.run, { operationId: e.operationId, generation: 1 })]
        : [],
    ),
  );
}
/** The aggregate's total against the documents of the table the panel counts. */
async function counts(f: Fixture) {
  await drainCountQueue(f.t);
  return f.t.run(async (ctx) => {
    const scope = companyScope(f);
    const rows = await ctx.db
      .query("fiscalDocuments")
      .withIndex("by_organizationId_and_companyId_and_environment_and_completeness", (q) =>
        q
          .eq("organizationId", scope.organizationId)
          .eq("companyId", scope.companyId)
          .eq("environment", scope.environment),
      )
      .collect();
    return {
      counted: await summaryTotal(ctx, summaryNamespace(scope)),
      table: rows.filter(countedSummary).length,
    };
  });
}
const viewer = (f: Fixture) =>
  person(f.t, f.scope.organizationId, "viewer", { companyId: f.scope.companyId });

it("follows the capture through retries, a second delivery and the full XML (#618)", async () => {
  const f = await fixture();
  const read = async () => {
    await drainCountQueue(f.t);
    return (await viewer(f)).query(api.documents.summaryCount, companyScope(f));
  };
  expect(await read()).toEqual({ count: 0, more: false });
  await f.command("activate");
  const first = await claim(f);
  await persist(
    f,
    first,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }] }),
  );
  await publishAll(f, first);
  expect(await read()).toEqual({ count: 1, more: false });
  expect(await counts(f)).toEqual({ counted: 1, table: 1 });
  // The worker runs again, two at a time: the same document, counted once.
  await runEnvelopes(f);
  expect(await counts(f)).toEqual({ counted: 1, table: 1 });
  // The source delivers the same summary again under another NSU: the deduplication keeps one
  // document, and the count one entry.
  const second = await claim(f);
  await persist(
    f,
    second,
    distributionXml({ last: 2, envelopes: [{ nsu: 2, xml: corpus("summary-authorized") }] }),
  );
  await publishAll(f, second);
  expect(await read()).toEqual({ count: 1, more: false });
  expect(await counts(f)).toEqual({ counted: 1, table: 1 });
  // The full XML arrives: the note leaves the summaries with the write that completed it.
  const third = await claim(f);
  await persist(
    f,
    third,
    distributionXml({
      last: 3,
      envelopes: [{ nsu: 3, xml: corpus("invoice-authorized"), schema: "procNFe_v4.00.xsd" }],
    }),
  );
  await publishAll(f, third);
  expect(await read()).toEqual({ count: 0, more: false });
  expect(await counts(f)).toEqual({ counted: 0, table: 0 });
});

it("an emission or a transfer through the generic writer moves the document (#618)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }] }),
  );
  await publishAll(f, token);
  expect(await counts(f)).toEqual({ counted: 1, table: 1 });
  const documentId = await f.t.run(
    async (ctx) => (await ctx.db.query("fiscalDocuments").first())!._id,
  );
  await f.t.run((ctx) =>
    patchFiscal(ctx, "fiscalDocuments", documentId, { direction: "emitted" }, false),
  );
  expect(await counts(f)).toEqual({ counted: 0, table: 0 });
  await f.t.run((ctx) =>
    patchFiscal(ctx, "fiscalDocuments", documentId, { direction: undefined }, false),
  );
  expect(await counts(f)).toEqual({ counted: 1, table: 1 });
  // Another organization's tree gets the document; this one loses it.
  const other = await fixture(f.t);
  await f.t.run((ctx) =>
    patchFiscal(
      ctx,
      "fiscalDocuments",
      documentId,
      { organizationId: other.scope.organizationId },
      false,
    ),
  );
  expect(await counts(f)).toEqual({ counted: 0, table: 0 });
  const moved = await f.t.run((ctx) =>
    summaryTotal(ctx, [other.scope.organizationId, f.scope.companyId, "sandbox"]),
  );
  expect(moved).toBe(1);
});

it("the rebuild brings the rows written outside the writers and drops the ones that left (#618)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }] }),
  );
  await publishAll(f, token);
  // Rows the panel hides (not published, emitted) before 101 published summaries, written
  // outside the writers, as rows from before the rollout.
  await f.t.run(async (ctx) => {
    const doc = (await ctx.db.query("fiscalDocuments").first())!;
    const { _id, _creationTime, publishedVersionId, direction, ...fields } = doc;
    void [_id, _creationTime, direction];
    for (let n = 0; n < 120; n++)
      await ctx.db.insert("fiscalDocuments", {
        ...fields,
        completeness: 1,
        ...(n % 2 ? { direction: "emitted" as const, publishedVersionId } : {}),
      });
    for (let n = 0; n < 100; n++)
      await ctx.db.insert("fiscalDocuments", { ...fields, completeness: 1, publishedVersionId });
  });
  const read = async () => {
    await drainCountQueue(f.t);
    return (await viewer(f)).query(api.documents.summaryCount, companyScope(f));
  };
  const rebuild = () => rebuildSummaryCount(f.t, companyScope(f));
  // The count misses them until the rebuild, which repeated changes nothing.
  expect(await counts(f)).toEqual({ counted: 1, table: 101 });
  for (let n = 0; n < 2; n++) {
    await rebuild();
    expect(await read()).toEqual({ count: 100, more: true });
    expect(await counts(f)).toEqual({ counted: 101, table: 101 });
  }
  // Two summaries leave outside the writers: the count drifts until the rebuild.
  await f.t.run(async (ctx) => {
    const rows = (await ctx.db.query("fiscalDocuments").collect()).filter(countedSummary);
    for (const row of rows.slice(0, 2)) await ctx.db.delete("fiscalDocuments", row._id);
  });
  expect(await counts(f)).toEqual({ counted: 101, table: 99 });
  await rebuild();
  expect(await counts(f)).toEqual({ counted: 99, table: 99 });
  expect(await read()).toEqual({ count: 99, more: false });
});

it("the counted read keeps the list's access (#618)", async () => {
  const f = await fixture();
  const developer = await person(f.t, f.scope.organizationId, "developer", {
    companyId: f.scope.companyId,
  });
  await expect(developer.query(api.documents.summaryCount, companyScope(f))).rejects.toThrow(
    "SCOPE_DENIED",
  );
  const outsider = await person(f.t, f.scope.organizationId, "viewer");
  await expect(outsider.query(api.documents.summaryCount, companyScope(f))).rejects.toThrow(
    "NOT_FOUND",
  );
  const other = await fixture(f.t);
  const stranger = await person(f.t, other.scope.organizationId, "owner");
  await expect(stranger.query(api.documents.summaryCount, companyScope(f))).rejects.toThrow(
    "ACCESS_DENIED",
  );
  await expect(
    stranger.query(api.documents.summaryCount, {
      ...companyScope(f),
      organizationId: other.scope.organizationId,
    }),
  ).rejects.toThrow("NOT_FOUND");
  expect(await (await viewer(f)).query(api.documents.summaryCount, companyScope(f))).toEqual({
    count: 0,
    more: false,
  });
});

it("the summaries filter by period reaches a document behind newer ones outside the period", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }] }),
  );
  await publishAll(f, token);
  // More newer summaries outside the period than one page (20).
  const target = await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...fields } = (await ctx.db.query("fiscalDocuments").first())!;
    for (let n = 0; n < 25; n++)
      await ctx.db.insert("fiscalDocuments", { ...fields, createdAt: fields.createdAt + 1 + n });
    return { id: _id as string, createdAt: fields.createdAt };
  });
  const who = await viewer(f);
  // Following the cursor reaches it, however the pages split the rows read.
  const found: string[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 10; pages++) {
    const page: { page: { id: string }[]; nextCursor: string | null } = await who.query(
      api.documents.list,
      { ...companyScope(f), completeness: "summary", to: target.createdAt, cursor, limit: 20 },
    );
    found.push(...page.page.map((row) => row.id));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  expect(cursor).toBeNull();
  expect(found).toEqual([target.id]);
});
