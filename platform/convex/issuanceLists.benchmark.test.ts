/// <reference types="vite/client" />
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { listConsoleIssuances } from "./issuanceConsole";
import { hashApiKey } from "./lib/apiKeyCrypto";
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
 * Reads of a page of the console's issuance lists (Emissões NFS-e and NF-e), 20 rows on the path
 * that reads the most: half in `processing`, whose label reads the operation, and, in the NFS-e,
 * the other half authorized with a cancellation, whose label reads it. The row is a projection
 * of what the table shows (`issuanceListView`, `nfeIssuanceListView`); the numbers of before it,
 * with the whole view of the detail on each row, are in the PR that introduced it (#988).
 */
const ROWS = 20;
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("issuanceLists", [
  "nfseDocumentsRead",
  "nfseBytesRead",
  "nfseDatabaseQueries",
  "nfeDocumentsRead",
  "nfeBytesRead",
  "nfeDatabaseQueries",
] as const);

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3263",
  secret: "synthetic-issuance-lists",
  now: Date.UTC(2026, 11, 10, 12),
});

type Metrics = { documentsRead: number; bytesRead: number; databaseQueries: number };
async function measured(ctx: QueryCtx): Promise<Metrics> {
  const used = await ctx.meta.getTransactionMetrics();
  return {
    documentsRead: used.documentsRead.used,
    bytesRead: used.bytesRead.used,
    databaseQueries: used.databaseQueries.used,
  };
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
  // A cancellation still processing: the label of an authorized row reads it.
  await owner.mutation(api.issuanceConsole.cancel, {
    ...where,
    idempotencyKey: "cancelamento",
    issuanceId: template,
    reasonCode: "1",
    reason: "Serviço emitido em duplicidade",
  });
  // One issuance through the simulator; the other rows copy it and its artifacts, every other
  // one back in `processing`.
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
        ...(i % 2 ? { state: "processing" as const, cancellationId: undefined } : {}),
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
  const page = await owner.run(async (ctx) => {
    const rows = (await listConsoleIssuances(ctx, { ...where, paginationOpts })).page;
    return { rows, metrics: await measured(ctx) };
  });
  expect(page.rows).toHaveLength(ROWS);
  expect(page.rows.filter((row) => row.operationState !== null)).toHaveLength(ROWS / 2);
  expect(page.rows.filter((row) => row.cancellation?.state === "processing")).toHaveLength(
    ROWS / 2,
  );
  report("issuance-list-nfse", { rows: ROWS, ...page.metrics });
  expect(page.metrics.documentsRead).toBeLessThanOrEqual(LIMITS.nfseDocumentsRead);
  expect(page.metrics.bytesRead).toBeLessThanOrEqual(LIMITS.nfseBytesRead);
  expect(page.metrics.databaseQueries).toBeLessThanOrEqual(LIMITS.nfseDatabaseQueries);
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
        ...(i % 2 ? { state: "processing" as const } : {}),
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
  const page = await f.owner.run(async (ctx) => {
    const rows = (await listConsoleNfeIssuances(ctx, { ...mine, cursor: null, limit: ROWS })).page;
    return { rows, metrics: await measured(ctx) };
  });
  expect(page.rows).toHaveLength(ROWS);
  expect(page.rows.filter((row) => row.operationState !== null)).toHaveLength(ROWS / 2);
  report("issuance-list-nfe", { rows: ROWS, ...page.metrics });
  expect(page.metrics.documentsRead).toBeLessThanOrEqual(LIMITS.nfeDocumentsRead);
  expect(page.metrics.bytesRead).toBeLessThanOrEqual(LIMITS.nfeBytesRead);
  expect(page.metrics.databaseQueries).toBeLessThanOrEqual(LIMITS.nfeDatabaseQueries);
});
