import { v, type Infer } from "convex/values";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { archiveStatus } from "./lib/coldArchiveCore";
import { decodeBoundCursor, nextBoundCursor } from "./lib/boundCursor";
import { patchFiscal, releaseStoredFile } from "./lib/capacityCore";
import { moveOriginalCold } from "./lib/originalStore";
import { chainStopped, runAlive } from "./lib/chainGuard";
import { cancelPending } from "./lib/monitorChain";
import { armRecoverySweep } from "./lib/operationRecovery";
import { recordPlatformError } from "./lib/platformErrorReport";
import { storageHolders } from "./lib/storageHolders";
import { storedRef } from "./lib/documentContentPlan";
import { deploymentSwitches } from "./environment";
import {
  coldTierEnabled,
  coldTierGate,
  contentObjectKey,
  originalObjectKey,
} from "./lib/coldObjects";
import { fiscalGuardUntil } from "./lib/retentionClasses";

/**
 * ADR 0010, phase C1: the passage of a note's content to the cold tier. The note stays hot for
 * 3 months on Free and 12 on any other plan, or without one, counted from its entry on the
 * platform (`fiscalDocuments.createdAt`) under the plan in force at the sweep. After that, every
 * published version's blob (phase B) moves, byte for byte, to the cold tier's bucket
 * (`lib/coldObjects.ts`) and leaves file storage. The note's row, listing, card and dedup key
 * stay hot, so the listing and the deduplication do not change; readers follow the version's
 * reference to either tier and check the hash (`lib/documentContentRead.ts`). The note's XML
 * originals go with it (decision 8, `noteOriginals`), as the gzip of the raw XML, read through
 * `lib/documentOriginalRead.ts`.
 *
 * Gate (`coldTierEnabled`): `FNFE_COLD_TIER=enabled` and the bucket configured. Off, nothing runs:
 * `start` and every scheduled step read the gate first and stop. The ADR 0009 package references
 * cold objects by hash; an organization with a note still moving takes no archive run
 * (`coldArchive.eligible`), and the sweep skips one with a run: the passage and a run never meet.
 */

/** A claim older than this is taken again: the action that held it is gone. */
export const CLAIM_TTL = 6 * 60 * 60 * 1000;
/** Readers that selected the hot reference before the passage still find the file this long. */
export const HOT_GRACE = 60 * 60 * 1000;
/** Bounded work per step, and room between steps, so a sweep never bursts calls. */
const STEP_DOCUMENTS = 16;
const MOVE_SPACING_MS = 2_000;
const STEP_SPACING_MS = 60_000;
/** A finished sweep starts the next one this much later. */
export const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** A note with more versions than this stays hot; none is near it. */
export const MAX_VERSIONS = 64;

/** The months a note stays hot: 3 on Free, 12 on any paid or custom plan, and without a plan. */
export async function hotMonths(ctx: Pick<QueryCtx, "db">, organizationId: Id<"organizations">) {
  const plan = await ctx.db
    .query("usagePlans")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  return plan?.catalogTier === "free" ? 3 : 12;
}
/** The same instant `months` calendar months before, in UTC; the day is capped at month end. */
export function monthsBefore(now: number, months: number) {
  const date = new Date(now);
  const target = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - months, 1, 0, 0, 0, 0),
  );
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), last));
  target.setUTCHours(date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds());
  return target.getTime() + date.getUTCMilliseconds();
}

/**
 * The window rule, in one place for the sweep and the rehydration (ADR 0010, decisions 3 and 5):
 * a note whose entry on the platform (`fiscalDocuments.createdAt`) is before this instant is
 * outside the hot window of the organization's plan in force at `now`.
 */
export async function hotWindowCutoff(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
  now: number,
) {
  return monthsBefore(now, await hotMonths(ctx, organizationId));
}

/**
 * Whether the organization has an active legal hold, which keeps its notes hot (pending 6) and stops
 * its archive run (`coldArchive.fenced`). One read, however many released holds it kept.
 */
export async function legalHoldActive(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
) {
  return !!(await ctx.db
    .query("retentionHolds")
    .withIndex("by_organizationId_and_releasedAt", (q) =>
      q.eq("organizationId", organizationId).eq("releasedAt", undefined),
    )
    .first());
}

/**
 * Why an organization's notes stay hot now, or `null`. An archive run of ADR 0009 in any state
 * but `hot` (the passage and a run never meet), or an active legal hold: a hold forbids moving
 * to the cold tier (ADR 0010, pending 6, decided on 02/11/2026). The one exception is the run
 * `rehydration` itself in its cold stage (ADR 0010, C2): the passage it drives is the rehydration's
 * own step, never the sweep's, which passes no run.
 */
export async function organizationBlock(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
  rehydration?: Id<"coldArchiveRuns">,
) {
  const run = await archiveStatus(ctx, organizationId);
  if (
    run &&
    run.state !== "hot" &&
    !(
      rehydration !== undefined &&
      run._id === rehydration &&
      run.state === "restoring" &&
      run.rehydration?.stage === "cold"
    )
  )
    return "archive";
  return (await legalHoldActive(ctx, organizationId)) ? "legalHold" : null;
}

/** Whether an organization has a note on its way to the cold tier: no archive run takes it. */
export async function hasMovingNotes(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
) {
  return !!(await ctx.db
    .query("fiscalDocuments")
    .withIndex("by_organizationId_and_coldState", (q) =>
      q.eq("organizationId", organizationId).eq("coldState", "moving"),
    )
    .first());
}

/**
 * Starts a sweep, unless one is alive. The operator runs it once after turning the gate on
 * (`npx convex run coldTier:start`); each finished sweep schedules the next one a day later, so
 * the passage runs daily with no cron registered (the release smoke requires zero crons). With
 * the gate off, it returns without scheduling anything, and the chain ends.
 */
