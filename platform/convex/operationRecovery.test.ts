import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { LEASE_MS, RECOVERY_BATCH } from "./lib/operationValues";
import {
  OPERATION_STALL_GRACE,
  RECOVERY_SWEEP_CONTINUE,
  RECOVERY_SWEEP_INTERVAL,
} from "./lib/operationRecovery";
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import * as operationsModule from "./operations";
import { platformTest } from "../../tests/helpers/platform";

/**
 * The recovery sweep of the operations and their Freecorps alerts (#667): the chain that backs up
 * each operation's watchdog, the alert of a pause where the protocol gave up and of a stalled
 * watchdog, and a repeated sweep that changes nothing.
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
    BETTER_AUTH_SECRET: "synthetic-operation-recovery-secret",
  }))
    vi.stubEnv(k, value);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const task = {
  name: "proof.import",
  workload: "import" as const,
  scope: "documents:import" as const,
  executor: "testing/operationTransport:execute",
  reconciler: "testing/operationTransport:reconcile",
  checkpoint: "testing/operationProof:checkpoint",
};

async function fixture(overrides: Parameters<typeof platformTest>[0] = {}) {
  const t = platformTest(overrides);
  const keyHash = await hashApiKey(`fnfe_${"b".repeat(43)}`);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash,
    suffix: crypto.randomUUID(),
  });
  const args = {
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    companyId: scope.companyId,
    environment: "sandbox" as const,
    keyHash,
    key: "recovery-1",
    request: '{"a":1}',
    task,
  };
  const { operationId } = await t.mutation(internal.operations.reserve, args);
  const inspect = async () =>
    (await t.query(internal.testing.operationProof.inspect, { operationId })).operation!;
  /** A claimed attempt that began its effect: the request may have left. */
  const calling = async () => {
    const op = (await t.mutation(internal.operations.claim, { operationId, generation: 1 }))!;
    const token = { operationId, generation: op.generation, fence: op.fence };
    expect(await t.mutation(internal.operations.beginEffect, token)).toBe(true);
    return token;
  };
  const sweepRow = () => t.run((ctx) => ctx.db.query("operationRecovery").unique());
  /** Delivers the run the row names, as the scheduler would. */
  const sweep = async () => {
    const row = (await sweepRow())!;
    await t.mutation(internal.operations.sweep, { generation: row.generation });
    return (await sweepRow())!;
  };
  const alerts = () =>
    t.run(async (ctx) =>
      (await ctx.db.query("captureAlerts").collect()).map((a) => ({
        kind: a.kind,
        code: a.code ?? null,
        operationId: a.operationId ?? null,
        companyId: a.companyId,
      })),
    );
  const audit = () =>
    t.run(async (ctx) =>
      (await ctx.db.query("operationAudit").collect()).filter((a) => a.operationId === operationId),
    );
  /** The run the row names is pending, `delay` after the last sweep, and is the row's generation. */
  const scheduledNext = async (delay: number) => {
    const row = (await sweepRow())!;
    const job = row.scheduledId
      ? await t.run((ctx) => ctx.db.system.get("_scheduled_functions", row.scheduledId!))
      : null;
    return (
      job?.state.kind === "pending" &&
      job.args[0].generation === row.generation &&
      Math.abs(job.scheduledTime - (row.sweptAt! + delay)) < 5
    );
  };
  return {
    t,
    scope,
    operationId,
    inspect,
    calling,
    sweepRow,
    sweep,
    alerts,
    audit,
    scheduledNext,
  };
}

