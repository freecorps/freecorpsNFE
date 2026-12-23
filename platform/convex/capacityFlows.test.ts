import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import {
  capacityTotal,
  getCapacityUsage,
  insertFiscal,
  insertVersionItems,
} from "./lib/capacityCore";
import { fixture, actor } from "../../tests/helpers/export-fixture";
import type { Doc } from "./_generated/dataModel";
import { createHash } from "node:crypto";

beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5201",
    CONVEX_SITE_URL: "http://127.0.0.1:3261",
    BETTER_AUTH_SECRET: "synthetic-capacity-flows",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function activate(
  f: Awaited<ReturnType<typeof fixture>>,
  overrides: Partial<NonNullable<Doc<"usagePlans">["capacity"]>> = {},
) {
  return f.t.run(async (ctx) => {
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
      admissionsUntil: Date.now() + 86400000,
      evidence: "synthetic-capacity-flows",
      updatedAt: Date.now(),
    });
    return ctx.db.insert("usagePlans", {
      organizationId: f.scope.organizationId,
      catalogTier: "free",
      name: "Prova",
      startsAt: 0,
      endsAt: null,
      limits: PLATFORM_PLANS.free.limits,
      concurrency: 1,
      capacity: { ...PLATFORM_PLANS.free.capacity, ...overrides },
      version: 1,
      updatedAt: Date.now(),
    });
  });
}

it("download REST e console debita cada transferência no mesmo saldo, antes de entregar bytes", async () => {
  const f = await fixture();
  const person = await actor(f);
  const artifact = (await f.t.run((ctx) =>
    ctx.db
      .query("documentArtifacts")
      .withIndex("by_documentId", (q) => q.eq("documentId", f.documentId))
      .first(),
  ))!;
  const ticket = await person.client.mutation(api.documentDownloads.ticket, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    artifactId: artifact._id,
  });
  await activate(f, { downloadsBytes: f.bytes.length * 2 });
  const path = `/v1/document-artifacts/${artifact._id}/original?companyId=${f.scope.companyId}`;
  const rest = await f.request(path);
  expect(rest.status).toBe(200);
  expect(new Uint8Array(await rest.arrayBuffer())).toEqual(new Uint8Array(f.bytes));
  const consoleDownload = await f.t.fetch("/v1/document-download", {
    headers: { Origin: "http://localhost:5201", "X-Download-Token": ticket.token },
  });
  expect(consoleDownload.status).toBe(200);
  expect(new Uint8Array(await consoleDownload.arrayBuffer())).toEqual(new Uint8Array(f.bytes));
  const refused = await f.request(path);
  expect(refused.status).toBe(429);
  expect((await refused.json()).error.code).toBe("RATE_LIMITED");
  expect(
    await f.t.run((ctx) =>
      capacityTotal(ctx, f.scope.organizationId, "downloadsBytes", Date.now()),
    ),
  ).toMatchObject({ committed: f.bytes.length * 2, reserved: 0 });
});

it("exportação reserva antes da geração, confirma tamanho real e expiração libera só arquivo temporário", async () => {
  const f = await fixture();
  const before = (await f.t.run((ctx) => getCapacityUsage(ctx, f.scope.organizationId))).totals
    .filesBytes!.committed;
  // The original stock is completely full; the export has a separate temporary allowance.
  await activate(f, { exportsCount: 1, filesBytes: before });
  const job = await f.create();
  expect((await f.create()).id).toBe(job.id);
  expect((await f.finish(job.id)).state).toBe("succeeded");
  const part = (await f.t.run((ctx) =>
    ctx.db
      .query("exportParts")
      .withIndex("by_exportId_and_sequence", (q) => q.eq("exportId", job.id))
      .first(),
  ))!;
  expect(
    await f.t.run((ctx) => capacityTotal(ctx, f.scope.organizationId, "exportsCount", Date.now())),
  ).toMatchObject({ committed: 1, reserved: 0 });
  expect(
    await f.t.run((ctx) => capacityTotal(ctx, f.scope.organizationId, "exportsBytes", Date.now())),
  ).toMatchObject({ committed: part.size, reserved: 0 });
  expect(
    await f.t.run((ctx) => capacityTotal(ctx, f.scope.organizationId, "filesBytes", Date.now())),
  ).toMatchObject({ committed: before, reserved: 0 });
  expect(
    await f.t.run((ctx) =>
      capacityTotal(ctx, f.scope.organizationId, "temporaryBytes", Date.now()),
    ),
  ).toMatchObject({ committed: part.size, reserved: 0 });
  const denied = await f.request(
    "/v1/exports",
    "POST",
    { companyId: f.scope.companyId, documentId: f.documentId },
    "second-export",
  );
  expect(denied.status).toBe(429);
  const token = await f.ticket(part._id);
  expect((await f.download(token)).status).toBe(200);
  expect(
    await f.t.run((ctx) =>
      capacityTotal(ctx, f.scope.organizationId, "downloadsBytes", Date.now()),
    ),
  ).toMatchObject({ committed: part.size });
  vi.setSystemTime(Date.now() + 86400001);
  await f.t.mutation(internal.exports.expire, { exportId: job.id });
  expect(
    await f.t.run((ctx) => capacityTotal(ctx, f.scope.organizationId, "filesBytes", Date.now())),
  ).toMatchObject({ committed: before, reserved: 0 });
  expect(
    await f.t.run((ctx) =>
      capacityTotal(ctx, f.scope.organizationId, "temporaryBytes", Date.now()),
    ),
  ).toMatchObject({ committed: 0, reserved: 0 });
});