export const start = internalMutation({
  args: {},
  returns: v.union(v.literal("disabled"), v.literal("running"), v.literal("started")),
  handler: (ctx) => startSweep(ctx),
});
async function startSweep(ctx: MutationCtx) {
  if (!coldTierEnabled()) return "disabled";
  const now = Date.now();
  const sweep = await ctx.db.query("coldTierSweeps").first();
  // Alive by its run ahead, not by its age: one that stopped starts again at once by hand. A row
  // from before #1261 did not keep the step ahead, so its age decides.
  if (
    sweep?.state === "running" &&
    (sweep.next ? await runAlive(ctx, sweep.next) : sweep.updatedAt > now - CLAIM_TTL)
  )
    return "running";
  // One chain only: a start replaces the run already scheduled, and the new generation turns away
  // any step of the old one. In a scheduled start `next` is this very run, which must not cancel
  // itself (#1191): a mutation sees its own job as `inProgress`, though the Convex docs give that
  // state to actions alone.
  await cancelPending(ctx, sweep?.next);
  const generation = (sweep?.generation ?? 0) + 1;
  const fields = {
    ...(sweep?.collection ? { collection: sweep.collection } : {}),
    generation,
    state: "running" as const,
    phase: 0,
    cursor: null,
    counts: {},
    startedAt: now,
    updatedAt: now,
    next: await ctx.scheduler.runAfter(0, internal.coldTier.step, {
      generation,
      phase: 0,
      cursor: null,
    }),
  };
  if (sweep) await ctx.db.replace("coldTierSweeps", sweep._id, fields);
  else await ctx.db.insert("coldTierSweeps", fields);
  // With a safety round pending, a round is in progress and schedules the next (`collected`).
  if (!(sweep?.collection?.safety && (await collectionPending(ctx, sweep)))) {
    const at = await nextCollectionAt(ctx, now);
    if (at !== null) await scheduleCollection(ctx, Math.max(now, at));
  }
  // The recovery sweep watches this chain (`watch`) for as long as the gate is on.
  await armRecoverySweep(ctx);
  return "started";
}

/**
 * The recovery sweep's look at this chain (#1261, `chainInspection.ts`): one with no run coming, a
 * step or the next sweep that failed for good, starts again from the first page. A new sweep, not
 * the failed step again: the notes already claimed are skipped, and a step that fails every time
 * would fail there too. It waits until a day after the sweep that stopped began, when the next one
 * would be due, so such a step is tried once a day, like any sweep, and never in a loop. The
 * operator is told each time (`platformErrors`), since a restart alone would hide that step.
 * With the gate off, or before the operator's first `start`, it does nothing. An invalid bucket
 * configuration fails every run of the chain, so the operator is told of it as well.
 */
export const watch = internalMutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const gate = coldTierGate();
    if (gate === "off") return false;
    const sweep = await ctx.db.query("coldTierSweeps").first();
    if (!sweep) return false;
    const report = (kind: string) =>
      recordPlatformError(ctx, { source: "convex", kind, where: "coldTier:watch" }, "server");
    if (gate === "misconfigured") {
      await report("ColdTierMisconfigured");
      return false;
    }
    const due = (sweep.state === "running" ? sweep.startedAt : sweep.updatedAt) + SWEEP_INTERVAL_MS;
    if (!(await chainStopped(ctx, due, sweep.next))) return false;
    // `running`: a row from before #1261 whose last step is recent. A later inspection starts it.
    if ((await startSweep(ctx)) !== "started") return false;
    console.warn(
      JSON.stringify({
        type: "chain_rearmed",
        chain: "cold_tier",
        target: sweep._id,
        state: sweep.state,
        phase: sweep.phase,
      }),
    );
    await report("ColdTierSweepStopped");
    return true;
  },
});

/** The index the sweep's cursor belongs to; a new one here restarts a sweep in progress. */
const SWEEP_INDEX = "by_coldState_and_direction_and_createdAt";
/** What the cursor of each phase belongs to: their ranges of the index differ. */
const sweepBinding = (phase: number) => (phase === 0 ? `${SWEEP_INDEX}:moving` : SWEEP_INDEX);
/**
 * The native cursor of a step, or `null` for one another index gave: Convex would refuse it
 * (`InvalidCursor`). A release that changes the index in the middle of a sweep reads the phase
 * again from its first page, which skips the notes already claimed.
 */
function sweepCursor(phase: number, cursor: string | null) {
  try {
    return decodeBoundCursor(cursor, sweepBinding(phase));
  } catch {
    return null;
  }
}

/**
 * One page of the sweep. Phase 0 takes back stale claims; phase 1 reads the hot notes older than
 * the shortest window (3 months), oldest first, so a sweep goes over each of them once. An emitted
 * note never goes cold and is outside phase 1; one captured, moved and only then emitted (#1346)
 * is in phase 0, which ends the passage of the version that reopened it. A note whose organization
 * keeps it hot, or that cannot move yet, is left as it is and read again by the next sweep: at one
 * page a minute, that sets how late the passage runs (docs/operacao/camada-fria.md, "Ritmo e
 * atraso").
 */
