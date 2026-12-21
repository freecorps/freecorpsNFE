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
 * Reads of a page of the console's issuance lists (Emissões NFS-e and NF-e), 20 rows, where each
 * row reads one document besides itself: every row in `processing`, whose label reads its
 * operation, and, in the NFS-e, every row authorized with a cancellation, whose label reads it.
 * Each row has its own operation and cancellation. Rows of many projects (one origin read each)
 * are not measured. The row is a projection of what the table shows
 * (`issuanceListView`, `nfeIssuanceListView`); the numbers of before it, with the whole view of
 * the detail on each row, are in the PR that introduced it (#988).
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
  // One issuance through the simulator; the other rows copy it and its artifacts: ROWS in
  // `processing` and ROWS authorized with a cancellation still processing, each with its own
  // operation and cancellation.
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get("issuances", template))!;
    void _creationTime;
    expect(row.state).toBe("authorized");
    const {
      _id: opId,
      _creationTime: opTime,
      ...op
    } = (await ctx.db.get("operations", row.operationId))!;
    const {
      _id: cancelId,
      _creationTime: cancelTime,
      ...cancellation
    } = (await ctx.db.get("issuanceCancellations", row.cancellationId!))!;
    void [opId, opTime, cancelId, cancelTime];
    const artifacts = await ctx.db
      .query("issuanceArtifacts")
      .withIndex("by_issuanceId_and_kind", (q) => q.eq("issuanceId", _id))
      .collect();
    expect(artifacts.length).toBeGreaterThan(0);
    for (let i = 1; i <= 2 * ROWS; i++) {
      const processing = i <= ROWS;
      const operationId = await ctx.db.insert("operations", op);
      const id = await ctx.db.insert("issuances", {
        ...row,
        state: processing ? "processing" : "authorized",
        operationId,
        cancellationId: undefined,
        number: row.number + i,
        createdAt: row.createdAt + i,
      });
      if (!processing) {
        const cancellationId = await ctx.db.insert("issuanceCancellations", {
          ...cancellation,
          issuanceId: id,
          operationId: await ctx.db.insert("operations", op),
        });
        await ctx.db.patch("issuances", id, { cancellationId });
      }
      for (const { _id: artifactId, _creationTime: time, ...artifact } of artifacts) {
        void [artifactId, time];
        await ctx.db.insert("issuanceArtifacts", { ...artifact, issuanceId: id });
      }
    }
  });
  const paginationOpts = { numItems: ROWS, cursor: null };
  const read = (state: "processing" | "authorized") =>
    owner.run(async (ctx) => {
      const rows = (await listConsoleIssuances(ctx, { ...where, paginationOpts, state })).page;
      return { rows, metrics: await measured(ctx) };
    });
  const processing = await read("processing");
  const cancelling = await read("authorized");
  expect(processing.rows).toHaveLength(ROWS);
  expect(processing.rows.every((row) => row.operationState !== null)).toBe(true);
  expect(cancelling.rows).toHaveLength(ROWS);
  expect(cancelling.rows.every((row) => row.cancellation?.state === "processing")).toBe(true);
  report("issuance-list-nfse", {
    rows: ROWS,
    processing: processing.metrics,
    cancelling: cancelling.metrics,
  });
  for (const { metrics } of [processing, cancelling]) {
    expect(metrics.documentsRead).toBeLessThanOrEqual(LIMITS.nfseDocumentsRead);
    expect(metrics.bytesRead).toBeLessThanOrEqual(LIMITS.nfseBytesRead);
    expect(metrics.databaseQueries).toBeLessThanOrEqual(LIMITS.nfseDatabaseQueries);
  }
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
    const {
      _id: opId,
      _creationTime: opTime,
      ...op
    } = (await ctx.db.get("operations", row.operationId))!;
    void [opId, opTime];
    // ROWS copies in `processing`, the newest page, each with its own operation.
    for (let i = 1; i <= ROWS; i++) {
      const copy: Omit<Doc<"nfeIssuances">, "_id" | "_creationTime"> = {
        ...row,
        state: "processing",
        operationId: await ctx.db.insert("operations", op),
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
  const read = (state?: "processing") =>
    f.owner.run(async (ctx) => {
      const args = { ...mine, cursor: null, limit: ROWS, ...(state ? { state } : {}) };
      const rows = (await listConsoleNfeIssuances(ctx, args)).page;
      return { rows, metrics: await measured(ctx) };
    });
  // The newest page and the page of the state's own index (#987).
  const newest = await read();
  const processing = await read("processing");
  for (const page of [newest, processing]) {
    expect(page.rows).toHaveLength(ROWS);
    expect(page.rows.every((row) => row.operationState !== null)).toBe(true);
  }
  report("issuance-list-nfe", {
    rows: ROWS,
    newest: newest.metrics,
    processing: processing.metrics,
  });
  for (const { metrics } of [newest, processing]) {
    expect(metrics.documentsRead).toBeLessThanOrEqual(LIMITS.nfeDocumentsRead);
    expect(metrics.bytesRead).toBeLessThanOrEqual(LIMITS.nfeBytesRead);
    expect(metrics.databaseQueries).toBeLessThanOrEqual(LIMITS.nfeDatabaseQueries);
  }
});
