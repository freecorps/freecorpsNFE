import { vi } from "vite-plus/test";
import { api } from "../../platform/convex/_generated/api";
import type { Id } from "../../platform/convex/_generated/dataModel";
import { captureReleaseState } from "../../platform/convex/lib/fiscalCaptureRelease";
import { issuanceReleaseState } from "../../platform/convex/lib/issuanceRelease";
import { nfseCaptureReleaseState } from "../../platform/convex/lib/nfseCaptureRelease";
import { defaultThresholds } from "../../platform/convex/lib/operationalMetrics";
import { person, type PlatformTest } from "./platform";
import { pick, siteFixture } from "./siteCapture";

/**
 * A company with everything archiving turns off (#1040): the three fiscal releases, the captures
 * and a monitor. Synthetic; nothing here reaches a tax authority.
 */
const SWITCHES = [
  "FNFE_CAPTURE_FISCAL",
  "FNFE_CAPTURE_NFSE_FISCAL",
  "FNFE_ISSUANCE_FISCAL",
] as const;
export const switches = (on: boolean) => {
  for (const name of SWITCHES) vi.stubEnv(name, on ? "enabled" : undefined);
};

/** The recorded NFS-e capture and issuance releases of a company, as each `enable` leaves them. */
export const recordReleases = (
  t: PlatformTest,
  company: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
  state: { on: boolean; blocked: boolean } = { on: true, blocked: false },
) =>
  t.run(async (ctx) => {
    const common = {
      ...company,
      blocked: state.blocked,
      actor: "member:synthetic",
      reason: "Liberação sintética",
      version: 1,
    };
    const eventId = await ctx.db.insert("nfseCaptureReleaseEvents", {
      ...company,
      version: 1,
      kind: "console_release",
      previous: null,
      released: state.on,
      blocked: state.blocked,
      minIntervalHours: 3,
      reason: common.reason,
      buildSha: null,
      deployment: "",
      createdAt: Date.now(),
    });
    await ctx.db.insert("nfseCaptureReleases", {
      ...common,
      released: state.on,
      releasedBefore: true,
      minIntervalHours: 3,
      updatedAt: Date.now(),
      eventId,
    });
    await ctx.db.insert("issuanceGates", {
      ...common,
      production: state.on,
      releasedBefore: true,
      updatedAt: Date.now(),
    });
  });
export const states = (t: PlatformTest, companyId: Id<"companies">) =>
  t.run(async (ctx) => {
    const company = (await ctx.db.get("companies", companyId))!;
    return [
      await captureReleaseState(ctx, company),
      await nfseCaptureReleaseState(ctx, company),
      await issuanceReleaseState(ctx, company),
    ];
  });
/** Everything the stop may write, to prove that a call wrote nothing. */
export const snapshot = (t: PlatformTest) =>
  t.run(async (ctx) => ({
    releases: [
      await ctx.db.query("captureReleases").collect(),
      await ctx.db.query("nfseCaptureReleases").collect(),
      await ctx.db.query("issuanceGates").collect(),
    ],
    events: [
      await ctx.db.query("captureReleaseEvents").collect(),
      await ctx.db.query("nfseCaptureReleaseEvents").collect(),
      await ctx.db.query("issuanceGateEvents").collect(),
    ],
    streams: await ctx.db.query("captureStreams").collect(),
    operations: await ctx.db.query("operations").collect(),
    audit: await ctx.db.query("operationalAudit").collect(),
    captureAudit: await ctx.db.query("captureAudit").collect(),
    monitors: await ctx.db.query("operationalMonitors").collect(),
    monitorRuns: await ctx.db.query("operationalMonitorRuns").collect(),
    outbox: await ctx.db.query("outboxEvents").collect(),
    scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).length,
  }));

/**
 * A company on the site with the three releases, an integration's production NF-e capture, and
 * the other three captures a company can have, each running its own queued operation, and a
 * monitor.
 */
export async function everything() {
  const f = await siteFixture();
  switches(true);
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  await recordReleases(f.t, ids);
  const production = (await f.command("production", "activate")).id;
  const others = await f.t.run(async (ctx) => {
    const stream = (await ctx.db.get("captureStreams", production))!;
    const op = (await ctx.db.get("operations", stream.operationId!))!;
    const { workId: _w, ...base } = pick(op);
    const made: Id<"captureStreams">[] = [];
    for (const [environment, service, state] of [
      ["sandbox", "nfe-distribution", "active"],
      ["sandbox", "cte-distribution", "attention"],
      ["production", "cte-distribution", "active"],
    ] as const) {
      const id = await ctx.db.insert("captureStreams", {
        ...pick(stream),
        environment,
        service,
        state,
        operationId: undefined,
      });
      const operationId = await ctx.db.insert("operations", {
        ...base,
        environment,
        request: JSON.stringify({ streamId: id, version: stream.version }),
      });
      await ctx.db.patch("captureStreams", id, { operationId });
      made.push(id);
    }
    return made;
  });
  const monitorId = await owner.mutation(api.observability.configure, {
    ...ids,
    projectId: f.scope.projectId,
    environment: "sandbox",
    ownerMembershipId: owner.membershipId,
    enabled: true,
    notify: false,
    thresholds: defaultThresholds,
    expectedGeneration: 0,
  });
  return { f, owner, ids, production, others, monitorId };
}
