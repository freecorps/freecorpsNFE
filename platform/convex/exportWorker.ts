"use node";
import { sha256HexSync } from "./lib/sha256Node";
import { gzipSync } from "node:zlib";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { projectNfeItem } from "@freecorps/contracts";
import { resolveParts } from "./documentContentNode";
import { part, type ContentNeed } from "./lib/documentContentPlan";
import { payloadOf } from "./lib/documentCore";
import { readOriginal } from "./lib/documentOriginalRead";
import { zipSync } from "fflate";
import type { ProductEnvironment } from "./lib/environmentAccess";
import {
  accumulate,
  finishConference,
  reportHeader,
  reportRow,
  reportSummary,
  type NfseCheckpoint,
} from "./lib/nfseExport";

export const run = internalAction({
  args: { exportId: v.id("documentExports"), sequence: v.number() },
  returns: v.null(),
  handler: runExport,
});

/**
 * Fills the `$content` records of a page (ADR 0010, B5): a version's payload, or the items of a
 * position range, read from the version's content. Other records pass through unchanged.
 */
async function resolveRecords(ctx: ActionCtx, records: string, needs: string) {
  const plan = { renderer: "export", data: null, needs: JSON.parse(needs) as ContentNeed[] };
  if (!plan.needs.length) return records;
  const parts = await resolveParts(ctx.storage, plan);
  return records
    .split("\n")
    .flatMap((line) => {
      if (!line.startsWith('{"$content"')) return [line];
      const {
        $content: key,
        $items: range,
        ...record
      } = JSON.parse(line) as {
        $content: string;
        $items?: { versionId: string; from: number; count: number };
      } & Record<string, unknown>;
      if (!range)
        return [JSON.stringify({ ...record, payload: payloadOf(part(parts, key, "result")) })];
      const items = part(parts, key, "items");
      // The checkpoint already moved past `count` items: fewer would skip some for good.
      if (items.length !== range.count) throw new Error("EXPORT_ITEMS_INCOMPLETE");
      return items.map((item, index) =>
        JSON.stringify({
          type: "item",
          versionId: range.versionId,
          position: range.from + index,
          data: projectNfeItem(JSON.parse(item)),
        }),
      );
    })
    .join("\n");
}
async function storePart(ctx: ActionCtx, bytes: Uint8Array, type: string) {
  const storageId = await ctx.storage.store(new Blob([Uint8Array.from(bytes)], { type }));
  return { storageId, sha256: sha256HexSync(bytes), size: bytes.length };
}
/** XML a step carries at most, below the 20 MiB part limit, as declared by each note's files. */
const NFSE_STEP_BYTES = 16 * 1024 * 1024;
/**
 * One step of an NFS-e export (#746): up to 40 pages of issuances or 4 MiB of XML. A page whose
 * declared XML would pass `NFSE_STEP_BYTES` waits for the next step, which reads it one issuance
 * at a time if needed: the cursor resumes between pages, never inside one. Each XML is
 * the stored file, checked against its size and SHA-256 and put in the ZIP unchanged; a note
 * whose XML is missing or differs stays out of the ZIP and is flagged in the report, so the
 * accountant receives what exists and sees what is missing. Retrying the step reads the same
 * pages again: the sequence fence of `exports.commit` publishes one part only.
 */
