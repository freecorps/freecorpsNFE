import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import manifest from "./fixtures/references/1.0/manifest.json";
import { parseReferencePayload } from "../platform/convex/lib/referenceDataset";
import { sha256Hex } from "../platform/convex/lib/sha256";
import { referenceValidity } from "../packages/contracts/src/references";

it.each(manifest.files)("reproduz a origem, os hashes e a vigência de $file", async (file) => {
  const payload = readFileSync(
    new URL(`./fixtures/references/1.0/${file.file}`, import.meta.url),
    "utf8",
  );
  expect(await sha256Hex(payload)).toBe(file.sha256);
  const data = await parseReferencePayload(payload);
  expect(data.manifest.redistribution).toBe("synthetic");
  expect(data.entries).toHaveLength(file.expected.count);
  const [first, second] = data.entries;
  if (!first || !second) throw new Error("The corpus has fewer than two entries");
  expect(referenceValidity(first, data.manifest, "2026-09-22")).toBe(
    file.expected.firstCodeOn20260922,
  );
  expect(referenceValidity(second, data.manifest, "2026-09-22")).toBe(
    file.expected.secondCodeOn20260922,
  );
});
