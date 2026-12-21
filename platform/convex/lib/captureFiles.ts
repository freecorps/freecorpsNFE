import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { CAPTURE_STORE_PARALLELISM } from "./captureValues";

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
