import { expect, it } from "vite-plus/test";
import { internal } from "./_generated/api";
import { nfseXml } from "../../tests/helpers/nfse";
import { fixture } from "../../tests/helpers/imports";
import { backfillListingCount, cancelScheduledRuns } from "../../tests/helpers/listingCount";
import { usePlatformEnvironment } from "../../tests/helpers/platform";

/**
 * The evidence that the one-time backfills ended (#897). Each pending case is a row as it was
 * before its backfill existed, and the backfill itself clears it. Leaves with the backfills.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-import-secret",
});

/** A deployment with one accepted ABRASF batch, its notes and one summary. */
async function deployment() {
  const f = await fixture(undefined, true);
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: "11222333000181" }));
  const xml = Buffer.from(nfseXml());
  const batch = await f.reserve(xml);
  await f.upload(batch, xml);
  const op = await f.confirm(batch);
  await f.t.action(internal.operationWorker.run, { operationId: op.operationId, generation: 1 });
  const evidence = () => f.t.action(internal.operatorSummary.backfills, {});
  return { ...f, evidence };
}
type Deployment = Awaited<ReturnType<typeof deployment>>;

async function backfillCounts(f: Deployment) {
  let cursor: string | null = null;
  do cursor = (await f.t.mutation(internal.summaryCountBackfill.run, { cursor })).cursor;
  while (cursor);
  await cancelScheduledRuns(f.t, "summaryCountBackfill");
  await backfillListingCount(f.t);
}

it("só diz terminado com as contagens prontas e nada pendente, e responde só números", async () => {
  const f = await deployment();
  const before = await f.evidence();
  expect(before).toMatchObject({
    finished: false,
    ready: { listingCount: false, summaryCount: false },
  });
  await backfillCounts(f);
  const after = await f.evidence();
  expect(after).toMatchObject({
    finished: true,
    ready: { listingCount: true, summaryCount: true },
    counts: {
      listingsUncounted: 0,
      documentsUnindexed: 0,
      summariesUncounted: 0,
      nfseBatchesUnmarked: 0,
      organizationsWithoutRetention: 0,
      organizationsInCustody: 0,
    },
  });
  // The walk reached the rows: a zero above is not an empty read.
  for (const key of ["listings", "documents", "artifacts", "organizations"] as const)
    expect(after.counts[key]).toBeGreaterThan(0);
  expect(Object.values(after.counts).every((count) => typeof count === "number")).toBe(true);
});

it("acusa cada linha que um backfill ainda não alcançou, em qualquer página", async () => {
  const f = await deployment();
  await backfillCounts(f);
  await f.t.run(async (ctx) => {
    const doc = (await ctx.db.query("fiscalDocuments").first())!;
    const { _id, _creationTime, ...fields } = doc;
    // Outside the writers that keep the counts, as a row written before them: a published
    // summary never listed, one whose history index stopped, and an unpublished one, which waits
    // for its publication and not for a backfill.
    const insert = (fiscalKey: string, change: Partial<typeof fields>) =>
      ctx.db.insert("fiscalDocuments", { ...fields, completeness: 2, fiscalKey, ...change });
    await insert("old-summary", { completeness: 1, listedAt: undefined });
    await insert("old-history", { historyIndexing: true });
    await insert("unpublished", { publishedVersionId: undefined, listedAt: undefined });
    // More than a page of listings the tree does not hold.
    for (let index = 0; index < 60; index++)
      await ctx.db.insert("documentListings", {
        documentId: doc._id,
        companyId: doc.companyId,
        environment: doc.environment,
        filterKey: "*:*",
        date: index,
      });
    const batch = (await ctx.db.query("documentArtifacts").collect()).find((row) => row.nfseBatch)!;
    await ctx.db.patch("documentArtifacts", batch._id, { nfseBatch: undefined });
    await ctx.db.insert("apiUsageEvents", {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      keyId: f.scope.keyId,
      requestId: "synthetic-receipt",
      route: "companies.list",
      environment: "sandbox",
      day: "2026-08-01",
      shard: 0,
      createdAt: Date.parse("2026-08-01T12:00:00Z"),
    });
    for (const job of await ctx.db.query("operationalRetention").collect())
      await ctx.db.delete("operationalRetention", job._id);
  });
  const pending = await f.evidence();
  expect(pending.finished).toBe(false);
  expect(pending.counts).toMatchObject({
    listingsUncounted: 60,
    documentsUnindexed: 2,
    summariesUncounted: 1,
    nfseBatchesUnmarked: 1,
    organizationsWithoutRetention: 1,
    organizationsInCustody: 0,
  });

  // The backfills clear what is theirs.
  await backfillCounts(f);
  await f.t.mutation(internal.unclassifiedMigration.markNfseBatches, { cursor: null });
  await f.t.mutation(internal.telemetryRetention.backfillApiUsage, { cursor: null });
  expect((await f.evidence()).counts).toMatchObject({
    listingsUncounted: 0,
    documentsUnindexed: 2,
    summariesUncounted: 0,
    nfseBatchesUnmarked: 0,
    organizationsWithoutRetention: 0,
  });
});

it("uma organização sob custódia impede o terminado, porque as linhas dela não estão à vista", async () => {
  const f = await deployment();
  await backfillCounts(f);
  await f.t.run((ctx) =>
    ctx.db.insert("coldArchiveRuns", {
      organizationId: f.scope.organizationId,
      key: "synthetic-evidence-run",
      reason: "free_inactive",
      state: "archived",
      version: 1,
      noticeAt: Date.now(),
      eligibleAt: Date.now(),
      retainUntil: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      phase: 0,
      cursor: null,
      rows: 0,
      files: 0,
      bytes: 0,
      digest: "",
    }),
  );
  expect(await f.evidence()).toMatchObject({
    finished: false,
    counts: { organizationsInCustody: 1 },
  });
});
