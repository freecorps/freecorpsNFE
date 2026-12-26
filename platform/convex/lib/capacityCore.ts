import { ConvexError, getDocumentSize, type Value } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { WithoutSystemFields } from "convex/server";
import { deny, type CustodyOption } from "./organizationAccess";
import { planEnded } from "./usageValues";
import { quotaPeriod } from "./quotaPeriod";
import { capacityMetric } from "./capacitySchema";
import { archiveStatus, assertOrganizationHot } from "./coldArchiveCore";
import { countRowWrite, listingBefore } from "./listingCount";
import { deploymentSwitches } from "../environment";

type Metric = typeof capacityMetric.type;
type Capacity = {
  filesBytes: number;
  databaseBytes: number;
  companies: number;
  members: number;
  projects: number;
  downloadsBytes: number;
  exportsCount: number;
  exportsBytes: number;
  restReads: number;
};
const stock = (metric: Metric) =>
  metric === "filesBytes" || metric === "databaseBytes" || metric === "temporaryBytes";
const planMetric = (metric: Metric) => (metric === "temporaryBytes" ? "exportsBytes" : metric);
async function assertCapacityWritable(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  restoringInventory = false,
  options: CustodyOption = {},
) {
  if (options.archived === "allowed") return;
  if (restoringInventory && (await archiveStatus(ctx, organizationId))?.state === "restoring")
    return;
  await assertOrganizationHot(ctx, organizationId);
}
export const capacityPolicy = async (ctx: QueryCtx) =>
  (
    await ctx.db
      .query("platformPlanSettings")
      .withIndex("by_key", (q) => q.eq("key", "platform"))
      .unique()
  )?.enabled === true;
export const capacityAccount = (ctx: QueryCtx, organizationId: Id<"organizations">) =>
  ctx.db
    .query("capacityAccounts")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
type PlanRow = Doc<"usagePlans"> | null;
const planRow = (ctx: QueryCtx, organizationId: Id<"organizations">) =>
  ctx.db
    .query("usagePlans")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
/**
 * The key a capacity metric counts under at `now`: the fixed `stock` for the stock metrics, the
 * only key that is not a period, or the quota period of the organization's plan row (ADR 0012,
 * section 2), read by the caller in its transaction.
 */
export const capacityPeriod = (metric: Metric, plan: PlanRow, now: number) =>
  stock(metric) ? "stock" : quotaPeriod(plan, now).key;
/**
 * A total is split in `CAPACITY_LANES` rows (#579), so concurrent writers of one organization
 * write different documents instead of all serializing on one row. Lane 0 is the row without
 * `lane`: every total written before the lanes. The total is the sum of the lanes.
 */
export const CAPACITY_LANES = 16;
/**
 * `FNFE_CAPACITY_LANES=off` sends every new write to lane 0 and sets nothing aside, while reads
 * keep summing every lane: the first step of a rollback (`capacityLanes.foldLanes`,
 * docs/plataforma/USAGE.md).
 */
export const capacityLanesEnabled = () => deploymentSwitches().capacityLanes;
const laneField = (lane: number) => (lane ? lane : undefined);
const transactionLanes = new WeakMap<object, number>();
/**
 * One lane per transaction, drawn once: every total the transaction moves, and the check that
 * precedes the move, use the same lane, so a transaction reads and writes one row per total.
 * Which lane is used never changes a total.
 */
export function capacityLane(ctx: QueryCtx) {
  if (!capacityLanesEnabled()) return 0;
  let lane = transactionLanes.get(ctx.db);
  if (lane === undefined) {
    lane = Math.floor(Math.random() * CAPACITY_LANES);
    transactionLanes.set(ctx.db, lane);
  }
  return lane;
}
const laneRow = (
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  period: string,
  metric: Metric,
  lane: number,
) =>
  ctx.db
    .query("capacityTotals")
    .withIndex("by_organizationId_and_period_and_metric_and_lane", (q) =>
      q
        .eq("organizationId", organizationId)
        .eq("period", period)
        .eq("metric", metric)
        .eq("lane", laneField(lane)),
    )
    .unique();
async function laneRows(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  period: string,
  metric: Metric,
) {
  const rows = await ctx.db
    .query("capacityTotals")
    .withIndex("by_organizationId_and_period_and_metric", (q) =>
      q.eq("organizationId", organizationId).eq("period", period).eq("metric", metric),
    )
    .take(CAPACITY_LANES + 1);
  // One row per lane: more would be a total this sum cannot see whole.
  if (rows.length > CAPACITY_LANES) throw new Error("Invalid capacity balance");
  return rows;
}
/**
 * The plan limit a lane's `allowance` is set aside from, and the `grant` it is valid under: the
 * policy's version and the plan's id, version and limit. Any change voids every earlier
 * allowance, so units set aside before it never admit past the new limit. `null` when no limit
 * applies (policy off, no plan or no capacity in it).
 */