async function runNfseExport(
  ctx: ActionCtx,
  args: { exportId: Id<"documentExports">; sequence: number },
  start: { checkpoint: string; requestedAt: number; environment: ProductEnvironment },
): Promise<null> {
  let state = JSON.parse(start.checkpoint) as NfseCheckpoint;
  const files: Record<string, [Uint8Array, { mtime: Date }]> = {};
  const rows: string[] = args.sequence === 0 ? [reportHeader()] : [];
  let bytes = 0,
    done = false;
  for (let n = 0; n < 40 && bytes < 4 * 1024 * 1024 && !done; n++) {
    const step = { ...args, now: Date.now(), cursor: state.cursor };
    let page = await ctx.runQuery(internal.exportNfse.read, step);
    if (bytes + declared(page.entries) > NFSE_STEP_BYTES) {
      if (n > 0) break;
      page = await ctx.runQuery(internal.exportNfse.read, { ...step, single: true });
    }
    let conference = state.conference;
    for (const entry of page.entries) {
      // Each file on its own: a cancelled note whose event is missing still delivers its XML.
      const zipped: string[] = [];
      for (const file of entry.files) {
        if (file.size > 10 * 1024 * 1024) continue;
        const blob = await ctx.storage.get(file.storageId);
        const content = blob ? new Uint8Array(await blob.arrayBuffer()) : null;
        if (!content || content.length !== file.size || sha256HexSync(content) !== file.sha256)
          continue;
        // The request time, so the same notes always give the same ZIP bytes.
        files[file.path] = [content, { mtime: new Date(start.requestedAt) }];
        zipped.push(file.path);
      }
      const available = !entry.missing && zipped.length === entry.files.length;
      rows.push(reportRow(entry, available, zipped, start.environment));
      conference = accumulate(conference, entry, available);
    }
    // The declared sizes, which bound what the ZIP receives: a file that differs stays out.
    bytes += declared(page.entries);
    done = page.done;
    state = { phase: done ? "done" : "nfse", cursor: page.cursor, conference };
  }
  const conference = done ? finishConference(state.conference) : undefined;
  if (conference) rows.push(...reportSummary(conference, start.environment));
  const zipBytes = Object.keys(files).length ? zipSync(files, { level: 6 }) : null;
  const reportBytes = rows.length ? new TextEncoder().encode(rows.join("\r\n") + "\r\n") : null;
  // Checked before storing: a refused step leaves no orphan file behind.
  if ((zipBytes?.length ?? 0) + (reportBytes?.length ?? 0) > 20 * 1024 * 1024)
    throw new Error("EXPORT_LIMIT_EXCEEDED");
  const zip = zipBytes ? await storePart(ctx, zipBytes, "application/zip") : undefined;
  const report = reportBytes ? await storePart(ctx, reportBytes, "text/csv") : undefined;
  await ctx.runMutation(internal.exports.commit, {
    ...args,
    checkpoint: JSON.stringify(state),
    done,
    ...(zip ? { part: zip } : {}),
    ...(report ? { report } : {}),
    ...(conference ? { conference } : {}),
  });
  return null;
}
const declared = (entries: Array<{ files: Array<{ size: number }> }>) =>
  entries.reduce((sum, entry) => sum + entry.files.reduce((s, file) => s + file.size, 0), 0);
export async function runExport(
  ctx: ActionCtx,
  args: { exportId: Id<"documentExports">; sequence: number },
): Promise<null> {
  const start = await ctx.runQuery(internal.exportSource.start, { ...args, now: Date.now() });
  if (!start) return null;
  if (!(await ctx.runMutation(internal.exports.reservePart, args))) return null;
  if (start.format === "nfse") return runNfseExport(ctx, args, start);
  let checkpoint = start.checkpoint,
    done = false,
    bytes = 0;
  const lines: string[] = [start.header];
  for (let n = 0; n < 40 && bytes < 4 * 1024 * 1024 && !done;) {
    const page = await ctx.runQuery(internal.exportSource.read, {
      ...args,
      now: Date.now(),
      checkpoint,
      maxSteps: 40 - n,
      maxBytes: 4 * 1024 * 1024 - bytes,
    });
    n += page.steps;
    const records = await resolveRecords(ctx, page.records, page.needs);
    if (records) {
      lines.push(records);
      bytes += Buffer.byteLength(records);
    }
    if (page.original) {
      if (page.original.source.size > 10 * 1024 * 1024)
        throw new Error("EXPORT_ORIGINAL_TOO_LARGE");
      // Hot or cold (ADR 0010, decision 8): a cold object is checked by `readOriginal` too.
      const stored = await readOriginal(ctx.storage, page.original.source);
      if (!stored || stored.length !== page.original.source.size)
        throw new Error("EXPORT_ORIGINAL_UNAVAILABLE");
      const original = Buffer.from(stored);
      const sha256 = sha256HexSync(original);
      if (sha256 !== page.original.source.sha256) throw new Error("EXPORT_ORIGINAL_HASH_MISMATCH");
      const record = JSON.stringify({
        type: "original",
        artifactId: page.original.artifactId,
        sha256,
        encoding: "base64",
        content: original.toString("base64"),
      });
      lines.push(record);
      bytes += Buffer.byteLength(record);
    }
    checkpoint = page.checkpoint;
    done = page.done;
  }
  lines.push(JSON.stringify({ type: "part-end", final: done }));
  const compressed = gzipSync(lines.join("\n") + "\n");
  if (compressed.length > 20 * 1024 * 1024) throw new Error("EXPORT_LIMIT_EXCEEDED");
  const storageId = await ctx.storage.store(
    new Blob([Uint8Array.from(compressed)], { type: "application/vnd.freecorps.export+gzip" }),
  );
  // A lost response may retry this step. The sequence fence commits one part only.
  await ctx.runMutation(internal.exports.commit, {
    ...args,
    checkpoint,
    done,
    part: {
      storageId,
      sha256: sha256HexSync(compressed),
      size: compressed.length,
    },
  });
  return null;
}
