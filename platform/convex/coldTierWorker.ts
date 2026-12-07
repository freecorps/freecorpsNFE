import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { decodeDocumentContent } from "./lib/documentContent";
import { DOCUMENT_CONTENT_MIME } from "./lib/documentValues";
import { coldObjects, sha256Hex } from "./lib/coldObjects";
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
 * Writes one object to the bucket and reads it back, returning what `attachMany` needs. A version:
 * read the hot blob, check it with the codec, write it and compare the bytes read back. An XML
 * original (ADR 0010, decision 8): the raw bytes, checked by their hash, go as a deterministic
 * gzip. The key is fixed by organization, row and hash, so a repeated action writes the same
 * bytes to the same key.
 */
async function writeObject(ctx: ActionCtx, bucket: Bucket, object: PlannedObject) {
  const { objectKey: key, storageId } = object;
  const blob = await ctx.storage.get(storageId);
  if (object.kind === "version") {
    if (!blob) throw new Error("COLD_TIER_BLOB_MISSING");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Throws on a damaged blob: only content that reads back as phase B wrote it moves.
    await decodeDocumentContent(bytes, object);
    await bucket.put(key, bytes, DOCUMENT_CONTENT_MIME);
    const back = await bucket.get(key);
    const objectSha256 = await sha256Hex(bytes);
    if (!back || (await sha256Hex(back)) !== objectSha256)
      throw new Error("COLD_TIER_READBACK_MISMATCH");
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
  await bucket.put(key, encoded.bytes, ORIGINAL_OBJECT_MIME);
  const back = await bucket.get(key);
  if (!back || (await sha256Hex(back)) !== encoded.objectSha256)
    throw new Error("COLD_TIER_READBACK_MISMATCH");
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
 * write whose attach never comes is collected as an orphan.
 *
 * Partial failures leave the note as the passage of one object at a time did:
 * - the claim changed (or an intent is being collected): `intendMany` writes nothing and the
 *   claim is given back; `attachMany` attaches nothing, and the slice's objects are orphans;
 * - an object refused by `attachMany`: those before it stay attached, the rest are orphans;
 * - a write or read-back that fails at object k: the objects before k are attached, then the
 *   claim is given back; k and the rest keep only their intents;
 * - an error after a slice committed: what it attached stays, and the next sweep moves the rest.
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
        // The objects written before a failure are attached, as one object at a time left them.
        if (written.length) {
          const attached = await ctx.runMutation(internal.coldTier.attachMany, {
            ...args,
            items: written,
          });
          // The claim or a row changed meanwhile; the objects not attached, unreferenced, are
          // collected with their intents (`coldTier.orphans`).
          if (attached < written.length) throw new Error("COLD_TIER_ATTACH_REFUSED");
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

/** Deletes the objects the fiscal guard queued when it purged cold versions. */
export const collect = internalAction({
  args: {},
  returns: v.number(),
  handler: async (ctx): Promise<number> => {
    const rows = await ctx.runQuery(internal.coldTier.deletions, {});
    const orphans = await ctx.runMutation(internal.coldTier.orphans, {});
    const bucket = coldObjects();
    const remove = async (key: string) => {
      try {
        await bucket.delete(key);
        return true;
      } catch {
        return false;
      }
    };
    let done = 0;
    for (const row of rows) {
      const ok = await remove(row.objectKey);
      await ctx.runMutation(internal.coldTier.deleted, { id: row.id, failed: !ok });
      if (ok) done++;
    }
    for (const orphan of orphans) {
      const ok = await remove(orphan.objectKey);
      await ctx.runMutation(internal.coldTier.orphanDone, { id: orphan.id, deleted: ok });
      if (ok) done++;
    }
    if (rows.length === 32 || orphans.length === 32)
      await ctx.scheduler.runAfter(60_000, internal.coldTierWorker.collect, {});
    return done;
  },
});
