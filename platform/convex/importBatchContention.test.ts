import { createHash } from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { fixture as importFixture } from "../../tests/helpers/imports";
import { laneSums } from "../../tests/helpers/capacityLanes";
import { listingCounts } from "../../tests/helpers/listingCount";
import { nfeNumber } from "../../tests/helpers/nfe-numbered";
import { stubBuildSha, usePlatformEnvironment } from "../../tests/helpers/platform";
import { transactionLedger, type LedgerTransaction } from "../../tests/helpers/transactionLedger";

/**
 * A batch of 15 XMLs through REST, the client sending and confirming one file after the other
 * while the workers process the confirmed ones (#652). convex-test serializes transactions, so
 * the ledger shows what each one reads and writes, not conflicts; the conflicts themselves are
 * counted against the local backend by `scripts/proofs/prove-import-batch.mjs`.
 *
 * The client writes each file's row three times (ticket, upload, confirmation). The publication
 * of a file used to read every row of its batch, so each of those writes restarted it; it ran
 * out of retries, and the error named whichever table its last attempt met (`importFiles`,
 * `capacityTotals`, the listing count tree). Now the processing reads only its own file's row
 * and the batch check runs in a transaction of its own.
 *
 * The publication and the projection of every note of one company also wrote the list's count
 * tree (#670): under 16 notes the whole tree is one leaf, so two publications always met there.
 * Now they queue the change (`lib/countQueue.ts`) and only the component's worker writes the tree.
 */
/** Whether `tx` wrote a node of an aggregate tree (`btree`, `btreeNode`). */
const treeWrite = (tx: LedgerTransaction) =>
  tx.writes.some((w) => !w.rolledBack && (w.table === "btree" || w.table === "btreeNode"));
stubBuildSha("a".repeat(40));
usePlatformEnvironment({
  siteUrl: "http://localhost:5191",
  convexSiteUrl: "http://127.0.0.1:3240",
  secret: "synthetic-batch-contention-secret",
  now: Date.UTC(2026, 10, 10, 12),
});

const FILES = 15;
/** The client's transactions: the REST dispatch and the upload. */
const client = (tx: LedgerTransaction) =>
  tx.functions.some((name) => /^(importRest|importUpload):/.test(name));
const fileRows = (tx: LedgerTransaction) =>
  new Set(tx.reads.filter((id) => id.endsWith("importFiles"))).size;
const batchRange = (tx: LedgerTransaction) =>
  tx.ranges.some((range) => range.table === "importFiles" && range.index === "by_importId");

type Fixture = Awaited<ReturnType<typeof importFixture>>;
/** One REST batch of `files`, reserved at once. */
async function reserveBatch(f: Fixture, files: Buffer[]) {
  const reserved = await f.request("/v1/imports", "POST", {
    companyId: f.scope.companyId,
    files: files.map((bytes, i) => ({
      name: `nota-${i}.xml`,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    })),
  });
  expect(reserved.status).toBe(200);
  return (await reserved.json()).data as {
    importId: Id<"imports">;
    fileIds: Id<"importFiles">[];
    reused: boolean;
  };
}
/** The client's ticket, upload and confirmation of file `i`; the file's operation. */
async function send(
  f: Fixture,
  batch: Awaited<ReturnType<typeof reserveBatch>>,
  i: number,
  bytes: Buffer,
) {
  const path = `/v1/imports/${batch.importId}/files/${batch.fileIds[i]}`;
  const ticket = await f.request(`${path}/upload`, "POST", {}, `upload-${i}`);
  const { token } = (await ticket.json()).data as { token: string };
  const upload = await f.t.fetch("/v1/import-upload", {
    method: "POST",
    headers: { "X-Upload-Token": token },
    body: new Uint8Array(bytes),
  });
  expect(upload.status).toBe(200);
  const confirmed = await f.request(`${path}/confirm`, "POST", {}, `confirm-${i}`);
  return ((await confirmed.json()).data as { operationId: Id<"operations"> }).operationId;
}
/** Runs what is due now and within the next 10 s, the workpools' polling included. */
async function settle(f: Fixture) {
  for (let i = 0; i < 40; i++) {
    vi.advanceTimersByTime(i < 20 ? 0 : 500);
    await f.t.finishInProgressScheduledFunctions();
  }
}
const completion = (f: Fixture, importId: Id<"imports">) =>
  f.t.run(async (ctx) => ({
    completedAt: (await ctx.db.get("imports", importId))!.completedAt,
    events: (await ctx.db.query("outboxEvents").collect()).filter(
      (event) => event.type === "import.completed" && event.resourceId === importId,
    ).length,
  }));

