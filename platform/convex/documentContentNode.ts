"use node";
import { sha256HexSync } from "./lib/sha256Node";
import type { FunctionArgs } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { DocumentContent } from "./lib/documentContent";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { readStoredContent, type ContentStorage } from "./lib/documentContentRead";
import {
  extractParts,
  selectedPlan,
  storedRef,
  type ContentPlan,
  type PlannedParts,
} from "./lib/documentContentPlan";
import { renderPlan } from "./lib/documentRender";
import { action } from "./_generated/server";
import {
  documentDetail,
  historyResult,
  importDetailResult,
  itemsPage,
  versionsPage,
} from "./lib/documentValues";
import { readerArgs } from "./contentReadArgs";

/**
 * The parts of every need of a plan: inline as the query read them, or from the blob, one version
 * at a time, keeping only what the plan asked for. The runtime is Node: the headroom proof of
 * ADR 0010 (docs/v1.0/evidence/642/margin-hosted.md) measured 3x the cap here.
 */
export async function resolveParts(storage: ContentStorage, plan: ContentPlan) {
  const parts: PlannedParts = {};
  for (const need of plan.needs)
    parts[need.key] =
      "inline" in need
        ? need.inline
        : extractParts(await readStoredContent(storage, need.blob, need.blob), need.want);
  return parts;
}

/** A selection answered with `{ $plan }`; anything else is already the response. */
const unwrap = selectedPlan;

/** Three tries before giving up when the document keeps changing between selections. */
const MAX_TRIES = 3;

/** Whether the second selection confirms the response rendered from the first. */
type Confirms = (selected: string, again: string) => boolean;
const sameSelection: Confirms = (selected, again) => selected === again;

/**
 * The second selection still asks, under the same key, for every version the first one read: the
 * access held (a denial throws) and each version and blob read is still the current one. Data
 * and needs the first did not have may differ. For a batch summary, which changes with every
 * file the batch processes, the response is then the batch as the first selection saw it (#650);
 * the next request brings the next state.
 */
export const sameNeeds: Confirms = (selected, again) => {
  const first = unwrap(selected);
  const second = unwrap(again);
  if (!first || !second) return selected === again;
  const current = new Map(second.needs.map((need) => [need.key, JSON.stringify(need)]));
  return first.needs.every((need) => current.get(need.key) === JSON.stringify(need));
};

/**
 * Selects, reads, renders, then selects again: the response leaves only when the second selection
 * confirms the first (by default, the same text), so access, the version and its blob held from
 * the selection to the response.
 *
 * `first` is the selection the caller already made: a REST route, or a console reader before
 * spending the member's limit. It proves nothing: what it
 * says to read is released only if the selection made here, after the read, confirms it.
 */
export async function readSelected(
  select: () => Promise<string>,
  storage: ContentStorage,
  confirms: Confirms = sameSelection,
  first?: string,
) {
  let selected = first ?? (await select());
  for (let attempt = 1; ; attempt++) {
    const plan = unwrap(selected);
    if (!plan) return selected;
    const data = JSON.stringify(renderPlan(plan, await resolveParts(storage, plan)));
    const again = await select();
    if (confirms(selected, again)) return data;
    if (attempt >= MAX_TRIES) throw new ConvexError({ code: "UNAVAILABLE" });
    selected = again;
  }
}

const restArgs = {
  keyHash: v.string(),
  environment: v.string(),
  company: v.string(),
  path: v.string(),
  search: v.string(),
};
/** The route's own selection (`handedSelection`), absent when it is too large to hand over. */
const selected = v.optional(v.string());
/** REST reads of `documentRest.dispatch` whose selection needs a blob (`lib/documentRender.ts`). */
export const restRead = internalAction({
  args: { ...restArgs, selected },
  returns: v.string(),
  handler: async (ctx, { selected, ...args }): Promise<string> =>
    readSelected(
      () => ctx.runQuery(internal.documentRest.dispatch, args),
      ctx.storage,
      undefined,
      selected,
    ),
});

/**
 * REST GET of imports: the batch summary and a file's history (`importRest.read`). The summary
 * changes with every file the batch processes, so its second selection only confirms the versions
 * read (`sameNeeds`); the history of one file keeps the same selection.
 */
export const importRead = internalAction({
  args: { keyHash: v.string(), environment: v.string(), path: v.string(), selected },
  returns: v.string(),
  handler: async (ctx, { selected, ...args }): Promise<string> =>
    readSelected(
      () => ctx.runQuery(internal.importRest.read, args),
      ctx.storage,
      importConfirms(args.path),
      selected,
    ),
});