async function laneGrant(ctx: QueryCtx, organizationId: Id<"organizations">, metric: Metric) {
  const settings = await ctx.db
    .query("platformPlanSettings")
    .withIndex("by_key", (q) => q.eq("key", "platform"))
    .unique();
  if (settings?.enabled !== true) return null;
  const plan = await planRow(ctx, organizationId);
  const limit = plan?.capacity?.[planMetric(metric)];
  if (!plan || limit === undefined || !Number.isSafeInteger(limit) || limit < 0) return null;
  return {
    limit,
    grant: `${settings._id}:${settings.version}:${plan._id}:${plan.version}:${limit}`,
  };
}
type Grant = Awaited<ReturnType<typeof laneGrant>>;
const spare = (grant: Grant, row: Doc<"capacityTotals"> | null | undefined) =>
  grant && row?.grant === grant.grant ? (row.allowance ?? 0) : 0;
/**
 * The metric's total at `now`, summed over its lanes; `null` when nothing was ever counted.
 * `plan` is the organization's plan row when the caller already read it; without it, a periodic
 * metric reads it here. Stock metrics never need it.
 */
export const capacityTotal = async (
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  now: number,
  plan?: PlanRow,
) => {
  const period = capacityPeriod(
    metric,
    plan === undefined && !stock(metric) ? await planRow(ctx, organizationId) : (plan ?? null),
    now,
  );
  const rows = await laneRows(ctx, organizationId, period, metric);
  if (!rows.length) return null;
  return {
    committed: rows.reduce((sum, row) => sum + row.committed, 0),
    reserved: rows.reduce((sum, row) => sum + row.reserved, 0),
  };
};
export const capacityEvent = (
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  key: string,
) =>
  ctx.db
    .query("capacityEvents")
    .withIndex("by_organizationId_and_metric_and_key", (q) =>
      q.eq("organizationId", organizationId).eq("metric", metric).eq("key", key),
    )
    .unique();

/** Why the organization's plan refuses new fiscal work, whatever its volume. */
export type CapacityRefusal = "PLAN_REQUIRED" | "PLAN_INACTIVE" | "CAPACITY_INVENTORY_REQUIRED";
/**
 * The plan under the capacity policy, or why it refuses at `now`, without throwing. An archived
 * organization still throws `ORGANIZATION_ARCHIVED`, as every caller answers it. `capacityPlan`
 * and the issuance readiness read it, so the refusal and the reading never disagree.
 */
export async function capacityPlanState(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  now: number,
  admitted = false,
  options: CustodyOption = {},
): Promise<{ plan: PlanRow; refusal: null } | { plan: null; refusal: CapacityRefusal }> {
  if (options.archived !== "allowed") await assertOrganizationHot(ctx, organizationId);
  if (!(await capacityPolicy(ctx))) return { plan: null, refusal: null };
  const plan = await planRow(ctx, organizationId);
  if (
    !plan?.catalogTier ||
    !plan.capacity ||
    Object.values(plan.capacity).some((n) => !Number.isSafeInteger(n) || n < 0) ||
    Object.values(plan.limits).some((n) => n === null || !Number.isSafeInteger(n) || n < 0)
  )
    return { plan: null, refusal: "PLAN_REQUIRED" };
  if (!admitted && (plan.startsAt > now || planEnded(plan, now)))
    return { plan: null, refusal: "PLAN_INACTIVE" };
  return { plan, refusal: null };
}
export async function capacityPlan(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  admitted = false,
  options: CustodyOption = {},
) {
  const state = await capacityPlanState(ctx, organizationId, Date.now(), admitted, options);
  return state.refusal ? deny(state.refusal) : state.plan;
}
/**
 * What `checkCapacity` refuses before it counts anything: the plan (`capacityPlanState`) and, for
 * a stock metric, an organization whose inventory was never proven. Whether the quantity fits the
 * stock depends on the request and stays in `checkCapacity`.
 */
export async function capacityAdmission(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  now: number,
  admitted = false,
  options: CustodyOption = {},
): Promise<{ plan: PlanRow; refusal: null } | { plan: null; refusal: CapacityRefusal }> {
  const state = await capacityPlanState(ctx, organizationId, now, admitted, options);
  if (!state.plan) return state;
  if (stock(metric) && !(await capacityAccount(ctx, organizationId))?.ready)
    return { plan: null, refusal: "CAPACITY_INVENTORY_REQUIRED" };
  return state;
}

