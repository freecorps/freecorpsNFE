/// <reference types="vite/client" />
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { listConsoleIssuances } from "./issuanceConsole";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { issuanceAccess, issuanceView, type IssuanceSnapshot } from "./lib/issuanceCore";
import { originsForPage } from "./lib/operationAccess";
import { boundedPagination } from "./lib/organizationAccess";
import { listNfeIssuancePage } from "./nfeIssuance";
import { listConsoleNfeIssuances } from "./nfeIssuanceConsole";
import { drive } from "../../tests/helpers/issuance";
import { nfeFixture, nfeRequest } from "../../tests/helpers/nfeIssuance";
import {
  ISSUANCE_SCOPES,
  issuerScope,
  nfseProfile,
  person,
  platformTest,
  syntheticApiKey,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";

/**
 * Reads of a page of the console's issuance lists (Emissões NFS-e and NF-e), 20 authorized rows,
 * before and after the list row became a projection of what the table shows. Before, each row was
 * the whole view of the detail and the REST (the operation, the artifacts, the cancellations and,
 * for the NF-e, the voiding and the published document); "before" builds that row with the same
 * functions the detail and the REST still use, over the same page.
 *
 * Measured in this change, before → after, documents / bytes / queries: NFS-e 106 / 91 885 / 49 →
 * 26 / 41 805 / 9; NF-e 129 / 109 075 / 134 → 29 / 52 435 / 14. The subscription runs again as
 * often as before: every write of an issuance's flow also writes the issuance's own row, which
 * both pages read.
 */
const ROWS = 20;
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("issuanceLists", [
  "nfseDocumentsRead",
  "nfseBytesRead",
  "nfeDocumentsRead",
  "nfeBytesRead",
] as const);

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3263",
  secret: "synthetic-issuance-lists",
  now: Date.UTC(2026, 11, 10, 12),
});

type Metrics = { documentsRead: number; bytesRead: number; databaseQueries: number };
async function measured(ctx: QueryCtx, rows: number) {
  const used = await ctx.meta.getTransactionMetrics();
  const metrics: Metrics = {
    documentsRead: used.documentsRead.used,
    bytesRead: used.bytesRead.used,
    databaseQueries: used.databaseQueries.used,
  };
  return { rows, metrics };
}
function report(name: string, value: object) {
  if (process.env.FNFE_BENCHMARK_WRITE) {
    mkdirSync("artifacts/benchmarks", { recursive: true });
    writeFileSync(`artifacts/benchmarks/${name}.json`, JSON.stringify(value, null, 2));
  }
  console.info(JSON.stringify({ type: `${name}_benchmark`, ...value }));
}

it("a página de emissões NFS-e lê só o que a tabela mostra", async () => {
  const t = platformTest();
  const scope = await issuerScope(t, {
    keyHash: await hashApiKey(syntheticApiKey("l")),
    kind: "declared",
    grantScopes: ISSUANCE_SCOPES,
    keyScopes: [],
  });
  await nfseProfile(t, scope);
  const owner = await person(t, scope.organizationId, "owner");
  const where = {
    organizationId: scope.organizationId,
    companyId: scope.companyId,
    environment: "sandbox" as const,
  };
  const { issuanceId } = await owner.mutation(api.issuanceConsole.request, {
    ...where,
    idempotencyKey: "modelo",
    input: {
      activityCode: "licenca",
      competence: "2026-12",
      issuerEmail: "fiscal@prestador.example",
      market: "domestic",
      taker: {
        kind: "national",
        document: "11.444.777/0001-61",
        name: "Tomador Sintético Ltda",
        address: {
          municipalityCode: "3550308",
          postalCode: "01001-000",
          street: "Praça da Sé",
          number: "100",
          district: "Sé",
        },
      },
      description: "Licença de uso de software, dezembro de 2026",
      amount: { currency: "BRL", value: "1000" },
      issRate: "2.5",
      issWithheld: false,
    },
  });
  const template = issuanceId as Id<"issuances">;
  const operationId = await t.run(
    async (ctx) => (await ctx.db.get("issuances", template))!.operationId,
  );
  await drive(t, operationId, 4);
  // One issuance through the simulator; the other rows copy it and its artifacts.
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get("issuances", template))!;
    void _creationTime;
    expect(row.state).toBe("authorized");
    const artifacts = await ctx.db
      .query("issuanceArtifacts")
      .withIndex("by_issuanceId_and_kind", (q) => q.eq("issuanceId", _id))
      .collect();
    expect(artifacts.length).toBeGreaterThan(0);
    for (let i = 1; i < ROWS; i++) {
      const id = await ctx.db.insert("issuances", {
        ...row,
        number: row.number + i,
        createdAt: row.createdAt + i,
      });
      for (const { _id: artifactId, _creationTime: time, ...artifact } of artifacts) {
        void [artifactId, time];
        await ctx.db.insert("issuanceArtifacts", { ...artifact, issuanceId: id });
      }
    }
  });
  const paginationOpts = { numItems: ROWS, cursor: null };
  // The page as `issuanceConsole.list` built it before its own row.
  const before = await owner.run(async (ctx) => {
    await issuanceAccess(ctx, where, "read");
    const page = await ctx.db
      .query("issuances")
      .withIndex("by_organizationId_and_companyId_and_environment_and_createdAt", (q) =>
        q
          .eq("organizationId", where.organizationId)
          .eq("companyId", where.companyId)
          .eq("environment", where.environment),
      )
      .order("desc")
      .paginate(boundedPagination(paginationOpts));
    const origin = originsForPage(ctx);
    const rows = [];
    for (const row of page.page)
      rows.push({
        ...(await issuanceView(ctx, row)),
        takerName: (JSON.parse(row.snapshot) as IssuanceSnapshot).taker.name,
        origin: await origin(row),
      });
    return measured(ctx, rows.length);
  });
  const after = await owner.run(async (ctx) =>
    measured(ctx, (await listConsoleIssuances(ctx, { ...where, paginationOpts })).page.length),
  );
  expect(before.rows).toBe(ROWS);
  expect(after.rows).toBe(ROWS);
  report("issuance-list-nfse", { rows: ROWS, before: before.metrics, after: after.metrics });
  expect(after.metrics.documentsRead).toBeLessThan(before.metrics.documentsRead);
  expect(after.metrics.bytesRead).toBeLessThan(before.metrics.bytesRead);
  expect(after.metrics.documentsRead).toBeLessThanOrEqual(LIMITS.nfseDocumentsRead);
  expect(after.metrics.bytesRead).toBeLessThanOrEqual(LIMITS.nfseBytesRead);
});