export const step = internalMutation({
  args: { generation: v.number(), phase: v.number(), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const sweep = await ctx.db.query("coldTierSweeps").first();
    if (
      !sweep ||
      sweep.generation !== args.generation ||
      sweep.state !== "running" ||
      sweep.phase !== args.phase ||
      sweep.cursor !== args.cursor ||
      !coldTierEnabled()
    )
      return null;
    const now = Date.now();
    const counts = { ...sweep.counts };
    const add = (name: string) => (counts[name] = (counts[name] ?? 0) + 1);
    const state = args.phase === 0 ? ("moving" as const) : undefined;
    const page = await ctx.db
      .query("fiscalDocuments")
      .withIndex(SWEEP_INDEX, (q) =>
        // Fixed for the whole sweep: Convex refuses a cursor (`InvalidCursor`) once the bounds of
        // its query change, so a bound that moves with the clock would fail the second page.
        state
          ? q.eq("coldState", state)
          : q
              .eq("coldState", state)
              .eq("direction", undefined)
              .lt("createdAt", monthsBefore(sweep.startedAt, 3)),
      )
      .paginate({ cursor: sweepCursor(args.phase, args.cursor), numItems: STEP_DOCUMENTS });
    const verdicts = new Map<Id<"organizations">, { block: string | null; cutoff: number }>();
    let moves = 0;
    for (const doc of page.page) {
      if (state === "moving" && (doc.coldClaimedAt ?? 0) > now - CLAIM_TTL) continue;
      let verdict = verdicts.get(doc.organizationId);
      if (!verdict) {
        verdict = {
          block: await organizationBlock(ctx, doc.organizationId),
          cutoff: await hotWindowCutoff(ctx, doc.organizationId, now),
        };
        verdicts.set(doc.organizationId, verdict);
      }
      if (verdict.block) {
        add(verdict.block);
        continue;
      }
      if (doc.createdAt >= verdict.cutoff) {
        add("hotWindow");
        continue;
      }
      await patchFiscal(
        ctx,
        "fiscalDocuments",
        doc._id,
        { coldState: "moving", coldClaimedAt: now },
        false,
      );
      await ctx.scheduler.runAfter(moves++ * MOVE_SPACING_MS, internal.coldTierWorker.move, {
        documentId: doc._id,
        claimedAt: now,
      });
      add("claimed");
    }
    const next = page.isDone
      ? args.phase === 0
        ? { phase: 1, cursor: null }
        : null
      : { phase: args.phase, cursor: nextBoundCursor(sweepBinding(args.phase), page) };
    await ctx.db.patch("coldTierSweeps", sweep._id, {
      counts,
      phase: next?.phase ?? args.phase,
      cursor: next?.cursor ?? null,
      updatedAt: now,
      ...(next
        ? {
            next: await ctx.scheduler.runAfter(
              Math.max(STEP_SPACING_MS, moves * MOVE_SPACING_MS),
              internal.coldTier.step,
              { generation: args.generation, ...next },
            ),
          }
        : {
            state: "done" as const,
            next: await ctx.scheduler.runAfter(SWEEP_INTERVAL_MS, internal.coldTier.start, {}),
          }),
    });
    return null;
  },
});

/**
 * The last guard year whose lock rule the operator confirmed in the bucket
 * (`FNFE_COLD_LOCKED_THROUGH`, written after `scripts/cold-tier/cold-tier-locks.mjs`). A Production note
 * whose guard ends later stays hot: no object goes to the bucket without its lock.
 */
export function lockedThrough() {
  const value = Number(deploymentSwitches().coldLockedThrough);
  return Number.isSafeInteger(value) && value > 2000 ? value : null;
}
/**
 * Where a version's object goes. The guard of a Production note ends on 31/12 of the fifth year
 * after its fact (D01): the version's issue date from its card or, without one, the note's entry,
 * which is later and so never locks for less.
 */
export function objectPlace(doc: Doc<"fiscalDocuments">, version: Doc<"documentVersions">) {
  if (version.contentSha256 === undefined) return null;
  const guardYear = guardYearOf(doc, version);
  return {
    guardYear,
    key: contentObjectKey({
      environment: doc.environment,
      guardYear,
      organizationId: doc.organizationId,
      versionId: version._id,
      contentSha256: version.contentSha256,
    }),
  };
}
export function guardYearOf(doc: Doc<"fiscalDocuments">, version: Doc<"documentVersions">) {
  if (doc.environment !== "production") return null;
  const issued = Date.parse(version.card?.issuedAt ?? "");
  const fact = Number.isFinite(issued) ? issued : doc.createdAt;
  return new Date(fiscalGuardUntil(fact)).getUTCFullYear() - 1;
}
/** Whether an object of this guard year must wait for its lock rule (`lockedThrough`). */
function lockPending(guardYear: number | null) {
  const locked = lockedThrough();
  return guardYear !== null && (locked === null || guardYear > locked);
}

/**
 * The XML originals that go cold with a note (ADR 0010, decision 8), each with the key it takes.
 * `movePlan`, `attachSlice`, `finish` and `giveBack` all read this one rule, so they agree on
 * what "the note is cold" means. An original goes when it is the note's own:
 *
 * - an artifact named by a version of the note, whose `documentId` is the note;
 * - not an entry of an NFS-e batch (`parentArtifactId`), whose file is the batch's, nor the batch
 *   (or any container) itself, which has no `documentId`;
 * - read by no version of another document (`by_artifactId`). The import and the reprocessing
 *   always stage a version for the document the artifact names, so none exists today; the check
 *   keeps the rule true if that ever changes;
 * - while hot, its file held by no other row than the artifact and its own import file
 *   (`storageHolders`): a shared file would stay in storage anyway.
 *
 * Any other artifact simply stays hot and never blocks the note. The guard year is the latest of
 * the versions that read the original, so its lock lasts at least as long as theirs.
 */
export async function noteOriginals(
  ctx: QueryCtx,
  doc: Doc<"fiscalDocuments">,
  versions: Doc<"documentVersions">[],
  only?: ReadonlySet<Id<"documentArtifacts">>,
) {
  const out = [];
  for (const artifactId of new Set(versions.map((version) => version.artifactId))) {
    // Each original is decided on its own: `only` skips the others, never changes a verdict.
    if (only && !only.has(artifactId)) continue;
    const artifact = await ctx.db.get("documentArtifacts", artifactId);
    if (
      !artifact ||
      artifact.documentId !== doc._id ||
      artifact.organizationId !== doc.organizationId ||
      artifact.parentArtifactId !== undefined
    )
      continue;
    const readers = await ctx.db
      .query("documentVersions")
      .withIndex("by_artifactId", (q) => q.eq("artifactId", artifactId))
      .take(MAX_VERSIONS + 1);
    if (
      readers.length > MAX_VERSIONS ||
      readers.some((reader) => reader.documentId !== undefined && reader.documentId !== doc._id)
    )
      continue;
    if (artifact.objectKey === undefined) {
      if (artifact.storageId === undefined) continue;
      if (!(await soleHolder(ctx, artifact, artifact.storageId))) continue;
    }
    let guardYear: number | null = null;
    for (const reader of readers) {
      const year = guardYearOf(doc, reader);
      if (year !== null) guardYear = Math.max(guardYear ?? year, year);
    }
    out.push({
      artifact,
      guardYear,
      key: originalObjectKey({
        environment: doc.environment,
        guardYear,
        organizationId: doc.organizationId,
        artifactId: artifact._id,
        sha256: artifact.sha256,
      }),
    });
  }
  return out;
}
/** Whether only the artifact, its import file and the capacity inventory hold its stored file. */
async function soleHolder(
  ctx: QueryCtx,
  artifact: Doc<"documentArtifacts">,
  storageId: Id<"_storage">,
) {
  for (const { table, query } of storageHolders(ctx, storageId)) {
    if (table === "capacityFiles") continue;
    for (const row of await query.take(2)) {
      if (table === "documentArtifacts" && row._id === artifact._id) continue;
      if (table === "importFiles" && row._id === artifact.fileId) continue;
      return false;
    }
  }
  return true;
}

