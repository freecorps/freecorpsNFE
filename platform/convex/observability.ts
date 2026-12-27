import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { query, mutation, internalMutation, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { companyArchived, refuseArchived } from "./lib/companyArchive";
import {
  deny,
  findMembership,
  requireMembership,
  requireManager,
  limitOrganizationAction,
  boundedPagination,
} from "./lib/organizationAccess";
import { recordAudit, safeToken, DAY } from "./lib/operationalAudit";
import { scopeFields } from "./lib/operationValues";
import { thresholds } from "./lib/observabilitySchema";
import {
  defaultThresholds,
  effectiveThresholds,
  operationalMetrics,
  sameMetrics,
} from "./lib/operationalMetrics";
import { recordActorAccess } from "./accessRecords";
import { addRestRead } from "./lib/restReadTotals";
import { projectGrant } from "./lib/projectAccess";
import { environmentServed } from "./lib/environmentAccess";
import { captureReleaseState } from "./lib/fiscalCaptureRelease";
import { nfseCaptureReleaseState } from "./lib/nfseCaptureRelease";
import { SWITCH_OFF, humanAccess, keyInForce, originOf, recordOrigin } from "./lib/operationAccess";
import { operationSummary } from "./lib/operationValues";
import { effectPossible, fiscalOutcomeMissing, resumeDenial, summary } from "./lib/operationCore";
import { armRetention } from "./lib/operationalRetention";
import { CHAIN_LIMITS, logChainError } from "./lib/chainGuard";
import { armRecoverySweep } from "./lib/operationRecovery";
import { internal } from "./_generated/api";
import {
  cancelPending,
  monitorRun,
  scheduleEvaluation,
  stopMonitor,
  stopMonitorChain,
} from "./lib/monitorChain";

async function manager(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const access = await requireMembership(ctx, organizationId);
  requireManager(access.membership);
  return access;
}
export const operation = query({
  args: { organizationId: v.id("organizations"), operationId: v.id("operations") },
  returns: operationSummary.omit("result").extend({
    /** Why resuming it now would be refused (`resumeDenial`); `null` when it passes or is not paused. */
    resumeDenial: v.union(v.string(), v.null()),
    /** The effect may already have happened: asking for it again could repeat it. */
    effectPossible: v.boolean(),
    /** It failed and left its fiscal request without the tax authority's outcome (`fiscalOutcomeMissing`). */
    noOutcome: v.boolean(),
    /** An integration's operation is paused and resumed only through its API (`requireConsoleRecord`). */
    origin: recordOrigin,
  }),
  handler: async (ctx, a) => {
    const access = await manager(ctx, a.organizationId);
    const op = await ctx.db.get("operations", a.operationId);
    if (!op || op.organizationId !== a.organizationId) return deny("NOT_FOUND");
    await humanAccess(ctx, op, false, access);
    const { result: _result, ...safe } = summary(op);
    return {
      ...safe,
      resumeDenial: op.state === "paused" ? await resumeDenial(ctx, op) : null,
      effectPossible: await effectPossible(ctx, op),
      noOutcome: await fiscalOutcomeMissing(ctx, op),
      origin: await originOf(ctx, op),
    };
  },
});
export const audit = query({
  args: {
    organizationId: v.id("organizations"),
    actor: v.optional(v.string()),
    action: v.optional(v.string()),
    from: v.number(),
    until: v.number(),
    paginationOpts: paginationOptsValidator,
    contextKey: v.string(),
  },
  returns: paginationResultValidator(schema.doc("operationalAudit")),
  handler: async (ctx, a) => {
    await manager(ctx, a.organizationId);
    if (
      !Number.isSafeInteger(a.from) ||
      !Number.isSafeInteger(a.until) ||
      a.until < a.from ||
      a.until - a.from > 366 * DAY ||
      (a.actor && !safeToken(a.actor)) ||
      (a.action && !safeToken(a.action))
    )
      deny("INVALID_REQUEST");
    const table = ctx.db.query("operationalAudit");
    const records =
      a.actor && a.action
        ? table.withIndex("by_organizationId_and_actor_and_action_and_createdAt", (q) =>
            q
              .eq("organizationId", a.organizationId)
              .eq("actor", a.actor!)
              .eq("action", a.action!)
              .gte("createdAt", a.from)
              .lte("createdAt", a.until),
          )
        : a.actor
          ? table.withIndex("by_organizationId_and_actor_and_createdAt", (q) =>
              q
                .eq("organizationId", a.organizationId)
                .eq("actor", a.actor!)
                .gte("createdAt", a.from)
                .lte("createdAt", a.until),
            )
          : a.action
            ? table.withIndex("by_organizationId_and_action_and_createdAt", (q) =>
                q
                  .eq("organizationId", a.organizationId)
                  .eq("action", a.action!)
                  .gte("createdAt", a.from)
                  .lte("createdAt", a.until),
              )
            : table.withIndex("by_organizationId_and_createdAt", (q) =>
                q
                  .eq("organizationId", a.organizationId)
                  .gte("createdAt", a.from)
                  .lte("createdAt", a.until),
              );
    return records.order("desc").paginate({
      ...boundedPagination(a.paginationOpts),
      maximumRowsRead: Math.min(a.paginationOpts.maximumRowsRead ?? 100, 100),
      maximumBytesRead: Math.min(a.paginationOpts.maximumBytesRead ?? 1_048_576, 1_048_576),
    });
  },
});
/**
 * Documents of `restReadTotals` one answer of `readTotals` reads at most: each is a key, route,
 * minute and lane, so it covers fewer minutes when a key reads often.
 */
export const READ_TOTALS_LIMIT = 1000;
const readTotal = v.object({
  keyId: v.id("apiKeys"),
  projectId: v.id("projects"),
  environment: scopeFields.environment,
  route: v.string(),
  count: v.number(),
  durationMs: v.number(),
  maxDurationMs: v.number(),
  firstMinute: v.number(),
  lastMinute: v.number(),
});
/**
 * The successful REST reads of the organization's keys in a period (#641), summed by key and
 * route. It reads the most recent `READ_TOTALS_LIMIT` documents of the period; `capped` says older
 * ones were left out, so the counts are a lower bound.
 */
export const readTotals = query({
  args: {
    organizationId: v.id("organizations"),
    from: v.number(),
    until: v.number(),
    contextKey: v.string(),
  },
  returns: v.object({ totals: v.array(readTotal), capped: v.boolean() }),
  handler: async (ctx, a) => {
    await manager(ctx, a.organizationId);
    if (
      !Number.isSafeInteger(a.from) ||
      !Number.isSafeInteger(a.until) ||
      a.until < a.from ||
      a.until - a.from > 366 * DAY
    )
      deny("INVALID_REQUEST");
    const rows = await ctx.db
      .query("restReadTotals")
      .withIndex("by_organizationId_and_minute", (q) =>
        q.eq("organizationId", a.organizationId).gte("minute", a.from).lte("minute", a.until),
      )
      .order("desc")
      .take(READ_TOTALS_LIMIT + 1);
    const capped = rows.length > READ_TOTALS_LIMIT;
    const totals = new Map<string, Infer<typeof readTotal>>();
    for (const row of rows.slice(0, READ_TOTALS_LIMIT)) {
      const id = `${row.keyId}:${row.projectId}:${row.environment}:${row.route}`;
      const total = totals.get(id);
      if (!total) {
        totals.set(id, {
          keyId: row.keyId,
          projectId: row.projectId,
          environment: row.environment,
          route: row.route,
          count: row.count,
          durationMs: row.durationMs,
          maxDurationMs: row.maxDurationMs,
          firstMinute: row.minute,
          lastMinute: row.minute,
        });
        continue;
      }
      total.count += row.count;
      total.durationMs += row.durationMs;
      total.maxDurationMs = Math.max(total.maxDurationMs, row.maxDurationMs);
      total.firstMinute = Math.min(total.firstMinute, row.minute);
    }
    return { totals: [...totals.values()], capped };
  },
});
export const investigate = query({
  args: { organizationId: v.id("organizations"), reference: v.string(), contextKey: v.string() },
  returns: v.array(schema.doc("operationalAudit")),
  handler: async (ctx, a) => {
    await manager(ctx, a.organizationId);
    if (!safeToken(a.reference)) return [];
    const op = ctx.db.normalizeId("operations", a.reference);
    const [requests, events, operations, targets] = await Promise.all([
      ctx.db
        .query("operationalAudit")
        .withIndex("by_organizationId_and_requestId", (q) =>
          q.eq("organizationId", a.organizationId).eq("requestId", a.reference),
        )
        .take(25),
      ctx.db
        .query("operationalAudit")
        .withIndex("by_organizationId_and_eventId", (q) =>
          q.eq("organizationId", a.organizationId).eq("eventId", a.reference),
        )
        .take(25),
      op
        ? ctx.db
            .query("operationalAudit")
            .withIndex("by_organizationId_and_operationId", (q) =>
              q.eq("organizationId", a.organizationId).eq("operationId", op),
            )
            .take(50)
        : [],
      ctx.db
        .query("operationalAudit")
        .withIndex("by_organizationId_and_target", (q) =>
          q.eq("organizationId", a.organizationId).eq("target", a.reference),
        )
        .take(25),
    ]);
    const linked = [...requests, ...events, ...targets].find((row) => row.operationId)?.operationId;
    const linkedRows =
      linked && linked !== op
        ? await ctx.db
            .query("operationalAudit")
            .withIndex("by_organizationId_and_operationId", (q) =>
              q.eq("organizationId", a.organizationId).eq("operationId", linked),
            )
            .take(50)
        : [];
    const eventIds = [
      ...new Set(
        [...requests, ...operations, ...linkedRows].flatMap((row) =>
          row.eventId ? [row.eventId] : [],
        ),
      ),
    ].slice(0, 5);
    const eventRows = (
      await Promise.all(
        eventIds.map((eventId) =>
          ctx.db
            .query("operationalAudit")
            .withIndex("by_organizationId_and_eventId", (q) =>
              q.eq("organizationId", a.organizationId).eq("eventId", eventId),
            )
            .take(25),
        ),
      )
    ).flat();
    return [
      ...new Map(
        [...requests, ...events, ...operations, ...targets, ...linkedRows, ...eventRows].map(
          (row) => [row._id, row],
        ),
      ).values(),
    ]
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, 100);
  },
});
const resolvedName = v.object({ ref: v.string(), name: v.string() });
/**
 * Resolves audit actors, companies and projects to display names, only inside the requested
 * organization. A reference from another organization, or one that no longer exists, is simply
 * absent from the answer, so the console falls back to a generic label without learning anything.
 */
