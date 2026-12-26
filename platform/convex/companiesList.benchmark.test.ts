import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import * as companies from "./companies";
import { streamTaskOf } from "./lib/captureValues";
import { settle } from "../../tests/helpers/closure";
import { fixture, actor } from "../../tests/helpers/export-fixture";
import { site, stub } from "../../tests/helpers/siteCapture";
import { CAPTURE_TERMS_VERSION } from "./lib/fiscalCaptureRelease";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";

/**
 * Reads of `companies.list` with the capture badges (#433, #1133) at the page size the server
 * allows (`boundedPagination`, 50): every company with the NF-e and the NFS-e captures released,
 * each with a production stream and its operation, against the same page without any release. Once
 * with the operations stopped, and once on the site with the captures running, the usual state,
 * where the general stops and the terms of the NF-e are read too. Every company costs a fixed
 * number of point reads, never a page of its own.
 */
const NOW = Date.UTC(2026, 9, 23, 15);
const PAGE = 50;
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("companiesList", [
  "bytesRead",
  "documentsRead",
  "databaseQueries",
  "captureDocumentsReadPerCompany",
  "captureDatabaseQueriesPerCompany",
] as const);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5202",
    CONVEX_SITE_URL: "http://127.0.0.1:3262",
    BETTER_AUTH_SECRET: "synthetic-companies-secret",
    FNFE_CAPTURE_FISCAL: "enabled",
    FNFE_CAPTURE_NFSE_FISCAL: "enabled",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type Metrics = { databaseQueries: number; documentsRead: number; bytesRead: number };
type ListArgs = {
  organizationId: Id<"organizations">;
  contextKey: string;
  paginationOpts: { numItems: number; cursor: string | null };
};
const handler = (
  companies.list as unknown as {
    _handler: (
      ctx: QueryCtx,
      args: ListArgs,
    ) => Promise<{ page: Array<{ fiscalCapture: unknown; nfseCapture: unknown }> }>;
  }
)._handler;