async function claimed(
  ctx: Pick<QueryCtx, "db">,
  documentId: Id<"fiscalDocuments">,
  claimedAt: number,
) {
  const doc = await ctx.db.get("fiscalDocuments", documentId);
  return doc?.coldState === "moving" && doc.coldClaimedAt === claimedAt ? doc : null;
}
async function documentVersions(ctx: Pick<QueryCtx, "db">, documentId: Id<"fiscalDocuments">) {
  return ctx.db
    .query("documentVersions")
    .withIndex("by_documentId", (q) => q.eq("documentId", documentId))
    .take(MAX_VERSIONS + 1);
}

const moveVersion = v.object({
  versionId: v.id("documentVersions"),
  objectKey: v.string(),
  storageId: v.id("_storage"),
  contentSha256: v.string(),
  contentSize: v.number(),
  format: v.string(),
});
const moveOriginal = v.object({
  artifactId: v.id("documentArtifacts"),
  objectKey: v.string(),
  storageId: v.id("_storage"),
  sha256: v.string(),
  size: v.number(),
});
/**
 * The rehydration run whose cold stage drives a passage (ADR 0010, C2), or absent for the sweep's.
 * With it, the note's organization may be `restoring` in that run, the writes are tracked as the
 * rehydration's inventory, and each hot file leaves storage at once: no reader selected it, since
 * admissions and reads stay refused until the run is back to `hot`.
 */
const rehydrationRun = v.optional(v.id("coldArchiveRuns"));
type Ready = {
  state: "ready";
  versions: Array<{
    versionId: Id<"documentVersions">;
    objectKey: string;
    storageId: Id<"_storage">;
    contentSha256: string;
    contentSize: number;
    format: string;
  }>;
  originals: Array<{
    artifactId: Id<"documentArtifacts">;
    objectKey: string;
    storageId: Id<"_storage">;
    sha256: string;
    size: number;
  }>;
};

/**
 * What a passage of the note would move, from its rows alone: every published version with a
 * verified hot blob, then the note's hot XML originals (`noteOriginals`). A note with a version in
 * flight, published without a blob or with a blob the writer did not verify, with no published
 * version, or with an object whose guard year has no confirmed lock rule (`lockPending`) is skipped
 * and stays hot. The sweep's `movePlan` and the rehydration's cold stage both read this one rule.
 */
export async function notePlan(
  ctx: QueryCtx,
  doc: Doc<"fiscalDocuments">,
): Promise<{ state: "skip"; reason: string } | Ready> {
  const skip = (reason: string) => ({ state: "skip" as const, reason });
  const versions = await documentVersions(ctx, doc._id);
  if (versions.length > MAX_VERSIONS) return skip("versions");
  const hot: Ready["versions"] = [];
  let published = 0;
  for (const version of versions) {
    if (version.state === "staging") return skip("staging");
    if (version.publishedAt === undefined) continue;
    published++;
    let ref;
    try {
      ref = storedRef(version);
    } catch {
      return skip("corrupt");
    }
    if (!ref) return skip("inlineOnly");
    if ("objectKey" in ref) continue;
    if (version.contentVerifiedAt === undefined) return skip("unverified");
    const place = objectPlace(doc, version);
    if (!place) return skip("corrupt");
    if (lockPending(place.guardYear)) return skip("lockPending");
    hot.push({
      versionId: version._id,
      objectKey: place.key,
      storageId: ref.storageId,
      contentSha256: ref.contentSha256,
      contentSize: ref.contentSize,
      format: ref.format,
    });
  }
  // Without a published version the note never turns cold (`finish`): nothing to claim.
  if (published === 0) return skip("unpublished");
  const originals: Ready["originals"] = [];
  for (const original of await noteOriginals(ctx, doc, versions)) {
    const { artifact } = original;
    if (artifact.objectKey !== undefined || artifact.storageId === undefined) continue;
    if (lockPending(original.guardYear)) return skip("lockPending");
    originals.push({
      artifactId: artifact._id,
      objectKey: original.key,
      storageId: artifact.storageId,
      sha256: artifact.sha256,
      size: artifact.size,
    });
  }
  return { state: "ready", versions: hot, originals };
}

/** What the action moves for a claimed note: `notePlan`, under the gate and the claim. */
export const movePlan = internalQuery({
  args: { documentId: v.id("fiscalDocuments"), claimedAt: v.number(), runId: rehydrationRun },
  returns: v.union(
    v.object({ state: v.literal("skip"), reason: v.string() }),
    v.object({
      state: v.literal("ready"),
      organizationId: v.id("organizations"),
      versions: v.array(moveVersion),
      originals: v.array(moveOriginal),
    }),
  ),
  handler: async (ctx, args) => {
    const skip = (reason: string) => ({ state: "skip" as const, reason });
    if (!coldTierEnabled()) return skip("disabled");
    const doc = await claimed(ctx, args.documentId, args.claimedAt);
    if (!doc) return skip("claim");
    const block = await organizationBlock(ctx, doc.organizationId, args.runId);
    if (block) return skip(block);
    const plan = await notePlan(ctx, doc);
    if (plan.state === "skip") return plan;
    return { ...plan, organizationId: doc.organizationId };
  },
});

/**
 * The rehydration's intent of the file a passage just moved (ADR 0010, C2): every file of a
 * rehydrated note came back through one (`coldArchiveRehydration.beginUpload`). `null` when the
 * file is not this run's, and the attach is refused.
 */