it("agendar uma operação arma a varredura uma vez, que para sozinha quando nada tem data de recuperação", async () => {
  const f = await fixture();
  const armed = (await f.sweepRow())!;
  expect(armed.generation).toBe(1);
  const job = await f.t.run((ctx) => ctx.db.system.get("_scheduled_functions", armed.scheduledId!));
  expect(job).toMatchObject({ name: "operations:sweep", state: { kind: "pending" } });
  // A second operation finds the run pending and arms nothing.
  await f.t.mutation(internal.operations.reserve, {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    keyHash: await hashApiKey(`fnfe_${"b".repeat(43)}`),
    key: "recovery-2",
    request: '{"a":2}',
    task,
  });
  expect((await f.sweepRow())!).toMatchObject({ generation: 1, scheduledId: armed.scheduledId });
  // While an operation still has a recovery date, each run schedules the next one.
  expect(await f.sweep()).toMatchObject({ generation: 2, sweptAt: expect.any(Number) });
  expect(await f.scheduledNext(RECOVERY_SWEEP_INTERVAL)).toBe(true);
  // A run of another generation does nothing.
  await f.t.mutation(internal.operations.sweep, { generation: 1 });
  expect((await f.sweepRow())!.generation).toBe(2);
  // Nothing left to recover: the chain stops instead of polling an idle deployment.
  await f.t.run(async (ctx) => {
    for (const op of await ctx.db.query("operations").collect())
      await ctx.db.patch("operations", op._id, { state: "succeeded", recoveryAt: undefined });
  });
  const stopped = await f.sweep();
  expect(stopped.generation).toBe(3);
  expect(stopped.scheduledId).toBeUndefined();
  // A new operation arms it again.
  await f.t.mutation(internal.operations.reserve, {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    keyHash: await hashApiKey(`fnfe_${"b".repeat(43)}`),
    key: "recovery-3",
    request: '{"a":3}',
    task,
  });
  expect((await f.sweepRow())!).toMatchObject({ generation: 4, scheduledId: expect.any(String) });
});

it("cadeia parada: a varredura recupera a operação cujo watchdog não voltou, sem repetir o efeito incerto, e avisa uma vez", async () => {
  const f = await fixture();
  await f.calling();
  const running = await f.inspect();
  expect(running).toMatchObject({ state: "running", stage: "calling" });
  // The action vanished without a callback, and the watchdog the claim scheduled at the end of
  // the lease was lost as well. Nothing revisits the operation but the sweep.
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.setSystemTime(running.recoveryAt! + OPERATION_STALL_GRACE + 1);
  await f.sweep();
  const recovered = await f.inspect();
  // The request may have left: the operation reconciles, it never runs the executor again.
  expect(recovered).toMatchObject({
    state: "reconciling",
    uncertain: true,
    code: "EXECUTION_LOST",
    attempts: running.attempts,
    generation: running.generation + 1,
  });
  expect(await f.alerts()).toEqual([
    {
      kind: "operation_stalled",
      code: null,
      operationId: f.operationId,
      companyId: f.scope.companyId,
    },
  ]);
  const logged = warnings.mock.calls.map(([line]) => JSON.parse(String(line)));
  expect(logged).toContainEqual(
    expect.objectContaining({
      type: "operation_stalled",
      operationId: f.operationId,
      state: "running",
      stage: "calling",
    }),
  );
  // Within the grace, a due operation is recovered as the watchdog would, without an alert.
  const g = await fixture();
  await g.calling();
  vi.setSystemTime((await g.inspect()).recoveryAt! + 1);
  await g.sweep();
  expect(await g.inspect()).toMatchObject({ state: "reconciling", uncertain: true });
  expect(await g.alerts()).toEqual([]);
});

it("varredura repetida não altera a operação recuperada nem duplica alerta, auditoria ou agendamento", async () => {
  const f = await fixture();
  await f.calling();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.setSystemTime((await f.inspect()).recoveryAt! + OPERATION_STALL_GRACE + 1);
  await f.sweep();
  const once = await f.inspect();
  const audited = (await f.audit()).length;
  const scheduled = await f.t.run(
    async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length,
  );
  // The same sweep again, and the recovery batch delivered twice: nothing is due any more.
  expect(await f.t.mutation(internal.operations.recoverBatch, {})).toBe(0);
  await f.sweep();
  expect(await f.t.mutation(internal.operations.recoverBatch, {})).toBe(0);
  expect(await f.inspect()).toEqual(once);
  expect((await f.audit()).length).toBe(audited);
  expect((await f.alerts()).length).toBe(1);
  // Only the chain's next run was added.
  expect(
    await f.t.run(
      async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length,
    ),
  ).toBe(scheduled + 1);
  // The operation's own watchdog, arriving late, finds it recovered and does nothing either.
  await f.t.mutation(internal.operations.recoverOne, { operationId: f.operationId });
  expect(await f.inspect()).toEqual(once);
});

