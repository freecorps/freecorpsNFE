import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { CAPTURE_ENVELOPE_SLICE, CAPTURE_STORE_PARALLELISM } from "./captureValues";
import type { Claim } from "./operationCore";

/**
 * Deletes files no record holds. A failed delete leaves an orphan file, never a wrong record, so
 * it does not replace the result or the error the caller is about to return.
 */
export const deleteFiles = async (ctx: ActionCtx, storageIds: Id<"_storage">[]) => {
  await Promise.allSettled(storageIds.map((storageId) => ctx.storage.delete(storageId)));
};

/**
 * Stores the envelopes' files, `CAPTURE_STORE_PARALLELISM` at a time, and returns their ids in
 * order. If one store fails, the files already stored are deleted before the error escapes.
 */
export async function storeEnvelopes(ctx: ActionCtx, files: Uint8Array[]) {
  const storageIds: Id<"_storage">[] = [];
  for (let start = 0; start < files.length; start += CAPTURE_STORE_PARALLELISM) {
    const stored = await Promise.allSettled(
      files
        .slice(start, start + CAPTURE_STORE_PARALLELISM)
        .map((xml) =>
          ctx.storage.store(new Blob([Uint8Array.from(xml)], { type: "application/xml" })),
        ),
    );
    for (const result of stored) if (result.status === "fulfilled") storageIds.push(result.value);
    const failure = stored.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure) {
      await deleteFiles(ctx, storageIds);
      throw failure.reason;
    }
  }
  return storageIds;
}

type ReadEnvelope = {
  nsu: string;
  schema: string;
  sha256: string;
  eventType: string | null;
  xml: Uint8Array;
};
/**
 * Stores and records an answer's envelopes, in order, in slices: one transaction per slice, not
 * per envelope (#163). A retry resumes at the batch's `saved`: the slices before it find their
 * entries and only delete the repeated files. `false` when the claim changed or a stored NSU came
 * with other content: the caller's result is then uncertain.
 */
export async function persistEnvelopes(
  ctx: ActionCtx,
  claim: Claim,
  batchId: Id<"captureBatches">,
  envelopes: readonly ReadEnvelope[],
): Promise<boolean> {
  for (let from = 0; from < envelopes.length; from += CAPTURE_ENVELOPE_SLICE) {
    const slice = envelopes.slice(from, from + CAPTURE_ENVELOPE_SLICE);
    const storageIds = await storeEnvelopes(
      ctx,
      slice.map((envelope) => envelope.xml),
    );
    let saved: { saved: number; stop: "changed" | "conflict" | null };
    try {
      saved = await ctx.runMutation(internal.captureProcessing.envelopes, {
        ...claim,
        batchId,
        from,
        items: slice.map((envelope, index) => ({
          nsu: envelope.nsu,
          schema: envelope.schema,
          sha256: envelope.sha256,
          eventType: envelope.eventType,
          size: envelope.xml.length,
          storageId: storageIds[index]!,
        })),
      });
    } catch (error) {
      // A refusal (`deny`) rolled the whole slice back, so none of its files is attached, and
      // the storage sweep (`importUpload.sweepPage`) only collects the import, content and
      // export types, not `application/xml`. Any other error may come after the commit: the
      // files stay, and the operation watchdog retains the uncertain effect.
      if (error instanceof ConvexError) await deleteFiles(ctx, storageIds);
      throw error;
    }
    if (saved.stop !== null) {
      // `changed`: nothing of the slice was written. `conflict`: the items before `saved` were,
      // with the stream's attention; the rest keep no record.
      await deleteFiles(ctx, storageIds.slice(saved.saved));
      return false;
    }
  }
  return true;
}