async function rehydratedUpload(
  ctx: MutationCtx,
  runId: Id<"coldArchiveRuns">,
  storageId: Id<"_storage">,
) {
  for (const intent of await ctx.db
    .query("coldArchiveUploads")
    .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
    .take(8))
    if (intent.runId === runId) return intent;
  return null;
}

/**
 * Objects of one passage per bookkeeping transaction (#163): the action records the intents of up
 * to this many objects in one `intendMany`, writes and reads back each one in the bucket, and
 * points their rows at them in one `attachMany`. A note of 64 objects takes 4 bookkeeping
 * transactions instead of 128, and its hot files leave in 2 `dropHotMany` instead of 64 `dropHot`.
 */
export const COLD_SLICE = 32;

const objectFields = {
  storageId: v.id("_storage"),
  objectKey: v.string(),
  objectSha256: v.string(),
  objectSize: v.number(),
};
/** One object the action wrote and read back: a version's content or an XML original. */
const sliceItem = v.union(
  v.object({ kind: v.literal("version"), versionId: v.id("documentVersions"), ...objectFields }),
  v.object({
    kind: v.literal("original"),
    artifactId: v.id("documentArtifacts"),
    ...objectFields,
  }),
);
type SliceItem = Infer<typeof sliceItem>;
type ObjectFields = Omit<SliceItem, "kind" | "versionId" | "artifactId">;
const validObject = (item: ObjectFields) =>
  /^[a-f0-9]{64}$/.test(item.objectSha256) &&
  Number.isSafeInteger(item.objectSize) &&
  item.objectSize > 0;
/** The row already points at this very object: a repeated slice, which writes nothing more. */
const sameObject = (row: { key?: string; sha256?: string; size?: number }, item: ObjectFields) =>
  row.key === item.objectKey && row.sha256 === item.objectSha256 && row.size === item.objectSize;

/**
 * Points one version at its object in the bucket, which the action wrote and read back with the
 * same bytes. `true` when the version points at it (now or already), `false` when refused. The
 * hot file stays for `HOT_GRACE`, for readers that selected it before (`drops`); in a
 * rehydration it leaves at once, and the run's intent records where it went, so the canonical
 * check can map the version back to the package's form.
 */
async function attachVersion(
  ctx: MutationCtx,
  doc: Doc<"fiscalDocuments">,
  runId: Id<"coldArchiveRuns"> | undefined,
  item: ObjectFields & { versionId: Id<"documentVersions"> },
  drops: Id<"_storage">[],
) {
  const version = await ctx.db.get("documentVersions", item.versionId);
  if (!version || version.documentId !== doc._id) return false;
  if (
    sameObject(
      {
        key: version.contentObjectKey,
        sha256: version.contentObjectSha256,
        size: version.contentObjectSize,
      },
      item,
    )
  ) {
    await settleIntent(ctx, item.objectKey);
    return true;
  }
  if (
    version.contentStorageId !== item.storageId ||
    version.contentObjectKey !== undefined ||
    version.contentSha256 === undefined ||
    !validObject(item) ||
    item.objectKey !== objectPlace(doc, version)?.key
  )
    return false;
  const upload = runId ? await rehydratedUpload(ctx, runId, item.storageId) : null;
  if (runId && !upload) return false;
  await patchFiscal(
    ctx,
    "documentVersions",
    version._id,
    {
      contentStorageId: undefined,
      contentObjectKey: item.objectKey,
      contentObjectSha256: item.objectSha256,
      contentObjectSize: item.objectSize,
    },
    false,
    !!runId,
  );
  await settleIntent(ctx, item.objectKey);
  if (upload) {
    await ctx.db.patch("coldArchiveUploads", upload._id, {
      objectKey: item.objectKey,
      objectSha256: item.objectSha256,
      objectSize: item.objectSize,
    });
    await dropHotFile(ctx, doc.organizationId, item.storageId);
  } else drops.push(item.storageId);
  return true;
}

/** The passage's own intent of an object goes once a row points at its key. */
async function settleIntent(ctx: MutationCtx, objectKey: string) {
  const intent = await ctx.db
    .query("coldObjectUploads")
    .withIndex("by_objectKey", (q) => q.eq("objectKey", objectKey))
    .unique();
  if (intent) await ctx.db.delete("coldObjectUploads", intent._id);
}

/**
 * Points one XML original at its object in the bucket (ADR 0010, decision 8): the gzip of the raw
 * XML, which the action wrote, read back and checked against `artifact.sha256`. Same checks as
 * `attachVersion`, and the original must still be one the note takes (`noteOriginals`), under the
 * same key. The import file of an imported XML holds the same stored file; it lets go of it here,
 * so the file leaves storage after `HOT_GRACE` like a version's blob (at once in a rehydration,
 * with the import file recorded on the run's intent for the canonical check).
 */
async function attachOriginalObject(
  ctx: MutationCtx,
  doc: Doc<"fiscalDocuments">,
  runId: Id<"coldArchiveRuns"> | undefined,
  item: ObjectFields & { artifactId: Id<"documentArtifacts"> },
  originals: Map<Id<"documentArtifacts">, { key: string; guardYear: number | null }>,
  drops: Id<"_storage">[],
) {
  const original = originals.get(item.artifactId);
  // Read again: an earlier item of the same slice may have moved it.
  const artifact = original ? await ctx.db.get("documentArtifacts", item.artifactId) : null;
  if (!original || !artifact) return false;
  if (
    sameObject(
      { key: artifact.objectKey, sha256: artifact.objectSha256, size: artifact.objectSize },
      item,
    )
  ) {
    await settleIntent(ctx, item.objectKey);
    return true;
  }
  if (
    artifact.storageId !== item.storageId ||
    artifact.objectKey !== undefined ||
    !validObject(item) ||
    item.objectKey !== original.key ||
    lockPending(original.guardYear)
  )
    return false;
  const upload = runId ? await rehydratedUpload(ctx, runId, item.storageId) : null;
  if (runId && !upload) return false;
  await moveOriginalCold(ctx, artifact._id, item, !!runId);
  const file = artifact.fileId ? await ctx.db.get("importFiles", artifact.fileId) : null;
  const released = file?.storageId === item.storageId;
  if (released) await ctx.db.patch("importFiles", file._id, { storageId: undefined });
  await settleIntent(ctx, item.objectKey);
  if (upload) {
    await ctx.db.patch("coldArchiveUploads", upload._id, {
      objectKey: item.objectKey,
      objectSha256: item.objectSha256,
      objectSize: item.objectSize,
      ...(released ? { importFileId: file._id } : {}),
    });
    await dropHotFile(ctx, doc.organizationId, item.storageId);
  } else drops.push(item.storageId);
  return true;
}

