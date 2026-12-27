import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { exportAllowed } from "./lib/exportAccess";
import { deny } from "./lib/organizationAccess";
import { operationStateOf, type IssuanceSnapshot } from "./lib/issuanceCore";
import { competenceStart, nfseEntry, nfsePath, type NfseEntry } from "./lib/nfseExport";
import { stepArgs } from "./exports";

/** Issuances read per query: each match reads its artifacts, cancellation and charge too. */
const ISSUANCES_PER_PAGE = 25;

/**
 * One page of the company's issuances requested from the competence's first day until the
 * export was requested, with those of the competence as report entries (#746). The competence is
 * in the frozen snapshot, so the page filters it; the index bounds the scan by request time.
 * The situation is the one observed now, like the export's other metadata (`observedAt`).
 */
export const read = internalQuery({
  args: {
    ...stepArgs,
    // The worker's clock: a query never reads it (#45).
    now: v.number(),
    cursor: v.union(v.string(), v.null()),
    // One issuance when a full page would not fit the step: see `runNfseExport`.
    single: v.optional(v.boolean()),
  },
  returns: v.object({ entries: v.array(nfseEntry), cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, args) => {
    const job = await ctx.db.get("documentExports", args.exportId);
    if (
      !job ||
      job.state !== "running" ||
      job.sequence !== args.sequence ||
      job.expiresAt <= args.now ||
      job.selection.kind !== "nfse-competence"
    )
      return deny("NOT_FOUND");
    await exportAllowed(ctx, job, args.now);
    const { companyId, competence } = job.selection;
    const page = await ctx.db
      .query("issuances")
      .withIndex("by_organizationId_and_companyId_and_environment_and_createdAt", (q) =>
        q
          .eq("organizationId", job.organizationId)
          .eq("companyId", companyId)
          .eq("environment", job.environment)
          .gte("createdAt", competenceStart(competence))
          .lte("createdAt", job.createdAt),
      )
      .paginate({
        cursor: args.cursor,
        numItems: args.single ? 1 : ISSUANCES_PER_PAGE,
        maximumBytesRead: 2_000_000,
      });
    const entries: NfseEntry[] = [];
    for (const issuance of page.page) {
      const snapshot = JSON.parse(issuance.snapshot) as IssuanceSnapshot;
      if (snapshot.competence !== competence) continue;
      entries.push(await entryOf(ctx, issuance, snapshot));
    }
    return { entries, cursor: page.continueCursor, done: page.isDone };
  },
});

async function entryOf(
  ctx: QueryCtx,
  issuance: Doc<"issuances">,
  snapshot: IssuanceSnapshot,
): Promise<NfseEntry> {
  // Each kind through its own index range: rejected cancellations never push the XML out.
  const ofKind = async (kind: "nfse" | "cancel-event") =>
    (
      await ctx.db
        .query("issuanceArtifacts")
        .withIndex("by_issuanceId_and_kind", (q) =>
          q.eq("issuanceId", issuance._id).eq("kind", kind),
        )
        .take(20)
    ).filter((row) => row.organizationId === issuance.organizationId);
  const artifacts = [...(await ofKind("nfse")), ...(await ofKind("cancel-event"))];
  const cancellation = issuance.cancellationId
    ? await ctx.db.get("issuanceCancellations", issuance.cancellationId)
    : null;
  const pending =
    issuance.state === "processing"
      ? issuance.operationId
      : issuance.state === "authorized" && cancellation?.state === "processing"
        ? cancellation.operationId
        : null;
  const operationState = pending && operationStateOf(await ctx.db.get("operations", pending));
  // The charge row that asked for the issuance; a duplicate of the same payment under another
  // id is `ignored` and a refund row is `refund`, as in `stripe.ts`.
  const events = await ctx.db
    .query("stripeEvents")
    .withIndex("by_issuanceId", (q) => q.eq("issuanceId", issuance._id))
    .take(20);
  const charge =
    events.find((row) => row.state !== "ignored" && row.state !== "refund") ?? events[0];
  const cancelled = issuance.state === "cancelled";
  const wanted: Array<{ role: "nfse" | "cancel-event"; row: Doc<"issuanceArtifacts"> | null }> = [];
  if (issuance.state === "authorized" || cancelled)
    wanted.push({ role: "nfse", row: artifacts.find((row) => row.kind === "nfse") ?? null });
  if (cancelled)
    wanted.push({
      role: "cancel-event",
      // The event of the cancellation the tax authority registered, the issuance's last one.
      row:
        artifacts.find(
          (row) => row.kind === "cancel-event" && row.cancellationId === issuance.cancellationId,
        ) ?? null,
    });
  const entry = {
    accessKey: issuance.accessKey ?? null,
    series: issuance.series,
    number: issuance.number,
  };
  return {
    issuanceId: issuance._id,
    state: issuance.state,
    cancellation:
      cancellation && cancellation.issuanceId === issuance._id ? cancellation.state : null,
    stopped: operationState === "paused" || operationState === "failed" ? operationState : null,
    ...entry,
    nfseNumber: issuance.nfseNumber ?? null,
    competence: snapshot.competence,
    issueDate: snapshot.issueDate,
    currency: snapshot.amount.currency,
    amount: snapshot.amount.value,
    brl: snapshot.serviceBrl ?? issuance.exchange?.brlAmount ?? null,
    chargeReference:
      charge?.organizationId === issuance.organizationId ? (charge.chargeId ?? null) : null,
    // The tax authority's codes, as the console lists them; the platform's code otherwise.
    code:
      (issuance.rejections ?? []).flatMap((item) => (item.code ? [item.code] : [])).join(", ") ||
      issuance.code ||
      null,
    files: wanted.flatMap(({ role, row }) =>
      row
        ? [
            {
              path: nfsePath(entry, role, cancelled),
              storageId: row.storageId,
              sha256: row.sha256,
              size: row.size,
            },
          ]
        : [],
    ),
    missing: wanted.some(({ row }) => !row),
  };
}
