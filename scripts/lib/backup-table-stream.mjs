import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, writeFile, open, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { dirname, join } from "node:path";

// One Convex record, including JSON encoding overhead; never buffer an entire table.
export const ROW_LIMIT = 16 * 1024 ** 2;
export async function* tableRows(path) {
  const decoder = new StringDecoder("utf8");
  let pending = "",
    pendingBytes = 0;
  // Conte cada trecho uma vez, inclusive quando a linha ocupa vários buffers.
  function append(part) {
    pendingBytes += Buffer.byteLength(part);
    assert.ok(pendingBytes <= ROW_LIMIT, "Linha JSONL acima do limite de processamento");
    pending += part;
  }
  for await (const chunk of createReadStream(path, { highWaterMark: 64 * 1024 })) {
    const text = decoder.write(chunk);
    let start = 0,
      end;
    while ((end = text.indexOf("\n", start)) >= 0) {
      const part = text.slice(start, end);
      // Uma unidade UTF-16 ocupa no máximo três bytes em UTF-8.
      if (!pending && part.length * 3 <= ROW_LIMIT) {
        if (part) yield part;
      } else {
        append(part);
        yield pending;
        pending = "";
        pendingBytes = 0;
      }
      start = end + 1;
    }
    append(text.slice(start));
  }
  append(decoder.end());
  if (pending) yield pending;
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
async function* merge(paths) {
  const iterators = paths.map((path) => tableRows(path)[Symbol.asyncIterator]());
  try {
    const heads = await Promise.all(iterators.map((iterator) => iterator.next()));
    while (true) {
      let smallest = -1;
      for (let i = 0; i < heads.length; i++)
        if (!heads[i].done && (smallest < 0 || compare(heads[i].value, heads[smallest].value) < 0))
          smallest = i;
      if (smallest < 0) return;
      yield heads[smallest].value;
      heads[smallest] = await iterators[smallest].next();
    }
  } finally {
    await Promise.all(iterators.map((iterator) => iterator.return()));
  }
}

/** Identical to sha256(rows.sort(byCodeUnit).join("\n")), with bounded memory/fan-in. */
export async function sortedTableDigest(rows, tablePath, chunkBytes = 8 * 1024 ** 2) {
  assert.ok(Number.isSafeInteger(chunkBytes) && chunkBytes > 0);
  let directory;
  let sequence = 0;
  const nextPath = () => join(directory, String(sequence++));
  try {
    let runs = [],
      batch = [],
      bytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      directory ??= await mkdtemp(join(dirname(tablePath), "digest-"));
      const path = nextPath();
      await writeFile(path, batch.sort(compare).join("\n") + "\n", { mode: 0o600 });
      runs.push(path);
      batch = [];
      bytes = 0;
    };
    for await (const row of rows) {
      assert.ok(
        Buffer.byteLength(row) <= ROW_LIMIT,
        "Linha JSONL acima do limite de processamento",
      );
      batch.push(row);
      bytes += row.length * 2;
      if (bytes >= chunkBytes) await flush();
    }
    if (!runs.length)
      return createHash("sha256").update(batch.sort(compare).join("\n")).digest("hex");
    await flush();
    while (runs.length > 16) {
      const next = [];
      for (let i = 0; i < runs.length; i += 16) {
        const path = nextPath(),
          file = await open(path, "wx", 0o600);
        try {
          let buffer = "";
          for await (const row of merge(runs.slice(i, i + 16))) {
            buffer += row + "\n";
            if (buffer.length >= 32 * 1024) {
              await file.writeFile(buffer);
              buffer = "";
            }
          }
          if (buffer) await file.writeFile(buffer);
        } finally {
          await file.close();
        }
        next.push(path);
      }
      // Keep only the current merge level; failed passes are cleaned by finally.
      for (const path of runs) await rm(path);
      runs = next;
    }
    const hash = createHash("sha256");
    let first = true;
    for await (const row of merge(runs)) {
      if (!first) hash.update("\n");
      hash.update(row);
      first = false;
    }
    return hash.digest("hex");
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