/**
 * Points a slice's objects at the bucket, in order, under one check of the gate, the claim and the
 * organization's block. Stops at the first object refused and returns how many it attached: those
 * before it stay attached, and the rest keep their intents, for the orphan collection or for a
 * later passage that finds the objects in place (`coldTierWorker`). The hot files of the attached
 * objects leave together after `HOT_GRACE` (`dropHotMany`).
 */
async function attachSlice(
  ctx: MutationCtx,
  args: {
    documentId: Id<"fiscalDocuments">;
    claimedAt: number;
    runId?: Id<"coldArchiveRuns">;
  },
  items: SliceItem[],
) {
  if (!coldTierEnabled() || items.length > COLD_SLICE) return 0;
  const doc = await claimed(ctx, args.documentId, args.claimedAt);
  if (!doc || (await organizationBlock(ctx, doc.organizationId, args.runId))) return 0;
  // The originals the note takes, decided once per slice and only for the slice's own artifacts
  // (`noteOriginals` reads each one's readers and holders): decided per item, a note of 64
  // originals read past the 4,096 queries of a transaction.
  const artifactIds = new Set(
    items.flatMap((item) => (item.kind === "original" ? [item.artifactId] : [])),
  );
  const originals = new Map<Id<"documentArtifacts">, { key: string; guardYear: number | null }>();
  if (artifactIds.size) {
    const versions = await documentVersions(ctx, doc._id);
    if (versions.length <= MAX_VERSIONS)
      for (const entry of await noteOriginals(ctx, doc, versions, artifactIds))
        originals.set(entry.artifact._id, entry);
  }
  const drops: Id<"_storage">[] = [];
  let attached = 0;
  for (const item of items) {
    const done =
      item.kind === "version"
        ? await attachVersion(ctx, doc, args.runId, item, drops)
        : await attachOriginalObject(ctx, doc, args.runId, item, originals, drops);
    if (!done) break;
    attached++;
  }
  if (drops.length)
    await ctx.scheduler.runAfter(HOT_GRACE, internal.coldTier.dropHotMany, {
      organizationId: doc.organizationId,
      storageIds: drops,
    });
  return attached;
}

/** One slice of the passage's objects (`COLD_SLICE`): see `attachSlice`. */
export const attachMany = internalMutation({
  args: {
    documentId: v.id("fiscalDocuments"),
    claimedAt: v.number(),
    runId: rehydrationRun,
    items: v.array(sliceItem),
  },
  returns: v.number(),
  handler: (ctx, { items, ...args }) => attachSlice(ctx, args, items),
});

/**
 * Ends a claim: the note is cold when every published version and every original it takes
 * (`noteOriginals`) are; otherwise it waits. A note that turns cold drops its DANFE cache: the
 * PDF is rendered again from the cold original on the next download.
 */
export const finish = internalMutation({
  args: { documentId: v.id("fiscalDocuments"), claimedAt: v.number(), runId: rehydrationRun },
  returns: v.union(v.literal("cold"), v.literal("released"), v.literal("stale")),
  handler: async (ctx, args) => {
    const doc = await claimed(ctx, args.documentId, args.claimedAt);
    if (!doc) return "stale";
    const restoring = args.runId !== undefined;
    const versions = await documentVersions(ctx, doc._id);
    const published = versions.filter((version) => version.publishedAt !== undefined);
    const cold = published.filter((version) => version.contentObjectKey !== undefined);
    const originals =
      versions.length <= MAX_VERSIONS ? await noteOriginals(ctx, doc, versions) : [];
    const coldOriginals = originals.filter((entry) => entry.artifact.objectKey !== undefined);
    if (
      versions.length <= MAX_VERSIONS &&
      published.length > 0 &&
      cold.length === published.length &&
      coldOriginals.length === originals.length
    ) {
      await patchFiscal(
        ctx,
        "fiscalDocuments",
        doc._id,
        { coldState: "cold", coldAt: Date.now(), coldClaimedAt: undefined },
        false,
        restoring,
      );
      await dropDanfeCache(ctx, doc);
      return "cold";
    }
    await release(ctx, doc, cold.length > 0 || coldOriginals.length > 0, restoring);
    return "released";
  },
});

/**
 * Gives a claim back. A note with a version or an original already cold stays `moving`, retried
 * after the TTL (in a rehydration, by the cold stage's next step).
 */
export const giveBack = internalMutation({
  args: { documentId: v.id("fiscalDocuments"), claimedAt: v.number(), runId: rehydrationRun },
  returns: v.null(),
  handler: async (ctx, args) => {
    const doc = await claimed(ctx, args.documentId, args.claimedAt);
    if (!doc) return null;
    const versions = await documentVersions(ctx, doc._id);
    await release(
      ctx,
      doc,
      versions.some((version) => version.contentObjectKey !== undefined) ||
        (versions.length <= MAX_VERSIONS &&
          (await noteOriginals(ctx, doc, versions)).some(
            (entry) => entry.artifact.objectKey !== undefined,
          )),
      args.runId !== undefined,
    );
    return null;
  },
});

/**
 * The DANFE cache of a note that turned cold: the row and, after `HOT_GRACE` (`dropHot`, which
 * releases its capacity), the PDF. A remembered refusal has no file and stays, so a cold note is
 * not rendered again only to be refused.
 */