/** Proves a new organization has no fiscal sources. Legacy organizations must inventory first. */
export async function ensureCapacityReady(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const account = await capacityAccount(ctx, organizationId);
  if (account) return account.ready;
  const sources = await Promise.all([
    ctx.db
      .query("imports")
      .withIndex("by_organizationId_and_companyId_and_environment", (q) =>
        q.eq("organizationId", organizationId),
      )
      .first(),
    ctx.db
      .query("captureStreams")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .first(),
    ctx.db
      .query("issuances")
      .withIndex("by_organizationId_and_companyId_and_environment_and_createdAt", (q) =>
        q.eq("organizationId", organizationId),
      )
      .first(),
    ctx.db
      .query("nfeIssuances")
      .withIndex("by_organizationId_and_companyId_and_environment_and_createdAt", (q) =>
        q.eq("organizationId", organizationId),
      )
      .first(),
    ctx.db
      .query("documentExports")
      .withIndex("by_organizationId_and_state", (q) => q.eq("organizationId", organizationId))
      .first(),
    ctx.db
      .query("fiscalDocuments")
      .withIndex("by_organizationId_companyId_environment_model_fiscalKey", (q) =>
        q.eq("organizationId", organizationId),
      )
      .first(),
  ]);
  const companies = await ctx.db
    .query("companies")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .take(51);
  const artifacts =
    companies.length <= 50
      ? await Promise.all(
          companies.map((company) =>
            ctx.db
              .query("documentArtifacts")
              .withIndex("by_companyId_environment_documentId_importedAt", (q) =>
                q.eq("companyId", company._id),
              )
              .first(),
          ),
        )
      : [];
  const ready =
    sources.every((row) => row === null) &&
    companies.length <= 50 &&
    artifacts.every((row) => row === null);
  await ctx.db.insert("capacityAccounts", {
    organizationId,
    ready,
    phase: 0,
    cursor: null,
    updatedAt: Date.now(),
  });
  return ready;
}

type LaneValues = { committed: number; reserved: number; allowance: number };
/**
 * Writes one lane's values: whole units, never a negative reservation or allowance. A lane's
 * `committed` may go below zero (see `changeTotal`); the total, their sum, never does.
 */
