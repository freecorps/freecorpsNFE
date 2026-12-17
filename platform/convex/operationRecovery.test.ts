import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { LEASE_MS } from "./lib/operationValues";
import { OPERATION_STALL_GRACE } from "./lib/operationRecovery";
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
  };
}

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