async function dropDanfeCache(ctx: MutationCtx, doc: Doc<"fiscalDocuments">) {
  const row = await ctx.db
    .query("documentDanfes")
    .withIndex("by_documentId", (q) => q.eq("documentId", doc._id))
    .unique();
  if (!row?.storageId) return;
  await ctx.db.delete("documentDanfes", row._id);
  await ctx.scheduler.runAfter(HOT_GRACE, internal.coldTier.dropHot, {
    organizationId: doc.organizationId,
    storageId: row.storageId,
  });
}
async function release(
  ctx: MutationCtx,
  doc: Doc<"fiscalDocuments">,
  partlyCold: boolean,
  restoring = false,
) {
  // Partly cold: still `moving`, so no archive run takes the organization, and the claim is
  // stale for phase 0 of the next sweep.
  await patchFiscal(
    ctx,
    "fiscalDocuments",
    doc._id,
    partlyCold
      ? { coldClaimedAt: 0, coldAt: undefined }
      : { coldState: undefined, coldClaimedAt: undefined, coldAt: undefined },
    false,
    restoring,
  );
}

/**
 * Deletes a hot file once no row holds it any more and releases its capacity row; any other
 * holder keeps the file.
 */
async function dropHotFile(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  storageId: Id<"_storage">,
) {
  for (const { table, query } of storageHolders(ctx, storageId))
    if (table !== "capacityFiles" && (await query.take(1)).length) return;
  if (await ctx.db.system.get("_storage", storageId)) await ctx.storage.delete(storageId);
  await releaseStoredFile(ctx, organizationId, storageId);
}

/**
 * Deletes a hot file once no row holds it any more: the DANFE cache of a note that turned cold,
 * and the drops the previous code scheduled for each moved object.
 */
export const dropHot = internalMutation({
  args: { organizationId: v.id("organizations"), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await dropHotFile(ctx, args.organizationId, args.storageId);
    return null;
  },
});
/** Deletes the hot files of one attached slice (`attachSlice`), each once no row holds it. */
export const dropHotMany = internalMutation({
  args: { organizationId: v.id("organizations"), storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const storageId of args.storageIds) await dropHotFile(ctx, args.organizationId, storageId);
    return null;
  },
});

/**
 * An intent older than this, with no version or original on its key, is an orphan of a lost
 * action.
 */
export const ORPHAN_AFTER = 24 * 60 * 60 * 1000;
/** Until when the bucket's lock keeps a key: the end of its guard year, or none (Sandbox). */
export function keyLockedUntil(key: string) {
  const match = /^documents\/production\/guard-(\d{4})\//.exec(key);
  return match ? Date.UTC(Number(match[1]) + 1, 0, 1, 3) : 0;
}

/**
 * Records the objects a claimed passage is about to write, before the writes: all of the slice or
 * none. Refused, with nothing written, while the collection deletes any of the same keys, so a
 * deletion never races an upload. An intent recorded for an object the action then never writes
 * is collected like any orphan: deleting a missing key deletes nothing.
 */
async function intendSlice(
  ctx: MutationCtx,
  args: { documentId: Id<"fiscalDocuments">; claimedAt: number },
  objectKeys: string[],
) {
  const keys = [...new Set(objectKeys)];
  if (keys.length === 0 || keys.length > COLD_SLICE) return false;
  const doc = await claimed(ctx, args.documentId, args.claimedAt);
  if (!doc || keys.some((key) => !key.startsWith("documents/"))) return false;
  const intents = [];
  for (const objectKey of keys) {
    const intent = await ctx.db
      .query("coldObjectUploads")
      .withIndex("by_objectKey", (q) => q.eq("objectKey", objectKey))
      .unique();
    if (intent?.collecting) return false;
    intents.push({ objectKey, intent });
  }
  const retryAt = Date.now() + ORPHAN_AFTER;
  for (const { objectKey, intent } of intents)
    if (intent) await ctx.db.patch("coldObjectUploads", intent._id, { retryAt });
    else
      await ctx.db.insert("coldObjectUploads", {
        organizationId: doc.organizationId,
        objectKey,
        retryAt,
      });
  return true;
}

/** The intents of one slice of the passage's objects (`COLD_SLICE`): see `intendSlice`. */
export const intendMany = internalMutation({
  args: {
    documentId: v.id("fiscalDocuments"),
    claimedAt: v.number(),
    objectKeys: v.array(v.string()),
  },
  returns: v.boolean(),
  handler: (ctx, { objectKeys, ...args }) => intendSlice(ctx, args, objectKeys),
});
/**
 * How long a collection holds an orphan it took (#1200). Until then no other takes it, so no
 * deletion of the key is on its way once the key is free to be written again. It covers the life
 * of the action (10 minutes) and the 15 its last signed deletion stays valid; past it, a
 * collection that died, or that the bucket never answered, gives way to the next.
 */
const ORPHAN_HOLD_MS = 30 * 60_000;
/**
 * Takes the next orphan candidates for deletion: intents past `retryAt`. One whose key a version
 * or an original (`documentArtifacts.objectKey`) holds is simply dropped; one still under the
 * bucket's lock waits for the lock's end; the rest are fenced (`collecting`), held for this
 * collection alone (`ORPHAN_HOLD_MS`) and returned.
 */
export const orphans = internalMutation({
  args: {},
  returns: v.array(
    v.object({
      id: v.id("coldObjectUploads"),
      objectKey: v.string(),
      collectingUntil: v.number(),
    }),
  ),
  handler: async (ctx) => {
    const now = Date.now();
    const out = [];
    for (const intent of await ctx.db
      .query("coldObjectUploads")
      .withIndex("by_retryAt", (q) => q.lt("retryAt", now))
      .take(32)) {
      const held =
        (await ctx.db
          .query("documentVersions")
          .withIndex("by_contentObjectKey", (q) => q.eq("contentObjectKey", intent.objectKey))
          .first()) ??
        (await ctx.db
          .query("documentArtifacts")
          .withIndex("by_objectKey", (q) => q.eq("objectKey", intent.objectKey))
          .first());
      if (held) {
        await ctx.db.delete("coldObjectUploads", intent._id);
        continue;
      }
      const lockedUntil = keyLockedUntil(intent.objectKey);
      if (lockedUntil > now) {
        await ctx.db.patch("coldObjectUploads", intent._id, { retryAt: lockedUntil });
        continue;
      }
      const collectingUntil = now + ORPHAN_HOLD_MS;
      await ctx.db.patch("coldObjectUploads", intent._id, {
        collecting: true,
        collectingUntil,
        retryAt: collectingUntil,
      });
      // Fenced by the code before #1200, which kept no time: its deletion may be on its way now.
      if (intent.collecting && intent.collectingUntil === undefined) continue;
      out.push({ id: intent._id, objectKey: intent.objectKey, collectingUntil });
    }
    return out;
  },
});
/**
 * Ends a collected intent once its object is gone, or puts it back for later once the bucket
 * refused. Only the collection that holds it (`collectingUntil`) does: another may have taken it
 * since, and its deletion be on its way. A deletion without an answer may still land, so it ends
 * nothing (`coldTierWorker.collect`): the key stays fenced until one is settled, since a passage
 * that wrote it again meanwhile could lose the object it attached.
 */
