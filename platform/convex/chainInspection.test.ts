import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { CHAIN_STALL_GRACE, redactedError } from "./lib/chainGuard";
import { requestCleanup } from "./lib/importCore";
import { UPLOAD_TTL } from "./lib/importValues";
import { defaultThresholds } from "./lib/operationalMetrics";
import { armRetention } from "./lib/operationalRetention";
import { armRecoverySweep } from "./lib/operationRecovery";
import * as coldTierModule from "./coldTier";
import * as importUploadModule from "./importUpload";
import * as observabilityModule from "./observability";
import * as telemetryRetentionModule from "./telemetryRetention";
import { platformTest } from "../../tests/helpers/platform";

/**
 * The self-rescheduling chains that could stop on one exception (#679): the monitor evaluation,
 * the orphan-upload cleanup and the telemetry retention. An exception provoked in each run still
 * leaves the next run scheduled; a chain stopped anyway (a date long past, no run coming) is armed
 * again by the recovery sweep's inspection, and by the next request that would arm it.
 */
beforeEach(() => {
  vi.useFakeTimers();
  for (const [k, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5190",
    CONVEX_SITE_URL: "http://127.0.0.1:3239",
    BETTER_AUTH_SECRET: "synthetic-chain-inspection-secret",
  }))
    vi.stubEnv(k, value);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** A run that throws, in place of the module's work, with any arguments. */
const failing = internalMutation({
  args: {
    organizationId: v.optional(v.string()),
    monitorId: v.optional(v.string()),
    generation: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.null(),
  handler: () => {
    throw new Error("synthetic chain failure");
  },
});

async function fixture(overrides: Parameters<typeof platformTest>[0] = {}) {
  const t = platformTest(overrides);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${"c".repeat(43)}`),
    suffix: crypto.randomUUID(),
  });
  const job = (id: Id<"_scheduled_functions"> | undefined) =>
    id ? t.run((ctx) => ctx.db.system.get("_scheduled_functions", id)) : null;
  const errors = () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    return () =>
      spy.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
  };
  return { t, scope, job, errors };
}
type F = Awaited<ReturnType<typeof fixture>>;

async function enabledMonitor(f: F) {
  return f.t.run(async (ctx) => {
    const owner = (await ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_state", (q) =>
        q.eq("organizationId", f.scope.organizationId).eq("state", "active"),
      )
      .first())!;
    return ctx.db.insert("operationalMonitors", {
      organizationId: f.scope.organizationId,
      projectId: f.scope.projectId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      ownerMembershipId: owner._id,
      enabled: true,
      notify: false,
      thresholds: defaultThresholds,
      generation: 1,
      metrics: [],
      createdAt: Date.now(),
    });
  });
}
const monitorRun = (f: F, monitorId: Id<"operationalMonitors">) =>
  f.t.run((ctx) =>
    ctx.db
      .query("operationalMonitorRuns")
      .withIndex("by_monitorId", (q) => q.eq("monitorId", monitorId))
      .unique(),
  );
const cleanupRow = (f: F) => f.t.run((ctx) => ctx.db.query("importMaintenance").unique());
const retentionRow = (f: F) => f.t.run((ctx) => ctx.db.query("operationalRetention").unique());

it("avaliação de monitor que lança ainda agenda a próxima e registra a falha", async () => {
  const f = await fixture({
    "../../platform/convex/observability.ts": async () => ({
      ...observabilityModule,
      evaluateMonitor: failing,
    }),
  });
  const logged = f.errors();
  const monitorId = await enabledMonitor(f);
  await f.t.mutation(internal.observability.evaluate, { monitorId, generation: 1 });
  const first = (await monitorRun(f, monitorId))!;
  expect(first.tick).toBe(1);
  expect(await f.job(first.scheduledId)).toMatchObject({ state: { kind: "pending" } });
  // The scheduled tick runs and throws again: the chain goes on.
  await f.t.mutation(internal.observability.evaluate, { monitorId, generation: 1, tick: 1 });
  const second = (await monitorRun(f, monitorId))!;
  expect(second.tick).toBe(2);
  expect(await f.job(second.scheduledId)).toMatchObject({
    name: "observability:evaluate",
    state: { kind: "pending" },
  });
  expect(logged()).toEqual([
    expect.objectContaining({ type: "chain_error", chain: "monitor", target: monitorId }),
    expect.objectContaining({ type: "chain_error", chain: "monitor", target: monitorId }),
  ]);
  expect(JSON.stringify(logged())).not.toContain(f.scope.organizationId);
});

it("limpeza de uploads que lança mantém a janela e agenda a próxima", async () => {
  const f = await fixture({
    "../../platform/convex/importUpload.ts": async () => ({
      ...importUploadModule,
      cleanupPage: failing,
    }),
  });
  const logged = f.errors();
  await f.t.run((ctx) => requestCleanup(ctx, Date.now()));
  const armed = (await cleanupRow(f))!;
  expect(await f.job(armed.scheduledId)).toMatchObject({ state: { kind: "pending" } });
  vi.setSystemTime(armed.nextAt!);
  await f.t.mutation(internal.importUpload.cleanup, {});
  const after = (await cleanupRow(f))!;
  expect(after).toMatchObject({
    lastSweptAt: armed.lastSweptAt,
    requestedUntil: armed.requestedUntil,
    nextAt: Date.now() + UPLOAD_TTL,
  });
  expect(after.scheduledId).not.toBe(armed.scheduledId);
  expect(await f.job(after.scheduledId)).toMatchObject({
    name: "importUpload:cleanup",
    state: { kind: "pending" },
  });
  expect(logged()).toEqual([
    expect.objectContaining({ type: "chain_error", chain: "upload_cleanup" }),
  ]);
});

it("retenção de telemetria que lança é armada de novo uma hora depois", async () => {
  const f = await fixture({
    "../../platform/convex/telemetryRetention.ts": async () => ({
      ...telemetryRetentionModule,
      compact: failing,
    }),
  });
  const logged = f.errors();
  const organizationId = f.scope.organizationId;
  await f.t.run((ctx) => armRetention(ctx, organizationId, Date.now() + 1000));
  const armed = (await retentionRow(f))!;
  vi.setSystemTime(armed.nextAt);
  expect(
    await f.t.mutation(internal.telemetryRetention.sweep, {
      organizationId,
      generation: armed.generation,
    }),
  ).toBe(0);
  const after = (await retentionRow(f))!;
  expect(after.nextAt).toBe(Date.now() + 60 * 60_000);
  expect(await f.job(after.scheduledId)).toMatchObject({
    name: "telemetryRetention:sweep",
    args: [{ organizationId, generation: after.generation }],
    state: { kind: "pending" },
  });
  expect(logged()).toEqual([
    expect.objectContaining({ type: "chain_error", chain: "telemetry_retention" }),
  ]);
});

it("cadeia parada sem execução à vista é armada de novo pela inspeção da varredura; a viva fica", async () => {
  const f = await fixture();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const monitorId = await enabledMonitor(f);
  const organizationId = f.scope.organizationId;
  await f.t.run(async (ctx) => {
    await requestCleanup(ctx, Date.now());
    await armRetention(ctx, organizationId, Date.now() + 1000);
    await armRecoverySweep(ctx);
  });
  await f.t.mutation(internal.observability.evaluate, { monitorId, generation: 1 });
  const before = {
    run: (await monitorRun(f, monitorId))!,
    cleanup: (await cleanupRow(f))!,
    retention: (await retentionRow(f))!,
  };
  // All three alive: the inspection changes nothing.
  const sweepRow = () => f.t.run((ctx) => ctx.db.query("operationRecovery").unique());
  const sweep = async () =>
    f.t.mutation(internal.operations.sweep, { generation: (await sweepRow())!.generation });
  await sweep();
  expect(warn).not.toHaveBeenCalled();
  // No operation has a recovery date, but the monitor chain keeps the sweep going.
  expect(await f.job((await sweepRow())!.scheduledId)).toMatchObject({
    name: "operations:sweep",
    state: { kind: "pending" },
  });
  // Their runs vanish (a run that failed outside its `try`, before #679) and the dates pass.
  await f.t.run(async (ctx) => {
    for (const id of [
      before.run.scheduledId,
      before.cleanup.scheduledId!,
      before.retention.scheduledId,
    ])
      await ctx.scheduler.cancel(id);
  });
  vi.setSystemTime(before.cleanup.nextAt! + CHAIN_STALL_GRACE + 1);
  const stoppedAt = Date.now();
  await sweep();
  const run = (await monitorRun(f, monitorId))!;
  const cleanup = (await cleanupRow(f))!;
  const retention = (await retentionRow(f))!;
  expect(run.tick).toBe(before.run.tick + 1);
  for (const id of [run.scheduledId, cleanup.scheduledId!, retention.scheduledId])
    expect(await f.job(id)).toMatchObject({ state: { kind: "pending" } });
  // Run again right away, from where the last committed run left the window.
  expect(cleanup.lastSweptAt).toBe(before.cleanup.lastSweptAt);
  expect(cleanup.nextAt! - stoppedAt).toBeLessThan(1000);
  expect(retention.generation).toBe(before.retention.generation + 1);
  const chains = warn.mock.calls.map(([line]) => String(JSON.parse(String(line)).chain));
  expect(new Set(chains)).toEqual(new Set(["monitor", "telemetry_retention", "upload_cleanup"]));
  expect(chains.length).toBe(3);
});

it("vigia da camada fria que lança não desfaz o que a inspeção armou", async () => {
  const f = await fixture({
    "../../platform/convex/coldTier.ts": async () => ({ ...coldTierModule, watch: failing }),
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const logged = f.errors();
  await f.t.run(async (ctx) => {
    await requestCleanup(ctx, Date.now());
    await armRecoverySweep(ctx);
  });
  const cleanup = (await cleanupRow(f))!;
  await f.t.run((ctx) => ctx.scheduler.cancel(cleanup.scheduledId!));
  vi.setSystemTime(cleanup.nextAt! + CHAIN_STALL_GRACE + 1);
  expect(await f.t.mutation(internal.chainInspection.inspect, {})).toEqual({ rearmed: 1 });
  expect(await f.job((await cleanupRow(f))!.scheduledId)).toMatchObject({
    state: { kind: "pending" },
  });
  expect(logged()).toEqual([
    expect.objectContaining({ type: "chain_inspection_error", chain: "cold_tier" }),
  ]);
});

it("pedido seguinte arma de novo a limpeza e a retenção paradas, sem esperar a varredura", async () => {
  const f = await fixture();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const organizationId = f.scope.organizationId;
  await f.t.run(async (ctx) => {
    await requestCleanup(ctx, Date.now());
    await armRetention(ctx, organizationId, Date.now() + 1000);
  });
  const cleanup = (await cleanupRow(f))!;
  const retention = (await retentionRow(f))!;
  await f.t.run(async (ctx) => {
    await ctx.scheduler.cancel(cleanup.scheduledId!);
    await ctx.scheduler.cancel(retention.scheduledId);
  });
  vi.setSystemTime(cleanup.nextAt! + CHAIN_STALL_GRACE + 1);
  // Before #679 both returned here: an earlier `nextAt` was taken for a live chain.
  await f.t.run(async (ctx) => {
    await requestCleanup(ctx, cleanup.requestedUntil);
    await armRetention(ctx, organizationId, Date.now() + 86_400_000);
  });
  const rearmedCleanup = (await cleanupRow(f))!;
  const rearmedRetention = (await retentionRow(f))!;
  expect(rearmedCleanup.nextAt).toBe(Date.now());
  expect(await f.job(rearmedCleanup.scheduledId)).toMatchObject({ state: { kind: "pending" } });
  expect(rearmedRetention).toMatchObject({
    nextAt: Date.now(),
    generation: retention.generation + 1,
  });
  expect(await f.job(rearmedRetention.scheduledId)).toMatchObject({ state: { kind: "pending" } });
});

it("run de monitor desligado por patch é apagado pela inspeção e não prende a varredura", async () => {
  const f = await fixture();
  const monitorId = await enabledMonitor(f);
  await f.t.mutation(internal.observability.evaluate, { monitorId, generation: 1 });
  await f.t.run(async (ctx) => {
    await ctx.db.patch("operationalMonitors", monitorId, { enabled: false });
    await armRecoverySweep(ctx);
  });
  const row = (await f.t.run((ctx) => ctx.db.query("operationRecovery").unique()))!;
  await f.t.mutation(internal.operations.sweep, { generation: row.generation });
  expect(await monitorRun(f, monitorId)).toBeNull();
  // The next sweep finds no operation and no monitor chain: it stops.
  const after = (await f.t.run((ctx) => ctx.db.query("operationRecovery").unique()))!;
  await f.t.mutation(internal.operations.sweep, { generation: after.generation });
  expect((await f.t.run((ctx) => ctx.db.query("operationRecovery").unique()))!.scheduledId).toBe(
    undefined,
  );
});

it("o erro no log não leva CNPJ nem chave de acesso, com letras ou sem (#1374)", () => {
  for (const secret of [
    "11222333000181",
    "12.ABC.345/0001-88",
    "12ABC345000188",
    "35503082211222333000181000000000000126100000000001",
    "35503082212ABC345000188000000000004226080000000012",
  ]) {
    const line = redactedError(new Error(`Falha em ${secret} ao gravar`));
    expect(line).toMatch(/^Error: Falha em \S*\[cnpj\]\S* ao gravar$/);
    expect(line).not.toMatch(/ABC|\d{11}/);
  }
  expect(redactedError(new Error("ISSUANCE_TRANSPORT_DISABLED"))).toBe(
    "Error: ISSUANCE_TRANSPORT_DISABLED",
  );
});
