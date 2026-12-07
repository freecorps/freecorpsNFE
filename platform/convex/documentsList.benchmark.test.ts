import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { listDocuments } from "./documents";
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

beforeEach(() => {
  vi.useFakeTimers();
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
  for (let offset = 0; offset < DOCUMENTS - 1; offset += 200)
    await f.t.mutation(internal.testing.usageProof.seed, {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      sourceId: imported.file.documentId as Id<"fiscalDocuments">,
      offset: 1000 + offset,
      count: Math.min(200, DOCUMENTS - 1 - offset),
    });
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
  const period = { from: Date.now() + 1000 + 100, to: Date.now() + 1000 + 400 };
  const dated = {
    cursorFirst: await read({ cursor: null, ...period }),
    positionFirst: await read({ cursor: null, page: 1, ...period }),
    positionMiddle: await read({ cursor: null, page: 8, ...period }),
  };
  expect(cursorFirst.rows).toBe(LIMIT);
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