it("a página de emissões NF-e lê só o que a tabela mostra", async () => {
  const f = await nfeFixture();
  const template = (await nfeRequest(f, "modelo")).issuance.id as Id<"nfeIssuances">;
  const accepted = (await f.t.run((ctx) => ctx.db.get("nfeIssuances", template)))!;
  await drive(f.t, accepted.operationId, 6);
  // The processing of the authorized `nfeProc` publishes the document the view points to.
  const authorized = (await f.t.run((ctx) => ctx.db.get("nfeIssuances", template)))!;
  expect(authorized.state).toBe("authorized");
  const original = await f.t.run((ctx) =>
    ctx.db.get("documentArtifacts", authorized.documentArtifactId!),
  );
  if (original?.processingOperationId) await drive(f.t, original.processingOperationId, 6);
  await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get("nfeIssuances", template))!;
    void _creationTime;
    const artifacts = await ctx.db
      .query("nfeIssuanceArtifacts")
      .withIndex("by_nfeIssuanceId_and_kind", (q) => q.eq("nfeIssuanceId", _id))
      .collect();
    expect(artifacts.length).toBeGreaterThan(0);
    for (let i = 1; i < ROWS; i++) {
      const copy: Omit<Doc<"nfeIssuances">, "_id" | "_creationTime"> = {
        ...row,
        number: row.number + i,
        createdAt: row.createdAt + i,
      };
      const id = await ctx.db.insert("nfeIssuances", copy);
      for (const { _id: artifactId, _creationTime: time, ...artifact } of artifacts) {
        void [artifactId, time];
        await ctx.db.insert("nfeIssuanceArtifacts", { ...artifact, nfeIssuanceId: id });
      }
    }
  });
  const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
  const page = { cursor: null, limit: ROWS };
  // Before its own row, the console's page was the REST's, without a project.
  const before = await f.owner.run(async (ctx) =>
    measured(
      ctx,
      (await listNfeIssuancePage(ctx, { ...mine, environment: "sandbox" }, page)).page.length,
    ),
  );
  const after = await f.owner.run(async (ctx) =>
    measured(ctx, (await listConsoleNfeIssuances(ctx, { ...mine, ...page })).page.length),
  );
  expect(before.rows).toBe(ROWS);
  expect(after.rows).toBe(ROWS);
  report("issuance-list-nfe", { rows: ROWS, before: before.metrics, after: after.metrics });
  expect(after.metrics.documentsRead).toBeLessThan(before.metrics.documentsRead);
  expect(after.metrics.bytesRead).toBeLessThan(before.metrics.bytesRead);
  expect(after.metrics.documentsRead).toBeLessThanOrEqual(LIMITS.nfeDocumentsRead);
  expect(after.metrics.bytesRead).toBeLessThanOrEqual(LIMITS.nfeBytesRead);
});