async function writeLane(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  period: string,
  lane: number,
  row: Doc<"capacityTotals"> | null,
  values: LaneValues,
  grant: string | undefined,
) {
  if (
    !Number.isSafeInteger(values.committed) ||
    ![values.reserved, values.allowance].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw new Error("Invalid capacity balance");
  const plain = { committed: values.committed, reserved: values.reserved, updatedAt: Date.now() };
  // With the lanes off nothing is set aside, and a row that still holds an allowance loses it:
  // that only lowers what is set aside, so the limit stays exact.
  const aside =
    capacityLanesEnabled() && grant && values.allowance
      ? { allowance: values.allowance, grant }
      : {};
  // An emptied lane other than 0 goes away: a missing row reads as zero, and the lanes left are
  // only those that hold something.
  if (row && lane && !values.committed && !values.reserved && !("grant" in aside)) {
    await ctx.db.delete("capacityTotals", row._id);
    return;
  }
  if (!row) {
    await ctx.db.insert("capacityTotals", {
      organizationId,
      metric,
      period,
      ...(laneField(lane) ? { lane: laneField(lane) } : {}),
      ...plain,
      ...aside,
    });
    return;
  }
  if ((row.allowance !== undefined || row.grant !== undefined) && !("grant" in aside)) {
    const { _id, _creationTime, allowance: _a, grant: _g, ...kept } = row;
    await ctx.db.replace("capacityTotals", _id, { ...kept, ...plain });
  } else await ctx.db.patch("capacityTotals", row._id, { ...plain, ...aside });
}

/**
 * Moves `committed` and `reserved` units of a total in `lane`, the transaction's own by default.
 * Never refuses: a limit is enforced by `checkCapacity` in the same transaction, before the move.
 *
 * Exactness (#579): a lane may hold an `allowance`, units of the plan limit set aside for it under
 * one grant (`laneGrant`). The counted units of every lane plus the allowances valid under the
 * current grant never exceed the limit, except by units that are only measured. A move that adds
 * units spends them from its lane's allowance, reading and writing only that lane; one the
 * allowance does not cover reads every lane, pays from what is free and then from the other
 * lanes' allowances, and sets aside up to a lane's share of what is left.
 *
 * Committed units always move in the lane, even below zero: stock that leaves (a file deleted, a
 * record that shrinks) is taken from whichever lane the transaction drew, without reading the
 * lanes that received it. The ledgers of files, records and events count each unit once, so the
 * sum stays exact and never negative; it is checked whenever every lane is read. Reserved units
 * come out of the event's lane, which holds them; if it does not (a folded or recounted total),
 * out of lane 0 and then the others.
 */
async function changeTotal(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  period: string,
  committed: number,
  reserved: number,
  lane = capacityLane(ctx),
) {
  // A call that moves nothing leaves the rows and the account alone (#67): no stock moved, so a
  // running recount has nothing to restart for, and a missing row already reads as zero.
  if (committed === 0 && reserved === 0) return;
  // The revision only tells a running recount (`capacity.reconcile`, account not ready) that stock
  // moved under it. A ready account has no recount to restart, so stock writes do not rewrite the
  // organization's account (#559). The account read stays in this transaction: one turned
  // not ready concurrently conflicts with it, and the retry counts the write.
  if (stock(metric)) {
    const account = await capacityAccount(ctx, organizationId);
    if (account && !account.ready)
      await ctx.db.patch("capacityAccounts", account._id, {
        revision: (account.revision ?? 0) + 1,
      });
  }
  // Lanes turned off: everything moves in lane 0, and a reservation still held in an earlier lane
  // is settled from there through the wide path, so no new row ever carries a lane.
  if (!capacityLanesEnabled()) lane = 0;
  const own = await laneRow(ctx, organizationId, period, metric, lane);
  const net = committed + reserved;
  const grant = net > 0 ? await laneGrant(ctx, organizationId, metric) : null;
  const held = (own?.reserved ?? 0) + reserved >= 0;
  if (held && (!grant || spare(grant, own) >= net)) {
    const allowance = spare(grant, own) - (grant ? net : 0);
    await writeLane(
      ctx,
      organizationId,
      metric,
      period,
      lane,
      own,
      {
        committed: (own?.committed ?? 0) + committed,
        reserved: (own?.reserved ?? 0) + reserved,
        // Without a grant to spend from, the row keeps what it holds; a void one stays void.
        allowance: grant ? allowance : (own?.allowance ?? 0),
      },
      grant ? grant.grant : own?.grant,
    );
    return;
  }
  const rows = await laneRows(ctx, organizationId, period, metric);
  const byLane = new Map(rows.map((row) => [row.lane ?? 0, row]));
  const lanes = [...new Set([lane, 0, ...Array.from({ length: CAPACITY_LANES }, (_, i) => i)])];
  const values = new Map<number, LaneValues>(
    lanes.map((i) => {
      const row = byLane.get(i);
      return [
        i,
        {
          committed: row?.committed ?? 0,
          reserved: row?.reserved ?? 0,
          allowance: grant ? spare(grant, row) : (row?.allowance ?? 0),
        },
      ];
    }),
  );
  const counted = rows.reduce((sum, row) => sum + row.committed + row.reserved, 0);
  values.get(lane)!.committed += committed;
  if (reserved >= 0) values.get(lane)!.reserved += reserved;
  else {
    // Settled reservations: from this lane, then lane 0, then the others, as each holds.
    let due = -reserved;
    for (const i of lanes) {
      const taken = Math.min(values.get(i)!.reserved, due);
      values.get(i)!.reserved -= taken;
      due -= taken;
    }
    if (due > 0) throw new Error("Invalid capacity balance");
  }
  if (lanes.reduce((sum, i) => sum + values.get(i)!.committed, 0) < 0)
    throw new Error("Invalid capacity balance");
  if (grant) {
    const { limit } = grant;
    const aside = () => lanes.reduce((sum, i) => sum + values.get(i)!.allowance, 0);
    // What is neither counted nor set aside; below zero only after measured units.
    let free = limit - counted - aside();
    let due = net;
    const pay = (i: number) => {
      const taken = Math.min(values.get(i)!.allowance, due);
      values.get(i)!.allowance -= taken;
      due -= taken;
    };
    pay(lane);
    const fromFree = Math.min(Math.max(free, 0), due);
    free -= fromFree;
    due -= fromFree;
    for (const i of lanes) pay(i);
    // Units past the limit, only measured: nothing is left to set aside.
    free -= due;
    // Up to a share of what is left in every lane, this one first, so the next writers of the
    // organization spend their own lane and read nothing else.
    const share = capacityLanesEnabled() ? Math.floor(limit / CAPACITY_LANES) : 0;
    for (const i of lanes) {
      const added = Math.min(Math.max(free, 0), Math.max(share - values.get(i)!.allowance, 0));
      values.get(i)!.allowance += added;
      free -= added;
    }
  }
  for (const i of lanes) {
    const row = byLane.get(i) ?? null;
    const next = values.get(i)!;
    const before = {
      committed: row?.committed ?? 0,
      reserved: row?.reserved ?? 0,
      allowance: grant ? spare(grant, row) : (row?.allowance ?? 0),
    };
    if (
      next.committed === before.committed &&
      next.reserved === before.reserved &&
      next.allowance === before.allowance
    )
      continue;
    await writeLane(
      ctx,
      organizationId,
      metric,
      period,
      i,
      row,
      next,
      grant ? grant.grant : row?.grant,
    );
  }
}

/**
 * Replaces a stock total with a recount: lane 0 holds it, the other lanes and every allowance
 * are dropped. For `capacity.reconcile` only, with the account not ready.
 */
export async function setStockTotal(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  metric: "filesBytes" | "databaseBytes" | "temporaryBytes",
  committed: number,
  reserved: number,
) {
  const rows = await laneRows(ctx, organizationId, "stock", metric);
  for (const row of rows) if (row.lane) await ctx.db.delete("capacityTotals", row._id);
  await writeLane(
    ctx,
    organizationId,
    metric,
    "stock",
    0,
    rows.find((row) => !row.lane) ?? null,
    { committed, reserved, allowance: 0 },
    undefined,
  );
}

export async function checkCapacity(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  quantity: number,
  admitted = false,
  options: CustodyOption = {},
) {
  // Expiry stops new fiscal work, not bounded access to documents already held.
  // Keep quotas and archive/closure authorization in their respective guards.
  const accessToExisting = [
    "downloadsBytes",
    "exportsCount",
    "exportsBytes",
    "temporaryBytes",
    "restReads",
  ].includes(metric);
  const now = Date.now();
  const { plan, refusal } = await capacityAdmission(
    ctx,
    organizationId,
    metric,
    now,
    admitted || accessToExisting,
    options,
  );
  if (refusal) deny(refusal);
  if (!plan) return;
  // Units set aside for the transaction's lane under the current grant fit by construction
  // (`changeTotal`), without reading the other lanes. A zero quantity still reads them all: it
  // refuses a total already past the limit.
  if (quantity > 0) {
    const period = capacityPeriod(metric, plan, now);
    const own = await laneRow(ctx, organizationId, period, metric, capacityLane(ctx));
    if (spare(await laneGrant(ctx, organizationId, metric), own) >= quantity) return;
  }
  const total = await capacityTotal(ctx, organizationId, metric, now, plan);
  if (
    (total?.committed ?? 0) + (total?.reserved ?? 0) + quantity >
    plan.capacity![planMetric(metric)]
  )
    throw new ConvexError({
      code: "QUOTA_EXCEEDED",
      metric,
      period: capacityPeriod(metric, plan, now),
    });
}

/** The organization, key and metric identify an intent across both environments and all retries. */
export async function reserveCapacity(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  key: string,
  quantity: number,
  inventory = false,
  options: CustodyOption = {},
) {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || key.length > 400) deny("INVALID_REQUEST");
  await assertCapacityWritable(ctx, organizationId, inventory, options);
  const prior = await capacityEvent(ctx, organizationId, metric, key);
  if (prior) {
    if (prior.quantity !== quantity || prior.state === "released") deny("OPERATION_CONFLICT");
    return prior;
  }
  if (stock(metric)) await ensureCapacityReady(ctx, organizationId);
  if (!inventory) await checkCapacity(ctx, organizationId, metric, quantity, false, options);
  // Resolved once, here; commit and release use the event's stored period.
  const period = stock(metric)
    ? "stock"
    : capacityPeriod(metric, await planRow(ctx, organizationId), Date.now());
  const lane = capacityLane(ctx);
  const id = await ctx.db.insert("capacityEvents", {
    organizationId,
    metric,
    key,
    period,
    ...(laneField(lane) ? { lane: laneField(lane) } : {}),
    quantity,
    remaining: quantity,
    state: "reserved",
    updatedAt: Date.now(),
  });
  await changeTotal(ctx, organizationId, metric, period, 0, quantity, lane);
  return (await ctx.db.get("capacityEvents", id))!;
}

