import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../lib/repo-root.mjs";

const [flag, ref, size = "10000", ...extra] = process.argv.slice(2);
assert.ok(flag === "--base" && ref && !extra.length, "Use --base <ref> [arquivos|--locks]");
const locks = size === "--locks";
const count = Number(size);
assert.ok(
  locks || (Number.isSafeInteger(count) && count >= 1 && count <= 100000),
  "Use de 1 a 100000 arquivos",
);
const git = (...args) => execFileSync("git", args, { cwd: repoRoot });
const base = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
  .toString()
  .trim();
const dir = await mkdtemp(join(tmpdir(), "fnfe-bench-storage-"));

// Cópias separadas impedem que o cache de módulos misture as duas revisões.
async function load(variant) {
  const target = join(dir, variant);
  await mkdir(target);
  const hash = createHash("sha256");
  for (const name of [
    "incremental-backup",
    "offsite-backup",
    "offsite-backup-zip",
    "backup-table-stream",
    ...(locks ? ["backup-collection"] : []),
  ]) {
    const path = `scripts/lib/${name}.mjs`;
    const bytes =
      variant === "base" ? git("show", base + ":" + path) : await readFile(join(repoRoot, path));
    hash.update(bytes);
    await writeFile(join(target, name + ".mjs"), bytes);
  }
  console.log(variant, hash.digest("hex"));
  const module = locks ? "backup-collection.mjs" : "incremental-backup.mjs";
  return import(pathToFileURL(join(target, module)).href);
}

function lockWorkload() {
  const prefix = "synthetic/objects/";
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const epoch = prefix + hash("epoch") + "/";
  const keys = (label, length) => Array.from({ length }, (_, i) => epoch + hash(label + i)).sort();
  const keep = keys("keep", 800);
  const candidates = keys("candidate", 5000);
  return (version) => version.retainedLockRules(prefix, keep, candidates);
}

async function storageWorkload() {
  const entries = new Map([
    ["_tables/documents.jsonl", join(dir, "tables")],
    ["_storage/documents.jsonl", join(dir, "meta")],
  ]);
  await writeFile(join(dir, "tables"), "");
  const rows = [];
  for (let i = 0; i < count; i++) {
    const id = "blob_" + i;
    const data = Buffer.from(("<xml>" + id + "</xml>").padEnd(1024));
    const path = join(dir, id);
    await writeFile(path, data);
    entries.set("_storage/" + id + ".xml", path);
    rows.push(
      JSON.stringify({
        _id: id,
        _creationTime: i,
        sha256: createHash("sha256").update(data).digest("base64"),
        size: data.length,
        contentType: "application/xml",
      }),
    );
  }
  await writeFile(join(dir, "meta"), rows.join("\n"));
  return (version) => version.diskSummary(entries);
}

try {
  console.log(process.version, process.platform, base, size);
  const versions = { base: await load("base"), local: await load("local") };
  const run = locks ? lockWorkload() : await storageWorkload();
  let expected;
  const times = { base: [], local: [] };
  for (let round = -1; round < 3; round++) {
    for (const variant of round % 2 ? ["local", "base"] : ["base", "local"]) {
      const start = performance.now();
      const result = await run(versions[variant]);
      const ms = performance.now() - start;
      if (locks) assert.ok(result.length > 0 && result.length <= 800);
      else assert.deepEqual(result.storage, { files: count, bytes: 1024 * count });
      expected ??= result;
      assert.deepEqual(result, expected);
      if (round >= 0) times[variant].push(ms);
      console.log(round < 0 ? "aquecimento" : round + 1, variant, ms.toFixed(1), "ms");
    }
  }
  const median = (values) => values.sort((a, b) => a - b)[1];
  console.log(
    "Razão entre medianas (base/local)",
    (median(times.base) / median(times.local)).toFixed(2),
  );
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
