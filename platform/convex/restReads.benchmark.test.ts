import { appendFileSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { routes } from "../../packages/contracts/src/external";
import { integrationScopes } from "../../packages/contracts/src/projects";
import { benchmarkLimits } from "../../scripts/lib/budget.mjs";
import { documentsFixture } from "../../tests/helpers/documents";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { transactionLedger, type LedgerTransaction } from "../../tests/helpers/transactionLedger";
import { PLATFORM_PLANS } from "./lib/planCatalog";

/**
 * Functions each REST read runs and rows it writes, per route of the contract, with the capacity
 * policy off and on (#1019). The charge, the limiter and the telemetry stay three transactions on purpose
 * (docs/plataforma/USAGE.md, "Proteção das requisições REST"); this keeps another write from joining them unseen, in a transaction of its own or inside one.
 * With FNFE_REST_READS_OUT=<file> each route appends its counts to it as a JSON line.
 */
// Tetos em budget.json: aumentar um pede a label budget-increase na PR.
const LIMITS = benchmarkLimits("restReads", [
  "rowsPerRead",
  "rowsPerReadWithPolicy",
  "rowsPerReceiptRead",
  "rowsPerReceiptReadWithPolicy",
] as const);
usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-rest-reads-secret",
  now: Date.UTC(2026, 10, 10, 12),
});

const reads = Object.entries(routes).filter(([, route]) => route.method === "GET");
const nameOf = (tx: LedgerTransaction) =>
  tx.component === "" ? tx.functions[0]! : `component:${tx.component}`;
/** The routes whose query also writes: the receipt of the consultation (`apiUsageEvents`). */
const RECEIPT_ROUTES = ["listCompanies", "getCompany"];

async function measure(policy: boolean) {
  const f = await documentsFixture();
  const { batch, file } = await f.importXml();
  await f.t.run(async (ctx) => {
    await ctx.db.patch("apiKeys", f.scope.keyId, { scopes: [...integrationScopes] });
    for (const grant of await ctx.db.query("projectCompanies").collect())
      await ctx.db.patch("projectCompanies", grant._id, { scopes: [...integrationScopes] });
    if (!policy) return;
    await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 1,
      filesBytes: 1e12,
      databaseBytes: 1e12,
      freeMonthlyCents: 1e9,
      allocatedFilesBytes: 0,
      allocatedDatabaseBytes: 0,
      allocatedFreeMonthlyCents: 0,
      admissionsUntil: Date.now() + 86_400_000,
      evidence: "synthetic-rest-reads",
      updatedAt: Date.now(),
    });
    await ctx.db.insert("usagePlans", {
      organizationId: f.scope.organizationId,
      catalogTier: "free",
      name: "Prova",
      startsAt: 0,
      endsAt: null,
      limits: PLATFORM_PLANS.free.limits,
      concurrency: 1,
      capacity: { ...PLATFORM_PLANS.free.capacity, restReads: 1e6 },
      version: 1,
      updatedAt: Date.now(),
    });
  });
  const operation = await f.t.run((ctx) => ctx.db.query("operations").first());
  // A route without its record here answers its refusal, after the same admission.
  const values: Record<string, string> = {
    documentId: file.documentId!,
    versionId: file.versionId!,
    importId: batch.importId,
    fileId: batch.fileIds[0]!,
    operationId: operation!._id,
    companyId: f.scope.companyId,
    cnpj: (await f.t.run((ctx) => ctx.db.get("companies", f.scope.companyId)))!.cnpj,
  };
  /** Digits of each reference catalog's code. */
  const digits: Record<string, number> = {
    getMunicipality: 7,
    getNcm: 8,
    getCfop: 4,
    getCstIbsCbs: 3,
    listCstIbsCbsClassifications: 3,
    getCClassTrib: 6,
    getCCredPres: 2,
  };
  // The organization's first charge also creates its totals, once; it is no route's own cost.
  expect((await f.request("/v1/companies", "GET")).status).toBe(200);
  const results = [];
  for (const [name, route] of reads) {
    vi.setSystemTime(Date.now() + 60_000); // A full bucket for each route.
    const path = route.path.replace(/\{(\w+)\}/g, (_, key: string) =>
      key === "code" ? "1".repeat(digits[name]!) : (values[key] ?? "a".repeat(32)),
    );
    const query = (route.input as unknown as { shape: { query: { shape: object } } }).shape.query
      .shape;
    const search = new URLSearchParams(
      ["companyId", "endpointId", ...(name === "documentItems" ? ["versionId"] : [])]
        .filter((key) => key in query)
        .map((key) => [key, values[key] ?? "a".repeat(32)]),
    );
    const ledger = transactionLedger(f.t);
    try {
      const response = await f.request(`${path}${search.size ? `?${search}` : ""}`, "GET");
      const transactions = await ledger.finish(f.t);
      const written = transactions.flatMap((tx) =>
        tx.writes.filter((w) => !w.rolledBack).map((w) => ({ by: nameOf(tx), table: w.table })),
      );
      results.push({
        policy,
        route: name,
        status: response.status,
        functions: transactions.map(nameOf),
        written,
      });
    } finally {
      ledger.stop();
    }
  }
  const out = process.env.FNFE_REST_READS_OUT;
  if (out) for (const result of results) appendFileSync(out, `${JSON.stringify(result)}\n`);
  return results;
}

it.each([
  [false, LIMITS.rowsPerRead, LIMITS.rowsPerReceiptRead],
  [true, LIMITS.rowsPerReadWithPolicy, LIMITS.rowsPerReceiptReadWithPolicy],
])(
  "cada leitura REST grava só o que o contrato de admissão pede (cobrança ligada: %s)",
  async (policy, limit, receiptLimit) => {
    const results = await measure(policy);
    expect(results).toHaveLength(reads.length);
    // The whole read counts, with nothing set aside: admission, route and telemetry.
    const over = results.filter(
      ({ route, written }) =>
        written.length > (RECEIPT_ROUTES.includes(route) ? receiptLimit : limit),
    );
    expect(over.map(({ route, written }) => ({ route, written }))).toEqual([]);
  },
  120_000,
);

// A file before this one in the same worker can leave its import worker running (#1193).
it("a leitura medida não conta o worker de importação de outro banco do processo", async () => {
  const f = await documentsFixture();
  const other = await documentsFixture();
  await other.importXml();
  using worker = transactionLedger(other.t);
  using read = transactionLedger(f.t);
  const response = f.get();
  vi.advanceTimersByTime(1); // The other database's worker is due: it writes while the read runs.
  await other.t.finishInProgressScheduledFunctions();
  expect((await response).status).toBe(200);
  const wrote = (txs: LedgerTransaction[]) => [
    ...new Set(txs.filter((tx) => tx.writes.some((w) => !w.rolledBack)).map(nameOf)),
  ];
  expect(wrote(await read.finish(f.t)).sort()).toEqual([
    "component:rateLimiter",
    "observability:recordRequest",
  ]);
  expect(wrote(await worker.finish(other.t))).toContain("component:importPool/batchWorker");
});