async function actorName(ctx: QueryCtx, organizationId: Id<"organizations">, actor: string) {
  const split = actor.indexOf(":");
  const prefix = split < 0 ? "" : actor.slice(0, split),
    rest = split < 0 ? actor : actor.slice(split + 1);
  if (prefix === "key") {
    const id = ctx.db.normalizeId("apiKeys", rest);
    const key = id ? await ctx.db.get("apiKeys", id) : null;
    return key?.organizationId === organizationId ? key.name : null;
  }
  if (prefix === "" || prefix === "member" || prefix === "membership") {
    const id = ctx.db.normalizeId("memberships", rest);
    const member = id ? await ctx.db.get("memberships", id) : null;
    if (member) return member.organizationId === organizationId ? member.name : null;
  }
  if (prefix === "" || prefix === "user") {
    const member = await findMembership(ctx, organizationId, rest);
    return member?.name ?? null;
  }
  return null;
}
export const names = query({
  args: {
    organizationId: v.id("organizations"),
    contextKey: v.string(),
    actors: v.array(v.string()),
    companyIds: v.array(v.string()),
    projectIds: v.array(v.string()),
  },
  returns: v.object({
    actors: v.array(resolvedName),
    companies: v.array(resolvedName),
    projects: v.array(resolvedName),
  }),
  handler: async (ctx, a) => {
    await manager(ctx, a.organizationId);
    const unique = (refs: string[]) => [...new Set(refs)].filter((ref) => safeToken(ref));
    const [actors, companyIds, projectIds] = [
      unique(a.actors),
      unique(a.companyIds),
      unique(a.projectIds),
    ];
    if (actors.length > 100 || companyIds.length > 100 || projectIds.length > 100)
      deny("INVALID_REQUEST");
    const named = (ref: string, name: string | null | undefined) => (name ? [{ ref, name }] : []);
    const [actorNames, companies, projects] = await Promise.all([
      Promise.all(
        actors.map(async (ref) => named(ref, await actorName(ctx, a.organizationId, ref))),
      ),
      Promise.all(
        companyIds.map(async (ref) => {
          const id = ctx.db.normalizeId("companies", ref);
          const company = id ? await ctx.db.get("companies", id) : null;
          return named(ref, company?.organizationId === a.organizationId ? company.name : null);
        }),
      ),
      Promise.all(
        projectIds.map(async (ref) => {
          const id = ctx.db.normalizeId("projects", ref);
          const project = id ? await ctx.db.get("projects", id) : null;
          return named(ref, project?.organizationId === a.organizationId ? project.name : null);
        }),
      ),
    ]);
    return { actors: actorNames.flat(), companies: companies.flat(), projects: projects.flat() };
  },
});
export const overview = query({
  args: { organizationId: v.id("organizations"), contextKey: v.string() },
  returns: v.object({
    monitors: v.array(schema.doc("operationalMonitors")),
    alerts: v.array(schema.doc("operationalAlerts")),
    notifications: v.array(schema.doc("operationalNotifications")),
    /** The archived companies of the monitors that are off, which cannot be turned on (#1040). */
    archivedCompanies: v.array(v.id("companies")),
    defaults: thresholds,
  }),
  handler: async (ctx, a) => {
    await manager(ctx, a.organizationId);
    const [monitors, alerts, notifications] = await Promise.all([
      ctx.db
        .query("operationalMonitors")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", a.organizationId))
        .take(20),
      ctx.db
        .query("operationalAlerts")
        .withIndex("by_organizationId_and_state", (q) =>
          q.eq("organizationId", a.organizationId).eq("state", "open"),
        )
        .take(120),
      ctx.db
        .query("operationalNotifications")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", a.organizationId))
        .order("desc")
        .take(20),
    ]);
    const off = new Set(monitors.filter((m) => !m.enabled).map((m) => m.companyId));
    const companies = await Promise.all([...off].map((id) => ctx.db.get("companies", id)));
    const archivedCompanies = companies.flatMap((c) => (c && companyArchived(c) ? [c._id] : []));
    return { monitors, alerts, notifications, archivedCompanies, defaults: defaultThresholds };
  },
});
/**
 * Creates the monitor of a scope, or edits `monitorId`. An edit takes the project, the company and
 * the environment from the stored monitor, never from the caller: the same company and project may
 * have a monitor per environment, often with the same generation, and a page showing the other
 * environment would change the wrong one (#1508). A scope that already has a monitor is a conflict
 * without `monitorId`, also for a page opened before that argument existed.
 */
