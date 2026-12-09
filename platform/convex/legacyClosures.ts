import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { requirePlatformEnvironment } from "./environment";
import { activeHolds, armGuard, guardOf } from "./fiscalGuard";
import { operatorAndReason } from "./lib/issuanceGate";
import { UNGUARDED_CLOSURE_FROM } from "./lib/unguardedClosure";

/**
 * ADR 0014, §5 (#499): the closures requested under D01, before the terms of use 1.5, lose the
 * fiscal guard too. `unguard` marks each one `withoutGuard`, as a closure of today: the guard
 * check then removes its `fiscal` class (`fiscalGuard:early`), at once for a purged one and right
 * after the purge for one still in its export window, which it keeps. The `commercial` and
 * `decision` classes and the access records stay to their own deadlines, and an active hold
 * still keeps everything.
 *
 * Nothing runs it on its own: no cron, no caller in the code. Only the maintainer's go, after
 * the terms 1.5 took effect for every organization, starts it ([runbook](../../docs/operacao/expurgo-encerrados.md)).
 */

// Closures read per transaction. Each page continues through the scheduler until the end.
const PAGE = 50;

/** What `unguard` does with one closure. */
type Verdict = "unguard" | "unguarded" | "expired" | "archived";

async function verdictOf(ctx: QueryCtx, closure: Doc<"organizationClosures">): Promise<Verdict> {
  if (closure.withoutGuard) return "unguarded";
  // The guard already ended: only ids and dates are left.
  if (closure.expiredAt !== undefined) return "expired";
  // A cold package keeps the notes outside the database (ADR 0009); removing the hot rows would
  // not remove it. It waits for its own decision.
  const run = await ctx.db
    .query("coldArchiveRuns")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", closure.organizationId))
    .first();
  return run ? "archived" : "unguard";
}

const range = v.union(v.null(), v.object({ first: v.number(), last: v.number() }));
type Range = { first: number; last: number } | null;
const widen = (r: Range, at: number): Range =>
  r ? { first: Math.min(r.first, at), last: Math.max(r.last, at) } : { first: at, last: at };

/**
 * Counts and dates only, one page of closures at a time; the operator sums the pages. `pending`
 * is what `unguard` would mark, by state, with the export window still open (`exportUntil`) and
 * the nominal guard it cuts short (`guardUntil`).
 */
export const summary = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    pending: v.object({ closing: v.number(), purging: v.number(), purged: v.number() }),
    held: v.number(),
    unguarded: v.number(),
    expired: v.number(),
    archived: v.number(),
    exportUntil: range,
    guardUntil: range,
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const result = await ctx.db.query("organizationClosures").paginate(args.paginationOpts);
    const pending = { closing: 0, purging: 0, purged: 0 };
    const counts = { held: 0, unguarded: 0, expired: 0, archived: 0 };
    let exportUntil: Range = null,
      guardUntil: Range = null;
    for (const closure of result.page) {
      const verdict = await verdictOf(ctx, closure);
      if (verdict !== "unguard") {
        counts[verdict]++;
        continue;
      }
      pending[closure.state]++;
      if (closure.state === "closing") exportUntil = widen(exportUntil, closure.exportUntil);
      guardUntil = widen(guardUntil, guardOf(closure));
      if ((await activeHolds(ctx, closure.organizationId)).length) counts.held++;
    }
    return {
      pending,
      ...counts,
      exportUntil,
      guardUntil,
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});

/**
 * Marks one page of D01 closures without guard and continues with the next one. Running it again
 * marks nothing new: a closure already without guard is left alone. Refused before the terms 1.5
 * took effect (`LEGACY_UNGUARD_NOT_IN_EFFECT`). `actor` is the GitHub login of who runs it and
 * `reason` points to the maintainer's go; both stay in the log only.
 */
export const unguard = internalMutation({
  args: { actor: v.string(), reason: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    unguarded: v.number(),
    skipped: v.object({ unguarded: v.number(), expired: v.number(), archived: v.number() }),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    requirePlatformEnvironment();
    const { operator, reason } = operatorAndReason({ operator: args.actor, reason: args.reason });
    const now = Date.now();
    if (now < UNGUARDED_CLOSURE_FROM) throw new Error("LEGACY_UNGUARD_NOT_IN_EFFECT");
    const page = await ctx.db
      .query("organizationClosures")
      .paginate({ cursor: args.cursor, numItems: PAGE });
    const skipped = { unguarded: 0, expired: 0, archived: 0 };
    let unguarded = 0;
    for (const closure of page.page) {
      const verdict = await verdictOf(ctx, closure);
      if (verdict !== "unguard") {
        skipped[verdict]++;
        continue;
      }
      await ctx.db.patch("organizationClosures", closure._id, { withoutGuard: true });
      // A purged closure checks its guard now; one still closing does it when its purge ends.
      if (closure.state === "purged") await armGuard(ctx, closure, now);
      unguarded++;
      // The restricted register takes `organizationClosure:decisions` again after the run (D05):
      // a restore reapplies `withoutGuard` with the decision's own `exportUntil`.
      console.info(
        JSON.stringify({
          type: "organization.closure-unguarded",
          organizationId: closure.organizationId,
          requestedAt: closure.requestedAt,
          exportUntil: closure.exportUntil,
          state: closure.state,
        }),
      );
    }
    console.info(
      JSON.stringify({
        type: "organization.legacy-unguard-page",
        operator,
        reason,
        unguarded,
        skipped,
        isDone: page.isDone,
      }),
    );
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.legacyClosures.unguard, {
        actor: operator,
        reason,
        cursor: page.continueCursor,
      });
    return { unguarded, skipped, isDone: page.isDone };
  },
});