it("lote cheio continua logo; uma operação cuja recuperação lança é pulada sem travar as outras", async () => {
  const f = await fixture();
  const op = await f.inspect();
  const { _id, _creationTime, ...data } = op;
  await f.t.run(async (ctx) => {
    for (let i = 0; i < RECOVERY_BATCH + 3; i++)
      await ctx.db.insert("operations", {
        ...data,
        workId: undefined,
        recoveryAt: Date.now(),
        nextAttemptAt: Date.now(),
      });
  });
  await f.sweep();
  expect(await f.scheduledNext(RECOVERY_SWEEP_CONTINUE)).toBe(true);
  // An unexpected record: a duplicate attempt row makes this operation's recovery throw.
  const g = await fixture();
  await g.calling();
  const attempt = await g.t.run(async (ctx) =>
    (await ctx.db.query("operationAttempts").collect()).find(
      (a) => a.operationId === g.operationId,
    ),
  );
  const { _id: attemptId, _creationTime: _attemptCreated, ...attemptData } = attempt!;
  await g.t.run((ctx) => ctx.db.insert("operationAttempts", attemptData));
  // A sound operation due at the same time, behind the broken one in the index.
  const broken = await g.inspect();
  const { _id: brokenId, _creationTime: _brokenCreated, ...brokenData } = broken;
  const soundId = await g.t.run((ctx) =>
    ctx.db.insert("operations", {
      ...brokenData,
      state: "retry_wait",
      stage: "ready",
      workId: undefined,
      recoveryAt: broken.recoveryAt! + 1,
    }),
  );
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // Both are stalled too: the broken one gets one alert for the incident, the failure.
  vi.setSystemTime(broken.recoveryAt! + OPERATION_STALL_GRACE + 2);
  const swept = await g.sweep();
  // The batch itself did not fail: the sound operation was recovered.
  expect(swept.failingSince).toBeUndefined();
  const sound = await g.t.run((ctx) => ctx.db.get("operations", soundId));
  expect(sound!.recoveryAt!).toBeGreaterThan(Date.now());
  // The broken one was rolled back alone and moved a sweep interval ahead, off the head.
  expect(await g.inspect()).toMatchObject({
    _id: brokenId,
    state: "running",
    generation: 1,
    recoveryAt: Date.now() + RECOVERY_SWEEP_INTERVAL,
  });
  const brokenAlerts = async () =>
    (await g.alerts()).filter((alert) => alert.operationId === g.operationId);
  expect(await brokenAlerts()).toEqual([
    {
      kind: "operation_stalled",
      code: "RECOVERY_FAILED",
      operationId: g.operationId,
      companyId: g.scope.companyId,
    },
  ]);
  expect((await g.alerts()).map((alert) => alert.operationId)).toContain(soundId);
  expect(errors.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    expect.objectContaining({
      type: "operation_recovery_error",
      operationId: g.operationId,
      error: expect.stringContaining("unique()"),
    }),
  ]);
  // Failing again at the next sweep is the same alert; repaired, it is recovered.
  vi.setSystemTime(Date.now() + RECOVERY_SWEEP_INTERVAL);
  await g.sweep();
  expect((await brokenAlerts()).length).toBe(1);
  await g.t.run(async (ctx) => {
    const rows = (await ctx.db.query("operationAttempts").collect()).filter(
      (a) => a.operationId === g.operationId && a._id !== attemptId,
    );
    for (const row of rows) await ctx.db.delete("operationAttempts", row._id);
  });
  vi.setSystemTime(Date.now() + RECOVERY_SWEEP_INTERVAL);
  await g.sweep();
  expect(await g.inspect()).toMatchObject({ state: "reconciling", uncertain: true });
});