export async function commitCapacity(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  key: string,
  actual?: number,
) {
  const event = await capacityEvent(ctx, organizationId, metric, key);
  if (!event || event.state !== "reserved") return;
  const quantity = actual ?? event.remaining;
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > event.remaining)
    deny("INVALID_REQUEST");
  await changeTotal(
    ctx,
    organizationId,
    metric,
    event.period,
    quantity,
    -event.remaining,
    event.lane ?? 0,
  );
  await ctx.db.patch("capacityEvents", event._id, {
    state: "committed",
    remaining: 0,
    updatedAt: Date.now(),
  });
}
export async function releaseCapacity(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  metric: Metric,
  key: string,
) {
  const event = await capacityEvent(ctx, organizationId, metric, key);
  if (!event || event.state !== "reserved") return;
  await changeTotal(
    ctx,
    organizationId,
    metric,
    event.period,
    0,
    -event.remaining,
    event.lane ?? 0,
  );
  await ctx.db.patch("capacityEvents", event._id, {
    state: "released",
    remaining: 0,
    updatedAt: Date.now(),
  });
}

/** Consumes part of a reservation as durable originals arrive. Never refuses an admitted fiscal response. */
export async function trackStoredFile(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  storageId: Id<"_storage">,
  reservationKey?: string,
  options: { temporary?: boolean; restoringInventory?: boolean } = {},
) {
  await assertCapacityWritable(ctx, organizationId, options.restoringInventory);
  const prior = await ctx.db
    .query("capacityFiles")
    .withIndex("by_organizationId_and_storageId", (q) =>
      q.eq("organizationId", organizationId).eq("storageId", storageId),
    )
    .unique();
  if (prior) {
    const kind = options.temporary ? "temporary" : "original";
    if ((prior.kind ?? "original") !== kind) {
      await changeTotal(
        ctx,
        organizationId,
        prior.kind === "temporary" ? "temporaryBytes" : "filesBytes",
        "stock",
        -prior.size,
        0,
      );
      await changeTotal(
        ctx,
        organizationId,
        kind === "temporary" ? "temporaryBytes" : "filesBytes",
        "stock",
        prior.size,
        0,
      );
      await ctx.db.patch("capacityFiles", prior._id, { kind });
    }
    return;
  }
  const meta = await ctx.db.system.get("_storage", storageId);
  if (!meta) return;
  const metric = options.temporary ? "temporaryBytes" : "filesBytes";
  const event = reservationKey
    ? await capacityEvent(ctx, organizationId, metric, reservationKey)
    : null;
  const consumed = event?.state === "reserved" ? Math.min(meta.size, event.remaining) : 0;
  // The file lands in the reservation's lane, which holds the units it consumes.
  await changeTotal(
    ctx,
    organizationId,
    metric,
    "stock",
    meta.size,
    -consumed,
    consumed ? (event!.lane ?? 0) : capacityLane(ctx),
  );
  if (event && consumed)
    await ctx.db.patch("capacityEvents", event._id, {
      remaining: event.remaining - consumed,
      updatedAt: Date.now(),
    });
  await ctx.db.insert("capacityFiles", {
    organizationId,
    storageId,
    size: meta.size,
    kind: options.temporary ? "temporary" : "original",
  });
}
/** Call after the existing retention/authorization decision and physical deletion, in the same mutation. */
export async function releaseStoredFile(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  storageId: Id<"_storage">,
) {
  const row = await ctx.db
    .query("capacityFiles")
    .withIndex("by_organizationId_and_storageId", (q) =>
      q.eq("organizationId", organizationId).eq("storageId", storageId),
    )
    .unique();
  if (!row) return;
  if (await ctx.db.system.get("_storage", storageId)) deny("OPERATION_CONFLICT");
  await changeTotal(
    ctx,
    organizationId,
    row.kind === "temporary" ? "temporaryBytes" : "filesBytes",
    "stock",
    -row.size,
    0,
  );
  await ctx.db.delete("capacityFiles", row._id);
}