export const configure = mutation({
  args: {
    ...scopeFields,
    monitorId: v.optional(v.id("operationalMonitors")),
    ownerMembershipId: v.id("memberships"),
    enabled: v.boolean(),
    notify: v.boolean(),
    thresholds,
    expectedGeneration: v.number(),
  },
  returns: v.id("operationalMonitors"),
  handler: async (ctx, { monitorId, ...args }) => {
    const { user } = await manager(ctx, args.organizationId);
    await limitOrganizationAction(ctx, "monitor-configure", args.organizationId);
    const edited = monitorId ? await ctx.db.get("operationalMonitors", monitorId) : null;
    // Removed meanwhile, or of another organization: the same answer for both.
    if (monitorId && edited?.organizationId !== args.organizationId) deny("OPERATION_CONFLICT");
    const a = edited
      ? {
          ...args,
          projectId: edited.projectId,
          companyId: edited.companyId,
          environment: edited.environment,
        }
      : args;
    const [owner, project, company, grant, existing] = await Promise.all([
      ctx.db.get("memberships", a.ownerMembershipId),
      ctx.db.get("projects", a.projectId),
      ctx.db.get("companies", a.companyId),
      projectGrant(ctx, a.projectId, a.companyId),
      ctx.db
        .query("operationalMonitors")
        .withIndex("by_projectId_and_companyId_and_environment", (q) =>
          q
            .eq("projectId", a.projectId)
            .eq("companyId", a.companyId)
            .eq("environment", a.environment),
        )
        .unique(),
    ]);
    // Pausing the monitor as it is still works after the capture release is withdrawn (#1040).
    const pauses =
      existing !== null &&
      !a.enabled &&
      a.ownerMembershipId === existing.ownerMembershipId &&
      a.notify === existing.notify &&
      (Object.keys(a.thresholds) as Array<keyof typeof a.thresholds>).every(
        (kind) => a.thresholds[kind] === existing.thresholds[kind],
      );
    if (
      !owner ||
      owner.organizationId !== a.organizationId ||
      owner.state !== "active" ||
      !["owner", "admin"].includes(owner.role) ||
      project?.organizationId !== a.organizationId ||
      company?.organizationId !== a.organizationId ||
      !grant?.active ||
      !grant.environments.includes(a.environment) ||
      !(await environmentServed(ctx, company, a.environment, pauses ? SWITCH_OFF : "observability"))
    )
      deny("NOT_FOUND");
    if (a.enabled) refuseArchived(company);
    if (
      Object.values(a.thresholds).some((n) => !Number.isSafeInteger(n) || n < 1) ||
      a.thresholds.lease > 100 ||
      a.thresholds.source > 100 ||
      [
        a.thresholds.queue,
        a.thresholds.cursor,
        a.thresholds.webhook,
        a.thresholds.certificate,
      ].some((n) => n > 365 * DAY)
    )
      deny("INVALID_REQUEST");
    if (existing?._id !== monitorId || (existing?.generation ?? 0) !== a.expectedGeneration)
      deny("OPERATION_CONFLICT");
    if (
      !existing &&
      (
        await ctx.db
          .query("operationalMonitors")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", a.organizationId))
          .take(20)
      ).length >= 20
    )
      deny("RATE_LIMITED");
    if (existing) await stopMonitorChain(ctx, existing);
    const { expectedGeneration, ...fields } = a;
    const generation = expectedGeneration + 1;
    const id =
      existing?._id ??
      (await ctx.db.insert("operationalMonitors", {
        ...fields,
        generation,
        metrics: [],
        createdAt: Date.now(),
      }));
    if (existing)
      await ctx.db.patch("operationalMonitors", id, {
        ...fields,
        generation,
        scheduledId: undefined,
        // Pausing one that already stopped keeps the reason the panel shows.
        stopped: pauses ? existing.stopped : undefined,
      });
    if (a.enabled) {
      await scheduleEvaluation(
        ctx,
        { _id: id, organizationId: a.organizationId, generation },
        0,
        null,
      );
      // The recovery sweep inspects the monitor chains while any exists (#679).
      await armRecoverySweep(ctx);
    }
    await recordAudit(ctx, {
      organizationId: a.organizationId,
      projectId: a.projectId,
      companyId: a.companyId,
      environment: a.environment,
      actor: user._id,
      action: "monitor.configured",
      target: id,
    });
    return id;
  },
});
export const remove = mutation({
  args: {
    organizationId: v.id("organizations"),
    monitorId: v.id("operationalMonitors"),
    expectedGeneration: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, a) => {
    const { user } = await manager(ctx, a.organizationId);
    const monitor = await ctx.db.get("operationalMonitors", a.monitorId);
    if (!monitor || monitor.organizationId !== a.organizationId) return deny("NOT_FOUND");
    if (monitor.enabled || monitor.generation !== a.expectedGeneration)
      return deny("OPERATION_CONFLICT");
    await stopMonitorChain(ctx, monitor);
    const alerts = await ctx.db
      .query("operationalAlerts")
      .withIndex("by_monitorId_and_kind", (q) => q.eq("monitorId", monitor._id))
      .take(6);
    for (const alert of alerts) await ctx.db.delete("operationalAlerts", alert._id);
    await ctx.db.delete("operationalMonitors", monitor._id);
    await recordAudit(ctx, {
      ...monitor,
      actor: user._id,
      action: "monitor.removed",
      target: monitor._id,
    });
    return null;
  },
});
export const evaluate = internalMutation({
  args: {
    monitorId: v.id("operationalMonitors"),
    generation: v.number(),
    /**
     * The chain's tick this evaluation was scheduled with (#571). Absent on an evaluation
     * scheduled before #571 or called by hand: that one takes the chain over, cancelling the
     * evaluation already scheduled, so there is still one chain.
     */
    tick: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, a) => {
    const monitor = await ctx.db.get("operationalMonitors", a.monitorId);
    if (!monitor?.enabled || monitor.generation !== a.generation) return null;
    const run = await monitorRun(ctx, monitor._id);
    // Each invocation consumes its tick; duplicate or stale scheduled invocations are no-ops.
    if (a.tick !== undefined && run?.tick !== a.tick) return null;
    if (a.tick === undefined) {
      await cancelPending(ctx, run?.scheduledId);
      await cancelPending(ctx, monitor.scheduledId);
    }
    const now = Date.now();
    // The evaluation is a subtransaction (#679): an exception rolls back only its writes, and the
    // next evaluation is still scheduled below, so a failing minute never ends the chain.
    let outcome: "stopped" | "evaluated" | "failed";
    try {
      outcome = await ctx.runMutation(
        internal.observability.evaluateMonitor,
        { monitorId: monitor._id, generation: monitor.generation, now },
        { transactionLimits: CHAIN_LIMITS },
      );
    } catch (thrown) {
      outcome = "failed";
      logChainError("monitor", monitor._id, thrown);
    }
    if (outcome === "stopped") return null;
    await scheduleEvaluation(ctx, monitor, 60_000, run, now);
    return null;
  },
});
/**
 * One evaluation of a monitor, called only by `evaluate` as a subtransaction: `stopped` when the
 * monitor lost its access (the chain ends here), otherwise its alerts are written.
 */
