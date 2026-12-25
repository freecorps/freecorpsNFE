import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { decodeDocumentContent } from "./lib/documentContent";
import { DOCUMENT_CONTENT_MIME } from "./lib/documentValues";
import { coldObjects, coldTierEnabled } from "./lib/coldObjects";
import { sha256Hex } from "./lib/sha256";
import { encodeOriginal, ORIGINAL_OBJECT_MIME } from "./lib/documentOriginalRead";
import { COLD_SLICE } from "./coldTier";

type Bucket = ReturnType<typeof coldObjects>;
type Plan = {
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
type PlannedObject =
  | ({ kind: "version" } & Plan["versions"][number])
  | ({ kind: "original" } & Plan["originals"][number]);

/**
 * Puts `bytes` under `key` unless the object already there has the same hash and size, then reads
 * it back and compares the hash. The key is fixed by organization, row and hash, so an object
 * there is one an earlier passage wrote and never attached (a refused item, a claim that changed):
 * under the lock of a Production guard year the bucket refuses to overwrite it, so writing it
 * again would fail at every sweep. A different object there is written over: on Sandbox the put
 * replaces it; under the lock the bucket refuses (409) and the object is not attached. A put that
 * ran out of time may have stored the object: nothing is attached, and the next passage finds it.
 */
async function place(
  bucket: Bucket,
  key: string,
  bytes: Uint8Array,
  objectSha256: string,
  contentType: string,
) {
  if (!(await bucket.holds(key, bytes.length, objectSha256)))
    await bucket.put(key, bytes, contentType);
  if (!(await bucket.holds(key, bytes.length, objectSha256)))
    throw new Error("COLD_TIER_READBACK_MISMATCH");
}

/**
 * Writes one object to the bucket and reads it back (`place`), returning what `attachMany`
 * needs. A version: read the hot blob and check it with the codec. An XML original (ADR 0010,
 * decision 8): the raw bytes, checked by their size and hash, go as a deterministic gzip.
 */
async function writeObject(ctx: ActionCtx, bucket: Bucket, object: PlannedObject) {
  const { objectKey: key, storageId } = object;
  const blob = await ctx.storage.get(storageId);
  if (object.kind === "version") {
    if (!blob) throw new Error("COLD_TIER_BLOB_MISSING");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Throws on a damaged blob: only content that reads back as phase B wrote it moves.
    await decodeDocumentContent(bytes, object);
    const objectSha256 = await sha256Hex(bytes);
    await place(bucket, key, bytes, objectSha256, DOCUMENT_CONTENT_MIME);
    const { versionId } = object;
    return {
      kind: "version" as const,
      versionId,
      storageId,
      objectKey: key,
      objectSha256,
      objectSize: bytes.length,
    };
  }
  if (!blob) throw new Error("COLD_TIER_ORIGINAL_MISSING");
  const raw = new Uint8Array(await blob.arrayBuffer());
  if (raw.length !== object.size || (await sha256Hex(raw)) !== object.sha256)
    throw new Error("COLD_TIER_ORIGINAL_MISMATCH");
  const encoded = await encodeOriginal(raw);
  await place(bucket, key, encoded.bytes, encoded.objectSha256, ORIGINAL_OBJECT_MIME);
  return {
    kind: "original" as const,
    artifactId: object.artifactId,
    storageId,
    objectKey: key,
    objectSha256: encoded.objectSha256,
    objectSize: encoded.objectSize,
  };
}

/**
 * Moves the published versions of one claimed note to the cold tier (ADR 0010, phase C1), then
 * the note's XML originals, in slices of `COLD_SLICE` objects (#163). For each slice: record the
 * intents of all its objects (`coldTier.intendMany`), write and read back each object in turn,
 * then point the rows at the objects written (`coldTier.attachMany`). The intents go first: a
 * write whose attach never comes is collected as an orphan, unless the lock of its guard year
 * keeps it; then the next passage finds it in place and attaches it without writing it again.
 *
 * Every object of a slice is written before its single attach, so a failure can leave more
 * objects written and unattached than one object at a time did:
 * - the claim changed (or an intent is being collected): `intendMany` writes nothing and the
 *   claim is given back; or `attachMany` attaches nothing, and every object written in the slice
 *   stays unattached;
 * - an object refused by `attachMany`: those before it are attached; it and the rest of the
 *   slice, already written, stay unattached;
 * - a write or read-back that fails at object k: the objects before k are attached, then the
 *   claim is given back; k and the rest keep only their intents;
 * - an error after a slice committed: what it attached stays, and the next sweep moves the rest.
 * Unattached objects keep their intents: the collection deletes them once out of any lock, and a
 * later passage of the note reuses them (`place`).
 *
 * A version or an original already moved stays cold, so the claim given back keeps the note
 * `moving` and the next sweep resumes it. With `runId`, the passage is the cold stage of that
 * rehydration (ADR 0010, C2), driven by `coldArchiveRehydration.coldStep`, under the same checks.
 */
export const move = internalAction({
  args: {
    documentId: v.id("fiscalDocuments"),
    claimedAt: v.number(),
    runId: v.optional(v.id("coldArchiveRuns")),
  },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    const claim = { documentId: args.documentId, claimedAt: args.claimedAt };
    const plan = await ctx.runQuery(internal.coldTier.movePlan, args);
    if (plan.state === "skip") {
      await ctx.runMutation(internal.coldTier.giveBack, args);
      return plan.reason;
    }
    const objects: PlannedObject[] = [
      ...plan.versions.map((version) => ({ kind: "version" as const, ...version })),
      ...plan.originals.map((original) => ({ kind: "original" as const, ...original })),
    ];
    try {
      const bucket = coldObjects();
      for (let from = 0; from < objects.length; from += COLD_SLICE) {
        const slice = objects.slice(from, from + COLD_SLICE);
        if (
          !(await ctx.runMutation(internal.coldTier.intendMany, {
            ...claim,
            objectKeys: slice.map((object) => object.objectKey),
          }))
        )
          throw new Error("COLD_TIER_INTENT_REFUSED");
        const written = [];
        let failure: unknown = null;
        for (const object of slice) {
          try {
            written.push(await writeObject(ctx, bucket, object));
          } catch (error) {
            failure = error;
            break;
          }
        }
        // The objects written before a failure are attached; the failed one and the rest are not.
        if (written.length) {
          const attached = await ctx.runMutation(internal.coldTier.attachMany, {
            ...args,
            items: written,
          });
          // The claim or a row changed meanwhile; the objects not attached, unreferenced, are
          // collected with their intents (`coldTier.orphans`). A write failure in the same slice
          // stays in the message, so the log names both.
          if (attached < written.length)
            throw new Error(
              failure
                ? `COLD_TIER_ATTACH_REFUSED after ${failure instanceof Error ? failure.message : "unknown"}`
                : "COLD_TIER_ATTACH_REFUSED",
            );
        }
        if (failure) throw failure;
      }
    } catch (error) {
      console.warn(
        `cold tier: ${args.documentId} stays hot: ${error instanceof Error ? error.message : "unknown"}`,
      );
      await ctx.runMutation(internal.coldTier.giveBack, args);
      return "failed";
    }
    return await ctx.runMutation(internal.coldTier.finish, args);
  },
});

