import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { armAccountErasure } from "./account";
import { arm as armAccess } from "./accessRecords";
import { rearmAdConversion } from "./adConversions";
import { armPurge } from "./organizationClosure";
import { armGuard } from "./fiscalGuard";
import { armCertificate, certificateDeadline } from "./certificates";
import { armImportExpiry } from "./lib/importCore";
import { armErrorExpiry } from "./lib/platformErrorReport";
import { armLookup } from "./lib/registryCall";
import { armSecretExpiry } from "./webhooks";

/**
 * D05: a Convex snapshot restores the control tables but not their scheduled functions. These
 * functions find each retention deadline whose job no longer exists and schedule it again. They
 * never trust the job ids stored in the restored rows.
 */
const phases = [
  "closures",
  "telemetry",
  "access",
  "adConversions",
  "accountErasures",
  "registry",
  "exports",
  "certificates",
  "webhookSecrets",
  "platformErrors",
  "registryLookups",
  "documentDownloads",
  "exportTickets",
  "imports",
] as const;
const PAGE = 50;
/** An encrypted A1 may take 256 KiB (`MAX_PFX_BYTES`). */
const CERTIFICATE_PAGE = 20;

function phaseAt(index: number) {
  const phase = phases[index];
  if (!phase) throw new Error(`Unknown retention recovery phase ${index}`);
  return phase;
}

async function alive(ctx: QueryCtx, id: Id<"_scheduled_functions"> | undefined) {
  if (!id) return false;
  const job = await ctx.db.system.get("_scheduled_functions", id);
  return job?.state.kind === "pending" || job?.state.kind === "inProgress";
}

/**
 * A deadline already past runs now. Only the `fix` branches call it, so `inspect`, a query,
 * never reads the clock (#45).
 */
const notBefore = (at: number) => Math.max(Date.now(), at);

type Page = { checked: number; missing: number; isDone: boolean; continueCursor: string };
type Job = Id<"_scheduled_functions"> | undefined;
/**
 * One page of `table`, whose rows keep the id of the job of their only deadline. `jobOf` answers
 * `null` for a row with no deadline, and `arm` schedules the job again, only under `fix`.
 */