export const evaluateMonitor = internalMutation({
  args: { monitorId: v.id("operationalMonitors"), generation: v.number(), now: v.number() },
  returns: v.union(v.literal("stopped"), v.literal("evaluated")),
  handler: async (ctx, a) => {
    const monitor = await ctx.db.get("operationalMonitors", a.monitorId);
    if (!monitor?.enabled || monitor.generation !== a.generation) return "stopped";
    const owner = await ctx.db.get("memberships", monitor.ownerMembershipId);
    const project = await ctx.db.get("projects", monitor.projectId);
    const grant = await projectGrant(ctx, monitor.projectId, monitor.companyId);
    const company = await ctx.db.get("companies", monitor.companyId);
    const archived = !!company && companyArchived(company);
    const served =
      !!company &&
      !archived &&
      (await environmentServed(ctx, company, monitor.environment, "observability"));
    if (
      !served ||
      !owner ||
      owner.state !== "active" ||
      !["owner", "admin"].includes(owner.role) ||
      owner.organizationId !== monitor.organizationId ||
      project?.state !== "active" ||
      !grant?.active ||
      !grant.environments.includes(monitor.environment)
    ) {
      // The panel says why the monitor stopped (#422). Archiving comes first: it withdraws the
      // releases too, and that would hide the cause (#1040). Then the withdrawn capture, only when
      // Produção is no longer served to the company: the issuance alone still serves it, and what
      // stopped the monitor was the owner, the project or the grant (#1244). When both happened,
      // the capture prevails, because the monitor cannot be turned on before Produção is served again.
      const code = archived
        ? "COMPANY_ARCHIVED"
        : company &&
            !served &&
            monitor.environment === "production" &&
            ((await captureReleaseState(ctx, company)) === "withdrawn" ||
              (await nfseCaptureReleaseState(ctx, company)) === "withdrawn")
          ? "CAPTURE_RELEASE_WITHDRAWN"
          : "ACCESS_REVOKED";
      await stopMonitor(ctx, monitor, code, "system");
      return "stopped";
    }
    const now = a.now,
      metrics = await operationalMetrics(ctx, monitor, now),
      limits = await effectiveThresholds(ctx, monitor);
    for (const sample of metrics) {
      const threshold = limits[sample.kind];
      if (sample.value === null) continue;
      const firing =
        sample.kind === "certificate" ? sample.value <= threshold : sample.value >= threshold;
      const previous = await ctx.db
        .query("operationalAlerts")
        .withIndex("by_monitorId_and_kind", (q) =>
          q.eq("monitorId", monitor._id).eq("kind", sample.kind),
        )
        .unique();
      if (!firing && sample.capped) continue; // A truncated observation cannot prove recovery.
      if (!firing && previous?.state !== "open") continue;
      if (firing && previous?.state === "open") {
        // An open alert is rewritten only when it says something else (#571): the panel reads
        // it, and a time metric that only aged would run the panel again every minute.
        if (
          previous.target !== sample.target ||
          previous.threshold !== threshold ||
          (sample.anchor === undefined && previous.value !== sample.value)
        )
          await ctx.db.patch("operationalAlerts", previous._id, {
            value: sample.value,
            target: sample.target,
            threshold,
          });
        continue;
      }
      const state = firing ? ("open" as const) : ("recovered" as const);
      const notify =
        monitor.notify &&
        (state === "recovered"
          ? previous?.notifiedOpen === true
          : !previous || now - previous.lastNotifiedAt >= 3_600_000);
      const fields = {
        state,
        value: sample.value,
        threshold,
        target: sample.target,
        openedAt: firing ? now : previous!.openedAt,
        recoveredAt: firing ? undefined : now,
        occurrences: (previous?.occurrences ?? 0) + Number(firing),
        lastNotifiedAt: notify ? now : (previous?.lastNotifiedAt ?? 0),
        notifiedOpen: firing && notify,
      };
      const alertId =
        previous?._id ??
        (await ctx.db.insert("operationalAlerts", {
          monitorId: monitor._id,
          organizationId: monitor.organizationId,
          kind: sample.kind,
          ...fields,
        }));
      if (previous) await ctx.db.patch("operationalAlerts", previous._id, fields);
      if (notify) {
        await ctx.db.insert("operationalNotifications", {
          organizationId: monitor.organizationId,
          monitorId: monitor._id,
          alertId,
          transition: state,
          createdAt: now,
          expiresAt: now + 30 * DAY,
        });
        await armRetention(ctx, monitor.organizationId, now + 30 * DAY);
      }
      await recordAudit(ctx, {
        organizationId: monitor.organizationId,
        projectId: monitor.projectId,
        companyId: monitor.companyId,
        environment: monitor.environment,
        actor: "system",
        action: `alert.${state}`,
        target: alertId,
        code: sample.kind,
      });
    }
    // The monitor, which the panel reads, changes only with its metrics (#571); the tick and
    // the time of this evaluation go to the run.
    if (!sameMetrics(monitor.metrics, metrics))
      await ctx.db.patch("operationalMonitors", monitor._id, {
        metrics,
        checkedAt: now,
        scheduledId: undefined,
      });
    return "evaluated";
  },
});
/**
 * The one write after a REST call with an API key (#568): the access record of the signed client
 * address and the request's telemetry. The transport passes the key the admission query resolved
 * (`usage.restAdmissionScope`) instead of the secret. The access record is kept for every admitted
 * call, as the admission kept it before; the telemetry only while the key is still in force
 * (`keyInForce`): nothing for a key revoked during the call or for an organization archived or
 * closing. References stay inside the key's organization, project, environment and grants.
 *
 * The telemetry (#641): a row in `operationalAudit` for an error (status >= 400), a response that
 * carries an `operationId` or `eventId`, and any call that is not a read; a successful read
 * without a reference only adds to `restReadTotals`, by key, route and minute.
 */
