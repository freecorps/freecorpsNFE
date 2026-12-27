import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { errorMail } from "./platformErrors";
import { platformTest, usePlatformEnvironment } from "../../tests/helpers/platform";

/**
 * #1365: each batch of a closure's purge schedules the next, so one that throws stops the chain.
 * The recovery sweep, another chain, tells the operator once the deadline passes; it deletes and
 * schedules nothing of the purge. The scheduler waits for the test: each run is called by hand.
 */
const NOW = Date.UTC(2026, 11, 1, 12);
const MINUTE = 60_000;
usePlatformEnvironment({
  siteUrl: "http://localhost:5211",
  convexSiteUrl: "http://127.0.0.1:3271",
  secret: "synthetic-closure-overdue",
  now: NOW,
});
// The hosted profile, with the operation's address, so the alert has an e-mail to send.
beforeEach(() => {
  for (const [name, value] of Object.entries({
    APP_ENV: "installation",
    EMAIL_MODE: "mail",
    WEBHOOK_MODE: "https",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: "e".repeat(64),
    SITE_URL: "https://console.operator.invalid",
    CONVEX_SITE_URL: "https://api.operator.invalid",
    API_URL: "https://rest.operator.invalid",
    MAIL_API_URL: "https://mail.development.invalid",
    MAIL_API_KEY: "synthetic-email-token-0123456789",
    ACCOUNT_EMAIL_FROM: "nao-responda@operator.invalid",
    ACCOUNT_EMAIL_RECIPIENTS: "pessoa@operator.invalid",
    FNFE_CAPTURE_ALERT_EMAIL: "operacao@operator.invalid",
  }))
    vi.stubEnv(name, value);
});
afterEach(() => vi.restoreAllMocks());