async function rearm<T extends TableNames>(
  ctx: MutationCtx | QueryCtx,
  table: T,
  page: { cursor: string | null; numItems: number },
  fix: MutationCtx | null,
  jobOf: (row: Doc<T>) => Job | null,
  arm: (ctx: MutationCtx, row: Doc<T>) => Promise<unknown>,
): Promise<Page> {
  const result = await ctx.db.query(table).paginate(page);
  let missing = 0;
  for (const row of result.page) {
    const job = jobOf(row);
    if (job === null || (await alive(ctx, job))) continue;
    missing++;
    if (fix) await arm(fix, row);
  }
  return {
    checked: result.page.length,
    missing,
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}
async function scan(
  ctx: MutationCtx | QueryCtx,
  phase: (typeof phases)[number],
  cursor: string | null,
  fix: MutationCtx | null,
): Promise<Page> {
  const page = { cursor, numItems: PAGE };
  let missing = 0;
  if (phase === "closures") {
    const result = await ctx.db.query("organizationClosures").paginate(page);
    for (const closure of result.page) {
      if (closure.state === "purged") {
        // The guard of the conserved classes, then of the decision itself, including closures
        // purged or expired before each job existed.
        if (await alive(ctx, closure.scheduledId)) continue;
        missing++;
        if (fix) await armGuard(fix, closure);
        continue;
      }
      const lost = !(await alive(ctx, closure.scheduledId));
      if (lost) missing++;
      if (fix && lost)
        await armPurge(fix, closure._id, closure.generation + 1, closure.exportUntil);
      if (fix && lost && !closure.revoked && closure.state === "closing")
        await fix.scheduler.runAfter(0, internal.organizationClosure.revoke, {
          closureId: closure._id,
          phase: 0,
          cursor: null,
        });
    }
    return { ...result, checked: result.page.length, missing };
  }
  if (phase === "telemetry")
    return rearm(
      ctx,
      "operationalRetention",
      page,
      fix,
      (row) => row.scheduledId,
      async (fix, row) => {
        const generation = row.generation + 1;
        const scheduledId = await fix.scheduler.runAt(
          notBefore(row.nextAt),
          internal.telemetryRetention.sweep,
          { organizationId: row.organizationId, generation },
        );
        await fix.db.patch("operationalRetention", row._id, { generation, scheduledId });
      },
    );
  if (phase === "access") {
    const job = await ctx.db.query("accessRetention").first();
    const next = await ctx.db.query("accessRecords").withIndex("by_expiresAt").first();
    const lost = job ? !(await alive(ctx, job.scheduledId)) : Boolean(next);
    if (lost) missing++;
    if (fix && lost) {
      if (job) await fix.db.delete("accessRetention", job._id);
      if (next) await armAccess(fix, notBefore(next.expiresAt));
    }
    return { checked: Number(Boolean(job)), missing, isDone: true, continueCursor: "" };
  }
  if (phase === "adConversions")
    return rearm(ctx, "adConversions", page, fix, (row) => row.jobId, rearmAdConversion);
  if (phase === "accountErasures")
    return rearm(
      ctx,
      "accountErasures",
      page,
      fix,
      (row) => row.jobId,
      (fix, row) => armAccountErasure(fix, row._id),
    );
  if (phase === "registry") {
    const result = await ctx.db.query("registryCache").paginate(page);
    for (const cache of result.page) {
      const retention = !(await alive(ctx, cache.retentionJobId));
      const expiry =
        cache.expiryJobId !== undefined && !cache.stale && !(await alive(ctx, cache.expiryJobId));
      if (retention || expiry) missing++;
      if (!fix) continue;
      if (retention) {
        const retentionJobId = await fix.scheduler.runAt(
          notBefore(cache.retainUntil),
          internal.registryStore.expire,
          { cacheId: cache._id },
        );
        await fix.db.patch("registryCache", cache._id, { retentionJobId });
      }
      if (expiry) {
        const expiryJobId = await fix.scheduler.runAt(
          notBefore(cache.expiresAt),
          internal.registryStore.expire,
          { cacheId: cache._id },
        );
        await fix.db.patch("registryCache", cache._id, { expiryJobId });
      }
    }
    return { ...result, checked: result.page.length, missing };
  }
  if (phase === "exports")
    return rearm(
      ctx,
      "documentExports",
      page,
      fix,
      (row) => row.expireJobId,
      async (fix, row) => {
        const expireJobId = await fix.scheduler.runAt(
          notBefore(row.expiresAt),
          internal.exports.expire,
          { exportId: row._id },
        );
        await fix.db.patch("documentExports", row._id, { expireJobId });
      },
    );
  if (phase === "certificates")
    return rearm(
      ctx,
      "certificates",
      { cursor, numItems: CERTIFICATE_PAGE },
      fix,
      // A row from before `jobId` counts as missing until this runs once; its old job, if it still
      // comes, finds the state already changed and does nothing.
      (row) => (certificateDeadline(row) === null ? null : row.jobId),
      (fix, row) => armCertificate(fix, row._id),
    );
  if (phase === "webhookSecrets")
    return rearm(
      ctx,
      "webhookEndpoints",
      page,
      fix,
      (row) => (row.previousUntil === undefined ? null : row.previousJobId),
      (fix, row) =>
        armSecretExpiry(fix, row._id, row.secretVersion, notBefore(row.previousUntil ?? 0)),
    );
  if (phase === "platformErrors")
    return rearm(
      ctx,
      "platformErrors",
      page,
      fix,
      (row) => row.expireJobId,
      (fix, row) => armErrorExpiry(fix, row._id, row.lastAt),
    );
  if (phase === "registryLookups")
    return rearm(
      ctx,
      "registryLookups",
      page,
      fix,
      (row) => row.jobId,
      (fix, row) => armLookup(fix, row._id, notBefore(row.expiresAt)),
    );
  // A ticket lives for a minute and keeps no job id: one still here after a restore lost its job.
  // On a live deployment, one just issued also counts, and a second `expire` finds nothing.
  if (phase === "documentDownloads")
    return rearm(
      ctx,
      "documentDownloads",
      page,
      fix,
      () => undefined,
      (fix, row) =>
        fix.scheduler.runAt(notBefore(row.expiresAt), internal.documentDownloads.expire, {
          id: row._id,
        }),
    );
  if (phase === "exportTickets")
    return rearm(
      ctx,
      "exportTickets",
      page,
      fix,
      () => undefined,
      (fix, row) =>
        fix.scheduler.runAt(notBefore(row.expiresAt), internal.exportDownloads.expire, {
          id: row._id,
        }),
    );
  // Only the files still holding a reservation: of the four states, "reserved" and "uploaded"
  // sort after "expired". The files of a batch share its job, so
  // `inspect` counts files where `recover` counts batches.
  const result = await ctx.db
    .query("importFiles")
    .withIndex("by_state", (q) => q.gt("state", "expired"))
    .paginate(page);
  for (const file of result.page) {
    const batch = await ctx.db.get("imports", file.importId);
    if (!batch || (await alive(ctx, batch.expireJobId))) continue;
    missing++;
    if (fix) await armImportExpiry(fix, batch._id, notBefore(file.expiresAt));
  }
  return { ...result, checked: result.page.length, missing };
}

const progress = {
  phase: v.number(),
  cursor: v.union(v.string(), v.null()),
};
const report = v.object({
  phase: v.string(),
  checked: v.number(),
  missing: v.number(),
  next: v.union(v.object(progress), v.null()),
});
function nextOf(phase: number, result: Page) {
  if (!result.isDone) return { phase, cursor: result.continueCursor };
  return phase + 1 < phases.length ? { phase: phase + 1, cursor: null } : null;
}

/** Run once after a restore, before access is reopened. Continues itself until the end. */
export const recover = internalMutation({
  args: progress,
  returns: report,
  handler: async (ctx, args) => {
    const phase = phaseAt(args.phase);
    const result = await scan(ctx, phase, args.cursor, ctx);
    const next = nextOf(args.phase, result);
    if (next) await ctx.scheduler.runAfter(0, internal.retentionRecovery.recover, next);
    return { phase, checked: result.checked, missing: result.missing, next };
  },
});
/** Read-only check, page by page: `missing` is the number of deadlines without a live job. */
export const inspect = internalQuery({
  args: progress,
  returns: report,
  handler: async (ctx, args) => {
    const phase = phaseAt(args.phase);
    const result = await scan(ctx, phase, args.cursor, null);
    return {
      phase,
      checked: result.checked,
      missing: result.missing,
      next: nextOf(args.phase, result),
    };
  },
});