it("com a política ligada, admissões simultâneas reservam estoque na admissão e param no limite (#559)", async () => {
  const f = await fixture();
  const before = (await f.t.run((ctx) => getCapacityUsage(ctx, f.scope.organizationId))).totals
    .filesBytes!.committed;
  await activate(f, { filesBytes: before + 30 });
  const body = {
    companyId: f.scope.companyId,
    files: [{ name: "nota.xml", size: 10, sha256: "a".repeat(64) }],
  };
  const statuses = await Promise.all(
    Array.from(
      { length: 8 },
      async (_, i) => (await f.request("/v1/imports", "POST", body, `gated-${i}`)).status,
    ),
  );
  expect(statuses.filter((s) => s === 200)).toHaveLength(3);
  expect(statuses.filter((s) => s === 429)).toHaveLength(5);
  expect(
    await f.t.run((ctx) => capacityTotal(ctx, f.scope.organizationId, "filesBytes", Date.now())),
  ).toMatchObject({ committed: before, reserved: 30 });
});

it("importação admitida antes do vencimento conclui versões e itens após a virada do mês", async () => {
  vi.setSystemTime(new Date("2026-10-31T23:59:59Z"));
  const f = await fixture();
  const planId = await activate(f);
  await f.t.run((ctx) =>
    ctx.db.patch("usagePlans", planId, { endsAt: Date.parse("2026-11-01T00:00:00Z") }),
  );
  const reserved = await f.request(
    "/v1/imports",
    "POST",
    {
      companyId: f.scope.companyId,
      files: [
        {
          name: "reenvio.xml",
          size: f.bytes.length,
          sha256: createHash("sha256").update(f.bytes).digest("hex"),
        },
      ],
    },
    "month-crossing",
  );
  expect(reserved.status).toBe(200);
  const batch = (await reserved.json()).data;
  const upload = (
    await (
      await f.request(`/v1/imports/${batch.importId}/files/${batch.fileIds[0]}/upload`, "POST")
    ).json()
  ).data;
  expect(
    (
      await f.t.fetch("/v1/import-upload", {
        method: "POST",
        headers: { "X-Upload-Token": upload.token },
        body: new Uint8Array(f.bytes),
      })
    ).status,
  ).toBe(200);
  const confirmed = (
    await (
      await f.request(`/v1/imports/${batch.importId}/files/${batch.fileIds[0]}/confirm`, "POST")
    ).json()
  ).data;
  vi.setSystemTime(new Date("2026-11-01T00:00:01Z"));
  await f.t.action(internal.operationWorker.run, {
    operationId: confirmed.operationId,
    generation: 1,
  });
  expect(await f.t.run((ctx) => ctx.db.get("operations", confirmed.operationId))).toMatchObject({
    state: "succeeded",
  });
  const version = (await f.t.run((ctx) =>
    ctx.db
      .query("documentVersions")
      .withIndex("by_operationId_entryIndex", (q) => q.eq("operationId", confirmed.operationId))
      .first(),
  ))!;
  expect(version.state).toBe("complete");
  expect(version.writtenItems).toBe(version.itemCount);
  expect(version.itemCount).toBeGreaterThan(0);
});

// #661: the upload ticket carries no API key, but the plan still decides the reservation of its
// bytes. A batch reserved while the capacity policy was off reserves them only at the upload; with
// the policy on by then and no plan, the upload answers SCOPE_DENIED (PLAN_REQUIRED), a refusal the
// contract declares for `uploadImport`.

it("um lote de itens soma ao estoque o mesmo que linha a linha, e recusado não deixa nada (#1017)", async () => {
  const f = await fixture();
  const data = ["1", "22", "ação"].map((text) => JSON.stringify({ description: text }));
  const measure = (offset: number, write: "batch" | "rows") =>
    f.t.run(async (ctx) => {
      const version = (await ctx.db.query("documentVersions").first())!;
      const stock = async () =>
        (await getCapacityUsage(ctx, f.scope.organizationId)).totals.databaseBytes!.committed;
      const before = await stock();
      if (write === "batch") await insertVersionItems(ctx, version, offset, data);
      else
        for (const [index, item] of data.entries())
          await insertFiscal(ctx, "documentItems", {
            versionId: version._id,
            position: offset + index,
            data: item,
          });
      const rows = await ctx.db
        .query("documentItems")
        .withIndex("by_versionId_and_position", (q) =>
          q.eq("versionId", version._id).gte("position", offset),
        )
        .collect();
      const sizes = await Promise.all(
        rows.map(
          async (row) =>
            (await ctx.db
              .query("capacityRecords")
              .withIndex("by_organizationId_and_key", (q) =>
                q
                  .eq("organizationId", f.scope.organizationId)
                  .eq("key", `documentItems:${row._id}`),
              )
              .unique())!.size,
        ),
      );
      return {
        items: rows.map((row) => [row.position - offset, row.data]),
        sizes,
        moved: (await stock()) - before,
      };
    });
  const rows = await measure(1000, "rows");
  const batch = await measure(2000, "batch");
  expect(batch).toEqual(rows);
  expect(batch.items).toEqual(data.map((item, index) => [index, item]));
  expect(batch.moved).toBe(batch.sizes.reduce((sum, size) => sum + size, 0));

  await activate(f, { databaseBytes: 1 });
  await expect(measure(3000, "batch")).rejects.toThrow("QUOTA_EXCEEDED");
  expect(
    await f.t.run(async (ctx) =>
      (await ctx.db.query("documentItems").collect()).filter((row) => row.position >= 3000),
    ),
  ).toEqual([]);
});
