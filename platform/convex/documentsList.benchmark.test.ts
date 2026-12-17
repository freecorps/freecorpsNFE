import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { listDocuments } from "./documents";
import { backfillListings } from "./lib/listingCount";
import { actor, documentsFixture } from "../../tests/helpers/documents";
import { backfillListingCount } from "../../tests/helpers/listingCount";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";

/**
 * Reads of the console's document list (#39) for a company with `DOCUMENTS` documents, 20 per
 * page: the first page by cursor (the list before the count, and the REST still), against the
 * first, a middle and the last page by position, each with its total. Before the count, reaching
 * page N took N reads of the cursor, one per page; their sum is measured too.
 */
const DOCUMENTS = 600;
const LIMIT = 20;
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("documentsList", [
  "positionDocumentsRead",
  "positionBytesRead",
  "positionDatabaseQueries",
] as const);

// Relógio fixo: com o real, a versão dos termos de uso que entrou em vigor em 09/12/2026 recusava a
// importação da organização da fixture (TERMS_OF_USE_REQUIRED), que não a aceitou.
const NOW = Date.UTC(2026, 10, 20, 15);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5190",
    CONVEX_SITE_URL: "http://127.0.0.1:3239",
    BETTER_AUTH_SECRET: "synthetic-import-secret",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type Metrics = { documentsRead: number; bytesRead: number; databaseQueries: number };