async function fixture() {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const t = platformTest();
  const close = async (slug: string) => {
    const organizationId = await t.run((ctx) =>
      ctx.db.insert("organizations", {
        name: "Organização sintética do vigia",
        slug,
        ownerCount: 1,
        memberCount: 1,
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    const outcome = await t.mutation(internal.organizationClosure.closeByOperator, {
      organizationId,
      actor: "operacao-sintetica",
      reason: "Encerramento sintético da issue #1365",
    });
    if (!("purgeBy" in outcome)) throw new Error("closure refused");
    return { organizationId, ...outcome };
  };
  const closure = (organizationId: Id<"organizations">) =>
    t.run(
      async (ctx) =>
        (await ctx.db
          .query("organizationClosures")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
          .unique())!,
    );
  /** The run the closure names, as the scheduler would deliver it. */
  const purge = async (organizationId: Id<"organizations">) => {
    const { _id: closureId, generation } = await closure(organizationId);
    await t.mutation(internal.organizationClosure.purge, { closureId, generation });
  };
  /** The state a batch that threw leaves: rolled back, with its job over. */
  const breakPurge = async (organizationId: Id<"organizations">) => {
    const { scheduledId } = await closure(organizationId);
    await t.run((ctx) => ctx.scheduler.cancel(scheduledId!));
  };
  const errors = () => t.run((ctx) => ctx.db.query("platformErrors").collect());
  const sweepRow = () => t.run((ctx) => ctx.db.query("operationRecovery").unique());
  const sweep = async () => {
    const { generation } = (await sweepRow())!;
    await t.mutation(internal.operations.sweep, { generation });
    return (await sweepRow())!;
  };
  const waiting = async () => (await t.query(internal.operatorSummary.stopped, {})).closures;
  return { t, close, closure, purge, breakPurge, errors, sweepRow, sweep, waiting };
}

it("o expurgo parado avisa depois do prazo, uma vez e sem dado de cliente, e o aviso cessa quando ele termina", async () => {
  const f = await fixture();
  const { organizationId, purgeBy } = await f.close("vigia-sintetico");
  await f.breakPurge(organizationId);
  const stopped = await f.closure(organizationId);
  // The closure schedules the look at its own deadline, apart from the purge's chain.
  const due = await f.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name === "chainInspection:closureDue",
    ),
  );
  expect(due.map((job) => [job.scheduledTime, job.state.kind])).toEqual([[purgeBy, "pending"]]);
  vi.setSystemTime(purgeBy - MINUTE);
  await f.t.mutation(internal.chainInspection.closureDue, {});
  expect(await f.sweepRow()).toBeNull();
  expect(await f.t.mutation(internal.chainInspection.closures, {})).toBe(false);
  expect(await f.errors()).toEqual([]);
  expect(await f.waiting()).toEqual({ count: 1, capped: false, oldestAt: purgeBy });

  // Nothing else runs in this deployment: that date arms the sweep, and the sweep goes on.
  vi.setSystemTime(purgeBy);
  await f.t.mutation(internal.chainInspection.closureDue, {});
  expect((await f.sweep()).scheduledId).toBeDefined();
  const [alert, ...others] = await f.errors();
  expect(others).toEqual([]);
  expect(alert).toMatchObject({
    channel: "server",
    kind: "ClosurePurgeOverdue",
    where: "organizationClosure:purge",
    count: 1,
    delivery: "pending",
  });
  const mails = () =>
    f.t.run(
      async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
          (job) => job.name === "platformErrors:deliver",
        ).length,
    );
  expect(await mails()).toBe(1);
  const told = JSON.stringify([alert, errorMail(alert!)]);
  for (const secret of [organizationId, stopped._id, "vigia-sintetico", "sintética do vigia"])
    expect(told).not.toContain(secret);
  // The next sweeps keep looking: the same alert, and the purge is left as it was.
  vi.setSystemTime(purgeBy + 5 * MINUTE);
  expect((await f.sweep()).scheduledId).toBeDefined();
  expect(await f.errors()).toEqual([expect.objectContaining({ _id: alert!._id, count: 2 })]);
  expect(await mails()).toBe(1);
  expect(await f.closure(organizationId)).toEqual(stopped);

  // Started again by the operator, the purge ends, and so do the alert and the sweep.
  await f.t.mutation(internal.retentionRecovery.recover, { phase: 0, cursor: null });
  await f.purge(organizationId);
  expect((await f.closure(organizationId)).state).toBe("purged");
  vi.setSystemTime(purgeBy + 10 * MINUTE);
  expect((await f.sweep()).scheduledId).toBeUndefined();
  expect(await f.errors()).toEqual([expect.objectContaining({ count: 2 })]);
  expect(await f.waiting()).toEqual({ count: 0, capped: false, oldestAt: null });
});

it("cada expurgo parado tem o próprio aviso, com o estado ainda em expurgo ou antes do primeiro lote", async () => {
  const f = await fixture();
  const first = await f.close("vigia-um");
  vi.setSystemTime(NOW + 60 * MINUTE);
  const second = await f.close("vigia-dois");
  const row = await f.closure(second.organizationId);
  await f.t.run((ctx) => ctx.db.patch("organizationClosures", row._id, { state: "purging" }));
  vi.setSystemTime(first.purgeBy);
  await f.t.mutation(internal.chainInspection.closureDue, {});
  await f.sweep();
  expect(await f.errors()).toHaveLength(1);
  vi.setSystemTime(second.purgeBy);
  await f.sweep();
  expect((await f.errors()).map((error) => error.count)).toEqual([2, 1]);
});

it("o expurgo que termina no prazo não arma a varredura nem avisa", async () => {
  const f = await fixture();
  const { organizationId, exportUntil, purgeBy } = await f.close("vigia-em-dia");
  vi.setSystemTime(exportUntil);
  await f.purge(organizationId);
  expect((await f.closure(organizationId)).state).toBe("purged");
  vi.setSystemTime(purgeBy);
  await f.t.mutation(internal.chainInspection.closureDue, {});
  expect(await f.sweepRow()).toBeNull();
  expect(await f.errors()).toEqual([]);
});