/** `sameNeeds` for the batch summary only; a file's history keeps the same selection. */
export function importConfirms(path: string): Confirms | undefined {
  return path.includes("/files/") ? undefined : sameNeeds;
}

/**
 * The whole content of one version for the workers that need more than a part: from the blob
 * when the version has one, else from the row. Items stay out of the inline copy; no worker
 * here reads them.
 */
export async function versionContent(
  storage: ContentStorage,
  version: Doc<"documentVersions">,
): Promise<Omit<DocumentContent, "items">> {
  const ref = storedRef(version);
  if (ref) {
    const { items: _items, ...content } = await readStoredContent(storage, ref, ref);
    return content;
  }
  if (version.result === undefined)
    throw new ConvexError({ code: "DOCUMENT_CONTENT_CORRUPT", reason: "inline content" });
  return {
    result: version.result,
    ...(version.fiscalEvidence === undefined ? {} : { fiscalEvidence: version.fiscalEvidence }),
  };
}

/**
 * The snapshot of an evidence row. Inline while the row keeps it; once B8 moves it, from the blob
 * of the version that wrote it, checked against `snapshotSha256`.
 */
export async function evidenceSnapshot(
  storage: ContentStorage,
  row: Doc<"documentFiscalEvidence">,
  version: Doc<"documentVersions"> | undefined,
) {
  if (row.snapshot !== undefined) return row.snapshot;
  const snapshot = version ? (await versionContent(storage, version)).snapshot : undefined;
  if (
    snapshot === undefined ||
    !row.snapshotSha256 ||
    sha256HexSync(snapshot) !== row.snapshotSha256
  )
    throw new ConvexError({ code: "DOCUMENT_CONTENT_CORRUPT", reason: "snapshot" });
  return snapshot;
}

/**
 * The console's readers (B6): the same selection as the token query of `contentRead.ts`, under
 * the caller's identity, read and rendered here. The console calls them again when the token
 * changes. The first selection proves the access; only then the read counts against the member's
 * limit, once per call, and only then a file is read.
 */
async function consoleRead(
  ctx: ActionCtx,
  from: FunctionArgs<typeof internal.contentRead.spend>["from"],
  select: () => Promise<string>,
): Promise<unknown> {
  const first = await select();
  await ctx.runMutation(internal.contentRead.spend, { from });
  return JSON.parse(await readSelected(select, ctx.storage, undefined, first));
}
export const documentDetailRead = action({
  args: readerArgs.documentDetail,
  returns: documentDetail,
  handler: async (ctx, args): Promise<Infer<typeof documentDetail>> =>
    (await consoleRead(ctx, { organizationId: args.organizationId }, (): Promise<string> =>
      ctx.runQuery(internal.contentRead.documentDetail, args),
    )) as Infer<typeof documentDetail>,
});
export const documentItemsRead = action({
  args: readerArgs.documentItems,
  returns: itemsPage,
  handler: async (ctx, args): Promise<Infer<typeof itemsPage>> =>
    (await consoleRead(ctx, { organizationId: args.organizationId }, (): Promise<string> =>
      ctx.runQuery(internal.contentRead.documentItemsPage, args),
    )) as Infer<typeof itemsPage>,
});
export const documentVersionsRead = action({
  args: readerArgs.documentVersions,
  returns: versionsPage,
  handler: async (ctx, args): Promise<Infer<typeof versionsPage>> =>
    (await consoleRead(ctx, { organizationId: args.organizationId }, (): Promise<string> =>
      ctx.runQuery(internal.contentRead.documentVersionsPage, args),
    )) as Infer<typeof versionsPage>,
});
export const importDetailRead = action({
  args: readerArgs.importDetail,
  returns: importDetailResult,
  handler: async (ctx, args): Promise<Infer<typeof importDetailResult>> =>
    (await consoleRead(ctx, { fileId: args.fileId }, (): Promise<string> =>
      ctx.runQuery(internal.contentRead.importDetail, args),
    )) as Infer<typeof importDetailResult>,
});
export const importHistoryRead = action({
  args: readerArgs.importHistory,
  returns: historyResult,
  handler: async (ctx, args): Promise<Infer<typeof historyResult>> =>
    (await consoleRead(ctx, { fileId: args.fileId }, (): Promise<string> =>
      ctx.runQuery(internal.contentRead.importHistory, args),
    )) as Infer<typeof historyResult>,
});