it("opens any page by position at about the reads of one page by cursor", async () => {
  const f = await documentsFixture();
  const imported = await f.importXml();
  // Two documents go through the seed and its writers (listings, count, capacity); the other
  // DOCUMENTS - 3 copy the first one's rows with the seed's keys and dates, each listing counted in
  // the same write, as the writers do. Seeding them all took up to two minutes on CI (#340):
  // convex-test answers every index lookup by scanning the whole database, and each seeded
  // document makes about thirty (capacity, archive, listings), so the seed grew with the square of
  // DOCUMENTS. Copies skip capacity accounting and unrelated filter trees.
  // The second seeded document is the copy the copier would build at its place: if the
  // writers change what they write, the comparison fails instead of measuring stale rows.
  const OFFSET = 1000;
  await f.t.mutation(internal.testing.usageProof.seed, {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    sourceId: imported.file.documentId as Id<"fiscalDocuments">,
    offset: OFFSET,
    count: 2,
  });
  const seeded = await f.t.run(async (ctx) => {
    const source = (await ctx.db.get(
      "fiscalDocuments",
      imported.file.documentId as Id<"fiscalDocuments">,
    ))!;
    const prefix = source.fiscalKey.slice(0, 22);
    const rows = async (offset: number) => {
      const doc = (await ctx.db
        .query("fiscalDocuments")
        .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
          q
            .eq("organizationId", f.scope.organizationId)
            .eq("companyId", f.scope.companyId)
            .eq("environment", "sandbox")
            .eq("model", "55")
            .eq("fiscalKey", prefix + String(offset).padStart(22, "0")),
        )
        .unique())!;
      const version = (await ctx.db.get("documentVersions", doc.publishedVersionId!))!;
      const listings = await ctx.db
        .query("documentListings")
        .withIndex("by_documentId", (q) => q.eq("documentId", doc._id))
        .collect();
      return { doc, version, listings };
    };
    return { prefix, template: await rows(OFFSET), second: await rows(OFFSET + 1) };
  });
  const { template } = seeded;
  // The rows of the copy at position `i` (the template is 0), without the ids that link them.
  const copyOf = (i: number) => {
    const { _id, _creationTime, publishedVersionId, ...doc } = template.doc;
    const { _id: versionId, _creationTime: versionTime, documentId, ...version } = template.version;
    void [_id, _creationTime, publishedVersionId, versionId, versionTime, documentId];
    const createdAt = template.doc.createdAt + i;
    return {
      doc: { ...doc, fiscalKey: seeded.prefix + String(OFFSET + i).padStart(22, "0"), createdAt },
      version,
      listings: template.listings.map(({ _id, _creationTime, documentId, ...row }) => {
        void [_id, _creationTime, documentId];
        return { ...row, date: createdAt };
      }),
    };
  };
  const { second } = seeded;
  const { _id, _creationTime, publishedVersionId, ...secondDoc } = second.doc;
  const {
    _id: versionId,
    _creationTime: versionTime,
    documentId,
    ...secondVersion
  } = second.version;
  void [_id, _creationTime, publishedVersionId, versionId, versionTime, documentId];
  const byFilterKey = (a: { filterKey: string }, b: { filterKey: string }) =>
    a.filterKey.localeCompare(b.filterKey);
  const expected = copyOf(1);
  expect(expected.doc).toEqual(secondDoc);
  expect(expected.version).toEqual(secondVersion);
  expect([...expected.listings].sort(byFilterKey)).toEqual(
    second.listings
      .map(({ _id, _creationTime, documentId, ...row }) => {
        void [_id, _creationTime, documentId];
        return row;
      })
      .sort(byFilterKey),
  );
  for (let first = 2; first < DOCUMENTS - 1; first += 200)
    await f.t.run(async (ctx) => {
      for (let i = first; i < Math.min(first + 200, DOCUMENTS - 1); i++) {
        const copy = copyOf(i);
        const documentId = await ctx.db.insert("fiscalDocuments", copy.doc);
        const versionId = await ctx.db.insert("documentVersions", { ...copy.version, documentId });
        await ctx.db.patch("fiscalDocuments", documentId, { publishedVersionId: versionId });
        // Todas as consultas abaixo usam a árvore sem filtro de situação ou origem.
        // Cada combinação tem um namespace independente, inclusive no backfill.
        const listings = copy.listings
          .filter((row) => row.filterKey === "*:*")
          .map((row) => ({ ...row, documentId }));
        for (const listing of listings) await ctx.db.insert("documentListings", listing);
        await backfillListings(ctx, listings);
      }
    });
  // Besides marking the count ready, the backfill replaces every item already in the trees, which
  // reshapes their nodes: skipping it changes the reads measured below.
  await backfillListingCount(f.t);
  const owner = await actor(f.t, f.scope.organizationId, "owner");
  const read = (args: { cursor: string | null; page?: number; from?: number; to?: number }) =>
    owner.client.run(async (ctx) => {
      const result = await listDocuments(ctx, { ...f.queryScope, limit: LIMIT, ...args });
      const metrics = await ctx.meta.getTransactionMetrics();
      return {
        rows: result.page.length,
        nextCursor: result.nextCursor,
        metrics: {
          documentsRead: metrics.documentsRead.used,
          bytesRead: metrics.bytesRead.used,
          databaseQueries: metrics.databaseQueries.used,
        } satisfies Metrics,
      };
    });
  const pages = Math.ceil(DOCUMENTS / LIMIT);
  const middle = Math.ceil(pages / 2);
  const cursorFirst = await read({ cursor: null });
  // The walk the console made before the count to reach the middle page.
  const walked: Metrics = { documentsRead: 0, bytesRead: 0, databaseQueries: 0 };
  let cursor: string | null = null;
  for (let page = 1; page <= middle; page++) {
    const step: Awaited<ReturnType<typeof read>> = await read({ cursor });
    for (const key of Object.keys(walked) as (keyof Metrics)[]) walked[key] += step.metrics[key];
    cursor = step.nextCursor;
  }
  const position = {
    first: await read({ cursor: null, page: 1 }),
    middle: await read({ cursor: null, page: middle }),
    last: await read({ cursor: null, page: pages }),
  };
  // A period bounds the count and the walk: keys are compared on the way down.
  // O drain avança o relógio simulado enquanto espera a fila. Fixe o recorte nos dados.
  const period = { from: template.doc.createdAt + 100, to: template.doc.createdAt + 400 };
  const dated = {
    cursorFirst: await read({ cursor: null, ...period }),
    positionFirst: await read({ cursor: null, page: 1, ...period }),
    positionMiddle: await read({ cursor: null, page: 8, ...period }),
  };
  expect(cursorFirst.rows).toBe(LIMIT);
  for (const page of Object.values(dated)) expect(page.rows).toBe(LIMIT);
  expect(position.first.rows).toBe(LIMIT);
  expect(position.middle.rows).toBe(LIMIT);
  expect(position.last.rows).toBe(DOCUMENTS - (pages - 1) * LIMIT || LIMIT);
  const report = {
    documents: DOCUMENTS,
    limit: LIMIT,
    cursorFirstPage: cursorFirst.metrics,
    cursorWalkToMiddle: { pages: middle, ...walked },
    positionFirstPage: position.first.metrics,
    positionMiddlePage: { page: middle, ...position.middle.metrics },
    positionLastPage: { page: pages, ...position.last.metrics },
    period: {
      cursorFirstPage: dated.cursorFirst.metrics,
      positionFirstPage: dated.positionFirst.metrics,
      positionPage8: dated.positionMiddle.metrics,
    },
  };
  if (process.env.FNFE_BENCHMARK_WRITE) {
    mkdirSync("artifacts/benchmarks", { recursive: true });
    writeFileSync("artifacts/benchmarks/documents-list.json", JSON.stringify(report, null, 2));
  }
  console.info(JSON.stringify({ type: "documents_list_benchmark", ...report }));
  // The first page, the one every visit reads, reads no more documents than by cursor: the
  // tree's nodes take the place of the listing rows. A page further on adds the walk of `at`,
  // a small part of what the cursor read to get there.
  expect(position.first.metrics.documentsRead).toBeLessThanOrEqual(
    cursorFirst.metrics.documentsRead,
  );
  expect(position.middle.metrics.documentsRead * 10).toBeLessThan(walked.documentsRead);
  for (const page of Object.values(position)) {
    expect(page.metrics.documentsRead).toBeLessThanOrEqual(LIMITS.positionDocumentsRead);
    expect(page.metrics.bytesRead).toBeLessThanOrEqual(LIMITS.positionBytesRead);
    expect(page.metrics.databaseQueries).toBeLessThanOrEqual(LIMITS.positionDatabaseQueries);
  }
});