async function scenario(captures: "none" | "stopped" | "running") {
  let last: Metrics | null = null;
  const measured = query({
    args: {
      organizationId: v.id("organizations"),
      contextKey: v.string(),
      paginationOpts: paginationOptsValidator,
    },
    handler: async (ctx, args) => {
      const result = await handler(ctx, args);
      const metrics = await ctx.meta.getTransactionMetrics();
      last = {
        databaseQueries: metrics.databaseQueries.used,
        documentsRead: metrics.documentsRead.used,
        bytesRead: metrics.bytesRead.used,
      };
      return result;
    },
  });
  const f = await fixture({
    "../../platform/convex/companies.ts": async () => ({ ...companies, list: measured }),
  });
  // The projection of the imported note, which the import schedules.
  await settle(f);
  const owner = await actor(f);
  await f.t.run(async (ctx) => {
    const company = (await ctx.db.get("companies", f.scope.companyId))!;
    const { _id, _creationTime, ...fields } = company;
    void [_id, _creationTime];
    for (let c = 0; c < PAGE; c++) {
      const companyId =
        c === 0
          ? company._id
          : await ctx.db.insert("companies", {
              ...fields,
              name: `Empresa ${c}`,
              cnpj: String(c).padStart(14, "0"),
            });
      if (captures === "none") continue;
      const release = {
        organizationId: f.scope.organizationId,
        companyId,
        released: true,
        blocked: false,
        minIntervalHours: 1,
        reason: "Liberação sintética",
      };
      const eventId = await ctx.db.insert("captureReleaseEvents", {
        ...release,
        version: 1,
        kind: "console_release",
        terms: CAPTURE_TERMS_VERSION,
        revokedKeys: 0,
        buildSha: null,
        deployment: "",
        createdAt: NOW,
      });
      await ctx.db.insert("captureReleases", {
        ...release,
        releasedBefore: true,
        actor: "member:synthetic",
        version: 1,
        updatedAt: NOW,
        eventId,
      });
      const nfseEventId = await ctx.db.insert("nfseCaptureReleaseEvents", {
        ...release,
        version: 1,
        kind: "console_release",
        previous: null,
        buildSha: null,
        deployment: "",
        createdAt: NOW,
      });
      await ctx.db.insert("nfseCaptureReleases", {
        ...release,
        releasedBefore: true,
        actor: "member:synthetic",
        version: 1,
        updatedAt: NOW,
        eventId: nfseEventId,
      });
      const where = {
        organizationId: f.scope.organizationId,
        projectId: f.scope.projectId,
        companyId,
        environment: "production" as const,
      };
      for (const service of ["nfe-distribution", "nfse-distribution"] as const) {
        const operationId = await ctx.db.insert("operations", {
          ...where,
          task: streamTaskOf(service),
          request: "{}",
          requestHash: "a".repeat(64),
          projectEpoch: 0,
          grantEpoch: 0,
          state: captures === "running" ? "retry_wait" : "paused",
          stage: "ready",
          generation: 1,
          fence: 1,
          attempts: 1,
          maxAttempts: 5,
          leaseUntil: 0,
          nextAttemptAt: NOW,
          backoffMs: 1000,
          jitterMs: 0,
          uncertain: false,
          ...(captures === "running" ? {} : { code: "QUOTA_EXCEEDED" }),
          createdAt: NOW,
          updatedAt: NOW,
        });
        await ctx.db.insert("captureStreams", {
          ...where,
          identity: String(c).padStart(14, "0"),
          service,
          state: "active",
          version: 3,
          checkpoint: "000000000000101",
          mode: "distNSU",
          nextAllowedAt: NOW,
          lastAttemptAt: NOW - 3_600_000,
          lastSuccessAt: NOW - 3_600_000,
          operationId,
          received: 101,
          createdAt: NOW - 86_400_000,
        });
      }
    }
    // A stop already over: the row stays and is read for every running capture.
    const stop = {
      version: 1,
      kind: "resume" as const,
      halted: false,
      operator: "ana-freecorps",
      reason: "Parada sintética encerrada",
      runId: "1",
      runAttempt: 1,
      buildSha: null,
      deployment: "",
      createdAt: NOW,
    };
    await ctx.db.insert("captureFiscalHalts", stop);
    await ctx.db.insert("nfseCaptureFiscalHalts", stop);
  });
  if (captures === "running") stub(site);
  const page = await owner.client.query(api.companies.list, {
    organizationId: f.scope.organizationId,
    contextKey: "benchmark-433",
    paginationOpts: { numItems: PAGE, cursor: null },
  });
  expect(page.page).toHaveLength(PAGE);
  // An active stream whose operation stopped is in attention, as the panel says.
  expect(new Set(page.page.flatMap((row) => [row.fiscalCapture, row.nfseCapture]))).toEqual(
    new Set([{ none: null, stopped: "attention", running: "active" }[captures]]),
  );
  return last!;
}

it("measures the companies' page with the capture badges at the page limit", async () => {
  const results = {
    "sem captura": await scenario("none"),
    "duas capturas, operação parada": await scenario("stopped"),
    "duas capturas ativas, no site": await scenario("running"),
  };
  if (process.env.COMPANIES_BENCHMARK) {
    mkdirSync(".ci-results/433", { recursive: true });
    writeFileSync(".ci-results/433/companies-list.json", JSON.stringify(results, null, 2) + "\n");
  }
  const { "sem captura": base, ...measured } = results;
  for (const [name, all] of Object.entries(measured)) {
    expect(all.documentsRead - base.documentsRead, name).toBeLessThanOrEqual(
      LIMITS.captureDocumentsReadPerCompany * PAGE,
    );
    expect(all.databaseQueries - base.databaseQueries, name).toBeLessThanOrEqual(
      LIMITS.captureDatabaseQueriesPerCompany * PAGE,
    );
    expect(all.bytesRead, name).toBeLessThan(LIMITS.bytesRead);
    expect(all.documentsRead, name).toBeLessThan(LIMITS.documentsRead);
    expect(all.databaseQueries, name).toBeLessThan(LIMITS.databaseQueries);
  }
});