const recordKey = (table: string, id: string) => `${table}:${id}`;
/** The row that counts a record's bytes. */
const databaseRecord = (
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  table: string,
  id: string,
) =>
  ctx.db
    .query("capacityRecords")
    .withIndex("by_organizationId_and_key", (q) =>
      q.eq("organizationId", organizationId).eq("key", recordKey(table, id)),
    )
    .unique();
/** Logical Convex document bytes, including system fields. Excludes indexes, replicas and component storage. */
const recordSize = (record: Record<string, Value | undefined>) =>
  getDocumentSize(
    Object.fromEntries(
      Object.entries(record).filter((entry): entry is [string, Value] => entry[1] !== undefined),
    ),
  );
export async function trackDatabaseRecord(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  table: string,
  id: string,
  record: Record<string, Value | undefined>,
  enforce = true,
  restoringInventory = false,
) {
  await assertCapacityWritable(ctx, organizationId, restoringInventory);
  const prior = await databaseRecord(ctx, organizationId, table, id);
  const size = recordSize(record);
  const delta = size - (prior?.size ?? 0);
  // Parsing and materialization complete an already admitted original, even after plan expiry.
  if (enforce && delta > 0) await checkCapacity(ctx, organizationId, "databaseBytes", delta, true);
  await changeTotal(ctx, organizationId, "databaseBytes", "stock", delta, 0);
  if (prior) await ctx.db.patch("capacityRecords", prior._id, { size });
  else await ctx.db.insert("capacityRecords", { organizationId, key: recordKey(table, id), size });
}
export async function releaseDatabaseRecord(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  table: string,
  id: string,
) {
  const row = await databaseRecord(ctx, organizationId, table, id);
  if (!row) return;
  await changeTotal(ctx, organizationId, "databaseBytes", "stock", -row.size, 0);
  await ctx.db.delete("capacityRecords", row._id);
}

