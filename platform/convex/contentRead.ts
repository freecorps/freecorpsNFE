import { v, type ObjectType } from "convex/values";
import { internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { documentItems, documentVersions, getDocument } from "./documents";
import { historyPlan } from "./importHistory";
import { importDetailPlan } from "./imports";
import { getFile } from "./lib/importCore";
import { limitOrganizationAction, requireMembership } from "./lib/organizationAccess";
import { sha256Hex } from "./lib/sha256";
import type { ContentPlan } from "./lib/documentContentPlan";
import { readerArgs } from "./contentReadArgs";

/**
 * The console's readers of version content (ADR 0010, B6). Each has two entry points with the
 * same arguments:
 *
 * - a token query, reactive and cheap: the SHA-256 of the selection. It changes whenever access,
 *   the version, its blob or the page changes;
 * - an internal selection, which the public Node action of `documentContentNode.ts` reads,
 *   renders and selects again, under the caller's identity.
 *
 * The console subscribes to the token and calls the action again when it changes, so the screen
 * follows the database as it did with the queries that read inline.
 */
type ReaderArgs<K extends keyof typeof readerArgs> = ObjectType<(typeof readerArgs)[K]>;

const planned = (plan: ContentPlan | null) => JSON.stringify(plan ? { $plan: plan } : null);
const selectors: {
  [K in keyof typeof readerArgs]: (ctx: QueryCtx, args: ReaderArgs<K>) => Promise<string>;
} = {
  documentDetail: async (ctx, args) => planned(await getDocument(ctx, args)),
  documentItems: async (ctx, args) => planned(await documentItems(ctx, args)),
  documentVersions: async (ctx, args) => planned(await documentVersions(ctx, args)),
  importDetail: async (ctx, args) => planned(await importDetailPlan(ctx, args)),
  importHistory: async (ctx, args) => planned(await historyPlan(ctx, args.fileId)),
};
/**
 * Content reads of one member per minute, in one organization, over the five readers together
 * (#1268). Opening a document reads once, and each of its other tabs and pages once more; an
 * import file reads at most twice. The console reads again only on a click or when the content
 * changes, and keeps what it read, so a person stays far below it.
 */
const READS_PER_MINUTE = 120;
/**
 * Spends one content read of the caller. The action calls it once the first selection proved the
 * access, and before it reads any file: a caller without access is refused there and spends
 * nothing.
 */
export const spend = internalMutation({
  args: {
    from: v.union(
      v.object({ organizationId: v.id("organizations") }),
      v.object({ fileId: v.id("importFiles") }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { from }) => {
    const organizationId =
      "fileId" in from
        ? (await getFile(ctx, from.fileId, undefined, false)).batch.organizationId
        : from.organizationId;
    const { membership } = await requireMembership(ctx, organizationId);
    await limitOrganizationAction(
      ctx,
      "content-read",
      `${organizationId}:${membership._id}`,
      READS_PER_MINUTE,
    );
    return null;
  },
});
const token = async (selection: string) => sha256Hex(new TextEncoder().encode(selection));

export const documentDetail = internalQuery({
  args: readerArgs.documentDetail,
  returns: v.string(),
  handler: (ctx, args) => selectors.documentDetail(ctx, args),
});
export const documentDetailToken = query({
  args: readerArgs.documentDetail,
  returns: v.string(),
  handler: async (ctx, args) => token(await selectors.documentDetail(ctx, args)),
});
export const documentItemsPage = internalQuery({
  args: readerArgs.documentItems,
  returns: v.string(),
  handler: (ctx, args) => selectors.documentItems(ctx, args),
});
export const documentItemsToken = query({
  args: readerArgs.documentItems,
  returns: v.string(),
  handler: async (ctx, args) => token(await selectors.documentItems(ctx, args)),
});
export const documentVersionsPage = internalQuery({
  args: readerArgs.documentVersions,
  returns: v.string(),
  handler: (ctx, args) => selectors.documentVersions(ctx, args),
});
export const documentVersionsToken = query({
  args: readerArgs.documentVersions,
  returns: v.string(),
  handler: async (ctx, args) => token(await selectors.documentVersions(ctx, args)),
});
export const importDetail = internalQuery({
  args: readerArgs.importDetail,
  returns: v.string(),
  handler: (ctx, args) => selectors.importDetail(ctx, args),
});
export const importDetailToken = query({
  args: readerArgs.importDetail,
  returns: v.string(),
  handler: async (ctx, args) => token(await selectors.importDetail(ctx, args)),
});
export const importHistory = internalQuery({
  args: readerArgs.importHistory,
  returns: v.string(),
  handler: (ctx, args) => selectors.importHistory(ctx, args),
});
export const importHistoryToken = query({
  args: readerArgs.importHistory,
  returns: v.string(),
  handler: async (ctx, args) => token(await selectors.importHistory(ctx, args)),
});
