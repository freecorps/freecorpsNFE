import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { backfillListing, markListingCountReady } from "./lib/listingCount";

/**
 * Brings into the count of the document list (#39, `lib/listingCount.ts`) the listings written
 * before it existed. Run once after the rollout on each deployment with data, with
 * `{"cursor":null}`; it goes through `documentListings` 100 rows at a time, each page scheduling
 * the next (and answering its cursor), and the last marks the count ready. Until then `documents.list` keeps the cursor and
 * shows no total.
 *
 * Safe to repeat and to run beside new traffic: from the rollout every writer keeps the count in
 * the same mutation, and the backfill only inserts what is missing (`insertIfDoesNotExist`). A
 * listing deleted before the backfill reaches it was never counted; one deleted after was counted
 * and leaves with its row. Organizations in the cold archive's custody need nothing apart: their
 * rows either stay hot (and are counted like any other) or leave and come back through writers
 * that keep the count.
 */
export const run = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    scanned: v.number(),
    isDone: v.boolean(),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("documentListings")
      .paginate({ cursor: args.cursor, numItems: 100 });
    for (const row of page.page) await backfillListing(ctx, row);
    if (page.isDone) await markListingCountReady(ctx);
    else
      await ctx.scheduler.runAfter(0, internal.documentListingBackfill.run, {
        cursor: page.continueCursor,
      });
    const result = { scanned: page.page.length, isDone: page.isDone };
    console.info(JSON.stringify({ type: "document_listing_backfill", ...result }));
    return { ...result, cursor: page.isDone ? null : page.continueCursor };
  },
});