export async function getCapacityUsage(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  now = Date.now(),
) {
  const metrics: Metric[] = [
    "temporaryBytes",
    "filesBytes",
    "databaseBytes",
    "downloadsBytes",
    "exportsCount",
    "exportsBytes",
    "restReads",
  ];
  const plan = await planRow(ctx, organizationId);
  const rows = await Promise.all(
    metrics.map((metric) => capacityTotal(ctx, organizationId, metric, now, plan)),
  );
  return {
    ready: (await capacityAccount(ctx, organizationId))?.ready ?? false,
    databaseMeasurement: "convex-document-bytes" as const,
    physicalDatabaseBytes: null,
    totals: Object.fromEntries(
      metrics.map((metric, i) => [
        metric,
        { committed: rows[i]?.committed ?? 0, reserved: rows[i]?.reserved ?? 0 },
      ]),
    ),
  };
}
export async function assertPlanCapacity(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  capacity: Capacity,
) {
  if (!(await capacityAccount(ctx, organizationId))?.ready) deny("CAPACITY_INVENTORY_REQUIRED");
  for (const metric of ["filesBytes", "databaseBytes", "temporaryBytes"] as const) {
    const total = await capacityTotal(ctx, organizationId, metric, Date.now());
    if ((total?.committed ?? 0) + (total?.reserved ?? 0) > capacity[planMetric(metric)])
      throw new ConvexError({ code: "QUOTA_EXCEEDED", metric, period: "stock" });
  }
}

/**
 * Counts one download, in the two steps every download route takes (#1410). Before the bytes are
 * read, without `transferKey`: refuses what the quota no longer fits and writes nothing. After the
 * read, with the attempt's fresh `transferKey`, in the transaction that checks the access again:
 * reserves and commits, or refuses if other downloads took the room meanwhile, so no byte leaves
 * uncounted. A failed read, or a run that dies during it, has nothing to give back.
 *
 * The key is generated by the server: client request ids cannot waive transfer accounting. A cold
 * original (ADR 0010, decision 8) has no stored file to measure and is served as its raw XML, so
 * its `size` counts the same bytes as when it was hot.
 */
export async function meterDownload(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  file: { storageId: Id<"_storage"> } | { size: number },
  transferKey: string | undefined,
) {
  let size: number;
  if ("storageId" in file) {
    const meta = await ctx.db.system.get("_storage", file.storageId);
    if (!meta) return deny("ORIGINAL_UNAVAILABLE");
    size = meta.size;
  } else size = file.size;
  if (transferKey === undefined) return checkCapacity(ctx, organizationId, "downloadsBytes", size);
  await reserveCapacity(ctx, organizationId, "downloadsBytes", transferKey, size);
  await commitCapacity(ctx, organizationId, "downloadsBytes", transferKey);
}

type FiscalTable =
  | "fiscalDocuments"
  | "documentArtifacts"
  | "documentVersions"
  | "documentItems"
  | "documentListings"
  | "documentFiscalEvidence";
async function fiscalOwner(
  ctx: MutationCtx,
  record: Doc<FiscalTable>,
): Promise<Id<"organizations">> {
  if ("organizationId" in record) return record.organizationId;
  if ("artifactId" in record) {
    const artifact = await ctx.db.get("documentArtifacts", record.artifactId);
    if (artifact) return artifact.organizationId;
  }
  if ("documentId" in record && record.documentId) {
    const document = await ctx.db.get("fiscalDocuments", record.documentId);
    if (document) return document.organizationId;
  }
  if ("versionId" in record) {
    const version = await ctx.db.get("documentVersions", record.versionId);
    if (version) return fiscalOwner(ctx, version);
  }
  return deny("NOT_FOUND");
}
/**
 * The tables `insertFiscal` and `patchFiscal` write. The XML originals' rows are not among them:
 * `lib/originalStore.ts` is their only writer, so nothing rewrites an original's hash (#110).
 */