export const recordRequest = internalMutation({
  args: {
    keyId: v.id("apiKeys"),
    organizationId: v.id("organizations"),
    /** The client address the Worker signed; absent on direct calls outside the installation. */
    ip: v.optional(v.string()),
    requestId: v.string(),
    route: v.string(),
    status: v.number(),
    durationMs: v.number(),
    /** A `GET`: when it succeeds without a reference, it is only summed (#641). */
    read: v.boolean(),
    operationId: v.optional(v.string()),
    eventId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, a) => {
    if (a.ip) await recordActorAccess(ctx, `key:${a.keyId}`, a.ip);
    let key;
    try {
      key = await keyInForce(ctx, await ctx.db.get("apiKeys", a.keyId));
    } catch {
      return null;
    }
    if (key.organizationId !== a.organizationId) return null;
    if (a.read && a.status < 400 && !a.operationId && !a.eventId) {
      await addRestRead(ctx, key, a);
      return null;
    }
    let operationId: Id<"operations"> | undefined;
    if (a.status < 400 && a.operationId) {
      const id = ctx.db.normalizeId("operations", a.operationId);
      const operation = id ? await ctx.db.get("operations", id) : null;
      if (
        operation?.organizationId === key.organizationId &&
        operation.projectId === key.projectId &&
        operation.environment === key.environment &&
        key.companyIds.includes(operation.companyId)
      )
        operationId = operation._id;
    }
    let eventId: string | undefined;
    if (a.status < 400 && a.eventId && safeToken(a.eventId, 36)) {
      const event = await ctx.db
        .query("operationalAudit")
        .withIndex("by_organizationId_and_eventId", (q) =>
          q.eq("organizationId", key.organizationId).eq("eventId", a.eventId!),
        )
        .take(25);
      if (
        event.some(
          (row) =>
            row.projectId === key.projectId &&
            row.environment === key.environment &&
            row.companyId &&
            key.companyIds.includes(row.companyId),
        )
      )
        eventId = a.eventId;
    }
    await recordAudit(ctx, {
      organizationId: key.organizationId,
      projectId: key.projectId,
      environment: key.environment,
      actor: `key:${key._id}`,
      action: `http.${a.route}`,
      target: operationId ?? key.projectId,
      requestId: a.requestId,
      operationId,
      eventId,
      status: a.status,
      durationMs: a.durationMs,
    });
    return null;
  },
});