it("lote de 15 pela REST: o processamento não lê os arquivos que o cliente ainda envia", async () => {
  const files = Array.from({ length: FILES }, (_, i) => nfeNumber(200 + i));
  const f = await importFixture(files[0]!);
  const batch = await reserveBatch(f, files);
  const ledger = transactionLedger(f.t);
  try {
    const workers: Promise<unknown>[] = [];
    for (const [i, bytes] of files.entries()) {
      const operationId = await send(f, batch, i, bytes);
      // Not awaited: the next file's ticket, upload and confirmation interleave with this one.
      workers.push(f.t.action(internal.operationWorker.run, { operationId, generation: 1 }));
    }
    await Promise.all(workers);
    await settle(f);
    await ledger.finish(f.t);
  } finally {
    ledger.stop();
  }

  const app = ledger.transactions.filter((tx) => tx.component === "" && !tx.rolledBack);
  const checks = app.filter((tx) => tx.functions[0] === "imports:complete");
  const processing = app.filter((tx) => !client(tx) && !checks.includes(tx));
  expect(
    processing.filter((tx) => tx.functions.includes("importProcessing:published")),
  ).toHaveLength(FILES);
  // A transaction that processes a file reads at most that file's row, never the batch's range.
  expect(
    processing
      .filter((tx) => fileRows(tx) > 1 || batchRange(tx))
      .map((tx) => tx.functions.join(" > ")),
  ).toEqual([]);
  // The batch check runs apart, once per file that ended.
  expect(checks).toHaveLength(FILES);

  const summary = await f.result(batch);
  expect(summary.files.map((file) => file.code)).toEqual(files.map(() => "IMPORTED"));
  const state = await f.t.run(async (ctx) => {
    const organizationId = f.scope.organizationId;
    const sum = (rows: { size: number }[]) => rows.reduce((n, row) => n + row.size, 0);
    return {
      documents: (await ctx.db.query("fiscalDocuments").collect()).length,
      operations: (await ctx.db.query("operations").collect()).length,
      stock: laneSums(await ctx.db.query("capacityTotals").collect()).filter(
        (total) => total.organizationId === organizationId && total.period === "stock",
      ),
      files: sum(
        (await ctx.db.query("capacityFiles").collect()).filter(
          (row) => row.organizationId === organizationId,
        ),
      ),
      records: sum(
        (await ctx.db.query("capacityRecords").collect()).filter(
          (row) => row.organizationId === organizationId,
        ),
      ),
    };
  });
  // The batch ends once, after its last file, and each note is one logical document.
  expect(await completion(f, batch.importId)).toEqual({
    completedAt: expect.any(Number),
    events: 1,
  });
  expect(state.documents).toBe(FILES);
  expect(state.operations).toBe(FILES);
  // The stock, summed over its lanes, is exactly what the file and record ledgers count.
  const stock = (metric: string) => state.stock.find((total) => total.metric === metric);
  expect(stock("filesBytes")).toMatchObject({ committed: state.files, reserved: 0 });
  expect(stock("databaseBytes")).toMatchObject({ committed: state.records, reserved: 0 });

  // #670: no transaction of the app writes the count's tree, not even the 15 publications and
  // projections that used to share its one leaf; only the component's worker does.
  expect(app.filter(treeWrite).map((tx) => tx.functions.join(" > "))).toEqual([]);
  expect(ledger.transactions.some((tx) => tx.component !== "" && treeWrite(tx))).toBe(true);
  // Once the queue drains the tree holds exactly the table's listings: each note once.
  const counts = await listingCounts(f.t, f.scope.companyId, "sandbox");
  expect(counts.counted).toEqual(counts.listed);
  expect(counts.counted["*:*"]).toHaveLength(FILES);
}, 120_000);

it("o último arquivo, quando falha de vez, encerra o lote uma vez", async () => {
  const files = [nfeNumber(300), nfeNumber(301)];
  const f = await importFixture(files[0]!);
  const batch = await reserveBatch(f, files);
  // The first file is published while the second is still only reserved: no completion yet.
  const imported = await send(f, batch, 0, files[0]!);
  await f.t.action(internal.operationWorker.run, { operationId: imported, generation: 1 });
  await settle(f);
  expect(await completion(f, batch.importId)).toEqual({ completedAt: undefined, events: 0 });
  // The second fails for good: the failure schedules the check that ends the batch.
  const failed = await send(f, batch, 1, files[1]!);
  const claimed = (await f.t.mutation(internal.operations.claim, {
    operationId: failed,
    generation: 1,
  }))!;
  const token = { operationId: failed, generation: claimed.generation, fence: claimed.fence };
  await f.t.mutation(internal.operations.beginEffect, token);
  await f.t.mutation(internal.operations.recordOutcome, {
    ...token,
    outcome: { kind: "definitive", code: "TASK_FAILED" },
  });
  expect(await completion(f, batch.importId)).toEqual({ completedAt: undefined, events: 0 });
  await settle(f);
  expect(await completion(f, batch.importId)).toEqual({
    completedAt: expect.any(Number),
    events: 1,
  });
  const summary = await f.result(batch);
  expect(summary.files.map((file) => file.state)).toEqual(["succeeded", "failed"]);
}, 120_000);