export const orphanDone = internalMutation({
  args: {
    id: v.id("coldObjectUploads"),
    collectingUntil: v.number(),
    deleted: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const intent = await ctx.db.get("coldObjectUploads", args.id);
    if (intent?.collectingUntil !== args.collectingUntil) return null;
    if (args.deleted) await ctx.db.delete("coldObjectUploads", intent._id);
    else
      await ctx.db.patch("coldObjectUploads", intent._id, {
        collecting: undefined,
        collectingUntil: undefined,
        retryAt: Date.now() + ORPHAN_AFTER,
      });
    return null;
  },
});

/** The bucket's deletions due at `now`, a page at a time (`coldTierWorker.collect`). */
export const deletions = internalQuery({
  args: { now: v.number() },
  returns: v.array(
    v.object({
      id: v.id("coldObjectDeletions"),
      objectKey: v.string(),
      requestedAt: v.number(),
    }),
  ),
  handler: async (ctx, args) =>
    (
      await ctx.db
        .query("coldObjectDeletions")
        .withIndex("by_requestedAt", (q) => q.lte("requestedAt", args.now))
        .take(32)
    ).map((row) => ({
      id: row._id,
      objectKey: row.objectKey,
      requestedAt: row.requestedAt,
    })),
});
/** The wait after a deletion's first refusal; it doubles at each one, up to a day. */
const REFUSED_WAIT_MS = 15 * 60 * 1000;
const REFUSED_WAIT_MAX_MS = 24 * 60 * 60 * 1000;
/**
 * Ends a deletion the bucket did, or puts one it refused (a lock still in force, or the bucket
 * unavailable or out of time) back for later. `requestedAt` is the one the round read: when
 * another round has already put the row back, this refusal is the same one and changes nothing.
 */
export const deleted = internalMutation({
  args: { id: v.id("coldObjectDeletions"), requestedAt: v.number(), failed: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get("coldObjectDeletions", args.id);
    if (!row) return null;
    if (!args.failed) {
      await ctx.db.delete("coldObjectDeletions", row._id);
      return null;
    }
    if (row.requestedAt !== args.requestedAt) return null;
    const refusals = row.refusals ?? 0;
    const wait = Math.min(REFUSED_WAIT_MS * 2 ** refusals, REFUSED_WAIT_MAX_MS);
    await ctx.db.patch("coldObjectDeletions", row._id, {
      requestedAt: Math.max(Date.now() + wait, keyLockedUntil(row.objectKey)),
      refusals: refusals + 1,
    });
    return null;
  },
});

/** Room between rounds of the collection while there is work due. */
const COLLECT_SPACING_MS = 60_000;
/**
 * A lock can outlast what the scheduler accepts (5 years), so a round this far ahead at most
 * finds nothing due and schedules the next.
 */
const COLLECT_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

/** Past the life of an action (10 minutes): the round that asked for it is over, or dead. */
const COLLECT_SAFETY_MS = 15 * 60_000;

/** When the collection has work: now for an orphan past `retryAt`, or the first deletion's time. */
async function nextCollectionAt(ctx: Pick<QueryCtx, "db">, now: number) {
  const orphan = await ctx.db
    .query("coldObjectUploads")
    .withIndex("by_retryAt", (q) => q.lt("retryAt", now))
    .first();
  if (orphan) return now;
  const deletion = await ctx.db.query("coldObjectDeletions").withIndex("by_requestedAt").first();
  return deletion?.requestedAt ?? null;
}
/**
 * Sets the one round of the collection ahead, in place of any other still pending; `null` leaves
 * none. It lives in the sweep's row, which `start` creates: before the first sweep there is
 * nothing in the bucket to collect.
 */
async function scheduleCollection(ctx: MutationCtx, at: number | null, safety = false) {
  const sweep = await ctx.db.query("coldTierSweeps").first();
  if (!sweep) return;
  if (await collectionPending(ctx, sweep)) await ctx.scheduler.cancel(sweep.collection!.jobId);
  const when = at === null ? null : Math.min(at, Date.now() + COLLECT_AHEAD_MS);
  await ctx.db.patch("coldTierSweeps", sweep._id, {
    collection:
      when === null
        ? undefined
        : { jobId: await ctx.scheduler.runAt(when, internal.coldTierWorker.collect, {}), safety },
  });
}
async function collectionPending(ctx: Pick<QueryCtx, "db">, sweep: Doc<"coldTierSweeps"> | null) {
  if (!sweep?.collection) return false;
  const job = await ctx.db.system.get("_scheduled_functions", sweep.collection.jobId);
  return job?.state.kind === "pending";
}
/**
 * Opens a round of the collection, before it touches the bucket, with a safety round ahead: an
 * action that dies halfway never reaches `collected`, and its deletions would have no next round.
 */
export const collecting = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await scheduleCollection(ctx, Date.now() + COLLECT_SAFETY_MS, true);
    return null;
  },
});
/**
 * Ends a round of the collection: the next one, in place of the safety round, runs when there is
 * work again, with no cron and no sweep in between.
 */
export const collected = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const at = coldTierEnabled() ? await nextCollectionAt(ctx, now) : null;
    await scheduleCollection(ctx, at === null ? null : Math.max(now + COLLECT_SPACING_MS, at));
    return null;
  },
});