type FiscalWriteTable = Exclude<FiscalTable, "documentArtifacts">;
/** The same refusal at runtime, for a caller that cast its way past the type. */
function refuseOriginals(table: FiscalTable) {
  if (table === "documentArtifacts") throw new Error("ORIGINAL_WRITER");
}
/** Domain writes and their logical byte deltas commit or roll back together. */
export async function insertFiscal<T extends FiscalWriteTable>(
  ctx: MutationCtx,
  table: T,
  value: WithoutSystemFields<Doc<T>>,
  enforce = true,
): Promise<Id<T>> {
  refuseOriginals(table);
  const id = await ctx.db.insert(table, value);
  const record = (await ctx.db.get<FiscalTable>(table, id))!;
  await countRowWrite(ctx, table, null, record);
  await trackDatabaseRecord(ctx, await fiscalOwner(ctx, record), table, id, record, enforce);
  return id;
}
/**
 * `restoringInventory`: the write belongs to the rehydration of ADR 0009 (the cold stage of ADR
 * 0010, C2), so it is tracked while the organization is `restoring`, as the rehydration's own rows.
 */
export async function patchFiscal<T extends FiscalWriteTable>(
  ctx: MutationCtx,
  table: T,
  id: Id<T>,
  value: Partial<Doc<T>>,
  enforce = true,
  restoringInventory = false,
) {
  refuseOriginals(table);
  const before = await listingBefore(ctx, table, id);
  await ctx.db.patch(table, id, value);
  const record = (await ctx.db.get<FiscalTable>(table, id))!;
  await countRowWrite(ctx, table, before, record);
  await trackDatabaseRecord(
    ctx,
    await fiscalOwner(ctx, record),
    table,
    id,
    record,
    enforce,
    restoringInventory,
  );
}
export async function deleteFiscal<T extends FiscalTable>(ctx: MutationCtx, table: T, id: Id<T>) {
  const record = await ctx.db.get<FiscalTable>(table, id);
  if (!record) return;
  await releaseDatabaseRecord(ctx, await fiscalOwner(ctx, record), table, id);
  await countRowWrite(ctx, table, record, null);
  await ctx.db.delete(table, id);
}
/**
 * `insertFiscal` for consecutive item rows of one version: like `deleteVersionItems`, it finds the
 * owner once and moves the total once, by the sum. Item by item, `insertFiscal` reads the whole
 * version, with its inline content, per item, which would put a batch bounded only by the bytes it
 * writes past the 16 MiB a transaction may read (#1017).
 */
export async function insertVersionItems(
  ctx: MutationCtx,
  version: Doc<"documentVersions">,
  offset: number,
  items: readonly string[],
) {
  const organizationId = await fiscalOwner(ctx, version);
  await assertCapacityWritable(ctx, organizationId);
  let added = 0;
  for (const [index, data] of items.entries()) {
    const id = await ctx.db.insert("documentItems", {
      versionId: version._id,
      position: offset + index,
      data,
    });
    const size = recordSize((await ctx.db.get("documentItems", id))!);
    // A row inserted now has no earlier record to replace.
    await ctx.db.insert("capacityRecords", {
      organizationId,
      key: recordKey("documentItems", id),
      size,
    });
    added += size;
  }
  if (!added) return;
  await checkCapacity(ctx, organizationId, "databaseBytes", added, true);
  await changeTotal(ctx, organizationId, "databaseBytes", "stock", added, 0);
}
/**
 * `deleteFiscal` for item rows of one version, at a cost per item that does not depend on the
 * version. An item has no organization of its own, so `deleteFiscal` reads the whole version, with
 * its inline content, once per item: from 400 items on, that alone passed the 16 MiB a transaction
 * may read (#940). Here the owner is found once and the total moves once, by the sum released.
 */
export async function deleteVersionItems(
  ctx: MutationCtx,
  version: Doc<"documentVersions">,
  itemIds: readonly Id<"documentItems">[],
) {
  const organizationId = await fiscalOwner(ctx, version);
  let released = 0;
  for (const id of itemIds) {
    const row = await databaseRecord(ctx, organizationId, "documentItems", id);
    if (row) {
      released += row.size;
      await ctx.db.delete("capacityRecords", row._id);
    }
    await ctx.db.delete("documentItems", id);
  }
  await changeTotal(ctx, organizationId, "databaseBytes", "stock", -released, 0);
}