/**
 * Deletes the objects the fiscal guard queued when it purged cold versions, once each is due, and
 * the orphans. It schedules its own next round (`coldTier.collected`), so it reads the gate first,
 * as every scheduled step does: with the tier off, the queue waits for the next sweep.
 */
export const collect = internalAction({
  args: {},
  returns: v.number(),
  handler: async (ctx): Promise<number> => {
    if (!coldTierEnabled()) return 0;
    await ctx.runMutation(internal.coldTier.collecting, {});
    const rows = await ctx.runQuery(internal.coldTier.deletions, { now: Date.now() });
    const orphans = await ctx.runMutation(internal.coldTier.orphans, {});
    const bucket = coldObjects();
    let done = 0;
    for (const row of rows) {
      const ok = (await bucket.delete(row.objectKey)) === "deleted";
      await ctx.runMutation(internal.coldTier.deleted, {
        id: row.id,
        requestedAt: row.requestedAt,
        failed: !ok,
      });
      if (ok) done++;
    }
    for (const orphan of orphans) {
      const outcome = await bucket.delete(orphan.objectKey);
      // It may still land: the orphan stays held, and a later round deletes it again.
      if (outcome === "unanswered") continue;
      await ctx.runMutation(internal.coldTier.orphanDone, {
        id: orphan.id,
        collectingUntil: orphan.collectingUntil,
        deleted: outcome === "deleted",
      });
      if (outcome === "deleted") done++;
    }
    await ctx.runMutation(internal.coldTier.collected, {});
    return done;
  },
});