it("lote que lança inteiro ainda agenda a próxima varredura e registra a sequência de falhas", async () => {
  const failing = internalMutation({
    args: {},
    returns: v.number(),
    handler: () => {
      throw new Error("synthetic batch failure");
    },
  });
  const f = await fixture({
    "../../platform/convex/operations.ts": async () => ({
      ...operationsModule,
      recoverBatch: failing,
    }),
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await f.sweep()).toMatchObject({ generation: 2, failingSince: 1 });
  expect(await f.scheduledNext(RECOVERY_SWEEP_INTERVAL)).toBe(true);
  expect(await f.sweep()).toMatchObject({ generation: 3, failingSince: 1 });
  expect(await f.scheduledNext(RECOVERY_SWEEP_INTERVAL)).toBe(true);
  expect(errors.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    expect.objectContaining({ type: "operation_recovery_error", generation: 1, failingSince: 1 }),
    expect.objectContaining({ type: "operation_recovery_error", generation: 2, failingSince: 1 }),
  ]);
});

it("operação pausada porque o protocolo desistiu avisa a Freecorps uma vez; pausa decidida pelo cliente não", async () => {
  const f = await fixture();
  // Without a reconciler, an uncertain outcome pauses with RECONCILIATION_REQUIRED.
  await f.t.run((ctx) =>
    ctx.db.patch("operations", f.operationId, { task: { ...task, reconciler: undefined } }),
  );
  const token = await f.calling();
  await f.t.mutation(internal.operations.recordOutcome, {
    ...token,
    outcome: { kind: "uncertain", code: "TIMEOUT" },
  });
  const paused = await f.inspect();
  expect(paused).toMatchObject({ state: "paused", code: "RECONCILIATION_REQUIRED" });
  expect(await f.alerts()).toEqual([
    {
      kind: "operation_paused",
      code: "RECONCILIATION_REQUIRED",
      operationId: f.operationId,
      companyId: f.scope.companyId,
    },
  ]);
  // A paused operation has no recovery date: the sweep never touches it nor alerts again.
  expect(paused.recoveryAt).toBeUndefined();
  vi.setSystemTime(Date.now() + LEASE_MS * 10);
  await f.sweep();
  expect(await f.inspect()).toEqual(paused);
  expect((await f.alerts()).length).toBe(1);
  // A pause the customer asked for is theirs to resume: no Freecorps alert.
  const g = await fixture();
  const op = await g.inspect();
  await g.t.mutation(internal.operationRest.control, {
    keyHash: await hashApiKey(`fnfe_${"b".repeat(43)}`),
    environment: "sandbox",
    id: g.operationId,
    action: "pause",
    expectedGeneration: op.generation,
  });
  expect(await g.inspect()).toMatchObject({ state: "paused", code: "PAUSED_BY_USER" });
  expect(await g.alerts()).toEqual([]);
});

it("organização em encerramento não recebe alerta de operação: o purge já esvazia os alertas", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch("operations", f.operationId, { task: { ...task, reconciler: undefined } }),
  );
  await f.calling();
  await f.t.run((ctx) =>
    ctx.db.insert("organizationClosures", {
      organizationId: f.scope.organizationId,
      state: "purged",
      requestedAt: Date.now(),
      exportUntil: Date.now(),
      purgeBy: Date.now(),
      generation: 1,
    }),
  );
  // Its watchdog stopped and the request may have left: the sweep pauses it for reconciliation,
  // and neither the stall nor the pause alerts.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.setSystemTime((await f.inspect()).recoveryAt! + OPERATION_STALL_GRACE + 1);
  await f.sweep();
  expect(await f.inspect()).toMatchObject({ state: "paused", code: "RECONCILIATION_REQUIRED" });
  expect(await f.alerts()).toEqual([]);
});

it("pausa por tentativas esgotadas avisa com o código e a operação", async () => {
  const f = await fixture();
  await f.t.run((ctx) => ctx.db.patch("operations", f.operationId, { attempts: 6 }));
  expect(
    await f.t.mutation(internal.operations.claim, { operationId: f.operationId, generation: 1 }),
  ).toBeNull();
  expect(await f.alerts()).toEqual([
    {
      kind: "operation_paused",
      code: "ATTEMPTS_EXHAUSTED",
      operationId: f.operationId,
      companyId: f.scope.companyId,
    },
  ]);
});
